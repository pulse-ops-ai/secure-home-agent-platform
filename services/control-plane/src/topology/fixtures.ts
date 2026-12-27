/**
 * Offline synthetic household topology and registry snapshot fixtures
 * (Issue #30).
 *
 * Strictly synthetic — zero real household data, zero credentials, and zero
 * live Home Assistant state or network dependencies.
 */
import { parseSubstrateRegistrySnapshot, type SubstrateRegistrySnapshot } from './drift.js'
import {
  parseHouseholdTopology,
  TOPOLOGY_SCHEMA_VERSION,
  type HouseholdTopology,
  type HouseholdTopologyInput,
} from './schema.js'

export const SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY_INPUT: HouseholdTopologyInput = {
  schema_version: TOPOLOGY_SCHEMA_VERSION,
  homes: [
    {
      id: 'home:primary',
      name: 'Primary Residence',
      aliases: ['home', 'main house'],
      sensitivity: 'household-sensitive',
    },
  ],
  areas: [
    {
      id: 'area:garage',
      home_id: 'home:primary',
      name: 'Garage',
      aliases: ['main garage'],
      sensitivity: 'household-sensitive',
      substrate_area_id: 'ha_area_garage',
    },
    {
      id: 'area:entryway',
      home_id: 'home:primary',
      name: 'Entryway',
      aliases: ['front entry', 'foyer'],
      sensitivity: 'household-sensitive',
      substrate_area_id: 'ha_area_entryway',
    },
    {
      id: 'area:exterior-front',
      home_id: 'home:primary',
      name: 'Front Exterior',
      aliases: ['driveway', 'front yard'],
      sensitivity: 'household-sensitive',
      substrate_area_id: 'ha_area_exterior_front',
    },
    {
      id: 'area:living-room',
      home_id: 'home:primary',
      name: 'Living Room',
      aliases: ['lounge'],
      sensitivity: 'non-sensitive',
      substrate_area_id: 'ha_area_living_room',
    },
  ],
  devices: [
    {
      id: 'door:garage-main',
      home_id: 'home:primary',
      area_id: 'area:garage',
      name: 'Main Garage Door',
      aliases: ['garage door', 'overhead garage door'],
      capability_class: 'capability:garage_door',
      sensitivity: 'household-sensitive',
      primary_entity_id: 'entity:garage-main-cover',
      entity_ids: ['entity:garage-main-cover', 'entity:garage-main-contact'],
      substrate_device_id: 'ha_dev_garage_main',
    },
    {
      id: 'lock:front-door',
      home_id: 'home:primary',
      area_id: 'area:entryway',
      name: 'Front Door Lock',
      aliases: ['front lock', 'entry deadbolt'],
      capability_class: 'capability:lock',
      sensitivity: 'high-risk',
      primary_entity_id: 'entity:front-door-lock',
      entity_ids: ['entity:front-door-lock'],
      substrate_device_id: 'ha_dev_front_lock',
    },
    {
      id: 'alarm:home-panel',
      home_id: 'home:primary',
      area_id: 'area:entryway',
      name: 'Home Security Alarm',
      aliases: ['security alarm', 'house alarm'],
      capability_class: 'capability:alarm',
      sensitivity: 'high-risk',
      primary_entity_id: 'entity:home-alarm-panel',
      entity_ids: ['entity:home-alarm-panel'],
      substrate_device_id: 'ha_dev_alarm_panel',
    },
    {
      id: 'camera:driveway',
      home_id: 'home:primary',
      area_id: 'area:exterior-front',
      name: 'Driveway Camera',
      aliases: ['driveway cam', 'front camera'],
      capability_class: 'capability:camera',
      sensitivity: 'high-risk',
      primary_entity_id: 'entity:driveway-camera-feed',
      entity_ids: ['entity:driveway-camera-feed'],
      substrate_device_id: 'ha_dev_driveway_cam',
    },
    {
      id: 'presence:resident-one',
      home_id: 'home:primary',
      area_id: 'area:entryway',
      name: 'Resident One Presence',
      aliases: ['household presence'],
      capability_class: 'capability:presence',
      sensitivity: 'household-sensitive',
      primary_entity_id: 'entity:presence-resident-one',
      entity_ids: ['entity:presence-resident-one'],
      substrate_device_id: 'ha_dev_presence_one',
    },
    {
      id: 'history:front-door-access',
      home_id: 'home:primary',
      area_id: 'area:entryway',
      name: 'Front Door Access History',
      aliases: ['access history', 'front door log'],
      capability_class: 'capability:access_history',
      sensitivity: 'high-risk',
      primary_entity_id: 'entity:front-door-access-history',
      entity_ids: ['entity:front-door-access-history'],
      substrate_device_id: 'ha_dev_access_history',
    },
    {
      id: 'light:living-room-lamp',
      home_id: 'home:primary',
      area_id: 'area:living-room',
      name: 'Living Room Lamp',
      aliases: ['floor lamp', 'lounge lamp'],
      capability_class: 'capability:lighting',
      sensitivity: 'non-sensitive',
      primary_entity_id: 'entity:living-room-lamp',
      entity_ids: ['entity:living-room-lamp'],
      substrate_device_id: 'ha_dev_living_lamp',
    },
  ],
  entities: [
    {
      id: 'entity:garage-main-cover',
      home_id: 'home:primary',
      area_id: 'area:garage',
      device_id: 'door:garage-main',
      name: 'Main Garage Door Cover',
      aliases: ['main garage cover'],
      capability_class: 'capability:garage_door',
      sensitivity: 'household-sensitive',
      substrate_entity_id: 'cover.main_garage_door',
      role: 'primary',
      priority: 0,
    },
    {
      id: 'entity:garage-main-contact',
      home_id: 'home:primary',
      area_id: 'area:garage',
      device_id: 'door:garage-main',
      name: 'Main Garage Door Contact Sensor',
      aliases: ['garage door contact sensor', 'garage reed switch'],
      capability_class: 'capability:garage_door',
      sensitivity: 'household-sensitive',
      substrate_entity_id: 'binary_sensor.main_garage_door_contact',
      role: 'sensor',
      priority: 10,
    },
    {
      id: 'entity:front-door-lock',
      home_id: 'home:primary',
      area_id: 'area:entryway',
      device_id: 'lock:front-door',
      name: 'Front Door Deadbolt Entity',
      aliases: ['front lock actuator'],
      capability_class: 'capability:lock',
      sensitivity: 'high-risk',
      substrate_entity_id: 'lock.front_door',
      role: 'primary',
      priority: 0,
    },
    {
      id: 'entity:home-alarm-panel',
      home_id: 'home:primary',
      area_id: 'area:entryway',
      device_id: 'alarm:home-panel',
      name: 'Home Security Alarm Panel',
      aliases: ['alarm control panel'],
      capability_class: 'capability:alarm',
      sensitivity: 'high-risk',
      substrate_entity_id: 'alarm_control_panel.home_security',
      role: 'primary',
      priority: 0,
    },
    {
      id: 'entity:driveway-camera-feed',
      home_id: 'home:primary',
      area_id: 'area:exterior-front',
      device_id: 'camera:driveway',
      name: 'Driveway Camera Stream',
      aliases: ['driveway camera feed'],
      capability_class: 'capability:camera',
      sensitivity: 'high-risk',
      substrate_entity_id: 'camera.driveway_front',
      role: 'primary',
      priority: 0,
    },
    {
      id: 'entity:presence-resident-one',
      home_id: 'home:primary',
      area_id: 'area:entryway',
      device_id: 'presence:resident-one',
      name: 'Resident One Person Tracker',
      aliases: ['resident one tracker'],
      capability_class: 'capability:presence',
      sensitivity: 'household-sensitive',
      substrate_entity_id: 'person.resident_one',
      role: 'primary',
      priority: 0,
    },
    {
      id: 'entity:front-door-access-history',
      home_id: 'home:primary',
      area_id: 'area:entryway',
      device_id: 'history:front-door-access',
      name: 'Front Door Access Log Sensor',
      aliases: ['entry log sensor'],
      capability_class: 'capability:access_history',
      sensitivity: 'high-risk',
      substrate_entity_id: 'sensor.front_door_access_log',
      role: 'primary',
      priority: 0,
    },
    {
      id: 'entity:living-room-lamp',
      home_id: 'home:primary',
      area_id: 'area:living-room',
      device_id: 'light:living-room-lamp',
      name: 'Living Room Lamp Light',
      aliases: ['lounge floor light'],
      capability_class: 'capability:lighting',
      sensitivity: 'non-sensitive',
      substrate_entity_id: 'light.living_room_lamp',
      role: 'primary',
      priority: 0,
    },
  ],
}

export const SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY: HouseholdTopology = parseHouseholdTopology(
  SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY_INPUT,
)

export const MULTI_GARAGE_HOUSEHOLD_TOPOLOGY_INPUT: HouseholdTopologyInput = {
  schema_version: TOPOLOGY_SCHEMA_VERSION,
  homes: [
    {
      id: 'home:primary',
      name: 'Primary Residence',
      aliases: ['home'],
      sensitivity: 'household-sensitive',
    },
  ],
  areas: [
    {
      id: 'area:garage-west',
      home_id: 'home:primary',
      name: 'West Garage Bay',
      aliases: ['west bay', 'left bay'],
      sensitivity: 'household-sensitive',
      substrate_area_id: 'ha_area_garage_west',
    },
    {
      id: 'area:garage-east',
      home_id: 'home:primary',
      name: 'East Garage Bay',
      aliases: ['east bay', 'right bay'],
      sensitivity: 'household-sensitive',
      substrate_area_id: 'ha_area_garage_east',
    },
  ],
  devices: [
    {
      id: 'door:garage-left',
      home_id: 'home:primary',
      area_id: 'area:garage-west',
      name: 'Left Garage Door',
      aliases: ['garage door', 'west garage door'],
      capability_class: 'capability:garage_door',
      sensitivity: 'household-sensitive',
      primary_entity_id: 'entity:garage-left-cover',
      entity_ids: ['entity:garage-left-cover', 'entity:garage-left-contact'],
      substrate_device_id: 'ha_dev_garage_left',
    },
    {
      id: 'door:garage-right',
      home_id: 'home:primary',
      area_id: 'area:garage-east',
      name: 'Right Garage Door',
      aliases: ['garage door', 'east garage door'],
      capability_class: 'capability:garage_door',
      sensitivity: 'household-sensitive',
      primary_entity_id: 'entity:garage-right-cover',
      entity_ids: ['entity:garage-right-cover', 'entity:garage-right-contact'],
      substrate_device_id: 'ha_dev_garage_right',
    },
  ],
  entities: [
    {
      id: 'entity:garage-left-cover',
      home_id: 'home:primary',
      area_id: 'area:garage-west',
      device_id: 'door:garage-left',
      name: 'Left Garage Door Cover',
      aliases: ['left garage cover'],
      capability_class: 'capability:garage_door',
      sensitivity: 'household-sensitive',
      substrate_entity_id: 'cover.left_garage_door',
      role: 'primary',
      priority: 0,
    },
    {
      id: 'entity:garage-left-contact',
      home_id: 'home:primary',
      area_id: 'area:garage-west',
      device_id: 'door:garage-left',
      name: 'Left Garage Door Contact Sensor',
      aliases: ['left garage contact'],
      capability_class: 'capability:garage_door',
      sensitivity: 'household-sensitive',
      substrate_entity_id: 'binary_sensor.left_garage_door_contact',
      role: 'sensor',
      priority: 10,
    },
    {
      id: 'entity:garage-right-cover',
      home_id: 'home:primary',
      area_id: 'area:garage-east',
      device_id: 'door:garage-right',
      name: 'Right Garage Door Cover',
      aliases: ['right garage cover'],
      capability_class: 'capability:garage_door',
      sensitivity: 'household-sensitive',
      substrate_entity_id: 'cover.right_garage_door',
      role: 'primary',
      priority: 0,
    },
    {
      id: 'entity:garage-right-contact',
      home_id: 'home:primary',
      area_id: 'area:garage-east',
      device_id: 'door:garage-right',
      name: 'Right Garage Door Contact Sensor',
      aliases: ['right garage contact'],
      capability_class: 'capability:garage_door',
      sensitivity: 'household-sensitive',
      substrate_entity_id: 'binary_sensor.right_garage_door_contact',
      role: 'sensor',
      priority: 10,
    },
  ],
}

export const MULTI_GARAGE_HOUSEHOLD_TOPOLOGY: HouseholdTopology = parseHouseholdTopology(
  MULTI_GARAGE_HOUSEHOLD_TOPOLOGY_INPUT,
)

export const SINGLE_GARAGE_CLEAN_SNAPSHOT: SubstrateRegistrySnapshot =
  parseSubstrateRegistrySnapshot({
    captured_at: '2026-12-27T12:00:00Z',
    source: 'synthetic-offline-fixture',
    areas: [
      { area_id: 'ha_area_garage', name: 'Garage' },
      { area_id: 'ha_area_entryway', name: 'Entryway' },
      { area_id: 'ha_area_exterior_front', name: 'Front Exterior' },
      { area_id: 'ha_area_living_room', name: 'Living Room' },
    ],
    devices: [
      { device_id: 'ha_dev_garage_main', name: 'Garage Opener', area_id: 'ha_area_garage' },
      { device_id: 'ha_dev_front_lock', name: 'Front Lock', area_id: 'ha_area_entryway' },
      { device_id: 'ha_dev_alarm_panel', name: 'Alarm Panel', area_id: 'ha_area_entryway' },
      {
        device_id: 'ha_dev_driveway_cam',
        name: 'Driveway Camera',
        area_id: 'ha_area_exterior_front',
      },
      { device_id: 'ha_dev_presence_one', name: 'Resident Tracker', area_id: 'ha_area_entryway' },
      {
        device_id: 'ha_dev_access_history',
        name: 'Access History Logger',
        area_id: 'ha_area_entryway',
      },
      { device_id: 'ha_dev_living_lamp', name: 'Living Room Lamp', area_id: 'ha_area_living_room' },
    ],
    entities: [
      {
        entity_id: 'cover.main_garage_door',
        device_id: 'ha_dev_garage_main',
        area_id: 'ha_area_garage',
      },
      {
        entity_id: 'binary_sensor.main_garage_door_contact',
        device_id: 'ha_dev_garage_main',
        area_id: null,
      },
      {
        entity_id: 'lock.front_door',
        device_id: 'ha_dev_front_lock',
        area_id: 'ha_area_entryway',
      },
      {
        entity_id: 'alarm_control_panel.home_security',
        device_id: 'ha_dev_alarm_panel',
        area_id: 'ha_area_entryway',
      },
      {
        entity_id: 'camera.driveway_front',
        device_id: 'ha_dev_driveway_cam',
        area_id: 'ha_area_exterior_front',
      },
      {
        entity_id: 'person.resident_one',
        device_id: 'ha_dev_presence_one',
        area_id: 'ha_area_entryway',
      },
      {
        entity_id: 'sensor.front_door_access_log',
        device_id: 'ha_dev_access_history',
        area_id: 'ha_area_entryway',
      },
      {
        entity_id: 'light.living_room_lamp',
        device_id: 'ha_dev_living_lamp',
        area_id: 'ha_area_living_room',
      },
    ],
  })

/**
 * Synthetic drifted registry snapshot exercising every drift classification:
 * - `missing_entity` (`cover.main_garage_door` removed)
 * - `disabled_or_hidden_entity` (`lock.front_door` disabled; contact sensor hidden)
 * - `entity_area_changed` (`person.resident_one` moved to living room)
 * - `entity_device_changed` (`alarm_control_panel.home_security` re-bound)
 * - `missing_device` (`ha_dev_driveway_cam` removed)
 * - `device_area_changed` (`ha_dev_living_lamp` moved to entryway)
 * - `missing_area` (`ha_area_exterior_front` removed)
 * - `unmapped_sensitive_entity` (new active `camera.backyard_patio` & `lock.side_gate`,
 *   plus disabled `cover.garden_shed` as info; non-sensitive `light.hallway_sconce` ignored)
 */
export const SINGLE_GARAGE_DRIFTED_SNAPSHOT: SubstrateRegistrySnapshot =
  parseSubstrateRegistrySnapshot({
    captured_at: '2026-12-27T13:00:00Z',
    source: 'synthetic-offline-drifted-fixture',
    areas: [
      { area_id: 'ha_area_garage', name: 'Garage' },
      { area_id: 'ha_area_entryway', name: 'Entryway' },
      { area_id: 'ha_area_living_room', name: 'Living Room' },
    ],
    devices: [
      { device_id: 'ha_dev_garage_main', name: 'Garage Opener', area_id: 'ha_area_garage' },
      { device_id: 'ha_dev_front_lock', name: 'Front Lock', area_id: 'ha_area_entryway' },
      { device_id: 'ha_dev_alarm_panel', name: 'Alarm Panel', area_id: 'ha_area_entryway' },
      {
        device_id: 'ha_dev_alarm_replacement',
        name: 'Replacement Alarm Panel',
        area_id: 'ha_area_entryway',
      },
      { device_id: 'ha_dev_presence_one', name: 'Resident Tracker', area_id: 'ha_area_entryway' },
      {
        device_id: 'ha_dev_access_history',
        name: 'Access History Logger',
        area_id: 'ha_area_entryway',
      },
      { device_id: 'ha_dev_living_lamp', name: 'Living Room Lamp', area_id: 'ha_area_entryway' },
    ],
    entities: [
      // cover.main_garage_door intentionally absent -> missing_entity (critical)
      {
        entity_id: 'binary_sensor.main_garage_door_contact',
        device_id: 'ha_dev_garage_main',
        area_id: 'ha_area_garage',
        hidden_by: 'user',
      },
      {
        entity_id: 'lock.front_door',
        device_id: 'ha_dev_front_lock',
        area_id: 'ha_area_entryway',
        disabled_by: 'user',
      },
      {
        entity_id: 'alarm_control_panel.home_security',
        device_id: 'ha_dev_alarm_replacement',
        area_id: 'ha_area_entryway',
      },
      {
        entity_id: 'camera.driveway_front',
        device_id: 'ha_dev_driveway_cam',
        area_id: 'ha_area_exterior_front',
      },
      {
        entity_id: 'person.resident_one',
        device_id: 'ha_dev_presence_one',
        area_id: 'ha_area_living_room',
      },
      {
        entity_id: 'sensor.front_door_access_log',
        device_id: 'ha_dev_access_history',
        area_id: 'ha_area_entryway',
      },
      {
        entity_id: 'light.living_room_lamp',
        device_id: 'ha_dev_living_lamp',
        area_id: 'ha_area_living_room',
      },
      // Unmapped entities
      {
        entity_id: 'camera.backyard_patio',
        device_id: null,
        area_id: null,
      },
      {
        entity_id: 'lock.side_gate',
        device_id: null,
        area_id: null,
      },
      {
        entity_id: 'cover.garden_shed',
        device_id: null,
        area_id: null,
        disabled_by: 'integration',
      },
      {
        entity_id: 'light.hallway_sconce',
        device_id: null,
        area_id: null,
      },
    ],
  })
