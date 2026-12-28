/**
 * Offline local synthetic household scenario server harness for GitHub Issue #38
 * (Assignment 9 Track 5 — Interactive Local Text Experience for Home Status).
 *
 * Boots the REAL `#35` governed NestJS/Fastify control-plane HTTP server on
 * loopback (`127.0.0.1:0`) composing:
 * - `#32` `VerifiedIdentityBoundary` + ephemeral Ed25519 `SyntheticTokenIssuer`
 * - `#33` `OpenFgaReferenceAuthorizationAdapter` (`household-model.fga` v1.0.0)
 * - `#30` `HouseholdTopology` (canonical IDs only)
 * - `#29`/`#31` `FakeHomeAssistantServer` + `ReadOnlyHomeAssistantClient` +
 *   per-correlation `CountingGarageDoorSubstrateReader` + `GarageDoorStateService`
 * - `#34` `BufferedHouseholdAuditSink` + `HouseholdAuditTrace`
 *
 * Security & architectural posture:
 * - Side-effect-free on import: executes stdin/stdout JSON-lines IPC loop ONLY
 *   when run directly (`node dist/garage-api/offline-scenario-server.js`).
 * - IPC commands manage ONLY synthetic household fixture state (`set_scenario`),
 *   sanitized audit/metric inspection (`get_audit_summary`, `get_metrics`), and
 *   lifecycle (`shutdown`). Every household question travels strictly over REAL
 *   loopback HTTP `GET /v1/garage/doors/{doorId}/state`.
 * - Zero `console.*` calls, zero committed secrets or keys, zero raw Home
 *   Assistant entity IDs in IPC/audit responses.
 */
import { randomBytes } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import {
  type GarageDoorStateOutcomeT,
  type HouseholdResourceRefT,
  type PlatformResourceIdT,
  type SolarGenerationStateOutcomeT,
} from '@secure-home/contracts'
import { type RequestContextStore } from '@secure-home/logging'

import {
  CountingSolarGenerationSubstrateReader,
  FakeGridwiseServer,
  GridwiseCredentialBox,
  ReadOnlyGridwiseClient,
  type FakeGridwiseMode,
  type SolarGenerationSubstrateReader,
} from '../gridwise/index.js'
import { FakeHomeAssistantServer } from '../home-assistant/fake-server.js'
import {
  HomeAssistantCredentialBox,
  READ_ONLY_HA_COMMAND_TYPES,
  ReadOnlyHomeAssistantClient,
  type CachedHaEntityState,
  type HaConnectionHealthSnapshot,
  type HaConnectionState,
  type HaEntityState,
  type HaStateChangeNotification,
} from '../home-assistant/index.js'
import { type GarageDoorSubstrateReader } from '../household-state/index.js'
import { createSyntheticTokenIssuer } from '../identity/test-issuer.js'
import { type HouseholdTopology } from '../topology/index.js'
import { type RunningGovernedControlPlane, startGovernedControlPlane } from './garage-api.module.js'
import {
  createGovernedDemoAuthorizationTuples,
  createGovernedDemoTopology,
} from './garage-http-demo.js'
import { CountingGarageDoorSubstrateReader } from './tokens.js'

const HOME_STATUS_PRINCIPAL_SUB = 'agent:home-status'
const READ_ONLY_HA_COMMAND_SET: ReadonlySet<string> = new Set(READ_ONLY_HA_COMMAND_TYPES)

export type OfflineScenarioSessionMode =
  'delegated_homeowner' | 'delegated_unauthorized_neighbor' | 'autonomous_undelegated_agent'

export interface OfflineScenarioDoorSummary {
  readonly doorId: PlatformResourceIdT
  readonly displayName: string
  readonly aliases: readonly string[]
  readonly canonicalEntityIds: readonly PlatformResourceIdT[]
}

export interface OfflineScenarioSolarMeterSummary {
  readonly meterId: PlatformResourceIdT
  readonly displayName: string
  readonly aliases: readonly string[]
  readonly canonicalEntityIds: readonly PlatformResourceIdT[]
}

export interface OfflineScenarioDescriptor {
  readonly id: string
  readonly number?: number
  readonly title: string
  readonly description: string
  readonly primary: boolean
  readonly aliases: readonly string[]
}

export interface OfflineScenarioSnapshot {
  readonly scenarioId: string
  readonly title: string
  readonly description: string
  readonly delegatedActorSub: string
  readonly sessionMode: OfflineScenarioSessionMode
  readonly doors: readonly OfflineScenarioDoorSummary[]
  readonly solarMeters: readonly OfflineScenarioSolarMeterSummary[]
}

export interface OfflineScenarioAuditSummary {
  readonly correlationId: string
  readonly eventTypes: readonly string[]
  readonly substrateReadCount: number
  readonly authorizationOutcome?: string
  readonly authorizationReasonCode?: string
  readonly decisionId?: string
  readonly auditBuffered: boolean
}

export interface OfflineScenarioMetricsSnapshot {
  readonly totalSubstrateReads: number
  readonly totalSolarReads: number
  readonly gridwiseRequestCount: number
  readonly receivedHaCommandTypes: readonly string[]
  readonly zeroActuationCommands: boolean
  readonly zeroActuationGridwise: boolean
}

export interface OfflineScenarioSwitchResult {
  readonly scenario: OfflineScenarioSnapshot
  readonly sessionToken: string
}

export interface OfflineScenarioServerOptions {
  readonly initialScenarioId?: string
  readonly initialNowIso?: string
  readonly bufferCapacity?: number
}

export interface RunningOfflineScenarioServer {
  readonly baseUrl: string
  readonly port: number
  readonly address: string
  listScenarios(): readonly OfflineScenarioDescriptor[]
  getCurrentScenario(): OfflineScenarioSnapshot
  getActiveSessionToken(): string
  setScenario(scenarioId: string): Promise<OfflineScenarioSwitchResult>
  getAuditSummary(correlationId: string): Promise<OfflineScenarioAuditSummary>
  getMetrics(): OfflineScenarioMetricsSnapshot
  close(reason?: string): Promise<void>
}

export const OFFLINE_SCENARIO_CATALOG: readonly OfflineScenarioDescriptor[] = Object.freeze([
  Object.freeze({
    id: 'closed',
    number: 1,
    title: 'Garage closed (fresh)',
    description: 'Main Garage Door closed with matching contact sensor and fresh observation.',
    primary: true,
    aliases: Object.freeze(['fresh-closed', 'closed-fresh']),
  }),
  Object.freeze({
    id: 'open',
    number: 2,
    title: 'Garage open (fresh)',
    description: 'Main Garage Door open with matching contact sensor and fresh observation.',
    primary: true,
    aliases: Object.freeze(['fresh-open', 'open-fresh']),
  }),
  Object.freeze({
    id: 'moving',
    number: 3,
    title: 'Garage moving or partially open',
    description:
      'Main Garage Door actively opening (see also variants: opening, closing, partial).',
    primary: true,
    aliases: Object.freeze(['in-motion']),
  }),
  Object.freeze({
    id: 'contradictory',
    number: 4,
    title: 'Contradictory sensors',
    description:
      'Cover reports closed while companion contact sensor reports open (ambiguous; see also missing-sensor).',
    primary: true,
    aliases: Object.freeze(['ambiguous', 'conflict']),
  }),
  Object.freeze({
    id: 'stale',
    number: 5,
    title: 'Stale reading',
    description:
      'Main Garage Door last observed closed 15 minutes ago, exceeding the 60s freshness budget.',
    primary: true,
    aliases: Object.freeze(['stale-closed']),
  }),
  Object.freeze({
    id: 'ha-disconnected',
    number: 6,
    title: 'Home Assistant disconnected',
    description:
      'Read-only Home Assistant substrate adapter is disconnected (unavailable / dependency_unreachable).',
    primary: true,
    aliases: Object.freeze(['disconnected', 'ha-offline']),
  }),
  Object.freeze({
    id: 'authz-denied',
    number: 7,
    title: 'Authorization denied',
    description:
      'Session delegated to unauthorized caller (user:neighbor) — control plane enforces HTTP 403 with zero sensor reads.',
    primary: true,
    aliases: Object.freeze(['denied', 'unauthorized']),
  }),
  Object.freeze({
    id: 'authz-unavailable',
    number: 8,
    title: 'Authorization unavailable',
    description:
      'OpenFGA policy decision point injected into unavailable fault mode — fail-closed HTTP 503 with zero sensor reads.',
    primary: true,
    aliases: Object.freeze(['pdp-unavailable', 'authz-outage']),
  }),
  Object.freeze({
    id: 'multi-door',
    number: 9,
    title: 'Multiple garage doors',
    description:
      'Left Garage Door fresh closed and Right Garage Door fresh open — unqualified prompts ask for clarification without guessing.',
    primary: true,
    aliases: Object.freeze(['multi', 'two-doors']),
  }),
  Object.freeze({
    id: 'opening',
    title: 'Garage opening (variant of moving)',
    description: 'Main Garage Door actively opening (fresh transitional reading).',
    primary: false,
    aliases: Object.freeze([]),
  }),
  Object.freeze({
    id: 'closing',
    title: 'Garage closing (variant of moving)',
    description:
      'Main Garage Door actively closing (fresh transitional reading — not yet confirmed closed).',
    primary: false,
    aliases: Object.freeze([]),
  }),
  Object.freeze({
    id: 'partial',
    title: 'Garage stopped or partially open (variant of moving)',
    description: 'Main Garage Door stopped at 45% open (stopped_or_partial).',
    primary: false,
    aliases: Object.freeze(['stopped', 'stopped-or-partial']),
  }),
  Object.freeze({
    id: 'missing-sensor',
    title: 'Missing companion sensor (variant of contradictory)',
    description:
      'Companion contact sensor missing from substrate (unknown / sensor_indeterminate).',
    primary: false,
    aliases: Object.freeze(['unknown', 'missing-contact']),
  }),
  Object.freeze({
    id: 'authz-undelegated',
    title: 'Undelegated autonomous agent (variant of authz-denied)',
    description:
      'Autonomous undelegated agent bearer token rejected by OpenFGA with HTTP 403 and zero sensor reads.',
    primary: false,
    aliases: Object.freeze(['undelegated']),
  }),
  Object.freeze({
    id: 'audit-buffered',
    title: 'Audit primary outage buffered locally',
    description:
      'Main Garage Door fresh closed while primary audit sink is unreachable (surfaces audit.buffered warning).',
    primary: false,
    aliases: Object.freeze(['buffered-audit']),
  }),
  Object.freeze({
    id: 'solar-generating',
    title: 'Solar generating (fresh 4,250 W)',
    description: 'Main Solar Array generating 4,250 W (4.25 kW) with fresh observation.',
    primary: false,
    aliases: Object.freeze(['solar-fresh', 'solar']),
  }),
  Object.freeze({
    id: 'solar-zero',
    title: 'Solar confirmed zero (nighttime 0 W)',
    description: 'Main Solar Array confirmed at 0 W (0 kW) with fresh nighttime observation.',
    primary: false,
    aliases: Object.freeze(['solar-night', 'solar-standby']),
  }),
  Object.freeze({
    id: 'solar-missing',
    title: 'Solar telemetry missing or null',
    description:
      'Energy telemetry provider returns null/missing solar_w (unknown; never fabricated as 0 W).',
    primary: false,
    aliases: Object.freeze(['solar-null', 'solar-unknown']),
  }),
  Object.freeze({
    id: 'solar-stale',
    title: 'Solar reading stale',
    description:
      'Main Solar Array last observed 3,100 W 15 minutes ago (known + stale + freshness.stale).',
    primary: false,
    aliases: Object.freeze(['solar-old']),
  }),
  Object.freeze({
    id: 'solar-future-skew',
    title: 'Solar future timestamp skew',
    description:
      'Solar observation timestamp skewed 30 seconds into the future (unknown; never fresh).',
    primary: false,
    aliases: Object.freeze(['solar-skew']),
  }),
  Object.freeze({
    id: 'solar-unavailable',
    title: 'Solar telemetry provider unavailable',
    description:
      'Energy telemetry provider returning HTTP 500 TelemetryUnavailable (unavailable; never 0 W).',
    primary: false,
    aliases: Object.freeze(['solar-offline', 'solar-500']),
  }),
  Object.freeze({
    id: 'solar-authz-denied',
    title: 'Solar authorization denied',
    description:
      'Session delegated to unauthorized caller (user:neighbor) — control plane enforces HTTP 403 with zero upstream telemetry reads.',
    primary: false,
    aliases: Object.freeze(['solar-denied']),
  }),
  Object.freeze({
    id: 'solar-malformed',
    title: 'Solar malformed upstream response',
    description: 'Energy telemetry provider returning malformed JSON (unavailable; never 0 W).',
    primary: false,
    aliases: Object.freeze(['solar-bad-json']),
  }),
])

export function resolveOfflineScenarioId(rawScenarioId: string): string | undefined {
  const normalized = rawScenarioId.trim().toLowerCase()
  if (normalized.length === 0) {
    return undefined
  }
  for (const descriptor of OFFLINE_SCENARIO_CATALOG) {
    if (descriptor.id === normalized || descriptor.aliases.includes(normalized)) {
      return descriptor.id
    }
  }
  return undefined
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

function buildDoorSummaries(
  topology: HouseholdTopology,
  doorIds: readonly string[],
): readonly OfflineScenarioDoorSummary[] {
  return Object.freeze(
    doorIds.map((doorId) => {
      const device = topology.devices.find((d) => d.id === doorId)
      if (device === undefined) {
        throw new Error(`Missing demo topology device "${doorId}"`)
      }
      return Object.freeze({
        doorId: device.id,
        displayName: device.name,
        aliases: Object.freeze([...device.aliases]),
        canonicalEntityIds: Object.freeze([...(device.entity_ids ?? [])]),
      })
    }),
  )
}

function buildSolarMeterSummaries(
  topology: HouseholdTopology,
  meterIds: readonly string[],
): readonly OfflineScenarioSolarMeterSummary[] {
  return Object.freeze(
    meterIds.map((meterId) => {
      const device = topology.devices.find((d) => d.id === meterId)
      if (device === undefined) {
        throw new Error(`Missing demo topology solar meter "${meterId}"`)
      }
      return Object.freeze({
        meterId: device.id,
        displayName: device.name,
        aliases: Object.freeze([...device.aliases]),
        canonicalEntityIds: Object.freeze([...(device.entity_ids ?? [])]),
      })
    }),
  )
}

function resolveGridwiseModeForScenario(scenarioId: string): FakeGridwiseMode {
  switch (scenarioId) {
    case 'solar-zero':
      return { kind: 'zero' }
    case 'solar-missing':
      return { kind: 'null_solar' }
    case 'solar-stale':
      return { kind: 'stale', solarW: 3100, ageSeconds: 900 }
    case 'solar-future-skew':
      return { kind: 'future_skew', solarW: 3100, skewSeconds: 30 }
    case 'solar-unavailable':
      return { kind: 'http_500' }
    case 'solar-malformed':
      return { kind: 'malformed_json' }
    default:
      return { kind: 'generating', solarW: 4250 }
  }
}

function waitForConnectionState(
  client: ReadOnlyHomeAssistantClient,
  target: HaConnectionState,
  timeoutMs = 5_000,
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
  timeoutMs = 5_000,
): Promise<HaStateChangeNotification> {
  return new Promise<HaStateChangeNotification>((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => {
      unsubscribe()
      rejectPromise(new Error('Timed out waiting for HA state_changed notification'))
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

const MAX_CORRELATION_READ_ENTRIES = 1_000
const MAX_IPC_LINE_BYTES = 65_536
const MAX_IPC_DEPTH = 16
const FORBIDDEN_IPC_PROTOTYPE_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
])

/**
 * Per-correlation substrate read counter delegating to
 * `CountingGarageDoorSubstrateReader` so `getAuditSummary(correlationId)`
 * reports the exact number of Home Assistant substrate reads for every request
 * (0 on all authz denials and PDP outages).
 */
class CorrelatedGarageDoorSubstrateReader implements GarageDoorSubstrateReader {
  readonly #inner: CountingGarageDoorSubstrateReader
  readonly #readsByCorrelation = new Map<string, number>()
  #contextStore: RequestContextStore | undefined

  public constructor(inner: CountingGarageDoorSubstrateReader) {
    this.#inner = inner
  }

  public attachContextStore(contextStore: RequestContextStore): void {
    this.#contextStore = contextStore
  }

  public getHealth(): HaConnectionHealthSnapshot {
    return this.#inner.getHealth()
  }

  public getCachedState(entityId: string): CachedHaEntityState | undefined {
    this.#recordReadForActiveCorrelation()
    return this.#inner.getCachedState(entityId)
  }

  public readGarageDoorState(
    resource: HouseholdResourceRefT,
    entityIds: string | readonly string[],
  ): GarageDoorStateOutcomeT {
    this.#recordReadForActiveCorrelation()
    return this.#inner.readGarageDoorState(resource, entityIds)
  }

  public getReadCountForCorrelation(correlationId: string): number {
    return this.#readsByCorrelation.get(correlationId) ?? 0
  }

  public getTotalReadCount(): number {
    return this.#inner.getMetrics().totalStateReadCalls
  }

  #recordReadForActiveCorrelation(): void {
    const corrId = this.#contextStore?.get()?.correlationId
    if (corrId === undefined) {
      return
    }
    const existing = this.#readsByCorrelation.get(corrId)
    if (existing !== undefined) {
      this.#readsByCorrelation.set(corrId, existing + 1)
      return
    }
    while (this.#readsByCorrelation.size >= MAX_CORRELATION_READ_ENTRIES) {
      const oldest = this.#readsByCorrelation.keys().next().value
      if (oldest === undefined) {
        break
      }
      this.#readsByCorrelation.delete(oldest)
    }
    this.#readsByCorrelation.set(corrId, 1)
  }
}

class CorrelatedSolarGenerationSubstrateReader implements SolarGenerationSubstrateReader {
  readonly #inner: CountingSolarGenerationSubstrateReader
  readonly #readsByCorrelation = new Map<string, number>()
  #contextStore: RequestContextStore | undefined

  public constructor(inner: CountingSolarGenerationSubstrateReader) {
    this.#inner = inner
  }

  public attachContextStore(contextStore: RequestContextStore): void {
    this.#contextStore = contextStore
  }

  public readSolarGenerationState(
    resource: HouseholdResourceRefT,
  ): Promise<SolarGenerationStateOutcomeT> {
    const corrId = this.#contextStore?.get()?.correlationId
    if (corrId !== undefined) {
      const existing = this.#readsByCorrelation.get(corrId)
      if (existing !== undefined) {
        this.#readsByCorrelation.set(corrId, existing + 1)
      } else {
        while (this.#readsByCorrelation.size >= MAX_CORRELATION_READ_ENTRIES) {
          const oldest = this.#readsByCorrelation.keys().next().value
          if (oldest === undefined) {
            break
          }
          this.#readsByCorrelation.delete(oldest)
        }
        this.#readsByCorrelation.set(corrId, 1)
      }
    }
    return this.#inner.readSolarGenerationState(resource)
  }

  public getReadCountForCorrelation(correlationId: string): number {
    return this.#readsByCorrelation.get(correlationId) ?? 0
  }

  public getTotalReadCount(): number {
    return this.#inner.getMetrics().readSolarGenerationStateCalls
  }
}

interface ScenarioHaSpec {
  readonly mainCover: HaEntityState
  readonly mainContact: HaEntityState | null
  readonly leftCover: HaEntityState
  readonly leftContact: HaEntityState
  readonly rightCover: HaEntityState
  readonly rightContact: HaEntityState
  readonly ambA: HaEntityState
  readonly ambB: HaEntityState
}

function buildScenarioHaStates(scenarioId: string, tsIso: string): ScenarioHaSpec {
  const defaultMainCover = makeHaState('cover.main_garage_door', 'closed', tsIso, {
    device_class: 'garage',
    current_position: 0,
  })
  const defaultMainContact = makeHaState('binary_sensor.main_garage_door_contact', 'off', tsIso, {
    device_class: 'garage_door',
  })

  let mainCover = defaultMainCover
  let mainContact: HaEntityState | null = defaultMainContact

  switch (scenarioId) {
    case 'open':
      mainCover = makeHaState('cover.main_garage_door', 'open', tsIso, {
        device_class: 'garage',
        current_position: 100,
      })
      mainContact = makeHaState('binary_sensor.main_garage_door_contact', 'on', tsIso, {
        device_class: 'garage_door',
      })
      break

    case 'moving':
    case 'opening':
      mainCover = makeHaState('cover.main_garage_door', 'opening', tsIso, {
        device_class: 'garage',
        current_position: 35,
      })
      mainContact = makeHaState('binary_sensor.main_garage_door_contact', 'on', tsIso, {
        device_class: 'garage_door',
      })
      break

    case 'closing':
      mainCover = makeHaState('cover.main_garage_door', 'closing', tsIso, {
        device_class: 'garage',
        current_position: 40,
      })
      mainContact = makeHaState('binary_sensor.main_garage_door_contact', 'on', tsIso, {
        device_class: 'garage_door',
      })
      break

    case 'partial':
      mainCover = makeHaState('cover.main_garage_door', 'open', tsIso, {
        device_class: 'garage',
        current_position: 45,
      })
      mainContact = makeHaState('binary_sensor.main_garage_door_contact', 'on', tsIso, {
        device_class: 'garage_door',
      })
      break

    case 'contradictory':
      mainCover = makeHaState('cover.main_garage_door', 'closed', tsIso, {
        device_class: 'garage',
        current_position: 0,
      })
      mainContact = makeHaState('binary_sensor.main_garage_door_contact', 'on', tsIso, {
        device_class: 'garage_door',
      })
      break

    case 'missing-sensor':
      mainCover = makeHaState('cover.main_garage_door', 'closed', tsIso, {
        device_class: 'garage',
        current_position: 0,
      })
      mainContact = null
      break

    default:
      break
  }

  return {
    mainCover,
    mainContact,
    leftCover: makeHaState('cover.left_garage_door', 'closed', tsIso, {
      device_class: 'garage',
      current_position: 0,
    }),
    leftContact: makeHaState('binary_sensor.left_garage_door_contact', 'off', tsIso, {
      device_class: 'garage_door',
    }),
    rightCover: makeHaState('cover.right_garage_door', 'open', tsIso, {
      device_class: 'garage',
      current_position: 100,
    }),
    rightContact: makeHaState('binary_sensor.right_garage_door_contact', 'on', tsIso, {
      device_class: 'garage_door',
    }),
    ambA: makeHaState('cover.ambiguous_garage_a', 'closed', tsIso, {
      device_class: 'garage',
      current_position: 0,
    }),
    ambB: makeHaState('cover.ambiguous_garage_b', 'closed', tsIso, {
      device_class: 'garage',
      current_position: 0,
    }),
  }
}

function haSpecToArray(spec: ScenarioHaSpec): readonly HaEntityState[] {
  const states: HaEntityState[] = [
    spec.mainCover,
    spec.leftCover,
    spec.leftContact,
    spec.rightCover,
    spec.rightContact,
    spec.ambA,
    spec.ambB,
  ]
  if (spec.mainContact !== null) {
    states.push(spec.mainContact)
  }
  return states
}

/**
 * Starts the offline local synthetic household scenario server backed by the
 * real `#35` NestJS/Fastify governed control plane on loopback `127.0.0.1:0`.
 */
export async function startOfflineScenarioServer(
  options: OfflineScenarioServerOptions = {},
): Promise<RunningOfflineScenarioServer> {
  const initialScenarioId = resolveOfflineScenarioId(options.initialScenarioId ?? 'closed')
  if (initialScenarioId === undefined) {
    throw new RangeError(`Unknown initial scenario "${options.initialScenarioId ?? ''}"`)
  }

  const haAuth = `synth-ha-cli-${randomBytes(16).toString('hex')}`
  const gridwiseAuth = `synth-gridwise-cli-${randomBytes(16).toString('hex')}`
  let lastPushMs = Date.parse(options.initialNowIso ?? '2026-08-06T12:00:00.000Z')
  let logicalNowMs = lastPushMs + 5_000
  const now = (): Date => new Date(logicalNowMs)

  const nextFreshTsIso = (): string => {
    lastPushMs = Math.max(lastPushMs + 10_000, logicalNowMs + 1_000)
    logicalNowMs = lastPushMs + 5_000
    return new Date(lastPushMs).toISOString()
  }

  const initialTsIso = new Date(lastPushMs).toISOString()
  const initialHaSpec = buildScenarioHaStates('closed', initialTsIso)
  const haServer = new FakeHomeAssistantServer({
    acceptedTokens: [haAuth],
    haVersion: '2026.8.0-interactive-cli-offline',
    initialStates: haSpecToArray(initialHaSpec),
  })
  const gridwiseServer = new FakeGridwiseServer({
    acceptedTokens: [gridwiseAuth],
    initialMode: { kind: 'generating', solarW: 4250 },
    now,
  })

  const { url: haUrl } = await haServer.start()
  const { baseUrl: gridwiseBaseUrl } = await gridwiseServer.start()
  const haClient = new ReadOnlyHomeAssistantClient({
    config: {
      url: haUrl,
      credential: new HomeAssistantCredentialBox(haAuth),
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
  const gridwiseClient = new ReadOnlyGridwiseClient({
    config: {
      baseUrl: gridwiseBaseUrl,
      credential: new GridwiseCredentialBox(gridwiseAuth),
      timeoutMs: 1_500,
      maxAgeSeconds: 60,
      maxFutureSkewSeconds: 5,
    },
    now,
  })

  let controlPlane: RunningGovernedControlPlane | undefined
  try {
    await haClient.connect()

    const topology = createGovernedDemoTopology()
    const singleDoorSummaries = buildDoorSummaries(topology, ['door:garage-main'])
    const multiDoorSummaries = buildDoorSummaries(topology, [
      'door:garage-left',
      'door:garage-right',
    ])
    const solarMeterSummaries = buildSolarMeterSummaries(topology, ['energy:solar-main'])

    const countingReader = new CountingGarageDoorSubstrateReader(haClient)
    const correlatedReader = new CorrelatedGarageDoorSubstrateReader(countingReader)
    const countingSolarReader = new CountingSolarGenerationSubstrateReader(gridwiseClient)
    const correlatedSolarReader = new CorrelatedSolarGenerationSubstrateReader(countingSolarReader)
    const issuer = createSyntheticTokenIssuer({
      algorithm: 'EdDSA',
      now,
      defaultTtlSeconds: 86_400,
    })

    controlPlane = await startGovernedControlPlane({
      silentLogs: true,
      identity: {
        verifier: issuer.verifierConfig,
        normalization: issuer.defaultNormalizationPolicy,
      },
      topology,
      reader: correlatedReader,
      solarReader: correlatedSolarReader,
      authorization: {
        kind: 'openfga_reference',
        tuples: createGovernedDemoAuthorizationTuples(),
      },
      audit: {
        bufferCapacity: options.bufferCapacity ?? 128,
      },
      clock: now,
    })
    correlatedReader.attachContextStore(controlPlane.contextStore)
    correlatedSolarReader.attachContextStore(controlPlane.contextStore)

    let haDisconnected = false
    let releaseAuthHold: (() => void) | undefined
    let activeScenario!: OfflineScenarioSnapshot
    let activeSessionToken = ''

    const mintSessionTokenForScenario = (scenarioId: string): string => {
      if (scenarioId === 'authz-denied' || scenarioId === 'solar-authz-denied') {
        return issuer.issueDelegatedAgentToken({
          sub: HOME_STATUS_PRINCIPAL_SUB,
          actorSub: 'user:neighbor',
          ttlSeconds: 86_400,
        })
      }
      if (scenarioId === 'authz-undelegated') {
        return issuer.issueAutonomousAgentToken({
          sub: HOME_STATUS_PRINCIPAL_SUB,
          ttlSeconds: 86_400,
        })
      }
      return issuer.issueDelegatedAgentToken({
        sub: HOME_STATUS_PRINCIPAL_SUB,
        actorSub: 'user:homeowner',
        ttlSeconds: 86_400,
      })
    }

    const ensureHaConnectedWithSpec = async (
      spec: ScenarioHaSpec,
      tsIso: string,
    ): Promise<void> => {
      if (haDisconnected) {
        haServer.setStates(haSpecToArray(spec))
        haServer.setOnAuth(undefined)
        const waitConnected = waitForConnectionState(haClient, 'connected')
        const release = releaseAuthHold
        releaseAuthHold = undefined
        release?.()
        await waitConnected
        haDisconnected = false
        return
      }

      await pushAndWait(haServer, haClient, 'cover.main_garage_door', spec.mainCover, tsIso)
      await pushAndWait(
        haServer,
        haClient,
        'binary_sensor.main_garage_door_contact',
        spec.mainContact,
        tsIso,
      )
      await pushAndWait(haServer, haClient, 'cover.left_garage_door', spec.leftCover, tsIso)
      await pushAndWait(
        haServer,
        haClient,
        'binary_sensor.left_garage_door_contact',
        spec.leftContact,
        tsIso,
      )
      await pushAndWait(haServer, haClient, 'cover.right_garage_door', spec.rightCover, tsIso)
      await pushAndWait(
        haServer,
        haClient,
        'binary_sensor.right_garage_door_contact',
        spec.rightContact,
        tsIso,
      )
    }

    const ensureHaDisconnected = async (): Promise<void> => {
      if (haDisconnected) {
        return
      }
      haServer.setOnAuth(({ reply }) => {
        releaseAuthHold = reply
      })
      const waitReconnecting = waitForConnectionState(haClient, 'reconnecting')
      haServer.dropAllConnections()
      await waitReconnecting
      haDisconnected = true
    }

    const cp = controlPlane

    const applyScenario = async (rawScenarioId: string): Promise<OfflineScenarioSwitchResult> => {
      const scenarioId = resolveOfflineScenarioId(rawScenarioId)
      if (scenarioId === undefined) {
        throw new RangeError(`Unknown offline scenario "${rawScenarioId}"`)
      }
      const descriptor = OFFLINE_SCENARIO_CATALOG.find((item) => item.id === scenarioId)
      if (descriptor === undefined) {
        throw new RangeError(`Missing descriptor for scenario "${scenarioId}"`)
      }

      // Restore OpenFGA and primary audit sink before applying scenario-specific faults.
      cp.openFgaAdapter?.setAvailability(
        scenarioId === 'authz-unavailable' ? 'unavailable' : 'healthy',
      )

      if (scenarioId === 'audit-buffered') {
        cp.primaryAuditSink?.simulateOutage('Simulated primary audit sink outage for local CLI.')
      } else {
        cp.primaryAuditSink?.restore()
        await cp.bufferedAuditSink?.flushBuffer()
      }

      if (scenarioId === 'ha-disconnected') {
        await ensureHaDisconnected()
      } else {
        const tsIso = nextFreshTsIso()
        const spec = buildScenarioHaStates(scenarioId, tsIso)
        await ensureHaConnectedWithSpec(spec, tsIso)
        if (scenarioId === 'stale') {
          // Advance logical clock 15 minutes past the fresh closed observation (> 60s budget).
          logicalNowMs = lastPushMs + 15 * 60_000
        }
      }

      gridwiseServer.setMode(resolveGridwiseModeForScenario(scenarioId))

      const sessionMode: OfflineScenarioSessionMode =
        scenarioId === 'authz-denied' || scenarioId === 'solar-authz-denied'
          ? 'delegated_unauthorized_neighbor'
          : scenarioId === 'authz-undelegated'
            ? 'autonomous_undelegated_agent'
            : 'delegated_homeowner'
      const delegatedActorSub =
        scenarioId === 'authz-denied' || scenarioId === 'solar-authz-denied'
          ? 'user:neighbor'
          : 'user:homeowner'
      const doors = scenarioId === 'multi-door' ? multiDoorSummaries : singleDoorSummaries

      activeSessionToken = mintSessionTokenForScenario(scenarioId)
      activeScenario = Object.freeze({
        scenarioId: descriptor.id,
        title: descriptor.title,
        description: descriptor.description,
        delegatedActorSub,
        sessionMode,
        doors,
        solarMeters: solarMeterSummaries,
      })

      return Object.freeze({
        scenario: activeScenario,
        sessionToken: activeSessionToken,
      })
    }

    await applyScenario(initialScenarioId)

    let closePromise: Promise<void> | undefined
    const close = (reason = 'offline_scenario_server_shutdown'): Promise<void> => {
      if (closePromise !== undefined) {
        return closePromise
      }
      closePromise = (async () => {
        haServer.setOnAuth(undefined)
        const release = releaseAuthHold
        releaseAuthHold = undefined
        release?.()
        await cp.close(reason)
        await haClient.close()
        await haServer.stop()
        await gridwiseServer.stop()
      })()
      return closePromise
    }

    return Object.freeze({
      baseUrl: cp.url,
      port: cp.port,
      address: cp.address,
      listScenarios: () => OFFLINE_SCENARIO_CATALOG,
      getCurrentScenario: () => activeScenario,
      getActiveSessionToken: () => activeSessionToken,
      setScenario: applyScenario,
      getAuditSummary: async (correlationId: string): Promise<OfflineScenarioAuditSummary> => {
        const events = await cp.auditSink.queryByCorrelationId(correlationId)
        const authzEvent = events.find((event) => event.event_type === 'household.authz.decided')
        const bufferHealth = await cp.auditSink.getHealth()
        const combinedReadCount =
          correlatedReader.getReadCountForCorrelation(correlationId) +
          correlatedSolarReader.getReadCountForCorrelation(correlationId)
        return Object.freeze({
          correlationId,
          eventTypes: Object.freeze(events.map((event) => event.event_type)),
          substrateReadCount: combinedReadCount,
          ...(authzEvent !== undefined && authzEvent.event_type === 'household.authz.decided'
            ? {
                authorizationOutcome: authzEvent.outcome,
                authorizationReasonCode: authzEvent.reason_code,
                decisionId: authzEvent.decision_id,
              }
            : {}),
          auditBuffered:
            bufferHealth.status === 'degraded_buffering' || bufferHealth.bufferedCount > 0,
        })
      },
      getMetrics: (): OfflineScenarioMetricsSnapshot => {
        const receivedHaCommandTypes = Object.freeze([...haServer.getReceivedCommandTypes()])
        const zeroActuationCommands = receivedHaCommandTypes.every((cmd) =>
          READ_ONLY_HA_COMMAND_SET.has(cmd),
        )
        const zeroActuationGridwise = gridwiseServer.hasOnlyAllowedReadOnlyRequests()
        return Object.freeze({
          totalSubstrateReads: correlatedReader.getTotalReadCount(),
          totalSolarReads: correlatedSolarReader.getTotalReadCount(),
          gridwiseRequestCount: gridwiseServer.getRequestCount(),
          receivedHaCommandTypes,
          zeroActuationCommands,
          zeroActuationGridwise,
        })
      },
      close,
    })
  } catch (error) {
    if (controlPlane !== undefined) {
      await controlPlane.close('offline_scenario_server_init_failed').catch(() => undefined)
    }
    await haClient.close().catch(() => undefined)
    await haServer.stop().catch(() => undefined)
    await gridwiseServer.stop().catch(() => undefined)
    throw error
  }
}

interface IpcRequestEnvelope {
  readonly id?: unknown
  readonly cmd?: unknown
  readonly scenarioId?: unknown
  readonly correlationId?: unknown
}

function containsForbiddenIpcPrototypeKey(value: unknown, depth = 0): boolean {
  if (depth > MAX_IPC_DEPTH) {
    return true
  }
  if (typeof value !== 'object' || value === null) {
    return false
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      if (containsForbiddenIpcPrototypeKey(item, depth + 1)) {
        return true
      }
    }
    return false
  }
  const record = value as Record<string, unknown>
  for (const key of Object.getOwnPropertyNames(record)) {
    if (FORBIDDEN_IPC_PROTOTYPE_KEYS.has(key)) {
      return true
    }
    if (containsForbiddenIpcPrototypeKey(record[key], depth + 1)) {
      return true
    }
  }
  return false
}

function parseSafeIpcRequest(
  rawLine: string,
):
  | { readonly ok: true; readonly envelope: IpcRequestEnvelope }
  | { readonly ok: false; readonly error: string } {
  if (Buffer.byteLength(rawLine, 'utf8') > MAX_IPC_LINE_BYTES) {
    return { ok: false, error: 'IPC command exceeds maximum permitted size.' }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(rawLine)
  } catch {
    return { ok: false, error: 'Malformed JSON IPC command.' }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, error: 'Malformed JSON IPC command.' }
  }
  if (containsForbiddenIpcPrototypeKey(parsed)) {
    return { ok: false, error: 'IPC command contains forbidden prototype keys.' }
  }
  return { ok: true, envelope: parsed as IpcRequestEnvelope }
}

function writeJsonLine(payload: unknown): void {
  process.stdout.write(`${JSON.stringify(payload)}\n`)
}

function parseInitialScenarioArg(argv: readonly string[]): string {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === undefined) continue
    if (arg.startsWith('--scenario=')) {
      return arg.slice('--scenario='.length)
    }
    if (arg === '--scenario' && argv[i + 1] !== undefined) {
      return argv[i + 1] ?? 'closed'
    }
  }
  return 'closed'
}

async function runStdioIpcServer(): Promise<void> {
  const initialScenarioId = parseInitialScenarioArg(process.argv.slice(2))
  const server = await startOfflineScenarioServer({ initialScenarioId })

  let shutdownPromise: Promise<void> | undefined
  const shutdown = (reason: string): Promise<void> => {
    if (shutdownPromise !== undefined) {
      return shutdownPromise
    }
    shutdownPromise = server.close(reason)
    return shutdownPromise
  }

  const rl = createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  })

  const onSignal = (signal: NodeJS.Signals): void => {
    rl.close()
    void shutdown(`signal_${signal}`)
  }

  process.once('SIGINT', onSignal)
  process.once('SIGTERM', onSignal)

  writeJsonLine({
    type: 'ready',
    baseUrl: server.baseUrl,
    scenario: server.getCurrentScenario(),
    sessionToken: server.getActiveSessionToken(),
    scenarios: server.listScenarios(),
  })

  // Process JSON-lines commands sequentially so scenario switches and reads
  // never race on the control-plane harness.
  try {
    for await (const rawLine of rl) {
      const trimmed = rawLine.trim()
      if (trimmed.length === 0) {
        continue
      }

      const parsed = parseSafeIpcRequest(trimmed)
      if (!parsed.ok) {
        writeJsonLine({ id: undefined, ok: false, error: parsed.error })
        continue
      }

      const req = parsed.envelope
      const id = typeof req.id === 'string' ? req.id : undefined
      try {
        switch (req.cmd) {
          case 'set_scenario': {
            if (typeof req.scenarioId !== 'string') {
              writeJsonLine({ id, ok: false, error: 'Missing scenarioId.' })
              break
            }
            const switched = await server.setScenario(req.scenarioId)
            writeJsonLine({
              id,
              ok: true,
              scenario: switched.scenario,
              sessionToken: switched.sessionToken,
            })
            break
          }

          case 'get_audit_summary': {
            if (typeof req.correlationId !== 'string' || req.correlationId.length === 0) {
              writeJsonLine({ id, ok: false, error: 'Missing correlationId.' })
              break
            }
            const summary = await server.getAuditSummary(req.correlationId)
            writeJsonLine({ id, ok: true, summary })
            break
          }

          case 'get_metrics': {
            writeJsonLine({ id, ok: true, metrics: server.getMetrics() })
            break
          }

          case 'shutdown': {
            await shutdown('ipc_shutdown')
            writeJsonLine({ id, ok: true })
            rl.close()
            break
          }

          default:
            writeJsonLine({
              id,
              ok: false,
              error: `Unsupported IPC command "${String(req.cmd)}".`,
            })
            break
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        writeJsonLine({ id, ok: false, error: message })
      }
    }
  } finally {
    process.off('SIGINT', onSignal)
    process.off('SIGTERM', onSignal)
    await shutdown('stdin_closed')
  }
}

function isExecutedDirectly(): boolean {
  const entryArg = process.argv[1]
  if (entryArg === undefined) {
    return false
  }
  try {
    return realpathSync(resolve(entryArg)) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (isExecutedDirectly()) {
  void runStdioIpcServer().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    process.stderr.write(`Offline scenario server failed: ${message}\n`)
    process.exitCode = 1
  })
}
