/**
 * Household principal, explicit delegation/autonomous acting attribution, and
 * correlation context contracts (ADR-0004, ADR-0012 §14).
 *
 * Actor absence is ALWAYS a declared discriminated variant (`autonomous`),
 * never an omitted or empty field, so an autonomous execution can never be
 * confused with a human-delegated request.
 */
import { z } from 'zod'
import { SemVer } from '../primitives/index.js'

export const HOUSEHOLD_PRINCIPAL_ID = 'household-principal' as const
export const HOUSEHOLD_PRINCIPAL_VERSION = '1.0.0' as const

export const CorrelationId = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/, 'correlation id: safe identifier <=128 chars')
  .meta({
    id: 'CorrelationId',
    title: 'Correlation identifier',
    description:
      'Opaque, safe identifier used to join requests, authorization decisions, and durable audit records across trust boundaries.',
    examples: ['corr-01j0000000000000000000001'],
  })

export const CorrelationContext = z
  .strictObject({
    request_id: CorrelationId.meta({
      description: 'Unique identifier for this single request.',
      examples: ['req-01j0000000000000000000001'],
    }),
    correlation_id: CorrelationId.meta({
      description: 'Identifier spanning an end-to-end household interaction across boundaries.',
      examples: ['corr-01j0000000000000000000001'],
    }),
    causation_id: CorrelationId.optional().meta({
      description:
        'Identifier of the immediately preceding event or request that caused this one. Required on agent-initiated requests.',
      examples: ['evt-01j0000000000000000000001'],
    }),
  })
  .meta({
    id: 'CorrelationContext',
    title: 'Correlation context',
    description:
      'Request, correlation, and optional causation identifiers carried across platform enforcement boundaries.',
    examples: [
      {
        request_id: 'req-01j0000000000000000000001',
        correlation_id: 'corr-01j0000000000000000000001',
        causation_id: 'evt-01j0000000000000000000001',
      },
    ],
  })

export const PRINCIPAL_TYPES = ['user', 'service', 'agent'] as const

export const PrincipalType = z.enum(PRINCIPAL_TYPES).meta({
  id: 'PrincipalType',
  title: 'Principal type',
  description:
    'First-class caller principal classification (ADR-0004). Agents are never collapsed into users.',
  examples: ['user', 'service', 'agent'],
})

export const PrincipalSub = z
  .string()
  .min(1)
  .max(256)
  .meta({
    id: 'PrincipalSub',
    title: 'Principal subject identifier',
    description:
      'Provider-neutral unique subject identifier for an authenticated caller or delegating actor.',
    examples: ['user:household-owner-1', 'agent:garage-reader-run-1'],
  })

export const DelegatedActingContext = z
  .strictObject({
    kind: z.literal('delegated').meta({
      description: 'Indicates the caller is acting on behalf of a specific delegating actor.',
      examples: ['delegated'],
    }),
    sub: PrincipalSub.meta({
      description: 'Subject identifier of the delegating human or actor principal.',
      examples: ['user:household-owner-1'],
    }),
  })
  .meta({
    id: 'DelegatedActingContext',
    title: 'Delegated acting context',
    description: 'Explicit delegation naming the actor on whose behalf the caller is acting.',
    examples: [{ kind: 'delegated', sub: 'user:household-owner-1' }],
  })

export const AutonomousActingContext = z
  .strictObject({
    kind: z.literal('autonomous').meta({
      description: 'Explicit declared absence of a separate delegating actor (ADR-0004).',
      examples: ['autonomous'],
    }),
  })
  .meta({
    id: 'AutonomousActingContext',
    title: 'Autonomous acting context',
    description:
      'Explicit marker indicating no separate human actor delegated this execution; never an omitted or empty field.',
    examples: [{ kind: 'autonomous' }],
  })

export const ActingContext = z
  .discriminatedUnion('kind', [DelegatedActingContext, AutonomousActingContext])
  .meta({
    id: 'ActingContext',
    title: 'Acting context',
    description:
      'Discriminated union keeping delegated execution and autonomous execution strictly distinct (ADR-0004).',
    examples: [{ kind: 'delegated', sub: 'user:household-owner-1' }, { kind: 'autonomous' }],
  })

export const HouseholdPrincipal = z
  .strictObject({
    sub: PrincipalSub.meta({
      description: 'Subject identifier of the authenticated calling principal.',
      examples: ['agent:garage-reader-run-1'],
    }),
    principal_type: PrincipalType,
    acting: ActingContext,
  })
  .meta({
    id: 'HouseholdPrincipal',
    title: 'Household principal',
    description:
      'Authenticated caller identity with explicit principal type and discriminated acting attribution (ADR-0004). For agent principals, `delegated` names the human actor and `autonomous` declares no human actor; for direct interactive `user` or `service` callers acting on their own behalf with no separate delegator, use `{ kind: "autonomous" }` (or `delegated` only when acting on behalf of another subject).',
    examples: [
      {
        sub: 'agent:garage-reader-run-1',
        principal_type: 'agent',
        acting: { kind: 'delegated', sub: 'user:household-owner-1' },
      },
      {
        sub: 'agent:nightly-audit-run-1',
        principal_type: 'agent',
        acting: { kind: 'autonomous' },
      },
      {
        sub: 'user:household-owner-1',
        principal_type: 'user',
        acting: { kind: 'autonomous' },
      },
    ],
  })

export const HouseholdPrincipalContract = z
  .strictObject({
    contract_id: z.literal(HOUSEHOLD_PRINCIPAL_ID).meta({
      description: 'Stable contract identifier.',
      examples: [HOUSEHOLD_PRINCIPAL_ID],
    }),
    contract_version: z.literal(HOUSEHOLD_PRINCIPAL_VERSION).meta({
      description: 'Exact semantic version of this contract.',
      examples: [HOUSEHOLD_PRINCIPAL_VERSION],
    }),
    principal: HouseholdPrincipal,
    correlation: CorrelationContext,
  })
  .meta({
    id: 'HouseholdPrincipalContract',
    title: 'Household principal contract',
    description: 'Versioned principal attribution and correlation context document.',
    examples: [
      {
        contract_id: HOUSEHOLD_PRINCIPAL_ID,
        contract_version: HOUSEHOLD_PRINCIPAL_VERSION,
        principal: {
          sub: 'agent:garage-reader-run-1',
          principal_type: 'agent',
          acting: { kind: 'delegated', sub: 'user:household-owner-1' },
        },
        correlation: {
          request_id: 'req-01j0000000000000000000001',
          correlation_id: 'corr-01j0000000000000000000001',
          causation_id: 'evt-01j0000000000000000000001',
        },
      },
    ],
  })

export type CorrelationIdT = z.infer<typeof CorrelationId>
export type CorrelationContextT = z.infer<typeof CorrelationContext>
export type PrincipalTypeT = z.infer<typeof PrincipalType>
export type PrincipalSubT = z.infer<typeof PrincipalSub>
export type ActingContextT = z.infer<typeof ActingContext>
export type HouseholdPrincipalT = z.infer<typeof HouseholdPrincipal>
export type HouseholdPrincipalContractT = z.infer<typeof HouseholdPrincipalContract>

SemVer.parse(HOUSEHOLD_PRINCIPAL_VERSION)
