/**
 * Unit and live loopback HTTP tests for the isolated offline read-only
 * Gridwise telemetry adapter (`services/control-plane/src/gridwise/`).
 */
import { randomBytes } from 'node:crypto'
import { Writable } from 'node:stream'
import { inspect } from 'node:util'
import { type HouseholdResourceRefT } from '@secure-home/contracts'
import { createLogger } from '@secure-home/logging'
import { afterEach, describe, expect, it } from 'vitest'

import {
  buildWarningsForSolarGenerationOutcome,
  CountingSolarGenerationSubstrateReader,
  ENERGY_TELEMETRY_AUTH_DEPENDENCY,
  ENERGY_TELEMETRY_PROVIDER_DEPENDENCY,
  FakeGridwiseServer,
  GridwiseConfigurationError,
  GridwiseCredentialBox,
  MIN_PLAUSIBLE_SOLAR_STANDBY_W,
  normalizeSolarGenerationState,
  parseReadOnlyGridwiseConfig,
  parseStrictSolarTimestampMicros,
  ReadOnlyGridwiseClient,
} from './index.js'

const SOLAR_RESOURCE: HouseholdResourceRefT = Object.freeze({
  kind: 'device',
  id: 'energy:solar-main',
  sensitivity: 'non-sensitive',
  home_id: 'home:primary',
  area_id: 'area:energy',
  capability_class: 'capability:energy_telemetry',
})

const UNRELATED_ENERGY_FIELD_SENTINELS: readonly string[] = Object.freeze([
  'home_w',
  'battery_w',
  'grid_w',
  'soc_pct',
  'reserve_pct',
  'self_powered',
  'grid_export',
])

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi

const UNRELATED_ENERGY_NUMERIC_PATTERNS: readonly RegExp[] = Object.freeze([
  /(?<![0-9a-fA-F])1840(?![0-9a-fA-F])/,
  /(?<![0-9a-fA-F])-920(?![0-9a-fA-F])/,
  /(?<![0-9a-fA-F])-1490(?![0-9a-fA-F])/,
])

const activeServers: FakeGridwiseServer[] = []

afterEach(async () => {
  while (activeServers.length > 0) {
    await activeServers.pop()?.stop()
  }
})

function generateEphemeralTestCredential(): string {
  return `gw-offline-${randomBytes(16).toString('hex')}`
}

function createLogCapture(): { readonly stream: Writable; raw(): string } {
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
  return { stream, raw: () => buffer }
}

describe('GridwiseCredentialBox & parseReadOnlyGridwiseConfig', () => {
  it('redacts credentials across toString, toJSON, String(), util.inspect, and Object.keys', () => {
    const rawCredential = generateEphemeralTestCredential()
    const box = new GridwiseCredentialBox(rawCredential)

    expect(box.getAccessToken()).toBe(rawCredential)
    expect(box.toString()).toBe('[REDACTED]')
    expect(String(box)).toBe('[REDACTED]')
    expect(JSON.stringify(box)).toBe('"[REDACTED]"')
    expect(inspect(box)).toBe('GridwiseCredentialBox([REDACTED])')
    expect(Object.keys(box)).toEqual([])
    expect(Object.getOwnPropertyNames(box)).toEqual([])

    const serializedBundle = [
      box.toString(),
      String(box),
      JSON.stringify({ cred: box }),
      inspect(box),
    ].join('\n')
    expect(serializedBundle).not.toContain(rawCredential)
  })

  it('validates read-only Gridwise config strictly and rejects raw strings, userinfo, queries, fragments, and non-http schemes', () => {
    const rawCredential = generateEphemeralTestCredential()
    const box = new GridwiseCredentialBox(rawCredential)

    const valid = parseReadOnlyGridwiseConfig({
      baseUrl: 'http://127.0.0.1:41999/',
      credential: box,
      timeoutMs: 1_500,
      maxAgeSeconds: 60,
      maxFutureSkewSeconds: 5,
    })
    expect(valid.baseUrl).toBe('http://127.0.0.1:41999')
    expect(valid.timeoutMs).toBe(1_500)
    expect(valid.maxAgeSeconds).toBe(60)
    expect(valid.maxFutureSkewSeconds).toBe(5)

    // Rejects raw string credential instead of GridwiseCredentialBox / provider
    expect(() =>
      parseReadOnlyGridwiseConfig({
        baseUrl: 'http://127.0.0.1:41999',
        credential: rawCredential as unknown as GridwiseCredentialBox,
      }),
    ).toThrow(GridwiseConfigurationError)

    const invalidUrls = [
      'ftp://127.0.0.1:41999',
      'http://user:pass@127.0.0.1:41999',
      'http://127.0.0.1:41999/status/current?debug=1',
      'http://127.0.0.1:41999/#frag',
      'not-a-url',
    ]
    for (const badUrl of invalidUrls) {
      expect(
        () => parseReadOnlyGridwiseConfig({ baseUrl: badUrl, credential: box }),
        badUrl,
      ).toThrow(GridwiseConfigurationError)
    }

    // Rejects blank or control-character credential values
    expect(() => new GridwiseCredentialBox('   ')).toThrow(GridwiseConfigurationError)
    expect(() => new GridwiseCredentialBox('bad\r\nheader')).toThrow(GridwiseConfigurationError)

    // Rejects excessive future skew budget
    expect(() =>
      parseReadOnlyGridwiseConfig({
        baseUrl: 'http://127.0.0.1:41999',
        credential: box,
        maxFutureSkewSeconds: 300,
      }),
    ).toThrow(GridwiseConfigurationError)
  })
})

describe('normalizeSolarGenerationState — pure deterministic truth invariants', () => {
  const NOW = new Date('2026-08-06T12:00:05.000Z')
  const FRESH_TS = '2026-08-06T12:00:00.000Z'
  const RECEIVED_AT = '2026-08-06T12:00:04.000Z'

  it('normalizes fresh positive generation, confirmed nighttime 0 W, and bounded standby draw (-12 W)', () => {
    const positive = normalizeSolarGenerationState({
      resource: SOLAR_RESOURCE,
      now: NOW,
      source: { kind: 'reading', timestamp: FRESH_TS, solarW: 4250, receivedAt: RECEIVED_AT },
    })
    expect(positive.outcome).toBe('known')
    if (positive.outcome === 'known') {
      expect(positive.freshness.status).toBe('fresh')
      expect(positive.value).toEqual({
        generation_w: 4250,
        generation_kw: 4.25,
        raw_reading_w: 4250,
      })
    }
    expect(buildWarningsForSolarGenerationOutcome(positive)).toEqual([])

    const zero = normalizeSolarGenerationState({
      resource: SOLAR_RESOURCE,
      now: NOW,
      source: { kind: 'reading', timestamp: FRESH_TS, solarW: 0, receivedAt: RECEIVED_AT },
    })
    expect(zero.outcome).toBe('known')
    if (zero.outcome === 'known') {
      expect(zero.freshness.status).toBe('fresh')
      expect(zero.value).toEqual({ generation_w: 0, generation_kw: 0, raw_reading_w: 0 })
    }

    // Bounded inverter standby draw (-12 W within [-100, 0)) clamps to 0 W while keeping raw_reading_w
    const standby = normalizeSolarGenerationState({
      resource: SOLAR_RESOURCE,
      now: NOW,
      source: { kind: 'reading', timestamp: FRESH_TS, solarW: -12, receivedAt: RECEIVED_AT },
    })
    expect(standby.outcome).toBe('known')
    if (standby.outcome === 'known') {
      expect(standby.freshness.status).toBe('fresh')
      expect(standby.value).toEqual({ generation_w: 0, generation_kw: 0, raw_reading_w: -12 })
    }

    // Exact standby floor (-100 W) still clamps cleanly; -100.1 W becomes unknown
    const floorReading = normalizeSolarGenerationState({
      resource: SOLAR_RESOURCE,
      now: NOW,
      source: {
        kind: 'reading',
        timestamp: FRESH_TS,
        solarW: MIN_PLAUSIBLE_SOLAR_STANDBY_W,
        receivedAt: RECEIVED_AT,
      },
    })
    expect(floorReading.outcome).toBe('known')

    const belowFloor = normalizeSolarGenerationState({
      resource: SOLAR_RESOURCE,
      now: NOW,
      source: { kind: 'reading', timestamp: FRESH_TS, solarW: -100.1, receivedAt: RECEIVED_AT },
    })
    expect(belowFloor.outcome).toBe('unknown')
  })

  it('NEVER collapses missing, null, undefined, NaN, Infinity, non-numeric, or future-skewed telemetry to 0 W', () => {
    const unknownCases: ReadonlyArray<{
      readonly label: string
      readonly solarW: unknown
      readonly timestamp: unknown
      readonly expectedReason: 'sensor_indeterminate' | 'unmapped_source_state'
    }> = [
      {
        label: 'null solar_w',
        solarW: null,
        timestamp: FRESH_TS,
        expectedReason: 'sensor_indeterminate',
      },
      {
        label: 'undefined solar_w',
        solarW: undefined,
        timestamp: FRESH_TS,
        expectedReason: 'sensor_indeterminate',
      },
      {
        label: 'NaN solar_w',
        solarW: Number.NaN,
        timestamp: FRESH_TS,
        expectedReason: 'unmapped_source_state',
      },
      {
        label: 'Infinity solar_w',
        solarW: Number.POSITIVE_INFINITY,
        timestamp: FRESH_TS,
        expectedReason: 'unmapped_source_state',
      },
      {
        label: 'string solar_w',
        solarW: '4250',
        timestamp: FRESH_TS,
        expectedReason: 'unmapped_source_state',
      },
      {
        label: 'implausible negative -250 W',
        solarW: -250,
        timestamp: FRESH_TS,
        expectedReason: 'sensor_indeterminate',
      },
      {
        label: 'future timestamp skew (+30s > 5s budget)',
        solarW: 4250,
        timestamp: '2026-08-06T12:00:35.000Z',
        expectedReason: 'sensor_indeterminate',
      },
      {
        label: 'calendar rollover timestamp (Feb 31)',
        solarW: 4250,
        timestamp: '2026-02-31T12:00:00.000Z',
        expectedReason: 'sensor_indeterminate',
      },
      {
        label: 'naive timestamp without timezone',
        solarW: 4250,
        timestamp: '2026-08-06T12:00:00',
        expectedReason: 'sensor_indeterminate',
      },
    ]

    for (const c of unknownCases) {
      const outcome = normalizeSolarGenerationState({
        resource: SOLAR_RESOURCE,
        now: NOW,
        source: {
          kind: 'reading',
          timestamp: c.timestamp,
          solarW: c.solarW,
          receivedAt: RECEIVED_AT,
        },
      })
      expect(outcome.outcome, c.label).toBe('unknown')
      if (outcome.outcome === 'unknown') {
        expect(outcome.reason_code, c.label).toBe(c.expectedReason)
      }
      const warnings = buildWarningsForSolarGenerationOutcome(outcome)
      expect(
        warnings.map((w) => w.code),
        c.label,
      ).toEqual(['state.unknown'])
    }

    expect(parseStrictSolarTimestampMicros('2026-02-29T12:00:00Z')).toBeUndefined()
    expect(parseStrictSolarTimestampMicros('2024-02-29T12:00:00Z')).toBeDefined()
    expect(parseStrictSolarTimestampMicros('0050-01-01T00:00:00Z')).toBeUndefined()
    expect(parseStrictSolarTimestampMicros('0000-01-01T00:00:00Z')).toBeUndefined()
  })

  it('omits max_age_seconds cleanly and marks reading stale when maxAgeSeconds is non-positive', () => {
    for (const nonPositiveAge of [0, -5, Number.NaN]) {
      const outcome = normalizeSolarGenerationState({
        resource: SOLAR_RESOURCE,
        now: NOW,
        maxAgeSeconds: nonPositiveAge,
        source: {
          kind: 'reading',
          timestamp: FRESH_TS,
          solarW: 4250,
          receivedAt: RECEIVED_AT,
        },
      })
      expect(outcome.outcome).toBe('known')
      if (outcome.outcome === 'known') {
        expect(outcome.freshness.status).toBe('stale')
        expect(outcome.freshness.max_age_seconds).toBeUndefined()
      }
    }
  })

  it('marks readings older than maxAgeSeconds as known + stale with freshness.stale warning', () => {
    const stale = normalizeSolarGenerationState({
      resource: SOLAR_RESOURCE,
      now: NOW,
      maxAgeSeconds: 60,
      source: {
        kind: 'reading',
        timestamp: '2026-08-06T11:45:00.000Z',
        solarW: 3100,
        receivedAt: RECEIVED_AT,
      },
    })
    expect(stale.outcome).toBe('known')
    if (stale.outcome === 'known') {
      expect(stale.freshness.status).toBe('stale')
      expect(stale.value.generation_w).toBe(3100)
      expect(stale.value.generation_kw).toBe(3.1)
    }
    expect(buildWarningsForSolarGenerationOutcome(stale).map((w) => w.code)).toEqual([
      'freshness.stale',
    ])
  })
})

describe('ReadOnlyGridwiseClient + FakeGridwiseServer — loopback integration & strict minimization', () => {
  it('enforces GET /status/current ONLY on FakeGridwiseServer and rejects actuation/preference/write paths', async () => {
    const testCred = generateEphemeralTestCredential()
    const fakeServer = new FakeGridwiseServer({ acceptedTokens: [testCred] })
    activeServers.push(fakeServer)
    const { baseUrl } = await fakeServer.start()

    // Non-GET methods rejected with 405
    const postAction = await fetch(`${baseUrl}/actions/export`, {
      method: 'POST',
      headers: { authorization: `Bearer ${testCred}`, 'content-type': 'application/json' },
      body: JSON.stringify({ export: true }),
    })
    expect(postAction.status).toBe(405)

    const putPrefs = await fetch(`${baseUrl}/preferences/reserve`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${testCred}`, 'content-type': 'application/json' },
      body: JSON.stringify({ reserve_pct: 50 }),
    })
    expect(putPrefs.status).toBe(405)

    // Non-/status/current GET paths rejected with 404
    const getHistory = await fetch(`${baseUrl}/history/circuits`, {
      method: 'GET',
      headers: { authorization: `Bearer ${testCred}` },
    })
    expect(getHistory.status).toBe(404)

    // Missing Bearer auth rejected with 401
    const unauth = await fetch(`${baseUrl}/status/current`, { method: 'GET' })
    expect(unauth.status).toBe(401)

    expect(fakeServer.getRequestCount()).toBe(4)
  })

  it('reads solar_w across all live loopback modes, strips unrelated fields, and never leaks credentials into logs or outcomes', async () => {
    const testCred = generateEphemeralTestCredential()
    let nowMs = Date.parse('2026-08-06T12:00:05.000Z')
    const clock = () => new Date(nowMs)

    const fakeServer = new FakeGridwiseServer({
      acceptedTokens: [testCred],
      initialMode: { kind: 'generating', solarW: 4250 },
      now: clock,
    })
    activeServers.push(fakeServer)
    const { baseUrl } = await fakeServer.start()

    const logCapture = createLogCapture()
    const logger = createLogger({
      service: 'gridwise-test',
      level: 'debug',
      destination: logCapture.stream,
    })

    const client = new ReadOnlyGridwiseClient({
      config: {
        baseUrl,
        credential: new GridwiseCredentialBox(testCred),
        timeoutMs: 250,
        maxAgeSeconds: 60,
        maxFutureSkewSeconds: 5,
      },
      logger,
      now: clock,
    })
    const countingReader = new CountingSolarGenerationSubstrateReader(client)

    // 1. Fresh positive generation + strict field minimization
    const positive = await countingReader.readSolarGenerationState(SOLAR_RESOURCE)
    expect(positive.outcome).toBe('known')
    if (positive.outcome === 'known') {
      expect(positive.freshness.status).toBe('fresh')
      expect(positive.value).toEqual({
        generation_w: 4250,
        generation_kw: 4.25,
        raw_reading_w: 4250,
      })
    }

    // 2. Confirmed nighttime 0 W
    fakeServer.setMode({ kind: 'zero' })
    const zero = await countingReader.readSolarGenerationState(SOLAR_RESOURCE)
    expect(zero.outcome).toBe('known')
    if (zero.outcome === 'known') {
      expect(zero.freshness.status).toBe('fresh')
      expect(zero.value).toEqual({ generation_w: 0, generation_kw: 0, raw_reading_w: 0 })
    }

    // 3. Standby -12 W clamped cleanly to 0 W while retaining raw_reading_w
    fakeServer.setMode({ kind: 'standby', solarW: -12 })
    const standby = await countingReader.readSolarGenerationState(SOLAR_RESOURCE)
    expect(standby.outcome).toBe('known')
    if (standby.outcome === 'known') {
      expect(standby.value).toEqual({ generation_w: 0, generation_kw: 0, raw_reading_w: -12 })
    }

    // 4. Missing / null / non-numeric / implausible negative / future skew / invalid timestamp -> unknown (NEVER 0 W!)
    for (const mode of [
      { kind: 'missing_solar' as const },
      { kind: 'null_solar' as const },
      { kind: 'non_numeric_solar' as const },
      { kind: 'negative_implausible' as const, solarW: -250 },
      { kind: 'future_skew' as const, skewSeconds: 30 },
      { kind: 'invalid_timestamp' as const },
    ]) {
      fakeServer.setMode(mode)
      const res = await countingReader.readSolarGenerationState(SOLAR_RESOURCE)
      expect(res.outcome, mode.kind).toBe('unknown')
    }

    // 5. Stale reading -> known + stale
    fakeServer.setMode({ kind: 'stale', solarW: 3100, ageSeconds: 900 })
    const stale = await countingReader.readSolarGenerationState(SOLAR_RESOURCE)
    expect(stale.outcome).toBe('known')
    if (stale.outcome === 'known') {
      expect(stale.freshness.status).toBe('stale')
      expect(stale.value.generation_w).toBe(3100)
    }

    // 6. Upstream 500, 503, timeout, malformed JSON, non-object JSON, __proto__ JSON, oversized body -> unavailable (provider)
    for (const mode of [
      { kind: 'http_500' as const },
      { kind: 'http_503' as const },
      { kind: 'timeout' as const, delayMs: 1_500 },
      { kind: 'malformed_json' as const },
      { kind: 'non_object_json' as const },
      { kind: 'proto_pollution_json' as const },
      { kind: 'oversized_body' as const, byteSize: 80_000 },
    ]) {
      nowMs += 1_000
      fakeServer.setMode(mode)
      const res = await countingReader.readSolarGenerationState(SOLAR_RESOURCE)
      expect(res.outcome, mode.kind).toBe('unavailable')
      if (res.outcome === 'unavailable') {
        expect(res.unavailable_dependency, mode.kind).toBe(ENERGY_TELEMETRY_PROVIDER_DEPENDENCY)
        if (mode.kind === 'timeout') {
          expect(res.reason_code).toBe('source_timeout')
        }
      }
    }

    // 7. Upstream 401 & 403 -> unavailable (energy-telemetry-auth)
    for (const mode of [{ kind: 'http_401' as const }, { kind: 'http_403' as const }]) {
      fakeServer.setMode(mode)
      const res = await countingReader.readSolarGenerationState(SOLAR_RESOURCE)
      expect(res.outcome, mode.kind).toBe('unavailable')
      if (res.outcome === 'unavailable') {
        expect(res.unavailable_dependency, mode.kind).toBe(ENERGY_TELEMETRY_AUTH_DEPENDENCY)
      }
    }

    // 8. Network unreachable after stopping FakeGridwiseServer -> unavailable
    await fakeServer.stop()
    const unreachable = await countingReader.readSolarGenerationState(SOLAR_RESOURCE)
    expect(unreachable.outcome).toBe('unavailable')
    if (unreachable.outcome === 'unavailable') {
      expect(unreachable.unavailable_dependency).toBe(ENERGY_TELEMETRY_PROVIDER_DEPENDENCY)
      expect(unreachable.reason_code).toBe('dependency_unreachable')
    }

    // Every single recorded request on FakeGridwiseServer was strictly GET /status/current
    for (const req of fakeServer.getRecordedRequests()) {
      expect(req.method).toBe('GET')
      expect(req.path).toBe('/status/current')
    }
    expect(countingReader.getMetrics().readSolarGenerationStateCalls).toBe(20)

    // Strict zero-leakage check across outcomes, client stringification, and structured logs
    const fullAuditText = [
      JSON.stringify([positive, zero, standby, stale, unreachable]),
      client.toString(),
      JSON.stringify(client),
      inspect(client),
      logCapture.raw(),
    ].join('\n')
    expect(fullAuditText).not.toContain(testCred)
    expect(fullAuditText).not.toContain('Bearer ')
    for (const unrelated of UNRELATED_ENERGY_FIELD_SENTINELS) {
      expect(fullAuditText, `must not retain unrelated energy field "${unrelated}"`).not.toContain(
        unrelated,
      )
    }
    const uuidScrubbedAuditText = fullAuditText.replace(UUID_RE, '<uuid>')
    for (const numericPattern of UNRELATED_ENERGY_NUMERIC_PATTERNS) {
      expect(
        uuidScrubbedAuditText,
        `must not retain unrelated numeric value matching ${String(numericPattern)}`,
      ).not.toMatch(numericPattern)
    }
  })

  it('tracks lastKnownObservedAt per resource without cross-bleed, preserves monotonicity across stale/out-of-order readings, and records post-timeout evaluated_at', async () => {
    const testCred = generateEphemeralTestCredential()
    let nowMs = Date.parse('2026-08-06T12:00:05.000Z')
    const clock = () => new Date(nowMs)

    const fakeServer = new FakeGridwiseServer({
      acceptedTokens: [testCred],
      initialMode: {
        kind: 'generating',
        solarW: 4250,
        timestampIso: '2026-08-06T12:00:00.000Z',
      },
      now: clock,
    })
    activeServers.push(fakeServer)
    const { baseUrl } = await fakeServer.start()

    const auxResource: HouseholdResourceRefT = Object.freeze({
      kind: 'device',
      id: 'energy:solar-aux',
      sensitivity: 'non-sensitive',
      home_id: 'home:primary',
      area_id: 'area:energy',
      capability_class: 'capability:energy_telemetry',
    })

    const client = new ReadOnlyGridwiseClient({
      config: {
        baseUrl,
        credential: new GridwiseCredentialBox(testCred),
        timeoutMs: 120,
        maxAgeSeconds: 60,
        maxFutureSkewSeconds: 5,
      },
      now: clock,
    })

    // 1. Fresh known observation recorded strictly for energy:solar-main at 12:00:00Z
    const mainFresh = await client.readSolarGenerationState(SOLAR_RESOURCE)
    expect(mainFresh.outcome).toBe('known')

    // 2. Out-of-order / stale reading at 11:45:00Z arrives for energy:solar-main
    fakeServer.setMode({ kind: 'stale', solarW: 2100, ageSeconds: 900 })
    const mainStale = await client.readSolarGenerationState(SOLAR_RESOURCE)
    expect(mainStale.outcome).toBe('known')
    if (mainStale.outcome === 'known') {
      expect(mainStale.freshness.status).toBe('stale')
    }

    // 3. Subsequent unavailable reading for energy:solar-main MUST keep monotonic 12:00:00Z (never regressed to 11:45:00Z!)
    fakeServer.setMode({ kind: 'http_500' })
    const mainUnavailable = await client.readSolarGenerationState(SOLAR_RESOURCE)
    expect(mainUnavailable.outcome).toBe('unavailable')
    if (mainUnavailable.outcome === 'unavailable') {
      expect(mainUnavailable.last_known_observed_at).toBe('2026-08-06T12:00:00.000Z')
    }

    // 4. Separate resource energy:solar-aux MUST NOT inherit energy:solar-main's last_known_observed_at!
    const auxUnavailable = await client.readSolarGenerationState(auxResource)
    expect(auxUnavailable.outcome).toBe('unavailable')
    if (auxUnavailable.outcome === 'unavailable') {
      expect(auxUnavailable.last_known_observed_at).toBeUndefined()
    }

    // 5. Timeout evaluates `now()` AFTER the timeout fires (not at request start!)
    const startMs = Date.parse('2026-08-06T12:01:00.000Z')
    const afterTimeoutMs = Date.parse('2026-08-06T12:01:02.500Z')
    nowMs = startMs
    const timedClient = new ReadOnlyGridwiseClient({
      config: {
        baseUrl,
        credential: new GridwiseCredentialBox(testCred),
        timeoutMs: 60,
        maxAgeSeconds: 60,
        maxFutureSkewSeconds: 5,
      },
      now: clock,
      fetchImpl: (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            nowMs = afterTimeoutMs
            reject(new DOMException('Aborted', 'AbortError'))
          })
        }),
    })
    const timedOut = await timedClient.readSolarGenerationState(auxResource)
    expect(timedOut.outcome).toBe('unavailable')
    if (timedOut.outcome === 'unavailable') {
      expect(timedOut.reason_code).toBe('source_timeout')
      expect(timedOut.evaluated_at).toBe('2026-08-06T12:01:02.500Z')
    }
  })
})
