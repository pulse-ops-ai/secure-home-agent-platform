/**
 * Strictly isolated, offline read-only Gridwise telemetry adapter and solar
 * generation normalizer confined to `services/control-plane/src/gridwise/`.
 */
export {
  CountingSolarGenerationSubstrateReader,
  ReadOnlyGridwiseClient,
  type GridwiseFetchLike,
  type ReadOnlyGridwiseClientOptions,
  type SolarGenerationSubstrateReader,
  type SolarSubstrateReadMetricsSnapshot,
} from './client.js'
export {
  assertValidGridwiseAccessToken,
  DEFAULT_GRIDWISE_MAX_AGE_SECONDS,
  DEFAULT_GRIDWISE_MAX_FUTURE_SKEW_SECONDS,
  DEFAULT_GRIDWISE_TIMEOUT_MS,
  GridwiseConfigurationError,
  GridwiseCredentialBox,
  isGridwiseTokenProvider,
  MAX_GRIDWISE_ALLOWED_FUTURE_SKEW_SECONDS,
  MAX_GRIDWISE_RESPONSE_BYTES,
  parseReadOnlyGridwiseConfig,
  sanitizeGridwiseText,
  wrapGridwiseTokenProvider,
  type GridwiseConfigIssue,
  type GridwiseTokenProvider,
  type ReadOnlyGridwiseConfig,
  type ReadOnlyGridwiseConfigInput,
} from './credential.js'
export {
  FakeGridwiseServer,
  type FakeGridwiseMode,
  type FakeGridwiseRecordedRequest,
  type FakeGridwiseServerOptions,
} from './fake-server.js'
export {
  buildWarningsForSolarGenerationOutcome,
  ENERGY_TELEMETRY_AUTH_DEPENDENCY,
  ENERGY_TELEMETRY_PROVIDER_DEPENDENCY,
  MIN_PLAUSIBLE_SOLAR_STANDBY_W,
  normalizeSolarGenerationState,
  parseStrictSolarTimestampMicros,
  type EnergyTelemetryDependency,
  type NormalizeSolarGenerationInput,
  type SolarTelemetrySourceInput,
} from './normalizer.js'
