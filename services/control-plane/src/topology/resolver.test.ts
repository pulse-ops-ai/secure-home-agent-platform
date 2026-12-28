import { HouseholdResourceRef, ProblemDetails } from '@secure-home/contracts'
import { describe, expect, it } from 'vitest'

import { MULTI_GARAGE_HOUSEHOLD_TOPOLOGY, SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY } from './fixtures.js'
import {
  createTopologyIndex,
  findEntityBySubstrateId,
  HouseholdTopologyResolver,
  PUBLIC_RESOURCE_NOT_FOUND_DETAIL,
  resolutionFailureToProblemDetails,
  resolveTopologyReference,
} from './resolver.js'
import {
  parseHouseholdTopology,
  TOPOLOGY_SCHEMA_VERSION,
  type HouseholdTopology,
} from './schema.js'

describe('deterministic household topology resolver (issue #30)', () => {
  describe('single-garage household fixture (AC #1)', () => {
    const resolver = new HouseholdTopologyResolver(SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY)

    it('resolves "garage door" uniquely to door:garage-main -> cover.main_garage_door', () => {
      const result = resolver.resolve('garage door')
      expect(result.outcome).toBe('resolved')
      if (result.outcome !== 'resolved') return

      expect(HouseholdResourceRef.parse(result.resource)).toEqual({
        kind: 'device',
        id: 'door:garage-main',
        sensitivity: 'household-sensitive',
        home_id: 'home:primary',
        area_id: 'area:garage',
        capability_class: 'capability:garage_door',
      })
      expect(result.device.id).toBe('door:garage-main')
      expect(result.entity.id).toBe('entity:garage-main-cover')
      expect(result.substrate_entity_id).toBe('cover.main_garage_door')
      expect(result.matched_by).toBe('alias')
      expect(result.secondary_entities.map((e) => e.id)).toEqual(['entity:garage-main-contact'])
    })

    it('normalizes casing and internal ASCII whitespace deterministically', () => {
      const byAlias = resolver.resolve('   GARAGE   \t  Door  ')
      expect(byAlias.outcome).toBe('resolved')
      if (byAlias.outcome === 'resolved') {
        expect(byAlias.device.id).toBe('door:garage-main')
        expect(byAlias.matched_by).toBe('alias')
      }

      const byName = resolver.resolve('Main   Garage   Door')
      expect(byName.outcome).toBe('resolved')
      if (byName.outcome === 'resolved') {
        expect(byName.device.id).toBe('door:garage-main')
        expect(byName.matched_by).toBe('name')
      }

      const byCanonicalId = resolver.resolve('DOOR:GARAGE-MAIN')
      expect(byCanonicalId.outcome).toBe('resolved')
      if (byCanonicalId.outcome === 'resolved') {
        expect(byCanonicalId.device.id).toBe('door:garage-main')
        expect(byCanonicalId.matched_by).toBe('canonical_id')
      }
    })

    it('supports explicit entity ID and unique entity alias precedence over device primary entity', () => {
      const byEntityId = resolver.resolve('entity:garage-main-contact')
      expect(byEntityId.outcome).toBe('resolved')
      if (byEntityId.outcome === 'resolved') {
        expect(byEntityId.resource.kind).toBe('entity')
        expect(byEntityId.entity.id).toBe('entity:garage-main-contact')
        expect(byEntityId.substrate_entity_id).toBe('binary_sensor.main_garage_door_contact')
        expect(byEntityId.matched_by).toBe('canonical_id')
        expect(byEntityId.secondary_entities.map((e) => e.id)).toEqual(['entity:garage-main-cover'])
      }

      const byEntityAlias = resolver.resolve('garage reed switch')
      expect(byEntityAlias.outcome).toBe('resolved')
      if (byEntityAlias.outcome === 'resolved') {
        expect(byEntityAlias.resource.kind).toBe('entity')
        expect(byEntityAlias.entity.id).toBe('entity:garage-main-contact')
        expect(byEntityAlias.matched_by).toBe('alias')
      }
    })

    it('filters by area, home, and capabilityClass and reports exact mismatch reason codes', () => {
      const matchingScope = resolver.resolve({
        reference: 'garage door',
        home: 'Primary Residence',
        area: 'Garage',
        capabilityClass: 'capability:garage_door',
      })
      expect(matchingScope.outcome).toBe('resolved')

      const areaMismatch = resolver.resolve({
        reference: 'garage door',
        area: 'Living Room',
      })
      expect(areaMismatch.outcome).toBe('not_found')
      if (areaMismatch.outcome === 'not_found') {
        expect(areaMismatch.reason_code).toBe('area_mismatch')
      }

      const capMismatch = resolver.resolve({
        reference: 'garage door',
        capabilityClass: 'capability:lock',
      })
      expect(capMismatch.outcome).toBe('not_found')
      if (capMismatch.outcome === 'not_found') {
        expect(capMismatch.reason_code).toBe('capability_mismatch')
      }
    })

    it('keeps substrate entity IDs isolated from household reference resolution while supporting adapter reverse lookup', () => {
      const rawSubstrateQuery = resolver.resolve('cover.main_garage_door')
      expect(rawSubstrateQuery.outcome).toBe('not_found')
      if (rawSubstrateQuery.outcome === 'not_found') {
        expect(rawSubstrateQuery.reason_code).toBe('unknown_reference')
      }

      const reversed = findEntityBySubstrateId(
        SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY,
        'cover.main_garage_door',
      )
      expect(reversed?.id).toBe('entity:garage-main-cover')
      expect(resolver.findBySubstrateEntityId('cover.main_garage_door')?.id).toBe(
        'entity:garage-main-cover',
      )
    })
  })

  describe('multi-garage ambiguity and disambiguation (AC #2)', () => {
    const index = createTopologyIndex(MULTI_GARAGE_HOUSEHOLD_TOPOLOGY)

    it('returns explicit ambiguous outcome listing both doors for unqualified "garage door"', () => {
      const result = resolveTopologyReference(index, 'garage door')
      expect(result.outcome).toBe('ambiguous')
      if (result.outcome !== 'ambiguous') return

      expect(result.reason_code).toBe('ambiguous_alias')
      expect(result.candidates.map((c) => c.resource.id)).toEqual([
        'door:garage-left',
        'door:garage-right',
      ])
      expect(result.candidates.map((c) => c.substrate_entity_id)).toEqual([
        'cover.left_garage_door',
        'cover.right_garage_door',
      ])

      const problem = resolutionFailureToProblemDetails(result, {
        correlationId: 'corr-01j0000000000000000000002',
      })
      expect(ProblemDetails.parse(problem).code).toBe('state.ambiguous')
    })

    it('disambiguates deterministically via explicit alias, canonical ID, or area scope', () => {
      const leftByName = resolveTopologyReference(index, 'left garage door')
      expect(leftByName.outcome).toBe('resolved')
      if (leftByName.outcome === 'resolved') {
        expect(leftByName.device.id).toBe('door:garage-left')
        expect(leftByName.substrate_entity_id).toBe('cover.left_garage_door')
      }

      const rightByAlias = resolveTopologyReference(index, 'east garage door')
      expect(rightByAlias.outcome).toBe('resolved')
      if (rightByAlias.outcome === 'resolved') {
        expect(rightByAlias.device.id).toBe('door:garage-right')
        expect(rightByAlias.substrate_entity_id).toBe('cover.right_garage_door')
      }

      const leftByAreaScope = resolveTopologyReference(index, {
        reference: 'garage door',
        area: 'west bay',
      })
      expect(leftByAreaScope.outcome).toBe('resolved')
      if (leftByAreaScope.outcome === 'resolved') {
        expect(leftByAreaScope.device.id).toBe('door:garage-left')
      }

      const rightByCanonical = resolveTopologyReference(index, 'door:garage-right')
      expect(rightByCanonical.outcome).toBe('resolved')
      if (rightByCanonical.outcome === 'resolved') {
        expect(rightByCanonical.device.id).toBe('door:garage-right')
      }
    })
  })

  describe('entity precedence and equal-priority primary entity ties', () => {
    it('selects unique lowest-priority primary entity when primary_entity_id is omitted', () => {
      const topology = parseHouseholdTopology({
        schema_version: TOPOLOGY_SCHEMA_VERSION,
        homes: [{ id: 'home:p', name: 'Home', aliases: [] }],
        areas: [{ id: 'area:g', home_id: 'home:p', name: 'Garage', aliases: [] }],
        devices: [
          {
            id: 'door:priority-test',
            home_id: 'home:p',
            area_id: 'area:g',
            name: 'Priority Door',
            aliases: ['bay door'],
            capability_class: 'capability:garage_door',
            sensitivity: 'household-sensitive',
          },
        ],
        entities: [
          {
            id: 'entity:door-backup',
            home_id: 'home:p',
            area_id: 'area:g',
            device_id: 'door:priority-test',
            name: 'Backup Cover',
            aliases: [],
            capability_class: 'capability:garage_door',
            sensitivity: 'household-sensitive',
            substrate_entity_id: 'cover.backup_door',
            role: 'primary',
            priority: 5,
          },
          {
            id: 'entity:door-preferred',
            home_id: 'home:p',
            area_id: 'area:g',
            device_id: 'door:priority-test',
            name: 'Preferred Cover',
            aliases: [],
            capability_class: 'capability:garage_door',
            sensitivity: 'household-sensitive',
            substrate_entity_id: 'cover.preferred_door',
            role: 'primary',
            priority: 1,
          },
        ],
      })

      const result = resolveTopologyReference(topology, 'bay door')
      expect(result.outcome).toBe('resolved')
      if (result.outcome === 'resolved') {
        expect(result.entity.id).toBe('entity:door-preferred')
        expect(result.substrate_entity_id).toBe('cover.preferred_door')
      }
    })

    it('returns explicit ambiguous (multiple_primary_entities) when two primary entities tie on priority', () => {
      const topology = parseHouseholdTopology({
        schema_version: TOPOLOGY_SCHEMA_VERSION,
        homes: [{ id: 'home:p', name: 'Home', aliases: [] }],
        areas: [{ id: 'area:g', home_id: 'home:p', name: 'Garage', aliases: [] }],
        devices: [
          {
            id: 'door:tied-primary',
            home_id: 'home:p',
            area_id: 'area:g',
            name: 'Tied Garage Door',
            aliases: ['garage door'],
            capability_class: 'capability:garage_door',
            sensitivity: 'household-sensitive',
          },
        ],
        entities: [
          {
            id: 'entity:tied-b',
            home_id: 'home:p',
            area_id: 'area:g',
            device_id: 'door:tied-primary',
            name: 'Cover B',
            aliases: [],
            capability_class: 'capability:garage_door',
            sensitivity: 'household-sensitive',
            substrate_entity_id: 'cover.tied_b',
            role: 'primary',
            priority: 0,
          },
          {
            id: 'entity:tied-a',
            home_id: 'home:p',
            area_id: 'area:g',
            device_id: 'door:tied-primary',
            name: 'Cover A',
            aliases: [],
            capability_class: 'capability:garage_door',
            sensitivity: 'household-sensitive',
            substrate_entity_id: 'cover.tied_a',
            role: 'primary',
            priority: 0,
          },
        ],
      })

      const result = resolveTopologyReference(topology, 'garage door')
      expect(result.outcome).toBe('ambiguous')
      if (result.outcome !== 'ambiguous') return

      expect(result.reason_code).toBe('multiple_primary_entities')
      expect(result.candidates.map((c) => c.resource.id)).toEqual([
        'entity:tied-a',
        'entity:tied-b',
      ])
    })

    it('applies unique lowest priority among matching entities on the same device and flags cross-device collisions as ambiguous', () => {
      const topology = parseHouseholdTopology({
        schema_version: TOPOLOGY_SCHEMA_VERSION,
        homes: [
          { id: 'home:main', name: 'Main House', aliases: [] },
          { id: 'home:cabin', name: 'Lake Cabin', aliases: [] },
        ],
        areas: [
          { id: 'area:main-garage', home_id: 'home:main', name: 'Garage', aliases: [] },
          { id: 'area:cabin-garage', home_id: 'home:cabin', name: 'Garage', aliases: [] },
        ],
        devices: [
          {
            id: 'door:main-garage',
            home_id: 'home:main',
            area_id: 'area:main-garage',
            name: 'Main Bay',
            aliases: ['garage door'],
            capability_class: 'capability:garage_door',
            sensitivity: 'household-sensitive',
            primary_entity_id: 'entity:main-cover-fast',
          },
          {
            id: 'door:cabin-garage',
            home_id: 'home:cabin',
            area_id: 'area:cabin-garage',
            name: 'Cabin Bay',
            aliases: ['garage door', 'shared sensor'],
            capability_class: 'capability:garage_door',
            sensitivity: 'household-sensitive',
            primary_entity_id: 'entity:cabin-cover',
          },
        ],
        entities: [
          {
            id: 'entity:main-cover-fast',
            home_id: 'home:main',
            area_id: 'area:main-garage',
            device_id: 'door:main-garage',
            name: 'Fast Main Sensor',
            aliases: ['bay sensor', 'shared sensor'],
            capability_class: 'capability:garage_door',
            sensitivity: 'household-sensitive',
            substrate_entity_id: 'cover.main_fast',
            role: 'primary',
            priority: 1,
          },
          {
            id: 'entity:main-contact-slow',
            home_id: 'home:main',
            area_id: 'area:main-garage',
            device_id: 'door:main-garage',
            name: 'Slow Main Sensor',
            aliases: ['bay sensor'],
            capability_class: 'capability:garage_door',
            sensitivity: 'household-sensitive',
            substrate_entity_id: 'binary_sensor.main_slow',
            role: 'sensor',
            priority: 20,
          },
          {
            id: 'entity:cabin-cover',
            home_id: 'home:cabin',
            area_id: 'area:cabin-garage',
            device_id: 'door:cabin-garage',
            name: 'Cabin Cover',
            aliases: [],
            capability_class: 'capability:garage_door',
            sensitivity: 'household-sensitive',
            substrate_entity_id: 'cover.cabin_garage',
            role: 'primary',
            priority: 0,
          },
        ],
      })

      // Same-device entity alias collision resolved deterministically by lowest priority integer
      const sameDevice = resolveTopologyReference(topology, 'bay sensor')
      expect(sameDevice.outcome).toBe('resolved')
      if (sameDevice.outcome === 'resolved') {
        expect(sameDevice.entity.id).toBe('entity:main-cover-fast')
      }

      // Cross-device entity vs device alias collision MUST be ambiguous
      const crossDevice = resolveTopologyReference(topology, 'shared sensor')
      expect(crossDevice.outcome).toBe('ambiguous')
      if (crossDevice.outcome === 'ambiguous') {
        expect(crossDevice.candidates.map((c) => c.resource.id)).toEqual([
          'door:cabin-garage',
          'entity:main-cover-fast',
        ])
      }

      // Ambiguous area name across two homes is rejected until home scope is supplied
      const ambigArea = resolveTopologyReference(topology, {
        reference: 'garage door',
        area: 'Garage',
      })
      expect(ambigArea.outcome).toBe('ambiguous')

      const disambiguatedHome = resolveTopologyReference(topology, {
        reference: 'garage door',
        home: 'Lake Cabin',
        area: 'Garage',
      })
      expect(disambiguatedHome.outcome).toBe('resolved')
      if (disambiguatedHome.outcome === 'resolved') {
        expect(disambiguatedHome.device.id).toBe('door:cabin-garage')
        expect(disambiguatedHome.substrate_entity_id).toBe('cover.cabin_garage')
      }
    })

    it('enforces capabilityClass filter during device entity selection on multi-capability devices (B3)', () => {
      const topology = parseHouseholdTopology({
        schema_version: TOPOLOGY_SCHEMA_VERSION,
        homes: [{ id: 'home:p', name: 'Home', aliases: [] }],
        areas: [{ id: 'area:g', home_id: 'home:p', name: 'Garage', aliases: [] }],
        devices: [
          {
            id: 'door:combo-unpinned',
            home_id: 'home:p',
            area_id: 'area:g',
            name: 'Combo Opener Unpinned',
            aliases: ['combo opener'],
            capability_class: 'capability:garage_door',
            sensitivity: 'household-sensitive',
          },
          {
            id: 'door:combo-pinned',
            home_id: 'home:p',
            area_id: 'area:g',
            name: 'Combo Opener Pinned',
            aliases: ['pinned opener'],
            capability_class: 'capability:garage_door',
            sensitivity: 'household-sensitive',
            primary_entity_id: 'entity:pinned-cover',
          },
        ],
        entities: [
          {
            id: 'entity:combo-light',
            home_id: 'home:p',
            area_id: 'area:g',
            device_id: 'door:combo-unpinned',
            name: 'Combo Opener Bulb',
            aliases: [],
            capability_class: 'capability:lighting',
            sensitivity: 'household-sensitive',
            substrate_entity_id: 'light.combo_opener_bulb',
            role: 'primary',
            priority: 0,
          },
          {
            id: 'entity:combo-cover',
            home_id: 'home:p',
            area_id: 'area:g',
            device_id: 'door:combo-unpinned',
            name: 'Combo Opener Door',
            aliases: [],
            capability_class: 'capability:garage_door',
            sensitivity: 'household-sensitive',
            substrate_entity_id: 'cover.combo_opener_door',
            role: 'primary',
            priority: 5,
          },
          {
            id: 'entity:pinned-cover',
            home_id: 'home:p',
            area_id: 'area:g',
            device_id: 'door:combo-pinned',
            name: 'Pinned Opener Door',
            aliases: [],
            capability_class: 'capability:garage_door',
            sensitivity: 'household-sensitive',
            substrate_entity_id: 'cover.pinned_opener_door',
            role: 'primary',
            priority: 0,
          },
          {
            id: 'entity:pinned-light',
            home_id: 'home:p',
            area_id: 'area:g',
            device_id: 'door:combo-pinned',
            name: 'Pinned Opener Bulb',
            aliases: [],
            capability_class: 'capability:lighting',
            sensitivity: 'household-sensitive',
            substrate_entity_id: 'light.pinned_opener_bulb',
            role: 'secondary',
            priority: 10,
          },
        ],
      })

      // Unqualified lookup on multi-capability garage opener MUST default to device.capability_class
      // (capability:garage_door), NOT the lower-priority lighting entity!
      const unqualifiedByAlias = resolveTopologyReference(topology, 'combo opener')
      expect(unqualifiedByAlias.outcome).toBe('resolved')
      if (unqualifiedByAlias.outcome === 'resolved') {
        expect(unqualifiedByAlias.entity.id).toBe('entity:combo-cover')
        expect(unqualifiedByAlias.entity.capability_class).toBe('capability:garage_door')
        expect(unqualifiedByAlias.substrate_entity_id).toBe('cover.combo_opener_door')
        expect(unqualifiedByAlias.resource.capability_class).toBe('capability:garage_door')
      }

      const unqualifiedByCanonical = resolveTopologyReference(topology, 'door:combo-unpinned')
      expect(unqualifiedByCanonical.outcome).toBe('resolved')
      if (unqualifiedByCanonical.outcome === 'resolved') {
        expect(unqualifiedByCanonical.entity.id).toBe('entity:combo-cover')
        expect(unqualifiedByCanonical.substrate_entity_id).toBe('cover.combo_opener_door')
      }

      // Explicit capabilityClass: 'capability:lighting' still selects the opener light cleanly.
      const explicitLightByAlias = resolveTopologyReference(topology, {
        reference: 'combo opener',
        capabilityClass: 'capability:lighting',
      })
      expect(explicitLightByAlias.outcome).toBe('resolved')
      if (explicitLightByAlias.outcome === 'resolved') {
        expect(explicitLightByAlias.entity.id).toBe('entity:combo-light')
        expect(explicitLightByAlias.substrate_entity_id).toBe('light.combo_opener_bulb')
        expect(explicitLightByAlias.resource.capability_class).toBe('capability:lighting')
      }

      // Even though entity:combo-light has lower priority (0 < 5), capability:garage_door MUST select entity:combo-cover
      const byCanonicalDoor = resolveTopologyReference(topology, {
        reference: 'door:combo-unpinned',
        capabilityClass: 'capability:garage_door',
      })
      expect(byCanonicalDoor.outcome).toBe('resolved')
      if (byCanonicalDoor.outcome === 'resolved') {
        expect(byCanonicalDoor.entity.id).toBe('entity:combo-cover')
        expect(byCanonicalDoor.entity.capability_class).toBe('capability:garage_door')
        expect(byCanonicalDoor.resource.capability_class).toBe('capability:garage_door')
      }

      // Defense-in-depth on unvalidated topology: never silently select a lighting entity when
      // a capability:garage_door device has zero matching capability:garage_door entities.
      const unvalidatedMismatchedDevice: HouseholdTopology = {
        schema_version: TOPOLOGY_SCHEMA_VERSION,
        homes: [{ id: 'home:p', name: 'Home', aliases: [] }],
        areas: [{ id: 'area:g', home_id: 'home:p', name: 'Garage', aliases: [] }],
        devices: [
          {
            id: 'door:light-only-unvalidated',
            home_id: 'home:p',
            area_id: 'area:g',
            name: 'Broken Garage Opener',
            aliases: ['broken opener'],
            capability_class: 'capability:garage_door',
            sensitivity: 'household-sensitive',
          },
        ],
        entities: [
          {
            id: 'entity:broken-opener-bulb',
            home_id: 'home:p',
            area_id: 'area:g',
            device_id: 'door:light-only-unvalidated',
            name: 'Opener Light',
            aliases: [],
            capability_class: 'capability:lighting',
            sensitivity: 'household-sensitive',
            substrate_entity_id: 'light.broken_opener_bulb',
            role: 'primary',
            priority: 0,
          },
        ],
      }
      const failClosedDefault = resolveTopologyReference(
        unvalidatedMismatchedDevice,
        'broken opener',
      )
      expect(failClosedDefault.outcome).toBe('not_found')
      if (failClosedDefault.outcome === 'not_found') {
        expect(failClosedDefault.reason_code).toBe('capability_mismatch')
      }

      const byAliasLight = resolveTopologyReference(topology, {
        reference: 'pinned opener',
        capabilityClass: 'capability:lighting',
      })
      expect(byAliasLight.outcome).toBe('resolved')
      if (byAliasLight.outcome === 'resolved') {
        expect(byAliasLight.entity.id).toBe('entity:pinned-light')
        expect(byAliasLight.resource.capability_class).toBe('capability:lighting')
      }

      const unmatchedCapability = resolveTopologyReference(topology, {
        reference: 'door:combo-unpinned',
        capabilityClass: 'capability:lock',
      })
      expect(unmatchedCapability.outcome).toBe('not_found')
      if (unmatchedCapability.outcome === 'not_found') {
        expect(unmatchedCapability.reason_code).toBe('capability_mismatch')
      }
    })

    it('prioritizes exact canonical home and area IDs in scope filters over colliding aliases (M4)', () => {
      const topology = parseHouseholdTopology({
        schema_version: TOPOLOGY_SCHEMA_VERSION,
        homes: [
          { id: 'home:alpha', name: 'Alpha Home', aliases: [] },
          { id: 'home:beta', name: 'Beta Home', aliases: ['home:alpha'] },
        ],
        areas: [
          { id: 'area:alpha-bay', home_id: 'home:alpha', name: 'Alpha Bay', aliases: [] },
          {
            id: 'area:beta-bay',
            home_id: 'home:beta',
            name: 'Beta Bay',
            aliases: ['area:alpha-bay'],
          },
        ],
        devices: [
          {
            id: 'door:alpha',
            home_id: 'home:alpha',
            area_id: 'area:alpha-bay',
            name: 'Alpha Door',
            aliases: ['bay door'],
            capability_class: 'capability:garage_door',
            sensitivity: 'household-sensitive',
            primary_entity_id: 'entity:alpha-cover',
          },
          {
            id: 'door:beta',
            home_id: 'home:beta',
            area_id: 'area:beta-bay',
            name: 'Beta Door',
            aliases: ['bay door'],
            capability_class: 'capability:garage_door',
            sensitivity: 'household-sensitive',
            primary_entity_id: 'entity:beta-cover',
          },
        ],
        entities: [
          {
            id: 'entity:alpha-cover',
            home_id: 'home:alpha',
            area_id: 'area:alpha-bay',
            device_id: 'door:alpha',
            name: 'Alpha Cover',
            aliases: [],
            capability_class: 'capability:garage_door',
            sensitivity: 'household-sensitive',
            substrate_entity_id: 'cover.alpha_bay',
            role: 'primary',
            priority: 0,
          },
          {
            id: 'entity:beta-cover',
            home_id: 'home:beta',
            area_id: 'area:beta-bay',
            device_id: 'door:beta',
            name: 'Beta Cover',
            aliases: [],
            capability_class: 'capability:garage_door',
            sensitivity: 'household-sensitive',
            substrate_entity_id: 'cover.beta_bay',
            role: 'primary',
            priority: 0,
          },
        ],
      })

      const byCanonicalHome = resolveTopologyReference(topology, {
        reference: 'bay door',
        home: 'home:alpha',
      })
      expect(byCanonicalHome.outcome).toBe('resolved')
      if (byCanonicalHome.outcome === 'resolved') {
        expect(byCanonicalHome.device.id).toBe('door:alpha')
      }

      const byCanonicalArea = resolveTopologyReference(topology, {
        reference: 'bay door',
        area: 'area:alpha-bay',
      })
      expect(byCanonicalArea.outcome).toBe('resolved')
      if (byCanonicalArea.outcome === 'resolved') {
        expect(byCanonicalArea.device.id).toBe('door:alpha')
      }

      const mismatchedCanonicalScope = resolveTopologyReference(topology, {
        reference: 'bay door',
        home: 'home:beta',
        area: 'area:alpha-bay',
      })
      expect(mismatchedCanonicalScope.outcome).toBe('not_found')
      if (mismatchedCanonicalScope.outcome === 'not_found') {
        expect(mismatchedCanonicalScope.reason_code).toBe('area_mismatch')
      }
    })

    it('never downgrades projected resource sensitivity below entity sensitivity even on unvalidated input (B2 defense-in-depth)', () => {
      const unvalidatedTopology: HouseholdTopology = {
        schema_version: TOPOLOGY_SCHEMA_VERSION,
        homes: [{ id: 'home:p', name: 'Home', aliases: [] }],
        areas: [{ id: 'area:g', home_id: 'home:p', name: 'Garage', aliases: [] }],
        devices: [
          {
            id: 'door:unvalidated',
            home_id: 'home:p',
            area_id: 'area:g',
            name: 'Unvalidated Door',
            aliases: ['unvalidated door'],
            capability_class: 'capability:garage_door',
            sensitivity: 'non-sensitive',
            primary_entity_id: 'entity:unvalidated-cover',
          },
        ],
        entities: [
          {
            id: 'entity:unvalidated-cover',
            home_id: 'home:p',
            area_id: 'area:g',
            device_id: 'door:unvalidated',
            name: 'Unvalidated Cover',
            aliases: [],
            capability_class: 'capability:garage_door',
            sensitivity: 'high-risk',
            substrate_entity_id: 'cover.unvalidated_door',
            role: 'primary',
            priority: 0,
          },
        ],
      }

      const result = resolveTopologyReference(unvalidatedTopology, 'unvalidated door')
      expect(result.outcome).toBe('resolved')
      if (result.outcome === 'resolved') {
        expect(result.resource.sensitivity).toBe('high-risk')
      }
    })
  })

  describe('zero fuzzy matching and prototype-key query safety', () => {
    const resolver = new HouseholdTopologyResolver(SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY)

    it.each(['garag dor', 'garage doors', 'garage', 'main garage', 'door:garage-mai', '', '   '])(
      'never fuzzy-guesses for non-matching query %j',
      (query) => {
        const result = resolver.resolve(query)
        expect(result.outcome).toBe('not_found')
        if (result.outcome === 'not_found') {
          expect(result.reason_code).toBe('unknown_reference')
          const problem = resolutionFailureToProblemDetails(result)
          expect(ProblemDetails.parse(problem).code).toBe('resource.not_found')
        }
      },
    )

    it.each(['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty'])(
      'safely returns not_found for Object.prototype key query %j',
      (protoQuery) => {
        const result = resolver.resolve(protoQuery)
        expect(result.outcome).toBe('not_found')
        if (result.outcome === 'not_found') {
          expect(result.reason_code).toBe('unknown_reference')
        }
      },
    )

    it('emits identical non-disclosing public ProblemDetails and sanitized details across nonexistent, area, home, and capability mismatches', () => {
      const nonexistent = resolver.resolve({ reference: 'completely nonexistent device' })
      const areaMismatchByAlias = resolver.resolve({
        reference: 'garage door',
        area: 'area:living-room',
      })
      const areaMismatchByDeviceId = resolver.resolve({
        reference: 'door:garage-main',
        area: 'area:living-room',
      })
      const areaMismatchByEntityId = resolver.resolve({
        reference: 'entity:garage-main-cover',
        area: 'area:living-room',
      })
      const homeMismatch = resolver.resolve({
        reference: 'garage door',
        home: 'home:unknown-residence',
      })
      const capabilityMismatchByAlias = resolver.resolve({
        reference: 'front lock',
        capabilityClass: 'capability:garage_door',
      })
      const capabilityMismatchByEntityId = resolver.resolve({
        reference: 'entity:front-door-lock',
        capabilityClass: 'capability:garage_door',
      })
      const capabilityMismatchByDeviceId = resolver.resolve({
        reference: 'lock:front-door',
        capabilityClass: 'capability:garage_door',
      })

      const cases = [
        nonexistent,
        areaMismatchByAlias,
        areaMismatchByDeviceId,
        areaMismatchByEntityId,
        homeMismatch,
        capabilityMismatchByAlias,
        capabilityMismatchByEntityId,
        capabilityMismatchByDeviceId,
      ]

      const correlation = {
        requestId: 'req-01j0000000000000000000099',
        correlationId: 'corr-01j0000000000000000000099',
      }
      expect(nonexistent.outcome).toBe('not_found')
      if (nonexistent.outcome !== 'not_found') return
      const baselineProblem = ProblemDetails.parse(
        resolutionFailureToProblemDetails(nonexistent, correlation),
      )

      expect(baselineProblem.status).toBe(404)
      expect(baselineProblem.code).toBe('resource.not_found')
      expect(baselineProblem.title).toBe('Household resource not found')
      expect(baselineProblem.detail).toBe(PUBLIC_RESOURCE_NOT_FOUND_DETAIL)

      const forbiddenLeaks = [
        'door:garage-main',
        'entity:garage-main-cover',
        'lock:front-door',
        'entity:front-door-lock',
        'area:living-room',
        'area:garage',
        'area:entryway',
        'home:primary',
        'home:unknown-residence',
        'capability:lock',
        'capability:garage_door',
        'exists',
        'outside',
        'belong',
        'expected',
      ]

      for (const outcome of cases) {
        expect(outcome.outcome).toBe('not_found')
        if (outcome.outcome !== 'not_found') continue

        expect(outcome.detail).toBe(PUBLIC_RESOURCE_NOT_FOUND_DETAIL)
        const problem = ProblemDetails.parse(
          resolutionFailureToProblemDetails(outcome, correlation),
        )
        expect(problem).toEqual(baselineProblem)

        const serialized = JSON.stringify({ detail: outcome.detail, problem })
        for (const leak of forbiddenLeaks) {
          expect(serialized, `not_found output must not leak "${leak}"`).not.toContain(leak)
        }
      }
    })
  })
})
