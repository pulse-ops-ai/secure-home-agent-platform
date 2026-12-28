/**
 * Topology-backed, strictly read-only solar generation state service composing
 * `HouseholdTopologyResolver` and `SolarGenerationSubstrateReader`
 * (`ReadOnlyGridwiseClient` or `UnconfiguredEnergyTelemetryBoundary`).
 *
 * Security & correctness invariants:
 * - Exact canonical `device.id` lookup for `capability:energy_telemetry` ONLY;
 *   zero alias, display-name, or fuzzy resolution.
 * - Zero raw substrate identifiers or unrelated energy fields (`home_w`,
 *   `battery_w`, `soc_pct`, `reserve_pct`, etc.) in outputs or provenance.
 * - Never synthesizes `0 W` on missing, null, future-skewed, or unavailable
 *   telemetry.
 */
import {
  HouseholdResourceRef,
  RESPONSE_ENVELOPE_VERSION,
  SOLAR_GENERATION_STATE_ID,
  SOLAR_GENERATION_STATE_VERSION,
  SolarGenerationStateContract,
  SolarGenerationStateResourceResponse,
  type CorrelationIdT,
  type HouseholdResourceRefT,
  type PlatformResourceIdT,
  type ProblemDetailsT,
  type ResponseWarningT,
  type SolarGenerationStateContractT,
  type SolarGenerationStateOutcomeT,
  type SolarGenerationStateResourceResponseT,
} from '@secure-home/contracts'
import { createProblemDetails, type ProblemCorrelation } from '@secure-home/errors'

import {
  buildWarningsForSolarGenerationOutcome,
  ENERGY_TELEMETRY_PROVIDER_DEPENDENCY,
  type SolarGenerationSubstrateReader,
} from '../gridwise/index.js'
import {
  HouseholdTopologyResolver,
  PUBLIC_RESOURCE_NOT_FOUND_DETAIL,
  SENSITIVITY_RANK,
  toHouseholdResourceRef,
  type HouseholdTopology,
  type TopologyDevice,
  type TopologyEntity,
} from '../topology/index.js'

export const ENERGY_TELEMETRY_CAPABILITY_CLASS = 'capability:energy_telemetry' as const

export interface CanonicalSolarMeterBinding {
  readonly device: TopologyDevice
  readonly resource: HouseholdResourceRefT
  readonly primaryEntity: TopologyEntity
  readonly boundEntities: readonly TopologyEntity[]
}

export type CanonicalSolarMeterLookupResult =
  | {
      readonly outcome: 'bound'
      readonly binding: CanonicalSolarMeterBinding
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

export interface SolarGenerationInternalProvenance {
  readonly deviceId: PlatformResourceIdT
  readonly primaryEntityId: PlatformResourceIdT
  readonly adapterDependency: typeof ENERGY_TELEMETRY_PROVIDER_DEPENDENCY
  readonly canonicalEntityIds: readonly PlatformResourceIdT[]
}

export interface SolarGenerationResolvedQueryResult {
  readonly kind: 'state'
  readonly contract: SolarGenerationStateContractT
  readonly state: SolarGenerationStateOutcomeT
  readonly deviceName: string
  readonly warnings: readonly ResponseWarningT[]
  readonly provenance: SolarGenerationInternalProvenance
}

export interface SolarGenerationNotFoundResult {
  readonly kind: 'not_found'
  readonly problem: ProblemDetailsT
}

export type SolarGenerationCanonicalReadResult =
  SolarGenerationResolvedQueryResult | SolarGenerationNotFoundResult

export interface BuildSolarGenerationStateResourceResponseMeta {
  readonly requestId: CorrelationIdT
  readonly correlationId: CorrelationIdT
  readonly causationId?: CorrelationIdT
  readonly generatedAt: string
  readonly extraWarnings?: readonly ResponseWarningT[]
}

/**
 * Builds and strictly validates a canonical `SolarGenerationStateResourceResponse`
 * envelope (`energy.getSolarGeneration`) from a resolved solar state query.
 */
export function buildSolarGenerationStateResourceResponse(
  result: SolarGenerationResolvedQueryResult,
  meta: BuildSolarGenerationStateResourceResponseMeta,
): SolarGenerationStateResourceResponseT {
  return SolarGenerationStateResourceResponse.parse({
    kind: 'resource',
    data: result.state,
    meta: {
      operation_id: 'energy.getSolarGeneration',
      request_id: meta.requestId,
      correlation_id: meta.correlationId,
      ...(meta.causationId !== undefined ? { causation_id: meta.causationId } : {}),
      generated_at: meta.generatedAt,
      schema_version: RESPONSE_ENVELOPE_VERSION,
      warnings: [...result.warnings, ...(meta.extraWarnings ?? [])],
    },
  })
}

export interface SolarGenerationStateServiceOptions {
  readonly topology: HouseholdTopology | HouseholdTopologyResolver
  readonly reader: SolarGenerationSubstrateReader
}

export class SolarGenerationStateService {
  readonly #resolver: HouseholdTopologyResolver
  readonly #reader: SolarGenerationSubstrateReader

  public constructor(options: SolarGenerationStateServiceOptions) {
    this.#resolver =
      options.topology instanceof HouseholdTopologyResolver
        ? options.topology
        : new HouseholdTopologyResolver(options.topology)
    this.#reader = options.reader
  }

  public listSolarMeters(): readonly TopologyDevice[] {
    const meters = this.#resolver.topology.devices
      .filter((device) => device.capability_class === ENERGY_TELEMETRY_CAPABILITY_CLASS)
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    return Object.freeze(meters)
  }

  /**
   * Exact canonical `device.id` lookup for `capability:energy_telemetry`
   * devices ONLY — zero alias/fuzzy resolution and zero upstream reads.
   */
  public lookupCanonicalSolarMeter(
    canonicalMeterId: PlatformResourceIdT,
  ): CanonicalSolarMeterLookupResult {
    const device = this.#resolver.index.devicesById.get(canonicalMeterId)
    if (device === undefined || device.capability_class !== ENERGY_TELEMETRY_CAPABILITY_CLASS) {
      return Object.freeze({ outcome: 'not_found' as const })
    }

    const matchingEntities = (this.#resolver.index.entitiesByDeviceId.get(device.id) ?? []).filter(
      (entity) =>
        entity.device_id === device.id &&
        entity.capability_class === ENERGY_TELEMETRY_CAPABILITY_CLASS,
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
        explicitPrimary.capability_class === ENERGY_TELEMETRY_CAPABILITY_CLASS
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

    const boundEntities = Object.freeze([
      primaryEntity,
      ...matchingEntities.filter((entity) => entity.id !== primaryEntity.id),
    ])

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

  public async readSolarGenerationByCanonicalId(
    canonicalMeterId: PlatformResourceIdT,
    options?: { readonly correlation?: ProblemCorrelation },
  ): Promise<SolarGenerationCanonicalReadResult> {
    const lookup = this.lookupCanonicalSolarMeter(canonicalMeterId)
    if (lookup.outcome !== 'bound') {
      return Object.freeze({
        kind: 'not_found' as const,
        problem: createProblemDetails({
          code: 'resource.not_found',
          title: 'Household resource not found',
          detail: PUBLIC_RESOURCE_NOT_FOUND_DETAIL,
          ...options?.correlation,
        }),
      })
    }

    const { device, resource, primaryEntity, boundEntities } = lookup.binding
    const state = await this.#reader.readSolarGenerationState(resource)
    const contract = SolarGenerationStateContract.parse({
      contract_id: SOLAR_GENERATION_STATE_ID,
      contract_version: SOLAR_GENERATION_STATE_VERSION,
      domain: 'solar_generation',
      state,
    })
    const warnings = buildWarningsForSolarGenerationOutcome(state)

    return Object.freeze({
      kind: 'state' as const,
      contract,
      state,
      deviceName: device.name,
      warnings,
      provenance: Object.freeze({
        deviceId: device.id,
        primaryEntityId: primaryEntity.id,
        adapterDependency: ENERGY_TELEMETRY_PROVIDER_DEPENDENCY,
        canonicalEntityIds: Object.freeze(boundEntities.map((entity) => entity.id)),
      }),
    })
  }
}
