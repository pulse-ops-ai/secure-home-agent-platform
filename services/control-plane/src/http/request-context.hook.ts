import { randomUUID } from 'node:crypto'
import {
  REDACTED_VALUE,
  redactSensitiveText,
  type RequestContext,
  type RequestContextStore,
  type StructuredLogger,
} from '@secure-home/logging'

import { containsForbiddenAuditSecret } from '../audit/audit-redaction.js'

interface FastifyRequestLike {
  readonly method: string
  readonly url: string
  readonly routeOptions?: { readonly url?: string }
  readonly headers: Readonly<Record<string, string | readonly string[] | undefined>>
}

interface FastifyReplyLike {
  readonly statusCode: number
  header(name: string, value: string): unknown
}

type OnRequestHook = (
  request: FastifyRequestLike,
  reply: FastifyReplyLike,
  done: () => void,
) => void

type OnResponseHook = (
  request: FastifyRequestLike,
  reply: FastifyReplyLike,
  done: () => void,
) => void

export interface FastifyHookTarget {
  addHook(name: 'onRequest', hook: OnRequestHook): unknown
  addHook(name: 'onResponse', hook: OnResponseHook): unknown
}

/**
 * Accepts bounded printable ASCII tokens without whitespace or control chars
 * so caller-supplied correlation headers cannot inject invalid HTTP header
 * characters or amplify structured log lines.
 */
const SAFE_CORRELATION_HEADER_PATTERN = /^[\x21-\x7e]{1,128}$/

export function sanitizeCorrelationHeader(
  raw: string | readonly string[] | undefined,
): string | undefined {
  const candidate =
    typeof raw === 'string'
      ? raw.trim()
      : Array.isArray(raw) && typeof raw[0] === 'string'
        ? raw[0].trim()
        : undefined
  if (
    candidate === undefined ||
    !SAFE_CORRELATION_HEADER_PATTERN.test(candidate) ||
    containsForbiddenAuditSecret(candidate)
  ) {
    return undefined
  }
  return candidate
}

const RAW_SUBSTRATE_SEGMENT_RE = /^[a-z][a-z0-9_]*\.[a-z0-9_]+$/i
const FASTIFY_ROUTE_PARAM_RE = /:([A-Za-z][A-Za-z0-9_]*)/g
const GARAGE_DOOR_SUBPATH_RE = /^\/v1\/garage\/doors\/([^/]+)(\/.*)?$/
const ENERGY_SOLAR_SUBPATH_RE = /^\/v1\/energy\/solar\/([^/]+)(\/.*)?$/

function safeDecodePathSegment(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

function isSensitiveOrSubstratePathSegment(rawSegment: string): boolean {
  if (rawSegment.length === 0) {
    return false
  }
  const decoded = safeDecodePathSegment(rawSegment)
  if (RAW_SUBSTRATE_SEGMENT_RE.test(rawSegment) || RAW_SUBSTRATE_SEGMENT_RE.test(decoded)) {
    return true
  }
  if (containsForbiddenAuditSecret(rawSegment) || containsForbiddenAuditSecret(decoded)) {
    return true
  }
  if (redactSensitiveText(rawSegment) !== rawSegment || redactSensitiveText(decoded) !== decoded) {
    return true
  }
  return false
}

/**
 * Removes any query string from a request URL before logging or echoing it in
 * RFC 9457 `instance` fields so query-string secrets cannot leak into logs.
 */
export function stripQueryString(url: string): string {
  const queryIndex = url.indexOf('?')
  const pathname = queryIndex === -1 ? url : url.slice(0, queryIndex)
  return pathname.length > 0 ? pathname : '/'
}

/**
 * Produces a safe, non-leaking path suitable for RFC 9457 `ProblemDetails.instance`
 * and structured HTTP request logs:
 * - Prefers the matched Fastify route template converted to canonical OpenAPI
 *   `{param}` placeholders so raw path parameters (including raw Home Assistant
 *   entity IDs or caller-supplied secrets) are never reflected.
 * - Falls back to stripping query strings, templating known parameterized paths,
 *   and redacting raw device-substrate or secret-shaped path segments.
 */
export function sanitizeRequestPath(url: string, routeTemplate?: string): string {
  if (
    typeof routeTemplate === 'string' &&
    routeTemplate.startsWith('/') &&
    !routeTemplate.includes('*')
  ) {
    return routeTemplate.replace(FASTIFY_ROUTE_PARAM_RE, '{$1}')
  }

  const pathname = stripQueryString(url)
  const garageMatch = GARAGE_DOOR_SUBPATH_RE.exec(pathname)
  if (garageMatch !== null) {
    const rawSuffix = garageMatch[2] ?? ''
    if (rawSuffix.length === 0 || rawSuffix === '/state') {
      return `/v1/garage/doors/{doorId}${rawSuffix}`
    }
    const suffixSegments = rawSuffix.split('/')
    for (let i = 0; i < suffixSegments.length; i += 1) {
      const seg = suffixSegments[i]
      if (seg !== undefined && isSensitiveOrSubstratePathSegment(seg)) {
        suffixSegments[i] = REDACTED_VALUE
      }
    }
    return `/v1/garage/doors/{doorId}${suffixSegments.join('/')}`
  }

  const solarMatch = ENERGY_SOLAR_SUBPATH_RE.exec(pathname)
  if (solarMatch !== null) {
    const rawSuffix = solarMatch[2] ?? ''
    if (rawSuffix.length === 0 || rawSuffix === '/state') {
      return `/v1/energy/solar/{meterId}${rawSuffix}`
    }
    const suffixSegments = rawSuffix.split('/')
    for (let i = 0; i < suffixSegments.length; i += 1) {
      const seg = suffixSegments[i]
      if (seg !== undefined && isSensitiveOrSubstratePathSegment(seg)) {
        suffixSegments[i] = REDACTED_VALUE
      }
    }
    return `/v1/energy/solar/{meterId}${suffixSegments.join('/')}`
  }

  const segments = pathname.split('/')
  let changed = false
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]
    if (seg !== undefined && isSensitiveOrSubstratePathSegment(seg)) {
      segments[i] = REDACTED_VALUE
      changed = true
    }
  }
  return changed ? segments.join('/') : pathname
}

/**
 * Registers Fastify lifecycle hooks that establish an `AsyncLocalStorage`
 * `RequestContext` per request, echo correlation headers on responses, and
 * emit structured request completion logs without logging headers, query
 * strings, or bodies.
 */
export function registerRequestContextHooks(
  fastify: FastifyHookTarget,
  contextStore: RequestContextStore,
  logger: StructuredLogger,
): void {
  const startTimes = new WeakMap<FastifyRequestLike, bigint>()
  const contexts = new WeakMap<FastifyRequestLike, RequestContext>()

  fastify.addHook('onRequest', (request, reply, done) => {
    const requestId = sanitizeCorrelationHeader(request.headers['x-request-id']) ?? randomUUID()
    const correlationId =
      sanitizeCorrelationHeader(request.headers['x-correlation-id']) ?? requestId
    const causationId = sanitizeCorrelationHeader(request.headers['x-causation-id'])

    const context: RequestContext = {
      requestId,
      correlationId,
      ...(causationId !== undefined ? { causationId } : {}),
    }

    startTimes.set(request, process.hrtime.bigint())
    contexts.set(request, context)
    reply.header('x-request-id', requestId)
    reply.header('x-correlation-id', correlationId)

    contextStore.run(context, () => {
      done()
    })
  })

  fastify.addHook('onResponse', (request, reply, done) => {
    const startedAt = startTimes.get(request)
    const durationMs =
      startedAt !== undefined ? Number(process.hrtime.bigint() - startedAt) / 1_000_000 : undefined
    const fallbackContext = contexts.get(request)

    const emitLog = (): void => {
      logger.info('http.request.completed', {
        method: request.method,
        url: sanitizeRequestPath(request.url, request.routeOptions?.url),
        statusCode: reply.statusCode,
        ...(durationMs !== undefined ? { durationMs: Math.round(durationMs * 100) / 100 } : {}),
      })
    }

    if (contextStore.get() !== undefined || fallbackContext === undefined) {
      emitLog()
    } else {
      contextStore.run(fallbackContext, emitLog)
    }
    done()
  })
}
