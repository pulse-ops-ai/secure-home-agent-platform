/**
 * Self-contained executable offline HTTP demonstration for GitHub Issue #35:
 * `GET /v1/garage/doors/{doorId}/state` — the first governed read-only
 * household product endpoint.
 *
 * Boots a REAL NestJS/Fastify control-plane HTTP server on loopback
 * (`127.0.0.1:0`) composing:
 * - `#32` `VerifiedIdentityBoundary` + ephemeral in-memory `SyntheticTokenIssuer`
 * - `#33` `OpenFgaReferenceAuthorizationAdapter` (`household-model.fga` v1.0.0)
 * - `#30` `HouseholdTopology` (canonical IDs only — zero alias/fuzzy routing)
 * - `#29`/`#31` `FakeHomeAssistantServer` + `ReadOnlyHomeAssistantClient` +
 *   `CountingGarageDoorSubstrateReader` + `GarageDoorStateService`
 * - `#34` `BufferedHouseholdAuditSink` + `HouseholdAuditTrace`
 * - `#28` `@secure-home/api-contracts` (`GetGarageDoorState`)
 *
 * Security & hygiene guarantees:
 * - Zero live Home Assistant connections, zero committed keys or tokens.
 * - Zero `console.*` calls (`process.stdout.write` / `process.stderr.write` only).
 * - Side-effect-free on import: executes CLI only when run directly
 *   (`node dist/garage-api/garage-http-demo.js [--json]`).
 */
import { randomBytes } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { GetGarageDoorState, validateOperationResponse } from '@secure-home/api-contracts'
import {
  ProblemDetails,
  type GarageDoorStateResourceResponseT,
  type ProblemDetailsT,
} from '@secure-home/contracts'
import { type HouseholdAuditEventT } from '@secure-home/events'

import { HOUSEHOLD_GARAGE_FIXTURE_TUPLES } from '../authorization/index.js'
import { FakeHomeAssistantServer } from '../home-assistant/fake-server.js'
import {
  HomeAssistantCredentialBox,
  READ_ONLY_HA_COMMAND_TYPES,
  ReadOnlyHomeAssistantClient,
  type HaConnectionState,
  type HaEntityState,
  type HaStateChangeNotification,
} from '../home-assistant/index.js'
import { createSyntheticTokenIssuer } from '../identity/test-issuer.js'
import {
  parseHouseholdTopology,
  TOPOLOGY_SCHEMA_VERSION,
  type HouseholdTopology,
} from '../topology/index.js'
import { type RunningGovernedControlPlane, startGovernedControlPlane } from './garage-api.module.js'
import { CountingGarageDoorSubstrateReader } from './tokens.js'

export interface GarageHttpDemoScenarioRecord {
  readonly id: string
  readonly title: string
  readonly method: 'GET'
  readonly path: string
  readonly caller: string
  readonly httpStatus: number
  readonly correlationId: string
  readonly outcome: string
  readonly position?: string
  readonly freshness?: 'fresh' | 'stale'
  readonly reasonCode?: string
  readonly problemCode?: string
  readonly warningCodes: readonly string[]
  readonly substrateReadCount: number
  readonly auditEventTypes: readonly string[]
  readonly auditCausalChainValid: boolean
  readonly passed: boolean
}

export interface GarageHttpOfflineDemoReport {
  readonly title: string
  readonly endpoint: string
  readonly operationId: string
  readonly executedAtIso: string
  readonly totalScenarios: number
  readonly passedScenarios: number
  readonly allPassed: boolean
  readonly allContractsValid: boolean
  readonly allZeroReadDenialsVerified: boolean
  readonly allAuditTracesJoined: boolean
  readonly receivedHaCommandTypes: readonly string[]
  readonly zeroActuationCommands: boolean
  readonly zeroSubstrateLeakage: boolean
  readonly zeroSecretLeakage: boolean
  readonly scenarios: readonly GarageHttpDemoScenarioRecord[]
}

const READ_ONLY_COMMAND_SET: ReadonlySet<string> = new Set(READ_ONLY_HA_COMMAND_TYPES)

const SUBSTRATE_LEAK_SENTINELS: readonly string[] = Object.freeze([
  'cover.main_garage_door',
  'binary_sensor.main_garage_door_contact',
  'cover.left_garage_door',
  'binary_sensor.left_garage_door_contact',
  'cover.right_garage_door',
  'binary_sensor.right_garage_door_contact',
  'lock.front_door',
  'camera.front_porch',
])

/**
 * Combined offline household topology aligned with `HOUSEHOLD_GARAGE_FIXTURE_TUPLES`
 * (`door:garage-main`, `door:garage-left`, `door:garage-right`, `lock:front-door`,
 * `camera:front-porch`).
 */
export function createGovernedDemoTopology(): HouseholdTopology {
  return parseHouseholdTopology({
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
        aliases: ['main garage'],
        sensitivity: 'household-sensitive',
        substrate_area_id: 'ha_area_garage',
      },
      {
        id: 'area:front-entry',
        home_id: 'home:primary',
        name: 'Front Entry',
        aliases: ['front entryway'],
        sensitivity: 'high-risk',
        substrate_area_id: 'ha_area_front_entry',
      },
    ],
    devices: [
      {
        id: 'door:garage-main',
        home_id: 'home:primary',
        area_id: 'area:garage',
        name: 'Main Garage Door',
        aliases: ['garage door', 'main garage'],
        capability_class: 'capability:garage_door',
        sensitivity: 'household-sensitive',
        primary_entity_id: 'entity:garage-main-cover',
        entity_ids: ['entity:garage-main-cover', 'entity:garage-main-contact'],
        substrate_device_id: 'ha_dev_garage_main',
      },
      {
        id: 'door:garage-left',
        home_id: 'home:primary',
        area_id: 'area:garage',
        name: 'Left Garage Door',
        aliases: ['left garage'],
        capability_class: 'capability:garage_door',
        sensitivity: 'household-sensitive',
        primary_entity_id: 'entity:garage-left-cover',
        entity_ids: ['entity:garage-left-cover', 'entity:garage-left-contact'],
        substrate_device_id: 'ha_dev_garage_left',
      },
      {
        id: 'door:garage-right',
        home_id: 'home:primary',
        area_id: 'area:garage',
        name: 'Right Garage Door',
        aliases: ['right garage'],
        capability_class: 'capability:garage_door',
        sensitivity: 'household-sensitive',
        primary_entity_id: 'entity:garage-right-cover',
        entity_ids: ['entity:garage-right-cover', 'entity:garage-right-contact'],
        substrate_device_id: 'ha_dev_garage_right',
      },
      {
        id: 'lock:front-door',
        home_id: 'home:primary',
        area_id: 'area:front-entry',
        name: 'Front Door Lock',
        aliases: ['front lock'],
        capability_class: 'capability:lock',
        sensitivity: 'high-risk',
        primary_entity_id: 'entity:front-door-lock',
        entity_ids: ['entity:front-door-lock'],
        substrate_device_id: 'ha_dev_front_lock',
      },
      {
        id: 'camera:front-porch',
        home_id: 'home:primary',
        area_id: 'area:front-entry',
        name: 'Front Porch Camera',
        aliases: ['front camera'],
        capability_class: 'capability:camera',
        sensitivity: 'high-risk',
        primary_entity_id: 'entity:front-porch-camera',
        entity_ids: ['entity:front-porch-camera'],
        substrate_device_id: 'ha_dev_front_porch_cam',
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
      {
        id: 'entity:garage-left-cover',
        home_id: 'home:primary',
        area_id: 'area:garage',
        device_id: 'door:garage-left',
        name: 'Left Garage Door Cover',
        aliases: [],
        capability_class: 'capability:garage_door',
        sensitivity: 'household-sensitive',
        substrate_entity_id: 'cover.left_garage_door',
        role: 'primary',
        priority: 0,
      },
      {
        id: 'entity:garage-left-contact',
        home_id: 'home:primary',
        area_id: 'area:garage',
        device_id: 'door:garage-left',
        name: 'Left Garage Door Contact Sensor',
        aliases: [],
        capability_class: 'capability:garage_door',
        sensitivity: 'household-sensitive',
        substrate_entity_id: 'binary_sensor.left_garage_door_contact',
        role: 'sensor',
        priority: 10,
      },
      {
        id: 'entity:garage-right-cover',
        home_id: 'home:primary',
        area_id: 'area:garage',
        device_id: 'door:garage-right',
        name: 'Right Garage Door Cover',
        aliases: [],
        capability_class: 'capability:garage_door',
        sensitivity: 'household-sensitive',
        substrate_entity_id: 'cover.right_garage_door',
        role: 'primary',
        priority: 0,
      },
      {
        id: 'entity:garage-right-contact',
        home_id: 'home:primary',
        area_id: 'area:garage',
        device_id: 'door:garage-right',
        name: 'Right Garage Door Contact Sensor',
        aliases: [],
        capability_class: 'capability:garage_door',
        sensitivity: 'household-sensitive',
        substrate_entity_id: 'binary_sensor.right_garage_door_contact',
        role: 'sensor',
        priority: 10,
      },
      {
        id: 'entity:front-door-lock',
        home_id: 'home:primary',
        area_id: 'area:front-entry',
        device_id: 'lock:front-door',
        name: 'Front Door Deadbolt',
        aliases: [],
        capability_class: 'capability:lock',
        sensitivity: 'high-risk',
        substrate_entity_id: 'lock.front_door',
        role: 'primary',
        priority: 0,
      },
      {
        id: 'entity:front-porch-camera',
        home_id: 'home:primary',
        area_id: 'area:front-entry',
        device_id: 'camera:front-porch',
        name: 'Front Porch Camera Feed',
        aliases: [],
        capability_class: 'capability:camera',
        sensitivity: 'high-risk',
        substrate_entity_id: 'camera.front_porch',
        role: 'primary',
        priority: 0,
      },
    ],
  })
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

function verifyCausalChain(
  events: readonly HouseholdAuditEventT[],
  expectedCorrelationId: string,
): boolean {
  if (events.length === 0) {
    return false
  }
  for (let i = 0; i < events.length; i += 1) {
    const current = events[i]
    if (current === undefined || current.correlation_id !== expectedCorrelationId) {
      return false
    }
    if (i > 0) {
      const previous = events[i - 1]
      if (previous === undefined || current.causation_id !== previous.event_id) {
        return false
      }
    }
  }
  return true
}

/**
 * Executes the complete self-contained offline HTTP demonstration against a
 * real NestJS/Fastify server on `127.0.0.1:0` and returns a deterministic
 * structured report. Leaves zero open sockets or timers.
 */
export async function runGarageHttpOfflineDemo(): Promise<GarageHttpOfflineDemoReport> {
  const ephemeralHaAuth = `offline-http-demo-${randomBytes(16).toString('hex')}`
  const credentialBox = new HomeAssistantCredentialBox(ephemeralHaAuth)

  // Anchor clock inside FIXTURE_TIMESTAMPS active window (`2026-08-06T12:00:10Z`):
  // - `user:guest-active` expires at 18:00:00Z (active)
  // - `user:guest-expired` expired at 11:00:00Z (expired)
  // - `agent:expired-delegate` expired at 11:30:00Z (expired)
  let currentTimeMs = Date.parse('2026-08-06T12:00:10.000Z')
  const now = (): Date => new Date(currentTimeMs)
  let activeSubId: number | undefined

  const initialTs = '2026-08-06T12:00:00.000Z'
  const haServer = new FakeHomeAssistantServer({
    acceptedTokens: [ephemeralHaAuth],
    haVersion: '2026.8.0-offline-http-demo',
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
    onGetStates: ({ subscriptionId, reply }) => {
      activeSubId = subscriptionId
      reply()
    },
  })

  const tokenIssuer = createSyntheticTokenIssuer({
    algorithm: 'EdDSA',
    now,
    defaultTtlSeconds: 28_800,
  })

  const tokens = {
    homeowner: tokenIssuer.issueUserToken({ sub: 'user:homeowner', ttlSeconds: 28_800 }),
    neighbor: tokenIssuer.issueUserToken({ sub: 'user:neighbor', ttlSeconds: 28_800 }),
    guestActive: tokenIssuer.issueUserToken({ sub: 'user:guest-active', ttlSeconds: 28_800 }),
    guestExpired: tokenIssuer.issueUserToken({ sub: 'user:guest-expired', ttlSeconds: 28_800 }),
    expiredHomeowner: tokenIssuer.issueUserToken({ sub: 'user:homeowner', ttlSeconds: -120 }),
    delegatedAgent: tokenIssuer.issueDelegatedAgentToken({
      sub: 'agent:home-status',
      actorSub: 'user:homeowner',
      ttlSeconds: 28_800,
    }),
    autonomousAgent: tokenIssuer.issueAutonomousAgentToken({
      sub: 'agent:home-status',
      ttlSeconds: 28_800,
    }),
    rogueAgent: tokenIssuer.issueDelegatedAgentToken({
      sub: 'agent:rogue',
      actorSub: 'user:homeowner',
      ttlSeconds: 28_800,
    }),
    expiredDelegateAgent: tokenIssuer.issueDelegatedAgentToken({
      sub: 'agent:expired-delegate',
      actorSub: 'user:homeowner',
      ttlSeconds: 28_800,
    }),
  } as const

  const secretSentinels: readonly string[] = Object.freeze([
    ephemeralHaAuth,
    tokens.homeowner,
    tokens.neighbor,
    tokens.guestActive,
    tokens.guestExpired,
    tokens.expiredHomeowner,
    tokens.delegatedAgent,
    tokens.autonomousAgent,
    tokens.rogueAgent,
    tokens.expiredDelegateAgent,
  ])

  const scenarios: GarageHttpDemoScenarioRecord[] = []
  const rawPayloadsForLeakScan: string[] = []
  let allContractsValid = true
  let allZeroReadDenialsVerified = true
  let allAuditTracesJoined = true

  let haClient: ReadOnlyHomeAssistantClient | undefined
  let controlPlane: RunningGovernedControlPlane | undefined

  try {
    const { url: haUrl } = await haServer.start()

    haClient = new ReadOnlyHomeAssistantClient({
      config: {
        url: haUrl,
        credential: credentialBox,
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
    const countingReader = new CountingGarageDoorSubstrateReader(haClient)

    await haClient.connect()

    controlPlane = await startGovernedControlPlane({
      silentLogs: true,
      identity: {
        verifier: tokenIssuer.verifierConfig,
        normalization: tokenIssuer.defaultNormalizationPolicy,
      },
      topology: createGovernedDemoTopology(),
      reader: countingReader,
      authorization: {
        kind: 'openfga_reference',
        tuples: HOUSEHOLD_GARAGE_FIXTURE_TUPLES,
      },
      audit: {
        bufferCapacity: 4,
      },
      clock: now,
    })

    const activeControlPlane = controlPlane

    const invokeHttp = async (params: {
      readonly id: string
      readonly title: string
      readonly path: string
      readonly caller: string
      readonly bearerJws?: string
      readonly extraHeaders?: Readonly<Record<string, string>>
      readonly expectZeroReads?: boolean
      readonly expectAuditEvents?: boolean
      readonly evaluate: (ctx: {
        readonly status: number
        readonly body: unknown
        readonly responseText: string
        readonly echoedCorrelationId: string | null
        readonly substrateReadCount: number
        readonly auditEvents: readonly HouseholdAuditEventT[]
        readonly auditCausalChainValid: boolean
      }) => {
        readonly passed: boolean
        readonly outcome: string
        readonly position?: string
        readonly freshness?: 'fresh' | 'stale'
        readonly reasonCode?: string
        readonly problemCode?: string
        readonly warningCodes: readonly string[]
      }
    }): Promise<{
      readonly status: number
      readonly body: unknown
      readonly correlationId: string
      readonly auditEvents: readonly HouseholdAuditEventT[]
    }> => {
      const correlationId = `corr-demo-${params.id.replace(/[^a-z0-9-]/gi, '-')}`
      countingReader.reset()

      const headers: Record<string, string> = {
        'x-correlation-id': correlationId,
        ...(params.bearerJws !== undefined ? { authorization: `Bearer ${params.bearerJws}` } : {}),
        ...(params.extraHeaders ?? {}),
      }

      const res = await fetch(`${activeControlPlane.url}${params.path}`, {
        method: 'GET',
        headers,
      })
      const responseText = await res.text()
      rawPayloadsForLeakScan.push(responseText)

      const body: unknown = JSON.parse(responseText)
      const echoedCorrelationId = res.headers.get('x-correlation-id')
      const metrics = countingReader.getMetrics()
      const substrateReadCount = metrics.totalStateReadCalls

      if (res.status === 200) {
        const valid = validateOperationResponse(GetGarageDoorState, body)
        if (!valid.ok) {
          allContractsValid = false
        }
      } else {
        if (!ProblemDetails.safeParse(body).success) {
          allContractsValid = false
        }
      }

      if (params.expectZeroReads === true && substrateReadCount !== 0) {
        allZeroReadDenialsVerified = false
      }

      const auditEvents = await activeControlPlane.auditSink.queryByCorrelationId(correlationId)
      rawPayloadsForLeakScan.push(JSON.stringify(auditEvents))

      const auditCausalChainValid =
        params.expectAuditEvents === false
          ? true
          : verifyCausalChain(auditEvents, correlationId) && echoedCorrelationId === correlationId

      if (params.expectAuditEvents !== false && !auditCausalChainValid) {
        allAuditTracesJoined = false
      }

      const evalResult = params.evaluate({
        status: res.status,
        body,
        responseText,
        echoedCorrelationId,
        substrateReadCount,
        auditEvents,
        auditCausalChainValid,
      })

      const scenarioPassed =
        evalResult.passed &&
        (params.expectZeroReads !== true || substrateReadCount === 0) &&
        (params.expectAuditEvents === false || auditCausalChainValid)

      scenarios.push(
        Object.freeze({
          id: params.id,
          title: params.title,
          method: 'GET' as const,
          path: params.path,
          caller: params.caller,
          httpStatus: res.status,
          correlationId,
          outcome: evalResult.outcome,
          ...(evalResult.position !== undefined ? { position: evalResult.position } : {}),
          ...(evalResult.freshness !== undefined ? { freshness: evalResult.freshness } : {}),
          ...(evalResult.reasonCode !== undefined ? { reasonCode: evalResult.reasonCode } : {}),
          ...(evalResult.problemCode !== undefined ? { problemCode: evalResult.problemCode } : {}),
          warningCodes: Object.freeze([...evalResult.warningCodes]),
          substrateReadCount,
          auditEventTypes: Object.freeze(auditEvents.map((e) => e.event_type)),
          auditCausalChainValid,
          passed: scenarioPassed,
        }),
      )

      return { status: res.status, body, correlationId, auditEvents }
    }
    // 1. Authorized fresh closed — human homeowner
    await invokeHttp({
      id: '01-homeowner-closed-fresh',
      title: 'Authorized fresh closed (human homeowner)',
      path: '/v1/garage/doors/door:garage-main/state',
      caller: 'user:homeowner',
      bearerJws: tokens.homeowner,
      evaluate: ({ status, body, substrateReadCount, auditEvents }) => {
        const res = body as GarageDoorStateResourceResponseT
        const ok =
          status === 200 &&
          res.data.outcome === 'known' &&
          res.data.value.position === 'closed' &&
          res.data.freshness.status === 'fresh' &&
          res.meta.warnings.length === 0 &&
          substrateReadCount > 0 &&
          auditEvents.map((e) => e.event_type).join(',') ===
            'household.authn.succeeded,household.authz.decided,household.state.read'
        return {
          passed: ok,
          outcome: res.data.outcome,
          ...(res.data.outcome === 'known'
            ? { position: res.data.value.position, freshness: res.data.freshness.status }
            : {}),
          warningCodes: res.meta.warnings.map((w) => w.code),
        }
      },
    })

    // 2. Authorized fresh closed — delegated agent acting for user:homeowner
    await invokeHttp({
      id: '02-delegated-agent-closed-fresh',
      title: 'Authorized fresh closed (delegated agent:home-status for user:homeowner)',
      path: '/v1/garage/doors/door:garage-main/state',
      caller: 'agent:home-status (for user:homeowner)',
      bearerJws: tokens.delegatedAgent,
      evaluate: ({ status, body, auditEvents }) => {
        const res = body as GarageDoorStateResourceResponseT
        const readEvt = auditEvents.find((e) => e.event_type === 'household.state.read')
        const ok =
          status === 200 &&
          res.data.outcome === 'known' &&
          res.data.value.position === 'closed' &&
          res.data.freshness.status === 'fresh' &&
          readEvt?.principal.sub === 'agent:home-status' &&
          readEvt.principal.acting.kind === 'delegated' &&
          readEvt.principal.acting.sub === 'user:homeowner'
        return {
          passed: ok,
          outcome: res.data.outcome,
          ...(res.data.outcome === 'known'
            ? { position: res.data.value.position, freshness: res.data.freshness.status }
            : {}),
          warningCodes: res.meta.warnings.map((w) => w.code),
        }
      },
    })

    // 3. Stale observation (advance clock past 60s budget)
    currentTimeMs = Date.parse('2026-08-06T12:01:30.000Z')
    await invokeHttp({
      id: '03-closed-stale',
      title: 'Authorized stale observation (freshness=stale)',
      path: '/v1/garage/doors/door:garage-main/state',
      caller: 'user:homeowner',
      bearerJws: tokens.homeowner,
      evaluate: ({ status, body }) => {
        const res = body as GarageDoorStateResourceResponseT
        const ok =
          status === 200 &&
          res.data.outcome === 'known' &&
          res.data.value.position === 'closed' &&
          res.data.freshness.status === 'stale' &&
          res.meta.warnings.some((w) => w.code === 'freshness.stale')
        return {
          passed: ok,
          outcome: res.data.outcome,
          ...(res.data.outcome === 'known'
            ? { position: res.data.value.position, freshness: res.data.freshness.status }
            : {}),
          warningCodes: res.meta.warnings.map((w) => w.code),
        }
      },
    })

    // 4. Open (fresh)
    {
      const ts = '2026-08-06T12:02:00.000Z'
      currentTimeMs = Date.parse('2026-08-06T12:02:05.000Z')
      await pushAndWait(
        haServer,
        haClient,
        'cover.main_garage_door',
        makeHaState('cover.main_garage_door', 'open', ts, {
          device_class: 'garage',
          current_position: 100,
        }),
        ts,
      )
      await pushAndWait(
        haServer,
        haClient,
        'binary_sensor.main_garage_door_contact',
        makeHaState('binary_sensor.main_garage_door_contact', 'on', ts, {
          device_class: 'garage_door',
        }),
        ts,
      )
      await invokeHttp({
        id: '04-open-fresh',
        title: 'Authorized fresh open',
        path: '/v1/garage/doors/door:garage-main/state',
        caller: 'user:homeowner',
        bearerJws: tokens.homeowner,
        evaluate: ({ status, body }) => {
          const res = body as GarageDoorStateResourceResponseT
          const ok =
            status === 200 &&
            res.data.outcome === 'known' &&
            res.data.value.position === 'open' &&
            res.data.freshness.status === 'fresh'
          return {
            passed: ok,
            outcome: res.data.outcome,
            ...(res.data.outcome === 'known'
              ? { position: res.data.value.position, freshness: res.data.freshness.status }
              : {}),
            warningCodes: res.meta.warnings.map((w) => w.code),
          }
        },
      })
    }

    // 5. Opening, closing, and stopped_or_partial
    for (const step of [
      {
        id: '05a-opening',
        title: 'Opening (fresh)',
        haState: 'opening',
        expected: 'opening',
        ts: '2026-08-06T12:02:15.000Z',
        nowTs: '2026-08-06T12:02:18.000Z',
        attrs: { device_class: 'garage' },
      },
      {
        id: '05b-closing',
        title: 'Closing (fresh)',
        haState: 'closing',
        expected: 'closing',
        ts: '2026-08-06T12:02:25.000Z',
        nowTs: '2026-08-06T12:02:28.000Z',
        attrs: { device_class: 'garage' },
      },
      {
        id: '05c-stopped-partial',
        title: 'Stopped or partial (current_position=45)',
        haState: 'open',
        expected: 'stopped_or_partial',
        ts: '2026-08-06T12:02:35.000Z',
        nowTs: '2026-08-06T12:02:38.000Z',
        attrs: { device_class: 'garage', current_position: 45 },
      },
    ] as const) {
      currentTimeMs = Date.parse(step.nowTs)
      await pushAndWait(
        haServer,
        haClient,
        'cover.main_garage_door',
        makeHaState('cover.main_garage_door', step.haState, step.ts, step.attrs),
        step.ts,
      )
      await invokeHttp({
        id: step.id,
        title: step.title,
        path: '/v1/garage/doors/door:garage-main/state',
        caller: 'user:homeowner',
        bearerJws: tokens.homeowner,
        evaluate: ({ status, body }) => {
          const res = body as GarageDoorStateResourceResponseT
          const ok =
            status === 200 &&
            res.data.outcome === 'known' &&
            res.data.value.position === step.expected &&
            res.data.freshness.status === 'fresh'
          return {
            passed: ok,
            outcome: res.data.outcome,
            ...(res.data.outcome === 'known'
              ? { position: res.data.value.position, freshness: res.data.freshness.status }
              : {}),
            warningCodes: res.meta.warnings.map((w) => w.code),
          }
        },
      })
    }

    // 6. Missing companion sensor (unknown/sensor_indeterminate) & Offline companion sensor (unavailable/device_offline)
    {
      const ts = '2026-08-06T12:02:45.000Z'
      currentTimeMs = Date.parse('2026-08-06T12:02:48.000Z')
      await pushAndWait(
        haServer,
        haClient,
        'cover.main_garage_door',
        makeHaState('cover.main_garage_door', 'closed', ts, {
          device_class: 'garage',
          current_position: 0,
        }),
        ts,
      )
      await pushAndWait(haServer, haClient, 'binary_sensor.main_garage_door_contact', null, ts)
      await invokeHttp({
        id: '06a-missing-companion',
        title: 'Missing companion sensor -> unknown/sensor_indeterminate',
        path: '/v1/garage/doors/door:garage-main/state',
        caller: 'user:homeowner',
        bearerJws: tokens.homeowner,
        evaluate: ({ status, body }) => {
          const res = body as GarageDoorStateResourceResponseT
          const ok =
            status === 200 &&
            res.data.outcome === 'unknown' &&
            res.data.reason_code === 'sensor_indeterminate' &&
            res.meta.warnings.some((w) => w.code === 'state.unknown')
          return {
            passed: ok,
            outcome: res.data.outcome,
            ...(res.data.outcome !== 'known' ? { reasonCode: res.data.reason_code } : {}),
            warningCodes: res.meta.warnings.map((w) => w.code),
          }
        },
      })

      const ts2 = '2026-08-06T12:02:55.000Z'
      currentTimeMs = Date.parse('2026-08-06T12:02:58.000Z')
      await pushAndWait(
        haServer,
        haClient,
        'binary_sensor.main_garage_door_contact',
        makeHaState('binary_sensor.main_garage_door_contact', 'unavailable', ts2, {
          device_class: 'garage_door',
        }),
        ts2,
      )
      await invokeHttp({
        id: '06b-offline-companion',
        title: 'Offline companion sensor -> unavailable/device_offline',
        path: '/v1/garage/doors/door:garage-main/state',
        caller: 'user:homeowner',
        bearerJws: tokens.homeowner,
        evaluate: ({ status, body }) => {
          const res = body as GarageDoorStateResourceResponseT
          const ok =
            status === 200 &&
            res.data.outcome === 'unavailable' &&
            res.data.reason_code === 'device_offline' &&
            res.meta.warnings.some((w) => w.code === 'state.unavailable')
          return {
            passed: ok,
            outcome: res.data.outcome,
            ...(res.data.outcome !== 'known' ? { reasonCode: res.data.reason_code } : {}),
            warningCodes: res.meta.warnings.map((w) => w.code),
          }
        },
      })
    }

    // 7. Contradictory sensors -> ambiguous/conflicting_sources
    {
      const ts = '2026-08-06T12:03:05.000Z'
      currentTimeMs = Date.parse('2026-08-06T12:03:08.000Z')
      await pushAndWait(
        haServer,
        haClient,
        'cover.main_garage_door',
        makeHaState('cover.main_garage_door', 'closed', ts, {
          device_class: 'garage',
          current_position: 0,
        }),
        ts,
      )
      await pushAndWait(
        haServer,
        haClient,
        'binary_sensor.main_garage_door_contact',
        makeHaState('binary_sensor.main_garage_door_contact', 'on', ts, {
          device_class: 'garage_door',
        }),
        ts,
      )
      await invokeHttp({
        id: '07-contradictory-sensors',
        title: 'Contradictory sensors (cover closed vs contact open) -> ambiguous',
        path: '/v1/garage/doors/door:garage-main/state',
        caller: 'user:homeowner',
        bearerJws: tokens.homeowner,
        evaluate: ({ status, body }) => {
          const res = body as GarageDoorStateResourceResponseT
          const ok =
            status === 200 &&
            res.data.outcome === 'ambiguous' &&
            res.data.reason_code === 'conflicting_sources' &&
            res.data.candidate_states.includes('closed') &&
            res.data.candidate_states.includes('open') &&
            res.meta.warnings.some((w) => w.code === 'state.ambiguous')
          return {
            passed: ok,
            outcome: res.data.outcome,
            ...(res.data.outcome !== 'known' ? { reasonCode: res.data.reason_code } : {}),
            warningCodes: res.meta.warnings.map((w) => w.code),
          }
        },
      })
    }

    // 8. Disconnect -> unavailable, then reconnect -> fresh recovery
    {
      const recoveryTs = '2026-08-06T12:03:20.000Z'
      currentTimeMs = Date.parse('2026-08-06T12:03:25.000Z')

      let releaseAuth: (() => void) | undefined
      const authHeld = new Promise<void>((resolveHeld) => {
        haServer.setOnAuth(({ reply }) => {
          releaseAuth = reply
          resolveHeld()
        })
      })

      const waitReconnecting = waitForConnectionState(haClient, 'reconnecting')
      haServer.dropAllConnections()
      await waitReconnecting

      await invokeHttp({
        id: '08a-disconnect-unavailable',
        title: 'Adapter disconnected -> unavailable/dependency_unreachable',
        path: '/v1/garage/doors/door:garage-main/state',
        caller: 'user:homeowner',
        bearerJws: tokens.homeowner,
        evaluate: ({ status, body }) => {
          const res = body as GarageDoorStateResourceResponseT
          const ok =
            status === 200 &&
            res.data.outcome === 'unavailable' &&
            res.data.reason_code === 'dependency_unreachable' &&
            res.meta.warnings.some((w) => w.code === 'state.unavailable')
          return {
            passed: ok,
            outcome: res.data.outcome,
            ...(res.data.outcome !== 'known' ? { reasonCode: res.data.reason_code } : {}),
            warningCodes: res.meta.warnings.map((w) => w.code),
          }
        },
      })

      haServer.setStates([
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
      const waitConnected = waitForConnectionState(haClient, 'connected')
      haServer.setOnAuth(undefined)
      releaseAuth?.()
      await waitConnected

      await invokeHttp({
        id: '08b-reconnect-recovered',
        title: 'Reconnect recovery -> fresh closed',
        path: '/v1/garage/doors/door:garage-main/state',
        caller: 'user:homeowner',
        bearerJws: tokens.homeowner,
        evaluate: ({ status, body }) => {
          const res = body as GarageDoorStateResourceResponseT
          const ok =
            status === 200 &&
            res.data.outcome === 'known' &&
            res.data.value.position === 'closed' &&
            res.data.freshness.status === 'fresh'
          return {
            passed: ok,
            outcome: res.data.outcome,
            ...(res.data.outcome === 'known'
              ? { position: res.data.value.position, freshness: res.data.freshness.status }
              : {}),
            warningCodes: res.meta.warnings.map((w) => w.code),
          }
        },
      })
    }

    // 9. Two independent doors with simultaneous different states (left=closed, right=open)
    await invokeHttp({
      id: '09a-two-doors-left-closed',
      title: 'Two independent doors: door:garage-left -> closed',
      path: '/v1/garage/doors/door:garage-left/state',
      caller: 'user:homeowner',
      bearerJws: tokens.homeowner,
      evaluate: ({ status, body }) => {
        const res = body as GarageDoorStateResourceResponseT
        const ok =
          status === 200 &&
          res.data.outcome === 'known' &&
          res.data.resource.id === 'door:garage-left' &&
          res.data.value.position === 'closed'
        return {
          passed: ok,
          outcome: res.data.outcome,
          ...(res.data.outcome === 'known'
            ? { position: res.data.value.position, freshness: res.data.freshness.status }
            : {}),
          warningCodes: res.meta.warnings.map((w) => w.code),
        }
      },
    })
    await invokeHttp({
      id: '09b-two-doors-right-open',
      title: 'Two independent doors: door:garage-right -> open',
      path: '/v1/garage/doors/door:garage-right/state',
      caller: 'user:homeowner',
      bearerJws: tokens.homeowner,
      evaluate: ({ status, body }) => {
        const res = body as GarageDoorStateResourceResponseT
        const ok =
          status === 200 &&
          res.data.outcome === 'known' &&
          res.data.resource.id === 'door:garage-right' &&
          res.data.value.position === 'open'
        return {
          passed: ok,
          outcome: res.data.outcome,
          ...(res.data.outcome === 'known'
            ? { position: res.data.value.position, freshness: res.data.freshness.status }
            : {}),
          warningCodes: res.meta.warnings.map((w) => w.code),
        }
      },
    })

    // 10. Unauthorized caller (user:neighbor) -> indistinguishable 403 across existing, nonexistent, non-garage (ZERO reads)
    const neighborMain = await invokeHttp({
      id: '10a-neighbor-denied-main',
      title: 'Unauthorized user:neighbor on door:garage-main -> 403 (0 reads)',
      path: '/v1/garage/doors/door:garage-main/state',
      caller: 'user:neighbor',
      bearerJws: tokens.neighbor,
      expectZeroReads: true,
      evaluate: ({ status, body, auditEvents }) => {
        const prob = body as ProblemDetailsT
        const ok =
          status === 403 &&
          prob.code === 'authorization.denied' &&
          prob.deciding_control === 'authorization' &&
          auditEvents.map((e) => e.event_type).join(',') ===
            'household.authn.succeeded,household.authz.decided'
        return { passed: ok, outcome: 'denied', problemCode: prob.code, warningCodes: [] }
      },
    })
    const neighborMissing = await invokeHttp({
      id: '10b-neighbor-denied-nonexistent',
      title: 'Unauthorized user:neighbor on door:nonexistent -> identical 403 (0 reads)',
      path: '/v1/garage/doors/door:nonexistent/state',
      caller: 'user:neighbor',
      bearerJws: tokens.neighbor,
      expectZeroReads: true,
      evaluate: ({ status, body }) => {
        const prob = body as ProblemDetailsT
        const mainProb = neighborMain.body as ProblemDetailsT
        const ok =
          status === 403 &&
          prob.code === mainProb.code &&
          prob.detail === mainProb.detail &&
          prob.title === mainProb.title &&
          prob.type === mainProb.type
        return { passed: ok, outcome: 'denied', problemCode: prob.code, warningCodes: [] }
      },
    })
    await invokeHttp({
      id: '10c-neighbor-denied-lock',
      title: 'Unauthorized user:neighbor on lock:front-door -> identical 403 (0 reads)',
      path: '/v1/garage/doors/lock:front-door/state',
      caller: 'user:neighbor',
      bearerJws: tokens.neighbor,
      expectZeroReads: true,
      evaluate: ({ status, body }) => {
        const prob = body as ProblemDetailsT
        const missingProb = neighborMissing.body as ProblemDetailsT
        const ok =
          status === 403 &&
          prob.code === missingProb.code &&
          prob.detail === missingProb.detail &&
          prob.title === missingProb.title &&
          prob.type === missingProb.type
        return { passed: ok, outcome: 'denied', problemCode: prob.code, warningCodes: [] }
      },
    })

    // 11. Authentication failures: expired token, missing token, spoofed header (ZERO reads)
    await invokeHttp({
      id: '11a-expired-token',
      title: 'Expired caller token -> 401 authentication.expired (0 reads)',
      path: '/v1/garage/doors/door:garage-main/state',
      caller: 'user:homeowner (expired)',
      bearerJws: tokens.expiredHomeowner,
      expectZeroReads: true,
      evaluate: ({ status, body, auditEvents }) => {
        const prob = body as ProblemDetailsT
        const ok =
          status === 401 &&
          prob.code === 'authentication.expired' &&
          auditEvents.map((e) => e.event_type).join(',') === 'household.authn.failed'
        return { passed: ok, outcome: 'unauthenticated', problemCode: prob.code, warningCodes: [] }
      },
    })
    await invokeHttp({
      id: '11b-missing-token',
      title: 'Missing bearer token -> 401 authentication.required (0 reads)',
      path: '/v1/garage/doors/door:garage-main/state',
      caller: 'anonymous',
      expectZeroReads: true,
      evaluate: ({ status, body }) => {
        const prob = body as ProblemDetailsT
        const ok = status === 401 && prob.code === 'authentication.required'
        return { passed: ok, outcome: 'unauthenticated', problemCode: prob.code, warningCodes: [] }
      },
    })
    await invokeHttp({
      id: '11c-spoofed-header',
      title:
        'Spoofed x-platform-edge-sub with valid Bearer -> 401 authentication.invalid (0 reads)',
      path: '/v1/garage/doors/door:garage-main/state',
      caller: 'user:homeowner + spoofed header',
      bearerJws: tokens.homeowner,
      extraHeaders: { 'x-platform-edge-sub': 'user:homeowner' },
      expectZeroReads: true,
      evaluate: ({ status, body }) => {
        const prob = body as ProblemDetailsT
        const ok = status === 401 && prob.code === 'authentication.invalid'
        return { passed: ok, outcome: 'unauthenticated', problemCode: prob.code, warningCodes: [] }
      },
    })

    // 12. Invalid/missing agent delegation -> 403 authorization.delegation_denied (ZERO reads)
    for (const item of [
      {
        id: '12a-agent-rogue',
        title: 'Missing delegation (agent:rogue) -> 403 (0 reads)',
        caller: 'agent:rogue',
        bearerJws: tokens.rogueAgent,
      },
      {
        id: '12b-agent-autonomous',
        title: 'Autonomous agent on sensitive door -> 403 (0 reads)',
        caller: 'agent:home-status (autonomous)',
        bearerJws: tokens.autonomousAgent,
      },
      {
        id: '12c-agent-expired-delegation',
        title: 'Expired delegation (agent:expired-delegate) -> 403 (0 reads)',
        caller: 'agent:expired-delegate',
        bearerJws: tokens.expiredDelegateAgent,
      },
    ] as const) {
      await invokeHttp({
        id: item.id,
        title: item.title,
        path: '/v1/garage/doors/door:garage-main/state',
        caller: item.caller,
        bearerJws: item.bearerJws,
        expectZeroReads: true,
        evaluate: ({ status, body }) => {
          const prob = body as ProblemDetailsT
          const ok =
            status === 403 &&
            prob.code === 'authorization.delegation_denied' &&
            prob.deciding_control === 'authorization'
          return {
            passed: ok,
            outcome: 'delegation_denied',
            problemCode: prob.code,
            warningCodes: [],
          }
        },
      })
    }

    // 13. Authorization PDP unavailable & model_mismatch -> 503 fail-closed (ZERO reads)
    controlPlane.openFgaAdapter?.setAvailability('unavailable')
    await invokeHttp({
      id: '13a-pdp-unavailable',
      title: 'Authorization PDP unavailable -> 503 fail-closed (0 reads)',
      path: '/v1/garage/doors/door:garage-main/state',
      caller: 'user:homeowner',
      bearerJws: tokens.homeowner,
      expectZeroReads: true,
      evaluate: ({ status, body, auditEvents }) => {
        const prob = body as ProblemDetailsT
        const ok =
          status === 503 &&
          prob.code === 'degraded.dependency_unavailable' &&
          prob.unavailable_dependency === 'policy-decision-point' &&
          auditEvents.map((e) => e.event_type).join(',') ===
            'household.authn.succeeded,household.authz.decided,household.degraded.refused'
        return { passed: ok, outcome: 'degraded_refused', problemCode: prob.code, warningCodes: [] }
      },
    })
    controlPlane.openFgaAdapter?.setAvailability('model_mismatch')
    await invokeHttp({
      id: '13b-pdp-model-mismatch',
      title: 'Authorization PDP model_mismatch -> 503 fail-closed (0 reads)',
      path: '/v1/garage/doors/door:garage-main/state',
      caller: 'user:homeowner',
      bearerJws: tokens.homeowner,
      expectZeroReads: true,
      evaluate: ({ status, body }) => {
        const prob = body as ProblemDetailsT
        const ok =
          status === 503 &&
          prob.code === 'degraded.dependency_unavailable' &&
          prob.unavailable_dependency === 'policy-decision-point'
        return { passed: ok, outcome: 'degraded_refused', problemCode: prob.code, warningCodes: [] }
      },
    })
    controlPlane.openFgaAdapter?.setAvailability('healthy')

    // 14. Audit sink outage (buffers locally + audit.buffered warning), buffer overflow -> 503 fail-closed, FIFO replay on recovery
    controlPlane.primaryAuditSink?.simulateOutage('VPS audit sink unreachable', 'vps_down')
    const bufferedRead = await invokeHttp({
      id: '14a-audit-outage-buffered',
      title: 'Audit outage -> 200 with audit.buffered warning (3/4 slots buffered)',
      path: '/v1/garage/doors/door:garage-main/state',
      caller: 'user:homeowner',
      bearerJws: tokens.homeowner,
      evaluate: ({ status, body }) => {
        const res = body as GarageDoorStateResourceResponseT
        const ok =
          status === 200 &&
          res.data.outcome === 'known' &&
          res.meta.warnings.some((w) => w.code === 'audit.buffered')
        return {
          passed: ok,
          outcome: res.data.outcome,
          ...(res.data.outcome === 'known'
            ? { position: res.data.value.position, freshness: res.data.freshness.status }
            : {}),
          warningCodes: res.meta.warnings.map((w) => w.code),
        }
      },
    })

    // Buffer now holds 3/4 events; next authorized read needs 3 events -> overflows on authz -> 503 fail-closed (ZERO sensor reads!)
    await invokeHttp({
      id: '14b-audit-buffer-overflow',
      title: 'Audit buffer overflow -> 503 fail-closed (0 reads, never returns unaudited state)',
      path: '/v1/garage/doors/door:garage-main/state',
      caller: 'user:homeowner',
      bearerJws: tokens.homeowner,
      expectZeroReads: true,
      expectAuditEvents: false,
      evaluate: ({ status, body }) => {
        const prob = body as ProblemDetailsT
        const ok =
          status === 503 &&
          prob.code === 'degraded.dependency_unavailable' &&
          prob.unavailable_dependency === 'audit-primary-sink'
        return {
          passed: ok,
          outcome: 'audit_overflow_refused',
          problemCode: prob.code,
          warningCodes: [],
        }
      },
    })

    // Restore primary sink and verify FIFO replay without duplicates
    controlPlane.primaryAuditSink?.restore()
    const drain = await controlPlane.bufferedAuditSink?.flushBuffer()
    const replayedTrace = controlPlane.primaryAuditSink?.getTrace(bufferedRead.correlationId) ?? []
    const replayOk =
      drain !== undefined &&
      drain.flushedCount === 4 &&
      drain.remainingCount === 0 &&
      replayedTrace.length === 3 &&
      verifyCausalChain(replayedTrace, bufferedRead.correlationId)
    scenarios.push(
      Object.freeze({
        id: '14c-audit-fifo-replay',
        title: 'Audit outage recovery -> FIFO replay to primary sink with zero duplicates',
        method: 'GET' as const,
        path: '/v1/garage/doors/door:garage-main/state',
        caller: 'system:audit-replay',
        httpStatus: 200,
        correlationId: bufferedRead.correlationId,
        outcome: replayOk ? 'replayed_fifo' : 'replay_failed',
        warningCodes: Object.freeze([]),
        substrateReadCount: 0,
        auditEventTypes: Object.freeze(replayedTrace.map((e) => e.event_type)),
        auditCausalChainValid: replayOk,
        passed: replayOk,
      }),
    )

    // 15. Canonical-ID-only & query rejection (400 validation.invalid_input, ZERO reads) + authorized non-garage probe (403, ZERO reads)
    for (const invalidCase of [
      {
        id: '15a-alias-rejected',
        title: 'Alias with space ("main garage") -> 400 (0 reads)',
        path: '/v1/garage/doors/main%20garage/state',
      },
      {
        id: '15b-raw-ha-id-rejected',
        title: 'Raw HA entity ID ("cover.garage_main") -> 400 (0 reads)',
        path: '/v1/garage/doors/cover.garage_main/state',
      },
      {
        id: '15c-query-fields-rejected',
        title: 'Unexpected query (?fields=id) -> 400 (0 reads)',
        path: '/v1/garage/doors/door:garage-main/state?fields=id',
      },
      {
        id: '15d-query-includes-rejected',
        title: 'Unexpected query (?includes=area) -> 400 (0 reads)',
        path: '/v1/garage/doors/door:garage-main/state?includes=area',
      },
    ] as const) {
      await invokeHttp({
        id: invalidCase.id,
        title: invalidCase.title,
        path: invalidCase.path,
        caller: 'user:homeowner',
        bearerJws: tokens.homeowner,
        expectZeroReads: true,
        evaluate: ({ status, body }) => {
          const prob = body as ProblemDetailsT
          const ok = status === 400 && prob.code === 'validation.invalid_input'
          return { passed: ok, outcome: 'invalid_input', problemCode: prob.code, warningCodes: [] }
        },
      })
    }

    await invokeHttp({
      id: '15e-homeowner-non-garage-lock',
      title: 'Authorized homeowner probing non-garage lock:front-door -> uniform 403 (0 reads)',
      path: '/v1/garage/doors/lock:front-door/state',
      caller: 'user:homeowner',
      bearerJws: tokens.homeowner,
      expectZeroReads: true,
      evaluate: ({ status, body }) => {
        const prob = body as ProblemDetailsT
        const ok =
          status === 403 &&
          prob.code === 'authorization.denied' &&
          prob.detail === 'Authorization policy denied the requested household read.'
        return { passed: ok, outcome: 'denied', problemCode: prob.code, warningCodes: [] }
      },
    })

    // 16. Time-bounded guest access: active guest permitted before expiry, expired guest denied (0 reads)
    await invokeHttp({
      id: '16a-guest-active-before-expiry',
      title: 'Active guest (user:guest-active before 18:00Z) -> 200 permitted',
      path: '/v1/garage/doors/door:garage-main/state',
      caller: 'user:guest-active',
      bearerJws: tokens.guestActive,
      evaluate: ({ status, body }) => {
        const res = body as GarageDoorStateResourceResponseT
        const ok = status === 200 && res.data.outcome === 'known'
        return {
          passed: ok,
          outcome: res.data.outcome,
          ...(res.data.outcome === 'known'
            ? { position: res.data.value.position, freshness: res.data.freshness.status }
            : {}),
          warningCodes: res.meta.warnings.map((w) => w.code),
        }
      },
    })
    await invokeHttp({
      id: '16b-guest-expired-denied',
      title: 'Expired guest (user:guest-expired) -> 403 denied (0 reads)',
      path: '/v1/garage/doors/door:garage-main/state',
      caller: 'user:guest-expired',
      bearerJws: tokens.guestExpired,
      expectZeroReads: true,
      evaluate: ({ status, body }) => {
        const prob = body as ProblemDetailsT
        const ok = status === 403 && prob.code === 'authorization.denied'
        return { passed: ok, outcome: 'denied', problemCode: prob.code, warningCodes: [] }
      },
    })

    // 17. All 4 Track 2 state-integrity regressions verified end-to-end over real HTTP
    // 17a (Track 2 R1): Mismatched entity_id in state_changed frame rejected (door left stays open)
    {
      const openTs = '2026-08-06T12:04:10.000Z'
      currentTimeMs = Date.parse('2026-08-06T12:04:15.000Z')
      await pushAndWait(
        haServer,
        haClient,
        'cover.left_garage_door',
        makeHaState('cover.left_garage_door', 'open', openTs, {
          device_class: 'garage',
          current_position: 100,
        }),
        openTs,
      )
      await pushAndWait(
        haServer,
        haClient,
        'binary_sensor.left_garage_door_contact',
        makeHaState('binary_sensor.left_garage_door_contact', 'on', openTs, {
          device_class: 'garage_door',
        }),
        openTs,
      )
      haServer.sendRawFrameToAll({
        id: activeSubId,
        type: 'event',
        event: {
          event_type: 'state_changed',
          time_fired: '2026-08-06T12:04:12.000+00:00',
          data: {
            entity_id: 'cover.left_garage_door',
            new_state: makeHaState(
              'cover.right_garage_door',
              'closed',
              '2026-08-06T12:04:12.000+00:00',
              { device_class: 'garage', current_position: 0 },
            ),
          },
        },
      })
      await haClient.ping()
      await invokeHttp({
        id: '17a-track2-mismatched-entity-id',
        title: 'Track 2 R1: Mismatched entity_id frame rejected -> door:garage-left remains open',
        path: '/v1/garage/doors/door:garage-left/state',
        caller: 'user:homeowner',
        bearerJws: tokens.homeowner,
        evaluate: ({ status, body }) => {
          const res = body as GarageDoorStateResourceResponseT
          const ok =
            status === 200 &&
            res.data.outcome === 'known' &&
            res.data.value.position === 'open' &&
            res.data.freshness.status === 'fresh'
          return {
            passed: ok,
            outcome: res.data.outcome,
            ...(res.data.outcome === 'known'
              ? { position: res.data.value.position, freshness: res.data.freshness.status }
              : {}),
            warningCodes: res.meta.warnings.map((w) => w.code),
          }
        },
      })
    }

    // 17b (Track 2 R2): Future-dated +10m reading stays unknown even after local clock catches up
    {
      const futureTs = '2026-08-06T12:15:00.000Z'
      currentTimeMs = Date.parse('2026-08-06T12:05:00.000Z')
      await pushAndWait(
        haServer,
        haClient,
        'cover.main_garage_door',
        makeHaState('cover.main_garage_door', 'closed', futureTs, {
          device_class: 'garage',
          current_position: 0,
        }),
        '2026-08-06T12:05:00.000Z',
      )
      await pushAndWait(
        haServer,
        haClient,
        'binary_sensor.main_garage_door_contact',
        makeHaState('binary_sensor.main_garage_door_contact', 'off', futureTs, {
          device_class: 'garage_door',
        }),
        '2026-08-06T12:05:00.000Z',
      )
      // Advance local clock past futureTs -> MUST stay unknown!
      currentTimeMs = Date.parse('2026-08-06T12:15:05.000Z')
      await invokeHttp({
        id: '17b-track2-future-skew-catchup',
        title: 'Track 2 R2: Future-dated +10m sensor stays unknown after clock catch-up',
        path: '/v1/garage/doors/door:garage-main/state',
        caller: 'user:homeowner',
        bearerJws: tokens.homeowner,
        evaluate: ({ status, body }) => {
          const res = body as GarageDoorStateResourceResponseT
          const ok =
            status === 200 &&
            res.data.outcome === 'unknown' &&
            res.data.reason_code === 'sensor_indeterminate'
          return {
            passed: ok,
            outcome: res.data.outcome,
            ...(res.data.outcome !== 'known' ? { reasonCode: res.data.reason_code } : {}),
            warningCodes: res.meta.warnings.map((w) => w.code),
          }
        },
      })
    }

    // 17c (Track 2 R3): Refresh snapshot omission + delayed pre-snapshot closed event does NOT resurrect
    {
      currentTimeMs = Date.parse('2026-08-06T12:15:20.000Z')
      haServer.setStates([
        makeHaState('binary_sensor.main_garage_door_contact', 'off', '2026-08-06T12:15:15.000Z', {
          device_class: 'garage_door',
        }),
        makeHaState('cover.left_garage_door', 'open', '2026-08-06T12:15:15.000Z', {
          device_class: 'garage',
          current_position: 100,
        }),
        makeHaState('binary_sensor.left_garage_door_contact', 'on', '2026-08-06T12:15:15.000Z', {
          device_class: 'garage_door',
        }),
        makeHaState('cover.right_garage_door', 'closed', '2026-08-06T12:15:15.000Z', {
          device_class: 'garage',
          current_position: 0,
        }),
        makeHaState('binary_sensor.right_garage_door_contact', 'off', '2026-08-06T12:15:15.000Z', {
          device_class: 'garage_door',
        }),
      ])
      await haClient.refreshStates()
      currentTimeMs = Date.parse('2026-08-06T12:15:22.000Z')
      haServer.pushStateChange(
        'cover.main_garage_door',
        makeHaState('cover.main_garage_door', 'closed', '2026-08-06T12:15:12.000Z', {
          device_class: 'garage',
          current_position: 0,
        }),
        '2026-08-06T12:15:12.000Z',
      )
      await haClient.ping()
      await invokeHttp({
        id: '17c-track2-snapshot-omission-no-resurrect',
        title: 'Track 2 R3: Delayed pre-snapshot closed event cannot resurrect omitted entity',
        path: '/v1/garage/doors/door:garage-main/state',
        caller: 'user:homeowner',
        bearerJws: tokens.homeowner,
        evaluate: ({ status, body }) => {
          const res = body as GarageDoorStateResourceResponseT
          const ok =
            status === 200 &&
            res.data.outcome === 'unknown' &&
            res.data.reason_code === 'sensor_indeterminate'
          return {
            passed: ok,
            outcome: res.data.outcome,
            ...(res.data.outcome !== 'known' ? { reasonCode: res.data.reason_code } : {}),
            warningCodes: res.meta.warnings.map((w) => w.code),
          }
        },
      })
    }

    // 17d (Track 2 R4a): Microsecond same-ms ordering (...100999Z vs ...100001Z) preserved
    {
      currentTimeMs = Date.parse('2026-08-06T12:15:30.000Z')
      const newerMicros = '2026-08-06T12:15:28.100999Z'
      const olderSameMsMicros = '2026-08-06T12:15:28.100001Z'
      await pushAndWait(
        haServer,
        haClient,
        'cover.left_garage_door',
        makeHaState('cover.left_garage_door', 'open', newerMicros, {
          device_class: 'garage',
          current_position: 100,
        }),
        newerMicros,
      )
      await pushAndWait(
        haServer,
        haClient,
        'binary_sensor.left_garage_door_contact',
        makeHaState('binary_sensor.left_garage_door_contact', 'on', newerMicros, {
          device_class: 'garage_door',
        }),
        newerMicros,
      )
      haServer.pushStateChange(
        'cover.left_garage_door',
        makeHaState('cover.left_garage_door', 'closed', olderSameMsMicros, {
          device_class: 'garage',
          current_position: 0,
        }),
        olderSameMsMicros,
      )
      haServer.pushStateChange(
        'binary_sensor.left_garage_door_contact',
        makeHaState('binary_sensor.left_garage_door_contact', 'off', olderSameMsMicros, {
          device_class: 'garage_door',
        }),
        olderSameMsMicros,
      )
      await haClient.ping()
      await invokeHttp({
        id: '17d-track2-microsecond-ordering',
        title: 'Track 2 R4a: Microsecond same-ms ordering (...100999Z > ...100001Z) preserved',
        path: '/v1/garage/doors/door:garage-left/state',
        caller: 'user:homeowner',
        bearerJws: tokens.homeowner,
        evaluate: ({ status, body }) => {
          const res = body as GarageDoorStateResourceResponseT
          const ok =
            status === 200 &&
            res.data.outcome === 'known' &&
            res.data.value.position === 'open' &&
            res.data.freshness.observed_at === newerMicros
          return {
            passed: ok,
            outcome: res.data.outcome,
            ...(res.data.outcome === 'known'
              ? { position: res.data.value.position, freshness: res.data.freshness.status }
              : {}),
            warningCodes: res.meta.warnings.map((w) => w.code),
          }
        },
      })
    }

    // 17e (Track 2 R4b): Exact-microsecond conflicting tie fails closed as ambiguous
    {
      const tieMicros = '2026-08-06T12:15:29.101500Z'
      await pushAndWait(
        haServer,
        haClient,
        'cover.right_garage_door',
        makeHaState('cover.right_garage_door', 'open', tieMicros, {
          device_class: 'garage',
          current_position: 100,
        }),
        tieMicros,
      )
      const tieNotice = waitForStateNotification(
        haClient,
        (event) =>
          event.entityId === 'cover.right_garage_door' &&
          event.current?.conflictingTieAtSameInstant === true,
      )
      haServer.pushStateChange(
        'cover.right_garage_door',
        makeHaState('cover.right_garage_door', 'closed', tieMicros, {
          device_class: 'garage',
          current_position: 0,
        }),
        tieMicros,
      )
      await tieNotice
      await invokeHttp({
        id: '17e-track2-microsecond-conflicting-tie',
        title: 'Track 2 R4b: Exact-microsecond conflicting tie fails closed -> ambiguous',
        path: '/v1/garage/doors/door:garage-right/state',
        caller: 'user:homeowner',
        bearerJws: tokens.homeowner,
        evaluate: ({ status, body }) => {
          const res = body as GarageDoorStateResourceResponseT
          const ok =
            status === 200 &&
            res.data.outcome === 'ambiguous' &&
            res.data.reason_code === 'conflicting_sources' &&
            res.data.candidate_states.includes('open') &&
            res.data.candidate_states.includes('closed')
          return {
            passed: ok,
            outcome: res.data.outcome,
            ...(res.data.outcome !== 'known' ? { reasonCode: res.data.reason_code } : {}),
            warningCodes: res.meta.warnings.map((w) => w.code),
          }
        },
      })
    }

    // 16c: Advance clock to guest expiry boundary (18:00:00Z) -> previously permitted guest immediately denied (0 reads, zero caching)
    currentTimeMs = Date.parse('2026-08-06T18:00:00.000Z')
    await invokeHttp({
      id: '16c-guest-active-at-expiry-denied',
      title: 'Active guest at expiry boundary (18:00:00Z) -> 403 denied (0 reads, zero cache)',
      path: '/v1/garage/doors/door:garage-main/state',
      caller: 'user:guest-active (at expiry)',
      bearerJws: tokens.guestActive,
      expectZeroReads: true,
      evaluate: ({ status, body }) => {
        const prob = body as ProblemDetailsT
        const ok = status === 403 && prob.code === 'authorization.denied'
        return { passed: ok, outcome: 'denied', problemCode: prob.code, warningCodes: [] }
      },
    })
  } finally {
    if (controlPlane !== undefined) {
      await controlPlane.close('demo_complete').catch(() => undefined)
    }
    if (haClient !== undefined) {
      await haClient.close().catch(() => undefined)
    }
    await haServer.stop().catch(() => undefined)
  }

  const receivedHaCommandTypes = haServer.getReceivedCommandTypes()
  const zeroActuationCommands =
    receivedHaCommandTypes.length > 0 &&
    receivedHaCommandTypes.every((cmd) => READ_ONLY_COMMAND_SET.has(cmd))

  const combinedSerialized = rawPayloadsForLeakScan.join('\n')
  const zeroSubstrateLeakage = SUBSTRATE_LEAK_SENTINELS.every(
    (sentinel) => !combinedSerialized.includes(sentinel),
  )
  const zeroSecretLeakage = secretSentinels.every((secret) => !combinedSerialized.includes(secret))

  const passedScenarios = scenarios.filter((s) => s.passed).length
  const allPassed =
    passedScenarios === scenarios.length &&
    allContractsValid &&
    allZeroReadDenialsVerified &&
    allAuditTracesJoined &&
    zeroActuationCommands &&
    zeroSubstrateLeakage &&
    zeroSecretLeakage

  return Object.freeze({
    title: 'Offline Governed HTTP Demo — GET /v1/garage/doors/{doorId}/state (Issue #35)',
    endpoint: GetGarageDoorState.path,
    operationId: GetGarageDoorState.operationId,
    executedAtIso: now().toISOString(),
    totalScenarios: scenarios.length,
    passedScenarios,
    allPassed,
    allContractsValid,
    allZeroReadDenialsVerified,
    allAuditTracesJoined,
    receivedHaCommandTypes,
    zeroActuationCommands,
    zeroSubstrateLeakage,
    zeroSecretLeakage,
    scenarios: Object.freeze(scenarios),
  })
}

export function formatGarageHttpDemoReport(report: GarageHttpOfflineDemoReport): string {
  const lines: string[] = [
    `=== ${report.title} ===`,
    `Endpoint: ${report.endpoint} (${report.operationId})`,
    `Scenarios passed: ${String(report.passedScenarios)}/${String(report.totalScenarios)} | ` +
      `contracts_valid=${String(report.allContractsValid)} | ` +
      `zero_read_denials=${String(report.allZeroReadDenialsVerified)} | ` +
      `audit_traces_joined=${String(report.allAuditTracesJoined)} | ` +
      `zero_actuation=${String(report.zeroActuationCommands)} | ` +
      `zero_substrate_leak=${String(report.zeroSubstrateLeakage)} | ` +
      `zero_secret_leak=${String(report.zeroSecretLeakage)}`,
    '',
  ]

  for (const s of report.scenarios) {
    const marker = s.passed ? 'PASS' : 'FAIL'
    const stateDesc =
      s.position !== undefined
        ? `${s.outcome}:${s.position} (${s.freshness ?? 'n/a'})`
        : s.problemCode !== undefined
          ? `${s.outcome} [${s.problemCode}]`
          : `${s.outcome}${s.reasonCode !== undefined ? ` (${s.reasonCode})` : ''}`
    const warnings = s.warningCodes.length > 0 ? ` warnings=[${s.warningCodes.join(',')}]` : ''
    lines.push(
      `[${marker}] ${s.id} | HTTP ${String(s.httpStatus)} | ${s.caller} | ${stateDesc}${warnings} | ` +
        `reads=${String(s.substrateReadCount)} | audit=[${s.auditEventTypes.join(' -> ')}]`,
    )
  }

  return `${lines.join('\n')}\n`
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
  const asJson = process.argv.includes('--json')
  void runGarageHttpOfflineDemo()
    .then((report) => {
      process.stdout.write(
        asJson ? `${JSON.stringify(report, null, 2)}\n` : formatGarageHttpDemoReport(report),
      )
      if (!report.allPassed) {
        process.exitCode = 1
      }
    })
    .catch((error: unknown) => {
      const msg = error instanceof Error ? error.message : String(error)
      process.stderr.write(`Garage HTTP offline demo failed: ${msg}\n`)
      process.exitCode = 1
    })
}
