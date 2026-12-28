/**
 * Unit, property, and hostile tests for `@secure-home/errors`
 * (`household-domain-contracts`, Issue #28: EX-HH-004, PROP-HH-002, ADV-006, MUT-004).
 */
import { describe, expect, it } from 'vitest'
import {
  DENIAL_PROBLEM_CODES,
  PROBLEM_CODES,
  PROBLEM_DETAILS_ID,
  PROBLEM_DETAILS_VERSION,
  ProblemDetails,
  UNAVAILABLE_DEPENDENCY_PROBLEM_CODES,
} from '@secure-home/contracts'
import {
  PROBLEM_TAXONOMY,
  ambiguousStateWarning,
  classifyDegradedOperation,
  createBindingFailureProblem,
  createDegradedRefusalProblem,
  createDeniedProblem,
  createProblemDetails,
  createStateObservationProblem,
  createValidationProblem,
  degradedModeActiveWarning,
  isAuthorizationDeniedProblem,
  isBindingFailureProblem,
  isDegradedProblem,
  isProblemDetails,
  isStateObservationProblem,
  resolveEffectiveDegradedPosture,
  staleFreshnessWarning,
  unavailableStateWarning,
  unknownStateWarning,
} from './index.js'

describe('error taxonomy bijection and non-overlapping codes (PROP-HH-002)', () => {
  it('maps every ProblemCode bijectively to a unique urn:secure-home:problem:... URI', () => {
    const codes = Object.keys(PROBLEM_TAXONOMY)
    expect(codes.sort()).toEqual([...PROBLEM_CODES].sort())

    const uris = Object.values(PROBLEM_TAXONOMY).map((e) => e.type)
    expect(new Set(uris).size).toBe(uris.length)
    for (const uri of uris) {
      expect(uri.startsWith('urn:secure-home:problem:')).toBe(true)
    }
  })

  it('keeps unknown, unavailable, ambiguous, stale, denied, binding_failure, and dependency_unavailable strictly distinct', () => {
    const distinctProblems = [
      createStateObservationProblem({ stateKind: 'unknown', detail: 'State not established.' }),
      createStateObservationProblem({
        stateKind: 'unavailable',
        unavailableDependency: 'device-state-adapter',
        detail: 'Adapter unreachable.',
      }),
      createStateObservationProblem({ stateKind: 'ambiguous', detail: 'Conflicting sensors.' }),
      createStateObservationProblem({ stateKind: 'stale', detail: 'Observation stale.' }),
      createDeniedProblem({
        code: 'authorization.denied',
        decidingControl: 'authorization',
        detail: 'Caller not permitted.',
      }),
      createBindingFailureProblem({ detail: 'Request digest mismatch.' }),
      createDegradedRefusalProblem({
        declaredClass: 'FAIL_CLOSED',
        unavailableDependency: 'policy-decision-point',
        detail: 'Authorization unavailable.',
      }),
    ]

    const codes = distinctProblems.map((p) => p.code)
    const types = distinctProblems.map((p) => p.type)
    expect(new Set(codes).size).toBe(distinctProblems.length)
    expect(new Set(types).size).toBe(distinctProblems.length)

    for (const problem of distinctProblems) {
      expect(isProblemDetails(problem)).toBe(true)
      expect(() => ProblemDetails.parse(problem)).not.toThrow()
    }

    const denied = distinctProblems[4]
    const bindingFailure = distinctProblems[5]
    const degraded = distinctProblems[6]
    const unknownState = distinctProblems[0]
    expect(denied).toBeDefined()
    expect(bindingFailure).toBeDefined()
    expect(degraded).toBeDefined()
    expect(unknownState).toBeDefined()

    if (denied && bindingFailure && degraded && unknownState) {
      expect(isAuthorizationDeniedProblem(denied)).toBe(true)
      expect(isBindingFailureProblem(denied)).toBe(false)
      expect(isBindingFailureProblem(bindingFailure)).toBe(true)
      expect(isAuthorizationDeniedProblem(bindingFailure)).toBe(false)
      expect(isDegradedProblem(degraded)).toBe(true)
      expect(isStateObservationProblem(unknownState)).toBe(true)
    }
  })
})

describe('fail-closed problem construction guards (EX-HH-004, ADV-006)', () => {
  it('refuses denial problems without an explicit decidingControl (ADR-0005)', () => {
    expect(() =>
      createProblemDetails({
        code: 'authorization.denied',
        detail: 'Missing control',
      }),
    ).toThrow(/decidingControl/)

    expect(() =>
      createProblemDetails({
        code: 'safety.policy_denied',
        detail: 'Missing control',
      }),
    ).toThrow(/decidingControl/)

    expect(() =>
      createProblemDetails({
        code: 'authorization.binding_failure',
        detail: 'Missing control',
      }),
    ).toThrow(/decidingControl/)

    // Mismatched decidingControl against expectedDecidingControl is refused.
    expect(() =>
      createProblemDetails({
        code: 'safety.policy_denied',
        decidingControl: 'authentication',
        detail: 'Wrong deciding control',
      }),
    ).toThrow(/expects decidingControl/)

    expect(() =>
      createProblemDetails({
        code: 'authorization.denied',
        decidingControl: 'sandbox_capability',
        detail: 'Wrong deciding control',
      }),
    ).toThrow(/expects decidingControl/)
  })

  it('refuses degraded and unavailable problems without an explicit unavailableDependency (ADR-0009)', () => {
    expect(() =>
      createProblemDetails({
        code: 'degraded.dependency_unavailable',
        detail: 'Missing dependency name',
      }),
    ).toThrow(/unavailableDependency/)

    expect(() =>
      createProblemDetails({
        code: 'degraded.bounded_fail_closed',
        detail: 'Missing dependency name',
      }),
    ).toThrow(/unavailableDependency/)

    expect(() =>
      createProblemDetails({
        code: 'state.unavailable',
        detail: 'Missing dependency name',
      }),
    ).toThrow(/unavailableDependency/)
  })

  it('keeps PROBLEM_TAXONOMY requirement flags in 1-to-1 sync with ProblemDetails 2.0.0 schema variants', () => {
    const taxonomyDenialCodes = Object.values(PROBLEM_TAXONOMY)
      .filter((entry) => entry.requiresDecidingControl)
      .map((entry) => entry.code)
      .sort()
    expect(taxonomyDenialCodes).toEqual([...DENIAL_PROBLEM_CODES].sort())

    const taxonomyUnavailableCodes = Object.values(PROBLEM_TAXONOMY)
      .filter((entry) => entry.requiresUnavailableDependency)
      .map((entry) => entry.code)
      .sort()
    expect(taxonomyUnavailableCodes).toEqual([...UNAVAILABLE_DEPENDENCY_PROBLEM_CODES].sort())

    // Direct schema parse without createProblemDetails enforces the same invariants.
    expect(
      ProblemDetails.safeParse({
        contract_id: PROBLEM_DETAILS_ID,
        contract_version: PROBLEM_DETAILS_VERSION,
        type: 'urn:secure-home:problem:authorization:denied',
        title: 'Authorization denied',
        status: 403,
        code: 'authorization.denied',
        detail: 'Missing deciding_control',
      }).success,
    ).toBe(false)

    expect(
      ProblemDetails.safeParse({
        contract_id: PROBLEM_DETAILS_ID,
        contract_version: PROBLEM_DETAILS_VERSION,
        type: 'urn:secure-home:problem:degraded:dependency-unavailable',
        title: 'Required dependency unavailable',
        status: 503,
        code: 'degraded.dependency_unavailable',
        detail: 'Missing unavailable_dependency',
      }).success,
    ).toBe(false)

    const built = createDeniedProblem({
      code: 'authorization.denied',
      decidingControl: 'authorization',
      detail: 'Denied by policy.',
    })
    expect(built.contract_version).toBe(PROBLEM_DETAILS_VERSION)
  })

  it('builds field-level RFC 9457 validation problems', () => {
    const problem = createValidationProblem(
      'Request parameters failed schema validation.',
      [
        {
          path: 'params.doorId',
          code: 'invalid_format',
          message: 'Must be a valid platform resource id.',
        },
      ],
      {
        requestId: 'req-01j0000000000000000000001',
        correlationId: 'corr-01j0000000000000000000001',
      },
    )
    expect(problem.status).toBe(400)
    expect(problem.field_errors).toHaveLength(1)
  })
})

describe('degraded-mode classification and U1 BOUNDED -> FAIL_CLOSED posture (MUT-004)', () => {
  it('resolves BOUNDED and unclassified capabilities to FAIL_CLOSED (U1)', () => {
    expect(resolveEffectiveDegradedPosture('BOUNDED')).toBe('FAIL_CLOSED')
    expect(resolveEffectiveDegradedPosture(undefined)).toBe('FAIL_CLOSED')
    expect(resolveEffectiveDegradedPosture('FAIL_CLOSED')).toBe('FAIL_CLOSED')
    expect(resolveEffectiveDegradedPosture('CONTINUE')).toBe('CONTINUE')

    const bounded = classifyDegradedOperation({
      declaredClass: 'BOUNDED',
      requester: 'interactive_human',
      outageMode: 'authz_unreachable',
      unavailableDependency: 'policy-decision-point',
    })
    expect(bounded.effectivePosture).toBe('FAIL_CLOSED')
    expect(bounded.permitted).toBe(false)
    expect(bounded.u1BoundedFallbackApplied).toBe(true)
    expect(bounded.problemCode).toBe('degraded.bounded_fail_closed')
    expect(bounded.unavailableDependency).toBe('policy-decision-point')

    const unclassified = classifyDegradedOperation({
      requester: 'agent',
      outageMode: 'wan_down',
      unavailableDependency: 'policy-decision-point',
    })
    expect(unclassified.effectivePosture).toBe('FAIL_CLOSED')
    expect(unclassified.permitted).toBe(false)
    expect(unclassified.problemCode).toBe('degraded.unclassified_fail_closed')
  })

  it('fences EMERGENCY strictly to explicit predeclared_local_automation and emits dedicated non-authz reason codes (ADR-0009 §2)', () => {
    expect(resolveEffectiveDegradedPosture('EMERGENCY')).toBe('FAIL_CLOSED')
    expect(resolveEffectiveDegradedPosture('EMERGENCY', 'predeclared_local_automation')).toBe(
      'EMERGENCY',
    )
    expect(resolveEffectiveDegradedPosture('EMERGENCY', 'interactive_human')).toBe('FAIL_CLOSED')
    expect(resolveEffectiveDegradedPosture('EMERGENCY', 'agent')).toBe('FAIL_CLOSED')

    const allowedContinue = classifyDegradedOperation({
      declaredClass: 'CONTINUE',
      requester: 'interactive_human',
      outageMode: 'wan_down',
      unavailableDependency: 'policy-decision-point',
    })
    expect(allowedContinue.permitted).toBe(true)
    expect(allowedContinue.reasonCode).toBe('degraded_continue_permitted')

    const allowedEmergency = classifyDegradedOperation({
      declaredClass: 'EMERGENCY',
      requester: 'predeclared_local_automation',
      outageMode: 'wan_down',
      unavailableDependency: 'policy-decision-point',
    })
    expect(allowedEmergency.permitted).toBe(true)
    expect(allowedEmergency.effectivePosture).toBe('EMERGENCY')
    expect(allowedEmergency.reasonCode).toBe('emergency_policy_permitted')

    const refusedAgentEmergency = classifyDegradedOperation({
      declaredClass: 'EMERGENCY',
      requester: 'agent',
      outageMode: 'authz_unreachable',
      unavailableDependency: 'policy-decision-point',
    })
    expect(refusedAgentEmergency.permitted).toBe(false)
    expect(refusedAgentEmergency.effectivePosture).toBe('FAIL_CLOSED')
  })

  it('maps BOUNDED refusal problem details cleanly to degraded.bounded_fail_closed', () => {
    const problem = createDegradedRefusalProblem({
      declaredClass: 'BOUNDED',
      unavailableDependency: 'policy-decision-point',
      detail: 'BOUNDED operations fail closed until U1 is closed by an ADR.',
    })
    expect(problem.code).toBe('degraded.bounded_fail_closed')
    expect(problem.degraded_mode).toBe('BOUNDED')
    expect(problem.effective_degraded_posture).toBe('FAIL_CLOSED')
    expect(problem.unavailable_dependency).toBe('policy-decision-point')
  })
})

describe('typed response warning helpers', () => {
  it('constructs validated freshness.stale, state.unavailable, and degraded warnings', () => {
    expect(staleFreshnessWarning('Reading older than 60s.', 'door:garage-main')).toEqual({
      code: 'freshness.stale',
      message: 'Reading older than 60s.',
      resource_id: 'door:garage-main',
    })
    expect(
      unavailableStateWarning('device-state-adapter', 'Adapter unreachable.', 'door:garage-main'),
    ).toEqual({
      code: 'state.unavailable',
      message: 'Adapter unreachable.',
      dependency: 'device-state-adapter',
      resource_id: 'door:garage-main',
    })
    expect(unknownStateWarning('State unestablished.').code).toBe('state.unknown')
    expect(ambiguousStateWarning('Sensors disagree.').code).toBe('state.ambiguous')
    expect(degradedModeActiveWarning('policy-decision-point', 'Authz unreachable.').code).toBe(
      'degraded.mode_active',
    )
  })
})
