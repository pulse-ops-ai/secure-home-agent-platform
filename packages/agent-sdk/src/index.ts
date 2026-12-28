/**
 * `@secure-home/agent-sdk` — Governed, capability-scoped household agent SDK
 * (GitHub Issue #36, Assignment 9 Track 3 + Assignment 11 Track 3).
 *
 * Exposes ONLY the approved read-only household state capabilities:
 * - `garage.getDoorState` (`household.garage.read`, `GetGarageDoorState`)
 * - `energy.getSolarGeneration` (`household.energy.solar.read`, `GetSolarGeneration`)
 *
 * Intentionally exports ZERO generic HTTP client methods (`request`, `get`,
 * `post`, `fetch`), ZERO actuation methods, ZERO battery/preference control
 * methods, ZERO camera/lock/alarm/presence/history/load capabilities, and ZERO
 * direct Home Assistant, Gridwise, OpenFGA, or database dependencies.
 */
export {
  AGENT_SDK_APPROVED_TOOLS,
  AGENT_SDK_CAPABILITY_CATALOG,
  GARAGE_DOOR_STATE_TOOL_DECLARATION,
  SOLAR_GENERATION_STATE_TOOL_DECLARATION,
} from './capabilities.js'
export { createHouseholdAgentSdk } from './client.js'
export {
  createFetchAgentSdkTransport,
  createSyntheticAgentSdkTransport,
  createSyntheticJsonResponse,
  createSyntheticProblemResponse,
  FetchAgentSdkTransport,
  SyntheticAgentSdkTransport,
} from './transport.js'
export type {
  FetchAgentSdkTransportOptions,
  FetchLike,
  SyntheticAgentSdkHandler,
  SyntheticAgentSdkHandlerContext,
  SyntheticRecordedCall,
} from './transport.js'
export type {
  AgentSdkApprovedToolDeclaration,
  AgentSdkCallContext,
  AgentSdkCapabilityCatalog,
  AgentSdkCorrelation,
  AgentSdkDegradedUnavailableCode,
  AgentSdkDeniedCode,
  AgentSdkRunAttribution,
  AgentSdkTokenProvider,
  AgentSdkTransport,
  AgentSdkTransportErrorReason,
  AgentSdkTransportRequest,
  AgentSdkTransportResponse,
  AgentSdkUnauthenticatedCode,
  GarageDoorStateToolDeclaration,
  GetGarageDoorStateAmbiguousTopologyResult,
  GetGarageDoorStateDeniedResult,
  GetGarageDoorStateDegradedUnavailableResult,
  GetGarageDoorStateInput,
  GetGarageDoorStateInvalidInputResult,
  GetGarageDoorStateNotFoundResult,
  GetGarageDoorStateOkResult,
  GetGarageDoorStateResult,
  GetGarageDoorStateTransportErrorResult,
  GetGarageDoorStateUnauthenticatedResult,
  GetSolarGenerationInput,
  GetSolarGenerationOkResult,
  GetSolarGenerationResult,
  HouseholdAgentSdk,
  HouseholdAgentSdkOptions,
  SolarGenerationStateToolDeclaration,
} from './types.js'
export {
  AgentSdkConfigurationError,
  DEFAULT_AGENT_SDK_TIMEOUT_MS,
  MAX_AGENT_SDK_RESPONSE_BYTES,
  MAX_AGENT_SDK_TIMEOUT_MS,
} from './validation.js'
