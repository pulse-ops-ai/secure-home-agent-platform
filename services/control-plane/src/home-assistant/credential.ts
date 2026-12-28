import { REDACTED_VALUE, redactSensitiveText } from '@secure-home/logging'
import { z } from 'zod'

const NODE_INSPECT_CUSTOM = Symbol.for('nodejs.util.inspect.custom')
const CONTROL_CHAR_PATTERN = /[\r\n\0]/

export const DEFAULT_MAX_FUTURE_SKEW_SECONDS = 5
export const MAX_ALLOWED_FUTURE_SKEW_SECONDS = 60

export interface HomeAssistantConfigIssue {
  readonly path: string
  readonly message: string
}

/**
 * Thrown when read-only Home Assistant client configuration or credential
 * wrapping fails validation. Error messages never echo raw tokens or URL
 * query strings.
 */
export class HomeAssistantConfigurationError extends Error {
  public readonly issues: readonly HomeAssistantConfigIssue[]

  public constructor(issues: readonly HomeAssistantConfigIssue[]) {
    const summary = issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ')
    super(`Invalid Home Assistant read-only client configuration: ${summary}`)
    this.name = 'HomeAssistantConfigurationError'
    this.issues = Object.freeze([...issues])
  }
}

/**
 * Abstraction for supplying a Home Assistant bearer token exclusively to the
 * WebSocket `auth` handshake. Supports both static opaque credential boxes and
 * future U10 short-lived per-session token providers without tying the client
 * to a single credential strategy.
 */
export interface HomeAssistantTokenProvider {
  getAccessToken(): Promise<string> | string
}

/**
 * Validates that a resolved bearer token is a non-empty string with no control
 * characters. Never echoes the candidate token in thrown errors.
 */
export function assertValidAccessToken(candidate: unknown): string {
  if (typeof candidate !== 'string') {
    throw new HomeAssistantConfigurationError([
      { path: 'credential', message: 'access token must be a non-empty string' },
    ])
  }
  if (candidate.trim().length === 0) {
    throw new HomeAssistantConfigurationError([
      { path: 'credential', message: 'access token must not be empty or whitespace-only' },
    ])
  }
  if (CONTROL_CHAR_PATTERN.test(candidate)) {
    throw new HomeAssistantConfigurationError([
      { path: 'credential', message: 'access token must not contain control characters' },
    ])
  }
  return candidate
}

/**
 * Scrubs any known secret sentinel and standard credential patterns from text
 * before it can enter structured logs or thrown errors.
 */
export function sanitizeHomeAssistantText(text: string, secretToScrub?: string): string {
  const scrubbed =
    secretToScrub !== undefined && secretToScrub.length > 0
      ? text.split(secretToScrub).join(REDACTED_VALUE)
      : text
  return redactSensitiveText(scrubbed)
}

/**
 * Opaque credential container storing a Home Assistant bearer token inside an
 * ES private slot (`#token`) so it cannot leak through `Object.keys`,
 * `Object.entries`, `JSON.stringify`, string coercion, or `util.inspect`.
 */
export class HomeAssistantCredentialBox implements HomeAssistantTokenProvider {
  readonly #token: string

  public constructor(rawToken: string) {
    const validated = assertValidAccessToken(rawToken)
    this.#token = validated
    Object.freeze(this)
  }

  public getAccessToken(): string {
    return this.#token
  }

  public toString(): string {
    return REDACTED_VALUE
  }

  public toJSON(): string {
    return REDACTED_VALUE
  }

  public [Symbol.toPrimitive](): string {
    return REDACTED_VALUE
  }

  public [NODE_INSPECT_CUSTOM](): string {
    return `HomeAssistantCredentialBox(${REDACTED_VALUE})`
  }
}

/**
 * Wraps an arbitrary `HomeAssistantTokenProvider` behind a private slot so even
 * plain-object providers cannot expose fields during serialization or inspect.
 */
class OpaqueTokenProviderWrapper implements HomeAssistantTokenProvider {
  readonly #provider: HomeAssistantTokenProvider

  public constructor(provider: HomeAssistantTokenProvider) {
    this.#provider = provider
    Object.freeze(this)
  }

  public getAccessToken(): Promise<string> | string {
    return this.#provider.getAccessToken()
  }

  public toString(): string {
    return REDACTED_VALUE
  }

  public toJSON(): string {
    return REDACTED_VALUE
  }

  public [Symbol.toPrimitive](): string {
    return REDACTED_VALUE
  }

  public [NODE_INSPECT_CUSTOM](): string {
    return `HomeAssistantTokenProvider(${REDACTED_VALUE})`
  }
}

export function isHomeAssistantTokenProvider(value: unknown): value is HomeAssistantTokenProvider {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const candidate = value as { getAccessToken?: unknown }
  return typeof candidate.getAccessToken === 'function'
}

export function wrapTokenProvider(provider: unknown): HomeAssistantTokenProvider {
  if (!isHomeAssistantTokenProvider(provider)) {
    throw new HomeAssistantConfigurationError([
      {
        path: 'credential',
        message:
          'credential must be a HomeAssistantCredentialBox or HomeAssistantTokenProvider (raw string credentials are forbidden)',
      },
    ])
  }
  if (provider instanceof HomeAssistantCredentialBox) {
    return provider
  }
  if (provider instanceof OpaqueTokenProviderWrapper) {
    return provider
  }
  return new OpaqueTokenProviderWrapper(provider)
}

function validateWebSocketUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  if (trimmed.length === 0) {
    throw new HomeAssistantConfigurationError([
      { path: 'url', message: 'WebSocket URL must be a non-empty ws:// or wss:// URL' },
    ])
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new HomeAssistantConfigurationError([
      { path: 'url', message: 'WebSocket URL is not a valid URL' },
    ])
  }

  const issues: HomeAssistantConfigIssue[] = []
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    issues.push({
      path: 'url',
      message: 'WebSocket URL must use the ws:// or wss:// protocol',
    })
  }
  if (parsed.hostname.length === 0) {
    issues.push({
      path: 'url',
      message: 'WebSocket URL must include a hostname',
    })
  }
  if (parsed.username !== '' || parsed.password !== '') {
    issues.push({
      path: 'url',
      message: 'WebSocket URL must not embed userinfo credentials',
    })
  }
  if (parsed.search !== '' || trimmed.includes('?')) {
    issues.push({
      path: 'url',
      message: 'WebSocket URL must not contain query parameters',
    })
  }
  if (parsed.hash !== '' || trimmed.includes('#')) {
    issues.push({
      path: 'url',
      message: 'WebSocket URL must not contain URL fragments',
    })
  }

  if (issues.length > 0) {
    throw new HomeAssistantConfigurationError(issues)
  }

  return `${parsed.protocol}//${parsed.host}${parsed.pathname}`
}

const NumericConfigSchema = z
  .strictObject({
    connectTimeoutMs: z.int().min(50).max(60_000).default(5_000),
    authTimeoutMs: z.int().min(50).max(60_000).default(5_000),
    requestTimeoutMs: z.int().min(50).max(60_000).default(5_000),
    heartbeatIntervalMs: z.int().min(50).max(300_000).default(30_000),
    heartbeatTimeoutMs: z.int().min(25).max(60_000).default(5_000),
    reconnectBaseDelayMs: z.int().min(10).max(60_000).default(1_000),
    reconnectMaxDelayMs: z.int().min(10).max(300_000).default(30_000),
    reconnectMaxAttempts: z.int().min(0).max(1_000_000).optional(),
    maxAgeSeconds: z.int().min(1).max(86_400).default(60),
    maxFutureSkewSeconds: z
      .int()
      .min(0)
      .max(MAX_ALLOWED_FUTURE_SKEW_SECONDS)
      .default(DEFAULT_MAX_FUTURE_SKEW_SECONDS),
    autoReconnect: z.boolean().default(true),
  })
  .superRefine((value, ctx) => {
    if (value.reconnectMaxDelayMs < value.reconnectBaseDelayMs) {
      ctx.addIssue({
        code: 'custom',
        path: ['reconnectMaxDelayMs'],
        message: 'reconnectMaxDelayMs must be greater than or equal to reconnectBaseDelayMs',
      })
    }
  })

export interface ReadOnlyHomeAssistantConfigInput {
  readonly url: string
  readonly credential: HomeAssistantTokenProvider
  readonly connectTimeoutMs?: number
  readonly authTimeoutMs?: number
  readonly requestTimeoutMs?: number
  readonly heartbeatIntervalMs?: number
  readonly heartbeatTimeoutMs?: number
  readonly reconnectBaseDelayMs?: number
  readonly reconnectMaxDelayMs?: number
  readonly reconnectMaxAttempts?: number
  readonly maxAgeSeconds?: number
  readonly maxFutureSkewSeconds?: number
  readonly autoReconnect?: boolean
}

export interface ReadOnlyHomeAssistantConfig {
  readonly url: string
  readonly credential: HomeAssistantTokenProvider
  readonly connectTimeoutMs: number
  readonly authTimeoutMs: number
  readonly requestTimeoutMs: number
  readonly heartbeatIntervalMs: number
  readonly heartbeatTimeoutMs: number
  readonly reconnectBaseDelayMs: number
  readonly reconnectMaxDelayMs: number
  readonly reconnectMaxAttempts?: number
  readonly maxAgeSeconds: number
  readonly maxFutureSkewSeconds: number
  readonly autoReconnect: boolean
}

const KNOWN_CONFIG_KEYS = new Set([
  'url',
  'credential',
  'connectTimeoutMs',
  'authTimeoutMs',
  'requestTimeoutMs',
  'heartbeatIntervalMs',
  'heartbeatTimeoutMs',
  'reconnectBaseDelayMs',
  'reconnectMaxDelayMs',
  'reconnectMaxAttempts',
  'maxAgeSeconds',
  'maxFutureSkewSeconds',
  'autoReconnect',
])

/**
 * Validates and normalizes offline read-only Home Assistant client configuration.
 *
 * - Rejects raw string credentials (requires `HomeAssistantCredentialBox` or
 *   `HomeAssistantTokenProvider`).
 * - Rejects URLs with embedded credentials, query parameters, fragments, or
 *   non-WebSocket schemes.
 * - Rejects unrecognized config properties to prevent accidental secret fields.
 * - Reads no environment variables and initiates no network activity.
 */
export function parseReadOnlyHomeAssistantConfig(
  input: ReadOnlyHomeAssistantConfigInput,
): ReadOnlyHomeAssistantConfig {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new HomeAssistantConfigurationError([
      { path: 'config', message: 'configuration must be a non-null object' },
    ])
  }

  const issues: HomeAssistantConfigIssue[] = []
  const rawRecord = input as unknown as Record<string, unknown>
  for (const key of Object.keys(rawRecord)) {
    if (!KNOWN_CONFIG_KEYS.has(key)) {
      issues.push({
        path: key,
        message: 'unrecognized configuration property',
      })
    }
  }

  let normalizedUrl: string | undefined
  if (typeof rawRecord['url'] !== 'string') {
    issues.push({
      path: 'url',
      message: 'url must be a ws:// or wss:// string',
    })
  } else {
    try {
      normalizedUrl = validateWebSocketUrl(rawRecord['url'])
    } catch (error) {
      if (error instanceof HomeAssistantConfigurationError) {
        issues.push(...error.issues)
      } else {
        issues.push({ path: 'url', message: 'WebSocket URL validation failed' })
      }
    }
  }

  let wrappedCredential: HomeAssistantTokenProvider | undefined
  try {
    wrappedCredential = wrapTokenProvider(rawRecord['credential'])
  } catch (error) {
    if (error instanceof HomeAssistantConfigurationError) {
      issues.push(...error.issues)
    } else {
      issues.push({ path: 'credential', message: 'invalid credential provider' })
    }
  }

  const numericCandidate: Record<string, unknown> = {}
  for (const key of [
    'connectTimeoutMs',
    'authTimeoutMs',
    'requestTimeoutMs',
    'heartbeatIntervalMs',
    'heartbeatTimeoutMs',
    'reconnectBaseDelayMs',
    'reconnectMaxDelayMs',
    'reconnectMaxAttempts',
    'maxAgeSeconds',
    'maxFutureSkewSeconds',
    'autoReconnect',
  ]) {
    if (rawRecord[key] !== undefined) {
      numericCandidate[key] = rawRecord[key]
    }
  }

  const parsedNumeric = NumericConfigSchema.safeParse(numericCandidate)
  if (!parsedNumeric.success) {
    for (const issue of parsedNumeric.error.issues) {
      issues.push({
        path: issue.path.length > 0 ? issue.path.join('.') : 'config',
        message: issue.message,
      })
    }
  }

  if (
    issues.length > 0 ||
    normalizedUrl === undefined ||
    wrappedCredential === undefined ||
    !parsedNumeric.success
  ) {
    throw new HomeAssistantConfigurationError(issues)
  }

  const resolved: ReadOnlyHomeAssistantConfig = {
    url: normalizedUrl,
    credential: wrappedCredential,
    connectTimeoutMs: parsedNumeric.data.connectTimeoutMs,
    authTimeoutMs: parsedNumeric.data.authTimeoutMs,
    requestTimeoutMs: parsedNumeric.data.requestTimeoutMs,
    heartbeatIntervalMs: parsedNumeric.data.heartbeatIntervalMs,
    heartbeatTimeoutMs: parsedNumeric.data.heartbeatTimeoutMs,
    reconnectBaseDelayMs: parsedNumeric.data.reconnectBaseDelayMs,
    reconnectMaxDelayMs: parsedNumeric.data.reconnectMaxDelayMs,
    ...(parsedNumeric.data.reconnectMaxAttempts !== undefined
      ? { reconnectMaxAttempts: parsedNumeric.data.reconnectMaxAttempts }
      : {}),
    maxAgeSeconds: parsedNumeric.data.maxAgeSeconds,
    maxFutureSkewSeconds: parsedNumeric.data.maxFutureSkewSeconds,
    autoReconnect: parsedNumeric.data.autoReconnect,
  }

  return Object.freeze(resolved)
}
