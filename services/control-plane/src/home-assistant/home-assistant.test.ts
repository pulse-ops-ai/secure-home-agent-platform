import { Writable } from 'node:stream'
import { inspect } from 'node:util'
import { type HouseholdResourceRefT } from '@secure-home/contracts'
import { createLogger, REDACTED_VALUE } from '@secure-home/logging'
import { afterEach, describe, expect, expectTypeOf, it } from 'vitest'

import {
  HomeAssistantAuthenticationError,
  HomeAssistantClientError,
  ReadOnlyHomeAssistantClient,
  type HaStateChangeNotification,
} from './client.js'
import {
  HomeAssistantConfigurationError,
  HomeAssistantCredentialBox,
  parseReadOnlyHomeAssistantConfig,
  type HomeAssistantTokenProvider,
} from './credential.js'
import { FakeHomeAssistantServer } from './fake-server.js'
import { HA_READONLY_ADAPTER_DEPENDENCY, type HaConnectionState } from './normalizer.js'
import {
  assertReadOnlyOutboundFrame,
  assertReadOnlyOutboundMessage,
  HaProtocolParseError,
  parseHaInboundFrame,
  READ_ONLY_HA_COMMAND_TYPES,
  ReadOnlyProtocolViolationError,
  type HaEntityState,
  type ReadOnlyHaCommandType,
} from './protocol.js'
import { HA_READONLY_REGISTRY_SOURCE, toSubstrateRegistrySnapshot } from './registry-bridge.js'
import { detectTopologyDrift } from '../topology/drift.js'
import { SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY } from '../topology/fixtures.js'

function buildSyntheticSentinel(suffix = '9f8e7d6c'): string {
  return ['synthetic', 'ha', 'bearer', 'sentinel', suffix].join('-')
}

const GARAGE_RESOURCE: HouseholdResourceRefT = {
  kind: 'device',
  id: 'door:garage-main',
  sensitivity: 'household-sensitive',
  home_id: 'home:primary',
  area_id: 'area:garage',
  capability_class: 'capability:garage_door',
}

function createLogCapture(): {
  readonly destination: Writable
  readonly lines: () => readonly string[]
  readonly rawText: () => string
} {
  const chunks: string[] = []
  const destination = new Writable({
    write(chunk: unknown, _encoding: BufferEncoding, callback: (error?: Error | null) => void) {
      chunks.push(
        typeof chunk === 'string'
          ? chunk
          : Buffer.isBuffer(chunk)
            ? chunk.toString('utf8')
            : String(chunk),
      )
      callback()
    },
  })
  return {
    destination,
    lines: () =>
      chunks
        .join('')
        .split('\n')
        .filter((line) => line.trim().length > 0),
    rawText: () => chunks.join(''),
  }
}

function makeHaState(
  entityId: string,
  state: string,
  timestamp: string,
  attributes: Readonly<Record<string, unknown>> = {},
): HaEntityState {
  return {
    entity_id: entityId,
    state,
    attributes,
    last_changed: timestamp,
    last_updated: timestamp,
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
      reject(
        new Error(
          `Timed out waiting for connection state "${target}" (current="${client.getHealth().state}")`,
        ),
      )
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

function waitForStateEvent(
  client: ReadOnlyHomeAssistantClient,
  predicate: (event: HaStateChangeNotification) => boolean,
  timeoutMs = 3_000,
): Promise<HaStateChangeNotification> {
  return new Promise<HaStateChangeNotification>((resolve, reject) => {
    const timer = setTimeout(() => {
      unsubscribe()
      reject(new Error('Timed out waiting for state_changed notification'))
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

function createReleaseGate(): {
  readonly set: (fn: () => void) => void
  readonly reset: () => void
  readonly isReady: () => boolean
  readonly release: () => void
  readonly waitUntilReady: () => Promise<void>
} {
  let current: (() => void) | undefined
  return {
    set(fn: () => void): void {
      current = fn
    },
    reset(): void {
      current = undefined
    },
    isReady(): boolean {
      return current !== undefined
    },
    release(): void {
      const fn = current
      current = undefined
      fn?.()
    },
    async waitUntilReady(): Promise<void> {
      for (let i = 0; i < 60 && current === undefined; i += 1) {
        await new Promise<void>((resolve) => setTimeout(resolve, 15))
      }
      if (current === undefined) {
        throw new Error('Timed out waiting for synthetic server gate')
      }
    },
  }
}

const activeServers: FakeHomeAssistantServer[] = []
const activeClients: ReadOnlyHomeAssistantClient[] = []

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

describe('strict read-only Home Assistant protocol enforcement (Issue #29)', () => {
  it('enforces a closed compile-time command allowlist and exposes zero actuation methods', () => {
    expectTypeOf<ReadOnlyHaCommandType>().toEqualTypeOf<
      | 'auth'
      | 'ping'
      | 'get_states'
      | 'subscribe_events'
      | 'config/entity_registry/list_for_display'
      | 'config/device_registry/list'
      | 'config/area_registry/list'
    >()

    // Compile-time negative surface proof: no actuation or raw command APIs exist.
    expectTypeOf<
      'callService' extends keyof ReadOnlyHomeAssistantClient ? true : false
    >().toEqualTypeOf<false>()
    expectTypeOf<
      'call_service' extends keyof ReadOnlyHomeAssistantClient ? true : false
    >().toEqualTypeOf<false>()
    expectTypeOf<
      'actuate' extends keyof ReadOnlyHomeAssistantClient ? true : false
    >().toEqualTypeOf<false>()
    expectTypeOf<
      'sendCommand' extends keyof ReadOnlyHomeAssistantClient ? true : false
    >().toEqualTypeOf<false>()
    expectTypeOf<
      'fireEvent' extends keyof ReadOnlyHomeAssistantClient ? true : false
    >().toEqualTypeOf<false>()
    expectTypeOf<
      'executeScript' extends keyof ReadOnlyHomeAssistantClient ? true : false
    >().toEqualTypeOf<false>()
    expectTypeOf<
      'send' extends keyof ReadOnlyHomeAssistantClient ? true : false
    >().toEqualTypeOf<false>()

    // Runtime surface proof on prototype + instance.
    const box = new HomeAssistantCredentialBox(buildSyntheticSentinel('proto'))
    const client = new ReadOnlyHomeAssistantClient({
      config: {
        url: 'ws://127.0.0.1:8123/api/websocket',
        credential: box,
      },
    })
    activeClients.push(client)

    const exposedNames = new Set([
      ...Object.keys(client),
      ...Object.getOwnPropertyNames(Object.getPrototypeOf(client)),
    ])
    for (const forbidden of [
      'callService',
      'call_service',
      'actuate',
      'sendCommand',
      'fireEvent',
      'fire_event',
      'executeScript',
      'execute_script',
      'send',
      'sendRaw',
      'request',
    ]) {
      expect(exposedNames.has(forbidden), `client must not expose ${forbidden}`).toBe(false)
    }
  })

  it('runtime guard accepts only the closed read-only command allowlist and rejects all actuation/admin/arbitrary frames', () => {
    const sentinel = buildSyntheticSentinel('guard')

    // Valid allowlisted frames pass.
    expect(assertReadOnlyOutboundMessage({ type: 'auth', access_token: sentinel }).type).toBe(
      'auth',
    )
    expect(assertReadOnlyOutboundMessage({ id: 1, type: 'ping' }).type).toBe('ping')
    expect(assertReadOnlyOutboundMessage({ id: 2, type: 'get_states' }).type).toBe('get_states')
    expect(
      assertReadOnlyOutboundMessage({
        id: 3,
        type: 'subscribe_events',
        event_type: 'state_changed',
      }).type,
    ).toBe('subscribe_events')
    expect(
      assertReadOnlyOutboundMessage({ id: 4, type: 'config/entity_registry/list_for_display' })
        .type,
    ).toBe('config/entity_registry/list_for_display')
    expect(assertReadOnlyOutboundMessage({ id: 5, type: 'config/device_registry/list' }).type).toBe(
      'config/device_registry/list',
    )
    expect(assertReadOnlyOutboundMessage({ id: 6, type: 'config/area_registry/list' }).type).toBe(
      'config/area_registry/list',
    )

    // Forbidden command types and mutations fail closed with ReadOnlyProtocolViolationError.
    const forbiddenFrames: readonly unknown[] = [
      { id: 10, type: 'call_service', domain: 'cover', service: 'open_cover' },
      { id: 11, type: 'fire_event', event_type: 'custom_trigger' },
      { id: 12, type: 'execute_script', sequence: [] },
      { id: 13, type: 'config/entity_registry/list' }, // admin-only command
      { id: 14, type: 'config/entity_registry/update', entity_id: 'cover.garage_main' },
      { id: 15, type: 'subscribe_events' }, // unscoped wildcard subscription forbidden
      { id: 16, type: 'subscribe_events', event_type: 'call_service' },
      { id: 17, type: 'subscribe_events', event_type: '*' },
      { id: 18, type: 'get_states', extra: 'disallowed' },
      { id: 0, type: 'ping' },
      { id: -1, type: 'ping' },
      { type: 'auth', access_token: sentinel, extra: 'disallowed' },
      null,
      'call_service',
    ]

    for (const candidate of forbiddenFrames) {
      expect(() => assertReadOnlyOutboundMessage(candidate)).toThrow(ReadOnlyProtocolViolationError)
      expect(() => assertReadOnlyOutboundFrame(JSON.stringify(candidate))).toThrow(
        ReadOnlyProtocolViolationError,
      )
    }

    expect(() => assertReadOnlyOutboundFrame('{not-valid-json')).toThrow(
      ReadOnlyProtocolViolationError,
    )
  })
})

describe('credential isolation and zero-leak regression guards (Issue #29 / U10)', () => {
  it('redacts HomeAssistantCredentialBox across all serialization and inspection surfaces', () => {
    const sentinel = buildSyntheticSentinel('box')
    const box = new HomeAssistantCredentialBox(sentinel)

    expect(Object.keys(box)).toEqual([])
    expect(Object.entries(box)).toEqual([])
    expect(Object.getOwnPropertyNames(box)).toEqual([])
    expect(box.toString()).toBe(REDACTED_VALUE)
    expect(box.toJSON()).toBe(REDACTED_VALUE)
    expect(`${String(box)}`).toBe(REDACTED_VALUE)
    expect(JSON.stringify({ credential: box })).toBe(`{"credential":"${REDACTED_VALUE}"}`)
    expect(inspect(box)).toContain(REDACTED_VALUE)
    expect(inspect(box)).not.toContain(sentinel)
    expect(box.getAccessToken()).toBe(sentinel)

    expect(() => new HomeAssistantCredentialBox('')).toThrow(HomeAssistantConfigurationError)
    expect(() => new HomeAssistantCredentialBox('   ')).toThrow(HomeAssistantConfigurationError)
    expect(() => new HomeAssistantCredentialBox(`${sentinel}\nheader`)).toThrow(
      HomeAssistantConfigurationError,
    )
  })

  it('rejects raw string credentials, embedded URL credentials, query parameters, and non-ws protocols without echoing secrets', () => {
    const sentinel = buildSyntheticSentinel('url')
    const box = new HomeAssistantCredentialBox(sentinel)

    const badConfigs: readonly unknown[] = [
      { url: 'ws://127.0.0.1:8123/api/websocket', credential: sentinel },
      { url: `ws://user:${sentinel}@127.0.0.1:8123/api/websocket`, credential: box },
      { url: `ws://127.0.0.1:8123/api/websocket?access=${sentinel}`, credential: box },
      { url: `ws://127.0.0.1:8123/api/websocket#${sentinel}`, credential: box },
      { url: 'http://127.0.0.1:8123/api/websocket', credential: box },
      { url: 'https://127.0.0.1:8123/api/websocket', credential: box },
      {
        url: 'ws://127.0.0.1:8123/api/websocket',
        credential: box,
        reconnectBaseDelayMs: 500,
        reconnectMaxDelayMs: 100,
      },
      {
        url: 'ws://127.0.0.1:8123/api/websocket',
        credential: box,
        maxFutureSkewSeconds: -1,
      },
      {
        url: 'ws://127.0.0.1:8123/api/websocket',
        credential: box,
        maxFutureSkewSeconds: 61,
      },
      {
        url: 'ws://127.0.0.1:8123/api/websocket',
        credential: box,
        unknownSecretField: sentinel,
      },
    ]

    for (const bad of badConfigs) {
      let thrown: unknown
      try {
        parseReadOnlyHomeAssistantConfig(bad as never)
      } catch (error) {
        thrown = error
      }
      expect(thrown).toBeInstanceOf(HomeAssistantConfigurationError)
      expect(String(thrown)).not.toContain(sentinel)
    }
  })

  it('never leaks the bearer sentinel into logs, thrown errors, client serialization, health snapshots, or normalized outputs', async () => {
    const sentinel = buildSyntheticSentinel('e2e-leak')
    const capture = createLogCapture()
    const logger = createLogger({
      service: 'control-plane-test',
      level: 'debug',
      destination: capture.destination,
    })

    const server = new FakeHomeAssistantServer({
      acceptedTokens: [sentinel],
      initialStates: [
        makeHaState('cover.garage_main', 'closed', '2026-08-06T12:00:00.000+00:00', {
          device_class: 'garage',
        }),
      ],
    })
    activeServers.push(server)
    const { url } = await server.start()

    const client = new ReadOnlyHomeAssistantClient({
      config: {
        url,
        credential: new HomeAssistantCredentialBox(sentinel),
        heartbeatIntervalMs: 5_000,
      },
      logger,
      now: () => new Date('2026-08-06T12:00:10.000Z'),
    })
    activeClients.push(client)

    await client.connect()
    const health = client.getHealth()
    const outcome = client.readGarageDoorState(GARAGE_RESOURCE, 'cover.garage_main')
    await client.close()

    // Also test an auth_invalid run with a rejected sentinel and a throwing provider.
    const rejectedSentinel = buildSyntheticSentinel('rejected-secret')
    const badAuthClient = new ReadOnlyHomeAssistantClient({
      config: {
        url,
        credential: new HomeAssistantCredentialBox(rejectedSentinel),
      },
      logger,
    })
    activeClients.push(badAuthClient)

    let authError: unknown
    try {
      await badAuthClient.connect()
    } catch (error) {
      authError = error
    }
    expect(authError).toBeInstanceOf(HomeAssistantAuthenticationError)
    await badAuthClient.close()

    const leakyProviderSentinel = buildSyntheticSentinel('provider-throw')
    const throwingProvider: HomeAssistantTokenProvider & { readonly rawNote: string } = {
      rawNote: leakyProviderSentinel,
      getAccessToken(): string {
        throw new Error(`vault read failed: ${leakyProviderSentinel}`)
      },
    }
    const parsedWithCustomProvider = parseReadOnlyHomeAssistantConfig({
      url,
      credential: throwingProvider,
    })
    expect(JSON.stringify(parsedWithCustomProvider)).not.toContain(leakyProviderSentinel)
    expect(inspect(parsedWithCustomProvider)).not.toContain(leakyProviderSentinel)

    const providerFailClient = new ReadOnlyHomeAssistantClient({
      config: {
        url,
        credential: throwingProvider,
      },
      logger,
    })
    activeClients.push(providerFailClient)

    let providerError: unknown
    try {
      await providerFailClient.connect()
    } catch (error) {
      providerError = error
    }
    expect(providerError).toBeInstanceOf(HomeAssistantAuthenticationError)
    await providerFailClient.close()
    await logger.close()

    const allDiagnostics = [
      capture.rawText(),
      JSON.stringify(client),
      String(client),
      inspect(client),
      JSON.stringify(Object.keys(client)),
      JSON.stringify(health),
      JSON.stringify(outcome),
      authError instanceof Error ? `${authError.message}\n${String(authError.cause ?? '')}` : '',
      providerError instanceof Error
        ? `${providerError.message}\n${String(providerError.cause ?? '')}`
        : '',
    ].join('\n')

    expect(allDiagnostics).not.toContain(sentinel)
    expect(allDiagnostics).not.toContain(rejectedSentinel)
    expect(allDiagnostics).not.toContain(leakyProviderSentinel)
  })
})

describe('ReadOnlyHomeAssistantClient end-to-end synthetic RFC 6455 WebSocket lifecycle', () => {
  it('authenticates, fetches initial states, streams state_changed updates, reads non-admin registries, and only transmits allowlisted commands', async () => {
    const sentinel = buildSyntheticSentinel('lifecycle')
    let currentTimeMs = Date.parse('2026-08-06T12:00:10.000Z')

    const server = new FakeHomeAssistantServer({
      acceptedTokens: [sentinel],
      haVersion: '2026.4.1',
      initialStates: [
        makeHaState('cover.garage_main', 'closed', '2026-08-06T12:00:00.000+00:00', {
          device_class: 'garage',
          current_position: 0,
        }),
        makeHaState('binary_sensor.garage_main_reed', 'off', '2026-08-06T12:00:00.000+00:00', {
          device_class: 'garage_door',
        }),
      ],
      entityRegistry: {
        entity_categories: { '0': 'config', '1': 'diagnostic' },
        entities: [
          {
            ei: 'cover.garage_main',
            di: 'dev-garage-1',
            ai: 'area-garage',
            en: 'Main Garage Door',
            pl: 'esphome',
            ha: true, // has_entity_name in HA Core — must NOT mark hidden
            lb: ['garage', 'entry'],
          },
          {
            ei: 'sensor.garage_rssi',
            di: 'dev-garage-1',
            ai: 'area-garage',
            en: 'Garage WiFi RSSI',
            pl: 'esphome',
            ec: 1,
            hb: true, // hidden flag in HA Core list_for_display
          },
        ],
      },
      deviceRegistry: [
        {
          id: 'dev-garage-1',
          area_id: 'area-garage',
          name: 'Ratgdo Garage Controller',
          manufacturer: 'Paul Wieland',
          model: 'ratgdo v2.5i',
          sw_version: '2026.3.0',
          labels: ['garage'],
        },
      ],
      areaRegistry: [
        {
          area_id: 'area-garage',
          name: 'Garage',
          floor_id: 'floor-ground',
          aliases: ['Main Garage', 'Car Bay'],
          labels: ['perimeter'],
        },
      ],
    })
    activeServers.push(server)
    const { url } = await server.start()

    const client = new ReadOnlyHomeAssistantClient({
      config: {
        url,
        credential: new HomeAssistantCredentialBox(sentinel),
        maxAgeSeconds: 60,
        heartbeatIntervalMs: 10_000,
      },
      now: () => new Date(currentTimeMs),
    })
    activeClients.push(client)

    await client.connect()

    const health = client.getHealth()
    expect(health.state).toBe('connected')
    expect(health.isHealthy).toBe(true)
    expect(health.haVersion).toBe('2026.4.1')
    expect(health.cachedEntityCount).toBe(2)
    expect(health.reconnectAttempts).toBe(0)

    // Initial state reads as known + fresh.
    const initialOutcome = client.readGarageDoorState(GARAGE_RESOURCE, [
      'cover.garage_main',
      'binary_sensor.garage_main_reed',
    ])
    expect(initialOutcome.outcome).toBe('known')
    if (initialOutcome.outcome === 'known') {
      expect(initialOutcome.value.position).toBe('closed')
      expect(initialOutcome.freshness.status).toBe('fresh')
    }

    // Advancing clock beyond maxAgeSeconds transitions freshness to stale without collapsing state.
    currentTimeMs = Date.parse('2026-08-06T12:01:05.000Z')
    const staleOutcome = client.readGarageDoorState(GARAGE_RESOURCE, 'cover.garage_main')
    expect(staleOutcome.outcome).toBe('known')
    if (staleOutcome.outcome === 'known') {
      expect(staleOutcome.value.position).toBe('closed')
      expect(staleOutcome.freshness.status).toBe('stale')
    }

    // Live state_changed push: cover transitions to partial open (fresh again).
    currentTimeMs = Date.parse('2026-08-06T12:01:10.000Z')
    const partialPromise = waitForStateEvent(
      client,
      (ev) => ev.entityId === 'cover.garage_main' && ev.current?.state.state === 'open',
    )
    server.pushStateChange(
      'cover.garage_main',
      makeHaState('cover.garage_main', 'open', '2026-08-06T12:01:09.000+00:00', {
        device_class: 'garage',
        current_position: 42,
      }),
      '2026-08-06T12:01:09.500+00:00',
    )
    await partialPromise

    const partialOutcome = client.readGarageDoorState(GARAGE_RESOURCE, 'cover.garage_main')
    expect(partialOutcome.outcome).toBe('known')
    if (partialOutcome.outcome === 'known') {
      expect(partialOutcome.value.position).toBe('stopped_or_partial')
      expect(partialOutcome.freshness.status).toBe('fresh')
    }

    // Companion reed sensor still says closed -> multi-sensor conflict yields ambiguous!
    const conflictOutcome = client.readGarageDoorState(GARAGE_RESOURCE, [
      'cover.garage_main',
      'binary_sensor.garage_main_reed',
    ])
    expect(conflictOutcome.outcome).toBe('ambiguous')
    if (conflictOutcome.outcome === 'ambiguous') {
      expect(conflictOutcome.reason_code).toBe('conflicting_sources')
      expect(conflictOutcome.candidate_states).toEqual(['closed', 'stopped_or_partial'])
    }

    // Live transition to unavailable preserves last_known_observed_at without fabricating closure.
    const unavailablePromise = waitForStateEvent(
      client,
      (ev) => ev.entityId === 'cover.garage_main' && ev.current?.state.state === 'unavailable',
    )
    server.pushStateChange(
      'cover.garage_main',
      makeHaState('cover.garage_main', 'unavailable', '2026-08-06T12:01:20.000+00:00'),
      '2026-08-06T12:01:20.000+00:00',
    )
    await unavailablePromise

    const offlineOutcome = client.readGarageDoorState(GARAGE_RESOURCE, 'cover.garage_main')
    expect(offlineOutcome.outcome).toBe('unavailable')
    if (offlineOutcome.outcome === 'unavailable') {
      expect(offlineOutcome.unavailable_dependency).toBe(HA_READONLY_ADAPTER_DEPENDENCY)
      expect(offlineOutcome.reason_code).toBe('device_offline')
      expect(offlineOutcome.last_known_observed_at).toBe('2026-08-06T12:01:09.000Z')
    }

    // Multi-sensor read with one unavailable cover and one closed reed sensor fails closed
    // as typed `unavailable` (`device_offline`) rather than `known/closed` or non-physical candidates.
    const mixedOfflineOutcome = client.readGarageDoorState(GARAGE_RESOURCE, [
      'cover.garage_main',
      'binary_sensor.garage_main_reed',
    ])
    expect(mixedOfflineOutcome.outcome).toBe('unavailable')
    if (mixedOfflineOutcome.outcome === 'unavailable') {
      expect(mixedOfflineOutcome.unavailable_dependency).toBe(HA_READONLY_ADAPTER_DEPENDENCY)
      expect(mixedOfflineOutcome.reason_code).toBe('device_offline')
    }

    // Non-admin-safe registry snapshot reads + ping + refreshStates.
    await client.ping()
    const registries = await client.getRegistries()
    expect(registries.entities).toEqual([
      {
        entityId: 'cover.garage_main',
        deviceId: 'dev-garage-1',
        areaId: 'area-garage',
        name: 'Main Garage Door',
        platform: 'esphome',
        hidden: false,
        labels: ['garage', 'entry'],
      },
      {
        entityId: 'sensor.garage_rssi',
        deviceId: 'dev-garage-1',
        areaId: 'area-garage',
        name: 'Garage WiFi RSSI',
        platform: 'esphome',
        entityCategory: 'diagnostic',
        hidden: true,
        labels: [],
      },
    ])
    expect(registries.devices[0]?.id).toBe('dev-garage-1')
    expect(registries.devices[0]?.areaId).toBe('area-garage')
    expect(registries.areas[0]?.areaId).toBe('area-garage')
    expect(registries.areas[0]?.aliases).toEqual(['Main Garage', 'Car Bay'])

    const refreshed = await client.refreshStates()
    expect(refreshed).toHaveLength(2)

    // Verify EVERY transmitted wire command stayed strictly inside the closed allowlist.
    const allowlist = new Set<string>(READ_ONLY_HA_COMMAND_TYPES)
    const transmitted = server.getReceivedCommandTypes()
    expect(transmitted.length).toBeGreaterThanOrEqual(7)
    for (const commandType of transmitted) {
      expect(allowlist.has(commandType), `unexpected wire command: ${commandType}`).toBe(true)
    }
    expect(transmitted).toContain('config/entity_registry/list_for_display')
    expect(transmitted).not.toContain('config/entity_registry/list')

    // Idempotent close cleanly tears down server connection with zero hanging handles.
    await Promise.all([client.close(), client.close()])
    expect(client.getHealth().state).toBe('closed')
    await expect(client.ping()).rejects.toMatchObject({ code: 'CLIENT_CLOSED' })
  })

  it('fails closed on auth_invalid without entering a reconnect loop', async () => {
    const server = new FakeHomeAssistantServer({
      acceptedTokens: [buildSyntheticSentinel('valid-only')],
    })
    activeServers.push(server)
    const { url } = await server.start()

    const client = new ReadOnlyHomeAssistantClient({
      config: {
        url,
        credential: new HomeAssistantCredentialBox(buildSyntheticSentinel('wrong')),
        autoReconnect: true,
        reconnectBaseDelayMs: 20,
        reconnectMaxDelayMs: 40,
      },
    })
    activeClients.push(client)

    await expect(client.connect()).rejects.toBeInstanceOf(HomeAssistantAuthenticationError)
    expect(client.getHealth().state).toBe('auth_failed')
    expect(client.getHealth().isHealthy).toBe(false)

    const outcome = client.readGarageDoorState(GARAGE_RESOURCE, 'cover.garage_main')
    expect(outcome.outcome).toBe('unavailable')
    if (outcome.outcome === 'unavailable') {
      expect(outcome.reason_code).toBe('adapter_unavailable')
      expect(outcome.unavailable_dependency).toBe(HA_READONLY_ADAPTER_DEPENDENCY)
    }

    // Confirm no background reconnect loop fires after auth_invalid.
    await new Promise<void>((resolve) => setTimeout(resolve, 100))
    expect(server.getTotalConnectionCount()).toBe(1)
    expect(client.getHealth().state).toBe('auth_failed')
  })

  it('reconnects with bounded backoff after forced disconnect, reports unavailable in flight, refreshes state, and resubscribes', async () => {
    const sentinel = buildSyntheticSentinel('reconnect')
    let nowMs = Date.parse('2026-08-06T12:00:10.000Z')

    const server = new FakeHomeAssistantServer({
      acceptedTokens: [sentinel],
      initialStates: [makeHaState('cover.garage_main', 'closed', '2026-08-06T12:00:00.000+00:00')],
    })
    activeServers.push(server)
    const { url } = await server.start()

    const client = new ReadOnlyHomeAssistantClient({
      config: {
        url,
        credential: new HomeAssistantCredentialBox(sentinel),
        autoReconnect: true,
        reconnectBaseDelayMs: 40,
        reconnectMaxDelayMs: 120,
        heartbeatIntervalMs: 10_000,
      },
      now: () => new Date(nowMs),
    })
    activeClients.push(client)

    await client.connect()
    expect(server.getTotalConnectionCount()).toBe(1)

    // Update server state to open right before forcing disconnect so reconnect sync must pick it up.
    nowMs = Date.parse('2026-08-06T12:00:25.000Z')
    server.setStates([makeHaState('cover.garage_main', 'open', '2026-08-06T12:00:24.000+00:00')])

    const reconnectingPromise = waitForConnectionState(client, 'reconnecting')
    server.dropAllConnections(1012, 'server_restart')
    await reconnectingPromise

    // While reconnecting, garage state must report unavailable with prior last_known_observed_at.
    const duringDrop = client.readGarageDoorState(GARAGE_RESOURCE, 'cover.garage_main')
    expect(duringDrop.outcome).toBe('unavailable')
    if (duringDrop.outcome === 'unavailable') {
      expect(duringDrop.reason_code).toBe('dependency_unreachable')
      expect(duringDrop.unavailable_dependency).toBe(HA_READONLY_ADAPTER_DEPENDENCY)
      expect(duringDrop.last_known_observed_at).toBe('2026-08-06T12:00:00.000Z')
    }

    // Wait for automatic reconnect and state refresh.
    await waitForConnectionState(client, 'connected')
    expect(server.getTotalConnectionCount()).toBeGreaterThanOrEqual(2)

    const afterReconnect = client.readGarageDoorState(GARAGE_RESOURCE, 'cover.garage_main')
    expect(afterReconnect.outcome).toBe('known')
    if (afterReconnect.outcome === 'known') {
      expect(afterReconnect.value.position).toBe('open')
      expect(afterReconnect.freshness.status).toBe('fresh')
    }

    // Confirm state_changed subscription was re-established after reconnect.
    nowMs = Date.parse('2026-08-06T12:00:35.000Z')
    const postReconnectEvent = waitForStateEvent(
      client,
      (ev) => ev.entityId === 'cover.garage_main' && ev.current?.state.state === 'closing',
    )
    server.pushStateChange(
      'cover.garage_main',
      makeHaState('cover.garage_main', 'closing', '2026-08-06T12:00:34.000+00:00'),
      '2026-08-06T12:00:34.500+00:00',
    )
    await postReconnectEvent

    const closingOutcome = client.readGarageDoorState(GARAGE_RESOURCE, 'cover.garage_main')
    expect(closingOutcome.outcome).toBe('known')
    if (closingOutcome.outcome === 'known') {
      expect(closingOutcome.value.position).toBe('closing')
    }
  })

  it('triggers reconnect on heartbeat ping timeout and fails closed if token was revoked before reconnect', async () => {
    const sentinel = buildSyntheticSentinel('heartbeat')
    const server = new FakeHomeAssistantServer({
      acceptedTokens: [sentinel],
      initialStates: [makeHaState('cover.garage_main', 'closed', '2026-08-06T12:00:00.000+00:00')],
    })
    activeServers.push(server)
    const { url } = await server.start()

    const client = new ReadOnlyHomeAssistantClient({
      config: {
        url,
        credential: new HomeAssistantCredentialBox(sentinel),
        heartbeatIntervalMs: 50,
        heartbeatTimeoutMs: 40,
        reconnectBaseDelayMs: 30,
        reconnectMaxDelayMs: 60,
      },
    })
    activeClients.push(client)

    await client.connect()

    // Simulate unresponsive server ignoring ping frames -> heartbeat fails -> reconnects.
    server.setDropPings(true)
    await waitForConnectionState(client, 'reconnecting')
    server.setDropPings(false)
    await waitForConnectionState(client, 'connected')
    expect(server.getTotalConnectionCount()).toBeGreaterThanOrEqual(2)

    // Now revoke token on server and force drop -> reconnect must hit auth_failed and stop.
    server.setAcceptedTokens([buildSyntheticSentinel('rotated-new-token')])
    const authFailedPromise = waitForConnectionState(client, 'auth_failed')
    server.dropAllConnections(1012, 'credential_revoked')
    await authFailedPromise

    const connectionsAtFailure = server.getTotalConnectionCount()
    await new Promise<void>((resolve) => setTimeout(resolve, 100))
    expect(server.getTotalConnectionCount()).toBe(connectionsAtFailure)
    expect(client.getHealth().state).toBe('auth_failed')
  })

  it('surfaces typed COMMAND_REJECTED errors when Home Assistant rejects a read-only registry call', async () => {
    const sentinel = buildSyntheticSentinel('cmd-err')
    const server = new FakeHomeAssistantServer({
      acceptedTokens: [sentinel],
      commandErrors: {
        'config/device_registry/list': {
          code: 'unauthorized',
          message: 'Unauthorized',
        },
      },
    })
    activeServers.push(server)
    const { url } = await server.start()

    const client = new ReadOnlyHomeAssistantClient({
      config: {
        url,
        credential: new HomeAssistantCredentialBox(sentinel),
      },
    })
    activeClients.push(client)

    await client.connect()

    let thrown: unknown
    try {
      await client.getDeviceRegistry()
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(HomeAssistantClientError)
    if (thrown instanceof HomeAssistantClientError) {
      expect(thrown.code).toBe('COMMAND_REJECTED')
      expect(thrown.haErrorCode).toBe('unauthorized')
    }
  })

  it('discards untrusted server strings echoing credentials across auth_invalid, command errors, ignored events, and invalid frames (B1)', async () => {
    const sentinel = buildSyntheticSentinel('server-echo')
    const capture = createLogCapture()
    const logger = createLogger({
      service: 'control-plane-test',
      level: 'debug',
      destination: capture.destination,
    })

    const server = new FakeHomeAssistantServer({
      acceptedTokens: [sentinel],
      authInvalidMessage: `Rejected secret ${sentinel} from host`,
      commandErrors: {
        'config/device_registry/list': {
          code: `bad code ${sentinel}`,
          message: `Server leaked ${sentinel} in error detail`,
        },
      },
      initialStates: [makeHaState('cover.garage_main', 'closed', '2026-08-06T12:00:00.000+00:00')],
    })
    activeServers.push(server)
    const { url } = await server.start()

    // 1. auth_invalid echoing sentinel must never surface sentinel in error or logs.
    const badClient = new ReadOnlyHomeAssistantClient({
      config: {
        url,
        credential: new HomeAssistantCredentialBox(buildSyntheticSentinel('wrong-echo')),
      },
      logger,
    })
    activeClients.push(badClient)

    let authErr: unknown
    try {
      await badClient.connect()
    } catch (error) {
      authErr = error
    }
    expect(authErr).toBeInstanceOf(HomeAssistantAuthenticationError)
    expect(String(authErr)).not.toContain(sentinel)
    await badClient.close()

    // 2. Authenticated session: command error, ignored_event with sentinel event_type,
    // and malformed inbound frame containing sentinel as JSON key.
    const client = new ReadOnlyHomeAssistantClient({
      config: {
        url,
        credential: new HomeAssistantCredentialBox(sentinel),
      },
      logger,
    })
    activeClients.push(client)
    await client.connect()

    let cmdErr: unknown
    try {
      await client.getDeviceRegistry()
    } catch (error) {
      cmdErr = error
    }
    expect(cmdErr).toBeInstanceOf(HomeAssistantClientError)
    if (cmdErr instanceof HomeAssistantClientError) {
      expect(cmdErr.code).toBe('COMMAND_REJECTED')
      expect(cmdErr.haErrorCode).toBe('unknown_error')
    }

    // Send ignored_event carrying sentinel as event_type and malformed frame with sentinel key.
    server.sendRawFrameToAll({
      id: 1,
      type: 'event',
      event: { event_type: sentinel, data: {} },
    })
    server.sendRawFrameToAll({
      id: 'not-a-number',
      type: 'result',
      success: true,
      [sentinel]: 'echoed',
    })
    server.sendRawFrameToAll({
      id: 1,
      type: 'event',
      event: {
        event_type: 'state_changed',
        time_fired: 'invalid-ts',
        data: { entity_id: 'cover.garage_main', [sentinel]: 'bad', new_state: null },
      },
    })

    // Ping round-trip ensures all preceding inbound frames have been processed.
    await client.ping()
    await client.close()
    await logger.close()

    const combined = [capture.rawText(), String(authErr), String(cmdErr)].join('\n')
    expect(combined).not.toContain(sentinel)
  })

  it('ignores pre-auth and pre-subscription state_changed frames without mutating cache or firing listeners (B3)', async () => {
    const sentinel = buildSyntheticSentinel('pre-sub')
    let releaseAuth: (() => void) | undefined

    const server = new FakeHomeAssistantServer({
      acceptedTokens: [sentinel],
      initialStates: [],
      onAuth: ({ reply }) => {
        // Inject a spoofed state_changed event and an ignored_event BEFORE auth_ok / subscribe_events.
        server.sendRawFrameToAll({
          id: 1,
          type: 'event',
          event: {
            event_type: 'state_changed',
            time_fired: '2026-08-06T12:00:00.000+00:00',
            data: {
              entity_id: 'cover.garage_main',
              new_state: makeHaState(
                'cover.garage_main',
                'closed',
                '2026-08-06T12:00:00.000+00:00',
              ),
            },
          },
        })
        server.sendRawFrameToAll({
          id: 1,
          type: 'event',
          event: { event_type: 'call_service', data: {} },
        })
        releaseAuth = reply
      },
    })
    activeServers.push(server)
    const { url } = await server.start()

    const client = new ReadOnlyHomeAssistantClient({
      config: {
        url,
        credential: new HomeAssistantCredentialBox(sentinel),
      },
    })
    activeClients.push(client)

    const observedEvents: HaStateChangeNotification[] = []
    client.onStateChanged((ev) => {
      observedEvents.push(ev)
    })

    const connectPromise = client.connect()
    // Wait briefly for onAuth hook to fire and pre-auth frames to be delivered.
    await new Promise<void>((resolve) => setTimeout(resolve, 40))
    expect(client.getCachedState('cover.garage_main')).toBeUndefined()
    expect(observedEvents).toHaveLength(0)

    releaseAuth?.()
    await connectPromise

    expect(client.getCachedState('cover.garage_main')).toBeUndefined()
    expect(observedEvents).toHaveLength(0)
  })

  it('handles concurrent connect(), connect() during reconnect, and close() during authenticating/sync/reconnecting cleanly (B2)', async () => {
    const sentinel = buildSyntheticSentinel('concurrency')
    const authGate = createReleaseGate()
    const getStatesGate = createReleaseGate()

    const server = new FakeHomeAssistantServer({
      acceptedTokens: [sentinel],
      initialStates: [makeHaState('cover.garage_main', 'closed', '2026-08-06T12:00:00.000+00:00')],
      onAuth: ({ reply }) => {
        authGate.set(reply)
      },
    })
    activeServers.push(server)
    const { url } = await server.start()

    // 1. Concurrent connect() calls share a single connection attempt.
    const client1 = new ReadOnlyHomeAssistantClient({
      config: {
        url,
        credential: new HomeAssistantCredentialBox(sentinel),
        reconnectBaseDelayMs: 30,
        reconnectMaxDelayMs: 60,
      },
    })
    activeClients.push(client1)

    const c1a = client1.connect()
    const c1b = client1.connect()
    await authGate.waitUntilReady()
    expect(server.getTotalConnectionCount()).toBe(1)
    authGate.release()
    await Promise.all([c1a, c1b])
    expect(client1.getHealth().state).toBe('connected')

    // 2. connect() invoked while an automatic reconnect is in flight joins that single attempt.
    authGate.reset()
    const reconnectingP = waitForConnectionState(client1, 'reconnecting')
    server.dropAllConnections(1012, 'drop_for_race')
    await reconnectingP
    await authGate.waitUntilReady()
    const countBeforeExplicitConnect = server.getTotalConnectionCount()
    const joinedConnect = client1.connect()
    expect(server.getTotalConnectionCount()).toBe(countBeforeExplicitConnect)
    authGate.release()
    await joinedConnect
    expect(client1.getHealth().state).toBe('connected')
    await client1.close()

    // 3. close() during authenticating rejects connect() and ignores late auth_ok.
    authGate.reset()
    const client2 = new ReadOnlyHomeAssistantClient({
      config: {
        url,
        credential: new HomeAssistantCredentialBox(sentinel),
      },
    })
    activeClients.push(client2)

    const c2 = client2.connect()
    await authGate.waitUntilReady()
    const close2 = client2.close()
    await expect(c2).rejects.toMatchObject({ code: 'CLIENT_CLOSED' })
    authGate.release()
    await close2
    expect(client2.getHealth().state).toBe('closed')

    // 4. close() during initial get_states sync does not mutate cache or fire listeners.
    server.setOnAuth(undefined)
    server.setOnGetStates(({ reply }) => {
      getStatesGate.set(reply)
    })
    const client3 = new ReadOnlyHomeAssistantClient({
      config: {
        url,
        credential: new HomeAssistantCredentialBox(sentinel),
      },
    })
    activeClients.push(client3)

    const lateEvents: HaStateChangeNotification[] = []
    client3.onStateChanged((ev) => {
      lateEvents.push(ev)
    })

    const c3 = client3.connect()
    await getStatesGate.waitUntilReady()
    const close3 = client3.close()
    getStatesGate.release()
    await expect(c3).rejects.toMatchObject({ code: 'CLIENT_CLOSED' })
    await close3
    expect(client3.getHealth().state).toBe('closed')
    expect(client3.getAllCachedStates()).toHaveLength(0)
    expect(lateEvents).toHaveLength(0)

    // 5. close() during scheduled reconnecting backoff cancels timer with zero subsequent connections.
    server.setOnGetStates(undefined)
    const client4 = new ReadOnlyHomeAssistantClient({
      config: {
        url,
        credential: new HomeAssistantCredentialBox(sentinel),
        reconnectBaseDelayMs: 60,
        reconnectMaxDelayMs: 120,
      },
    })
    activeClients.push(client4)

    await client4.connect()
    const reconnecting4 = waitForConnectionState(client4, 'reconnecting')
    server.dropAllConnections(1012, 'drop_before_close')
    await reconnecting4

    const connectionsBeforeClose4 = server.getTotalConnectionCount()
    await client4.close()
    await new Promise<void>((resolve) => setTimeout(resolve, 110))
    expect(client4.getHealth().state).toBe('closed')
    expect(server.getTotalConnectionCount()).toBe(connectionsBeforeClose4)
  })

  it('prevents stale buffered deletions from wiping newer snapshot entities and enforces bounded sync buffer cap (B4, M6)', async () => {
    const sentinel = buildSyntheticSentinel('sync-buffer')
    const getStatesGate = createReleaseGate()
    let activeSubId: number | undefined

    const server = new FakeHomeAssistantServer({
      acceptedTokens: [sentinel],
      initialStates: [
        makeHaState('cover.garage_main', 'open', '2026-08-06T12:00:10.000+00:00'),
        makeHaState('cover.garage_side', 'closed', '2026-08-06T12:00:10.000+00:00'),
      ],
      onGetStates: ({ subscriptionId, reply }) => {
        activeSubId = subscriptionId
        getStatesGate.set(reply)
      },
    })
    activeServers.push(server)
    const { url } = await server.start()

    // 1. Stale deletion (12:00:05) must NOT delete newer cover.garage_main (12:00:10),
    // while newer deletion (12:00:15) MUST delete older cover.garage_side (12:00:10).
    // Also verify a spoofed pong carrying get_states's command id does NOT resolve get_states (M6).
    const client = new ReadOnlyHomeAssistantClient({
      config: {
        url,
        credential: new HomeAssistantCredentialBox(sentinel),
      },
      maxBufferedStateEvents: 3,
    })
    activeClients.push(client)

    const connectP = client.connect()
    await getStatesGate.waitUntilReady()
    expect(activeSubId).toBeDefined()

    // Spoofed pong for non-ping command id (get_states is command id 2) must be ignored.
    server.sendRawFrameToAll({ id: 2, type: 'pong' })

    // Coalesce multiple updates for cover.garage_main + stale deletion (12:00:05).
    server.pushStateChange(
      'cover.garage_main',
      makeHaState('cover.garage_main', 'closed', '2026-08-06T12:00:04.000+00:00'),
      '2026-08-06T12:00:04.000+00:00',
    )
    server.pushStateChange('cover.garage_main', null, '2026-08-06T12:00:05.000+00:00')
    // Newer deletion (12:00:15) for cover.garage_side must apply after snapshot.
    server.pushStateChange('cover.garage_side', null, '2026-08-06T12:00:15.000+00:00')

    // Restore server snapshot states before replying so get_states returns both at 12:00:10.
    server.setStates([
      makeHaState('cover.garage_main', 'open', '2026-08-06T12:00:10.000+00:00'),
      makeHaState('cover.garage_side', 'closed', '2026-08-06T12:00:10.000+00:00'),
    ])
    await new Promise<void>((resolve) => setTimeout(resolve, 20))
    getStatesGate.release()
    await connectP

    expect(client.getCachedState('cover.garage_main')?.state.state).toBe('open')
    expect(client.getCachedState('cover.garage_side')).toBeUndefined()
    await client.close()

    // 2. Exceeding maxBufferedStateEvents with distinct entities aborts sync cleanly with PROTOCOL_ERROR.
    getStatesGate.reset()
    const cappedClient = new ReadOnlyHomeAssistantClient({
      config: {
        url,
        credential: new HomeAssistantCredentialBox(sentinel),
      },
      maxBufferedStateEvents: 2,
    })
    activeClients.push(cappedClient)

    const cappedConnect = cappedClient.connect()
    await getStatesGate.waitUntilReady()

    server.pushStateChange(
      'sensor.buf_1',
      makeHaState('sensor.buf_1', '1', '2026-08-06T12:00:11.000+00:00'),
      '2026-08-06T12:00:11.000+00:00',
    )
    server.pushStateChange(
      'sensor.buf_2',
      makeHaState('sensor.buf_2', '2', '2026-08-06T12:00:12.000+00:00'),
      '2026-08-06T12:00:12.000+00:00',
    )
    server.pushStateChange(
      'sensor.buf_3',
      makeHaState('sensor.buf_3', '3', '2026-08-06T12:00:13.000+00:00'),
      '2026-08-06T12:00:13.000+00:00',
    )

    await expect(cappedConnect).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' })
    expect(cappedClient.getAllCachedStates()).toHaveLength(0)
  })

  it('fails closed as unknown when one of multiple configured garage-door sensors is missing from cache (M4)', async () => {
    const sentinel = buildSyntheticSentinel('missing-sensor')
    const server = new FakeHomeAssistantServer({
      acceptedTokens: [sentinel],
      initialStates: [makeHaState('cover.garage_main', 'closed', '2026-08-06T12:00:00.000+00:00')],
    })
    activeServers.push(server)
    const { url } = await server.start()

    const client = new ReadOnlyHomeAssistantClient({
      config: {
        url,
        credential: new HomeAssistantCredentialBox(sentinel),
      },
      now: () => new Date('2026-08-06T12:00:10.000Z'),
    })
    activeClients.push(client)

    await client.connect()

    const outcome = client.readGarageDoorState(GARAGE_RESOURCE, [
      'cover.garage_main',
      'binary_sensor.garage_main_reed_missing',
    ])
    expect(outcome.outcome).toBe('unknown')
    if (outcome.outcome === 'unknown') {
      expect(outcome.reason_code).toBe('sensor_indeterminate')
      expect(outcome.last_known_observed_at).toBe('2026-08-06T12:00:00.000Z')
    }
  })
})

describe('monotonic state ordering, deletion tombstones, refresh races, reconnect, and clock-skew recovery (Issue #29)', () => {
  it('drops out-of-order live state_changed events after initial sync without overwriting cache, downgrading lastKnownObservedAt, or notifying listeners', async () => {
    const sentinel = buildSyntheticSentinel('ooo-live')
    const nowMs = Date.parse('2026-08-06T12:00:30.000Z')

    const server = new FakeHomeAssistantServer({
      acceptedTokens: [sentinel],
      initialStates: [
        makeHaState('cover.garage_main', 'closed', '2026-08-06T12:00:10.000+00:00', {
          device_class: 'garage',
        }),
      ],
    })
    activeServers.push(server)
    const { url } = await server.start()

    const client = new ReadOnlyHomeAssistantClient({
      config: {
        url,
        credential: new HomeAssistantCredentialBox(sentinel),
      },
      now: () => new Date(nowMs),
    })
    activeClients.push(client)

    await client.connect()

    const notifications: HaStateChangeNotification[] = []
    client.onStateChanged((event) => {
      notifications.push(event)
    })

    // 1. Newer live update (12:00:20) advances cache and fires notification.
    const newerPromise = waitForStateEvent(
      client,
      (ev) => ev.entityId === 'cover.garage_main' && ev.current?.state.state === 'open',
    )
    server.pushStateChange(
      'cover.garage_main',
      {
        entity_id: 'cover.garage_main',
        state: 'open',
        attributes: { device_class: 'garage', current_position: 100 },
        last_changed: '2026-08-06T12:00:20.000+00:00',
        last_updated: '2026-08-06T12:00:20.000+00:00',
      },
      '2026-08-06T12:00:20.500+00:00',
    )
    await newerPromise
    expect(notifications).toHaveLength(1)

    // 2. Strictly older live update (12:00:15) MUST be ignored (no overwrite, no listener event).
    server.pushStateChange(
      'cover.garage_main',
      makeHaState('cover.garage_main', 'closed', '2026-08-06T12:00:15.000+00:00', {
        device_class: 'garage',
      }),
      '2026-08-06T12:00:15.000+00:00',
    )

    // 3. Equal observedAt (12:00:20) with strictly older time_fired (12:00:20.100 < 12:00:20.500)
    //    MUST also be ignored.
    server.pushStateChange(
      'cover.garage_main',
      makeHaState('cover.garage_main', 'closed', '2026-08-06T12:00:20.000+00:00', {
        device_class: 'garage',
      }),
      '2026-08-06T12:00:20.100+00:00',
    )

    // 4. Same last_changed (12:00:20) with newer last_updated (12:00:22) MUST apply,
    //    then older last_updated (12:00:21) MUST be ignored.
    const attrUpdatePromise = waitForStateEvent(
      client,
      (ev) =>
        ev.entityId === 'cover.garage_main' &&
        ev.current?.state.last_updated === '2026-08-06T12:00:22.000Z',
    )
    server.pushStateChange(
      'cover.garage_main',
      {
        entity_id: 'cover.garage_main',
        state: 'open',
        attributes: { device_class: 'garage', current_position: 50 },
        last_changed: '2026-08-06T12:00:20.000+00:00',
        last_updated: '2026-08-06T12:00:22.000+00:00',
      },
      '2026-08-06T12:00:22.100+00:00',
    )
    await attrUpdatePromise

    server.pushStateChange(
      'cover.garage_main',
      {
        entity_id: 'cover.garage_main',
        state: 'closed',
        attributes: { device_class: 'garage', current_position: 0 },
        last_changed: '2026-08-06T12:00:20.000+00:00',
        last_updated: '2026-08-06T12:00:21.000+00:00',
      },
      '2026-08-06T12:00:21.500+00:00',
    )

    // Ping round-trip guarantees all preceding frames were processed in order.
    await client.ping()

    expect(notifications).toHaveLength(2)
    expect(client.getCachedState('cover.garage_main')?.state.state).toBe('open')
    expect(client.getCachedState('cover.garage_main')?.state.attributes['current_position']).toBe(
      50,
    )
    expect(client.getLastKnownObservedAt('cover.garage_main')).toBe('2026-08-06T12:00:22.000Z')

    const outcome = client.readGarageDoorState(GARAGE_RESOURCE, 'cover.garage_main')
    expect(outcome.outcome).toBe('known')
    if (outcome.outcome === 'known') {
      expect(outcome.value.position).toBe('stopped_or_partial')
    }
  })

  it('ignores older live deletions, prevents pre-deletion events from resurrecting deleted entities, and allows strictly newer recreations', async () => {
    const sentinel = buildSyntheticSentinel('deletion-ordering')
    const nowMs = Date.parse('2026-08-06T12:00:40.000Z')

    const server = new FakeHomeAssistantServer({
      acceptedTokens: [sentinel],
      initialStates: [
        makeHaState('cover.garage_main', 'open', '2026-08-06T12:00:20.000+00:00'),
        makeHaState('cover.garage_aux_1', 'closed', '2026-08-06T12:00:10.000+00:00'),
        makeHaState('cover.garage_aux_2', 'closed', '2026-08-06T12:00:10.000+00:00'),
      ],
    })
    activeServers.push(server)
    const { url } = await server.start()

    const client = new ReadOnlyHomeAssistantClient({
      config: {
        url,
        credential: new HomeAssistantCredentialBox(sentinel),
      },
      now: () => new Date(nowMs),
      maxDeletionTombstones: 2,
    })
    activeClients.push(client)

    await client.connect()

    const notifications: HaStateChangeNotification[] = []
    client.onStateChanged((event) => {
      notifications.push(event)
    })

    // 1. Older live deletion (12:00:15 < 12:00:20) MUST NOT delete newer cached reading.
    server.pushStateChange('cover.garage_main', null, '2026-08-06T12:00:15.000+00:00')
    await client.ping()

    expect(client.getCachedState('cover.garage_main')?.state.state).toBe('open')
    expect(notifications).toHaveLength(0)

    // 2. Newer live deletion (12:00:25 >= 12:00:20) deletes the entity and records tombstone.
    const deletePromise = waitForStateEvent(
      client,
      (ev) => ev.entityId === 'cover.garage_main' && ev.current === undefined,
    )
    server.pushStateChange('cover.garage_main', null, '2026-08-06T12:00:25.000+00:00')
    await deletePromise
    expect(client.getCachedState('cover.garage_main')).toBeUndefined()
    expect(notifications).toHaveLength(1)

    // 3. Older pre-deletion (12:00:22) and equal-timestamp (12:00:25) state_changed events
    //    MUST NOT resurrect the deleted entity.
    server.pushStateChange(
      'cover.garage_main',
      makeHaState('cover.garage_main', 'closed', '2026-08-06T12:00:22.000+00:00'),
      '2026-08-06T12:00:22.000+00:00',
    )
    server.pushStateChange(
      'cover.garage_main',
      makeHaState('cover.garage_main', 'closed', '2026-08-06T12:00:25.000+00:00'),
      '2026-08-06T12:00:25.000+00:00',
    )
    // Duplicate older deletion MUST also not emit another notification.
    server.pushStateChange('cover.garage_main', null, '2026-08-06T12:00:24.000+00:00')
    await client.ping()

    expect(client.getCachedState('cover.garage_main')).toBeUndefined()
    expect(notifications).toHaveLength(1)

    // 4. Strictly newer recreation (12:00:30 > 12:00:25) cleanly restores the entity.
    const recreatePromise = waitForStateEvent(
      client,
      (ev) => ev.entityId === 'cover.garage_main' && ev.current?.state.state === 'closed',
    )
    server.pushStateChange(
      'cover.garage_main',
      makeHaState('cover.garage_main', 'closed', '2026-08-06T12:00:30.000+00:00'),
      '2026-08-06T12:00:30.000+00:00',
    )
    await recreatePromise

    expect(client.getCachedState('cover.garage_main')?.state.state).toBe('closed')
    expect(notifications).toHaveLength(2)

    // 5. Verify bounded tombstone eviction works cleanly under maxDeletionTombstones: 2.
    server.pushStateChange('cover.garage_aux_1', null, '2026-08-06T12:00:31.000+00:00')
    server.pushStateChange('cover.garage_aux_2', null, '2026-08-06T12:00:32.000+00:00')
    server.pushStateChange('cover.garage_aux_3', null, '2026-08-06T12:00:33.000+00:00')
    await client.ping()

    // Newest tombstone (aux_3 at 12:00:33) still blocks older pre-deletion event (12:00:30).
    server.pushStateChange(
      'cover.garage_aux_3',
      makeHaState('cover.garage_aux_3', 'closed', '2026-08-06T12:00:30.000+00:00'),
      '2026-08-06T12:00:30.000+00:00',
    )
    await client.ping()
    expect(client.getCachedState('cover.garage_aux_3')).toBeUndefined()
  })

  it('prevents a delayed refreshStates() snapshot from overwriting newer live updates, resurrecting deleted entities, or dropping live-created entities', async () => {
    const sentinel = buildSyntheticSentinel('refresh-race')
    const nowMs = Date.parse('2026-08-06T12:00:20.000Z')
    let pendingReply: ((overrideStates?: readonly HaEntityState[]) => void) | undefined

    const server = new FakeHomeAssistantServer({
      acceptedTokens: [sentinel],
      initialStates: [
        makeHaState('cover.garage_main', 'closed', '2026-08-06T12:00:00.000+00:00'),
        makeHaState('cover.garage_same_ms', 'closed', '2026-08-06T12:00:05.000+00:00'),
        makeHaState('cover.garage_side', 'closed', '2026-08-06T12:00:00.000+00:00'),
        makeHaState('cover.garage_unchanged', 'closed', '2026-08-06T12:00:00.000+00:00'),
        makeHaState('cover.garage_removed_before', 'closed', '2026-08-06T12:00:00.000+00:00'),
      ],
    })
    activeServers.push(server)
    const { url } = await server.start()

    const client = new ReadOnlyHomeAssistantClient({
      config: {
        url,
        credential: new HomeAssistantCredentialBox(sentinel),
      },
      now: () => new Date(nowMs),
    })
    activeClients.push(client)

    await client.connect()

    // Gate the next get_states call triggered by refreshStates().
    server.setOnGetStates(({ reply }) => {
      pendingReply = reply
    })

    const refreshPromise = client.refreshStates()
    for (let i = 0; i < 60 && pendingReply === undefined; i += 1) {
      await new Promise<void>((resolve) => setTimeout(resolve, 10))
    }
    expect(pendingReply).toBeDefined()

    // While get_states is in flight, inject live updates, a same-ms live update,
    // a live deletion, and a live creation.
    const liveMainPromise = waitForStateEvent(
      client,
      (ev) => ev.entityId === 'cover.garage_main' && ev.current?.state.state === 'open',
    )
    const liveSameMsPromise = waitForStateEvent(
      client,
      (ev) => ev.entityId === 'cover.garage_same_ms' && ev.current?.state.state === 'opening',
    )
    const liveDeletePromise = waitForStateEvent(
      client,
      (ev) => ev.entityId === 'cover.garage_side' && ev.current === undefined,
    )
    const liveCreatePromise = waitForStateEvent(
      client,
      (ev) => ev.entityId === 'cover.garage_new' && ev.current?.state.state === 'open',
    )

    server.pushStateChange(
      'cover.garage_main',
      makeHaState('cover.garage_main', 'open', '2026-08-06T12:00:15.000+00:00'),
      '2026-08-06T12:00:15.000+00:00',
    )
    server.pushStateChange(
      'cover.garage_same_ms',
      makeHaState('cover.garage_same_ms', 'opening', '2026-08-06T12:00:05.000+00:00'),
      '2026-08-06T12:00:15.000+00:00',
    )
    server.pushStateChange('cover.garage_side', null, '2026-08-06T12:00:15.000+00:00')
    server.pushStateChange(
      'cover.garage_new',
      makeHaState('cover.garage_new', 'open', '2026-08-06T12:00:15.000+00:00'),
      '2026-08-06T12:00:15.000+00:00',
    )

    await Promise.all([liveMainPromise, liveSameMsPromise, liveDeletePromise, liveCreatePromise])

    // Release a delayed stale snapshot from 12:00:05 that predates the live events
    // and omits both cover.garage_new (created live) and cover.garage_removed_before (deleted earlier).
    pendingReply?.([
      makeHaState('cover.garage_main', 'closed', '2026-08-06T12:00:05.000+00:00'),
      makeHaState('cover.garage_same_ms', 'closed', '2026-08-06T12:00:05.000+00:00'),
      makeHaState('cover.garage_side', 'closed', '2026-08-06T12:00:05.000+00:00'),
      makeHaState('cover.garage_unchanged', 'open', '2026-08-06T12:00:05.000+00:00'),
    ])

    await refreshPromise

    // Live newer update survives stale snapshot.
    expect(client.getCachedState('cover.garage_main')?.state.state).toBe('open')
    expect(client.getCachedState('cover.garage_main')?.observedAt).toBe('2026-08-06T12:00:15.000Z')
    // Same-timestamp live update during flight is not overwritten by stale snapshot.
    expect(client.getCachedState('cover.garage_same_ms')?.state.state).toBe('opening')
    // Live deletion is NOT resurrected by stale snapshot.
    expect(client.getCachedState('cover.garage_side')).toBeUndefined()
    // Live-created entity survives snapshot that predated its creation.
    expect(client.getCachedState('cover.garage_new')?.state.state).toBe('open')
    // Unchanged entity refreshes cleanly from snapshot.
    expect(client.getCachedState('cover.garage_unchanged')?.state.state).toBe('open')
    // Genuinely absent entity (not touched during refresh) is pruned cleanly.
    expect(client.getCachedState('cover.garage_removed_before')).toBeUndefined()
  })

  it('recovers cleanly across reconnect when buffered events arrive out of order and reconnect snapshot is stale', async () => {
    const sentinel = buildSyntheticSentinel('reconnect-ooo')
    let nowMs = Date.parse('2026-08-06T12:00:25.000Z')
    let reconnectReply: ((overrideStates?: readonly HaEntityState[]) => void) | undefined

    const server = new FakeHomeAssistantServer({
      acceptedTokens: [sentinel],
      initialStates: [
        makeHaState('cover.garage_main', 'open', '2026-08-06T12:00:20.000+00:00'),
        makeHaState('cover.garage_side', 'closed', '2026-08-06T12:00:20.000+00:00'),
        makeHaState('cover.garage_deleted', 'closed', '2026-08-06T12:00:10.000+00:00'),
        makeHaState('cover.garage_removed_offline', 'closed', '2026-08-06T12:00:10.000+00:00'),
      ],
    })
    activeServers.push(server)
    const { url } = await server.start()

    const client = new ReadOnlyHomeAssistantClient({
      config: {
        url,
        credential: new HomeAssistantCredentialBox(sentinel),
        autoReconnect: true,
        reconnectBaseDelayMs: 30,
        reconnectMaxDelayMs: 60,
      },
      now: () => new Date(nowMs),
    })
    activeClients.push(client)

    await client.connect()

    // Delete cover.garage_deleted at 12:00:22 before disconnect.
    const deletedP = waitForStateEvent(
      client,
      (ev) => ev.entityId === 'cover.garage_deleted' && ev.current === undefined,
    )
    server.pushStateChange('cover.garage_deleted', null, '2026-08-06T12:00:22.000+00:00')
    await deletedP

    // Gate reconnect get_states so we can inject out-of-order buffered events and a stale snapshot.
    server.setOnGetStates(({ reply }) => {
      reconnectReply = reply
    })

    nowMs = Date.parse('2026-08-06T12:00:40.000Z')
    const reconnectingP = waitForConnectionState(client, 'reconnecting')
    server.dropAllConnections(1012, 'reconnect_ooo_test')
    await reconnectingP
    const reconnectedP = waitForConnectionState(client, 'connected')

    for (let i = 0; i < 100 && reconnectReply === undefined; i += 1) {
      await new Promise<void>((resolve) => setTimeout(resolve, 15))
    }
    expect(reconnectReply).toBeDefined()

    // Inject out-of-order buffered events for cover.garage_side while reconnect get_states is in flight:
    // newer open (12:00:35) arrives BEFORE older closed (12:00:25) and older deletion (12:00:30).
    server.pushStateChange(
      'cover.garage_side',
      makeHaState('cover.garage_side', 'open', '2026-08-06T12:00:35.000+00:00'),
      '2026-08-06T12:00:35.000+00:00',
    )
    server.pushStateChange(
      'cover.garage_side',
      makeHaState('cover.garage_side', 'closed', '2026-08-06T12:00:25.000+00:00'),
      '2026-08-06T12:00:25.000+00:00',
    )
    server.pushStateChange('cover.garage_side', null, '2026-08-06T12:00:30.000+00:00')

    // Give buffered frames a brief tick to arrive over loopback before releasing stale snapshot.
    await new Promise<void>((resolve) => setTimeout(resolve, 25))

    reconnectReply?.([
      // Stale snapshot for cover.garage_main (12:00:10 < pre-disconnect 12:00:20).
      makeHaState('cover.garage_main', 'closed', '2026-08-06T12:00:10.000+00:00'),
      // Older snapshot for cover.garage_side (12:00:15 < buffered 12:00:35).
      makeHaState('cover.garage_side', 'closed', '2026-08-06T12:00:15.000+00:00'),
      // Stale snapshot for pre-disconnect deleted entity (12:00:10 <= tombstone 12:00:22).
      makeHaState('cover.garage_deleted', 'closed', '2026-08-06T12:00:10.000+00:00'),
      // Valid newly updated entity on server.
      makeHaState('cover.garage_updated', 'open', '2026-08-06T12:00:28.000+00:00'),
    ])

    await reconnectedP

    expect(client.getCachedState('cover.garage_main')?.state.state).toBe('open')
    expect(client.getCachedState('cover.garage_main')?.observedAt).toBe('2026-08-06T12:00:20.000Z')
    expect(client.getCachedState('cover.garage_side')?.state.state).toBe('open')
    expect(client.getCachedState('cover.garage_side')?.observedAt).toBe('2026-08-06T12:00:35.000Z')
    expect(client.getCachedState('cover.garage_deleted')).toBeUndefined()
    expect(client.getCachedState('cover.garage_updated')?.state.state).toBe('open')
    expect(client.getCachedState('cover.garage_removed_offline')).toBeUndefined()
  })

  it('fails closed on future-dated clock skew without polluting lastKnownObservedAt and cleanly recovers when valid current-time events or refreshes arrive', async () => {
    const sentinel = buildSyntheticSentinel('clock-skew-recovery')
    let nowMs = Date.parse('2026-08-06T12:00:10.000Z')

    const server = new FakeHomeAssistantServer({
      acceptedTokens: [sentinel],
      initialStates: [
        makeHaState('cover.garage_main', 'closed', '2026-08-06T12:00:00.000+00:00', {
          device_class: 'garage',
        }),
      ],
    })
    activeServers.push(server)
    const { url } = await server.start()

    const client = new ReadOnlyHomeAssistantClient({
      config: {
        url,
        credential: new HomeAssistantCredentialBox(sentinel),
        maxAgeSeconds: 60,
        maxFutureSkewSeconds: 5,
      },
      now: () => new Date(nowMs),
    })
    activeClients.push(client)

    await client.connect()

    // Baseline reading is known + fresh.
    const initial = client.readGarageDoorState(GARAGE_RESOURCE, 'cover.garage_main')
    expect(initial.outcome).toBe('known')
    if (initial.outcome === 'known') {
      expect(initial.value.position).toBe('closed')
      expect(initial.freshness.status).toBe('fresh')
    }

    // 1. Benign NTP jitter (+2s within 5s tolerance) remains known + fresh.
    const jitterPromise = waitForStateEvent(
      client,
      (ev) =>
        ev.entityId === 'cover.garage_main' &&
        ev.current?.observedAt === '2026-08-06T12:00:12.000Z',
    )
    server.pushStateChange(
      'cover.garage_main',
      makeHaState('cover.garage_main', 'closed', '2026-08-06T12:00:12.000+00:00', {
        device_class: 'garage',
      }),
      '2026-08-06T12:00:12.000+00:00',
    )
    await jitterPromise

    const jitterOutcome = client.readGarageDoorState(GARAGE_RESOURCE, 'cover.garage_main')
    expect(jitterOutcome.outcome).toBe('known')
    if (jitterOutcome.outcome === 'known') {
      expect(jitterOutcome.value.position).toBe('closed')
      expect(jitterOutcome.freshness.status).toBe('fresh')
    }
    expect(client.getLastKnownObservedAt('cover.garage_main')).toBe('2026-08-06T12:00:12.000Z')

    // 2. Rogue future-dated closed reading (now + 10 min) MUST fail closed as
    //    unknown/sensor_indeterminate and MUST NOT pollute lastKnownObservedAt.
    const futureClosedPromise = waitForStateEvent(
      client,
      (ev) =>
        ev.entityId === 'cover.garage_main' &&
        ev.current?.observedAt === '2026-08-06T12:10:10.000Z',
    )
    server.pushStateChange(
      'cover.garage_main',
      makeHaState('cover.garage_main', 'closed', '2026-08-06T12:10:10.000+00:00', {
        device_class: 'garage',
      }),
      '2026-08-06T12:10:10.000+00:00',
    )
    await futureClosedPromise

    const skewedClosed = client.readGarageDoorState(GARAGE_RESOURCE, 'cover.garage_main')
    expect(skewedClosed.outcome).toBe('unknown')
    if (skewedClosed.outcome === 'unknown') {
      expect(skewedClosed.reason_code).toBe('sensor_indeterminate')
      expect(skewedClosed.last_known_observed_at).toBe('2026-08-06T12:00:12.000Z')
    }
    expect(client.getLastKnownObservedAt('cover.garage_main')).toBe('2026-08-06T12:00:12.000Z')

    // 3. Ancient pre-skew event (11:59:50 < last valid watermark 12:00:12) MUST be rejected.
    server.pushStateChange(
      'cover.garage_main',
      makeHaState('cover.garage_main', 'open', '2026-08-06T11:59:50.000+00:00', {
        device_class: 'garage',
      }),
      '2026-08-06T11:59:50.000+00:00',
    )
    await client.ping()
    expect(client.readGarageDoorState(GARAGE_RESOURCE, 'cover.garage_main').outcome).toBe('unknown')

    // 4. Valid current-time recovery event (12:00:19 <= now 12:00:20 + skew) MUST supersede
    //    the future-skewed cached entry immediately without waiting 10 minutes!
    nowMs = Date.parse('2026-08-06T12:00:20.000Z')
    const recoveryPromise = waitForStateEvent(
      client,
      (ev) => ev.entityId === 'cover.garage_main' && ev.current?.state.state === 'open',
    )
    server.pushStateChange(
      'cover.garage_main',
      makeHaState('cover.garage_main', 'open', '2026-08-06T12:00:19.000+00:00', {
        device_class: 'garage',
      }),
      '2026-08-06T12:00:19.000+00:00',
    )
    await recoveryPromise

    const recovered = client.readGarageDoorState(GARAGE_RESOURCE, 'cover.garage_main')
    expect(recovered.outcome).toBe('known')
    if (recovered.outcome === 'known') {
      expect(recovered.value.position).toBe('open')
      expect(recovered.freshness.status).toBe('fresh')
      expect(recovered.freshness.observed_at).toBe('2026-08-06T12:00:19.000Z')
    }
    expect(client.getLastKnownObservedAt('cover.garage_main')).toBe('2026-08-06T12:00:19.000Z')

    // 5. Verify recovery from a future-skewed entry also succeeds via refreshStates().
    const futureOpenPromise = waitForStateEvent(
      client,
      (ev) =>
        ev.entityId === 'cover.garage_main' &&
        ev.current?.observedAt === '2026-08-06T12:25:00.000Z',
    )
    server.pushStateChange(
      'cover.garage_main',
      makeHaState('cover.garage_main', 'open', '2026-08-06T12:25:00.000+00:00', {
        device_class: 'garage',
      }),
      '2026-08-06T12:25:00.000+00:00',
    )
    await futureOpenPromise
    expect(client.readGarageDoorState(GARAGE_RESOURCE, 'cover.garage_main').outcome).toBe('unknown')

    nowMs = Date.parse('2026-08-06T12:00:25.000Z')
    server.setStates([
      makeHaState('cover.garage_main', 'closed', '2026-08-06T12:00:24.000+00:00', {
        device_class: 'garage',
      }),
    ])
    await client.refreshStates()

    const refreshedRecovery = client.readGarageDoorState(GARAGE_RESOURCE, 'cover.garage_main')
    expect(refreshedRecovery.outcome).toBe('known')
    if (refreshedRecovery.outcome === 'known') {
      expect(refreshedRecovery.value.position).toBe('closed')
      expect(refreshedRecovery.freshness.status).toBe('fresh')
      expect(refreshedRecovery.freshness.observed_at).toBe('2026-08-06T12:00:24.000Z')
    }
  })
})

describe('state-integrity hardening regressions and topology drift bridge', () => {
  it('rejects mismatched new_state.entity_id and old_state.entity_id in state_changed events during initial sync and live streaming', async () => {
    // 1. Protocol parser rejects mismatched new_state.entity_id and old_state.entity_id directly.
    expect(() =>
      parseHaInboundFrame(
        JSON.stringify({
          id: 1,
          type: 'event',
          event: {
            event_type: 'state_changed',
            time_fired: '2026-12-28T12:00:05.000+00:00',
            data: {
              entity_id: 'cover.left_garage',
              old_state: makeHaState('cover.left_garage', 'open', '2026-12-28T12:00:00.000+00:00'),
              new_state: makeHaState(
                'cover.right_garage',
                'closed',
                '2026-12-28T12:00:05.000+00:00',
              ),
            },
          },
        }),
      ),
    ).toThrow(HaProtocolParseError)

    expect(() =>
      parseHaInboundFrame(
        JSON.stringify({
          id: 1,
          type: 'event',
          event: {
            event_type: 'state_changed',
            time_fired: '2026-12-28T12:00:05.000+00:00',
            data: {
              entity_id: 'cover.left_garage',
              old_state: makeHaState('cover.right_garage', 'open', '2026-12-28T12:00:00.000+00:00'),
              new_state: makeHaState(
                'cover.left_garage',
                'closed',
                '2026-12-28T12:00:05.000+00:00',
              ),
            },
          },
        }),
      ),
    ).toThrow(HaProtocolParseError)

    // 2. Fake WebSocket end-to-end: inject mismatched events BOTH during initial sync buffering AND live.
    const sentinel = buildSyntheticSentinel('entity-id-mismatch')
    const nowMs = Date.parse('2026-12-28T12:00:20.000Z')
    const getStatesGate = createReleaseGate()
    let activeSubId: number | undefined

    const server = new FakeHomeAssistantServer({
      acceptedTokens: [sentinel],
      initialStates: [
        makeHaState('cover.left_garage', 'open', '2026-12-28T12:00:00.000+00:00', {
          device_class: 'garage',
        }),
        makeHaState('cover.right_garage', 'open', '2026-12-28T12:00:00.000+00:00', {
          device_class: 'garage',
        }),
      ],
      onGetStates: ({ subscriptionId, reply }) => {
        activeSubId = subscriptionId
        getStatesGate.set(reply)
      },
    })
    activeServers.push(server)
    const { url } = await server.start()

    const client = new ReadOnlyHomeAssistantClient({
      config: {
        url,
        credential: new HomeAssistantCredentialBox(sentinel),
      },
      now: () => new Date(nowMs),
    })
    activeClients.push(client)

    const notifications: HaStateChangeNotification[] = []
    client.onStateChanged((ev) => {
      notifications.push(ev)
    })

    const connectP = client.connect()
    await getStatesGate.waitUntilReady()
    expect(activeSubId).toBeDefined()

    // Inject mismatched new_state and old_state during initial sync buffering.
    server.sendRawFrameToAll({
      id: activeSubId,
      type: 'event',
      event: {
        event_type: 'state_changed',
        time_fired: '2026-12-28T12:00:05.000+00:00',
        data: {
          entity_id: 'cover.left_garage',
          new_state: makeHaState('cover.right_garage', 'closed', '2026-12-28T12:00:05.000+00:00'),
        },
      },
    })
    server.sendRawFrameToAll({
      id: activeSubId,
      type: 'event',
      event: {
        event_type: 'state_changed',
        time_fired: '2026-12-28T12:00:06.000+00:00',
        data: {
          entity_id: 'cover.left_garage',
          old_state: makeHaState('cover.right_garage', 'open', '2026-12-28T12:00:00.000+00:00'),
          new_state: makeHaState('cover.left_garage', 'closed', '2026-12-28T12:00:06.000+00:00'),
        },
      },
    })
    await new Promise<void>((resolve) => setTimeout(resolve, 25))
    getStatesGate.release()
    await connectP

    expect(client.getCachedState('cover.left_garage')?.state.state).toBe('open')
    expect(client.getCachedState('cover.right_garage')?.state.state).toBe('open')
    expect(notifications).toHaveLength(0)

    // Inject mismatched new_state, mismatched old_state, and mismatched deletion live after sync.
    server.sendRawFrameToAll({
      id: activeSubId,
      type: 'event',
      event: {
        event_type: 'state_changed',
        time_fired: '2026-12-28T12:00:10.000+00:00',
        data: {
          entity_id: 'cover.left_garage',
          new_state: makeHaState('cover.right_garage', 'closed', '2026-12-28T12:00:10.000+00:00'),
        },
      },
    })
    server.sendRawFrameToAll({
      id: activeSubId,
      type: 'event',
      event: {
        event_type: 'state_changed',
        time_fired: '2026-12-28T12:00:11.000+00:00',
        data: {
          entity_id: 'cover.left_garage',
          old_state: makeHaState('cover.right_garage', 'open', '2026-12-28T12:00:00.000+00:00'),
          new_state: makeHaState('cover.left_garage', 'closed', '2026-12-28T12:00:11.000+00:00'),
        },
      },
    })
    server.sendRawFrameToAll({
      id: activeSubId,
      type: 'event',
      event: {
        event_type: 'state_changed',
        time_fired: '2026-12-28T12:00:12.000+00:00',
        data: {
          entity_id: 'cover.left_garage',
          old_state: makeHaState('cover.right_garage', 'open', '2026-12-28T12:00:00.000+00:00'),
          new_state: null,
        },
      },
    })
    await client.ping()

    expect(client.getCachedState('cover.left_garage')?.state.state).toBe('open')
    expect(client.getCachedState('cover.right_garage')?.state.state).toBe('open')
    expect(notifications).toHaveLength(0)

    const leftOutcome = client.readGarageDoorState(GARAGE_RESOURCE, 'cover.left_garage')
    expect(leftOutcome.outcome).toBe('known')
    if (leftOutcome.outcome === 'known') {
      expect(leftOutcome.value.position).toBe('open')
    }
  })

  it('never promotes a future-dated reading to known/fresh when the local clock catches up until valid new evidence arrives', async () => {
    const sentinel = buildSyntheticSentinel('future-clock-catchup')
    let nowMs = Date.parse('2026-12-28T12:00:00.000Z')

    const server = new FakeHomeAssistantServer({
      acceptedTokens: [sentinel],
      initialStates: [
        makeHaState('cover.garage_main', 'open', '2026-12-28T11:59:55.000+00:00', {
          device_class: 'garage',
        }),
      ],
    })
    activeServers.push(server)
    const { url } = await server.start()

    const client = new ReadOnlyHomeAssistantClient({
      config: {
        url,
        credential: new HomeAssistantCredentialBox(sentinel),
        maxAgeSeconds: 60,
        maxFutureSkewSeconds: 5,
      },
      now: () => new Date(nowMs),
    })
    activeClients.push(client)

    await client.connect()

    // Receive future-dated 'closed' reading at T0 + 10m while local clock is T0.
    const futurePromise = waitForStateEvent(
      client,
      (ev) =>
        ev.entityId === 'cover.garage_main' &&
        ev.current?.observedAt === '2026-12-28T12:10:00.000Z',
    )
    server.pushStateChange(
      'cover.garage_main',
      makeHaState('cover.garage_main', 'closed', '2026-12-28T12:10:00.000+00:00', {
        device_class: 'garage',
      }),
      '2026-12-28T12:10:00.000+00:00',
    )
    await futurePromise

    expect(client.getCachedState('cover.garage_main')?.untrustedFutureSkewAtReceipt).toBe(true)
    const atReceipt = client.readGarageDoorState(GARAGE_RESOURCE, 'cover.garage_main')
    expect(atReceipt.outcome).toBe('unknown')
    if (atReceipt.outcome === 'unknown') {
      expect(atReceipt.reason_code).toBe('sensor_indeterminate')
    }

    // Advance injectable local clock to T0 + 10m + 5s (caught up past observedAt).
    nowMs = Date.parse('2026-12-28T12:10:05.000Z')
    const afterCatchup = client.readGarageDoorState(GARAGE_RESOURCE, 'cover.garage_main')
    expect(afterCatchup.outcome).toBe('unknown')
    if (afterCatchup.outcome === 'unknown') {
      expect(afterCatchup.reason_code).toBe('sensor_indeterminate')
    }

    // Re-fetching the exact same bogus reading via refreshStates() must NOT clear untrusted status.
    await client.refreshStates()
    expect(client.getCachedState('cover.garage_main')?.untrustedFutureSkewAtReceipt).toBe(true)
    const afterIdenticalRefresh = client.readGarageDoorState(GARAGE_RESOURCE, 'cover.garage_main')
    expect(afterIdenticalRefresh.outcome).toBe('unknown')
    if (afterIdenticalRefresh.outcome === 'unknown') {
      expect(afterIdenticalRefresh.reason_code).toBe('sensor_indeterminate')
    }

    // Push a genuinely valid new reading at T0 + 10m + 10s -> cleanly recovers to known/fresh!
    nowMs = Date.parse('2026-12-28T12:10:10.000Z')
    const validPromise = waitForStateEvent(
      client,
      (ev) =>
        ev.entityId === 'cover.garage_main' &&
        ev.current?.observedAt === '2026-12-28T12:10:10.000Z',
    )
    server.pushStateChange(
      'cover.garage_main',
      makeHaState('cover.garage_main', 'closed', '2026-12-28T12:10:10.000+00:00', {
        device_class: 'garage',
      }),
      '2026-12-28T12:10:10.000+00:00',
    )
    await validPromise

    expect(client.getCachedState('cover.garage_main')?.untrustedFutureSkewAtReceipt).toBe(false)
    const recovered = client.readGarageDoorState(GARAGE_RESOURCE, 'cover.garage_main')
    expect(recovered.outcome).toBe('known')
    if (recovered.outcome === 'known') {
      expect(recovered.value.position).toBe('closed')
      expect(recovered.freshness.status).toBe('fresh')
      expect(recovered.freshness.observed_at).toBe('2026-12-28T12:10:10.000Z')
    }
  })

  it('prevents delayed pre-snapshot events from resurrecting an entity omitted by refreshStates() while allowing newer recreations', async () => {
    const sentinel = buildSyntheticSentinel('snapshot-omission-watermark')
    let nowMs = Date.parse('2026-12-28T12:00:05.000Z')

    const server = new FakeHomeAssistantServer({
      acceptedTokens: [sentinel],
      initialStates: [
        makeHaState('cover.main_garage_door', 'open', '2026-12-28T12:00:00.000+00:00', {
          device_class: 'garage',
        }),
      ],
    })
    activeServers.push(server)
    const { url } = await server.start()

    const client = new ReadOnlyHomeAssistantClient({
      config: {
        url,
        credential: new HomeAssistantCredentialBox(sentinel),
        maxAgeSeconds: 60,
      },
      now: () => new Date(nowMs),
    })
    activeClients.push(client)

    await client.connect()
    expect(client.getCachedState('cover.main_garage_door')?.state.state).toBe('open')

    // At T2 = 12:00:20, refreshStates() returns a snapshot omitting cover.main_garage_door.
    nowMs = Date.parse('2026-12-28T12:00:20.000Z')
    server.setStates([])
    await client.refreshStates()
    expect(client.getCachedState('cover.main_garage_door')).toBeUndefined()

    const notifications: HaStateChangeNotification[] = []
    client.onStateChanged((ev) => {
      notifications.push(ev)
    })

    // Inject delayed pre-snapshot event (observedAt = T1 + 2s = 12:00:02 < T2) claiming 'closed'.
    nowMs = Date.parse('2026-12-28T12:00:21.000Z')
    server.pushStateChange(
      'cover.main_garage_door',
      makeHaState('cover.main_garage_door', 'closed', '2026-12-28T12:00:02.000+00:00', {
        device_class: 'garage',
      }),
      '2026-12-28T12:00:02.000+00:00',
    )
    // Also test a delayed pre-snapshot observation delivered with a post-snapshot time_fired.
    server.pushStateChange(
      'cover.main_garage_door',
      makeHaState('cover.main_garage_door', 'closed', '2026-12-28T12:00:19.999999+00:00', {
        device_class: 'garage',
      }),
      '2026-12-28T12:00:21.000+00:00',
    )
    await client.ping()

    expect(client.getCachedState('cover.main_garage_door')).toBeUndefined()
    expect(notifications).toHaveLength(0)

    const absentOutcome = client.readGarageDoorState(GARAGE_RESOURCE, 'cover.main_garage_door')
    expect(absentOutcome.outcome).toBe('unknown')
    if (absentOutcome.outcome === 'unknown') {
      expect(absentOutcome.reason_code).toBe('never_observed')
    }

    // Genuinely newer post-snapshot recreation (observedAt = T2 + 5s = 12:00:25) is accepted cleanly.
    nowMs = Date.parse('2026-12-28T12:00:26.000Z')
    const recreatePromise = waitForStateEvent(
      client,
      (ev) => ev.entityId === 'cover.main_garage_door' && ev.current?.state.state === 'open',
    )
    server.pushStateChange(
      'cover.main_garage_door',
      makeHaState('cover.main_garage_door', 'open', '2026-12-28T12:00:25.000+00:00', {
        device_class: 'garage',
      }),
      '2026-12-28T12:00:25.000+00:00',
    )
    await recreatePromise

    const recreated = client.readGarageDoorState(GARAGE_RESOURCE, 'cover.main_garage_door')
    expect(recreated.outcome).toBe('known')
    if (recreated.outcome === 'known') {
      expect(recreated.value.position).toBe('open')
      expect(recreated.freshness.status).toBe('fresh')
    }
  })

  it('orders same-millisecond microsecond timestamps accurately and fails closed on conflicting exact microsecond ties', async () => {
    const sentinel = buildSyntheticSentinel('microsecond-ordering')
    const nowMs = Date.parse('2026-12-28T12:00:05.000Z')

    const server = new FakeHomeAssistantServer({
      acceptedTokens: [sentinel],
      initialStates: [
        makeHaState('cover.garage_order_1', 'closed', '2026-12-28T11:59:59.000000+00:00', {
          device_class: 'garage',
        }),
        makeHaState('cover.garage_order_2', 'closed', '2026-12-28T12:00:00.123456+00:00', {
          device_class: 'garage',
        }),
        makeHaState('cover.garage_tie', 'open', '2026-12-28T11:59:59.000000+00:00', {
          device_class: 'garage',
        }),
      ],
    })
    activeServers.push(server)
    const { url } = await server.start()

    const client = new ReadOnlyHomeAssistantClient({
      config: {
        url,
        credential: new HomeAssistantCredentialBox(sentinel),
        maxAgeSeconds: 60,
      },
      now: () => new Date(nowMs),
    })
    activeClients.push(client)

    await client.connect()

    // 1. Send 'open' at .123789, then older 'closed' at .123456 (same millisecond .123) -> 'open' preserved!
    const newerOpenP = waitForStateEvent(
      client,
      (ev) => ev.entityId === 'cover.garage_order_1' && ev.current?.state.state === 'open',
    )
    server.pushStateChange(
      'cover.garage_order_1',
      makeHaState('cover.garage_order_1', 'open', '2026-12-28T12:00:00.123789+00:00', {
        device_class: 'garage',
      }),
      '2026-12-28T12:00:00.123789+00:00',
    )
    await newerOpenP

    server.pushStateChange(
      'cover.garage_order_1',
      makeHaState('cover.garage_order_1', 'closed', '2026-12-28T12:00:00.123456+00:00', {
        device_class: 'garage',
      }),
      '2026-12-28T12:00:00.123456+00:00',
    )
    await client.ping()

    expect(client.getCachedState('cover.garage_order_1')?.state.state).toBe('open')
    expect(client.getCachedState('cover.garage_order_1')?.observedAt).toBe(
      '2026-12-28T12:00:00.123789Z',
    )
    const order1Outcome = client.readGarageDoorState(GARAGE_RESOURCE, 'cover.garage_order_1')
    expect(order1Outcome.outcome).toBe('known')
    if (order1Outcome.outcome === 'known') {
      expect(order1Outcome.value.position).toBe('open')
      expect(order1Outcome.freshness.status).toBe('fresh')
    }

    // 2. Starting from 'closed' at .123456, newer 'open' at .123789 cleanly replaces 'closed'.
    const order2OpenP = waitForStateEvent(
      client,
      (ev) => ev.entityId === 'cover.garage_order_2' && ev.current?.state.state === 'open',
    )
    server.pushStateChange(
      'cover.garage_order_2',
      makeHaState('cover.garage_order_2', 'open', '2026-12-28T12:00:00.123789+00:00', {
        device_class: 'garage',
      }),
      '2026-12-28T12:00:00.123789+00:00',
    )
    await order2OpenP
    expect(client.getCachedState('cover.garage_order_2')?.state.state).toBe('open')

    // 3. Two conflicting states ('open' and 'closed') at exact same microsecond (.123456)
    //    with identical last_updated and time_fired -> MUST fail closed (never claim fresh closed/open).
    const firstTieP = waitForStateEvent(
      client,
      (ev) =>
        ev.entityId === 'cover.garage_tie' &&
        ev.current?.observedAt === '2026-12-28T12:00:00.123456Z',
    )
    server.pushStateChange(
      'cover.garage_tie',
      makeHaState('cover.garage_tie', 'open', '2026-12-28T12:00:00.123456+00:00', {
        device_class: 'garage',
      }),
      '2026-12-28T12:00:00.123456+00:00',
    )
    await firstTieP

    const secondTieP = waitForStateEvent(
      client,
      (ev) =>
        ev.entityId === 'cover.garage_tie' && ev.current?.conflictingTieAtSameInstant === true,
    )
    server.pushStateChange(
      'cover.garage_tie',
      makeHaState('cover.garage_tie', 'closed', '2026-12-28T12:00:00.123456+00:00', {
        device_class: 'garage',
      }),
      '2026-12-28T12:00:00.123456+00:00',
    )
    await secondTieP

    const tieOutcome = client.readGarageDoorState(GARAGE_RESOURCE, 'cover.garage_tie')
    expect(tieOutcome.outcome).toBe('ambiguous')
    if (tieOutcome.outcome === 'ambiguous') {
      expect(tieOutcome.reason_code).toBe('conflicting_sources')
      expect(tieOutcome.candidate_states).toEqual(['open', 'closed'])
    }

    // Strictly newer observation (+1 microsecond -> .123457) cleanly clears the conflict.
    const resolveTieP = waitForStateEvent(
      client,
      (ev) =>
        ev.entityId === 'cover.garage_tie' &&
        ev.current?.observedAt === '2026-12-28T12:00:00.123457Z',
    )
    server.pushStateChange(
      'cover.garage_tie',
      makeHaState('cover.garage_tie', 'closed', '2026-12-28T12:00:00.123457+00:00', {
        device_class: 'garage',
      }),
      '2026-12-28T12:00:00.123457+00:00',
    )
    await resolveTieP

    const resolvedOutcome = client.readGarageDoorState(GARAGE_RESOURCE, 'cover.garage_tie')
    expect(resolvedOutcome.outcome).toBe('known')
    if (resolvedOutcome.outcome === 'known') {
      expect(resolvedOutcome.value.position).toBe('closed')
      expect(resolvedOutcome.freshness.status).toBe('fresh')
    }

    // 4. Verify conflicting exact microsecond ties arriving during initial sync buffering also fail closed.
    const syncTieGate = createReleaseGate()
    const syncTieServer = new FakeHomeAssistantServer({
      acceptedTokens: [sentinel],
      initialStates: [
        makeHaState('cover.garage_sync_tie', 'open', '2026-12-28T11:59:59.000000+00:00', {
          device_class: 'garage',
        }),
      ],
      onGetStates: ({ reply }) => {
        syncTieGate.set(reply)
      },
    })
    activeServers.push(syncTieServer)
    const syncTieUrl = (await syncTieServer.start()).url

    const syncTieClient = new ReadOnlyHomeAssistantClient({
      config: {
        url: syncTieUrl,
        credential: new HomeAssistantCredentialBox(sentinel),
        maxAgeSeconds: 60,
      },
      now: () => new Date(nowMs),
    })
    activeClients.push(syncTieClient)

    const syncTieConnect = syncTieClient.connect()
    await syncTieGate.waitUntilReady()

    syncTieServer.pushStateChange(
      'cover.garage_sync_tie',
      makeHaState('cover.garage_sync_tie', 'open', '2026-12-28T12:00:01.250500+00:00', {
        device_class: 'garage',
      }),
      '2026-12-28T12:00:01.250500+00:00',
    )
    syncTieServer.pushStateChange(
      'cover.garage_sync_tie',
      makeHaState('cover.garage_sync_tie', 'closed', '2026-12-28T12:00:01.250500+00:00', {
        device_class: 'garage',
      }),
      '2026-12-28T12:00:01.250500+00:00',
    )
    syncTieServer.setStates([
      makeHaState('cover.garage_sync_tie', 'open', '2026-12-28T11:59:59.000000+00:00', {
        device_class: 'garage',
      }),
    ])
    await new Promise<void>((resolve) => setTimeout(resolve, 25))
    syncTieGate.release()
    await syncTieConnect

    const syncTieOutcome = syncTieClient.readGarageDoorState(
      GARAGE_RESOURCE,
      'cover.garage_sync_tie',
    )
    expect(syncTieOutcome.outcome).toBe('ambiguous')
    if (syncTieOutcome.outcome === 'ambiguous') {
      expect(syncTieOutcome.reason_code).toBe('conflicting_sources')
      expect(syncTieOutcome.candidate_states).toEqual(['open', 'closed'])
    }
  })

  it('bridges client.getRegistries() via toSubstrateRegistrySnapshot() directly into detectTopologyDrift() for clean and drifted registries', async () => {
    const sentinel = buildSyntheticSentinel('registry-drift-bridge')
    const nowDate = new Date('2026-12-28T12:30:00.000Z')

    // 1. Clean in-sync Home Assistant registry matching SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY.
    const cleanServer = new FakeHomeAssistantServer({
      acceptedTokens: [sentinel],
      areaRegistry: [
        { area_id: 'ha_area_garage', name: 'Garage' },
        { area_id: 'ha_area_entryway', name: 'Entryway' },
        { area_id: 'ha_area_exterior_front', name: 'Front Exterior' },
        { area_id: 'ha_area_living_room', name: 'Living Room' },
      ],
      deviceRegistry: [
        { id: 'ha_dev_garage_main', name: 'Garage Opener', area_id: 'ha_area_garage' },
        {
          id: 'ha_dev_front_lock',
          name: 'Default Lock Name',
          name_by_user: 'Front Door Deadbolt',
          area_id: 'ha_area_entryway',
        },
        { id: 'ha_dev_alarm_panel', name: 'Alarm Panel', area_id: 'ha_area_entryway' },
        { id: 'ha_dev_driveway_cam', name: 'Driveway Camera', area_id: 'ha_area_exterior_front' },
        { id: 'ha_dev_presence_one', name: 'Resident Tracker', area_id: 'ha_area_entryway' },
        { id: 'ha_dev_access_history', name: 'Access Logger', area_id: 'ha_area_entryway' },
        { id: 'ha_dev_living_lamp', name: 'Living Room Lamp', area_id: 'ha_area_living_room' },
      ],
      entityRegistry: {
        entity_categories: { '0': 'config', '1': 'diagnostic' },
        entities: [
          {
            ei: 'cover.main_garage_door',
            di: 'ha_dev_garage_main',
            ai: 'ha_area_garage',
            en: 'Main Garage Door',
          },
          {
            ei: 'binary_sensor.main_garage_door_contact',
            di: 'ha_dev_garage_main',
            en: 'Garage Contact',
          },
          { ei: 'lock.front_door', di: 'ha_dev_front_lock', ai: 'ha_area_entryway' },
          {
            ei: 'alarm_control_panel.home_security',
            di: 'ha_dev_alarm_panel',
            ai: 'ha_area_entryway',
          },
          {
            ei: 'camera.driveway_front',
            di: 'ha_dev_driveway_cam',
            ai: 'ha_area_exterior_front',
          },
          { ei: 'person.resident_one', di: 'ha_dev_presence_one', ai: 'ha_area_entryway' },
          {
            ei: 'sensor.front_door_access_log',
            di: 'ha_dev_access_history',
            ai: 'ha_area_entryway',
          },
          {
            ei: 'light.living_room_lamp',
            di: 'ha_dev_living_lamp',
            ai: 'ha_area_living_room',
          },
        ],
      },
    })
    activeServers.push(cleanServer)
    const cleanUrl = (await cleanServer.start()).url

    const cleanClient = new ReadOnlyHomeAssistantClient({
      config: {
        url: cleanUrl,
        credential: new HomeAssistantCredentialBox(sentinel),
      },
      now: () => nowDate,
    })
    activeClients.push(cleanClient)

    await cleanClient.connect()
    const cleanHaSnapshot = await cleanClient.getRegistries()
    const cleanSubstrateSnapshot = toSubstrateRegistrySnapshot(cleanHaSnapshot)

    expect(cleanSubstrateSnapshot.source).toBe(HA_READONLY_REGISTRY_SOURCE)
    expect(cleanSubstrateSnapshot.captured_at).toBe('2026-12-28T12:30:00.000Z')
    expect(
      cleanSubstrateSnapshot.devices.find((d) => d.device_id === 'ha_dev_front_lock')?.name,
    ).toBe('Front Door Deadbolt')

    const cleanReport = detectTopologyDrift(
      SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY,
      cleanSubstrateSnapshot,
    )
    expect(cleanReport.hasDrift).toBe(false)
    expect(cleanReport.hasBreakingDrift).toBe(false)
    expect(cleanReport.findings).toEqual([])

    // 2. Drifted Home Assistant registry exercising missing entity, moved area,
    //    hidden entity, disabled device, and unmapped sensitive camera.
    const driftedServer = new FakeHomeAssistantServer({
      acceptedTokens: [sentinel],
      areaRegistry: [
        { area_id: 'ha_area_garage', name: 'Garage' },
        { area_id: 'ha_area_entryway', name: 'Entryway' },
        { area_id: 'ha_area_exterior_front', name: 'Front Exterior' },
        { area_id: 'ha_area_living_room', name: 'Living Room' },
      ],
      deviceRegistry: [
        { id: 'ha_dev_garage_main', name: 'Garage Opener', area_id: 'ha_area_garage' },
        {
          id: 'ha_dev_front_lock',
          name: 'Front Lock',
          area_id: 'ha_area_entryway',
          disabled_by: 'user',
        },
        { id: 'ha_dev_alarm_panel', name: 'Alarm Panel', area_id: 'ha_area_entryway' },
        { id: 'ha_dev_driveway_cam', name: 'Driveway Camera', area_id: 'ha_area_exterior_front' },
        { id: 'ha_dev_presence_one', name: 'Resident Tracker', area_id: 'ha_area_entryway' },
        { id: 'ha_dev_access_history', name: 'Access Logger', area_id: 'ha_area_entryway' },
        // Moved device area: living_room -> entryway
        { id: 'ha_dev_living_lamp', name: 'Living Room Lamp', area_id: 'ha_area_entryway' },
      ],
      entityRegistry: {
        entity_categories: { '0': 'config', '1': 'diagnostic' },
        entities: [
          // cover.main_garage_door omitted (missing or disabled in list_for_display) -> missing_entity
          {
            ei: 'binary_sensor.main_garage_door_contact',
            di: 'ha_dev_garage_main',
            ai: 'ha_area_garage',
            hb: true, // hidden entity -> disabled_or_hidden_entity
          },
          { ei: 'lock.front_door', di: 'ha_dev_front_lock', ai: 'ha_area_entryway' },
          {
            ei: 'alarm_control_panel.home_security',
            di: 'ha_dev_alarm_panel',
            ai: 'ha_area_entryway',
          },
          {
            ei: 'camera.driveway_front',
            di: 'ha_dev_driveway_cam',
            ai: 'ha_area_exterior_front',
          },
          // Moved entity area: entryway -> living_room
          { ei: 'person.resident_one', di: 'ha_dev_presence_one', ai: 'ha_area_living_room' },
          {
            ei: 'sensor.front_door_access_log',
            di: 'ha_dev_access_history',
            ai: 'ha_area_entryway',
          },
          {
            ei: 'light.living_room_lamp',
            di: 'ha_dev_living_lamp',
            ai: 'ha_area_living_room',
          },
          // Newly discovered unmapped sensitive camera
          { ei: 'camera.backyard_patio', ai: 'ha_area_exterior_front', en: 'Backyard Patio Cam' },
        ],
      },
    })
    activeServers.push(driftedServer)
    const driftedUrl = (await driftedServer.start()).url

    const driftedClient = new ReadOnlyHomeAssistantClient({
      config: {
        url: driftedUrl,
        credential: new HomeAssistantCredentialBox(sentinel),
      },
      now: () => nowDate,
    })
    activeClients.push(driftedClient)

    await driftedClient.connect()
    const driftedHaSnapshot = await driftedClient.getRegistries()
    const driftedSubstrateSnapshot = toSubstrateRegistrySnapshot(driftedHaSnapshot)
    const driftedReport = detectTopologyDrift(
      SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY,
      driftedSubstrateSnapshot,
    )

    expect(driftedReport.hasDrift).toBe(true)
    expect(driftedReport.hasBreakingDrift).toBe(true)
    expect(driftedReport.summary.by_kind.missing_entity).toBe(1)
    expect(driftedReport.summary.by_kind.disabled_or_hidden_entity).toBe(2)
    expect(driftedReport.summary.by_kind.entity_area_changed).toBe(1)
    expect(driftedReport.summary.by_kind.device_area_changed).toBe(1)
    expect(driftedReport.summary.by_kind.unmapped_sensitive_entity).toBe(1)

    expect(
      driftedReport.findings.some(
        (f) => f.kind === 'missing_entity' && f.substrate_id === 'cover.main_garage_door',
      ),
    ).toBe(true)
    expect(
      driftedReport.findings.some(
        (f) =>
          f.kind === 'disabled_or_hidden_entity' &&
          f.substrate_id === 'lock.front_door' &&
          f.breaking &&
          (f.observed ?? '').includes('device_disabled_by="user"'),
      ),
    ).toBe(true)
    expect(
      driftedReport.findings.some(
        (f) =>
          f.kind === 'disabled_or_hidden_entity' &&
          f.substrate_id === 'binary_sensor.main_garage_door_contact' &&
          (f.observed ?? '').includes('hidden_by="user"'),
      ),
    ).toBe(true)
    expect(
      driftedReport.findings.some(
        (f) => f.kind === 'unmapped_sensitive_entity' && f.substrate_id === 'camera.backyard_patio',
      ),
    ).toBe(true)
  })
})
