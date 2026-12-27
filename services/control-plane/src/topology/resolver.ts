/**
 * Deterministic household topology index and reference resolver (Issue #30,
 * ADR-0008 §5).
 *
 * Strictly deterministic:
 * - Exact normalized lookup ONLY (trim, collapse ASCII whitespace, lowercase).
 * - ZERO fuzzy matching, ZERO edit-distance heuristics, ZERO probabilistic or
 *   model-based ranking.
 * - Prototype-safe `Map`-backed indexes (no plain-object bracket indexing by
 *   caller-supplied keys).
 * - Explicit ambiguity reporting naming all conflicting canonical candidates
 *   whenever two or more resources or equal-priority primary entities tie at
 *   the highest precedence tier.
 */
import {
  HouseholdResourceRef,
  type HouseholdResourceRefT,
  type PlatformResourceIdT,
  type ProblemDetailsT,
} from '@secure-home/contracts'
import { createProblemDetails, type ProblemCorrelation } from '@secure-home/errors'

import {
  normalizeTopologyLookupKey,
  SENSITIVITY_RANK,
  toHouseholdResourceRef,
  type CapabilityClass,
  type HouseholdTopology,
  type TopologyArea,
  type TopologyDevice,
  type TopologyEntity,
  type TopologyHome,
} from './schema.js'

export type TopologyMatchSource = 'canonical_id' | 'name' | 'alias'

export type TopologyAmbiguousReasonCode =
  'multiple_matching_resources' | 'multiple_primary_entities' | 'ambiguous_alias'

export type TopologyNotFoundReasonCode =
  'unknown_reference' | 'area_mismatch' | 'capability_mismatch'

export interface TopologyResolveQuery {
  readonly reference: string
  readonly home?: string
  readonly area?: string
  readonly capabilityClass?: CapabilityClass
}

export interface TopologyResolutionCandidate {
  readonly resource: HouseholdResourceRefT
  readonly name: string
  readonly matched_by: TopologyMatchSource
  readonly device_id?: PlatformResourceIdT
  readonly entity_id?: PlatformResourceIdT
  readonly substrate_entity_id?: string
}

export interface TopologyResolvedResult {
  readonly outcome: 'resolved'
  readonly resource: HouseholdResourceRefT
  readonly device: TopologyDevice
  readonly entity: TopologyEntity
  readonly matched_by: TopologyMatchSource
  readonly substrate_entity_id: string
  readonly secondary_entities: readonly TopologyEntity[]
}

export interface TopologyAmbiguousResult {
  readonly outcome: 'ambiguous'
  readonly query: string
  readonly reason_code: TopologyAmbiguousReasonCode
  readonly candidates: readonly TopologyResolutionCandidate[]
  readonly detail: string
}

export interface TopologyNotFoundResult {
  readonly outcome: 'not_found'
  readonly query: string
  readonly reason_code: TopologyNotFoundReasonCode
  readonly detail: string
}

export type TopologyResolutionResult =
  TopologyResolvedResult | TopologyAmbiguousResult | TopologyNotFoundResult

interface IndexedMatch<T> {
  readonly item: T
  readonly matchedBy: TopologyMatchSource
}

const MATCH_SOURCE_RANK: Readonly<Record<TopologyMatchSource, number>> = Object.freeze({
  canonical_id: 0,
  name: 1,
  alias: 2,
})

export interface HouseholdTopologyIndex {
  readonly topology: HouseholdTopology
  readonly homesById: ReadonlyMap<PlatformResourceIdT, TopologyHome>
  readonly areasById: ReadonlyMap<PlatformResourceIdT, TopologyArea>
  readonly devicesById: ReadonlyMap<PlatformResourceIdT, TopologyDevice>
  readonly entitiesById: ReadonlyMap<PlatformResourceIdT, TopologyEntity>
  readonly entitiesByDeviceId: ReadonlyMap<PlatformResourceIdT, readonly TopologyEntity[]>
  readonly entitiesBySubstrateId: ReadonlyMap<string, TopologyEntity>
  readonly homesByLookupKey: ReadonlyMap<string, readonly IndexedMatch<TopologyHome>[]>
  readonly areasByLookupKey: ReadonlyMap<string, readonly IndexedMatch<TopologyArea>[]>
  readonly devicesByLookupKey: ReadonlyMap<string, readonly IndexedMatch<TopologyDevice>[]>
  readonly entitiesByLookupKey: ReadonlyMap<string, readonly IndexedMatch<TopologyEntity>[]>
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function compareEntitiesByPrecedence(a: TopologyEntity, b: TopologyEntity): number {
  if (a.priority !== b.priority) {
    return a.priority - b.priority
  }
  return compareStrings(a.id, b.id)
}

function addLookupEntry<T extends { readonly id: PlatformResourceIdT }>(
  map: Map<string, IndexedMatch<T>[]>,
  rawKey: string,
  item: T,
  matchedBy: TopologyMatchSource,
): void {
  const normalized = normalizeTopologyLookupKey(rawKey)
  if (normalized.length === 0) {
    return
  }
  const existing = map.get(normalized)
  if (existing === undefined) {
    map.set(normalized, [{ item, matchedBy }])
    return
  }
  const index = existing.findIndex((entry) => entry.item.id === item.id)
  if (index === -1) {
    existing.push({ item, matchedBy })
    return
  }
  const current = existing[index]
  if (
    current !== undefined &&
    MATCH_SOURCE_RANK[matchedBy] < MATCH_SOURCE_RANK[current.matchedBy]
  ) {
    existing[index] = { item, matchedBy }
  }
}

function indexResource<
  T extends {
    readonly id: PlatformResourceIdT
    readonly name: string
    readonly aliases: readonly string[]
  },
>(map: Map<string, IndexedMatch<T>[]>, item: T): void {
  addLookupEntry(map, item.id, item, 'canonical_id')
  addLookupEntry(map, item.name, item, 'name')
  for (const alias of item.aliases) {
    addLookupEntry(map, alias, item, 'alias')
  }
}

function freezeLookupMap<T extends { readonly id: PlatformResourceIdT }>(
  map: Map<string, IndexedMatch<T>[]>,
): ReadonlyMap<string, readonly IndexedMatch<T>[]> {
  const frozen = new Map<string, readonly IndexedMatch<T>[]>()
  for (const [key, list] of map.entries()) {
    const sorted = [...list].sort((a, b) => compareStrings(a.item.id, b.item.id))
    frozen.set(key, Object.freeze(sorted))
  }
  return frozen
}

/**
 * Builds an immutable, prototype-safe `Map`-backed lookup index from a
 * validated `HouseholdTopology`.
 */
export function createTopologyIndex(topology: HouseholdTopology): HouseholdTopologyIndex {
  const homesById = new Map<PlatformResourceIdT, TopologyHome>()
  const areasById = new Map<PlatformResourceIdT, TopologyArea>()
  const devicesById = new Map<PlatformResourceIdT, TopologyDevice>()
  const entitiesById = new Map<PlatformResourceIdT, TopologyEntity>()
  const entitiesByDeviceMutable = new Map<PlatformResourceIdT, TopologyEntity[]>()
  const entitiesBySubstrateId = new Map<string, TopologyEntity>()

  const homesByLookupMutable = new Map<string, IndexedMatch<TopologyHome>[]>()
  const areasByLookupMutable = new Map<string, IndexedMatch<TopologyArea>[]>()
  const devicesByLookupMutable = new Map<string, IndexedMatch<TopologyDevice>[]>()
  const entitiesByLookupMutable = new Map<string, IndexedMatch<TopologyEntity>[]>()

  for (const home of topology.homes) {
    homesById.set(home.id, home)
    indexResource(homesByLookupMutable, home)
  }

  for (const area of topology.areas) {
    areasById.set(area.id, area)
    indexResource(areasByLookupMutable, area)
  }

  for (const device of topology.devices) {
    devicesById.set(device.id, device)
    entitiesByDeviceMutable.set(device.id, [])
    indexResource(devicesByLookupMutable, device)
  }

  for (const entity of topology.entities) {
    entitiesById.set(entity.id, entity)
    entitiesBySubstrateId.set(entity.substrate_entity_id, entity)
    const list = entitiesByDeviceMutable.get(entity.device_id)
    if (list !== undefined) {
      list.push(entity)
    } else {
      entitiesByDeviceMutable.set(entity.device_id, [entity])
    }
    indexResource(entitiesByLookupMutable, entity)
  }

  const entitiesByDeviceId = new Map<PlatformResourceIdT, readonly TopologyEntity[]>()
  for (const [deviceId, list] of entitiesByDeviceMutable.entries()) {
    list.sort(compareEntitiesByPrecedence)
    entitiesByDeviceId.set(deviceId, Object.freeze(list))
  }

  return Object.freeze({
    topology,
    homesById,
    areasById,
    devicesById,
    entitiesById,
    entitiesByDeviceId,
    entitiesBySubstrateId,
    homesByLookupKey: freezeLookupMap(homesByLookupMutable),
    areasByLookupKey: freezeLookupMap(areasByLookupMutable),
    devicesByLookupKey: freezeLookupMap(devicesByLookupMutable),
    entitiesByLookupKey: freezeLookupMap(entitiesByLookupMutable),
  })
}

function isTopologyIndex(
  input: HouseholdTopology | HouseholdTopologyIndex,
): input is HouseholdTopologyIndex {
  return 'devicesById' in input && 'entitiesById' in input
}

function ensureIndex(input: HouseholdTopology | HouseholdTopologyIndex): HouseholdTopologyIndex {
  return isTopologyIndex(input) ? input : createTopologyIndex(input)
}

function sortCandidates(
  candidates: readonly TopologyResolutionCandidate[],
): readonly TopologyResolutionCandidate[] {
  return Object.freeze(
    [...candidates].sort((a, b) => {
      const resourceCmp = compareStrings(a.resource.id, b.resource.id)
      if (resourceCmp !== 0) return resourceCmp
      return compareStrings(a.entity_id ?? '', b.entity_id ?? '')
    }),
  )
}

function buildDeviceCandidate(
  index: HouseholdTopologyIndex,
  device: TopologyDevice,
  matchedBy: TopologyMatchSource,
): TopologyResolutionCandidate {
  const primary =
    device.primary_entity_id !== undefined
      ? index.entitiesById.get(device.primary_entity_id)
      : undefined
  return Object.freeze({
    resource: toHouseholdResourceRef(device),
    name: device.name,
    matched_by: matchedBy,
    device_id: device.id,
    ...(primary !== undefined
      ? { entity_id: primary.id, substrate_entity_id: primary.substrate_entity_id }
      : {}),
  })
}

function buildEntityCandidate(
  entity: TopologyEntity,
  matchedBy: TopologyMatchSource,
): TopologyResolutionCandidate {
  return Object.freeze({
    resource: toHouseholdResourceRef(entity),
    name: entity.name,
    matched_by: matchedBy,
    device_id: entity.device_id,
    entity_id: entity.id,
    substrate_entity_id: entity.substrate_entity_id,
  })
}

function buildResolvedOutcome(
  index: HouseholdTopologyIndex,
  resource: HouseholdResourceRefT,
  device: TopologyDevice,
  entity: TopologyEntity,
  matchedBy: TopologyMatchSource,
): TopologyResolvedResult {
  const siblings = (index.entitiesByDeviceId.get(device.id) ?? []).filter(
    (candidate) => candidate.id !== entity.id,
  )
  // Defense-in-depth (B2): projected resource sensitivity can never be lower
  // than the resolved entity's declared sensitivity.
  const effectiveResource: HouseholdResourceRefT =
    SENSITIVITY_RANK[resource.sensitivity] < SENSITIVITY_RANK[entity.sensitivity]
      ? HouseholdResourceRef.parse({
          ...resource,
          sensitivity: entity.sensitivity,
        })
      : resource

  return Object.freeze({
    outcome: 'resolved',
    resource: effectiveResource,
    device,
    entity,
    matched_by: matchedBy,
    substrate_entity_id: entity.substrate_entity_id,
    secondary_entities: Object.freeze(siblings),
  })
}

function selectEntityForDevice(
  index: HouseholdTopologyIndex,
  device: TopologyDevice,
  query: string,
  matchedBy: TopologyMatchSource,
  capabilityClass?: CapabilityClass,
): TopologyResolutionResult {
  const allDeviceEntities = index.entitiesByDeviceId.get(device.id) ?? []
  const matchingEntities =
    capabilityClass !== undefined
      ? allDeviceEntities.filter((entity) => entity.capability_class === capabilityClass)
      : allDeviceEntities

  if (matchingEntities.length === 0) {
    if (capabilityClass !== undefined) {
      return Object.freeze({
        outcome: 'not_found',
        query,
        reason_code: 'capability_mismatch',
        detail: `Device "${device.id}" has no entity matching capability_class "${capabilityClass}".`,
      })
    }
    return Object.freeze({
      outcome: 'ambiguous',
      query,
      reason_code: 'multiple_primary_entities',
      candidates: Object.freeze([]),
      detail: `Device "${device.id}" has no selectable entity.`,
    })
  }

  const projectResourceFor = (selected: TopologyEntity): HouseholdResourceRefT =>
    selected.capability_class === device.capability_class
      ? toHouseholdResourceRef(device)
      : toHouseholdResourceRef(selected)

  if (device.primary_entity_id !== undefined) {
    const explicitPrimary = index.entitiesById.get(device.primary_entity_id)
    if (
      explicitPrimary !== undefined &&
      (capabilityClass === undefined || explicitPrimary.capability_class === capabilityClass)
    ) {
      return buildResolvedOutcome(
        index,
        projectResourceFor(explicitPrimary),
        device,
        explicitPrimary,
        matchedBy,
      )
    }
  }

  const primaryEntities = matchingEntities.filter((entity) => entity.role === 'primary')
  const pool = primaryEntities.length > 0 ? primaryEntities : matchingEntities

  const sorted = [...pool].sort(compareEntitiesByPrecedence)
  const first = sorted[0]
  if (first === undefined) {
    return Object.freeze({
      outcome: 'ambiguous',
      query,
      reason_code: 'multiple_primary_entities',
      candidates: Object.freeze([]),
      detail: `Device "${device.id}" has no selectable entity.`,
    })
  }

  const tied = sorted.filter((entity) => entity.priority === first.priority)
  if (tied.length > 1) {
    const candidates = sortCandidates(tied.map((entity) => buildEntityCandidate(entity, matchedBy)))
    const ids = tied.map((entity) => entity.id).join(', ')
    return Object.freeze({
      outcome: 'ambiguous',
      query,
      reason_code: 'multiple_primary_entities',
      candidates,
      detail: `Device "${device.id}" has ${String(tied.length)} equal-priority entities (${ids}) without an explicit primary_entity_id.`,
    })
  }

  return buildResolvedOutcome(index, projectResourceFor(first), device, first, matchedBy)
}

function classifyAmbiguousMatches(
  sources: readonly TopologyMatchSource[],
): TopologyAmbiguousReasonCode {
  return sources.every((source) => source === 'alias')
    ? 'ambiguous_alias'
    : 'multiple_matching_resources'
}

interface ScopeResolution {
  readonly homeId?: PlatformResourceIdT
  readonly areaId?: PlatformResourceIdT
  readonly error?: TopologyAmbiguousResult | TopologyNotFoundResult
}

function resolveScopeFilters(
  index: HouseholdTopologyIndex,
  rawQuery: string,
  homeQuery?: string,
  areaQuery?: string,
): ScopeResolution {
  let scopedHomeId: PlatformResourceIdT | undefined

  if (homeQuery !== undefined) {
    const normalizedHome = normalizeTopologyLookupKey(homeQuery)
    const exactHome =
      normalizedHome.length > 0
        ? index.homesById.get(normalizedHome as PlatformResourceIdT)
        : undefined
    if (exactHome !== undefined) {
      scopedHomeId = exactHome.id
    } else {
      const homeMatches =
        normalizedHome.length > 0 ? (index.homesByLookupKey.get(normalizedHome) ?? []) : []
      if (homeMatches.length === 0) {
        return {
          error: Object.freeze({
            outcome: 'not_found',
            query: rawQuery,
            reason_code: 'area_mismatch',
            detail: `No configured home matches scope "${homeQuery}".`,
          }),
        }
      }
      if (homeMatches.length > 1) {
        const candidates = sortCandidates(
          homeMatches.map((match) =>
            Object.freeze({
              resource: toHouseholdResourceRef(match.item),
              name: match.item.name,
              matched_by: match.matchedBy,
            }),
          ),
        )
        return {
          error: Object.freeze({
            outcome: 'ambiguous',
            query: rawQuery,
            reason_code: classifyAmbiguousMatches(homeMatches.map((m) => m.matchedBy)),
            candidates,
            detail: `Home scope "${homeQuery}" matched ${String(homeMatches.length)} homes.`,
          }),
        }
      }
      const onlyHome = homeMatches[0]
      if (onlyHome !== undefined) {
        scopedHomeId = onlyHome.item.id
      }
    }
  }

  let scopedAreaId: PlatformResourceIdT | undefined

  if (areaQuery !== undefined) {
    const normalizedArea = normalizeTopologyLookupKey(areaQuery)
    const exactArea =
      normalizedArea.length > 0
        ? index.areasById.get(normalizedArea as PlatformResourceIdT)
        : undefined
    if (exactArea !== undefined) {
      if (scopedHomeId !== undefined && exactArea.home_id !== scopedHomeId) {
        return {
          error: Object.freeze({
            outcome: 'not_found',
            query: rawQuery,
            reason_code: 'area_mismatch',
            detail: `Area "${exactArea.id}" does not belong to home scope "${scopedHomeId}".`,
          }),
        }
      }
      scopedAreaId = exactArea.id
      if (scopedHomeId === undefined) {
        scopedHomeId = exactArea.home_id
      }
    } else {
      const rawAreaMatches =
        normalizedArea.length > 0 ? (index.areasByLookupKey.get(normalizedArea) ?? []) : []
      const areaMatches =
        scopedHomeId !== undefined
          ? rawAreaMatches.filter((match) => match.item.home_id === scopedHomeId)
          : rawAreaMatches

      if (areaMatches.length === 0) {
        return {
          error: Object.freeze({
            outcome: 'not_found',
            query: rawQuery,
            reason_code: 'area_mismatch',
            detail: `No configured area matches scope "${areaQuery}".`,
          }),
        }
      }
      if (areaMatches.length > 1) {
        const candidates = sortCandidates(
          areaMatches.map((match) =>
            Object.freeze({
              resource: toHouseholdResourceRef(match.item),
              name: match.item.name,
              matched_by: match.matchedBy,
            }),
          ),
        )
        return {
          error: Object.freeze({
            outcome: 'ambiguous',
            query: rawQuery,
            reason_code: classifyAmbiguousMatches(areaMatches.map((m) => m.matchedBy)),
            candidates,
            detail: `Area scope "${areaQuery}" matched ${String(areaMatches.length)} areas.`,
          }),
        }
      }
      const onlyArea = areaMatches[0]
      if (onlyArea !== undefined) {
        scopedAreaId = onlyArea.item.id
        if (scopedHomeId === undefined) {
          scopedHomeId = onlyArea.item.home_id
        }
      }
    }
  }

  return {
    ...(scopedHomeId !== undefined ? { homeId: scopedHomeId } : {}),
    ...(scopedAreaId !== undefined ? { areaId: scopedAreaId } : {}),
  }
}

function matchesLocationScope(
  item: { readonly home_id: PlatformResourceIdT; readonly area_id: PlatformResourceIdT },
  scope: ScopeResolution,
): boolean {
  if (scope.homeId !== undefined && item.home_id !== scope.homeId) {
    return false
  }
  if (scope.areaId !== undefined && item.area_id !== scope.areaId) {
    return false
  }
  return true
}

/**
 * Deterministically resolves a household reference (canonical ID, name, or
 * explicit alias) to a concrete device + entity mapping or returns an explicit
 * `ambiguous` or `not_found` result.
 *
 * Precedence:
 * 1. Explicit entity canonical ID or unique entity name/alias match.
 * 2. Device canonical ID or unique device name/alias match -> configured
 *    `primary_entity_id` (or unique lowest-priority `primary` entity).
 * 3. Multiple matching entities within one device -> unique lowest `priority`
 *    integer.
 * 4. Any tie across distinct devices or equal-priority entities -> explicit
 *    `ambiguous` naming every conflicting canonical candidate.
 */
export function resolveTopologyReference(
  input: HouseholdTopology | HouseholdTopologyIndex,
  queryInput: string | TopologyResolveQuery,
): TopologyResolutionResult {
  const index = ensureIndex(input)
  const query: TopologyResolveQuery =
    typeof queryInput === 'string' ? { reference: queryInput } : queryInput
  const rawReference = query.reference
  const normalizedRef = normalizeTopologyLookupKey(rawReference)

  if (normalizedRef.length === 0) {
    return Object.freeze({
      outcome: 'not_found',
      query: rawReference,
      reason_code: 'unknown_reference',
      detail: 'Household reference query must not be empty.',
    })
  }

  const scope = resolveScopeFilters(index, rawReference, query.home, query.area)
  if (scope.error !== undefined) {
    return scope.error
  }

  // Precedence 1a: exact canonical entity ID lookup
  const exactEntity = index.entitiesById.get(normalizedRef as PlatformResourceIdT)
  if (exactEntity !== undefined) {
    if (!matchesLocationScope(exactEntity, scope)) {
      return Object.freeze({
        outcome: 'not_found',
        query: rawReference,
        reason_code: 'area_mismatch',
        detail: `Entity "${exactEntity.id}" does not belong to the requested home/area scope.`,
      })
    }
    if (
      query.capabilityClass !== undefined &&
      exactEntity.capability_class !== query.capabilityClass
    ) {
      return Object.freeze({
        outcome: 'not_found',
        query: rawReference,
        reason_code: 'capability_mismatch',
        detail: `Entity "${exactEntity.id}" has capability_class "${exactEntity.capability_class}", expected "${query.capabilityClass}".`,
      })
    }
    const parentDevice = index.devicesById.get(exactEntity.device_id)
    if (parentDevice !== undefined) {
      return buildResolvedOutcome(
        index,
        toHouseholdResourceRef(exactEntity),
        parentDevice,
        exactEntity,
        'canonical_id',
      )
    }
  }

  // Precedence 1b: exact canonical device ID lookup
  const exactDevice = index.devicesById.get(normalizedRef as PlatformResourceIdT)
  if (exactDevice !== undefined) {
    if (!matchesLocationScope(exactDevice, scope)) {
      return Object.freeze({
        outcome: 'not_found',
        query: rawReference,
        reason_code: 'area_mismatch',
        detail: `Device "${exactDevice.id}" does not belong to the requested home/area scope.`,
      })
    }
    return selectEntityForDevice(
      index,
      exactDevice,
      rawReference,
      'canonical_id',
      query.capabilityClass,
    )
  }

  // Exact normalized name / alias lookups
  const rawEntityMatches = index.entitiesByLookupKey.get(normalizedRef) ?? []
  const rawDeviceMatches = index.devicesByLookupKey.get(normalizedRef) ?? []

  if (rawEntityMatches.length === 0 && rawDeviceMatches.length === 0) {
    return Object.freeze({
      outcome: 'not_found',
      query: rawReference,
      reason_code: 'unknown_reference',
      detail: `No configured household device or entity matches "${rawReference}".`,
    })
  }

  const locationEntityMatches = rawEntityMatches.filter((match) =>
    matchesLocationScope(match.item, scope),
  )
  const locationDeviceMatches = rawDeviceMatches.filter((match) =>
    matchesLocationScope(match.item, scope),
  )

  if (locationEntityMatches.length === 0 && locationDeviceMatches.length === 0) {
    return Object.freeze({
      outcome: 'not_found',
      query: rawReference,
      reason_code: 'area_mismatch',
      detail: `Reference "${rawReference}" exists in topology but does not match the requested home/area scope.`,
    })
  }

  const scopedEntityMatches =
    query.capabilityClass !== undefined
      ? locationEntityMatches.filter(
          (match) => match.item.capability_class === query.capabilityClass,
        )
      : locationEntityMatches
  const scopedDeviceMatches =
    query.capabilityClass !== undefined
      ? locationDeviceMatches.filter((match) =>
          (index.entitiesByDeviceId.get(match.item.id) ?? []).some(
            (entity) => entity.capability_class === query.capabilityClass,
          ),
        )
      : locationDeviceMatches

  if (scopedEntityMatches.length === 0 && scopedDeviceMatches.length === 0) {
    return Object.freeze({
      outcome: 'not_found',
      query: rawReference,
      reason_code: 'capability_mismatch',
      detail: `Reference "${rawReference}" does not match capability_class "${query.capabilityClass ?? ''}".`,
    })
  }

  // Precedence 1c: explicit entity name/alias match(es)
  if (scopedEntityMatches.length > 0) {
    const conflictingOtherDevices = scopedDeviceMatches.filter(
      (deviceMatch) =>
        !scopedEntityMatches.some(
          (entityMatch) => entityMatch.item.device_id === deviceMatch.item.id,
        ),
    )

    if (conflictingOtherDevices.length > 0) {
      const candidates = sortCandidates([
        ...scopedEntityMatches.map((m) => buildEntityCandidate(m.item, m.matchedBy)),
        ...conflictingOtherDevices.map((m) => buildDeviceCandidate(index, m.item, m.matchedBy)),
      ])
      return Object.freeze({
        outcome: 'ambiguous',
        query: rawReference,
        reason_code: classifyAmbiguousMatches([
          ...scopedEntityMatches.map((m) => m.matchedBy),
          ...conflictingOtherDevices.map((m) => m.matchedBy),
        ]),
        candidates,
        detail: `Reference "${rawReference}" ambiguously matches ${String(candidates.length)} resources across multiple devices.`,
      })
    }

    const distinctDeviceIds = new Set(scopedEntityMatches.map((m) => m.item.device_id))
    if (distinctDeviceIds.size > 1) {
      const candidates = sortCandidates(
        scopedEntityMatches.map((m) => buildEntityCandidate(m.item, m.matchedBy)),
      )
      return Object.freeze({
        outcome: 'ambiguous',
        query: rawReference,
        reason_code: classifyAmbiguousMatches(scopedEntityMatches.map((m) => m.matchedBy)),
        candidates,
        detail: `Reference "${rawReference}" ambiguously matches ${String(candidates.length)} entities across ${String(distinctDeviceIds.size)} devices.`,
      })
    }

    // All matching entities belong to the same device -> deterministic priority precedence
    const sorted = [...scopedEntityMatches].sort((a, b) =>
      compareEntitiesByPrecedence(a.item, b.item),
    )
    const best = sorted[0]
    if (best !== undefined) {
      const tied = sorted.filter((m) => m.item.priority === best.item.priority)
      if (tied.length > 1) {
        const candidates = sortCandidates(
          tied.map((m) => buildEntityCandidate(m.item, m.matchedBy)),
        )
        const allPrimary = tied.every((m) => m.item.role === 'primary')
        return Object.freeze({
          outcome: 'ambiguous',
          query: rawReference,
          reason_code: allPrimary
            ? 'multiple_primary_entities'
            : classifyAmbiguousMatches(tied.map((m) => m.matchedBy)),
          candidates,
          detail: `Reference "${rawReference}" matched ${String(tied.length)} equal-priority entities on device "${best.item.device_id}".`,
        })
      }
      const parentDevice = index.devicesById.get(best.item.device_id)
      if (parentDevice !== undefined) {
        return buildResolvedOutcome(
          index,
          toHouseholdResourceRef(best.item),
          parentDevice,
          best.item,
          best.matchedBy,
        )
      }
    }
  }

  // Precedence 2: device name/alias match(es)
  if (scopedDeviceMatches.length === 1) {
    const onlyDevice = scopedDeviceMatches[0]
    if (onlyDevice !== undefined) {
      return selectEntityForDevice(
        index,
        onlyDevice.item,
        rawReference,
        onlyDevice.matchedBy,
        query.capabilityClass,
      )
    }
  }

  const candidates = sortCandidates(
    scopedDeviceMatches.map((m) => buildDeviceCandidate(index, m.item, m.matchedBy)),
  )
  const candidateIds = candidates.map((c) => c.resource.id).join(', ')
  return Object.freeze({
    outcome: 'ambiguous',
    query: rawReference,
    reason_code: classifyAmbiguousMatches(scopedDeviceMatches.map((m) => m.matchedBy)),
    candidates,
    detail: `Reference "${rawReference}" ambiguously matches ${String(candidates.length)} devices (${candidateIds}); specify a disambiguating alias, area, or canonical id.`,
  })
}

/**
 * Reverse lookup for adapter-layer event normalization only: maps a raw
 * device-substrate entity ID back to its canonical topology entity.
 */
export function findEntityBySubstrateId(
  input: HouseholdTopology | HouseholdTopologyIndex,
  substrateEntityId: string,
): TopologyEntity | undefined {
  const index = ensureIndex(input)
  return index.entitiesBySubstrateId.get(substrateEntityId)
}

/**
 * Projects a non-resolved (`ambiguous` or `not_found`) topology resolution
 * outcome into a canonical RFC 9457 `ProblemDetails` document from
 * `@secure-home/errors`.
 */
export function resolutionFailureToProblemDetails(
  result: TopologyAmbiguousResult | TopologyNotFoundResult,
  correlation?: ProblemCorrelation,
): ProblemDetailsT {
  if (result.outcome === 'ambiguous') {
    return createProblemDetails({
      code: 'state.ambiguous',
      title: 'Ambiguous household resource reference',
      detail: result.detail,
      ...correlation,
    })
  }
  return createProblemDetails({
    code: 'resource.not_found',
    title: 'Household resource not found',
    detail: result.detail,
    ...correlation,
  })
}

/**
 * Immutable indexed resolver facade for control-plane consumers.
 */
export class HouseholdTopologyResolver {
  public readonly index: HouseholdTopologyIndex

  public constructor(topology: HouseholdTopology) {
    this.index = createTopologyIndex(topology)
  }

  public get topology(): HouseholdTopology {
    return this.index.topology
  }

  public resolve(query: string | TopologyResolveQuery): TopologyResolutionResult {
    return resolveTopologyReference(this.index, query)
  }

  public getHome(id: PlatformResourceIdT): TopologyHome | undefined {
    return this.index.homesById.get(id)
  }

  public getArea(id: PlatformResourceIdT): TopologyArea | undefined {
    return this.index.areasById.get(id)
  }

  public getDevice(id: PlatformResourceIdT): TopologyDevice | undefined {
    return this.index.devicesById.get(id)
  }

  public getEntity(id: PlatformResourceIdT): TopologyEntity | undefined {
    return this.index.entitiesById.get(id)
  }

  public findBySubstrateEntityId(substrateEntityId: string): TopologyEntity | undefined {
    return this.index.entitiesBySubstrateId.get(substrateEntityId)
  }
}
