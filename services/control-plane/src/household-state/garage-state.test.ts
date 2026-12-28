import 'reflect-metadata'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { NestFactory } from '@nestjs/core'
import {
  GarageDoorStateOutcome,
  GarageDoorStateResourceResponse,
  HouseholdStateContract,
  ProblemDetails,
  type HouseholdResourceRefT,
} from '@secure-home/contracts'
import { afterEach, describe, expect, it } from 'vitest'

import { InMemoryAuditPort } from '../audit/index.js'
import { FailClosedAuthorizationPort } from '../authorization/index.js'
import { parseControlPlaneConfig } from '../config/index.js'
import { HealthService } from '../health/index.js'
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
import { UnconfiguredIdentityBoundary } from '../identity/index.js'
import { CONTROL_PLANE_TOKENS } from '../tokens.js'
import {
  MULTI_GARAGE_HOUSEHOLD_TOPOLOGY,
  parseHouseholdTopology,
  PUBLIC_RESOURCE_NOT_FOUND_DETAIL,
  SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY,
  SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY_INPUT,
} from '../topology/index.js'
import {
  buildGarageDoorStateResourceResponse,
  formatDeterministicGarageDoorAnswer,
  GARAGE_DOOR_CAPABILITY_CLASS,
  GarageDoorStateService,
  TopologyBackedHouseholdStateBoundary,
  type GarageDoorStateQueryResult,
} from './garage-door-state.service.js'
import {
  formatGarageStateDemoReport,
  runGarageStateOfflineDemo,
  type GarageStateOfflineDemoReport,
} from './garage-state-demo.js'
import { HouseholdStateModule } from './household-state.module.js'
import {
  UnconfiguredHouseholdStateBoundary,
  type HouseholdStateBoundaryPort,
} from './household-state.port.js'

const here = dirname(fileURLToPath(import.meta.url))
const packageRoot = resolve(here, '..', '..')

const READ_ONLY_COMMAND_SET: ReadonlySet<string> = new Set(READ_ONLY_HA_COMMAND_TYPES)

const RAW_SUBSTRATE_IDS = [
  'cover.main_garage_door',
  'binary_sensor.main_garage_door_contact',
  'cover.left_garage_door',
  'binary_sensor.left_garage_door_contact',
  'cover.right_garage_door',
  'binary_sensor.right_garage_door_contact',
] as const

const activeClients: ReadOnlyHomeAssistantClient[] = []
const activeServers: FakeHomeAssistantServer[] = []

afterEach(async () => {
  while (activeClients.length > 0) {
    const client = activeClients.pop()
    if (client !== undefined) {
      await client.close()
    }
  }
  while (activeServers.length > 0) {
    const server = activeServers.pop()
    if (server !== undefined) {
      await server.stop()
    }
  }
})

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
  return new Promise<void>((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => {
      unsubscribe()
      rejectPromise(
        new Error(
          `Timed out waiting for connection state "${target}" (current="${client.getHealth().state}")`,
        ),
      )
    }, timeoutMs)
    const unsubscribe = client.onConnectionStateChanged((next) => {
      if (next === target) {
        clearTimeout(timer)
        unsubscribe()
        resolvePromise()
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
  const waiter = new Promise<HaStateChangeNotification>((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => {
      unsubscribe()
      rejectPromise(new Error(`Timed out waiting for state_changed on ${entityId}`))
    }, 3_000)
    const unsubscribe = client.onStateChanged((event) => {
      const matched =
        event.entityId === entityId &&
        (nextState === null
          ? event.current === undefined
          : event.current?.state.state === nextState.state &&
            event.current.observedAt === nextState.last_updated)
      if (matched) {
        clearTimeout(timer)
        unsubscribe()
        resolvePromise(event)
      }
    })
  })
  server.pushStateChange(entityId, nextState, timeFiredIso)
  await waiter
}

function assertZeroSubstrateLeakage(result: GarageDoorStateQueryResult): void {
  const serialized = JSON.stringify(result)
  for (const rawId of RAW_SUBSTRATE_IDS) {
    expect(serialized, `serialized result leaked substrate id ${rawId}`).not.toContain(rawId)
  }
}

function assertValidV2StateEnvelope(
  result: GarageDoorStateQueryResult,
  generatedAtIso: string,
): void {
  expect(result.kind).toBe('state')
  if (result.kind !== 'state') return
  const parsedContract = HouseholdStateContract.parse(result.contract)
  expect(parsedContract.contract_version).toBe('2.0.0')
  expect(() => GarageDoorStateOutcome.parse(result.state)).not.toThrow()
  const envelope = buildGarageDoorStateResourceResponse(result, {
    requestId: 'req-test-v2-check',
    correlationId: 'corr-test-v2-check',
    generatedAt: generatedAtIso,
  })
  expect(() => GarageDoorStateResourceResponse.parse(envelope)).not.toThrow()
  expect(envelope.meta.schema_version).toBe('2.0.0')
}

async function createOfflineHarness(options?: {
  readonly initialStates?: readonly HaEntityState[]
  readonly initialNowIso?: string
  readonly maxAgeSeconds?: number
}) {
  const ephemeralAuth = `test-garage-state-${randomBytes(12).toString('hex')}`
  const initialTs = '2026-12-28T10:00:00.000Z'
  let currentTimeMs = Date.parse(options?.initialNowIso ?? '2026-12-28T10:00:15.000Z')
  const now = (): Date => new Date(currentTimeMs)

  const server = new FakeHomeAssistantServer({
    acceptedTokens: [ephemeralAuth],
    haVersion: '2026.12.0-test',
    initialStates: options?.initialStates ?? [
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
    ],
  })
  activeServers.push(server)
  const { url } = await server.start()

  const client = new ReadOnlyHomeAssistantClient({
    config: {
      url,
      credential: new HomeAssistantCredentialBox(ephemeralAuth),
      maxAgeSeconds: options?.maxAgeSeconds ?? 60,
      autoReconnect: true,
      reconnectBaseDelayMs: 25,
      reconnectMaxDelayMs: 50,
    },
    now,
  })
  activeClients.push(client)
  await client.connect()

  const singleBoundary = new TopologyBackedHouseholdStateBoundary({
    topology: SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY,
    reader: client,
    now,
  })
  const multiBoundary = new TopologyBackedHouseholdStateBoundary({
    topology: MULTI_GARAGE_HOUSEHOLD_TOPOLOGY,
    reader: client,
    now,
  })

  return {
    server,
    client,
    singleBoundary,
    multiBoundary,
    now,
    setNow(iso: string): void {
      currentTimeMs = Date.parse(iso)
    },
  }
}

describe('topology-backed garage-door state normalization (Issue #31)', () => {
  it('resolves all 7 garage-door states, orthogonal freshness, timestamps, and canonical provenance with zero substrate leakage', async () => {
    const harness = await createOfflineHarness()
    const { server, client, singleBoundary } = harness

    // 1. closed (fresh) — via alias, name, and canonical ID
    const freshClosed = singleBoundary.readGarageDoorByReference('   GARAGE   Door  ')
    expect(freshClosed.kind).toBe('state')
    assertZeroSubstrateLeakage(freshClosed)
    assertValidV2StateEnvelope(freshClosed, harness.now().toISOString())
    if (freshClosed.kind === 'state') {
      expect(() => HouseholdStateContract.parse(freshClosed.contract)).not.toThrow()
      expect(() => GarageDoorStateOutcome.parse(freshClosed.state)).not.toThrow()
      expect(freshClosed.state.outcome).toBe('known')
      if (freshClosed.state.outcome === 'known') {
        expect(freshClosed.state.value.position).toBe('closed')
        expect(freshClosed.state.freshness.status).toBe('fresh')
        expect(freshClosed.state.freshness.observed_at).toBe('2026-12-28T10:00:00.000Z')
        expect(freshClosed.state.freshness.received_at).toBe('2026-12-28T10:00:15.000Z')
        expect(freshClosed.state.freshness.max_age_seconds).toBe(60)
      }
      expect(freshClosed.warnings).toEqual([])
      expect(freshClosed.problem).toBeUndefined()
      expect(freshClosed.answer.confirmedClosed).toBe(true)
      expect(freshClosed.answer.status).toBe('confirmed_closed')
      expect(freshClosed.provenance).toMatchObject({
        deviceId: 'door:garage-main',
        primaryEntityId: 'entity:garage-main-cover',
        matchedBy: 'alias',
        adapterDependency: HA_READONLY_ADAPTER_DEPENDENCY,
        connectionState: 'connected',
        boundSourceCount: 2,
        missingSourceCount: 0,
      })
      expect(freshClosed.provenance.sourceEntities.map((s) => s.entityId)).toEqual([
        'entity:garage-main-cover',
        'entity:garage-main-contact',
      ])
      expect(freshClosed.provenance.sourceEntities.every((s) => s.hasCachedReading)).toBe(true)
    }

    // Read by canonical ID
    const byId = singleBoundary.readGarageDoorById('door:garage-main')
    expect(byId.kind).toBe('state')
    if (byId.kind === 'state') {
      expect(byId.provenance.matchedBy).toBe('canonical_id')
      expect(byId.answer.confirmedClosed).toBe(true)
    }

    // 2. closed (stale) — advancing clock past 60s budget
    harness.setNow('2026-12-28T10:01:00.000Z')
    const boundaryFresh = singleBoundary.readGarageDoorByReference('garage door')
    expect(boundaryFresh.kind === 'state' && boundaryFresh.state.outcome === 'known').toBe(true)
    if (boundaryFresh.kind === 'state' && boundaryFresh.state.outcome === 'known') {
      expect(boundaryFresh.state.freshness.status).toBe('fresh')
    }

    harness.setNow('2026-12-28T10:01:01.000Z')
    const staleClosed = singleBoundary.readGarageDoorByReference({
      reference: 'garage door',
      treatStaleAsProblem: true,
      correlation: { correlationId: 'corr-stale-1' },
    })
    expect(staleClosed.kind).toBe('state')
    assertZeroSubstrateLeakage(staleClosed)
    assertValidV2StateEnvelope(staleClosed, harness.now().toISOString())
    if (staleClosed.kind === 'state') {
      expect(staleClosed.state.outcome).toBe('known')
      if (staleClosed.state.outcome === 'known') {
        expect(staleClosed.state.value.position).toBe('closed')
        expect(staleClosed.state.freshness.status).toBe('stale')
        expect(staleClosed.state.freshness.observed_at).toBe('2026-12-28T10:00:00.000Z')
      }
      expect(staleClosed.warnings.map((w) => w.code)).toEqual(['freshness.stale'])
      expect(staleClosed.problem?.code).toBe('state.stale')
      expect(staleClosed.problem?.correlation_id).toBe('corr-stale-1')
      expect(staleClosed.answer.confirmedClosed).toBe(false)
      expect(staleClosed.answer.status).toBe('stale_closed_unconfirmed')
      expect(staleClosed.answer.summary).toContain('stale')
      expect(staleClosed.answer.summary).toContain('cannot be confirmed')
    }

    // 3-6. open, opening, closing, stopped_or_partial (partial current_position & stopped)
    const transitions = [
      {
        ts: '2026-12-28T10:02:00.000Z',
        nowIso: '2026-12-28T10:02:05.000Z',
        coverState: 'open',
        coverAttrs: { device_class: 'garage', current_position: 100 },
        contactState: 'on',
        expectedPosition: 'open',
      },
      {
        ts: '2026-12-28T10:02:10.000Z',
        nowIso: '2026-12-28T10:02:15.000Z',
        coverState: 'opening',
        coverAttrs: { device_class: 'garage' },
        contactState: 'on',
        expectedPosition: 'opening',
      },
      {
        ts: '2026-12-28T10:02:20.000Z',
        nowIso: '2026-12-28T10:02:25.000Z',
        coverState: 'closing',
        coverAttrs: { device_class: 'garage' },
        contactState: 'on',
        expectedPosition: 'closing',
      },
      {
        ts: '2026-12-28T10:02:30.000Z',
        nowIso: '2026-12-28T10:02:35.000Z',
        coverState: 'open',
        coverAttrs: { device_class: 'garage', current_position: 45 },
        contactState: 'on',
        expectedPosition: 'stopped_or_partial',
      },
      {
        ts: '2026-12-28T10:02:40.000Z',
        nowIso: '2026-12-28T10:02:45.000Z',
        coverState: 'stopped',
        coverAttrs: { device_class: 'garage' },
        contactState: 'on',
        expectedPosition: 'stopped_or_partial',
      },
      {
        ts: '2026-12-28T10:02:50.000Z',
        nowIso: '2026-12-28T10:02:55.000Z',
        coverState: 'partial',
        coverAttrs: { device_class: 'garage' },
        contactState: 'on',
        expectedPosition: 'stopped_or_partial',
      },
    ] as const

    for (const step of transitions) {
      harness.setNow(step.nowIso)
      await pushAndWait(
        server,
        client,
        'cover.main_garage_door',
        makeHaState('cover.main_garage_door', step.coverState, step.ts, step.coverAttrs),
        step.ts,
      )
      await pushAndWait(
        server,
        client,
        'binary_sensor.main_garage_door_contact',
        makeHaState('binary_sensor.main_garage_door_contact', step.contactState, step.ts, {
          device_class: 'garage_door',
        }),
        step.ts,
      )
      const res = singleBoundary.readGarageDoorByReference('garage door')
      assertZeroSubstrateLeakage(res)
      assertValidV2StateEnvelope(res, step.nowIso)
      expect(res.kind).toBe('state')
      if (res.kind === 'state') {
        expect(res.state.outcome).toBe('known')
        if (res.state.outcome === 'known') {
          expect(res.state.value.position).toBe(step.expectedPosition)
          expect(res.state.freshness.status).toBe('fresh')
          expect(res.state.freshness.observed_at).toBe(step.ts)
          expect(res.state.freshness.received_at).toBe(step.nowIso)
        }
        expect(res.answer.confirmedClosed).toBe(false)
        expect(res.answer.status).toBe('not_closed')
        expect(res.answer.summary).toContain('NOT closed')
        expect(res.answer.summary).toContain(step.expectedPosition)
      }
    }

    // 7. unknown (HA sensors indeterminate)
    {
      const ts = '2026-12-28T10:03:00.000Z'
      harness.setNow('2026-12-28T10:03:05.000Z')
      await pushAndWait(
        server,
        client,
        'cover.main_garage_door',
        makeHaState('cover.main_garage_door', 'unknown', ts, { device_class: 'garage' }),
        ts,
      )
      await pushAndWait(
        server,
        client,
        'binary_sensor.main_garage_door_contact',
        makeHaState('binary_sensor.main_garage_door_contact', 'unknown', ts, {
          device_class: 'garage_door',
        }),
        ts,
      )
      const res = singleBoundary.readGarageDoorByReference('garage door')
      assertZeroSubstrateLeakage(res)
      assertValidV2StateEnvelope(res, harness.now().toISOString())
      expect(res.kind).toBe('state')
      if (res.kind === 'state') {
        expect(res.state.outcome).toBe('unknown')
        if (res.state.outcome === 'unknown') {
          expect(res.state.reason_code).toBe('sensor_indeterminate')
          expect(res.state.last_known_observed_at).toBe('2026-12-28T10:02:50.000Z')
        }
        expect(res.warnings.map((w) => w.code)).toEqual(['state.unknown'])
        expect(res.problem?.code).toBe('state.unknown')
        expect(res.answer.confirmedClosed).toBe(false)
        expect(res.answer.status).toBe('unknown')
        expect(res.answer.summary).toContain('cannot confirm')
      }
    }

    // 8. unavailable (device offline)
    {
      const ts = '2026-12-28T10:03:20.000Z'
      harness.setNow('2026-12-28T10:03:25.000Z')
      await pushAndWait(
        server,
        client,
        'cover.main_garage_door',
        makeHaState('cover.main_garage_door', 'unavailable', ts, { device_class: 'garage' }),
        ts,
      )
      await pushAndWait(
        server,
        client,
        'binary_sensor.main_garage_door_contact',
        makeHaState('binary_sensor.main_garage_door_contact', 'unavailable', ts, {
          device_class: 'garage_door',
        }),
        ts,
      )
      const res = singleBoundary.readGarageDoorByReference('garage door')
      assertZeroSubstrateLeakage(res)
      assertValidV2StateEnvelope(res, harness.now().toISOString())
      expect(res.kind).toBe('state')
      if (res.kind === 'state') {
        expect(res.state.outcome).toBe('unavailable')
        if (res.state.outcome === 'unavailable') {
          expect(res.state.reason_code).toBe('device_offline')
          expect(res.state.unavailable_dependency).toBe(HA_READONLY_ADAPTER_DEPENDENCY)
        }
        expect(res.warnings.map((w) => w.code)).toEqual(['state.unavailable'])
        expect(res.problem?.code).toBe('state.unavailable')
        expect(res.answer.confirmedClosed).toBe(false)
        expect(res.answer.status).toBe('unavailable')
        expect(res.answer.summary).toContain(HA_READONLY_ADAPTER_DEPENDENCY)
      }
    }

    // Zero actuation commands sent on the wire across all interactions.
    const received = server.getReceivedCommandTypes()
    expect(received.length).toBeGreaterThan(0)
    expect(received.every((cmd) => READ_ONLY_COMMAND_SET.has(cmd))).toBe(true)
  })

  it('fails closed on missing/offline companion sensors, contradictory sensors, receipt-time future clock skew, and exact-microsecond ties, and recovers cleanly', async () => {
    const harness = await createOfflineHarness()
    const { server, client, singleBoundary } = harness

    // Missing companion sensor: contact deleted while cover says closed -> v2.0.0 unknown/sensor_indeterminate!
    {
      const ts = '2026-12-28T10:01:00.000Z'
      harness.setNow('2026-12-28T10:01:05.000Z')
      await pushAndWait(
        server,
        client,
        'cover.main_garage_door',
        makeHaState('cover.main_garage_door', 'closed', ts, {
          device_class: 'garage',
          current_position: 0,
        }),
        ts,
      )
      await pushAndWait(server, client, 'binary_sensor.main_garage_door_contact', null, ts)

      const res = singleBoundary.readGarageDoorByReference('garage door')
      assertZeroSubstrateLeakage(res)
      assertValidV2StateEnvelope(res, harness.now().toISOString())
      expect(res.kind).toBe('state')
      if (res.kind === 'state') {
        expect(res.state.outcome).toBe('unknown')
        if (res.state.outcome === 'unknown') {
          expect(res.state.reason_code).toBe('sensor_indeterminate')
          expect(res.state.last_known_observed_at).toBe(ts)
        }
        expect(res.warnings.map((w) => w.code)).toEqual(['state.unknown'])
        expect(res.problem?.code).toBe('state.unknown')
        expect(res.provenance.missingSourceCount).toBe(1)
        expect(res.answer.confirmedClosed).toBe(false)
        expect(res.answer.status).toBe('unknown')
      }
    }

    // Offline companion sensor: cover closed while contact unavailable -> v2.0.0 unavailable/device_offline!
    {
      const ts = '2026-12-28T10:01:10.000Z'
      harness.setNow('2026-12-28T10:01:15.000Z')
      await pushAndWait(
        server,
        client,
        'cover.main_garage_door',
        makeHaState('cover.main_garage_door', 'closed', ts, {
          device_class: 'garage',
          current_position: 0,
        }),
        ts,
      )
      await pushAndWait(
        server,
        client,
        'binary_sensor.main_garage_door_contact',
        makeHaState('binary_sensor.main_garage_door_contact', 'unavailable', ts, {
          device_class: 'garage_door',
        }),
        ts,
      )

      const res = singleBoundary.readGarageDoorByReference('garage door')
      assertZeroSubstrateLeakage(res)
      assertValidV2StateEnvelope(res, harness.now().toISOString())
      expect(res.kind).toBe('state')
      if (res.kind === 'state') {
        expect(res.state.outcome).toBe('unavailable')
        if (res.state.outcome === 'unavailable') {
          expect(res.state.reason_code).toBe('device_offline')
          expect(res.state.unavailable_dependency).toBe(HA_READONLY_ADAPTER_DEPENDENCY)
        }
        expect(res.warnings.map((w) => w.code)).toEqual(['state.unavailable'])
        expect(res.problem?.code).toBe('state.unavailable')
        expect(res.answer.confirmedClosed).toBe(false)
        expect(res.answer.status).toBe('unavailable')
      }
    }

    // Contradictory sensors: cover closed vs contact open -> v2.0.0 ambiguous/conflicting_sources
    {
      const ts = '2026-12-28T10:01:20.000Z'
      harness.setNow('2026-12-28T10:01:25.000Z')
      await pushAndWait(
        server,
        client,
        'cover.main_garage_door',
        makeHaState('cover.main_garage_door', 'closed', ts, {
          device_class: 'garage',
          current_position: 0,
        }),
        ts,
      )
      await pushAndWait(
        server,
        client,
        'binary_sensor.main_garage_door_contact',
        makeHaState('binary_sensor.main_garage_door_contact', 'on', ts, {
          device_class: 'garage_door',
        }),
        ts,
      )

      const res = singleBoundary.readGarageDoorByReference('garage door')
      assertZeroSubstrateLeakage(res)
      assertValidV2StateEnvelope(res, harness.now().toISOString())
      expect(res.kind).toBe('state')
      if (res.kind === 'state') {
        expect(res.state.outcome).toBe('ambiguous')
        if (res.state.outcome === 'ambiguous') {
          expect(res.state.reason_code).toBe('conflicting_sources')
          expect(res.state.candidate_states).toEqual(['open', 'closed'])
        }
        expect(res.warnings.map((w) => w.code)).toEqual(['state.ambiguous'])
        expect(res.problem?.code).toBe('state.ambiguous')
        expect(res.answer.confirmedClosed).toBe(false)
        expect(res.answer.summary).toContain('refusing to guess')
      }
    }

    // Contradictory sensors: cover partial (45) vs contact off (closed) -> ambiguous/conflicting_sources
    {
      const ts = '2026-12-28T10:01:30.000Z'
      harness.setNow('2026-12-28T10:01:35.000Z')
      await pushAndWait(
        server,
        client,
        'cover.main_garage_door',
        makeHaState('cover.main_garage_door', 'open', ts, {
          device_class: 'garage',
          current_position: 45,
        }),
        ts,
      )
      await pushAndWait(
        server,
        client,
        'binary_sensor.main_garage_door_contact',
        makeHaState('binary_sensor.main_garage_door_contact', 'off', ts, {
          device_class: 'garage_door',
        }),
        ts,
      )

      const res = singleBoundary.readGarageDoorByReference('garage door')
      assertValidV2StateEnvelope(res, harness.now().toISOString())
      expect(res.kind).toBe('state')
      if (res.kind === 'state') {
        expect(res.state.outcome).toBe('ambiguous')
        if (res.state.outcome === 'ambiguous') {
          expect(res.state.reason_code).toBe('conflicting_sources')
          expect(res.state.candidate_states).toEqual(['closed', 'stopped_or_partial'])
        }
        expect(res.answer.confirmedClosed).toBe(false)
      }
    }

    // Exact-microsecond conflicting tie at the same instant fails closed and exposes provenance flag
    {
      const tieTs = '2026-12-28T10:01:45.123456Z'
      harness.setNow('2026-12-28T10:01:46.000Z')
      await pushAndWait(
        server,
        client,
        'cover.main_garage_door',
        makeHaState('cover.main_garage_door', 'stopped', tieTs, {
          device_class: 'garage',
        }),
        tieTs,
      )
      const tieNotice = new Promise<HaStateChangeNotification>((resolvePromise, rejectPromise) => {
        const timer = setTimeout(() => {
          unsubscribe()
          rejectPromise(new Error('Timed out waiting for exact-microsecond conflicting tie event'))
        }, 3_000)
        const unsubscribe = client.onStateChanged((event) => {
          if (
            event.entityId === 'cover.main_garage_door' &&
            event.current?.conflictingTieAtSameInstant === true
          ) {
            clearTimeout(timer)
            unsubscribe()
            resolvePromise(event)
          }
        })
      })
      server.pushStateChange(
        'cover.main_garage_door',
        makeHaState('cover.main_garage_door', 'closed', tieTs, {
          device_class: 'garage',
          current_position: 0,
        }),
        tieTs,
      )
      await tieNotice

      const tieRes = singleBoundary.readGarageDoorByReference('garage door')
      assertZeroSubstrateLeakage(tieRes)
      assertValidV2StateEnvelope(tieRes, harness.now().toISOString())
      expect(tieRes.kind).toBe('state')
      if (tieRes.kind === 'state') {
        expect(tieRes.state.outcome).toBe('ambiguous')
        if (tieRes.state.outcome === 'ambiguous') {
          expect(tieRes.state.reason_code).toBe('conflicting_sources')
          expect(tieRes.state.candidate_states).toEqual(['closed', 'stopped_or_partial'])
        }
        expect(tieRes.provenance.sourceEntities[0]?.conflictingTieAtSameInstant).toBe(true)
        expect(tieRes.answer.confirmedClosed).toBe(false)
      }
    }

    // Future clock skew fail-closed (+10 minutes ahead of now), stays unknown even after clock catch-up,
    // and recovers cleanly once a genuinely new valid current-time reading arrives.
    {
      const skewedTs = '2026-12-28T10:15:00.000Z'
      harness.setNow('2026-12-28T10:02:00.000Z')
      await pushAndWait(
        server,
        client,
        'cover.main_garage_door',
        makeHaState('cover.main_garage_door', 'closed', skewedTs, {
          device_class: 'garage',
          current_position: 0,
        }),
        '2026-12-28T10:02:00.000Z',
      )
      await pushAndWait(
        server,
        client,
        'binary_sensor.main_garage_door_contact',
        makeHaState('binary_sensor.main_garage_door_contact', 'off', skewedTs, {
          device_class: 'garage_door',
        }),
        '2026-12-28T10:02:00.000Z',
      )

      const skewedRes = singleBoundary.readGarageDoorByReference('garage door')
      assertValidV2StateEnvelope(skewedRes, harness.now().toISOString())
      expect(skewedRes.kind).toBe('state')
      if (skewedRes.kind === 'state') {
        expect(skewedRes.state.outcome).toBe('unknown')
        if (skewedRes.state.outcome === 'unknown') {
          expect(skewedRes.state.reason_code).toBe('sensor_indeterminate')
          expect(skewedRes.state.last_known_observed_at).toBe('2026-12-28T10:01:45.123456Z')
        }
        expect(skewedRes.provenance.sourceEntities[0]?.untrustedFutureSkewAtReceipt).toBe(true)
        expect(skewedRes.answer.confirmedClosed).toBe(false)
      }

      // Advance local clock past skewedTs (clock catch-up): MUST NOT auto-promote to known/fresh!
      harness.setNow('2026-12-28T10:15:05.000Z')
      const caughtUpRes = singleBoundary.readGarageDoorByReference('garage door')
      assertValidV2StateEnvelope(caughtUpRes, harness.now().toISOString())
      expect(caughtUpRes.kind).toBe('state')
      if (caughtUpRes.kind === 'state') {
        expect(caughtUpRes.state.outcome).toBe('unknown')
        if (caughtUpRes.state.outcome === 'unknown') {
          expect(caughtUpRes.state.reason_code).toBe('sensor_indeterminate')
        }
        expect(caughtUpRes.provenance.sourceEntities[0]?.untrustedFutureSkewAtReceipt).toBe(true)
        expect(caughtUpRes.answer.confirmedClosed).toBe(false)
      }

      // Valid current-time reading supersedes future-skewed entries and recovers cleanly.
      const validTs = '2026-12-28T10:15:10.000Z'
      harness.setNow('2026-12-28T10:15:12.000Z')
      await pushAndWait(
        server,
        client,
        'cover.main_garage_door',
        makeHaState('cover.main_garage_door', 'closed', validTs, {
          device_class: 'garage',
          current_position: 0,
        }),
        validTs,
      )
      await pushAndWait(
        server,
        client,
        'binary_sensor.main_garage_door_contact',
        makeHaState('binary_sensor.main_garage_door_contact', 'off', validTs, {
          device_class: 'garage_door',
        }),
        validTs,
      )

      const recovered = singleBoundary.readGarageDoorByReference('garage door')
      assertValidV2StateEnvelope(recovered, harness.now().toISOString())
      expect(recovered.kind).toBe('state')
      if (recovered.kind === 'state') {
        expect(recovered.state.outcome).toBe('known')
        if (recovered.state.outcome === 'known') {
          expect(recovered.state.value.position).toBe('closed')
          expect(recovered.state.freshness.status).toBe('fresh')
          expect(recovered.state.freshness.observed_at).toBe(validTs)
        }
        expect(recovered.answer.confirmedClosed).toBe(true)
      }
    }
  })

  it('transitions to unavailable during adapter disconnect and recovers automatically after reconnect', async () => {
    const harness = await createOfflineHarness()
    const { server, client, singleBoundary } = harness

    let releaseReconnectAuth: (() => void) | undefined
    const authHeld = new Promise<void>((resolveHeld) => {
      server.setOnAuth(({ reply }) => {
        releaseReconnectAuth = reply
        resolveHeld()
      })
    })

    const waitReconnecting = waitForConnectionState(client, 'reconnecting')
    server.dropAllConnections()
    await waitReconnecting

    const duringOutage = singleBoundary.readGarageDoorByReference('garage door')
    assertZeroSubstrateLeakage(duringOutage)
    expect(duringOutage.kind).toBe('state')
    if (duringOutage.kind === 'state') {
      expect(duringOutage.state.outcome).toBe('unavailable')
      if (duringOutage.state.outcome === 'unavailable') {
        expect(duringOutage.state.reason_code).toBe('dependency_unreachable')
        expect(duringOutage.state.unavailable_dependency).toBe(HA_READONLY_ADAPTER_DEPENDENCY)
        expect(duringOutage.state.last_known_observed_at).toBe('2026-12-28T10:00:00.000Z')
      }
      expect(duringOutage.provenance.connectionState).toBe('reconnecting')
      expect(duringOutage.answer.confirmedClosed).toBe(false)
    }

    const recoveryTs = '2026-12-28T10:01:00.000Z'
    harness.setNow('2026-12-28T10:01:05.000Z')
    server.setStates([
      makeHaState('cover.main_garage_door', 'closed', recoveryTs, {
        device_class: 'garage',
        current_position: 0,
      }),
      makeHaState('binary_sensor.main_garage_door_contact', 'off', recoveryTs, {
        device_class: 'garage_door',
      }),
    ])

    await authHeld
    const waitConnected = waitForConnectionState(client, 'connected')
    server.setOnAuth(undefined)
    releaseReconnectAuth?.()
    await waitConnected

    const recovered = singleBoundary.readGarageDoorByReference('garage door')
    expect(recovered.kind).toBe('state')
    if (recovered.kind === 'state') {
      expect(recovered.state.outcome).toBe('known')
      if (recovered.state.outcome === 'known') {
        expect(recovered.state.value.position).toBe('closed')
        expect(recovered.state.freshness.status).toBe('fresh')
        expect(recovered.state.freshness.observed_at).toBe(recoveryTs)
      }
      expect(recovered.answer.confirmedClosed).toBe(true)
    }
  })

  it('handles multi-garage topology ambiguity, deterministic disambiguation, and not_found without leaking substrate IDs', async () => {
    const harness = await createOfflineHarness()
    const { singleBoundary, multiBoundary } = harness

    // Multi-garage ambiguous alias -> topology_ambiguous + validation.invalid_input ProblemDetails
    const ambiguous = multiBoundary.readGarageDoorByReference({
      reference: 'garage door',
      correlation: { correlationId: 'corr-multi-ambig' },
    })
    assertZeroSubstrateLeakage(ambiguous)
    expect(ambiguous.kind).toBe('topology_ambiguous')
    if (ambiguous.kind === 'topology_ambiguous') {
      expect(ambiguous.candidates.map((c) => c.resource.id)).toEqual([
        'door:garage-left',
        'door:garage-right',
      ])
      expect(ambiguous.candidates.every((c) => !('substrate_entity_id' in c))).toBe(true)
      expect(() => ProblemDetails.parse(ambiguous.problem)).not.toThrow()
      expect(ambiguous.problem.code).toBe('validation.invalid_input')
      expect(ambiguous.problem.correlation_id).toBe('corr-multi-ambig')
      expect(ambiguous.warnings.map((w) => w.code)).toEqual(['state.ambiguous'])
      expect(ambiguous.answer.confirmedClosed).toBe(false)
      expect(ambiguous.answer.status).toBe('topology_ambiguous')
      expect(ambiguous.answer.summary).toContain('Left Garage Door')
      expect(ambiguous.answer.summary).toContain('Right Garage Door')
    }

    // Disambiguate by explicit name, area scope, and canonical ID
    const leftByName = multiBoundary.readGarageDoorByReference('left garage door')
    expect(leftByName.kind).toBe('state')
    if (leftByName.kind === 'state' && leftByName.state.outcome === 'known') {
      expect(leftByName.state.resource.id).toBe('door:garage-left')
      expect(leftByName.state.value.position).toBe('closed')
      expect(leftByName.answer.confirmedClosed).toBe(true)
    }

    const rightByArea = multiBoundary.readGarageDoorByReference({
      reference: 'garage door',
      area: 'East Garage Bay',
    })
    expect(rightByArea.kind).toBe('state')
    if (rightByArea.kind === 'state' && rightByArea.state.outcome === 'known') {
      expect(rightByArea.state.resource.id).toBe('door:garage-right')
      expect(rightByArea.state.value.position).toBe('open')
      expect(rightByArea.answer.confirmedClosed).toBe(false)
    }

    // not_found: unknown reference, area mismatch, capability mismatch, and raw substrate ID
    // All four MUST return identical non-disclosing 404 ProblemDetails and answer text (Track 2).
    const unknownRef = singleBoundary.readGarageDoorByReference('attic hatch')
    expect(unknownRef.kind).toBe('not_found')
    if (unknownRef.kind === 'not_found') {
      expect(unknownRef.reasonCode).toBe('unknown_reference')
      expect(unknownRef.problem.code).toBe('resource.not_found')
      expect(unknownRef.problem.detail).toBe(PUBLIC_RESOURCE_NOT_FOUND_DETAIL)
      expect(unknownRef.answer.confirmedClosed).toBe(false)
    }

    const areaMismatch = singleBoundary.readGarageDoorByReference({
      reference: 'garage door',
      area: 'Living Room',
    })
    expect(areaMismatch.kind).toBe('not_found')
    if (areaMismatch.kind === 'not_found') {
      expect(areaMismatch.reasonCode).toBe('area_mismatch')
      expect(areaMismatch.problem.code).toBe('resource.not_found')
      expect(areaMismatch.problem.detail).toBe(PUBLIC_RESOURCE_NOT_FOUND_DETAIL)
      expect(areaMismatch.answer.summary).toBe(unknownRef.answer.summary)
    }

    const capabilityMismatch = singleBoundary.readGarageDoorByReference('front lock')
    expect(capabilityMismatch.kind).toBe('not_found')
    if (capabilityMismatch.kind === 'not_found') {
      expect(capabilityMismatch.reasonCode).toBe('capability_mismatch')
      expect(capabilityMismatch.problem.code).toBe('resource.not_found')
      expect(capabilityMismatch.problem.detail).toBe(PUBLIC_RESOURCE_NOT_FOUND_DETAIL)
      expect(capabilityMismatch.answer.summary).toBe(unknownRef.answer.summary)
    }

    const rawSubstrateAttempt = singleBoundary.readGarageDoorByReference('cover.main_garage_door')
    assertZeroSubstrateLeakage(rawSubstrateAttempt)
    expect(rawSubstrateAttempt.kind).toBe('not_found')
    if (rawSubstrateAttempt.kind === 'not_found') {
      expect(rawSubstrateAttempt.reasonCode).toBe('unknown_reference')
      expect(rawSubstrateAttempt.problem.code).toBe('resource.not_found')
      expect(rawSubstrateAttempt.problem.detail).toBe(PUBLIC_RESOURCE_NOT_FOUND_DETAIL)
      expect(rawSubstrateAttempt.answer.summary).toBe(unknownRef.answer.summary)
    }
  })

  it('ignores non-garage-door sibling entities attached to the same garage-door device', async () => {
    const topologyWithOpenerLight = parseHouseholdTopology({
      ...SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY_INPUT,
      devices: SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY_INPUT.devices.map((device) =>
        device.id === 'door:garage-main'
          ? {
              ...device,
              entity_ids: [
                'entity:garage-main-cover',
                'entity:garage-main-contact',
                'entity:garage-main-opener-light',
              ],
            }
          : device,
      ),
      entities: [
        ...SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY_INPUT.entities,
        {
          id: 'entity:garage-main-opener-light',
          home_id: 'home:primary',
          area_id: 'area:garage',
          device_id: 'door:garage-main',
          name: 'Garage Opener Courtesy Light',
          aliases: ['garage opener light'],
          capability_class: 'capability:lighting',
          sensitivity: 'household-sensitive',
          substrate_entity_id: 'light.garage_opener_bulb',
          role: 'secondary',
          priority: 20,
        },
      ],
    })

    const harness = await createOfflineHarness()
    const service = new GarageDoorStateService({
      topology: topologyWithOpenerLight,
      reader: harness.client,
    })

    const res = service.readByReference('garage door')
    expect(res.kind).toBe('state')
    if (res.kind === 'state') {
      expect(res.state.outcome).toBe('known')
      if (res.state.outcome === 'known') {
        expect(res.state.value.position).toBe('closed')
      }
      expect(res.provenance.boundSourceCount).toBe(2)
      expect(res.provenance.sourceEntities.map((s) => s.entityId)).toEqual([
        'entity:garage-main-cover',
        'entity:garage-main-contact',
      ])
    }
  })

  it('verifies formatDeterministicGarageDoorAnswer never confirms closed for any non-fresh-closed outcome', () => {
    const resource: HouseholdResourceRefT = {
      kind: 'device',
      id: 'door:garage-main',
      sensitivity: 'household-sensitive',
      home_id: 'home:primary',
      area_id: 'area:garage',
      capability_class: GARAGE_DOOR_CAPABILITY_CLASS,
    }

    const freshClosed = formatDeterministicGarageDoorAnswer({
      kind: 'state',
      deviceName: 'Main Garage Door',
      state: {
        outcome: 'known',
        resource,
        value: { position: 'closed' },
        freshness: {
          status: 'fresh',
          observed_at: '2026-12-28T10:00:00.000Z',
          received_at: '2026-12-28T10:00:01.000Z',
          max_age_seconds: 60,
        },
      },
    })
    expect(freshClosed.confirmedClosed).toBe(true)
    expect(freshClosed.status).toBe('confirmed_closed')
    expect(freshClosed.summary).toContain('is closed')

    const staleOpen = formatDeterministicGarageDoorAnswer({
      kind: 'state',
      deviceName: 'Main Garage Door',
      state: {
        outcome: 'known',
        resource,
        value: { position: 'open' },
        freshness: {
          status: 'stale',
          observed_at: '2026-12-28T09:50:00.000Z',
          received_at: '2026-12-28T09:50:01.000Z',
          max_age_seconds: 60,
        },
      },
    })
    expect(staleOpen.confirmedClosed).toBe(false)
    expect(staleOpen.status).toBe('not_closed')
    expect(staleOpen.summary).toContain('NOT closed')
    expect(staleOpen.summary).toContain('stale')

    const unknownNoHistory = formatDeterministicGarageDoorAnswer({
      kind: 'state',
      deviceName: 'Main Garage Door',
      state: {
        outcome: 'unknown',
        resource,
        reason_code: 'never_observed',
        detail: 'No reading received.',
        evaluated_at: '2026-12-28T10:00:05.000Z',
      },
    })
    expect(unknownNoHistory.confirmedClosed).toBe(false)
    expect(unknownNoHistory.summary).toContain('unknown')
    expect(unknownNoHistory.summary).toContain('cannot confirm')

    const unavailableWithHistory = formatDeterministicGarageDoorAnswer({
      kind: 'state',
      deviceName: 'Main Garage Door',
      state: {
        outcome: 'unavailable',
        resource,
        unavailable_dependency: HA_READONLY_ADAPTER_DEPENDENCY,
        reason_code: 'dependency_unreachable',
        detail: 'Adapter disconnected.',
        evaluated_at: '2026-12-28T10:00:05.000Z',
        last_known_observed_at: '2026-12-28T09:59:00.000Z',
      },
    })
    expect(unavailableWithHistory.confirmedClosed).toBe(false)
    expect(unavailableWithHistory.summary).toContain(HA_READONLY_ADAPTER_DEPENDENCY)
    expect(unavailableWithHistory.summary).toContain('does not establish current state')

    const ambiguous = formatDeterministicGarageDoorAnswer({
      kind: 'state',
      deviceName: 'Main Garage Door',
      state: {
        outcome: 'ambiguous',
        resource,
        reason_code: 'conflicting_sources',
        candidate_states: ['open', 'closed'],
        detail: 'Sensors disagree.',
        evaluated_at: '2026-12-28T10:00:05.000Z',
      },
    })
    expect(ambiguous.confirmedClosed).toBe(false)
    expect(ambiguous.summary).toContain('open, closed')
    expect(ambiguous.summary).toContain('refusing to guess')

    const notFound = formatDeterministicGarageDoorAnswer({
      kind: 'not_found',
      reasonCode: 'unknown_reference',
    })
    expect(notFound.confirmedClosed).toBe(false)
    expect(notFound.summary).toContain(PUBLIC_RESOURCE_NOT_FOUND_DETAIL)
  })

  it('implements HouseholdStateBoundaryPort, preserves default unconfigured HouseholdStateModule, and supports opt-in HouseholdStateModule.forLiveAdapter', async () => {
    // Default HouseholdStateModule remains UnconfiguredHouseholdStateBoundary.
    const defaultApp = await NestFactory.createApplicationContext(HouseholdStateModule, {
      logger: false,
      abortOnError: false,
    })
    const defaultBoundary = defaultApp.get<HouseholdStateBoundaryPort>(
      CONTROL_PLANE_TOKENS.householdStateBoundary,
    )
    expect(defaultBoundary).toBeInstanceOf(UnconfiguredHouseholdStateBoundary)
    expect(defaultBoundary.boundaryStatus()).toMatchObject({
      configured: false,
      mode: 'unconfigured_placeholder',
    })
    await defaultApp.close()

    // Opt-in HouseholdStateModule.forLiveAdapter wires TopologyBackedHouseholdStateBoundary.
    const harness = await createOfflineHarness()
    const liveApp = await NestFactory.createApplicationContext(
      HouseholdStateModule.forLiveAdapter({
        topology: SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY,
        reader: harness.client,
        now: harness.now,
      }),
      { logger: false, abortOnError: false },
    )

    const boundary = liveApp.get<HouseholdStateBoundaryPort>(
      CONTROL_PLANE_TOKENS.householdStateBoundary,
    )
    const service = liveApp.get(GarageDoorStateService)
    expect(boundary).toBeInstanceOf(TopologyBackedHouseholdStateBoundary)
    expect(service.listGarageDoors().map((d) => d.id)).toEqual(['door:garage-main'])
    expect(boundary.boundaryStatus()).toEqual({
      configured: true,
      mode: 'topology_backed_readonly',
      healthy: true,
      connectionState: 'connected',
      adapterDependency: HA_READONLY_ADAPTER_DEPENDENCY,
    })

    // Compatible with HealthService readiness reporting.
    const auditPort = new InMemoryAuditPort()
    const healthService = new HealthService(
      parseControlPlaneConfig({ CONTROL_PLANE_ENV: 'test' }),
      new UnconfiguredIdentityBoundary(),
      boundary,
      new FailClosedAuthorizationPort(auditPort),
      auditPort,
    )
    healthService.setLifecycleState('ready')
    expect(healthService.getReadiness().boundaries.householdState).toBe('topology_backed_readonly')

    // Port readEntityState across resolved, unsupported domain, not_found, and topology ambiguous.
    const resolvedPortRead = await boundary.readEntityState({
      resourceType: 'garage-door',
      resourceId: 'garage door',
      correlationId: 'corr-port-1',
    })
    expect(resolvedPortRead.outcome).toBe('resolved')
    if (resolvedPortRead.outcome === 'resolved') {
      expect(resolvedPortRead.resourceId).toBe('door:garage-main')
      expect(resolvedPortRead.freshness).toBe('fresh')
      expect(resolvedPortRead.attributes['position']).toBe('closed')
      expect(resolvedPortRead.attributes['confirmedClosed']).toBe(true)
    }

    const unsupportedDomain = await boundary.readEntityState({
      resourceType: 'lock',
      resourceId: 'lock:front-door',
      correlationId: 'corr-port-2',
    })
    expect(unsupportedDomain.outcome).toBe('unavailable')
    if (unsupportedDomain.outcome === 'unavailable') {
      expect(unsupportedDomain.reasonCode).toBe('RESOURCE_DOMAIN_NOT_CONFIGURED')
    }

    const missingDoor = await boundary.readEntityState({
      resourceType: 'garage-door',
      resourceId: 'missing door',
      correlationId: 'corr-port-3',
    })
    expect(missingDoor.outcome).toBe('not_found')

    const multiPortAmbiguous = await harness.multiBoundary.readEntityState({
      resourceType: 'garage-door',
      resourceId: 'garage door',
      correlationId: 'corr-port-4',
    })
    expect(multiPortAmbiguous.outcome).toBe('ambiguous')
    if (multiPortAmbiguous.outcome === 'ambiguous') {
      expect(multiPortAmbiguous.candidates).toEqual(['door:garage-left', 'door:garage-right'])
    }

    // Port readEntityState for unknown, sensor-conflict ambiguous, and adapter unavailable
    const tsUnknown = '2026-12-28T10:05:00.000Z'
    harness.setNow('2026-12-28T10:05:05.000Z')
    await pushAndWait(
      harness.server,
      harness.client,
      'cover.main_garage_door',
      makeHaState('cover.main_garage_door', 'unknown', tsUnknown, { device_class: 'garage' }),
      tsUnknown,
    )
    await pushAndWait(
      harness.server,
      harness.client,
      'binary_sensor.main_garage_door_contact',
      makeHaState('binary_sensor.main_garage_door_contact', 'unknown', tsUnknown, {
        device_class: 'garage_door',
      }),
      tsUnknown,
    )
    const portUnknown = await boundary.readEntityState({
      resourceType: 'garage-door',
      resourceId: 'garage door',
      correlationId: 'corr-port-5',
    })
    expect(portUnknown.outcome).toBe('unknown')

    const tsConflict = '2026-12-28T10:05:10.000Z'
    harness.setNow('2026-12-28T10:05:15.000Z')
    await pushAndWait(
      harness.server,
      harness.client,
      'cover.main_garage_door',
      makeHaState('cover.main_garage_door', 'closed', tsConflict, {
        device_class: 'garage',
        current_position: 0,
      }),
      tsConflict,
    )
    await pushAndWait(
      harness.server,
      harness.client,
      'binary_sensor.main_garage_door_contact',
      makeHaState('binary_sensor.main_garage_door_contact', 'on', tsConflict, {
        device_class: 'garage_door',
      }),
      tsConflict,
    )
    const portSensorConflict = await boundary.readEntityState({
      resourceType: 'garage-door',
      resourceId: 'garage door',
      correlationId: 'corr-port-6',
    })
    expect(portSensorConflict.outcome).toBe('ambiguous')
    if (portSensorConflict.outcome === 'ambiguous') {
      expect(portSensorConflict.candidates).toEqual(['open', 'closed'])
    }

    await harness.client.close()
    const portUnavailable = await boundary.readEntityState({
      resourceType: 'garage-door',
      resourceId: 'garage door',
      correlationId: 'corr-port-7',
    })
    expect(portUnavailable.outcome).toBe('unavailable')
    if (portUnavailable.outcome === 'unavailable') {
      expect(portUnavailable.blockedBy).toEqual([HA_READONLY_ADAPTER_DEPENDENCY])
    }

    await liveApp.close()
  })

  it('runs runGarageStateOfflineDemo end-to-end across all scenarios with zero actuation commands and zero leakage', async () => {
    const report = await runGarageStateOfflineDemo()

    expect(report.allPassed).toBe(true)
    expect(report.allValidV2Responses).toBe(true)
    expect(report.totalScenarios).toBe(15)
    expect(report.passedScenarios).toBe(15)
    expect(report.zeroActuationCommands).toBe(true)
    expect(report.zeroSubstrateLeakage).toBe(true)
    expect(report.zeroCredentialLeakage).toBe(true)
    expect(report.receivedCommandTypes.every((cmd) => READ_ONLY_COMMAND_SET.has(cmd))).toBe(true)
    expect(report.receivedCommandTypes).not.toContain('call_service')
    expect(report.receivedCommandTypes).not.toContain('fire_event')
    expect(report.receivedCommandTypes).not.toContain('execute_script')

    // Only fresh known closed scenarios may report confirmedClosed === true.
    const confirmedIds = report.scenarios.filter((s) => s.confirmedClosed).map((s) => s.id)
    expect(confirmedIds).toEqual([
      '01_closed_fresh',
      '11b_reconnect_recovery',
      '12b_multi_garage_disambiguated_left',
    ])

    const formatted = formatGarageStateDemoReport(report)
    expect(formatted).toContain('v2_contract_responses:   true')
    expect(formatted).toContain('overall_status:          PASS')
    for (const rawId of RAW_SUBSTRATE_IDS) {
      expect(formatted).not.toContain(rawId)
    }
  })

  it('executes the built offline demo CLI entrypoint cleanly with exit code 0 in human and --json modes', async () => {
    const demoJs = resolve(packageRoot, 'dist/household-state/garage-state-demo.js')
    expect(existsSync(demoJs), 'dist/household-state/garage-state-demo.js must be built').toBe(true)

    const runCliProcess = (args: readonly string[]) =>
      new Promise<{
        readonly exitCode: number | null
        readonly stdout: string
        readonly stderr: string
      }>((resolveRun, rejectRun) => {
        const child = spawn(process.execPath, [demoJs, ...args], {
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
          rejectRun(new Error(`Demo CLI timed out. stdout=${stdout} stderr=${stderr}`))
        }, 10_000)
        child.once('exit', (code) => {
          clearTimeout(timer)
          resolveRun({ exitCode: code, stdout, stderr })
        })
      })

    const humanRun = await runCliProcess([])
    expect(humanRun.exitCode).toBe(0)
    expect(humanRun.stderr).toBe('')
    expect(humanRun.stdout).toContain('overall_status:          PASS')
    for (const rawId of RAW_SUBSTRATE_IDS) {
      expect(humanRun.stdout).not.toContain(rawId)
    }

    const jsonRun = await runCliProcess(['--json'])
    expect(jsonRun.exitCode).toBe(0)
    expect(jsonRun.stderr).toBe('')
    const parsed = JSON.parse(jsonRun.stdout) as GarageStateOfflineDemoReport
    expect(parsed.allPassed).toBe(true)
    expect(parsed.allValidV2Responses).toBe(true)
    expect(parsed.zeroActuationCommands).toBe(true)
    expect(parsed.zeroSubstrateLeakage).toBe(true)
    expect(parsed.zeroCredentialLeakage).toBe(true)
    expect(parsed.passedScenarios).toBe(15)
  })
})
