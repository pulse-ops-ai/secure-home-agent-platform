/**
 * Degraded-mode posture resolution helpers (ADR-0009, docs/architecture/degraded-mode.md).
 *
 * Enforces three non-negotiable invariants:
 *   1. `BOUNDED` resolves to `FAIL_CLOSED` until U1 is closed by an ADR.
 *   2. Unclassified capabilities (`undefined`) fail closed.
 *   3. `EMERGENCY` is never available to interactive human or agent API callers
 *      — only deterministic predeclared local life-safety policies.
 */
import type {
  AuthorizationReasonCodeT,
  DegradedModeClassT,
  DegradedRequesterClassT,
  EffectiveDegradedPostureT,
  OutageModeT,
  ProblemCodeT,
} from '@secure-home/contracts'

export interface ClassifyDegradedOperationInput {
  readonly declaredClass?: DegradedModeClassT
  readonly requester: DegradedRequesterClassT
  readonly outageMode: OutageModeT
  readonly unavailableDependency: string
}

export interface DegradedOperationResolution {
  readonly declaredClass: DegradedModeClassT | 'UNCLASSIFIED'
  readonly effectivePosture: EffectiveDegradedPostureT
  readonly permitted: boolean
  readonly requester: DegradedRequesterClassT
  readonly outageMode: OutageModeT
  readonly unavailableDependency: string
  readonly reasonCode: AuthorizationReasonCodeT
  readonly problemCode?: ProblemCodeT
  readonly u1BoundedFallbackApplied: boolean
  readonly requiresAudit: true
}

/**
 * Resolves a declared degraded-mode class to its enforceable runtime posture.
 * `BOUNDED` and `undefined` (unclassified) ALWAYS resolve to `FAIL_CLOSED`.
 */
export const resolveEffectiveDegradedPosture = (
  declared: DegradedModeClassT | undefined,
  requester?: DegradedRequesterClassT,
): EffectiveDegradedPostureT => {
  if (declared === undefined) return 'FAIL_CLOSED'
  switch (declared) {
    case 'CONTINUE':
      return 'CONTINUE'
    case 'BOUNDED':
      // U1 remains OPEN: no bounded local authority mechanism is chosen yet.
      return 'FAIL_CLOSED'
    case 'FAIL_CLOSED':
      return 'FAIL_CLOSED'
    case 'EMERGENCY':
      // ADR-0009 §2: EMERGENCY applies ONLY when requester is explicitly
      // `predeclared_local_automation`. Omitted or other requesters fail closed.
      return requester === 'predeclared_local_automation' ? 'EMERGENCY' : 'FAIL_CLOSED'
  }
}

export const classifyDegradedOperation = (
  input: ClassifyDegradedOperationInput,
): DegradedOperationResolution => {
  const dependency = input.unavailableDependency.trim()
  if (dependency.length === 0) {
    throw new Error('Degraded-mode classification requires a non-empty unavailableDependency')
  }

  if (input.declaredClass === undefined) {
    return {
      declaredClass: 'UNCLASSIFIED',
      effectivePosture: 'FAIL_CLOSED',
      permitted: false,
      requester: input.requester,
      outageMode: input.outageMode,
      unavailableDependency: dependency,
      reasonCode: 'unclassified_capability',
      problemCode: 'degraded.unclassified_fail_closed',
      u1BoundedFallbackApplied: false,
      requiresAudit: true,
    }
  }

  if (input.declaredClass === 'BOUNDED') {
    return {
      declaredClass: 'BOUNDED',
      effectivePosture: 'FAIL_CLOSED',
      permitted: false,
      requester: input.requester,
      outageMode: input.outageMode,
      unavailableDependency: dependency,
      reasonCode: 'bounded_authority_unimplemented',
      problemCode: 'degraded.bounded_fail_closed',
      u1BoundedFallbackApplied: true,
      requiresAudit: true,
    }
  }

  const effectivePosture = resolveEffectiveDegradedPosture(input.declaredClass, input.requester)

  if (effectivePosture === 'FAIL_CLOSED') {
    return {
      declaredClass: input.declaredClass,
      effectivePosture: 'FAIL_CLOSED',
      permitted: false,
      requester: input.requester,
      outageMode: input.outageMode,
      unavailableDependency: dependency,
      reasonCode: 'degraded_fail_closed',
      problemCode: 'degraded.dependency_unavailable',
      u1BoundedFallbackApplied: false,
      requiresAudit: true,
    }
  }

  return {
    declaredClass: input.declaredClass,
    effectivePosture,
    permitted: true,
    requester: input.requester,
    outageMode: input.outageMode,
    unavailableDependency: dependency,
    reasonCode:
      effectivePosture === 'EMERGENCY'
        ? 'emergency_policy_permitted'
        : 'degraded_continue_permitted',
    u1BoundedFallbackApplied: false,
    requiresAudit: true,
  }
}
