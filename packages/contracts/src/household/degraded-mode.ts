/**
 * Degraded-mode classification primitives (ADR-0009, docs/architecture/degraded-mode.md).
 *
 * `BOUNDED` exists as a declared target class, while `EffectiveDegradedPosture`
 * admits only `CONTINUE | FAIL_CLOSED | EMERGENCY` because no bounded local
 * authority mechanism is chosen yet (U1 remains open).
 */
import { z } from 'zod'

export const DEGRADED_MODE_CLASSES = ['CONTINUE', 'BOUNDED', 'FAIL_CLOSED', 'EMERGENCY'] as const

export const DegradedModeClass = z.enum(DEGRADED_MODE_CLASSES).meta({
  id: 'DegradedModeClass',
  title: 'Degraded-mode response class',
  description:
    'Declared degraded-mode posture assigned per (operation, requester) (ADR-0009). Until U1 is closed by an ADR, BOUNDED behaves as FAIL_CLOSED.',
  examples: ['CONTINUE', 'BOUNDED', 'FAIL_CLOSED', 'EMERGENCY'],
})

export const EFFECTIVE_DEGRADED_POSTURES = ['CONTINUE', 'FAIL_CLOSED', 'EMERGENCY'] as const

export const EffectiveDegradedPosture = z.enum(EFFECTIVE_DEGRADED_POSTURES).meta({
  id: 'EffectiveDegradedPosture',
  title: 'Effective degraded-mode posture',
  description:
    'Enforceable runtime posture during degradation. Excludes BOUNDED because BOUNDED resolves to FAIL_CLOSED until U1 is resolved.',
  examples: ['CONTINUE', 'FAIL_CLOSED', 'EMERGENCY'],
})

export const DEGRADED_REQUESTER_CLASSES = [
  'predeclared_local_automation',
  'interactive_human',
  'agent',
] as const

export const DegradedRequesterClass = z.enum(DEGRADED_REQUESTER_CLASSES).meta({
  id: 'DegradedRequesterClass',
  title: 'Degraded-mode requester class',
  description:
    'Second axis of degraded-mode classification separating predeclared local automations from new interactive human or agent requests (ADR-0009).',
  examples: ['predeclared_local_automation', 'interactive_human', 'agent'],
})

export const OUTAGE_MODES = [
  'wan_down',
  'shared_edge_down',
  'authz_unreachable',
  'idp_unreachable',
  'vps_down',
] as const

export const OutageMode = z.enum(OUTAGE_MODES).meta({
  id: 'OutageMode',
  title: 'Outage mode',
  description:
    'Distinct connectivity or dependency outage mode; never collapsed into a single offline flag (ADR-0009).',
  examples: ['wan_down', 'authz_unreachable', 'idp_unreachable'],
})

export const DegradedModeClassification = z
  .strictObject({
    declared_class: DegradedModeClass,
    effective_posture: EffectiveDegradedPosture,
    requester: DegradedRequesterClass.optional().meta({
      description: 'Optional requester class evaluated against the two-axis classification matrix.',
      examples: ['interactive_human'],
    }),
    outage_mode: OutageMode.optional().meta({
      description: 'Optional outage mode active when this classification was evaluated.',
      examples: ['authz_unreachable'],
    }),
    unavailable_dependency: z
      .string()
      .min(1)
      .optional()
      .meta({
        description:
          'Named dependency whose unavailability triggered degraded-mode classification.',
        examples: ['policy-decision-point'],
      }),
    note: z
      .string()
      .min(1)
      .meta({
        description: 'Human-readable rationale describing the degraded posture.',
        examples: ['BOUNDED resolves to FAIL_CLOSED until U1 selects a local authority mechanism.'],
      }),
  })
  .meta({
    id: 'DegradedModeClassification',
    title: 'Degraded-mode classification',
    description:
      'Explicit record pairing declared degraded class with effective enforceable posture and unavailable dependency context.',
    examples: [
      {
        declared_class: 'BOUNDED',
        effective_posture: 'FAIL_CLOSED',
        requester: 'interactive_human',
        outage_mode: 'authz_unreachable',
        unavailable_dependency: 'policy-decision-point',
        note: 'BOUNDED resolves to FAIL_CLOSED until U1 selects a local authority mechanism.',
      },
    ],
  })

export type DegradedModeClassT = z.infer<typeof DegradedModeClass>
export type EffectiveDegradedPostureT = z.infer<typeof EffectiveDegradedPosture>
export type DegradedRequesterClassT = z.infer<typeof DegradedRequesterClass>
export type OutageModeT = z.infer<typeof OutageMode>
export type DegradedModeClassificationT = z.infer<typeof DegradedModeClassification>
