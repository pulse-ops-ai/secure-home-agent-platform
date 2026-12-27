import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common'
import { type RequestContextStore, type StructuredLogger } from '@secure-home/logging'

import { sanitizeCorrelationHeader, stripQueryString } from './request-context.hook.js'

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

function resolveDetail(exception: HttpException): string {
  const response = exception.getResponse()
  if (typeof response === 'string' && response.length > 0) {
    return response
  }
  if (typeof response === 'object' && response !== null) {
    const record = response as Record<string, unknown>
    const msg = record['message']
    if (typeof msg === 'string' && msg.length > 0) {
      return msg
    }
    if (Array.isArray(msg)) {
      return msg.map((entry) => String(entry)).join('; ')
    }
  }
  return exception.message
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
 * stack traces, query-string secrets, or internal host details on errors.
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

    const detail = isHttp ? resolveDetail(exception) : 'An unexpected internal error occurred.'
    const correlationId = resolveCorrelationId(this.contextStore, request)
    const instance = stripQueryString(request.url ?? '/')

    if (!isHttp || status >= 500) {
      this.logger.error(isHttp ? 'http.request.server_error' : 'http.request.unhandled_error', {
        method: request.method ?? 'UNKNOWN',
        url: instance,
        statusCode: status,
        error: exception instanceof Error ? exception : String(exception),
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
