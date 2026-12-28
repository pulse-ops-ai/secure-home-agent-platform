import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common'
import { CorrelationId, type ProblemDetailsT } from '@secure-home/contracts'
import { isDegradedProblem, isProblemDetails } from '@secure-home/errors'
import {
  redactSensitiveText,
  type RequestContextStore,
  type StructuredLogger,
} from '@secure-home/logging'

import { sanitizeCorrelationHeader, sanitizeRequestPath } from './request-context.hook.js'

export interface ProblemDetails {
  readonly type: string
  readonly title: string
  readonly status: number
  readonly detail: string
  readonly instance: string
  readonly code: string
  readonly correlationId?: string
}

interface HttpRequestLike {
  readonly url?: string
  readonly routeOptions?: { readonly url?: string }
  readonly method?: string
  readonly headers?: Readonly<Record<string, string | readonly string[] | undefined>>
}

interface HttpReplyLike {
  code(statusCode: number): HttpReplyLike
  header(name: string, value: string): HttpReplyLike
  send(payload: unknown): unknown
}

const STATUS_TITLES: Readonly<Record<number, { readonly title: string; readonly code: string }>> = {
  400: { title: 'Bad Request', code: 'BAD_REQUEST' },
  401: { title: 'Unauthorized', code: 'UNAUTHENTICATED' },
  403: { title: 'Forbidden', code: 'FORBIDDEN' },
  404: { title: 'Not Found', code: 'NOT_FOUND' },
  405: { title: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' },
  500: { title: 'Internal Server Error', code: 'INTERNAL_SERVER_ERROR' },
  501: { title: 'Not Implemented', code: 'NOT_IMPLEMENTED' },
  503: { title: 'Service Unavailable', code: 'SERVICE_UNAVAILABLE' },
}

const SAFE_SERVER_DETAILS: Readonly<Record<number, string>> = {
  501: 'This endpoint is not implemented.',
  503: 'The service is currently unavailable.',
}

function resolvePublicDetail(exception: unknown, status: number, isHttp: boolean): string {
  // Never expose raw exception-derived messages for 5xx responses — whether
  // thrown as an unhandled Error or an internal 5xx HttpException.
  if (!isHttp || status >= 500) {
    return SAFE_SERVER_DETAILS[status] ?? 'An unexpected internal error occurred.'
  }

  const httpException = exception as HttpException
  const response = httpException.getResponse()
  let rawDetail: string
  if (typeof response === 'string' && response.length > 0) {
    rawDetail = response
  } else if (typeof response === 'object' && response !== null) {
    const record = response as Record<string, unknown>
    const msg = record['message']
    if (typeof msg === 'string' && msg.length > 0) {
      rawDetail = msg
    } else if (Array.isArray(msg) && msg.length > 0) {
      rawDetail = msg.map((entry) => String(entry)).join('; ')
    } else {
      rawDetail = httpException.message
    }
  } else {
    rawDetail = httpException.message
  }

  const redacted = redactSensitiveText(rawDetail)
  const cannotMatch = /^(Cannot [A-Z]+ )(\/.+)$/.exec(redacted)
  if (cannotMatch !== null && cannotMatch[1] !== undefined && cannotMatch[2] !== undefined) {
    return `${cannotMatch[1]}${sanitizeRequestPath(cannotMatch[2])}`
  }
  const routeNotFoundMatch = /^(Route [A-Z]+:)(\/.+?)( not found)$/.exec(redacted)
  if (
    routeNotFoundMatch !== null &&
    routeNotFoundMatch[1] !== undefined &&
    routeNotFoundMatch[2] !== undefined &&
    routeNotFoundMatch[3] !== undefined
  ) {
    return `${routeNotFoundMatch[1]}${sanitizeRequestPath(routeNotFoundMatch[2])}${routeNotFoundMatch[3]}`
  }
  return redacted
}

function resolveCorrelationId(
  contextStore: RequestContextStore,
  request: HttpRequestLike,
): string | undefined {
  const fromStore = contextStore.get()?.correlationId
  if (fromStore !== undefined) {
    return fromStore
  }
  return sanitizeCorrelationHeader(request.headers?.['x-correlation-id'])
}

/**
 * RFC 9457 Problem Details exception filter (ADR-0012 §14).
 *
 * Ensures consistent `application/problem+json` responses without leaking
 * stack traces, query-string secrets, exception-derived 5xx details, or
 * internal host details in responses or structured logs.
 */
@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  private readonly logger: StructuredLogger
  private readonly contextStore: RequestContextStore

  public constructor(logger: StructuredLogger, contextStore: RequestContextStore) {
    this.logger = logger
    this.contextStore = contextStore
  }

  public catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp()
    const request = http.getRequest<HttpRequestLike>()
    const reply = http.getResponse<HttpReplyLike>()

    const isHttp = exception instanceof HttpException
    const status = isHttp ? exception.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR
    const meta = STATUS_TITLES[status] ?? {
      title: 'Error',
      code: `HTTP_${String(status)}`,
    }

    const detail = resolvePublicDetail(exception, status, isHttp)
    const correlationId = resolveCorrelationId(this.contextStore, request)
    const instance = sanitizeRequestPath(request.url ?? '/', request.routeOptions?.url)

    // Preserve canonical @secure-home/contracts RFC 9457 ProblemDetails payloads
    // thrown by 4xx domain/authentication/authorization exceptions OR explicit
    // 503 degraded-mode refusals (`isDegradedProblem`), without rewriting their
    // stable URN type, code, deciding_control, or unavailable_dependency fields.
    // All 500/internal and non-degraded 5xx exceptions ALWAYS use SAFE_SERVER_DETAILS
    // below so internal details can never bypass 5xx safety (B4).
    if (isHttp && ((status >= 400 && status < 500) || status === HttpStatus.SERVICE_UNAVAILABLE)) {
      const rawResponse = exception.getResponse()
      const allowCanonical =
        isProblemDetails(rawResponse) &&
        rawResponse.status === status &&
        (status < 500 || isDegradedProblem(rawResponse))
      if (allowCanonical) {
        const canonical = rawResponse
        const storeRequestId = this.contextStore.get()?.requestId
        const resolvedRequestId =
          canonical.request_id ??
          (storeRequestId !== undefined && CorrelationId.safeParse(storeRequestId).success
            ? storeRequestId
            : undefined)
        const resolvedCorrelationId =
          canonical.correlation_id ??
          (correlationId !== undefined && CorrelationId.safeParse(correlationId).success
            ? correlationId
            : undefined)

        const sanitizedCanonical: ProblemDetailsT = {
          ...canonical,
          detail: redactSensitiveText(canonical.detail),
          instance: sanitizeRequestPath(canonical.instance ?? instance, request.routeOptions?.url),
          ...(canonical.unavailable_dependency !== undefined
            ? { unavailable_dependency: redactSensitiveText(canonical.unavailable_dependency) }
            : {}),
          ...(resolvedRequestId !== undefined ? { request_id: resolvedRequestId } : {}),
          ...(resolvedCorrelationId !== undefined ? { correlation_id: resolvedCorrelationId } : {}),
        }

        if (status >= 500) {
          this.logger.error('http.request.server_error', {
            method: request.method ?? 'UNKNOWN',
            url: sanitizedCanonical.instance ?? instance,
            statusCode: status,
            problemCode: sanitizedCanonical.code,
          })
        }

        const canonicalReply = reply
          .code(sanitizedCanonical.status)
          .header('content-type', 'application/problem+json; charset=utf-8')
        if (resolvedRequestId !== undefined) {
          canonicalReply.header('x-request-id', resolvedRequestId)
        }
        if (resolvedCorrelationId !== undefined) {
          canonicalReply.header('x-correlation-id', resolvedCorrelationId)
        }
        if (sanitizedCanonical.status === 401) {
          canonicalReply.header('www-authenticate', 'Bearer realm="secure-home"')
        }
        canonicalReply.send(sanitizedCanonical)
        return
      }
    }

    if (!isHttp || status >= 500) {
      this.logger.error(isHttp ? 'http.request.server_error' : 'http.request.unhandled_error', {
        method: request.method ?? 'UNKNOWN',
        url: instance,
        statusCode: status,
        error: exception instanceof Error ? exception : redactSensitiveText(String(exception)),
      })
    }

    const problem: ProblemDetails = {
      type: `urn:secure-home:problem:${meta.code.toLowerCase()}`,
      title: meta.title,
      status,
      detail,
      instance,
      code: meta.code,
      ...(correlationId !== undefined ? { correlationId } : {}),
    }

    reply
      .code(status)
      .header('content-type', 'application/problem+json; charset=utf-8')
      .send(problem)
  }
}
