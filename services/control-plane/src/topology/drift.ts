/**
 * Offline Home Assistant / device-substrate registry drift detection
 * (Issue #30 Scope #5).
 *
 * Compares a validated canonical `HouseholdTopology` against an immutable,
 * adapter-supplied `SubstrateRegistrySnapshot` without mutating the topology
 * and without requiring any live Home Assistant connection.
 */
import { type HouseholdResourceRefT } from '@secure-home/contracts'
import { z } from 'zod'

import {
  toHouseholdResourceRef,
  type HouseholdTopology,
  type TopologyArea,
  type TopologyDevice,
} from './schema.js'

export const SENSITIVE_SUBSTRATE_DOMAINS = [
  'cover',
  'lock',
  'alarm_control_panel',
  'camera',
  'person',
  'device_tracker',
] as const

export type SensitiveSubstrateDomain = (typeof SENSITIVE_SUBSTRATE_DOMAINS)[number]

const SENSITIVE_SUBSTRATE_DOMAIN_SET: ReadonlySet<string> = new Set(SENSITIVE_SUBSTRATE_DOMAINS)

export const TOPOLOGY_DRIFT_KINDS = [
  'missing_entity',
  'disabled_or_hidden_entity',
  'entity_area_changed',
  'entity_device_changed',
  'missing_device',
  'device_area_changed',
  'missing_area',
  'unmapped_sensitive_entity',
] as const

export type TopologyDriftKind = (typeof TOPOLOGY_DRIFT_KINDS)[number]

export const TOPOLOGY_DRIFT_SEVERITIES = ['critical', 'warning', 'info'] as const
export type TopologyDriftSeverity = (typeof TOPOLOGY_DRIFT_SEVERITIES)[number]

const SEVERITY_SORT_RANK: Readonly<Record<TopologyDriftSeverity, number>> = Object.freeze({
  critical: 0,
  warning: 1,
  info: 2,
})

export const SubstrateAreaSnapshotSchema = z.strictObject({
  area_id: z.string().min(1).max(128),
  name: z.string().min(1).max(128),
})

export const SubstrateDeviceSnapshotSchema = z.strictObject({
  device_id: z.string().min(1).max(128),
  name: z.string().min(1).max(128),
  area_id: z.string().min(1).max(128).nullable().optional(),
  disabled_by: z.string().min(1).max(64).nullable().optional(),
})

export const SubstrateEntitySnapshotSchema = z.strictObject({
  entity_id: z
    .string()
    .regex(/^[a-z][a-z0-9_]*\.[a-z0-9_]+$/)
    .max(128),
  device_id: z.string().min(1).max(128).nullable().optional(),
  area_id: z.string().min(1).max(128).nullable().optional(),
  disabled_by: z.string().min(1).max(64).nullable().optional(),
  hidden_by: z.string().min(1).max(64).nullable().optional(),
  original_name: z.string().min(1).max(128).nullable().optional(),
})

export const SubstrateRegistrySnapshotSchema = z.strictObject({
  captured_at: z.iso.datetime(),
  source: z.string().min(1).max(128).optional(),
  areas: z.array(SubstrateAreaSnapshotSchema),
  devices: z.array(SubstrateDeviceSnapshotSchema),
  entities: z.array(SubstrateEntitySnapshotSchema),
})

export type SubstrateAreaSnapshot = Readonly<z.output<typeof SubstrateAreaSnapshotSchema>>
export type SubstrateDeviceSnapshot = Readonly<z.output<typeof SubstrateDeviceSnapshotSchema>>
export type SubstrateEntitySnapshot = Readonly<z.output<typeof SubstrateEntitySnapshotSchema>>
export type SubstrateRegistrySnapshot = Readonly<{
  readonly captured_at: string
  readonly source?: string
  readonly areas: readonly SubstrateAreaSnapshot[]
  readonly devices: readonly SubstrateDeviceSnapshot[]
  readonly entities: readonly SubstrateEntitySnapshot[]
}>

export interface TopologyDriftFinding {
  readonly kind: TopologyDriftKind
  readonly severity: TopologyDriftSeverity
  readonly breaking: boolean
  readonly resource?: HouseholdResourceRefT
  readonly substrate_id: string
  readonly expected?: string | null
  readonly observed?: string | null
  readonly detail: string
}

export interface TopologyDriftSummary {
  readonly total: number
  readonly critical: number
  readonly warning: number
  readonly info: number
  readonly by_kind: Readonly<Record<TopologyDriftKind, number>>
}

export interface TopologyDriftReport {
  readonly evaluated_at: string
  readonly snapshot_captured_at: string
  readonly hasDrift: boolean
  readonly hasBreakingDrift: boolean
  readonly summary: TopologyDriftSummary
  readonly findings: readonly TopologyDriftFinding[]
}

export interface DetectTopologyDriftOptions {
  readonly evaluatedAt?: string
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function compareFindings(a: TopologyDriftFinding, b: TopologyDriftFinding): number {
  const sevDiff = SEVERITY_SORT_RANK[a.severity] - SEVERITY_SORT_RANK[b.severity]
  if (sevDiff !== 0) return sevDiff
  const kindDiff = compareStrings(a.kind, b.kind)
  if (kindDiff !== 0) return kindDiff
  const resourceDiff = compareStrings(a.resource?.id ?? '', b.resource?.id ?? '')
  if (resourceDiff !== 0) return resourceDiff
  return compareStrings(a.substrate_id, b.substrate_id)
}

function extractSubstrateDomain(entityId: string): string {
  const dot = entityId.indexOf('.')
  return dot === -1 ? '' : entityId.slice(0, dot)
}

/**
 * Validates an adapter-supplied substrate registry snapshot against the strict
 * Zod schema before drift evaluation.
 */
export function parseSubstrateRegistrySnapshot(raw: unknown): SubstrateRegistrySnapshot {
  const parsed = SubstrateRegistrySnapshotSchema.parse(raw)
  return Object.freeze({
    captured_at: parsed.captured_at,
    ...(parsed.source !== undefined ? { source: parsed.source } : {}),
    areas: Object.freeze(parsed.areas.map((area) => Object.freeze({ ...area }))),
    devices: Object.freeze(parsed.devices.map((device) => Object.freeze({ ...device }))),
    entities: Object.freeze(parsed.entities.map((entity) => Object.freeze({ ...entity }))),
  })
}

/**
 * Deterministically detects mapping drift between a validated canonical
 * `HouseholdTopology` and an immutable `SubstrateRegistrySnapshot`.
 *
 * Never mutates either input; findings require explicit operator review rather
 * than silent runtime remapping.
 */
export function detectTopologyDrift(
  topology: HouseholdTopology,
  snapshot: SubstrateRegistrySnapshot,
  options?: DetectTopologyDriftOptions,
): TopologyDriftReport {
  const evaluatedAt = options?.evaluatedAt ?? snapshot.captured_at

  const areasById = new Map<string, TopologyArea>()
  for (const area of topology.areas) {
    areasById.set(area.id, area)
  }

  const devicesById = new Map<string, TopologyDevice>()
  for (const device of topology.devices) {
    devicesById.set(device.id, device)
  }

  const snapshotAreas = new Map<string, SubstrateAreaSnapshot>()
  for (const area of snapshot.areas) {
    snapshotAreas.set(area.area_id, area)
  }

  const snapshotDevices = new Map<string, SubstrateDeviceSnapshot>()
  for (const device of snapshot.devices) {
    snapshotDevices.set(device.device_id, device)
  }

  const snapshotEntities = new Map<string, SubstrateEntitySnapshot>()
  for (const entity of snapshot.entities) {
    snapshotEntities.set(entity.entity_id, entity)
  }

  const findings: TopologyDriftFinding[] = []

  // 1. Area registry drift
  for (const area of topology.areas) {
    if (area.substrate_area_id === undefined) {
      continue
    }
    if (!snapshotAreas.has(area.substrate_area_id)) {
      findings.push(
        Object.freeze({
          kind: 'missing_area',
          severity: 'warning',
          breaking: false,
          resource: toHouseholdResourceRef(area),
          substrate_id: area.substrate_area_id,
          expected: area.substrate_area_id,
          observed: null,
          detail: `Configured substrate area "${area.substrate_area_id}" for canonical area "${area.id}" is absent from the registry snapshot.`,
        }),
      )
    }
  }

  // 2. Device registry drift
  for (const device of topology.devices) {
    if (device.substrate_device_id === undefined) {
      continue
    }
    const snapDevice = snapshotDevices.get(device.substrate_device_id)
    if (snapDevice === undefined) {
      findings.push(
        Object.freeze({
          kind: 'missing_device',
          severity: 'critical',
          breaking: true,
          resource: toHouseholdResourceRef(device),
          substrate_id: device.substrate_device_id,
          expected: device.substrate_device_id,
          observed: null,
          detail: `Configured substrate device "${device.substrate_device_id}" for canonical device "${device.id}" is absent from the registry snapshot.`,
        }),
      )
      continue
    }

    const area = areasById.get(device.area_id)
    if (area?.substrate_area_id !== undefined) {
      const observedAreaId = snapDevice.area_id ?? null
      if (observedAreaId !== area.substrate_area_id) {
        findings.push(
          Object.freeze({
            kind: 'device_area_changed',
            severity: 'warning',
            breaking: false,
            resource: toHouseholdResourceRef(device),
            substrate_id: device.substrate_device_id,
            expected: area.substrate_area_id,
            observed: observedAreaId,
            detail: `Substrate device "${device.substrate_device_id}" for canonical device "${device.id}" moved from expected area "${area.substrate_area_id}" to "${observedAreaId ?? 'unassigned'}".`,
          }),
        )
      }
    }
  }

  // 3. Entity registry drift
  const mappedSubstrateEntityIds = new Set<string>()
  for (const entity of topology.entities) {
    mappedSubstrateEntityIds.add(entity.substrate_entity_id)

    const entityRef = toHouseholdResourceRef(entity)
    const snapEntity = snapshotEntities.get(entity.substrate_entity_id)
    if (snapEntity === undefined) {
      findings.push(
        Object.freeze({
          kind: 'missing_entity',
          severity: 'critical',
          breaking: true,
          resource: entityRef,
          substrate_id: entity.substrate_entity_id,
          expected: entity.substrate_entity_id,
          observed: null,
          detail: `Configured substrate entity "${entity.substrate_entity_id}" for canonical entity "${entity.id}" is absent from the registry snapshot.`,
        }),
      )
      continue
    }

    const parentDevice = devicesById.get(entity.device_id)
    const isPrimary =
      entity.role === 'primary' ||
      (parentDevice !== undefined && parentDevice.primary_entity_id === entity.id)

    const disabledBy = snapEntity.disabled_by ?? null
    const hiddenBy = snapEntity.hidden_by ?? null
    if (disabledBy !== null || hiddenBy !== null) {
      const isBreakingDisable = disabledBy !== null && isPrimary
      const severity: TopologyDriftSeverity = isBreakingDisable ? 'critical' : 'warning'
      const reasons: string[] = []
      if (disabledBy !== null) reasons.push(`disabled_by="${disabledBy}"`)
      if (hiddenBy !== null) reasons.push(`hidden_by="${hiddenBy}"`)
      findings.push(
        Object.freeze({
          kind: 'disabled_or_hidden_entity',
          severity,
          breaking: isBreakingDisable,
          resource: entityRef,
          substrate_id: entity.substrate_entity_id,
          expected: 'enabled_and_visible',
          observed: reasons.join(','),
          detail: `Mapped substrate entity "${entity.substrate_entity_id}" for canonical entity "${entity.id}" is inactive in substrate registry (${reasons.join(', ')}).`,
        }),
      )
    }

    if (parentDevice?.substrate_device_id !== undefined) {
      const observedDeviceId = snapEntity.device_id ?? null
      if (observedDeviceId !== parentDevice.substrate_device_id) {
        findings.push(
          Object.freeze({
            kind: 'entity_device_changed',
            severity: 'critical',
            breaking: true,
            resource: entityRef,
            substrate_id: entity.substrate_entity_id,
            expected: parentDevice.substrate_device_id,
            observed: observedDeviceId,
            detail: `Mapped substrate entity "${entity.substrate_entity_id}" for canonical entity "${entity.id}" is bound to substrate device "${observedDeviceId ?? 'unassigned'}" instead of expected "${parentDevice.substrate_device_id}".`,
          }),
        )
      }
    }

    const area = areasById.get(entity.area_id)
    if (area?.substrate_area_id !== undefined) {
      const snapDeviceForEntity =
        snapEntity.device_id !== undefined && snapEntity.device_id !== null
          ? snapshotDevices.get(snapEntity.device_id)
          : undefined
      const effectiveObservedArea = snapEntity.area_id ?? snapDeviceForEntity?.area_id ?? null
      if (effectiveObservedArea !== area.substrate_area_id) {
        findings.push(
          Object.freeze({
            kind: 'entity_area_changed',
            severity: 'warning',
            breaking: false,
            resource: entityRef,
            substrate_id: entity.substrate_entity_id,
            expected: area.substrate_area_id,
            observed: effectiveObservedArea,
            detail: `Mapped substrate entity "${entity.substrate_entity_id}" for canonical entity "${entity.id}" resolved to substrate area "${effectiveObservedArea ?? 'unassigned'}" instead of expected "${area.substrate_area_id}".`,
          }),
        )
      }
    }
  }

  // 4. Unmapped sensitive entities newly discovered in substrate registry
  for (const snapEntity of snapshot.entities) {
    if (mappedSubstrateEntityIds.has(snapEntity.entity_id)) {
      continue
    }
    const domain = extractSubstrateDomain(snapEntity.entity_id)
    if (!SENSITIVE_SUBSTRATE_DOMAIN_SET.has(domain)) {
      continue
    }
    const inactive =
      (snapEntity.disabled_by ?? null) !== null || (snapEntity.hidden_by ?? null) !== null
    const severity: TopologyDriftSeverity = inactive ? 'info' : 'warning'
    findings.push(
      Object.freeze({
        kind: 'unmapped_sensitive_entity',
        severity,
        breaking: false,
        substrate_id: snapEntity.entity_id,
        expected: null,
        observed: domain,
        detail: `Unmapped sensitive-domain substrate entity "${snapEntity.entity_id}" (domain "${domain}") discovered in registry snapshot; operator classification is required before exposure.`,
      }),
    )
  }

  findings.sort(compareFindings)

  const byKind: Record<TopologyDriftKind, number> = {
    missing_entity: 0,
    disabled_or_hidden_entity: 0,
    entity_area_changed: 0,
    entity_device_changed: 0,
    missing_device: 0,
    device_area_changed: 0,
    missing_area: 0,
    unmapped_sensitive_entity: 0,
  }

  let critical = 0
  let warning = 0
  let info = 0
  let hasBreakingDrift = false

  for (const finding of findings) {
    byKind[finding.kind] += 1
    if (finding.severity === 'critical') critical += 1
    else if (finding.severity === 'warning') warning += 1
    else info += 1
    if (finding.breaking) hasBreakingDrift = true
  }

  return Object.freeze({
    evaluated_at: evaluatedAt,
    snapshot_captured_at: snapshot.captured_at,
    hasDrift: findings.length > 0,
    hasBreakingDrift,
    summary: Object.freeze({
      total: findings.length,
      critical,
      warning,
      info,
      by_kind: Object.freeze(byKind),
    }),
    findings: Object.freeze(findings),
  })
}
