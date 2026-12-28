/**
 * Self-contained offline executable demonstration for GitHub Issue #31:
 * "Is my garage closed?" across every normalized garage-door state,
 * orthogonal freshness transition, multi-sensor safety conflict, missing
 * companion sensor, disconnect/reconnect recovery, and multi-garage topology
 * disambiguation.
 *
 * Security & isolation guarantees:
 * - Zero live Home Assistant network connections.
 * - Zero real credentials (ephemeral per-run synthetic credential wrapped in
 *   `HomeAssistantCredentialBox`, never printed or logged).
 * - Zero `console.*` calls (uses `process.stdout.write` / `process.stderr.write`).
 * - Side-effect-free on import: CLI execution triggers ONLY when run directly
 *   (`node dist/household-state/garage-state-demo.js`).
 */
import { randomBytes } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { FakeHomeAssistantServer } from '../home-assistant/fake-server.js'
import {
  HomeAssistantCredentialBox,
  READ_ONLY_HA_COMMAND_TYPES,
  ReadOnlyHomeAssistantClient,
  type HaConnectionState,
  type HaEntityState,
  type HaStateChangeNotification,
} from '../home-assistant/index.js'
import {
  MULTI_GARAGE_HOUSEHOLD_TOPOLOGY,
  SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY,
} from '../topology/index.js'
import {
  buildGarageDoorStateResourceResponse,
  TopologyBackedHouseholdStateBoundary,
  type GarageDoorStateQueryResult,
} from './garage-door-state.service.js'

export interface GarageStateDemoScenarioRecord {
  readonly id: string
  readonly title: string
  readonly topology: 'single-garage' | 'multi-garage'
  readonly query: string
  readonly resultKind: GarageDoorStateQueryResult['kind']
  readonly outcome: string
  readonly position?: string
  readonly freshness?: 'fresh' | 'stale'
  readonly observedAt?: string
  readonly receivedAt?: string
  readonly reasonCode?: string
  readonly candidateStates?: readonly string[]
  readonly candidateDoorIds?: readonly string[]
  readonly warningCodes: readonly string[]
  readonly problemCode?: string
  readonly confirmedClosed: boolean
  readonly answerStatus: string
  readonly answerSummary: string
  readonly passed: boolean
}

export interface GarageStateOfflineDemoReport {
  readonly title: string
  readonly executedAtIso: string
  readonly totalScenarios: number
  readonly passedScenarios: number
  readonly allPassed: boolean
  readonly allValidV2Responses: boolean
  readonly receivedCommandTypes: readonly string[]
  readonly zeroActuationCommands: boolean
  readonly zeroSubstrateLeakage: boolean
  readonly zeroCredentialLeakage: boolean
  readonly scenarios: readonly GarageStateDemoScenarioRecord[]
}

const READ_ONLY_COMMAND_SET: ReadonlySet<string> = new Set(READ_ONLY_HA_COMMAND_TYPES)

const DEMO_SUBSTRATE_ENTITY_IDS: readonly string[] = Object.freeze([
  'cover.main_garage_door',
  'binary_sensor.main_garage_door_contact',
  'cover.left_garage_door',
  'binary_sensor.left_garage_door_contact',
  'cover.right_garage_door',
  'binary_sensor.right_garage_door_contact',
])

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
          `Timed out waiting for HA client state "${target}" (current="${client.getHealth().state}")`,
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

function waitForStateNotification(
  client: ReadOnlyHomeAssistantClient,
  predicate: (event: HaStateChangeNotification) => boolean,
  timeoutMs = 3_000,
): Promise<HaStateChangeNotification> {
  return new Promise<HaStateChangeNotification>((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => {
      unsubscribe()
      rejectPromise(new Error('Timed out waiting for synthetic HA state_changed event'))
    }, timeoutMs)
    const unsubscribe = client.onStateChanged((event) => {
      if (predicate(event)) {
        clearTimeout(timer)
        unsubscribe()
        resolvePromise(event)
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

function recordScenario(input: {
  readonly id: string
  readonly title: string
  readonly topology: 'single-garage' | 'multi-garage'
  readonly query: string
  readonly result: GarageDoorStateQueryResult
  readonly passed: boolean
}): GarageStateDemoScenarioRecord {
  const { result } = input
  if (result.kind === 'state') {
    const { state } = result
    return Object.freeze({
      id: input.id,
      title: input.title,
      topology: input.topology,
      query: input.query,
      resultKind: result.kind,
      outcome: state.outcome,
      ...(state.outcome === 'known'
        ? {
            position: state.value.position,
            freshness: state.freshness.status,
            observedAt: state.freshness.observed_at,
            receivedAt: state.freshness.received_at,
          }
        : {}),
      ...(state.outcome !== 'known' ? { reasonCode: state.reason_code } : {}),
      ...(state.outcome === 'ambiguous'
        ? { candidateStates: Object.freeze([...state.candidate_states]) }
        : {}),
      warningCodes: Object.freeze(result.warnings.map((w) => w.code)),
      ...(result.problem !== undefined ? { problemCode: result.problem.code } : {}),
      confirmedClosed: result.answer.confirmedClosed,
      answerStatus: result.answer.status,
      answerSummary: result.answer.summary,
      passed: input.passed,
    })
  }

  if (result.kind === 'topology_ambiguous') {
    return Object.freeze({
      id: input.id,
      title: input.title,
      topology: input.topology,
      query: input.query,
      resultKind: result.kind,
      outcome: 'topology_ambiguous',
      reasonCode: result.reasonCode,
      candidateDoorIds: Object.freeze(result.candidates.map((c) => c.resource.id)),
      warningCodes: Object.freeze(result.warnings.map((w) => w.code)),
      problemCode: result.problem.code,
      confirmedClosed: result.answer.confirmedClosed,
      answerStatus: result.answer.status,
      answerSummary: result.answer.summary,
      passed: input.passed,
    })
  }

  return Object.freeze({
    id: input.id,
    title: input.title,
    topology: input.topology,
    query: input.query,
    resultKind: result.kind,
    outcome: 'not_found',
    reasonCode: result.reasonCode,
    warningCodes: Object.freeze(result.warnings.map((w) => w.code)),
    problemCode: result.problem.code,
    confirmedClosed: result.answer.confirmedClosed,
    answerStatus: result.answer.status,
    answerSummary: result.answer.summary,
    passed: input.passed,
  })
}

/**
 * Executes the complete offline 12-scenario garage-door state normalization
 * demonstration against a loopback `FakeHomeAssistantServer` and returns a
 * deterministic structured report. Leaves zero open sockets or timers.
 */
export async function runGarageStateOfflineDemo(): Promise<GarageStateOfflineDemoReport> {
  const ephemeralSyntheticAuth = `offline-demo-${randomBytes(16).toString('hex')}`
  const credentialBox = new HomeAssistantCredentialBox(ephemeralSyntheticAuth)

  let currentTimeMs = Date.parse('2026-12-28T12:00:10.000Z')
  const now = (): Date => new Date(currentTimeMs)

  const initialTs = '2026-12-28T12:00:00.000Z'
  const server = new FakeHomeAssistantServer({
    acceptedTokens: [ephemeralSyntheticAuth],
    haVersion: '2026.12.0-offline-demo',
    initialStates: [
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

  const { url } = await server.start()

  const client = new ReadOnlyHomeAssistantClient({
    config: {
      url,
      credential: credentialBox,
      maxAgeSeconds: 60,
      autoReconnect: true,
      reconnectBaseDelayMs: 25,
      reconnectMaxDelayMs: 50,
      heartbeatIntervalMs: 30_000,
      heartbeatTimeoutMs: 5_000,
    },
    now,
  })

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

  const scenarios: GarageStateDemoScenarioRecord[] = []
  const rawResults: GarageDoorStateQueryResult[] = []

  try {
    await client.connect()

    // 1. closed (fresh)
    {
      const result = singleBoundary.readGarageDoorByReference('garage door')
      rawResults.push(result)
      const passed =
        result.kind === 'state' &&
        result.state.outcome === 'known' &&
        result.state.value.position === 'closed' &&
        result.state.freshness.status === 'fresh' &&
        result.warnings.length === 0 &&
        result.answer.confirmedClosed === true &&
        result.answer.status === 'confirmed_closed'
      scenarios.push(
        recordScenario({
          id: '01_closed_fresh',
          title: 'Closed (fresh)',
          topology: 'single-garage',
          query: 'garage door',
          result,
          passed,
        }),
      )
    }

    // 2. closed (stale — advance injectable clock past 60s freshness budget)
    {
      currentTimeMs = Date.parse('2026-12-28T12:01:30.000Z')
      const result = singleBoundary.readGarageDoorByReference('garage door')
      rawResults.push(result)
      const passed =
        result.kind === 'state' &&
        result.state.outcome === 'known' &&
        result.state.value.position === 'closed' &&
        result.state.freshness.status === 'stale' &&
        result.warnings.some((w) => w.code === 'freshness.stale') &&
        result.answer.confirmedClosed === false &&
        result.answer.status === 'stale_closed_unconfirmed'
      scenarios.push(
        recordScenario({
          id: '02_closed_stale',
          title: 'Closed (stale — clock past budget)',
          topology: 'single-garage',
          query: 'garage door',
          result,
          passed,
        }),
      )
    }

    // 3. open (fresh)
    {
      const ts = '2026-12-28T12:02:00.000Z'
      currentTimeMs = Date.parse('2026-12-28T12:02:05.000Z')
      await pushAndWait(
        server,
        client,
        'cover.main_garage_door',
        makeHaState('cover.main_garage_door', 'open', ts, {
          device_class: 'garage',
          current_position: 100,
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
      const result = singleBoundary.readGarageDoorByReference('garage door')
      rawResults.push(result)
      const passed =
        result.kind === 'state' &&
        result.state.outcome === 'known' &&
        result.state.value.position === 'open' &&
        result.state.freshness.status === 'fresh' &&
        result.answer.confirmedClosed === false &&
        result.answer.status === 'not_closed'
      scenarios.push(
        recordScenario({
          id: '03_open_fresh',
          title: 'Open (fresh)',
          topology: 'single-garage',
          query: 'garage door',
          result,
          passed,
        }),
      )
    }

    // 4. opening (fresh)
    {
      const ts = '2026-12-28T12:02:20.000Z'
      currentTimeMs = Date.parse('2026-12-28T12:02:25.000Z')
      await pushAndWait(
        server,
        client,
        'cover.main_garage_door',
        makeHaState('cover.main_garage_door', 'opening', ts, { device_class: 'garage' }),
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
      const result = singleBoundary.readGarageDoorByReference('garage door')
      rawResults.push(result)
      const passed =
        result.kind === 'state' &&
        result.state.outcome === 'known' &&
        result.state.value.position === 'opening' &&
        result.state.freshness.status === 'fresh' &&
        result.answer.confirmedClosed === false &&
        result.answer.status === 'not_closed'
      scenarios.push(
        recordScenario({
          id: '04_opening_fresh',
          title: 'Opening (fresh)',
          topology: 'single-garage',
          query: 'garage door',
          result,
          passed,
        }),
      )
    }

    // 5. closing (fresh)
    {
      const ts = '2026-12-28T12:02:40.000Z'
      currentTimeMs = Date.parse('2026-12-28T12:02:45.000Z')
      await pushAndWait(
        server,
        client,
        'cover.main_garage_door',
        makeHaState('cover.main_garage_door', 'closing', ts, { device_class: 'garage' }),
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
      const result = singleBoundary.readGarageDoorByReference('garage door')
      rawResults.push(result)
      const passed =
        result.kind === 'state' &&
        result.state.outcome === 'known' &&
        result.state.value.position === 'closing' &&
        result.state.freshness.status === 'fresh' &&
        result.answer.confirmedClosed === false &&
        result.answer.status === 'not_closed'
      scenarios.push(
        recordScenario({
          id: '05_closing_fresh',
          title: 'Closing (fresh)',
          topology: 'single-garage',
          query: 'garage door',
          result,
          passed,
        }),
      )
    }

    // 6. stopped_or_partial (partial current_position: 45)
    {
      const ts = '2026-12-28T12:03:00.000Z'
      currentTimeMs = Date.parse('2026-12-28T12:03:05.000Z')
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
        makeHaState('binary_sensor.main_garage_door_contact', 'on', ts, {
          device_class: 'garage_door',
        }),
        ts,
      )
      const result = singleBoundary.readGarageDoorByReference('garage door')
      rawResults.push(result)
      const passed =
        result.kind === 'state' &&
        result.state.outcome === 'known' &&
        result.state.value.position === 'stopped_or_partial' &&
        result.state.freshness.status === 'fresh' &&
        result.answer.confirmedClosed === false &&
        result.answer.status === 'not_closed'
      scenarios.push(
        recordScenario({
          id: '06_stopped_or_partial',
          title: 'Stopped or partial (current_position=45)',
          topology: 'single-garage',
          query: 'garage door',
          result,
          passed,
        }),
      )
    }

    // 7. unknown (HA 'unknown' state)
    {
      const ts = '2026-12-28T12:03:20.000Z'
      currentTimeMs = Date.parse('2026-12-28T12:03:25.000Z')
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
      const result = singleBoundary.readGarageDoorByReference('garage door')
      rawResults.push(result)
      const passed =
        result.kind === 'state' &&
        result.state.outcome === 'unknown' &&
        result.state.reason_code === 'sensor_indeterminate' &&
        result.state.last_known_observed_at === '2026-12-28T12:03:00.000Z' &&
        result.warnings.some((w) => w.code === 'state.unknown') &&
        result.answer.confirmedClosed === false &&
        result.answer.status === 'unknown'
      scenarios.push(
        recordScenario({
          id: '07_unknown',
          title: 'Unknown (indeterminate HA sensors)',
          topology: 'single-garage',
          query: 'garage door',
          result,
          passed,
        }),
      )
    }

    // 8. unavailable (device offline)
    {
      const ts = '2026-12-28T12:03:40.000Z'
      currentTimeMs = Date.parse('2026-12-28T12:03:45.000Z')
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
      const result = singleBoundary.readGarageDoorByReference('garage door')
      rawResults.push(result)
      const passed =
        result.kind === 'state' &&
        result.state.outcome === 'unavailable' &&
        result.state.reason_code === 'device_offline' &&
        result.state.unavailable_dependency === 'home-assistant-readonly-adapter' &&
        result.warnings.some((w) => w.code === 'state.unavailable') &&
        result.answer.confirmedClosed === false &&
        result.answer.status === 'unavailable'
      scenarios.push(
        recordScenario({
          id: '08_unavailable_device',
          title: 'Unavailable (device offline)',
          topology: 'single-garage',
          query: 'garage door',
          result,
          passed,
        }),
      )
    }

    // 9a. Missing companion sensor (cover 'closed', contact sensor absent -> v2.0.0 unknown/sensor_indeterminate)
    {
      const ts = '2026-12-28T12:04:00.000Z'
      currentTimeMs = Date.parse('2026-12-28T12:04:05.000Z')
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
      const result = singleBoundary.readGarageDoorByReference('garage door')
      rawResults.push(result)
      const passed =
        result.kind === 'state' &&
        result.state.outcome === 'unknown' &&
        result.state.reason_code === 'sensor_indeterminate' &&
        result.warnings.some((w) => w.code === 'state.unknown') &&
        result.provenance.missingSourceCount === 1 &&
        result.answer.confirmedClosed === false &&
        result.answer.status === 'unknown'
      scenarios.push(
        recordScenario({
          id: '09a_missing_companion_sensor',
          title: 'Missing companion sensor (cover closed, contact absent -> unknown)',
          topology: 'single-garage',
          query: 'garage door',
          result,
          passed,
        }),
      )
    }

    // 9b. Offline companion sensor (cover 'closed', contact sensor unavailable -> v2.0.0 unavailable/device_offline)
    {
      const ts = '2026-12-28T12:04:10.000Z'
      currentTimeMs = Date.parse('2026-12-28T12:04:15.000Z')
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
      const result = singleBoundary.readGarageDoorByReference('garage door')
      rawResults.push(result)
      const passed =
        result.kind === 'state' &&
        result.state.outcome === 'unavailable' &&
        result.state.reason_code === 'device_offline' &&
        result.state.unavailable_dependency === 'home-assistant-readonly-adapter' &&
        result.warnings.some((w) => w.code === 'state.unavailable') &&
        result.answer.confirmedClosed === false &&
        result.answer.status === 'unavailable'
      scenarios.push(
        recordScenario({
          id: '09b_offline_companion_sensor',
          title: 'Offline companion sensor (cover closed, contact unavailable -> unavailable)',
          topology: 'single-garage',
          query: 'garage door',
          result,
          passed,
        }),
      )
    }

    // 10. Contradictory sensors (cover 'closed' vs contact 'on'/open -> v2.0.0 ambiguous/conflicting_sources)
    {
      const ts = '2026-12-28T12:04:20.000Z'
      currentTimeMs = Date.parse('2026-12-28T12:04:25.000Z')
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
      const result = singleBoundary.readGarageDoorByReference('garage door')
      rawResults.push(result)
      const passed =
        result.kind === 'state' &&
        result.state.outcome === 'ambiguous' &&
        result.state.reason_code === 'conflicting_sources' &&
        result.state.candidate_states.includes('open') &&
        result.state.candidate_states.includes('closed') &&
        result.warnings.some((w) => w.code === 'state.ambiguous') &&
        result.answer.confirmedClosed === false &&
        result.answer.status === 'ambiguous'
      scenarios.push(
        recordScenario({
          id: '10_contradictory_sensors',
          title: 'Contradictory sensors (cover closed vs contact open)',
          topology: 'single-garage',
          query: 'garage door',
          result,
          passed,
        }),
      )
    }

    // 11. Disconnect -> unavailable -> automatic reconnect -> fresh recovery (closed)
    {
      const recoveryTs = '2026-12-28T12:04:40.000Z'
      currentTimeMs = Date.parse('2026-12-28T12:04:45.000Z')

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
      rawResults.push(duringOutage)
      const outagePassed =
        duringOutage.kind === 'state' &&
        duringOutage.state.outcome === 'unavailable' &&
        duringOutage.state.reason_code === 'dependency_unreachable' &&
        duringOutage.state.unavailable_dependency === 'home-assistant-readonly-adapter' &&
        duringOutage.answer.confirmedClosed === false &&
        duringOutage.answer.status === 'unavailable'
      scenarios.push(
        recordScenario({
          id: '11a_disconnect_unavailable',
          title: 'Adapter disconnected (outage -> unavailable)',
          topology: 'single-garage',
          query: 'garage door',
          result: duringOutage,
          passed: outagePassed,
        }),
      )

      // Update server states to fresh agreeing closed before releasing reconnect auth.
      server.setStates([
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
      const waitReconnected = waitForConnectionState(client, 'connected')
      server.setOnAuth(undefined)
      releaseReconnectAuth?.()
      await waitReconnected

      const afterRecovery = singleBoundary.readGarageDoorByReference('garage door')
      rawResults.push(afterRecovery)
      const recoveryPassed =
        afterRecovery.kind === 'state' &&
        afterRecovery.state.outcome === 'known' &&
        afterRecovery.state.value.position === 'closed' &&
        afterRecovery.state.freshness.status === 'fresh' &&
        afterRecovery.answer.confirmedClosed === true &&
        afterRecovery.answer.status === 'confirmed_closed'
      scenarios.push(
        recordScenario({
          id: '11b_reconnect_recovery',
          title: 'Automatic reconnect recovery (fresh closed)',
          topology: 'single-garage',
          query: 'garage door',
          result: afterRecovery,
          passed: recoveryPassed,
        }),
      )
    }

    // 12. Multi-garage topology ambiguity -> explicit disambiguation
    {
      const ambiguousResult = multiBoundary.readGarageDoorByReference('garage door')
      rawResults.push(ambiguousResult)
      const ambiguousPassed =
        ambiguousResult.kind === 'topology_ambiguous' &&
        ambiguousResult.problem.code === 'validation.invalid_input' &&
        ambiguousResult.candidates.map((c) => c.resource.id).includes('door:garage-left') &&
        ambiguousResult.candidates.map((c) => c.resource.id).includes('door:garage-right') &&
        ambiguousResult.answer.confirmedClosed === false &&
        ambiguousResult.answer.status === 'topology_ambiguous'
      scenarios.push(
        recordScenario({
          id: '12a_multi_garage_ambiguous',
          title: 'Multi-garage ambiguity ("garage door")',
          topology: 'multi-garage',
          query: 'garage door',
          result: ambiguousResult,
          passed: ambiguousPassed,
        }),
      )

      const leftResult = multiBoundary.readGarageDoorByReference('left garage door')
      rawResults.push(leftResult)
      const leftPassed =
        leftResult.kind === 'state' &&
        leftResult.state.outcome === 'known' &&
        leftResult.state.value.position === 'closed' &&
        leftResult.state.freshness.status === 'fresh' &&
        leftResult.state.resource.id === 'door:garage-left' &&
        leftResult.answer.confirmedClosed === true &&
        leftResult.answer.status === 'confirmed_closed'
      scenarios.push(
        recordScenario({
          id: '12b_multi_garage_disambiguated_left',
          title: 'Multi-garage disambiguated ("left garage door")',
          topology: 'multi-garage',
          query: 'left garage door',
          result: leftResult,
          passed: leftPassed,
        }),
      )
    }
  } finally {
    await client.close()
    await server.stop()
  }

  const receivedCommandTypes = server.getReceivedCommandTypes()
  const zeroActuationCommands =
    receivedCommandTypes.length > 0 &&
    receivedCommandTypes.every((cmd) => READ_ONLY_COMMAND_SET.has(cmd))

  const serializedResults = JSON.stringify(rawResults)
  const serializedScenarios = JSON.stringify(scenarios)
  const combinedSerialized = `${serializedResults}\n${serializedScenarios}`

  const zeroSubstrateLeakage = DEMO_SUBSTRATE_ENTITY_IDS.every(
    (substrateId) => !combinedSerialized.includes(substrateId),
  )
  const zeroCredentialLeakage = !combinedSerialized.includes(ephemeralSyntheticAuth)

  let allValidV2Responses = true
  let responseSeq = 0
  for (const rawResult of rawResults) {
    if (rawResult.kind !== 'state') continue
    responseSeq += 1
    try {
      const envelope = buildGarageDoorStateResourceResponse(rawResult, {
        requestId: `req-demo-${String(responseSeq).padStart(2, '0')}`,
        correlationId: `corr-demo-${String(responseSeq).padStart(2, '0')}`,
        generatedAt: now().toISOString(),
      })
      if (envelope.meta.schema_version !== '2.0.0') {
        allValidV2Responses = false
      }
    } catch {
      allValidV2Responses = false
    }
  }
  if (responseSeq === 0) {
    allValidV2Responses = false
  }

  const passedScenarios = scenarios.filter((s) => s.passed).length
  const allPassed =
    passedScenarios === scenarios.length &&
    allValidV2Responses &&
    zeroActuationCommands &&
    zeroSubstrateLeakage &&
    zeroCredentialLeakage

  return Object.freeze({
    title: 'Secure Home Agent Platform — Offline Garage-Door State Normalization Demo (Issue #31)',
    executedAtIso: now().toISOString(),
    totalScenarios: scenarios.length,
    passedScenarios,
    allPassed,
    allValidV2Responses,
    receivedCommandTypes,
    zeroActuationCommands,
    zeroSubstrateLeakage,
    zeroCredentialLeakage,
    scenarios: Object.freeze(scenarios),
  })
}

export function formatGarageStateDemoReport(report: GarageStateOfflineDemoReport): string {
  const lines: string[] = [report.title, '='.repeat(report.title.length), '']

  for (const scenario of report.scenarios) {
    const badge = scenario.passed ? 'PASS' : 'FAIL'
    const stateLabel =
      scenario.position !== undefined
        ? `${scenario.outcome}:${scenario.position} (${scenario.freshness ?? 'unknown'})`
        : scenario.reasonCode !== undefined
          ? `${scenario.outcome} (${scenario.reasonCode})`
          : scenario.outcome
    lines.push(
      `[${badge}] ${scenario.id} | ${scenario.title}`,
      `       query="${scenario.query}" topology=${scenario.topology} -> ${stateLabel} | confirmedClosed=${String(scenario.confirmedClosed)}`,
      `       answer: ${scenario.answerSummary}`,
    )
    if (scenario.warningCodes.length > 0) {
      lines.push(`       warnings: ${scenario.warningCodes.join(', ')}`)
    }
    if (scenario.problemCode !== undefined) {
      lines.push(`       problem: ${scenario.problemCode}`)
    }
  }

  const uniqueCommands = Array.from(new Set(report.receivedCommandTypes)).sort()
  lines.push(
    '',
    'Invariants:',
    `  scenarios_passed:        ${String(report.passedScenarios)}/${String(report.totalScenarios)}`,
    `  v2_contract_responses:   ${String(report.allValidV2Responses)}`,
    `  zero_actuation_commands: ${String(report.zeroActuationCommands)} (wire commands: ${uniqueCommands.join(', ')})`,
    `  zero_substrate_leakage:  ${String(report.zeroSubstrateLeakage)}`,
    `  zero_credential_leakage: ${String(report.zeroCredentialLeakage)}`,
    `  overall_status:          ${report.allPassed ? 'PASS' : 'FAIL'}`,
    '',
  )

  return lines.join('\n')
}

function isDirectCliInvocation(): boolean {
  const argv1 = process.argv[1]
  if (argv1 === undefined || argv1.length === 0) {
    return false
  }
  try {
    return realpathSync(resolve(argv1)) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return resolve(argv1) === fileURLToPath(import.meta.url)
  }
}

async function runCli(): Promise<void> {
  const jsonMode = process.argv.includes('--json')
  try {
    const report = await runGarageStateOfflineDemo()
    const output = jsonMode
      ? `${JSON.stringify(report, null, 2)}\n`
      : formatGarageStateDemoReport(report)
    process.stdout.write(output)
    if (!report.allPassed) {
      process.exitCode = 1
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    process.stderr.write(`garage-state offline demo failed: ${message}\n`)
    process.exitCode = 1
  }
}

if (isDirectCliInvocation()) {
  void runCli()
}
