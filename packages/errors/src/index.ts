/**
 * RFC 9457 problem details, stable error taxonomy, typed warnings, and
 * degraded-mode posture resolution (Issue #28, ADR-0005, ADR-0008 §3,
 * ADR-0009, ADR-0012 §14).
 */
export { classifyDegradedOperation, resolveEffectiveDegradedPosture } from './degraded.js'
export type { ClassifyDegradedOperationInput, DegradedOperationResolution } from './degraded.js'
export {
  createBindingFailureProblem,
  createDegradedRefusalProblem,
  createDeniedProblem,
  createProblemDetails,
  createStateObservationProblem,
  createValidationProblem,
  isAuthorizationDeniedProblem,
  isBindingFailureProblem,
  isDegradedProblem,
  isProblemDetails,
  isStateObservationProblem,
} from './problem-details.js'
export type { CreateProblemDetailsInput, ProblemCorrelation } from './problem-details.js'
export { getProblemTaxonomyEntry, PROBLEM_TAXONOMY } from './taxonomy.js'
export type { ProblemCategory, ProblemTaxonomyEntry } from './taxonomy.js'
export {
  ambiguousStateWarning,
  createWarning,
  degradedModeActiveWarning,
  staleFreshnessWarning,
  unavailableStateWarning,
  unknownStateWarning,
} from './warnings.js'
export type { CreateWarningInput } from './warnings.js'
