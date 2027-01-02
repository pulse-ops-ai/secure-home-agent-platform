/**
 * Stage B offline/loopback Assist-shaped HTTP bridge and Wyoming TCP TTS
 * protocol framing adapter (`@secure-home/web`).
 *
 * Evidence boundary: exercises real loopback HTTP and real Wyoming JSONL TCP
 * framing against disposable fake servers; does NOT exercise an actual Home
 * Assistant `ConversationEntity` integration (Track 5), neural Piper TTS
 * synthesis, or physical Voice PE hardware acceptance.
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
  type VoiceAssistAuthPreflightFailure,
  type VoiceAssistAuthPreflightResult,
  type VoiceAssistAuthPreflightSuccess,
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
