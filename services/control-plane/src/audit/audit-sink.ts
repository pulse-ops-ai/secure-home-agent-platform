/**
 * Household audit sink boundary and local VPS-outage buffering ports/adapters
 * (Issue #34, ADR-0004, ADR-0009, ADR-0012 §14).
 *
 * Pure in-memory/test implementations only — durable persistence awaits U11.
 * Every adapter enforces contract validation + redaction-by-construction before
 * accepting an event, preserves FIFO ordering on outage recovery without
 * duplicates, surfaces explicit `audit.buffered` warnings during degradation,
 * and fails closed with `AuditBufferOverflowError` rather than ever silently
 * dropping audit events.
 */
import { Injectable } from '@nestjs/common'
import { type OutageModeT, type ResponseWarningT } from '@secure-home/contracts'
import { createWarning } from '@secure-home/errors'
import { type HouseholdAuditEventT } from '@secure-home/events'

import { validateHouseholdAuditEvent } from './audit-events.js'
import { sanitizeAuditLabel } from './audit-redaction.js'

export const DEFAULT_LOCAL_AUDIT_BUFFER_CAPACITY = 256
export const DEFAULT_AUDIT_SINK_DEPENDENCY = 'audit-primary-sink'

export type AuditSinkHealthState = 'healthy' | 'degraded_buffering' | 'unavailable'

export type AuditSinkDurability = 'ephemeral_in_memory' | 'buffered_local_outage_memory'

export interface AuditSinkHealth {
  readonly status: AuditSinkHealthState
  readonly durability: AuditSinkDurability
  readonly primaryAvailable: boolean
  readonly bufferedCount: number
  readonly bufferCapacity?: number
  readonly unavailableDependency?: string
  readonly warning?: ResponseWarningT
}

export type AuditRecordResult =
  | {
      readonly status: 'recorded'
      readonly event: HouseholdAuditEventT
      readonly deduplicated: boolean
    }
  | {
      readonly status: 'buffered'
      readonly event: HouseholdAuditEventT
      readonly warning: 'audit.buffered'
      readonly responseWarning: ResponseWarningT
      readonly bufferedCount: number
      readonly bufferCapacity: number
      readonly unavailableDependency: string
    }

export interface LocalAuditBufferStatus {
  readonly bufferedCount: number
  readonly maxCapacity: number
  readonly remainingCapacity: number
  readonly isFull: boolean
  readonly oldestOccurredAt?: string
  readonly warning?: ResponseWarningT
}

export interface AuditBufferEnqueueResult {
  readonly status: 'buffered'
  readonly event: HouseholdAuditEventT
  readonly warning: 'audit.buffered'
  readonly responseWarning: ResponseWarningT
  readonly bufferedCount: number
  readonly bufferCapacity: number
  readonly deduplicated: boolean
}

export interface AuditBufferDrainResult {
  readonly flushedCount: number
  readonly remainingCount: number
  readonly flushedEventIds: readonly string[]
  readonly stoppedByOutage: boolean
  readonly outageDependency?: string
}

export class AuditSinkUnavailableError extends Error {
  public readonly dependency: string
  public readonly outageMode?: OutageModeT

  public constructor(
    dependency: string = DEFAULT_AUDIT_SINK_DEPENDENCY,
    detail = 'Primary household audit sink is temporarily unavailable.',
    outageMode?: OutageModeT,
    options?: { cause?: unknown },
  ) {
    const safeDependency = sanitizeAuditLabel(dependency) || DEFAULT_AUDIT_SINK_DEPENDENCY
    const safeDetail = sanitizeAuditLabel(detail) || 'Primary audit sink unavailable.'
    super(`Audit sink unavailable (${safeDependency}): ${safeDetail}`, options)
    this.name = 'AuditSinkUnavailableError'
    this.dependency = safeDependency
    if (outageMode !== undefined) {
      this.outageMode = outageMode
    }
  }
}

export interface AuditBufferOverflowDetails {
  readonly capacity: number
  readonly currentSize: number
  readonly eventId: string
  readonly dependency: string
}

/**
 * Fail-closed overflow error raised when the local VPS-outage audit buffer is
 * at capacity. Audit records are NEVER silently evicted or discarded.
 */
export class AuditBufferOverflowError extends Error {
  public readonly capacity: number
  public readonly currentSize: number
  public readonly eventId: string
  public readonly dependency: string

  public constructor(details: AuditBufferOverflowDetails, options?: { cause?: unknown }) {
    const safeDependency = sanitizeAuditLabel(details.dependency) || DEFAULT_AUDIT_SINK_DEPENDENCY
    super(
      `Local audit outage buffer full (${String(details.currentSize)}/${String(details.capacity)}) ` +
        `while ${safeDependency} is unavailable; refusing to drop audit event ${details.eventId}.`,
      options,
    )
    this.name = 'AuditBufferOverflowError'
    this.capacity = details.capacity
    this.currentSize = details.currentSize
    this.eventId = details.eventId
    this.dependency = safeDependency
  }
}

export function createAuditBufferedWarning(
  dependency: string,
  bufferedCount: number,
  bufferCapacity: number,
): ResponseWarningT {
  const safeDependency = sanitizeAuditLabel(dependency) || DEFAULT_AUDIT_SINK_DEPENDENCY
  return createWarning({
    code: 'audit.buffered',
    dependency: safeDependency,
    message:
      `Audit events are buffered locally (${String(bufferedCount)}/${String(bufferCapacity)}) ` +
      `while ${safeDependency} is unavailable.`,
  })
}

/**
 * Port for emitting and querying typed, contract-validated household audit
 * events. Durable persistence adapters will implement this boundary once U11
 * selects the persistence toolkit.
 */
export interface HouseholdAuditSink {
  record(event: HouseholdAuditEventT): Promise<AuditRecordResult>
  queryByCorrelationId(correlationId: string): Promise<readonly HouseholdAuditEventT[]>
  getHealth(): Promise<AuditSinkHealth>
}

/**
 * Local bounded FIFO outage buffer port used when the primary VPS/remote
 * audit sink is temporarily unreachable (ADR-0009, Issue #34).
 */
export interface LocalAuditBuffer {
  readonly maxCapacity: number
  enqueue(event: HouseholdAuditEventT): Promise<AuditBufferEnqueueResult>
  peekBatch(limit?: number): Promise<readonly HouseholdAuditEventT[]>
  acknowledge(eventIds: readonly string[]): Promise<number>
  getStatus(): Promise<LocalAuditBufferStatus>
  drainTo(targetSink: HouseholdAuditSink, batchSize?: number): Promise<AuditBufferDrainResult>
  queryByCorrelationId(correlationId: string): Promise<readonly HouseholdAuditEventT[]>
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function compareEventOrder(
  a: { readonly event: HouseholdAuditEventT; readonly index: number },
  b: { readonly event: HouseholdAuditEventT; readonly index: number },
): number {
  const aMs = Date.parse(a.event.occurred_at)
  const bMs = Date.parse(b.event.occurred_at)
  if (!Number.isNaN(aMs) && !Number.isNaN(bMs) && aMs !== bMs) {
    return aMs - bMs
  }
  const timeCmp = compareCodeUnits(a.event.occurred_at, b.event.occurred_at)
  if (timeCmp !== 0) {
    return timeCmp
  }
  if (a.index !== b.index) {
    return a.index - b.index
  }
  return compareCodeUnits(a.event.event_id, b.event.event_id)
}

/**
 * Deterministically orders a set of correlated audit events into causal order
 * (`causation_id` parents always precede their children), breaking ties by
 * UTC timestamp, arrival index, and `event_id`. Uses prototype-safe `Map`s.
 */
export function orderAuditTrace(
  events: readonly HouseholdAuditEventT[],
): readonly HouseholdAuditEventT[] {
  if (events.length <= 1) {
    return [...events]
  }

  interface TraceNode {
    readonly event: HouseholdAuditEventT
    readonly index: number
  }

  const nodesById = new Map<string, TraceNode>()
  const uniqueNodes: TraceNode[] = []
  for (let i = 0; i < events.length; i += 1) {
    const event = events[i]
    if (event === undefined || nodesById.has(event.event_id)) {
      continue
    }
    const node: TraceNode = { event, index: i }
    nodesById.set(event.event_id, node)
    uniqueNodes.push(node)
  }

  const childrenByParent = new Map<string, TraceNode[]>()
  const inDegree = new Map<string, number>()

  for (const node of uniqueNodes) {
    inDegree.set(node.event.event_id, 0)
  }

  for (const node of uniqueNodes) {
    const parentId = node.event.causation_id
    if (parentId !== undefined && parentId !== node.event.event_id && nodesById.has(parentId)) {
      inDegree.set(node.event.event_id, (inDegree.get(node.event.event_id) ?? 0) + 1)
      const list = childrenByParent.get(parentId)
      if (list !== undefined) {
        list.push(node)
      } else {
        childrenByParent.set(parentId, [node])
      }
    }
  }

  const ready: TraceNode[] = uniqueNodes
    .filter((node) => (inDegree.get(node.event.event_id) ?? 0) === 0)
    .sort(compareEventOrder)

  const ordered: HouseholdAuditEventT[] = []
  const emitted = new Set<string>()

  while (ready.length > 0) {
    const next = ready.shift()
    if (next === undefined) {
      break
    }
    ordered.push(next.event)
    emitted.add(next.event.event_id)

    const children = childrenByParent.get(next.event.event_id)
    if (children !== undefined) {
      let added = false
      for (const child of children) {
        const remaining = (inDegree.get(child.event.event_id) ?? 1) - 1
        inDegree.set(child.event.event_id, remaining)
        if (remaining === 0) {
          ready.push(child)
          added = true
        }
      }
      if (added) {
        ready.sort(compareEventOrder)
      }
    }
  }

  if (ordered.length < uniqueNodes.length) {
    const remaining = uniqueNodes
      .filter((node) => !emitted.has(node.event.event_id))
      .sort(compareEventOrder)
    for (const node of remaining) {
      ordered.push(node.event)
    }
  }

  return ordered
}

export interface InMemoryHouseholdAuditSinkOptions {
  readonly dependencyName?: string
  readonly initialUnavailable?: boolean
  readonly initialOutageMode?: OutageModeT
}

/**
 * Pure in-memory `HouseholdAuditSink` with deterministic simulated outage
 * toggles, idempotent `event_id` deduplication, and causally ordered
 * `getTrace(correlationId)` lookup.
 */
@Injectable()
export class InMemoryHouseholdAuditSink implements HouseholdAuditSink {
  private readonly dependencyName: string
  private readonly events: HouseholdAuditEventT[] = []
  private readonly eventsById = new Map<string, HouseholdAuditEventT>()
  private readonly eventsByCorrelation = new Map<string, HouseholdAuditEventT[]>()
  private unavailable: boolean
  private outageReason: string
  private outageMode: OutageModeT | undefined

  public constructor(options: InMemoryHouseholdAuditSinkOptions = {}) {
    this.dependencyName =
      options.dependencyName !== undefined
        ? sanitizeAuditLabel(options.dependencyName) || DEFAULT_AUDIT_SINK_DEPENDENCY
        : DEFAULT_AUDIT_SINK_DEPENDENCY
    this.unavailable = options.initialUnavailable ?? false
    this.outageReason = 'Simulated audit sink outage.'
    this.outageMode = options.initialOutageMode
  }

  public simulateOutage(
    reason = 'Primary audit sink unreachable.',
    outageMode?: OutageModeT,
  ): void {
    this.unavailable = true
    this.outageReason = sanitizeAuditLabel(reason) || 'Primary audit sink unreachable.'
    this.outageMode = outageMode
  }

  public restore(): void {
    this.unavailable = false
    this.outageMode = undefined
  }

  public setOutage(
    unavailable: boolean,
    options?: { readonly reason?: string; readonly outageMode?: OutageModeT },
  ): void {
    if (unavailable) {
      this.simulateOutage(options?.reason, options?.outageMode)
    } else {
      this.restore()
    }
  }

  public isUnavailable(): boolean {
    return this.unavailable
  }

  public async record(event: HouseholdAuditEventT): Promise<AuditRecordResult> {
    const validated = validateHouseholdAuditEvent(event)
    if (this.unavailable) {
      throw new AuditSinkUnavailableError(this.dependencyName, this.outageReason, this.outageMode)
    }

    const existing = this.eventsById.get(validated.event_id)
    if (existing !== undefined) {
      return Object.freeze({
        status: 'recorded' as const,
        event: existing,
        deduplicated: true,
      })
    }

    this.events.push(validated)
    this.eventsById.set(validated.event_id, validated)
    const bucket = this.eventsByCorrelation.get(validated.correlation_id)
    if (bucket !== undefined) {
      bucket.push(validated)
    } else {
      this.eventsByCorrelation.set(validated.correlation_id, [validated])
    }

    return Object.freeze({
      status: 'recorded' as const,
      event: validated,
      deduplicated: false,
    })
  }

  public getTrace(correlationId: string): readonly HouseholdAuditEventT[] {
    const matched = this.eventsByCorrelation.get(correlationId)
    if (matched === undefined || matched.length === 0) {
      return []
    }
    return orderAuditTrace(matched)
  }

  public queryByCorrelationId(correlationId: string): Promise<readonly HouseholdAuditEventT[]> {
    if (this.unavailable) {
      return Promise.reject(
        new AuditSinkUnavailableError(this.dependencyName, this.outageReason, this.outageMode),
      )
    }
    return Promise.resolve(this.getTrace(correlationId))
  }

  public listAll(): readonly HouseholdAuditEventT[] {
    return [...this.events]
  }

  public getHealth(): Promise<AuditSinkHealth> {
    if (this.unavailable) {
      return Promise.resolve(
        Object.freeze({
          status: 'unavailable' as const,
          durability: 'ephemeral_in_memory' as const,
          primaryAvailable: false,
          bufferedCount: 0,
          unavailableDependency: this.dependencyName,
        }),
      )
    }
    return Promise.resolve(
      Object.freeze({
        status: 'healthy' as const,
        durability: 'ephemeral_in_memory' as const,
        primaryAvailable: true,
        bufferedCount: 0,
      }),
    )
  }
}

export interface InMemoryAuditBufferOptions {
  readonly maxCapacity?: number
  readonly dependencyName?: string
}

/**
 * Deterministic bounded FIFO in-memory implementation of `LocalAuditBuffer`.
 *
 * Fails closed with `AuditBufferOverflowError` when full (never silently
 * evicting or dropping events), surfaces explicit `audit.buffered` warnings,
 * and replays events in exact FIFO order via `drainTo()` / `flush()`.
 */
@Injectable()
export class InMemoryAuditBuffer implements LocalAuditBuffer {
  public readonly maxCapacity: number
  private readonly dependencyName: string
  private readonly queue: HouseholdAuditEventT[] = []
  private readonly bufferedById = new Map<string, HouseholdAuditEventT>()
  private drainChain: Promise<unknown> = Promise.resolve()

  public constructor(options: InMemoryAuditBufferOptions = {}) {
    const capacity = options.maxCapacity ?? DEFAULT_LOCAL_AUDIT_BUFFER_CAPACITY
    if (!Number.isSafeInteger(capacity) || capacity <= 0) {
      throw new RangeError('InMemoryAuditBuffer maxCapacity must be a positive safe integer.')
    }
    this.maxCapacity = capacity
    this.dependencyName =
      options.dependencyName !== undefined
        ? sanitizeAuditLabel(options.dependencyName) || DEFAULT_AUDIT_SINK_DEPENDENCY
        : DEFAULT_AUDIT_SINK_DEPENDENCY
  }

  public async enqueue(event: HouseholdAuditEventT): Promise<AuditBufferEnqueueResult> {
    const validated = validateHouseholdAuditEvent(event)

    const existing = this.bufferedById.get(validated.event_id)
    if (existing !== undefined) {
      return Object.freeze({
        status: 'buffered' as const,
        event: existing,
        warning: 'audit.buffered' as const,
        responseWarning: createAuditBufferedWarning(
          this.dependencyName,
          this.queue.length,
          this.maxCapacity,
        ),
        bufferedCount: this.queue.length,
        bufferCapacity: this.maxCapacity,
        deduplicated: true,
      })
    }

    if (this.queue.length >= this.maxCapacity) {
      throw new AuditBufferOverflowError({
        capacity: this.maxCapacity,
        currentSize: this.queue.length,
        eventId: validated.event_id,
        dependency: this.dependencyName,
      })
    }

    this.queue.push(validated)
    this.bufferedById.set(validated.event_id, validated)

    return Object.freeze({
      status: 'buffered' as const,
      event: validated,
      warning: 'audit.buffered' as const,
      responseWarning: createAuditBufferedWarning(
        this.dependencyName,
        this.queue.length,
        this.maxCapacity,
      ),
      bufferedCount: this.queue.length,
      bufferCapacity: this.maxCapacity,
      deduplicated: false,
    })
  }

  public peekBatch(limit?: number): Promise<readonly HouseholdAuditEventT[]> {
    if (limit === undefined) {
      return Promise.resolve([...this.queue])
    }
    if (!Number.isSafeInteger(limit) || limit < 0) {
      return Promise.reject(new RangeError('peekBatch limit must be a non-negative safe integer.'))
    }
    if (limit === 0) {
      return Promise.resolve([])
    }
    return Promise.resolve(this.queue.slice(0, limit))
  }

  public acknowledge(eventIds: readonly string[]): Promise<number> {
    if (eventIds.length === 0 || this.queue.length === 0) {
      return Promise.resolve(0)
    }
    const idSet = new Set<string>(eventIds)
    let removed = 0
    const retained: HouseholdAuditEventT[] = []
    for (const item of this.queue) {
      if (idSet.has(item.event_id)) {
        this.bufferedById.delete(item.event_id)
        removed += 1
      } else {
        retained.push(item)
      }
    }
    this.queue.length = 0
    this.queue.push(...retained)
    return Promise.resolve(removed)
  }

  public getStatus(): Promise<LocalAuditBufferStatus> {
    const bufferedCount = this.queue.length
    const oldest = this.queue[0]
    return Promise.resolve(
      Object.freeze({
        bufferedCount,
        maxCapacity: this.maxCapacity,
        remainingCapacity: this.maxCapacity - bufferedCount,
        isFull: bufferedCount >= this.maxCapacity,
        ...(oldest !== undefined ? { oldestOccurredAt: oldest.occurred_at } : {}),
        ...(bufferedCount > 0
          ? {
              warning: createAuditBufferedWarning(
                this.dependencyName,
                bufferedCount,
                this.maxCapacity,
              ),
            }
          : {}),
      }),
    )
  }

  public queryByCorrelationId(correlationId: string): Promise<readonly HouseholdAuditEventT[]> {
    const matched = this.queue.filter((event) => event.correlation_id === correlationId)
    return Promise.resolve(orderAuditTrace(matched))
  }

  private serializeDrain<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.drainChain.then(operation, operation)
    this.drainChain = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  public drainTo(
    targetSink: HouseholdAuditSink,
    batchSize?: number,
  ): Promise<AuditBufferDrainResult> {
    if (batchSize !== undefined && (!Number.isSafeInteger(batchSize) || batchSize <= 0)) {
      return Promise.reject(new RangeError('drainTo batchSize must be a positive safe integer.'))
    }
    return this.serializeDrain(() => this.drainToUnlocked(targetSink, batchSize))
  }

  private async drainToUnlocked(
    targetSink: HouseholdAuditSink,
    batchSize?: number,
  ): Promise<AuditBufferDrainResult> {
    const effectiveBatchSize = batchSize ?? this.maxCapacity
    const flushedEventIds: string[] = []
    let stoppedByOutage = false
    let outageDependency: string | undefined

    while (this.queue.length > 0) {
      const batch = await this.peekBatch(effectiveBatchSize)
      if (batch.length === 0) {
        break
      }

      const batchDelivered: string[] = []
      try {
        for (const event of batch) {
          const result = await targetSink.record(event)
          if (result.status !== 'recorded') {
            stoppedByOutage = true
            outageDependency = result.unavailableDependency
            break
          }
          batchDelivered.push(event.event_id)
          flushedEventIds.push(event.event_id)
        }
      } catch (error: unknown) {
        if (batchDelivered.length > 0) {
          await this.acknowledge(batchDelivered)
        }
        if (error instanceof AuditSinkUnavailableError) {
          stoppedByOutage = true
          outageDependency = error.dependency
          break
        }
        throw error
      }

      if (batchDelivered.length > 0) {
        await this.acknowledge(batchDelivered)
      }
      if (stoppedByOutage) {
        break
      }
    }

    return Object.freeze({
      flushedCount: flushedEventIds.length,
      remainingCount: this.queue.length,
      flushedEventIds: Object.freeze(flushedEventIds),
      stoppedByOutage,
      ...(outageDependency !== undefined ? { outageDependency } : {}),
    })
  }

  public flush(
    targetSink: HouseholdAuditSink,
    batchSize?: number,
  ): Promise<AuditBufferDrainResult> {
    return this.drainTo(targetSink, batchSize)
  }
}

export interface BufferedHouseholdAuditSinkOptions {
  readonly primary: HouseholdAuditSink
  readonly buffer: LocalAuditBuffer
  readonly dependencyName?: string
  readonly flushBatchSize?: number
}

/**
 * Resilient audit sink composing a primary `HouseholdAuditSink` with a bounded
 * local `LocalAuditBuffer` for VPS/WAN outages (Issue #34, ADR-0009).
 *
 * - Records directly when primary is healthy and buffer is empty.
 * - Buffers locally on `AuditSinkUnavailableError`, returning explicit
 *   `{ status: 'buffered', warning: 'audit.buffered', bufferedCount }`.
 * - Fails closed with `AuditBufferOverflowError` if primary is unavailable AND
 *   buffer is full (zero silent audit loss).
 * - Preserves strict FIFO delivery order across outage recovery via
 *   `flushBuffer()` and serialized in-flight operations.
 */
@Injectable()
export class BufferedHouseholdAuditSink implements HouseholdAuditSink {
  private readonly primary: HouseholdAuditSink
  private readonly buffer: LocalAuditBuffer
  private readonly dependencyName: string
  private readonly flushBatchSize: number | undefined
  private operationChain: Promise<unknown> = Promise.resolve()

  public constructor(options: BufferedHouseholdAuditSinkOptions) {
    this.primary = options.primary
    this.buffer = options.buffer
    this.dependencyName =
      options.dependencyName !== undefined
        ? sanitizeAuditLabel(options.dependencyName) || DEFAULT_AUDIT_SINK_DEPENDENCY
        : DEFAULT_AUDIT_SINK_DEPENDENCY
    if (
      options.flushBatchSize !== undefined &&
      (!Number.isSafeInteger(options.flushBatchSize) || options.flushBatchSize <= 0)
    ) {
      throw new RangeError('BufferedHouseholdAuditSink flushBatchSize must be a positive integer.')
    }
    this.flushBatchSize = options.flushBatchSize
  }

  private enqueueSerialized<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.operationChain.then(operation, operation)
    this.operationChain = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  private async bufferEvent(
    validated: HouseholdAuditEventT,
    unavailableDependency: string,
  ): Promise<AuditRecordResult> {
    const enqueued = await this.buffer.enqueue(validated)
    const responseWarning = createAuditBufferedWarning(
      unavailableDependency,
      enqueued.bufferedCount,
      enqueued.bufferCapacity,
    )
    return Object.freeze({
      status: 'buffered' as const,
      event: enqueued.event,
      warning: 'audit.buffered' as const,
      responseWarning,
      bufferedCount: enqueued.bufferedCount,
      bufferCapacity: enqueued.bufferCapacity,
      unavailableDependency,
    })
  }

  public async record(event: HouseholdAuditEventT): Promise<AuditRecordResult> {
    const validated = validateHouseholdAuditEvent(event)
    return this.enqueueSerialized(async (): Promise<AuditRecordResult> => {
      const status = await this.buffer.getStatus()
      if (status.bufferedCount > 0) {
        const drain = await this.buffer.drainTo(this.primary, this.flushBatchSize)
        if (drain.stoppedByOutage || drain.remainingCount > 0) {
          return this.bufferEvent(validated, drain.outageDependency ?? this.dependencyName)
        }
      }

      try {
        const primaryResult = await this.primary.record(validated)
        if (primaryResult.status === 'buffered') {
          return this.bufferEvent(validated, primaryResult.unavailableDependency)
        }
        return primaryResult
      } catch (error: unknown) {
        if (error instanceof AuditSinkUnavailableError) {
          return this.bufferEvent(validated, error.dependency)
        }
        throw error
      }
    })
  }

  public flushBuffer(batchSize?: number): Promise<AuditBufferDrainResult> {
    return this.enqueueSerialized(() =>
      this.buffer.drainTo(this.primary, batchSize ?? this.flushBatchSize),
    )
  }

  public async queryByCorrelationId(
    correlationId: string,
  ): Promise<readonly HouseholdAuditEventT[]> {
    // Query local buffer FIRST and primary sink SECOND so events moving from
    // buffer -> primary during a concurrent `flushBuffer()` cannot be missed:
    // any event acknowledged out of the buffer has already been recorded in
    // primary, and any overlap is deduplicated by `orderAuditTrace`.
    const bufferedEvents = await this.buffer.queryByCorrelationId(correlationId)
    let primaryEvents: readonly HouseholdAuditEventT[] = []
    try {
      primaryEvents = await this.primary.queryByCorrelationId(correlationId)
    } catch (error: unknown) {
      if (!(error instanceof AuditSinkUnavailableError)) {
        throw error
      }
    }
    if (bufferedEvents.length === 0) {
      return orderAuditTrace(primaryEvents)
    }
    if (primaryEvents.length === 0) {
      return orderAuditTrace(bufferedEvents)
    }
    return orderAuditTrace([...primaryEvents, ...bufferedEvents])
  }

  public async getHealth(): Promise<AuditSinkHealth> {
    const [primaryHealth, bufferStatus] = await Promise.all([
      this.primary.getHealth(),
      this.buffer.getStatus(),
    ])
    const dependency = primaryHealth.unavailableDependency ?? this.dependencyName

    if (!primaryHealth.primaryAvailable && bufferStatus.isFull) {
      return Object.freeze({
        status: 'unavailable' as const,
        durability: 'buffered_local_outage_memory' as const,
        primaryAvailable: false,
        bufferedCount: bufferStatus.bufferedCount,
        bufferCapacity: bufferStatus.maxCapacity,
        unavailableDependency: dependency,
        warning: createAuditBufferedWarning(
          dependency,
          bufferStatus.bufferedCount,
          bufferStatus.maxCapacity,
        ),
      })
    }

    if (!primaryHealth.primaryAvailable || bufferStatus.bufferedCount > 0) {
      return Object.freeze({
        status: 'degraded_buffering' as const,
        durability: 'buffered_local_outage_memory' as const,
        primaryAvailable: primaryHealth.primaryAvailable,
        bufferedCount: bufferStatus.bufferedCount,
        bufferCapacity: bufferStatus.maxCapacity,
        ...(!primaryHealth.primaryAvailable ? { unavailableDependency: dependency } : {}),
        warning: createAuditBufferedWarning(
          dependency,
          bufferStatus.bufferedCount,
          bufferStatus.maxCapacity,
        ),
      })
    }

    return Object.freeze({
      status: 'healthy' as const,
      durability: 'buffered_local_outage_memory' as const,
      primaryAvailable: true,
      bufferedCount: 0,
      bufferCapacity: bufferStatus.maxCapacity,
    })
  }
}
