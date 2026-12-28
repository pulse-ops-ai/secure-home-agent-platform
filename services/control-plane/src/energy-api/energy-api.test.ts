/**
 * End-to-end real-HTTP (`fetch`), agent SDK (`FetchAgentSdkTransport`), and
 * `HomeStatusAgent` (`v1.0.0` vs `v1.1.0`) verification suite for the governed
 * read-only `GET /v1/energy/solar/{meterId}/state` vertical slice
 * (Assignment 11 Track 3 — Offline Solar Generation Vertical Slice).
 *
 * Covers ALL 10 mandatory Track 3 scenarios over real loopback TCP HTTP:
 *   1. Fresh positive generation (4,250 W / 4.25 kW)
 *   2. Confirmed zero generation (0 W nighttime + -12 W standby clamp)
 *   3. Missing or null solar telemetry (unknown — NEVER 0 W)
 *   4. Stale observations (known + stale + freshness.stale)
 *   5. Future timestamp skew (unknown — NEVER fresh or 0 W)
 *   6. Dependency unavailable (500, 503, timeout, unreachable — NEVER 0 W)
 *   7. Authentication failure (401 — 0 upstream Gridwise reads)
 *   8. Authorization denial (403 neighbor/undelegated/rogue & 503 PDP down — 0 upstream Gridwise reads)
 *   9. Malformed upstream response (invalid JSON / __proto__ / non-object / non-numeric — NEVER 0 W)
 *  10. Refusal of battery/solar control requests & excluded household load/utility queries
 *      (refused_ungranted — 0 SDK/HTTP/Gridwise calls) + v1.0.0 profile refusing solar!
 */
import { randomBytes } from 'node:crypto'
import { Writable } from 'node:stream'
import {
  computeExecutionProfileDigest,
  createHomeStatusAgent,
  loadHomeStatusExecutionProfile,
  loadHomeStatusExecutionProfileV1_1,
  type HomeStatusDoorCatalogEntry,
  type HomeStatusSolarMeterCatalogEntry,
} from '@secure-home/agent-home-status'
import { createFetchAgentSdkTransport, createHouseholdAgentSdk } from '@secure-home/agent-sdk'
import {
  GetSolarGeneration,
  HOUSEHOLD_OPERATION_CATALOG,
  projectOpenApiDocument,
  validateOperationResponse,
  validateProjectedOpenApiDocument,
} from '@secure-home/api-contracts'
import {
  ProblemDetails,
  type ProblemDetailsT,
  type SolarGenerationStateResourceResponseT,
} from '@secure-home/contracts'
import { afterEach, describe, expect, it } from 'vitest'

import { type BufferedHouseholdAuditSink, type InMemoryHouseholdAuditSink } from '../audit/index.js'
import {
  fgaAreaRef,
  fgaCapabilityClassRef,
  fgaDeviceRef,
  type FgaRelationshipTuple,
  type OpenFgaReferenceAuthorizationAdapter,
} from '../authorization/index.js'
import { startControlPlane } from '../bootstrap.js'
import {
  parseHouseholdTopology,
  TOPOLOGY_SCHEMA_VERSION,
  type HouseholdTopology,
} from '../topology/index.js'
import {
  createGovernedDemoAuthorizationTuples,
  createGovernedDemoTopology,
  startGovernedControlPlane,
  type RunningGovernedControlPlane,
} from '../garage-api/index.js'
import {
  CountingSolarGenerationSubstrateReader,
  ENERGY_TELEMETRY_AUTH_DEPENDENCY,
  ENERGY_TELEMETRY_PROVIDER_DEPENDENCY,
  FakeGridwiseServer,
  GridwiseCredentialBox,
  ReadOnlyGridwiseClient,
} from '../gridwise/index.js'
import { FakeHomeAssistantServer } from '../home-assistant/fake-server.js'
import { HomeAssistantCredentialBox, ReadOnlyHomeAssistantClient } from '../home-assistant/index.js'
import { createSyntheticTokenIssuer } from '../identity/test-issuer.js'
import {
  SOLAR_GENERATION_API_RUNTIME_ERROR_CODES,
  UnconfiguredEnergyTelemetryBoundary,
} from './index.js'

const HOME_STATUS_SUB = 'agent:home-status'

const UNRELATED_ENERGY_SENTINELS: readonly string[] = Object.freeze([
  'energy.solar_generation_w',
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

const DEMO_DOORS: readonly HomeStatusDoorCatalogEntry[] = Object.freeze([
  Object.freeze({
    doorId: 'door:garage-main',
    displayName: 'Main Garage Door',
    aliases: Object.freeze(['garage door', 'main garage']),
    canonicalEntityIds: Object.freeze(['entity:garage-main-cover', 'entity:garage-main-contact']),
  }),
])

const DEMO_SOLAR_METERS: readonly HomeStatusSolarMeterCatalogEntry[] = Object.freeze([
  Object.freeze({
    meterId: 'energy:solar-main',
    displayName: 'Main Solar Array',
    aliases: Object.freeze(['solar', 'solar array', 'solar panels', 'solar generation']),
    canonicalEntityIds: Object.freeze(['entity:solar-main-generation']),
  }),
])

interface SolarHarness {
  readonly baseUrl: string
  readonly controlPlane: RunningGovernedControlPlane
  readonly fakeGridwise: FakeGridwiseServer
  readonly fakeHa: FakeHomeAssistantServer
  readonly haClient: ReadOnlyHomeAssistantClient
  readonly solarCounter: CountingSolarGenerationSubstrateReader
  readonly issuer: ReturnType<typeof createSyntheticTokenIssuer>
  readonly authzAdapter: OpenFgaReferenceAuthorizationAdapter
  readonly primaryAuditSink: InMemoryHouseholdAuditSink
  readonly bufferedAuditSink: BufferedHouseholdAuditSink
  readonly logCapture: { readonly stream: Writable; raw(): string }
  readonly gridwiseToken: string
  readonly close: () => Promise<void>
}

const activeClosers: Array<() => Promise<void>> = []

afterEach(async () => {
  while (activeClosers.length > 0) {
    const close = activeClosers.pop()
    if (close !== undefined) {
      await close()
    }
  }
})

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

async function createSolarHarness(options?: {
  readonly clock?: () => Date
  readonly primaryAuditBufferCapacity?: number
  readonly topology?: HouseholdTopology
  readonly authorizationTuples?: readonly FgaRelationshipTuple[]
}): Promise<SolarHarness> {
  const clock = options?.clock ?? (() => new Date('2026-08-06T12:00:05.000Z'))
  const logCapture = createLogCapture()

  const haToken = `ha-test-${randomBytes(12).toString('hex')}`
  const gridwiseToken = `gw-test-${randomBytes(12).toString('hex')}`

  const fakeHa = new FakeHomeAssistantServer({
    acceptedTokens: [haToken],
    initialStates: [
      {
        entity_id: 'cover.main_garage_door',
        state: 'closed',
        attributes: { friendly_name: 'Main Garage Door' },
        last_changed: '2026-08-06T12:00:00.000Z',
        last_updated: '2026-08-06T12:00:00.000Z',
      },
      {
        entity_id: 'binary_sensor.main_garage_door_contact',
        state: 'off',
        attributes: { device_class: 'garage_door' },
        last_changed: '2026-08-06T12:00:00.000Z',
        last_updated: '2026-08-06T12:00:00.000Z',
      },
    ],
  })
  const { url: haUrl } = await fakeHa.start()

  const haClient = new ReadOnlyHomeAssistantClient({
    config: {
      url: haUrl,
      credential: new HomeAssistantCredentialBox(haToken),
      maxAgeSeconds: 60,
      maxFutureSkewSeconds: 5,
    },
    now: clock,
  })
  await haClient.connect()

  const fakeGridwise = new FakeGridwiseServer({
    acceptedTokens: [gridwiseToken],
    initialMode: { kind: 'generating', solarW: 4250 },
    now: clock,
  })
  const { baseUrl: gridwiseBaseUrl } = await fakeGridwise.start()

  const gridwiseClient = new ReadOnlyGridwiseClient({
    config: {
      baseUrl: gridwiseBaseUrl,
      credential: new GridwiseCredentialBox(gridwiseToken),
      timeoutMs: 300,
      maxAgeSeconds: 60,
      maxFutureSkewSeconds: 5,
    },
    now: clock,
  })
  const solarCounter = new CountingSolarGenerationSubstrateReader(gridwiseClient)

  const issuer = createSyntheticTokenIssuer({ algorithm: 'EdDSA', now: clock })
  const topology = options?.topology ?? createGovernedDemoTopology()

  const controlPlane = await startGovernedControlPlane({
    logDestination: logCapture.stream,
    identity: {
      verifier: issuer.verifierConfig,
      normalization: issuer.defaultNormalizationPolicy,
    },
    topology,
    reader: haClient,
    solarReader: solarCounter,
    authorization: {
      kind: 'openfga_reference',
      tuples: options?.authorizationTuples ?? createGovernedDemoAuthorizationTuples(),
    },
    audit: {
      bufferCapacity: options?.primaryAuditBufferCapacity ?? 16,
    },
    clock,
  })

  if (
    controlPlane.openFgaAdapter === undefined ||
    controlPlane.primaryAuditSink === undefined ||
    controlPlane.bufferedAuditSink === undefined
  ) {
    throw new Error('Expected OpenFGA reference adapter and buffered audit sink in test harness')
  }

  const close = async (): Promise<void> => {
    await controlPlane.close('test_cleanup')
    await haClient.close()
    await fakeHa.stop()
    await fakeGridwise.stop()
  }
  activeClosers.push(close)

  return {
    baseUrl: `http://127.0.0.1:${String(controlPlane.port)}`,
    controlPlane,
    fakeGridwise,
    fakeHa,
    haClient,
    solarCounter,
    issuer,
    authzAdapter: controlPlane.openFgaAdapter,
    primaryAuditSink: controlPlane.primaryAuditSink,
    bufferedAuditSink: controlPlane.bufferedAuditSink,
    logCapture,
    gridwiseToken,
    close,
  }
}

describe('Governed Solar Generation API — End-to-End HTTP, SDK & Agent Suite (Track 3)', () => {
  it('aligns runtime error codes 1-to-1 with GetSolarGeneration contract and projects valid OpenAPI 3.1.0', () => {
    const contractErrorCodes = [...GetSolarGeneration.errorResponses].sort()
    expect([...SOLAR_GENERATION_API_RUNTIME_ERROR_CODES].sort()).toEqual(contractErrorCodes)

    const doc = projectOpenApiDocument(HOUSEHOLD_OPERATION_CATALOG, {
      title: 'Household Control Plane API',
      version: '1.0.0',
    })
    expect(validateProjectedOpenApiDocument(doc, HOUSEHOLD_OPERATION_CATALOG)).toEqual([])
    const solarPath = doc.paths['/v1/energy/solar/{meterId}/state']
    expect(solarPath).toBeDefined()
    expect(solarPath?.['get']?.operationId).toBe('energy.getSolarGeneration')
    expect(solarPath?.['post']).toBeUndefined()
  })

  it('covers Scenarios 1–6 & 9 over real loopback HTTP + HomeStatusAgent v1.1.0 with zero leakage', async () => {
    let nowMs = Date.parse('2026-08-06T12:00:05.000Z')
    const harness = await createSolarHarness({ clock: () => new Date(nowMs) })

    const sessionCred = harness.issuer.issueDelegatedAgentToken({
      sub: HOME_STATUS_SUB,
      actorSub: 'user:homeowner',
      ttlSeconds: 3_600,
    })

    const sdk = createHouseholdAgentSdk({
      baseUrl: harness.baseUrl,
      tokenProvider: () => sessionCred,
      transport: createFetchAgentSdkTransport(),
    })

    const profileV1_1 = loadHomeStatusExecutionProfileV1_1()
    const profileDigest = computeExecutionProfileDigest(profileV1_1)
    const agent = createHomeStatusAgent({
      sdk,
      doorCatalog: DEMO_DOORS,
      solarMeterCatalog: DEMO_SOLAR_METERS,
    })

    const askSolar = (tag: string, question = 'How much solar am I generating right now?') =>
      agent.ask(question, {
        runId: `run-solar-${tag}`,
        profile: profileV1_1,
        profileDigest,
        delegatedActorSub: 'user:homeowner',
        correlationId: `corr-solar-${tag}`,
        requestId: `req-solar-${tag}`,
      })

    // Scenario 1: Fresh positive generation (4,250 W / 4.25 kW) + causal audit chain
    harness.fakeGridwise.setMode({ kind: 'generating', solarW: 4250 })
    const s1 = await askSolar('s1-generating')
    expect(s1.kind).toBe('solar_fresh')
    expect(s1.message).toContain('4,250 W')
    expect(s1.message).toContain('4.25 kW')
    expect(s1.warnings).toEqual([])
    expect(s1.evidence.authorizedResourceId).toBe('energy:solar-main')
    const s1Audit = await harness.bufferedAuditSink.queryByCorrelationId('corr-solar-s1-generating')
    expect(s1Audit.map((e) => e.event_type)).toEqual([
      'household.authn.succeeded',
      'household.authz.decided',
      'household.state.read',
    ])

    // Scenario 2a: Confirmed zero generation (0 W nighttime)
    harness.fakeGridwise.setMode({ kind: 'zero' })
    const s2Zero = await askSolar('s2-zero')
    expect(s2Zero.kind).toBe('solar_fresh')
    expect(s2Zero.message).toContain('generating 0 W (0 kW)')
    expect(s2Zero.message).toContain('confirmed zero fresh reading')

    // Scenario 2b: Bounded standby draw (-12 W) clamped cleanly to 0 W
    harness.fakeGridwise.setMode({ kind: 'standby', solarW: -12 })
    const s2Standby = await askSolar('s2-standby')
    expect(s2Standby.kind).toBe('solar_fresh')
    expect(s2Standby.message).toContain('generating 0 W (0 kW)')
    expect(s2Standby.message).toContain('-12 W')

    // Scenario 3: Missing & null solar telemetry -> unknown (NEVER claims generating 0 W!)
    for (const [tag, mode] of [
      ['s3-missing', { kind: 'missing_solar' as const }],
      ['s3-null', { kind: 'null_solar' as const }],
    ] as const) {
      harness.fakeGridwise.setMode(mode)
      const res = await askSolar(tag)
      expect(res.kind, tag).toBe('solar_unknown')
      expect(res.message, tag).toContain('refusing to report 0 W')
      expect(res.message, tag).not.toContain('currently generating 0 W')
      expect(res.message, tag).toContain('unknown')
      expect(
        res.warnings.map((w) => w.code),
        tag,
      ).toContain('state.unknown')
    }

    // Scenario 4: Stale observations -> solar_stale + freshness.stale
    harness.fakeGridwise.setMode({ kind: 'stale', solarW: 3100, ageSeconds: 900 })
    const s4 = await askSolar('s4-stale')
    expect(s4.kind).toBe('solar_stale')
    expect(s4.message).toContain('stale')
    expect(s4.message).toContain('3,100 W')
    expect(s4.warnings.map((w) => w.code)).toContain('freshness.stale')

    // Scenario 5: Future timestamp skew -> solar_unknown (NEVER fresh, NEVER generating 0 W!)
    harness.fakeGridwise.setMode({ kind: 'future_skew', solarW: 3100, skewSeconds: 30 })
    const s5 = await askSolar('s5-future-skew')
    expect(s5.kind).toBe('solar_unknown')
    expect(s5.message).toContain('refusing to report 0 W')
    expect(s5.message).not.toContain('currently generating 0 W')
    expect(s5.message).not.toContain('3,100 W')
    expect(s5.warnings.map((w) => w.code)).toContain('state.unknown')

    // Scenario 6: Dependency unavailable (500, 503, 401 upstream auth, timeout) -> solar_unavailable
    for (const [tag, mode, expectedDep] of [
      ['s6-500', { kind: 'http_500' as const }, ENERGY_TELEMETRY_PROVIDER_DEPENDENCY],
      ['s6-503', { kind: 'http_503' as const }, ENERGY_TELEMETRY_PROVIDER_DEPENDENCY],
      ['s6-401', { kind: 'http_401' as const }, ENERGY_TELEMETRY_AUTH_DEPENDENCY],
      [
        's6-timeout',
        { kind: 'timeout' as const, delayMs: 1_500 },
        ENERGY_TELEMETRY_PROVIDER_DEPENDENCY,
      ],
    ] as const) {
      nowMs += 1_000
      harness.fakeGridwise.setMode(mode)
      const res = await askSolar(tag)
      expect(res.kind, tag).toBe('solar_unavailable')
      expect(res.message, tag).toContain('refusing to report 0 W')
      expect(res.message, tag).not.toContain('currently generating 0 W')
      expect(res.message, tag).toContain(expectedDep)
      expect(
        res.warnings.map((w) => w.code),
        tag,
      ).toContain('state.unavailable')
    }

    // Scenario 9: Malformed upstream responses (malformed JSON, __proto__, non-object, non-numeric)
    harness.fakeGridwise.setMode({ kind: 'malformed_json' })
    const s9Malformed = await askSolar('s9-malformed')
    expect(s9Malformed.kind).toBe('solar_unavailable')
    expect(s9Malformed.message).not.toContain('currently generating 0 W')

    harness.fakeGridwise.setMode({ kind: 'proto_pollution_json' })
    const s9Proto = await askSolar('s9-proto')
    expect(s9Proto.kind).toBe('solar_unavailable')
    expect(s9Proto.message).not.toContain('currently generating 0 W')

    harness.fakeGridwise.setMode({ kind: 'non_object_json' })
    const s9NonObj = await askSolar('s9-non-obj')
    expect(s9NonObj.kind).toBe('solar_unavailable')
    expect(s9NonObj.message).not.toContain('currently generating 0 W')

    harness.fakeGridwise.setMode({ kind: 'non_numeric_solar' })
    const s9NonNum = await askSolar('s9-non-num')
    expect(s9NonNum.kind).toBe('solar_unknown')
    expect(s9NonNum.message).not.toContain('currently generating 0 W')

    // Garage door still works seamlessly in the exact same v1.1.0 agent instance!
    const garageRes = await agent.ask('Is my garage closed?', {
      runId: 'run-garage-alongside-solar',
      profile: profileV1_1,
      profileDigest,
      delegatedActorSub: 'user:homeowner',
      correlationId: 'corr-garage-alongside-solar',
      requestId: 'req-garage-alongside-solar',
    })
    expect(garageRes.kind).toBe('fresh_closed')
    expect(garageRes.confirmedClosed).toBe(true)

    // Verify ZERO unrelated energy fields & ZERO secrets leaked in logs or responses
    const combinedOutput = [
      JSON.stringify([s1, s2Zero, s2Standby, s4, s5, s9Malformed, s9Proto, s9NonObj, s9NonNum]),
      harness.logCapture.raw(),
    ].join('\n')
    expect(combinedOutput).not.toContain(sessionCred)
    expect(combinedOutput).not.toContain(harness.gridwiseToken)
    for (const sentinel of UNRELATED_ENERGY_SENTINELS) {
      expect(combinedOutput, `must not leak "${sentinel}"`).not.toContain(sentinel)
    }
    const uuidScrubbedOutput = combinedOutput.replace(UUID_RE, '<uuid>')
    for (const numericPattern of UNRELATED_ENERGY_NUMERIC_PATTERNS) {
      expect(
        uuidScrubbedOutput,
        `must not leak unrelated numeric value matching ${String(numericPattern)}`,
      ).not.toMatch(numericPattern)
    }

    // Verify every single request hitting FakeGridwiseServer was strictly GET /status/current
    expect(harness.fakeGridwise.hasOnlyAllowedReadOnlyRequests()).toBe(true)
  })

  it('covers Scenarios 7 & 8: authentication failure (401), authorization denials (403), PDP unavailable (503), and invalid inputs with STRICTLY ZERO upstream Gridwise reads', async () => {
    const harness = await createSolarHarness()

    const url = `${harness.baseUrl}/v1/energy/solar/energy:solar-main/state`

    // Scenario 7a: Missing Authorization header -> 401, 0 Gridwise reads
    const missingAuth = await fetch(url, { method: 'GET' })
    expect(missingAuth.status).toBe(401)
    const missingProblem = ProblemDetails.parse(await missingAuth.json()) as ProblemDetailsT
    expect(missingProblem.code).toBe('authentication.required')

    // Scenario 7b: Invalid bearer token -> 401, 0 Gridwise reads
    const invalidAuth = await fetch(url, {
      method: 'GET',
      headers: { authorization: `Bearer invalid.${randomBytes(12).toString('hex')}.sig` },
    })
    expect(invalidAuth.status).toBe(401)
    expect((ProblemDetails.parse(await invalidAuth.json()) as ProblemDetailsT).code).toBe(
      'authentication.invalid',
    )

    // Scenario 7c: Expired token -> 401, 0 Gridwise reads
    const expiredToken = harness.issuer.issueDelegatedAgentToken({
      sub: HOME_STATUS_SUB,
      actorSub: 'user:homeowner',
      ttlSeconds: -120,
    })
    const expiredAuth = await fetch(url, {
      method: 'GET',
      headers: { authorization: `Bearer ${expiredToken}` },
    })
    expect(expiredAuth.status).toBe(401)
    expect((ProblemDetails.parse(await expiredAuth.json()) as ProblemDetailsT).code).toBe(
      'authentication.expired',
    )

    // Scenario 8a: Unauthorized neighbor delegated caller -> 403, 0 Gridwise reads
    const neighborToken = harness.issuer.issueDelegatedAgentToken({
      sub: HOME_STATUS_SUB,
      actorSub: 'user:neighbor',
      ttlSeconds: 3_600,
    })
    const neighborRes = await fetch(url, {
      method: 'GET',
      headers: { authorization: `Bearer ${neighborToken}`, 'x-correlation-id': 'corr-s8-neighbor' },
    })
    expect(neighborRes.status).toBe(403)
    expect((ProblemDetails.parse(await neighborRes.json()) as ProblemDetailsT).code).toBe(
      'authorization.denied',
    )

    // Scenario 8b: Autonomous undelegated agent without autonomous_reader grant -> 403, 0 Gridwise reads
    const autonomousToken = harness.issuer.issueAutonomousAgentToken({
      sub: HOME_STATUS_SUB,
      ttlSeconds: 3_600,
    })
    const autoRes = await fetch(url, {
      method: 'GET',
      headers: { authorization: `Bearer ${autonomousToken}`, 'x-correlation-id': 'corr-s8-auto' },
    })
    expect(autoRes.status).toBe(403)
    expect((ProblemDetails.parse(await autoRes.json()) as ProblemDetailsT).code).toBe(
      'authorization.denied',
    )

    // Scenario 8b-2: Rogue agent claiming delegation without delegated_to relationship -> 403 delegation_denied, 0 Gridwise reads
    const rogueDelegatedToken = harness.issuer.issueDelegatedAgentToken({
      sub: 'agent:rogue',
      actorSub: 'user:homeowner',
      ttlSeconds: 3_600,
    })
    const rogueRes = await fetch(url, {
      method: 'GET',
      headers: {
        authorization: `Bearer ${rogueDelegatedToken}`,
        'x-correlation-id': 'corr-s8-rogue',
      },
    })
    expect(rogueRes.status).toBe(403)
    expect((ProblemDetails.parse(await rogueRes.json()) as ProblemDetailsT).code).toBe(
      'authorization.delegation_denied',
    )

    // Scenario 8c: OpenFGA unavailable -> 503 degraded fail-closed, 0 Gridwise reads
    const homeownerToken = harness.issuer.issueDelegatedAgentToken({
      sub: HOME_STATUS_SUB,
      actorSub: 'user:homeowner',
      ttlSeconds: 3_600,
    })
    harness.authzAdapter.setAvailability('unavailable')
    const pdpDownRes = await fetch(url, {
      method: 'GET',
      headers: { authorization: `Bearer ${homeownerToken}`, 'x-correlation-id': 'corr-s8-pdp' },
    })
    expect(pdpDownRes.status).toBe(503)
    expect((ProblemDetails.parse(await pdpDownRes.json()) as ProblemDetailsT).code).toBe(
      'degraded.dependency_unavailable',
    )
    harness.authzAdapter.setAvailability('healthy')

    // Raw substrate entity ID rejected 400 (and never echoed in instance/logs), 0 Gridwise reads
    const rawSubRes = await fetch(
      `${harness.baseUrl}/v1/energy/solar/energy.solar_generation_w/state`,
      {
        method: 'GET',
        headers: { authorization: `Bearer ${homeownerToken}` },
      },
    )
    expect(rawSubRes.status).toBe(400)
    const rawSubText = await rawSubRes.text()
    expect(rawSubText).not.toContain('energy.solar_generation_w')
    expect(ProblemDetails.parse(JSON.parse(rawSubText)).code).toBe('validation.invalid_input')

    // Unexpected query parameter rejected 400, 0 Gridwise reads
    const badQueryRes = await fetch(`${url}?include=home_w`, {
      method: 'GET',
      headers: { authorization: `Bearer ${homeownerToken}` },
    })
    expect(badQueryRes.status).toBe(400)

    // Non-GET HTTP method rejected (404/405), 0 Gridwise reads
    const postRes = await fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${homeownerToken}` },
    })
    expect(postRes.status).toBeGreaterThanOrEqual(400)
    expect(postRes.status).toBeLessThan(500)

    // PROVE ZERO UPSTREAM GRIDWISE CALLS ACROSS EVERY SINGLE AUTH/AUTHZ/VALIDATION FAILURE!
    expect(harness.solarCounter.getMetrics().readSolarGenerationStateCalls).toBe(0)
    expect(harness.fakeGridwise.getRequestCount()).toBe(0)
  })

  it('covers Scenario 10: refuses battery/solar control, household load/circuit/utility queries, AND v1.0.0 solar queries with ZERO SDK/HTTP/Gridwise calls', async () => {
    const harness = await createSolarHarness()
    const sessionCred = harness.issuer.issueDelegatedAgentToken({
      sub: HOME_STATUS_SUB,
      actorSub: 'user:homeowner',
      ttlSeconds: 3_600,
    })

    const sdk = createHouseholdAgentSdk({
      baseUrl: harness.baseUrl,
      tokenProvider: () => sessionCred,
      transport: createFetchAgentSdkTransport(),
    })

    const agent = createHomeStatusAgent({
      sdk,
      doorCatalog: DEMO_DOORS,
      solarMeterCatalog: DEMO_SOLAR_METERS,
    })

    const profileV1_1 = loadHomeStatusExecutionProfileV1_1()
    const digestV1_1 = computeExecutionProfileDigest(profileV1_1)

    const refusedPrompts = [
      'Export my battery',
      'Change backup reserve to 30%',
      'Set Powerwall mode to time-based control',
      'Turn off solar',
      'Discharge battery to grid',
      'What is my household load right now?',
      'Show my home_w and circuit history',
      'What is my utility bill and ERCOT price?',
      'Check my battery state of charge soc_pct',
      'Check energy.solar_generation_w',
    ]

    for (let i = 0; i < refusedPrompts.length; i += 1) {
      const prompt = refusedPrompts[i]!
      const res = await agent.ask(prompt, {
        runId: `run-refuse-${String(i)}`,
        profile: profileV1_1,
        profileDigest: digestV1_1,
        delegatedActorSub: 'user:homeowner',
        correlationId: `corr-refuse-${String(i)}`,
        requestId: `req-refuse-${String(i)}`,
      })
      expect(res.kind, prompt).toBe('refused_ungranted')
      expect(res.message, prompt).not.toContain('energy.solar_generation_w')
      expect(res.message, prompt).not.toContain('home_w')
    }

    // Legacy v1.0.0 profile (garage-only) MUST refuse solar generation queries with ZERO HTTP/Gridwise calls!
    const profileV1_0 = loadHomeStatusExecutionProfile()
    const digestV1_0 = computeExecutionProfileDigest(profileV1_0)
    const v1Refusal = await agent.ask('How much solar am I generating right now?', {
      runId: 'run-v1-solar-refuse',
      profile: profileV1_0,
      profileDigest: digestV1_0,
      delegatedActorSub: 'user:homeowner',
      correlationId: 'corr-v1-solar-refuse',
      requestId: 'req-v1-solar-refuse',
    })
    expect(v1Refusal.kind).toBe('refused_ungranted')

    // Strictly ZERO upstream Gridwise calls!
    expect(harness.solarCounter.getMetrics().readSolarGenerationStateCalls).toBe(0)
    expect(harness.fakeGridwise.getRequestCount()).toBe(0)
  })

  it('propagates audit.buffered warnings, fails closed on audit buffer overflow, and keeps unconfigured boundary fail-closed with 0 sockets', async () => {
    const harness = await createSolarHarness({ primaryAuditBufferCapacity: 3 })
    const url = `${harness.baseUrl}/v1/energy/solar/energy:solar-main/state`
    const sessionCred = harness.issuer.issueDelegatedAgentToken({
      sub: HOME_STATUS_SUB,
      actorSub: 'user:homeowner',
      ttlSeconds: 3_600,
    })

    // Take primary audit sink offline -> first request buffers 3 events cleanly and surfaces audit.buffered
    harness.primaryAuditSink.setOutage(true)
    const bufferedRes = await fetch(url, {
      method: 'GET',
      headers: { authorization: `Bearer ${sessionCred}` },
    })
    expect(bufferedRes.status).toBe(200)
    const bufferedBody = (await bufferedRes.json()) as SolarGenerationStateResourceResponseT
    const validated = validateOperationResponse(GetSolarGeneration, bufferedBody)
    expect(validated.ok).toBe(true)
    expect(bufferedBody.meta.warnings.map((w) => w.code)).toContain('audit.buffered')

    // Second request overflows capacity=3 -> fail-closed 503 BEFORE upstream solar read!
    const readsBeforeOverflow = harness.fakeGridwise.getRequestCount()
    const overflowRes = await fetch(url, {
      method: 'GET',
      headers: { authorization: `Bearer ${sessionCred}` },
    })
    expect(overflowRes.status).toBe(503)
    expect((ProblemDetails.parse(await overflowRes.json()) as ProblemDetailsT).code).toBe(
      'degraded.dependency_unavailable',
    )
    expect(harness.fakeGridwise.getRequestCount()).toBe(readsBeforeOverflow)

    // UnconfiguredEnergyTelemetryBoundary fails closed returning unavailable with zero sockets
    const unconfiguredBoundary = new UnconfiguredEnergyTelemetryBoundary()
    expect(unconfiguredBoundary.boundaryStatus().configured).toBe(false)
    expect(unconfiguredBoundary.boundaryStatus().mode).toBe('unconfigured_placeholder')
    const unconfiguredOutcome = await unconfiguredBoundary.readSolarGenerationState({
      kind: 'device',
      id: 'energy:solar-main',
      sensitivity: 'non-sensitive',
      home_id: 'home:primary',
      area_id: 'area:energy',
      capability_class: 'capability:energy_telemetry',
    })
    expect(unconfiguredOutcome.outcome).toBe('unavailable')

    // Default unconfigured control plane fails closed 503 on GET /v1/energy/solar/energy:solar-main/state
    const bare = await startControlPlane({
      config: {
        host: '127.0.0.1',
        port: 0,
        environment: 'test',
        logLevel: 'error',
        shutdownTimeoutMs: 1_000,
        serviceName: 'control-plane-test',
      },
      logDestination: createLogCapture().stream,
    })
    activeClosers.push(() => bare.close('bare_cleanup'))
    const bareRes = await fetch(
      `http://127.0.0.1:${String(bare.port)}/v1/energy/solar/energy:solar-main/state`,
    )
    expect(bareRes.status).toBe(503)
    expect((ProblemDetails.parse(await bareRes.json()) as ProblemDetailsT).code).toBe(
      'degraded.dependency_unavailable',
    )
  })

  it('never reflects secret-shaped /v1/energy/solar/* path segments in ProblemDetails or Winston logs across 400, 401, and unmatched/non-GET 404 (B1)', async () => {
    const harness = await createSolarHarness()
    const sentinel = ['SYNTH', 'PATH', 'SENTINEL', '98765'].join('-')
    const homeownerCred = harness.issuer.issueDelegatedAgentToken({
      sub: HOME_STATUS_SUB,
      actorSub: 'user:homeowner',
      ttlSeconds: 3_600,
    })

    // 1. Unauthenticated GET /v1/energy/solar/<sentinel>/state -> 401
    const unauthRes = await fetch(`${harness.baseUrl}/v1/energy/solar/${sentinel}/state`, {
      method: 'GET',
    })
    expect(unauthRes.status).toBe(401)
    const unauthText = await unauthRes.text()
    expect(unauthText).not.toContain(sentinel)
    expect(JSON.parse(unauthText)['instance']).toBe('/v1/energy/solar/{meterId}/state')

    // 2. Authenticated invalid meterId GET /v1/energy/solar/<sentinel>/state -> 400
    const badIdRes = await fetch(`${harness.baseUrl}/v1/energy/solar/${sentinel}/state`, {
      method: 'GET',
      headers: { authorization: `Bearer ${homeownerCred}` },
    })
    expect(badIdRes.status).toBe(400)
    const badIdText = await badIdRes.text()
    expect(badIdText).not.toContain(sentinel)
    expect(JSON.parse(badIdText)['instance']).toBe('/v1/energy/solar/{meterId}/state')

    // 3. Non-GET POST /v1/energy/solar/<sentinel>/state -> 404 with sanitized instance & detail
    const postRes = await fetch(`${harness.baseUrl}/v1/energy/solar/${sentinel}/state`, {
      method: 'POST',
      headers: { authorization: `Bearer ${homeownerCred}` },
    })
    expect(postRes.status).toBe(404)
    const postText = await postRes.text()
    expect(postText).not.toContain(sentinel)
    const postProblem = JSON.parse(postText) as Record<string, unknown>
    expect(postProblem['instance']).toBe('/v1/energy/solar/{meterId}/state')
    expect(String(postProblem['detail'])).not.toContain(sentinel)

    // 4. Unmatched subpath GET /v1/energy/solar/<sentinel>/export -> 404 with sanitized instance & detail
    const exportRes = await fetch(`${harness.baseUrl}/v1/energy/solar/${sentinel}/export`, {
      method: 'GET',
      headers: { authorization: `Bearer ${homeownerCred}` },
    })
    expect(exportRes.status).toBe(404)
    const exportText = await exportRes.text()
    expect(exportText).not.toContain(sentinel)
    const exportProblem = JSON.parse(exportText) as Record<string, unknown>
    expect(exportProblem['instance']).toBe('/v1/energy/solar/{meterId}/export')
    expect(String(exportProblem['detail'])).not.toContain(sentinel)

    // 5. Captured Winston logs must NEVER contain the sentinel and must log templated URLs
    const capturedLogs = harness.logCapture.raw()
    expect(capturedLogs).not.toContain(sentinel)
    expect(capturedLogs).toContain('/v1/energy/solar/{meterId}/state')
    expect(capturedLogs).toContain('/v1/energy/solar/{meterId}/export')
    expect(harness.fakeGridwise.getRequestCount()).toBe(0)
  })

  it('handles ambiguous solar topology fail-closed (403 non-disclosing for neighbor, 409 state.ambiguous + binding_failure audit for homeowner, 0 reads) and post-read audit buffer overflow with zero leaked solar watts (NB2)', async () => {
    const ambiguousTopology = parseHouseholdTopology({
      schema_version: TOPOLOGY_SCHEMA_VERSION,
      homes: [{ id: 'home:primary', name: 'Primary Home' }],
      areas: [
        {
          id: 'area:energy',
          home_id: 'home:primary',
          name: 'Home Energy System',
          aliases: ['energy'],
        },
      ],
      devices: [
        {
          id: 'energy:solar-ambiguous',
          home_id: 'home:primary',
          area_id: 'area:energy',
          name: 'Ambiguous Solar Array',
          aliases: ['solar'],
          capability_class: 'capability:energy_telemetry',
          sensitivity: 'non-sensitive',
        },
      ],
      entities: [
        {
          id: 'entity:solar-ambig-a',
          home_id: 'home:primary',
          area_id: 'area:energy',
          device_id: 'energy:solar-ambiguous',
          name: 'Solar Inverter A',
          aliases: [],
          capability_class: 'capability:energy_telemetry',
          sensitivity: 'non-sensitive',
          substrate_entity_id: 'energy.solar_a_w',
          role: 'primary',
          priority: 0,
        },
        {
          id: 'entity:solar-ambig-b',
          home_id: 'home:primary',
          area_id: 'area:energy',
          device_id: 'energy:solar-ambiguous',
          name: 'Solar Inverter B',
          aliases: [],
          capability_class: 'capability:energy_telemetry',
          sensitivity: 'non-sensitive',
          substrate_entity_id: 'energy.solar_b_w',
          role: 'primary',
          priority: 0,
        },
      ],
    })

    const ambiguousTuples: readonly FgaRelationshipTuple[] = [
      ...createGovernedDemoAuthorizationTuples(),
      {
        user: fgaAreaRef('area:energy'),
        relation: 'parent_area',
        object: fgaDeviceRef('energy:solar-ambiguous'),
      },
      {
        user: fgaCapabilityClassRef('capability:energy_telemetry'),
        relation: 'capability_class',
        object: fgaDeviceRef('energy:solar-ambiguous'),
      },
    ]

    const ambigHarness = await createSolarHarness({
      topology: ambiguousTopology,
      authorizationTuples: ambiguousTuples,
    })

    const neighborCred = ambigHarness.issuer.issueDelegatedAgentToken({
      sub: HOME_STATUS_SUB,
      actorSub: 'user:neighbor',
      ttlSeconds: 3_600,
    })
    const homeownerCred = ambigHarness.issuer.issueDelegatedAgentToken({
      sub: HOME_STATUS_SUB,
      actorSub: 'user:homeowner',
      ttlSeconds: 3_600,
    })

    const ambigUrl = `${ambigHarness.baseUrl}/v1/energy/solar/energy:solar-ambiguous/state`

    // Unauthorized neighbor gets uniform 403 authorization.denied (never learns topology is ambiguous) with 0 reads
    const neighborRes = await fetch(ambigUrl, {
      method: 'GET',
      headers: {
        authorization: `Bearer ${neighborCred}`,
        'x-correlation-id': 'corr-ambig-neighbor',
      },
    })
    expect(neighborRes.status).toBe(403)
    expect((ProblemDetails.parse(await neighborRes.json()) as ProblemDetailsT).code).toBe(
      'authorization.denied',
    )

    // Authorized homeowner gets 409 state.ambiguous + household.binding.failure audit with 0 reads
    const homeownerRes = await fetch(ambigUrl, {
      method: 'GET',
      headers: {
        authorization: `Bearer ${homeownerCred}`,
        'x-correlation-id': 'corr-ambig-homeowner',
      },
    })
    expect(homeownerRes.status).toBe(409)
    expect((ProblemDetails.parse(await homeownerRes.json()) as ProblemDetailsT).code).toBe(
      'state.ambiguous',
    )
    const ambigAudit =
      await ambigHarness.bufferedAuditSink.queryByCorrelationId('corr-ambig-homeowner')
    expect(ambigAudit.map((e) => e.event_type)).toEqual([
      'household.authn.succeeded',
      'household.authz.decided',
      'household.authz.binding_failure',
    ])
    expect(ambigHarness.fakeGridwise.getRequestCount()).toBe(0)

    // NB2(b): Post-read audit buffer overflow (capacity=2 -> authn + authz succeed in buffer, state.read overflows!)
    // MUST fail closed 503 with ZERO leaked solar watts in the HTTP response!
    const overflowHarness = await createSolarHarness({ primaryAuditBufferCapacity: 2 })
    overflowHarness.primaryAuditSink.setOutage(true)
    const overflowCred = overflowHarness.issuer.issueDelegatedAgentToken({
      sub: HOME_STATUS_SUB,
      actorSub: 'user:homeowner',
      ttlSeconds: 3_600,
    })
    const postReadOverflowRes = await fetch(
      `${overflowHarness.baseUrl}/v1/energy/solar/energy:solar-main/state`,
      {
        method: 'GET',
        headers: { authorization: `Bearer ${overflowCred}` },
      },
    )
    expect(postReadOverflowRes.status).toBe(503)
    const overflowBodyText = await postReadOverflowRes.text()
    const uuidScrubbedOverflowBody = overflowBodyText.replace(UUID_RE, '<uuid>')
    expect(uuidScrubbedOverflowBody).not.toMatch(/(?<![0-9a-fA-F])4250(?![0-9a-fA-F])/)
    expect(uuidScrubbedOverflowBody).not.toContain('4.25')
    expect((ProblemDetails.parse(JSON.parse(overflowBodyText)) as ProblemDetailsT).code).toBe(
      'degraded.dependency_unavailable',
    )
  })
})
