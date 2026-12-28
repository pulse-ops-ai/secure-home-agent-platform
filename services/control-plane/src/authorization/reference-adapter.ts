/**
 * Pure offline, deterministic, prototype-safe OpenFGA `schema 1.1` reference
 * authorization adapter (Issue #33, ADR-0004, ADR-0005, ADR-0008, ADR-0009).
 *
 * Evaluates relationship tuples directly against the parsed AST of
 * `household-model.fga` (`1.0.0`) with:
 * - Zero external npm dependencies and zero live network/store calls.
 * - Zero authorization decision caching (blocked on U9 / #14).
 * - Cycle-safe `Map`/`Set`-backed graph traversal across `home` -> `area` ->
 *   `device` -> `entity` and strict calendar-accurate `not_expired` evaluation
 *   anchored at `max(clock(), req.requested_at)` so backdated requests cannot
 *   revive expired grants.
 * - Explicit agent delegation (`agent#can_act_for` AND
 *   `capability_class#can_invoke_*` AND actor permission on target).
 * - Unconditional autonomous-agent denial on `household-sensitive` and
 *   `high-risk` operations.
 * - Oracle-free denial behavior: unauthorized callers receive identical
 *   denials regardless of whether a target resource exists or what capability
 *   class it holds in the store.
 * - Permit `expires_at` clamped so a permit never outlives an active guest or
 *   delegation expiry window used in its granting proof.
 * - Deterministic fault injection (`unavailable` | `model_mismatch`) producing
 *   contract-validated `indeterminate` fail-closed outcomes.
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

import {
  type FgaConditionDefinition,
  type FgaConditionParamType,
  type FgaRewriteExpr,
  type FgaTypeRestriction,
  type ParsedFgaModel,
  validateHouseholdModelInvariants,
} from './fga-model-validator.js'
import {
  type AuthorizationAuditRecorder,
  buildAuthorizationAuditEntry,
  finalizeAuthorizationDecision,
  type HouseholdAuthorizationPort,
  POLICY_DECISION_POINT_DEPENDENCY,
  validateHouseholdAuthorizationRequest,
} from './household-authorization.port.js'
import {
  decodeFgaId,
  fgaAgentRef,
  fgaCapabilityClassRef,
  fgaResourceRef,
  fgaServiceRef,
  fgaUserRef,
  getParsedHouseholdModel,
  HOUSEHOLD_ACTION_CATALOG,
  HOUSEHOLD_AUTHORIZATION_MODEL_VERSION,
  parseFgaRef,
  parseStrictIsoTimestampMs,
  resolveCapabilityInvocationRelation,
  resolveEffectiveSensitivity,
  resolveTargetRelation,
} from './model.js'

export type OpenFgaAvailabilityState = 'healthy' | 'unavailable' | 'model_mismatch'

export type FgaConditionValue = string | number | boolean

export interface FgaTupleCondition {
  readonly name: string
  readonly context: Readonly<Record<string, FgaConditionValue>>
}

export interface FgaRelationshipTuple {
  readonly user: string
  readonly relation: string
  readonly object: string
  readonly condition?: FgaTupleCondition
}

export interface OpenFgaReferenceAdapterOptions {
  readonly auditRecorder: AuthorizationAuditRecorder
  readonly tuples?: readonly FgaRelationshipTuple[]
  readonly model?: ParsedFgaModel
  readonly policyModelVersion?: string
  readonly availability?: OpenFgaAvailabilityState
  readonly clock?: () => Date
  /**
   * Single-request bound-decision validity window (`expires_at - decided_at`)
   * in milliseconds for `permit` decisions, further clamped to the tightest
   * active condition `expires_at` in the granting proof. This is NOT a
   * decision cache — zero decisions are cached or reused across `authorize()`
   * calls (U9).
   */
  readonly permitValidityMs?: number
  /**
   * Optional diagnostic hook invoked strictly AFTER `AuthorizationDecisionRequest`
   * structural validation passes and BEFORE tuple evaluation. Useful for proving
   * that payload-bearing or malformed requests never reach the evaluator.
   */
  readonly onEvaluate?: (request: AuthorizationDecisionRequestT) => void
}

const DEFAULT_PERMIT_VALIDITY_MS = 30_000
const MAX_PERMIT_VALIDITY_MS = 300_000

function parseStrictTimestampMs(value: FgaConditionValue | undefined): number | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  return parseStrictIsoTimestampMs(value)
}

function collectDirectRestrictions(expr: FgaRewriteExpr, out: FgaTypeRestriction[]): void {
  if (expr.kind === 'direct') {
    for (const r of expr.restrictions) {
      out.push(r)
    }
    return
  }
  if (expr.kind === 'union' || expr.kind === 'intersection') {
    for (const child of expr.children) {
      collectDirectRestrictions(child, out)
    }
    return
  }
  if (expr.kind === 'exclusion') {
    collectDirectRestrictions(expr.base, out)
    collectDirectRestrictions(expr.subtract, out)
  }
}

function isValidConditionParamValue(
  paramType: FgaConditionParamType,
  value: FgaConditionValue,
): boolean {
  switch (paramType) {
    case 'timestamp':
      return parseStrictTimestampMs(value) !== undefined
    case 'string':
    case 'duration':
    case 'ipaddress':
      return typeof value === 'string' && value.length > 0
    case 'int':
      return typeof value === 'number' && Number.isSafeInteger(value)
    case 'uint':
      return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    case 'double':
      return typeof value === 'number' && Number.isFinite(value)
    case 'bool':
      return typeof value === 'boolean'
    default:
      return false
  }
}

interface ConditionEvaluationResult {
  readonly satisfied: boolean
  readonly boundExpiresAtMs?: number
}

function evaluateCondition(
  conditionDef: FgaConditionDefinition,
  boundContext: Readonly<Record<string, FgaConditionValue>>,
  evalContext: Readonly<Record<string, FgaConditionValue>>,
): ConditionEvaluationResult {
  // Bound tuple parameters take precedence so a caller's request context can
  // never overwrite a stored tuple's `expires_at` boundary.
  const merged = new Map<string, FgaConditionValue>()
  for (const [k, v] of Object.entries(evalContext)) {
    merged.set(k, v)
  }
  for (const [k, v] of Object.entries(boundContext)) {
    merged.set(k, v)
  }

  const { leftParam, operator, rightParam } = conditionDef.expression
  const paramType = conditionDef.parameters.get(leftParam)
  if (paramType === undefined || paramType !== conditionDef.parameters.get(rightParam)) {
    return { satisfied: false }
  }

  const leftVal = merged.get(leftParam)
  const rightVal = merged.get(rightParam)
  if (leftVal === undefined || rightVal === undefined) {
    return { satisfied: false }
  }

  if (paramType === 'timestamp') {
    const leftMs = parseStrictTimestampMs(leftVal)
    const rightMs = parseStrictTimestampMs(rightVal)
    if (leftMs === undefined || rightMs === undefined) {
      return { satisfied: false }
    }
    let satisfied = false
    switch (operator) {
      case '<':
        satisfied = leftMs < rightMs
        break
      case '<=':
        satisfied = leftMs <= rightMs
        break
      case '>':
        satisfied = leftMs > rightMs
        break
      case '>=':
        satisfied = leftMs >= rightMs
        break
      case '==':
        satisfied = leftMs === rightMs
        break
      case '!=':
        satisfied = leftMs !== rightMs
        break
    }
    if (!satisfied) {
      return { satisfied: false }
    }
    if (conditionDef.name === 'not_expired' && rightParam === 'expires_at') {
      return { satisfied: true, boundExpiresAtMs: rightMs }
    }
    return { satisfied: true }
  }

  if (paramType === 'int' || paramType === 'uint' || paramType === 'double') {
    if (typeof leftVal !== 'number' || typeof rightVal !== 'number') return { satisfied: false }
    if (!Number.isFinite(leftVal) || !Number.isFinite(rightVal)) return { satisfied: false }
    let satisfied = false
    switch (operator) {
      case '<':
        satisfied = leftVal < rightVal
        break
      case '<=':
        satisfied = leftVal <= rightVal
        break
      case '>':
        satisfied = leftVal > rightVal
        break
      case '>=':
        satisfied = leftVal >= rightVal
        break
      case '==':
        satisfied = leftVal === rightVal
        break
      case '!=':
        satisfied = leftVal !== rightVal
        break
    }
    return { satisfied }
  }

  if (paramType === 'string' || paramType === 'bool') {
    if (typeof leftVal !== typeof rightVal) return { satisfied: false }
    if (operator === '==') return { satisfied: leftVal === rightVal }
    if (operator === '!=') return { satisfied: leftVal !== rightVal }
    return { satisfied: false }
  }

  return { satisfied: false }
}

function freezeTuple(tuple: FgaRelationshipTuple): FgaRelationshipTuple {
  return Object.freeze({
    user: tuple.user,
    relation: tuple.relation,
    object: tuple.object,
    ...(tuple.condition !== undefined
      ? {
          condition: Object.freeze({
            name: tuple.condition.name,
            context: Object.freeze({ ...tuple.condition.context }),
          }),
        }
      : {}),
  })
}

function tupleEquals(a: FgaRelationshipTuple, b: FgaRelationshipTuple): boolean {
  if (a.user !== b.user || a.relation !== b.relation || a.object !== b.object) {
    return false
  }
  if (a.condition === undefined && b.condition === undefined) {
    return true
  }
  if (a.condition === undefined || b.condition === undefined) {
    return false
  }
  if (a.condition.name !== b.condition.name) {
    return false
  }
  const aKeys = Object.keys(a.condition.context).sort()
  const bKeys = Object.keys(b.condition.context).sort()
  if (aKeys.length !== bKeys.length) return false
  for (let i = 0; i < aKeys.length; i += 1) {
    const key = aKeys[i]
    if (key === undefined || key !== bKeys[i]) return false
    if (a.condition.context[key] !== b.condition.context[key]) return false
  }
  return true
}

function minExpiry(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined) return b
  if (b === undefined) return a
  return Math.min(a, b)
}

function maxExpiry(a: number | undefined, b: number | undefined): number | undefined {
  // `undefined` represents an unbounded (non-expiring) proof, which dominates
  // any bounded proof in a disjunctive union (`or`).
  if (a === undefined || b === undefined) return undefined
  return Math.max(a, b)
}

interface ProofResult {
  readonly allowed: boolean
  readonly maxExpiresAtMs?: number
}

interface InternalEvalOutcome {
  readonly verdict: 'permit' | 'deny'
  readonly reasonCode: AuthorizationReasonCodeT
  readonly detail?: string
  readonly proofExpiresAtMs?: number
}

/**
 * Deterministic, offline, zero-caching OpenFGA `schema 1.1` tuple-graph
 * evaluator implementing `HouseholdAuthorizationPort`.
 */
export class OpenFgaReferenceAuthorizationAdapter implements HouseholdAuthorizationPort {
  public readonly configured = true
  public readonly policyModelVersion: string
  public readonly unresolvedDecisions: readonly string[] = Object.freeze(['U1', 'U8', 'U9'])

  private readonly model: ParsedFgaModel
  private readonly auditRecorder: AuthorizationAuditRecorder
  private readonly clock: () => Date
  private readonly permitValidityMs: number
  private readonly onEvaluate?: (request: AuthorizationDecisionRequestT) => void
  private readonly tuplesByObjectRelation = new Map<string, FgaRelationshipTuple[]>()
  private availability: OpenFgaAvailabilityState

  public constructor(options: OpenFgaReferenceAdapterOptions) {
    const model = options.model ?? getParsedHouseholdModel()
    validateHouseholdModelInvariants(model)

    const permitValidityMs = options.permitValidityMs ?? DEFAULT_PERMIT_VALIDITY_MS
    if (
      !Number.isSafeInteger(permitValidityMs) ||
      permitValidityMs < 0 ||
      permitValidityMs > MAX_PERMIT_VALIDITY_MS
    ) {
      throw new Error(`permitValidityMs must be an integer between 0 and ${MAX_PERMIT_VALIDITY_MS}`)
    }

    this.model = model
    this.policyModelVersion = options.policyModelVersion ?? HOUSEHOLD_AUTHORIZATION_MODEL_VERSION
    this.auditRecorder = options.auditRecorder
    this.clock = options.clock ?? (() => new Date())
    this.permitValidityMs = permitValidityMs
    if (options.onEvaluate !== undefined) {
      this.onEvaluate = options.onEvaluate
    }
    this.availability = options.availability ?? 'healthy'

    if (options.tuples !== undefined) {
      this.addTuples(options.tuples)
    }
  }

  public setAvailability(state: OpenFgaAvailabilityState): void {
    this.availability = state
  }

  public getAvailability(): OpenFgaAvailabilityState {
    return this.availability
  }

  /**
   * Validates a relationship tuple strictly against the parsed `.fga` model
   * and inserts it into the prototype-safe tuple graph.
   */
  public addTuple(tuple: FgaRelationshipTuple): void {
    const objRef = parseFgaRef(tuple.object)
    if (objRef.relation !== undefined || objRef.isWildcard) {
      throw new Error(`Tuple object "${tuple.object}" cannot include a "#relation" or wildcard "*"`)
    }
    const typeDef = this.model.types.get(objRef.type)
    if (typeDef === undefined) {
      throw new Error(`Tuple object type "${objRef.type}" is not declared in household model`)
    }
    const relDef = typeDef.relations.get(tuple.relation)
    if (relDef === undefined) {
      throw new Error(
        `Relation "${objRef.type}#${tuple.relation}" is not declared in household model`,
      )
    }

    const directRestrictions: FgaTypeRestriction[] = []
    collectDirectRestrictions(relDef.rewrite, directRestrictions)
    if (directRestrictions.length === 0) {
      throw new Error(
        `Relation "${objRef.type}#${tuple.relation}" does not permit direct tuple assignment`,
      )
    }

    const userRef = parseFgaRef(tuple.user)
    const conditionName = tuple.condition?.name
    const matchedRestriction = directRestrictions.find(
      (r) =>
        r.targetType === userRef.type &&
        r.targetRelation === userRef.relation &&
        r.isWildcard === userRef.isWildcard &&
        r.conditionName === conditionName,
    )
    if (matchedRestriction === undefined) {
      throw new Error(
        `Tuple (${tuple.user}, ${tuple.relation}, ${tuple.object}${conditionName !== undefined ? ` with ${conditionName}` : ''}) violates direct type restrictions on ${objRef.type}#${tuple.relation}`,
      )
    }

    if (tuple.condition !== undefined) {
      const condDef = this.model.conditions.get(tuple.condition.name)
      if (condDef === undefined) {
        throw new Error(`Tuple condition "${tuple.condition.name}" is not declared in model`)
      }
      if (tuple.condition.name === 'not_expired') {
        if (Object.prototype.hasOwnProperty.call(tuple.condition.context, 'requested_at')) {
          throw new Error(
            'Condition "not_expired" tuple context must not bind "requested_at" (supplied at evaluation time)',
          )
        }
        if (!Object.prototype.hasOwnProperty.call(tuple.condition.context, 'expires_at')) {
          throw new Error('Condition "not_expired" tuple context requires "expires_at"')
        }
      }
      for (const [paramKey, paramVal] of Object.entries(tuple.condition.context)) {
        const expectedType = condDef.parameters.get(paramKey)
        if (expectedType === undefined) {
          throw new Error(`Unknown parameter "${paramKey}" for condition "${tuple.condition.name}"`)
        }
        if (!isValidConditionParamValue(expectedType, paramVal)) {
          throw new Error(
            `Invalid value for condition parameter "${paramKey}" (expected ${expectedType})`,
          )
        }
      }
    }

    const bucketKey = `${tuple.object}#${tuple.relation}`
    const existing = this.tuplesByObjectRelation.get(bucketKey)
    const frozen = freezeTuple(tuple)
    if (existing === undefined) {
      this.tuplesByObjectRelation.set(bucketKey, [frozen])
      return
    }
    if (!existing.some((candidate) => tupleEquals(candidate, frozen))) {
      existing.push(frozen)
    }
  }

  public addTuples(tuples: readonly FgaRelationshipTuple[]): void {
    for (const tuple of tuples) {
      this.addTuple(tuple)
    }
  }

  public removeTuple(tuple: FgaRelationshipTuple): boolean {
    const bucketKey = `${tuple.object}#${tuple.relation}`
    const existing = this.tuplesByObjectRelation.get(bucketKey)
    if (existing === undefined) return false
    const idx = existing.findIndex((candidate) => tupleEquals(candidate, tuple))
    if (idx === -1) return false
    existing.splice(idx, 1)
    if (existing.length === 0) {
      this.tuplesByObjectRelation.delete(bucketKey)
    }
    return true
  }

  /**
   * Executes a direct OpenFGA `(user, relation, object)` graph evaluation over
   * the parsed `household-model.fga` AST with cycle detection.
   */
  public checkRelation(
    userRef: string,
    relation: string,
    objectRef: string,
    evalContext: Readonly<Record<string, FgaConditionValue>> = {},
  ): boolean {
    return this.checkRelationProof(userRef, relation, objectRef, evalContext, new Set<string>())
      .allowed
  }

  public async authorize(request: AuthorizationDecisionRequestT): Promise<AuthorizationDecisionT> {
    // Hard security boundary: structurally validate and reject any request
    // body, household payload, device command, credential, whitespace/control
    // principal identifier, calendar-invalid timestamp, or prototype key
    // BEFORE invoking `onEvaluate` or touching the relationship graph.
    const validated = validateHouseholdAuthorizationRequest(request)
    this.onEvaluate?.(validated)

    const decidedDate = this.clock()
    const decidedMs = decidedDate.getTime()
    const decidedAt = decidedDate.toISOString()
    const decisionId = `dec-${randomUUID()}`

    if (this.availability !== 'healthy') {
      const reasonCode: AuthorizationReasonCodeT =
        this.availability === 'model_mismatch'
          ? 'policy_model_incompatible'
          : 'dependency_unavailable'
      const detail =
        this.availability === 'model_mismatch'
          ? 'Household authorization model version mismatch at policy decision point; failing closed.'
          : 'Policy decision point is unavailable; failing closed.'

      const indeterminate = finalizeAuthorizationDecision({
        contract_id: AUTHORIZATION_DECISION_ID,
        contract_version: AUTHORIZATION_DECISION_VERSION,
        decision_id: decisionId,
        correlation: validated.correlation,
        verdict: 'indeterminate',
        deciding_control: 'authorization',
        reason_code: reasonCode,
        policy_model_version: this.policyModelVersion,
        unavailable_dependency: POLICY_DECISION_POINT_DEPENDENCY,
        detail,
        decided_at: decidedAt,
        expires_at: decidedAt,
      })

      await this.auditRecorder.recordDecision(
        buildAuthorizationAuditEntry(validated, indeterminate),
      )
      return indeterminate
    }

    // Fail-closed time anchoring (B1): take `max(clock(), req.requested_at)`
    // so neither a backdated `req.requested_at` nor a lagging clock can revive
    // an expired guest or delegation window.
    const requestedMs = parseStrictIsoTimestampMs(validated.requested_at)
    if (requestedMs === undefined) {
      throw new Error('Unexpected invalid requested_at after request validation')
    }
    const effectiveRequestedAt = new Date(Math.max(decidedMs, requestedMs)).toISOString()

    const evaluation = this.evaluateRequest(validated, effectiveRequestedAt)

    let decision: AuthorizationDecisionT
    if (evaluation.verdict === 'permit') {
      const nominalExpiresAtMs = decidedMs + this.permitValidityMs
      // Clamp permit expiry so a permit never outlives an active guest or
      // delegation `expires_at` used in the granting proof (N3).
      const boundedExpiresAtMs =
        evaluation.proofExpiresAtMs !== undefined
          ? Math.max(decidedMs, Math.min(nominalExpiresAtMs, evaluation.proofExpiresAtMs))
          : nominalExpiresAtMs

      decision = finalizeAuthorizationDecision({
        contract_id: AUTHORIZATION_DECISION_ID,
        contract_version: AUTHORIZATION_DECISION_VERSION,
        decision_id: decisionId,
        correlation: validated.correlation,
        verdict: 'permit',
        deciding_control: 'authorization',
        reason_code: evaluation.reasonCode,
        policy_model_version: this.policyModelVersion,
        decided_at: decidedAt,
        expires_at: new Date(boundedExpiresAtMs).toISOString(),
      })
    } else {
      decision = finalizeAuthorizationDecision({
        contract_id: AUTHORIZATION_DECISION_ID,
        contract_version: AUTHORIZATION_DECISION_VERSION,
        decision_id: decisionId,
        correlation: validated.correlation,
        verdict: 'deny',
        deciding_control: 'authorization',
        reason_code: evaluation.reasonCode,
        policy_model_version: this.policyModelVersion,
        ...(evaluation.detail !== undefined ? { detail: evaluation.detail } : {}),
        decided_at: decidedAt,
        expires_at: decidedAt,
      })
    }

    await this.auditRecorder.recordDecision(buildAuthorizationAuditEntry(validated, decision))
    return decision
  }

  private evaluateRequest(
    req: AuthorizationDecisionRequestT,
    effectiveRequestedAt: string,
  ): InternalEvalOutcome {
    const actionSpec = HOUSEHOLD_ACTION_CATALOG.get(req.action)
    if (actionSpec === undefined) {
      return {
        verdict: 'deny',
        reasonCode: 'unclassified_capability',
        detail:
          'Requested action capability is not classified in the household authorization catalog.',
      }
    }

    // Pure request-only consistency check (discloses zero store state).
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

    const resourceRef = fgaResourceRef(req.resource.kind, req.resource.id)
    const evalContext: Readonly<Record<string, FgaConditionValue>> = {
      requested_at: effectiveRequestedAt,
    }

    // Compute maximum sensitivity floor across ALL bound capability classes in
    // the store (order-independent) plus request metadata and action minimum.
    const boundCapabilityClasses = this.getBoundCapabilityClasses(resourceRef)
    const allCapabilityClasses =
      req.resource.capability_class !== undefined
        ? [...boundCapabilityClasses, req.resource.capability_class]
        : boundCapabilityClasses

    const requestOnlySensitivity: ResourceSensitivityT = resolveEffectiveSensitivity(
      req.resource.sensitivity,
      actionSpec.minimumSensitivity,
      req.resource.capability_class,
    )
    const effectiveSensitivity: ResourceSensitivityT = resolveEffectiveSensitivity(
      req.resource.sensitivity,
      actionSpec.minimumSensitivity,
      allCapabilityClasses,
    )

    const storeCapabilityMismatch =
      boundCapabilityClasses.length > 0 &&
      !boundCapabilityClasses.includes(actionSpec.requiredCapabilityClass)

    const targetRelation = resolveTargetRelation(actionSpec.operationKind, effectiveSensitivity)
    const capabilityInvocationRelation = resolveCapabilityInvocationRelation(
      actionSpec.operationKind,
    )
    const requiredCapabilityRef = fgaCapabilityClassRef(actionSpec.requiredCapabilityClass)

    const { principal } = req

    if (principal.principal_type === 'agent') {
      const agentRef = fgaAgentRef(principal.sub)

      if (principal.acting.kind === 'autonomous') {
        // Request-only sensitivity/operation gate (zero store oracle).
        if (requestOnlySensitivity !== 'non-sensitive' || actionSpec.operationKind !== 'read') {
          return {
            verdict: 'deny',
            reasonCode: 'autonomous_not_permitted',
            detail:
              'Autonomous agents are unconditionally denied household-sensitive, high-risk, and actuation operations (ADR-0004/0008).',
          }
        }

        const capProof = this.checkRelationProof(
          agentRef,
          capabilityInvocationRelation,
          requiredCapabilityRef,
          evalContext,
          new Set<string>(),
        )
        if (!capProof.allowed) {
          return {
            verdict: 'deny',
            reasonCode: 'capability_missing',
            detail: 'Agent principal lacks capability grant for the requested resource class.',
          }
        }

        // Check resource authorization BEFORE disclosing any store-bound
        // capability mismatch so nonexistent vs existing sensitive resources
        // produce indistinguishable denials for unauthorized autonomous agents.
        const resourceProof = this.checkRelationProof(
          agentRef,
          targetRelation,
          resourceRef,
          evalContext,
          new Set<string>(),
        )
        if (!resourceProof.allowed) {
          return {
            verdict: 'deny',
            reasonCode: 'relationship_denied',
            detail:
              'Autonomous agent lacks explicit non-sensitive read relationship on target resource.',
          }
        }

        if (effectiveSensitivity !== 'non-sensitive') {
          return {
            verdict: 'deny',
            reasonCode: 'autonomous_not_permitted',
            detail:
              'Autonomous agents are unconditionally denied household-sensitive, high-risk, and actuation operations (ADR-0004/0008).',
          }
        }

        if (storeCapabilityMismatch) {
          return {
            verdict: 'deny',
            reasonCode: 'capability_missing',
            detail:
              'Target resource is not bound to the capability class required by the requested action.',
          }
        }

        const proofExpiresAtMs = minExpiry(capProof.maxExpiresAtMs, resourceProof.maxExpiresAtMs)
        return {
          verdict: 'permit',
          reasonCode: 'relationship_permitted',
          ...(proofExpiresAtMs !== undefined ? { proofExpiresAtMs } : {}),
        }
      }

      // Delegated agent execution (ADR-0004 §5):
      // 1. Valid human actor delegation (`agent#can_act_for`)
      // 2. Agent operation-scoped capability (`capability_class#can_invoke_*`)
      // 3. Delegating actor permission on target resource (`targetRelation`)
      const actorSub = principal.acting.sub
      if (actorSub.startsWith('agent:') || actorSub.startsWith('service:')) {
        return {
          verdict: 'deny',
          reasonCode: 'delegation_denied',
          detail: 'Agent delegation requires a human user actor principal.',
        }
      }

      const actorRef = fgaUserRef(actorSub)
      const delegationProof = this.checkRelationProof(
        actorRef,
        'can_act_for',
        agentRef,
        evalContext,
        new Set<string>(),
      )
      if (!delegationProof.allowed) {
        const hadDelegationTuple = this.hasRawTuple(actorRef, 'delegated_to', agentRef)
        return {
          verdict: 'deny',
          reasonCode: hadDelegationTuple ? 'delegation_denied' : 'delegation_missing',
          detail: hadDelegationTuple
            ? 'Agent delegation window has expired or failed condition verification.'
            : 'Agent lacks explicit delegation to act on behalf of the declared actor.',
        }
      }

      const capProof = this.checkRelationProof(
        agentRef,
        capabilityInvocationRelation,
        requiredCapabilityRef,
        evalContext,
        new Set<string>(),
      )
      if (!capProof.allowed) {
        return {
          verdict: 'deny',
          reasonCode: 'capability_missing',
          detail:
            'Agent principal lacks operation-scoped capability grant for the requested resource class.',
        }
      }

      const actorProof = this.checkRelationProof(
        actorRef,
        targetRelation,
        resourceRef,
        evalContext,
        new Set<string>(),
      )
      if (!actorProof.allowed) {
        return {
          verdict: 'deny',
          reasonCode: 'actor_unauthorized',
          detail:
            'Delegating actor is not authorized for the requested action on the target resource.',
        }
      }

      if (storeCapabilityMismatch) {
        return {
          verdict: 'deny',
          reasonCode: 'capability_missing',
          detail:
            'Target resource is not bound to the capability class required by the requested action.',
        }
      }

      const proofExpiresAtMs = minExpiry(
        minExpiry(delegationProof.maxExpiresAtMs, capProof.maxExpiresAtMs),
        actorProof.maxExpiresAtMs,
      )
      return {
        verdict: 'permit',
        reasonCode: 'relationship_permitted',
        ...(proofExpiresAtMs !== undefined ? { proofExpiresAtMs } : {}),
      }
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
      const userProof = this.checkRelationProof(
        userRef,
        targetRelation,
        resourceRef,
        evalContext,
        new Set<string>(),
      )
      if (!userProof.allowed) {
        return {
          verdict: 'deny',
          reasonCode: 'relationship_denied',
          detail:
            'User principal is not authorized for the requested action on the target resource.',
        }
      }

      if (storeCapabilityMismatch) {
        return {
          verdict: 'deny',
          reasonCode: 'capability_missing',
          detail:
            'Target resource is not bound to the capability class required by the requested action.',
        }
      }

      return {
        verdict: 'permit',
        reasonCode: 'relationship_permitted',
        ...(userProof.maxExpiresAtMs !== undefined
          ? { proofExpiresAtMs: userProof.maxExpiresAtMs }
          : {}),
      }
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
    const capProof = this.checkRelationProof(
      serviceRef,
      capabilityInvocationRelation,
      requiredCapabilityRef,
      evalContext,
      new Set<string>(),
    )
    if (!capProof.allowed) {
      return {
        verdict: 'deny',
        reasonCode: 'capability_missing',
        detail:
          'Service principal lacks operation-scoped capability grant for the requested resource class.',
      }
    }

    const serviceProof = this.checkRelationProof(
      serviceRef,
      targetRelation,
      resourceRef,
      evalContext,
      new Set<string>(),
    )
    if (!serviceProof.allowed) {
      return {
        verdict: 'deny',
        reasonCode: 'relationship_denied',
        detail:
          'Service principal is not authorized for the requested action on the target resource.',
      }
    }

    if (storeCapabilityMismatch) {
      return {
        verdict: 'deny',
        reasonCode: 'capability_missing',
        detail:
          'Target resource is not bound to the capability class required by the requested action.',
      }
    }

    const proofExpiresAtMs = minExpiry(capProof.maxExpiresAtMs, serviceProof.maxExpiresAtMs)
    return {
      verdict: 'permit',
      reasonCode: 'relationship_permitted',
      ...(proofExpiresAtMs !== undefined ? { proofExpiresAtMs } : {}),
    }
  }

  private getBoundCapabilityClasses(resourceRef: string): readonly string[] {
    const direct = this.extractDirectCapabilityClasses(resourceRef)
    if (direct.length > 0) {
      return direct
    }
    const parentDevices = this.tuplesByObjectRelation.get(`${resourceRef}#parent_device`)
    if (parentDevices === undefined || parentDevices.length === 0) {
      return []
    }
    const inherited = new Set<string>()
    for (const parentTuple of parentDevices) {
      for (const cls of this.extractDirectCapabilityClasses(parentTuple.user)) {
        inherited.add(cls)
      }
    }
    return [...inherited]
  }

  private extractDirectCapabilityClasses(resourceRef: string): readonly string[] {
    const tuples = this.tuplesByObjectRelation.get(`${resourceRef}#capability_class`)
    if (tuples === undefined || tuples.length === 0) {
      return []
    }
    const classes: string[] = []
    for (const tuple of tuples) {
      const parsed = parseFgaRef(tuple.user)
      if (parsed.type === 'capability_class' && parsed.relation === undefined) {
        classes.push(decodeFgaId(parsed.id))
      }
    }
    return classes
  }

  private hasRawTuple(userRef: string, relation: string, objectRef: string): boolean {
    const bucket = this.tuplesByObjectRelation.get(`${objectRef}#${relation}`)
    if (bucket === undefined) return false
    return bucket.some((tuple) => tuple.user === userRef)
  }

  private evaluateTupleCondition(
    tuple: FgaRelationshipTuple,
    evalContext: Readonly<Record<string, FgaConditionValue>>,
  ): ConditionEvaluationResult {
    if (tuple.condition === undefined) {
      return { satisfied: true }
    }
    const condDef = this.model.conditions.get(tuple.condition.name)
    if (condDef === undefined) {
      return { satisfied: false }
    }
    return evaluateCondition(condDef, tuple.condition.context, evalContext)
  }

  private checkRelationProof(
    userRef: string,
    relation: string,
    objectRef: string,
    evalContext: Readonly<Record<string, FgaConditionValue>>,
    visited: Set<string>,
  ): ProofResult {
    const visitKey = `${userRef}|${relation}|${objectRef}`
    if (visited.has(visitKey)) {
      return { allowed: false }
    }

    let parsedObj: ReturnType<typeof parseFgaRef>
    try {
      parsedObj = parseFgaRef(objectRef)
    } catch {
      return { allowed: false }
    }
    if (parsedObj.relation !== undefined || parsedObj.isWildcard) {
      return { allowed: false }
    }

    const typeDef = this.model.types.get(parsedObj.type)
    const relDef = typeDef?.relations.get(relation)
    if (relDef === undefined) {
      return { allowed: false }
    }

    visited.add(visitKey)
    try {
      return this.evalRewriteProof(
        userRef,
        relation,
        objectRef,
        relDef.rewrite,
        evalContext,
        visited,
      )
    } finally {
      visited.delete(visitKey)
    }
  }

  private evalRewriteProof(
    userRef: string,
    currentRelation: string,
    objectRef: string,
    expr: FgaRewriteExpr,
    evalContext: Readonly<Record<string, FgaConditionValue>>,
    visited: Set<string>,
  ): ProofResult {
    switch (expr.kind) {
      case 'direct': {
        const tuples = this.tuplesByObjectRelation.get(`${objectRef}#${currentRelation}`)
        if (tuples === undefined) return { allowed: false }
        let matched = false
        let bestExpiresAtMs: number | undefined
        for (const tuple of tuples) {
          const condResult = this.evaluateTupleCondition(tuple, evalContext)
          if (!condResult.satisfied) {
            continue
          }
          if (tuple.user === userRef) {
            if (!matched) {
              matched = true
              bestExpiresAtMs = condResult.boundExpiresAtMs
            } else {
              bestExpiresAtMs = maxExpiry(bestExpiresAtMs, condResult.boundExpiresAtMs)
            }
            continue
          }
          const parsedTupleUser = parseFgaRef(tuple.user)
          if (parsedTupleUser.relation !== undefined) {
            const targetObj = `${parsedTupleUser.type}:${parsedTupleUser.id}`
            const nested = this.checkRelationProof(
              userRef,
              parsedTupleUser.relation,
              targetObj,
              evalContext,
              visited,
            )
            if (nested.allowed) {
              const combined = minExpiry(condResult.boundExpiresAtMs, nested.maxExpiresAtMs)
              if (!matched) {
                matched = true
                bestExpiresAtMs = combined
              } else {
                bestExpiresAtMs = maxExpiry(bestExpiresAtMs, combined)
              }
            }
          }
        }
        return matched
          ? {
              allowed: true,
              ...(bestExpiresAtMs !== undefined ? { maxExpiresAtMs: bestExpiresAtMs } : {}),
            }
          : { allowed: false }
      }

      case 'computed':
        return this.checkRelationProof(userRef, expr.relation, objectRef, evalContext, visited)

      case 'ttu': {
        const parentTuples = this.tuplesByObjectRelation.get(
          `${objectRef}#${expr.tuplesetRelation}`,
        )
        if (parentTuples === undefined) return { allowed: false }
        let matched = false
        let bestExpiresAtMs: number | undefined
        for (const parentTuple of parentTuples) {
          const condResult = this.evaluateTupleCondition(parentTuple, evalContext)
          if (!condResult.satisfied) {
            continue
          }
          const nested = this.checkRelationProof(
            userRef,
            expr.computedRelation,
            parentTuple.user,
            evalContext,
            visited,
          )
          if (nested.allowed) {
            const combined = minExpiry(condResult.boundExpiresAtMs, nested.maxExpiresAtMs)
            if (!matched) {
              matched = true
              bestExpiresAtMs = combined
            } else {
              bestExpiresAtMs = maxExpiry(bestExpiresAtMs, combined)
            }
          }
        }
        return matched
          ? {
              allowed: true,
              ...(bestExpiresAtMs !== undefined ? { maxExpiresAtMs: bestExpiresAtMs } : {}),
            }
          : { allowed: false }
      }

      case 'union': {
        let matched = false
        let bestExpiresAtMs: number | undefined
        for (const child of expr.children) {
          const res = this.evalRewriteProof(
            userRef,
            currentRelation,
            objectRef,
            child,
            evalContext,
            visited,
          )
          if (res.allowed) {
            if (!matched) {
              matched = true
              bestExpiresAtMs = res.maxExpiresAtMs
            } else {
              bestExpiresAtMs = maxExpiry(bestExpiresAtMs, res.maxExpiresAtMs)
            }
          }
        }
        return matched
          ? {
              allowed: true,
              ...(bestExpiresAtMs !== undefined ? { maxExpiresAtMs: bestExpiresAtMs } : {}),
            }
          : { allowed: false }
      }

      case 'intersection': {
        let tightestExpiresAtMs: number | undefined
        for (const child of expr.children) {
          const res = this.evalRewriteProof(
            userRef,
            currentRelation,
            objectRef,
            child,
            evalContext,
            visited,
          )
          if (!res.allowed) {
            return { allowed: false }
          }
          tightestExpiresAtMs = minExpiry(tightestExpiresAtMs, res.maxExpiresAtMs)
        }
        return {
          allowed: true,
          ...(tightestExpiresAtMs !== undefined ? { maxExpiresAtMs: tightestExpiresAtMs } : {}),
        }
      }

      case 'exclusion': {
        const base = this.evalRewriteProof(
          userRef,
          currentRelation,
          objectRef,
          expr.base,
          evalContext,
          visited,
        )
        if (!base.allowed) {
          return { allowed: false }
        }
        const subtract = this.evalRewriteProof(
          userRef,
          currentRelation,
          objectRef,
          expr.subtract,
          evalContext,
          visited,
        )
        if (subtract.allowed) {
          return { allowed: false }
        }
        return base
      }
    }
  }
}
