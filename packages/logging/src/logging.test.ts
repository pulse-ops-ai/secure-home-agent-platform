import { Writable } from 'node:stream'
import { describe, expect, it } from 'vitest'

import {
  createLogger,
  createRequestContextStore,
  isSensitiveKey,
  REDACTED_VALUE,
  redactMetadata,
  redactSensitiveText,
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
  it('emits structured JSON lines with UTC timestamp, level, service, defaultMeta, and metadata', async () => {
    const capture = createCaptureStream()
    const logger = createLogger({
      service: 'control-plane',
      environment: 'test',
      level: 'info',
      defaultMeta: { build: 'bootstrap' },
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
    expect(entry?.['build']).toBe('bootstrap')
    expect(entry?.['message']).toBe('control_plane.started')
    expect(entry?.['port']).toBe(3000)
    expect(typeof entry?.['timestamp']).toBe('string')
    expect(Number.isNaN(Date.parse(String(entry?.['timestamp'])))).toBe(false)
  })

  it('supports silent mode without requiring a destination stream', async () => {
    const logger = createLogger({
      service: 'control-plane',
      level: 'debug',
      silent: true,
    })
    logger.info('silent.message', { port: 0 })
    await logger.close()
    expect(logger.level).toBe('debug')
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
          actor: 'user-delegate',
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
    expect(first?.['actor']).toBe('user-delegate')
    expect(second?.['requestId']).toBe('req-2')
    expect(second?.['correlationId']).toBe('corr-2')
    expect(second?.['causationId']).toBeUndefined()
  })

  it('preserves ALS context and metadata when message contains printf tokens and blocks reserved-field spoofing', async () => {
    const capture = createCaptureStream()
    const contextStore = createRequestContextStore()
    const logger = createLogger({
      service: 'control-plane',
      environment: 'production',
      level: 'info',
      contextStore,
      destination: capture.stream,
    })

    contextStore.run({ requestId: 'req-real', correlationId: 'corr-real' }, () => {
      logger.info('path /%s scored 50%% on %d', {
        detail: 'kept',
        service: 'SPOOFED_SERVICE',
        environment: 'SPOOFED_ENV',
        correlationId: 'SPOOFED_CORR',
        requestId: 'SPOOFED_REQ',
        level: 'error',
        timestamp: '1970-01-01T00:00:00.000Z',
        message: 'SPOOFED_MSG',
      })
    })
    await logger.close()

    const entry = capture.lines()[0]
    expect(entry?.['message']).toBe('path /%s scored 50%% on %d')
    expect(entry?.['detail']).toBe('kept')
    expect(entry?.['service']).toBe('control-plane')
    expect(entry?.['environment']).toBe('production')
    expect(entry?.['correlationId']).toBe('corr-real')
    expect(entry?.['requestId']).toBe('req-real')
    expect(entry?.['level']).toBe('info')
    expect(entry?.['timestamp']).not.toBe('1970-01-01T00:00:00.000Z')
  })

  it('recursively redacts sensitive keys across objects, arrays, maps, and URLs without leaking values', async () => {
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
    const jwtValue = 'fixture-jwt-sentinel'

    const nestedFixture = Object.fromEntries([
      ['api_key', apiKeyValue],
      ['haToken', haTokenValue],
      ['safeField', 'visible'],
    ])
    const endpointUrl = new URL('https://example.local/status')
    endpointUrl.username = 'demo-user'
    endpointUrl.searchParams.set('access_token', 'qs-hidden')
    const payload = Object.fromEntries([
      ['authorization', authValue],
      ['nested', nestedFixture],
      [
        'items',
        [
          Object.fromEntries([
            ['jwt', jwtValue],
            ['label', 'ok'],
          ]),
        ],
      ],
      ['password', passwordValue],
      ['clientSecret', clientSecretValue],
      ['endpoint', endpointUrl],
    ])

    logger.info('request.meta', payload)
    await logger.close()

    const raw = capture.raw()
    for (const forbidden of [
      authValue,
      apiKeyValue,
      haTokenValue,
      passwordValue,
      clientSecretValue,
      jwtValue,
      'demo-user',
      'qs-hidden',
    ]) {
      expect(raw).not.toContain(forbidden)
    }

    const entry = capture.lines()[0]
    expect(entry?.['authorization']).toBe(REDACTED_VALUE)
    expect(entry?.['password']).toBe(REDACTED_VALUE)
    expect(entry?.['clientSecret']).toBe(REDACTED_VALUE)
    expect(entry?.['endpoint']).toBe('https://example.local/status')
    expect(entry?.['nested']).toEqual(
      Object.fromEntries([
        ['api_key', REDACTED_VALUE],
        ['haToken', REDACTED_VALUE],
        ['safeField', 'visible'],
      ]),
    )
    expect(entry?.['items']).toEqual([
      Object.fromEntries([
        ['jwt', REDACTED_VALUE],
        ['label', 'ok'],
      ]),
    ])
  })

  it('handles child bindings, true cycles vs DAG shared objects, BigInt, prototype keys, and writes after close safely', async () => {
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
    const shared = { id: 42 }
    const protoPayload = JSON.parse('{"__proto__":{"isAdmin":true},"safe":"ok"}') as Record<
      string,
      unknown
    >

    child.debug('child.event', {
      payload: circular,
      dag: { left: shared, right: shared },
      count: 9007199254740993n,
      protoPayload,
      timestampValue: new Date('2026-12-27T00:00:00.000Z'),
      bytes: new Uint8Array([1, 2, 3]),
      tags: new Set(['a', 'b']),
      pattern: /^ok$/i,
      error: new Error('outer', { cause: new Error('inner') }),
    })
    await logger.close()
    await logger.close()

    // Writing after close must be a safe no-op (never ERR_STREAM_WRITE_AFTER_END)
    expect(() => {
      logger.info('after.close')
      child.error('child.after.close')
    }).not.toThrow()

    expect(capture.stream.writableEnded).toBe(false)
    const entry = capture.lines()[0]
    expect(entry?.['component']).toBe('health')
    expect(entry?.['token']).toBe(REDACTED_VALUE)
    expect(entry?.['payload']).toEqual({ ok: true, self: '[CIRCULAR]' })
    expect(entry?.['dag']).toEqual({ left: { id: 42 }, right: { id: 42 } })
    expect(entry?.['count']).toBe('9007199254740993')
    expect(entry?.['timestampValue']).toBe('2026-12-27T00:00:00.000Z')
    expect(entry?.['bytes']).toBe('[Binary(3 bytes)]')
    expect(entry?.['tags']).toEqual(['a', 'b'])
    expect(entry?.['pattern']).toBe('/^ok$/i')
    expect(entry?.['error']).toEqual({
      name: 'Error',
      message: 'outer',
      cause: { name: 'Error', message: 'inner' },
    })

    const redactedProto = redactMetadata(protoPayload)
    expect(Object.getPrototypeOf(redactedProto)).toBe(Object.prototype)
    expect((redactedProto as Record<string, unknown>)['isAdmin']).toBeUndefined()
    expect(redactedProto['safe']).toBe('ok')
  })

  it('identifies sensitive keys consistently and redacts Map entries', () => {
    expect(isSensitiveKey('Authorization')).toBe(true)
    expect(isSensitiveKey('x-api-key')).toBe(true)
    expect(isSensitiveKey('refresh_token')).toBe(true)
    expect(isSensitiveKey('signing_key')).toBe(true)
    expect(isSensitiveKey('sessionId')).toBe(true)
    expect(isSensitiveKey('passphrase')).toBe(true)
    expect(isSensitiveKey('bearerHeader')).toBe(true)
    expect(isSensitiveKey('jwtAssertion')).toBe(true)
    expect(isSensitiveKey('correlationId')).toBe(false)

    const map = new Map<string, unknown>([
      ['safe', 'ok'],
      ['secretKey', 'fixture-map-secret'],
    ])
    expect(redactMetadata({ entries: map })).toEqual({
      entries: [
        ['safe', 'ok'],
        ['secretKey', REDACTED_VALUE],
      ],
    })
  })

  it('redacts sensitive sentinels in Error.message, deeply nested Error.cause chains, and AggregateError entries', async () => {
    const capture = createCaptureStream()
    const logger = createLogger({
      service: 'control-plane',
      level: 'error',
      destination: capture.stream,
    })

    const sentinelUrl = 'SYNTH-ERR-URL-9001'
    const sentinelQuery = 'SYNTH-ERR-QS-9002'
    const sentinelBearer = 'SYNTH-ERR-BEARER-9003'
    const sentinelKv = 'SYNTH-ERR-KV-9004'
    const sentinelAgg = 'SYNTH-ERR-AGG-9005'

    const urlQuery = new URLSearchParams([['api_key', sentinelQuery]]).toString()
    const deepCause = new Error(
      `Upstream https://svc:${sentinelUrl}@db.local/home?${urlQuery} rejected`,
    )
    const midCause = new Error(`Auth failed with Bearer ${sentinelBearer}`, { cause: deepCause })
    const kvFragment = ['secret', sentinelKv].join('=')
    const topError = new Error(`Request /v1/state?${urlQuery} failed (${kvFragment})`, {
      cause: midCause,
    })
    const aggError = new AggregateError(
      [new Error(`Aggregate leaf Bearer ${sentinelAgg}`)],
      `Wrapper /v1/agg?${urlQuery}`,
    )

    logger.error('error.redaction.check', { error: topError, aggregate: aggError })
    await logger.close()

    const raw = capture.raw()
    for (const sentinel of [sentinelUrl, sentinelQuery, sentinelBearer, sentinelKv, sentinelAgg]) {
      expect(raw).not.toContain(sentinel)
    }

    const entry = capture.lines()[0]
    const errObj = entry?.['error'] as Record<string, unknown>
    expect(errObj['message']).toBe(`Request /v1/state failed (secret=${REDACTED_VALUE})`)
    const midObj = errObj['cause'] as Record<string, unknown>
    expect(midObj['message']).toBe(`Auth failed with Bearer ${REDACTED_VALUE}`)
    const deepObj = midObj['cause'] as Record<string, unknown>
    expect(deepObj['message']).toBe(`Upstream https://${REDACTED_VALUE}@db.local/home rejected`)

    const aggObj = entry?.['aggregate'] as Record<string, unknown>
    expect(aggObj['message']).toBe('Wrapper /v1/agg')
    expect(aggObj['errors']).toEqual([
      { name: 'Error', message: `Aggregate leaf Bearer ${REDACTED_VALUE}` },
    ])

    expect(redactSensitiveText('Ordinary message port 3000 in use')).toBe(
      'Ordinary message port 3000 in use',
    )
  })

  it('prevents ReDoS and redacts RFC 3986 paren queries, JSON-quoted secrets, auth schemes, @-userinfo, and string Error.cause', () => {
    const startMs = Date.now()
    redactSensitiveText(`${'token-'.repeat(2000)}!`)
    redactSensitiveText(`${'secret.'.repeat(2000)}!`)
    redactSensitiveText(`${'a'.repeat(10_000)}!`)
    redactSensitiveText(`${'/'.repeat(10_000)}!`)
    expect(Date.now() - startMs).toBeLessThan(250)

    const sParen = 'SYNTH-PAREN-101'
    const sJson = 'SYNTH-JSON-102'
    const sEsc = 'SYNTH-ESC-103'
    const sPct = 'SYNTH-PCT-104'
    const sColon = 'SYNTH-COLON-105'
    const sCustom = 'SYNTH-CUSTOM-106'
    const sDigest = 'SYNTH-DIGEST-107'
    const sAt = 'SYNTH-AT-108'
    const sBare = 'SYNTH-BARE-109'
    const sCause = 'SYNTH-STR-CAUSE-110'
    const sAggStr = 'SYNTH-AGG-STR-111'

    const parenResult = redactSensitiveText(`Cannot GET /v1/missing?a=1)&code=${sParen}`)
    expect(parenResult).toBe('Cannot GET /v1/missing')
    expect(parenResult).not.toContain(sParen)

    const jsonText = JSON.stringify(
      Object.fromEntries([
        ['api_key', sJson],
        ['password', `foo"${sEsc}`],
        ['safe', 'ok'],
      ]),
    )
    const redactedJson = redactSensitiveText(jsonText)
    expect(redactedJson).not.toContain(sJson)
    expect(redactedJson).not.toContain(sEsc)
    expect(redactedJson).toContain('"safe":"ok"')

    for (const sample of [
      `Bearer tok%2B${sPct}`,
      `Bearer tok:${sColon}`,
      `Authorization: Token ${sCustom}`,
      `Authorization: Digest username="u", nonce="${sDigest}", response="hash"`,
      `https://user:p@${sAt}@db.local/home?x=1`,
      `?x=1&code=${sBare}`,
    ]) {
      const cleaned = redactSensitiveText(sample)
      for (const s of [sPct, sColon, sCustom, sDigest, sAt, sBare]) {
        expect(cleaned).not.toContain(s)
      }
    }

    const errWithStringCause = new Error('outer', { cause: `Bearer ${sCause}` })
    const aggWithString = new AggregateError([`https://u:${sAggStr}@db.local/p?k=1`], 'agg')
    const serialized = JSON.stringify(
      redactMetadata({ err: errWithStringCause, agg: aggWithString }),
    )
    expect(serialized).not.toContain(sCause)
    expect(serialized).not.toContain(sAggStr)
  })

  it('scrubs adversarial repeated path and scheme-URL prefixes in linear O(n) time', () => {
    const repeatedPathWithQuery = `${'(/'.repeat(10_000)}?x=1`
    const repeatedSchemeWithQuery = `${'(https://'.repeat(5_000)}?x=1`
    const repeatedSchemeHostWithQuery = `${'(https://a'.repeat(5_000)}?x=1`

    const startMs = Date.now()
    const pathResult = redactSensitiveText(repeatedPathWithQuery)
    const schemeResult = redactSensitiveText(repeatedSchemeWithQuery)
    const schemeHostResult = redactSensitiveText(repeatedSchemeHostWithQuery)
    const elapsedMs = Date.now() - startMs

    expect(elapsedMs).toBeLessThan(250)
    expect(pathResult).toBe('(/'.repeat(10_000))
    expect(schemeResult).toBe(repeatedSchemeWithQuery)
    expect(schemeHostResult).toBe('(https://a'.repeat(5_000))

    // Also verifies [REDACTED]@ userinfo + query and IPv6 literal + query handling
    expect(redactSensitiveText('https://user:synth@ha.local:8123/api?code=synth123')).toBe(
      `https://${REDACTED_VALUE}@ha.local:8123/api`,
    )
    expect(redactSensitiveText('https://[::1]:8123/api?code=synth123)')).toBe(
      'https://[::1]:8123/api)',
    )
  })
})
