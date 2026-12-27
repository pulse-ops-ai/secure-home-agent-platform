import { Writable } from 'node:stream'
import winston from 'winston'

import { type RequestContextStore } from './context.js'
import { redactMetadata } from './redaction.js'

export const LOG_LEVELS = ['error', 'warn', 'info', 'debug'] as const

export type LogLevel = (typeof LOG_LEVELS)[number]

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
  const fields: Record<string, unknown> = {
    requestId: ctx.requestId,
    correlationId: ctx.correlationId,
  }
  if (ctx.causationId !== undefined) {
    fields['causationId'] = ctx.causationId
  }
  if (ctx.principalSub !== undefined) {
    fields['principalSub'] = ctx.principalSub
  }
  if (ctx.actor !== undefined) {
    fields['actor'] = ctx.actor
  }
  return fields
}

function wrapWinston(
  backing: winston.Logger,
  service: string,
  level: LogLevel,
  baseBindings: Readonly<Record<string, unknown>>,
  contextStore: RequestContextStore | undefined,
  onClose: () => Promise<void>,
): StructuredLogger {
  const emit = (
    targetLevel: LogLevel,
    message: string,
    meta?: Readonly<Record<string, unknown>>,
  ): void => {
    const merged: Record<string, unknown> = {
      ...baseBindings,
      ...extractContextFields(contextStore),
      ...(meta !== undefined ? redactMetadata(meta) : {}),
    }
    backing.log(targetLevel, message, merged)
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
      const mergedBindings: Record<string, unknown> = {
        ...baseBindings,
        ...redactMetadata(bindings),
      }
      return wrapWinston(backing, service, level, mergedBindings, contextStore, onClose)
    },
    close(): Promise<void> {
      return onClose()
    },
  }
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
      const record: Record<string, unknown> = {
        timestamp:
          typeof info['timestamp'] === 'string' ? info['timestamp'] : new Date().toISOString(),
        level: typeof info.level === 'string' ? info.level : 'info',
        service: options.service,
        ...(options.environment !== undefined ? { environment: options.environment } : {}),
        message: typeof info.message === 'string' ? info.message : String(info.message),
      }

      for (const [key, value] of Object.entries(info)) {
        if (key === 'timestamp' || key === 'level' || key === 'message') {
          continue
        }
        record[key] = value
      }

      return JSON.stringify(record)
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

  const initialBindings: Record<string, unknown> =
    options.defaultMeta !== undefined ? redactMetadata(options.defaultMeta) : {}

  let closePromise: Promise<void> | undefined
  const closeOnce = (): Promise<void> => {
    if (closePromise !== undefined) {
      return closePromise
    }
    closePromise = new Promise<void>((resolve) => {
      if (backing.writableEnded) {
        resolve()
        return
      }
      backing.once('finish', () => {
        resolve()
      })
      backing.end()
    })
    return closePromise
  }

  return wrapWinston(
    backing,
    options.service,
    options.level,
    initialBindings,
    options.contextStore,
    closeOnce,
  )
}
