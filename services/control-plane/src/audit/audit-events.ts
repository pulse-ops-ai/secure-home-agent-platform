/**
 * Typed household audit event builders, contract validation, and single-request
 * correlation trace chaining (Issue #34, ADR-0004, ADR-0005, ADR-0008 §3,
 * ADR-0009, ADR-0012 §14).
 *
 * Every emitted event is constructed exclusively by allowlisted field picking,
 * scrubbed/checked for raw secrets and prototype-pollution keys prior to Zod
 * validation, validated against `@secure-home/events`'s `HouseholdAuditEvent`,
 * and deeply frozen so downstream sinks and callers cannot mutate records.
 */
import { randomUUID } from 'node:crypto'
import {
  HouseholdPrincipal,
  HouseholdResourceRef,
  type ActionCapabilityT,
  type AuthorizationDecisionT,
  type AuthorizationReasonCodeT,
  type DecidingControlT,
  type DegradedModeClassT,
  type HouseholdPrincipalT,
  type HouseholdResourceRefT,
  type OutageModeT,
  type PlatformResourceIdT,
  type PrincipalTypeT,
  type ProfileIdentityT,
  type StateFreshnessStatusT,
  type StateOutcomeKindT,
} from '@secure-home/contracts'
import {
  AgentRunProvenance,
  HOUSEHOLD_AUDIT_EVENT_ID,
  HOUSEHOLD_AUDIT_EVENT_VERSION,
  HouseholdAuditEvent,
  HouseholdAuthnFailedEvent,
  HouseholdAuthnSucceededEvent,
  HouseholdAuthzDecidedEvent,
  HouseholdBindingFailureEvent,
  HouseholdDegradedRefusedEvent,
  HouseholdStateReadEvent,
  type AgentRunProvenanceT,
  type AuditBoundaryT,
  type BindingMismatchKindT,
  type HouseholdAuditEventT,
  type RunIdT,
} from '@secure-home/events'
import { type z } from 'zod'

import {
  assertEventContainsNoSecrets,
  assertNoPrototypePollutionKeys,
  assertSafeAuditIdentifier,
  redactAuditText,
  sanitizeAuditLabel,
} from './audit-redaction.js'

export type HouseholdAuthnSucceededEventT = z.infer<typeof HouseholdAuthnSucceededEvent>
export type HouseholdAuthnFailedEventT = z.infer<typeof HouseholdAuthnFailedEvent>
export type HouseholdAuthzDecidedEventT = z.infer<typeof HouseholdAuthzDecidedEvent>
export type HouseholdBindingFailureEventT = z.infer<typeof HouseholdBindingFailureEvent>
export type HouseholdStateReadEventT = z.infer<typeof HouseholdStateReadEvent>
export type HouseholdDegradedRefusedEventT = z.infer<typeof HouseholdDegradedRefusedEvent>

export interface AuditValidationIssue {
  readonly path: string
  readonly message: string
}

export class AuditEventValidationError extends Error {
  public readonly issues: readonly AuditValidationIssue[]

  public constructor(issues: readonly AuditValidationIssue[], options?: { cause?: unknown }) {
    const summary = issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ')
    super(`Invalid household audit event: ${summary}`, options)
    this.name = 'AuditEventValidationError'
    this.issues = Object.freeze([...issues])
  }
}

export type AuditClock = () => Date | string
export type AuditEventIdGenerator = () => string

export interface HouseholdAuditFactoryOptions {
  readonly clock?: AuditClock
  readonly generateEventId?: AuditEventIdGenerator
}

export interface AuditCorrelationInput {
  readonly requestId: string
  readonly correlationId: string
  readonly causationId?: string
}

export interface AuditPrincipalInput {
  readonly subjectId: string
  readonly principalType: PrincipalTypeT
  readonly actorAttribution: 'delegated' | 'autonomous'
  readonly delegatedActor?: string
}

export interface AuditAgentProvenanceInput {
  readonly runId: RunIdT
  readonly profile: ProfileIdentityT
}

export interface AuditEnvelopeInput {
  readonly eventId?: string
  readonly occurredAt?: Date | string
  readonly requestId: string
  readonly correlationId: string
  readonly causationId?: string
  readonly boundary?: AuditBoundaryT
  readonly principal: HouseholdPrincipalT
  readonly agentProvenance?: AgentRunProvenanceT
  readonly unavailableDependency?: string
}

export interface AuthnSucceededAuditInput extends AuditEnvelopeInput {
  readonly boundary?: AuditBoundaryT
}

export interface AuthnFailedAuditInput extends AuditEnvelopeInput {
  readonly reasonCode: AuthorizationReasonCodeT
}

export interface AuthzDecidedAuditInput extends AuditEnvelopeInput {
  readonly outcome: 'permitted' | 'denied' | 'indeterminate'
  readonly decidingControl: DecidingControlT
  readonly reasonCode: AuthorizationReasonCodeT
  readonly decisionId: string
  readonly action: ActionCapabilityT
  readonly resource: HouseholdResourceRefT
  readonly policyModelVersion?: string
}

export interface AuthzDecisionContractAuditInput {
  readonly eventId?: string
  readonly occurredAt?: Date | string
  readonly boundary?: AuditBoundaryT
  readonly principal: HouseholdPrincipalT
  readonly agentProvenance?: AgentRunProvenanceT
  readonly action: ActionCapabilityT
  readonly resource: HouseholdResourceRefT
  readonly decision: AuthorizationDecisionT
  readonly causationIdOverride?: string
}

export interface BindingFailureAuditInput extends AuditEnvelopeInput {
  readonly decidingControl?: DecidingControlT
  readonly reasonCode?: AuthorizationReasonCodeT
  readonly decisionId: string
  readonly expectedAction: ActionCapabilityT
  readonly observedAction: ActionCapabilityT
  readonly expectedResourceId: PlatformResourceIdT
  readonly observedResourceId: PlatformResourceIdT
  readonly mismatchKind: BindingMismatchKindT
  readonly policyModelVersion?: string
}

export interface StateReadAuditInput extends AuditEnvelopeInput {
  readonly decidingControl?: DecidingControlT
  readonly reasonCode?: AuthorizationReasonCodeT
  readonly operationId: string
  readonly resource: HouseholdResourceRefT
  readonly stateOutcome: StateOutcomeKindT
  readonly freshnessStatus?: StateFreshnessStatusT
  readonly decisionId?: string
}

export interface DegradedRefusedAuditInput extends AuditEnvelopeInput {
  readonly decidingControl: DecidingControlT
  readonly reasonCode: AuthorizationReasonCodeT
  readonly operationId: string
  readonly action: ActionCapabilityT
  readonly resource: HouseholdResourceRefT
  readonly outageMode: OutageModeT
  readonly declaredDegradedClass: DegradedModeClassT
  readonly unavailableDependency: string
}

export interface AuditTraceInit {
  readonly requestId: string
  readonly correlationId: string
  readonly initialCausationId?: string
  readonly principal: HouseholdPrincipalT
  readonly agentProvenance?: AgentRunProvenanceT
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value
  }
  for (const key of Object.getOwnPropertyNames(value)) {
    const child = (value as Record<string, unknown>)[key]
    deepFreeze(child)
  }
  return Object.freeze(value)
}

function normalizeIsoTimestamp(raw: Date | string, fieldPath: string): string {
  if (raw instanceof Date) {
    if (Number.isNaN(raw.getTime())) {
      throw new AuditEventValidationError([
        { path: fieldPath, message: 'occurred_at Date must be a valid timestamp' },
      ])
    }
    return raw.toISOString()
  }
  assertSafeAuditIdentifier(raw, fieldPath)
  return raw
}

function parseWithAuditError<T extends z.ZodType>(
  schema: T,
  candidate: unknown,
): Readonly<z.output<T>> {
  const parsed = schema.safeParse(candidate)
  if (!parsed.success) {
    const issues: AuditValidationIssue[] = parsed.error.issues.map((issue) => ({
      path: redactAuditText(issue.path.length > 0 ? issue.path.join('.') : '$'),
      message: redactAuditText(issue.message),
    }))
    throw new AuditEventValidationError(issues, { cause: parsed.error })
  }
  return deepFreeze(parsed.data)
}

function pickHouseholdPrincipal(principal: HouseholdPrincipalT): HouseholdPrincipalT {
  assertNoPrototypePollutionKeys(principal, 'principal')
  const sub = assertSafeAuditIdentifier(principal.sub, 'principal.sub')
  const acting =
    principal.acting.kind === 'delegated'
      ? {
          kind: 'delegated' as const,
          sub: assertSafeAuditIdentifier(principal.acting.sub, 'principal.acting.sub'),
        }
      : { kind: 'autonomous' as const }
  return parseWithAuditError(HouseholdPrincipal, {
    sub,
    principal_type: principal.principal_type,
    acting,
  })
}

function pickAgentProvenance(provenance: AgentRunProvenanceT): AgentRunProvenanceT {
  assertNoPrototypePollutionKeys(provenance, 'agent_provenance')
  return parseWithAuditError(AgentRunProvenance, {
    run_id: assertSafeAuditIdentifier(provenance.run_id, 'agent_provenance.run_id'),
    profile: {
      name: assertSafeAuditIdentifier(provenance.profile.name, 'agent_provenance.profile.name'),
      version: assertSafeAuditIdentifier(
        provenance.profile.version,
        'agent_provenance.profile.version',
      ),
      digest: assertSafeAuditIdentifier(
        provenance.profile.digest,
        'agent_provenance.profile.digest',
      ),
    },
  })
}

function pickHouseholdResourceRef(resource: HouseholdResourceRefT): HouseholdResourceRefT {
  assertNoPrototypePollutionKeys(resource, 'resource')
  return parseWithAuditError(HouseholdResourceRef, {
    kind: resource.kind,
    id: assertSafeAuditIdentifier(resource.id, 'resource.id'),
    sensitivity: resource.sensitivity,
    ...(resource.home_id !== undefined
      ? { home_id: assertSafeAuditIdentifier(resource.home_id, 'resource.home_id') }
      : {}),
    ...(resource.area_id !== undefined
      ? { area_id: assertSafeAuditIdentifier(resource.area_id, 'resource.area_id') }
      : {}),
    ...(resource.capability_class !== undefined
      ? {
          capability_class: assertSafeAuditIdentifier(
            resource.capability_class,
            'resource.capability_class',
          ),
        }
      : {}),
  })
}

/**
 * Creates a monotonic, globally unique `CorrelationId`-compatible event ID
 * generator (`evt-000001-<uuid>`).
 */
export function createMonotonicEventIdGenerator(prefix = 'evt'): AuditEventIdGenerator {
  assertSafeAuditIdentifier(prefix, 'prefix')
  let sequence = 0
  return (): string => {
    sequence += 1
    const seq = String(sequence).padStart(6, '0')
    return `${prefix}-${seq}-${randomUUID()}`
  }
}

/**
 * Builds and validates a canonical `HouseholdPrincipal` from structured
 * control-plane attribution fields, ensuring delegated vs autonomous execution
 * is always explicit and free of raw credential values.
 */
export function createHouseholdPrincipal(input: AuditPrincipalInput): HouseholdPrincipalT {
  assertNoPrototypePollutionKeys(input, 'principalInput')
  const sub = assertSafeAuditIdentifier(input.subjectId, 'principalInput.subjectId')
  if (input.actorAttribution === 'delegated') {
    if (input.delegatedActor === undefined) {
      throw new AuditEventValidationError([
        {
          path: 'principalInput.delegatedActor',
          message: 'delegatedActor is required when actorAttribution is "delegated"',
        },
      ])
    }
    return parseWithAuditError(HouseholdPrincipal, {
      sub,
      principal_type: input.principalType,
      acting: {
        kind: 'delegated',
        sub: assertSafeAuditIdentifier(input.delegatedActor, 'principalInput.delegatedActor'),
      },
    })
  }
  if (input.actorAttribution === 'autonomous') {
    if (input.delegatedActor !== undefined) {
      throw new AuditEventValidationError([
        {
          path: 'principalInput.delegatedActor',
          message: 'delegatedActor must not be provided when actorAttribution is "autonomous"',
        },
      ])
    }
    return parseWithAuditError(HouseholdPrincipal, {
      sub,
      principal_type: input.principalType,
      acting: { kind: 'autonomous' },
    })
  }
  throw new AuditEventValidationError([
    {
      path: 'principalInput.actorAttribution',
      message: 'actorAttribution must be "delegated" or "autonomous"',
    },
  ])
}

/**
 * Creates a safe canonical principal marker for unauthenticated or spoofed
 * authentication denials so raw credentials are never placed into `principal.sub`.
 */
export function createUnauthenticatedPrincipal(
  claimedPrincipalType: PrincipalTypeT = 'user',
): HouseholdPrincipalT {
  return parseWithAuditError(HouseholdPrincipal, {
    sub: 'unauthenticated',
    principal_type: claimedPrincipalType,
    acting: { kind: 'autonomous' },
  })
}

/**
 * Builds and validates canonical `AgentRunProvenance` (`run_id` + resolved
 * `ProfileIdentity`) for agent-initiated household audit events.
 */
export function createAgentRunProvenance(input: AuditAgentProvenanceInput): AgentRunProvenanceT {
  assertNoPrototypePollutionKeys(input, 'agentProvenanceInput')
  return pickAgentProvenance({
    run_id: input.runId,
    profile: input.profile,
  })
}

/**
 * Validates and deeply freezes an arbitrary candidate event against
 * `@secure-home/events`'s strict `HouseholdAuditEvent` contract, rejecting
 * prototype-pollution keys, extra payload fields, and any raw secret material.
 */
export function validateHouseholdAuditEvent(candidate: unknown): HouseholdAuditEventT {
  assertNoPrototypePollutionKeys(candidate, '$')
  assertEventContainsNoSecrets(candidate, '$')
  return parseWithAuditError(HouseholdAuditEvent, candidate)
}

function buildEnvelope(
  input: AuditEnvelopeInput,
  defaultBoundary: AuditBoundaryT,
  clock: AuditClock,
  generateEventId: AuditEventIdGenerator,
): {
  readonly contract_id: typeof HOUSEHOLD_AUDIT_EVENT_ID
  readonly contract_version: typeof HOUSEHOLD_AUDIT_EVENT_VERSION
  readonly event_id: string
  readonly occurred_at: string
  readonly request_id: string
  readonly correlation_id: string
  readonly causation_id?: string
  readonly boundary: AuditBoundaryT
  readonly principal: HouseholdPrincipalT
  readonly agent_provenance?: AgentRunProvenanceT
  readonly unavailable_dependency?: string
} {
  assertNoPrototypePollutionKeys(input, 'auditInput', { allowDateInstances: true })
  const rawEventId = input.eventId ?? generateEventId()
  const rawOccurredAt = input.occurredAt ?? clock()

  const eventId = assertSafeAuditIdentifier(rawEventId, 'event_id')
  const occurredAt = normalizeIsoTimestamp(rawOccurredAt, 'occurred_at')
  const requestId = assertSafeAuditIdentifier(input.requestId, 'request_id')
  const correlationId = assertSafeAuditIdentifier(input.correlationId, 'correlation_id')
  const causationId =
    input.causationId !== undefined
      ? assertSafeAuditIdentifier(input.causationId, 'causation_id')
      : undefined
  const principal = pickHouseholdPrincipal(input.principal)
  const agentProvenance =
    input.agentProvenance !== undefined ? pickAgentProvenance(input.agentProvenance) : undefined
  const unavailableDependency =
    input.unavailableDependency !== undefined
      ? sanitizeAuditLabel(input.unavailableDependency)
      : undefined

  return {
    contract_id: HOUSEHOLD_AUDIT_EVENT_ID,
    contract_version: HOUSEHOLD_AUDIT_EVENT_VERSION,
    event_id: eventId,
    occurred_at: occurredAt,
    request_id: requestId,
    correlation_id: correlationId,
    ...(causationId !== undefined ? { causation_id: causationId } : {}),
    boundary: input.boundary ?? defaultBoundary,
    principal,
    ...(agentProvenance !== undefined ? { agent_provenance: agentProvenance } : {}),
    ...(unavailableDependency !== undefined
      ? { unavailable_dependency: unavailableDependency }
      : {}),
  }
}

function resolveClock(options?: HouseholdAuditFactoryOptions): AuditClock {
  return options?.clock ?? (() => new Date().toISOString())
}

function resolveEventIdGenerator(options?: HouseholdAuditFactoryOptions): AuditEventIdGenerator {
  return options?.generateEventId ?? createMonotonicEventIdGenerator('evt')
}

export function buildAuthnSucceededEvent(
  input: AuthnSucceededAuditInput,
  options?: HouseholdAuditFactoryOptions,
): HouseholdAuthnSucceededEventT {
  const envelope = buildEnvelope(
    input,
    'control_plane',
    resolveClock(options),
    resolveEventIdGenerator(options),
  )
  const candidate = {
    ...envelope,
    event_type: 'household.authn.succeeded' as const,
    outcome: 'succeeded' as const,
    deciding_control: 'authentication' as const,
    reason_code: 'authentication_succeeded' as const,
  }
  assertEventContainsNoSecrets(candidate)
  return parseWithAuditError(HouseholdAuthnSucceededEvent, candidate)
}

export function buildAuthnFailedEvent(
  input: AuthnFailedAuditInput,
  options?: HouseholdAuditFactoryOptions,
): HouseholdAuthnFailedEventT {
  const envelope = buildEnvelope(
    input,
    'control_plane',
    resolveClock(options),
    resolveEventIdGenerator(options),
  )
  const candidate = {
    ...envelope,
    event_type: 'household.authn.failed' as const,
    outcome: 'failed' as const,
    deciding_control: 'authentication' as const,
    reason_code: input.reasonCode,
  }
  assertEventContainsNoSecrets(candidate)
  return parseWithAuditError(HouseholdAuthnFailedEvent, candidate)
}

export function buildAuthzDecidedEvent(
  input: AuthzDecidedAuditInput,
  options?: HouseholdAuditFactoryOptions,
): HouseholdAuthzDecidedEventT {
  const envelope = buildEnvelope(
    input,
    'policy_decision_point',
    resolveClock(options),
    resolveEventIdGenerator(options),
  )
  const decisionId = assertSafeAuditIdentifier(input.decisionId, 'decision_id')
  const action = assertSafeAuditIdentifier(input.action, 'action')
  const resource = pickHouseholdResourceRef(input.resource)
  const policyModelVersion =
    input.policyModelVersion !== undefined
      ? assertSafeAuditIdentifier(input.policyModelVersion, 'policy_model_version')
      : undefined

  const candidate = {
    ...envelope,
    event_type: 'household.authz.decided' as const,
    outcome: input.outcome,
    deciding_control: input.decidingControl,
    reason_code: input.reasonCode,
    decision_id: decisionId,
    action,
    resource,
    ...(policyModelVersion !== undefined ? { policy_model_version: policyModelVersion } : {}),
  }
  assertEventContainsNoSecrets(candidate)
  return parseWithAuditError(HouseholdAuthzDecidedEvent, candidate)
}

/**
 * Projects a canonical `@secure-home/contracts` `AuthorizationDecision` directly
 * into a validated `household.authz.decided` audit event preserving verdict,
 * `deciding_control`, `reason_code`, `policy_model_version`, `decision_id`, and
 * `unavailable_dependency`.
 */
export function buildAuthzDecisionFromContract(
  input: AuthzDecisionContractAuditInput,
  options?: HouseholdAuditFactoryOptions,
): HouseholdAuthzDecidedEventT {
  assertNoPrototypePollutionKeys(input, 'authzContractInput', { allowDateInstances: true })
  const decision = input.decision
  let outcome: 'permitted' | 'denied' | 'indeterminate'
  if (decision.verdict === 'permit') {
    outcome = 'permitted'
  } else if (decision.verdict === 'deny') {
    outcome = 'denied'
  } else if (decision.verdict === 'indeterminate') {
    outcome = 'indeterminate'
  } else {
    throw new AuditEventValidationError([
      {
        path: 'decision.verdict',
        message: 'decision.verdict must be "permit", "deny", or "indeterminate"',
      },
    ])
  }
  const unavailableDependency =
    decision.verdict === 'permit' ? undefined : decision.unavailable_dependency
  const causationId = input.causationIdOverride ?? decision.correlation.causation_id

  return buildAuthzDecidedEvent(
    {
      ...(input.eventId !== undefined ? { eventId: input.eventId } : {}),
      ...(input.occurredAt !== undefined ? { occurredAt: input.occurredAt } : {}),
      ...(input.boundary !== undefined ? { boundary: input.boundary } : {}),
      requestId: decision.correlation.request_id,
      correlationId: decision.correlation.correlation_id,
      ...(causationId !== undefined ? { causationId } : {}),
      principal: input.principal,
      ...(input.agentProvenance !== undefined ? { agentProvenance: input.agentProvenance } : {}),
      outcome,
      decidingControl: decision.deciding_control,
      reasonCode: decision.reason_code,
      decisionId: decision.decision_id,
      action: input.action,
      resource: input.resource,
      ...(decision.policy_model_version !== undefined
        ? { policyModelVersion: decision.policy_model_version }
        : {}),
      ...(unavailableDependency !== undefined ? { unavailableDependency } : {}),
    },
    options,
  )
}

export function buildBindingFailureEvent(
  input: BindingFailureAuditInput,
  options?: HouseholdAuditFactoryOptions,
): HouseholdBindingFailureEventT {
  const envelope = buildEnvelope(
    input,
    'action_mediation',
    resolveClock(options),
    resolveEventIdGenerator(options),
  )
  const decisionId = assertSafeAuditIdentifier(input.decisionId, 'decision_id')
  const expectedAction = assertSafeAuditIdentifier(input.expectedAction, 'expected_action')
  const observedAction = assertSafeAuditIdentifier(input.observedAction, 'observed_action')
  const expectedResourceId = assertSafeAuditIdentifier(
    input.expectedResourceId,
    'expected_resource_id',
  )
  const observedResourceId = assertSafeAuditIdentifier(
    input.observedResourceId,
    'observed_resource_id',
  )
  const policyModelVersion =
    input.policyModelVersion !== undefined
      ? assertSafeAuditIdentifier(input.policyModelVersion, 'policy_model_version')
      : undefined

  const candidate = {
    ...envelope,
    event_type: 'household.authz.binding_failure' as const,
    outcome: 'binding_failure' as const,
    deciding_control: input.decidingControl ?? ('authorization' as const),
    reason_code: input.reasonCode ?? ('binding_mismatch' as const),
    decision_id: decisionId,
    expected_action: expectedAction,
    observed_action: observedAction,
    expected_resource_id: expectedResourceId,
    observed_resource_id: observedResourceId,
    mismatch_kind: input.mismatchKind,
    ...(policyModelVersion !== undefined ? { policy_model_version: policyModelVersion } : {}),
  }
  assertEventContainsNoSecrets(candidate)
  return parseWithAuditError(HouseholdBindingFailureEvent, candidate)
}

export function buildStateReadEvent(
  input: StateReadAuditInput,
  options?: HouseholdAuditFactoryOptions,
): HouseholdStateReadEventT {
  const envelope = buildEnvelope(
    input,
    'control_plane',
    resolveClock(options),
    resolveEventIdGenerator(options),
  )
  const operationId = sanitizeAuditLabel(input.operationId)
  const resource = pickHouseholdResourceRef(input.resource)
  const decisionId =
    input.decisionId !== undefined
      ? assertSafeAuditIdentifier(input.decisionId, 'decision_id')
      : undefined

  const candidate = {
    ...envelope,
    event_type: 'household.state.read' as const,
    outcome: 'succeeded' as const,
    deciding_control: input.decidingControl ?? ('authorization' as const),
    reason_code: input.reasonCode ?? ('relationship_permitted' as const),
    operation_id: operationId,
    resource,
    state_outcome: input.stateOutcome,
    ...(input.freshnessStatus !== undefined ? { freshness_status: input.freshnessStatus } : {}),
    ...(decisionId !== undefined ? { decision_id: decisionId } : {}),
  }
  assertEventContainsNoSecrets(candidate)
  return parseWithAuditError(HouseholdStateReadEvent, candidate)
}

export function buildDegradedRefusedEvent(
  input: DegradedRefusedAuditInput,
  options?: HouseholdAuditFactoryOptions,
): HouseholdDegradedRefusedEventT {
  const envelope = buildEnvelope(
    input,
    'control_plane',
    resolveClock(options),
    resolveEventIdGenerator(options),
  )
  const operationId = sanitizeAuditLabel(input.operationId)
  const action = assertSafeAuditIdentifier(input.action, 'action')
  const resource = pickHouseholdResourceRef(input.resource)
  const unavailableDependency = sanitizeAuditLabel(input.unavailableDependency)

  const candidate = {
    ...envelope,
    event_type: 'household.degraded.refused' as const,
    outcome: 'degraded_refused' as const,
    deciding_control: input.decidingControl,
    reason_code: input.reasonCode,
    operation_id: operationId,
    action,
    resource,
    outage_mode: input.outageMode,
    declared_degraded_class: input.declaredDegradedClass,
    effective_degraded_posture: 'FAIL_CLOSED' as const,
    unavailable_dependency: unavailableDependency,
  }
  assertEventContainsNoSecrets(candidate)
  return parseWithAuditError(HouseholdDegradedRefusedEvent, candidate)
}

/**
 * Stateful per-request audit trace builder sharing one `correlation_id`,
 * `request_id`, `principal`, and optional `agent_provenance`, and automatically
 * chaining `causation_id` across request authentication -> authorization
 * decision -> entity read -> degraded/normalized outcome events.
 */
export class HouseholdAuditTrace {
  public readonly requestId: string
  public readonly correlationId: string
  public readonly principal: HouseholdPrincipalT
  public readonly agentProvenance: AgentRunProvenanceT | undefined

  private readonly factory: HouseholdAuditEventFactory
  private lastEventId: string | undefined

  public constructor(factory: HouseholdAuditEventFactory, init: AuditTraceInit) {
    assertNoPrototypePollutionKeys(init, 'traceInit')
    this.factory = factory
    this.requestId = assertSafeAuditIdentifier(init.requestId, 'traceInit.requestId')
    this.correlationId = assertSafeAuditIdentifier(init.correlationId, 'traceInit.correlationId')
    this.lastEventId =
      init.initialCausationId !== undefined
        ? assertSafeAuditIdentifier(init.initialCausationId, 'traceInit.initialCausationId')
        : undefined
    this.principal = pickHouseholdPrincipal(init.principal)
    this.agentProvenance =
      init.agentProvenance !== undefined ? pickAgentProvenance(init.agentProvenance) : undefined
  }

  public get currentCausationId(): string | undefined {
    return this.lastEventId
  }

  private sharedEnvelope(
    causationIdOverride?: string,
    boundary?: AuditBoundaryT,
    unavailableDependency?: string,
    occurredAt?: Date | string,
    eventId?: string,
  ): AuditEnvelopeInput {
    const causationId = causationIdOverride ?? this.lastEventId
    return {
      requestId: this.requestId,
      correlationId: this.correlationId,
      ...(causationId !== undefined ? { causationId } : {}),
      principal: this.principal,
      ...(this.agentProvenance !== undefined ? { agentProvenance: this.agentProvenance } : {}),
      ...(boundary !== undefined ? { boundary } : {}),
      ...(unavailableDependency !== undefined ? { unavailableDependency } : {}),
      ...(occurredAt !== undefined ? { occurredAt } : {}),
      ...(eventId !== undefined ? { eventId } : {}),
    }
  }

  public authnSucceeded(
    input: {
      readonly boundary?: AuditBoundaryT
      readonly causationId?: string
      readonly occurredAt?: Date | string
      readonly eventId?: string
    } = {},
  ): HouseholdAuthnSucceededEventT {
    assertNoPrototypePollutionKeys(input, 'authnSucceeded', { allowDateInstances: true })
    const event = this.factory.buildAuthnSucceeded(
      this.sharedEnvelope(
        input.causationId,
        input.boundary,
        undefined,
        input.occurredAt,
        input.eventId,
      ),
    )
    this.lastEventId = event.event_id
    return event
  }

  public authnFailed(input: {
    readonly reasonCode: AuthorizationReasonCodeT
    readonly boundary?: AuditBoundaryT
    readonly unavailableDependency?: string
    readonly causationId?: string
    readonly occurredAt?: Date | string
    readonly eventId?: string
  }): HouseholdAuthnFailedEventT {
    assertNoPrototypePollutionKeys(input, 'authnFailed', { allowDateInstances: true })
    const event = this.factory.buildAuthnFailed({
      ...this.sharedEnvelope(
        input.causationId,
        input.boundary,
        input.unavailableDependency,
        input.occurredAt,
        input.eventId,
      ),
      reasonCode: input.reasonCode,
    })
    this.lastEventId = event.event_id
    return event
  }

  public authzDecided(input: {
    readonly outcome: 'permitted' | 'denied' | 'indeterminate'
    readonly decidingControl: DecidingControlT
    readonly reasonCode: AuthorizationReasonCodeT
    readonly decisionId: string
    readonly action: ActionCapabilityT
    readonly resource: HouseholdResourceRefT
    readonly policyModelVersion?: string
    readonly boundary?: AuditBoundaryT
    readonly unavailableDependency?: string
    readonly causationId?: string
    readonly occurredAt?: Date | string
    readonly eventId?: string
  }): HouseholdAuthzDecidedEventT {
    assertNoPrototypePollutionKeys(input, 'authzDecided', { allowDateInstances: true })
    const event = this.factory.buildAuthzDecided({
      ...this.sharedEnvelope(
        input.causationId,
        input.boundary,
        input.unavailableDependency,
        input.occurredAt,
        input.eventId,
      ),
      outcome: input.outcome,
      decidingControl: input.decidingControl,
      reasonCode: input.reasonCode,
      decisionId: input.decisionId,
      action: input.action,
      resource: input.resource,
      ...(input.policyModelVersion !== undefined
        ? { policyModelVersion: input.policyModelVersion }
        : {}),
    })
    this.lastEventId = event.event_id
    return event
  }

  public bindingFailure(input: {
    readonly decisionId: string
    readonly expectedAction: ActionCapabilityT
    readonly observedAction: ActionCapabilityT
    readonly expectedResourceId: PlatformResourceIdT
    readonly observedResourceId: PlatformResourceIdT
    readonly mismatchKind: BindingMismatchKindT
    readonly policyModelVersion?: string
    readonly decidingControl?: DecidingControlT
    readonly reasonCode?: AuthorizationReasonCodeT
    readonly boundary?: AuditBoundaryT
    readonly causationId?: string
    readonly occurredAt?: Date | string
    readonly eventId?: string
  }): HouseholdBindingFailureEventT {
    assertNoPrototypePollutionKeys(input, 'bindingFailure', { allowDateInstances: true })
    const event = this.factory.buildBindingFailure({
      ...this.sharedEnvelope(
        input.causationId,
        input.boundary,
        undefined,
        input.occurredAt,
        input.eventId,
      ),
      decisionId: input.decisionId,
      expectedAction: input.expectedAction,
      observedAction: input.observedAction,
      expectedResourceId: input.expectedResourceId,
      observedResourceId: input.observedResourceId,
      mismatchKind: input.mismatchKind,
      ...(input.policyModelVersion !== undefined
        ? { policyModelVersion: input.policyModelVersion }
        : {}),
      ...(input.decidingControl !== undefined ? { decidingControl: input.decidingControl } : {}),
      ...(input.reasonCode !== undefined ? { reasonCode: input.reasonCode } : {}),
    })
    this.lastEventId = event.event_id
    return event
  }

  public stateRead(input: {
    readonly operationId: string
    readonly resource: HouseholdResourceRefT
    readonly stateOutcome: StateOutcomeKindT
    readonly freshnessStatus?: StateFreshnessStatusT
    readonly decisionId?: string
    readonly decidingControl?: DecidingControlT
    readonly reasonCode?: AuthorizationReasonCodeT
    readonly boundary?: AuditBoundaryT
    readonly unavailableDependency?: string
    readonly causationId?: string
    readonly occurredAt?: Date | string
    readonly eventId?: string
  }): HouseholdStateReadEventT {
    assertNoPrototypePollutionKeys(input, 'stateRead', { allowDateInstances: true })
    const event = this.factory.buildStateRead({
      ...this.sharedEnvelope(
        input.causationId,
        input.boundary,
        input.unavailableDependency,
        input.occurredAt,
        input.eventId,
      ),
      operationId: input.operationId,
      resource: input.resource,
      stateOutcome: input.stateOutcome,
      ...(input.freshnessStatus !== undefined ? { freshnessStatus: input.freshnessStatus } : {}),
      ...(input.decisionId !== undefined ? { decisionId: input.decisionId } : {}),
      ...(input.decidingControl !== undefined ? { decidingControl: input.decidingControl } : {}),
      ...(input.reasonCode !== undefined ? { reasonCode: input.reasonCode } : {}),
    })
    this.lastEventId = event.event_id
    return event
  }

  public degradedRefused(input: {
    readonly decidingControl: DecidingControlT
    readonly reasonCode: AuthorizationReasonCodeT
    readonly operationId: string
    readonly action: ActionCapabilityT
    readonly resource: HouseholdResourceRefT
    readonly outageMode: OutageModeT
    readonly declaredDegradedClass: DegradedModeClassT
    readonly unavailableDependency: string
    readonly boundary?: AuditBoundaryT
    readonly causationId?: string
    readonly occurredAt?: Date | string
    readonly eventId?: string
  }): HouseholdDegradedRefusedEventT {
    assertNoPrototypePollutionKeys(input, 'degradedRefused', { allowDateInstances: true })
    const event = this.factory.buildDegradedRefused({
      ...this.sharedEnvelope(
        input.causationId,
        input.boundary,
        input.unavailableDependency,
        input.occurredAt,
        input.eventId,
      ),
      decidingControl: input.decidingControl,
      reasonCode: input.reasonCode,
      operationId: input.operationId,
      action: input.action,
      resource: input.resource,
      outageMode: input.outageMode,
      declaredDegradedClass: input.declaredDegradedClass,
      unavailableDependency: input.unavailableDependency,
    })
    this.lastEventId = event.event_id
    return event
  }
}

/**
 * Injectable-clock, injectable-ID factory for validated household audit events
 * and correlated request audit traces.
 */
export class HouseholdAuditEventFactory {
  private readonly options: HouseholdAuditFactoryOptions

  public constructor(options: HouseholdAuditFactoryOptions = {}) {
    this.options = {
      clock: options.clock ?? (() => new Date().toISOString()),
      generateEventId: options.generateEventId ?? createMonotonicEventIdGenerator('evt'),
    }
  }

  public startTrace(init: AuditTraceInit): HouseholdAuditTrace {
    return new HouseholdAuditTrace(this, init)
  }

  public buildAuthnSucceeded(input: AuthnSucceededAuditInput): HouseholdAuthnSucceededEventT {
    return buildAuthnSucceededEvent(input, this.options)
  }

  public buildAuthnFailed(input: AuthnFailedAuditInput): HouseholdAuthnFailedEventT {
    return buildAuthnFailedEvent(input, this.options)
  }

  public buildAuthzDecided(input: AuthzDecidedAuditInput): HouseholdAuthzDecidedEventT {
    return buildAuthzDecidedEvent(input, this.options)
  }

  public buildAuthzDecisionFromContract(
    input: AuthzDecisionContractAuditInput,
  ): HouseholdAuthzDecidedEventT {
    return buildAuthzDecisionFromContract(input, this.options)
  }

  public buildBindingFailure(input: BindingFailureAuditInput): HouseholdBindingFailureEventT {
    return buildBindingFailureEvent(input, this.options)
  }

  public buildStateRead(input: StateReadAuditInput): HouseholdStateReadEventT {
    return buildStateReadEvent(input, this.options)
  }

  public buildDegradedRefused(input: DegradedRefusedAuditInput): HouseholdDegradedRefusedEventT {
    return buildDegradedRefusedEvent(input, this.options)
  }
}
