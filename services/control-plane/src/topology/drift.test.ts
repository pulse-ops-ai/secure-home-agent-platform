import { describe, expect, it } from 'vitest'

import {
  HA_READONLY_REGISTRY_SOURCE,
  toSubstrateRegistrySnapshot,
} from '../home-assistant/registry-bridge.js'
import {
  detectTopologyDrift,
  parseSubstrateRegistrySnapshot,
  SubstrateRegistrySnapshotSchema,
  SubstrateSnapshotValidationError,
  TOPOLOGY_DRIFT_KINDS,
  type SubstrateRegistrySnapshot,
} from './drift.js'
import {
  SINGLE_GARAGE_CLEAN_SNAPSHOT,
  SINGLE_GARAGE_DRIFTED_SNAPSHOT,
  SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY,
} from './fixtures.js'

describe('offline topology registry drift detection (issue #30)', () => {
  it('reports zero drift on a clean in-sync registry snapshot including HA device-area inheritance', () => {
    const report = detectTopologyDrift(
      SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY,
      SINGLE_GARAGE_CLEAN_SNAPSHOT,
    )

    expect(report.hasDrift).toBe(false)
    expect(report.hasBreakingDrift).toBe(false)
    expect(report.findings).toEqual([])
    expect(report.summary.total).toBe(0)
    expect(report.summary.critical).toBe(0)
    expect(report.summary.warning).toBe(0)
    expect(report.summary.info).toBe(0)
    expect(report.snapshot_captured_at).toBe(SINGLE_GARAGE_CLEAN_SNAPSHOT.captured_at)
  })

  it('detects and deterministically classifies every drift class on the drifted fixture', () => {
    const report = detectTopologyDrift(
      SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY,
      SINGLE_GARAGE_DRIFTED_SNAPSHOT,
      { evaluatedAt: '2026-12-27T13:05:00Z' },
    )

    expect(report.evaluated_at).toBe('2026-12-27T13:05:00Z')
    expect(report.hasDrift).toBe(true)
    expect(report.hasBreakingDrift).toBe(true)

    for (const kind of TOPOLOGY_DRIFT_KINDS) {
      expect(
        report.summary.by_kind[kind],
        `expected finding for drift kind ${kind}`,
      ).toBeGreaterThan(0)
    }

    // Exact expected drift counts on SINGLE_GARAGE_DRIFTED_SNAPSHOT
    expect(report.summary.by_kind.missing_entity).toBe(1)
    expect(report.summary.by_kind.disabled_or_hidden_entity).toBe(2)
    expect(report.summary.by_kind.entity_device_changed).toBe(1)
    expect(report.summary.by_kind.entity_area_changed).toBe(1)
    expect(report.summary.by_kind.missing_device).toBe(1)
    expect(report.summary.by_kind.device_area_changed).toBe(1)
    expect(report.summary.by_kind.missing_area).toBe(1)
    expect(report.summary.by_kind.unmapped_sensitive_entity).toBe(3)

    // Non-sensitive unmapped light.hallway_sconce must NOT be flagged
    expect(report.findings.some((f) => f.substrate_id === 'light.hallway_sconce')).toBe(false)

    // Critical findings come first, then warning, then info
    const severityOrder = report.findings.map((f) => f.severity)
    const firstWarning = severityOrder.indexOf('warning')
    const firstInfo = severityOrder.indexOf('info')
    expect(firstWarning).toBeGreaterThan(0)
    expect(firstInfo).toBeGreaterThan(firstWarning)
    for (let i = 0; i < firstWarning; i += 1) {
      expect(severityOrder[i]).toBe('critical')
    }

    // Disabled primary lock entity is critical + breaking; hidden sensor entity is warning + non-breaking
    const lockFinding = report.findings.find(
      (f) => f.kind === 'disabled_or_hidden_entity' && f.substrate_id === 'lock.front_door',
    )
    expect(lockFinding?.severity).toBe('critical')
    expect(lockFinding?.breaking).toBe(true)

    const sensorFinding = report.findings.find(
      (f) =>
        f.kind === 'disabled_or_hidden_entity' &&
        f.substrate_id === 'binary_sensor.main_garage_door_contact',
    )
    expect(sensorFinding?.severity).toBe('warning')
    expect(sensorFinding?.breaking).toBe(false)

    // Disabled unmapped cover is info; active unmapped camera/lock are warning
    const shedFinding = report.findings.find((f) => f.substrate_id === 'cover.garden_shed')
    expect(shedFinding?.kind).toBe('unmapped_sensitive_entity')
    expect(shedFinding?.severity).toBe('info')

    const patioCamFinding = report.findings.find((f) => f.substrate_id === 'camera.backyard_patio')
    expect(patioCamFinding?.kind).toBe('unmapped_sensitive_entity')
    expect(patioCamFinding?.severity).toBe('warning')
  })

  it('sets hasBreakingDrift=false when only warning/info drift is present', () => {
    const warningOnlySnapshot: SubstrateRegistrySnapshot = parseSubstrateRegistrySnapshot({
      captured_at: '2026-12-27T14:00:00Z',
      areas: SINGLE_GARAGE_CLEAN_SNAPSHOT.areas.filter((a) => a.area_id !== 'ha_area_living_room'),
      devices: [...SINGLE_GARAGE_CLEAN_SNAPSHOT.devices],
      entities: [
        ...SINGLE_GARAGE_CLEAN_SNAPSHOT.entities,
        { entity_id: 'camera.side_alley', device_id: null, area_id: null },
      ],
    })

    const report = detectTopologyDrift(SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY, warningOnlySnapshot)
    expect(report.hasDrift).toBe(true)
    expect(report.hasBreakingDrift).toBe(false)
    expect(report.summary.critical).toBe(0)
    expect(report.summary.warning).toBe(2)
  })

  it('produces identical finding order regardless of snapshot array ordering and never mutates topology', () => {
    const reversedSnapshot: SubstrateRegistrySnapshot = parseSubstrateRegistrySnapshot({
      captured_at: SINGLE_GARAGE_DRIFTED_SNAPSHOT.captured_at,
      source: SINGLE_GARAGE_DRIFTED_SNAPSHOT.source,
      areas: [...SINGLE_GARAGE_DRIFTED_SNAPSHOT.areas].reverse(),
      devices: [...SINGLE_GARAGE_DRIFTED_SNAPSHOT.devices].reverse(),
      entities: [...SINGLE_GARAGE_DRIFTED_SNAPSHOT.entities].reverse(),
    })

    const beforeJson = JSON.stringify(SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY)
    const reportA = detectTopologyDrift(
      SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY,
      SINGLE_GARAGE_DRIFTED_SNAPSHOT,
    )
    const reportB = detectTopologyDrift(SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY, reversedSnapshot)

    expect(reportB).toEqual(reportA)
    expect(JSON.stringify(SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY)).toBe(beforeJson)
  })

  it('propagates substrate device disabled_by onto bound entities (M1)', () => {
    const disabledDeviceSnapshot: SubstrateRegistrySnapshot = parseSubstrateRegistrySnapshot({
      captured_at: '2026-12-27T15:00:00Z',
      areas: [...SINGLE_GARAGE_CLEAN_SNAPSHOT.areas],
      devices: SINGLE_GARAGE_CLEAN_SNAPSHOT.devices.map((device) =>
        device.device_id === 'ha_dev_front_lock' ? { ...device, disabled_by: 'user' } : device,
      ),
      entities: [...SINGLE_GARAGE_CLEAN_SNAPSHOT.entities],
    })

    const report = detectTopologyDrift(SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY, disabledDeviceSnapshot)
    expect(report.hasDrift).toBe(true)
    expect(report.hasBreakingDrift).toBe(true)
    expect(report.summary.by_kind.disabled_or_hidden_entity).toBe(1)

    const finding = report.findings[0]
    expect(finding?.kind).toBe('disabled_or_hidden_entity')
    expect(finding?.severity).toBe('critical')
    expect(finding?.breaking).toBe(true)
    expect(finding?.substrate_id).toBe('lock.front_door')
    expect(finding?.observed).toContain('device_disabled_by="user"')
  })

  it('rejects malformed, extra-field, duplicate-ID, and prototype-polluting registry snapshots (B4)', () => {
    expect(() =>
      parseSubstrateRegistrySnapshot({
        captured_at: 'not-a-datetime',
        areas: [],
        devices: [],
        entities: [],
      }),
    ).toThrow(SubstrateSnapshotValidationError)

    expect(() =>
      parseSubstrateRegistrySnapshot({
        captured_at: '2026-12-27T14:00:00Z',
        areas: [],
        devices: [],
        entities: [],
        extra_field: true,
      }),
    ).toThrow(SubstrateSnapshotValidationError)

    // Duplicate area_id, device_id, and entity_id fail closed in both schema and parser
    const dupSnapshot = {
      captured_at: '2026-12-27T14:00:00Z',
      areas: [
        { area_id: 'ha_area_dup', name: 'A' },
        { area_id: 'ha_area_dup', name: 'B' },
      ],
      devices: [
        { device_id: 'ha_dev_dup', name: 'D1' },
        { device_id: 'ha_dev_dup', name: 'D2' },
      ],
      entities: [{ entity_id: 'cover.dup_door' }, { entity_id: 'cover.dup_door' }],
    }
    expect(SubstrateRegistrySnapshotSchema.safeParse(dupSnapshot).success).toBe(false)
    expect(() => parseSubstrateRegistrySnapshot(dupSnapshot)).toThrow(
      SubstrateSnapshotValidationError,
    )

    // Prototype keys from JSON.parse and plain objects fail closed
    const protoJson: unknown = JSON.parse(
      '{"__proto__":{"polluted":true},"captured_at":"2026-12-27T14:00:00Z","areas":[],"devices":[],"entities":[]}',
    )
    expect(() => parseSubstrateRegistrySnapshot(protoJson)).toThrow(
      SubstrateSnapshotValidationError,
    )

    const ctorObj = {
      captured_at: '2026-12-27T14:00:00Z',
      areas: [],
      devices: [],
      entities: [],
      ...Object.fromEntries([['constructor', { prototype: {} }]]),
    }
    expect(() => parseSubstrateRegistrySnapshot(ctorObj)).toThrow(SubstrateSnapshotValidationError)

    // Defense-in-depth: unparsed snapshot with duplicate unmapped entity emits only one finding
    const unparsedDupSnapshot: SubstrateRegistrySnapshot = {
      captured_at: SINGLE_GARAGE_CLEAN_SNAPSHOT.captured_at,
      areas: SINGLE_GARAGE_CLEAN_SNAPSHOT.areas,
      devices: SINGLE_GARAGE_CLEAN_SNAPSHOT.devices,
      entities: [
        ...SINGLE_GARAGE_CLEAN_SNAPSHOT.entities,
        { entity_id: 'camera.dup_unmapped', device_id: null, area_id: null },
        { entity_id: 'camera.dup_unmapped', device_id: null, area_id: null },
      ],
    }
    const dedupReport = detectTopologyDrift(SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY, unparsedDupSnapshot)
    expect(dedupReport.summary.by_kind.unmapped_sensitive_entity).toBe(1)
  })

  it('converts camelCase HaRegistrySnapshot cleanly via toSubstrateRegistrySnapshot()', () => {
    const converted = toSubstrateRegistrySnapshot(
      {
        fetchedAt: '2026-12-28T12:00:00.000Z',
        areas: [{ areaId: 'ha_area_garage', name: 'Garage', aliases: ['Car Bay'], labels: [] }],
        devices: [
          {
            id: 'ha_dev_garage_main',
            areaId: 'ha_area_garage',
            name: 'Hardware Name',
            nameByUser: 'My Garage Opener',
            disabledBy: 'user',
            labels: [],
          },
          {
            id: 'ha_dev_unnamed',
            labels: [],
          },
        ],
        entities: [
          {
            entityId: 'cover.main_garage_door',
            deviceId: 'ha_dev_garage_main',
            areaId: 'ha_area_garage',
            name: 'Main Garage Door',
            hidden: true,
            labels: ['perimeter'],
          },
          {
            entityId: 'light.living_room_lamp',
            hidden: false,
            labels: [],
          },
        ],
      },
      { source: 'custom-ha-source' },
    )

    expect(converted.captured_at).toBe('2026-12-28T12:00:00.000Z')
    expect(converted.source).toBe('custom-ha-source')
    expect(converted.areas).toEqual([{ area_id: 'ha_area_garage', name: 'Garage' }])
    expect(converted.devices).toEqual([
      {
        device_id: 'ha_dev_garage_main',
        name: 'My Garage Opener',
        area_id: 'ha_area_garage',
        disabled_by: 'user',
      },
      {
        device_id: 'ha_dev_unnamed',
        name: 'ha_dev_unnamed',
        area_id: null,
        disabled_by: null,
      },
    ])
    expect(converted.entities).toEqual([
      {
        entity_id: 'cover.main_garage_door',
        device_id: 'ha_dev_garage_main',
        area_id: 'ha_area_garage',
        disabled_by: null,
        hidden_by: 'user',
        name: 'Main Garage Door',
      },
      {
        entity_id: 'light.living_room_lamp',
        device_id: null,
        area_id: null,
        disabled_by: null,
        hidden_by: null,
      },
    ])

    const defaultSourceSnapshot = toSubstrateRegistrySnapshot({
      fetchedAt: '2026-12-28T12:00:00.000Z',
      areas: [],
      devices: [],
      entities: [],
    })
    expect(defaultSourceSnapshot.source).toBe(HA_READONLY_REGISTRY_SOURCE)
  })
})
