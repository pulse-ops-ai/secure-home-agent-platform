/**
 * Structured logging and request-context propagation (ADR-0012 §14).
 *
 * Built on Winston with AsyncLocalStorage context binding and recursive
 * sensitive-key redaction. Framework-free and independent of global process
 * state; callers inject their destination stream explicitly.
 */

export {
  createRequestContextStore,
  type RequestContext,
  type RequestContextStore,
} from './context.js'
export {
  createLogger,
  LOG_LEVELS,
  type CreateLoggerOptions,
  type LogLevel,
  type StructuredLogger,
} from './logger.js'
export { isSensitiveKey, REDACTED_VALUE, redactMetadata, redactSensitiveText } from './redaction.js'
