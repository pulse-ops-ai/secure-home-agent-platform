import { type GarageDoorStateOutcomeT, type HouseholdResourceRefT } from '@secure-home/contracts'
import { type StructuredLogger } from '@secure-home/logging'

import {
  assertValidAccessToken,
  parseReadOnlyHomeAssistantConfig,
  sanitizeHomeAssistantText,
  type HomeAssistantTokenProvider,
  type ReadOnlyHomeAssistantConfig,
  type ReadOnlyHomeAssistantConfigInput,
} from './credential.js'
import {
  normalizeGarageDoorState,
  resolveHaObservedAt,
  type CachedHaEntityState,
  type HaConnectionState,
} from './normalizer.js'
import {
  assertReadOnlyOutboundFrame,
  parseHaAreaRegistryResult,
  parseHaDeviceRegistryResult,
  parseHaEntityRegistryDisplayResult,
  parseHaInboundFrame,
  parseHaStatesResult,
  parseIsoUtcMicros,
  serializeReadOnlyOutboundMessage,
  type HaAreaRegistryEntry,
  type HaDeviceRegistryEntry,
  type HaEntityRegistryDisplayEntry,
  type HaEntityState,
  type HaInboundFrame,
  type ReadOnlyHaOutboundMessage,
} from './protocol.js'

const NODE_INSPECT_CUSTOM = Symbol.for('nodejs.util.inspect.custom')

const WS_READY_STATE_OPEN = 1
const WS_READY_STATE_CLOSED = 3

const SAFE_HA_ERROR_CODE_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/
const MAX_CONFLICTING_TIE_STATES = 8

export const MAX_BUFFERED_STATE_EVENTS = 10_000
export const MAX_DELETION_TOMBSTONES = 10_000

export type HomeAssistantClientErrorCode =
  | 'NOT_CONNECTED'
  | 'CLIENT_CLOSED'
  | 'CONNECT_TIMEOUT'
  | 'AUTH_TIMEOUT'
  | 'AUTH_INVALID'
  | 'REQUEST_TIMEOUT'
  | 'CONNECTION_LOST'
  | 'COMMAND_REJECTED'
  | 'PROTOCOL_ERROR'

/**
 * Typed error raised by `ReadOnlyHomeAssistantClient`. Error messages are
 * sanitized and never include credentials or raw authorization payloads.
 */
export class HomeAssistantClientError extends Error {
  public readonly code: HomeAssistantClientErrorCode
  public readonly haErrorCode?: string

  public constructor(code: HomeAssistantClientErrorCode, detail: string, haErrorCode?: string) {
    super(`Home Assistant read-only client error (${code}): ${sanitizeHomeAssistantText(detail)}`)
    this.name = 'HomeAssistantClientError'
    this.code = code
    if (haErrorCode !== undefined) {
      this.haErrorCode = haErrorCode
    }
  }
}

export class HomeAssistantAuthenticationError extends HomeAssistantClientError {
  public constructor(detail: string) {
    super('AUTH_INVALID', detail)
    this.name = 'HomeAssistantAuthenticationError'
  }
}

export interface HaWebSocketMessageEvent {
  readonly data: unknown
}

export interface HaWebSocketCloseEvent {
  readonly code?: number
  readonly reason?: string
  readonly wasClean?: boolean
}

/**
 * Minimal WebSocket transport seam satisfied natively by Node 24's global
 * `WebSocket` and injectable in offline tests.
 */
export interface HaWebSocketLike {
  readonly readyState: number
  send(data: string): void
  close(code?: number, reason?: string): void
  addEventListener(type: 'open', listener: () => void): void
  addEventListener(type: 'message', listener: (event: HaWebSocketMessageEvent) => void): void
  addEventListener(type: 'close', listener: (event: HaWebSocketCloseEvent) => void): void
  addEventListener(type: 'error', listener: (event: unknown) => void): void
  removeEventListener(type: 'open', listener: () => void): void
  removeEventListener(type: 'message', listener: (event: HaWebSocketMessageEvent) => void): void
  removeEventListener(type: 'close', listener: (event: HaWebSocketCloseEvent) => void): void
  removeEventListener(type: 'error', listener: (event: unknown) => void): void
}

export type HaWebSocketFactory = (url: string) => HaWebSocketLike

export interface HaConnectionHealthSnapshot {
  readonly state: HaConnectionState
  readonly isHealthy: boolean
  readonly haVersion?: string
  readonly connectedSince?: string
  readonly lastMessageAt?: string
  readonly lastStateSyncAt?: string
  readonly reconnectAttempts: number
  readonly cachedEntityCount: number
}

export interface HaRegistrySnapshot {
  readonly entities: readonly HaEntityRegistryDisplayEntry[]
  readonly devices: readonly HaDeviceRegistryEntry[]
  readonly areas: readonly HaAreaRegistryEntry[]
  readonly fetchedAt: string
}

export interface HaStateChangeNotification {
  readonly entityId: string
  readonly previous?: CachedHaEntityState
  readonly current?: CachedHaEntityState
  readonly timeFired: string
}

export interface ReadOnlyHomeAssistantClientOptions {
  readonly config: ReadOnlyHomeAssistantConfigInput
  readonly logger?: StructuredLogger
  readonly now?: () => Date
  readonly webSocketFactory?: HaWebSocketFactory
  readonly maxBufferedStateEvents?: number
  readonly maxDeletionTombstones?: number
}

interface PendingCommand {
  readonly type: Exclude<ReadOnlyHaOutboundMessage['type'], 'auth'>
  readonly resolve: (value: unknown) => void
  readonly reject: (error: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
}

interface BufferedStateEvent {
  readonly entityId: string
  readonly newState: HaEntityState | null
  readonly timeFired: string
  readonly receivedAtMicros: bigint
  readonly untrustedFutureSkewAtReceipt: boolean
  readonly lastValidMicros?: bigint
  readonly conflictingStates?: readonly HaEntityState[]
}

interface EntityOrderingMeta {
  /** Monotonic mutation sequence number when `#stateCache` last changed for this entity. */
  readonly lastMutationSeq: number
  /** Effective observation timestamp (microseconds) of the currently cached entry. */
  readonly observedMicros: bigint
  /** `last_updated` timestamp (microseconds) of the currently cached entry for exact tie-breaking. */
  readonly lastUpdatedMicros: bigint
  /** Optional `event.time_fired` timestamp (microseconds) when updated by a `state_changed` event. */
  readonly eventFiredMicros?: bigint
  /**
   * True when the cached observation exceeded allowable future clock skew at
   * receipt time; preserved so clock catch-up alone never auto-promotes it.
   */
  readonly untrustedFutureSkewAtReceipt: boolean
  /**
   * Highest valid (non-future-skewed) observation timestamp (microseconds)
   * accepted for this entity while present so a future-skewed reading never
   * pins the monotonic watermark ahead of real time.
   */
  readonly lastValidObservedMicros?: bigint
  readonly lastValidLastUpdatedMicros?: bigint
  readonly lastValidEventFiredMicros?: bigint
}

interface ActiveSocketBindings {
  readonly socket: HaWebSocketLike
  readonly onOpen: () => void
  readonly onMessage: (event: HaWebSocketMessageEvent) => void
  readonly onClose: (event: HaWebSocketCloseEvent) => void
  readonly onError: (event: unknown) => void
}

interface HandshakeWaiter {
  readonly resolve: (haVersion?: string) => void
  readonly reject: (error: Error) => void
  readonly onOpen: () => void
  authSent: boolean
}

function createNoopLogger(): StructuredLogger {
  const logger: StructuredLogger = {
    level: 'error',
    service: 'home-assistant-readonly-client',
    error(): void {},
    warn(): void {},
    info(): void {},
    debug(): void {},
    child(): StructuredLogger {
      return logger
    },
    close(): Promise<void> {
      return Promise.resolve()
    },
  }
  return logger
}

function defaultWebSocketFactory(url: string): HaWebSocketLike {
  return new WebSocket(url)
}

function isKnownPhysicalHaState(rawState: string): boolean {
  const normalized = rawState.trim().toLowerCase()
  return normalized !== 'unknown' && normalized !== 'unavailable' && normalized.length > 0
}

function compareBigInt(a: bigint, b: bigint): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function compareStateOrder(
  candObservedMicros: bigint,
  candUpdatedMicros: bigint,
  candFiredMicros: bigint | undefined,
  refObservedMicros: bigint,
  refUpdatedMicros: bigint,
  refFiredMicros: bigint | undefined,
): number {
  if (candObservedMicros !== refObservedMicros) {
    return compareBigInt(candObservedMicros, refObservedMicros)
  }
  if (candUpdatedMicros !== refUpdatedMicros) {
    return compareBigInt(candUpdatedMicros, refUpdatedMicros)
  }
  if (candFiredMicros !== undefined && refFiredMicros !== undefined) {
    return compareBigInt(candFiredMicros, refFiredMicros)
  }
  if (candFiredMicros !== undefined && refFiredMicros === undefined) {
    return compareBigInt(candFiredMicros, refObservedMicros)
  }
  if (candFiredMicros === undefined && refFiredMicros !== undefined) {
    return compareBigInt(candObservedMicros, refFiredMicros)
  }
  return 0
}

function areHaEntityStatesConflicting(a: HaEntityState, b: HaEntityState): boolean {
  if (a.state.trim().toLowerCase() !== b.state.trim().toLowerCase()) {
    return true
  }
  if (a.attributes['current_position'] !== b.attributes['current_position']) {
    return true
  }
  if (a.attributes['device_class'] !== b.attributes['device_class']) {
    return true
  }
  return false
}

function mergeConflictingTieStates(
  existingStates: readonly HaEntityState[],
  candidate: HaEntityState,
): { readonly states: readonly HaEntityState[]; readonly changed: boolean } {
  for (const prior of existingStates) {
    if (!areHaEntityStatesConflicting(prior, candidate)) {
      return { states: existingStates, changed: false }
    }
  }
  if (existingStates.length >= MAX_CONFLICTING_TIE_STATES) {
    return { states: existingStates, changed: false }
  }
  return {
    states: Object.freeze([...existingStates, candidate]),
    changed: true,
  }
}

function hasMismatchedStateChangedEntityId(
  entityId: string,
  newState: HaEntityState | null,
  oldState?: HaEntityState | null,
): boolean {
  if (newState !== null && newState.entity_id !== entityId) {
    return true
  }
  if (oldState !== undefined && oldState !== null && oldState.entity_id !== entityId) {
    return true
  }
  return false
}

/**
 * Strictly read-only Home Assistant WebSocket client confined to the governed
 * `services/control-plane/src/home-assistant/` integration boundary (Issue #29).
 *
 * Security invariants:
 * - Closed read-only command allowlist (`auth`, `ping`, `get_states`,
 *   `subscribe_events[state_changed]`, `config/entity_registry/list_for_display`,
 *   `config/device_registry/list`, `config/area_registry/list`) verified at
 *   compile time and again at runtime right before every `socket.send(...)`.
 * - No service calls, event firing, script execution, or generic `sendCommand`
 *   surface exists anywhere on this class.
 * - Credentials live exclusively behind a private `#credential` slot and are
 *   never logged, echoed in errors, serialized, or exposed in health snapshots.
 * - Fails closed on `auth_invalid` without reconnect loops.
 */
export class ReadOnlyHomeAssistantClient {
  readonly #url: string
  readonly #credential: HomeAssistantTokenProvider
  readonly #config: Omit<ReadOnlyHomeAssistantConfig, 'credential'>
  readonly #logger: StructuredLogger
  readonly #now: () => Date
  readonly #webSocketFactory: HaWebSocketFactory
  readonly #maxBufferedStateEvents: number
  readonly #maxDeletionTombstones: number

  #state: HaConnectionState = 'disconnected'
  #connectionAttemptId = 0
  #activeBinding: ActiveSocketBindings | undefined
  #handshakeWaiter: HandshakeWaiter | undefined
  #connectPromise: Promise<void> | undefined
  #closePromise: Promise<void> | undefined

  #nextCommandId = 1
  #mutationSeq = 0
  readonly #pendingCommands = new Map<number, PendingCommand>()
  readonly #stateCache = new Map<string, CachedHaEntityState>()
  readonly #entityMeta = new Map<string, EntityOrderingMeta>()
  readonly #lastDeletedAt = new Map<string, bigint>()
  readonly #lastKnownObservedAt = new Map<string, string>()

  #stateSubscriptionId: number | undefined
  #syncingInitialStates = false
  #syncBufferOverflow = false
  readonly #bufferedStateEvents = new Map<string, BufferedStateEvent>()

  #haVersion: string | undefined
  #connectedSince: string | undefined
  #lastMessageAt: string | undefined
  #lastStateSyncAt: string | undefined
  #reconnectAttempts = 0

  #heartbeatTimer: ReturnType<typeof setTimeout> | undefined
  #reconnectTimer: ReturnType<typeof setTimeout> | undefined

  readonly #stateListeners = new Set<(event: HaStateChangeNotification) => void>()
  readonly #connectionListeners = new Set<(state: HaConnectionState) => void>()

  public constructor(options: ReadOnlyHomeAssistantClientOptions) {
    const parsed = parseReadOnlyHomeAssistantConfig(options.config)
    this.#url = parsed.url
    this.#credential = parsed.credential
    const { credential: _omittedCredential, ...safeConfig } = parsed
    this.#config = Object.freeze(safeConfig)
    this.#logger = (options.logger ?? createNoopLogger()).child({
      component: 'home-assistant-readonly',
    })
    this.#now = options.now ?? (() => new Date())
    this.#webSocketFactory = options.webSocketFactory ?? defaultWebSocketFactory
    const configuredMaxBuffer = options.maxBufferedStateEvents ?? MAX_BUFFERED_STATE_EVENTS
    this.#maxBufferedStateEvents =
      Number.isSafeInteger(configuredMaxBuffer) && configuredMaxBuffer >= 1
        ? configuredMaxBuffer
        : MAX_BUFFERED_STATE_EVENTS
    const configuredMaxTombstones = options.maxDeletionTombstones ?? MAX_DELETION_TOMBSTONES
    this.#maxDeletionTombstones =
      Number.isSafeInteger(configuredMaxTombstones) && configuredMaxTombstones >= 1
        ? configuredMaxTombstones
        : MAX_DELETION_TOMBSTONES
  }

  public getHealth(): HaConnectionHealthSnapshot {
    return Object.freeze({
      state: this.#state,
      isHealthy: this.#state === 'connected',
      ...(this.#haVersion !== undefined ? { haVersion: this.#haVersion } : {}),
      ...(this.#connectedSince !== undefined ? { connectedSince: this.#connectedSince } : {}),
      ...(this.#lastMessageAt !== undefined ? { lastMessageAt: this.#lastMessageAt } : {}),
      ...(this.#lastStateSyncAt !== undefined ? { lastStateSyncAt: this.#lastStateSyncAt } : {}),
      reconnectAttempts: this.#reconnectAttempts,
      cachedEntityCount: this.#stateCache.size,
    })
  }

  public toJSON(): HaConnectionHealthSnapshot {
    return this.getHealth()
  }

  public toString(): string {
    return `ReadOnlyHomeAssistantClient(state=${this.#state})`
  }

  public [NODE_INSPECT_CUSTOM](): string {
    return `ReadOnlyHomeAssistantClient(state=${this.#state}, cached=${String(this.#stateCache.size)})`
  }

  public onStateChanged(listener: (event: HaStateChangeNotification) => void): () => void {
    this.#stateListeners.add(listener)
    return () => {
      this.#stateListeners.delete(listener)
    }
  }

  public onConnectionStateChanged(listener: (state: HaConnectionState) => void): () => void {
    this.#connectionListeners.add(listener)
    return () => {
      this.#connectionListeners.delete(listener)
    }
  }

  public getCachedState(entityId: string): CachedHaEntityState | undefined {
    return this.#stateCache.get(entityId)
  }

  public getAllCachedStates(): readonly CachedHaEntityState[] {
    return Object.freeze(Array.from(this.#stateCache.values()))
  }

  public getLastKnownObservedAt(entityId: string): string | undefined {
    return this.#lastKnownObservedAt.get(entityId)
  }

  /**
   * Normalizes one or more cached garage-door entity states (plus connection
   * health and freshness budget) into the canonical `@secure-home/contracts`
   * `GarageDoorStateOutcome` schema.
   */
  public readGarageDoorState(
    resource: HouseholdResourceRefT,
    entityIds: string | readonly string[],
  ): GarageDoorStateOutcomeT {
    const rawIds = typeof entityIds === 'string' ? [entityIds] : entityIds
    const uniqueIds = Array.from(new Set(rawIds))
    const readings: CachedHaEntityState[] = []
    let missingSensorCount = 0
    const now = this.#now()
    const nowMicros = this.#dateToEpochMicros(now)
    let latestKnownObservedAt: string | undefined
    let latestKnownMicros: bigint | undefined

    for (const entityId of uniqueIds) {
      const cached = this.#stateCache.get(entityId)
      if (cached !== undefined) {
        readings.push(cached)
      } else {
        missingSensorCount += 1
      }
      const priorObservedAt = this.#lastKnownObservedAt.get(entityId)
      if (priorObservedAt !== undefined && nowMicros !== undefined) {
        const parsed = parseIsoUtcMicros(priorObservedAt)
        if (
          parsed !== undefined &&
          !this.#isFutureSkewedMicros(parsed.epochMicros, nowMicros) &&
          (latestKnownMicros === undefined || parsed.epochMicros > latestKnownMicros)
        ) {
          latestKnownMicros = parsed.epochMicros
          latestKnownObservedAt = priorObservedAt
        }
      }
    }

    return normalizeGarageDoorState({
      resource,
      readings,
      connectionState: this.#state,
      maxAgeSeconds: this.#config.maxAgeSeconds,
      maxFutureSkewSeconds: this.#config.maxFutureSkewSeconds,
      now,
      missingSensorCount,
      ...(latestKnownObservedAt !== undefined
        ? { lastKnownObservedAt: latestKnownObservedAt }
        : {}),
    })
  }

  public async connect(): Promise<void> {
    if (this.#state === 'closed') {
      throw new HomeAssistantClientError('CLIENT_CLOSED', 'client has already been closed')
    }
    if (this.#state === 'connected') {
      return
    }
    if (this.#connectPromise !== undefined) {
      return this.#connectPromise
    }

    this.#clearReconnectTimer()
    return this.#runTrackedConnectionAttempt(false)
  }

  public async close(): Promise<void> {
    if (this.#closePromise !== undefined) {
      return this.#closePromise
    }

    const closing = (async () => {
      this.#connectionAttemptId += 1
      this.#setConnectionState('closed')
      this.#clearReconnectTimer()
      this.#clearHeartbeatTimer()
      this.#stateSubscriptionId = undefined
      this.#syncingInitialStates = false
      this.#syncBufferOverflow = false
      this.#bufferedStateEvents.clear()

      const closeError = new HomeAssistantClientError('CLIENT_CLOSED', 'client closed')
      this.#failHandshake(closeError)
      this.#rejectAllPendingCommands(closeError)

      const binding = this.#activeBinding
      this.#activeBinding = undefined
      if (binding !== undefined) {
        await this.#closeSocketCleanly(binding)
      }

      this.#logger.info('home_assistant.closed')
    })()

    this.#closePromise = closing
    return closing
  }

  public async ping(): Promise<void> {
    this.#assertConnectedForPublicCall()
    await this.#sendCommand({ type: 'ping' }, this.#config.heartbeatTimeoutMs)
  }

  public async refreshStates(): Promise<readonly CachedHaEntityState[]> {
    this.#assertConnectedForPublicCall()
    const binding = this.#activeBinding
    const attemptId = this.#connectionAttemptId
    const refreshStartSeq = this.#mutationSeq
    const refreshStartMicros = this.#nowMicros()
    const rawResult = await this.#sendCommand({ type: 'get_states' }, this.#config.requestTimeoutMs)
    if (!this.#isCurrentAttempt(attemptId, binding)) {
      throw new HomeAssistantClientError('CLIENT_CLOSED', 'connection closed during state refresh')
    }
    const parsedStates = parseHaStatesResult(rawResult)
    if (!this.#isCurrentAttempt(attemptId, binding)) {
      throw new HomeAssistantClientError('CLIENT_CLOSED', 'connection closed during state refresh')
    }
    this.#applyStateSnapshot(parsedStates, refreshStartSeq, refreshStartMicros)
    this.#lastStateSyncAt = this.#now().toISOString()
    return this.getAllCachedStates()
  }

  public async getEntityRegistry(): Promise<readonly HaEntityRegistryDisplayEntry[]> {
    this.#assertConnectedForPublicCall()
    const rawResult = await this.#sendCommand(
      { type: 'config/entity_registry/list_for_display' },
      this.#config.requestTimeoutMs,
    )
    return parseHaEntityRegistryDisplayResult(rawResult)
  }

  public async getDeviceRegistry(): Promise<readonly HaDeviceRegistryEntry[]> {
    this.#assertConnectedForPublicCall()
    const rawResult = await this.#sendCommand(
      { type: 'config/device_registry/list' },
      this.#config.requestTimeoutMs,
    )
    return parseHaDeviceRegistryResult(rawResult)
  }

  public async getAreaRegistry(): Promise<readonly HaAreaRegistryEntry[]> {
    this.#assertConnectedForPublicCall()
    const rawResult = await this.#sendCommand(
      { type: 'config/area_registry/list' },
      this.#config.requestTimeoutMs,
    )
    return parseHaAreaRegistryResult(rawResult)
  }

  public async getRegistries(): Promise<HaRegistrySnapshot> {
    this.#assertConnectedForPublicCall()
    const [entities, devices, areas] = await Promise.all([
      this.getEntityRegistry(),
      this.getDeviceRegistry(),
      this.getAreaRegistry(),
    ])
    return Object.freeze({
      entities,
      devices,
      areas,
      fetchedAt: this.#now().toISOString(),
    })
  }

  // -------------------------------------------------------------------------
  // Internal connection, handshake, sync, heartbeat, and reconnect machinery
  // -------------------------------------------------------------------------

  #isClosed(): boolean {
    return this.#state === 'closed'
  }

  #isCurrentAttempt(attemptId: number, binding?: ActiveSocketBindings): boolean {
    return (
      !this.#isClosed() &&
      this.#connectionAttemptId === attemptId &&
      (binding === undefined || this.#activeBinding === binding)
    )
  }

  async #runTrackedConnectionAttempt(isReconnect: boolean): Promise<void> {
    const attemptId = this.#connectionAttemptId + 1
    this.#connectionAttemptId = attemptId
    const attempt = this.#establishConnection(isReconnect, attemptId)
    this.#connectPromise = attempt
    try {
      await attempt
    } finally {
      if (this.#connectPromise === attempt) {
        this.#connectPromise = undefined
      }
    }
  }

  #setConnectionState(next: HaConnectionState): void {
    if (this.#state === next) {
      return
    }
    this.#state = next
    for (const listener of this.#connectionListeners) {
      try {
        listener(next)
      } catch {
        // Isolate observer callback failures from connection state machine.
      }
    }
  }

  #assertConnectedForPublicCall(): void {
    if (this.#state === 'closed') {
      throw new HomeAssistantClientError('CLIENT_CLOSED', 'client is closed')
    }
    if (this.#state !== 'connected' || this.#activeBinding === undefined) {
      throw new HomeAssistantClientError(
        'NOT_CONNECTED',
        `client is not connected (state=${this.#state})`,
      )
    }
  }

  async #establishConnection(isReconnect: boolean, attemptId: number): Promise<void> {
    if (!this.#isCurrentAttempt(attemptId)) {
      throw new HomeAssistantClientError('CLIENT_CLOSED', 'client is closed')
    }

    this.#clearHeartbeatTimer()
    this.#stateSubscriptionId = undefined
    this.#syncingInitialStates = false
    this.#syncBufferOverflow = false
    this.#bufferedStateEvents.clear()

    const supersededError = new HomeAssistantClientError(
      'CONNECTION_LOST',
      'superseded by a newer connection attempt',
    )
    this.#failHandshake(supersededError)
    this.#rejectAllPendingCommands(supersededError)

    if (this.#activeBinding !== undefined) {
      const prior = this.#activeBinding
      this.#activeBinding = undefined
      this.#detachSocketListeners(prior)
      try {
        prior.socket.close(1000, 'replacing_connection')
      } catch {
        // Ignore close errors on stale sockets.
      }
    }

    this.#setConnectionState(isReconnect ? 'reconnecting' : 'connecting')
    this.#logger.info('home_assistant.connecting', {
      reconnect: isReconnect,
      attempt: this.#reconnectAttempts,
    })

    let socket: HaWebSocketLike
    let socketCreationFailure: string | undefined
    try {
      socket = this.#webSocketFactory(this.#url)
    } catch (error) {
      socketCreationFailure = sanitizeHomeAssistantText(
        error instanceof Error ? error.message : String(error),
      )
      socket = undefined as unknown as HaWebSocketLike
    }
    if (socketCreationFailure !== undefined) {
      if (this.#isCurrentAttempt(attemptId) && !isReconnect) {
        this.#setConnectionState('disconnected')
      }
      throw new HomeAssistantClientError(
        'CONNECTION_LOST',
        `failed to open WebSocket transport: ${socketCreationFailure}`,
      )
    }

    const binding = this.#attachSocket(socket)
    this.#activeBinding = binding

    let haVersion: string | undefined
    try {
      haVersion = await this.#runAuthHandshake(binding)
      if (!this.#isCurrentAttempt(attemptId, binding)) {
        throw new HomeAssistantClientError('CLIENT_CLOSED', 'connection aborted during handshake')
      }

      // Subscribe to `state_changed` BEFORE snapshotting `get_states` and
      // buffer incoming events in a bounded per-entity map until snapshot completes.
      const syncStartSeq = this.#mutationSeq
      this.#syncingInitialStates = true
      this.#syncBufferOverflow = false
      this.#bufferedStateEvents.clear()

      const subscribeId = this.#allocateCommandId()
      this.#stateSubscriptionId = subscribeId
      await this.#sendCommandWithId(
        binding,
        {
          id: subscribeId,
          type: 'subscribe_events',
          event_type: 'state_changed',
        },
        this.#config.requestTimeoutMs,
      )

      if (!this.#isCurrentAttempt(attemptId, binding)) {
        throw new HomeAssistantClientError('CLIENT_CLOSED', 'connection closed during initial sync')
      }

      const syncSnapshotStartMicros = this.#nowMicros()
      const rawStates = await this.#sendCommandOnBinding(
        binding,
        { type: 'get_states' },
        this.#config.requestTimeoutMs,
      )

      if (!this.#isCurrentAttempt(attemptId, binding)) {
        throw new HomeAssistantClientError('CLIENT_CLOSED', 'connection closed during initial sync')
      }

      if (this.#syncBufferOverflow) {
        throw new HomeAssistantClientError(
          'PROTOCOL_ERROR',
          'initial state sync event buffer exceeded maximum capacity',
        )
      }

      const parsedStates = parseHaStatesResult(rawStates)
      if (!this.#isCurrentAttempt(attemptId, binding)) {
        throw new HomeAssistantClientError('CLIENT_CLOSED', 'connection closed during initial sync')
      }

      const buffered = Array.from(this.#bufferedStateEvents.values())
      this.#bufferedStateEvents.clear()
      this.#syncingInitialStates = false

      this.#applyStateSnapshot(parsedStates, syncStartSeq, syncSnapshotStartMicros)

      for (const item of buffered) {
        if (!this.#isCurrentAttempt(attemptId, binding)) {
          throw new HomeAssistantClientError(
            'CLIENT_CLOSED',
            'connection closed during initial sync',
          )
        }
        if (item.conflictingStates !== undefined && item.conflictingStates.length >= 2) {
          for (const conflictingState of item.conflictingStates) {
            this.#applyStateChange(item.entityId, conflictingState, item.timeFired, {
              receivedAtMicros: item.receivedAtMicros,
            })
          }
        } else {
          this.#applyStateChange(item.entityId, item.newState, item.timeFired, {
            receivedAtMicros: item.receivedAtMicros,
          })
        }
      }

      if (!this.#isCurrentAttempt(attemptId, binding)) {
        throw new HomeAssistantClientError('CLIENT_CLOSED', 'connection closed during initial sync')
      }

      const nowIso = this.#now().toISOString()
      this.#haVersion = haVersion
      this.#connectedSince = nowIso
      this.#lastStateSyncAt = nowIso
      this.#reconnectAttempts = 0
      this.#setConnectionState('connected')
      this.#scheduleNextHeartbeat(binding)
      this.#logger.info(isReconnect ? 'home_assistant.reconnected' : 'home_assistant.connected', {
        ...(haVersion !== undefined ? { haVersion } : {}),
        cachedEntityCount: this.#stateCache.size,
      })
    } catch (error) {
      const isCurrentGeneration = this.#connectionAttemptId === attemptId
      if (isCurrentGeneration) {
        this.#syncingInitialStates = false
        this.#syncBufferOverflow = false
        this.#bufferedStateEvents.clear()
        this.#stateSubscriptionId = undefined
      }
      if (this.#activeBinding === binding) {
        this.#activeBinding = undefined
        this.#detachSocketListeners(binding)
        try {
          binding.socket.close(1000, 'handshake_failed')
        } catch {
          // Ignore transport close error during cleanup.
        }
      }
      if (isCurrentGeneration) {
        if (error instanceof HomeAssistantAuthenticationError) {
          this.#setConnectionState('auth_failed')
          this.#logger.error('home_assistant.auth.failed', {
            code: error.code,
          })
        } else if (!this.#isClosed() && !isReconnect) {
          this.#setConnectionState('disconnected')
        }
      }
      throw error
    }
  }

  #attachSocket(socket: HaWebSocketLike): ActiveSocketBindings {
    const binding: ActiveSocketBindings = {
      socket,
      onOpen: () => {
        if (this.#activeBinding !== binding) return
        this.#handshakeWaiter?.onOpen()
      },
      onMessage: (event: HaWebSocketMessageEvent) => {
        if (this.#activeBinding !== binding) return
        this.#handleInboundMessage(binding, event.data)
      },
      onClose: (event: HaWebSocketCloseEvent) => {
        if (this.#activeBinding !== binding) return
        this.#handleSocketClosed(binding, event)
      },
      onError: () => {
        if (this.#activeBinding !== binding) return
        this.#logger.warn('home_assistant.transport.error')
      },
    }

    socket.addEventListener('open', binding.onOpen)
    socket.addEventListener('message', binding.onMessage)
    socket.addEventListener('close', binding.onClose)
    socket.addEventListener('error', binding.onError)
    return binding
  }

  #detachSocketListeners(binding: ActiveSocketBindings): void {
    binding.socket.removeEventListener('open', binding.onOpen)
    binding.socket.removeEventListener('message', binding.onMessage)
    binding.socket.removeEventListener('close', binding.onClose)
    binding.socket.removeEventListener('error', binding.onError)
  }

  #closeSocketCleanly(binding: ActiveSocketBindings): Promise<void> {
    this.#detachSocketListeners(binding)
    if (binding.socket.readyState === WS_READY_STATE_CLOSED) {
      return Promise.resolve()
    }
    return new Promise<void>((resolve) => {
      let settled = false
      const finish = (): void => {
        if (settled) return
        settled = true
        clearTimeout(safetyTimer)
        binding.socket.removeEventListener('close', onClose)
        binding.socket.removeEventListener('error', onError)
        resolve()
      }
      const onClose = (): void => {
        finish()
      }
      const onError = (): void => {
        finish()
      }
      const safetyTimer = setTimeout(finish, 250)
      safetyTimer.unref()
      binding.socket.addEventListener('close', onClose)
      binding.socket.addEventListener('error', onError)
      try {
        binding.socket.close(1000, 'client_closed')
      } catch {
        finish()
      }
    })
  }

  #runAuthHandshake(binding: ActiveSocketBindings): Promise<string | undefined> {
    return new Promise<string | undefined>((resolve, reject) => {
      let settled = false
      let connectTimer: ReturnType<typeof setTimeout> | undefined
      let authTimer: ReturnType<typeof setTimeout> | undefined

      const cleanupTimers = (): void => {
        if (connectTimer !== undefined) {
          clearTimeout(connectTimer)
          connectTimer = undefined
        }
        if (authTimer !== undefined) {
          clearTimeout(authTimer)
          authTimer = undefined
        }
      }

      const settleResolve = (haVersion?: string): void => {
        if (settled) return
        settled = true
        cleanupTimers()
        if (this.#handshakeWaiter === waiter) {
          this.#handshakeWaiter = undefined
        }
        resolve(haVersion)
      }

      const settleReject = (error: Error): void => {
        if (settled) return
        settled = true
        cleanupTimers()
        if (this.#handshakeWaiter === waiter) {
          this.#handshakeWaiter = undefined
        }
        reject(error)
      }

      const startAuthTimer = (): void => {
        if (connectTimer !== undefined) {
          clearTimeout(connectTimer)
          connectTimer = undefined
        }
        if (authTimer !== undefined) {
          return
        }
        if (this.#state !== 'closed' && this.#state !== 'reconnecting') {
          this.#setConnectionState('authenticating')
        }
        authTimer = setTimeout(() => {
          settleReject(
            new HomeAssistantClientError(
              'AUTH_TIMEOUT',
              `Home Assistant authentication handshake timed out after ${String(this.#config.authTimeoutMs)}ms`,
            ),
          )
        }, this.#config.authTimeoutMs)
        authTimer.unref()
      }

      const waiter: HandshakeWaiter = {
        resolve: settleResolve,
        reject: settleReject,
        onOpen: () => {
          startAuthTimer()
        },
        authSent: false,
      }

      this.#handshakeWaiter = waiter

      if (binding.socket.readyState === WS_READY_STATE_OPEN) {
        startAuthTimer()
      } else {
        connectTimer = setTimeout(() => {
          settleReject(
            new HomeAssistantClientError(
              'CONNECT_TIMEOUT',
              `Home Assistant WebSocket connect timed out after ${String(this.#config.connectTimeoutMs)}ms`,
            ),
          )
        }, this.#config.connectTimeoutMs)
        connectTimer.unref()
      }
    })
  }

  #failHandshake(error: Error): void {
    const waiter = this.#handshakeWaiter
    if (waiter !== undefined) {
      this.#handshakeWaiter = undefined
      waiter.reject(error)
    }
  }

  async #sendAuthMessage(binding: ActiveSocketBindings): Promise<void> {
    let authValue: string | undefined
    let providerFailed = false

    try {
      const candidate = await this.#credential.getAccessToken()
      authValue = assertValidAccessToken(candidate)
    } catch {
      // Never echo raw provider exception text into logs or thrown errors in
      // case an external credential provider includes secret material directly.
      providerFailed = true
    }

    if (providerFailed || authValue === undefined) {
      this.#failHandshake(
        new HomeAssistantAuthenticationError(
          'credential provider failed to supply a valid access token',
        ),
      )
      return
    }

    if (this.#state === 'closed' || this.#activeBinding !== binding) {
      return
    }

    let sendFailure: string | undefined
    try {
      this.#sendValidatedFrame(binding.socket, {
        type: 'auth',
        access_token: authValue,
      })
    } catch (error) {
      sendFailure = sanitizeHomeAssistantText(
        error instanceof Error ? error.message : String(error),
        authValue,
      )
    }

    if (sendFailure !== undefined) {
      this.#failHandshake(
        new HomeAssistantClientError(
          'CONNECTION_LOST',
          `failed to transmit auth handshake frame: ${sendFailure}`,
        ),
      )
    }
  }

  #handleInboundMessage(binding: ActiveSocketBindings, rawData: unknown): void {
    if (typeof rawData !== 'string') {
      this.#logger.warn('home_assistant.frame.non_text_ignored')
      return
    }

    this.#lastMessageAt = this.#now().toISOString()

    let frame: HaInboundFrame
    let parseFailure: string | undefined
    try {
      frame = parseHaInboundFrame(rawData)
    } catch (error) {
      parseFailure = sanitizeHomeAssistantText(
        error instanceof Error ? error.message : String(error),
      )
      frame = undefined as unknown as HaInboundFrame
    }

    if (parseFailure !== undefined) {
      this.#logger.warn('home_assistant.frame.invalid', { detail: parseFailure })
      return
    }

    switch (frame.type) {
      case 'auth_required': {
        const waiter = this.#handshakeWaiter
        if (waiter !== undefined && !waiter.authSent) {
          waiter.authSent = true
          waiter.onOpen()
          void this.#sendAuthMessage(binding)
        }
        break
      }
      case 'auth_ok': {
        const waiter = this.#handshakeWaiter
        if (waiter !== undefined) {
          waiter.resolve(frame.ha_version)
        }
        break
      }
      case 'auth_invalid': {
        if (!this.#isClosed()) {
          this.#setConnectionState('auth_failed')
        }
        // Discard untrusted server-supplied auth_invalid message to prevent
        // server-echoed credential leakage into logs or thrown errors.
        this.#failHandshake(
          new HomeAssistantAuthenticationError(
            'Home Assistant rejected authentication credentials',
          ),
        )
        break
      }
      case 'pong': {
        const pending = this.#pendingCommands.get(frame.id)
        if (pending !== undefined && pending.type === 'ping') {
          clearTimeout(pending.timer)
          this.#pendingCommands.delete(frame.id)
          pending.resolve(undefined)
        }
        break
      }
      case 'result': {
        const pending = this.#pendingCommands.get(frame.id)
        if (pending === undefined) {
          break
        }
        clearTimeout(pending.timer)
        this.#pendingCommands.delete(frame.id)
        if (frame.success) {
          pending.resolve(frame.result)
        } else {
          const rawHaCode = frame.error?.code
          const safeHaCode =
            typeof rawHaCode === 'string' && SAFE_HA_ERROR_CODE_PATTERN.test(rawHaCode)
              ? rawHaCode
              : 'unknown_error'
          // Discard untrusted server-supplied error.message to prevent secret echoing.
          pending.reject(
            new HomeAssistantClientError(
              'COMMAND_REJECTED',
              `command "${pending.type}" rejected by Home Assistant (${safeHaCode})`,
              safeHaCode,
            ),
          )
        }
        break
      }
      case 'event': {
        if (this.#stateSubscriptionId === undefined || frame.id !== this.#stateSubscriptionId) {
          break
        }
        const { entity_id: entityId, old_state: oldState, new_state: newState } = frame.event.data
        // Defense-in-depth: never buffer, cache, emit, or tombstone any event
        // whose inner new_state or old_state entity_id disagrees with data.entity_id.
        if (hasMismatchedStateChangedEntityId(entityId, newState, oldState)) {
          this.#logger.warn('home_assistant.event.entity_id_mismatch')
          break
        }
        if (this.#syncingInitialStates) {
          if (this.#syncBufferOverflow) {
            break
          }
          this.#bufferStateEvent(entityId, newState, frame.event.time_fired, oldState)
          break
        }
        this.#applyStateChange(
          entityId,
          newState,
          frame.event.time_fired,
          oldState !== undefined ? { oldState } : undefined,
        )
        break
      }
      case 'ignored_event': {
        if (this.#stateSubscriptionId === undefined) {
          break
        }
        // Omit untrusted server-supplied event_type string from structured logs.
        this.#logger.debug('home_assistant.event.ignored')
        break
      }
    }
  }

  #handleSocketClosed(binding: ActiveSocketBindings, event: HaWebSocketCloseEvent): void {
    this.#detachSocketListeners(binding)
    this.#activeBinding = undefined
    this.#clearHeartbeatTimer()
    this.#stateSubscriptionId = undefined
    this.#syncingInitialStates = false
    this.#syncBufferOverflow = false
    this.#bufferedStateEvents.clear()

    const lossError = new HomeAssistantClientError(
      'CONNECTION_LOST',
      `Home Assistant WebSocket closed (code=${String(event.code ?? 1006)})`,
    )
    this.#failHandshake(lossError)
    this.#rejectAllPendingCommands(lossError)

    if (this.#state === 'closed' || this.#state === 'auth_failed') {
      return
    }

    const wasEstablished = this.#state === 'connected'
    this.#logger.warn('home_assistant.disconnected', {
      code: event.code ?? 1006,
      wasClean: event.wasClean === true,
      wasEstablished,
    })

    if (wasEstablished && this.#config.autoReconnect) {
      this.#scheduleReconnect()
    } else if (this.#state !== 'reconnecting') {
      this.#setConnectionState('disconnected')
    }
  }

  #scheduleNextHeartbeat(binding: ActiveSocketBindings): void {
    this.#clearHeartbeatTimer()
    if (this.#state !== 'connected' || this.#activeBinding !== binding) {
      return
    }
    this.#heartbeatTimer = setTimeout(() => {
      this.#heartbeatTimer = undefined
      if (this.#state !== 'connected' || this.#activeBinding !== binding) {
        return
      }
      void this.#sendCommandOnBinding(binding, { type: 'ping' }, this.#config.heartbeatTimeoutMs)
        .then(() => {
          this.#scheduleNextHeartbeat(binding)
        })
        .catch(() => {
          if (this.#state !== 'connected' || this.#activeBinding !== binding) {
            return
          }
          this.#logger.warn('home_assistant.heartbeat.failed')
          this.#forceDropConnection(binding, 4000, 'heartbeat_timeout')
        })
    }, this.#config.heartbeatIntervalMs)
    this.#heartbeatTimer.unref()
  }

  #forceDropConnection(binding: ActiveSocketBindings, code: number, reason: string): void {
    if (this.#activeBinding !== binding) {
      return
    }
    this.#detachSocketListeners(binding)
    this.#activeBinding = undefined
    this.#clearHeartbeatTimer()
    this.#stateSubscriptionId = undefined
    this.#syncingInitialStates = false
    this.#syncBufferOverflow = false
    this.#bufferedStateEvents.clear()
    this.#rejectAllPendingCommands(
      new HomeAssistantClientError('CONNECTION_LOST', `connection dropped: ${reason}`),
    )
    try {
      binding.socket.close(code, reason)
    } catch {
      // Ignore transport errors while tearing down dead connection.
    }
    if (this.#state !== 'closed' && this.#state !== 'auth_failed') {
      if (this.#config.autoReconnect) {
        this.#scheduleReconnect()
      } else {
        this.#setConnectionState('disconnected')
      }
    }
  }

  #scheduleReconnect(): void {
    this.#clearReconnectTimer()
    if (this.#state === 'closed' || this.#state === 'auth_failed' || !this.#config.autoReconnect) {
      return
    }
    if (
      this.#config.reconnectMaxAttempts !== undefined &&
      this.#reconnectAttempts >= this.#config.reconnectMaxAttempts
    ) {
      this.#setConnectionState('disconnected')
      this.#logger.warn('home_assistant.reconnect.exhausted', {
        attempts: this.#reconnectAttempts,
      })
      return
    }

    const scheduledGeneration = this.#connectionAttemptId
    this.#reconnectAttempts += 1
    const exponent = Math.min(this.#reconnectAttempts - 1, 20)
    const delayMs = Math.min(
      this.#config.reconnectMaxDelayMs,
      this.#config.reconnectBaseDelayMs * 2 ** exponent,
    )
    this.#setConnectionState('reconnecting')
    this.#logger.info('home_assistant.reconnect.scheduled', {
      attempt: this.#reconnectAttempts,
      delayMs,
    })

    this.#reconnectTimer = setTimeout(() => {
      this.#reconnectTimer = undefined
      if (
        this.#isClosed() ||
        this.#state === 'auth_failed' ||
        this.#connectionAttemptId !== scheduledGeneration ||
        this.#connectPromise !== undefined
      ) {
        return
      }
      const expectedAttemptId = this.#connectionAttemptId + 1
      void this.#runTrackedConnectionAttempt(true).catch((error: unknown) => {
        if (
          this.#isClosed() ||
          this.#state === 'auth_failed' ||
          this.#connectionAttemptId !== expectedAttemptId
        ) {
          return
        }
        if (error instanceof HomeAssistantAuthenticationError) {
          this.#setConnectionState('auth_failed')
          return
        }
        this.#logger.warn('home_assistant.reconnect.attempt_failed', {
          attempt: this.#reconnectAttempts,
          detail: sanitizeHomeAssistantText(error instanceof Error ? error.message : String(error)),
        })
        this.#scheduleReconnect()
      })
    }, delayMs)
    this.#reconnectTimer.unref()
  }

  #clearHeartbeatTimer(): void {
    if (this.#heartbeatTimer !== undefined) {
      clearTimeout(this.#heartbeatTimer)
      this.#heartbeatTimer = undefined
    }
  }

  #clearReconnectTimer(): void {
    if (this.#reconnectTimer !== undefined) {
      clearTimeout(this.#reconnectTimer)
      this.#reconnectTimer = undefined
    }
  }

  #allocateCommandId(): number {
    const id = this.#nextCommandId
    this.#nextCommandId += 1
    return id
  }

  #sendCommand(
    command:
      | { readonly type: 'ping' }
      | { readonly type: 'get_states' }
      | { readonly type: 'config/entity_registry/list_for_display' }
      | { readonly type: 'config/device_registry/list' }
      | { readonly type: 'config/area_registry/list' },
    timeoutMs: number,
  ): Promise<unknown> {
    const binding = this.#activeBinding
    if (binding === undefined) {
      return Promise.reject(
        new HomeAssistantClientError('NOT_CONNECTED', 'client has no active WebSocket connection'),
      )
    }
    return this.#sendCommandOnBinding(binding, command, timeoutMs)
  }

  #sendCommandOnBinding(
    binding: ActiveSocketBindings,
    command:
      | { readonly type: 'ping' }
      | { readonly type: 'get_states' }
      | { readonly type: 'config/entity_registry/list_for_display' }
      | { readonly type: 'config/device_registry/list' }
      | { readonly type: 'config/area_registry/list' },
    timeoutMs: number,
  ): Promise<unknown> {
    const id = this.#allocateCommandId()
    return this.#sendCommandWithId(binding, { id, type: command.type }, timeoutMs)
  }

  #sendCommandWithId(
    binding: ActiveSocketBindings,
    message: Exclude<ReadOnlyHaOutboundMessage, { readonly type: 'auth' }>,
    timeoutMs: number,
  ): Promise<unknown> {
    return new Promise<unknown>((resolve, reject) => {
      if (this.#state === 'closed') {
        reject(new HomeAssistantClientError('CLIENT_CLOSED', 'client is closed'))
        return
      }
      if (this.#activeBinding !== binding) {
        reject(new HomeAssistantClientError('NOT_CONNECTED', 'connection is no longer active'))
        return
      }

      const timer = setTimeout(() => {
        this.#pendingCommands.delete(message.id)
        reject(
          new HomeAssistantClientError(
            'REQUEST_TIMEOUT',
            `read-only command "${message.type}" timed out after ${String(timeoutMs)}ms`,
          ),
        )
      }, timeoutMs)
      timer.unref()

      this.#pendingCommands.set(message.id, {
        type: message.type,
        resolve,
        reject,
        timer,
      })

      let sendError: Error | undefined
      try {
        this.#sendValidatedFrame(binding.socket, message)
      } catch (error) {
        sendError =
          error instanceof Error
            ? error
            : new HomeAssistantClientError('CONNECTION_LOST', String(error))
      }

      if (sendError !== undefined) {
        clearTimeout(timer)
        this.#pendingCommands.delete(message.id)
        reject(sendError)
      }
    })
  }

  /**
   * Single wire-egress choke point: every outbound frame is verified against
   * the closed read-only command allowlist both structurally and on the final
   * serialized JSON payload immediately before `socket.send(...)`.
   */
  #sendValidatedFrame(socket: HaWebSocketLike, message: ReadOnlyHaOutboundMessage): void {
    const wireJson = serializeReadOnlyOutboundMessage(message)
    assertReadOnlyOutboundFrame(wireJson)
    socket.send(wireJson)
  }

  #rejectAllPendingCommands(error: Error): void {
    for (const pending of this.#pendingCommands.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.#pendingCommands.clear()
  }

  #dateToEpochMicros(date: Date): bigint | undefined {
    const ms = date.getTime()
    if (!Number.isFinite(ms)) {
      return undefined
    }
    return BigInt(Math.trunc(ms)) * 1_000n
  }

  #nowMicros(): bigint {
    const micros = this.#dateToEpochMicros(this.#now())
    return micros ?? BigInt(Date.now()) * 1_000n
  }

  #microsToIsoMillis(micros: bigint): string {
    const wholeMsBig = micros >= 0n ? micros / 1_000n : (micros - 999n) / 1_000n
    return new Date(Number(wholeMsBig)).toISOString()
  }

  #isFutureSkewedMicros(micros: bigint, nowMicros: bigint): boolean {
    return micros - nowMicros > BigInt(this.#config.maxFutureSkewSeconds) * 1_000_000n
  }

  #recordDeletionTombstone(entityId: string, deletedAtMicros: bigint): void {
    if (this.#lastDeletedAt.has(entityId)) {
      this.#lastDeletedAt.delete(entityId)
    } else if (this.#lastDeletedAt.size >= this.#maxDeletionTombstones) {
      const oldestKey = this.#lastDeletedAt.keys().next().value
      if (oldestKey !== undefined) {
        this.#lastDeletedAt.delete(oldestKey)
      }
    }
    this.#lastDeletedAt.set(entityId, deletedAtMicros)
  }

  #bufferStateEvent(
    entityId: string,
    newState: HaEntityState | null,
    timeFired: string,
    oldState?: HaEntityState | null,
  ): void {
    if (hasMismatchedStateChangedEntityId(entityId, newState, oldState)) {
      return
    }

    const receiptMicros = this.#nowMicros()
    const candFiredParsed = parseIsoUtcMicros(timeFired)
    const candObservedParsed =
      newState !== null ? parseIsoUtcMicros(resolveHaObservedAt(newState)) : candFiredParsed
    const candUpdatedParsed =
      newState !== null ? parseIsoUtcMicros(newState.last_updated) : candFiredParsed
    if (
      candFiredParsed === undefined ||
      candObservedParsed === undefined ||
      candUpdatedParsed === undefined
    ) {
      return
    }

    const candidateMicros = candObservedParsed.epochMicros
    const candidateUpdatedMicros = candUpdatedParsed.epochMicros
    const candidateFiredMicros = candFiredParsed.epochMicros
    const candidateFutureSkewed = this.#isFutureSkewedMicros(candidateMicros, receiptMicros)

    const existing = this.#bufferedStateEvents.get(entityId)
    if (existing === undefined) {
      if (this.#bufferedStateEvents.size >= this.#maxBufferedStateEvents) {
        this.#syncBufferOverflow = true
        this.#bufferedStateEvents.clear()
        this.#logger.error('home_assistant.sync.buffer_overflow', {
          maxEntries: this.#maxBufferedStateEvents,
        })
        this.#rejectAllPendingCommands(
          new HomeAssistantClientError(
            'PROTOCOL_ERROR',
            'initial state sync event buffer exceeded maximum capacity',
          ),
        )
        return
      }
      this.#bufferedStateEvents.set(entityId, {
        entityId,
        newState,
        timeFired,
        receivedAtMicros: receiptMicros,
        untrustedFutureSkewAtReceipt: candidateFutureSkewed,
        ...(!candidateFutureSkewed ? { lastValidMicros: candidateMicros } : {}),
      })
      return
    }

    const existingFiredParsed = parseIsoUtcMicros(existing.timeFired)
    const existingObservedParsed =
      existing.newState !== null
        ? parseIsoUtcMicros(resolveHaObservedAt(existing.newState))
        : existingFiredParsed
    const existingUpdatedParsed =
      existing.newState !== null
        ? parseIsoUtcMicros(existing.newState.last_updated)
        : existingFiredParsed
    if (
      existingFiredParsed === undefined ||
      existingObservedParsed === undefined ||
      existingUpdatedParsed === undefined
    ) {
      return
    }

    const existingMicros = existingObservedParsed.epochMicros
    const existingUpdatedMicros = existingUpdatedParsed.epochMicros
    const existingFiredMicros = existingFiredParsed.epochMicros
    const existingFutureSkewed =
      existing.untrustedFutureSkewAtReceipt ||
      this.#isFutureSkewedMicros(existingMicros, receiptMicros)
    const carriedLastValidMicros = !candidateFutureSkewed
      ? existing.lastValidMicros === undefined || candidateMicros > existing.lastValidMicros
        ? candidateMicros
        : existing.lastValidMicros
      : existing.lastValidMicros

    if (existingFutureSkewed && !candidateFutureSkewed) {
      if (
        existing.newState !== null &&
        newState !== null &&
        candidateMicros === existingMicros &&
        candidateUpdatedMicros === existingUpdatedMicros
      ) {
        return
      }
      if (existing.lastValidMicros !== undefined && candidateMicros < existing.lastValidMicros) {
        return
      }
      this.#bufferedStateEvents.set(entityId, {
        entityId,
        newState,
        timeFired,
        receivedAtMicros: receiptMicros,
        untrustedFutureSkewAtReceipt: false,
        ...(carriedLastValidMicros !== undefined
          ? { lastValidMicros: carriedLastValidMicros }
          : {}),
      })
      return
    }

    const nextBuffered: BufferedStateEvent = {
      entityId,
      newState,
      timeFired,
      receivedAtMicros: receiptMicros,
      untrustedFutureSkewAtReceipt: candidateFutureSkewed,
      ...(carriedLastValidMicros !== undefined ? { lastValidMicros: carriedLastValidMicros } : {}),
    }

    if (existing.newState === null) {
      if (newState === null) {
        if (candidateMicros >= existingMicros) {
          this.#bufferedStateEvents.set(entityId, nextBuffered)
        }
        return
      }
      if (!candidateFutureSkewed && candidateMicros <= existingMicros) {
        return
      }
      if (candidateFutureSkewed && candidateFiredMicros <= existingFiredMicros) {
        return
      }
      this.#bufferedStateEvents.set(entityId, nextBuffered)
      return
    }

    if (newState === null) {
      if (candidateMicros < existingMicros) {
        return
      }
      if (candidateMicros === existingMicros && candidateFiredMicros < existingFiredMicros) {
        return
      }
      this.#bufferedStateEvents.set(entityId, nextBuffered)
      return
    }

    const cmp = compareStateOrder(
      candidateMicros,
      candidateUpdatedMicros,
      candidateFiredMicros,
      existingMicros,
      existingUpdatedMicros,
      existingFiredMicros,
    )
    if (cmp < 0) {
      return
    }
    if (cmp === 0) {
      const priorStates = existing.conflictingStates ?? [existing.newState]
      if (
        existing.conflictingStates !== undefined ||
        areHaEntityStatesConflicting(existing.newState, newState)
      ) {
        const merged = mergeConflictingTieStates(priorStates, newState)
        this.#bufferedStateEvents.set(entityId, {
          ...existing,
          untrustedFutureSkewAtReceipt:
            existing.untrustedFutureSkewAtReceipt || candidateFutureSkewed,
          conflictingStates: merged.states,
          ...(carriedLastValidMicros !== undefined
            ? { lastValidMicros: carriedLastValidMicros }
            : {}),
        })
      }
      return
    }
    this.#bufferedStateEvents.set(entityId, nextBuffered)
  }

  #tryAcceptStateEntry(
    entityId: string,
    candidateState: HaEntityState,
    candidateFiredMicros: bigint | undefined,
    receiptNowMicros: bigint,
    options: { readonly isSnapshot: boolean; readonly refreshStartSeq?: number },
  ): CachedHaEntityState | undefined {
    // Defense-in-depth: never cache a state entry under a mismatched entity_id.
    if (candidateState.entity_id !== entityId) {
      return undefined
    }

    const candObservedAt = resolveHaObservedAt(candidateState)
    const candObservedParsed = parseIsoUtcMicros(candObservedAt)
    const candUpdatedParsed = parseIsoUtcMicros(candidateState.last_updated)
    if (candObservedParsed === undefined || candUpdatedParsed === undefined) {
      return undefined
    }

    const candObservedMicros = candObservedParsed.epochMicros
    const candUpdatedMicros = candUpdatedParsed.epochMicros
    const candFutureSkewed = this.#isFutureSkewedMicros(candObservedMicros, receiptNowMicros)

    // 1. Check deletion / snapshot-omission tombstone so older/equal
    //    pre-deletion or pre-snapshot events cannot resurrect an absent entity.
    const deletedMicros = this.#lastDeletedAt.get(entityId)
    if (
      deletedMicros !== undefined &&
      !this.#isFutureSkewedMicros(deletedMicros, receiptNowMicros)
    ) {
      if (!candFutureSkewed) {
        if (candObservedMicros <= deletedMicros) {
          return undefined
        }
        if (candidateFiredMicros !== undefined && candidateFiredMicros <= deletedMicros) {
          return undefined
        }
      } else {
        if (options.isSnapshot) {
          return undefined
        }
        if (candidateFiredMicros !== undefined && candidateFiredMicros <= deletedMicros) {
          return undefined
        }
      }
    }

    // 2. Check existing cached entry with exact microsecond monotonic ordering,
    //    receipt-time future-skew preservation, and fail-closed exact ties.
    const existing = this.#stateCache.get(entityId)
    const meta = this.#entityMeta.get(entityId)
    if (existing !== undefined && meta !== undefined) {
      const existingUntrustedFuture =
        meta.untrustedFutureSkewAtReceipt ||
        this.#isFutureSkewedMicros(meta.observedMicros, receiptNowMicros)
      const mutatedDuringRefresh =
        options.isSnapshot &&
        options.refreshStartSeq !== undefined &&
        meta.lastMutationSeq > options.refreshStartSeq

      if (existingUntrustedFuture && !candFutureSkewed) {
        // Never allow an identical re-read of a previously future-skewed
        // observation to auto-promote once the local clock catches up.
        if (
          candObservedMicros === meta.observedMicros &&
          candUpdatedMicros === meta.lastUpdatedMicros
        ) {
          return undefined
        }
        // Clock-skew recovery: genuinely distinct valid non-future evidence
        // supersedes an untrusted future-skewed entry unless it predates the
        // last valid watermark.
        if (meta.lastValidObservedMicros !== undefined) {
          const cmp = compareStateOrder(
            candObservedMicros,
            candUpdatedMicros,
            candidateFiredMicros,
            meta.lastValidObservedMicros,
            meta.lastValidLastUpdatedMicros ?? meta.lastValidObservedMicros,
            meta.lastValidEventFiredMicros,
          )
          if (cmp < 0 || (mutatedDuringRefresh && cmp <= 0)) {
            return undefined
          }
        }
      } else if (!existingUntrustedFuture && candFutureSkewed) {
        // Do not let a delayed snapshot or older event overwrite a valid
        // reading with a future-skewed entry.
        if (mutatedDuringRefresh) {
          return undefined
        }
        if (
          candidateFiredMicros !== undefined &&
          meta.eventFiredMicros !== undefined &&
          candidateFiredMicros < meta.eventFiredMicros
        ) {
          return undefined
        }
      } else {
        // Both valid or both future-skewed: enforce strict microsecond ordering.
        if (existingUntrustedFuture && candFutureSkewed && mutatedDuringRefresh) {
          return undefined
        }
        const cmp = compareStateOrder(
          candObservedMicros,
          candUpdatedMicros,
          candidateFiredMicros,
          meta.observedMicros,
          meta.lastUpdatedMicros,
          meta.eventFiredMicros,
        )
        if (cmp < 0 || (mutatedDuringRefresh && cmp <= 0)) {
          return undefined
        }
        if (cmp === 0) {
          const priorStates = existing.conflictingTieStates ?? [existing.state]
          if (
            existing.conflictingTieAtSameInstant === true ||
            areHaEntityStatesConflicting(existing.state, candidateState)
          ) {
            const merged = mergeConflictingTieStates(priorStates, candidateState)
            if (existing.conflictingTieAtSameInstant === true && !merged.changed) {
              return undefined
            }
            this.#mutationSeq += 1
            const conflictedEntry: CachedHaEntityState = Object.freeze({
              state: existing.state,
              observedAt: existing.observedAt,
              receivedAt: this.#microsToIsoMillis(receiptNowMicros),
              untrustedFutureSkewAtReceipt:
                existing.untrustedFutureSkewAtReceipt === true || candFutureSkewed,
              conflictingTieAtSameInstant: true,
              conflictingTieStates: merged.states,
            })
            this.#stateCache.set(entityId, conflictedEntry)
            this.#entityMeta.set(entityId, {
              ...meta,
              lastMutationSeq: this.#mutationSeq,
              untrustedFutureSkewAtReceipt: meta.untrustedFutureSkewAtReceipt || candFutureSkewed,
            })
            return conflictedEntry
          }
          // Identical non-conflicting duplicate at exact same microsecond:
          // leave cache untouched so receipt-time trust metadata is preserved.
          return undefined
        }
      }
    }

    this.#mutationSeq += 1
    const entry: CachedHaEntityState = Object.freeze({
      state: candidateState,
      observedAt: candObservedAt,
      receivedAt: this.#microsToIsoMillis(receiptNowMicros),
      untrustedFutureSkewAtReceipt: candFutureSkewed,
    })
    this.#stateCache.set(entityId, entry)

    const prevValidObservedMicros = meta?.lastValidObservedMicros
    const prevValidLastUpdatedMicros = meta?.lastValidLastUpdatedMicros
    const prevValidEventFiredMicros = meta?.lastValidEventFiredMicros
    const nextMeta: EntityOrderingMeta = {
      lastMutationSeq: this.#mutationSeq,
      observedMicros: candObservedMicros,
      lastUpdatedMicros: candUpdatedMicros,
      untrustedFutureSkewAtReceipt: candFutureSkewed,
      ...(candidateFiredMicros !== undefined ? { eventFiredMicros: candidateFiredMicros } : {}),
      ...(!candFutureSkewed
        ? {
            lastValidObservedMicros: candObservedMicros,
            lastValidLastUpdatedMicros: candUpdatedMicros,
            ...(candidateFiredMicros !== undefined
              ? { lastValidEventFiredMicros: candidateFiredMicros }
              : {}),
          }
        : prevValidObservedMicros !== undefined
          ? {
              lastValidObservedMicros: prevValidObservedMicros,
              ...(prevValidLastUpdatedMicros !== undefined
                ? { lastValidLastUpdatedMicros: prevValidLastUpdatedMicros }
                : {}),
              ...(prevValidEventFiredMicros !== undefined
                ? { lastValidEventFiredMicros: prevValidEventFiredMicros }
                : {}),
            }
          : {}),
    }
    this.#entityMeta.set(entityId, nextMeta)

    if (!candFutureSkewed) {
      this.#lastDeletedAt.delete(entityId)
      if (isKnownPhysicalHaState(candidateState.state)) {
        const prevLastKnown = this.#lastKnownObservedAt.get(entityId)
        const prevLastKnownMicros =
          prevLastKnown !== undefined ? parseIsoUtcMicros(prevLastKnown)?.epochMicros : undefined
        if (prevLastKnownMicros === undefined || candObservedMicros >= prevLastKnownMicros) {
          this.#lastKnownObservedAt.set(entityId, candObservedAt)
        }
      }
    }

    return entry
  }

  #applyStateSnapshot(
    states: readonly HaEntityState[],
    refreshStartSeq: number,
    refreshStartMicros: bigint,
  ): void {
    const nowMicros = this.#nowMicros()
    const clampedRefreshStartMicros =
      refreshStartMicros <= nowMicros ? refreshStartMicros : nowMicros
    const snapshotIds = new Set<string>()

    for (const state of states) {
      snapshotIds.add(state.entity_id)
      this.#tryAcceptStateEntry(state.entity_id, state, undefined, nowMicros, {
        isSnapshot: true,
        refreshStartSeq,
      })
    }

    // Remove entities genuinely absent from the authoritative snapshot only if
    // they were NOT created or updated by a live event while `get_states` was
    // in flight, and record an omission watermark so delayed pre-snapshot
    // events cannot resurrect the absent entity.
    for (const entityId of Array.from(this.#stateCache.keys())) {
      if (snapshotIds.has(entityId)) {
        continue
      }
      const meta = this.#entityMeta.get(entityId)
      if (meta === undefined || meta.lastMutationSeq <= refreshStartSeq) {
        this.#mutationSeq += 1
        this.#stateCache.delete(entityId)
        this.#entityMeta.delete(entityId)

        let omissionWatermarkMicros = clampedRefreshStartMicros
        if (
          meta?.lastValidObservedMicros !== undefined &&
          meta.lastValidObservedMicros > omissionWatermarkMicros
        ) {
          omissionWatermarkMicros = meta.lastValidObservedMicros
        }
        if (
          meta !== undefined &&
          !meta.untrustedFutureSkewAtReceipt &&
          !this.#isFutureSkewedMicros(meta.observedMicros, nowMicros) &&
          meta.observedMicros > omissionWatermarkMicros
        ) {
          omissionWatermarkMicros = meta.observedMicros
        }
        const prevDeletedMicros = this.#lastDeletedAt.get(entityId)
        if (
          prevDeletedMicros !== undefined &&
          !this.#isFutureSkewedMicros(prevDeletedMicros, nowMicros) &&
          prevDeletedMicros > omissionWatermarkMicros
        ) {
          omissionWatermarkMicros = prevDeletedMicros
        }
        this.#recordDeletionTombstone(entityId, omissionWatermarkMicros)
      }
    }
  }

  #applyStateChange(
    entityId: string,
    newState: HaEntityState | null,
    timeFired: string,
    options?: {
      readonly receivedAtMicros?: bigint
      readonly oldState?: HaEntityState | null
    },
  ): void {
    if (hasMismatchedStateChangedEntityId(entityId, newState, options?.oldState)) {
      return
    }

    const receiptNowMicros = options?.receivedAtMicros ?? this.#nowMicros()
    const previous = this.#stateCache.get(entityId)
    let current: CachedHaEntityState | undefined

    if (newState === null) {
      const deletionParsed = parseIsoUtcMicros(timeFired)
      if (deletionParsed === undefined) {
        return
      }
      const deletionMicros = deletionParsed.epochMicros
      const deletionFutureSkewed = this.#isFutureSkewedMicros(deletionMicros, receiptNowMicros)
      const meta = this.#entityMeta.get(entityId)

      if (previous !== undefined && meta !== undefined) {
        const existingUntrustedFuture =
          meta.untrustedFutureSkewAtReceipt ||
          this.#isFutureSkewedMicros(meta.observedMicros, receiptNowMicros)
        if (!existingUntrustedFuture) {
          if (deletionMicros < meta.observedMicros) {
            return
          }
          if (
            deletionMicros === meta.observedMicros &&
            meta.eventFiredMicros !== undefined &&
            deletionMicros < meta.eventFiredMicros
          ) {
            return
          }
        } else if (!deletionFutureSkewed) {
          if (
            meta.lastValidObservedMicros !== undefined &&
            deletionMicros < meta.lastValidObservedMicros
          ) {
            return
          }
        } else if (deletionMicros < meta.observedMicros) {
          return
        }
      }

      const prevDeletedMicros = this.#lastDeletedAt.get(entityId)
      if (
        previous === undefined &&
        prevDeletedMicros !== undefined &&
        deletionMicros <= prevDeletedMicros
      ) {
        return
      }

      this.#mutationSeq += 1
      this.#stateCache.delete(entityId)
      this.#entityMeta.delete(entityId)

      let clampedTombstoneMicros: bigint
      if (deletionFutureSkewed) {
        clampedTombstoneMicros = receiptNowMicros
        if (
          meta?.lastValidObservedMicros !== undefined &&
          meta.lastValidObservedMicros > clampedTombstoneMicros
        ) {
          clampedTombstoneMicros = meta.lastValidObservedMicros
        }
        if (prevDeletedMicros !== undefined && prevDeletedMicros > clampedTombstoneMicros) {
          clampedTombstoneMicros = prevDeletedMicros
        }
      } else {
        clampedTombstoneMicros =
          prevDeletedMicros !== undefined && prevDeletedMicros > deletionMicros
            ? prevDeletedMicros
            : deletionMicros
      }
      this.#recordDeletionTombstone(entityId, clampedTombstoneMicros)
    } else {
      const candidateFiredParsed = parseIsoUtcMicros(timeFired)
      current = this.#tryAcceptStateEntry(
        entityId,
        newState,
        candidateFiredParsed?.epochMicros,
        receiptNowMicros,
        { isSnapshot: false },
      )
      if (current === undefined) {
        return
      }
    }

    const notification: HaStateChangeNotification = Object.freeze({
      entityId,
      ...(previous !== undefined ? { previous } : {}),
      ...(current !== undefined ? { current } : {}),
      timeFired,
    })

    for (const listener of this.#stateListeners) {
      try {
        listener(notification)
      } catch {
        // Isolate listener failures so state updates continue reliably.
      }
    }
  }
}
