/**
 * Payload-free authorization decision request and discriminated decision
 * contracts (ADR-0005, ADR-0008 §2/§3/§7, ADR-0009).
 *
 * `AuthorizationDecisionRequest` is a strict object that rejects any request
 * body, household payload, or device command. `AuthorizationDecision` keeps
 * `permit`, `deny`, and fail-closed `indeterminate` strictly distinct and
 * requires naming `deciding_control`, `reason_code`, and (when indeterminate)
 * `unavailable_dependency`.
 */
import { z } from 'zod'
import { Digest, SemVer } from '../primitives/index.js'
import { CorrelationContext, CorrelationId, HouseholdPrincipal } from './principal.js'
import { HouseholdResourceRef, PlatformResourceId } from './resource.js'

export const AUTHORIZATION_DECISION_REQUEST_ID = 'authorization-decision-request' as const
export const AUTHORIZATION_DECISION_REQUEST_VERSION = '1.0.0' as const

export const AUTHORIZATION_DECISION_ID = 'authorization-decision' as const
export const AUTHORIZATION_DECISION_VERSION = '1.0.0' as const

export const DECIDING_CONTROLS = [
  'sandbox_capability',
  'authentication',
  'authorization',
  'safety_policy',
] as const

export const DecidingControl = z.enum(DECIDING_CONTROLS).meta({
  id: 'DecidingControl',
  title: 'Deciding control',
  description:
    'Named control responsible for an enforcement verdict (ADR-0005). Every denial names the deciding control.',
  examples: ['authorization', 'safety_policy', 'authentication', 'sandbox_capability'],
})

export const AUTHORIZATION_VERDICTS = ['permit', 'deny', 'indeterminate'] as const

export const AuthorizationVerdict = z.enum(AUTHORIZATION_VERDICTS).meta({
  id: 'AuthorizationVerdict',
  title: 'Authorization verdict',
  description:
    'Three-valued authorization outcome. `indeterminate` is fail-closed and NEVER treated as `permit` (ADR-0008 §7).',
  examples: ['permit', 'deny', 'indeterminate'],
})

export const AUTHORIZATION_REASON_CODES = [
  'authentication_succeeded',
  'relationship_permitted',
  'relationship_denied',
  'delegation_missing',
  'delegation_denied',
  'actor_unauthorized',
  'autonomous_not_permitted',
  'capability_missing',
  'authentication_invalid',
  'credential_expired',
  'safety_envelope_exceeded',
  'degraded_continue_permitted',
  'emergency_policy_permitted',
  'degraded_fail_closed',
  'bounded_authority_unimplemented',
  'dependency_unavailable',
  'binding_mismatch',
  'policy_model_incompatible',
  'unclassified_capability',
] as const

export const AuthorizationReasonCode = z.enum(AUTHORIZATION_REASON_CODES).meta({
  id: 'AuthorizationReasonCode',
  title: 'Authorization reason code',
  description:
    'Closed machine-readable reason vocabulary for authorization and enforcement verdicts.',
  examples: ['relationship_permitted', 'delegation_missing', 'dependency_unavailable'],
})

export const ActionCapability = z
  .string()
  .regex(
    /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/,
    'dotted capability identifier, e.g. household.garage.read',
  )
  .meta({
    id: 'ActionCapability',
    title: 'Action capability identifier',
    description:
      'Stable dotted capability or action identifier evaluated by platform authorization.',
    examples: ['household.garage.read'],
  })

export const BoundActionDigest = z
  .strictObject({
    action_type: ActionCapability.meta({
      description: 'Exact approved operation identifier, including physical direction if any.',
      examples: ['household.garage.read'],
    }),
    resource_id: PlatformResourceId.meta({
      description: 'Fully-qualified platform resource identifier bound to this approval.',
      examples: ['door:garage-main'],
    }),
    request_digest: Digest.meta({
      description: 'Canonical SHA-256 digest of the approved request parameters (ADR-0008 §3).',
      examples: ['sha256:0000000000000000000000000000000000000000000000000000000000000000'],
    }),
    context_digest: Digest.meta({
      description: 'Canonical SHA-256 digest of the evaluation context the decision relied on.',
      examples: ['sha256:1111111111111111111111111111111111111111111111111111111111111111'],
    }),
  })
  .meta({
    id: 'BoundActionDigest',
    title: 'Bound action digest',
    description:
      'Optional cryptographic binding tuple tying an authorization permit to one exact action, resource, and canonical parameter/context digest (ADR-0008 §3).',
    examples: [
      {
        action_type: 'household.garage.read',
        resource_id: 'door:garage-main',
        request_digest: 'sha256:0000000000000000000000000000000000000000000000000000000000000000',
        context_digest: 'sha256:1111111111111111111111111111111111111111111111111111111111111111',
      },
    ],
  })

const EXAMPLE_CORRELATION = {
  request_id: 'req-01j0000000000000000000001',
  correlation_id: 'corr-01j0000000000000000000001',
  causation_id: 'evt-01j0000000000000000000001',
}

const EXAMPLE_PRINCIPAL = {
  sub: 'agent:garage-reader-run-1',
  principal_type: 'agent' as const,
  acting: { kind: 'delegated' as const, sub: 'user:household-owner-1' },
}

const EXAMPLE_RESOURCE = {
  kind: 'device' as const,
  id: 'door:garage-main',
  sensitivity: 'household-sensitive' as const,
  home_id: 'home:primary',
  area_id: 'area:garage',
  capability_class: 'capability:garage_door',
}

export const AuthorizationDecisionRequest = z
  .strictObject({
    contract_id: z.literal(AUTHORIZATION_DECISION_REQUEST_ID).meta({
      description: 'Stable contract identifier.',
      examples: [AUTHORIZATION_DECISION_REQUEST_ID],
    }),
    contract_version: z.literal(AUTHORIZATION_DECISION_REQUEST_VERSION).meta({
      description: 'Exact semantic version of this contract.',
      examples: [AUTHORIZATION_DECISION_REQUEST_VERSION],
    }),
    principal: HouseholdPrincipal,
    action: ActionCapability,
    resource: HouseholdResourceRef,
    correlation: CorrelationContext,
    context_digest: Digest.optional().meta({
      description:
        'Optional SHA-256 digest of non-payload evaluation context; raw request bodies never cross the PDP boundary.',
      examples: ['sha256:1111111111111111111111111111111111111111111111111111111111111111'],
    }),
    requested_at: z.iso.datetime().meta({
      description: 'UTC ISO-8601 timestamp when authorization was requested.',
      examples: ['2026-08-06T12:00:00Z'],
    }),
  })
  .meta({
    id: 'AuthorizationDecisionRequest',
    title: 'Authorization decision request',
    description:
      'Strict, payload-free relationship authorization request (ADR-0008 §2). Rejects request bodies, household payloads, and device commands.',
    examples: [
      {
        contract_id: AUTHORIZATION_DECISION_REQUEST_ID,
        contract_version: AUTHORIZATION_DECISION_REQUEST_VERSION,
        principal: EXAMPLE_PRINCIPAL,
        action: 'household.garage.read',
        resource: EXAMPLE_RESOURCE,
        correlation: EXAMPLE_CORRELATION,
        requested_at: '2026-08-06T12:00:00Z',
      },
    ],
  })

const decisionBase = {
  contract_id: z.literal(AUTHORIZATION_DECISION_ID).meta({
    description: 'Stable contract identifier.',
    examples: [AUTHORIZATION_DECISION_ID],
  }),
  contract_version: z.literal(AUTHORIZATION_DECISION_VERSION).meta({
    description: 'Exact semantic version of this contract.',
    examples: [AUTHORIZATION_DECISION_VERSION],
  }),
  decision_id: CorrelationId.meta({
    description: 'Unique identifier joining this decision to audit records and bound approvals.',
    examples: ['dec-01j0000000000000000000001'],
  }),
  correlation: CorrelationContext,
  deciding_control: DecidingControl,
  reason_code: AuthorizationReasonCode,
  decided_at: z.iso.datetime().meta({
    description: 'UTC ISO-8601 timestamp when the decision was rendered.',
    examples: ['2026-08-06T12:00:00Z'],
  }),
  expires_at: z.iso.datetime().meta({
    description:
      'UTC ISO-8601 expiry timestamp of the decision itself, distinct from any transport envelope expiry (ADR-0008 §3).',
    examples: ['2026-08-06T12:01:00Z'],
  }),
} as const

export const AuthorizationPermitDecision = z
  .strictObject({
    ...decisionBase,
    verdict: z.literal('permit').meta({
      description: 'Authorization permitted the requested action.',
      examples: ['permit'],
    }),
    policy_model_version: SemVer.meta({
      description: 'Exact semantic version of the authorization model that rendered this permit.',
      examples: ['1.0.0'],
    }),
    bound_action: BoundActionDigest.optional().meta({
      description: 'Optional bound-action digest tying this permit to exact action parameters.',
    }),
  })
  .meta({
    id: 'AuthorizationPermitDecision',
    title: 'Authorization permit decision',
    description:
      'Explicit permit decision carrying policy model version and optional bound action.',
  })

export const AuthorizationDenyDecision = z
  .strictObject({
    ...decisionBase,
    verdict: z.literal('deny').meta({
      description: 'Control explicitly denied the requested action.',
      examples: ['deny'],
    }),
    policy_model_version: SemVer.meta({
      description: 'Exact semantic version of the authorization model that rendered this denial.',
      examples: ['1.0.0'],
    }),
    unavailable_dependency: z
      .string()
      .min(1)
      .optional()
      .meta({
        description:
          'Optional named unavailable dependency when denial resulted from a fail-closed outage posture.',
        examples: ['policy-decision-point'],
      }),
    detail: z
      .string()
      .min(1)
      .optional()
      .meta({
        description:
          'Non-sensitive explanation of the denial without leaking unauthorized resource existence or bounds.',
        examples: ['Caller lacks delegation for the requested resource.'],
      }),
  })
  .meta({
    id: 'AuthorizationDenyDecision',
    title: 'Authorization deny decision',
    description: 'Explicit denial naming deciding control, reason code, and policy model version.',
  })

export const AuthorizationIndeterminateDecision = z
  .strictObject({
    ...decisionBase,
    verdict: z.literal('indeterminate').meta({
      description:
        'Decision could not be evaluated; fail-closed and NEVER treated as permit (ADR-0008 §7).',
      examples: ['indeterminate'],
    }),
    policy_model_version: SemVer.optional().meta({
      description:
        'Optional last-known policy model version when the decision point was unreachable.',
      examples: ['1.0.0'],
    }),
    unavailable_dependency: z
      .string()
      .min(1)
      .meta({
        description:
          'Required named dependency whose unavailability prevented rendering a live decision (ADR-0009).',
        examples: ['policy-decision-point'],
      }),
    detail: z
      .string()
      .min(1)
      .optional()
      .meta({
        description: 'Explanation of why authorization could not be decided.',
        examples: ['Policy decision point timed out during evaluation.'],
      }),
  })
  .meta({
    id: 'AuthorizationIndeterminateDecision',
    title: 'Authorization indeterminate decision',
    description:
      'Fail-closed indeterminate outcome requiring the unavailable dependency to be named explicitly.',
  })

export const AuthorizationDecision = z
  .discriminatedUnion('verdict', [
    AuthorizationPermitDecision,
    AuthorizationDenyDecision,
    AuthorizationIndeterminateDecision,
  ])
  .meta({
    id: 'AuthorizationDecision',
    title: 'Authorization decision',
    description:
      'Discriminated authorization verdict (`permit` | `deny` | `indeterminate`) naming deciding control, reason code, decision ID, expiry, policy model version, and unavailable dependency when indeterminate.',
    examples: [
      {
        contract_id: AUTHORIZATION_DECISION_ID,
        contract_version: AUTHORIZATION_DECISION_VERSION,
        decision_id: 'dec-01j0000000000000000000001',
        correlation: EXAMPLE_CORRELATION,
        verdict: 'permit',
        deciding_control: 'authorization',
        reason_code: 'relationship_permitted',
        policy_model_version: '1.0.0',
        decided_at: '2026-08-06T12:00:00Z',
        expires_at: '2026-08-06T12:01:00Z',
      },
      {
        contract_id: AUTHORIZATION_DECISION_ID,
        contract_version: AUTHORIZATION_DECISION_VERSION,
        decision_id: 'dec-01j0000000000000000000002',
        correlation: EXAMPLE_CORRELATION,
        verdict: 'indeterminate',
        deciding_control: 'authorization',
        reason_code: 'dependency_unavailable',
        unavailable_dependency: 'policy-decision-point',
        decided_at: '2026-08-06T12:00:00Z',
        expires_at: '2026-08-06T12:00:00Z',
      },
    ],
  })

export type DecidingControlT = z.infer<typeof DecidingControl>
export type AuthorizationVerdictT = z.infer<typeof AuthorizationVerdict>
export type AuthorizationReasonCodeT = z.infer<typeof AuthorizationReasonCode>
export type ActionCapabilityT = z.infer<typeof ActionCapability>
export type BoundActionDigestT = z.infer<typeof BoundActionDigest>
export type AuthorizationDecisionRequestT = z.infer<typeof AuthorizationDecisionRequest>
export type AuthorizationPermitDecisionT = z.infer<typeof AuthorizationPermitDecision>
export type AuthorizationDenyDecisionT = z.infer<typeof AuthorizationDenyDecision>
export type AuthorizationIndeterminateDecisionT = z.infer<typeof AuthorizationIndeterminateDecision>
export type AuthorizationDecisionT = z.infer<typeof AuthorizationDecision>

SemVer.parse(AUTHORIZATION_DECISION_REQUEST_VERSION)
SemVer.parse(AUTHORIZATION_DECISION_VERSION)
