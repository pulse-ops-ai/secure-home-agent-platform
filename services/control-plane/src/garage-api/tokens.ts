/**
 * DI tokens, canonical RFC 9457 exception wrapper, per-request AsyncLocalStorage
 * audit trace correlation registry, and read-only substrate spy instrumentation
 * for the governed `GET /v1/garage/doors/{doorId}/state` module (Issue #35).
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { HttpException } from '@nestjs/common'
import {
  ProblemDetails,
  type GarageDoorStateOutcomeT,
  type HouseholdResourceRefT,
  type ProblemDetailsT,
} from '@secure-home/contracts'

import {
  type AuditRecordResult,
  type HouseholdAuditEventFactory,
  type HouseholdAuditSink,
  type HouseholdAuditTrace,
} from '../audit/index.js'
import {
  type AuthorizationAuditEntry,
  type AuthorizationAuditRecorder,
  createHouseholdAuditSinkAuthorizationRecorder,
} from '../authorization/index.js'
import {
  type CachedHaEntityState,
  type HaConnectionHealthSnapshot,
} from '../home-assistant/index.js'
import { type GarageDoorSubstrateReader } from '../household-state/index.js'

/**
 * Explicit Symbol DI tokens for the governed garage-door API module.
 */
export const GARAGE_API_TOKENS = Object.freeze({
  garageDoorStateService: Symbol('CONTROL_PLANE_GARAGE_API_STATE_SERVICE'),
  traceRegistry: Symbol('CONTROL_PLANE_GARAGE_API_AUDIT_TRACE_REGISTRY'),
  auditEventFactory: Symbol('CONTROL_PLANE_GARAGE_API_AUDIT_EVENT_FACTORY'),
  clock: Symbol('CONTROL_PLANE_GARAGE_API_CLOCK'),
  agentProvenanceResolver: Symbol('CONTROL_PLANE_GARAGE_API_AGENT_PROVENANCE_RESOLVER'),
})

/**
 * HTTP exception carrying a strictly validated `@secure-home/contracts`
 * RFC 9457 `ProblemDetails` document (400, 401, 403, 404, 503, 500).
 * Handled uniformly by `ProblemDetailsFilter`.
 */
export class GarageApiProblemException extends HttpException {
  public readonly problem: ProblemDetailsT

  public constructor(problem: ProblemDetailsT) {
    const validated = Object.freeze(ProblemDetails.parse(problem))
    super(validated, validated.status)
    this.name = 'GarageApiProblemException'
    this.problem = validated
  }
}

interface ActiveRequestAuditState {
  readonly trace: HouseholdAuditTrace
  readonly onAuditRecorded: (result: AuditRecordResult) => void
  authzRecorded: boolean
}

export interface RunWithTraceResult<T> {
  readonly value: T
  readonly authzRecorded: boolean
}

/**
 * `AsyncLocalStorage`-backed per-request `HouseholdAuditTrace` registry so
 * concurrent requests sharing identical caller-supplied `x-request-id` headers
 * remain strictly isolated with zero cross-request bleed, zero HTTP 500 trace
 * collisions, and zero duplicate `household.authz.decided` events.
 */
export class GarageApiAuditTraceRegistry {
  readonly #storage = new AsyncLocalStorage<ActiveRequestAuditState>()

  public async runWithTrace<T>(
    trace: HouseholdAuditTrace,
    onAuditRecorded: (result: AuditRecordResult) => void,
    fn: () => Promise<T>,
  ): Promise<RunWithTraceResult<T>> {
    const state: ActiveRequestAuditState = {
      trace,
      onAuditRecorded,
      authzRecorded: false,
    }
    const value = await this.#storage.run(state, fn)
    return Object.freeze({
      value,
      authzRecorded: state.authzRecorded,
    })
  }

  public getTrace(requestId: string): HouseholdAuditTrace | undefined {
    const state = this.#storage.getStore()
    if (state === undefined || state.trace.requestId !== requestId) {
      return undefined
    }
    return state.trace
  }

  public notifyAuthzRecorded(requestId: string, result: AuditRecordResult): void {
    const state = this.#storage.getStore()
    if (state === undefined || state.trace.requestId !== requestId) {
      return
    }
    state.authzRecorded = true
    state.onAuditRecorded(result)
  }
}

export interface CreateGarageApiAuthorizationAuditRecorderOptions {
  readonly auditEventFactory?: HouseholdAuditEventFactory
}

/**
 * Composes `#33`'s `createHouseholdAuditSinkAuthorizationRecorder` with
 * `GarageApiAuditTraceRegistry` so every `HouseholdAuthorizationPort` decision
 * is chained directly onto the active HTTP request's `HouseholdAuditTrace`,
 * reports `audit.buffered` back to the response envelope, and propagates
 * `AuditBufferOverflowError` / `AuditSinkUnavailableError` fail-closed.
 */
export function createGarageApiAuthorizationAuditRecorder(
  auditSink: HouseholdAuditSink,
  traceRegistry: GarageApiAuditTraceRegistry,
  options: CreateGarageApiAuthorizationAuditRecorderOptions = {},
): AuthorizationAuditRecorder {
  return createHouseholdAuditSinkAuthorizationRecorder(auditSink, {
    ...(options.auditEventFactory !== undefined ? { factory: options.auditEventFactory } : {}),
    trace: (entry: AuthorizationAuditEntry) => traceRegistry.getTrace(entry.requestId),
    onRecorded: (result: AuditRecordResult, entry: AuthorizationAuditEntry) => {
      traceRegistry.notifyAuthzRecorded(entry.requestId, result)
    },
  })
}

export interface SubstrateReadMetricsSnapshot {
  readonly getHealthCalls: number
  readonly getCachedStateCalls: number
  readonly readGarageDoorStateCalls: number
  readonly totalStateReadCalls: number
  readonly readSubstrateEntityIds: readonly string[]
}

/**
 * Read-only instrumentation wrapper around any `GarageDoorSubstrateReader`
 * (`ReadOnlyHomeAssistantClient`) for asserting zero substrate access on
 * denied/unauthenticated/invalid/authz-unavailable requests and verifying exact
 * canonical entity scoping on permitted reads.
 */
export class CountingGarageDoorSubstrateReader implements GarageDoorSubstrateReader {
  readonly #inner: GarageDoorSubstrateReader
  #getHealthCalls = 0
  #getCachedStateCalls = 0
  #readGarageDoorStateCalls = 0
  readonly #readSubstrateEntityIds: string[] = []

  public constructor(inner: GarageDoorSubstrateReader) {
    this.#inner = inner
  }

  public getHealth(): HaConnectionHealthSnapshot {
    this.#getHealthCalls += 1
    return this.#inner.getHealth()
  }

  public getCachedState(entityId: string): CachedHaEntityState | undefined {
    this.#getCachedStateCalls += 1
    this.#readSubstrateEntityIds.push(entityId)
    return this.#inner.getCachedState(entityId)
  }

  public readGarageDoorState(
    resource: HouseholdResourceRefT,
    entityIds: string | readonly string[],
  ): GarageDoorStateOutcomeT {
    this.#readGarageDoorStateCalls += 1
    const list = typeof entityIds === 'string' ? [entityIds] : entityIds
    for (const id of list) {
      this.#readSubstrateEntityIds.push(id)
    }
    return this.#inner.readGarageDoorState(resource, entityIds)
  }

  public getMetrics(): SubstrateReadMetricsSnapshot {
    return Object.freeze({
      getHealthCalls: this.#getHealthCalls,
      getCachedStateCalls: this.#getCachedStateCalls,
      readGarageDoorStateCalls: this.#readGarageDoorStateCalls,
      totalStateReadCalls: this.#getCachedStateCalls + this.#readGarageDoorStateCalls,
      readSubstrateEntityIds: Object.freeze([...this.#readSubstrateEntityIds]),
    })
  }

  public reset(): void {
    this.#getHealthCalls = 0
    this.#getCachedStateCalls = 0
    this.#readGarageDoorStateCalls = 0
    this.#readSubstrateEntityIds.length = 0
  }
}
