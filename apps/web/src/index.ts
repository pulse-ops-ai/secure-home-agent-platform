/**
 * `@secure-home/web` — Household local interactive text client application
 * (GitHub Issue #38, Assignment 9 Track 5; ADR-0012 §4).
 *
 * Pure client boundary (Workspace Layer 99 -> Layers 5 & 4 ONLY): consumes
 * household status strictly through `@secure-home/agent-home-status` and
 * `@secure-home/agent-sdk` over real control-plane HTTP. Holds ZERO
 * `@secure-home/control-plane`, Home Assistant, OpenFGA, database, or Next.js
 * dependencies.
 */
export {
  formatAuditLines,
  formatHelpLines,
  formatScenarioCatalogLines,
  formatSessionStatusLines,
  formatTurnLines,
  formatWelcomeLines,
  processReplLine,
  runInteractiveRepl,
  type ReplIo,
  type ReplLineOutcome,
  type ReplOutcomeKind,
  type RunInteractiveReplOptions,
  type RunInteractiveReplSummary,
} from './repl.js'
export {
  AVAILABLE_INTERACTIVE_AGENTS,
  createInteractiveHomeStatusSession,
  HOME_STATUS_AGENT_DESCRIPTOR,
  HOME_STATUS_AGENT_ID,
  INTERACTIVE_SCENARIO_CATALOG,
  InteractiveHomeStatusSession,
  resolveInteractiveScenarioId,
  type InteractiveAgentDescriptor,
  type InteractiveAskResult,
  type InteractiveHomeStatusSessionOptions,
  type InteractiveScenarioDescriptor,
  type InteractiveSelectAgentResult,
  type InteractiveSelectScenarioResult,
  type InteractiveSessionMode,
  type InteractiveSessionStatus,
  type InteractiveTurnRecord,
  type InteractiveTurnWarning,
  type ScenarioController,
  type ScenarioStateSnapshot,
  type SessionIdKind,
  type TurnAuditSummary,
} from './session.js'
export {
  createVoiceAssistBridge,
  detectAssistSpoofedHeaders,
  encodeWyomingEventFrame,
  FakeWyomingPiperServer,
  startVoiceAssistHttpServer,
  VoiceAssistBridge,
  WyomingPiperClient,
  WyomingProtocolError,
  type AssistConversationRequest,
  type AssistConversationResponse,
  type AssistHeaderMap,
  type AssistTtsSummary,
  type FakeWyomingPiperFaultMode,
  type FakeWyomingPiperRecordedRequest,
  type FakeWyomingPiperServerOptions,
  type HandleAssistConversationInput,
  type HandleAssistConversationResult,
  type RunningVoiceAssistHttpServer,
  type VoiceAssistAuditEvent,
  type VoiceAssistAuthPreflightFailure,
  type VoiceAssistAuthPreflightResult,
  type VoiceAssistAuthPreflightSuccess,
  type VoiceAssistBridgeOptions,
  type VoiceCallerSessionFailureReason,
  type VoiceCallerSessionResolution,
  type VoiceCallerSessionResolver,
  type WyomingAudioFormat,
  type WyomingPiperClientOptions,
  type WyomingProtocolErrorCode,
  type WyomingSynthesizeOptions,
  type WyomingSynthesizeResult,
} from './voice-assist/index.js'
