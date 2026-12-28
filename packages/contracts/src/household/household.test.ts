/**
 * Unit, type-exhaustiveness, property, and hostile tests for the household
 * read-only contract slice (`household-domain-contracts`, Issue #28).
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, expectTypeOf, it } from 'vitest'
import { z } from 'zod'
import {
  AUTHORIZATION_DECISION_ID,
  AUTHORIZATION_DECISION_REQUEST_ID,
  AUTHORIZATION_DECISION_REQUEST_VERSION,
  AUTHORIZATION_DECISION_VERSION,
  ActingContext,
  AuthorizationDecision,
  AuthorizationDecisionRequest,
  BoundActionDigest,
  CollectionResponse,
  CorrelationContext,
  DENIAL_PROBLEM_CODES,
  DegradedModeClassification,
  GARAGE_DOOR_KNOWN_POSITIONS,
  GARAGE_DOOR_POSITIONS,
  GENERAL_PROBLEM_CODES,
  GarageDoorPosition,
  GarageDoorStateCollectionResponse,
  GarageDoorStateOutcome,
  GarageDoorStateResourceResponse,
  HOUSEHOLD_PRINCIPAL_ID,
  HOUSEHOLD_PRINCIPAL_VERSION,
  HOUSEHOLD_RESOURCE_ID,
  HOUSEHOLD_RESOURCE_VERSION,
  HOUSEHOLD_STATE_ID,
  HOUSEHOLD_STATE_VERSION,
  HouseholdPrincipal,
  HouseholdPrincipalContract,
  HouseholdResourceContract,
  HouseholdResourceRef,
  HouseholdStateContract,
  OperationAcceptedResponse,
  PROBLEM_CODES,
  PROBLEM_DETAILS_ID,
  PROBLEM_DETAILS_VERSION,
  PageCount,
  ProblemDetails,
  RESPONSE_ENVELOPE_ID,
  RESPONSE_ENVELOPE_VERSION,
  ResourceResponse,
  ResponseEnvelopeContract,
  SOLAR_GENERATION_RESPONSE_ID,
  SOLAR_GENERATION_RESPONSE_VERSION,
  SOLAR_GENERATION_STATE_ID,
  SOLAR_GENERATION_STATE_VERSION,
  SolarGenerationKnownValue,
  SolarGenerationStateContract,
  SolarGenerationStateOutcome,
  SolarGenerationStateResourceResponse,
  StateFreshness,
  UNAVAILABLE_DEPENDENCY_PROBLEM_CODES,
  createHouseholdStateOutcomeSchema,
  type AuthorizationDecisionT,
  type GarageDoorStateOutcomeT,
  type HouseholdPrincipalT,
  type ProblemCodeT,
  type ProblemDetailsT,
  type SolarGenerationStateOutcomeT,
} from './index.js'

const schemasDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../schemas')

const VALID_RESOURCE = {
  kind: 'device' as const,
  id: 'door:garage-main',
  sensitivity: 'household-sensitive' as const,
  home_id: 'home:primary',
  area_id: 'area:garage',
  capability_class: 'capability:garage_door',
}

const VALID_CORRELATION = {
  request_id: 'req-01j0000000000000000000001',
  correlation_id: 'corr-01j0000000000000000000001',
  causation_id: 'evt-01j0000000000000000000001',
}

const VALID_DELEGATED_AGENT = {
  sub: 'agent:garage-reader-run-1',
  principal_type: 'agent' as const,
  acting: { kind: 'delegated' as const, sub: 'user:household-owner-1' },
}

const VALID_META = {
  operation_id: 'garage.getDoorState',
  request_id: VALID_CORRELATION.request_id,
  correlation_id: VALID_CORRELATION.correlation_id,
  generated_at: '2026-08-06T12:00:01Z',
  schema_version: '1.0.0',
  warnings: [],
}

describe('household resource and principal contracts (EX-HH-002, ADV-002)', () => {
  it('accepts provider-neutral resource references across all resource kinds and sensitivities', () => {
    for (const kind of ['home', 'area', 'device', 'entity', 'capability_class'] as const) {
      for (const sensitivity of ['non-sensitive', 'household-sensitive', 'high-risk'] as const) {
        const parsed = HouseholdResourceRef.parse({
          kind,
          id: `${kind}:sample-1`,
          sensitivity,
        })
        expect(parsed.kind).toBe(kind)
        expect(parsed.sensitivity).toBe(sensitivity)
      }
    }
  })

  it('rejects extra fields on HouseholdResourceRef (strictObject)', () => {
    const result = HouseholdResourceRef.safeParse({
      ...VALID_RESOURCE,
      external_entity_id: 'cover.garage_door',
    })
    expect(result.success).toBe(false)
  })

  it('distinguishes delegated and autonomous acting contexts explicitly', () => {
    const delegated = HouseholdPrincipal.parse(VALID_DELEGATED_AGENT)
    expect(delegated.acting).toEqual({ kind: 'delegated', sub: 'user:household-owner-1' })

    const autonomous = HouseholdPrincipal.parse({
      sub: 'agent:nightly-monitor-1',
      principal_type: 'agent',
      acting: { kind: 'autonomous' },
    })
    expect(autonomous.acting).toEqual({ kind: 'autonomous' })

    expectTypeOf<HouseholdPrincipalT['acting']>().toEqualTypeOf<
      { kind: 'delegated'; sub: string } | { kind: 'autonomous' }
    >()
  })

  it('rejects omitted, null, or empty acting attribution (ADV-002)', () => {
    expect(
      HouseholdPrincipal.safeParse({
        sub: 'agent:nightly-monitor-1',
        principal_type: 'agent',
      }).success,
    ).toBe(false)

    expect(
      HouseholdPrincipal.safeParse({
        sub: 'agent:nightly-monitor-1',
        principal_type: 'agent',
        acting: { kind: 'delegated', sub: '' },
      }).success,
    ).toBe(false)

    expect(
      HouseholdPrincipal.safeParse({
        sub: 'agent:nightly-monitor-1',
        principal_type: 'agent',
        acting: { kind: 'autonomous', sub: 'user:sneaky' },
      }).success,
    ).toBe(false)
  })

  it('validates HouseholdPrincipalContract and HouseholdResourceContract', () => {
    expect(
      HouseholdResourceContract.parse({
        contract_id: HOUSEHOLD_RESOURCE_ID,
        contract_version: HOUSEHOLD_RESOURCE_VERSION,
        resource: VALID_RESOURCE,
      }).contract_id,
    ).toBe(HOUSEHOLD_RESOURCE_ID)

    expect(
      HouseholdPrincipalContract.parse({
        contract_id: HOUSEHOLD_PRINCIPAL_ID,
        contract_version: HOUSEHOLD_PRINCIPAL_VERSION,
        principal: VALID_DELEGATED_AGENT,
        correlation: VALID_CORRELATION,
      }).contract_id,
    ).toBe(HOUSEHOLD_PRINCIPAL_ID)
  })
})

describe('garage-door states and canonical household state outcomes (EX-HH-001, ADV-001)', () => {
  it('exposes the exact 7-state garage-door vocabulary and 5 known physical positions', () => {
    expect(GARAGE_DOOR_POSITIONS).toEqual([
      'open',
      'closed',
      'opening',
      'closing',
      'stopped_or_partial',
      'unavailable',
      'unknown',
    ])
    expect(GARAGE_DOOR_KNOWN_POSITIONS).toEqual([
      'open',
      'closed',
      'opening',
      'closing',
      'stopped_or_partial',
    ])
    for (const pos of GARAGE_DOOR_POSITIONS) {
      expect(GarageDoorPosition.parse(pos)).toBe(pos)
    }
  })

  it('keeps known (fresh vs stale), unknown, unavailable, and ambiguous strictly distinct', () => {
    const knownFresh = GarageDoorStateOutcome.parse({
      outcome: 'known',
      resource: VALID_RESOURCE,
      value: { position: 'closed' },
      freshness: {
        status: 'fresh',
        observed_at: '2026-08-06T12:00:00Z',
        received_at: '2026-08-06T12:00:01Z',
        max_age_seconds: 60,
      },
    })
    expect(knownFresh.outcome).toBe('known')

    const knownStale = GarageDoorStateOutcome.parse({
      outcome: 'known',
      resource: VALID_RESOURCE,
      value: { position: 'stopped_or_partial' },
      freshness: {
        status: 'stale',
        observed_at: '2026-08-06T11:40:00Z',
        received_at: '2026-08-06T11:40:01Z',
      },
    })
    expect(knownStale.outcome).toBe('known')
    if (knownStale.outcome === 'known') {
      expect(knownStale.freshness.status).toBe('stale')
      expect(knownStale.value.position).toBe('stopped_or_partial')
    }

    const unknownOutcome = GarageDoorStateOutcome.parse({
      outcome: 'unknown',
      resource: VALID_RESOURCE,
      reason_code: 'never_observed',
      detail: 'No sensor update received since platform startup.',
      evaluated_at: '2026-08-06T12:00:05Z',
    })
    expect(unknownOutcome.outcome).toBe('unknown')

    const unavailableOutcome = GarageDoorStateOutcome.parse({
      outcome: 'unavailable',
      resource: VALID_RESOURCE,
      unavailable_dependency: 'device-state-adapter',
      reason_code: 'dependency_unreachable',
      detail: 'Adapter timed out.',
      evaluated_at: '2026-08-06T12:00:05Z',
    })
    expect(unavailableOutcome.outcome).toBe('unavailable')

    const ambiguousOutcome = GarageDoorStateOutcome.parse({
      outcome: 'ambiguous',
      resource: VALID_RESOURCE,
      reason_code: 'conflicting_sensors',
      candidate_states: ['closed', 'open'],
      detail: 'Reed switch and tilt sensor disagree.',
      evaluated_at: '2026-08-06T12:00:05Z',
    })
    expect(ambiguousOutcome.outcome).toBe('ambiguous')

    // Compile-time exhaustive switch check over all 4 outcome kinds.
    const classify = (state: GarageDoorStateOutcomeT): string => {
      switch (state.outcome) {
        case 'known':
          return `known:${state.value.position}:${state.freshness.status}`
        case 'unknown':
          return `unknown:${state.reason_code}`
        case 'unavailable':
          return `unavailable:${state.unavailable_dependency}`
        case 'ambiguous':
          return `ambiguous:${state.candidate_states.length}`
      }
    }
    expect(classify(knownFresh)).toBe('known:closed:fresh')
    expect(classify(unknownOutcome)).toBe('unknown:never_observed')
    expect(classify(unavailableOutcome)).toBe('unavailable:device-state-adapter')
    expect(classify(ambiguousOutcome)).toBe('ambiguous:2')
  })

  it('rejects collapsing unknown/unavailable into known, missing dependency on unavailable, and single-candidate ambiguous (ADV-001)', () => {
    for (const illegalPosition of ['unknown', 'unavailable']) {
      expect(
        GarageDoorStateOutcome.safeParse({
          outcome: 'known',
          resource: VALID_RESOURCE,
          value: { position: illegalPosition },
          freshness: {
            status: 'fresh',
            observed_at: '2026-08-06T12:00:00Z',
            received_at: '2026-08-06T12:00:01Z',
          },
        }).success,
      ).toBe(false)
    }

    // Unavailable without unavailable_dependency fails closed.
    expect(
      GarageDoorStateOutcome.safeParse({
        outcome: 'unavailable',
        resource: VALID_RESOURCE,
        reason_code: 'dependency_unreachable',
        detail: 'Adapter down.',
        evaluated_at: '2026-08-06T12:00:05Z',
      }).success,
    ).toBe(false)

    // Ambiguous with < 2 candidates fails closed.
    expect(
      GarageDoorStateOutcome.safeParse({
        outcome: 'ambiguous',
        resource: VALID_RESOURCE,
        reason_code: 'conflicting_sensors',
        candidate_states: ['open'],
        detail: 'Only one reading.',
        evaluated_at: '2026-08-06T12:00:05Z',
      }).success,
    ).toBe(false)

    // Ambiguous with duplicate candidates (same state repeated) fails closed (v2.0.0).
    expect(
      GarageDoorStateOutcome.safeParse({
        outcome: 'ambiguous',
        resource: VALID_RESOURCE,
        reason_code: 'conflicting_sensors',
        candidate_states: ['closed', 'closed'],
        detail: 'Duplicate identical readings are not conflicting candidates.',
        evaluated_at: '2026-08-06T12:00:05Z',
      }).success,
    ).toBe(false)

    expect(
      GarageDoorStateOutcome.safeParse({
        outcome: 'ambiguous',
        resource: VALID_RESOURCE,
        reason_code: 'conflicting_sensors',
        candidate_states: ['closed', 'closed', 'open'],
        detail: 'Duplicate entries violate uniqueItems.',
        evaluated_at: '2026-08-06T12:00:05Z',
      }).success,
    ).toBe(false)

    // Ambiguous candidate_states excludes non-physical outcomes (`unknown`, `unavailable`) (v2.0.0).
    for (const nonPhysical of ['unknown', 'unavailable']) {
      expect(
        GarageDoorStateOutcome.safeParse({
          outcome: 'ambiguous',
          resource: VALID_RESOURCE,
          reason_code: 'conflicting_sensors',
          candidate_states: ['closed', nonPhysical],
          detail: `Non-physical "${nonPhysical}" is a dedicated outcome, not a candidate position.`,
          evaluated_at: '2026-08-06T12:00:05Z',
        }).success,
      ).toBe(false)
    }

    // Custom object-typed candidates enforce canonical deep uniqueness regardless of key order.
    const ObjectCandidateOutcome = createHouseholdStateOutcomeSchema(
      z.strictObject({ level: z.int() }),
      z.strictObject({ mode: z.string(), level: z.int() }),
      {
        id: 'ObjectCandidateOutcomeTest',
        title: 'Object candidate outcome test',
        description: 'Fixture proving canonical deep uniqueness for object candidates.',
      },
    )
    expect(
      ObjectCandidateOutcome.safeParse({
        outcome: 'ambiguous',
        resource: VALID_RESOURCE,
        reason_code: 'conflicting_sources',
        candidate_states: [
          { mode: 'auto', level: 1 },
          { level: 1, mode: 'auto' },
        ],
        detail: 'Duplicate object with reordered keys.',
        evaluated_at: '2026-08-06T12:00:05Z',
      }).success,
    ).toBe(false)
    expect(
      ObjectCandidateOutcome.safeParse({
        outcome: 'ambiguous',
        resource: VALID_RESOURCE,
        reason_code: 'conflicting_sources',
        candidate_states: [
          { mode: 'auto', level: 1 },
          { mode: 'manual', level: 2 },
        ],
        detail: 'Distinct object candidates.',
        evaluated_at: '2026-08-06T12:00:05Z',
      }).success,
    ).toBe(true)

    // Published household-state@2.0.0 and response-envelope@2.0.0 JSON Schemas enforce
    // `uniqueItems: true` and restrict candidate_states items to GarageDoorKnownPosition.
    for (const rel of ['household-state/2.0.0.json', 'response-envelope/2.0.0.json']) {
      const schemaDoc = JSON.parse(readFileSync(resolve(schemasDir, rel), 'utf8')) as {
        $defs: Record<string, Record<string, unknown>>
      }
      const knownPos = schemaDoc.$defs['GarageDoorKnownPosition'] as { enum?: string[] } | undefined
      expect(knownPos?.enum).toEqual([...GARAGE_DOOR_KNOWN_POSITIONS])
      expect(schemaDoc.$defs['GarageDoorPosition']).toBeUndefined()

      const candidateSchema = Object.values(schemaDoc.$defs).find(
        (def) =>
          def['type'] === 'array' &&
          def['minItems'] === 2 &&
          (def['items'] as { $ref?: string } | undefined)?.$ref ===
            '#/$defs/GarageDoorKnownPosition',
      )
      expect(
        candidateSchema,
        `${rel} must constrain candidate_states to GarageDoorKnownPosition`,
      ).toBeDefined()
      expect(candidateSchema?.['uniqueItems']).toBe(true)
    }

    // Non-UTC naive timestamp rejected.
    expect(
      StateFreshness.safeParse({
        status: 'fresh',
        observed_at: '2026-08-06 12:00:00',
        received_at: '2026-08-06T12:00:01Z',
      }).success,
    ).toBe(false)
  })
})

describe('payload-free authorization request and discriminated decision (EX-HH-002, ADV-003, ADV-004)', () => {
  const validRequest = {
    contract_id: AUTHORIZATION_DECISION_REQUEST_ID,
    contract_version: AUTHORIZATION_DECISION_REQUEST_VERSION,
    principal: VALID_DELEGATED_AGENT,
    action: 'household.garage.read',
    resource: VALID_RESOURCE,
    correlation: VALID_CORRELATION,
    requested_at: '2026-08-06T12:00:00Z',
  }

  it('accepts payload-free AuthorizationDecisionRequest and rejects body/payload/command (ADV-003)', () => {
    expect(AuthorizationDecisionRequest.parse(validRequest).action).toBe('household.garage.read')

    for (const forbiddenKey of ['body', 'payload', 'command', 'parameters']) {
      expect(
        AuthorizationDecisionRequest.safeParse({
          ...validRequest,
          [forbiddenKey]: { target: 'garage' },
        }).success,
      ).toBe(false)
    }
  })

  it('handles permit (with optional bound_action), deny, and fail-closed indeterminate (ADV-004)', () => {
    const permit = AuthorizationDecision.parse({
      contract_id: AUTHORIZATION_DECISION_ID,
      contract_version: AUTHORIZATION_DECISION_VERSION,
      decision_id: 'dec-01j0000000000000000000001',
      correlation: VALID_CORRELATION,
      verdict: 'permit',
      deciding_control: 'authorization',
      reason_code: 'relationship_permitted',
      policy_model_version: '1.0.0',
      decided_at: '2026-08-06T12:00:00Z',
      expires_at: '2026-08-06T12:01:00Z',
      bound_action: {
        action_type: 'household.garage.read',
        resource_id: 'door:garage-main',
        request_digest: 'sha256:0000000000000000000000000000000000000000000000000000000000000000',
        context_digest: 'sha256:1111111111111111111111111111111111111111111111111111111111111111',
      },
    })
    expect(permit.verdict).toBe('permit')

    const deny = AuthorizationDecision.parse({
      contract_id: AUTHORIZATION_DECISION_ID,
      contract_version: AUTHORIZATION_DECISION_VERSION,
      decision_id: 'dec-01j0000000000000000000002',
      correlation: VALID_CORRELATION,
      verdict: 'deny',
      deciding_control: 'safety_policy',
      reason_code: 'safety_envelope_exceeded',
      policy_model_version: '1.0.0',
      decided_at: '2026-08-06T12:00:00Z',
      expires_at: '2026-08-06T12:00:00Z',
    })
    expect(deny.verdict).toBe('deny')

    const indeterminate = AuthorizationDecision.parse({
      contract_id: AUTHORIZATION_DECISION_ID,
      contract_version: AUTHORIZATION_DECISION_VERSION,
      decision_id: 'dec-01j0000000000000000000003',
      correlation: VALID_CORRELATION,
      verdict: 'indeterminate',
      deciding_control: 'authorization',
      reason_code: 'dependency_unavailable',
      unavailable_dependency: 'policy-decision-point',
      decided_at: '2026-08-06T12:00:00Z',
      expires_at: '2026-08-06T12:00:00Z',
    })
    expect(indeterminate.verdict).toBe('indeterminate')

    // Indeterminate without unavailable_dependency is rejected.
    expect(
      AuthorizationDecision.safeParse({
        contract_id: AUTHORIZATION_DECISION_ID,
        contract_version: AUTHORIZATION_DECISION_VERSION,
        decision_id: 'dec-01j0000000000000000000004',
        correlation: VALID_CORRELATION,
        verdict: 'indeterminate',
        deciding_control: 'authorization',
        reason_code: 'dependency_unavailable',
        decided_at: '2026-08-06T12:00:00Z',
        expires_at: '2026-08-06T12:00:00Z',
      }).success,
    ).toBe(false)

    // Permit cannot carry unavailable_dependency.
    expect(
      AuthorizationDecision.safeParse({
        ...permit,
        unavailable_dependency: 'policy-decision-point',
      }).success,
    ).toBe(false)

    // Exhaustive verdict check.
    const isPermitted = (decision: AuthorizationDecisionT): boolean => {
      switch (decision.verdict) {
        case 'permit':
          return true
        case 'deny':
        case 'indeterminate':
          return false
      }
    }
    expect(isPermitted(permit)).toBe(true)
    expect(isPermitted(deny)).toBe(false)
    expect(isPermitted(indeterminate)).toBe(false)
  })
})

describe('response envelopes, ProblemDetails, and schema meta self-validation (PROP-HH-003)', () => {
  it('validates ResourceResponse, CollectionResponse, and OperationAcceptedResponse', () => {
    const CustomResource = ResourceResponse(z.strictObject({ ok: z.boolean() }), {
      id: 'CustomResourceTest',
    })
    expect(
      CustomResource.parse({
        kind: 'resource',
        data: { ok: true },
        meta: VALID_META,
      }).kind,
    ).toBe('resource')

    const CustomCollection = CollectionResponse(z.strictObject({ id: z.string() }), {
      id: 'CustomCollectionTest',
    })
    expect(
      CustomCollection.parse({
        kind: 'collection',
        data: [{ id: '1' }],
        page: {
          has_next_page: false,
          has_previous_page: false,
          start_cursor: 'Y3Vyc29yX3YxXzAwMDE',
          end_cursor: 'Y3Vyc29yX3YxXzAwMDE',
          page_size: 25,
          count: { mode: 'none' },
        },
        query: {
          filters: [],
          sort: [{ field: 'id', direction: 'asc' }],
          default_sort_applied: true,
          fields: ['id'],
          includes: [],
        },
        meta: { ...VALID_META, query_model_version: '1.0.0' },
      }).kind,
    ).toBe('collection')

    // PageCount rejects value on mode: "none" and missing value on mode: "exact".
    expect(PageCount.safeParse({ mode: 'none', value: 5 }).success).toBe(false)
    expect(PageCount.safeParse({ mode: 'exact' }).success).toBe(false)
    expect(PageCount.parse({ mode: 'estimated', value: 12 })).toEqual({
      mode: 'estimated',
      value: 12,
    })

    expect(
      ResponseEnvelopeContract.parse({
        contract_id: RESPONSE_ENVELOPE_ID,
        contract_version: RESPONSE_ENVELOPE_VERSION,
        envelope: {
          kind: 'operation_accepted',
          accepted_operation_id: 'op-01j0000000000000000000001',
          status: 'accepted',
          poll_path: '/v1/operations/op-01j0000000000000000000001',
          accepted_at: '2026-08-06T12:00:01Z',
          meta: VALID_META,
        },
      }).envelope.kind,
    ).toBe('operation_accepted')
  })

  it('enforces required deciding_control on denial codes and required unavailable_dependency on degraded/unavailable codes in both Zod and published JSON Schema (v2.0.0)', () => {
    expectTypeOf<ProblemDetailsT['code']>().toEqualTypeOf<ProblemCodeT>()

    const partitioned = [
      ...DENIAL_PROBLEM_CODES,
      ...UNAVAILABLE_DEPENDENCY_PROBLEM_CODES,
      ...GENERAL_PROBLEM_CODES,
    ]
    expect(new Set(partitioned).size).toBe(partitioned.length)
    expect([...partitioned].sort()).toEqual([...PROBLEM_CODES].sort())

    const baseProblem = {
      contract_id: PROBLEM_DETAILS_ID,
      contract_version: PROBLEM_DETAILS_VERSION,
      type: 'urn:secure-home:problem:test:case',
      title: 'Test problem',
      status: 403,
      detail: 'Direct schema validation check.',
    }

    // Every denial code rejects missing deciding_control and accepts explicit deciding_control.
    for (const code of DENIAL_PROBLEM_CODES) {
      expect(
        ProblemDetails.safeParse({ ...baseProblem, code }).success,
        `denial code ${code} without deciding_control must fail`,
      ).toBe(false)

      expect(
        ProblemDetails.safeParse({
          ...baseProblem,
          code,
          deciding_control: code.startsWith('authentication.')
            ? 'authentication'
            : code === 'safety.policy_denied'
              ? 'safety_policy'
              : code === 'sandbox.capability_denied'
                ? 'sandbox_capability'
                : 'authorization',
        }).success,
        `denial code ${code} with deciding_control must pass`,
      ).toBe(true)
    }

    // Every degraded/unavailable code rejects missing or empty unavailable_dependency and accepts non-empty value.
    for (const code of UNAVAILABLE_DEPENDENCY_PROBLEM_CODES) {
      expect(
        ProblemDetails.safeParse({ ...baseProblem, status: 503, code }).success,
        `unavailable code ${code} without unavailable_dependency must fail`,
      ).toBe(false)

      expect(
        ProblemDetails.safeParse({
          ...baseProblem,
          status: 503,
          code,
          unavailable_dependency: '',
        }).success,
        `unavailable code ${code} with empty unavailable_dependency must fail`,
      ).toBe(false)

      expect(
        ProblemDetails.safeParse({
          ...baseProblem,
          status: 503,
          code,
          unavailable_dependency: 'policy-decision-point',
        }).success,
        `unavailable code ${code} with unavailable_dependency must pass`,
      ).toBe(true)
    }

    // General codes accept omission of both deciding_control and unavailable_dependency.
    for (const code of GENERAL_PROBLEM_CODES) {
      expect(
        ProblemDetails.safeParse({ ...baseProblem, status: 400, code }).success,
        `general code ${code} without optional control/dependency must pass`,
      ).toBe(true)
    }

    // Published problem-details/2.0.0.json structurally enforces the same code-discriminated invariants.
    const problemSchema = JSON.parse(
      readFileSync(resolve(schemasDir, 'problem-details/2.0.0.json'), 'utf8'),
    ) as {
      oneOf?: { $ref: string }[]
      $defs: Record<
        string,
        { required?: string[]; enum?: string[]; properties?: Record<string, { $ref?: string }> }
      >
    }

    expect(problemSchema.oneOf).toEqual([
      { $ref: '#/$defs/DenialProblemDetails' },
      { $ref: '#/$defs/UnavailableDependencyProblemDetails' },
      { $ref: '#/$defs/GeneralProblemDetails' },
    ])
    expect(problemSchema.$defs['DenialProblemCode']?.enum).toEqual([...DENIAL_PROBLEM_CODES])
    expect(problemSchema.$defs['DenialProblemDetails']?.required).toContain('deciding_control')
    expect(problemSchema.$defs['UnavailableDependencyProblemCode']?.enum).toEqual([
      ...UNAVAILABLE_DEPENDENCY_PROBLEM_CODES,
    ])
    expect(problemSchema.$defs['UnavailableDependencyProblemDetails']?.required).toContain(
      'unavailable_dependency',
    )
    expect(problemSchema.$defs['GeneralProblemCode']?.enum).toEqual([...GENERAL_PROBLEM_CODES])
    expect(problemSchema.$defs['GeneralProblemDetails']?.required).not.toContain('deciding_control')
    expect(problemSchema.$defs['GeneralProblemDetails']?.required).not.toContain(
      'unavailable_dependency',
    )
  })

  it('prohibits BOUNDED as an effective degraded posture in ProblemDetails and DegradedModeClassification', () => {
    expect(
      DegradedModeClassification.safeParse({
        declared_class: 'BOUNDED',
        effective_posture: 'BOUNDED',
        note: 'illegal effective posture before U1',
      }).success,
    ).toBe(false)

    expect(
      ProblemDetails.parse({
        contract_id: PROBLEM_DETAILS_ID,
        contract_version: PROBLEM_DETAILS_VERSION,
        type: 'urn:secure-home:problem:degraded:bounded-fail-closed',
        title: 'Bounded degraded mode fails closed',
        status: 503,
        code: 'degraded.bounded_fail_closed',
        detail: 'BOUNDED behaves as FAIL_CLOSED until U1 is resolved.',
        unavailable_dependency: 'policy-decision-point',
        degraded_mode: 'BOUNDED',
        effective_degraded_posture: 'FAIL_CLOSED',
      }).effective_degraded_posture,
    ).toBe('FAIL_CLOSED')
  })

  it('every declared .meta().examples entry validates against its own schema (PROP-HH-003)', () => {
    const schemas: readonly z.ZodType[] = [
      HouseholdResourceRef,
      HouseholdResourceContract,
      CorrelationContext,
      ActingContext,
      HouseholdPrincipal,
      HouseholdPrincipalContract,
      GarageDoorStateOutcome,
      HouseholdStateContract,
      BoundActionDigest,
      AuthorizationDecisionRequest,
      AuthorizationDecision,
      DegradedModeClassification,
      ProblemDetails,
      OperationAcceptedResponse,
      GarageDoorStateResourceResponse,
      GarageDoorStateCollectionResponse,
      ResponseEnvelopeContract,
      SolarGenerationKnownValue,
      SolarGenerationStateOutcome,
      SolarGenerationStateContract,
      SolarGenerationStateResourceResponse,
    ]
    for (const schema of schemas) {
      const meta = schema.meta()
      expect(meta?.id, 'exported household schema must declare .meta().id').toBeTruthy()
      expect(meta?.title, 'exported household schema must declare .meta().title').toBeTruthy()
      expect(
        meta?.description,
        'exported household schema must declare .meta().description',
      ).toBeTruthy()
      const examples = meta?.['examples']
      if (Array.isArray(examples)) {
        for (const example of examples) {
          expect(() => schema.parse(example)).not.toThrow()
        }
      }
      // Every schema must project cleanly to draft-2020-12 JSON Schema without unrepresentable errors.
      const projected = z.toJSONSchema(schema, {
        target: 'draft-2020-12',
        unrepresentable: 'throw',
        io: 'output',
        reused: 'ref',
      })
      expect(projected).toBeDefined()
    }
  })

  it('validates HouseholdStateContract versioned envelope', () => {
    const parsed = HouseholdStateContract.parse({
      contract_id: HOUSEHOLD_STATE_ID,
      contract_version: HOUSEHOLD_STATE_VERSION,
      domain: 'garage_door',
      state: {
        outcome: 'known',
        resource: VALID_RESOURCE,
        value: { position: 'closed' },
        freshness: {
          status: 'fresh',
          observed_at: '2026-08-06T12:00:00Z',
          received_at: '2026-08-06T12:00:01Z',
          max_age_seconds: 60,
        },
      },
    })
    expect(parsed.state.outcome).toBe('known')
  })

  it('validates vendor-neutral solar generation state contracts across all four outcomes and rejects invalid values', () => {
    const solarResource = {
      kind: 'device' as const,
      id: 'energy:solar-main',
      sensitivity: 'non-sensitive' as const,
      home_id: 'home:primary',
      capability_class: 'capability:energy_telemetry',
    }

    const freshPositive = SolarGenerationStateOutcome.parse({
      outcome: 'known',
      resource: solarResource,
      value: { generation_w: 4250, generation_kw: 4.25, raw_reading_w: 4250 },
      freshness: {
        status: 'fresh',
        observed_at: '2026-08-06T12:00:00Z',
        received_at: '2026-08-06T12:00:01Z',
        max_age_seconds: 60,
      },
    })
    const freshStandby = SolarGenerationStateOutcome.parse({
      outcome: 'known',
      resource: solarResource,
      value: { generation_w: 0, generation_kw: 0, raw_reading_w: -12 },
      freshness: {
        status: 'fresh',
        observed_at: '2026-08-06T03:00:00Z',
        received_at: '2026-08-06T03:00:01Z',
        max_age_seconds: 60,
      },
    })
    const unknownSolar = SolarGenerationStateOutcome.parse({
      outcome: 'unknown',
      resource: solarResource,
      reason_code: 'sensor_indeterminate',
      detail: 'Solar generation telemetry was missing or null.',
      evaluated_at: '2026-08-06T12:00:05Z',
    })
    const unavailableSolar = SolarGenerationStateOutcome.parse({
      outcome: 'unavailable',
      resource: solarResource,
      unavailable_dependency: 'energy-telemetry-provider',
      reason_code: 'dependency_unreachable',
      detail: 'Energy telemetry provider unreachable.',
      evaluated_at: '2026-08-06T12:00:05Z',
    })
    const ambiguousSolar = SolarGenerationStateOutcome.parse({
      outcome: 'ambiguous',
      resource: solarResource,
      reason_code: 'conflicting_sources',
      candidate_states: [
        { generation_w: 4250, generation_kw: 4.25, raw_reading_w: 4250 },
        { generation_w: 1200, generation_kw: 1.2, raw_reading_w: 1200 },
      ],
      detail: 'Conflicting meter readings.',
      evaluated_at: '2026-08-06T12:00:05Z',
    })

    const classifySolar = (state: SolarGenerationStateOutcomeT): string => {
      switch (state.outcome) {
        case 'known':
          return `known:${state.value.generation_w}:${state.freshness.status}`
        case 'unknown':
          return `unknown:${state.reason_code}`
        case 'unavailable':
          return `unavailable:${state.unavailable_dependency}`
        case 'ambiguous':
          return `ambiguous:${state.candidate_states.length}`
      }
    }
    expect(classifySolar(freshPositive)).toBe('known:4250:fresh')
    expect(classifySolar(freshStandby)).toBe('known:0:fresh')
    expect(classifySolar(unknownSolar)).toBe('unknown:sensor_indeterminate')
    expect(classifySolar(unavailableSolar)).toBe('unavailable:energy-telemetry-provider')
    expect(classifySolar(ambiguousSolar)).toBe('ambiguous:2')

    // Reject negative generation_w / generation_kw, non-finite numbers, extra fields, and duplicate ambiguous readings.
    expect(
      SolarGenerationKnownValue.safeParse({
        generation_w: -12,
        generation_kw: 0,
        raw_reading_w: -12,
      }).success,
    ).toBe(false)
    expect(
      SolarGenerationKnownValue.safeParse({
        generation_w: 0,
        generation_kw: -0.01,
        raw_reading_w: 0,
      }).success,
    ).toBe(false)
    expect(
      SolarGenerationKnownValue.safeParse({
        generation_w: Number.NaN,
        generation_kw: 0,
        raw_reading_w: 0,
      }).success,
    ).toBe(false)
    expect(
      SolarGenerationKnownValue.safeParse({
        generation_w: 4250,
        generation_kw: 4.25,
        raw_reading_w: 4250,
        home_w: 1500,
      }).success,
    ).toBe(false)
    expect(
      SolarGenerationStateOutcome.safeParse({
        outcome: 'ambiguous',
        resource: solarResource,
        reason_code: 'conflicting_sources',
        candidate_states: [
          { generation_w: 4250, generation_kw: 4.25, raw_reading_w: 4250 },
          { raw_reading_w: 4250, generation_kw: 4.25, generation_w: 4250 },
        ],
        detail: 'Duplicate solar readings must fail uniqueItems.',
        evaluated_at: '2026-08-06T12:00:05Z',
      }).success,
    ).toBe(false)

    const contractDoc = SolarGenerationStateContract.parse({
      contract_id: SOLAR_GENERATION_STATE_ID,
      contract_version: SOLAR_GENERATION_STATE_VERSION,
      domain: 'solar_generation',
      state: freshPositive,
    })
    expect(contractDoc.domain).toBe('solar_generation')

    const resourceResp = SolarGenerationStateResourceResponse.parse({
      kind: 'resource',
      data: freshPositive,
      meta: {
        ...VALID_META,
        operation_id: 'energy.getSolarGeneration',
        schema_version: RESPONSE_ENVELOPE_VERSION,
      },
    })
    expect(resourceResp.data.outcome).toBe('known')
    expect(SOLAR_GENERATION_RESPONSE_ID).toBe('solar-generation-response')
    expect(SOLAR_GENERATION_RESPONSE_VERSION).toBe('1.0.0')

    // Published solar schemas must remain strictly vendor-neutral (zero gridwise/tesla tokens).
    for (const rel of [
      'solar-generation-state/1.0.0.json',
      'solar-generation-response/1.0.0.json',
    ]) {
      const raw = readFileSync(resolve(schemasDir, rel), 'utf8').toLowerCase()
      expect(raw, `${rel} must remain vendor-neutral`).not.toContain('gridwise')
      expect(raw, `${rel} must remain vendor-neutral`).not.toContain('tesla')
    }
  })
})
