import { HouseholdResourceRef, ProblemDetails } from '@secure-home/contracts'
import { describe, expect, it } from 'vitest'

import {
  MULTI_GARAGE_HOUSEHOLD_TOPOLOGY,
  SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY,
  SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY_INPUT,
} from './fixtures.js'
import {
  CAPABILITY_MINIMUM_SENSITIVITY,
  parseHouseholdTopology,
  parseHouseholdTopologyJson,
  SENSITIVE_CAPABILITY_CLASSES,
  toHouseholdResourceRef,
  TOPOLOGY_SCHEMA_VERSION,
  TopologyValidationError,
  type CapabilityClass,
  type HouseholdTopologyInput,
} from './schema.js'

function cloneSingleGarageInput(): HouseholdTopologyInput {
  return structuredClone(SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY_INPUT)
}

function captureValidationError(fn: () => unknown): TopologyValidationError {
  try {
    fn()
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(TopologyValidationError)
    return error as TopologyValidationError
  }
  throw new Error('Expected TopologyValidationError to be thrown')
}

describe('household topology schema and validation (issue #30)', () => {
  it('parses valid single-garage and multi-garage topologies and freezes the result', () => {
    const parsed = parseHouseholdTopology(cloneSingleGarageInput())
    expect(parsed.schema_version).toBe(TOPOLOGY_SCHEMA_VERSION)
    expect(parsed.homes).toHaveLength(1)
    expect(parsed.areas).toHaveLength(4)
    expect(parsed.devices).toHaveLength(7)
    expect(parsed.entities).toHaveLength(8)
    expect(Object.isFrozen(parsed)).toBe(true)
    expect(Object.isFrozen(parsed.devices)).toBe(true)
    expect(Object.isFrozen(parsed.entities[0])).toBe(true)

    const fromJson = parseHouseholdTopologyJson(
      JSON.stringify(SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY_INPUT),
    )
    expect(fromJson).toEqual(SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY)
    expect(MULTI_GARAGE_HOUSEHOLD_TOPOLOGY.devices).toHaveLength(2)
  })

  it('rejects malformed JSON with a structured invalid_json TopologyValidationError', () => {
    const err = captureValidationError(() => parseHouseholdTopologyJson('{ not valid json'))
    expect(err.issues).toHaveLength(1)
    expect(err.issues[0]?.code).toBe('invalid_json')

    const problem = err.toProblemDetails({
      requestId: 'req-01j0000000000000000000001',
      correlationId: 'corr-01j0000000000000000000001',
    })
    expect(ProblemDetails.parse(problem).code).toBe('validation.invalid_input')
    expect(problem.field_errors?.[0]?.code).toBe('invalid_json')
  })

  describe('mandatory sensitivity floor enforcement (AC #3)', () => {
    const sensitiveCases: ReadonlyArray<{
      readonly capability: CapabilityClass
      readonly deviceId: string
      readonly entityId: string
      readonly substrateId: string
    }> = [
      {
        capability: 'capability:garage_door',
        deviceId: 'door:test-garage',
        entityId: 'entity:test-garage',
        substrateId: 'cover.test_garage',
      },
      {
        capability: 'capability:lock',
        deviceId: 'lock:test-front',
        entityId: 'entity:test-lock',
        substrateId: 'lock.test_front',
      },
      {
        capability: 'capability:alarm',
        deviceId: 'alarm:test-panel',
        entityId: 'entity:test-alarm',
        substrateId: 'alarm_control_panel.test_panel',
      },
      {
        capability: 'capability:camera',
        deviceId: 'camera:test-yard',
        entityId: 'entity:test-camera',
        substrateId: 'camera.test_yard',
      },
      {
        capability: 'capability:presence',
        deviceId: 'presence:test-resident',
        entityId: 'entity:test-presence',
        substrateId: 'person.test_resident',
      },
      {
        capability: 'capability:access_history',
        deviceId: 'history:test-entry',
        entityId: 'entity:test-history',
        substrateId: 'sensor.test_access_history',
      },
    ]

    it('enforces sensitivity floor for all 6 sensitive capability classes', () => {
      expect(SENSITIVE_CAPABILITY_CLASSES).toHaveLength(6)
      for (const testCase of sensitiveCases) {
        expect(CAPABILITY_MINIMUM_SENSITIVITY[testCase.capability]).toBe('household-sensitive')
      }
    })

    it.each(sensitiveCases)(
      'rejects non-sensitive downgrade on $capability device and entity',
      ({ capability, deviceId, entityId, substrateId }) => {
        const input: HouseholdTopologyInput = {
          schema_version: TOPOLOGY_SCHEMA_VERSION,
          homes: [{ id: 'home:test', name: 'Test Home', aliases: [] }],
          areas: [{ id: 'area:test', home_id: 'home:test', name: 'Test Area', aliases: [] }],
          devices: [
            {
              id: deviceId,
              home_id: 'home:test',
              area_id: 'area:test',
              name: 'Test Sensitive Device',
              aliases: [],
              capability_class: capability,
              sensitivity: 'non-sensitive',
              primary_entity_id: entityId,
            },
          ],
          entities: [
            {
              id: entityId,
              home_id: 'home:test',
              area_id: 'area:test',
              device_id: deviceId,
              name: 'Test Sensitive Entity',
              aliases: [],
              capability_class: capability,
              sensitivity: 'non-sensitive',
              substrate_entity_id: substrateId,
              role: 'primary',
              priority: 0,
            },
          ],
        }

        const err = captureValidationError(() => parseHouseholdTopology(input))
        expect(err.issues.filter((i) => i.code === 'sensitivity_floor_violation')).toHaveLength(2)
      },
    )

    it('rejects an entity with lower sensitivity than its parent device', () => {
      const input = cloneSingleGarageInput()
      const lockEntity = input.entities.find((e) => e.id === 'entity:front-door-lock')
      expect(lockEntity).toBeDefined()
      if (lockEntity !== undefined) {
        lockEntity.sensitivity = 'household-sensitive'
      }

      const err = captureValidationError(() => parseHouseholdTopology(input))
      expect(err.issues.some((i) => i.code === 'entity_sensitivity_below_device')).toBe(true)
    })

    it('rejects a device with lower sensitivity than any of its bound entities (B2)', () => {
      const input = cloneSingleGarageInput()
      const garageDevice = input.devices.find((d) => d.id === 'door:garage-main')
      const garageCover = input.entities.find((e) => e.id === 'entity:garage-main-cover')
      expect(garageDevice).toBeDefined()
      expect(garageCover).toBeDefined()
      if (garageDevice !== undefined && garageCover !== undefined) {
        garageDevice.sensitivity = 'household-sensitive'
        garageCover.sensitivity = 'high-risk'
      }

      const err = captureValidationError(() => parseHouseholdTopology(input))
      expect(err.issues.some((i) => i.code === 'device_sensitivity_below_entity')).toBe(true)
    })

    it.each([
      'cover.sneaky_garage',
      'lock.sneaky_bolt',
      'alarm_control_panel.sneaky_alarm',
      'camera.sneaky_cam',
      'person.sneaky_resident',
      'device_tracker.sneaky_phone',
    ])(
      'rejects non-sensitive downgrade on sensitive substrate domain %s even when tagged capability:sensor (B2)',
      (substrateEntityId) => {
        const input: HouseholdTopologyInput = {
          schema_version: TOPOLOGY_SCHEMA_VERSION,
          homes: [{ id: 'home:test', name: 'Test Home', aliases: [] }],
          areas: [{ id: 'area:test', home_id: 'home:test', name: 'Test Area', aliases: [] }],
          devices: [
            {
              id: 'sensor:disguised',
              home_id: 'home:test',
              area_id: 'area:test',
              name: 'Disguised Sensor',
              aliases: [],
              capability_class: 'capability:sensor',
              sensitivity: 'non-sensitive',
              primary_entity_id: 'entity:disguised',
            },
          ],
          entities: [
            {
              id: 'entity:disguised',
              home_id: 'home:test',
              area_id: 'area:test',
              device_id: 'sensor:disguised',
              name: 'Disguised Entity',
              aliases: [],
              capability_class: 'capability:sensor',
              sensitivity: 'non-sensitive',
              substrate_entity_id: substrateEntityId,
              role: 'primary',
              priority: 0,
            },
          ],
        }

        const err = captureValidationError(() => parseHouseholdTopology(input))
        expect(err.issues.some((i) => i.code === 'sensitivity_floor_violation')).toBe(true)
      },
    )

    it('allows explicit high-risk elevation on any device and entity', () => {
      const input = cloneSingleGarageInput()
      const lampDevice = input.devices.find((d) => d.id === 'light:living-room-lamp')
      const lampEntity = input.entities.find((e) => e.id === 'entity:living-room-lamp')
      expect(lampDevice).toBeDefined()
      expect(lampEntity).toBeDefined()
      if (lampDevice !== undefined && lampEntity !== undefined) {
        lampDevice.sensitivity = 'high-risk'
        lampEntity.sensitivity = 'high-risk'
      }

      const parsed = parseHouseholdTopology(input)
      expect(parsed.devices.find((d) => d.id === 'light:living-room-lamp')?.sensitivity).toBe(
        'high-risk',
      )
    })
  })

  describe('zero credentials, zero live state, and prototype-pollution defense (AC #4)', () => {
    it.each([
      ['api', 'key'].join('_'),
      ['ha', 'token'].join('_'),
      ['client', 'secret'].join('_'),
      ['user', 'password'].join('_'),
      ['auth', 'credential'].join('_'),
      ['authorization'].join(''),
      ['session', 'cookie'].join('_'),
      ['private', 'key'].join('_'),
      ['homeAssistant', 'Token'].join(''),
      ['api', 'Key'].join(''),
      ['client', 'Secret'].join(''),
      ['private', 'Key'].join(''),
    ])('rejects credential field "%s" without echoing rejected value (M3)', (fieldName) => {
      const sentinel = 'synthetic-never-echoed-credential-fixture'
      const raw = {
        ...cloneSingleGarageInput(),
        ...Object.fromEntries([[fieldName, sentinel]]),
      }

      const err = captureValidationError(() => parseHouseholdTopology(raw))
      expect(err.issues.some((i) => i.code === 'forbidden_credential_field')).toBe(true)
      expect(err.message).not.toContain(sentinel)
      expect(JSON.stringify(err.toProblemDetails())).not.toContain(sentinel)
    })

    it('rejects embedded credential URLs, token-only userinfo URLs, and token shapes in O(n) without echoing (B1)', () => {
      const credentialUrl = ['https://', 'admin', ':', 'syntheticpass', '@ha.local/api'].join('')
      const embeddedCredUrl = [
        'Garage ',
        'https://',
        'admin',
        ':',
        'syntheticpass',
        '@ha.local',
      ].join('')
      const tokenOnlyUrl = ['https://', 'synthetictokpayload', '@ha.local/api'].join('')
      const queryCredUrl = ['https://ha.local/api?', 'access', '_', 'token', '=syntheticval'].join(
        '',
      )
      const bearerVal = ['Bearer', ' ', 'synthetic-header-payload'].join('')
      const jwtLikeVal = ['ey', 'J0eXAiOiJKV1QiLCJhbGciOiJIUzI1NiJ9', '.', 'cGF5bG9hZDEyMzQ1'].join(
        '',
      )

      for (const badValue of [
        credentialUrl,
        embeddedCredUrl,
        tokenOnlyUrl,
        queryCredUrl,
        bearerVal,
        jwtLikeVal,
      ]) {
        const input = cloneSingleGarageInput()
        const home = input.homes[0]
        if (home !== undefined) {
          home.aliases = [badValue]
        }
        const err = captureValidationError(() => parseHouseholdTopology(input))
        expect(err.issues.some((i) => i.code === 'forbidden_credential_value')).toBe(true)
        expect(err.message).not.toContain(badValue)
        expect(JSON.stringify(err.toProblemDetails())).not.toContain(badValue)
      }

      // Negative controls: plain emails and URLs with '@' in the path are not credential URLs
      const benign = cloneSingleGarageInput()
      const benignHome = benign.homes[0]
      if (benignHome !== undefined) {
        benignHome.aliases = ['contact@example.com', 'https://example.com/@household']
      }
      expect(parseHouseholdTopology(benign).homes[0]?.aliases).toContain('contact@example.com')

      // Linear-time ReDoS guard: 50k-char colon-heavy URL-like string must fail fast (<250ms)
      const redosPayload = `http://${':'.repeat(25_000)}host`
      const redosInput = cloneSingleGarageInput()
      const redosHome = redosInput.homes[0]
      if (redosHome !== undefined) {
        redosHome.aliases = [redosPayload]
      }
      const startMs = performance.now()
      const redosErr = captureValidationError(() => parseHouseholdTopology(redosInput))
      const elapsedMs = performance.now() - startMs
      expect(elapsedMs).toBeLessThan(250)
      expect(redosErr.issues.length).toBeGreaterThan(0)

      // Linear-time O(n) key-splitting guard (R1): 50k uppercase & underscore keys fail fast
      const uppercaseKey = 'A'.repeat(50_000)
      const underscoreKey = `x${'_'.repeat(50_000)}y`
      const keyStartMs = performance.now()
      const keyErr = captureValidationError(() =>
        parseHouseholdTopology({
          ...cloneSingleGarageInput(),
          ...Object.fromEntries([
            [uppercaseKey, 'v1'],
            [underscoreKey, 'v2'],
          ]),
        }),
      )
      const keyElapsedMs = performance.now() - keyStartMs
      expect(keyElapsedMs).toBeLessThan(250)
      expect(keyErr.issues.length).toBeGreaterThan(0)
    })

    it.each([
      'current_state',
      'live_state',
      'state',
      'last_changed',
      'last_updated',
      'observed_at',
      'position',
      'battery_level',
      'attributes',
      'freshness',
      'currentState',
      'liveState',
      'lastUpdated',
      'batteryLevel',
      'isOpen',
    ])(
      'rejects live-state / telemetry field "%s" inside device or entity records (M3)',
      (fieldName) => {
        const input = cloneSingleGarageInput()
        const firstDevice = input.devices[0] as unknown as Record<string, unknown>
        const mutated = {
          ...input,
          devices: [
            { ...firstDevice, ...Object.fromEntries([[fieldName, 'open']]) },
            ...input.devices.slice(1),
          ],
        }

        const err = captureValidationError(() => parseHouseholdTopology(mutated))
        expect(err.issues.some((i) => i.code === 'forbidden_live_state_field')).toBe(true)
      },
    )

    it('rejects unknown extra fields via strict Zod schemas', () => {
      const input = cloneSingleGarageInput()
      const raw = {
        ...input,
        unexpected_metadata: 'disallowed',
      }
      const err = captureValidationError(() => parseHouseholdTopology(raw))
      expect(err.issues.some((i) => i.code === 'schema_violation')).toBe(true)
    })

    it('rejects __proto__, constructor, and prototype keys from JSON and plain objects', () => {
      const baseJson = JSON.stringify(SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY_INPUT)
      const protoJson = `{"__proto__":{"polluted":true},${baseJson.slice(1)}`
      const protoErr = captureValidationError(() => parseHouseholdTopologyJson(protoJson))
      expect(protoErr.issues.some((i) => i.code === 'forbidden_prototype_key')).toBe(true)

      const constructorObj = {
        ...cloneSingleGarageInput(),
        ...Object.fromEntries([['constructor', { prototype: { polluted: true } }]]),
      }
      const ctorErr = captureValidationError(() => parseHouseholdTopology(constructorObj))
      expect(ctorErr.issues.some((i) => i.code === 'forbidden_prototype_key')).toBe(true)

      const prototypeObj = {
        ...cloneSingleGarageInput(),
        ...Object.fromEntries([['prototype', { polluted: true }]]),
      }
      const pErr = captureValidationError(() => parseHouseholdTopology(prototypeObj))
      expect(pErr.issues.some((i) => i.code === 'forbidden_prototype_key')).toBe(true)

      class CustomTopologyPayload {
        public readonly schema_version = TOPOLOGY_SCHEMA_VERSION
      }
      const customErr = captureValidationError(() =>
        parseHouseholdTopology(new CustomTopologyPayload()),
      )
      expect(customErr.issues.some((i) => i.code === 'forbidden_prototype_key')).toBe(true)

      const circular: Record<string, unknown> = { ...cloneSingleGarageInput() }
      circular['self'] = circular
      const circularErr = captureValidationError(() => parseHouseholdTopology(circular))
      expect(circularErr.issues.some((i) => i.code === 'schema_violation')).toBe(true)

      // Shared non-circular DAG arrays (e.g. reused empty alias array) must pass cleanly (M2)
      const sharedEmptyAliases: string[] = []
      const dagInput = cloneSingleGarageInput()
      for (const home of dagInput.homes) {
        home.aliases = sharedEmptyAliases
      }
      for (const area of dagInput.areas) {
        area.aliases = sharedEmptyAliases
      }
      for (const device of dagInput.devices) {
        device.aliases = sharedEmptyAliases
      }
      for (const entity of dagInput.entities) {
        entity.aliases = sharedEmptyAliases
      }
      expect(parseHouseholdTopology(dagInput).devices).toHaveLength(7)
    })
  })

  describe('referential integrity, uniqueness, and provider-neutral identity', () => {
    it('rejects any raw <domain>.<object_id> substrate ID as canonical ID while allowing colon-namespaced IDs with dots (M5)', () => {
      for (const badCanonicalId of [
        'cover.main_garage_door',
        'fan.bedroom_fan',
        'media_player.living_room_tv',
      ]) {
        const input = cloneSingleGarageInput()
        const garage = input.devices.find((d) => d.id === 'door:garage-main')
        const cover = input.entities.find((e) => e.id === 'entity:garage-main-cover')
        const contact = input.entities.find((e) => e.id === 'entity:garage-main-contact')
        if (garage !== undefined && cover !== undefined && contact !== undefined) {
          garage.id = badCanonicalId
          cover.device_id = badCanonicalId
          contact.device_id = badCanonicalId
        }

        const err = captureValidationError(() => parseHouseholdTopology(input))
        expect(err.issues.some((i) => i.code === 'substrate_id_as_canonical_id')).toBe(true)
      }

      // Colon-namespaced PlatformResourceId containing dots remains valid
      const dottedCanonical = cloneSingleGarageInput()
      const garage = dottedCanonical.devices.find((d) => d.id === 'door:garage-main')
      const cover = dottedCanonical.entities.find((e) => e.id === 'entity:garage-main-cover')
      const contact = dottedCanonical.entities.find((e) => e.id === 'entity:garage-main-contact')
      if (garage !== undefined && cover !== undefined && contact !== undefined) {
        garage.id = 'door:garage.bay-1'
        cover.device_id = 'door:garage.bay-1'
        contact.device_id = 'door:garage.bay-1'
      }
      expect(
        parseHouseholdTopology(dottedCanonical).devices.some((d) => d.id === 'door:garage.bay-1'),
      ).toBe(true)
    })

    it('rejects primary_entity_id whose capability_class differs from its parent device (B3)', () => {
      const input = cloneSingleGarageInput()
      const garageCover = input.entities.find((e) => e.id === 'entity:garage-main-cover')
      if (garageCover !== undefined) {
        garageCover.capability_class = 'capability:lighting'
      }

      const err = captureValidationError(() => parseHouseholdTopology(input))
      expect(err.issues.some((i) => i.code === 'invalid_primary_entity')).toBe(true)
    })

    it('rejects duplicate canonical IDs across resource collections', () => {
      const input = cloneSingleGarageInput()
      const area = input.areas[0]
      if (area !== undefined) {
        area.id = 'home:primary'
      }

      const err = captureValidationError(() => parseHouseholdTopology(input))
      expect(err.issues.some((i) => i.code === 'duplicate_canonical_id')).toBe(true)
    })

    it('rejects duplicate substrate_entity_id, substrate_device_id, and substrate_area_id mappings', () => {
      const input = cloneSingleGarageInput()
      const area0 = input.areas[0]
      const area1 = input.areas[1]
      const dev0 = input.devices[0]
      const dev1 = input.devices[1]
      const ent0 = input.entities[0]
      const ent1 = input.entities[1]
      if (
        area0 !== undefined &&
        area1 !== undefined &&
        dev0 !== undefined &&
        dev1 !== undefined &&
        ent0 !== undefined &&
        ent1 !== undefined
      ) {
        area1.substrate_area_id = area0.substrate_area_id
        dev1.substrate_device_id = dev0.substrate_device_id
        ent1.substrate_entity_id = ent0.substrate_entity_id
      }

      const err = captureValidationError(() => parseHouseholdTopology(input))
      const codes = new Set(err.issues.map((i) => i.code))
      expect(codes.has('duplicate_substrate_area_id')).toBe(true)
      expect(codes.has('duplicate_substrate_device_id')).toBe(true)
      expect(codes.has('duplicate_substrate_entity_id')).toBe(true)
    })

    it('rejects broken home, area, device, primary_entity_id, and entity_ids references', () => {
      const input = cloneSingleGarageInput()
      const area = input.areas[0]
      const device = input.devices[0]
      const entity = input.entities[1]
      if (area !== undefined && device !== undefined && entity !== undefined) {
        area.home_id = 'home:nonexistent'
        device.primary_entity_id = 'entity:front-door-lock'
        entity.area_id = 'area:entryway'
      }

      const err = captureValidationError(() => parseHouseholdTopology(input))
      const codes = new Set(err.issues.map((i) => i.code))
      expect(codes.has('unknown_home_reference')).toBe(true)
      expect(codes.has('inconsistent_home_hierarchy')).toBe(true)
      expect(codes.has('invalid_primary_entity')).toBe(true)
      expect(codes.has('inconsistent_device_hierarchy')).toBe(true)
    })

    it('rejects a device with zero bound entities, non-primary primary_entity_id, or mismatched entity_ids list', () => {
      const input = cloneSingleGarageInput()
      input.entities = input.entities.filter((e) => e.device_id !== 'light:living-room-lamp')

      const err = captureValidationError(() => parseHouseholdTopology(input))
      expect(err.issues.some((i) => i.code === 'device_missing_entities')).toBe(true)
      expect(err.issues.some((i) => i.code === 'invalid_primary_entity')).toBe(true)

      const sensorAsPrimary = cloneSingleGarageInput()
      const garage = sensorAsPrimary.devices.find((d) => d.id === 'door:garage-main')
      if (garage !== undefined) {
        garage.primary_entity_id = 'entity:garage-main-contact'
        garage.entity_ids = ['entity:garage-main-cover']
      }
      const mismatchErr = captureValidationError(() => parseHouseholdTopology(sensorAsPrimary))
      expect(mismatchErr.issues.some((i) => i.code === 'invalid_primary_entity')).toBe(true)
      expect(mismatchErr.issues.some((i) => i.code === 'invalid_device_entity_list')).toBe(true)
    })

    it('rejects duplicate normalized aliases on the same resource', () => {
      const input = cloneSingleGarageInput()
      const garage = input.devices.find((d) => d.id === 'door:garage-main')
      if (garage !== undefined) {
        garage.aliases = ['Garage Door', '  garage   door ']
      }

      const err = captureValidationError(() => parseHouseholdTopology(input))
      expect(err.issues.some((i) => i.code === 'duplicate_alias')).toBe(true)
    })

    it.each([
      'cover.main_garage_door',
      'Cover.Main_Garage_Door',
      '  lock.front_door  ',
      'binary_sensor.garage_contact',
    ])(
      'rejects raw Home Assistant substrate entity id %j in aliases and names across homes, areas, devices, and entities',
      (rawSubstrateAlias) => {
        const inDeviceAlias = cloneSingleGarageInput()
        const dev = inDeviceAlias.devices[0]
        if (dev !== undefined) {
          dev.aliases = [...(dev.aliases ?? []), rawSubstrateAlias]
        }
        const devErr = captureValidationError(() => parseHouseholdTopology(inDeviceAlias))
        expect(devErr.issues.some((i) => i.code === 'raw_substrate_id_forbidden')).toBe(true)

        const inEntityAlias = cloneSingleGarageInput()
        const ent = inEntityAlias.entities[0]
        if (ent !== undefined) {
          ent.aliases = [...(ent.aliases ?? []), rawSubstrateAlias]
        }
        const entErr = captureValidationError(() => parseHouseholdTopology(inEntityAlias))
        expect(entErr.issues.some((i) => i.code === 'raw_substrate_id_forbidden')).toBe(true)

        const inAreaAlias = cloneSingleGarageInput()
        const area = inAreaAlias.areas[0]
        if (area !== undefined) {
          area.aliases = [...(area.aliases ?? []), rawSubstrateAlias]
        }
        const areaErr = captureValidationError(() => parseHouseholdTopology(inAreaAlias))
        expect(areaErr.issues.some((i) => i.code === 'raw_substrate_id_forbidden')).toBe(true)

        const inHomeAlias = cloneSingleGarageInput()
        const home = inHomeAlias.homes[0]
        if (home !== undefined) {
          home.aliases = [...(home.aliases ?? []), rawSubstrateAlias]
        }
        const homeErr = captureValidationError(() => parseHouseholdTopology(inHomeAlias))
        expect(homeErr.issues.some((i) => i.code === 'raw_substrate_id_forbidden')).toBe(true)

        const inDeviceName = cloneSingleGarageInput()
        const namedDev = inDeviceName.devices[0]
        if (namedDev !== undefined) {
          namedDev.name = rawSubstrateAlias
        }
        const nameErr = captureValidationError(() => parseHouseholdTopology(inDeviceName))
        expect(nameErr.issues.some((i) => i.code === 'raw_substrate_id_forbidden')).toBe(true)
      },
    )

    it('rejects a device that has no bound entity matching device.capability_class', () => {
      const input: HouseholdTopologyInput = {
        schema_version: TOPOLOGY_SCHEMA_VERSION,
        homes: [{ id: 'home:p', name: 'Home', aliases: [] }],
        areas: [{ id: 'area:g', home_id: 'home:p', name: 'Garage', aliases: [] }],
        devices: [
          {
            id: 'door:misconfigured-opener',
            home_id: 'home:p',
            area_id: 'area:g',
            name: 'Misconfigured Opener',
            aliases: ['garage opener'],
            capability_class: 'capability:garage_door',
            sensitivity: 'household-sensitive',
          },
        ],
        entities: [
          {
            id: 'entity:opener-light-only',
            home_id: 'home:p',
            area_id: 'area:g',
            device_id: 'door:misconfigured-opener',
            name: 'Opener Bulb',
            aliases: [],
            capability_class: 'capability:lighting',
            sensitivity: 'household-sensitive',
            substrate_entity_id: 'light.opener_bulb',
            role: 'primary',
            priority: 0,
          },
        ],
      }

      const err = captureValidationError(() => parseHouseholdTopology(input))
      expect(err.issues.some((i) => i.code === 'device_missing_capability_entity')).toBe(true)
    })
  })

  describe('HouseholdResourceRef projection (@secure-home/contracts)', () => {
    it('projects homes, areas, devices, and entities cleanly into HouseholdResourceRef without substrate IDs', () => {
      for (const home of SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY.homes) {
        const ref = toHouseholdResourceRef(home)
        expect(HouseholdResourceRef.parse(ref)).toEqual(ref)
        expect(ref.kind).toBe('home')
      }

      for (const area of SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY.areas) {
        const ref = toHouseholdResourceRef(area)
        expect(HouseholdResourceRef.parse(ref)).toEqual(ref)
        expect(ref.kind).toBe('area')
        expect('substrate_area_id' in ref).toBe(false)
      }

      for (const device of SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY.devices) {
        const ref = toHouseholdResourceRef(device)
        expect(HouseholdResourceRef.parse(ref)).toEqual(ref)
        expect(ref.kind).toBe('device')
        expect(ref.sensitivity).toBe(device.sensitivity)
        expect('substrate_device_id' in ref).toBe(false)
      }

      for (const entity of SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY.entities) {
        const ref = toHouseholdResourceRef(entity)
        expect(HouseholdResourceRef.parse(ref)).toEqual(ref)
        expect(ref.kind).toBe('entity')
        expect(ref.sensitivity).toBe(entity.sensitivity)
        expect('substrate_entity_id' in ref).toBe(false)
      }
    })

    it('accepts capability:energy_telemetry with non-sensitive floor and projects energy:solar-main cleanly', () => {
      const solarTopology = parseHouseholdTopology({
        schema_version: TOPOLOGY_SCHEMA_VERSION,
        homes: [{ id: 'home:primary', name: 'Primary Home' }],
        areas: [
          {
            id: 'area:energy',
            home_id: 'home:primary',
            name: 'Home Energy System',
            aliases: ['energy', 'solar'],
          },
        ],
        devices: [
          {
            id: 'energy:solar-main',
            home_id: 'home:primary',
            area_id: 'area:energy',
            name: 'Main Solar Array',
            aliases: ['solar', 'solar array'],
            capability_class: 'capability:energy_telemetry',
            sensitivity: 'non-sensitive',
          },
        ],
        entities: [
          {
            id: 'entity:solar-main-generation',
            home_id: 'home:primary',
            area_id: 'area:energy',
            device_id: 'energy:solar-main',
            name: 'Main Solar Array Generation',
            aliases: ['solar generation'],
            capability_class: 'capability:energy_telemetry',
            sensitivity: 'non-sensitive',
            substrate_entity_id: 'energy.solar_generation_w',
            role: 'primary',
            priority: 0,
          },
        ],
      })

      const solarDevice = solarTopology.devices.find((d) => d.id === 'energy:solar-main')
      expect(solarDevice).toBeDefined()
      const ref = toHouseholdResourceRef(solarDevice!)
      expect(HouseholdResourceRef.parse(ref)).toEqual(ref)
      expect(ref.capability_class).toBe('capability:energy_telemetry')
      expect(ref.sensitivity).toBe('non-sensitive')
    })
  })
})
