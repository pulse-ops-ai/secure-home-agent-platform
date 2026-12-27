/**
 * Household audit and outcome event contracts (Issue #28, ADR-0004, ADR-0005,
 * ADR-0008 §3, ADR-0009, ADR-0012 §14).
 *
 * Closed, dotted, versioned event vocabulary with mandatory principal/acting
 * attribution, optional reused agent run provenance (`RunId` + `ProfileIdentity`),
 * zero secret or request-payload slots, and `binding_failure` strictly separated
 * from ordinary `denied` outcomes.
 */
import { z } from 'zod'
import {
  ActionCapability,
  AuthorizationReasonCode,
  CorrelationId,
  DecidingControl,
  DegradedModeClass,
  HouseholdPrincipal,
  HouseholdResourceRef,
  OutageMode,
  PlatformResourceId,
  ProfileIdentity,
  SemVer,
  StateFreshnessStatus,
  StateOutcomeKind,
} from '@secure-home/contracts'
import { RunId } from './run-record.js'

export const HOUSEHOLD_AUDIT_EVENT_ID = 'household-audit-event' as const
export const HOUSEHOLD_AUDIT_EVENT_VERSION = '1.0.0' as const

export const HOUSEHOLD_EVENT_TYPES = [
  'household.authn.succeeded',
  'household.authn.failed',
  'household.authz.decided',
  'household.authz.binding_failure',
  'household.state.read',
  'household.degraded.refused',
] as const

export const HouseholdEventType = z.enum(HOUSEHOLD_EVENT_TYPES).meta({
  id: 'HouseholdEventType',
  title: 'Household audit event type',
  description:
    'Closed dotted versioned vocabulary for household authentication, authorization, binding-failure, state-read, and degraded-mode audit events.',
  examples: [
    'household.state.read',
    'household.authz.decided',
    'household.authz.binding_failure',
    'household.degraded.refused',
  ],
})

export const AUDIT_BOUNDARIES = [
  'ingress',
  'control_plane',
  'policy_decision_point',
  'safety_policy',
  'action_mediation',
] as const

export const AuditBoundary = z.enum(AUDIT_BOUNDARIES).meta({
  id: 'AuditBoundary',
  title: 'Enforcement audit boundary',
  description: 'Named architectural enforcement boundary where the audit event was emitted.',
  examples: ['control_plane', 'policy_decision_point', 'action_mediation'],
})

export const HOUSEHOLD_AUDIT_OUTCOMES = [
  'succeeded',
  'failed',
  'permitted',
  'denied',
  'indeterminate',
  'binding_failure',
  'degraded_refused',
] as const

export const HouseholdAuditOutcome = z.enum(HOUSEHOLD_AUDIT_OUTCOMES).meta({
  id: 'HouseholdAuditOutcome',
  title: 'Household audit outcome',
  description:
    'Observable outcome recorded in durable audit. `binding_failure` is a distinct intrusion signal never folded into `denied` (ADR-0008 §3).',
  examples: ['permitted', 'denied', 'binding_failure', 'degraded_refused'],
})

export const BINDING_MISMATCH_KINDS = [
  'action_type',
  'resource_id',
  'request_digest',
  'context_digest',
  'decision_expired',
  'policy_model_version',
] as const

export const BindingMismatchKind = z.enum(BINDING_MISMATCH_KINDS).meta({
  id: 'BindingMismatchKind',
  title: 'Approval binding mismatch kind',
  description: 'Specific bound-approval claim that failed verification (ADR-0008 §3).',
  examples: ['resource_id', 'action_type', 'request_digest'],
})

export const AgentRunProvenance = z
  .strictObject({
    run_id: RunId,
    profile: ProfileIdentity,
  })
  .meta({
    id: 'AgentRunProvenance',
    title: 'Agent run provenance',
    description:
      'Optional agent run identifier and resolved execution profile identity attached to agent-initiated household events (ADR-0004, ADR-0006).',
  })

/** Shared mandatory attribution envelope carried by every household audit event. */
const auditEnvelope = {
  contract_id: z.literal(HOUSEHOLD_AUDIT_EVENT_ID).meta({
    description: 'Stable contract identifier.',
    examples: [HOUSEHOLD_AUDIT_EVENT_ID],
  }),
  contract_version: z.literal(HOUSEHOLD_AUDIT_EVENT_VERSION).meta({
    description: 'Exact semantic version of this contract.',
    examples: [HOUSEHOLD_AUDIT_EVENT_VERSION],
  }),
  event_id: CorrelationId.meta({
    description: 'Unique identifier for this durable audit event.',
    examples: ['evt-01j0000000000000000000001'],
  }),
  occurred_at: z.iso.datetime().meta({
    description: 'UTC ISO-8601 timestamp when the audited event occurred.',
    examples: ['2026-08-06T12:00:01Z'],
  }),
  request_id: CorrelationId.meta({
    description: 'Unique identifier for the request associated with this audit event.',
    examples: ['req-01j0000000000000000000001'],
  }),
  correlation_id: CorrelationId.meta({
    description:
      'End-to-end correlation identifier joining edge, control plane, and service records.',
    examples: ['corr-01j0000000000000000000001'],
  }),
  causation_id: CorrelationId.optional().meta({
    description: 'Optional causation identifier naming the triggering event or request.',
    examples: ['evt-01j0000000000000000000000'],
  }),
  boundary: AuditBoundary,
  principal: HouseholdPrincipal,
  agent_provenance: AgentRunProvenance.optional().meta({
    description: 'Present when the event was initiated by an agent run.',
  }),
  deciding_control: DecidingControl,
  reason_code: AuthorizationReasonCode,
  unavailable_dependency: z
    .string()
    .min(1)
    .optional()
    .meta({
      description: 'Named unavailable dependency when degradation contributed to the outcome.',
      examples: ['policy-decision-point'],
    }),
} as const

export const HouseholdAuthnSucceededEvent = z
  .strictObject({
    ...auditEnvelope,
    event_type: z.literal('household.authn.succeeded'),
    outcome: z.literal('succeeded'),
    deciding_control: z.literal('authentication'),
    reason_code: z.literal('authentication_succeeded'),
  })
  .meta({
    id: 'HouseholdAuthnSucceededEvent',
    title: 'Household authentication succeeded event',
    description: 'Durable audit record emitted when caller authentication succeeded.',
  })

export const HouseholdAuthnFailedEvent = z
  .strictObject({
    ...auditEnvelope,
    event_type: z.literal('household.authn.failed'),
    outcome: z.literal('failed'),
    deciding_control: z.literal('authentication'),
  })
  .meta({
    id: 'HouseholdAuthnFailedEvent',
    title: 'Household authentication failed event',
    description:
      'Durable audit record emitted when caller authentication failed; carries zero credential values.',
  })

const authzDecisionFields = {
  ...auditEnvelope,
  event_type: z.literal('household.authz.decided'),
  decision_id: CorrelationId.meta({
    description: 'Authorization decision identifier joining to the decision record.',
    examples: ['dec-01j0000000000000000000001'],
  }),
  action: ActionCapability,
  resource: HouseholdResourceRef,
  policy_model_version: SemVer.optional().meta({
    description: 'Policy model version that produced the decision, when reachable.',
    examples: ['1.0.0'],
  }),
} as const

export const HouseholdAuthzPermittedEvent = z
  .strictObject({
    ...authzDecisionFields,
    outcome: z.literal('permitted'),
  })
  .meta({
    id: 'HouseholdAuthzPermittedEvent',
    title: 'Household authorization permitted event',
    description: 'Durable audit record emitted when authorization permitted a requested action.',
  })

export const HouseholdAuthzDeniedEvent = z
  .strictObject({
    ...authzDecisionFields,
    outcome: z.literal('denied'),
  })
  .meta({
    id: 'HouseholdAuthzDeniedEvent',
    title: 'Household authorization denied event',
    description:
      'Durable audit record emitted when authorization or safety policy denied an action.',
  })

export const HouseholdAuthzIndeterminateEvent = z
  .strictObject({
    ...authzDecisionFields,
    outcome: z.literal('indeterminate'),
    unavailable_dependency: z
      .string()
      .min(1)
      .meta({
        description:
          'Required named unavailable dependency that prevented rendering a live authorization decision (ADR-0008, ADR-0009).',
        examples: ['policy-decision-point'],
      }),
  })
  .meta({
    id: 'HouseholdAuthzIndeterminateEvent',
    title: 'Household authorization indeterminate event',
    description:
      'Durable audit record emitted when authorization could not be decided; requires naming the unavailable dependency.',
  })

export const HouseholdAuthzDecidedEvent = z
  .discriminatedUnion('outcome', [
    HouseholdAuthzPermittedEvent,
    HouseholdAuthzDeniedEvent,
    HouseholdAuthzIndeterminateEvent,
  ])
  .meta({
    id: 'HouseholdAuthzDecidedEvent',
    title: 'Household authorization decided event',
    description:
      'Durable audit record for a relationship authorization or safety-policy verdict (`permitted` | `denied` | fail-closed `indeterminate` requiring `unavailable_dependency`).',
  })

export const HouseholdBindingFailureEvent = z
  .strictObject({
    ...auditEnvelope,
    event_type: z.literal('household.authz.binding_failure'),
    outcome: z.literal('binding_failure').meta({
      description: 'Distinct intrusion-signal outcome, never collapsed into ordinary denial.',
      examples: ['binding_failure'],
    }),
    decision_id: CorrelationId.meta({
      description: 'Decision identifier carried by the mismatched approval.',
      examples: ['dec-01j0000000000000000000001'],
    }),
    expected_action: ActionCapability,
    observed_action: ActionCapability,
    expected_resource_id: PlatformResourceId,
    observed_resource_id: PlatformResourceId,
    mismatch_kind: BindingMismatchKind,
    policy_model_version: SemVer.optional(),
  })
  .meta({
    id: 'HouseholdBindingFailureEvent',
    title: 'Household authorization binding failure event',
    description:
      'Distinct security audit event emitted when bound-approval verification fails (ADR-0008 §3).',
  })

export const HouseholdStateReadEvent = z
  .strictObject({
    ...auditEnvelope,
    event_type: z.literal('household.state.read'),
    outcome: z.literal('succeeded').meta({
      description:
        'State read succeeded (authorization denials route to `household.authz.decided` and degraded refusals to `household.degraded.refused`).',
      examples: ['succeeded'],
    }),
    operation_id: z
      .string()
      .min(1)
      .meta({
        description: 'Stable operation identifier executed for this state read.',
        examples: ['garage.getDoorState'],
      }),
    resource: HouseholdResourceRef,
    state_outcome: StateOutcomeKind,
    freshness_status: StateFreshnessStatus.optional(),
    decision_id: CorrelationId.optional(),
  })
  .meta({
    id: 'HouseholdStateReadEvent',
    title: 'Household state read audit event',
    description:
      'Durable audit record for a completed governed household state read and its state outcome.',
  })

export const HouseholdDegradedRefusedEvent = z
  .strictObject({
    ...auditEnvelope,
    event_type: z.literal('household.degraded.refused'),
    outcome: z.literal('degraded_refused'),
    operation_id: z
      .string()
      .min(1)
      .meta({
        description: 'Stable operation identifier refused under degraded mode.',
        examples: ['garage.getDoorState'],
      }),
    action: ActionCapability,
    resource: HouseholdResourceRef,
    outage_mode: OutageMode,
    declared_degraded_class: DegradedModeClass,
    effective_degraded_posture: z.literal('FAIL_CLOSED'),
    unavailable_dependency: z
      .string()
      .min(1)
      .meta({
        description:
          'Required named unavailable dependency causing this degraded refusal (ADR-0009).',
        examples: ['policy-decision-point'],
      }),
  })
  .meta({
    id: 'HouseholdDegradedRefusedEvent',
    title: 'Household degraded-mode refusal event',
    description:
      'Durable audit record emitted whenever degraded-mode posture refuses an operation, naming the unavailable dependency.',
  })

export const HouseholdAuditEvent = z
  .discriminatedUnion('event_type', [
    HouseholdAuthnSucceededEvent,
    HouseholdAuthnFailedEvent,
    HouseholdAuthzDecidedEvent,
    HouseholdBindingFailureEvent,
    HouseholdStateReadEvent,
    HouseholdDegradedRefusedEvent,
  ])
  .meta({
    id: 'HouseholdAuditEvent',
    title: 'Household audit event',
    description:
      'Versioned discriminated union of household authentication, authorization, binding-failure, state-read, and degraded-refusal audit events.',
    examples: [
      {
        contract_id: HOUSEHOLD_AUDIT_EVENT_ID,
        contract_version: HOUSEHOLD_AUDIT_EVENT_VERSION,
        event_id: 'evt-01j0000000000000000000001',
        occurred_at: '2026-08-06T12:00:01Z',
        request_id: 'req-01j0000000000000000000001',
        correlation_id: 'corr-01j0000000000000000000001',
        causation_id: 'evt-01j0000000000000000000000',
        boundary: 'control_plane',
        principal: {
          sub: 'agent:garage-reader-run-1',
          principal_type: 'agent',
          acting: { kind: 'delegated', sub: 'user:household-owner-1' },
        },
        deciding_control: 'authorization',
        reason_code: 'relationship_permitted',
        event_type: 'household.state.read',
        outcome: 'succeeded',
        operation_id: 'garage.getDoorState',
        resource: {
          kind: 'device',
          id: 'door:garage-main',
          sensitivity: 'household-sensitive',
          home_id: 'home:primary',
          area_id: 'area:garage',
          capability_class: 'capability:garage_door',
        },
        state_outcome: 'known',
        freshness_status: 'fresh',
        decision_id: 'dec-01j0000000000000000000001',
      },
    ],
  })

export type HouseholdEventTypeT = z.infer<typeof HouseholdEventType>
export type AuditBoundaryT = z.infer<typeof AuditBoundary>
export type HouseholdAuditOutcomeT = z.infer<typeof HouseholdAuditOutcome>
export type BindingMismatchKindT = z.infer<typeof BindingMismatchKind>
export type AgentRunProvenanceT = z.infer<typeof AgentRunProvenance>
export type HouseholdAuditEventT = z.infer<typeof HouseholdAuditEvent>

SemVer.parse(HOUSEHOLD_AUDIT_EVENT_VERSION)
