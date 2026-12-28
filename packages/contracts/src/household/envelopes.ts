/**
 * Core response envelopes (ADR-0012 §14, docs/architecture/api-contract-model.md §6):
 * `ResourceResponse`, `CollectionResponse` (opaque cursor pagination + explicit
 * `count.mode`), and `OperationAcceptedResponse`.
 */
import { z } from 'zod'
import { SemVer } from '../primitives/index.js'
import { CorrelationId } from './principal.js'
import { ResponseWarning } from './problem-details.js'
import { GarageDoorStateOutcome, SolarGenerationStateOutcome } from './state.js'

export const RESPONSE_ENVELOPE_ID = 'response-envelope' as const
export const RESPONSE_ENVELOPE_VERSION = '2.0.0' as const
export const SOLAR_GENERATION_RESPONSE_ID = 'solar-generation-response' as const
export const SOLAR_GENERATION_RESPONSE_VERSION = '1.0.0' as const

export const OpaqueCursor = z
  .string()
  .regex(/^[A-Za-z0-9_-]{8,512}$/, 'opaque base64url cursor: 8..512 chars')
  .meta({
    id: 'OpaqueCursor',
    title: 'Opaque pagination cursor',
    description:
      'Opaque cursor bound to normalized filters, sort, projection, and include context.',
    examples: ['Y3Vyc29yX3YxXzAwMDE'],
  })

export const COUNT_MODES = ['exact', 'estimated', 'none'] as const

export const CountMode = z.enum(COUNT_MODES).meta({
  id: 'CountMode',
  title: 'Collection count mode',
  description:
    'Explicitly labels whether a collection count is exact, estimated, or omitted (`none` is the default).',
  examples: ['none', 'estimated', 'exact'],
})

export const PageCount = z
  .discriminatedUnion('mode', [
    z
      .strictObject({
        mode: z.literal('none').meta({
          description: 'No total count was computed (default posture).',
          examples: ['none'],
        }),
      })
      .meta({ title: 'No count', description: 'Total count omitted by default.' }),
    z
      .strictObject({
        mode: z.literal('exact').meta({
          description: 'Exact total count explicitly requested by caller.',
          examples: ['exact'],
        }),
        value: z
          .int()
          .nonnegative()
          .meta({
            description: 'Exact number of matching resources.',
            examples: [4],
          }),
      })
      .meta({ title: 'Exact count', description: 'Explicitly requested exact total count.' }),
    z
      .strictObject({
        mode: z.literal('estimated').meta({
          description: 'Estimated total count explicitly requested by caller.',
          examples: ['estimated'],
        }),
        value: z
          .int()
          .nonnegative()
          .meta({
            description: 'Estimated number of matching resources.',
            examples: [10],
          }),
      })
      .meta({
        title: 'Estimated count',
        description: 'Explicitly requested estimated total count.',
      }),
  ])
  .meta({
    id: 'PageCount',
    title: 'Collection page count',
    description:
      'Discriminated total-count descriptor distinguishing `none`, `exact`, and `estimated`.',
    examples: [{ mode: 'none' }, { mode: 'exact', value: 2 }],
  })

export const PageInfo = z
  .strictObject({
    has_next_page: z.boolean().meta({
      description: 'Whether a subsequent page exists under the active cursor query.',
      examples: [false],
    }),
    has_previous_page: z.boolean().meta({
      description: 'Whether a preceding page exists under the active cursor query.',
      examples: [false],
    }),
    start_cursor: OpaqueCursor.nullable().meta({
      description: 'Opaque cursor for the first item in this page, or null when empty.',
      examples: ['Y3Vyc29yX3YxXzAwMDE'],
    }),
    end_cursor: OpaqueCursor.nullable().meta({
      description: 'Opaque cursor for the last item in this page, or null when empty.',
      examples: ['Y3Vyc29yX3YxXzAwMDE'],
    }),
    page_size: z
      .int()
      .positive()
      .meta({
        description: 'Maximum number of items requested for this page.',
        examples: [25],
      }),
    count: PageCount,
  })
  .meta({
    id: 'PageInfo',
    title: 'Cursor pagination metadata',
    description: 'Opaque cursor pagination descriptor with explicit count mode.',
    examples: [
      {
        has_next_page: false,
        has_previous_page: false,
        start_cursor: 'Y3Vyc29yX3YxXzAwMDE',
        end_cursor: 'Y3Vyc29yX3YxXzAwMDE',
        page_size: 25,
        count: { mode: 'none' },
      },
    ],
  })

export const AppliedFilterScalar = z.union([z.string(), z.number(), z.boolean()]).meta({
  id: 'AppliedFilterScalar',
  title: 'Applied filter scalar value',
  description: 'Scalar filter value echoed back in collection query metadata.',
})

export const AppliedFilterEcho = z
  .strictObject({
    field: z
      .string()
      .min(1)
      .meta({
        description: 'Declared resource field name the filter targeted.',
        examples: ['area_id'],
      }),
    operator: z
      .string()
      .min(1)
      .meta({
        description: 'Declared filter operator applied to the field.',
        examples: ['eq'],
      }),
    value: z.union([AppliedFilterScalar, z.array(AppliedFilterScalar).min(1)]).meta({
      description: 'Normalized filter value applied to the query.',
      examples: ['area:garage'],
    }),
  })
  .meta({
    id: 'AppliedFilterEcho',
    title: 'Applied filter echo',
    description: 'Echo of one validated filter clause actually executed.',
  })

export const AppliedSortEcho = z
  .strictObject({
    field: z
      .string()
      .min(1)
      .meta({
        description: 'Declared sortable field name.',
        examples: ['id'],
      }),
    direction: z.enum(['asc', 'desc']).meta({
      description: 'Sort direction.',
      examples: ['asc'],
    }),
  })
  .meta({
    id: 'AppliedSortEcho',
    title: 'Applied sort echo',
    description: 'Echo of one validated sort clause actually executed.',
  })

export const AppliedQueryEcho = z
  .strictObject({
    filters: z.array(AppliedFilterEcho).meta({
      description: 'Normalized filter clauses applied to the collection query.',
    }),
    sort: z.array(AppliedSortEcho).min(1).meta({
      description: 'Applied sort clauses ending in the stable unique tie-breaker.',
    }),
    default_sort_applied: z.boolean().meta({
      description: 'Whether the module default sort was applied.',
      examples: [true],
    }),
    fields: z
      .array(z.string().min(1))
      .min(1)
      .meta({
        description: 'Declared projected fields returned for each item.',
        examples: [['id', 'position']],
      }),
    includes: z.array(z.string().min(1)).meta({
      description: 'Declared bounded includes applied to the query.',
      examples: [[]],
    }),
  })
  .meta({
    id: 'AppliedQueryEcho',
    title: 'Applied query echo',
    description: 'Echo of the exact validated query AST executed for a collection response.',
  })

export const ResponseMeta = z
  .strictObject({
    operation_id: z
      .string()
      .min(1)
      .meta({
        description: 'Stable operation catalog identifier that produced this response.',
        examples: ['garage.getDoorState'],
      }),
    request_id: CorrelationId,
    correlation_id: CorrelationId,
    causation_id: CorrelationId.optional().meta({
      description: 'Optional causation identifier propagated from the request context.',
      examples: ['evt-01j0000000000000000000001'],
    }),
    generated_at: z.iso.datetime().meta({
      description: 'UTC ISO-8601 timestamp when the response envelope was produced.',
      examples: ['2026-08-06T12:00:01Z'],
    }),
    schema_version: SemVer.meta({
      description: 'Exact semantic version of the response contract schema.',
      examples: ['1.0.0'],
    }),
    query_model_version: SemVer.optional().meta({
      description: 'Exact semantic version of the query model when a collection query ran.',
      examples: ['1.0.0'],
    }),
    warnings: z.array(ResponseWarning).meta({
      description:
        'Typed warnings surfaced to the caller; empty array when no degradation or staleness occurred.',
    }),
  })
  .meta({
    id: 'ResponseMeta',
    title: 'Response envelope metadata',
    description: 'Correlation, versioning, and typed warning metadata carried on every response.',
    examples: [
      {
        operation_id: 'garage.getDoorState',
        request_id: 'req-01j0000000000000000000001',
        correlation_id: 'corr-01j0000000000000000000001',
        generated_at: '2026-08-06T12:00:01Z',
        schema_version: '1.0.0',
        warnings: [],
      },
    ],
  })

export interface EnvelopeSchemaOptions {
  readonly id?: string
  readonly title?: string
  readonly description?: string
  readonly examples?: readonly unknown[]
}

/** Single-resource response envelope factory (`ResourceResponse<T>`). */
export const ResourceResponse = <T extends z.ZodType>(
  dataSchema: T,
  options?: EnvelopeSchemaOptions,
): z.ZodObject<
  {
    kind: z.ZodLiteral<'resource'>
    data: T
    meta: typeof ResponseMeta
  },
  z.core.$strict
> =>
  z
    .strictObject({
      kind: z.literal('resource').meta({
        description: 'Response envelope discriminator for a single resource.',
        examples: ['resource'],
      }),
      data: dataSchema,
      meta: ResponseMeta,
    })
    .meta({
      ...(options?.id !== undefined ? { id: options.id } : {}),
      title: options?.title ?? 'Resource response envelope',
      description:
        options?.description ??
        'Canonical single-resource response envelope carrying typed data and correlation/warning metadata.',
      ...(options?.examples !== undefined ? { examples: options.examples } : {}),
    })

/** Collection response envelope factory (`CollectionResponse<T>`). */
export const CollectionResponse = <T extends z.ZodType>(
  itemSchema: T,
  options?: EnvelopeSchemaOptions,
): z.ZodObject<
  {
    kind: z.ZodLiteral<'collection'>
    data: z.ZodArray<T>
    page: typeof PageInfo
    query: typeof AppliedQueryEcho
    meta: typeof ResponseMeta
  },
  z.core.$strict
> =>
  z
    .strictObject({
      kind: z.literal('collection').meta({
        description: 'Response envelope discriminator for a cursor-paginated collection.',
        examples: ['collection'],
      }),
      data: z.array(itemSchema),
      page: PageInfo,
      query: AppliedQueryEcho,
      meta: ResponseMeta,
    })
    .meta({
      ...(options?.id !== undefined ? { id: options.id } : {}),
      title: options?.title ?? 'Collection response envelope',
      description:
        options?.description ??
        'Canonical cursor-paginated collection response envelope with explicit count mode, query echo, and warnings.',
      ...(options?.examples !== undefined ? { examples: options.examples } : {}),
    })

export const OperationAcceptedResponse = z
  .strictObject({
    kind: z.literal('operation_accepted').meta({
      description: 'Response envelope discriminator for accepted asynchronous work.',
      examples: ['operation_accepted'],
    }),
    accepted_operation_id: CorrelationId.meta({
      description: 'Unique identifier for tracking the accepted asynchronous operation.',
      examples: ['op-01j0000000000000000000001'],
    }),
    status: z.enum(['accepted', 'queued', 'in_progress']).meta({
      description: 'Initial observable status of the accepted asynchronous operation.',
      examples: ['accepted'],
    }),
    poll_path: z
      .string()
      .min(1)
      .meta({
        description: 'Relative API path where the caller may observe operation status.',
        examples: ['/v1/operations/op-01j0000000000000000000001'],
      }),
    accepted_at: z.iso.datetime().meta({
      description: 'UTC ISO-8601 timestamp when the operation was accepted.',
      examples: ['2026-08-06T12:00:01Z'],
    }),
    meta: ResponseMeta,
  })
  .meta({
    id: 'OperationAcceptedResponse',
    title: 'Operation accepted response envelope',
    description:
      'Canonical asynchronous acceptance envelope returned instead of blocking synchronously on long-running work (ADR-0012 §14).',
    examples: [
      {
        kind: 'operation_accepted',
        accepted_operation_id: 'op-01j0000000000000000000001',
        status: 'accepted',
        poll_path: '/v1/operations/op-01j0000000000000000000001',
        accepted_at: '2026-08-06T12:00:01Z',
        meta: {
          operation_id: 'household.diagnostics.refresh',
          request_id: 'req-01j0000000000000000000001',
          correlation_id: 'corr-01j0000000000000000000001',
          generated_at: '2026-08-06T12:00:01Z',
          schema_version: '1.0.0',
          warnings: [],
        },
      },
    ],
  })

const EXAMPLE_GARAGE_KNOWN_OUTCOME = {
  outcome: 'known' as const,
  resource: {
    kind: 'device' as const,
    id: 'door:garage-main',
    sensitivity: 'household-sensitive' as const,
    home_id: 'home:primary',
    area_id: 'area:garage',
    capability_class: 'capability:garage_door',
  },
  value: { position: 'closed' as const },
  freshness: {
    status: 'fresh' as const,
    observed_at: '2026-08-06T12:00:00Z',
    received_at: '2026-08-06T12:00:01Z',
    max_age_seconds: 60,
  },
}

const EXAMPLE_GARAGE_RESPONSE_META = {
  operation_id: 'garage.getDoorState',
  request_id: 'req-01j0000000000000000000001',
  correlation_id: 'corr-01j0000000000000000000001',
  generated_at: '2026-08-06T12:00:01Z',
  schema_version: RESPONSE_ENVELOPE_VERSION,
  warnings: [],
}

export const GarageDoorStateResourceResponse = ResourceResponse(GarageDoorStateOutcome, {
  id: 'GarageDoorStateResourceResponse',
  title: 'Garage door state resource response',
  description: 'Single-resource response envelope carrying a GarageDoorStateOutcome.',
  examples: [
    {
      kind: 'resource',
      data: EXAMPLE_GARAGE_KNOWN_OUTCOME,
      meta: EXAMPLE_GARAGE_RESPONSE_META,
    },
  ],
})

export const GarageDoorStateCollectionResponse = CollectionResponse(GarageDoorStateOutcome, {
  id: 'GarageDoorStateCollectionResponse',
  title: 'Garage door state collection response',
  description:
    'Cursor-paginated collection response envelope carrying GarageDoorStateOutcome items.',
  examples: [
    {
      kind: 'collection',
      data: [EXAMPLE_GARAGE_KNOWN_OUTCOME],
      page: {
        has_next_page: false,
        has_previous_page: false,
        start_cursor: 'Y3Vyc29yX3YxXzAwMDE',
        end_cursor: 'Y3Vyc29yX3YxXzAwMDE',
        page_size: 20,
        count: { mode: 'none' },
      },
      query: {
        filters: [],
        sort: [
          { field: 'observed_at', direction: 'desc' },
          { field: 'id', direction: 'asc' },
        ],
        default_sort_applied: true,
        fields: ['id', 'area_id', 'outcome', 'position', 'freshness_status', 'observed_at'],
        includes: [],
      },
      meta: { ...EXAMPLE_GARAGE_RESPONSE_META, query_model_version: '1.0.0' },
    },
  ],
})

export const ResponseEnvelopeContract = z
  .strictObject({
    contract_id: z.literal(RESPONSE_ENVELOPE_ID).meta({
      description: 'Stable contract identifier.',
      examples: [RESPONSE_ENVELOPE_ID],
    }),
    contract_version: z.literal(RESPONSE_ENVELOPE_VERSION).meta({
      description: 'Exact semantic version of this contract.',
      examples: [RESPONSE_ENVELOPE_VERSION],
    }),
    envelope: z.discriminatedUnion('kind', [
      GarageDoorStateResourceResponse,
      GarageDoorStateCollectionResponse,
      OperationAcceptedResponse,
    ]),
  })
  .meta({
    id: 'ResponseEnvelopeContract',
    title: 'Core response envelope contract',
    description:
      'Versioned canonical response envelope union covering single resources, cursor-paginated collections, and asynchronous operation acceptance.',
    examples: [
      {
        contract_id: RESPONSE_ENVELOPE_ID,
        contract_version: RESPONSE_ENVELOPE_VERSION,
        envelope: {
          kind: 'resource',
          data: {
            outcome: 'known',
            resource: {
              kind: 'device',
              id: 'door:garage-main',
              sensitivity: 'household-sensitive',
              home_id: 'home:primary',
              area_id: 'area:garage',
              capability_class: 'capability:garage_door',
            },
            value: { position: 'closed' },
            freshness: {
              status: 'fresh',
              observed_at: '2026-08-06T12:00:00Z',
              received_at: '2026-08-06T12:00:01Z',
              max_age_seconds: 60,
            },
          },
          meta: {
            operation_id: 'garage.getDoorState',
            request_id: 'req-01j0000000000000000000001',
            correlation_id: 'corr-01j0000000000000000000001',
            generated_at: '2026-08-06T12:00:01Z',
            schema_version: RESPONSE_ENVELOPE_VERSION,
            warnings: [],
          },
        },
      },
    ],
  })

const EXAMPLE_SOLAR_KNOWN_OUTCOME = {
  outcome: 'known' as const,
  resource: {
    kind: 'device' as const,
    id: 'energy:solar-main',
    sensitivity: 'non-sensitive' as const,
    home_id: 'home:primary',
    capability_class: 'capability:energy_telemetry',
  },
  value: { generation_w: 4250, generation_kw: 4.25, raw_reading_w: 4250 },
  freshness: {
    status: 'fresh' as const,
    observed_at: '2026-08-06T12:00:00Z',
    received_at: '2026-08-06T12:00:01Z',
    max_age_seconds: 60,
  },
}

const EXAMPLE_SOLAR_RESPONSE_META = {
  operation_id: 'energy.getSolarGeneration',
  request_id: 'req-01j0000000000000000000001',
  correlation_id: 'corr-01j0000000000000000000001',
  generated_at: '2026-08-06T12:00:01Z',
  schema_version: RESPONSE_ENVELOPE_VERSION,
  warnings: [],
}

export const SolarGenerationStateResourceResponse = ResourceResponse(SolarGenerationStateOutcome, {
  id: 'SolarGenerationStateResourceResponse',
  title: 'Solar generation state resource response',
  description: 'Single-resource response envelope carrying a SolarGenerationStateOutcome.',
  examples: [
    {
      kind: 'resource',
      data: EXAMPLE_SOLAR_KNOWN_OUTCOME,
      meta: EXAMPLE_SOLAR_RESPONSE_META,
    },
  ],
})

export type OpaqueCursorT = z.infer<typeof OpaqueCursor>
export type CountModeT = z.infer<typeof CountMode>
export type PageCountT = z.infer<typeof PageCount>
export type PageInfoT = z.infer<typeof PageInfo>
export type AppliedFilterEchoT = z.infer<typeof AppliedFilterEcho>
export type AppliedSortEchoT = z.infer<typeof AppliedSortEcho>
export type AppliedQueryEchoT = z.infer<typeof AppliedQueryEcho>
export type ResponseMetaT = z.infer<typeof ResponseMeta>
export type OperationAcceptedResponseT = z.infer<typeof OperationAcceptedResponse>
export type GarageDoorStateResourceResponseT = z.infer<typeof GarageDoorStateResourceResponse>
export type GarageDoorStateCollectionResponseT = z.infer<typeof GarageDoorStateCollectionResponse>
export type SolarGenerationStateResourceResponseT = z.infer<
  typeof SolarGenerationStateResourceResponse
>
export type ResponseEnvelopeContractT = z.infer<typeof ResponseEnvelopeContract>

SemVer.parse(RESPONSE_ENVELOPE_VERSION)
SemVer.parse(SOLAR_GENERATION_RESPONSE_VERSION)
