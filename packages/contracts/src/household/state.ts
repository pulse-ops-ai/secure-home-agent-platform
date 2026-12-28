/**
 * Canonical household state outcome and garage-door read-only state contracts
 * (Issue #28, ADR-0009, ADR-0012 §7, docs/architecture/api-contract-model.md).
 *
 * Keeps `known` (with orthogonal `fresh` | `stale` freshness), `unknown`,
 * `unavailable`, and `ambiguous` strictly distinct and uncollapsible.
 */
import { z } from 'zod'
import { SemVer } from '../primitives/index.js'
import { HouseholdResourceRef } from './resource.js'

export const HOUSEHOLD_STATE_ID = 'household-state' as const
export const HOUSEHOLD_STATE_VERSION = '2.0.0' as const

export const GARAGE_DOOR_KNOWN_POSITIONS = [
  'open',
  'closed',
  'opening',
  'closing',
  'stopped_or_partial',
] as const

export const GarageDoorKnownPosition = z.enum(GARAGE_DOOR_KNOWN_POSITIONS).meta({
  id: 'GarageDoorKnownPosition',
  title: 'Garage door known physical position',
  description:
    'Established physical position of a garage door. Admits only observed physical positions — `unknown` and `unavailable` belong in their dedicated outcome branches.',
  'x-agent-guidance':
    'Never report "closed" unless outcome is "known" and position is exactly "closed". Treat "stopped_or_partial" as not closed.',
  examples: ['closed', 'open', 'stopped_or_partial'],
})

export const GARAGE_DOOR_POSITIONS = [
  ...GARAGE_DOOR_KNOWN_POSITIONS,
  'unavailable',
  'unknown',
] as const

export const GarageDoorPosition = z.enum(GARAGE_DOOR_POSITIONS).meta({
  id: 'GarageDoorPosition',
  title: 'Garage door position vocabulary',
  description:
    'Full 7-state garage-door observation vocabulary covering physical positions plus non-established (`unknown`) and unreachable (`unavailable`) states.',
  'x-agent-guidance': 'Never treat "unknown", "unavailable", or "stopped_or_partial" as "closed".',
  examples: ['closed', 'open', 'stopped_or_partial', 'unavailable', 'unknown'],
})

export const STATE_FRESHNESS_STATUSES = ['fresh', 'stale'] as const

export const StateFreshnessStatus = z.enum(STATE_FRESHNESS_STATUSES).meta({
  id: 'StateFreshnessStatus',
  title: 'State freshness status',
  description:
    'Orthogonal freshness of a known observation. `stale` means a real value older than the freshness budget — never collapsed into `unknown` or `unavailable`.',
  examples: ['fresh', 'stale'],
})

export const StateFreshness = z
  .strictObject({
    status: StateFreshnessStatus,
    observed_at: z.iso.datetime().meta({
      description: 'UTC ISO-8601 timestamp when the state was physically observed.',
      examples: ['2026-08-06T12:00:00Z'],
    }),
    received_at: z.iso.datetime().meta({
      description: 'UTC ISO-8601 timestamp when the platform received or normalized the reading.',
      examples: ['2026-08-06T12:00:01Z'],
    }),
    max_age_seconds: z
      .int()
      .positive()
      .optional()
      .meta({
        description: 'Optional freshness budget in seconds against which staleness was evaluated.',
        examples: [60],
      }),
  })
  .meta({
    id: 'StateFreshness',
    title: 'State freshness metadata',
    description:
      'Orthogonal timing and freshness metadata attached to a known household state observation.',
    examples: [
      {
        status: 'fresh',
        observed_at: '2026-08-06T12:00:00Z',
        received_at: '2026-08-06T12:00:01Z',
        max_age_seconds: 60,
      },
    ],
  })

export const STATE_OUTCOME_KINDS = ['known', 'unknown', 'unavailable', 'ambiguous'] as const

export const StateOutcomeKind = z.enum(STATE_OUTCOME_KINDS).meta({
  id: 'StateOutcomeKind',
  title: 'Household state outcome kind',
  description:
    'Discriminant separating established observations (`known`) from unestablished (`unknown`), unreachable (`unavailable`), and conflicting (`ambiguous`) outcomes.',
  examples: ['known', 'unknown', 'unavailable', 'ambiguous'],
})

export const UNKNOWN_STATE_REASONS = [
  'never_observed',
  'unmapped_source_state',
  'sensor_indeterminate',
  'state_unestablished',
] as const

export const UnknownStateReason = z.enum(UNKNOWN_STATE_REASONS).meta({
  id: 'UnknownStateReason',
  title: 'Unknown state reason',
  description: 'Machine-readable reason why a resource state could not be established.',
  examples: ['never_observed', 'sensor_indeterminate'],
})

export const UNAVAILABLE_STATE_REASONS = [
  'dependency_unreachable',
  'device_offline',
  'source_timeout',
  'adapter_unavailable',
] as const

export const UnavailableStateReason = z.enum(UNAVAILABLE_STATE_REASONS).meta({
  id: 'UnavailableStateReason',
  title: 'Unavailable state reason',
  description: 'Machine-readable reason why a state source or device was unavailable.',
  examples: ['dependency_unreachable', 'device_offline'],
})

export const AMBIGUOUS_STATE_REASONS = [
  'conflicting_sensors',
  'conflicting_sources',
  'partial_transition_conflict',
] as const

export const AmbiguousStateReason = z.enum(AMBIGUOUS_STATE_REASONS).meta({
  id: 'AmbiguousStateReason',
  title: 'Ambiguous state reason',
  description: 'Machine-readable reason why state sources disagreed without a trustworthy winner.',
  examples: ['conflicting_sensors', 'conflicting_sources'],
})

export const GarageDoorKnownValue = z
  .strictObject({
    position: GarageDoorKnownPosition,
  })
  .meta({
    id: 'GarageDoorKnownValue',
    title: 'Garage door known value',
    description: 'Established physical position value for a garage door.',
    examples: [{ position: 'closed' }, { position: 'open' }],
  })

export interface StateOutcomeMeta {
  readonly id: string
  readonly title: string
  readonly description: string
  readonly examples?: readonly unknown[]
  readonly 'x-sensitivity'?: string
  readonly 'x-agent-guidance'?: string
  readonly [key: string]: unknown
}

const canonicalCandidateKey = (value: unknown): string => {
  if (value === undefined) {
    return 'undefined'
  }
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalCandidateKey(item)).join(',')}]`
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalCandidateKey(v)}`).join(',')}}`
}

const hasAllDistinctCandidates = (items: readonly unknown[]): boolean => {
  const seen = new Set<string>()
  for (const item of items) {
    const key = canonicalCandidateKey(item)
    if (seen.has(key)) return false
    seen.add(key)
  }
  return seen.size >= 2
}

/**
 * Reusable factory for canonical household state outcomes keeping `known`
 * (with orthogonal freshness), `unknown`, `unavailable`, and `ambiguous`
 * strictly distinct in both TypeScript and generated JSON Schema.
 */
export const createHouseholdStateOutcomeSchema = <
  TValue extends z.ZodType,
  TCandidate extends z.ZodType,
>(
  valueSchema: TValue,
  candidateSchema: TCandidate,
  meta: StateOutcomeMeta,
): z.ZodDiscriminatedUnion<
  [
    z.ZodObject<
      {
        outcome: z.ZodLiteral<'known'>
        resource: typeof HouseholdResourceRef
        value: TValue
        freshness: typeof StateFreshness
      },
      z.core.$strict
    >,
    z.ZodObject<
      {
        outcome: z.ZodLiteral<'unknown'>
        resource: typeof HouseholdResourceRef
        reason_code: typeof UnknownStateReason
        detail: z.ZodString
        evaluated_at: z.ZodISODateTime
        last_known_observed_at: z.ZodOptional<z.ZodISODateTime>
      },
      z.core.$strict
    >,
    z.ZodObject<
      {
        outcome: z.ZodLiteral<'unavailable'>
        resource: typeof HouseholdResourceRef
        unavailable_dependency: z.ZodString
        reason_code: typeof UnavailableStateReason
        detail: z.ZodString
        evaluated_at: z.ZodISODateTime
        last_known_observed_at: z.ZodOptional<z.ZodISODateTime>
      },
      z.core.$strict
    >,
    z.ZodObject<
      {
        outcome: z.ZodLiteral<'ambiguous'>
        resource: typeof HouseholdResourceRef
        reason_code: typeof AmbiguousStateReason
        candidate_states: z.ZodArray<TCandidate>
        detail: z.ZodString
        evaluated_at: z.ZodISODateTime
      },
      z.core.$strict
    >,
  ],
  'outcome'
> =>
  z
    .discriminatedUnion('outcome', [
      z
        .strictObject({
          outcome: z.literal('known').meta({
            description: 'Physical state is established and carries orthogonal freshness metadata.',
            examples: ['known'],
          }),
          resource: HouseholdResourceRef,
          value: valueSchema,
          freshness: StateFreshness,
        })
        .meta({
          title: 'Known household state outcome',
          description:
            'Established state observation carrying the typed value and orthogonal freshness metadata (`fresh` or `stale`).',
        }),
      z
        .strictObject({
          outcome: z.literal('unknown').meta({
            description: 'State could not be established; distinct from unavailable and stale.',
            examples: ['unknown'],
          }),
          resource: HouseholdResourceRef,
          reason_code: UnknownStateReason,
          detail: z
            .string()
            .min(1)
            .meta({
              description: 'Explanation of why the state could not be established.',
              examples: ['No position observation has been recorded since startup.'],
            }),
          evaluated_at: z.iso.datetime().meta({
            description: 'UTC ISO-8601 timestamp when the platform evaluated this outcome.',
            examples: ['2026-08-06T12:00:05Z'],
          }),
          last_known_observed_at: z.iso
            .datetime()
            .optional()
            .meta({
              description:
                'Optional UTC timestamp of a historical observation; never treated as current state.',
              examples: ['2026-08-06T10:00:00Z'],
            }),
        })
        .meta({
          title: 'Unknown household state outcome',
          description:
            'Honest answer when the platform cannot establish the physical state without guessing.',
        }),
      z
        .strictObject({
          outcome: z.literal('unavailable').meta({
            description:
              'State source or device was unreachable or unhealthy; names the unavailable dependency.',
            examples: ['unavailable'],
          }),
          resource: HouseholdResourceRef,
          unavailable_dependency: z
            .string()
            .min(1)
            .meta({
              description:
                'Named dependency or substrate boundary that was unreachable or unhealthy (ADR-0009).',
              examples: ['device-state-adapter'],
            }),
          reason_code: UnavailableStateReason,
          detail: z
            .string()
            .min(1)
            .meta({
              description: 'Explanation of the unavailability without leaking internal secrets.',
              examples: ['Device state adapter timed out before returning a reading.'],
            }),
          evaluated_at: z.iso.datetime().meta({
            description: 'UTC ISO-8601 timestamp when unavailability was observed.',
            examples: ['2026-08-06T12:00:05Z'],
          }),
          last_known_observed_at: z.iso
            .datetime()
            .optional()
            .meta({
              description:
                'Optional UTC timestamp of the last prior observation before unavailability.',
              examples: ['2026-08-06T11:30:00Z'],
            }),
        })
        .meta({
          title: 'Unavailable household state outcome',
          description:
            'Explicit unavailability naming the failed dependency rather than collapsing into unknown or stale.',
        }),
      z
        .strictObject({
          outcome: z.literal('ambiguous').meta({
            description:
              'Multiple sources or sensors reported conflicting states with no trustworthy winner.',
            examples: ['ambiguous'],
          }),
          resource: HouseholdResourceRef,
          reason_code: AmbiguousStateReason,
          candidate_states: z
            .array(candidateSchema)
            .min(2)
            .refine(hasAllDistinctCandidates, {
              message:
                'Ambiguous outcome requires at least two distinct candidate states without duplicates.',
            })
            .meta({
              uniqueItems: true,
              description:
                'At least two distinct conflicting candidate observations reported by independent sources.',
            }),
          detail: z
            .string()
            .min(1)
            .meta({
              description: 'Explanation of the conflicting readings.',
              examples: ['Reed switch reports closed while tilt sensor reports open.'],
            }),
          evaluated_at: z.iso.datetime().meta({
            description: 'UTC ISO-8601 timestamp when the conflict was detected.',
            examples: ['2026-08-06T12:00:05Z'],
          }),
        })
        .meta({
          title: 'Ambiguous household state outcome',
          description:
            'Explicit representation of conflicting physical observations rather than picking an arbitrary winner.',
        }),
    ])
    .meta(meta)

const EXAMPLE_GARAGE_RESOURCE = {
  kind: 'device' as const,
  id: 'door:garage-main',
  sensitivity: 'household-sensitive' as const,
  home_id: 'home:primary',
  area_id: 'area:garage',
  capability_class: 'capability:garage_door',
}

export const GarageDoorStateOutcome = createHouseholdStateOutcomeSchema(
  GarageDoorKnownValue,
  GarageDoorKnownPosition,
  {
    id: 'GarageDoorStateOutcome',
    title: 'Garage door state outcome',
    description:
      'Deterministic, read-only state outcome of one garage door keeping known (fresh/stale), unknown, unavailable, and ambiguous strictly distinct.',
    'x-sensitivity': 'household-sensitive',
    'x-agent-guidance':
      'Never report "closed" unless outcome is "known" and value.position is exactly "closed". If freshness.status is "stale", disclose staleness and observed_at. If outcome is "unknown", "unavailable", or "ambiguous", say so explicitly and never infer closure from last_known_observed_at.',
    examples: [
      {
        outcome: 'known',
        resource: EXAMPLE_GARAGE_RESOURCE,
        value: { position: 'closed' },
        freshness: {
          status: 'fresh',
          observed_at: '2026-08-06T12:00:00Z',
          received_at: '2026-08-06T12:00:01Z',
          max_age_seconds: 60,
        },
      },
      {
        outcome: 'unavailable',
        resource: EXAMPLE_GARAGE_RESOURCE,
        unavailable_dependency: 'device-state-adapter',
        reason_code: 'dependency_unreachable',
        detail: 'Device state adapter did not respond within the read timeout.',
        evaluated_at: '2026-08-06T12:00:05Z',
      },
    ],
  },
)

export const HouseholdStateContract = z
  .strictObject({
    contract_id: z.literal(HOUSEHOLD_STATE_ID).meta({
      description: 'Stable contract identifier.',
      examples: [HOUSEHOLD_STATE_ID],
    }),
    contract_version: z.literal(HOUSEHOLD_STATE_VERSION).meta({
      description: 'Exact semantic version of this contract.',
      examples: [HOUSEHOLD_STATE_VERSION],
    }),
    domain: z.literal('garage_door').meta({
      description: 'Household read-only state domain identifier.',
      examples: ['garage_door'],
    }),
    state: GarageDoorStateOutcome,
  })
  .meta({
    id: 'HouseholdStateContract',
    title: 'Household state contract',
    description: 'Versioned canonical household state observation document.',
    examples: [
      {
        contract_id: HOUSEHOLD_STATE_ID,
        contract_version: HOUSEHOLD_STATE_VERSION,
        domain: 'garage_door',
        state: {
          outcome: 'known',
          resource: EXAMPLE_GARAGE_RESOURCE,
          value: { position: 'closed' },
          freshness: {
            status: 'fresh',
            observed_at: '2026-08-06T12:00:00Z',
            received_at: '2026-08-06T12:00:01Z',
            max_age_seconds: 60,
          },
        },
      },
    ],
  })

export const SOLAR_GENERATION_STATE_ID = 'solar-generation-state' as const
export const SOLAR_GENERATION_STATE_VERSION = '1.0.0' as const

export const SolarGenerationKnownValue = z
  .strictObject({
    generation_w: z
      .number()
      .min(0)
      .meta({
        description:
          'Established instantaneous solar photovoltaic generation in watts (>= 0). Bounded small negative inverter standby draw is clamped to 0 while raw_reading_w preserves the signed sensor value.',
        examples: [4250, 0],
      }),
    generation_kw: z
      .number()
      .min(0)
      .meta({
        description: 'Established instantaneous solar photovoltaic generation in kilowatts (>= 0).',
        examples: [4.25, 0],
      }),
    raw_reading_w: z.number().meta({
      description:
        'Signed instantaneous watt reading reported by the energy telemetry provider before inverter standby clamping.',
      examples: [4250, 0, -12],
    }),
  })
  .meta({
    id: 'SolarGenerationKnownValue',
    title: 'Solar generation known value',
    description:
      'Established instantaneous solar photovoltaic generation power in watts and kilowatts alongside the signed raw watt reading.',
    'x-agent-guidance':
      'Never report 0 W unless outcome is "known" and value.generation_w is 0. Missing, null, unparseable, future-skewed, or unavailable telemetry must never be represented as 0 W.',
    examples: [
      { generation_w: 4250, generation_kw: 4.25, raw_reading_w: 4250 },
      { generation_w: 0, generation_kw: 0, raw_reading_w: 0 },
      { generation_w: 0, generation_kw: 0, raw_reading_w: -12 },
    ],
  })

const EXAMPLE_SOLAR_RESOURCE = {
  kind: 'device' as const,
  id: 'energy:solar-main',
  sensitivity: 'non-sensitive' as const,
  home_id: 'home:primary',
  capability_class: 'capability:energy_telemetry',
}

export const SolarGenerationStateOutcome = createHouseholdStateOutcomeSchema(
  SolarGenerationKnownValue,
  SolarGenerationKnownValue,
  {
    id: 'SolarGenerationStateOutcome',
    title: 'Solar generation state outcome',
    description:
      'Deterministic, read-only solar photovoltaic generation outcome keeping known (fresh/stale), unknown, unavailable, and ambiguous strictly distinct.',
    'x-sensitivity': 'non-sensitive',
    'x-agent-guidance':
      'Never report 0 W unless outcome is "known" and value.generation_w is 0. If freshness.status is "stale", disclose staleness and observed_at. If outcome is "unknown", "unavailable", or "ambiguous", state so explicitly and never fabricate 0 W.',
    examples: [
      {
        outcome: 'known',
        resource: EXAMPLE_SOLAR_RESOURCE,
        value: { generation_w: 4250, generation_kw: 4.25, raw_reading_w: 4250 },
        freshness: {
          status: 'fresh',
          observed_at: '2026-08-06T12:00:00Z',
          received_at: '2026-08-06T12:00:01Z',
          max_age_seconds: 60,
        },
      },
      {
        outcome: 'unavailable',
        resource: EXAMPLE_SOLAR_RESOURCE,
        unavailable_dependency: 'energy-telemetry-provider',
        reason_code: 'dependency_unreachable',
        detail: 'Energy telemetry provider did not respond within the read timeout.',
        evaluated_at: '2026-08-06T12:00:05Z',
      },
    ],
  },
)

export const SolarGenerationStateContract = z
  .strictObject({
    contract_id: z.literal(SOLAR_GENERATION_STATE_ID).meta({
      description: 'Stable contract identifier.',
      examples: [SOLAR_GENERATION_STATE_ID],
    }),
    contract_version: z.literal(SOLAR_GENERATION_STATE_VERSION).meta({
      description: 'Exact semantic version of this contract.',
      examples: [SOLAR_GENERATION_STATE_VERSION],
    }),
    domain: z.literal('solar_generation').meta({
      description: 'Household read-only state domain identifier.',
      examples: ['solar_generation'],
    }),
    state: SolarGenerationStateOutcome,
  })
  .meta({
    id: 'SolarGenerationStateContract',
    title: 'Solar generation state contract',
    description: 'Versioned canonical read-only solar generation observation document.',
    examples: [
      {
        contract_id: SOLAR_GENERATION_STATE_ID,
        contract_version: SOLAR_GENERATION_STATE_VERSION,
        domain: 'solar_generation',
        state: {
          outcome: 'known',
          resource: EXAMPLE_SOLAR_RESOURCE,
          value: { generation_w: 4250, generation_kw: 4.25, raw_reading_w: 4250 },
          freshness: {
            status: 'fresh',
            observed_at: '2026-08-06T12:00:00Z',
            received_at: '2026-08-06T12:00:01Z',
            max_age_seconds: 60,
          },
        },
      },
    ],
  })

export type GarageDoorKnownPositionT = z.infer<typeof GarageDoorKnownPosition>
export type GarageDoorPositionT = z.infer<typeof GarageDoorPosition>
export type StateFreshnessStatusT = z.infer<typeof StateFreshnessStatus>
export type StateFreshnessT = z.infer<typeof StateFreshness>
export type StateOutcomeKindT = z.infer<typeof StateOutcomeKind>
export type UnknownStateReasonT = z.infer<typeof UnknownStateReason>
export type UnavailableStateReasonT = z.infer<typeof UnavailableStateReason>
export type AmbiguousStateReasonT = z.infer<typeof AmbiguousStateReason>
export type GarageDoorKnownValueT = z.infer<typeof GarageDoorKnownValue>
export type GarageDoorStateOutcomeT = z.infer<typeof GarageDoorStateOutcome>
export type HouseholdStateContractT = z.infer<typeof HouseholdStateContract>
export type SolarGenerationKnownValueT = z.infer<typeof SolarGenerationKnownValue>
export type SolarGenerationStateOutcomeT = z.infer<typeof SolarGenerationStateOutcome>
export type SolarGenerationStateContractT = z.infer<typeof SolarGenerationStateContract>

SemVer.parse(HOUSEHOLD_STATE_VERSION)
SemVer.parse(SOLAR_GENERATION_STATE_VERSION)
