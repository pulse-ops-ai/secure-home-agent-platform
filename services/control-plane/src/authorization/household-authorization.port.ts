/**
 * Contract-aligned Household Authorization Port, strict payload-free request
 * guard, fail-closed bootstrap implementation, and typed audit integration seam
 * (Issue #33, ADR-0004, ADR-0005, ADR-0008, ADR-0009).
 *
 * Strictly consumes `@secure-home/contracts`'s `AuthorizationDecisionRequest`
 * and returns strictly validated `AuthorizationDecision` outcomes (`permit` |
 * `deny` | fail-closed `indeterminate`). Structurally rejects any request body,
 * household payload, device command, credential field, or prototype key BEFORE
 * reaching any authorization evaluator.
 */
import { randomUUID } from 'node:crypto'
import { Inject, Injectable, Optional } from '@nestjs/common'
import {
  type ActionCapabilityT,
  AUTHORIZATION_DECISION_ID,
  AUTHORIZATION_DECISION_VERSION,
  AuthorizationDecision,
  AuthorizationDecisionRequest,
  type AuthorizationDecisionRequestT,
  type AuthorizationDecisionT,
  type AuthorizationIndeterminateDecisionT,
  type AuthorizationPermitDecisionT,
  type AuthorizationReasonCodeT,
  type DecidingControlT,
  type HouseholdPrincipalT,
  type HouseholdResourceRefT,
} from '@secure-home/contracts'
import { type AgentRunProvenanceT, type AuditBoundaryT } from '@secure-home/events'

import {
  type AuditClock,
  type AuditEventIdGenerator,
  type AuditOutcome,
  type AuditPort,
  type AuditRecordResult,
  HOUSEHOLD_AUDIT_TOKENS,
  HouseholdAuditEventFactory,
  type HouseholdAuditSink,
  type HouseholdAuditTrace,
} from '../audit/index.js'
import { CONTROL_PLANE_TOKENS } from '../tokens.js'
import { HOUSEHOLD_AUTHORIZATION_MODEL_VERSION, parseStrictIsoTimestampMs } from './model.js'

export const POLICY_DECISION_POINT_DEPENDENCY = 'policy-decision-point' as const

export interface HouseholdAuthorizationValidationIssue {
  readonly code:
    | 'invalid_request_shape'
    | 'prototype_key_forbidden'
    | 'forbidden_payload_field'
    | 'credential_field_forbidden'
    | 'invalid_principal_identifier'
    | 'invalid_timestamp'
    | 'schema_violation'
  readonly path: string
  readonly message: string
}

export class HouseholdAuthorizationValidationError extends Error {
  public readonly issues: readonly HouseholdAuthorizationValidationIssue[]

  public constructor(message: string, issues: readonly HouseholdAuthorizationValidationIssue[]) {
    super(message)
    this.name = 'HouseholdAuthorizationValidationError'
    this.issues = Object.freeze(issues.map((issue) => Object.freeze({ ...issue })))
  }
}

const PROTOTYPE_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])

const FORBIDDEN_PAYLOAD_KEYS: ReadonlySet<string> = new Set([
  'body',
  'payload',
  'request_body',
  'household_payload',
  'command',
  'device_command',
  'service_data',
  'raw_request',
  'state',
  'attributes',
  'telemetry',
  'parameters',
  'args',
])

const FORBIDDEN_CREDENTIAL_TOKENS: ReadonlySet<string> = new Set([
  'token',
  'tokens',
  'access_token',
  'accesstoken',
  'refresh_token',
  'refreshtoken',
  'id_token',
  'idtoken',
  'session_token',
  'sessiontoken',
  'password',
  'passwd',
  'pwd',
  'passphrase',
  'secret',
  'secrets',
  'client_secret',
  'clientsecret',
  'api_key',
  'apikey',
  'access_key',
  'accesskey',
  'authorization',
  'cookie',
  'cookies',
  'private_key',
  'privatekey',
  'credential',
  'credentials',
  'bearer',
  'jwt',
  'oauth',
])

const PRINCIPAL_CONTROL_OR_WHITESPACE_RE = /[\u0000-\u0020\u007f]/

/**
 * Linear-time key normalizer matching `topology/schema.ts` (handles acronyms
 * such as `APIKey` -> `api_key`, `deviceCommand` -> `device_command`, and
 * hyphen/space separators without polynomial regex backtracking).
 */
function splitKeyToSnakeCase(key: string): string {
  const raw = key
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .toLowerCase()
  let start = 0
  let end = raw.length
  while (start < end && raw.charCodeAt(start) === 95) start += 1
  while (end > start && raw.charCodeAt(end - 1) === 95) end -= 1
  return raw.slice(start, end)
}

function isForbiddenCredentialKey(key: string): boolean {
  const snake = splitKeyToSnakeCase(key)
  const compact = snake.replace(/_/g, '')
  if (FORBIDDEN_CREDENTIAL_TOKENS.has(snake) || FORBIDDEN_CREDENTIAL_TOKENS.has(compact)) {
    return true
  }
  const tokens = snake.split('_').filter((part) => part.length > 0)
  for (const token of tokens) {
    if (FORBIDDEN_CREDENTIAL_TOKENS.has(token)) {
      return true
    }
  }
  return false
}

function inspectRawObject(
  value: unknown,
  path: string,
  issues: HouseholdAuthorizationValidationIssue[],
  ancestors: WeakSet<object>,
  verified: WeakSet<object>,
): void {
  if (value === null || typeof value !== 'object') {
    return
  }
  if (ancestors.has(value)) {
    issues.push({
      code: 'invalid_request_shape',
      path: path.length === 0 ? '$' : path,
      message: 'Circular reference is not permitted in AuthorizationDecisionRequest',
    })
    return
  }
  if (verified.has(value)) {
    return
  }

  ancestors.add(value)
  try {
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i += 1) {
        inspectRawObject(value[i], `${path}[${i}]`, issues, ancestors, verified)
      }
      verified.add(value)
      return
    }

    const proto: unknown = Object.getPrototypeOf(value)
    if (proto !== Object.prototype && proto !== null) {
      issues.push({
        code: 'invalid_request_shape',
        path: path.length === 0 ? '$' : path,
        message: 'Non-plain object prototype is not permitted in AuthorizationDecisionRequest',
      })
      return
    }

    const record = value as Record<string, unknown>
    // Inspect ALL own property names (including non-enumerable keys).
    for (const key of Object.getOwnPropertyNames(record)) {
      const fieldPath = path.length === 0 ? key : `${path}.${key}`
      if (PROTOTYPE_KEYS.has(key)) {
        issues.push({
          code: 'prototype_key_forbidden',
          path: fieldPath,
          message: `Prototype-pollution key "${key}" is forbidden in AuthorizationDecisionRequest`,
        })
        continue
      }
      if (isForbiddenCredentialKey(key)) {
        issues.push({
          code: 'credential_field_forbidden',
          path: fieldPath,
          message: `Credential field "${key}" must never cross the authorization boundary (ADR-0008 §2)`,
        })
        continue
      }
      const normalized = splitKeyToSnakeCase(key)
      if (FORBIDDEN_PAYLOAD_KEYS.has(normalized)) {
        issues.push({
          code: 'forbidden_payload_field',
          path: fieldPath,
          message: `Request body, household payload, or device command field "${key}" must never cross the authorization boundary (ADR-0008 §2)`,
        })
        continue
      }
      inspectRawObject(record[key], fieldPath, issues, ancestors, verified)
    }
    verified.add(value)
  } finally {
    ancestors.delete(value)
  }
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      deepFreeze(item)
    }
    return Object.freeze(value)
  }
  for (const val of Object.values(value as Record<string, unknown>)) {
    deepFreeze(val)
  }
  return Object.freeze(value)
}

/**
 * Strictly validates an untrusted authorization request input against
 * `@secure-home/contracts`'s `AuthorizationDecisionRequest` while structurally
 * rejecting prototype keys, credential fields, request bodies, household
 * payloads, and device commands BEFORE any authorization evaluator runs.
 */
export function validateHouseholdAuthorizationRequest(
  input: unknown,
): AuthorizationDecisionRequestT {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new HouseholdAuthorizationValidationError(
      'AuthorizationDecisionRequest must be a plain object',
      [
        {
          code: 'invalid_request_shape',
          path: '$',
          message: 'AuthorizationDecisionRequest must be a non-null plain object',
        },
      ],
    )
  }

  const preIssues: HouseholdAuthorizationValidationIssue[] = []
  inspectRawObject(input, '', preIssues, new WeakSet<object>(), new WeakSet<object>())
  if (preIssues.length > 0) {
    throw new HouseholdAuthorizationValidationError(
      `AuthorizationDecisionRequest rejected with ${preIssues.length} structural security violation(s): ${preIssues[0]?.message ?? ''}`,
      preIssues,
    )
  }

  const parsed = AuthorizationDecisionRequest.safeParse(input)
  if (!parsed.success) {
    const schemaIssues: HouseholdAuthorizationValidationIssue[] = parsed.error.issues.map(
      (issue) => ({
        code: 'schema_violation',
        path: issue.path.length > 0 ? issue.path.join('.') : '$',
        message: issue.message,
      }),
    )
    throw new HouseholdAuthorizationValidationError(
      `AuthorizationDecisionRequest failed contract validation: ${schemaIssues[0]?.message ?? 'invalid request'}`,
      schemaIssues,
    )
  }

  const postIssues: HouseholdAuthorizationValidationIssue[] = []
  if (PRINCIPAL_CONTROL_OR_WHITESPACE_RE.test(parsed.data.principal.sub)) {
    postIssues.push({
      code: 'invalid_principal_identifier',
      path: 'principal.sub',
      message: 'principal.sub must not contain whitespace or control characters',
    })
  }
  if (
    parsed.data.principal.acting.kind === 'delegated' &&
    PRINCIPAL_CONTROL_OR_WHITESPACE_RE.test(parsed.data.principal.acting.sub)
  ) {
    postIssues.push({
      code: 'invalid_principal_identifier',
      path: 'principal.acting.sub',
      message: 'principal.acting.sub must not contain whitespace or control characters',
    })
  }

  const requestedMs = parseStrictIsoTimestampMs(parsed.data.requested_at)
  if (requestedMs === undefined) {
    postIssues.push({
      code: 'invalid_timestamp',
      path: 'requested_at',
      message: 'requested_at must be a valid calendar-accurate ISO-8601 UTC/offset timestamp',
    })
  }

  if (postIssues.length > 0) {
    throw new HouseholdAuthorizationValidationError(
      `AuthorizationDecisionRequest failed semantic validation: ${postIssues[0]?.message ?? 'invalid request'}`,
      postIssues,
    )
  }

  return deepFreeze(structuredClone(parsed.data))
}

/**
 * Strictly validates and freezes an outgoing `@secure-home/contracts`
 * `AuthorizationDecision`.
 */
export function finalizeAuthorizationDecision(
  decision: AuthorizationDecisionT,
): AuthorizationDecisionT {
  const validated = AuthorizationDecision.parse(decision)
  return deepFreeze(validated)
}

/**
 * Fail-closed permit guard (ADR-0008 §7, ADR-0009).
 *
 * Only an explicit `verdict === 'permit'` grants access. Both `'deny'` and
 * `'indeterminate'` ALWAYS return `false`.
 */
export function isHouseholdAuthorizationPermit(
  decision: AuthorizationDecisionT,
): decision is AuthorizationPermitDecisionT {
  return decision.verdict === 'permit'
}

export function isHouseholdAuthorizationIndeterminate(
  decision: AuthorizationDecisionT,
): decision is AuthorizationIndeterminateDecisionT {
  return decision.verdict === 'indeterminate'
}

/**
 * Typed audit record emitted on every household authorization decision.
 *
 * Intentionally aligned 1-to-1 with BOTH the current bootstrap `AuditPort` AND
 * `@secure-home/events`'s `HouseholdAuthzDecidedEvent` (Track 3 #163) without
 * taking an external runtime dependency.
 */
export interface AuthorizationAuditEntry {
  readonly eventType: 'household.authz.decided'
  readonly boundary: 'policy_decision_point'
  readonly outcome: 'permitted' | 'denied' | 'indeterminate'
  readonly decisionId: string
  readonly requestId: string
  readonly correlationId: string
  readonly causationId?: string
  readonly principal: HouseholdPrincipalT
  readonly action: ActionCapabilityT
  readonly resource: HouseholdResourceRefT
  readonly decidingControl: DecidingControlT
  readonly reasonCode: AuthorizationReasonCodeT
  readonly policyModelVersion?: string
  readonly unavailableDependency?: string
  readonly decidedAt: string
  readonly expiresAt: string
  readonly request: AuthorizationDecisionRequestT
  readonly decision: AuthorizationDecisionT
}

/**
 * Typed audit hook consumed by every `HouseholdAuthorizationPort`.
 *
 * Implementations MUST propagate persistence/sink errors (never swallow them),
 * because silently dropping an audit record for a sensitive decision violates
 * ADR-0005 and ADR-0009.
 */
export interface AuthorizationAuditRecorder {
  recordDecision(entry: AuthorizationAuditEntry): Promise<void>
}

export function buildAuthorizationAuditEntry(
  request: AuthorizationDecisionRequestT,
  decision: AuthorizationDecisionT,
): AuthorizationAuditEntry {
  const outcome: AuthorizationAuditEntry['outcome'] =
    decision.verdict === 'permit'
      ? 'permitted'
      : decision.verdict === 'deny'
        ? 'denied'
        : 'indeterminate'

  const unavailableDependency =
    decision.verdict === 'indeterminate'
      ? decision.unavailable_dependency
      : decision.verdict === 'deny'
        ? decision.unavailable_dependency
        : undefined

  return Object.freeze({
    eventType: 'household.authz.decided' as const,
    boundary: 'policy_decision_point' as const,
    outcome,
    decisionId: decision.decision_id,
    requestId: request.correlation.request_id,
    correlationId: request.correlation.correlation_id,
    ...(request.correlation.causation_id !== undefined
      ? { causationId: request.correlation.causation_id }
      : {}),
    principal: request.principal,
    action: request.action,
    resource: request.resource,
    decidingControl: decision.deciding_control,
    reasonCode: decision.reason_code,
    ...(decision.policy_model_version !== undefined
      ? { policyModelVersion: decision.policy_model_version }
      : {}),
    ...(unavailableDependency !== undefined ? { unavailableDependency } : {}),
    decidedAt: decision.decided_at,
    expiresAt: decision.expires_at,
    request,
    decision,
  })
}

/**
 * Adapts the control plane's existing `AuditPort` to `AuthorizationAuditRecorder`.
 */
export function createAuditPortAuthorizationRecorder(
  auditPort: AuditPort,
): AuthorizationAuditRecorder {
  return {
    async recordDecision(entry: AuthorizationAuditEntry): Promise<void> {
      const auditOutcome: AuditOutcome =
        entry.outcome === 'permitted'
          ? 'permit'
          : entry.outcome === 'denied'
            ? 'deny'
            : 'indeterminate'
      const eventName =
        entry.outcome === 'permitted'
          ? 'control_plane.authorization.permitted'
          : entry.outcome === 'denied'
            ? 'control_plane.authorization.denied'
            : 'control_plane.authorization.indeterminate'

      const versionTag = entry.policyModelVersion ?? 'unknown'
      await auditPort.record({
        eventName,
        boundary: 'B5',
        outcome: auditOutcome,
        decidingControl: entry.decidingControl,
        reasonCode: entry.reasonCode,
        correlationId: entry.correlationId,
        ...(entry.causationId !== undefined ? { causationId: entry.causationId } : {}),
        principalSub: entry.principal.sub,
        principalType: entry.principal.principal_type,
        actor: entry.principal.acting,
        action: entry.action,
        resource: entry.resource.id,
        sensitivity: entry.resource.sensitivity,
        ...(entry.unavailableDependency !== undefined
          ? { unavailableDependency: entry.unavailableDependency }
          : {}),
        detail: `decision_id=${entry.decisionId} request_id=${entry.requestId} policy_model_version=${versionTag}`,
      })
    },
  }
}

export interface HouseholdAuditSinkRecorderOptions {
  /**
   * Audit boundary tag recorded on each emitted `household.authz.decided`
   * event (defaults to `entry.boundary`, `'policy_decision_point'`).
   */
  readonly boundary?: AuditBoundaryT
  /**
   * Optional agent run provenance (`run_id` + `profile`) attached to
   * agent-initiated authorization audit events (ADR-0004, ADR-0006).
   */
  readonly agentProvenance?:
    AgentRunProvenanceT | ((entry: AuthorizationAuditEntry) => AgentRunProvenanceT | undefined)
  /**
   * Optional per-decision `causation_id` override (otherwise derived from the
   * active `HouseholdAuditTrace` or `entry.decision.correlation.causation_id`).
   */
  readonly causationId?: string | ((entry: AuthorizationAuditEntry) => string | undefined)
  /**
   * Optional per-request `HouseholdAuditTrace` (or dynamic resolver) to chain
   * `causation_id` across `authn` -> `authz.decided` -> `state.read`.
   */
  readonly trace?:
    HouseholdAuditTrace | ((entry: AuthorizationAuditEntry) => HouseholdAuditTrace | undefined)
  /**
   * Optional pre-configured `HouseholdAuditEventFactory` (monotonic IDs / clock).
   */
  readonly factory?: HouseholdAuditEventFactory
  readonly clock?: AuditClock
  readonly generateEventId?: AuditEventIdGenerator
  /**
   * Optional observer invoked after `sink.record(event)` succeeds, enabling
   * callers to surface explicit `audit.buffered` degradation warnings
   * (`result.status === 'buffered'`) per ADR-0009.
   */
  readonly onRecorded?: (result: AuditRecordResult, entry: AuthorizationAuditEntry) => void
}

function principalsMatch(a: HouseholdPrincipalT, b: HouseholdPrincipalT): boolean {
  if (a.sub !== b.sub || a.principal_type !== b.principal_type || a.acting.kind !== b.acting.kind) {
    return false
  }
  if (a.acting.kind === 'delegated' && b.acting.kind === 'delegated') {
    return a.acting.sub === b.acting.sub
  }
  return true
}

/**
 * Adapts a typed `#163` `HouseholdAuditSink` (such as
 * `InMemoryHouseholdAuditSink` or `BufferedHouseholdAuditSink`) to
 * `AuthorizationAuditRecorder`, emitting schema-validated
 * `@secure-home/events` `household.authz.decided` events for every `permit`,
 * `deny`, and fail-closed `indeterminate` decision.
 *
 * Sink failures (including `AuditSinkUnavailableError` and
 * `AuditBufferOverflowError`) propagate fail-closed without swallowing.
 */
export function createHouseholdAuditSinkAuthorizationRecorder(
  sink: HouseholdAuditSink,
  options: HouseholdAuditSinkRecorderOptions = {},
): AuthorizationAuditRecorder {
  const factory =
    options.factory ??
    new HouseholdAuditEventFactory({
      ...(options.clock !== undefined ? { clock: options.clock } : {}),
      ...(options.generateEventId !== undefined
        ? { generateEventId: options.generateEventId }
        : {}),
    })

  return {
    async recordDecision(entry: AuthorizationAuditEntry): Promise<void> {
      const trace = typeof options.trace === 'function' ? options.trace(entry) : options.trace
      const causationIdOverride =
        typeof options.causationId === 'function' ? options.causationId(entry) : options.causationId
      const agentProvenance =
        typeof options.agentProvenance === 'function'
          ? options.agentProvenance(entry)
          : options.agentProvenance

      const boundary = options.boundary ?? entry.boundary

      let event
      if (trace !== undefined) {
        if (
          trace.correlationId !== entry.correlationId ||
          trace.requestId !== entry.requestId ||
          !principalsMatch(trace.principal, entry.principal)
        ) {
          throw new Error(
            'HouseholdAuditTrace correlation/principal context does not match authorization decision',
          )
        }
        const effectiveCausationId =
          causationIdOverride ??
          (trace.currentCausationId === undefined ? entry.causationId : undefined)
        event = trace.authzDecided({
          outcome: entry.outcome,
          decidingControl: entry.decidingControl,
          reasonCode: entry.reasonCode,
          decisionId: entry.decisionId,
          action: entry.action,
          resource: entry.resource,
          boundary,
          occurredAt: entry.decidedAt,
          ...(entry.policyModelVersion !== undefined
            ? { policyModelVersion: entry.policyModelVersion }
            : {}),
          ...(entry.unavailableDependency !== undefined
            ? { unavailableDependency: entry.unavailableDependency }
            : {}),
          ...(effectiveCausationId !== undefined ? { causationId: effectiveCausationId } : {}),
        })
      } else {
        event = factory.buildAuthzDecisionFromContract({
          boundary,
          principal: entry.principal,
          ...(agentProvenance !== undefined ? { agentProvenance } : {}),
          action: entry.action,
          resource: entry.resource,
          decision: entry.decision,
          occurredAt: entry.decidedAt,
          ...(causationIdOverride !== undefined ? { causationIdOverride } : {}),
        })
      }

      const result = await sink.record(event)
      options.onRecorded?.(result, entry)
    },
  }
}

/**
 * Convenience helper binding a single per-request `HouseholdAuditTrace` and
 * `HouseholdAuditSink` into an `AuthorizationAuditRecorder` so authorization
 * decisions chain causally from prior authentication events into subsequent
 * state-read or degraded-refusal audit records.
 */
export function createTraceAuthorizationAuditRecorder(
  sink: HouseholdAuditSink,
  trace: HouseholdAuditTrace,
  options: Omit<HouseholdAuditSinkRecorderOptions, 'trace'> = {},
): AuthorizationAuditRecorder {
  return createHouseholdAuditSinkAuthorizationRecorder(sink, {
    ...options,
    trace,
  })
}

/**
 * Composes multiple `AuthorizationAuditRecorder`s sequentially (for example,
 * bridging both bootstrap `AuditPort` and `#163`'s `HouseholdAuditSink`),
 * propagating any sink error immediately.
 */
export function createCompositeAuthorizationAuditRecorder(
  recorders: readonly AuthorizationAuditRecorder[],
): AuthorizationAuditRecorder {
  const snapshot = [...recorders]
  return {
    async recordDecision(entry: AuthorizationAuditEntry): Promise<void> {
      for (const recorder of snapshot) {
        await recorder.recordDecision(entry)
      }
    },
  }
}

/**
 * Deterministic in-memory `AuthorizationAuditRecorder` for offline tests and
 * policy-scenario suites.
 */
export class InMemoryAuthorizationAuditRecorder implements AuthorizationAuditRecorder {
  private readonly entries: AuthorizationAuditEntry[] = []

  public recordDecision(entry: AuthorizationAuditEntry): Promise<void> {
    this.entries.push(entry)
    return Promise.resolve()
  }

  public listEntries(): readonly AuthorizationAuditEntry[] {
    return [...this.entries]
  }
}

/**
 * Contract-aligned Household Authorization Port (Issue #33, ADR-0008).
 */
export interface HouseholdAuthorizationPort {
  readonly configured: boolean
  readonly policyModelVersion: string
  readonly unresolvedDecisions: readonly string[]
  authorize(request: AuthorizationDecisionRequestT): Promise<AuthorizationDecisionT>
}

export interface FailClosedHouseholdAuthorizationOptions {
  readonly auditRecorder: AuthorizationAuditRecorder
  readonly clock?: () => Date
  readonly policyModelVersion?: string
}

async function evaluateFailClosedDecision(
  rawRequest: AuthorizationDecisionRequestT,
  auditRecorder: AuthorizationAuditRecorder,
  clock: () => Date,
  policyModelVersion: string,
): Promise<AuthorizationDecisionT> {
  const validated = validateHouseholdAuthorizationRequest(rawRequest)
  const nowIso = clock().toISOString()

  const decision = finalizeAuthorizationDecision({
    contract_id: AUTHORIZATION_DECISION_ID,
    contract_version: AUTHORIZATION_DECISION_VERSION,
    decision_id: `dec-${randomUUID()}`,
    correlation: validated.correlation,
    verdict: 'indeterminate',
    deciding_control: 'authorization',
    reason_code: 'dependency_unavailable',
    policy_model_version: policyModelVersion,
    unavailable_dependency: POLICY_DECISION_POINT_DEPENDENCY,
    detail:
      'Household authorization PDP is not configured in the default control-plane bootstrap (blocked on U1/U8/U9); failing closed.',
    decided_at: nowIso,
    expires_at: nowIso,
  })

  await auditRecorder.recordDecision(buildAuthorizationAuditEntry(validated, decision))
  return decision
}

/**
 * Constructs a fail-closed `HouseholdAuthorizationPort` wired to any typed
 * `AuthorizationAuditRecorder` (e.g., `AuditPort` adapter or Track 3's
 * `HouseholdAuditSink`).
 */
export function createFailClosedHouseholdAuthorizationPort(
  options: FailClosedHouseholdAuthorizationOptions,
): HouseholdAuthorizationPort {
  const policyModelVersion = options.policyModelVersion ?? HOUSEHOLD_AUTHORIZATION_MODEL_VERSION
  const clock = options.clock ?? (() => new Date())
  const unresolvedDecisions = Object.freeze(['U1', 'U8', 'U9'])

  return {
    configured: false,
    policyModelVersion,
    unresolvedDecisions,
    authorize(request: AuthorizationDecisionRequestT): Promise<AuthorizationDecisionT> {
      return evaluateFailClosedDecision(request, options.auditRecorder, clock, policyModelVersion)
    },
  }
}

/**
 * Default fail-closed `HouseholdAuthorizationPort` bound into the control-plane
 * bootstrap shell (Issue #33, ADR-0008 §7, ADR-0009).
 *
 * Returns a contract-validated `indeterminate` decision naming
 * `unavailable_dependency: "policy-decision-point"` for every valid request and
 * audits every decision before returning. Structurally invalid or
 * payload-bearing requests fail closed before evaluation.
 */
@Injectable()
export class FailClosedHouseholdAuthorizationPort implements HouseholdAuthorizationPort {
  public readonly configured = false
  public readonly policyModelVersion = HOUSEHOLD_AUTHORIZATION_MODEL_VERSION
  public readonly unresolvedDecisions: readonly string[] = Object.freeze(['U1', 'U8', 'U9'])
  private readonly auditRecorder: AuthorizationAuditRecorder
  private readonly clock: () => Date

  public constructor(
    @Inject(CONTROL_PLANE_TOKENS.auditPort) auditPort: AuditPort,
    @Optional() @Inject(HOUSEHOLD_AUDIT_TOKENS.sink) householdAuditSink?: HouseholdAuditSink,
  ) {
    const legacyRecorder = createAuditPortAuthorizationRecorder(auditPort)
    this.auditRecorder =
      householdAuditSink !== undefined
        ? createCompositeAuthorizationAuditRecorder([
            legacyRecorder,
            createHouseholdAuditSinkAuthorizationRecorder(householdAuditSink),
          ])
        : legacyRecorder
    this.clock = () => new Date()
  }

  public authorize(request: AuthorizationDecisionRequestT): Promise<AuthorizationDecisionT> {
    return evaluateFailClosedDecision(
      request,
      this.auditRecorder,
      this.clock,
      this.policyModelVersion,
    )
  }
}
