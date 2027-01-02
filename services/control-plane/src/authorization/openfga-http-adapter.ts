/**
 * Opt-in real-HTTP OpenFGA `HouseholdAuthorizationPort` adapter using Node 24
 * built-in `fetch` (ZERO `@openfga/sdk` dependency; Stage B voice vertical slice).
 *
 * Security invariants:
 * - Strictly enforces `validateHouseholdAuthorizationRequest()` BEFORE any
 *   outbound HTTP request so request bodies, household payloads, device
 *   commands, credentials, and prototype keys never cross B5.
 * - Sends real HTTP `POST {baseUrl}/stores/{storeId}/check` with pinned
 *   `authorization_model_id` and `tuple_key` (+ `context.requested_at` for
 *   time-bounded `not_expired` evaluation).
 * - Enforces exact 3-step delegated agent authorization (`agent#can_act_for`,
 *   `capability_class#can_invoke_*`, actor permission on target resource) and
 *   unconditional autonomous-agent denial on `household-sensitive`, `high-risk`,
 *   and actuation operations.
 * - Fails closed with `verdict: 'indeterminate'`,
 *   `unavailable_dependency: 'policy-decision-point'` on network failure,
 *   timeout, HTTP non-2xx, invalid JSON, or pinned model-ID mismatch.
 * - Always emits the mandatory B5 audit record before returning.
 * - Zero authorization decision caching (U9) and zero ambient `process.env` reads.
 */
import { randomUUID } from 'node:crypto'
import {
  AUTHORIZATION_DECISION_ID,
  AUTHORIZATION_DECISION_VERSION,
  type AuthorizationDecisionRequestT,
  type AuthorizationDecisionT,
  type AuthorizationReasonCodeT,
  type ResourceSensitivityT,
} from '@secure-home/contracts'
import { REDACTED_VALUE } from '@secure-home/logging'

import {
  type AuthorizationAuditRecorder,
  buildAuthorizationAuditEntry,
  finalizeAuthorizationDecision,
  type HouseholdAuthorizationPort,
  POLICY_DECISION_POINT_DEPENDENCY,
  validateHouseholdAuthorizationRequest,
} from './household-authorization.port.js'
import {
  fgaAgentRef,
  fgaCapabilityClassRef,
  fgaResourceRef,
  fgaServiceRef,
  fgaUserRef,
  HOUSEHOLD_ACTION_CATALOG,
  HOUSEHOLD_AUTHORIZATION_MODEL_VERSION,
  parseStrictIsoTimestampMs,
  resolveCapabilityInvocationRelation,
  resolveEffectiveSensitivity,
  resolveTargetRelation,
} from './model.js'

const NODE_INSPECT_CUSTOM = Symbol.for('nodejs.util.inspect.custom')
const SAFE_OPENFGA_ID_RE = /^[A-Za-z0-9_-]{1,128}$/
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/
const FORBIDDEN_PROTOTYPE_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
])

const DEFAULT_TIMEOUT_MS = 2_000
const MIN_TIMEOUT_MS = 50
const MAX_TIMEOUT_MS = 30_000
const DEFAULT_PERMIT_VALIDITY_MS = 30_000
const MAX_PERMIT_VALIDITY_MS = 300_000
const MAX_OPENFGA_RESPONSE_BYTES = 65_536

const HIGH_RISK_CAPABILITY_CLASSES: readonly string[] = Object.freeze([
  'capability:camera',
  'capability:access_history',
])

const HOUSEHOLD_SENSITIVE_CAPABILITY_CLASSES: readonly string[] = Object.freeze([
  'capability:garage_door',
  'capability:lock',
  'capability:alarm',
  'capability:presence',
])

export type OpenFgaHttpTokenProvider = () => Promise<string> | string

export type OpenFgaHttpFetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>

export interface OpenFgaHttpAuthorizationAdapterOptions {
  readonly baseUrl: string
  readonly storeId: string
  readonly authorizationModelId: string
  readonly auditRecorder: AuthorizationAuditRecorder
  readonly policyModelVersion?: string
  readonly tokenProvider?: OpenFgaHttpTokenProvider
  readonly timeoutMs?: number
  readonly permitValidityMs?: number
  readonly clock?: () => Date
  readonly fetchImpl?: OpenFgaHttpFetchLike
}

type HttpCheckResult =
  | { readonly ok: true; readonly allowed: boolean }
  | { readonly ok: false; readonly kind: 'unavailable' | 'model_mismatch' }

type EvaluationOutcome =
  | { readonly verdict: 'permit'; readonly reasonCode: AuthorizationReasonCodeT }
  | {
      readonly verdict: 'deny'
      readonly reasonCode: AuthorizationReasonCodeT
      readonly detail: string
    }
  | {
      readonly verdict: 'indeterminate'
      readonly reasonCode: 'dependency_unavailable' | 'policy_model_incompatible'
      readonly detail: string
    }

function validateBaseUrl(rawUrl: string): string {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
    throw new Error('OpenFgaHttpAuthorizationAdapter requires a non-empty http(s) baseUrl.')
  }
  const trimmed = rawUrl.trim()
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error('OpenFgaHttpAuthorizationAdapter baseUrl is not a valid URL.')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('OpenFgaHttpAuthorizationAdapter baseUrl must use http:// or https://.')
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error('OpenFgaHttpAuthorizationAdapter baseUrl must not contain embedded userinfo.')
  }
  if (
    parsed.search !== '' ||
    parsed.hash !== '' ||
    trimmed.includes('?') ||
    trimmed.includes('#')
  ) {
    throw new Error('OpenFgaHttpAuthorizationAdapter baseUrl must not contain query or fragment.')
  }
  const pathname = parsed.pathname.replace(/\/+$/, '')
  return `${parsed.protocol}//${parsed.host}${pathname}`
}

function validateSafeOpenFgaId(raw: string, fieldName: string): string {
  if (typeof raw !== 'string' || !SAFE_OPENFGA_ID_RE.test(raw)) {
    throw new Error(
      `OpenFgaHttpAuthorizationAdapter ${fieldName} must match /^[A-Za-z0-9_-]{1,128}$/.`,
    )
  }
  return raw
}

function hasForbiddenPrototypeKey(value: unknown, depth = 0): boolean {
  if (depth > 8 || value === null || typeof value !== 'object') {
    return false
  }
  if (Array.isArray(value)) {
    return value.some((item) => hasForbiddenPrototypeKey(item, depth + 1))
  }
  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
      return true
    }
    if (hasForbiddenPrototypeKey((value as Record<string, unknown>)[key], depth + 1)) {
      return true
    }
  }
  return false
}

async function readBoundedText(response: Response): Promise<string | undefined> {
  const contentLengthHeader = response.headers.get('content-length')
  if (contentLengthHeader !== null) {
    const declaredLength = Number(contentLengthHeader)
    if (Number.isFinite(declaredLength) && declaredLength > MAX_OPENFGA_RESPONSE_BYTES) {
      await response.body?.cancel().catch(() => undefined)
      return undefined
    }
  }

  if (response.body !== null) {
    const reader = response.body.getReader()
    const decoder = new TextDecoder('utf-8', { fatal: false })
    const parts: string[] = []
    let totalBytes = 0
    try {
      let chunk = await reader.read()
      while (!chunk.done) {
        totalBytes += chunk.value.byteLength
        if (totalBytes > MAX_OPENFGA_RESPONSE_BYTES) {
          await reader.cancel().catch(() => undefined)
          return undefined
        }
        parts.push(decoder.decode(chunk.value, { stream: true }))
        chunk = await reader.read()
      }
      parts.push(decoder.decode())
      return parts.join('')
    } finally {
      reader.releaseLock()
    }
  }

  const text = await response.text()
  if (Buffer.byteLength(text, 'utf8') > MAX_OPENFGA_RESPONSE_BYTES) {
    return undefined
  }
  return text
}

/**
 * Opt-in HTTP client implementing `HouseholdAuthorizationPort` against OpenFGA's
 * `/stores/{storeId}/check` API with strict fail-closed semantics.
 */
export class OpenFgaHttpAuthorizationAdapter implements HouseholdAuthorizationPort {
  public readonly configured = true
  public readonly policyModelVersion: string
  public readonly unresolvedDecisions: readonly string[] = Object.freeze(['U1', 'U8', 'U9'])

  readonly #checkUrl: string
  readonly #authorizationModelId: string
  readonly #auditRecorder: AuthorizationAuditRecorder
  readonly #tokenProvider: OpenFgaHttpTokenProvider | undefined
  readonly #timeoutMs: number
  readonly #permitValidityMs: number
  readonly #clock: () => Date
  readonly #fetchImpl: OpenFgaHttpFetchLike

  public constructor(options: OpenFgaHttpAuthorizationAdapterOptions) {
    const baseUrl = validateBaseUrl(options.baseUrl)
    const storeId = validateSafeOpenFgaId(options.storeId, 'storeId')
    this.#authorizationModelId = validateSafeOpenFgaId(
      options.authorizationModelId,
      'authorizationModelId',
    )
    this.#checkUrl = `${baseUrl}/stores/${encodeURIComponent(storeId)}/check`

    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    if (
      !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < MIN_TIMEOUT_MS ||
      timeoutMs > MAX_TIMEOUT_MS
    ) {
      throw new Error(
        `OpenFgaHttpAuthorizationAdapter timeoutMs must be an integer between ${String(MIN_TIMEOUT_MS)} and ${String(MAX_TIMEOUT_MS)}.`,
      )
    }
    const permitValidityMs = options.permitValidityMs ?? DEFAULT_PERMIT_VALIDITY_MS
    if (
      !Number.isSafeInteger(permitValidityMs) ||
      permitValidityMs < 0 ||
      permitValidityMs > MAX_PERMIT_VALIDITY_MS
    ) {
      throw new Error(
        `OpenFgaHttpAuthorizationAdapter permitValidityMs must be an integer between 0 and ${String(MAX_PERMIT_VALIDITY_MS)}.`,
      )
    }
    if (options.tokenProvider !== undefined && typeof options.tokenProvider !== 'function') {
      throw new Error('OpenFgaHttpAuthorizationAdapter tokenProvider must be a function.')
    }

    this.policyModelVersion = options.policyModelVersion ?? HOUSEHOLD_AUTHORIZATION_MODEL_VERSION
    this.#auditRecorder = options.auditRecorder
    this.#tokenProvider = options.tokenProvider
    this.#timeoutMs = timeoutMs
    this.#permitValidityMs = permitValidityMs
    this.#clock = options.clock ?? (() => new Date())
    this.#fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis)
    Object.freeze(this)
  }

  public toString(): string {
    return `OpenFgaHttpAuthorizationAdapter(model=${this.policyModelVersion})`
  }

  public toJSON(): Record<string, unknown> {
    return {
      configured: this.configured,
      policyModelVersion: this.policyModelVersion,
      credential: REDACTED_VALUE,
    }
  }

  public [NODE_INSPECT_CUSTOM](): string {
    return `OpenFgaHttpAuthorizationAdapter(model=${this.policyModelVersion}, token=${REDACTED_VALUE})`
  }

  public async authorize(request: AuthorizationDecisionRequestT): Promise<AuthorizationDecisionT> {
    // Hard B5 payload-free security boundary BEFORE any network traffic.
    const validated = validateHouseholdAuthorizationRequest(request)

    const decidedDate = this.#clock()
    const decidedMs = decidedDate.getTime()
    const decidedAt = decidedDate.toISOString()
    const decisionId = `dec-${randomUUID()}`

    const requestedMs = parseStrictIsoTimestampMs(validated.requested_at)
    if (requestedMs === undefined) {
      throw new Error('Unexpected invalid requested_at after request validation')
    }
    // Fail-closed time anchor: max(clock(), requested_at) prevents backdated revival.
    const effectiveRequestedAt = new Date(Math.max(decidedMs, requestedMs)).toISOString()

    const outcome = await this.#evaluate(validated, effectiveRequestedAt)

    let decision: AuthorizationDecisionT
    if (outcome.verdict === 'permit') {
      const expiresAt = new Date(decidedMs + this.#permitValidityMs).toISOString()
      decision = finalizeAuthorizationDecision({
        contract_id: AUTHORIZATION_DECISION_ID,
        contract_version: AUTHORIZATION_DECISION_VERSION,
        decision_id: decisionId,
        correlation: validated.correlation,
        verdict: 'permit',
        deciding_control: 'authorization',
        reason_code: outcome.reasonCode,
        policy_model_version: this.policyModelVersion,
        decided_at: decidedAt,
        expires_at: expiresAt,
      })
    } else if (outcome.verdict === 'deny') {
      decision = finalizeAuthorizationDecision({
        contract_id: AUTHORIZATION_DECISION_ID,
        contract_version: AUTHORIZATION_DECISION_VERSION,
        decision_id: decisionId,
        correlation: validated.correlation,
        verdict: 'deny',
        deciding_control: 'authorization',
        reason_code: outcome.reasonCode,
        policy_model_version: this.policyModelVersion,
        detail: outcome.detail,
        decided_at: decidedAt,
        expires_at: decidedAt,
      })
    } else {
      decision = finalizeAuthorizationDecision({
        contract_id: AUTHORIZATION_DECISION_ID,
        contract_version: AUTHORIZATION_DECISION_VERSION,
        decision_id: decisionId,
        correlation: validated.correlation,
        verdict: 'indeterminate',
        deciding_control: 'authorization',
        reason_code: outcome.reasonCode,
        policy_model_version: this.policyModelVersion,
        unavailable_dependency: POLICY_DECISION_POINT_DEPENDENCY,
        detail: outcome.detail,
        decided_at: decidedAt,
        expires_at: decidedAt,
      })
    }

    await this.#auditRecorder.recordDecision(buildAuthorizationAuditEntry(validated, decision))
    return decision
  }

  async #evaluate(
    req: AuthorizationDecisionRequestT,
    effectiveRequestedAt: string,
  ): Promise<EvaluationOutcome> {
    const actionSpec = HOUSEHOLD_ACTION_CATALOG.get(req.action)
    if (actionSpec === undefined) {
      return {
        verdict: 'deny',
        reasonCode: 'unclassified_capability',
        detail:
          'Requested action capability is not classified in the household authorization catalog.',
      }
    }

    if (
      req.resource.capability_class !== undefined &&
      req.resource.capability_class !== actionSpec.requiredCapabilityClass
    ) {
      return {
        verdict: 'deny',
        reasonCode: 'capability_missing',
        detail: 'Requested action does not match the declared resource capability class.',
      }
    }

    const effectiveSensitivity: ResourceSensitivityT = resolveEffectiveSensitivity(
      req.resource.sensitivity,
      actionSpec.minimumSensitivity,
      req.resource.capability_class,
    )
    const resourceRef = fgaResourceRef(req.resource.kind, req.resource.id)
    const targetRelation = resolveTargetRelation(actionSpec.operationKind, effectiveSensitivity)
    const capabilityInvocationRelation = resolveCapabilityInvocationRelation(
      actionSpec.operationKind,
    )
    const requiredCapabilityRef = fgaCapabilityClassRef(actionSpec.requiredCapabilityClass)
    const context: Readonly<Record<string, string>> = Object.freeze({
      requested_at: effectiveRequestedAt,
    })

    const { principal } = req

    if (principal.principal_type === 'agent') {
      const agentRef = fgaAgentRef(principal.sub)

      if (principal.acting.kind === 'autonomous') {
        if (effectiveSensitivity !== 'non-sensitive' || actionSpec.operationKind !== 'read') {
          return {
            verdict: 'deny',
            reasonCode: 'autonomous_not_permitted',
            detail:
              'Autonomous agents are unconditionally denied household-sensitive, high-risk, and actuation operations (ADR-0004/0008).',
          }
        }

        const capCheck = await this.#checkTuple(
          agentRef,
          capabilityInvocationRelation,
          requiredCapabilityRef,
          context,
        )
        if (!capCheck.ok) {
          return this.#mapCheckFailure(capCheck.kind)
        }
        if (!capCheck.allowed) {
          return {
            verdict: 'deny',
            reasonCode: 'capability_missing',
            detail: 'Agent principal lacks capability grant for the requested resource class.',
          }
        }

        const resCheck = await this.#checkTuple(agentRef, targetRelation, resourceRef, context)
        if (!resCheck.ok) {
          return this.#mapCheckFailure(resCheck.kind)
        }
        if (!resCheck.allowed) {
          return {
            verdict: 'deny',
            reasonCode: 'relationship_denied',
            detail:
              'Autonomous agent lacks explicit non-sensitive read relationship on target resource.',
          }
        }

        return this.#verifyStoreCapabilityAndSensitivityFloor({
          req,
          resourceRef,
          requiredCapabilityRef,
          operationKind: actionSpec.operationKind,
          requestEffectiveSensitivity: effectiveSensitivity,
          subjectRef: agentRef,
          isAutonomousAgent: true,
          denialReasonOnElevatedFailure: 'relationship_denied',
          context,
        })
      }

      // Delegated agent execution (ADR-0004 §5):
      // 1. agent#can_act_for (human actor delegation)
      // 2. capability_class#can_invoke_* (operation-scoped agent capability)
      // 3. resource#<targetRelation> (delegating actor permission)
      // 4. store-bound capability_class + sensitivity floor verification on device/entity
      const actorSub = principal.acting.sub
      if (actorSub.startsWith('agent:') || actorSub.startsWith('service:')) {
        return {
          verdict: 'deny',
          reasonCode: 'delegation_denied',
          detail: 'Agent delegation requires a human user actor principal.',
        }
      }

      const actorRef = fgaUserRef(actorSub)

      const delegationCheck = await this.#checkTuple(actorRef, 'can_act_for', agentRef, context)
      if (!delegationCheck.ok) {
        return this.#mapCheckFailure(delegationCheck.kind)
      }
      if (!delegationCheck.allowed) {
        return {
          verdict: 'deny',
          reasonCode: 'delegation_denied',
          detail: 'Agent lacks valid active delegation to act on behalf of the declared actor.',
        }
      }

      const capabilityCheck = await this.#checkTuple(
        agentRef,
        capabilityInvocationRelation,
        requiredCapabilityRef,
        context,
      )
      if (!capabilityCheck.ok) {
        return this.#mapCheckFailure(capabilityCheck.kind)
      }
      if (!capabilityCheck.allowed) {
        return {
          verdict: 'deny',
          reasonCode: 'capability_missing',
          detail:
            'Agent principal lacks operation-scoped capability grant for the requested resource class.',
        }
      }

      const actorCheck = await this.#checkTuple(actorRef, targetRelation, resourceRef, context)
      if (!actorCheck.ok) {
        return this.#mapCheckFailure(actorCheck.kind)
      }
      if (!actorCheck.allowed) {
        return {
          verdict: 'deny',
          reasonCode: 'actor_unauthorized',
          detail:
            'Delegating actor is not authorized for the requested action on the target resource.',
        }
      }

      return this.#verifyStoreCapabilityAndSensitivityFloor({
        req,
        resourceRef,
        requiredCapabilityRef,
        operationKind: actionSpec.operationKind,
        requestEffectiveSensitivity: effectiveSensitivity,
        subjectRef: actorRef,
        isAutonomousAgent: false,
        denialReasonOnElevatedFailure: 'actor_unauthorized',
        context,
      })
    }

    if (principal.principal_type === 'user') {
      if (principal.acting.kind === 'delegated') {
        return {
          verdict: 'deny',
          reasonCode: 'delegation_denied',
          detail: 'User-to-user delegated impersonation is not permitted in household model 1.0.0.',
        }
      }

      const userRef = fgaUserRef(principal.sub)
      const userCheck = await this.#checkTuple(userRef, targetRelation, resourceRef, context)
      if (!userCheck.ok) {
        return this.#mapCheckFailure(userCheck.kind)
      }
      if (!userCheck.allowed) {
        return {
          verdict: 'deny',
          reasonCode: 'relationship_denied',
          detail:
            'User principal is not authorized for the requested action on the target resource.',
        }
      }

      return this.#verifyStoreCapabilityAndSensitivityFloor({
        req,
        resourceRef,
        requiredCapabilityRef,
        operationKind: actionSpec.operationKind,
        requestEffectiveSensitivity: effectiveSensitivity,
        subjectRef: userRef,
        isAutonomousAgent: false,
        denialReasonOnElevatedFailure: 'relationship_denied',
        context,
      })
    }

    // `service` principal
    if (principal.acting.kind === 'delegated') {
      return {
        verdict: 'deny',
        reasonCode: 'delegation_denied',
        detail: 'Service principal delegated execution is not permitted in household model 1.0.0.',
      }
    }

    const serviceRef = fgaServiceRef(principal.sub)
    const capCheck = await this.#checkTuple(
      serviceRef,
      capabilityInvocationRelation,
      requiredCapabilityRef,
      context,
    )
    if (!capCheck.ok) {
      return this.#mapCheckFailure(capCheck.kind)
    }
    if (!capCheck.allowed) {
      return {
        verdict: 'deny',
        reasonCode: 'capability_missing',
        detail:
          'Service principal lacks operation-scoped capability grant for the requested resource class.',
      }
    }

    const serviceCheck = await this.#checkTuple(serviceRef, targetRelation, resourceRef, context)
    if (!serviceCheck.ok) {
      return this.#mapCheckFailure(serviceCheck.kind)
    }
    if (!serviceCheck.allowed) {
      return {
        verdict: 'deny',
        reasonCode: 'relationship_denied',
        detail:
          'Service principal is not authorized for the requested action on the target resource.',
      }
    }

    return this.#verifyStoreCapabilityAndSensitivityFloor({
      req,
      resourceRef,
      requiredCapabilityRef,
      operationKind: actionSpec.operationKind,
      requestEffectiveSensitivity: effectiveSensitivity,
      subjectRef: serviceRef,
      isAutonomousAgent: false,
      denialReasonOnElevatedFailure: 'relationship_denied',
      context,
    })
  }

  /**
   * Enforces parity with `OpenFgaReferenceAuthorizationAdapter`:
   * 1. Verifies whether the target `device` or `entity` holds any higher-
   *    sensitivity `capability_class` binding in OpenFGA so callers cannot
   *    downgrade a `household-sensitive` or `high-risk` resource by requesting
   *    `non-sensitive` metadata or omitting `capability_class`.
   * 2. Verifies the target `device` or `entity` is explicitly bound in OpenFGA
   *    to `actionSpec.requiredCapabilityClass`, failing closed (`capability_missing`)
   *    when unbound or bound only to a different capability class.
   */
  async #verifyStoreCapabilityAndSensitivityFloor(input: {
    readonly req: AuthorizationDecisionRequestT
    readonly resourceRef: string
    readonly requiredCapabilityRef: string
    readonly operationKind: 'read' | 'actuate_safe' | 'actuate_dangerous'
    readonly requestEffectiveSensitivity: ResourceSensitivityT
    readonly subjectRef: string
    readonly isAutonomousAgent: boolean
    readonly denialReasonOnElevatedFailure: 'actor_unauthorized' | 'relationship_denied'
    readonly context: Readonly<Record<string, string>>
  }): Promise<EvaluationOutcome> {
    if (input.req.resource.kind !== 'device' && input.req.resource.kind !== 'entity') {
      return { verdict: 'permit', reasonCode: 'relationship_permitted' }
    }

    let storeEffectiveSensitivity: ResourceSensitivityT = input.requestEffectiveSensitivity

    if (storeEffectiveSensitivity !== 'high-risk') {
      const highRiskChecks = await Promise.all(
        HIGH_RISK_CAPABILITY_CLASSES.map((cls) =>
          this.#checkTuple(
            fgaCapabilityClassRef(cls),
            'capability_class',
            input.resourceRef,
            input.context,
          ),
        ),
      )
      for (const check of highRiskChecks) {
        if (!check.ok) {
          return this.#mapCheckFailure(check.kind)
        }
        if (check.allowed) {
          storeEffectiveSensitivity = 'high-risk'
        }
      }
    }

    if (storeEffectiveSensitivity === 'non-sensitive') {
      const sensitiveChecks = await Promise.all(
        HOUSEHOLD_SENSITIVE_CAPABILITY_CLASSES.map((cls) =>
          this.#checkTuple(
            fgaCapabilityClassRef(cls),
            'capability_class',
            input.resourceRef,
            input.context,
          ),
        ),
      )
      for (const check of sensitiveChecks) {
        if (!check.ok) {
          return this.#mapCheckFailure(check.kind)
        }
        if (check.allowed) {
          storeEffectiveSensitivity = 'household-sensitive'
        }
      }
    }

    if (storeEffectiveSensitivity !== input.requestEffectiveSensitivity) {
      if (input.isAutonomousAgent) {
        return {
          verdict: 'deny',
          reasonCode: 'autonomous_not_permitted',
          detail:
            'Autonomous agents are unconditionally denied household-sensitive, high-risk, and actuation operations (ADR-0004/0008).',
        }
      }

      const elevatedRelation = resolveTargetRelation(input.operationKind, storeEffectiveSensitivity)
      const elevatedCheck = await this.#checkTuple(
        input.subjectRef,
        elevatedRelation,
        input.resourceRef,
        input.context,
      )
      if (!elevatedCheck.ok) {
        return this.#mapCheckFailure(elevatedCheck.kind)
      }
      if (!elevatedCheck.allowed) {
        return {
          verdict: 'deny',
          reasonCode: input.denialReasonOnElevatedFailure,
          detail:
            'Principal is not authorized at the effective sensitivity floor bound to the target resource.',
        }
      }
    }

    const requiredBindingCheck = await this.#checkTuple(
      input.requiredCapabilityRef,
      'capability_class',
      input.resourceRef,
      input.context,
    )
    if (!requiredBindingCheck.ok) {
      return this.#mapCheckFailure(requiredBindingCheck.kind)
    }
    if (!requiredBindingCheck.allowed) {
      return {
        verdict: 'deny',
        reasonCode: 'capability_missing',
        detail:
          'Target resource is not bound to the capability class required by the requested action.',
      }
    }

    return { verdict: 'permit', reasonCode: 'relationship_permitted' }
  }

  #mapCheckFailure(kind: 'unavailable' | 'model_mismatch'): EvaluationOutcome {
    if (kind === 'model_mismatch') {
      return {
        verdict: 'indeterminate',
        reasonCode: 'policy_model_incompatible',
        detail:
          'OpenFGA policy decision point reported an authorization model mismatch; failing closed.',
      }
    }
    return {
      verdict: 'indeterminate',
      reasonCode: 'dependency_unavailable',
      detail:
        'OpenFGA policy decision point is unavailable or returned an invalid response; failing closed.',
    }
  }

  async #checkTuple(
    user: string,
    relation: string,
    object: string,
    context: Readonly<Record<string, string>>,
  ): Promise<HttpCheckResult> {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json',
    }

    if (this.#tokenProvider !== undefined) {
      let clientCred: string
      try {
        clientCred = await this.#tokenProvider()
      } catch {
        return { ok: false, kind: 'unavailable' }
      }
      if (
        typeof clientCred !== 'string' ||
        clientCred.trim().length === 0 ||
        CONTROL_CHAR_RE.test(clientCred)
      ) {
        return { ok: false, kind: 'unavailable' }
      }
      headers['authorization'] = `Bearer ${clientCred}`
    }

    const payload = JSON.stringify({
      tuple_key: { user, relation, object },
      authorization_model_id: this.#authorizationModelId,
      context,
    })

    let response: Response
    try {
      response = await this.#fetchImpl(this.#checkUrl, {
        method: 'POST',
        headers,
        body: payload,
        redirect: 'error',
        signal: AbortSignal.timeout(this.#timeoutMs),
      })
    } catch {
      return { ok: false, kind: 'unavailable' }
    }

    const echoedModelId = response.headers.get('x-openfga-authorization-model-id')
    if (echoedModelId !== null && echoedModelId !== this.#authorizationModelId) {
      return { ok: false, kind: 'model_mismatch' }
    }

    let rawText: string | undefined
    try {
      rawText = await readBoundedText(response)
    } catch {
      return { ok: false, kind: 'unavailable' }
    }
    if (rawText === undefined) {
      return { ok: false, kind: 'unavailable' }
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(rawText)
    } catch {
      return { ok: false, kind: 'unavailable' }
    }
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed) ||
      hasForbiddenPrototypeKey(parsed)
    ) {
      return { ok: false, kind: 'unavailable' }
    }

    const record = parsed as Record<string, unknown>
    if (!response.ok) {
      const code = typeof record['code'] === 'string' ? record['code'] : ''
      if (code === 'authorization_model_not_found' || code === 'policy_model_incompatible') {
        return { ok: false, kind: 'model_mismatch' }
      }
      return { ok: false, kind: 'unavailable' }
    }

    if (typeof record['allowed'] !== 'boolean') {
      return { ok: false, kind: 'unavailable' }
    }
    return { ok: true, allowed: record['allowed'] }
  }
}
