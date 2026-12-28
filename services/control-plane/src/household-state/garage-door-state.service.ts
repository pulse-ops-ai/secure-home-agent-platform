/**
 * Topology-backed, strictly read-only garage-door state service and
 * deterministic non-hallucinating agent wording helper (Issue #31).
 *
 * Composes:
 * - `HouseholdTopologyResolver` (`../topology/index.js`, Issue #30) for exact,
 *   deterministic, zero-fuzzy resolution of household references to canonical
 *   `HouseholdResourceRef`s and bound garage-door substrate entities.
 * - `ReadOnlyHomeAssistantClient` (`../home-assistant/index.js`, Issue #29) via
 *   the narrow read-only `GarageDoorSubstrateReader` seam so raw Home Assistant
 *   WebSocket protocol internals remain strictly isolated behind
 *   `src/home-assistant/index.ts`.
 *
 * Security and correctness invariants:
 * - Zero duplicate normalizer, resolver, or WebSocket abstractions.
 * - Zero actuation paths.
 * - Raw Home Assistant entity IDs (`cover.*`, `binary_sensor.*`) never leak
 *   into user-facing `GarageDoorStateOutcome`, `ResponseWarning`,
 *   `ProblemDetails`, ambiguous candidate lists, or deterministic agent text.
 * - Never confirms a garage door as closed unless `outcome === 'known'`,
 *   `value.position === 'closed'`, and `freshness.status === 'fresh'`.
 */
import {
  CorrelationId,
  GarageDoorStateResourceResponse,
  HOUSEHOLD_STATE_ID,
  HOUSEHOLD_STATE_VERSION,
  HouseholdResourceRef,
  HouseholdStateContract,
  RESPONSE_ENVELOPE_VERSION,
  type CorrelationIdT,
  type GarageDoorStateOutcomeT,
  type GarageDoorStateResourceResponseT,
  type HouseholdResourceRefT,
  type HouseholdStateContractT,
  type PlatformResourceIdT,
  type ProblemDetailsT,
  type ResponseWarningT,
} from '@secure-home/contracts'
import {
  ambiguousStateWarning,
  createProblemDetails,
  createValidationProblem,
  type ProblemCorrelation,
} from '@secure-home/errors'

import {
  buildProblemDetailsForGarageDoorOutcome,
  buildWarningsForGarageDoorOutcome,
  HA_READONLY_ADAPTER_DEPENDENCY,
  type CachedHaEntityState,
  type HaConnectionHealthSnapshot,
  type HaConnectionState,
} from '../home-assistant/index.js'
import {
  HouseholdTopologyResolver,
  PUBLIC_RESOURCE_NOT_FOUND_DETAIL,
  resolutionFailureToProblemDetails,
  SENSITIVITY_RANK,
  toHouseholdResourceRef,
  type EntityRole,
  type HouseholdTopology,
  type TopologyAmbiguousReasonCode,
  type TopologyAmbiguousResult,
  type TopologyDevice,
  type TopologyEntity,
  type TopologyMatchSource,
  type TopologyNotFoundReasonCode,
  type TopologyResolutionCandidate,
} from '../topology/index.js'
import {
  type ConfiguredHouseholdStateBoundaryStatus,
  type HouseholdStateBoundaryPort,
  type HouseholdStateReadOutcome,
  type HouseholdStateReadRequest,
} from './household-state.port.js'

export const GARAGE_DOOR_CAPABILITY_CLASS = 'capability:garage_door' as const

const RAW_SUBSTRATE_ENTITY_ID_RE = /^[a-z][a-z0-9_]*\.[a-z0-9_]+$/

const SUPPORTED_BOUNDARY_RESOURCE_TYPES: ReadonlySet<string> = new Set([
  'garage-door',
  'garage_door',
  GARAGE_DOOR_CAPABILITY_CLASS,
  'device',
  'entity',
])

/**
 * Narrow strictly read-only substrate seam directly satisfied by
 * `ReadOnlyHomeAssistantClient`. Keeps household-state orchestration decoupled
 * from raw Home Assistant WebSocket protocol internals.
 */
export interface GarageDoorSubstrateReader {
  getHealth(): HaConnectionHealthSnapshot
  getCachedState(entityId: string): CachedHaEntityState | undefined
  readGarageDoorState(
    resource: HouseholdResourceRefT,
    entityIds: string | readonly string[],
  ): GarageDoorStateOutcomeT
}

export interface GarageDoorReadQuery {
  readonly reference: string
  readonly home?: string
  readonly area?: string
  readonly correlation?: ProblemCorrelation
  readonly treatStaleAsProblem?: boolean
}

export interface GarageDoorSourceEntityProvenance {
  /** Canonical platform entity identifier (e.g. `entity:garage-main-cover`). */
  readonly entityId: PlatformResourceIdT
  readonly role: EntityRole
  readonly priority: number
  /** Whether the read-only adapter currently holds a cached state for this entity. */
  readonly hasCachedReading: boolean
  /** UTC ISO-8601 observation timestamp when a cached reading is present. */
  readonly observedAt?: string
  /** UTC ISO-8601 receipt timestamp when a cached reading is present. */
  readonly receivedAt?: string
  /**
   * Preserved receipt-time skew flag when the adapter observed `observedAt`
   * exceeding allowable future skew relative to receipt time.
   */
  readonly untrustedFutureSkewAtReceipt?: boolean
  /**
   * Preserved exact-microsecond conflict flag when unorderable states arrived
   * at the same microsecond ordering key.
   */
  readonly conflictingTieAtSameInstant?: boolean
}

/**
 * Internal audit/diagnostic provenance for a topology-backed garage-door read.
 * Captures canonical entity contributors and adapter posture without leaking
 * raw Home Assistant substrate entity IDs into serialized payloads.
 */
export interface GarageDoorInternalProvenance {
  readonly deviceId: PlatformResourceIdT
  readonly primaryEntityId: PlatformResourceIdT
  readonly matchedBy: TopologyMatchSource
  readonly adapterDependency: string
  readonly connectionState: HaConnectionState
  readonly sourceEntities: readonly GarageDoorSourceEntityProvenance[]
  readonly boundSourceCount: number
  readonly missingSourceCount: number
}

/**
 * Provider-neutral canonical candidate surfaced when a household reference
 * ambiguously matches multiple garage doors. Explicitly omits raw substrate
 * entity IDs.
 */
export interface GarageDoorAmbiguousCandidate {
  readonly resource: HouseholdResourceRefT
  readonly name: string
  readonly matchedBy: TopologyMatchSource
  readonly deviceId?: PlatformResourceIdT
  readonly entityId?: PlatformResourceIdT
}

export type GarageDoorAnswerStatus =
  | 'confirmed_closed'
  | 'stale_closed_unconfirmed'
  | 'not_closed'
  | 'unknown'
  | 'unavailable'
  | 'ambiguous'
  | 'topology_ambiguous'
  | 'not_found'

export interface GarageDoorDeterministicAnswer {
  /**
   * Strictly `true` ONLY when `outcome === 'known'`, `position === 'closed'`,
   * and `freshness.status === 'fresh'`. False for stale closed, open/moving/
   * partial, unknown, unavailable, ambiguous, topology_ambiguous, and not_found.
   */
  readonly confirmedClosed: boolean
  readonly status: GarageDoorAnswerStatus
  readonly summary: string
}

export type FormatGarageDoorAnswerInput =
  | {
      readonly kind: 'state'
      readonly deviceName: string
      readonly state: GarageDoorStateOutcomeT
    }
  | {
      readonly kind: 'topology_ambiguous'
      readonly candidates: readonly GarageDoorAmbiguousCandidate[]
    }
  | {
      readonly kind: 'not_found'
      readonly reasonCode: TopologyNotFoundReasonCode
    }

export interface GarageDoorStateResolvedQueryResult {
  readonly kind: 'state'
  readonly contract: HouseholdStateContractT
  readonly state: GarageDoorStateOutcomeT
  readonly deviceName: string
  readonly warnings: readonly ResponseWarningT[]
  readonly problem?: ProblemDetailsT
  readonly provenance: GarageDoorInternalProvenance
  readonly answer: GarageDoorDeterministicAnswer
}

export interface GarageDoorTopologyAmbiguousResult {
  readonly kind: 'topology_ambiguous'
  readonly query: string
  readonly reasonCode: TopologyAmbiguousReasonCode
  readonly candidates: readonly GarageDoorAmbiguousCandidate[]
  readonly warnings: readonly ResponseWarningT[]
  readonly problem: ProblemDetailsT
  readonly answer: GarageDoorDeterministicAnswer
}

export interface GarageDoorNotFoundResult {
  readonly kind: 'not_found'
  readonly query: string
  readonly reasonCode: TopologyNotFoundReasonCode
  readonly warnings: readonly ResponseWarningT[]
  readonly problem: ProblemDetailsT
  readonly answer: GarageDoorDeterministicAnswer
}

export type GarageDoorStateQueryResult =
  GarageDoorStateResolvedQueryResult | GarageDoorTopologyAmbiguousResult | GarageDoorNotFoundResult

export interface GarageDoorStateServiceOptions {
  readonly topology: HouseholdTopology | HouseholdTopologyResolver
  readonly reader: GarageDoorSubstrateReader
}

export interface TopologyBackedHouseholdStateBoundaryOptions extends GarageDoorStateServiceOptions {
  readonly now?: () => Date
}

function isSubstrateShapedQuery(value: string): boolean {
  return RAW_SUBSTRATE_ENTITY_ID_RE.test(value.trim().toLowerCase())
}

function projectCanonicalCandidate(
  candidate: TopologyResolutionCandidate,
): GarageDoorAmbiguousCandidate {
  return Object.freeze({
    resource: candidate.resource,
    name: candidate.name,
    matchedBy: candidate.matched_by,
    ...(candidate.device_id !== undefined ? { deviceId: candidate.device_id } : {}),
    ...(candidate.entity_id !== undefined ? { entityId: candidate.entity_id } : {}),
  })
}

function sanitizeQueryForUserDetail(rawQuery: string): string {
  const trimmed = rawQuery.trim()
  if (trimmed.length === 0 || isSubstrateShapedQuery(trimmed)) {
    return '[redacted reference]'
  }
  return trimmed
}

export interface CanonicalGarageDoorBinding {
  readonly device: TopologyDevice
  readonly resource: HouseholdResourceRefT
  readonly primaryEntity: TopologyEntity
  readonly boundEntities: readonly TopologyEntity[]
}

export type CanonicalGarageDoorLookupResult =
  | {
      readonly outcome: 'bound'
      readonly binding: CanonicalGarageDoorBinding
    }
  | {
      readonly outcome: 'ambiguous'
      readonly device: TopologyDevice
      readonly resource: HouseholdResourceRefT
      readonly reasonCode: 'multiple_primary_entities'
      readonly candidateEntityIds: readonly PlatformResourceIdT[]
    }
  | {
      readonly outcome: 'not_found'
    }

export interface BuildGarageDoorStateResourceResponseMeta {
  readonly requestId: CorrelationIdT
  readonly correlationId: CorrelationIdT
  readonly causationId?: CorrelationIdT
  readonly generatedAt: string
  readonly extraWarnings?: readonly ResponseWarningT[]
}

/**
 * Builds and strictly validates a canonical `v2.0.0` `GarageDoorStateResourceResponse`
 * envelope (`garage.getDoorState`) from a resolved garage-door state query result.
 */
export function buildGarageDoorStateResourceResponse(
  result: GarageDoorStateResolvedQueryResult,
  meta: BuildGarageDoorStateResourceResponseMeta,
): GarageDoorStateResourceResponseT {
  return GarageDoorStateResourceResponse.parse({
    kind: 'resource',
    data: result.state,
    meta: {
      operation_id: 'garage.getDoorState',
      request_id: meta.requestId,
      correlation_id: meta.correlationId,
      ...(meta.causationId !== undefined ? { causation_id: meta.causationId } : {}),
      generated_at: meta.generatedAt,
      schema_version: RESPONSE_ENVELOPE_VERSION,
      warnings: [...result.warnings, ...(meta.extraWarnings ?? [])],
    },
  })
}

function buildTopologyAmbiguousDetail(
  failure: TopologyAmbiguousResult,
  candidates: readonly GarageDoorAmbiguousCandidate[],
): string {
  const safeQuery = sanitizeQueryForUserDetail(failure.query)
  const candidateLabels = candidates.map((c) => `${c.name} (${c.resource.id})`).join(', ')
  if (candidateLabels.length === 0) {
    return `Reference "${safeQuery}" ambiguously matched multiple garage-door resources; specify a disambiguating name, alias, area, or canonical id.`
  }
  return `Reference "${safeQuery}" ambiguously matches ${String(candidates.length)} garage doors (${candidateLabels}); specify a disambiguating name, alias, area, or canonical id.`
}

/**
 * Deterministic, non-hallucinating agent answer builder for answering
 * "Is my garage closed?" safely across every normalized state and topology
 * resolution outcome (ADR-0008, ADR-0009, `GarageDoorStateOutcome` guidance).
 */
export function formatDeterministicGarageDoorAnswer(
  input: FormatGarageDoorAnswerInput,
): GarageDoorDeterministicAnswer {
  if (input.kind === 'not_found') {
    return Object.freeze({
      confirmedClosed: false,
      status: 'not_found',
      summary: `${PUBLIC_RESOURCE_NOT_FOUND_DETAIL} Cannot confirm whether a garage door is closed.`,
    })
  }

  if (input.kind === 'topology_ambiguous') {
    const optionsList =
      input.candidates.length > 0
        ? input.candidates.map((c) => `${c.name} (${c.resource.id})`).join(', ')
        : 'multiple configured garage doors'
    return Object.freeze({
      confirmedClosed: false,
      status: 'topology_ambiguous',
      summary: `Multiple garage doors matched that reference: ${optionsList}. Please specify which garage door you mean; cannot confirm whether your garage is closed without disambiguation.`,
    })
  }

  const { deviceName, state } = input
  const label = `${deviceName} (${state.resource.id})`

  switch (state.outcome) {
    case 'known': {
      const { position } = state.value
      const { status: freshnessStatus, observed_at: observedAt } = state.freshness

      if (position === 'closed') {
        if (freshnessStatus === 'fresh') {
          return Object.freeze({
            confirmedClosed: true,
            status: 'confirmed_closed',
            summary: `${label} is closed (fresh observation at ${observedAt}).`,
          })
        }
        return Object.freeze({
          confirmedClosed: false,
          status: 'stale_closed_unconfirmed',
          summary: `${label} was last observed closed at ${observedAt}, but that reading is stale (older than the freshness budget) and cannot be confirmed as currently closed.`,
        })
      }

      if (freshnessStatus === 'fresh') {
        return Object.freeze({
          confirmedClosed: false,
          status: 'not_closed',
          summary: `${label} is NOT closed; its current position is ${position} (fresh observation at ${observedAt}).`,
        })
      }

      return Object.freeze({
        confirmedClosed: false,
        status: 'not_closed',
        summary: `${label} is NOT closed; its last observed position was ${position} at ${observedAt}, and that reading is stale (older than the freshness budget).`,
      })
    }

    case 'unknown': {
      const historyNote =
        state.last_known_observed_at !== undefined
          ? ` (historical observation at ${state.last_known_observed_at} does not establish current state)`
          : ''
      return Object.freeze({
        confirmedClosed: false,
        status: 'unknown',
        summary: `${label} state is unknown (${state.reason_code}); cannot confirm whether it is closed${historyNote}.`,
      })
    }

    case 'unavailable': {
      const historyNote =
        state.last_known_observed_at !== undefined
          ? ` (last known observation at ${state.last_known_observed_at} does not establish current state)`
          : ''
      return Object.freeze({
        confirmedClosed: false,
        status: 'unavailable',
        summary: `${label} state is unavailable because dependency "${state.unavailable_dependency}" is unreachable or offline (${state.reason_code}); cannot confirm whether it is closed${historyNote}.`,
      })
    }

    case 'ambiguous': {
      const candidates = state.candidate_states.join(', ')
      return Object.freeze({
        confirmedClosed: false,
        status: 'ambiguous',
        summary: `${label} state is ambiguous (${state.reason_code}) due to conflicting sensor readings (${candidates}); refusing to guess whether it is closed.`,
      })
    }
  }
}

function collectGarageDoorEntities(
  primaryEntity: TopologyEntity,
  secondaryEntities: readonly TopologyEntity[],
): readonly TopologyEntity[] {
  const bound: TopologyEntity[] = [primaryEntity]
  const seenEntityIds = new Set<PlatformResourceIdT>([primaryEntity.id])

  for (const secondary of secondaryEntities) {
    if (
      secondary.capability_class === GARAGE_DOOR_CAPABILITY_CLASS &&
      !seenEntityIds.has(secondary.id)
    ) {
      seenEntityIds.add(secondary.id)
      bound.push(secondary)
    }
  }

  return Object.freeze(bound)
}

/**
 * Topology-backed, strictly read-only garage-door state service composing
 * `HouseholdTopologyResolver` (Issue #30) and `GarageDoorSubstrateReader`
 * (`ReadOnlyHomeAssistantClient`, Issue #29).
 */
export class GarageDoorStateService {
  readonly #resolver: HouseholdTopologyResolver
  readonly #reader: GarageDoorSubstrateReader

  public constructor(options: GarageDoorStateServiceOptions) {
    this.#resolver =
      options.topology instanceof HouseholdTopologyResolver
        ? options.topology
        : new HouseholdTopologyResolver(options.topology)
    this.#reader = options.reader
  }

  public getAdapterHealth(): HaConnectionHealthSnapshot {
    return this.#reader.getHealth()
  }

  public listGarageDoors(): readonly TopologyDevice[] {
    const doors = this.#resolver.topology.devices
      .filter((device) => device.capability_class === GARAGE_DOOR_CAPABILITY_CLASS)
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    return Object.freeze(doors)
  }

  /**
   * Exact canonical platform `device.id` lookup for `capability:garage_door`
   * devices ONLY — performs ZERO alias, display-name, entity-ID, or fuzzy
   * resolution, touches ZERO substrate readers, and keeps unambiguous binding,
   * multiple equal-priority primary entities (`ambiguous`), and `not_found`
   * strictly distinct.
   */
  public lookupCanonicalGarageDoor(
    canonicalDoorId: PlatformResourceIdT,
  ): CanonicalGarageDoorLookupResult {
    const device = this.#resolver.index.devicesById.get(canonicalDoorId)
    if (device === undefined || device.capability_class !== GARAGE_DOOR_CAPABILITY_CLASS) {
      return Object.freeze({ outcome: 'not_found' as const })
    }

    const matchingEntities = (this.#resolver.index.entitiesByDeviceId.get(device.id) ?? []).filter(
      (entity) =>
        entity.device_id === device.id && entity.capability_class === GARAGE_DOOR_CAPABILITY_CLASS,
    )
    if (matchingEntities.length === 0) {
      return Object.freeze({ outcome: 'not_found' as const })
    }

    let deviceResource = toHouseholdResourceRef(device)
    for (const entity of matchingEntities) {
      if (SENSITIVITY_RANK[deviceResource.sensitivity] < SENSITIVITY_RANK[entity.sensitivity]) {
        deviceResource = HouseholdResourceRef.parse({
          ...deviceResource,
          sensitivity: entity.sensitivity,
        })
      }
    }

    let primaryEntity: TopologyEntity | undefined
    if (device.primary_entity_id !== undefined) {
      const explicitPrimary = this.#resolver.index.entitiesById.get(device.primary_entity_id)
      if (
        explicitPrimary !== undefined &&
        explicitPrimary.device_id === device.id &&
        explicitPrimary.capability_class === GARAGE_DOOR_CAPABILITY_CLASS
      ) {
        primaryEntity = explicitPrimary
      }
    }

    if (primaryEntity === undefined) {
      const primaries = matchingEntities.filter((entity) => entity.role === 'primary')
      const pool = primaries.length > 0 ? primaries : matchingEntities
      const sorted = [...pool].sort((a, b) =>
        a.priority !== b.priority
          ? a.priority - b.priority
          : a.id < b.id
            ? -1
            : a.id > b.id
              ? 1
              : 0,
      )
      const first = sorted[0]
      if (first === undefined) {
        return Object.freeze({ outcome: 'not_found' as const })
      }
      const tied = sorted.filter((entity) => entity.priority === first.priority)
      if (tied.length > 1) {
        return Object.freeze({
          outcome: 'ambiguous' as const,
          device,
          resource: deviceResource,
          reasonCode: 'multiple_primary_entities' as const,
          candidateEntityIds: Object.freeze(tied.map((entity) => entity.id)),
        })
      }
      primaryEntity = first
    }

    const secondaryEntities = matchingEntities.filter((entity) => entity.id !== primaryEntity.id)
    const boundEntities = collectGarageDoorEntities(primaryEntity, secondaryEntities)

    return Object.freeze({
      outcome: 'bound' as const,
      binding: Object.freeze({
        device,
        resource: deviceResource,
        primaryEntity,
        boundEntities,
      }),
    })
  }

  /**
   * Exact canonical platform `device.id` lookup returning the unambiguous
   * binding or `undefined` when missing or ambiguous.
   */
  public findCanonicalGarageDoor(
    canonicalDoorId: PlatformResourceIdT,
  ): CanonicalGarageDoorBinding | undefined {
    const lookup = this.lookupCanonicalGarageDoor(canonicalDoorId)
    return lookup.outcome === 'bound' ? lookup.binding : undefined
  }

  /**
   * Strict canonical-ID-only garage-door state read (used by
   * `GET /v1/garage/doors/{doorId}/state`, Issue #35). Never executes alias,
   * name, fuzzy, or disambiguation resolution and reads ONLY the canonical
   * `capability:garage_door` entities bound to `canonicalDoorId`.
   */
  public readGarageDoorStateByCanonicalId(
    canonicalDoorId: PlatformResourceIdT,
    options?: {
      readonly correlation?: ProblemCorrelation
      readonly treatStaleAsProblem?: boolean
    },
  ): GarageDoorStateResolvedQueryResult | GarageDoorNotFoundResult {
    const binding = this.findCanonicalGarageDoor(canonicalDoorId)
    if (binding === undefined) {
      const problem = createProblemDetails({
        code: 'resource.not_found',
        title: 'Household resource not found',
        detail: PUBLIC_RESOURCE_NOT_FOUND_DETAIL,
        ...options?.correlation,
      })
      const answer = formatDeterministicGarageDoorAnswer({
        kind: 'not_found',
        reasonCode: 'unknown_reference',
      })
      return Object.freeze({
        kind: 'not_found',
        query: sanitizeQueryForUserDetail(canonicalDoorId),
        reasonCode: 'unknown_reference',
        warnings: Object.freeze([]),
        problem,
        answer,
      })
    }

    return this.#readBoundGarageDoorEntities(binding, 'canonical_id', options)
  }

  #readBoundGarageDoorEntities(
    binding: CanonicalGarageDoorBinding,
    matchedBy: TopologyMatchSource,
    options?: {
      readonly correlation?: ProblemCorrelation
      readonly treatStaleAsProblem?: boolean
    },
  ): GarageDoorStateResolvedQueryResult {
    const { device, resource, primaryEntity, boundEntities } = binding
    const substrateEntityIds = boundEntities.map((entity) => entity.substrate_entity_id)
    const health = this.#reader.getHealth()

    let missingSourceCount = 0
    const sourceEntities: GarageDoorSourceEntityProvenance[] = boundEntities.map((entity) => {
      const cached = this.#reader.getCachedState(entity.substrate_entity_id)
      if (cached === undefined) {
        missingSourceCount += 1
        return Object.freeze({
          entityId: entity.id,
          role: entity.role,
          priority: entity.priority,
          hasCachedReading: false,
        })
      }
      return Object.freeze({
        entityId: entity.id,
        role: entity.role,
        priority: entity.priority,
        hasCachedReading: true,
        observedAt: cached.observedAt,
        receivedAt: cached.receivedAt,
        ...(cached.untrustedFutureSkewAtReceipt !== undefined
          ? { untrustedFutureSkewAtReceipt: cached.untrustedFutureSkewAtReceipt }
          : {}),
        ...(cached.conflictingTieAtSameInstant !== undefined
          ? { conflictingTieAtSameInstant: cached.conflictingTieAtSameInstant }
          : {}),
      })
    })

    const state = this.#reader.readGarageDoorState(resource, substrateEntityIds)
    const contract = HouseholdStateContract.parse({
      contract_id: HOUSEHOLD_STATE_ID,
      contract_version: HOUSEHOLD_STATE_VERSION,
      domain: 'garage_door',
      state,
    })

    const warnings = buildWarningsForGarageDoorOutcome(state)
    const problem = buildProblemDetailsForGarageDoorOutcome(state, {
      ...(options?.treatStaleAsProblem !== undefined
        ? { treatStaleAsProblem: options.treatStaleAsProblem }
        : {}),
      ...(options?.correlation !== undefined ? { correlation: options.correlation } : {}),
    })

    const provenance: GarageDoorInternalProvenance = Object.freeze({
      deviceId: device.id,
      primaryEntityId: primaryEntity.id,
      matchedBy,
      adapterDependency: HA_READONLY_ADAPTER_DEPENDENCY,
      connectionState: health.state,
      sourceEntities: Object.freeze(sourceEntities),
      boundSourceCount: boundEntities.length,
      missingSourceCount,
    })

    const answer = formatDeterministicGarageDoorAnswer({
      kind: 'state',
      deviceName: device.name,
      state,
    })

    return Object.freeze({
      kind: 'state',
      contract,
      state,
      deviceName: device.name,
      warnings,
      ...(problem !== undefined ? { problem } : {}),
      provenance,
      answer,
    })
  }

  public readByReference(queryInput: string | GarageDoorReadQuery): GarageDoorStateQueryResult {
    const query: GarageDoorReadQuery =
      typeof queryInput === 'string' ? { reference: queryInput } : queryInput

    const resolution = this.#resolver.resolve({
      reference: query.reference,
      ...(query.home !== undefined ? { home: query.home } : {}),
      ...(query.area !== undefined ? { area: query.area } : {}),
      capabilityClass: GARAGE_DOOR_CAPABILITY_CLASS,
    })

    if (resolution.outcome === 'not_found') {
      // Preserve Track 2's uniform, non-disclosing 404 ProblemDetails payload
      // so callers cannot probe out-of-scope resources across areas or capabilities.
      const problem = resolutionFailureToProblemDetails(resolution, query.correlation)
      const answer = formatDeterministicGarageDoorAnswer({
        kind: 'not_found',
        reasonCode: resolution.reason_code,
      })
      return Object.freeze({
        kind: 'not_found',
        query: sanitizeQueryForUserDetail(resolution.query),
        reasonCode: resolution.reason_code,
        warnings: Object.freeze([]),
        problem,
        answer,
      })
    }

    if (resolution.outcome === 'ambiguous') {
      const candidates = Object.freeze(resolution.candidates.map(projectCanonicalCandidate))
      const detail = buildTopologyAmbiguousDetail(resolution, candidates)
      const problem = createValidationProblem(
        detail,
        [
          {
            path: 'reference',
            code: resolution.reason_code,
            message: detail,
          },
        ],
        query.correlation,
      )
      const warnings = Object.freeze([ambiguousStateWarning(detail)])
      const answer = formatDeterministicGarageDoorAnswer({
        kind: 'topology_ambiguous',
        candidates,
      })
      return Object.freeze({
        kind: 'topology_ambiguous',
        query: sanitizeQueryForUserDetail(resolution.query),
        reasonCode: resolution.reason_code,
        candidates,
        warnings,
        problem,
        answer,
      })
    }

    const boundEntities = collectGarageDoorEntities(
      resolution.entity,
      resolution.secondary_entities,
    )
    return this.#readBoundGarageDoorEntities(
      {
        device: resolution.device,
        resource: resolution.resource,
        primaryEntity: resolution.entity,
        boundEntities,
      },
      resolution.matched_by,
      {
        ...(query.correlation !== undefined ? { correlation: query.correlation } : {}),
        ...(query.treatStaleAsProblem !== undefined
          ? { treatStaleAsProblem: query.treatStaleAsProblem }
          : {}),
      },
    )
  }

  public readById(
    deviceId: PlatformResourceIdT,
    options?: {
      readonly correlation?: ProblemCorrelation
      readonly treatStaleAsProblem?: boolean
    },
  ): GarageDoorStateQueryResult {
    return this.readByReference({
      reference: deviceId,
      ...(options?.correlation !== undefined ? { correlation: options.correlation } : {}),
      ...(options?.treatStaleAsProblem !== undefined
        ? { treatStaleAsProblem: options.treatStaleAsProblem }
        : {}),
    })
  }
}

/**
 * Opt-in topology-backed implementation of `HouseholdStateBoundaryPort`
 * (Issue #31). Never auto-wired into default control-plane bootstrap —
 * `UnconfiguredHouseholdStateBoundary` remains the default until U10 / #15.
 */
export class TopologyBackedHouseholdStateBoundary implements HouseholdStateBoundaryPort {
  readonly #service: GarageDoorStateService
  readonly #now: () => Date

  public constructor(options: TopologyBackedHouseholdStateBoundaryOptions) {
    this.#service = new GarageDoorStateService(options)
    this.#now = options.now ?? (() => new Date())
  }

  public boundaryStatus(): ConfiguredHouseholdStateBoundaryStatus {
    const health = this.#service.getAdapterHealth()
    return Object.freeze({
      configured: true,
      mode: 'topology_backed_readonly',
      healthy: health.isHealthy,
      connectionState: health.state,
      adapterDependency: HA_READONLY_ADAPTER_DEPENDENCY,
    })
  }

  public readGarageDoorByReference(
    query: string | GarageDoorReadQuery,
  ): GarageDoorStateQueryResult {
    return this.#service.readByReference(query)
  }

  public readGarageDoorById(
    deviceId: PlatformResourceIdT,
    options?: {
      readonly correlation?: ProblemCorrelation
      readonly treatStaleAsProblem?: boolean
    },
  ): GarageDoorStateQueryResult {
    return this.#service.readById(deviceId, options)
  }

  public listGarageDoors(): readonly TopologyDevice[] {
    return this.#service.listGarageDoors()
  }

  public readEntityState(request: HouseholdStateReadRequest): Promise<HouseholdStateReadOutcome> {
    const normalizedType = request.resourceType.trim().toLowerCase()
    if (!SUPPORTED_BOUNDARY_RESOURCE_TYPES.has(normalizedType)) {
      return Promise.resolve(
        Object.freeze({
          outcome: 'unavailable',
          reasonCode: 'RESOURCE_DOMAIN_NOT_CONFIGURED',
          detail: `Topology-backed read-only boundary currently supports garage-door state normalization only; refusing unsupported resourceType "${request.resourceType}".`,
          blockedBy: Object.freeze([HA_READONLY_ADAPTER_DEPENDENCY]),
        }),
      )
    }

    const parsedCorrelation = CorrelationId.safeParse(request.correlationId)
    const correlation: ProblemCorrelation | undefined = parsedCorrelation.success
      ? { correlationId: parsedCorrelation.data }
      : undefined

    const result = this.#service.readByReference({
      reference: request.resourceId,
      ...(correlation !== undefined ? { correlation } : {}),
    })

    if (result.kind === 'not_found') {
      return Promise.resolve(
        Object.freeze({
          outcome: 'not_found',
          reasonCode: result.reasonCode,
          detail: result.problem.detail,
        }),
      )
    }

    if (result.kind === 'topology_ambiguous') {
      return Promise.resolve(
        Object.freeze({
          outcome: 'ambiguous',
          reasonCode: result.reasonCode,
          detail: result.problem.detail,
          evaluatedAt: this.#now().toISOString(),
          candidates: Object.freeze(result.candidates.map((c) => c.resource.id)),
        }),
      )
    }

    const { state } = result
    switch (state.outcome) {
      case 'known':
        return Promise.resolve(
          Object.freeze({
            outcome: 'resolved',
            resourceType: state.resource.kind,
            resourceId: state.resource.id,
            observedAt: state.freshness.observed_at,
            freshness: state.freshness.status,
            attributes: Object.freeze({
              position: state.value.position,
              receivedAt: state.freshness.received_at,
              ...(state.freshness.max_age_seconds !== undefined
                ? { maxAgeSeconds: state.freshness.max_age_seconds }
                : {}),
              confirmedClosed: result.answer.confirmedClosed,
              answerStatus: result.answer.status,
              warnings: result.warnings,
            }),
          }),
        )
      case 'unknown':
        return Promise.resolve(
          Object.freeze({
            outcome: 'unknown',
            reasonCode: state.reason_code,
            observedAt: state.evaluated_at,
          }),
        )
      case 'unavailable':
        return Promise.resolve(
          Object.freeze({
            outcome: 'unavailable',
            reasonCode: state.reason_code,
            detail: state.detail,
            blockedBy: Object.freeze([state.unavailable_dependency]),
          }),
        )
      case 'ambiguous':
        return Promise.resolve(
          Object.freeze({
            outcome: 'ambiguous',
            reasonCode: state.reason_code,
            detail: state.detail,
            evaluatedAt: state.evaluated_at,
            candidates: Object.freeze([...state.candidate_states]),
          }),
        )
    }
  }
}
