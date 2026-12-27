/**
 * Household resource identity and sensitivity contracts (ADR-0008 §5, ADR-0012 §7).
 *
 * Provider-neutral by construction: a household resource is identified by a
 * platform-owned identifier and explicit kind + sensitivity classification,
 * never by a device-substrate entity identifier.
 */
import { z } from 'zod'
import { SemVer } from '../primitives/index.js'

export const HOUSEHOLD_RESOURCE_ID = 'household-resource' as const
export const HOUSEHOLD_RESOURCE_VERSION = '1.0.0' as const

export const HOUSEHOLD_RESOURCE_KINDS = [
  'home',
  'area',
  'device',
  'entity',
  'capability_class',
] as const

export const HouseholdResourceKind = z.enum(HOUSEHOLD_RESOURCE_KINDS).meta({
  id: 'HouseholdResourceKind',
  title: 'Household resource kind',
  description:
    'Canonical household resource classification used in authorization, state reads, and audit (ADR-0008).',
  examples: ['device', 'area', 'home'],
})

export const RESOURCE_SENSITIVITIES = ['non-sensitive', 'household-sensitive', 'high-risk'] as const

export const ResourceSensitivity = z.enum(RESOURCE_SENSITIVITIES).meta({
  id: 'ResourceSensitivity',
  title: 'Resource sensitivity',
  description:
    'Declared sensitivity tier of a household resource or operation; sensitivity is declared explicitly, never inferred.',
  examples: ['non-sensitive', 'household-sensitive', 'high-risk'],
})

export const PlatformResourceId = z
  .string()
  .regex(
    /^[a-z0-9][a-z0-9._:-]{0,127}$/,
    'platform resource id: lowercase alphanumeric and ._:-, <=128 chars',
  )
  .meta({
    id: 'PlatformResourceId',
    title: 'Platform resource identifier',
    description:
      'Stable, provider-neutral platform resource identifier. Never requires or exposes a downstream device-substrate entity ID.',
    examples: ['door:garage-main', 'area:garage', 'home:primary'],
  })

export const HouseholdResourceRef = z
  .strictObject({
    kind: HouseholdResourceKind,
    id: PlatformResourceId,
    sensitivity: ResourceSensitivity,
    home_id: PlatformResourceId.optional().meta({
      description: 'Optional enclosing home identifier for relationship inheritance.',
      examples: ['home:primary'],
    }),
    area_id: PlatformResourceId.optional().meta({
      description: 'Optional enclosing area identifier for relationship inheritance.',
      examples: ['area:garage'],
    }),
    capability_class: PlatformResourceId.optional().meta({
      description: 'Optional capability class identifier associated with this resource.',
      examples: ['capability:garage_door'],
    }),
  })
  .meta({
    id: 'HouseholdResourceRef',
    title: 'Household resource reference',
    description:
      'Canonical provider-neutral reference to a household resource with explicit sensitivity classification.',
    examples: [
      {
        kind: 'device',
        id: 'door:garage-main',
        sensitivity: 'household-sensitive',
        home_id: 'home:primary',
        area_id: 'area:garage',
        capability_class: 'capability:garage_door',
      },
    ],
  })

export const HouseholdResourceContract = z
  .strictObject({
    contract_id: z.literal(HOUSEHOLD_RESOURCE_ID).meta({
      description: 'Stable contract identifier.',
      examples: [HOUSEHOLD_RESOURCE_ID],
    }),
    contract_version: z.literal(HOUSEHOLD_RESOURCE_VERSION).meta({
      description: 'Exact semantic version of this contract.',
      examples: [HOUSEHOLD_RESOURCE_VERSION],
    }),
    resource: HouseholdResourceRef,
  })
  .meta({
    id: 'HouseholdResourceContract',
    title: 'Household resource contract',
    description: 'Versioned canonical household resource identity and sensitivity document.',
    examples: [
      {
        contract_id: HOUSEHOLD_RESOURCE_ID,
        contract_version: HOUSEHOLD_RESOURCE_VERSION,
        resource: {
          kind: 'device',
          id: 'door:garage-main',
          sensitivity: 'household-sensitive',
          home_id: 'home:primary',
          area_id: 'area:garage',
          capability_class: 'capability:garage_door',
        },
      },
    ],
  })

export type HouseholdResourceKindT = z.infer<typeof HouseholdResourceKind>
export type ResourceSensitivityT = z.infer<typeof ResourceSensitivity>
export type PlatformResourceIdT = z.infer<typeof PlatformResourceId>
export type HouseholdResourceRefT = z.infer<typeof HouseholdResourceRef>
export type HouseholdResourceContractT = z.infer<typeof HouseholdResourceContract>

SemVer.parse(HOUSEHOLD_RESOURCE_VERSION)
