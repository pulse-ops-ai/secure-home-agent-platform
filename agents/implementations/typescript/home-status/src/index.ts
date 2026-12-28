/**
 * `@secure-home/agent-home-status` — Offline deterministic read-only household
 * home-status agent and versioned R0 execution profile helpers (GitHub Issue #37,
 * Assignment 9 Track 4).
 *
 * Consumes household state strictly via `@secure-home/agent-sdk` and holds ZERO
 * Home Assistant, OpenFGA, database, NestJS, Fastify, LLM SDK, or
 * `@secure-home/control-plane` dependencies.
 */
export { createHomeStatusAgent, HomeStatusAgent } from './agent.js'
export {
  containsRawSubstrateEntityId,
  HomeStatusAgentConfigurationError,
  MAX_HOME_STATUS_QUESTION_LENGTH,
  resolveHomeStatusIntent,
  validateDoorCatalog,
} from './intent.js'
export {
  computeExecutionProfileDigest,
  HOME_STATUS_EXECUTION_PROFILE_RAW_JSON,
  HOME_STATUS_OFFLINE_ADAPTER_ID,
  HOME_STATUS_OFFLINE_PLACEHOLDER_IMAGE_DIGEST,
  HOME_STATUS_PRINCIPAL_SUB,
  HOME_STATUS_PROFILE_NAME,
  HOME_STATUS_PROFILE_VERSION,
  HOME_STATUS_REQUIRED_CAPABILITY,
  HOME_STATUS_REQUIRED_TOOL,
  loadHomeStatusExecutionProfile,
  validateHomeStatusProfileGrant,
} from './profile.js'
export type {
  HomeStatusAgentOptions,
  HomeStatusAgentResult,
  HomeStatusAnswerKind,
  HomeStatusAskOptions,
  HomeStatusClarificationCandidate,
  HomeStatusClarificationNeededResult,
  HomeStatusClosingResult,
  HomeStatusContradictoryResult,
  HomeStatusDegradedResult,
  HomeStatusDoorCatalogEntry,
  HomeStatusFreshClosedResult,
  HomeStatusFreshOpenResult,
  HomeStatusIntentResolution,
  HomeStatusOpeningResult,
  HomeStatusProfileDeniedResult,
  HomeStatusProfileGrantValidationResult,
  HomeStatusQuestionPolarity,
  HomeStatusRefusalReason,
  HomeStatusRefusedUngrantedResult,
  HomeStatusResolvedDoor,
  HomeStatusRunEvidence,
  HomeStatusStaleResult,
  HomeStatusStoppedOrPartialResult,
  HomeStatusUnauthorizedResult,
  HomeStatusUnavailableResult,
  HomeStatusUnknownResult,
  TrustedAgentRunContext,
} from './types.js'
