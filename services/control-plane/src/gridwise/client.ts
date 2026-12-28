/**
 * Strictly isolated, read-only Gridwise HTTP telemetry client confined to
 * `services/control-plane/src/gridwise/`.
 *
 * Security invariants:
 * - Hardcoded strictly to `GET <baseUrl>/status/current` ONLY using Node 24
 *   built-in `fetch` with `redirect: 'manual'` and bounded `AbortController`
 *   timeout (`timeoutMs`).
 * - Enforces a bounded streaming payload cap (`<= 64 KiB`) before parsing JSON.
 * - Rejects `__proto__`, `constructor`, and `prototype` keys at any depth.
 * - Strict field minimization: extracts ONLY `timestamp` and `solar_w` and
 *   discards every unrelated household load, battery, grid, or preference field
 *   before normalization or logging.
 * - Credentials remain strictly behind an ES private `#credential` slot and
 *   are never echoed in logs, outcomes, or errors.
 */
import {
  type HouseholdResourceRefT,
  type SolarGenerationStateOutcomeT,
} from '@secure-home/contracts'
import { type StructuredLogger } from '@secure-home/logging'

import {
  assertValidGridwiseAccessToken,
  parseReadOnlyGridwiseConfig,
  type GridwiseTokenProvider,
  type ReadOnlyGridwiseConfig,
  type ReadOnlyGridwiseConfigInput,
} from './credential.js'
import {
  ENERGY_TELEMETRY_AUTH_DEPENDENCY,
  ENERGY_TELEMETRY_PROVIDER_DEPENDENCY,
  normalizeSolarGenerationState,
  parseStrictSolarTimestampMicros,
} from './normalizer.js'

const NODE_INSPECT_CUSTOM = Symbol.for('nodejs.util.inspect.custom')
const GRIDWISE_STATUS_CURRENT_PATH = '/status/current' as const
const MAX_TRACKED_RESOURCES = 256

const FORBIDDEN_JSON_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])

export type GridwiseFetchLike = (input: string, init?: RequestInit) => Promise<Response>

/**
 * Narrow strictly read-only solar telemetry seam consumed by the governed
 * `energy-api` service, keeping raw Gridwise HTTP client internals isolated
 * inside `src/gridwise/`.
 */
export interface SolarGenerationSubstrateReader {
  readSolarGenerationState(resource: HouseholdResourceRefT): Promise<SolarGenerationStateOutcomeT>
}

export interface ReadOnlyGridwiseClientOptions {
  readonly config: ReadOnlyGridwiseConfigInput
  readonly logger?: StructuredLogger
  readonly now?: () => Date
  readonly fetchImpl?: GridwiseFetchLike
}

function createNoopLogger(): StructuredLogger {
  const logger: StructuredLogger = {
    level: 'error',
    service: 'gridwise-readonly-client',
    error(): void {},
    warn(): void {},
    info(): void {},
    debug(): void {},
    child(): StructuredLogger {
      return logger
    },
    close(): Promise<void> {
      return Promise.resolve()
    },
  }
  return logger
}

function containsForbiddenJsonKey(value: unknown, depth = 0): boolean {
  if (depth > 32) {
    return true
  }
  if (typeof value !== 'object' || value === null) {
    return false
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      if (containsForbiddenJsonKey(item, depth + 1)) {
        return true
      }
    }
    return false
  }
  const record = value as Record<string, unknown>
  for (const key of Object.getOwnPropertyNames(record)) {
    if (FORBIDDEN_JSON_KEYS.has(key)) {
      return true
    }
    if (containsForbiddenJsonKey(record[key], depth + 1)) {
      return true
    }
  }
  return false
}

function parseSafeJsonObject(
  bodyText: string,
):
  | { readonly ok: true; readonly record: Readonly<Record<string, unknown>> }
  | { readonly ok: false; readonly reason: string } {
  if (bodyText.trim().length === 0) {
    return { ok: false, reason: 'empty telemetry response body' }
  }
  let forbiddenKeySeen = false
  let parsed: unknown
  try {
    parsed = JSON.parse(bodyText, (key, value: unknown) => {
      if (FORBIDDEN_JSON_KEYS.has(key)) {
        forbiddenKeySeen = true
      }
      return value
    }) as unknown
  } catch {
    return { ok: false, reason: 'malformed JSON telemetry payload' }
  }

  if (forbiddenKeySeen || containsForbiddenJsonKey(parsed)) {
    return { ok: false, reason: 'telemetry payload contained forbidden prototype keys' }
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, reason: 'telemetry payload was not a JSON object' }
  }

  return { ok: true, record: parsed as Readonly<Record<string, unknown>> }
}

class ResponseSizeLimitExceededError extends Error {
  public constructor(maxBytes: number) {
    super(`Energy telemetry response exceeded maximum permitted size (${String(maxBytes)} bytes).`)
    this.name = 'ResponseSizeLimitExceededError'
  }
}

async function readBoundedResponseText(response: Response, maxBytes: number): Promise<string> {
  const declaredContentLength = response.headers.get('content-length')
  if (declaredContentLength !== null) {
    const declared = Number(declaredContentLength)
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel().catch(() => undefined)
      throw new ResponseSizeLimitExceededError(maxBytes)
    }
  }

  if (response.body !== null) {
    const reader = response.body.getReader()
    const decoder = new TextDecoder('utf-8', { fatal: false })
    const parts: string[] = []
    let totalBytes = 0
    try {
      let chunk = await reader.read()
      while (!chunk.done) {
        totalBytes += chunk.value.byteLength
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => undefined)
          throw new ResponseSizeLimitExceededError(maxBytes)
        }
        parts.push(decoder.decode(chunk.value, { stream: true }))
        chunk = await reader.read()
      }
      parts.push(decoder.decode())
      return parts.join('')
    } finally {
      reader.releaseLock()
    }
  }

  const text = await response.text()
  if (text.length > maxBytes || new TextEncoder().encode(text).byteLength > maxBytes) {
    throw new ResponseSizeLimitExceededError(maxBytes)
  }
  return text
}

/**
 * Isolated read-only Gridwise telemetry client exposing strictly
 * `readSolarGenerationState(resource)` backed exclusively by
 * `GET <baseUrl>/status/current`.
 */
export class ReadOnlyGridwiseClient implements SolarGenerationSubstrateReader {
  readonly #endpointUrl: string
  readonly #credential: GridwiseTokenProvider
  readonly #config: Omit<ReadOnlyGridwiseConfig, 'credential'>
  readonly #logger: StructuredLogger
  readonly #now: () => Date
  readonly #fetchImpl: GridwiseFetchLike
  readonly #lastKnownByResource = new Map<
    string,
    { readonly isoUtc: string; readonly epochMicros: bigint }
  >()

  public constructor(options: ReadOnlyGridwiseClientOptions) {
    const parsed = parseReadOnlyGridwiseConfig(options.config)
    this.#endpointUrl = `${parsed.baseUrl}${GRIDWISE_STATUS_CURRENT_PATH}`
    this.#credential = parsed.credential
    const { credential: _omittedCredential, ...safeConfig } = parsed
    this.#config = Object.freeze(safeConfig)
    this.#logger = (options.logger ?? createNoopLogger()).child({
      component: 'gridwise-readonly',
    })
    this.#now = options.now ?? (() => new Date())
    this.#fetchImpl =
      options.fetchImpl ??
      ((input: string, init?: RequestInit): Promise<Response> => fetch(input, init))
  }

  public toString(): string {
    return 'ReadOnlyGridwiseClient(mode=read-only)'
  }

  public toJSON(): Readonly<{ readonly mode: 'read-only'; readonly path: string }> {
    return Object.freeze({ mode: 'read-only' as const, path: GRIDWISE_STATUS_CURRENT_PATH })
  }

  public [NODE_INSPECT_CUSTOM](): string {
    return 'ReadOnlyGridwiseClient(mode=read-only)'
  }

  public async readSolarGenerationState(
    resource: HouseholdResourceRefT,
  ): Promise<SolarGenerationStateOutcomeT> {
    const priorKnown = this.#lastKnownByResource.get(resource.id)
    const buildBaseOptions = () => ({
      resource,
      now: this.#now(),
      maxAgeSeconds: this.#config.maxAgeSeconds,
      maxFutureSkewSeconds: this.#config.maxFutureSkewSeconds,
      ...(priorKnown !== undefined ? { lastKnownObservedAt: priorKnown.isoUtc } : {}),
    })

    let bearerValue: string
    try {
      bearerValue = assertValidGridwiseAccessToken(await this.#credential.getAccessToken())
    } catch {
      this.#logger.warn('energy_telemetry.credential_unavailable', {
        resourceId: resource.id,
      })
      return normalizeSolarGenerationState({
        ...buildBaseOptions(),
        source: {
          kind: 'unavailable',
          dependency: ENERGY_TELEMETRY_AUTH_DEPENDENCY,
          reasonCode: 'adapter_unavailable',
          detail: 'Energy telemetry authentication credential could not be resolved.',
        },
      })
    }

    const controller = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, this.#config.timeoutMs)

    let response: Response
    let bodyText: string
    try {
      response = await this.#fetchImpl(this.#endpointUrl, {
        method: 'GET',
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${bearerValue}`,
        },
        redirect: 'manual',
        signal: controller.signal,
      })

      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel().catch(() => undefined)
        this.#logger.warn('energy_telemetry.upstream_auth_rejected', {
          resourceId: resource.id,
          status: response.status,
        })
        return normalizeSolarGenerationState({
          ...buildBaseOptions(),
          source: {
            kind: 'unavailable',
            dependency: ENERGY_TELEMETRY_AUTH_DEPENDENCY,
            reasonCode: 'adapter_unavailable',
            detail: 'Energy telemetry provider rejected adapter authentication.',
          },
        })
      }

      if (
        response.status === 500 ||
        response.status === 502 ||
        response.status === 503 ||
        response.status === 504
      ) {
        await response.body?.cancel().catch(() => undefined)
        this.#logger.warn('energy_telemetry.upstream_unavailable', {
          resourceId: resource.id,
          status: response.status,
        })
        return normalizeSolarGenerationState({
          ...buildBaseOptions(),
          source: {
            kind: 'unavailable',
            dependency: ENERGY_TELEMETRY_PROVIDER_DEPENDENCY,
            reasonCode: 'dependency_unreachable',
            detail: `Energy telemetry provider returned upstream error status ${String(response.status)}.`,
          },
        })
      }

      if (response.status !== 200) {
        await response.body?.cancel().catch(() => undefined)
        this.#logger.warn('energy_telemetry.unexpected_status', {
          resourceId: resource.id,
          status: response.status,
        })
        return normalizeSolarGenerationState({
          ...buildBaseOptions(),
          source: {
            kind: 'unavailable',
            dependency: ENERGY_TELEMETRY_PROVIDER_DEPENDENCY,
            reasonCode: 'adapter_unavailable',
            detail: `Energy telemetry provider returned unexpected HTTP status ${String(response.status)}.`,
          },
        })
      }

      bodyText = await readBoundedResponseText(response, this.#config.maxResponseBytes)
    } catch (error: unknown) {
      if (timedOut) {
        this.#logger.warn('energy_telemetry.timeout', {
          resourceId: resource.id,
          timeoutMs: this.#config.timeoutMs,
        })
        return normalizeSolarGenerationState({
          ...buildBaseOptions(),
          source: {
            kind: 'unavailable',
            dependency: ENERGY_TELEMETRY_PROVIDER_DEPENDENCY,
            reasonCode: 'source_timeout',
            detail: 'Energy telemetry provider timed out before returning a solar reading.',
          },
        })
      }
      if (error instanceof ResponseSizeLimitExceededError) {
        this.#logger.warn('energy_telemetry.payload_too_large', {
          resourceId: resource.id,
          maxResponseBytes: this.#config.maxResponseBytes,
        })
        return normalizeSolarGenerationState({
          ...buildBaseOptions(),
          source: {
            kind: 'unavailable',
            dependency: ENERGY_TELEMETRY_PROVIDER_DEPENDENCY,
            reasonCode: 'adapter_unavailable',
            detail: 'Energy telemetry provider response exceeded the bounded payload size cap.',
          },
        })
      }
      this.#logger.warn('energy_telemetry.network_error', {
        resourceId: resource.id,
      })
      return normalizeSolarGenerationState({
        ...buildBaseOptions(),
        source: {
          kind: 'unavailable',
          dependency: ENERGY_TELEMETRY_PROVIDER_DEPENDENCY,
          reasonCode: 'dependency_unreachable',
          detail: 'Energy telemetry provider could not be reached.',
        },
      })
    } finally {
      clearTimeout(timer)
    }

    const parsed = parseSafeJsonObject(bodyText)
    if (!parsed.ok) {
      this.#logger.warn('energy_telemetry.invalid_payload', {
        resourceId: resource.id,
        reason: parsed.reason,
      })
      return normalizeSolarGenerationState({
        ...buildBaseOptions(),
        source: {
          kind: 'unavailable',
          dependency: ENERGY_TELEMETRY_PROVIDER_DEPENDENCY,
          reasonCode: 'adapter_unavailable',
          detail: `Energy telemetry provider returned an invalid response (${parsed.reason}).`,
        },
      })
    }

    // Strict field minimization: extract ONLY `timestamp` and `solar_w` and
    // discard every other field (`home_w`, `battery_w`, `grid_w`, `soc_pct`,
    // `reserve_pct`, `mode`, `grid_export`, etc.) immediately.
    const extractedTimestamp = Object.hasOwn(parsed.record, 'timestamp')
      ? parsed.record['timestamp']
      : undefined
    const extractedSolarW = Object.hasOwn(parsed.record, 'solar_w')
      ? parsed.record['solar_w']
      : undefined

    const evaluatedNow = this.#now()
    const receivedAt = evaluatedNow.toISOString()
    const outcome = normalizeSolarGenerationState({
      resource,
      now: evaluatedNow,
      maxAgeSeconds: this.#config.maxAgeSeconds,
      maxFutureSkewSeconds: this.#config.maxFutureSkewSeconds,
      ...(priorKnown !== undefined ? { lastKnownObservedAt: priorKnown.isoUtc } : {}),
      source: {
        kind: 'reading',
        timestamp: extractedTimestamp,
        solarW: extractedSolarW,
        receivedAt,
      },
    })

    if (outcome.outcome === 'known') {
      const parsedKnown = parseStrictSolarTimestampMicros(outcome.freshness.observed_at)
      if (
        parsedKnown !== undefined &&
        (priorKnown === undefined || parsedKnown.epochMicros > priorKnown.epochMicros)
      ) {
        if (
          !this.#lastKnownByResource.has(resource.id) &&
          this.#lastKnownByResource.size >= MAX_TRACKED_RESOURCES
        ) {
          const oldestKey = this.#lastKnownByResource.keys().next().value
          if (oldestKey !== undefined) {
            this.#lastKnownByResource.delete(oldestKey)
          }
        }
        this.#lastKnownByResource.set(resource.id, Object.freeze(parsedKnown))
      }
    }

    this.#logger.info('energy_telemetry.solar_read', {
      resourceId: resource.id,
      outcome: outcome.outcome,
      ...(outcome.outcome === 'known'
        ? {
            generationW: outcome.value.generation_w,
            freshnessStatus: outcome.freshness.status,
          }
        : {}),
    })

    return outcome
  }
}

export interface SolarSubstrateReadMetricsSnapshot {
  readonly readSolarGenerationStateCalls: number
  readonly readResourceIds: readonly string[]
}

/**
 * Instrumentation wrapper around any `SolarGenerationSubstrateReader` for
 * proving strictly zero upstream reads on authn/authz denials and refusals.
 */
export class CountingSolarGenerationSubstrateReader implements SolarGenerationSubstrateReader {
  readonly #inner: SolarGenerationSubstrateReader
  #readCalls = 0
  readonly #readResourceIds: string[] = []

  public constructor(inner: SolarGenerationSubstrateReader) {
    this.#inner = inner
  }

  public async readSolarGenerationState(
    resource: HouseholdResourceRefT,
  ): Promise<SolarGenerationStateOutcomeT> {
    this.#readCalls += 1
    this.#readResourceIds.push(resource.id)
    return this.#inner.readSolarGenerationState(resource)
  }

  public getMetrics(): SolarSubstrateReadMetricsSnapshot {
    return Object.freeze({
      readSolarGenerationStateCalls: this.#readCalls,
      readResourceIds: Object.freeze([...this.#readResourceIds]),
    })
  }

  public reset(): void {
    this.#readCalls = 0
    this.#readResourceIds.length = 0
  }
}
