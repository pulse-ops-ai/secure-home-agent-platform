/**
 * Type-safe bridge converting `ReadOnlyHomeAssistantClient.getRegistries()`
 * (`HaRegistrySnapshot`) into a validated canonical `SubstrateRegistrySnapshot`
 * accepted directly by `detectTopologyDrift(...)`.
 *
 * Non-admin registry limitation:
 * Home Assistant's non-admin `config/entity_registry/list_for_display` command
 * omits disabled entities entirely from its response payload. Consequently, a
 * disabled entity in Home Assistant surfaces as `missing_entity` drift when
 * converted from a `list_for_display` snapshot unless full entity registry
 * metadata (including `disabled_by`) is supplied separately. Disabled devices
 * ARE returned by `config/device_registry/list` and their `disabledBy` reason
 * is preserved losslessly as `disabled_by`.
 */
import {
  parseSubstrateRegistrySnapshot,
  type SubstrateRegistrySnapshot,
} from '../topology/drift.js'
import { type HaRegistrySnapshot } from './client.js'

export const HA_READONLY_REGISTRY_SOURCE = 'home-assistant-readonly-client' as const

export interface ToSubstrateRegistrySnapshotOptions {
  /**
   * Optional override for `SubstrateRegistrySnapshot.source`. Defaults to
   * `'home-assistant-readonly-client'`.
   */
  readonly source?: string
}

function normalizeBoundedLabel(value: string | undefined, maxLength: number): string | undefined {
  if (value === undefined) {
    return undefined
  }
  const trimmed = value.trim()
  if (trimmed.length === 0) {
    return undefined
  }
  return trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed
}

/**
 * Converts a camelCase `HaRegistrySnapshot` produced by
 * `ReadOnlyHomeAssistantClient.getRegistries()` into a frozen, schema-validated
 * snake_case `SubstrateRegistrySnapshot` compatible with `detectTopologyDrift`.
 *
 * Field mapping:
 * - `fetchedAt` -> `captured_at`
 * - Areas: `areaId` -> `area_id`, `name` -> `name`
 * - Devices: `id` -> `device_id`, `nameByUser ?? name ?? id` -> `name`,
 *   `areaId ?? null` -> `area_id`, `disabledBy ?? null` -> `disabled_by`
 * - Entities: `entityId` -> `entity_id`, `deviceId ?? null` -> `device_id`,
 *   `areaId ?? null` -> `area_id`, `name` -> `name` (when non-empty),
 *   `hidden: true` -> `hidden_by: 'user'` (`null` otherwise),
 *   `disabled_by: null` (`list_for_display` omits disabled entities, which
 *   therefore report as `missing_entity` drift until full registry metadata is
 *   provided).
 */
export function toSubstrateRegistrySnapshot(
  haSnapshot: HaRegistrySnapshot,
  options?: ToSubstrateRegistrySnapshotOptions,
): SubstrateRegistrySnapshot {
  const source = normalizeBoundedLabel(options?.source, 128) ?? HA_READONLY_REGISTRY_SOURCE

  return parseSubstrateRegistrySnapshot({
    captured_at: haSnapshot.fetchedAt,
    source,
    areas: haSnapshot.areas.map((area) => ({
      area_id: area.areaId,
      name: normalizeBoundedLabel(area.name, 128) ?? area.areaId.slice(0, 128),
    })),
    devices: haSnapshot.devices.map((device) => ({
      device_id: device.id,
      name:
        normalizeBoundedLabel(device.nameByUser, 128) ??
        normalizeBoundedLabel(device.name, 128) ??
        device.id.slice(0, 128),
      area_id: device.areaId ?? null,
      disabled_by: normalizeBoundedLabel(device.disabledBy, 64) ?? null,
    })),
    entities: haSnapshot.entities.map((entity) => {
      const displayName = normalizeBoundedLabel(entity.name, 128)
      return {
        entity_id: entity.entityId,
        device_id: entity.deviceId ?? null,
        area_id: entity.areaId ?? null,
        disabled_by: null,
        hidden_by: entity.hidden ? 'user' : null,
        ...(displayName !== undefined ? { name: displayName } : {}),
      }
    }),
  })
}
