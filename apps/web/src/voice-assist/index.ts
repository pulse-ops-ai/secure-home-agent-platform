/**
 * Stage B Home Assistant Assist Conversation Agent bridge and local Wyoming
 * Piper TTS TCP protocol adapter (`@secure-home/web`).
 */
export {
  createVoiceAssistBridge,
  detectAssistSpoofedHeaders,
  startVoiceAssistHttpServer,
  VoiceAssistBridge,
  type AssistConversationRequest,
  type AssistConversationResponse,
  type AssistHeaderMap,
  type AssistTtsSummary,
  type HandleAssistConversationInput,
  type HandleAssistConversationResult,
  type RunningVoiceAssistHttpServer,
  type VoiceAssistAuditEvent,
  type VoiceAssistBridgeOptions,
  type VoiceCallerSessionFailureReason,
  type VoiceCallerSessionResolution,
  type VoiceCallerSessionResolver,
} from './assist-bridge.js'
export {
  encodeWyomingEventFrame,
  FakeWyomingPiperServer,
  WyomingPiperClient,
  WyomingProtocolError,
  type FakeWyomingPiperFaultMode,
  type FakeWyomingPiperRecordedRequest,
  type FakeWyomingPiperServerOptions,
  type WyomingAudioFormat,
  type WyomingPiperClientOptions,
  type WyomingProtocolErrorCode,
  type WyomingSynthesizeOptions,
  type WyomingSynthesizeResult,
} from './wyoming-piper.js'
