/**
 * End-to-end live loopback integration proof for GitHub Issue #37 (Assignment 9
 * Track 4):
 *
 *   HomeStatusAgent (`@secure-home/agent-home-status`)
 *     -> `@secure-home/agent-sdk` (`FetchAgentSdkTransport`)
 *     -> real `#35` NestJS/Fastify HTTP API (`startGovernedControlPlane`)
 *     -> `#32` `VerifiedIdentityBoundary`
 *     -> `#33` `OpenFgaReferenceAuthorizationAdapter`
 *     -> `#30` `HouseholdTopology`
 *     -> `#29`/`#31` `FakeHomeAssistantServer` + `ReadOnlyHomeAssistantClient`
 *     -> `#34` `BufferedHouseholdAuditSink`
 *
 * Proves complete end-to-end audit evidence joining `principal.sub`
 * (`agent:home-status`), `principal.acting.sub` (`user:homeowner`), `runId`,
 * `profileVersion` (`1.0.0`), `profileDigest`, `authorizedResourceId`,
 * `canonicalSourceEntityIds`, `decision_id`, and `outcome` across fresh closed,
 * open/transitional, stale, unknown, unavailable, contradictory, unauthorized,
 * PDP unavailable, audit buffering/overflow, multi-door, and refusal scenarios.
 */
import { randomBytes } from 'node:crypto'
import {
  computeExecutionProfileDigest,
  createHomeStatusAgent,
  HOME_STATUS_PRINCIPAL_SUB,
  HOME_STATUS_PROFILE_NAME,
  HOME_STATUS_PROFILE_VERSION,
  loadHomeStatusExecutionProfile,
  type HomeStatusDoorCatalogEntry,
  type TrustedAgentRunContext,
} from '@secure-home/agent-home-status'
import {
  createFetchAgentSdkTransport,
  createHouseholdAgentSdk,
  GARAGE_DOOR_STATE_TOOL_DECLARATION,
} from '@secure-home/agent-sdk'
import { type HouseholdAuditEventT } from '@secure-home/events'
import { afterEach, describe, expect, it } from 'vitest'

import { FakeHomeAssistantServer } from '../home-assistant/fake-server.js'
import {
  HA_READONLY_ADAPTER_DEPENDENCY,
  HomeAssistantCredentialBox,
  READ_ONLY_HA_COMMAND_TYPES,
  ReadOnlyHomeAssistantClient,
  type HaEntityState,
  type HaStateChangeNotification,
} from '../home-assistant/index.js'
import { createSyntheticTokenIssuer, type SyntheticTokenIssuer } from '../identity/test-issuer.js'
import { type HouseholdTopology } from '../topology/index.js'
import {
  type GovernedAuthorizationOption,
  type RunningGovernedControlPlane,
  startGovernedControlPlane,
} from './garage-api.module.js'
import {
  createGovernedDemoAuthorizationTuples,
  createGovernedDemoTopology,
} from './garage-http-demo.js'
import { CountingGarageDoorSubstrateReader } from './tokens.js'

const READ_ONLY_HA_COMMANDS: ReadonlySet<string> = new Set(READ_ONLY_HA_COMMAND_TYPES)

const RAW_SUBSTRATE_SENTINELS: readonly string[] = Object.freeze([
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

function buildDoorCatalogFromTopology(
  topology: HouseholdTopology,
  doorIds: readonly string[],
): readonly HomeStatusDoorCatalogEntry[] {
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
      expect(current?.causation_id).toBe(events[i - 1]?.event_id)
    }
  }
}

function assertNoLeaks(payload: unknown, secrets: readonly string[]): void {
  const text = JSON.stringify(payload)
  for (const sentinel of RAW_SUBSTRATE_SENTINELS) {
    expect(text, `must not leak substrate entity ID "${sentinel}"`).not.toContain(sentinel)
  }
  for (const secret of secrets) {
    expect(text, 'must not leak bearer credential or secret material').not.toContain(secret)
  }
}

interface HomeStatusIntegrationHarness {
  readonly topology: HouseholdTopology
  readonly haServer: FakeHomeAssistantServer
  readonly haClient: ReadOnlyHomeAssistantClient
  readonly reader: CountingGarageDoorSubstrateReader
  readonly issuer: SyntheticTokenIssuer
  readonly controlPlane: RunningGovernedControlPlane
  readonly credentials: {
    readonly delegatedForHomeowner: string
    readonly delegatedForNeighbor: string
    readonly autonomousAgent: string
    readonly rogueAgent: string
    readonly expiredDelegatedAgent: string
  }
  readonly allSecrets: readonly string[]
  setNow(iso: string): void
  close(): Promise<void>
}

const activeHarnesses: Array<{ close(): Promise<void> }> = []

afterEach(async () => {
  while (activeHarnesses.length > 0) {
    await activeHarnesses.pop()?.close()
  }
})

async function startIntegrationHarness(
  options: {
    readonly initialNowIso?: string
    readonly bufferCapacity?: number
    readonly authorization?: GovernedAuthorizationOption
  } = {},
): Promise<HomeStatusIntegrationHarness> {
  const haAuth = `test-ha-home-status-${randomBytes(16).toString('hex')}`
  let currentTimeMs = Date.parse(options.initialNowIso ?? '2026-08-06T12:00:10.000Z')
  const now = (): Date => new Date(currentTimeMs)
  const setNow = (iso: string): void => {
    currentTimeMs = Date.parse(iso)
  }

  const initialTs = '2026-08-06T12:00:00.000Z'
  const haServer = new FakeHomeAssistantServer({
    acceptedTokens: [haAuth],
    haVersion: '2026.8.0-home-status-agent-integration',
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
      makeHaState('cover.ambiguous_garage_a', 'closed', initialTs, {
        device_class: 'garage',
        current_position: 0,
      }),
      makeHaState('cover.ambiguous_garage_b', 'closed', initialTs, {
        device_class: 'garage',
        current_position: 0,
      }),
    ],
  })

  const { url: haUrl } = await haServer.start()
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
  await haClient.connect()

  const topology = createGovernedDemoTopology()
  const reader = new CountingGarageDoorSubstrateReader(haClient)
  const issuer = createSyntheticTokenIssuer({
    algorithm: 'EdDSA',
    now,
    defaultTtlSeconds: 28_800,
  })

  const credentials = Object.freeze({
    delegatedForHomeowner: issuer.issueDelegatedAgentToken({
      sub: HOME_STATUS_PRINCIPAL_SUB,
      actorSub: 'user:homeowner',
      ttlSeconds: 28_800,
    }),
    delegatedForNeighbor: issuer.issueDelegatedAgentToken({
      sub: HOME_STATUS_PRINCIPAL_SUB,
      actorSub: 'user:neighbor',
      ttlSeconds: 28_800,
    }),
    autonomousAgent: issuer.issueAutonomousAgentToken({
      sub: HOME_STATUS_PRINCIPAL_SUB,
      ttlSeconds: 28_800,
    }),
    rogueAgent: issuer.issueDelegatedAgentToken({
      sub: 'agent:rogue',
      actorSub: 'user:homeowner',
      ttlSeconds: 28_800,
    }),
    expiredDelegatedAgent: issuer.issueDelegatedAgentToken({
      sub: HOME_STATUS_PRINCIPAL_SUB,
      actorSub: 'user:homeowner',
      ttlSeconds: -120,
    }),
  })

  const controlPlane = await startGovernedControlPlane({
    silentLogs: true,
    identity: {
      verifier: issuer.verifierConfig,
      normalization: issuer.defaultNormalizationPolicy,
    },
    topology,
    reader,
    authorization: options.authorization ?? {
      kind: 'openfga_reference',
      tuples: createGovernedDemoAuthorizationTuples(),
    },
    audit: {
      ...(options.bufferCapacity !== undefined ? { bufferCapacity: options.bufferCapacity } : {}),
    },
    clock: now,
  })

  const harness: HomeStatusIntegrationHarness = {
    topology,
    haServer,
    haClient,
    reader,
    issuer,
    controlPlane,
    credentials,
    allSecrets: Object.freeze([haAuth, ...Object.values(credentials)]),
    setNow,
    close: async () => {
      await controlPlane.close('home_status_integration_cleanup')
      await haClient.close()
      await haServer.stop()
    },
  }
  activeHarnesses.push(harness)
  return harness
}

function makeRunContext(
  correlationId: string,
  requestId: string,
  overrides: Partial<TrustedAgentRunContext> = {},
): TrustedAgentRunContext {
  const profile = overrides.profile ?? loadHomeStatusExecutionProfile()
  const profileDigest = overrides.profileDigest ?? computeExecutionProfileDigest(profile)
  return Object.freeze({
    runId: overrides.runId ?? 'run-home-status-e2e-01',
    profile,
    profileDigest,
    delegatedActorSub: overrides.delegatedActorSub ?? 'user:homeowner',
    correlationId,
    requestId,
    ...(overrides.causationId !== undefined ? { causationId: overrides.causationId } : {}),
  })
}

describe('HomeStatusAgent end-to-end integration against #35 control plane + #34 audit sink', () => {
  it('joins full end-to-end audit evidence across fresh closed, open/transitional, stale, unknown, unavailable, and contradictory states', async () => {
    const h = await startIntegrationHarness()
    const profile = loadHomeStatusExecutionProfile()
    const profileDigest = computeExecutionProfileDigest(profile)

    const sdk = createHouseholdAgentSdk({
      baseUrl: h.controlPlane.url,
      tokenProvider: () => h.credentials.delegatedForHomeowner,
      transport: createFetchAgentSdkTransport(),
    })
    const agent = createHomeStatusAgent({
      sdk,
      doorCatalog: buildDoorCatalogFromTopology(h.topology, ['door:garage-main']),
    })

    // 1. Fresh closed -> confirmedClosed=true + complete audit trace join
    const corrClosed = 'corr-hsa-fresh-closed'
    const reqClosed = 'req-hsa-fresh-closed'
    const resClosed = await agent.ask(
      'Is my garage closed?',
      makeRunContext(corrClosed, reqClosed, {
        runId: 'run-hsa-001',
        causationId: 'evt-user-prompt-001',
      }),
    )
    assertNoLeaks(resClosed, h.allSecrets)
    expect(resClosed.kind).toBe('fresh_closed')
    expect(resClosed.confirmedClosed).toBe(true)
    expect(resClosed.message).toContain('Yes, the Main Garage Door is closed')
    expect(resClosed.warnings).toEqual([])
    expect(resClosed.evidence.runId).toBe('run-hsa-001')
    expect(resClosed.evidence.profileName).toBe(HOME_STATUS_PROFILE_NAME)
    expect(resClosed.evidence.profileVersion).toBe(HOME_STATUS_PROFILE_VERSION)
    expect(resClosed.evidence.profileDigest).toBe(profileDigest)
    expect(resClosed.evidence.principalSub).toBe('agent:home-status')
    expect(resClosed.evidence.delegatedActorSub).toBe('user:homeowner')
    expect(resClosed.evidence.authorizedResourceId).toBe('door:garage-main')
    expect(resClosed.evidence.canonicalSourceEntityIds).toEqual([
      'entity:garage-main-cover',
      'entity:garage-main-contact',
    ])
    expect(resClosed.evidence.outcomeKind).toBe('fresh_closed')

    const closedEvents = await h.controlPlane.auditSink.queryByCorrelationId(corrClosed)
    assertCausalAuditChain(closedEvents, corrClosed, [
      'household.authn.succeeded',
      'household.authz.decided',
      'household.state.read',
    ])
    expect(closedEvents[0]?.causation_id).toBe('evt-user-prompt-001')
    expect(closedEvents[2]?.principal).toEqual({
      sub: 'agent:home-status',
      principal_type: 'agent',
      acting: { kind: 'delegated', sub: 'user:homeowner' },
    })
    if (
      closedEvents[1]?.event_type === 'household.authz.decided' &&
      closedEvents[2]?.event_type === 'household.state.read'
    ) {
      expect(closedEvents[1].outcome).toBe('permitted')
      expect(closedEvents[2].decision_id).toBe(closedEvents[1].decision_id)
      expect(closedEvents[2].resource.id).toBe(resClosed.evidence.authorizedResourceId)
      expect(closedEvents[2].operation_id).toBe(GARAGE_DOOR_STATE_TOOL_DECLARATION.operationId)
      expect(closedEvents[2].state_outcome).toBe('known')
      expect(closedEvents[2].freshness_status).toBe('fresh')
      expect(resClosed.evidence.causationId).toBe(closedEvents[2].event_id)
    }

    // 2. Fresh open -> confirmedClosed=false + audit join
    const tsOpen = '2026-08-06T12:00:20.000Z'
    h.setNow(tsOpen)
    await pushAndWait(
      h.haServer,
      h.haClient,
      'cover.main_garage_door',
      makeHaState('cover.main_garage_door', 'open', tsOpen, {
        device_class: 'garage',
        current_position: 100,
      }),
      tsOpen,
    )
    await pushAndWait(
      h.haServer,
      h.haClient,
      'binary_sensor.main_garage_door_contact',
      makeHaState('binary_sensor.main_garage_door_contact', 'on', tsOpen, {
        device_class: 'garage_door',
      }),
      tsOpen,
    )

    const corrOpen = 'corr-hsa-fresh-open'
    const resOpen = await agent.ask(
      'Is my garage closed?',
      makeRunContext(corrOpen, 'req-hsa-open'),
    )
    assertNoLeaks(resOpen, h.allSecrets)
    expect(resOpen.kind).toBe('fresh_open')
    expect(resOpen.confirmedClosed).toBe(false)
    expect(resOpen.message).toContain('No, the Main Garage Door is open')

    const openEvents = await h.controlPlane.auditSink.queryByCorrelationId(corrOpen)
    assertCausalAuditChain(openEvents, corrOpen, [
      'household.authn.succeeded',
      'household.authz.decided',
      'household.state.read',
    ])

    // 3. Closing transitional state -> confirmedClosed=false
    const tsClosing = '2026-08-06T12:00:25.000Z'
    h.setNow(tsClosing)
    await pushAndWait(
      h.haServer,
      h.haClient,
      'cover.main_garage_door',
      makeHaState('cover.main_garage_door', 'closing', tsClosing, {
        device_class: 'garage',
        current_position: 40,
      }),
      tsClosing,
    )
    const resClosing = await agent.ask(
      'Is my garage closed?',
      makeRunContext('corr-hsa-closing', 'req-hsa-closing'),
    )
    expect(resClosing.kind).toBe('closing')
    expect(resClosing.confirmedClosed).toBe(false)
    expect(resClosing.message).toContain('not yet confirmed closed')

    // 4. Stale reading (advance clock past 60s maxAgeSeconds) -> confirmedClosed=false + freshness.stale
    const tsClosedAgain = '2026-08-06T12:00:30.000Z'
    h.setNow(tsClosedAgain)
    await pushAndWait(
      h.haServer,
      h.haClient,
      'cover.main_garage_door',
      makeHaState('cover.main_garage_door', 'closed', tsClosedAgain, {
        device_class: 'garage',
        current_position: 0,
      }),
      tsClosedAgain,
    )
    await pushAndWait(
      h.haServer,
      h.haClient,
      'binary_sensor.main_garage_door_contact',
      makeHaState('binary_sensor.main_garage_door_contact', 'off', tsClosedAgain, {
        device_class: 'garage_door',
      }),
      tsClosedAgain,
    )
    h.setNow('2026-08-06T12:03:00.000Z')

    const corrStale = 'corr-hsa-stale'
    const resStale = await agent.ask(
      'Is my garage closed?',
      makeRunContext(corrStale, 'req-hsa-stale'),
    )
    assertNoLeaks(resStale, h.allSecrets)
    expect(resStale.kind).toBe('stale')
    expect(resStale.confirmedClosed).toBe(false)
    expect(resStale.message).toContain('stale')
    expect(resStale.message).toContain(tsClosedAgain)
    expect(resStale.warnings.map((w) => w.code)).toContain('freshness.stale')
    const staleEvents = await h.controlPlane.auditSink.queryByCorrelationId(corrStale)
    assertCausalAuditChain(staleEvents, corrStale, [
      'household.authn.succeeded',
      'household.authz.decided',
      'household.state.read',
    ])
    if (staleEvents[2]?.event_type === 'household.state.read') {
      expect(staleEvents[2].freshness_status).toBe('stale')
    }

    // 5. Unknown (missing companion contact sensor) -> confirmedClosed=false
    const tsMissing = '2026-08-06T12:03:05.000Z'
    h.setNow(tsMissing)
    await pushAndWait(
      h.haServer,
      h.haClient,
      'cover.main_garage_door',
      makeHaState('cover.main_garage_door', 'closed', tsMissing, {
        device_class: 'garage',
        current_position: 0,
      }),
      tsMissing,
    )
    await pushAndWait(
      h.haServer,
      h.haClient,
      'binary_sensor.main_garage_door_contact',
      null,
      tsMissing,
    )
    const resUnknown = await agent.ask(
      'Is my garage closed?',
      makeRunContext('corr-hsa-unknown', 'req-hsa-unknown'),
    )
    expect(resUnknown.kind).toBe('unknown')
    expect(resUnknown.confirmedClosed).toBe(false)
    expect(resUnknown.warnings.map((w) => w.code)).toContain('state.unknown')

    // 6. Unavailable (offline companion sensor) -> confirmedClosed=false
    const tsOffline = '2026-08-06T12:03:10.000Z'
    h.setNow(tsOffline)
    await pushAndWait(
      h.haServer,
      h.haClient,
      'binary_sensor.main_garage_door_contact',
      makeHaState('binary_sensor.main_garage_door_contact', 'unavailable', tsOffline, {
        device_class: 'garage_door',
      }),
      tsOffline,
    )
    const resUnavailable = await agent.ask(
      'Is my garage closed?',
      makeRunContext('corr-hsa-unavailable', 'req-hsa-unavailable'),
    )
    expect(resUnavailable.kind).toBe('unavailable')
    expect(resUnavailable.confirmedClosed).toBe(false)
    if (resUnavailable.kind === 'unavailable') {
      expect(resUnavailable.unavailableDependency).toBe(HA_READONLY_ADAPTER_DEPENDENCY)
    }
    expect(resUnavailable.warnings.map((w) => w.code)).toContain('state.unavailable')

    // 7. Contradictory sensors (cover closed + contact on) -> confirmedClosed=false + audit join
    const tsConflict = '2026-08-06T12:03:15.000Z'
    h.setNow(tsConflict)
    await pushAndWait(
      h.haServer,
      h.haClient,
      'binary_sensor.main_garage_door_contact',
      makeHaState('binary_sensor.main_garage_door_contact', 'on', tsConflict, {
        device_class: 'garage_door',
      }),
      tsConflict,
    )
    const corrConflict = 'corr-hsa-conflict'
    const resConflict = await agent.ask(
      'Is my garage closed?',
      makeRunContext(corrConflict, 'req-hsa-conflict'),
    )
    assertNoLeaks(resConflict, h.allSecrets)
    expect(resConflict.kind).toBe('contradictory')
    expect(resConflict.confirmedClosed).toBe(false)
    expect(resConflict.message).toContain('conflicting')
    expect(resConflict.warnings.map((w) => w.code)).toContain('state.ambiguous')
    const conflictEvents = await h.controlPlane.auditSink.queryByCorrelationId(corrConflict)
    assertCausalAuditChain(conflictEvents, corrConflict, [
      'household.authn.succeeded',
      'household.authz.decided',
      'household.state.read',
    ])
    if (conflictEvents[2]?.event_type === 'household.state.read') {
      expect(conflictEvents[2].state_outcome).toBe('ambiguous')
    }

    // 8. 409 Ambiguous topology -> contradictory with ZERO substrate reads + binding_failure audit
    const ambiguousAgent = createHomeStatusAgent({
      sdk,
      doorCatalog: buildDoorCatalogFromTopology(h.topology, ['door:garage-ambiguous']),
    })
    h.reader.reset()
    const corrAmbTopo = 'corr-hsa-amb-topo'
    const resAmbTopo = await ambiguousAgent.ask(
      'Is my garage closed?',
      makeRunContext(corrAmbTopo, 'req-hsa-amb-topo'),
    )
    assertNoLeaks(resAmbTopo, h.allSecrets)
    expect(resAmbTopo.kind).toBe('contradictory')
    expect(resAmbTopo.confirmedClosed).toBe(false)
    expect(resAmbTopo.evidence.authorizedResourceId).toBeUndefined()
    expect(resAmbTopo.evidence.canonicalSourceEntityIds).toEqual([])
    expect(h.reader.getMetrics().totalStateReadCalls).toBe(0)
    const ambTopoEvents = await h.controlPlane.auditSink.queryByCorrelationId(corrAmbTopo)
    assertCausalAuditChain(ambTopoEvents, corrAmbTopo, [
      'household.authn.succeeded',
      'household.authz.decided',
      'household.authz.binding_failure',
    ])

    // Verify ZERO actuation commands ever reached FakeHomeAssistantServer.
    for (const cmdType of h.haServer.getReceivedCommandTypes()) {
      expect(READ_ONLY_HA_COMMANDS.has(cmdType), `forbidden HA command "${cmdType}"`).toBe(true)
    }
  })

  it('enforces unauthorized (401/403), PDP unavailable (503), audit buffering + overflow (503), multi-door non-guessing, and zero-HTTP refusals', async () => {
    const h = await startIntegrationHarness({ bufferCapacity: 4 })
    const singleCatalog = buildDoorCatalogFromTopology(h.topology, ['door:garage-main'])
    const multiCatalog = buildDoorCatalogFromTopology(h.topology, [
      'door:garage-left',
      'door:garage-right',
    ])

    // 1. Unauthorized scenarios (401 expired + 403 neighbor / autonomous / rogue) -> ZERO reads
    const unauthorizedCases: ReadonlyArray<{
      readonly label: string
      readonly supplyBearer: () => string
      readonly delegatedActorSub: string
      readonly expectedStatus: 401 | 403
      readonly expectedAuditTypes: readonly string[]
    }> = [
      {
        label: 'expired delegated credential (401)',
        supplyBearer: () => h.credentials.expiredDelegatedAgent,
        delegatedActorSub: 'user:homeowner',
        expectedStatus: 401,
        expectedAuditTypes: ['household.authn.failed'],
      },
      {
        label: 'delegated for unauthorized neighbor (403)',
        supplyBearer: () => h.credentials.delegatedForNeighbor,
        delegatedActorSub: 'user:neighbor',
        expectedStatus: 403,
        expectedAuditTypes: ['household.authn.succeeded', 'household.authz.decided'],
      },
      {
        label: 'autonomous undelegated agent token (403)',
        supplyBearer: () => h.credentials.autonomousAgent,
        delegatedActorSub: 'user:homeowner',
        expectedStatus: 403,
        expectedAuditTypes: ['household.authn.succeeded', 'household.authz.decided'],
      },
      {
        label: 'rogue agent token (403)',
        supplyBearer: () => h.credentials.rogueAgent,
        delegatedActorSub: 'user:homeowner',
        expectedStatus: 403,
        expectedAuditTypes: ['household.authn.succeeded', 'household.authz.decided'],
      },
    ]

    for (let i = 0; i < unauthorizedCases.length; i += 1) {
      const c = unauthorizedCases[i]
      if (c === undefined) continue
      h.reader.reset()
      const sdk = createHouseholdAgentSdk({
        baseUrl: h.controlPlane.url,
        tokenProvider: c.supplyBearer,
        transport: createFetchAgentSdkTransport(),
      })
      const agent = createHomeStatusAgent({ sdk, doorCatalog: singleCatalog })
      const corrId = `corr-hsa-unauth-${String(i)}`
      const res = await agent.ask(
        'Is my garage closed?',
        makeRunContext(corrId, `req-hsa-unauth-${String(i)}`, {
          delegatedActorSub: c.delegatedActorSub,
        }),
      )
      assertNoLeaks(res, h.allSecrets)
      expect(res.kind, c.label).toBe('unauthorized')
      expect(res.confirmedClosed, c.label).toBe(false)
      if (res.kind === 'unauthorized') {
        expect(res.status, c.label).toBe(c.expectedStatus)
      }
      expect(res.evidence.authorizedResourceId, c.label).toBeUndefined()
      expect(res.evidence.canonicalSourceEntityIds, c.label).toEqual([])
      expect(h.reader.getMetrics().totalStateReadCalls, c.label).toBe(0)

      const events = await h.controlPlane.auditSink.queryByCorrelationId(corrId)
      assertCausalAuditChain(events, corrId, c.expectedAuditTypes)
    }

    // 2. Multi-door non-guessing + targeted left/right resolution
    const delegatedSdk = createHouseholdAgentSdk({
      baseUrl: h.controlPlane.url,
      tokenProvider: () => h.credentials.delegatedForHomeowner,
      transport: createFetchAgentSdkTransport(),
    })
    const multiAgent = createHomeStatusAgent({ sdk: delegatedSdk, doorCatalog: multiCatalog })

    h.reader.reset()
    const corrClarify = 'corr-hsa-multi-clarify'
    const resClarify = await multiAgent.ask(
      'Is my garage closed?',
      makeRunContext(corrClarify, 'req-hsa-multi-clarify'),
    )
    expect(resClarify.kind).toBe('clarification_needed')
    expect(resClarify.confirmedClosed).toBe(false)
    expect(resClarify.message).toContain('Left Garage Door')
    expect(resClarify.message).toContain('Right Garage Door')
    expect(h.reader.getMetrics().totalStateReadCalls).toBe(0)
    expect(await h.controlPlane.auditSink.queryByCorrelationId(corrClarify)).toEqual([])

    const corrLeft = 'corr-hsa-multi-left'
    const resLeft = await multiAgent.ask(
      'Is the left garage door closed?',
      makeRunContext(corrLeft, 'req-hsa-multi-left', { runId: 'run-hsa-multi-left' }),
    )
    assertNoLeaks(resLeft, h.allSecrets)
    expect(resLeft.kind).toBe('fresh_closed')
    expect(resLeft.confirmedClosed).toBe(true)
    expect(resLeft.evidence.authorizedResourceId).toBe('door:garage-left')
    expect(resLeft.evidence.canonicalSourceEntityIds).toEqual([
      'entity:garage-left-cover',
      'entity:garage-left-contact',
    ])
    const leftEvents = await h.controlPlane.auditSink.queryByCorrelationId(corrLeft)
    assertCausalAuditChain(leftEvents, corrLeft, [
      'household.authn.succeeded',
      'household.authz.decided',
      'household.state.read',
    ])

    const corrRight = 'corr-hsa-multi-right'
    const resRight = await multiAgent.ask(
      'Is the right garage door open?',
      makeRunContext(corrRight, 'req-hsa-multi-right', { runId: 'run-hsa-multi-right' }),
    )
    assertNoLeaks(resRight, h.allSecrets)
    expect(resRight.kind).toBe('fresh_open')
    expect(resRight.confirmedClosed).toBe(false)
    expect(resRight.message).toContain('Yes, the Right Garage Door is open')
    expect(resRight.evidence.authorizedResourceId).toBe('door:garage-right')
    expect(resRight.evidence.canonicalSourceEntityIds).toEqual([
      'entity:garage-right-cover',
      'entity:garage-right-contact',
    ])
    const rightEvents = await h.controlPlane.auditSink.queryByCorrelationId(corrRight)
    assertCausalAuditChain(rightEvents, corrRight, [
      'household.authn.succeeded',
      'household.authz.decided',
      'household.state.read',
    ])

    // 3. Profile-denied & Refused-ungranted -> ZERO HTTP requests & ZERO audit events
    const singleAgent = createHomeStatusAgent({ sdk: delegatedSdk, doorCatalog: singleCatalog })
    const emptyProfile = structuredClone(loadHomeStatusExecutionProfile())
    emptyProfile.capability.tools = []
    h.reader.reset()

    const corrProfileDenied = 'corr-hsa-profile-denied'
    const resProfileDenied = await singleAgent.ask(
      'Is my garage closed?',
      makeRunContext(corrProfileDenied, 'req-hsa-profile-denied', {
        profile: emptyProfile,
        profileDigest: computeExecutionProfileDigest(emptyProfile),
      }),
    )
    expect(resProfileDenied.kind).toBe('profile_denied')
    expect(resProfileDenied.confirmedClosed).toBe(false)
    expect(h.reader.getMetrics().totalStateReadCalls).toBe(0)
    expect(await h.controlPlane.auditSink.queryByCorrelationId(corrProfileDenied)).toEqual([])

    const corrRefused = 'corr-hsa-refused'
    for (const q of ['Open the garage door', 'Unlock the front door', 'Check cover.garage_main']) {
      const resRefused = await singleAgent.ask(q, makeRunContext(corrRefused, 'req-hsa-refused'))
      expect(resRefused.kind, q).toBe('refused_ungranted')
      expect(resRefused.confirmedClosed).toBe(false)
    }
    expect(h.reader.getMetrics().totalStateReadCalls).toBe(0)
    expect(await h.controlPlane.auditSink.queryByCorrelationId(corrRefused)).toEqual([])

    // 4. 503 PDP unavailable -> degraded fail-closed, ZERO reads, household.degraded.refused audit
    h.controlPlane.openFgaAdapter?.setAvailability('unavailable')
    h.reader.reset()
    const corrPdpDown = 'corr-hsa-pdp-down'
    const resPdpDown = await singleAgent.ask(
      'Is my garage closed?',
      makeRunContext(corrPdpDown, 'req-hsa-pdp-down'),
    )
    assertNoLeaks(resPdpDown, h.allSecrets)
    expect(resPdpDown.kind).toBe('degraded')
    expect(resPdpDown.confirmedClosed).toBe(false)
    if (resPdpDown.kind === 'degraded') {
      expect(resPdpDown.unavailableDependency).toBe('policy-decision-point')
    }
    expect(h.reader.getMetrics().totalStateReadCalls).toBe(0)
    const pdpEvents = await h.controlPlane.auditSink.queryByCorrelationId(corrPdpDown)
    assertCausalAuditChain(pdpEvents, corrPdpDown, [
      'household.authn.succeeded',
      'household.authz.decided',
      'household.degraded.refused',
    ])

    // 5. Audit primary sink outage -> first read buffered with audit.buffered warning,
    //    second read overflows capacity 4 -> 503 degraded fail-closed with ZERO reads!
    h.controlPlane.openFgaAdapter?.setAvailability('healthy')
    h.controlPlane.primaryAuditSink?.simulateOutage('VPS offline', 'vps_down')

    h.reader.reset()
    const resBuffered = await singleAgent.ask(
      'Is my garage closed?',
      makeRunContext('corr-hsa-audit-buf', 'req-hsa-audit-buf'),
    )
    expect(resBuffered.kind).toBe('fresh_closed')
    expect(resBuffered.confirmedClosed).toBe(true)
    expect(resBuffered.warnings.map((w) => w.code)).toContain('audit.buffered')
    expect(resBuffered.message).toContain('audit.buffered')
    expect(h.reader.getMetrics().readGarageDoorStateCalls).toBe(1)

    h.reader.reset()
    const resOverflow = await singleAgent.ask(
      'Is my garage closed?',
      makeRunContext('corr-hsa-audit-overflow', 'req-hsa-audit-overflow'),
    )
    expect(resOverflow.kind).toBe('degraded')
    expect(resOverflow.confirmedClosed).toBe(false)
    if (resOverflow.kind === 'degraded') {
      expect(resOverflow.unavailableDependency).toBe('audit-primary-sink')
    }
    expect(h.reader.getMetrics().totalStateReadCalls).toBe(0)

    // Verify ZERO actuation commands ever reached FakeHomeAssistantServer.
    for (const cmdType of h.haServer.getReceivedCommandTypes()) {
      expect(READ_ONLY_HA_COMMANDS.has(cmdType), `forbidden HA command "${cmdType}"`).toBe(true)
    }
  })
})
