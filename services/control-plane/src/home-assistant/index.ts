/**
 * Strictly isolated, offline read-only Home Assistant TypeScript WebSocket
 * client and canonical state normalizer (Issue #29).
 *
 * Placement: confined exclusively to `services/control-plane/src/home-assistant/`
 * per ADR-0004, ADR-0012 §5, and `packages/README.md`. Live activation remains
 * gated on U10 (Home Assistant credential strategy) and Issue #15.
 */

export {
  HomeAssistantAuthenticationError,
  HomeAssistantClientError,
  MAX_BUFFERED_STATE_EVENTS,
  MAX_DELETION_TOMBSTONES,
  ReadOnlyHomeAssistantClient,
  type HaConnectionHealthSnapshot,
  type HaRegistrySnapshot,
  type HaStateChangeNotification,
  type HaWebSocketCloseEvent,
  type HaWebSocketFactory,
  type HaWebSocketLike,
  type HaWebSocketMessageEvent,
  type HomeAssistantClientErrorCode,
  type ReadOnlyHomeAssistantClientOptions,
} from './client.js'
export {
  assertValidAccessToken,
  DEFAULT_MAX_FUTURE_SKEW_SECONDS,
  HomeAssistantConfigurationError,
  HomeAssistantCredentialBox,
  isHomeAssistantTokenProvider,
  MAX_ALLOWED_FUTURE_SKEW_SECONDS,
  parseReadOnlyHomeAssistantConfig,
  sanitizeHomeAssistantText,
  wrapTokenProvider,
  type HomeAssistantConfigIssue,
  type HomeAssistantTokenProvider,
  type ReadOnlyHomeAssistantConfig,
  type ReadOnlyHomeAssistantConfigInput,
} from './credential.js'
export {
  FileHomeAssistantTokenProvider,
  type FileHomeAssistantTokenProviderOptions,
} from './file-token-provider.js'
export {
  buildProblemDetailsForGarageDoorOutcome,
  buildWarningsForGarageDoorOutcome,
  computeStateFreshnessStatus,
  HA_CONNECTION_STATES,
  HA_READONLY_ADAPTER_DEPENDENCY,
  isFutureSkewedTimestamp,
  normalizeGarageDoorState,
  resolveHaObservedAt,
  type CachedHaEntityState,
  type HaConnectionState,
  type NormalizeGarageDoorStateInput,
  type StateFreshnessReceiptMetadata,
} from './normalizer.js'
export {
  ALLOWED_HA_EVENT_SUBSCRIPTIONS,
  assertReadOnlyOutboundFrame,
  assertReadOnlyOutboundMessage,
  HaEntityIdSchema,
  HaEntityStateSchema,
  HaProtocolParseError,
  HaResultErrorSchema,
  normalizeHaTimestampToUtcIso,
  parseHaAreaRegistryResult,
  parseHaDeviceRegistryResult,
  parseHaEntityRegistryDisplayResult,
  parseHaInboundFrame,
  parseHaStatesResult,
  parseIsoUtcMicros,
  READ_ONLY_HA_COMMAND_TYPES,
  ReadOnlyProtocolViolationError,
  serializeReadOnlyOutboundMessage,
  type AllowedHaEventSubscription,
  type HaAreaRegistryEntry,
  type HaAreaRegistryOutboundMessage,
  type HaAuthInvalidFrame,
  type HaAuthOkFrame,
  type HaAuthOutboundMessage,
  type HaAuthRequiredFrame,
  type HaDeviceRegistryEntry,
  type HaDeviceRegistryOutboundMessage,
  type HaEntityRegistryDisplayEntry,
  type HaEntityRegistryDisplayOutboundMessage,
  type HaEntityState,
  type HaGetStatesOutboundMessage,
  type HaInboundFrame,
  type HaPingOutboundMessage,
  type HaPongFrame,
  type HaResultError,
  type HaResultFailureFrame,
  type HaResultSuccessFrame,
  type HaStateChangedEventFrame,
  type HaSubscribeStateChangedOutboundMessage,
  type ParsedIsoUtcMicros,
  type ReadOnlyHaCommandType,
  type ReadOnlyHaOutboundMessage,
  type ReadOnlyProtocolViolationCode,
} from './protocol.js'
export {
  HA_READONLY_REGISTRY_SOURCE,
  toSubstrateRegistrySnapshot,
  type ToSubstrateRegistrySnapshotOptions,
} from './registry-bridge.js'
