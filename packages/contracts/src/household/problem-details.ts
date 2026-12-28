/**
 * Core RFC 9457 ProblemDetails and typed warning contracts (ADR-0005,
 * ADR-0008 §3, ADR-0009, ADR-0012 §14).
 *
 * Distinguishes unknown, unavailable, ambiguous, stale, denied,
 * binding_failure, safety policy denial, sandbox capability denial, and
 * dependency unavailability with strictly non-overlapping machine-readable codes.
 */
import { z } from 'zod'
import { SemVer } from '../primitives/index.js'
import { DecidingControl } from './authorization.js'
import { DegradedModeClass, EffectiveDegradedPosture } from './degraded-mode.js'
import { CorrelationId } from './principal.js'
import { PlatformResourceId } from './resource.js'

export const PROBLEM_DETAILS_ID = 'problem-details' as const
export const PROBLEM_DETAILS_VERSION = '2.0.0' as const

export const WARNING_CODES = [
  'freshness.stale',
  'state.unavailable',
  'state.unknown',
  'state.ambiguous',
  'degraded.mode_active',
  'audit.buffered',
] as const

export const WarningCode = z.enum(WARNING_CODES).meta({
  id: 'WarningCode',
  title: 'Response warning code',
  description:
    'Machine-readable warning code surfacing non-silent staleness, unavailability, or degraded state (ADR-0009, ADR-0012 §14).',
  examples: ['freshness.stale', 'state.unavailable'],
})

export const ResponseWarning = z
  .strictObject({
    code: WarningCode,
    message: z
      .string()
      .min(1)
      .meta({
        description: 'Human-readable warning message.',
        examples: ['Observation is older than the configured freshness budget.'],
      }),
    resource_id: PlatformResourceId.optional().meta({
      description: 'Optional platform resource identifier affected by this warning.',
      examples: ['door:garage-main'],
    }),
    dependency: z
      .string()
      .min(1)
      .optional()
      .meta({
        description: 'Optional named dependency associated with this warning.',
        examples: ['device-state-adapter'],
      }),
  })
  .meta({
    id: 'ResponseWarning',
    title: 'Response warning item',
    description:
      'Typed warning carried in response envelope metadata to prohibit silent degradation.',
    examples: [
      {
        code: 'freshness.stale',
        message: 'Observation is older than the configured freshness budget.',
        resource_id: 'door:garage-main',
      },
    ],
  })

export const DENIAL_PROBLEM_CODES = [
  'authentication.required',
  'authentication.invalid',
  'authentication.expired',
  'authorization.denied',
  'authorization.delegation_denied',
  'authorization.binding_failure',
  'safety.policy_denied',
  'sandbox.capability_denied',
] as const

export const UNAVAILABLE_DEPENDENCY_PROBLEM_CODES = [
  'degraded.dependency_unavailable',
  'degraded.bounded_fail_closed',
  'degraded.unclassified_fail_closed',
  'state.unavailable',
] as const

export const GENERAL_PROBLEM_CODES = [
  'validation.invalid_input',
  'state.unknown',
  'state.ambiguous',
  'state.stale',
  'resource.not_found',
  'concurrency.precondition_failed',
  'idempotency.key_required',
  'idempotency.conflict',
  'internal.unexpected',
] as const

export const PROBLEM_CODES = [
  'validation.invalid_input',
  'authentication.required',
  'authentication.invalid',
  'authentication.expired',
  'authorization.denied',
  'authorization.delegation_denied',
  'authorization.binding_failure',
  'safety.policy_denied',
  'sandbox.capability_denied',
  'degraded.dependency_unavailable',
  'degraded.bounded_fail_closed',
  'degraded.unclassified_fail_closed',
  'state.unknown',
  'state.unavailable',
  'state.ambiguous',
  'state.stale',
  'resource.not_found',
  'concurrency.precondition_failed',
  'idempotency.key_required',
  'idempotency.conflict',
  'internal.unexpected',
] as const

export const DenialProblemCode = z.enum(DENIAL_PROBLEM_CODES).meta({
  id: 'DenialProblemCode',
  title: 'Denial problem error code',
  description:
    'Authentication, authorization, safety-policy, and sandbox-capability denial codes that MUST carry `deciding_control` (ADR-0005).',
  examples: ['authorization.denied', 'authorization.binding_failure', 'safety.policy_denied'],
})

export const UnavailableDependencyProblemCode = z.enum(UNAVAILABLE_DEPENDENCY_PROBLEM_CODES).meta({
  id: 'UnavailableDependencyProblemCode',
  title: 'Unavailable dependency problem error code',
  description:
    'Degraded-mode and state-unavailability codes that MUST carry `unavailable_dependency` (ADR-0009).',
  examples: [
    'degraded.dependency_unavailable',
    'degraded.bounded_fail_closed',
    'state.unavailable',
  ],
})

export const GeneralProblemCode = z.enum(GENERAL_PROBLEM_CODES).meta({
  id: 'GeneralProblemCode',
  title: 'General problem error code',
  description:
    'Validation, non-unavailable state observation, resource, concurrency, idempotency, and internal error codes.',
  examples: ['validation.invalid_input', 'resource.not_found', 'state.ambiguous'],
})

export const ProblemCode = z.enum(PROBLEM_CODES).meta({
  id: 'ProblemCode',
  title: 'Problem error code',
  description:
    'Stable, non-overlapping platform error taxonomy distinguishing state outcomes, denials, binding failures, and unavailable dependencies.',
  examples: [
    'authorization.denied',
    'authorization.binding_failure',
    'degraded.dependency_unavailable',
    'state.unavailable',
  ],
})

export const ProblemTypeUri = z
  .string()
  .regex(
    /^urn:secure-home:problem:[a-z0-9-]+(?::[a-z0-9-]+)*$/,
    'problem type URI: urn:secure-home:problem:<slug>',
  )
  .meta({
    id: 'ProblemTypeUri',
    title: 'Problem type URI',
    description: 'Stable RFC 9457 problem type URN identifying one exact error class.',
    examples: [
      'urn:secure-home:problem:authorization:denied',
      'urn:secure-home:problem:authorization:binding-failure',
    ],
  })

export const ProblemFieldError = z
  .strictObject({
    path: z
      .string()
      .min(1)
      .meta({
        description: 'Dot- or bracket-notated field path that failed validation.',
        examples: ['params.doorId', 'query.filters[0].operator'],
      }),
    code: z
      .string()
      .min(1)
      .meta({
        description: 'Machine-readable field validation error code.',
        examples: ['invalid_format', 'undeclared_operator'],
      }),
    message: z
      .string()
      .min(1)
      .meta({
        description: 'Human-readable field validation message.',
        examples: ['Field must be a valid platform resource identifier.'],
      }),
  })
  .meta({
    id: 'ProblemFieldError',
    title: 'Problem field error',
    description: 'Field-level validation diagnostic attached to RFC 9457 problem details.',
    examples: [
      {
        path: 'params.doorId',
        code: 'invalid_format',
        message: 'Field must be a valid platform resource identifier.',
      },
    ],
  })

const problemDetailsBase = {
  contract_id: z.literal(PROBLEM_DETAILS_ID).meta({
    description: 'Stable contract identifier.',
    examples: [PROBLEM_DETAILS_ID],
  }),
  contract_version: z.literal(PROBLEM_DETAILS_VERSION).meta({
    description: 'Exact semantic version of this contract.',
    examples: [PROBLEM_DETAILS_VERSION],
  }),
  type: ProblemTypeUri,
  title: z
    .string()
    .min(1)
    .meta({
      description: 'Short, stable RFC 9457 summary of the problem type.',
      examples: ['Authorization denied'],
    }),
  status: z
    .int()
    .min(400)
    .max(599)
    .meta({
      description: 'HTTP status code generated by the origin server for this problem.',
      examples: [403, 503],
    }),
  detail: z
    .string()
    .min(1)
    .meta({
      description:
        'Human-readable explanation specific to this occurrence without leaking secrets or unauthorized resource details.',
      examples: ['Authorization policy denied the requested household read.'],
    }),
  instance: z
    .string()
    .min(1)
    .optional()
    .meta({
      description: 'Optional URI reference identifying this specific problem occurrence.',
      examples: ['/v1/garage/doors/door:garage-main/state'],
    }),
  request_id: CorrelationId.optional().meta({
    description: 'Optional request identifier for correlation.',
    examples: ['req-01j0000000000000000000001'],
  }),
  correlation_id: CorrelationId.optional().meta({
    description: 'Optional end-to-end correlation identifier.',
    examples: ['corr-01j0000000000000000000001'],
  }),
  degraded_mode: DegradedModeClass.optional().meta({
    description: 'Declared degraded-mode class of the refused operation when applicable.',
  }),
  effective_degraded_posture: EffectiveDegradedPosture.optional().meta({
    description: 'Effective enforceable degraded-mode posture applied to the request.',
  }),
  field_errors: z.array(ProblemFieldError).optional().meta({
    description: 'Optional list of structured field-level validation failures.',
  }),
} as const

export const DenialProblemDetails = z
  .strictObject({
    ...problemDetailsBase,
    code: DenialProblemCode,
    deciding_control: DecidingControl.meta({
      description:
        'Required named control that rendered this authentication, authorization, safety-policy, or sandbox-capability denial (ADR-0005).',
    }),
    unavailable_dependency: z
      .string()
      .min(1)
      .optional()
      .meta({
        description:
          'Optional named unavailable dependency when a denial also coincided with dependency unavailability.',
        examples: ['policy-decision-point'],
      }),
  })
  .meta({
    id: 'DenialProblemDetails',
    title: 'Denial Problem Details',
    description:
      'RFC 9457 error response for authentication, authorization, binding-failure, safety-policy, and sandbox-capability denials; requires `deciding_control`.',
  })

export const UnavailableDependencyProblemDetails = z
  .strictObject({
    ...problemDetailsBase,
    code: UnavailableDependencyProblemCode,
    deciding_control: DecidingControl.optional().meta({
      description:
        'Optional named control associated with a degraded-mode or dependency-unavailable refusal.',
    }),
    unavailable_dependency: z
      .string()
      .min(1)
      .meta({
        description:
          'Required named unavailable dependency for degraded-mode and state-unavailability refusals (ADR-0009).',
        examples: ['policy-decision-point'],
      }),
  })
  .meta({
    id: 'UnavailableDependencyProblemDetails',
    title: 'Unavailable Dependency Problem Details',
    description:
      'RFC 9457 error response for degraded-mode refusals and unavailable state outcomes; requires `unavailable_dependency`.',
  })

export const GeneralProblemDetails = z
  .strictObject({
    ...problemDetailsBase,
    code: GeneralProblemCode,
    deciding_control: DecidingControl.optional().meta({
      description: 'Optional named control when applicable.',
    }),
    unavailable_dependency: z
      .string()
      .min(1)
      .optional()
      .meta({
        description: 'Optional named unavailable dependency when applicable.',
        examples: ['policy-decision-point'],
      }),
  })
  .meta({
    id: 'GeneralProblemDetails',
    title: 'General Problem Details',
    description:
      'RFC 9457 error response for validation, non-unavailable state observation, resource, concurrency, idempotency, and internal errors.',
  })

export const ProblemDetails = z
  .discriminatedUnion('code', [
    DenialProblemDetails,
    UnavailableDependencyProblemDetails,
    GeneralProblemDetails,
  ])
  .meta({
    id: 'ProblemDetails',
    title: 'RFC 9457 Problem Details',
    description:
      'Canonical RFC 9457 error response discriminated by `code`: requires `deciding_control` on denial codes and `unavailable_dependency` on degraded/unavailable codes in both Zod and generated JSON Schema.',
    examples: [
      {
        contract_id: PROBLEM_DETAILS_ID,
        contract_version: PROBLEM_DETAILS_VERSION,
        type: 'urn:secure-home:problem:authorization:denied',
        title: 'Authorization denied',
        status: 403,
        code: 'authorization.denied',
        detail: 'Authorization policy denied the requested operation.',
        request_id: 'req-01j0000000000000000000001',
        correlation_id: 'corr-01j0000000000000000000001',
        deciding_control: 'authorization',
      },
      {
        contract_id: PROBLEM_DETAILS_ID,
        contract_version: PROBLEM_DETAILS_VERSION,
        type: 'urn:secure-home:problem:degraded:dependency-unavailable',
        title: 'Required dependency unavailable',
        status: 503,
        code: 'degraded.dependency_unavailable',
        detail: 'Policy decision point was unreachable during a fail-closed household read.',
        request_id: 'req-01j0000000000000000000002',
        correlation_id: 'corr-01j0000000000000000000002',
        unavailable_dependency: 'policy-decision-point',
        degraded_mode: 'FAIL_CLOSED',
        effective_degraded_posture: 'FAIL_CLOSED',
      },
    ],
  })

export type WarningCodeT = z.infer<typeof WarningCode>
export type ResponseWarningT = z.infer<typeof ResponseWarning>
export type DenialProblemCodeT = z.infer<typeof DenialProblemCode>
export type UnavailableDependencyProblemCodeT = z.infer<typeof UnavailableDependencyProblemCode>
export type GeneralProblemCodeT = z.infer<typeof GeneralProblemCode>
export type ProblemCodeT = z.infer<typeof ProblemCode>
export type ProblemTypeUriT = z.infer<typeof ProblemTypeUri>
export type ProblemFieldErrorT = z.infer<typeof ProblemFieldError>
export type DenialProblemDetailsT = z.infer<typeof DenialProblemDetails>
export type UnavailableDependencyProblemDetailsT = z.infer<
  typeof UnavailableDependencyProblemDetails
>
export type GeneralProblemDetailsT = z.infer<typeof GeneralProblemDetails>
export type ProblemDetailsT = z.infer<typeof ProblemDetails>

SemVer.parse(PROBLEM_DETAILS_VERSION)
