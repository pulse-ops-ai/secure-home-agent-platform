/**
 * End-to-end real-HTTP (`fetch`) verification suite for the governed read-only
 * `GET /v1/garage/doors/{doorId}/state` product endpoint (GitHub Issue #35).
 *
 * Composes `#28` (`@secure-home/api-contracts`), `#29`/`#31` (read-only HA
 * client + `FakeHomeAssistantServer` + `GarageDoorStateService`), `#30`
 * (canonical `HouseholdTopology`), `#32` (`VerifiedIdentityBoundary` +
 * synthetic issuer), `#33` (`OpenFgaReferenceAuthorizationAdapter`), and `#34`
 * (`BufferedHouseholdAuditSink` + `HouseholdAuditTrace`) on a real loopback
 * NestJS/Fastify server (`127.0.0.1:0`).
 */
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { Writable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import {
  GetGarageDoorState,
  HOUSEHOLD_OPERATION_CATALOG,
  projectOpenApiDocument,
  validateOperationResponse,
  validateProjectedOpenApiDocument,
} from '@secure-home/api-contracts'
import {
  AUTHORIZATION_DECISION_ID,
  AUTHORIZATION_DECISION_VERSION,
  ProblemDetails,
  type AuthorizationDecisionT,
  type GarageDoorStateResourceResponseT,
  type ProblemDetailsT,
} from '@secure-home/contracts'
import { type HouseholdAuditEventT } from '@secure-home/events'
import { afterEach, describe, expect, it } from 'vitest'

import {
  BufferedHouseholdAuditSink,
  HOUSEHOLD_AUDIT_TOKENS,
  InMemoryAuditBuffer,
  InMemoryAuditPort,
  InMemoryHouseholdAuditSink,
  type HouseholdAuditSink,
} from '../audit/index.js'
import {
  buildAuthorizationAuditEntry,
  FailClosedHouseholdAuthorizationPort,
  finalizeAuthorizationDecision,
  HOUSEHOLD_AUTHORIZATION_MODEL_VERSION,
  HOUSEHOLD_GARAGE_FIXTURE_TUPLES,
  OpenFgaReferenceAuthorizationAdapter,
  type AuthorizationAuditRecorder,
  type HouseholdAuthorizationPort,
} from '../authorization/index.js'
import { startControlPlane } from '../bootstrap.js'
import { FakeHomeAssistantServer } from '../home-assistant/fake-server.js'
import {
  HA_READONLY_ADAPTER_DEPENDENCY,
  HomeAssistantCredentialBox,
  READ_ONLY_HA_COMMAND_TYPES,
  ReadOnlyHomeAssistantClient,
  type HaConnectionState,
  type HaEntityState,
  type HaStateChangeNotification,
} from '../home-assistant/index.js'
import { createSyntheticTokenIssuer, type SyntheticTokenIssuer } from '../identity/test-issuer.js'
import {
  parseHouseholdTopology,
  PUBLIC_RESOURCE_NOT_FOUND_DETAIL,
  TOPOLOGY_SCHEMA_VERSION,
  type HouseholdTopology,
} from '../topology/index.js'
import {
  type GovernedAuthorizationOption,
  type RunningGovernedControlPlane,
  startGovernedControlPlane,
} from './garage-api.module.js'
import { GARAGE_DOOR_API_RUNTIME_ERROR_CODES } from './garage-door-api.service.js'
import {
  createGovernedDemoAuthorizationTuples,
  createGovernedDemoTopology,
  formatGarageHttpDemoReport,
  runGarageHttpOfflineDemo,
} from './garage-http-demo.js'
import { CountingGarageDoorSubstrateReader } from './tokens.js'

const READ_ONLY_COMMANDS: ReadonlySet<string> = new Set(READ_ONLY_HA_COMMAND_TYPES)

const RAW_SUBSTRATE_SENTINELS: readonly string[] = [
  'cover.main_garage_door',
  'binary_sensor.main_garage_door_contact',
  'cover.left_garage_door',
  'binary_sensor.left_garage_door_contact',
  'cover.right_garage_door',
  'binary_sensor.right_garage_door_contact',
  'cover.ambiguous_garage_a',
  'cover.ambiguous_garage_b',
  'lock.front_door',
  'camera.front_porch',
]

function createLogCapture(): {
  readonly stream: Writable
  raw(): string
  records(): Array<Record<string, unknown>>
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
    records: () =>
      buffer
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>),
  }
}

function makeHaState(
  entityId: string,
  state: string,
  timestampIso: string,
  attributes: Readonly<Record<string, unknown>> = {},
): HaEntityState {
  return {
    entity_id: entityId,
    state,
    attributes,
    last_changed: timestampIso,
    last_updated: timestampIso,
  }
}

function waitForConnectionState(
  client: ReadOnlyHomeAssistantClient,
  target: HaConnectionState,
  timeoutMs = 3_000,
): Promise<void> {
  if (client.getHealth().state === target) {
    return Promise.resolve()
  }
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      unsubscribe()
      reject(new Error(`Timed out waiting for HA connection state "${target}"`))
    }, timeoutMs)
    const unsubscribe = client.onConnectionStateChanged((next) => {
      if (next === target) {
        clearTimeout(timer)
        unsubscribe()
        resolve()
      }
    })
  })
}

function waitForStateNotification(
  client: ReadOnlyHomeAssistantClient,
  predicate: (event: HaStateChangeNotification) => boolean,
  timeoutMs = 3_000,
): Promise<HaStateChangeNotification> {
  return new Promise<HaStateChangeNotification>((resolve, reject) => {
    const timer = setTimeout(() => {
      unsubscribe()
      reject(new Error('Timed out waiting for HA state_changed notification'))
    }, timeoutMs)
    const unsubscribe = client.onStateChanged((event) => {
      if (predicate(event)) {
        clearTimeout(timer)
        unsubscribe()
        resolve(event)
      }
    })
  })
}

async function pushAndWait(
  server: FakeHomeAssistantServer,
  client: ReadOnlyHomeAssistantClient,
  entityId: string,
  nextState: HaEntityState | null,
  timeFiredIso: string,
): Promise<void> {
  const waiter = waitForStateNotification(
    client,
    (event) =>
      event.entityId === entityId &&
      (nextState === null
        ? event.current === undefined
        : event.current?.state.state === nextState.state &&
          event.current.observedAt === nextState.last_updated),
  )
  server.pushStateChange(entityId, nextState, timeFiredIso)
  await waiter
}

function assertCausalAuditChain(
  events: readonly HouseholdAuditEventT[],
  expectedCorrelationId: string,
  expectedTypes: readonly string[],
): void {
  expect(events.map((e) => e.event_type)).toEqual(expectedTypes)
  for (let i = 0; i < events.length; i += 1) {
    const current = events[i]
    expect(current).toBeDefined()
    expect(current?.correlation_id).toBe(expectedCorrelationId)
    if (i > 0) {
      const previous = events[i - 1]
      expect(current?.causation_id).toBe(previous?.event_id)
    }
  }
}

function assertNoSubstrateOrSecretLeak(text: string, secrets: readonly string[] = []): void {
  for (const sentinel of RAW_SUBSTRATE_SENTINELS) {
    expect(text, `must not leak substrate entity ID "${sentinel}"`).not.toContain(sentinel)
  }
  for (const secret of secrets) {
    expect(text, 'must not echo secret or bearer token material').not.toContain(secret)
  }
}

interface GovernedHttpHarness {
  readonly haServer: FakeHomeAssistantServer
  readonly haClient: ReadOnlyHomeAssistantClient
  readonly reader: CountingGarageDoorSubstrateReader
  readonly issuer: SyntheticTokenIssuer
  readonly controlPlane: RunningGovernedControlPlane
  readonly haAuthToken: string
  readonly tokens: {
    readonly homeowner: string
    readonly neighbor: string
    readonly guestActive: string
    readonly guestExpired: string
    readonly leftDoorDirect: string
    readonly expiredHomeowner: string
    readonly delegatedAgentForHomeowner: string
    readonly delegatedAgentForNeighbor: string
    readonly delegatedAgentForExpiredGuest: string
    readonly autonomousAgent: string
    readonly rogueAgent: string
    readonly expiredDelegateAgent: string
  }
  readonly allSecrets: readonly string[]
  setNow(iso: string): void
  now(): Date
  getActiveSubscriptionId(): number | undefined
  close(): Promise<void>
}

const activeHarnesses: Array<{ close(): Promise<void> }> = []

afterEach(async () => {
  while (activeHarnesses.length > 0) {
    const next = activeHarnesses.pop()
    await next?.close()
  }
})

async function createGovernedHarness(
  options: {
    readonly initialNowIso?: string
    readonly initialStates?: readonly HaEntityState[]
    readonly topology?: HouseholdTopology
    readonly authorization?: GovernedAuthorizationOption
    readonly bufferCapacity?: number
    readonly auditSink?: HouseholdAuditSink
    readonly logDestination?: Writable
  } = {},
): Promise<GovernedHttpHarness> {
  const haAuthToken = `test-ha-${randomBytes(16).toString('hex')}`
  let currentTimeMs = Date.parse(options.initialNowIso ?? '2026-08-06T12:00:10.000Z')
  const now = (): Date => new Date(currentTimeMs)
  const setNow = (iso: string): void => {
    currentTimeMs = Date.parse(iso)
  }

  let activeSubId: number | undefined
  const initialTs = '2026-08-06T12:00:00.000Z'
  const haServer = new FakeHomeAssistantServer({
    acceptedTokens: [haAuthToken],
    haVersion: '2026.8.0-e2e-test',
    initialStates: options.initialStates ?? [
      makeHaState('cover.main_garage_door', 'closed', initialTs, {
        device_class: 'garage',
        current_position: 0,
      }),
      makeHaState('binary_sensor.main_garage_door_contact', 'off', initialTs, {
        device_class: 'garage_door',
      }),
      makeHaState('cover.left_garage_door', 'closed', initialTs, {
        device_class: 'garage',
        current_position: 0,
      }),
      makeHaState('binary_sensor.left_garage_door_contact', 'off', initialTs, {
        device_class: 'garage_door',
      }),
      makeHaState('cover.right_garage_door', 'open', initialTs, {
        device_class: 'garage',
        current_position: 100,
      }),
      makeHaState('binary_sensor.right_garage_door_contact', 'on', initialTs, {
        device_class: 'garage_door',
      }),
      makeHaState('cover.ambiguous_garage_a', 'closed', initialTs, {
        device_class: 'garage',
        current_position: 0,
      }),
      makeHaState('cover.ambiguous_garage_b', 'closed', initialTs, {
        device_class: 'garage',
        current_position: 0,
      }),
    ],
    onGetStates: ({ subscriptionId, reply }) => {
      activeSubId = subscriptionId
      reply()
    },
  })

  const { url: haUrl } = await haServer.start()
  const haClient = new ReadOnlyHomeAssistantClient({
    config: {
      url: haUrl,
      credential: new HomeAssistantCredentialBox(haAuthToken),
      maxAgeSeconds: 60,
      maxFutureSkewSeconds: 5,
      autoReconnect: true,
      reconnectBaseDelayMs: 25,
      reconnectMaxDelayMs: 50,
      heartbeatIntervalMs: 30_000,
      heartbeatTimeoutMs: 5_000,
    },
    now,
  })
  await haClient.connect()

  const reader = new CountingGarageDoorSubstrateReader(haClient)
  const issuer = createSyntheticTokenIssuer({
    algorithm: 'EdDSA',
    now,
    defaultTtlSeconds: 28_800,
  })

  const tokens = Object.freeze({
    homeowner: issuer.issueUserToken({ sub: 'user:homeowner', ttlSeconds: 28_800 }),
    neighbor: issuer.issueUserToken({ sub: 'user:neighbor', ttlSeconds: 28_800 }),
    guestActive: issuer.issueUserToken({ sub: 'user:guest-active', ttlSeconds: 28_800 }),
    guestExpired: issuer.issueUserToken({ sub: 'user:guest-expired', ttlSeconds: 28_800 }),
    leftDoorDirect: issuer.issueUserToken({ sub: 'user:left-door-direct', ttlSeconds: 28_800 }),
    expiredHomeowner: issuer.issueUserToken({ sub: 'user:homeowner', ttlSeconds: -120 }),
    delegatedAgentForHomeowner: issuer.issueDelegatedAgentToken({
      sub: 'agent:home-status',
      actorSub: 'user:homeowner',
      ttlSeconds: 28_800,
    }),
    delegatedAgentForNeighbor: issuer.issueDelegatedAgentToken({
      sub: 'agent:home-status',
      actorSub: 'user:neighbor',
      ttlSeconds: 28_800,
    }),
    delegatedAgentForExpiredGuest: issuer.issueDelegatedAgentToken({
      sub: 'agent:home-status',
      actorSub: 'user:guest-expired',
      ttlSeconds: 28_800,
    }),
    autonomousAgent: issuer.issueAutonomousAgentToken({
      sub: 'agent:home-status',
      ttlSeconds: 28_800,
    }),
    rogueAgent: issuer.issueDelegatedAgentToken({
      sub: 'agent:rogue',
      actorSub: 'user:homeowner',
      ttlSeconds: 28_800,
    }),
    expiredDelegateAgent: issuer.issueDelegatedAgentToken({
      sub: 'agent:expired-delegate',
      actorSub: 'user:homeowner',
      ttlSeconds: 28_800,
    }),
  })

  const controlPlane = await startGovernedControlPlane({
    silentLogs: options.logDestination === undefined,
    ...(options.logDestination !== undefined ? { logDestination: options.logDestination } : {}),
    identity: {
      verifier: issuer.verifierConfig,
      normalization: issuer.defaultNormalizationPolicy,
    },
    topology: options.topology ?? createGovernedDemoTopology(),
    reader,
    authorization: options.authorization ?? {
      kind: 'openfga_reference',
      tuples: createGovernedDemoAuthorizationTuples(),
    },
    audit: {
      ...(options.bufferCapacity !== undefined ? { bufferCapacity: options.bufferCapacity } : {}),
      ...(options.auditSink !== undefined ? { sink: options.auditSink } : {}),
    },
    clock: now,
  })

  const harness: GovernedHttpHarness = {
    haServer,
    haClient,
    reader,
    issuer,
    controlPlane,
    haAuthToken,
    tokens,
    allSecrets: Object.freeze([haAuthToken, ...Object.values(tokens)]),
    setNow,
    now,
    getActiveSubscriptionId: () => activeSubId,
    close: async () => {
      await controlPlane.close('test_cleanup')
      await haClient.close()
      await haServer.stop()
    },
  }
  activeHarnesses.push(harness)
  return harness
}

describe('Governed GET /v1/garage/doors/{doorId}/state API (Issue #35)', () => {
  it('aligns OpenAPI 3.1.0 projection with the live Fastify route and exposes zero extra or actuation endpoints', async () => {
    const projected = projectOpenApiDocument(HOUSEHOLD_OPERATION_CATALOG, {
      title: 'Household Control Plane API',
      version: '1.0.0',
    })
    expect(validateProjectedOpenApiDocument(projected, HOUSEHOLD_OPERATION_CATALOG)).toEqual([])

    const pathKeys = Object.keys(projected.paths)
    expect(pathKeys).toEqual([
      '/v1/energy/solar/{meterId}/state',
      '/v1/garage/doors/{doorId}/state',
    ])

    const pathItem = projected.paths['/v1/garage/doors/{doorId}/state']
    expect(pathItem).toBeDefined()
    expect(Object.keys(pathItem ?? {})).toEqual(['get'])

    const getOp = pathItem?.['get']
    expect(getOp?.operationId).toBe('garage.getDoorState')
    expect(getOp?.parameters).toHaveLength(1)
    expect(getOp?.parameters?.[0]).toMatchObject({
      name: 'doorId',
      in: 'path',
      required: true,
    })
    expect((getOp?.parameters ?? []).filter((p) => p.in === 'query')).toEqual([])
    expect(getOp?.requestBody).toBeUndefined()
    expect(getOp?.responses['200']?.content['application/json'].schema).toEqual({
      $ref: '#/components/schemas/GarageDoorStateResourceResponse',
    })
    expect(getOp?.responses['default']?.content['application/problem+json'].schema).toEqual({
      $ref: '#/components/schemas/ProblemDetails',
    })
    expect('application/json' in (getOp?.responses['default']?.content ?? {})).toBe(false)
    expect(GetGarageDoorState.errorResponses).toEqual(GARAGE_DOOR_API_RUNTIME_ERROR_CODES)
    expect(GetGarageDoorState.errorResponses).toContain('authorization.binding_failure')
    expect(GetGarageDoorState.errorResponses).toContain('state.ambiguous')
    expect(getOp?.['x-capability']).toBe('household.garage.read')
    expect(getOp?.['x-side-effect']).toBe('read-only')
    expect(getOp?.['x-mcp']).toMatchObject({ eligible: false })
    expect(GetGarageDoorState.mcp.eligible).toBe(false)

    // Verify live Fastify route rejects non-GET methods (including implicit HEAD) and any convenience/actuation paths with ZERO reads.
    const h = await createGovernedHarness()
    const disallowedCalls: ReadonlyArray<{ readonly method: string; readonly path: string }> = [
      { method: 'HEAD', path: '/v1/garage/doors/door:garage-main/state' },
      { method: 'POST', path: '/v1/garage/doors/door:garage-main/state' },
      { method: 'PUT', path: '/v1/garage/doors/door:garage-main/state' },
      { method: 'DELETE', path: '/v1/garage/doors/door:garage-main/state' },
      { method: 'GET', path: '/v1/garage/doors' },
      { method: 'POST', path: '/v1/garage/doors/door:garage-main/close' },
      { method: 'POST', path: '/v1/garage/doors/door:garage-main/open' },
    ]
    for (const call of disallowedCalls) {
      h.reader.reset()
      const res = await fetch(`${h.controlPlane.url}${call.path}`, {
        method: call.method,
        headers: { authorization: `Bearer ${h.tokens.homeowner}` },
      })
      expect(res.status, `${call.method} ${call.path}`).toBe(404)
      expect(h.reader.getMetrics().totalStateReadCalls).toBe(0)
    }
  })

  it('keeps default ControlPlaneModule bootstrap strictly fail-closed without sockets or secrets', async () => {
    const running = await startControlPlane({
      env: {
        CONTROL_PLANE_HOST: '127.0.0.1',
        CONTROL_PLANE_PORT: '0',
        CONTROL_PLANE_ENV: 'test',
      },
      silentLogs: true,
    })
    activeHarnesses.push({ close: () => running.close('default_bootstrap_test') })

    const corrId = 'corr-default-bootstrap-1'
    const res = await fetch(`${running.url}/v1/garage/doors/door:garage-main/state`, {
      headers: { 'x-correlation-id': corrId },
    })
    expect(res.status).toBe(503)
    expect(res.headers.get('content-type')).toContain('application/problem+json')
    expect(res.headers.get('x-correlation-id')).toBe(corrId)

    const body = (await res.json()) as ProblemDetailsT
    expect(ProblemDetails.safeParse(body).success).toBe(true)
    expect(body.code).toBe('degraded.dependency_unavailable')
    expect(body.deciding_control).toBe('authentication')
    expect(body.unavailable_dependency).toBe('identity-boundary')
    expect(body.correlation_id).toBe(corrId)

    const auditSink = running.app.get<HouseholdAuditSink>(HOUSEHOLD_AUDIT_TOKENS.sink)
    const trace = await auditSink.queryByCorrelationId(corrId)
    assertCausalAuditChain(trace, corrId, ['household.authn.failed'])
    expect(trace[0]?.reason_code).toBe('dependency_unavailable')
  })

  it('serves all normalized physical states, stale freshness, missing/offline/conflicting sensors, unknown/unavailable, disconnect recovery, and two independent doors over real HTTP', async () => {
    const h = await createGovernedHarness()
    const baseUrl = h.controlPlane.url

    // 1a. Authorized fresh closed — human homeowner
    {
      h.reader.reset()
      const corrId = 'corr-e2e-closed-human'
      const res = await fetch(`${baseUrl}/v1/garage/doors/door:garage-main/state`, {
        headers: {
          authorization: `Bearer ${h.tokens.homeowner}`,
          'x-correlation-id': corrId,
        },
      })
      const text = await res.text()
      assertNoSubstrateOrSecretLeak(text, h.allSecrets)
      expect(res.status).toBe(200)
      expect(res.headers.get('x-correlation-id')).toBe(corrId)

      const body = JSON.parse(text) as GarageDoorStateResourceResponseT
      expect(validateOperationResponse(GetGarageDoorState, body).ok).toBe(true)
      expect(body.kind).toBe('resource')
      expect(body.meta.operation_id).toBe('garage.getDoorState')
      expect(body.meta.correlation_id).toBe(corrId)
      expect(body.meta.schema_version).toBe('2.0.0')
      expect(body.meta.warnings).toEqual([])
      expect(body.data.outcome).toBe('known')
      if (body.data.outcome === 'known') {
        expect(body.data.resource.id).toBe('door:garage-main')
        expect(body.data.value.position).toBe('closed')
        expect(body.data.freshness.status).toBe('fresh')
      }

      // Strictly scoped canonical entities read ONLY for door:garage-main
      const metrics = h.reader.getMetrics()
      expect(metrics.totalStateReadCalls).toBeGreaterThan(0)
      expect(new Set(metrics.readSubstrateEntityIds)).toEqual(
        new Set(['cover.main_garage_door', 'binary_sensor.main_garage_door_contact']),
      )

      // Complete 3-event causal audit trace joined to HTTP response causation_id
      const events = await h.controlPlane.auditSink.queryByCorrelationId(corrId)
      assertNoSubstrateOrSecretLeak(JSON.stringify(events), h.allSecrets)
      assertCausalAuditChain(events, corrId, [
        'household.authn.succeeded',
        'household.authz.decided',
        'household.state.read',
      ])
      expect(events[2]?.event_id).toBe(body.meta.causation_id)
      if (
        events[2]?.event_type === 'household.state.read' &&
        events[1]?.event_type === 'household.authz.decided'
      ) {
        expect(events[2].decision_id).toBe(events[1].decision_id)
        expect(events[2].resource.id).toBe('door:garage-main')
        expect(events[2].state_outcome).toBe('known')
        expect(events[2].freshness_status).toBe('fresh')
      }
    }

    // 1b. Authorized fresh closed — delegated agent:home-status acting for user:homeowner
    {
      const corrId = 'corr-e2e-closed-agent'
      const res = await fetch(`${baseUrl}/v1/garage/doors/door:garage-main/state`, {
        headers: {
          authorization: `Bearer ${h.tokens.delegatedAgentForHomeowner}`,
          'x-correlation-id': corrId,
        },
      })
      expect(res.status).toBe(200)
      const body = (await res.json()) as GarageDoorStateResourceResponseT
      expect(validateOperationResponse(GetGarageDoorState, body).ok).toBe(true)
      expect(body.data.outcome).toBe('known')

      const events = await h.controlPlane.auditSink.queryByCorrelationId(corrId)
      assertCausalAuditChain(events, corrId, [
        'household.authn.succeeded',
        'household.authz.decided',
        'household.state.read',
      ])
      for (const evt of events) {
        expect(evt.principal).toEqual({
          sub: 'agent:home-status',
          principal_type: 'agent',
          acting: { kind: 'delegated', sub: 'user:homeowner' },
        })
      }
    }

    // 2. Stale observation (advance clock past 60s budget)
    {
      h.setNow('2026-08-06T12:01:30.000Z')
      const corrId = 'corr-e2e-stale'
      const res = await fetch(`${baseUrl}/v1/garage/doors/door:garage-main/state`, {
        headers: {
          authorization: `Bearer ${h.tokens.homeowner}`,
          'x-correlation-id': corrId,
        },
      })
      expect(res.status).toBe(200)
      const body = (await res.json()) as GarageDoorStateResourceResponseT
      expect(validateOperationResponse(GetGarageDoorState, body).ok).toBe(true)
      expect(body.data.outcome).toBe('known')
      if (body.data.outcome === 'known') {
        expect(body.data.value.position).toBe('closed')
        expect(body.data.freshness.status).toBe('stale')
      }
      expect(body.meta.warnings.map((w) => w.code)).toContain('freshness.stale')
    }

    // 3. open, opening, closing, stopped_or_partial
    const transitions = [
      {
        label: 'open',
        haState: 'open',
        contactState: 'on',
        attrs: { device_class: 'garage', current_position: 100 },
        ts: '2026-08-06T12:02:00.000Z',
        nowTs: '2026-08-06T12:02:05.000Z',
      },
      {
        label: 'opening',
        haState: 'opening',
        contactState: 'on',
        attrs: { device_class: 'garage' },
        ts: '2026-08-06T12:02:15.000Z',
        nowTs: '2026-08-06T12:02:20.000Z',
      },
      {
        label: 'closing',
        haState: 'closing',
        contactState: 'on',
        attrs: { device_class: 'garage' },
        ts: '2026-08-06T12:02:30.000Z',
        nowTs: '2026-08-06T12:02:35.000Z',
      },
      {
        label: 'stopped_or_partial',
        haState: 'open',
        contactState: 'on',
        attrs: { device_class: 'garage', current_position: 45 },
        ts: '2026-08-06T12:02:45.000Z',
        nowTs: '2026-08-06T12:02:50.000Z',
      },
    ] as const

    for (const tr of transitions) {
      h.setNow(tr.nowTs)
      await pushAndWait(
        h.haServer,
        h.haClient,
        'cover.main_garage_door',
        makeHaState('cover.main_garage_door', tr.haState, tr.ts, tr.attrs),
        tr.ts,
      )
      await pushAndWait(
        h.haServer,
        h.haClient,
        'binary_sensor.main_garage_door_contact',
        makeHaState('binary_sensor.main_garage_door_contact', tr.contactState, tr.ts, {
          device_class: 'garage_door',
        }),
        tr.ts,
      )

      const res = await fetch(`${baseUrl}/v1/garage/doors/door:garage-main/state`, {
        headers: { authorization: `Bearer ${h.tokens.homeowner}` },
      })
      expect(res.status).toBe(200)
      const body = (await res.json()) as GarageDoorStateResourceResponseT
      expect(validateOperationResponse(GetGarageDoorState, body).ok).toBe(true)
      expect(body.data.outcome).toBe('known')
      if (body.data.outcome === 'known') {
        expect(body.data.value.position).toBe(tr.label)
        expect(body.data.freshness.status).toBe('fresh')
      }
    }

    // 4. Missing companion sensor (unknown/sensor_indeterminate) & Offline companion sensor (unavailable/device_offline)
    {
      const ts = '2026-08-06T12:03:00.000Z'
      h.setNow('2026-08-06T12:03:05.000Z')
      await pushAndWait(
        h.haServer,
        h.haClient,
        'cover.main_garage_door',
        makeHaState('cover.main_garage_door', 'closed', ts, {
          device_class: 'garage',
          current_position: 0,
        }),
        ts,
      )
      await pushAndWait(h.haServer, h.haClient, 'binary_sensor.main_garage_door_contact', null, ts)

      const missingRes = await fetch(`${baseUrl}/v1/garage/doors/door:garage-main/state`, {
        headers: { authorization: `Bearer ${h.tokens.homeowner}` },
      })
      expect(missingRes.status).toBe(200)
      const missingBody = (await missingRes.json()) as GarageDoorStateResourceResponseT
      expect(validateOperationResponse(GetGarageDoorState, missingBody).ok).toBe(true)
      expect(missingBody.data.outcome).toBe('unknown')
      if (missingBody.data.outcome === 'unknown') {
        expect(missingBody.data.reason_code).toBe('sensor_indeterminate')
      }
      expect(missingBody.meta.warnings.map((w) => w.code)).toContain('state.unknown')

      const ts2 = '2026-08-06T12:03:10.000Z'
      h.setNow('2026-08-06T12:03:15.000Z')
      await pushAndWait(
        h.haServer,
        h.haClient,
        'binary_sensor.main_garage_door_contact',
        makeHaState('binary_sensor.main_garage_door_contact', 'unavailable', ts2, {
          device_class: 'garage_door',
        }),
        ts2,
      )
      const offlineRes = await fetch(`${baseUrl}/v1/garage/doors/door:garage-main/state`, {
        headers: { authorization: `Bearer ${h.tokens.homeowner}` },
      })
      expect(offlineRes.status).toBe(200)
      const offlineBody = (await offlineRes.json()) as GarageDoorStateResourceResponseT
      expect(validateOperationResponse(GetGarageDoorState, offlineBody).ok).toBe(true)
      expect(offlineBody.data.outcome).toBe('unavailable')
      if (offlineBody.data.outcome === 'unavailable') {
        expect(offlineBody.data.reason_code).toBe('device_offline')
        expect(offlineBody.data.unavailable_dependency).toBe(HA_READONLY_ADAPTER_DEPENDENCY)
      }
      expect(offlineBody.meta.warnings.map((w) => w.code)).toContain('state.unavailable')
    }

    // 5. Contradictory sensors -> ambiguous/conflicting_sources
    {
      const ts = '2026-08-06T12:03:20.000Z'
      h.setNow('2026-08-06T12:03:25.000Z')
      await pushAndWait(
        h.haServer,
        h.haClient,
        'cover.main_garage_door',
        makeHaState('cover.main_garage_door', 'closed', ts, {
          device_class: 'garage',
          current_position: 0,
        }),
        ts,
      )
      await pushAndWait(
        h.haServer,
        h.haClient,
        'binary_sensor.main_garage_door_contact',
        makeHaState('binary_sensor.main_garage_door_contact', 'on', ts, {
          device_class: 'garage_door',
        }),
        ts,
      )
      const res = await fetch(`${baseUrl}/v1/garage/doors/door:garage-main/state`, {
        headers: { authorization: `Bearer ${h.tokens.homeowner}` },
      })
      expect(res.status).toBe(200)
      const body = (await res.json()) as GarageDoorStateResourceResponseT
      expect(validateOperationResponse(GetGarageDoorState, body).ok).toBe(true)
      expect(body.data.outcome).toBe('ambiguous')
      if (body.data.outcome === 'ambiguous') {
        expect(body.data.reason_code).toBe('conflicting_sources')
        expect(new Set(body.data.candidate_states)).toEqual(new Set(['closed', 'open']))
      }
      expect(body.meta.warnings.map((w) => w.code)).toContain('state.ambiguous')
    }

    // 6. Pure unknown and pure unavailable states
    {
      const tsU = '2026-08-06T12:03:30.000Z'
      h.setNow('2026-08-06T12:03:35.000Z')
      await pushAndWait(
        h.haServer,
        h.haClient,
        'cover.main_garage_door',
        makeHaState('cover.main_garage_door', 'unknown', tsU, { device_class: 'garage' }),
        tsU,
      )
      await pushAndWait(
        h.haServer,
        h.haClient,
        'binary_sensor.main_garage_door_contact',
        makeHaState('binary_sensor.main_garage_door_contact', 'unknown', tsU, {
          device_class: 'garage_door',
        }),
        tsU,
      )
      const unknownBody = (await (
        await fetch(`${baseUrl}/v1/garage/doors/door:garage-main/state`, {
          headers: { authorization: `Bearer ${h.tokens.homeowner}` },
        })
      ).json()) as GarageDoorStateResourceResponseT
      expect(unknownBody.data.outcome).toBe('unknown')

      const tsOff = '2026-08-06T12:03:40.000Z'
      h.setNow('2026-08-06T12:03:45.000Z')
      await pushAndWait(
        h.haServer,
        h.haClient,
        'cover.main_garage_door',
        makeHaState('cover.main_garage_door', 'unavailable', tsOff, { device_class: 'garage' }),
        tsOff,
      )
      await pushAndWait(
        h.haServer,
        h.haClient,
        'binary_sensor.main_garage_door_contact',
        makeHaState('binary_sensor.main_garage_door_contact', 'unavailable', tsOff, {
          device_class: 'garage_door',
        }),
        tsOff,
      )
      const unavailableBody = (await (
        await fetch(`${baseUrl}/v1/garage/doors/door:garage-main/state`, {
          headers: { authorization: `Bearer ${h.tokens.homeowner}` },
        })
      ).json()) as GarageDoorStateResourceResponseT
      expect(unavailableBody.data.outcome).toBe('unavailable')
    }

    // 7. Disconnect -> unavailable, reconnect -> fresh recovery
    {
      const recoveryTs = '2026-08-06T12:04:00.000Z'
      h.setNow('2026-08-06T12:04:05.000Z')

      let releaseAuth: (() => void) | undefined
      const authHeld = new Promise<void>((resolve) => {
        h.haServer.setOnAuth(({ reply }) => {
          releaseAuth = reply
          resolve()
        })
      })

      const waitReconnecting = waitForConnectionState(h.haClient, 'reconnecting')
      h.haServer.dropAllConnections()
      await waitReconnecting

      const dropRes = await fetch(`${baseUrl}/v1/garage/doors/door:garage-main/state`, {
        headers: { authorization: `Bearer ${h.tokens.homeowner}` },
      })
      expect(dropRes.status).toBe(200)
      const dropBody = (await dropRes.json()) as GarageDoorStateResourceResponseT
      expect(dropBody.data.outcome).toBe('unavailable')
      if (dropBody.data.outcome === 'unavailable') {
        expect(dropBody.data.reason_code).toBe('dependency_unreachable')
      }

      h.haServer.setStates([
        makeHaState('cover.main_garage_door', 'closed', recoveryTs, {
          device_class: 'garage',
          current_position: 0,
        }),
        makeHaState('binary_sensor.main_garage_door_contact', 'off', recoveryTs, {
          device_class: 'garage_door',
        }),
        makeHaState('cover.left_garage_door', 'closed', recoveryTs, {
          device_class: 'garage',
          current_position: 0,
        }),
        makeHaState('binary_sensor.left_garage_door_contact', 'off', recoveryTs, {
          device_class: 'garage_door',
        }),
        makeHaState('cover.right_garage_door', 'open', recoveryTs, {
          device_class: 'garage',
          current_position: 100,
        }),
        makeHaState('binary_sensor.right_garage_door_contact', 'on', recoveryTs, {
          device_class: 'garage_door',
        }),
      ])
      await authHeld
      const waitConnected = waitForConnectionState(h.haClient, 'connected')
      h.haServer.setOnAuth(undefined)
      releaseAuth?.()
      await waitConnected

      const recRes = await fetch(`${baseUrl}/v1/garage/doors/door:garage-main/state`, {
        headers: { authorization: `Bearer ${h.tokens.homeowner}` },
      })
      expect(recRes.status).toBe(200)
      const recBody = (await recRes.json()) as GarageDoorStateResourceResponseT
      expect(recBody.data.outcome).toBe('known')
      if (recBody.data.outcome === 'known') {
        expect(recBody.data.value.position).toBe('closed')
        expect(recBody.data.freshness.status).toBe('fresh')
      }
    }

    // 8. Two independent doors simultaneously (left=closed, right=open) with strict entity isolation & scoped user
    {
      h.reader.reset()
      const leftRes = await fetch(`${baseUrl}/v1/garage/doors/door:garage-left/state`, {
        headers: { authorization: `Bearer ${h.tokens.leftDoorDirect}` },
      })
      expect(leftRes.status).toBe(200)
      const leftBody = (await leftRes.json()) as GarageDoorStateResourceResponseT
      expect(leftBody.data.outcome).toBe('known')
      if (leftBody.data.outcome === 'known') {
        expect(leftBody.data.resource.id).toBe('door:garage-left')
        expect(leftBody.data.value.position).toBe('closed')
      }
      expect(new Set(h.reader.getMetrics().readSubstrateEntityIds)).toEqual(
        new Set(['cover.left_garage_door', 'binary_sensor.left_garage_door_contact']),
      )

      // leftDoorDirect must be denied on right door with ZERO sensor reads!
      h.reader.reset()
      const leftDeniedRight = await fetch(`${baseUrl}/v1/garage/doors/door:garage-right/state`, {
        headers: { authorization: `Bearer ${h.tokens.leftDoorDirect}` },
      })
      expect(leftDeniedRight.status).toBe(403)
      expect(h.reader.getMetrics().totalStateReadCalls).toBe(0)

      // Homeowner sees right door open while left remains closed
      h.reader.reset()
      const rightRes = await fetch(`${baseUrl}/v1/garage/doors/door:garage-right/state`, {
        headers: { authorization: `Bearer ${h.tokens.homeowner}` },
      })
      expect(rightRes.status).toBe(200)
      const rightBody = (await rightRes.json()) as GarageDoorStateResourceResponseT
      expect(rightBody.data.outcome).toBe('known')
      if (rightBody.data.outcome === 'known') {
        expect(rightBody.data.resource.id).toBe('door:garage-right')
        expect(rightBody.data.value.position).toBe('open')
      }
      expect(new Set(h.reader.getMetrics().readSubstrateEntityIds)).toEqual(
        new Set(['cover.right_garage_door', 'binary_sensor.right_garage_door_contact']),
      )
    }

    // Zero actuation commands ever sent to Home Assistant
    const commands = h.haServer.getReceivedCommandTypes()
    expect(commands.length).toBeGreaterThan(0)
    expect(commands.every((cmd) => READ_ONLY_COMMANDS.has(cmd))).toBe(true)
  })

  it('rejects missing, expired, invalid, and spoofed-header auth attempts with 401, ZERO sensor reads, ZERO secret echo, and household.authn.failed audit', async () => {
    const h = await createGovernedHarness()
    const baseUrl = h.controlPlane.url

    const algNoneToken = h.issuer.issueAlgNoneToken({ sub: 'user:homeowner' })
    const hs256Token = h.issuer.issueHs256ConfusionToken({ sub: 'user:homeowner' })
    const wrongKeyToken = h.issuer.issueSignedWithWrongKey({ sub: 'user:homeowner' })
    const secrets = [...h.allSecrets, algNoneToken, hs256Token, wrongKeyToken]

    const cases: ReadonlyArray<{
      readonly name: string
      readonly headers: Readonly<Record<string, string>>
      readonly expectedCode: string
      readonly expectedReason: string
    }> = [
      {
        name: 'missing_token',
        headers: {},
        expectedCode: 'authentication.required',
        expectedReason: 'authentication_invalid',
      },
      {
        name: 'expired_token',
        headers: { authorization: `Bearer ${h.tokens.expiredHomeowner}` },
        expectedCode: 'authentication.expired',
        expectedReason: 'credential_expired',
      },
      {
        name: 'alg_none',
        headers: { authorization: `Bearer ${algNoneToken}` },
        expectedCode: 'authentication.invalid',
        expectedReason: 'authentication_invalid',
      },
      {
        name: 'hs256_confusion',
        headers: { authorization: `Bearer ${hs256Token}` },
        expectedCode: 'authentication.invalid',
        expectedReason: 'authentication_invalid',
      },
      {
        name: 'wrong_key',
        headers: { authorization: `Bearer ${wrongKeyToken}` },
        expectedCode: 'authentication.invalid',
        expectedReason: 'authentication_invalid',
      },
      {
        name: 'spoofed_edge_header_with_valid_bearer',
        headers: {
          authorization: `Bearer ${h.tokens.homeowner}`,
          'x-platform-edge-sub': 'user:homeowner',
        },
        expectedCode: 'authentication.invalid',
        expectedReason: 'authentication_invalid',
      },
      {
        name: 'spoofed_forwarded_user_with_valid_bearer',
        headers: {
          authorization: `Bearer ${h.tokens.homeowner}`,
          'x-forwarded-user': 'user:homeowner',
        },
        expectedCode: 'authentication.invalid',
        expectedReason: 'authentication_invalid',
      },
    ]

    for (const c of cases) {
      h.reader.reset()
      const corrId = `corr-authn-${c.name}`
      const res = await fetch(`${baseUrl}/v1/garage/doors/door:garage-main/state`, {
        headers: { ...c.headers, 'x-correlation-id': corrId },
      })
      const text = await res.text()
      assertNoSubstrateOrSecretLeak(text, secrets)
      expect(res.status, c.name).toBe(401)
      expect(res.headers.get('content-type')).toContain('application/problem+json')
      expect(res.headers.get('www-authenticate')).toContain('Bearer')
      expect(res.headers.get('x-correlation-id')).toBe(corrId)

      const body = JSON.parse(text) as ProblemDetailsT
      expect(ProblemDetails.safeParse(body).success).toBe(true)
      expect(body.code).toBe(c.expectedCode)
      expect(body.deciding_control).toBe('authentication')
      expect(body.correlation_id).toBe(corrId)

      // ZERO sensor/topology reads
      expect(h.reader.getMetrics().totalStateReadCalls, c.name).toBe(0)
      expect(h.reader.getMetrics().getHealthCalls, c.name).toBe(0)

      // Authn failed audit recorded
      const events = await h.controlPlane.auditSink.queryByCorrelationId(corrId)
      assertNoSubstrateOrSecretLeak(JSON.stringify(events), secrets)
      assertCausalAuditChain(events, corrId, ['household.authn.failed'])
      expect(events[0]?.reason_code).toBe(c.expectedReason)
    }
  })

  it('enforces non-disclosing 403 denials for unauthorized callers, invalid agent delegations, and guest expiry with ZERO sensor reads', async () => {
    const h = await createGovernedHarness()
    const baseUrl = h.controlPlane.url

    // Unauthorized user:neighbor receives indistinguishable 403 across existing, nonexistent, and non-garage IDs
    const probeTargets = ['door:garage-main', 'door:nonexistent', 'lock:front-door'] as const
    const neighborResponses: ProblemDetailsT[] = []

    for (const target of probeTargets) {
      h.reader.reset()
      const corrId = `corr-neighbor-${target.replace(':', '-')}`
      const res = await fetch(`${baseUrl}/v1/garage/doors/${target}/state`, {
        headers: {
          authorization: `Bearer ${h.tokens.neighbor}`,
          'x-correlation-id': corrId,
        },
      })
      expect(res.status).toBe(403)
      expect(res.headers.get('content-type')).toContain('application/problem+json')
      expect(h.reader.getMetrics().totalStateReadCalls).toBe(0)
      expect(h.reader.getMetrics().getHealthCalls).toBe(0)

      const prob = (await res.json()) as ProblemDetailsT
      expect(ProblemDetails.safeParse(prob).success).toBe(true)
      expect(prob.code).toBe('authorization.denied')
      expect(prob.deciding_control).toBe('authorization')
      neighborResponses.push(prob)

      const events = await h.controlPlane.auditSink.queryByCorrelationId(corrId)
      assertCausalAuditChain(events, corrId, [
        'household.authn.succeeded',
        'household.authz.decided',
      ])
      expect(events[1]?.outcome).toBe('denied')
    }

    // All three 403 bodies must be indistinguishable (ignoring instance/request_id/correlation_id)
    const stripPerReq = (p: ProblemDetailsT): Record<string, unknown> => ({
      contract_id: p.contract_id,
      contract_version: p.contract_version,
      type: p.type,
      title: p.title,
      status: p.status,
      code: p.code,
      detail: p.detail,
      deciding_control: p.deciding_control,
    })
    expect(stripPerReq(neighborResponses[1]!)).toEqual(stripPerReq(neighborResponses[0]!))
    expect(stripPerReq(neighborResponses[2]!)).toEqual(stripPerReq(neighborResponses[0]!))

    // Agent delegation failures -> 403 authorization.delegation_denied, ZERO sensor reads
    const delegationCases = [
      {
        name: 'rogue_agent_no_delegation',
        bearerJws: h.tokens.rogueAgent,
        expectedCode: 'authorization.delegation_denied',
        expectedReason: 'delegation_missing',
      },
      {
        name: 'autonomous_agent_sensitive_door',
        bearerJws: h.tokens.autonomousAgent,
        expectedCode: 'authorization.delegation_denied',
        expectedReason: 'autonomous_not_permitted',
      },
      {
        name: 'expired_agent_delegation',
        bearerJws: h.tokens.expiredDelegateAgent,
        expectedCode: 'authorization.delegation_denied',
        expectedReason: 'delegation_denied',
      },
      {
        name: 'delegated_agent_for_unauthorized_neighbor',
        bearerJws: h.tokens.delegatedAgentForNeighbor,
        expectedCode: 'authorization.denied',
        expectedReason: 'actor_unauthorized',
      },
      {
        name: 'delegated_agent_for_expired_guest',
        bearerJws: h.tokens.delegatedAgentForExpiredGuest,
        expectedCode: 'authorization.denied',
        expectedReason: 'actor_unauthorized',
      },
    ] as const

    for (const c of delegationCases) {
      h.reader.reset()
      const corrId = `corr-deleg-${c.name}`
      const res = await fetch(`${baseUrl}/v1/garage/doors/door:garage-main/state`, {
        headers: {
          authorization: `Bearer ${c.bearerJws}`,
          'x-correlation-id': corrId,
        },
      })
      expect(res.status, c.name).toBe(403)
      expect(h.reader.getMetrics().totalStateReadCalls, c.name).toBe(0)
      const prob = (await res.json()) as ProblemDetailsT
      expect(prob.code).toBe(c.expectedCode)
      expect(prob.deciding_control).toBe('authorization')

      const events = await h.controlPlane.auditSink.queryByCorrelationId(corrId)
      assertCausalAuditChain(events, corrId, [
        'household.authn.succeeded',
        'household.authz.decided',
      ])
      expect(events[1]?.reason_code).toBe(c.expectedReason)
    }

    // Active guest permitted before 18:00:00Z, immediately denied at 18:00:00Z (zero authz caching)
    const activeGuestRes = await fetch(`${baseUrl}/v1/garage/doors/door:garage-main/state`, {
      headers: { authorization: `Bearer ${h.tokens.guestActive}` },
    })
    expect(activeGuestRes.status).toBe(200)

    h.setNow('2026-08-06T18:00:00.000Z')
    h.reader.reset()
    const expiredGuestNowRes = await fetch(`${baseUrl}/v1/garage/doors/door:garage-main/state`, {
      headers: { authorization: `Bearer ${h.tokens.guestActive}` },
    })
    expect(expiredGuestNowRes.status).toBe(403)
    expect(h.reader.getMetrics().totalStateReadCalls).toBe(0)
  })

  it('fails closed with 503 and ZERO sensor reads when authorization PDP is unavailable, model_mismatch, or fail-closed placeholder', async () => {
    const h = await createGovernedHarness()
    const baseUrl = h.controlPlane.url

    for (const mode of ['unavailable', 'model_mismatch'] as const) {
      h.controlPlane.openFgaAdapter?.setAvailability(mode)
      h.reader.reset()
      const corrId = `corr-pdp-${mode}`
      const res = await fetch(`${baseUrl}/v1/garage/doors/door:garage-main/state`, {
        headers: {
          authorization: `Bearer ${h.tokens.homeowner}`,
          'x-correlation-id': corrId,
        },
      })
      expect(res.status).toBe(503)
      expect(res.headers.get('content-type')).toContain('application/problem+json')
      expect(h.reader.getMetrics().totalStateReadCalls).toBe(0)
      expect(h.reader.getMetrics().getHealthCalls).toBe(0)

      const prob = (await res.json()) as ProblemDetailsT
      expect(ProblemDetails.safeParse(prob).success).toBe(true)
      expect(prob.code).toBe('degraded.dependency_unavailable')
      expect(prob.deciding_control).toBe('authorization')
      expect(prob.unavailable_dependency).toBe('policy-decision-point')
      expect(prob.degraded_mode).toBe('FAIL_CLOSED')
      expect(prob.effective_degraded_posture).toBe('FAIL_CLOSED')

      const events = await h.controlPlane.auditSink.queryByCorrelationId(corrId)
      assertCausalAuditChain(events, corrId, [
        'household.authn.succeeded',
        'household.authz.decided',
        'household.degraded.refused',
      ])
      expect(events[1]?.outcome).toBe('indeterminate')
      expect(events[1]?.reason_code).toBe(
        mode === 'model_mismatch' ? 'policy_model_incompatible' : 'dependency_unavailable',
      )
      expect(events[2]?.outcome).toBe('degraded_refused')
    }

    // Also verify fail_closed authorization mode directly
    const failClosedHarness = await createGovernedHarness({
      authorization: { kind: 'fail_closed' },
    })
    failClosedHarness.reader.reset()
    const corrFc = 'corr-pdp-fail-closed'
    const fcRes = await fetch(
      `${failClosedHarness.controlPlane.url}/v1/garage/doors/door:garage-main/state`,
      {
        headers: {
          authorization: `Bearer ${failClosedHarness.tokens.homeowner}`,
          'x-correlation-id': corrFc,
        },
      },
    )
    expect(fcRes.status).toBe(503)
    expect(failClosedHarness.reader.getMetrics().totalStateReadCalls).toBe(0)
    const fcEvents = await failClosedHarness.controlPlane.auditSink.queryByCorrelationId(corrFc)
    assertCausalAuditChain(fcEvents, corrFc, [
      'household.authn.succeeded',
      'household.authz.decided',
      'household.degraded.refused',
    ])
  })

  it('buffers locally with audit.buffered warning on primary audit outage, replays FIFO without duplicates, and fails closed 503 on buffer exhaustion at authn, authz, and state.read', async () => {
    // 1. Outage buffering + FIFO replay without duplicates + overflow during authz (capacity 4: 3 + 1 = 4, 2nd event of 2nd req overflows!)
    const h = await createGovernedHarness({ bufferCapacity: 4 })
    const baseUrl = h.controlPlane.url

    h.controlPlane.primaryAuditSink?.simulateOutage('VPS offline', 'vps_down')

    const corr1 = 'corr-audit-buffered-1'
    const res1 = await fetch(`${baseUrl}/v1/garage/doors/door:garage-main/state`, {
      headers: {
        authorization: `Bearer ${h.tokens.homeowner}`,
        'x-correlation-id': corr1,
      },
    })
    expect(res1.status).toBe(200)
    const body1 = (await res1.json()) as GarageDoorStateResourceResponseT
    expect(validateOperationResponse(GetGarageDoorState, body1).ok).toBe(true)
    expect(body1.meta.warnings.some((w) => w.code === 'audit.buffered')).toBe(true)

    const bufStatus = await h.controlPlane.localAuditBuffer?.getStatus()
    expect(bufStatus?.bufferedCount).toBe(3)

    // 2nd request: authn.succeeded takes slot 4/4, authz.decided overflows -> 503 fail-closed with ZERO sensor reads!
    h.reader.reset()
    const corrOverflowAuthz = 'corr-audit-overflow-authz'
    const resOverflowAuthz = await fetch(`${baseUrl}/v1/garage/doors/door:garage-main/state`, {
      headers: {
        authorization: `Bearer ${h.tokens.homeowner}`,
        'x-correlation-id': corrOverflowAuthz,
      },
    })
    expect(resOverflowAuthz.status).toBe(503)
    expect(h.reader.getMetrics().totalStateReadCalls).toBe(0)
    const probOverflowAuthz = (await resOverflowAuthz.json()) as ProblemDetailsT
    expect(probOverflowAuthz.code).toBe('degraded.dependency_unavailable')
    expect(probOverflowAuthz.unavailable_dependency).toBe('audit-primary-sink')

    // 3rd request: buffer is 4/4 full -> overflows at authn -> 503 fail-closed with ZERO sensor reads!
    h.reader.reset()
    const resOverflowAuthn = await fetch(`${baseUrl}/v1/garage/doors/door:garage-main/state`, {
      headers: { authorization: `Bearer ${h.tokens.homeowner}` },
    })
    expect(resOverflowAuthn.status).toBe(503)
    expect(h.reader.getMetrics().totalStateReadCalls).toBe(0)

    // Restore primary sink -> FIFO replay without duplicates
    h.controlPlane.primaryAuditSink?.restore()
    const drain1 = await h.controlPlane.bufferedAuditSink?.flushBuffer()
    expect(drain1?.flushedCount).toBe(4)
    expect(drain1?.remainingCount).toBe(0)
    const drain2 = await h.controlPlane.bufferedAuditSink?.flushBuffer()
    expect(drain2?.flushedCount).toBe(0)

    const replayed = h.controlPlane.primaryAuditSink?.getTrace(corr1) ?? []
    assertCausalAuditChain(replayed, corr1, [
      'household.authn.succeeded',
      'household.authz.decided',
      'household.state.read',
    ])

    // 2. Overflow specifically at Step E (`household.state.read`): buffer capacity 2 -> authn(1/2), authz(2/2),
    //    authorized sensor read occurs (reads > 0), then state.read(OVERFLOW!) -> MUST fail closed 503 and NEVER return household state!
    const h2 = await createGovernedHarness({ bufferCapacity: 2 })
    h2.controlPlane.primaryAuditSink?.simulateOutage('VPS offline', 'vps_down')
    h2.reader.reset()
    const corrPostReadOverflow = 'corr-overflow-state-read'
    const resOverflowStateRead = await fetch(
      `${h2.controlPlane.url}/v1/garage/doors/door:garage-main/state`,
      {
        headers: {
          authorization: `Bearer ${h2.tokens.homeowner}`,
          'x-correlation-id': corrPostReadOverflow,
        },
      },
    )
    expect(resOverflowStateRead.status).toBe(503)
    expect(resOverflowStateRead.headers.get('content-type')).toContain('application/problem+json')
    // Distinguish explicitly from pre-read overflow: authorized sensor read occurred before final audit write overflowed
    expect(h2.reader.getMetrics().totalStateReadCalls).toBeGreaterThan(0)
    const overflowText = await resOverflowStateRead.text()
    assertNoSubstrateOrSecretLeak(overflowText, h2.allSecrets)
    const probStateRead = JSON.parse(overflowText) as ProblemDetailsT
    expect(ProblemDetails.safeParse(probStateRead).success).toBe(true)
    expect(probStateRead.code).toBe('degraded.dependency_unavailable')
    expect(probStateRead.unavailable_dependency).toBe('audit-primary-sink')
    expect(overflowText).not.toContain('"position"')
    expect(overflowText).not.toContain('"closed"')
    expect(overflowText).not.toContain('"known"')
    expect(overflowText).not.toContain('entity:garage-main')

    const bufferedBeforeStateReadOverflow =
      await h2.controlPlane.auditSink.queryByCorrelationId(corrPostReadOverflow)
    assertCausalAuditChain(bufferedBeforeStateReadOverflow, corrPostReadOverflow, [
      'household.authn.succeeded',
      'household.authz.decided',
    ])
  })

  it('rejects aliases, raw HA entity IDs, and query parameters with 400 and ZERO reads; enforces non-disclosing denial and post-permit binding failure on non-garage/unmapped IDs', async () => {
    const h = await createGovernedHarness()
    const baseUrl = h.controlPlane.url

    const badInputs: ReadonlyArray<{
      readonly name: string
      readonly path: string
      readonly expectedFieldPath: string
      readonly expectedFieldCode?: string
    }> = [
      {
        name: 'alias_with_space',
        path: '/v1/garage/doors/main%20garage/state',
        expectedFieldPath: 'params.doorId',
      },
      {
        name: 'uppercase_display_name',
        path: '/v1/garage/doors/Main%20Garage%20Door/state',
        expectedFieldPath: 'params.doorId',
      },
      {
        name: 'raw_ha_entity_id',
        path: '/v1/garage/doors/cover.garage_main/state',
        expectedFieldPath: 'params.doorId',
      },
      {
        name: 'raw_ha_bound_entity_id',
        path: '/v1/garage/doors/cover.main_garage_door/state',
        expectedFieldPath: 'params.doorId',
      },
      {
        name: 'query_fields',
        path: '/v1/garage/doors/door:garage-main/state?fields=id',
        expectedFieldPath: 'query',
        expectedFieldCode: 'unexpected_query',
      },
      {
        name: 'query_includes',
        path: '/v1/garage/doors/door:garage-main/state?includes=area',
        expectedFieldPath: 'query',
        expectedFieldCode: 'unexpected_query',
      },
      {
        name: 'bare_query_mark',
        path: '/v1/garage/doors/door:garage-main/state?',
        expectedFieldPath: 'query',
        expectedFieldCode: 'unexpected_query',
      },
    ]

    for (const c of badInputs) {
      h.reader.reset()
      const res = await fetch(`${baseUrl}${c.path}`, {
        headers: { authorization: `Bearer ${h.tokens.homeowner}` },
      })
      const text = await res.text()
      expect(res.status, c.name).toBe(400)
      expect(res.headers.get('content-type')).toContain('application/problem+json')
      expect(h.reader.getMetrics().totalStateReadCalls, c.name).toBe(0)
      expect(h.reader.getMetrics().getHealthCalls, c.name).toBe(0)

      const prob = JSON.parse(text) as ProblemDetailsT
      expect(ProblemDetails.safeParse(prob).success).toBe(true)
      expect(prob.code).toBe('validation.invalid_input')
      expect(prob.field_errors?.some((fe) => fe.path === c.expectedFieldPath)).toBe(true)
      if (c.expectedFieldCode !== undefined) {
        expect(prob.field_errors?.some((fe) => fe.code === c.expectedFieldCode)).toBe(true)
      }
      // Never echo raw HA entity ID inside detail
      expect(prob.detail).not.toContain('cover.')
    }

    // Authorized homeowner probing non-garage lock:front-door & camera:front-porch vs door:nonexistent
    // -> uniform non-disclosing 403 authorization.denied with ZERO sensor reads!
    const homeownerProbes = ['lock:front-door', 'camera:front-porch', 'door:nonexistent'] as const
    const probeBodies: ProblemDetailsT[] = []
    for (const id of homeownerProbes) {
      h.reader.reset()
      const res = await fetch(`${baseUrl}/v1/garage/doors/${id}/state`, {
        headers: { authorization: `Bearer ${h.tokens.homeowner}` },
      })
      expect(res.status).toBe(403)
      expect(h.reader.getMetrics().totalStateReadCalls).toBe(0)
      const prob = (await res.json()) as ProblemDetailsT
      expect(prob.code).toBe('authorization.denied')
      probeBodies.push(prob)
    }
    expect(probeBodies[0]?.detail).toBe(probeBodies[2]?.detail)
    expect(probeBodies[1]?.detail).toBe(probeBodies[2]?.detail)

    // Defense-in-depth post-permit binding failure: even if a misconfigured PDP returns `permit`
    // for an unmapped ID (`door:ghost`) or non-garage ID (`lock:front-door`), control plane MUST
    // emit `household.authz.binding_failure` and return uniform 404 PUBLIC_RESOURCE_NOT_FOUND_DETAIL
    // with ZERO sensor reads!
    const createPermissiveStubPort = (
      auditRecorder: AuthorizationAuditRecorder,
    ): HouseholdAuthorizationPort => ({
      configured: true,
      policyModelVersion: HOUSEHOLD_AUTHORIZATION_MODEL_VERSION,
      unresolvedDecisions: [],
      async authorize(request): Promise<AuthorizationDecisionT> {
        const nowIso = '2026-08-06T12:00:10.000Z'
        const expIso = '2026-08-06T12:05:10.000Z'
        const decision = finalizeAuthorizationDecision({
          contract_id: AUTHORIZATION_DECISION_ID,
          contract_version: AUTHORIZATION_DECISION_VERSION,
          decision_id: `dec-stub-${request.correlation.request_id}`,
          correlation: request.correlation,
          verdict: 'permit',
          deciding_control: 'authorization',
          reason_code: 'relationship_permitted',
          policy_model_version: HOUSEHOLD_AUTHORIZATION_MODEL_VERSION,
          decided_at: nowIso,
          expires_at: expIso,
        })
        await auditRecorder.recordDecision(buildAuthorizationAuditEntry(request, decision))
        return decision
      },
    })

    const bindingHarness = await createGovernedHarness({
      authorization: { kind: 'custom', port: createPermissiveStubPort },
    })

    for (const target of ['door:ghost', 'lock:front-door'] as const) {
      bindingHarness.reader.reset()
      const corrId = `corr-binding-${target.replace(':', '-')}`
      const res = await fetch(
        `${bindingHarness.controlPlane.url}/v1/garage/doors/${target}/state`,
        {
          headers: {
            authorization: `Bearer ${bindingHarness.tokens.homeowner}`,
            'x-correlation-id': corrId,
          },
        },
      )
      expect(res.status).toBe(404)
      expect(bindingHarness.reader.getMetrics().totalStateReadCalls).toBe(0)
      const prob = (await res.json()) as ProblemDetailsT
      expect(prob.code).toBe('resource.not_found')
      expect(prob.detail).toBe(PUBLIC_RESOURCE_NOT_FOUND_DETAIL)

      const events = await bindingHarness.controlPlane.auditSink.queryByCorrelationId(corrId)
      assertCausalAuditChain(events, corrId, [
        'household.authn.succeeded',
        'household.authz.decided',
        'household.authz.binding_failure',
      ])
      if (events[2]?.event_type === 'household.authz.binding_failure') {
        expect(events[2].mismatch_kind).toBe('resource_id')
        expect(events[2].expected_resource_id).toBe(target)
      }
    }
  })

  it('preserves all 4 Track 2 state-integrity regressions end-to-end through real HTTP', async () => {
    const initialTs = '2026-08-06T12:00:00.000Z'
    const h = await createGovernedHarness({
      initialNowIso: '2026-08-06T12:00:10.000Z',
      initialStates: [
        makeHaState('cover.main_garage_door', 'open', initialTs, {
          device_class: 'garage',
          current_position: 100,
        }),
        makeHaState('binary_sensor.main_garage_door_contact', 'on', initialTs, {
          device_class: 'garage_door',
        }),
        makeHaState('cover.left_garage_door', 'open', initialTs, {
          device_class: 'garage',
          current_position: 100,
        }),
        makeHaState('binary_sensor.left_garage_door_contact', 'on', initialTs, {
          device_class: 'garage_door',
        }),
        makeHaState('cover.right_garage_door', 'closed', initialTs, {
          device_class: 'garage',
          current_position: 0,
        }),
        makeHaState('binary_sensor.right_garage_door_contact', 'off', initialTs, {
          device_class: 'garage_door',
        }),
      ],
    })
    const baseUrl = h.controlPlane.url

    const readDoor = async (doorId: string): Promise<GarageDoorStateResourceResponseT> => {
      const res = await fetch(`${baseUrl}/v1/garage/doors/${doorId}/state`, {
        headers: { authorization: `Bearer ${h.tokens.homeowner}` },
      })
      expect(res.status).toBe(200)
      const body = (await res.json()) as GarageDoorStateResourceResponseT
      expect(validateOperationResponse(GetGarageDoorState, body).ok).toBe(true)
      return body
    }

    // Track 2 Regression 1: Mismatched entity_id in state_changed frame rejected
    // Door left MUST remain `open` when malformed frame claims entity_id=cover.left_garage_door
    // but embeds new_state for cover.right_garage_door='closed'!
    {
      const subId = h.getActiveSubscriptionId()
      expect(subId).toBeDefined()
      h.haServer.sendRawFrameToAll({
        id: subId,
        type: 'event',
        event: {
          event_type: 'state_changed',
          time_fired: '2026-08-06T12:00:05.000+00:00',
          data: {
            entity_id: 'cover.left_garage_door',
            new_state: makeHaState(
              'cover.right_garage_door',
              'closed',
              '2026-08-06T12:00:05.000+00:00',
              { device_class: 'garage', current_position: 0 },
            ),
          },
        },
      })
      await h.haClient.ping()

      const leftBody = await readDoor('door:garage-left')
      expect(leftBody.data.outcome).toBe('known')
      if (leftBody.data.outcome === 'known') {
        expect(leftBody.data.value.position).toBe('open')
      }
    }

    // Track 2 Regression 2: Future-dated sensor timestamp (+10 min) stays unknown even after local clock catches up
    {
      const futureTs = '2026-08-06T12:10:00.000Z'
      await pushAndWait(
        h.haServer,
        h.haClient,
        'cover.main_garage_door',
        makeHaState('cover.main_garage_door', 'closed', futureTs, {
          device_class: 'garage',
          current_position: 0,
        }),
        '2026-08-06T12:00:10.000Z',
      )
      await pushAndWait(
        h.haServer,
        h.haClient,
        'binary_sensor.main_garage_door_contact',
        makeHaState('binary_sensor.main_garage_door_contact', 'off', futureTs, {
          device_class: 'garage_door',
        }),
        '2026-08-06T12:00:10.000Z',
      )

      const atReceipt = await readDoor('door:garage-main')
      expect(atReceipt.data.outcome).toBe('unknown')

      // Advance local clock past futureTs (clock catch-up): MUST NOT auto-promote to known/fresh!
      h.setNow('2026-08-06T12:10:05.000Z')
      const afterCatchUp = await readDoor('door:garage-main')
      expect(afterCatchUp.data.outcome).toBe('unknown')
      if (afterCatchUp.data.outcome === 'unknown') {
        expect(afterCatchUp.data.reason_code).toBe('sensor_indeterminate')
      }

      // Genuinely new current-time reading recovers cleanly
      const recoveredTs = '2026-08-06T12:10:08.000Z'
      h.setNow('2026-08-06T12:10:10.000Z')
      await pushAndWait(
        h.haServer,
        h.haClient,
        'cover.main_garage_door',
        makeHaState('cover.main_garage_door', 'open', recoveredTs, {
          device_class: 'garage',
          current_position: 100,
        }),
        recoveredTs,
      )
      await pushAndWait(
        h.haServer,
        h.haClient,
        'binary_sensor.main_garage_door_contact',
        makeHaState('binary_sensor.main_garage_door_contact', 'on', recoveredTs, {
          device_class: 'garage_door',
        }),
        recoveredTs,
      )
      const recovered = await readDoor('door:garage-main')
      expect(recovered.data.outcome).toBe('known')
      if (recovered.data.outcome === 'known') {
        expect(recovered.data.value.position).toBe('open')
        expect(recovered.data.freshness.status).toBe('fresh')
      }
    }

    // Track 2 Regression 3: Refresh snapshot omission followed by delayed pre-snapshot `closed` event
    // MUST NOT resurrect entity as fresh `closed`!
    {
      h.setNow('2026-08-06T12:10:20.000Z')
      h.haServer.setStates([
        makeHaState('binary_sensor.main_garage_door_contact', 'off', '2026-08-06T12:10:15.000Z', {
          device_class: 'garage_door',
        }),
        makeHaState('cover.left_garage_door', 'open', '2026-08-06T12:10:15.000Z', {
          device_class: 'garage',
          current_position: 100,
        }),
        makeHaState('binary_sensor.left_garage_door_contact', 'on', '2026-08-06T12:10:15.000Z', {
          device_class: 'garage_door',
        }),
        makeHaState('cover.right_garage_door', 'closed', '2026-08-06T12:10:15.000Z', {
          device_class: 'garage',
          current_position: 0,
        }),
        makeHaState('binary_sensor.right_garage_door_contact', 'off', '2026-08-06T12:10:15.000Z', {
          device_class: 'garage_door',
        }),
      ])
      await h.haClient.refreshStates()

      // Inject delayed pre-snapshot `closed` event (12:10:12 < snapshot watermark 12:10:20)
      h.setNow('2026-08-06T12:10:22.000Z')
      h.haServer.pushStateChange(
        'cover.main_garage_door',
        makeHaState('cover.main_garage_door', 'closed', '2026-08-06T12:10:12.000Z', {
          device_class: 'garage',
          current_position: 0,
        }),
        '2026-08-06T12:10:12.000Z',
      )
      await h.haClient.ping()

      const afterDelayed = await readDoor('door:garage-main')
      expect(afterDelayed.data.outcome).toBe('unknown')
      if (afterDelayed.data.outcome === 'unknown') {
        expect(afterDelayed.data.reason_code).toBe('sensor_indeterminate')
      }
    }

    // Track 2 Regression 4: Microsecond same-ms ordering (`...100999Z` vs `...100001Z`) preserved
    // AND exact-microsecond conflicting tie (`...100500Z`) fails closed (`ambiguous`)!
    {
      h.setNow('2026-08-06T12:10:30.000Z')
      const newerMicros = '2026-08-06T12:10:28.100999Z'
      const olderSameMsMicros = '2026-08-06T12:10:28.100001Z'

      await pushAndWait(
        h.haServer,
        h.haClient,
        'cover.left_garage_door',
        makeHaState('cover.left_garage_door', 'open', newerMicros, {
          device_class: 'garage',
          current_position: 100,
        }),
        newerMicros,
      )
      await pushAndWait(
        h.haServer,
        h.haClient,
        'binary_sensor.left_garage_door_contact',
        makeHaState('binary_sensor.left_garage_door_contact', 'on', newerMicros, {
          device_class: 'garage_door',
        }),
        newerMicros,
      )

      // Push older same-millisecond `closed` at ...100001Z -> MUST be dropped!
      h.haServer.pushStateChange(
        'cover.left_garage_door',
        makeHaState('cover.left_garage_door', 'closed', olderSameMsMicros, {
          device_class: 'garage',
          current_position: 0,
        }),
        olderSameMsMicros,
      )
      h.haServer.pushStateChange(
        'binary_sensor.left_garage_door_contact',
        makeHaState('binary_sensor.left_garage_door_contact', 'off', olderSameMsMicros, {
          device_class: 'garage_door',
        }),
        olderSameMsMicros,
      )
      await h.haClient.ping()

      const orderedBody = await readDoor('door:garage-left')
      expect(orderedBody.data.outcome).toBe('known')
      if (orderedBody.data.outcome === 'known') {
        expect(orderedBody.data.value.position).toBe('open')
        expect(orderedBody.data.freshness.observed_at).toBe(newerMicros)
      }

      // Now push exact-microsecond conflicting tie at ...101500Z on cover.right_garage_door
      const tieMicros = '2026-08-06T12:10:29.101500Z'
      await pushAndWait(
        h.haServer,
        h.haClient,
        'cover.right_garage_door',
        makeHaState('cover.right_garage_door', 'open', tieMicros, {
          device_class: 'garage',
          current_position: 100,
        }),
        tieMicros,
      )
      const tieObserved = waitForStateNotification(
        h.haClient,
        (ev) =>
          ev.entityId === 'cover.right_garage_door' &&
          ev.current?.conflictingTieAtSameInstant === true,
      )
      h.haServer.pushStateChange(
        'cover.right_garage_door',
        makeHaState('cover.right_garage_door', 'closed', tieMicros, {
          device_class: 'garage',
          current_position: 0,
        }),
        tieMicros,
      )
      await tieObserved

      const tieBody = await readDoor('door:garage-right')
      expect(tieBody.data.outcome).toBe('ambiguous')
      if (tieBody.data.outcome === 'ambiguous') {
        expect(tieBody.data.reason_code).toBe('conflicting_sources')
        expect(new Set(tieBody.data.candidate_states)).toEqual(new Set(['open', 'closed']))
      }
    }
  })

  it('executes the self-contained offline HTTP demonstration cleanly across all scenarios with zero leakage and zero actuation', async () => {
    const report = await runGarageHttpOfflineDemo()

    expect(report.endpoint).toBe('/v1/garage/doors/{doorId}/state')
    expect(report.operationId).toBe('garage.getDoorState')
    expect(report.allPassed).toBe(true)
    expect(report.allContractsValid).toBe(true)
    expect(report.allZeroReadDenialsVerified).toBe(true)
    expect(report.allAuditTracesVerified).toBe(true)
    expect(report.zeroActuationCommands).toBe(true)
    expect(report.zeroSubstrateLeakage).toBe(true)
    expect(report.zeroSecretLeakage).toBe(true)
    expect(report.passedHttpScenarios).toBe(report.totalHttpScenarios)
    expect(report.totalHttpScenarios).toBeGreaterThanOrEqual(44)
    expect(report.passedInternalVerifications).toBe(report.totalInternalVerifications)
    expect(report.totalInternalVerifications).toBeGreaterThanOrEqual(2)

    const preReadOverflow = report.httpScenarios.find((s) => s.id === '14b-audit-overflow-pre-read')
    expect(preReadOverflow?.httpStatus).toBe(503)
    expect(preReadOverflow?.substrateReadCount).toBe(0)
    expect(preReadOverflow?.auditTraceVerified).toBe(true)

    const postReadOverflow = report.httpScenarios.find(
      (s) => s.id === '14d2-audit-overflow-post-read',
    )
    expect(postReadOverflow?.httpStatus).toBe(503)
    expect(postReadOverflow?.substrateReadCount).toBeGreaterThan(0)
    expect(postReadOverflow?.outcome).toBe('post_read_audit_overflow_refused')
    expect(postReadOverflow?.auditTraceVerified).toBe(true)

    const ambigNeighbor = report.httpScenarios.find(
      (s) => s.id === '18a-ambiguous-topology-neighbor-denied',
    )
    expect(ambigNeighbor?.httpStatus).toBe(403)
    expect(ambigNeighbor?.substrateReadCount).toBe(0)
    expect(ambigNeighbor?.auditTraceVerified).toBe(true)

    const ambigHomeowner = report.httpScenarios.find(
      (s) => s.id === '18b-ambiguous-topology-homeowner-fail-closed',
    )
    expect(ambigHomeowner?.httpStatus).toBe(409)
    expect(ambigHomeowner?.problemCode).toBe('state.ambiguous')
    expect(ambigHomeowner?.substrateReadCount).toBe(0)
    expect(ambigHomeowner?.auditTraceVerified).toBe(true)

    expect(report.internalVerifications.map((v) => v.id)).toEqual([
      '14c-audit-fifo-replay',
      '14e-audit-post-read-recovery',
    ])

    const formatted = formatGarageHttpDemoReport(report)
    expect(formatted).toContain('GET /v1/garage/doors/{doorId}/state')
    expect(formatted).toContain('HTTP scenarios passed:')
    expect(formatted).toContain('Internal recovery verifications passed:')
    expect(formatted).toContain('contracts_valid=true')
    expect(formatted).toContain('zero_read_denials=true')
    expect(formatted).toContain('audit_traces_verified=true')
    expect(formatted).toContain('zero_actuation=true')
  })

  it('never reflects raw Home Assistant entity IDs or secret-shaped path segments in ProblemDetails.instance, HTTP responses, headers, or structured Winston logs', async () => {
    const logCapture = createLogCapture()
    const h = await createGovernedHarness({ logDestination: logCapture.stream })
    const baseUrl = h.controlPlane.url

    const haProbeIds = ['cover.main_garage_door', 'cover.garage_main'] as const
    const secretPathSentinels: readonly string[] = [
      ['gh', 'p_', 'S'.repeat(24)].join(''),
      ['sk', '-', 'T'.repeat(24)].join(''),
      [
        'Be',
        'arer ',
        'ey',
        'JhbGciOiJFZERTQSJ9',
        '.',
        'eyJzdWIiOiJ1c2VyOmF0dGFja2VyIn0',
        '.',
        'c2lnbmF0dXJlMTIzNA',
      ].join(''),
      ['SYNTH-PATH-SECRET-', '98765'].join(''),
    ]
    const allForbiddenValues: readonly string[] = [
      ...haProbeIds,
      ...secretPathSentinels,
      ...h.allSecrets,
    ]

    const probeRequests: Array<{
      readonly name: string
      readonly path: string
      readonly headers: Readonly<Record<string, string>>
      readonly expectedStatus: number
      readonly expectedInstance: string
      readonly expectedCode?: string
    }> = []

    for (const haId of haProbeIds) {
      probeRequests.push(
        {
          name: `auth-ha-${haId}`,
          path: `/v1/garage/doors/${encodeURIComponent(haId)}/state`,
          headers: { authorization: `Bearer ${h.tokens.homeowner}` },
          expectedStatus: 400,
          expectedInstance: '/v1/garage/doors/{doorId}/state',
          expectedCode: 'validation.invalid_input',
        },
        {
          name: `unauth-ha-${haId}`,
          path: `/v1/garage/doors/${encodeURIComponent(haId)}/state`,
          headers: {},
          expectedStatus: 401,
          expectedInstance: '/v1/garage/doors/{doorId}/state',
          expectedCode: 'authentication.required',
        },
        {
          name: `notfound-ha-${haId}`,
          path: `/v1/garage/doors/${encodeURIComponent(haId)}/close`,
          headers: { authorization: `Bearer ${h.tokens.homeowner}` },
          expectedStatus: 404,
          expectedInstance: '/v1/garage/doors/{doorId}/close',
        },
      )
    }

    for (let i = 0; i < secretPathSentinels.length; i += 1) {
      const sentinel = secretPathSentinels[i]!
      probeRequests.push(
        {
          name: `auth-secret-${i}`,
          path: `/v1/garage/doors/${encodeURIComponent(sentinel)}/state`,
          headers: { authorization: `Bearer ${h.tokens.homeowner}` },
          expectedStatus: 400,
          expectedInstance: '/v1/garage/doors/{doorId}/state',
          expectedCode: 'validation.invalid_input',
        },
        {
          name: `unauth-secret-${i}`,
          path: `/v1/garage/doors/${encodeURIComponent(sentinel)}/state`,
          headers: {},
          expectedStatus: 401,
          expectedInstance: '/v1/garage/doors/{doorId}/state',
          expectedCode: 'authentication.required',
        },
        {
          name: `notfound-secret-${i}`,
          path: `/v1/garage/doors/${encodeURIComponent(sentinel)}/close`,
          headers: { authorization: `Bearer ${h.tokens.homeowner}` },
          expectedStatus: 404,
          expectedInstance: '/v1/garage/doors/{doorId}/close',
        },
      )
    }

    for (const probe of probeRequests) {
      h.reader.reset()
      const res = await fetch(`${baseUrl}${probe.path}`, { headers: probe.headers })
      const responseBodyText = await res.text()
      const serializedHeaders = JSON.stringify(Object.fromEntries(res.headers.entries()))

      expect(res.status, probe.name).toBe(probe.expectedStatus)
      expect(res.headers.get('content-type'), probe.name).toContain('application/problem+json')
      expect(h.reader.getMetrics().totalStateReadCalls, probe.name).toBe(0)

      const parsed = JSON.parse(responseBodyText) as Record<string, unknown>
      expect(parsed['instance'], probe.name).toBe(probe.expectedInstance)
      if (probe.expectedCode !== undefined) {
        expect(parsed['code'], probe.name).toBe(probe.expectedCode)
      }

      for (const forbidden of allForbiddenValues) {
        expect(responseBodyText, `${probe.name} body`).not.toContain(forbidden)
        expect(serializedHeaders, `${probe.name} headers`).not.toContain(forbidden)
      }
    }

    // Close control plane cleanly so Winston flushes all buffered request-completion/rejection logs.
    await h.controlPlane.close('log_capture_flush')

    const rawLogs = logCapture.raw()
    const records = logCapture.records()
    expect(records.length).toBeGreaterThan(0)

    const completedLogs = records.filter((r) => r['message'] === 'http.request.completed')
    expect(completedLogs.length).toBeGreaterThanOrEqual(probeRequests.length)
    expect(completedLogs.some((r) => r['url'] === '/v1/garage/doors/{doorId}/state')).toBe(true)
    expect(completedLogs.some((r) => r['url'] === '/v1/garage/doors/{doorId}/close')).toBe(true)

    for (const forbidden of allForbiddenValues) {
      expect(rawLogs, 'Winston raw logs').not.toContain(forbidden)
      expect(rawLogs, 'Winston raw logs (encoded)').not.toContain(encodeURIComponent(forbidden))
    }
  })

  it('fails closed on ambiguous garage-door topology (multiple equal primary entities without primary_entity_id) with non-disclosing 403 for unauthorized callers and 409 state.ambiguous with ZERO reads for authorized callers', async () => {
    const h = await createGovernedHarness()
    const baseUrl = h.controlPlane.url

    const forbiddenCandidateDisclosures: readonly string[] = [
      'cover.ambiguous_garage_a',
      'cover.ambiguous_garage_b',
      'entity:garage-ambiguous-cover-a',
      'entity:garage-ambiguous-cover-b',
      ...h.allSecrets,
    ]

    // 1. Unauthorized user:neighbor receives uniform non-disclosing 403 indistinguishable from door:garage-main & door:nonexistent, with ZERO reads
    h.reader.reset()
    const corrBaseline = 'corr-ambig-neighbor-baseline'
    const baselineRes = await fetch(`${baseUrl}/v1/garage/doors/door:nonexistent/state`, {
      headers: {
        authorization: `Bearer ${h.tokens.neighbor}`,
        'x-correlation-id': corrBaseline,
      },
    })
    const baselineProb = (await baselineRes.json()) as ProblemDetailsT

    h.reader.reset()
    const corrNeighbor = 'corr-ambig-neighbor-denied'
    const neighborRes = await fetch(`${baseUrl}/v1/garage/doors/door:garage-ambiguous/state`, {
      headers: {
        authorization: `Bearer ${h.tokens.neighbor}`,
        'x-correlation-id': corrNeighbor,
      },
    })
    const neighborText = await neighborRes.text()
    expect(neighborRes.status).toBe(403)
    expect(neighborRes.headers.get('content-type')).toContain('application/problem+json')
    expect(h.reader.getMetrics().totalStateReadCalls).toBe(0)
    for (const sentinel of forbiddenCandidateDisclosures) {
      expect(neighborText).not.toContain(sentinel)
    }

    const neighborProb = JSON.parse(neighborText) as ProblemDetailsT
    expect(ProblemDetails.safeParse(neighborProb).success).toBe(true)
    expect(neighborProb.code).toBe('authorization.denied')
    expect(neighborProb.title).toBe(baselineProb.title)
    expect(neighborProb.detail).toBe(baselineProb.detail)
    expect(neighborProb.type).toBe(baselineProb.type)
    expect(neighborProb.instance).toBe('/v1/garage/doors/{doorId}/state')

    const neighborTrace = await h.controlPlane.auditSink.queryByCorrelationId(corrNeighbor)
    assertCausalAuditChain(neighborTrace, corrNeighbor, [
      'household.authn.succeeded',
      'household.authz.decided',
    ])
    expect(neighborTrace[1]?.outcome).toBe('denied')

    // 2. Authorized user:homeowner AND delegated agent:home-status fail closed with 409 state.ambiguous,
    //    ZERO sensor reads (never guessing `known:closed`!), zero candidate/substrate disclosure, and complete causal trace.
    const authorizedCallers: ReadonlyArray<{
      readonly label: string
      readonly bearerJws: string
      readonly expectedSub: string
      readonly expectedType: 'user' | 'agent'
    }> = [
      {
        label: 'homeowner',
        bearerJws: h.tokens.homeowner,
        expectedSub: 'user:homeowner',
        expectedType: 'user',
      },
      {
        label: 'delegated-agent',
        bearerJws: h.tokens.delegatedAgentForHomeowner,
        expectedSub: 'agent:home-status',
        expectedType: 'agent',
      },
    ]

    for (const caller of authorizedCallers) {
      h.reader.reset()
      const corrId = `corr-ambig-authorized-${caller.label}`
      const res = await fetch(`${baseUrl}/v1/garage/doors/door:garage-ambiguous/state`, {
        headers: {
          authorization: `Bearer ${caller.bearerJws}`,
          'x-correlation-id': corrId,
        },
      })
      const responseText = await res.text()
      expect(res.status, caller.label).toBe(409)
      expect(res.headers.get('content-type'), caller.label).toContain('application/problem+json')
      expect(h.reader.getMetrics().totalStateReadCalls, caller.label).toBe(0)
      expect(h.reader.getMetrics().getHealthCalls, caller.label).toBe(0)

      for (const sentinel of forbiddenCandidateDisclosures) {
        expect(responseText, caller.label).not.toContain(sentinel)
      }
      expect(responseText, caller.label).not.toContain('"closed"')
      expect(responseText, caller.label).not.toContain('"known"')

      const prob = JSON.parse(responseText) as ProblemDetailsT
      expect(ProblemDetails.safeParse(prob).success, caller.label).toBe(true)
      expect(prob.code, caller.label).toBe('state.ambiguous')
      expect(GetGarageDoorState.errorResponses).toContain(prob.code)
      expect(prob.instance, caller.label).toBe('/v1/garage/doors/{doorId}/state')
      expect(prob.correlation_id, caller.label).toBe(corrId)

      const trace = await h.controlPlane.auditSink.queryByCorrelationId(corrId)
      assertNoSubstrateOrSecretLeak(JSON.stringify(trace), h.allSecrets)
      assertCausalAuditChain(trace, corrId, [
        'household.authn.succeeded',
        'household.authz.decided',
        'household.authz.binding_failure',
      ])
      expect(trace.every((evt) => evt.principal.sub === caller.expectedSub)).toBe(true)
      expect(trace.every((evt) => evt.principal.principal_type === caller.expectedType)).toBe(true)
      if (
        trace[1]?.event_type === 'household.authz.decided' &&
        trace[2]?.event_type === 'household.authz.binding_failure'
      ) {
        expect(trace[1].outcome).toBe('permitted')
        expect(trace[2].decision_id).toBe(trace[1].decision_id)
        expect(trace[2].mismatch_kind).toBe('resource_id')
        expect(trace[2].expected_resource_id).toBe('door:garage-ambiguous')
        expect(trace[2].observed_resource_id).toBe('door:garage-ambiguous')
      }
    }
  })

  it('rejects PlatformResourceId-shaped aliases and non-device canonical IDs (home/area/entity) with ZERO reads and no redirect (N6)', async () => {
    const aliasTopology = parseHouseholdTopology({
      schema_version: TOPOLOGY_SCHEMA_VERSION,
      homes: [
        {
          id: 'home:primary',
          name: 'Primary Residence',
          aliases: ['home'],
          sensitivity: 'household-sensitive',
        },
      ],
      areas: [
        {
          id: 'area:garage',
          home_id: 'home:primary',
          name: 'Garage',
          aliases: [],
          sensitivity: 'household-sensitive',
          substrate_area_id: 'ha_area_garage',
        },
      ],
      devices: [
        {
          id: 'door:garage-main',
          home_id: 'home:primary',
          area_id: 'area:garage',
          name: 'Main Garage Door',
          // PlatformResourceId-shaped alias MUST NEVER be resolved on canonical-ID-only route!
          aliases: ['door:alias-garage', 'garage door'],
          capability_class: 'capability:garage_door',
          sensitivity: 'household-sensitive',
          primary_entity_id: 'entity:garage-main-cover',
          entity_ids: ['entity:garage-main-cover', 'entity:garage-main-contact'],
          substrate_device_id: 'ha_dev_garage_main',
        },
      ],
      entities: [
        {
          id: 'entity:garage-main-cover',
          home_id: 'home:primary',
          area_id: 'area:garage',
          device_id: 'door:garage-main',
          name: 'Main Garage Door Cover',
          aliases: [],
          capability_class: 'capability:garage_door',
          sensitivity: 'household-sensitive',
          substrate_entity_id: 'cover.main_garage_door',
          role: 'primary',
          priority: 0,
        },
        {
          id: 'entity:garage-main-contact',
          home_id: 'home:primary',
          area_id: 'area:garage',
          device_id: 'door:garage-main',
          name: 'Main Garage Door Contact Sensor',
          aliases: [],
          capability_class: 'capability:garage_door',
          sensitivity: 'household-sensitive',
          substrate_entity_id: 'binary_sensor.main_garage_door_contact',
          role: 'sensor',
          priority: 10,
        },
      ],
    })

    const h = await createGovernedHarness({ topology: aliasTopology })

    for (const nonCanonicalDoorTarget of [
      'door:alias-garage',
      'home:primary',
      'area:garage',
      'entity:garage-main-cover',
    ] as const) {
      h.reader.reset()
      const res = await fetch(
        `${h.controlPlane.url}/v1/garage/doors/${nonCanonicalDoorTarget}/state`,
        {
          headers: { authorization: `Bearer ${h.tokens.homeowner}` },
        },
      )
      expect(res.status, nonCanonicalDoorTarget).toBe(403)
      expect(h.reader.getMetrics().totalStateReadCalls, nonCanonicalDoorTarget).toBe(0)
      const prob = (await res.json()) as ProblemDetailsT
      expect(prob.code).toBe('authorization.denied')
    }
  })

  it('isolates concurrent HTTP requests sharing identical x-request-id across principals and retries with zero 500s and zero duplicate authz audit events (B1, N6)', async () => {
    // Wrap OpenFGA reference adapter with staggered async latency so concurrent
    // requests sharing identical `x-request-id` genuinely overlap inside `authorize()`.
    let callIdx = 0
    const createAsyncStaggeredPort = (
      auditRecorder: AuthorizationAuditRecorder,
    ): HouseholdAuthorizationPort => {
      const inner = new OpenFgaReferenceAuthorizationAdapter({
        auditRecorder,
        tuples: HOUSEHOLD_GARAGE_FIXTURE_TUPLES,
        clock: () => new Date('2026-08-06T12:00:10.000Z'),
      })
      return {
        configured: inner.configured,
        policyModelVersion: inner.policyModelVersion,
        unresolvedDecisions: inner.unresolvedDecisions,
        async authorize(request): Promise<AuthorizationDecisionT> {
          const delayMs = callIdx % 2 === 0 ? 35 : 5
          callIdx += 1
          await new Promise<void>((resolveDelay) => setTimeout(resolveDelay, delayMs))
          return inner.authorize(request)
        },
      }
    }

    const h = await createGovernedHarness({
      authorization: { kind: 'custom', port: createAsyncStaggeredPort },
    })
    const baseUrl = h.controlPlane.url

    // 1. Cross-principal concurrency sharing identical x-request-id
    const sharedReqId = 'req-dup-concurrent-cross-1'
    const [homeownerRes, neighborRes, agentRes] = await Promise.all([
      fetch(`${baseUrl}/v1/garage/doors/door:garage-main/state`, {
        headers: {
          authorization: `Bearer ${h.tokens.homeowner}`,
          'x-request-id': sharedReqId,
          'x-correlation-id': 'corr-concurrent-homeowner',
        },
      }),
      fetch(`${baseUrl}/v1/garage/doors/door:garage-main/state`, {
        headers: {
          authorization: `Bearer ${h.tokens.neighbor}`,
          'x-request-id': sharedReqId,
          'x-correlation-id': 'corr-concurrent-neighbor',
        },
      }),
      fetch(`${baseUrl}/v1/garage/doors/door:garage-main/state`, {
        headers: {
          authorization: `Bearer ${h.tokens.delegatedAgentForHomeowner}`,
          'x-request-id': sharedReqId,
          'x-correlation-id': 'corr-concurrent-agent',
        },
      }),
    ])

    expect(homeownerRes.status).toBe(200)
    expect(neighborRes.status).toBe(403)
    expect(agentRes.status).toBe(200)

    const ownerEvents = await h.controlPlane.auditSink.queryByCorrelationId(
      'corr-concurrent-homeowner',
    )
    const neighborEvents = await h.controlPlane.auditSink.queryByCorrelationId(
      'corr-concurrent-neighbor',
    )
    const agentEvents = await h.controlPlane.auditSink.queryByCorrelationId('corr-concurrent-agent')

    assertCausalAuditChain(ownerEvents, 'corr-concurrent-homeowner', [
      'household.authn.succeeded',
      'household.authz.decided',
      'household.state.read',
    ])
    assertCausalAuditChain(neighborEvents, 'corr-concurrent-neighbor', [
      'household.authn.succeeded',
      'household.authz.decided',
    ])
    assertCausalAuditChain(agentEvents, 'corr-concurrent-agent', [
      'household.authn.succeeded',
      'household.authz.decided',
      'household.state.read',
    ])
    expect(ownerEvents.every((e) => e.principal.sub === 'user:homeowner')).toBe(true)
    expect(neighborEvents.every((e) => e.principal.sub === 'user:neighbor')).toBe(true)
    expect(agentEvents.every((e) => e.principal.sub === 'agent:home-status')).toBe(true)

    // 2. Same-principal concurrent retries sharing identical x-request-id -> zero duplicate authz events
    const sharedRetryReqId = 'req-dup-concurrent-retry-1'
    const retryCorrIds = ['corr-retry-1', 'corr-retry-2', 'corr-retry-3'] as const
    const retryResponses = await Promise.all(
      retryCorrIds.map((corrId) =>
        fetch(`${baseUrl}/v1/garage/doors/door:garage-main/state`, {
          headers: {
            authorization: `Bearer ${h.tokens.homeowner}`,
            'x-request-id': sharedRetryReqId,
            'x-correlation-id': corrId,
          },
        }),
      ),
    )

    for (const r of retryResponses) {
      expect(r.status).toBe(200)
    }
    for (const corrId of retryCorrIds) {
      const events = await h.controlPlane.auditSink.queryByCorrelationId(corrId)
      expect(events.filter((e) => e.event_type === 'household.authz.decided')).toHaveLength(1)
      assertCausalAuditChain(events, corrId, [
        'household.authn.succeeded',
        'household.authz.decided',
        'household.state.read',
      ])
    }
  })

  it('sanitizes secret-shaped x-correlation-id, x-request-id, and x-causation-id before authn/audit with zero secret echo and zero 500s (B2, N6)', async () => {
    const h = await createGovernedHarness()
    const baseUrl = h.controlPlane.url

    // Dynamically assemble secret-shaped probes so static secret scanners see zero literals.
    const secretProbes: readonly string[] = [
      ['gh', 'p_', 'A'.repeat(24)].join(''),
      ['sk', '-', 'B'.repeat(24)].join(''),
      [
        'ey',
        'JhbGciOiJFZERTQSJ9',
        '.',
        'eyJzdWIiOiJ1c2VyOmF0dGFja2VyIn0',
        '.',
        'c2lnbmF0dXJlMTIzNA',
      ].join(''),
    ]

    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

    for (const probe of secretProbes) {
      // 1. Unauthenticated request carrying secret-shaped correlation headers -> clean 401 + household.authn.failed
      h.reader.reset()
      const unauthRes = await fetch(`${baseUrl}/v1/garage/doors/door:garage-main/state`, {
        headers: {
          'x-correlation-id': probe,
          'x-request-id': probe,
          'x-causation-id': probe,
        },
      })
      const unauthText = await unauthRes.text()
      expect(unauthRes.status).toBe(401)
      expect(h.reader.getMetrics().totalStateReadCalls).toBe(0)
      expect(unauthText).not.toContain(probe)

      const echoedUnauthCorr = unauthRes.headers.get('x-correlation-id') ?? ''
      const echoedUnauthReq = unauthRes.headers.get('x-request-id') ?? ''
      expect(echoedUnauthCorr).toMatch(uuidRe)
      expect(echoedUnauthReq).toMatch(uuidRe)
      expect(echoedUnauthCorr).not.toBe(probe)

      const unauthProb = JSON.parse(unauthText) as ProblemDetailsT
      expect(ProblemDetails.safeParse(unauthProb).success).toBe(true)
      expect(unauthProb.code).toBe('authentication.required')
      expect(unauthProb.correlation_id).toBe(echoedUnauthCorr)

      const unauthEvents = await h.controlPlane.auditSink.queryByCorrelationId(echoedUnauthCorr)
      expect(JSON.stringify(unauthEvents)).not.toContain(probe)
      assertCausalAuditChain(unauthEvents, echoedUnauthCorr, ['household.authn.failed'])
      expect(unauthEvents[0]?.causation_id).toBeUndefined()

      // 2. Authenticated request carrying secret-shaped correlation headers -> clean 200 + 3-event trace
      const authRes = await fetch(`${baseUrl}/v1/garage/doors/door:garage-main/state`, {
        headers: {
          authorization: `Bearer ${h.tokens.homeowner}`,
          'x-correlation-id': probe,
          'x-request-id': probe,
          'x-causation-id': probe,
        },
      })
      const authText = await authRes.text()
      expect(authRes.status).toBe(200)
      expect(authText).not.toContain(probe)

      const echoedAuthCorr = authRes.headers.get('x-correlation-id') ?? ''
      const echoedAuthReq = authRes.headers.get('x-request-id') ?? ''
      expect(echoedAuthCorr).toMatch(uuidRe)
      expect(echoedAuthReq).toMatch(uuidRe)

      const authBody = JSON.parse(authText) as GarageDoorStateResourceResponseT
      expect(validateOperationResponse(GetGarageDoorState, authBody).ok).toBe(true)
      expect(authBody.meta.correlation_id).toBe(echoedAuthCorr)
      expect(authBody.meta.request_id).toBe(echoedAuthReq)

      const authEvents = await h.controlPlane.auditSink.queryByCorrelationId(echoedAuthCorr)
      expect(JSON.stringify(authEvents)).not.toContain(probe)
      assertCausalAuditChain(authEvents, echoedAuthCorr, [
        'household.authn.succeeded',
        'household.authz.decided',
        'household.state.read',
      ])
      expect(authEvents[0]?.causation_id).toBeUndefined()
    }
  })

  it('enforces strict half-open permit expiry (expires_at <= now), decision correlation binding, and FailClosedHouseholdAuthorizationPort causal chaining (N2, N3)', async () => {
    // 1. N2a: Permit with expires_at === now MUST fail closed with binding_failure (decision_expired) & ZERO reads
    const createEqualExpiryPort = (
      auditRecorder: AuthorizationAuditRecorder,
    ): HouseholdAuthorizationPort => ({
      configured: true,
      policyModelVersion: HOUSEHOLD_AUTHORIZATION_MODEL_VERSION,
      unresolvedDecisions: [],
      async authorize(request): Promise<AuthorizationDecisionT> {
        const nowIso = '2026-08-06T12:00:10.000Z'
        const decision = finalizeAuthorizationDecision({
          contract_id: AUTHORIZATION_DECISION_ID,
          contract_version: AUTHORIZATION_DECISION_VERSION,
          decision_id: `dec-eq-exp-${request.correlation.request_id}`,
          correlation: request.correlation,
          verdict: 'permit',
          deciding_control: 'authorization',
          reason_code: 'relationship_permitted',
          policy_model_version: HOUSEHOLD_AUTHORIZATION_MODEL_VERSION,
          decided_at: nowIso,
          expires_at: nowIso, // === now -> MUST fail closed under strict <= boundary!
        })
        await auditRecorder.recordDecision(buildAuthorizationAuditEntry(request, decision))
        return decision
      },
    })

    const eqExpHarness = await createGovernedHarness({
      authorization: { kind: 'custom', port: createEqualExpiryPort },
    })
    eqExpHarness.reader.reset()
    const corrEqExp = 'corr-n2-equal-expiry'
    const eqExpRes = await fetch(
      `${eqExpHarness.controlPlane.url}/v1/garage/doors/door:garage-main/state`,
      {
        headers: {
          authorization: `Bearer ${eqExpHarness.tokens.homeowner}`,
          'x-correlation-id': corrEqExp,
        },
      },
    )
    expect(eqExpRes.status).toBe(403)
    expect(eqExpHarness.reader.getMetrics().totalStateReadCalls).toBe(0)
    const eqExpProb = (await eqExpRes.json()) as ProblemDetailsT
    expect(eqExpProb.code).toBe('authorization.binding_failure')
    const eqExpEvents = await eqExpHarness.controlPlane.auditSink.queryByCorrelationId(corrEqExp)
    assertCausalAuditChain(eqExpEvents, corrEqExp, [
      'household.authn.succeeded',
      'household.authz.decided',
      'household.authz.binding_failure',
    ])
    if (eqExpEvents[2]?.event_type === 'household.authz.binding_failure') {
      expect(eqExpEvents[2].mismatch_kind).toBe('decision_expired')
    }

    // 2. N2b: Permit carrying mismatched decision.correlation.request_id MUST fail closed with binding_failure & ZERO reads
    const createMismatchedCorrPort = (
      auditRecorder: AuthorizationAuditRecorder,
    ): HouseholdAuthorizationPort => ({
      configured: true,
      policyModelVersion: HOUSEHOLD_AUTHORIZATION_MODEL_VERSION,
      unresolvedDecisions: [],
      async authorize(request): Promise<AuthorizationDecisionT> {
        const decision = finalizeAuthorizationDecision({
          contract_id: AUTHORIZATION_DECISION_ID,
          contract_version: AUTHORIZATION_DECISION_VERSION,
          decision_id: `dec-mismatch-${request.correlation.request_id}`,
          correlation: {
            request_id: 'req-different-other-request',
            correlation_id: request.correlation.correlation_id,
          },
          verdict: 'permit',
          deciding_control: 'authorization',
          reason_code: 'relationship_permitted',
          policy_model_version: HOUSEHOLD_AUTHORIZATION_MODEL_VERSION,
          decided_at: '2026-08-06T12:00:10.000Z',
          expires_at: '2026-08-06T12:05:10.000Z',
        })
        await auditRecorder.recordDecision(buildAuthorizationAuditEntry(request, decision))
        return decision
      },
    })

    const mismatchHarness = await createGovernedHarness({
      authorization: { kind: 'custom', port: createMismatchedCorrPort },
    })
    mismatchHarness.reader.reset()
    const corrMismatch = 'corr-n2-corr-mismatch'
    const mismatchRes = await fetch(
      `${mismatchHarness.controlPlane.url}/v1/garage/doors/door:garage-main/state`,
      {
        headers: {
          authorization: `Bearer ${mismatchHarness.tokens.homeowner}`,
          'x-correlation-id': corrMismatch,
        },
      },
    )
    expect(mismatchRes.status).toBe(403)
    expect(mismatchHarness.reader.getMetrics().totalStateReadCalls).toBe(0)
    const mismatchProb = (await mismatchRes.json()) as ProblemDetailsT
    expect(mismatchProb.code).toBe('authorization.binding_failure')
    const mismatchEvents =
      await mismatchHarness.controlPlane.auditSink.queryByCorrelationId(corrMismatch)
    assertCausalAuditChain(mismatchEvents, corrMismatch, [
      'household.authn.succeeded',
      'household.authz.decided',
      'household.authz.binding_failure',
    ])

    // 3. N3: Direct `FailClosedHouseholdAuthorizationPort` wired directly with a shared
    //    `BufferedHouseholdAuditSink` (without trace registry recorder) STILL produces an
    //    unbroken causal chain `authn.succeeded -> authz.decided -> degraded.refused`!
    const sharedPrimary = new InMemoryHouseholdAuditSink()
    const sharedBuffer = new InMemoryAuditBuffer()
    const sharedBufferedSink = new BufferedHouseholdAuditSink({
      primary: sharedPrimary,
      buffer: sharedBuffer,
    })
    const directFailClosedPort = new FailClosedHouseholdAuthorizationPort(
      new InMemoryAuditPort(),
      sharedBufferedSink,
    )
    const directFcHarness = await createGovernedHarness({
      authorization: { kind: 'custom', port: directFailClosedPort },
      auditSink: sharedBufferedSink,
    })
    directFcHarness.reader.reset()
    const corrN3 = 'corr-n3-direct-fail-closed'
    const n3Res = await fetch(
      `${directFcHarness.controlPlane.url}/v1/garage/doors/door:garage-main/state`,
      {
        headers: {
          authorization: `Bearer ${directFcHarness.tokens.homeowner}`,
          'x-correlation-id': corrN3,
        },
      },
    )
    expect(n3Res.status).toBe(503)
    expect(directFcHarness.reader.getMetrics().totalStateReadCalls).toBe(0)
    const n3Events = await sharedBufferedSink.queryByCorrelationId(corrN3)
    assertCausalAuditChain(n3Events, corrN3, [
      'household.authn.succeeded',
      'household.authz.decided',
      'household.degraded.refused',
    ])
  })

  it('executes the built dist/garage-api/garage-http-demo.js CLI cleanly in human and --json modes', async () => {
    const here = dirname(fileURLToPath(import.meta.url))
    const demoPath = resolve(here, '..', '..', 'dist', 'garage-api', 'garage-http-demo.js')
    expect(existsSync(demoPath), 'dist/garage-api/garage-http-demo.js must be built').toBe(true)

    const runCli = (
      args: readonly string[],
    ): Promise<{
      readonly exitCode: number | null
      readonly stdout: string
      readonly stderr: string
    }> =>
      new Promise((resolvePromise, rejectPromise) => {
        const child = spawn(process.execPath, [demoPath, ...args], {
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        let stdout = ''
        let stderr = ''
        child.stdout.on('data', (chunk: Buffer) => {
          stdout += chunk.toString('utf8')
        })
        child.stderr.on('data', (chunk: Buffer) => {
          stderr += chunk.toString('utf8')
        })
        const timer = setTimeout(() => {
          child.kill('SIGKILL')
          rejectPromise(new Error(`Demo CLI timed out: stderr=${stderr}`))
        }, 15_000)
        child.once('exit', (exitCode) => {
          clearTimeout(timer)
          resolvePromise({ exitCode, stdout, stderr })
        })
      })

    const human = await runCli([])
    expect(human.exitCode).toBe(0)
    expect(human.stderr).toBe('')
    expect(human.stdout).toContain('GET /v1/garage/doors/{doorId}/state')
    expect(human.stdout).toContain('HTTP scenarios passed:')
    expect(human.stdout).toContain('Internal recovery verifications passed:')
    expect(human.stdout).toContain('contracts_valid=true')
    expect(human.stdout).toContain('zero_read_denials=true')
    expect(human.stdout).toContain('audit_traces_verified=true')

    const jsonRes = await runCli(['--json'])
    expect(jsonRes.exitCode).toBe(0)
    expect(jsonRes.stderr).toBe('')
    const parsed = JSON.parse(jsonRes.stdout) as {
      readonly allPassed: boolean
      readonly allAuditTracesVerified: boolean
      readonly totalHttpScenarios: number
      readonly passedHttpScenarios: number
      readonly totalInternalVerifications: number
      readonly passedInternalVerifications: number
    }
    expect(parsed.allPassed).toBe(true)
    expect(parsed.allAuditTracesVerified).toBe(true)
    expect(parsed.passedHttpScenarios).toBe(parsed.totalHttpScenarios)
    expect(parsed.passedInternalVerifications).toBe(parsed.totalInternalVerifications)
  })
})
