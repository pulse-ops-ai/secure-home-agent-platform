import { Writable } from 'node:stream'
import winston from 'winston'

import { type RequestContextStore } from './context.js'
import { redactMetadata } from './redaction.js'

export const LOG_LEVELS = ['error', 'warn', 'info', 'debug'] as const

export type LogLevel = (typeof LOG_LEVELS)[number]

const RESERVED_RECORD_KEYS = new Set(['timestamp', 'level', 'message', 'service', 'environment'])

interface BaseCreateLoggerOptions {
  readonly service: string
  readonly level: LogLevel
  readonly environment?: string
  readonly contextStore?: RequestContextStore
  readonly defaultMeta?: Readonly<Record<string, unknown>>
}

export type CreateLoggerOptions =
  | (BaseCreateLoggerOptions & {
      readonly destination: Writable
      readonly silent?: boolean
    })
  | (BaseCreateLoggerOptions & {
      readonly destination?: undefined
      readonly silent: true
    })

export interface StructuredLogger {
  readonly level: LogLevel
  readonly service: string
  error(message: string, meta?: Readonly<Record<string, unknown>>): void
  warn(message: string, meta?: Readonly<Record<string, unknown>>): void
  info(message: string, meta?: Readonly<Record<string, unknown>>): void
  debug(message: string, meta?: Readonly<Record<string, unknown>>): void
  child(bindings: Readonly<Record<string, unknown>>): StructuredLogger
  close(): Promise<void>
}

function defineSafeProperty(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  })
}

function copyUnreservedFields(
  target: Record<string, unknown>,
  source: Readonly<Record<string, unknown>>,
): void {
  for (const [key, value] of Object.entries(source)) {
    if (RESERVED_RECORD_KEYS.has(key)) {
      continue
    }
    defineSafeProperty(target, key, value)
  }
}

function createDiscardStream(): Writable {
  return new Writable({
    write(_chunk: unknown, _encoding: BufferEncoding, callback: (error?: Error | null) => void) {
      callback()
    },
  })
}

function createNonClosingSink(target: Writable): Writable {
  return new Writable({
    write(chunk: unknown, encoding: BufferEncoding, callback: (error?: Error | null) => void) {
      if (typeof chunk === 'string' || Buffer.isBuffer(chunk)) {
        target.write(chunk, encoding, callback)
      } else {
        target.write(String(chunk), encoding, callback)
      }
    },
  })
}

function extractContextFields(contextStore?: RequestContextStore): Record<string, unknown> {
  const ctx = contextStore?.get()
  if (ctx === undefined) {
    return {}
  }
  const fields: Record<string, unknown> = {}
  defineSafeProperty(fields, 'requestId', ctx.requestId)
  defineSafeProperty(fields, 'correlationId', ctx.correlationId)
  if (ctx.causationId !== undefined) {
    defineSafeProperty(fields, 'causationId', ctx.causationId)
  }
  if (ctx.principalSub !== undefined) {
    defineSafeProperty(fields, 'principalSub', ctx.principalSub)
  }
  if (ctx.actor !== undefined) {
    defineSafeProperty(fields, 'actor', ctx.actor)
  }
  return fields
}

function safeJsonStringify(
  record: Record<string, unknown>,
  fallback: {
    readonly timestamp: string
    readonly level: string
    readonly service: string
    readonly environment?: string
    readonly message: string
  },
): string {
  try {
    return JSON.stringify(record, (_key, value: unknown) =>
      typeof value === 'bigint' ? value.toString() : value,
    )
  } catch {
    return JSON.stringify({
      ...fallback,
      serializationError: true,
    })
  }
}

function wrapWinston(
  backing: winston.Logger,
  service: string,
  level: LogLevel,
  baseBindings: Readonly<Record<string, unknown>>,
  contextStore: RequestContextStore | undefined,
  isClosed: () => boolean,
  onClose: () => Promise<void>,
): StructuredLogger {
  const emit = (
    targetLevel: LogLevel,
    message: string,
    meta?: Readonly<Record<string, unknown>>,
  ): void => {
    if (isClosed() || backing.writableEnded) {
      return
    }
    // Use Winston's single-argument info object form so printf-style tokens
    // (`%s`, `%d`, `%%`) in `message` never trigger splat formatting and drop
    // metadata or AsyncLocalStorage context. Authoritative fields (context,
    // level, message) are applied last so caller metadata cannot spoof them.
    const payload: Record<string, unknown> = {}
    if (meta !== undefined) {
      copyUnreservedFields(payload, redactMetadata(meta))
    }
    copyUnreservedFields(payload, baseBindings)
    copyUnreservedFields(payload, extractContextFields(contextStore))
    defineSafeProperty(payload, 'level', targetLevel)
    defineSafeProperty(payload, 'message', message)
    backing.log(payload as winston.LogEntry)
  }

  return {
    level,
    service,
    error(message: string, meta?: Readonly<Record<string, unknown>>): void {
      emit('error', message, meta)
    },
    warn(message: string, meta?: Readonly<Record<string, unknown>>): void {
      emit('warn', message, meta)
    },
    info(message: string, meta?: Readonly<Record<string, unknown>>): void {
      emit('info', message, meta)
    },
    debug(message: string, meta?: Readonly<Record<string, unknown>>): void {
      emit('debug', message, meta)
    },
    child(bindings: Readonly<Record<string, unknown>>): StructuredLogger {
      const mergedBindings: Record<string, unknown> = {}
      copyUnreservedFields(mergedBindings, baseBindings)
      copyUnreservedFields(mergedBindings, redactMetadata(bindings))
      return wrapWinston(backing, service, level, mergedBindings, contextStore, isClosed, onClose)
    },
    close(): Promise<void> {
      return onClose()
    },
  }
}

function endWritableAndAwaitFinish(stream: Writable): Promise<void> {
  if (stream.writableFinished) {
    return Promise.resolve()
  }
  return new Promise<void>((resolve) => {
    stream.once('finish', () => {
      resolve()
    })
    if (!stream.writableEnded) {
      stream.end()
    }
  })
}

export function createLogger(options: CreateLoggerOptions): StructuredLogger {
  const targetStream =
    options.destination !== undefined
      ? createNonClosingSink(options.destination)
      : createDiscardStream()

  const transport = new winston.transports.Stream({
    stream: targetStream,
    silent: options.silent === true,
  })

  const jsonLineFormat = winston.format.combine(
    winston.format.timestamp(),
    winston.format.printf((info) => {
      const timestamp =
        typeof info['timestamp'] === 'string' ? info['timestamp'] : new Date().toISOString()
      const level = typeof info.level === 'string' ? info.level : 'info'
      const message = typeof info.message === 'string' ? info.message : String(info.message)

      const record: Record<string, unknown> = {}
      defineSafeProperty(record, 'timestamp', timestamp)
      defineSafeProperty(record, 'level', level)
      defineSafeProperty(record, 'service', options.service)
      if (options.environment !== undefined) {
        defineSafeProperty(record, 'environment', options.environment)
      }
      defineSafeProperty(record, 'message', message)

      copyUnreservedFields(record, info)

      // Re-assert authoritative envelope fields after copying extras.
      defineSafeProperty(record, 'timestamp', timestamp)
      defineSafeProperty(record, 'level', level)
      defineSafeProperty(record, 'service', options.service)
      if (options.environment !== undefined) {
        defineSafeProperty(record, 'environment', options.environment)
      }
      defineSafeProperty(record, 'message', message)

      return safeJsonStringify(record, {
        timestamp,
        level,
        service: options.service,
        ...(options.environment !== undefined ? { environment: options.environment } : {}),
        message,
      })
    }),
  )

  const backing = winston.createLogger({
    level: options.level,
    levels: {
      error: 0,
      warn: 1,
      info: 2,
      debug: 3,
    },
    silent: options.silent === true,
    format: jsonLineFormat,
    transports: [transport],
    exitOnError: false,
  })

  const initialBindings: Record<string, unknown> = {}
  if (options.defaultMeta !== undefined) {
    copyUnreservedFields(initialBindings, redactMetadata(options.defaultMeta))
  }

  let closed = false
  let closePromise: Promise<void> | undefined
  const closeOnce = (): Promise<void> => {
    if (closePromise !== undefined) {
      return closePromise
    }
    closed = true
    closePromise = (async () => {
      await new Promise<void>((resolve) => {
        if (backing.writableFinished || backing.writableEnded) {
          resolve()
          return
        }
        backing.once('finish', () => {
          resolve()
        })
        backing.end()
      })
      // Drain the non-closing wrapper sink without closing caller's destination.
      await endWritableAndAwaitFinish(targetStream)
    })()
    return closePromise
  }

  return wrapWinston(
    backing,
    options.service,
    options.level,
    initialBindings,
    options.contextStore,
    () => closed,
    closeOnce,
  )
}
