import { randomUUID } from 'node:crypto'
import {
  type RequestContext,
  type RequestContextStore,
  type StructuredLogger,
} from '@secure-home/logging'

interface FastifyRequestLike {
  readonly method: string
  readonly url: string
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

function readSingleHeader(
  headers: Readonly<Record<string, string | readonly string[] | undefined>>,
  name: string,
): string | undefined {
  const value = headers[name]
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed.length > 0 ? trimmed : undefined
  }
  if (Array.isArray(value) && typeof value[0] === 'string') {
    const trimmed = value[0].trim()
    return trimmed.length > 0 ? trimmed : undefined
  }
  return undefined
}

/**
 * Registers Fastify lifecycle hooks that establish an `AsyncLocalStorage`
 * `RequestContext` per request, echo correlation headers on responses, and
 * emit structured request completion logs without logging headers or bodies.
 */
export function registerRequestContextHooks(
  fastify: FastifyHookTarget,
  contextStore: RequestContextStore,
  logger: StructuredLogger,
): void {
  const startTimes = new WeakMap<FastifyRequestLike, bigint>()
  const contexts = new WeakMap<FastifyRequestLike, RequestContext>()

  fastify.addHook('onRequest', (request, reply, done) => {
    const requestId = readSingleHeader(request.headers, 'x-request-id') ?? randomUUID()
    const correlationId = readSingleHeader(request.headers, 'x-correlation-id') ?? requestId
    const causationId = readSingleHeader(request.headers, 'x-causation-id')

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
        url: request.url,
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
