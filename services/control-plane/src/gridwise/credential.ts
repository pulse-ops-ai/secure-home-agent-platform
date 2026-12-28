/**
 * Opaque credential custody and strict configuration validation for the
 * isolated read-only Gridwise energy telemetry client.
 *
 * Security invariants:
 * - Zero ambient `process.env` reads.
 * - Raw string credentials are rejected; tokens live exclusively inside an ES
 *   private `#token` slot (`GridwiseCredentialBox`) or opaque provider wrapper.
 * - `toString()`, `toJSON()`, `[Symbol.toPrimitive]()`, and `util.inspect`
 *   always redact to `REDACTED_VALUE`.
 * - Strictly validates `http://` / `https://` `baseUrl` with zero userinfo,
 *   query parameters, fragments, or control characters.
 */
import { REDACTED_VALUE, redactSensitiveText } from '@secure-home/logging'
import { z } from 'zod'

const NODE_INSPECT_CUSTOM = Symbol.for('nodejs.util.inspect.custom')
const CONTROL_CHAR_PATTERN = /[\r\n\0]/

export const DEFAULT_GRIDWISE_TIMEOUT_MS = 3_000
export const DEFAULT_GRIDWISE_MAX_AGE_SECONDS = 60
export const DEFAULT_GRIDWISE_MAX_FUTURE_SKEW_SECONDS = 5
export const MAX_GRIDWISE_ALLOWED_FUTURE_SKEW_SECONDS = 60
export const MAX_GRIDWISE_RESPONSE_BYTES = 65_536

export interface GridwiseConfigIssue {
  readonly path: string
  readonly message: string
}

/**
 * Thrown when read-only Gridwise client configuration or credential wrapping
 * fails validation. Never echoes raw tokens or URL query strings.
 */
export class GridwiseConfigurationError extends Error {
  public readonly issues: readonly GridwiseConfigIssue[]

  public constructor(issues: readonly GridwiseConfigIssue[]) {
    const summary = issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ')
    super(`Invalid read-only Gridwise client configuration: ${summary}`)
    this.name = 'GridwiseConfigurationError'
    this.issues = Object.freeze([...issues])
  }
}

/**
 * Abstraction supplying a Gridwise bearer token strictly to the read-only
 * `GET /status/current` request boundary.
 */
export interface GridwiseTokenProvider {
  getAccessToken(): Promise<string> | string
}

/**
 * Validates that a resolved bearer token is a non-empty string with no control
 * characters. Never echoes the candidate value in thrown errors.
 */
export function assertValidGridwiseAccessToken(candidate: unknown): string {
  if (typeof candidate !== 'string') {
    throw new GridwiseConfigurationError([
      { path: 'credential', message: 'access token must be a non-empty string' },
    ])
  }
  if (candidate.trim().length === 0) {
    throw new GridwiseConfigurationError([
      { path: 'credential', message: 'access token must not be empty or whitespace-only' },
    ])
  }
  if (CONTROL_CHAR_PATTERN.test(candidate)) {
    throw new GridwiseConfigurationError([
      { path: 'credential', message: 'access token must not contain control characters' },
    ])
  }
  return candidate
}

/**
 * Scrubs any known secret sentinel and standard credential patterns from text
 * before it can enter structured logs or error messages.
 */
export function sanitizeGridwiseText(text: string, secretToScrub?: string): string {
  const scrubbed =
    secretToScrub !== undefined && secretToScrub.length > 0
      ? text.split(secretToScrub).join(REDACTED_VALUE)
      : text
  return redactSensitiveText(scrubbed)
}

/**
 * Opaque credential container storing a Gridwise bearer token inside an ES
 * private slot (`#token`) so it cannot leak through `Object.keys`,
 * `Object.entries`, `JSON.stringify`, string coercion, or `util.inspect`.
 */
export class GridwiseCredentialBox implements GridwiseTokenProvider {
  readonly #token: string

  public constructor(rawToken: string) {
    const validated = assertValidGridwiseAccessToken(rawToken)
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
    return `GridwiseCredentialBox(${REDACTED_VALUE})`
  }
}

class OpaqueGridwiseTokenProviderWrapper implements GridwiseTokenProvider {
  readonly #provider: GridwiseTokenProvider

  public constructor(provider: GridwiseTokenProvider) {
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
    return `GridwiseTokenProvider(${REDACTED_VALUE})`
  }
}

export function isGridwiseTokenProvider(value: unknown): value is GridwiseTokenProvider {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const candidate = value as { getAccessToken?: unknown }
  return typeof candidate.getAccessToken === 'function'
}

export function wrapGridwiseTokenProvider(provider: unknown): GridwiseTokenProvider {
  if (!isGridwiseTokenProvider(provider)) {
    throw new GridwiseConfigurationError([
      {
        path: 'credential',
        message:
          'credential must be a GridwiseCredentialBox or GridwiseTokenProvider (raw string credentials are forbidden)',
      },
    ])
  }
  if (
    provider instanceof GridwiseCredentialBox ||
    provider instanceof OpaqueGridwiseTokenProviderWrapper
  ) {
    return provider
  }
  return new OpaqueGridwiseTokenProviderWrapper(provider)
}

function hasForbiddenUrlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x20 || code > 0x7e) {
      return true
    }
  }
  return false
}

function validateGridwiseBaseUrl(rawUrl: string): string {
  if (rawUrl.length === 0 || hasForbiddenUrlChar(rawUrl)) {
    throw new GridwiseConfigurationError([
      {
        path: 'baseUrl',
        message:
          'baseUrl must be a non-empty printable ASCII http:// or https:// URL without whitespace or control characters',
      },
    ])
  }

  const issues: GridwiseConfigIssue[] = []
  if (rawUrl.includes('?')) {
    issues.push({ path: 'baseUrl', message: 'baseUrl must not contain query parameters' })
  }
  if (rawUrl.includes('#')) {
    issues.push({ path: 'baseUrl', message: 'baseUrl must not contain URL fragments' })
  }

  const schemeIndex = rawUrl.indexOf('://')
  if (schemeIndex === -1) {
    throw new GridwiseConfigurationError([
      { path: 'baseUrl', message: 'baseUrl must use the http:// or https:// protocol' },
    ])
  }
  const authorityStart = schemeIndex + 3
  const firstSlash = rawUrl.indexOf('/', authorityStart)
  const rawAuthority =
    firstSlash === -1 ? rawUrl.slice(authorityStart) : rawUrl.slice(authorityStart, firstSlash)
  if (rawAuthority.includes('@')) {
    issues.push({ path: 'baseUrl', message: 'baseUrl must not embed userinfo credentials' })
  }

  let parsed: URL | undefined
  try {
    parsed = new URL(rawUrl)
  } catch {
    parsed = undefined
  }
  if (parsed === undefined) {
    throw new GridwiseConfigurationError([
      { path: 'baseUrl', message: 'baseUrl is not a valid URL' },
    ])
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    issues.push({
      path: 'baseUrl',
      message: 'baseUrl must use the http:// or https:// protocol',
    })
  }
  if (parsed.hostname.length === 0) {
    issues.push({ path: 'baseUrl', message: 'baseUrl must include a hostname' })
  }
  if (parsed.username !== '' || parsed.password !== '') {
    issues.push({ path: 'baseUrl', message: 'baseUrl must not embed userinfo credentials' })
  }
  if (parsed.search !== '') {
    issues.push({ path: 'baseUrl', message: 'baseUrl must not contain query parameters' })
  }
  if (parsed.hash !== '') {
    issues.push({ path: 'baseUrl', message: 'baseUrl must not contain URL fragments' })
  }
  const lowerRaw = rawUrl.toLowerCase()
  if (
    parsed.pathname.includes('..') ||
    lowerRaw.includes('%2e') ||
    lowerRaw.includes('%2f') ||
    lowerRaw.includes('%5c') ||
    rawUrl.includes('\\')
  ) {
    issues.push({
      path: 'baseUrl',
      message: 'baseUrl must not contain path traversal or encoded path separators',
    })
  }

  if (issues.length > 0) {
    throw new GridwiseConfigurationError(issues)
  }

  let pathEnd = parsed.pathname.length
  while (pathEnd > 0 && parsed.pathname.charCodeAt(pathEnd - 1) === 0x2f) {
    pathEnd -= 1
  }
  const normalizedPath = parsed.pathname.slice(0, pathEnd)
  return `${parsed.origin}${normalizedPath}`
}

const NumericGridwiseConfigSchema = z.strictObject({
  timeoutMs: z.int().min(50).max(60_000).default(DEFAULT_GRIDWISE_TIMEOUT_MS),
  maxAgeSeconds: z.int().min(1).max(86_400).default(DEFAULT_GRIDWISE_MAX_AGE_SECONDS),
  maxFutureSkewSeconds: z
    .int()
    .min(0)
    .max(MAX_GRIDWISE_ALLOWED_FUTURE_SKEW_SECONDS)
    .default(DEFAULT_GRIDWISE_MAX_FUTURE_SKEW_SECONDS),
  maxResponseBytes: z
    .int()
    .min(1_024)
    .max(MAX_GRIDWISE_RESPONSE_BYTES)
    .default(MAX_GRIDWISE_RESPONSE_BYTES),
})

export interface ReadOnlyGridwiseConfigInput {
  readonly baseUrl: string
  readonly credential: GridwiseTokenProvider
  readonly timeoutMs?: number
  readonly maxAgeSeconds?: number
  readonly maxFutureSkewSeconds?: number
  readonly maxResponseBytes?: number
}

export interface ReadOnlyGridwiseConfig {
  readonly baseUrl: string
  readonly credential: GridwiseTokenProvider
  readonly timeoutMs: number
  readonly maxAgeSeconds: number
  readonly maxFutureSkewSeconds: number
  readonly maxResponseBytes: number
}

const KNOWN_GRIDWISE_CONFIG_KEYS: ReadonlySet<string> = new Set([
  'baseUrl',
  'credential',
  'timeoutMs',
  'maxAgeSeconds',
  'maxFutureSkewSeconds',
  'maxResponseBytes',
])

/**
 * Validates and freezes read-only Gridwise client configuration without
 * reading ambient environment variables or initiating network connections.
 */
export function parseReadOnlyGridwiseConfig(
  input: ReadOnlyGridwiseConfigInput,
): ReadOnlyGridwiseConfig {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new GridwiseConfigurationError([
      { path: 'config', message: 'configuration must be a non-null object' },
    ])
  }

  const issues: GridwiseConfigIssue[] = []
  const rawRecord = input as unknown as Record<string, unknown>
  for (const key of Object.keys(rawRecord)) {
    if (!KNOWN_GRIDWISE_CONFIG_KEYS.has(key)) {
      issues.push({ path: key, message: 'unrecognized configuration property' })
    }
  }

  let normalizedBaseUrl: string | undefined
  if (typeof rawRecord['baseUrl'] !== 'string') {
    issues.push({ path: 'baseUrl', message: 'baseUrl must be an http:// or https:// string' })
  } else {
    try {
      normalizedBaseUrl = validateGridwiseBaseUrl(rawRecord['baseUrl'])
    } catch (error) {
      if (error instanceof GridwiseConfigurationError) {
        issues.push(...error.issues)
      } else {
        issues.push({ path: 'baseUrl', message: 'baseUrl validation failed' })
      }
    }
  }

  let wrappedCredential: GridwiseTokenProvider | undefined
  try {
    wrappedCredential = wrapGridwiseTokenProvider(rawRecord['credential'])
  } catch (error) {
    if (error instanceof GridwiseConfigurationError) {
      issues.push(...error.issues)
    } else {
      issues.push({ path: 'credential', message: 'invalid credential provider' })
    }
  }

  const numericCandidate: Record<string, unknown> = {}
  for (const key of ['timeoutMs', 'maxAgeSeconds', 'maxFutureSkewSeconds', 'maxResponseBytes']) {
    if (rawRecord[key] !== undefined) {
      numericCandidate[key] = rawRecord[key]
    }
  }

  const parsedNumeric = NumericGridwiseConfigSchema.safeParse(numericCandidate)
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
    normalizedBaseUrl === undefined ||
    wrappedCredential === undefined ||
    !parsedNumeric.success
  ) {
    throw new GridwiseConfigurationError(issues)
  }

  return Object.freeze({
    baseUrl: normalizedBaseUrl,
    credential: wrappedCredential,
    timeoutMs: parsedNumeric.data.timeoutMs,
    maxAgeSeconds: parsedNumeric.data.maxAgeSeconds,
    maxFutureSkewSeconds: parsedNumeric.data.maxFutureSkewSeconds,
    maxResponseBytes: parsedNumeric.data.maxResponseBytes,
  })
}
