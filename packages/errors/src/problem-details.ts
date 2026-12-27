/**
 * RFC 9457 ProblemDetails builders and discriminators backed by the single
 * Zod schema authority in `@secure-home/contracts`.
 */
import {
  PROBLEM_DETAILS_ID,
  PROBLEM_DETAILS_VERSION,
  ProblemDetails,
  type CorrelationIdT,
  type DecidingControlT,
  type DegradedModeClassT,
  type EffectiveDegradedPostureT,
  type ProblemCodeT,
  type ProblemDetailsT,
  type ProblemFieldErrorT,
} from '@secure-home/contracts'
import { resolveEffectiveDegradedPosture } from './degraded.js'
import { PROBLEM_TAXONOMY } from './taxonomy.js'

export interface ProblemCorrelation {
  readonly requestId?: CorrelationIdT
  readonly correlationId?: CorrelationIdT
  readonly instance?: string
}

export interface CreateProblemDetailsInput extends ProblemCorrelation {
  readonly code: ProblemCodeT
  readonly detail: string
  readonly status?: number
  readonly title?: string
  readonly decidingControl?: DecidingControlT
  readonly unavailableDependency?: string
  readonly degradedMode?: DegradedModeClassT
  readonly effectiveDegradedPosture?: EffectiveDegradedPostureT
  readonly fieldErrors?: readonly ProblemFieldErrorT[]
}

export const createProblemDetails = (input: CreateProblemDetailsInput): ProblemDetailsT => {
  const entry = PROBLEM_TAXONOMY[input.code]
  const decidingControl = input.decidingControl

  if (entry.requiresDecidingControl && decidingControl === undefined) {
    throw new Error(
      `Problem code "${input.code}" requires an explicit decidingControl (ADR-0005: denials without a deciding control are a defect)`,
    )
  }

  if (
    entry.expectedDecidingControl !== undefined &&
    decidingControl !== undefined &&
    decidingControl !== entry.expectedDecidingControl
  ) {
    throw new Error(
      `Problem code "${input.code}" expects decidingControl "${entry.expectedDecidingControl}", got "${decidingControl}"`,
    )
  }

  if (
    entry.requiresUnavailableDependency &&
    (input.unavailableDependency === undefined || input.unavailableDependency.trim().length === 0)
  ) {
    throw new Error(
      `Problem code "${input.code}" requires a non-empty unavailableDependency (ADR-0009: degraded refusals must name the unavailable dependency)`,
    )
  }

  const effectivePosture =
    input.effectiveDegradedPosture ??
    (input.degradedMode !== undefined
      ? resolveEffectiveDegradedPosture(input.degradedMode)
      : undefined)

  return ProblemDetails.parse({
    contract_id: PROBLEM_DETAILS_ID,
    contract_version: PROBLEM_DETAILS_VERSION,
    type: entry.type,
    title: input.title ?? entry.title,
    status: input.status ?? entry.defaultStatus,
    code: entry.code,
    detail: input.detail,
    ...(input.instance !== undefined ? { instance: input.instance } : {}),
    ...(input.requestId !== undefined ? { request_id: input.requestId } : {}),
    ...(input.correlationId !== undefined ? { correlation_id: input.correlationId } : {}),
    ...(decidingControl !== undefined ? { deciding_control: decidingControl } : {}),
    ...(input.unavailableDependency !== undefined
      ? { unavailable_dependency: input.unavailableDependency }
      : {}),
    ...(input.degradedMode !== undefined ? { degraded_mode: input.degradedMode } : {}),
    ...(effectivePosture !== undefined ? { effective_degraded_posture: effectivePosture } : {}),
    ...(input.fieldErrors !== undefined ? { field_errors: [...input.fieldErrors] } : {}),
  })
}

export const createValidationProblem = (
  detail: string,
  fieldErrors: readonly ProblemFieldErrorT[],
  correlation?: ProblemCorrelation,
): ProblemDetailsT =>
  createProblemDetails({
    code: 'validation.invalid_input',
    detail,
    fieldErrors,
    ...correlation,
  })

export const createDeniedProblem = (input: {
  readonly code:
    | 'authorization.denied'
    | 'authorization.delegation_denied'
    | 'safety.policy_denied'
    | 'sandbox.capability_denied'
  readonly decidingControl: DecidingControlT
  readonly detail: string
  readonly requestId?: CorrelationIdT
  readonly correlationId?: CorrelationIdT
  readonly instance?: string
}): ProblemDetailsT => createProblemDetails(input)

export const createBindingFailureProblem = (input: {
  readonly detail: string
  readonly decidingControl?: DecidingControlT
  readonly requestId?: CorrelationIdT
  readonly correlationId?: CorrelationIdT
  readonly instance?: string
}): ProblemDetailsT =>
  createProblemDetails({
    code: 'authorization.binding_failure',
    decidingControl: input.decidingControl ?? 'authorization',
    detail: input.detail,
    ...(input.requestId !== undefined ? { requestId: input.requestId } : {}),
    ...(input.correlationId !== undefined ? { correlationId: input.correlationId } : {}),
    ...(input.instance !== undefined ? { instance: input.instance } : {}),
  })

export const createDegradedRefusalProblem = (input: {
  readonly declaredClass?: DegradedModeClassT
  readonly unavailableDependency: string
  readonly detail: string
  readonly decidingControl?: DecidingControlT
  readonly requestId?: CorrelationIdT
  readonly correlationId?: CorrelationIdT
  readonly instance?: string
}): ProblemDetailsT => {
  const code: ProblemCodeT =
    input.declaredClass === undefined
      ? 'degraded.unclassified_fail_closed'
      : input.declaredClass === 'BOUNDED'
        ? 'degraded.bounded_fail_closed'
        : 'degraded.dependency_unavailable'

  return createProblemDetails({
    code,
    detail: input.detail,
    unavailableDependency: input.unavailableDependency,
    effectiveDegradedPosture: 'FAIL_CLOSED',
    ...(input.declaredClass !== undefined ? { degradedMode: input.declaredClass } : {}),
    ...(input.decidingControl !== undefined ? { decidingControl: input.decidingControl } : {}),
    ...(input.requestId !== undefined ? { requestId: input.requestId } : {}),
    ...(input.correlationId !== undefined ? { correlationId: input.correlationId } : {}),
    ...(input.instance !== undefined ? { instance: input.instance } : {}),
  })
}

export const createStateObservationProblem = (input: {
  readonly stateKind: 'unknown' | 'unavailable' | 'ambiguous' | 'stale'
  readonly detail: string
  readonly unavailableDependency?: string
  readonly requestId?: CorrelationIdT
  readonly correlationId?: CorrelationIdT
  readonly instance?: string
}): ProblemDetailsT => {
  const codeMap = {
    unknown: 'state.unknown',
    unavailable: 'state.unavailable',
    ambiguous: 'state.ambiguous',
    stale: 'state.stale',
  } as const
  return createProblemDetails({
    code: codeMap[input.stateKind],
    detail: input.detail,
    ...(input.unavailableDependency !== undefined
      ? { unavailableDependency: input.unavailableDependency }
      : {}),
    ...(input.requestId !== undefined ? { requestId: input.requestId } : {}),
    ...(input.correlationId !== undefined ? { correlationId: input.correlationId } : {}),
    ...(input.instance !== undefined ? { instance: input.instance } : {}),
  })
}

export const isProblemDetails = (value: unknown): value is ProblemDetailsT =>
  ProblemDetails.safeParse(value).success

export const isBindingFailureProblem = (problem: ProblemDetailsT): boolean =>
  problem.code === 'authorization.binding_failure'

export const isAuthorizationDeniedProblem = (problem: ProblemDetailsT): boolean =>
  problem.code === 'authorization.denied' || problem.code === 'authorization.delegation_denied'

export const isDegradedProblem = (problem: ProblemDetailsT): boolean =>
  PROBLEM_TAXONOMY[problem.code].category === 'degraded'

export const isStateObservationProblem = (problem: ProblemDetailsT): boolean =>
  PROBLEM_TAXONOMY[problem.code].category === 'state_observation'
