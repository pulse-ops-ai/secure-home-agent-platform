import { Writable } from 'node:stream'
import { describe, expect, it } from 'vitest'

import {
  createLogger,
  createRequestContextStore,
  isSensitiveKey,
  REDACTED_VALUE,
  redactMetadata,
} from './index.js'

function createCaptureStream(): {
  stream: Writable
  lines: () => Array<Record<string, unknown>>
  raw: () => string
} {
  let buffer = ''
  const stream = new Writable({
    write(chunk: unknown, _encoding: BufferEncoding, callback: (error?: Error | null) => void) {
      buffer +=
        typeof chunk === 'string'
          ? chunk
          : Buffer.isBuffer(chunk)
            ? chunk.toString('utf8')
            : String(chunk)
      callback()
    },
  })
  return {
    stream,
    raw: () => buffer,
    lines: () =>
      buffer
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>),
  }
}

describe('@secure-home/logging', () => {
  it('emits structured JSON lines with UTC timestamp, level, service, and metadata', async () => {
    const capture = createCaptureStream()
    const logger = createLogger({
      service: 'control-plane',
      environment: 'test',
      level: 'info',
      destination: capture.stream,
    })

    logger.info('control_plane.started', { port: 3000 })
    await logger.close()

    const records = capture.lines()
    expect(records).toHaveLength(1)
    const entry = records[0]
    expect(entry).toBeDefined()
    expect(entry?.['level']).toBe('info')
    expect(entry?.['service']).toBe('control-plane')
    expect(entry?.['environment']).toBe('test')
    expect(entry?.['message']).toBe('control_plane.started')
    expect(entry?.['port']).toBe(3000)
    expect(typeof entry?.['timestamp']).toBe('string')
    expect(Number.isNaN(Date.parse(String(entry?.['timestamp'])))).toBe(false)
  })

  it('respects configured log level filtering', async () => {
    const capture = createCaptureStream()
    const logger = createLogger({
      service: 'control-plane',
      level: 'warn',
      destination: capture.stream,
    })

    logger.debug('hidden debug')
    logger.info('hidden info')
    logger.warn('visible warn')
    logger.error('visible error')
    await logger.close()

    const levels = capture.lines().map((entry) => entry['level'])
    expect(levels).toEqual(['warn', 'error'])
  })

  it('propagates AsyncLocalStorage request context across async boundaries', async () => {
    const capture = createCaptureStream()
    const contextStore = createRequestContextStore()
    const logger = createLogger({
      service: 'control-plane',
      level: 'info',
      contextStore,
      destination: capture.stream,
    })

    await Promise.all([
      contextStore.run(
        {
          requestId: 'req-1',
          correlationId: 'corr-1',
          causationId: 'cause-1',
          principalSub: 'user-a',
          actor: 'browser',
        },
        async () => {
          await Promise.resolve()
          logger.info('first')
        },
      ),
      contextStore.run(
        {
          requestId: 'req-2',
          correlationId: 'corr-2',
        },
        async () => {
          await Promise.resolve()
          logger.info('second')
        },
      ),
    ])
    await logger.close()

    const records = capture.lines()
    expect(records).toHaveLength(2)
    const first = records.find((r) => r['message'] === 'first')
    const second = records.find((r) => r['message'] === 'second')
    expect(first?.['requestId']).toBe('req-1')
    expect(first?.['correlationId']).toBe('corr-1')
    expect(first?.['causationId']).toBe('cause-1')
    expect(first?.['principalSub']).toBe('user-a')
    expect(first?.['actor']).toBe('browser')
    expect(second?.['requestId']).toBe('req-2')
    expect(second?.['correlationId']).toBe('corr-2')
    expect(second?.['causationId']).toBeUndefined()
  })

  it('recursively redacts sensitive keys and never emits raw secret values', async () => {
    const capture = createCaptureStream()
    const logger = createLogger({
      service: 'control-plane',
      level: 'info',
      destination: capture.stream,
    })

    const authValue = 'fixture-bearer-sentinel'
    const apiKeyValue = 'fixture-apikey-sentinel'
    const haTokenValue = 'fixture-hatoken-sentinel'
    const passwordValue = 'fixture-pwd-sentinel'
    const clientSecretValue = 'fixture-client-sentinel'

    const nestedFixture = Object.fromEntries([
      ['api_key', apiKeyValue],
      ['haToken', haTokenValue],
      ['safeField', 'visible'],
    ])
    const payload = Object.fromEntries([
      ['authorization', authValue],
      ['nested', nestedFixture],
      ['password', passwordValue],
      ['clientSecret', clientSecretValue],
    ])

    logger.info('request.meta', payload)
    await logger.close()

    const raw = capture.raw()
    expect(raw).not.toContain(authValue)
    expect(raw).not.toContain(apiKeyValue)
    expect(raw).not.toContain(haTokenValue)
    expect(raw).not.toContain(passwordValue)
    expect(raw).not.toContain(clientSecretValue)

    const entry = capture.lines()[0]
    expect(entry?.['authorization']).toBe(REDACTED_VALUE)
    expect(entry?.['password']).toBe(REDACTED_VALUE)
    expect(entry?.['clientSecret']).toBe(REDACTED_VALUE)
    expect(entry?.['nested']).toEqual(
      Object.fromEntries([
        ['api_key', REDACTED_VALUE],
        ['haToken', REDACTED_VALUE],
        ['safeField', 'visible'],
      ]),
    )
  })

  it('handles child bindings, circular references, and idempotent close without closing caller stream', async () => {
    const capture = createCaptureStream()
    const logger = createLogger({
      service: 'control-plane',
      level: 'debug',
      destination: capture.stream,
    })
    const childBindings = Object.fromEntries([
      ['component', 'health'],
      ['token', 'fixture-child-binding'],
    ])
    const child = logger.child(childBindings)

    const circular: Record<string, unknown> = { ok: true }
    circular['self'] = circular

    child.debug('child.event', { payload: circular })
    await logger.close()
    await logger.close()

    expect(capture.stream.writableEnded).toBe(false)
    const entry = capture.lines()[0]
    expect(entry?.['component']).toBe('health')
    expect(entry?.['token']).toBe(REDACTED_VALUE)
    expect(entry?.['payload']).toEqual({ ok: true, self: '[CIRCULAR]' })
  })

  it('identifies sensitive keys consistently', () => {
    expect(isSensitiveKey('Authorization')).toBe(true)
    expect(isSensitiveKey('x-api-key')).toBe(true)
    expect(isSensitiveKey('refresh_token')).toBe(true)
    expect(isSensitiveKey('correlationId')).toBe(false)
    expect(redactMetadata({ error: new Error('boom') })).toEqual({
      error: { name: 'Error', message: 'boom' },
    })
  })
})
