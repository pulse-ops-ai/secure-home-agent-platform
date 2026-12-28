/**
 * Narrow read-only transports for `@secure-home/agent-sdk` (Issue #36):
 * - `FetchAgentSdkTransport` (zero external dependencies, global `fetch`,
 *   manual redirect posture so Bearer tokens never follow 3xx redirects,
 *   bounded response body read).
 * - `SyntheticAgentSdkTransport` (deterministic, zero-socket transport for
 *   offline agent and unit testing with automatic credential redaction in
 *   recorded call telemetry).
 */
import { type ProblemDetailsT } from '@secure-home/contracts'
import {
  type AgentSdkTransport,
  type AgentSdkTransportRequest,
  type AgentSdkTransportResponse,
} from './types.js'
import { MAX_AGENT_SDK_RESPONSE_BYTES } from './validation.js'

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

export interface FetchAgentSdkTransportOptions {
  readonly fetchImpl?: FetchLike
  readonly maxResponseBytes?: number
}

function normalizeResponseHeaders(headers: Headers): Readonly<Record<string, string>> {
  const normalized = Object.create(null) as Record<string, string>
  headers.forEach((value, name) => {
    normalized[name.trim().toLowerCase()] = value
  })
  return Object.freeze(normalized)
}

/**
 * Error thrown internally by a transport when a response exceeds the maximum
 * permitted payload size so the client maps it cleanly to `invalid_response`.
 */
export class AgentSdkResponseSizeLimitError extends Error {
  public constructor(maxBytes: number) {
    super(`Response body exceeded maximum permitted size of ${String(maxBytes)} bytes.`)
    this.name = 'AgentSdkResponseSizeLimitError'
  }
}

/**
 * Standard global-`fetch` read-only transport with zero external dependencies.
 *
 * Uses `redirect: 'manual'` so `Authorization: Bearer` credentials are NEVER
 * forwarded across HTTP redirects.
 */
export class FetchAgentSdkTransport implements AgentSdkTransport {
  readonly #fetchImpl: FetchLike
  readonly #maxResponseBytes: number

  public constructor(options: FetchAgentSdkTransportOptions = {}) {
    this.#fetchImpl =
      options.fetchImpl ??
      ((input: string, init?: RequestInit): Promise<Response> => fetch(input, init))
    const maxBytes = options.maxResponseBytes ?? MAX_AGENT_SDK_RESPONSE_BYTES
    if (!Number.isInteger(maxBytes) || maxBytes < 1) {
      throw new RangeError('maxResponseBytes must be a positive integer.')
    }
    this.#maxResponseBytes = maxBytes
  }

  public async send(request: AgentSdkTransportRequest): Promise<AgentSdkTransportResponse> {
    if ((request.method as string) !== 'GET') {
      throw new RangeError('FetchAgentSdkTransport permits read-only GET requests only.')
    }

    const response = await this.#fetchImpl(request.url, {
      method: request.method,
      headers: request.headers,
      redirect: 'manual',
      signal: request.signal,
    })

    const headers = normalizeResponseHeaders(response.headers)
    const contentLengthHeader = headers['content-length']
    if (contentLengthHeader !== undefined) {
      const declaredLength = Number(contentLengthHeader)
      if (Number.isFinite(declaredLength) && declaredLength > this.#maxResponseBytes) {
        await response.body?.cancel().catch(() => undefined)
        throw new AgentSdkResponseSizeLimitError(this.#maxResponseBytes)
      }
    }

    let bodyText: string
    if (response.body !== null) {
      const reader = response.body.getReader()
      const decoder = new TextDecoder('utf-8', { fatal: false })
      const parts: string[] = []
      let totalBytes = 0
      try {
        let chunk = await reader.read()
        while (!chunk.done) {
          totalBytes += chunk.value.byteLength
          if (totalBytes > this.#maxResponseBytes) {
            await reader.cancel().catch(() => undefined)
            throw new AgentSdkResponseSizeLimitError(this.#maxResponseBytes)
          }
          parts.push(decoder.decode(chunk.value, { stream: true }))
          chunk = await reader.read()
        }
        parts.push(decoder.decode())
        bodyText = parts.join('')
      } finally {
        reader.releaseLock()
      }
    } else {
      bodyText = await response.text()
      if (
        bodyText.length > this.#maxResponseBytes ||
        new TextEncoder().encode(bodyText).byteLength > this.#maxResponseBytes
      ) {
        throw new AgentSdkResponseSizeLimitError(this.#maxResponseBytes)
      }
    }

    return Object.freeze({
      status: response.status,
      headers,
      bodyText,
    })
  }
}

export function createFetchAgentSdkTransport(
  options: FetchAgentSdkTransportOptions = {},
): FetchAgentSdkTransport {
  return new FetchAgentSdkTransport(options)
}

export interface SyntheticAgentSdkHandlerContext {
  readonly request: AgentSdkTransportRequest
  readonly doorId: string | undefined
  readonly meterId?: string | undefined
  readonly authorization: string | undefined
  readonly correlationId: string | undefined
  readonly requestId: string | undefined
  readonly causationId: string | undefined
}

export type SyntheticAgentSdkHandler = (
  context: SyntheticAgentSdkHandlerContext,
) => AgentSdkTransportResponse | Promise<AgentSdkTransportResponse>

/**
 * Redacted record of a synthetic transport dispatch. Bearer token material is
 * NEVER retained in recorded headers.
 */
export interface SyntheticRecordedCall {
  readonly method: 'GET'
  readonly url: string
  readonly doorId: string | undefined
  readonly meterId?: string | undefined
  readonly authorizationPresent: boolean
  readonly headers: Readonly<Record<string, string>>
}

const GARAGE_DOOR_STATE_PATH_RE = /\/v1\/garage\/doors\/([^/]+)\/state$/
const SOLAR_GENERATION_STATE_PATH_RE = /\/v1\/energy\/solar\/([^/]+)\/state$/

function extractPathSegmentId(rawUrl: string, pattern: RegExp): string | undefined {
  let pathname: string | undefined
  try {
    pathname = new URL(rawUrl).pathname
  } catch {
    pathname = undefined
  }
  if (pathname === undefined) {
    return undefined
  }
  const match = pattern.exec(pathname)
  if (match === null || match[1] === undefined) {
    return undefined
  }
  try {
    return decodeURIComponent(match[1])
  } catch {
    return match[1]
  }
}

function extractDoorIdFromUrl(rawUrl: string): string | undefined {
  return extractPathSegmentId(rawUrl, GARAGE_DOOR_STATE_PATH_RE)
}

function extractMeterIdFromUrl(rawUrl: string): string | undefined {
  return extractPathSegmentId(rawUrl, SOLAR_GENERATION_STATE_PATH_RE)
}

function redactHeadersForRecording(
  headers: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  const redacted = Object.create(null) as Record<string, string>
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.trim().toLowerCase()
    redacted[lower] = lower === 'authorization' ? '[REDACTED]' : value
  }
  return Object.freeze(redacted)
}

function getHeaderCaseInsensitive(
  headers: Readonly<Record<string, string>>,
  lowerName: string,
): string | undefined {
  for (const [name, value] of Object.entries(headers)) {
    if (name.trim().toLowerCase() === lowerName) {
      return value
    }
  }
  return undefined
}

/**
 * Deterministic offline transport for testing agents without binding sockets.
 * Records every dispatched call with `authorization` redacted to `[REDACTED]`.
 */
export class SyntheticAgentSdkTransport implements AgentSdkTransport {
  readonly #handler: SyntheticAgentSdkHandler
  readonly #calls: SyntheticRecordedCall[] = []

  public constructor(handler: SyntheticAgentSdkHandler) {
    this.#handler = handler
  }

  public getCallCount(): number {
    return this.#calls.length
  }

  public getRecordedCalls(): readonly SyntheticRecordedCall[] {
    return Object.freeze([...this.#calls])
  }

  public reset(): void {
    this.#calls.length = 0
  }

  public async send(request: AgentSdkTransportRequest): Promise<AgentSdkTransportResponse> {
    const doorId = extractDoorIdFromUrl(request.url)
    const meterId = extractMeterIdFromUrl(request.url)
    const authorization = getHeaderCaseInsensitive(request.headers, 'authorization')
    const correlationId = getHeaderCaseInsensitive(request.headers, 'x-correlation-id')
    const requestId = getHeaderCaseInsensitive(request.headers, 'x-request-id')
    const causationId = getHeaderCaseInsensitive(request.headers, 'x-causation-id')

    this.#calls.push(
      Object.freeze({
        method: request.method,
        url: request.url,
        doorId,
        ...(meterId !== undefined ? { meterId } : {}),
        authorizationPresent: authorization !== undefined,
        headers: redactHeadersForRecording(request.headers),
      }),
    )

    const response = await this.#handler(
      Object.freeze({
        request,
        doorId,
        ...(meterId !== undefined ? { meterId } : {}),
        authorization,
        correlationId,
        requestId,
        causationId,
      }),
    )

    const normalizedHeaders = Object.create(null) as Record<string, string>
    for (const [name, value] of Object.entries(response.headers)) {
      normalizedHeaders[name.trim().toLowerCase()] = value
    }

    return Object.freeze({
      status: response.status,
      headers: Object.freeze(normalizedHeaders),
      bodyText: response.bodyText,
    })
  }
}

export function createSyntheticAgentSdkTransport(
  handler: SyntheticAgentSdkHandler,
): SyntheticAgentSdkTransport {
  return new SyntheticAgentSdkTransport(handler)
}

/** Builds a canonical `application/json` synthetic response. */
export function createSyntheticJsonResponse(
  status: number,
  body: unknown,
  extraHeaders: Readonly<Record<string, string>> = {},
): AgentSdkTransportResponse {
  const headers = Object.create(null) as Record<string, string>
  headers['content-type'] = 'application/json; charset=utf-8'
  for (const [name, value] of Object.entries(extraHeaders)) {
    headers[name.trim().toLowerCase()] = value
  }
  return Object.freeze({
    status,
    headers: Object.freeze(headers),
    bodyText: JSON.stringify(body),
  })
}

/** Builds a canonical RFC 9457 `application/problem+json` synthetic response. */
export function createSyntheticProblemResponse(
  problem: ProblemDetailsT,
  extraHeaders: Readonly<Record<string, string>> = {},
): AgentSdkTransportResponse {
  const headers = Object.create(null) as Record<string, string>
  headers['content-type'] = 'application/problem+json; charset=utf-8'
  if (problem.request_id !== undefined) {
    headers['x-request-id'] = problem.request_id
  }
  if (problem.correlation_id !== undefined) {
    headers['x-correlation-id'] = problem.correlation_id
  }
  for (const [name, value] of Object.entries(extraHeaders)) {
    headers[name.trim().toLowerCase()] = value
  }
  return Object.freeze({
    status: problem.status,
    headers: Object.freeze(headers),
    bodyText: JSON.stringify(problem),
  })
}
