/**
 * Live real-HTTP (`FetchAgentSdkTransport`) contract suite exercising
 * `@secure-home/agent-sdk` against the real running `#35` NestJS/Fastify
 * governed control plane (`startGovernedControlPlane`), `FakeHomeAssistantServer`,
 * `OpenFgaReferenceAuthorizationAdapter`, and `BufferedHouseholdAuditSink`
 * (GitHub Issue #36, Assignment 9 Track 3).
 */
import { randomBytes } from 'node:crypto'
import {
  createFetchAgentSdkTransport,
  createHouseholdAgentSdk,
  GARAGE_DOOR_STATE_TOOL_DECLARATION,
  type GetGarageDoorStateInput,
} from '@secure-home/agent-sdk'
import {
  AUTHORIZATION_DECISION_ID,
  AUTHORIZATION_DECISION_VERSION,
  type AuthorizationDecisionT,
} from '@secure-home/contracts'
import { type HouseholdAuditEventT } from '@secure-home/events'
import { afterEach, describe, expect, it } from 'vitest'

import {
  finalizeAuthorizationDecision,
  HOUSEHOLD_AUTHORIZATION_MODEL_VERSION,
  type HouseholdAuthorizationPort,
} from '../authorization/index.js'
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
    expect(text, 'must not leak bearer token or secret material').not.toContain(secret)
  }
}

interface LiveContractHarness {
  readonly haServer: FakeHomeAssistantServer
  readonly haClient: ReadOnlyHomeAssistantClient
  readonly reader: CountingGarageDoorSubstrateReader
  readonly issuer: SyntheticTokenIssuer
  readonly controlPlane: RunningGovernedControlPlane
  readonly tokens: {
    readonly homeowner: string
    readonly neighbor: string
    readonly expiredHomeowner: string
    readonly delegatedAgentForHomeowner: string
    readonly delegatedAgentForNeighbor: string
    readonly autonomousAgent: string
    readonly rogueAgent: string
    readonly expiredDelegateAgent: string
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

async function startHarness(
  options: {
    readonly initialNowIso?: string
    readonly bufferCapacity?: number
    readonly authorization?: GovernedAuthorizationOption
  } = {},
): Promise<LiveContractHarness> {
  const haAuthToken = `test-ha-sdk-${randomBytes(16).toString('hex')}`
  let currentTimeMs = Date.parse(options.initialNowIso ?? '2026-08-06T12:00:10.000Z')
  const now = (): Date => new Date(currentTimeMs)
  const setNow = (iso: string): void => {
    currentTimeMs = Date.parse(iso)
  }

  const initialTs = '2026-08-06T12:00:00.000Z'
  const haServer = new FakeHomeAssistantServer({
    acceptedTokens: [haAuthToken],
    haVersion: '2026.8.0-agent-sdk-contract',
    initialStates: [
      makeHaState('cover.main_garage_door', 'closed', initialTs, {
        device_class: 'garage',
        current_position: 0,
      }),
      makeHaState('binary_sensor.main_garage_door_contact', 'off', initialTs, {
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
    silentLogs: true,
    identity: {
      verifier: issuer.verifierConfig,
      normalization: issuer.defaultNormalizationPolicy,
    },
    topology: createGovernedDemoTopology(),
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

  const harness: LiveContractHarness = {
    haServer,
    haClient,
    reader,
    issuer,
    controlPlane,
    tokens,
    allSecrets: Object.freeze([haAuthToken, ...Object.values(tokens)]),
    setNow,
    close: async () => {
      await controlPlane.close('contract_test_cleanup')
      await haClient.close()
      await haServer.stop()
    },
  }
  activeHarnesses.push(harness)
  return harness
}

describe('@secure-home/agent-sdk live contract against #35 governed control plane', () => {
  it('serves homeowner & delegated agent across fresh/stale known positions, unknown, unavailable, and ambiguous with full causal audit trace join', async () => {
    const h = await startHarness()

    const homeownerSdk = createHouseholdAgentSdk({
      baseUrl: h.controlPlane.url,
      tokenProvider: () => h.tokens.homeowner,
      transport: createFetchAgentSdkTransport(),
    })

    const delegatedAgentSdk = createHouseholdAgentSdk({
      baseUrl: h.controlPlane.url,
      tokenProvider: () => h.tokens.delegatedAgentForHomeowner,
      transport: createFetchAgentSdkTransport(),
      defaultRunAttribution: {
        runId: 'run-agent-sdk-01',
        profileId: 'household-garage-reader',
        profileVersion: '1.0.0',
      },
    })

    // 1. Authorized homeowner — fresh closed
    const corrHomeowner = 'corr-sdk-homeowner-fresh-closed'
    const reqHomeowner = 'req-sdk-homeowner-fresh-closed'
    const causeHomeowner = 'evt-sdk-trigger-01'
    const resFreshClosed = await homeownerSdk.getGarageDoorState(
      { doorId: 'door:garage-main' },
      { correlationId: corrHomeowner, requestId: reqHomeowner, causationId: causeHomeowner },
    )
    assertNoLeaks(resFreshClosed, h.allSecrets)
    expect(resFreshClosed.kind).toBe('ok')
    if (resFreshClosed.kind === 'ok') {
      expect(resFreshClosed.status).toBe(200)
      expect(resFreshClosed.outcome.outcome).toBe('known')
      if (resFreshClosed.outcome.outcome === 'known') {
        expect(resFreshClosed.outcome.value.position).toBe('closed')
      }
      expect(resFreshClosed.freshness?.status).toBe('fresh')
      expect(resFreshClosed.warnings).toEqual([])
      expect(resFreshClosed.correlation.correlationId).toBe(corrHomeowner)
      expect(resFreshClosed.correlation.requestId).toBe(reqHomeowner)
      expect(resFreshClosed.correlation.causationId).toBeDefined()
    }

    const homeownerEvents = await h.controlPlane.auditSink.queryByCorrelationId(corrHomeowner)
    assertCausalAuditChain(homeownerEvents, corrHomeowner, [
      'household.authn.succeeded',
      'household.authz.decided',
      'household.state.read',
    ])
    expect(homeownerEvents[0]?.causation_id).toBe(causeHomeowner)
    expect(homeownerEvents[2]?.principal).toEqual({
      sub: 'user:homeowner',
      principal_type: 'user',
      acting: { kind: 'autonomous' },
    })
    if (resFreshClosed.kind === 'ok') {
      expect(resFreshClosed.correlation.causationId).toBe(homeownerEvents[2]?.event_id)
    }

    // 2. Delegated agent:home-status acting for user:homeowner — fresh closed + runAttribution + audit join
    h.reader.reset()
    const corrDelegated = 'corr-sdk-delegated-fresh-closed'
    const reqDelegated = 'req-sdk-delegated-fresh-closed'
    const causeDelegated = 'evt-sdk-run-step-01'
    const resDelegated = await delegatedAgentSdk.getGarageDoorState(
      { doorId: 'door:garage-main' },
      { correlationId: corrDelegated, requestId: reqDelegated, causationId: causeDelegated },
    )
    assertNoLeaks(resDelegated, h.allSecrets)
    expect(resDelegated.kind).toBe('ok')
    expect([...new Set(h.reader.getMetrics().readSubstrateEntityIds)].sort()).toEqual([
      'binary_sensor.main_garage_door_contact',
      'cover.main_garage_door',
    ])
    if (resDelegated.kind === 'ok') {
      expect(resDelegated.outcome.outcome).toBe('known')
      if (resDelegated.outcome.outcome === 'known') {
        expect(resDelegated.outcome.value.position).toBe('closed')
      }
      expect(resDelegated.freshness?.status).toBe('fresh')
      expect(resDelegated.runAttribution).toEqual({
        runId: 'run-agent-sdk-01',
        profileId: 'household-garage-reader',
        profileVersion: '1.0.0',
      })
    }

    const delegatedEvents = await h.controlPlane.auditSink.queryByCorrelationId(corrDelegated)
    assertCausalAuditChain(delegatedEvents, corrDelegated, [
      'household.authn.succeeded',
      'household.authz.decided',
      'household.state.read',
    ])
    expect(delegatedEvents[0]?.causation_id).toBe(causeDelegated)
    expect(delegatedEvents[2]?.principal).toEqual({
      sub: 'agent:home-status',
      principal_type: 'agent',
      acting: { kind: 'delegated', sub: 'user:homeowner' },
    })
    expect(delegatedEvents[1]?.event_type).toBe('household.authz.decided')
    expect(delegatedEvents[2]?.event_type).toBe('household.state.read')
    if (
      delegatedEvents[1]?.event_type === 'household.authz.decided' &&
      delegatedEvents[2]?.event_type === 'household.state.read'
    ) {
      expect(delegatedEvents[2].decision_id).toBe(delegatedEvents[1].decision_id)
      expect(delegatedEvents[2].resource.id).toBe('door:garage-main')
      expect(delegatedEvents[2].operation_id).toBe(GARAGE_DOOR_STATE_TOOL_DECLARATION.operationId)
    }

    // 3. Stale closed (advance clock past 60s maxAgeSeconds)
    h.setNow('2026-08-06T12:02:00.000Z')
    const resStale = await delegatedAgentSdk.getGarageDoorState({ doorId: 'door:garage-main' })
    expect(resStale.kind).toBe('ok')
    if (resStale.kind === 'ok') {
      expect(resStale.outcome.outcome).toBe('known')
      if (resStale.outcome.outcome === 'known') {
        expect(resStale.outcome.value.position).toBe('closed')
      }
      expect(resStale.freshness?.status).toBe('stale')
      expect(resStale.warnings.map((w) => w.code)).toContain('freshness.stale')
    }

    // 4. Open, opening, closing, stopped_or_partial positions
    const transitions: ReadonlyArray<{
      readonly coverState: string
      readonly contactState: string
      readonly attrs: Readonly<Record<string, unknown>>
      readonly expectedPosition: 'open' | 'opening' | 'closing' | 'stopped_or_partial'
      readonly ts: string
    }> = [
      {
        coverState: 'open',
        contactState: 'on',
        attrs: { device_class: 'garage', current_position: 100 },
        expectedPosition: 'open',
        ts: '2026-08-06T12:02:05.000Z',
      },
      {
        coverState: 'opening',
        contactState: 'on',
        attrs: { device_class: 'garage', current_position: 45 },
        expectedPosition: 'opening',
        ts: '2026-08-06T12:02:06.000Z',
      },
      {
        coverState: 'closing',
        contactState: 'on',
        attrs: { device_class: 'garage', current_position: 40 },
        expectedPosition: 'closing',
        ts: '2026-08-06T12:02:07.000Z',
      },
      {
        coverState: 'open',
        contactState: 'on',
        attrs: { device_class: 'garage', current_position: 35 },
        expectedPosition: 'stopped_or_partial',
        ts: '2026-08-06T12:02:08.000Z',
      },
    ]

    for (const step of transitions) {
      h.setNow(step.ts)
      await pushAndWait(
        h.haServer,
        h.haClient,
        'cover.main_garage_door',
        makeHaState('cover.main_garage_door', step.coverState, step.ts, step.attrs),
        step.ts,
      )
      await pushAndWait(
        h.haServer,
        h.haClient,
        'binary_sensor.main_garage_door_contact',
        makeHaState('binary_sensor.main_garage_door_contact', step.contactState, step.ts, {
          device_class: 'garage_door',
        }),
        step.ts,
      )
      const resPos = await delegatedAgentSdk.getGarageDoorState({ doorId: 'door:garage-main' })
      expect(resPos.kind).toBe('ok')
      if (resPos.kind === 'ok') {
        expect(resPos.outcome.outcome).toBe('known')
        if (resPos.outcome.outcome === 'known') {
          expect(resPos.outcome.value.position).toBe(step.expectedPosition)
        }
        expect(resPos.freshness?.status).toBe('fresh')
      }
    }

    // 5. Missing companion sensor -> unknown
    const tsMissing = '2026-08-06T12:02:15.000Z'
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
    const resUnknown = await delegatedAgentSdk.getGarageDoorState({ doorId: 'door:garage-main' })
    expect(resUnknown.kind).toBe('ok')
    if (resUnknown.kind === 'ok') {
      expect(resUnknown.outcome.outcome).toBe('unknown')
      expect(resUnknown.freshness).toBeUndefined()
      expect(resUnknown.warnings.map((w) => w.code)).toContain('state.unknown')
    }

    // 6. Offline companion sensor -> unavailable
    const tsOffline = '2026-08-06T12:02:20.000Z'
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
    const resUnavailable = await delegatedAgentSdk.getGarageDoorState({
      doorId: 'door:garage-main',
    })
    expect(resUnavailable.kind).toBe('ok')
    if (resUnavailable.kind === 'ok') {
      expect(resUnavailable.outcome.outcome).toBe('unavailable')
      if (resUnavailable.outcome.outcome === 'unavailable') {
        expect(resUnavailable.outcome.unavailable_dependency).toBe(HA_READONLY_ADAPTER_DEPENDENCY)
      }
      expect(resUnavailable.freshness).toBeUndefined()
      expect(resUnavailable.warnings.map((w) => w.code)).toContain('state.unavailable')
    }

    // 7. Contradictory sensors (cover closed + contact on) -> ambiguous
    const tsConflict = '2026-08-06T12:02:25.000Z'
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
    const resAmbiguous = await delegatedAgentSdk.getGarageDoorState({ doorId: 'door:garage-main' })
    expect(resAmbiguous.kind).toBe('ok')
    if (resAmbiguous.kind === 'ok') {
      expect(resAmbiguous.outcome.outcome).toBe('ambiguous')
      if (resAmbiguous.outcome.outcome === 'ambiguous') {
        expect(resAmbiguous.outcome.candidate_states).toEqual(
          expect.arrayContaining(['closed', 'open']),
        )
      }
      expect(resAmbiguous.freshness).toBeUndefined()
      expect(resAmbiguous.warnings.map((w) => w.code)).toContain('state.ambiguous')
    }

    // Verify zero actuation commands ever hit FakeHomeAssistantServer.
    const receivedTypes = h.haServer.getReceivedCommandTypes()
    for (const cmdType of receivedTypes) {
      expect(READ_ONLY_HA_COMMANDS.has(cmdType), `forbidden HA command "${cmdType}"`).toBe(true)
    }
  })

  it('enforces 401 (missing/expired/invalid), 403 (neighbor & undelegated/rogue/expired agents), 409 ambiguous topology, and local HA entity ID rejection with ZERO substrate reads', async () => {
    const h = await startHarness()

    // 1. 401 missing, expired, invalid credentials -> ZERO reads
    const authCases: ReadonlyArray<{
      readonly label: string
      readonly supplyBearer: () => string
      readonly expectedCode:
        'authentication.required' | 'authentication.expired' | 'authentication.invalid'
    }> = [
      {
        label: 'missing credential',
        supplyBearer: () => '',
        expectedCode: 'authentication.required',
      },
      {
        label: 'expired credential',
        supplyBearer: () => h.tokens.expiredHomeowner,
        expectedCode: 'authentication.expired',
      },
      {
        label: 'invalid credential',
        supplyBearer: () => 'invalid.compact.jws-payload',
        expectedCode: 'authentication.invalid',
      },
    ]

    for (const c of authCases) {
      h.reader.reset()
      const sdk = createHouseholdAgentSdk({
        baseUrl: h.controlPlane.url,
        tokenProvider: c.supplyBearer,
        transport: createFetchAgentSdkTransport(),
      })
      const result = await sdk.getGarageDoorState({ doorId: 'door:garage-main' })
      assertNoLeaks(result, h.allSecrets)
      expect(result.kind, c.label).toBe('unauthenticated')
      if (result.kind === 'unauthenticated') {
        expect(result.status).toBe(401)
        expect(result.code).toBe(c.expectedCode)
        expect(result.problem.deciding_control).toBe('authentication')
      }
      expect(h.reader.getMetrics().totalStateReadCalls, c.label).toBe(0)
    }

    // 2. 403 unauthorized neighbor & undelegated/rogue/expired-delegation agents -> ZERO reads
    const denyCases: ReadonlyArray<{
      readonly label: string
      readonly supplyBearer: () => string
      readonly expectedCode: 'authorization.denied' | 'authorization.delegation_denied'
    }> = [
      {
        label: 'unauthorized neighbor',
        supplyBearer: () => h.tokens.neighbor,
        expectedCode: 'authorization.denied',
      },
      {
        label: 'autonomous undelegated agent',
        supplyBearer: () => h.tokens.autonomousAgent,
        expectedCode: 'authorization.delegation_denied',
      },
      {
        label: 'rogue agent',
        supplyBearer: () => h.tokens.rogueAgent,
        expectedCode: 'authorization.delegation_denied',
      },
      {
        label: 'expired-delegation agent',
        supplyBearer: () => h.tokens.expiredDelegateAgent,
        expectedCode: 'authorization.delegation_denied',
      },
      {
        label: 'delegated agent for unauthorized neighbor',
        supplyBearer: () => h.tokens.delegatedAgentForNeighbor,
        expectedCode: 'authorization.denied',
      },
    ]

    for (const c of denyCases) {
      h.reader.reset()
      const sdk = createHouseholdAgentSdk({
        baseUrl: h.controlPlane.url,
        tokenProvider: c.supplyBearer,
        transport: createFetchAgentSdkTransport(),
      })
      const result = await sdk.getGarageDoorState({ doorId: 'door:garage-main' })
      assertNoLeaks(result, h.allSecrets)
      expect(result.kind, c.label).toBe('denied')
      if (result.kind === 'denied') {
        expect(result.status).toBe(403)
        expect(result.code).toBe(c.expectedCode)
        expect(result.problem.deciding_control).toBe('authorization')
      }
      expect(h.reader.getMetrics().totalStateReadCalls, c.label).toBe(0)
    }

    // 3. 409 ambiguous topology for authorized homeowner -> ZERO reads
    h.reader.reset()
    const homeownerSdk = createHouseholdAgentSdk({
      baseUrl: h.controlPlane.url,
      tokenProvider: () => h.tokens.homeowner,
      transport: createFetchAgentSdkTransport(),
    })
    const resAmbiguousTopo = await homeownerSdk.getGarageDoorState({
      doorId: 'door:garage-ambiguous',
    })
    assertNoLeaks(resAmbiguousTopo, h.allSecrets)
    expect(resAmbiguousTopo.kind).toBe('ambiguous_topology')
    if (resAmbiguousTopo.kind === 'ambiguous_topology') {
      expect(resAmbiguousTopo.status).toBe(409)
      expect(resAmbiguousTopo.code).toBe('state.ambiguous')
    }
    expect(h.reader.getMetrics().totalStateReadCalls).toBe(0)

    // 4. Raw HA entity ID rejected locally by SDK -> reads=0 AND ZERO HTTP request sent to control plane!
    h.reader.reset()
    const corrLocalReject = 'corr-sdk-local-raw-ha-id'
    const resRawHa = await homeownerSdk.getGarageDoorState(
      { doorId: 'cover.main_garage_door' } as GetGarageDoorStateInput,
      { correlationId: corrLocalReject },
    )
    assertNoLeaks(resRawHa, h.allSecrets)
    expect(resRawHa.kind).toBe('invalid_input')
    if (resRawHa.kind === 'invalid_input') {
      expect(resRawHa.status).toBe(400)
      expect(resRawHa.code).toBe('validation.invalid_input')
      expect(resRawHa.source).toBe('client')
    }
    expect(h.reader.getMetrics().totalStateReadCalls).toBe(0)
    // Zero audit events recorded in the control plane proves ZERO HTTP request reached Fastify!
    const localRejectAudit = await h.controlPlane.auditSink.queryByCorrelationId(corrLocalReject)
    expect(localRejectAudit).toEqual([])
  })

  it('maps 404 post-permit unmapped resource and 503 PDP unavailable + audit outage buffering & overflow (pre-read & post-read) fail-closed', async () => {
    // 1. 404 post-permit unmapped resource via custom permissive PDP -> reads=0
    const permissivePort: HouseholdAuthorizationPort = {
      configured: true,
      policyModelVersion: HOUSEHOLD_AUTHORIZATION_MODEL_VERSION,
      unresolvedDecisions: Object.freeze([]),
      authorize: (req): Promise<AuthorizationDecisionT> =>
        Promise.resolve(
          finalizeAuthorizationDecision({
            contract_id: AUTHORIZATION_DECISION_ID,
            contract_version: AUTHORIZATION_DECISION_VERSION,
            decision_id: 'dec-sdk-ghost-permit',
            correlation: req.correlation,
            verdict: 'permit',
            deciding_control: 'authorization',
            reason_code: 'relationship_permitted',
            policy_model_version: HOUSEHOLD_AUTHORIZATION_MODEL_VERSION,
            decided_at: req.requested_at,
            expires_at: '2026-08-06T12:05:00.000Z',
          }),
        ),
    }

    const hNotFound = await startHarness({
      authorization: { kind: 'custom', port: permissivePort },
    })
    const ghostSdk = createHouseholdAgentSdk({
      baseUrl: hNotFound.controlPlane.url,
      tokenProvider: () => hNotFound.tokens.homeowner,
      transport: createFetchAgentSdkTransport(),
    })
    const resGhost = await ghostSdk.getGarageDoorState({ doorId: 'door:ghost' })
    expect(resGhost.kind).toBe('not_found')
    if (resGhost.kind === 'not_found') {
      expect(resGhost.status).toBe(404)
      expect(resGhost.code).toBe('resource.not_found')
    }
    expect(hNotFound.reader.getMetrics().totalStateReadCalls).toBe(0)

    // 2. 503 PDP unavailable -> reads=0, audit outage buffering (200 with warnings=[audit.buffered]),
    //    and pre-read audit buffer overflow -> 503 with reads=0
    const hOutage = await startHarness({ bufferCapacity: 4 })
    const sdkOutage = createHouseholdAgentSdk({
      baseUrl: hOutage.controlPlane.url,
      tokenProvider: () => hOutage.tokens.delegatedAgentForHomeowner,
      transport: createFetchAgentSdkTransport(),
    })

    // 2a. PDP unavailable -> 503 degraded_unavailable, reads=0
    hOutage.controlPlane.openFgaAdapter?.setAvailability('unavailable')
    hOutage.reader.reset()
    const resPdpDown = await sdkOutage.getGarageDoorState({ doorId: 'door:garage-main' })
    expect(resPdpDown.kind).toBe('degraded_unavailable')
    if (resPdpDown.kind === 'degraded_unavailable') {
      expect(resPdpDown.status).toBe(503)
      expect(resPdpDown.code).toBe('degraded.dependency_unavailable')
      expect(resPdpDown.unavailableDependency).toBe('policy-decision-point')
    }
    expect(hOutage.reader.getMetrics().totalStateReadCalls).toBe(0)

    // Restore PDP, simulate primary audit sink outage
    hOutage.controlPlane.openFgaAdapter?.setAvailability('healthy')
    hOutage.controlPlane.primaryAuditSink?.simulateOutage('VPS offline', 'vps_down')

    // 2b. First request during audit outage succeeds (3/4 slots) with warnings=[audit.buffered]
    hOutage.reader.reset()
    const resBuffered = await sdkOutage.getGarageDoorState({ doorId: 'door:garage-main' })
    expect(resBuffered.kind).toBe('ok')
    if (resBuffered.kind === 'ok') {
      expect(resBuffered.warnings.map((w) => w.code)).toContain('audit.buffered')
    }
    expect(hOutage.reader.getMetrics().readGarageDoorStateCalls).toBe(1)

    // 2c. Second request overflows during authz (slot 4/4 taken by authn) -> 503 fail-closed, reads=0!
    hOutage.reader.reset()
    const resPreReadOverflow = await sdkOutage.getGarageDoorState({ doorId: 'door:garage-main' })
    expect(resPreReadOverflow.kind).toBe('degraded_unavailable')
    if (resPreReadOverflow.kind === 'degraded_unavailable') {
      expect(resPreReadOverflow.status).toBe(503)
      expect(resPreReadOverflow.code).toBe('degraded.dependency_unavailable')
      expect(resPreReadOverflow.unavailableDependency).toBe('audit-primary-sink')
    }
    expect(hOutage.reader.getMetrics().totalStateReadCalls).toBe(0)

    // 3. Post-read audit buffer overflow (capacity 2: authn + authz succeed, state.read overflows)
    //    -> 503 degraded_unavailable and ZERO household state returned!
    const hPostReadOverflow = await startHarness({ bufferCapacity: 2 })
    hPostReadOverflow.controlPlane.primaryAuditSink?.simulateOutage('VPS offline', 'vps_down')
    const sdkPostOverflow = createHouseholdAgentSdk({
      baseUrl: hPostReadOverflow.controlPlane.url,
      tokenProvider: () => hPostReadOverflow.tokens.homeowner,
      transport: createFetchAgentSdkTransport(),
    })

    hPostReadOverflow.reader.reset()
    const resPostOverflow = await sdkPostOverflow.getGarageDoorState({ doorId: 'door:garage-main' })
    assertNoLeaks(resPostOverflow, hPostReadOverflow.allSecrets)
    expect(hPostReadOverflow.reader.getMetrics().readGarageDoorStateCalls).toBe(1)
    expect(resPostOverflow.kind).toBe('degraded_unavailable')
    if (resPostOverflow.kind === 'degraded_unavailable') {
      expect(resPostOverflow.status).toBe(503)
      expect(resPostOverflow.code).toBe('degraded.dependency_unavailable')
      expect(resPostOverflow.unavailableDependency).toBe('audit-primary-sink')
    }
    expect(JSON.stringify(resPostOverflow)).not.toContain('"position"')
  })
})
