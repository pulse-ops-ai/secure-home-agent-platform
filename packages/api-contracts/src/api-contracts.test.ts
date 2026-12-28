/**
 * Unit, property, and hostile tests for `@secure-home/api-contracts`
 * (`household-domain-contracts`, Issue #28: EX-HH-006, PROP-HH-001, PROP-HH-003,
 * ADV-008, ADV-009).
 */
import { describe, expect, expectTypeOf, it } from 'vitest'
import { z } from 'zod'
import { GarageDoorStateCollectionResponse, ResourceResponse } from '@secure-home/contracts'
import {
  describeProjectionMetadata,
  type AnyProjectionConfig,
  type ValidatedQueryAst,
} from '@secure-home/query-model'
import {
  GarageDoorProjectionConfig,
  GarageDoorStateParams,
  GetGarageDoorState,
  GetSolarGeneration,
  HOUSEHOLD_OPERATION_CATALOG,
  OpenApiProjectionError,
  OperationCatalogError,
  OperationContractError,
  SolarMeterParams,
  defineOperation,
  defineOperationCatalog,
  projectOpenApiDocument,
  validateOperationInput,
  validateOperationResponse,
  validateProjectedOpenApiDocument,
} from './index.js'

const VALID_RESOURCE = {
  kind: 'device' as const,
  id: 'door:garage-main',
  sensitivity: 'household-sensitive' as const,
  home_id: 'home:primary',
  area_id: 'area:garage',
  capability_class: 'capability:garage_door',
}

const VALID_META = {
  operation_id: 'garage.getDoorState',
  request_id: 'req-01j0000000000000000000001',
  correlation_id: 'corr-01j0000000000000000000001',
  generated_at: '2026-08-06T12:00:01Z',
  schema_version: '1.0.0',
  warnings: [],
}

describe('GetGarageDoorState operation contract and runtime validation (EX-HH-006)', () => {
  it('validates params and all four state outcomes through the single Zod source', () => {
    const validIn = validateOperationInput(GetGarageDoorState, {
      params: { doorId: 'door:garage-main' },
    })
    expect(validIn.ok).toBe(true)
    if (validIn.ok) {
      expect(validIn.value.params.doorId).toBe('door:garage-main')
      expect(validIn.value.query).toBeUndefined()
      expectTypeOf(validIn.value.query).toEqualTypeOf<undefined>()
    }

    // Single-door GetGarageDoorState intentionally omits collection projection and
    // rejects ANY query parameter payload fail-closed with unexpected_query.
    const rejectedSingleDoorQueries: readonly unknown[] = [
      {},
      { fields: ['id', 'position'] },
      { filters: [{ field: 'area_id', operator: 'eq', value: 'area:garage' }] },
      { sort: [{ field: 'observed_at', direction: 'desc' }] },
      { includes: [{ name: 'area', depth: 1 }] },
      { pageSize: 10 },
      { cursor: 'Y3Vyc29yX3YxXzAwMDE' },
      { countMode: 'exact' },
    ]
    for (const unexpectedQuery of rejectedSingleDoorQueries) {
      const rejected = validateOperationInput(GetGarageDoorState, {
        params: { doorId: 'door:garage-main' },
        query: unexpectedQuery,
      })
      expect(
        rejected.ok,
        `GetGarageDoorState must reject query ${JSON.stringify(unexpectedQuery)}`,
      ).toBe(false)
      if (!rejected.ok) {
        expect(rejected.problem.code).toBe('validation.invalid_input')
        expect(rejected.problem.status).toBe(400)
        expect(rejected.problem.field_errors).toEqual([
          expect.objectContaining({ path: 'query', code: 'unexpected_query' }),
        ])
      }
    }

    const badIn = validateOperationInput(
      GetGarageDoorState,
      {
        params: { doorId: 'NOT VALID UPPERCASE' },
      },
      { requestId: 'req-01j0000000000000000000001' },
    )
    expect(badIn.ok).toBe(false)
    if (!badIn.ok) {
      expect(badIn.problem.code).toBe('validation.invalid_input')
      expect(badIn.problem.status).toBe(400)
      expect(badIn.problem.field_errors?.[0]?.path).toBe('params.doorId')
    }

    // Unexpected body on GET fails with RFC 9457 ProblemDetails.
    const bodyOnGet = validateOperationInput(GetGarageDoorState, {
      params: { doorId: 'door:garage-main' },
      body: { illicit: true },
    })
    expect(bodyOnGet.ok).toBe(false)

    const validResponses = [
      {
        kind: 'resource',
        data: {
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
        meta: VALID_META,
      },
      {
        kind: 'resource',
        data: {
          outcome: 'known',
          resource: VALID_RESOURCE,
          value: { position: 'stopped_or_partial' },
          freshness: {
            status: 'stale',
            observed_at: '2026-08-06T11:30:00Z',
            received_at: '2026-08-06T11:30:01Z',
          },
        },
        meta: {
          ...VALID_META,
          warnings: [
            {
              code: 'freshness.stale',
              message: 'Observation exceeded freshness budget.',
              resource_id: 'door:garage-main',
            },
          ],
        },
      },
      {
        kind: 'resource',
        data: {
          outcome: 'unknown',
          resource: VALID_RESOURCE,
          reason_code: 'never_observed',
          detail: 'Door position never observed.',
          evaluated_at: '2026-08-06T12:00:01Z',
        },
        meta: VALID_META,
      },
      {
        kind: 'resource',
        data: {
          outcome: 'unavailable',
          resource: VALID_RESOURCE,
          unavailable_dependency: 'device-state-adapter',
          reason_code: 'dependency_unreachable',
          detail: 'Device state adapter unavailable.',
          evaluated_at: '2026-08-06T12:00:01Z',
        },
        meta: VALID_META,
      },
      {
        kind: 'resource',
        data: {
          outcome: 'ambiguous',
          resource: VALID_RESOURCE,
          reason_code: 'conflicting_sensors',
          candidate_states: ['open', 'closed'],
          detail: 'Conflicting sensor states.',
          evaluated_at: '2026-08-06T12:00:01Z',
        },
        meta: VALID_META,
      },
    ]

    for (const response of validResponses) {
      expect(validateOperationResponse(GetGarageDoorState, response).ok).toBe(true)
    }

    // Invalid response (unknown inside known) fails closed.
    expect(
      validateOperationResponse(GetGarageDoorState, {
        kind: 'resource',
        data: {
          outcome: 'known',
          resource: VALID_RESOURCE,
          value: { position: 'unknown' },
          freshness: {
            status: 'fresh',
            observed_at: '2026-08-06T12:00:00Z',
            received_at: '2026-08-06T12:00:01Z',
          },
        },
        meta: VALID_META,
      }).ok,
    ).toBe(false)

    // Invalid ambiguous responses (duplicate candidates or non-physical candidates) fail closed.
    for (const badCandidates of [
      ['closed', 'closed'],
      ['closed', 'unknown'],
      ['closed', 'unavailable'],
    ]) {
      expect(
        validateOperationResponse(GetGarageDoorState, {
          kind: 'resource',
          data: {
            outcome: 'ambiguous',
            resource: VALID_RESOURCE,
            reason_code: 'conflicting_sensors',
            candidate_states: badCandidates,
            detail: 'Invalid candidate list.',
            evaluated_at: '2026-08-06T12:00:01Z',
          },
          meta: VALID_META,
        }).ok,
      ).toBe(false)
    }
  })

  it('keeps MCP exposure explicitly disabled and narrows GetGarageDoorState away from collection projection', () => {
    expect(GetGarageDoorState.mcp.eligible).toBe(false)
    expect(GetGarageDoorState.projection).toBeUndefined()
    expect(GetGarageDoorState.errorResponses).toEqual([
      'validation.invalid_input',
      'authentication.required',
      'authentication.invalid',
      'authentication.expired',
      'authorization.denied',
      'authorization.delegation_denied',
      'authorization.binding_failure',
      'degraded.dependency_unavailable',
      'resource.not_found',
      'state.ambiguous',
    ])
    expect(HOUSEHOLD_OPERATION_CATALOG.mcpAllowlist).toEqual([])
    expect(HOUSEHOLD_OPERATION_CATALOG.getCatalogOverview().mcpEligibleCount).toBe(0)
    expect(GarageDoorProjectionConfig.resource).toBe('garage-door')

    const opMeta = HOUSEHOLD_OPERATION_CATALOG.getOperationMetadata('garage.getDoorState')
    expect(opMeta).toBeDefined()
    expect(opMeta?.queryCapabilities).toBeUndefined()
  })

  it('validates projection-backed collection queries and exposes catalog queryCapabilities on multi-door list operations', () => {
    const ListGarageDoors = defineOperation({
      operationId: 'garage.listDoors',
      method: 'GET',
      path: '/v1/garage/doors',
      summary: 'List deterministic read-only states for garage doors.',
      projection: GarageDoorProjectionConfig,
      response: GarageDoorStateCollectionResponse,
      capability: 'household.garage.read',
      sensitivity: 'household-sensitive',
      sideEffect: 'read-only',
      confirmation: 'none',
      idempotency: 'inherent',
      audit: {
        onSuccess: 'household.state.read',
        onDenied: 'household.authz.decided',
        onDegradedRefusal: 'household.degraded.refused',
      },
      degradedMode: {
        class: 'FAIL_CLOSED',
        note: 'Synthetic collection operation proving projection contract validation.',
      },
      mcp: {
        eligible: false,
        reason: 'Synthetic test fixture only.',
      },
    })

    const collectionCatalog = defineOperationCatalog([ListGarageDoors])
    const listMeta = collectionCatalog.getOperationMetadata('garage.listDoors')
    expect(listMeta?.queryCapabilities).toEqual(
      describeProjectionMetadata(GarageDoorProjectionConfig),
    )
    expect(listMeta?.queryCapabilities?.selectableFields).toEqual([
      'id',
      'area_id',
      'outcome',
      'position',
      'freshness_status',
      'observed_at',
    ])
    expect(listMeta?.queryCapabilities?.sortableFields).toEqual(['id', 'area_id', 'observed_at'])
    expect(listMeta?.queryCapabilities?.filterableFields['observed_at']).toEqual([
      'lt',
      'lte',
      'gt',
      'gte',
      'between',
    ])
    expect(listMeta?.queryCapabilities?.includes['area']).toEqual({
      maxDepth: 1,
      cost: 1,
      description: 'Enclosing household area summary.',
    })

    // Omitting query remains valid for projection-backed collection operations.
    const omittedQuery = validateOperationInput(ListGarageDoors, {})
    expect(omittedQuery.ok).toBe(true)
    if (omittedQuery.ok) {
      expect(omittedQuery.value.query).toBeUndefined()
      expectTypeOf(omittedQuery.value.query).toEqualTypeOf<ValidatedQueryAst | undefined>()
    }

    // Valid projection-backed query input is validated fail-closed into a ValidatedQueryAst (B1).
    const validWithQuery = validateOperationInput(ListGarageDoors, {
      query: {
        fields: ['position'],
        filters: [{ field: 'area_id', operator: 'eq', value: 'area:garage' }],
        sort: [{ field: 'area_id', direction: 'asc' }],
        includes: [{ name: 'area', depth: 1 }],
        pageSize: 10,
      },
    })
    expect(validWithQuery.ok).toBe(true)
    if (validWithQuery.ok) {
      expect(validWithQuery.value.query).toBeDefined()
      expect(validWithQuery.value.query?.resource).toBe('garage-door')
      expect(validWithQuery.value.query?.fields).toEqual(['position', 'id'])
      expect(validWithQuery.value.query?.sort).toEqual([
        { field: 'area_id', direction: 'asc' },
        { field: 'id', direction: 'asc' },
      ])
      expect(validWithQuery.value.query?.includes).toEqual([{ name: 'area', depth: 1, cost: 1 }])
      expect(validWithQuery.value.query?.pageSize).toBe(10)
    }

    // Hostile projection-backed query inputs fail closed with RFC 9457 ProblemDetails (B1).
    const hostileQueries: readonly { readonly query: unknown; readonly expectedPath: string }[] = [
      { query: { fields: ['nonexistent_field'] }, expectedPath: 'query.fields[0]' },
      {
        query: { filters: [{ field: 'area_id', operator: 'contains', value: 'garage' }] },
        expectedPath: 'query.filters[0].operator',
      },
      { query: { pageSize: 99999 }, expectedPath: 'query.pageSize' },
      {
        query: { includes: [{ name: 'area', depth: 2 }] },
        expectedPath: 'query.includes[0].depth',
      },
      { query: { evilExtra: true }, expectedPath: 'query' },
    ]
    for (const { query, expectedPath } of hostileQueries) {
      const rejected = validateOperationInput(ListGarageDoors, { query })
      expect(rejected.ok, `hostile query ${JSON.stringify(query)} must be rejected`).toBe(false)
      if (!rejected.ok) {
        expect(rejected.problem.code).toBe('validation.invalid_input')
        expect(rejected.problem.status).toBe(400)
        expect(rejected.problem.field_errors?.some((e) => e.path === expectedPath)).toBe(true)
      }
    }

    // OpenAPI 3.1.0 projects all 7 query parameters, x-query-capabilities, and referenced schemas
    // without leaving an unreferenced duplicate composite `garage-door_query_input` definition (M1).
    const listDoc = projectOpenApiDocument(collectionCatalog, {
      title: 'Garage Collection API Fixture',
      version: '1.0.0',
    })
    expect(validateProjectedOpenApiDocument(listDoc, collectionCatalog)).toEqual([])
    const listOp = listDoc.paths['/v1/garage/doors']?.['get']
    expect(listOp?.parameters).toEqual([
      expect.objectContaining({ name: 'fields', in: 'query', required: false }),
      expect.objectContaining({ name: 'filters', in: 'query', required: false }),
      expect.objectContaining({ name: 'sort', in: 'query', required: false }),
      expect.objectContaining({ name: 'includes', in: 'query', required: false }),
      expect.objectContaining({ name: 'pageSize', in: 'query', required: false }),
      expect.objectContaining({ name: 'cursor', in: 'query', required: false }),
      expect.objectContaining({ name: 'countMode', in: 'query', required: false }),
    ])
    expect(listOp?.['x-query-capabilities']).toEqual(
      describeProjectionMetadata(GarageDoorProjectionConfig),
    )
    expect(listDoc.components.schemas['garage-door_query_input']).toBeUndefined()
    expect(listDoc.components.schemas['OpaqueCursor']).toBeDefined()
    expect(listDoc.components.schemas['CountMode']).toBeDefined()

    const queryParamMap = new Map((listOp?.parameters ?? []).map((p) => [`${p.in}:${p.name}`, p]))
    expect(queryParamMap.get('query:cursor')?.schema).toEqual({
      $ref: '#/components/schemas/OpaqueCursor',
    })
    expect(queryParamMap.get('query:countMode')?.schema).toEqual({
      $ref: '#/components/schemas/CountMode',
    })
    expect(queryParamMap.get('query:pageSize')?.schema).toMatchObject({
      type: 'integer',
      minimum: 1,
      maximum: 50,
    })
  })
})

describe('defineOperation and defineOperationCatalog hostile guards (ADV-008, ADV-009)', () => {
  const simpleResponse = ResourceResponse(z.strictObject({ ok: z.boolean() }), {
    id: 'SimpleTestResponse',
  })

  const baseOp = {
    operationId: 'test.readItem',
    method: 'GET' as const,
    path: '/v1/items/{itemId}',
    summary: 'Read one test item.',
    params: z.strictObject({ itemId: z.string().min(1) }),
    response: simpleResponse,
    capability: 'household.items.read',
    sensitivity: 'non-sensitive' as const,
    sideEffect: 'read-only' as const,
    confirmation: 'none' as const,
    idempotency: 'inherent' as const,
    audit: {
      onSuccess: 'household.state.read' as const,
      onDenied: 'household.authz.decided' as const,
    },
    degradedMode: {
      class: 'CONTINUE' as const,
      note: 'Local non-sensitive read.',
    },
    mcp: {
      eligible: false as const,
      reason: 'Fixture operation only.',
    },
  }

  it('rejects GET and HEAD operations declaring a body (ADV-008)', () => {
    expect(() =>
      defineOperation({
        ...baseOp,
        body: z.strictObject({ a: z.string() }),
      }),
    ).toThrow(OperationContractError)

    expect(() =>
      defineOperation({
        ...baseOp,
        method: 'HEAD',
        body: z.strictObject({ a: z.string() }),
      }),
    ).toThrow(OperationContractError)
  })

  it('rejects optional path params, mismatched route placeholders, and colon syntax (ADV-008)', () => {
    expect(() =>
      defineOperation({
        ...baseOp,
        params: z.strictObject({ itemId: z.string().optional() }),
      }),
    ).toThrow(OperationContractError)

    expect(() =>
      defineOperation({
        ...baseOp,
        params: z.strictObject({ itemId: z.string().default('x') }),
      }),
    ).toThrow(OperationContractError)

    expect(() =>
      defineOperation({
        ...baseOp,
        params: z.strictObject({ wrongName: z.string().min(1) }),
      }),
    ).toThrow(OperationContractError)

    expect(() =>
      defineOperation({
        ...baseOp,
        path: '/v1/items/:itemId',
      }),
    ).toThrow(OperationContractError)
  })

  it('rejects EMERGENCY on API operations and unrepresentable Zod features (ADV-008)', () => {
    expect(() =>
      defineOperation({
        ...baseOp,
        degradedMode: {
          class: 'EMERGENCY',
          note: 'Forbidden on API',
        },
      }),
    ).toThrow(OperationContractError)

    expect(() =>
      defineOperation({
        ...baseOp,
        response: z.strictObject({ at: z.date() }),
      }),
    ).toThrow(OperationContractError)

    // B2: unrepresentable Zod schema inside params throws OperationContractError (never raw Error).
    expect(() =>
      defineOperation({
        ...baseOp,
        params: z.strictObject({ itemId: z.date() }),
      }),
    ).toThrow(OperationContractError)

    // B2: non-strict params schema fails whether path has placeholders or zero placeholders.
    expect(() =>
      defineOperation({
        ...baseOp,
        params: z.object({ itemId: z.string().min(1) }),
      }),
    ).toThrow(OperationContractError)

    expect(() =>
      defineOperation({
        ...baseOp,
        path: '/v1/items',
        params: z.object({}),
      }),
    ).toThrow(OperationContractError)

    // M3: malformed projection input wraps derivation errors in OperationContractError (never raw TypeError).
    expect(() =>
      defineOperation({
        ...baseOp,
        projection: {
          resource: 'broken',
        } as unknown as AnyProjectionConfig,
      }),
    ).toThrow(OperationContractError)
  })

  it('rejects unexpected query parameters on operations declaring neither query nor projection (B1)', () => {
    const noQueryOp = defineOperation(baseOp)
    const res = validateOperationInput(noQueryOp, {
      params: { itemId: 'item-1' },
      query: { fields: ['id'] },
    })
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.problem.code).toBe('validation.invalid_input')
      expect(res.problem.field_errors).toEqual([
        expect.objectContaining({ path: 'query', code: 'unexpected_query' }),
      ])
    }
  })

  it('rejects duplicate operationId and colliding route templates in catalog (ADV-009)', () => {
    const opA = defineOperation({
      ...baseOp,
      operationId: 'test.opA',
      path: '/v1/items/{itemId}',
      params: z.strictObject({ itemId: z.string().min(1) }),
    })
    const opDupId = defineOperation({
      ...baseOp,
      operationId: 'test.opA',
      path: '/v1/other/{itemId}',
      params: z.strictObject({ itemId: z.string().min(1) }),
    })
    const opCollideRoute = defineOperation({
      ...baseOp,
      operationId: 'test.opB',
      path: '/v1/items/{differentParamName}',
      params: z.strictObject({ differentParamName: z.string().min(1) }),
    })

    expect(() => defineOperationCatalog([opA, opDupId])).toThrow(OperationCatalogError)
    expect(() => defineOperationCatalog([opA, opCollideRoute])).toThrow(OperationCatalogError)
  })

  it('surfaces only explicitly mcp.eligible operations in mcpAllowlist', () => {
    const eligibleOp = defineOperation({
      ...baseOp,
      operationId: 'test.mcpAllowed',
      path: '/v1/allowed/{itemId}',
      mcp: {
        eligible: true,
        useWhen: 'Caller explicitly asks to inspect an item.',
        doNotUseWhen: 'Caller wants to mutate state.',
      },
    })
    const ineligibleOp = defineOperation({
      ...baseOp,
      operationId: 'test.mcpDenied',
      path: '/v1/denied/{itemId}',
    })
    const catalog = defineOperationCatalog([eligibleOp, ineligibleOp])
    expect(catalog.mcpAllowlist.map((op) => op.operationId)).toEqual(['test.mcpAllowed'])
  })
})

describe('deterministic single-source OpenAPI 3.1.0 projection (EX-HH-006, PROP-HH-001, PROP-HH-003)', () => {
  it('projects HOUSEHOLD_OPERATION_CATALOG deterministically with zero NestJS or Ajv', () => {
    const info = {
      title: 'Secure Home Household API',
      version: '1.0.0',
      description: 'Framework-neutral OpenAPI 3.1.0 projection from single-source Zod contracts.',
    }
    const first = projectOpenApiDocument(HOUSEHOLD_OPERATION_CATALOG, info)
    const second = projectOpenApiDocument(HOUSEHOLD_OPERATION_CATALOG, info)

    expect(JSON.stringify(first)).toBe(JSON.stringify(second))
    expect(first.openapi).toBe('3.1.0')
    expect(validateProjectedOpenApiDocument(first, HOUSEHOLD_OPERATION_CATALOG)).toEqual([])

    const getOp = first.paths['/v1/garage/doors/{doorId}/state']?.['get']
    expect(getOp).toBeDefined()
    expect(getOp?.operationId).toBe('garage.getDoorState')
    expect(getOp?.requestBody).toBeUndefined()
    expect(getOp?.parameters).toEqual([
      expect.objectContaining({ name: 'doorId', in: 'path', required: true }),
    ])
    expect(getOp?.['x-query-capabilities']).toBeUndefined()
    expect(getOp?.['x-capability']).toBe('household.garage.read')
    expect(getOp?.['x-sensitivity']).toBe('household-sensitive')
    expect(getOp?.['x-mcp']).toEqual(GetGarageDoorState.mcp)
    expect(getOp?.responses['200']).toEqual({
      description: GetGarageDoorState.summary,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/GarageDoorStateResourceResponse' },
        },
      },
    })
    expect(getOp?.responses.default).toEqual({
      description: 'RFC 9457 ProblemDetails error response.',
      content: {
        'application/problem+json': {
          schema: { $ref: '#/components/schemas/ProblemDetails' },
        },
      },
    })
    expect(
      'application/json' in (getOp?.responses.default.content as Record<string, unknown>),
    ).toBe(false)

    // Solar generation operation projection (`GET /v1/energy/solar/{meterId}/state`).
    const getSolarOp = first.paths['/v1/energy/solar/{meterId}/state']?.['get']
    expect(getSolarOp).toBeDefined()
    expect(getSolarOp?.operationId).toBe('energy.getSolarGeneration')
    expect(getSolarOp?.requestBody).toBeUndefined()
    expect(getSolarOp?.parameters).toEqual([
      expect.objectContaining({ name: 'meterId', in: 'path', required: true }),
    ])
    expect(getSolarOp?.['x-capability']).toBe('household.energy.solar.read')
    expect(getSolarOp?.['x-sensitivity']).toBe('non-sensitive')
    expect(getSolarOp?.['x-side-effect']).toBe('read-only')
    expect(getSolarOp?.['x-confirmation']).toBe('none')
    expect(getSolarOp?.['x-idempotency']).toBe('inherent')
    expect(getSolarOp?.['x-mcp']).toEqual(GetSolarGeneration.mcp)
    expect(getSolarOp?.responses['200']).toEqual({
      description: GetSolarGeneration.summary,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/SolarGenerationStateResourceResponse' },
        },
      },
    })
    expect(getSolarOp?.responses.default).toEqual({
      description: 'RFC 9457 ProblemDetails error response.',
      content: {
        'application/problem+json': {
          schema: { $ref: '#/components/schemas/ProblemDetails' },
        },
      },
    })
    expect(first.components.schemas['SolarGenerationStateOutcome']).toBeDefined()
    expect(first.components.schemas['SolarGenerationKnownValue']).toBeDefined()
    expect(SolarMeterParams.parse({ meterId: 'energy:solar-main' }).meterId).toBe(
      'energy:solar-main',
    )
    const serializedOpenApi = JSON.stringify(first).toLowerCase()
    expect(serializedOpenApi).not.toContain('gridwise')
    expect(serializedOpenApi).not.toContain('tesla')

    // Single-source proof: core schemas live in components.schemas and no unimplemented
    // collection query schemas leak onto the single-door OpenAPI document.
    expect(first.components.schemas['GarageDoorStateOutcome']).toBeDefined()
    expect(first.components.schemas['HouseholdResourceRef']).toBeDefined()
    expect(first.components.schemas['StateFreshness']).toBeDefined()
    expect(first.components.schemas['ProblemDetails']).toBeDefined()
    expect(first.components.schemas['garage-door_query_input']).toBeUndefined()
    expect(first.components.schemas['OpaqueCursor']).toBeUndefined()
    expect(first.components.schemas['CountMode']).toBeUndefined()
    expect(first.components.schemas['DenialProblemDetails']).toMatchObject({
      required: expect.arrayContaining(['code', 'deciding_control']),
    })
    expect(first.components.schemas['UnavailableDependencyProblemDetails']).toMatchObject({
      required: expect.arrayContaining(['code', 'unavailable_dependency']),
    })
    expect(GarageDoorStateParams.parse({ doorId: 'door:garage-main' }).doorId).toBe(
      'door:garage-main',
    )

    // Minor 3: confirm GetGarageDoorState.response carries top-level examples and invalid examples fail validation.
    const responseExamples = GetGarageDoorState.response.meta()?.['examples']
    expect(Array.isArray(responseExamples) && responseExamples.length > 0).toBe(true)

    const badExampleOp = defineOperation({
      operationId: 'test.badExample',
      method: 'GET',
      path: '/v1/bad-example',
      summary: 'Fixture with an invalid schema example.',
      response: z
        .strictObject({
          count: z.int().positive(),
        })
        .meta({
          id: 'BadExampleResponse',
          examples: [{ count: -1 }],
        }),
      capability: 'household.items.read',
      sensitivity: 'non-sensitive',
      sideEffect: 'read-only',
      confirmation: 'none',
      idempotency: 'inherent',
      audit: {
        onSuccess: 'household.state.read',
        onDenied: 'household.authz.decided',
      },
      degradedMode: {
        class: 'CONTINUE',
        note: 'Fixture only.',
      },
      mcp: {
        eligible: false,
        reason: 'Fixture only.',
      },
    })
    const badCatalog = defineOperationCatalog([badExampleOp])
    const badDoc = projectOpenApiDocument(badCatalog, info)
    const badViolations = validateProjectedOpenApiDocument(badDoc, badCatalog)
    expect(badViolations.some((v) => v.includes('fails its own Zod schema'))).toBe(true)
  })

  it('refuses prototype-polluting path, method, and schema keys without mutating Object.prototype (CodeQL #6)', () => {
    const info = {
      title: 'Prototype Guard Test',
      version: '1.0.0',
    }
    const baseOp = HOUSEHOLD_OPERATION_CATALOG.operations[0]
    expect(baseOp).toBeDefined()

    for (const forbiddenPath of ['__proto__', 'constructor', 'prototype', 'no-leading-slash']) {
      const craftedCatalog = {
        operations: [
          {
            ...baseOp,
            path: forbiddenPath,
            method: 'GET',
          },
        ],
        byId: new Map(),
        mcpAllowlist: [],
      } as unknown as typeof HOUSEHOLD_OPERATION_CATALOG

      expect(() => projectOpenApiDocument(craftedCatalog, info)).toThrow(OpenApiProjectionError)
      expect(Object.hasOwn(Object.prototype, 'get')).toBe(false)
      expect(({} as Record<string, unknown>)['get']).toBeUndefined()
    }

    const badMethodCatalog = {
      operations: [
        {
          ...baseOp,
          path: '/v1/safe',
          method: '__proto__',
        },
      ],
      byId: new Map(),
      mcpAllowlist: [],
    } as unknown as typeof HOUSEHOLD_OPERATION_CATALOG
    expect(() => projectOpenApiDocument(badMethodCatalog, info)).toThrow(OpenApiProjectionError)

    const protoSchemaOp = defineOperation({
      operationId: 'test.protoSchemaId',
      method: 'GET',
      path: '/v1/proto-schema',
      summary: 'Fixture with forbidden schema id.',
      response: z.strictObject({ ok: z.boolean() }).meta({ id: '__proto__' }),
      capability: 'household.items.read',
      sensitivity: 'non-sensitive',
      sideEffect: 'read-only',
      confirmation: 'none',
      idempotency: 'inherent',
      audit: {
        onSuccess: 'household.state.read',
        onDenied: 'household.authz.decided',
      },
      degradedMode: { class: 'CONTINUE', note: 'Fixture only.' },
      mcp: { eligible: false, reason: 'Fixture only.' },
    })
    expect(() => projectOpenApiDocument(defineOperationCatalog([protoSchemaOp]), info)).toThrow(
      OpenApiProjectionError,
    )
    expect(Object.hasOwn(Object.prototype, 'type')).toBe(false)
  })
})

describe('GetSolarGeneration operation contract and runtime validation', () => {
  const validSolarResource = {
    kind: 'device' as const,
    id: 'energy:solar-main',
    sensitivity: 'non-sensitive' as const,
    home_id: 'home:primary',
    capability_class: 'capability:energy_telemetry',
  }

  const validSolarMeta = {
    operation_id: 'energy.getSolarGeneration',
    request_id: 'req-01j0000000000000000000009',
    correlation_id: 'corr-01j0000000000000000000009',
    generated_at: '2026-08-06T12:00:01Z',
    schema_version: '2.0.0',
    warnings: [],
  }

  it('validates meterId path params, rejects query/body fail-closed, and validates all four solar state outcomes', () => {
    const validIn = validateOperationInput(GetSolarGeneration, {
      params: { meterId: 'energy:solar-main' },
    })
    expect(validIn.ok).toBe(true)
    if (validIn.ok) {
      expect(validIn.value.params.meterId).toBe('energy:solar-main')
      expect(validIn.value.query).toBeUndefined()
    }

    expect(
      validateOperationInput(GetSolarGeneration, {
        params: { meterId: 'energy:solar-main' },
        query: { fields: ['generation_w'] },
      }).ok,
    ).toBe(false)

    expect(
      validateOperationInput(GetSolarGeneration, {
        params: { meterId: 'energy:solar-main' },
        body: { reserve_pct: 50 },
      }).ok,
    ).toBe(false)

    expect(GetSolarGeneration.sensitivity).toBe('non-sensitive')
    expect(GetSolarGeneration.capability).toBe('household.energy.solar.read')
    expect(GetSolarGeneration.mcp.eligible).toBe(false)
    expect(GetSolarGeneration.degradedMode.class).toBe('FAIL_CLOSED')
    expect(GetSolarGeneration.degradedMode.byRequester).toEqual({
      predeclared_local_automation: 'CONTINUE',
      interactive_human: 'FAIL_CLOSED',
      agent: 'FAIL_CLOSED',
    })

    const validResponses = [
      {
        kind: 'resource',
        data: {
          outcome: 'known',
          resource: validSolarResource,
          value: { generation_w: 4250, generation_kw: 4.25, raw_reading_w: 4250 },
          freshness: {
            status: 'fresh',
            observed_at: '2026-08-06T12:00:00Z',
            received_at: '2026-08-06T12:00:01Z',
            max_age_seconds: 60,
          },
        },
        meta: validSolarMeta,
      },
      {
        kind: 'resource',
        data: {
          outcome: 'known',
          resource: validSolarResource,
          value: { generation_w: 0, generation_kw: 0, raw_reading_w: -12 },
          freshness: {
            status: 'stale',
            observed_at: '2026-08-06T11:30:00Z',
            received_at: '2026-08-06T12:00:01Z',
            max_age_seconds: 60,
          },
        },
        meta: {
          ...validSolarMeta,
          warnings: [
            {
              code: 'freshness.stale',
              message: 'Observation exceeded freshness budget.',
              resource_id: 'energy:solar-main',
            },
          ],
        },
      },
      {
        kind: 'resource',
        data: {
          outcome: 'unknown',
          resource: validSolarResource,
          reason_code: 'sensor_indeterminate',
          detail: 'Solar generation telemetry missing or null.',
          evaluated_at: '2026-08-06T12:00:01Z',
        },
        meta: validSolarMeta,
      },
      {
        kind: 'resource',
        data: {
          outcome: 'unavailable',
          resource: validSolarResource,
          unavailable_dependency: 'energy-telemetry-provider',
          reason_code: 'dependency_unreachable',
          detail: 'Energy telemetry provider unreachable.',
          evaluated_at: '2026-08-06T12:00:01Z',
        },
        meta: validSolarMeta,
      },
    ]

    for (const response of validResponses) {
      expect(validateOperationResponse(GetSolarGeneration, response).ok).toBe(true)
    }

    // Extra household load / battery fields must fail closed.
    expect(
      validateOperationResponse(GetSolarGeneration, {
        kind: 'resource',
        data: {
          outcome: 'known',
          resource: validSolarResource,
          value: { generation_w: 4250, generation_kw: 4.25, raw_reading_w: 4250, home_w: 1800 },
          freshness: {
            status: 'fresh',
            observed_at: '2026-08-06T12:00:00Z',
            received_at: '2026-08-06T12:00:01Z',
          },
        },
        meta: validSolarMeta,
      }).ok,
    ).toBe(false)
  })
})
