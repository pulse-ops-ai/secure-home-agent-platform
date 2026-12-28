/**
 * Unit, security, negative, and architecture boundary test suite for
 * `@secure-home/agent-sdk` (Issue #36, Assignment 9 Track 3).
 */
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  GarageDoorStateParams,
  GetGarageDoorState,
  GetSolarGeneration,
  SolarMeterParams,
} from '@secure-home/api-contracts'
import {
  GarageDoorStateResourceResponse,
  RESPONSE_ENVELOPE_VERSION,
  SolarGenerationStateResourceResponse,
  type GarageDoorStateOutcomeT,
  type GarageDoorStateResourceResponseT,
  type ProblemDetailsT,
  type ResponseWarningT,
  type SolarGenerationStateOutcomeT,
  type SolarGenerationStateResourceResponseT,
} from '@secure-home/contracts'
import {
  createBindingFailureProblem,
  createDegradedRefusalProblem,
  createDeniedProblem,
  createProblemDetails,
  createStateObservationProblem,
  createValidationProblem,
  staleFreshnessWarning,
} from '@secure-home/errors'
import { describe, expect, it, vi } from 'vitest'

import * as AgentSdkPublicSurface from './index.js'
import {
  AGENT_SDK_APPROVED_TOOLS,
  AGENT_SDK_CAPABILITY_CATALOG,
  AgentSdkConfigurationError,
  createFetchAgentSdkTransport,
  createHouseholdAgentSdk,
  createSyntheticAgentSdkTransport,
  createSyntheticJsonResponse,
  createSyntheticProblemResponse,
  GARAGE_DOOR_STATE_TOOL_DECLARATION,
  SOLAR_GENERATION_STATE_TOOL_DECLARATION,
  type AgentSdkTransportRequest,
  type GetGarageDoorStateInput,
  type GetSolarGenerationInput,
} from './index.js'
import { normalizeControlPlaneBaseUrl, redactSensitiveMessage } from './validation.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const PACKAGE_DIR = join(HERE, '..')

const TEST_BASE_URL = 'http://127.0.0.1:4100'
const TEST_BEARER_CREDENTIAL = [
  Buffer.from('{"alg":"EdDSA"}', 'utf8').toString('base64url'),
  Buffer.from('{"sub":"agent:home-status"}', 'utf8').toString('base64url'),
  'synthetic-unit-test-signature',
].join('.')

const ALLOWED_WIRE_HEADERS = new Set([
  'accept',
  'authorization',
  'x-correlation-id',
  'x-request-id',
  'x-causation-id',
])

const FORBIDDEN_IDENTITY_HEADERS = [
  'x-run-id',
  'x-agent-id',
  'x-agent-profile-id',
  'x-principal-id',
  'x-principal-sub',
  'x-actor-id',
  'x-actor-sub',
  'x-authenticated-principal',
  'x-platform-edge-sub',
  'x-secure-home-identity',
  'x-forwarded-user',
]

function makeDoorResource(doorId = 'door:garage-main') {
  return {
    kind: 'device' as const,
    id: doorId,
    sensitivity: 'household-sensitive' as const,
    home_id: 'home:primary',
    area_id: 'area:garage',
    capability_class: 'capability:garage_door',
  }
}

function makeGarageResponse(
  outcome: GarageDoorStateOutcomeT,
  options: {
    readonly requestId?: string
    readonly correlationId?: string
    readonly causationId?: string
    readonly warnings?: readonly ResponseWarningT[]
    readonly operationId?: string
  } = {},
): GarageDoorStateResourceResponseT {
  return {
    kind: 'resource',
    data: outcome,
    meta: {
      operation_id: options.operationId ?? GetGarageDoorState.operationId,
      request_id: options.requestId ?? 'req-001',
      correlation_id: options.correlationId ?? 'corr-001',
      ...(options.causationId !== undefined ? { causation_id: options.causationId } : {}),
      generated_at: '2026-08-06T12:00:10.000Z',
      schema_version: RESPONSE_ENVELOPE_VERSION,
      warnings: [...(options.warnings ?? [])],
    },
  }
}

describe('@secure-home/agent-sdk — Capability Declarations & Execution-Profile Metadata', () => {
  it('derives GARAGE_DOOR_STATE_TOOL_DECLARATION strictly from GetGarageDoorState with mcp.eligible=false', () => {
    expect(GARAGE_DOOR_STATE_TOOL_DECLARATION.operationId).toBe('garage.getDoorState')
    expect(GARAGE_DOOR_STATE_TOOL_DECLARATION.method).toBe('GET')
    expect(GARAGE_DOOR_STATE_TOOL_DECLARATION.path).toBe('/v1/garage/doors/{doorId}/state')
    expect(GARAGE_DOOR_STATE_TOOL_DECLARATION.capability).toBe('household.garage.read')
    expect(GARAGE_DOOR_STATE_TOOL_DECLARATION.sensitivity).toBe('household-sensitive')
    expect(GARAGE_DOOR_STATE_TOOL_DECLARATION.sideEffect).toBe('read-only')
    expect(GARAGE_DOOR_STATE_TOOL_DECLARATION.confirmation).toBe('none')
    expect(GARAGE_DOOR_STATE_TOOL_DECLARATION.idempotency).toBe('inherent')
    expect(GARAGE_DOOR_STATE_TOOL_DECLARATION.degradedMode).toEqual(GetGarageDoorState.degradedMode)
    expect(GARAGE_DOOR_STATE_TOOL_DECLARATION.mcp).toEqual(GetGarageDoorState.mcp)
    expect(GARAGE_DOOR_STATE_TOOL_DECLARATION.mcp.eligible).toBe(false)
    expect(GARAGE_DOOR_STATE_TOOL_DECLARATION.errorResponses).toEqual(
      GetGarageDoorState.errorResponses,
    )
    expect(GARAGE_DOOR_STATE_TOOL_DECLARATION.inputSchema).toBe(GarageDoorStateParams)
    expect(GARAGE_DOOR_STATE_TOOL_DECLARATION.outputSchema).toBe(GarageDoorStateResourceResponse)

    expect(AGENT_SDK_APPROVED_TOOLS).toHaveLength(2)
    expect(AGENT_SDK_APPROVED_TOOLS[0]).toBe(GARAGE_DOOR_STATE_TOOL_DECLARATION)
    expect(AGENT_SDK_APPROVED_TOOLS[1]).toBe(SOLAR_GENERATION_STATE_TOOL_DECLARATION)
    expect(SOLAR_GENERATION_STATE_TOOL_DECLARATION.operationId).toBe('energy.getSolarGeneration')
    expect(SOLAR_GENERATION_STATE_TOOL_DECLARATION.method).toBe('GET')
    expect(SOLAR_GENERATION_STATE_TOOL_DECLARATION.path).toBe('/v1/energy/solar/{meterId}/state')
    expect(SOLAR_GENERATION_STATE_TOOL_DECLARATION.capability).toBe('household.energy.solar.read')
    expect(SOLAR_GENERATION_STATE_TOOL_DECLARATION.sensitivity).toBe('non-sensitive')
    expect(SOLAR_GENERATION_STATE_TOOL_DECLARATION.sideEffect).toBe('read-only')
    expect(SOLAR_GENERATION_STATE_TOOL_DECLARATION.confirmation).toBe('none')
    expect(SOLAR_GENERATION_STATE_TOOL_DECLARATION.idempotency).toBe('inherent')
    expect(SOLAR_GENERATION_STATE_TOOL_DECLARATION.degradedMode).toEqual(
      GetSolarGeneration.degradedMode,
    )
    expect(SOLAR_GENERATION_STATE_TOOL_DECLARATION.mcp).toEqual(GetSolarGeneration.mcp)
    expect(SOLAR_GENERATION_STATE_TOOL_DECLARATION.mcp.eligible).toBe(false)
    expect(SOLAR_GENERATION_STATE_TOOL_DECLARATION.errorResponses).toEqual(
      GetSolarGeneration.errorResponses,
    )
    expect(SOLAR_GENERATION_STATE_TOOL_DECLARATION.inputSchema).toBe(SolarMeterParams)
    expect(SOLAR_GENERATION_STATE_TOOL_DECLARATION.outputSchema).toBe(
      SolarGenerationStateResourceResponse,
    )
    expect(AGENT_SDK_CAPABILITY_CATALOG.sdkName).toBe('@secure-home/agent-sdk')
    expect(AGENT_SDK_CAPABILITY_CATALOG.capabilities).toEqual([
      'household.garage.read',
      'household.energy.solar.read',
    ])
    expect(AGENT_SDK_CAPABILITY_CATALOG.operations).toEqual([
      'garage.getDoorState',
      'energy.getSolarGeneration',
    ])
    expect(AGENT_SDK_CAPABILITY_CATALOG.allowlistedToolNames).toEqual([
      'garage.getDoorState',
      'energy.getSolarGeneration',
    ])
    expect(Object.isFrozen(GARAGE_DOOR_STATE_TOOL_DECLARATION)).toBe(true)
    expect(Object.isFrozen(SOLAR_GENERATION_STATE_TOOL_DECLARATION)).toBe(true)
    expect(Object.isFrozen(AGENT_SDK_APPROVED_TOOLS)).toBe(true)
    expect(Object.isFrozen(AGENT_SDK_CAPABILITY_CATALOG)).toBe(true)
  })
})

describe('@secure-home/agent-sdk — Configuration & BaseUrl Hardening', () => {
  it('rejects invalid baseUrls, embedded credentials, query/fragments, traversal, and missing tokenProvider without leaking secrets', () => {
    const secretPassword = 'super-secret-url-password-999'
    const invalidBaseUrls = [
      '',
      '   ',
      'not-a-url',
      'file:///etc/passwd',
      'ws://127.0.0.1:8123',
      'javascript:alert(1)',
      'http:a/..',
      `https://alice:${secretPassword}@127.0.0.1:3000`,
      'https://@127.0.0.1:4100',
      'https://:@127.0.0.1:4100',
      'http://127.0.0.1:4100/api /v1',
      'http://127.0.0.1:3000?token=leak',
      'http://127.0.0.1:3000#fragment',
      'http://127.0.0.1:3000/api/../admin',
      'http://127.0.0.1:3000/%2e%2e/admin',
      'http://127.0.0.1:3000/%2fadmin',
      'http://127.0.0.1:3000\\admin',
      ' http://127.0.0.1:3000',
      'http://127.0.0.1:3000\r\n',
    ]

    for (const badUrl of invalidBaseUrls) {
      let caught: unknown
      try {
        createHouseholdAgentSdk({
          baseUrl: badUrl,
          tokenProvider: () => TEST_BEARER_CREDENTIAL,
        })
      } catch (error: unknown) {
        caught = error
      }
      expect(caught, `expected baseUrl ${JSON.stringify(badUrl)} to throw`).toBeInstanceOf(
        AgentSdkConfigurationError,
      )
      expect(String(caught)).not.toContain(secretPassword)
    }

    expect(() =>
      createHouseholdAgentSdk({
        baseUrl: TEST_BASE_URL,
        tokenProvider: null as unknown as () => string,
      }),
    ).toThrow(AgentSdkConfigurationError)

    expect(() =>
      createHouseholdAgentSdk({
        baseUrl: TEST_BASE_URL,
        tokenProvider: () => TEST_BEARER_CREDENTIAL,
        defaultTimeoutMs: 0,
      }),
    ).toThrow(AgentSdkConfigurationError)

    expect(() =>
      createHouseholdAgentSdk({
        baseUrl: TEST_BASE_URL,
        tokenProvider: () => TEST_BEARER_CREDENTIAL,
        defaultRunAttribution: { runId: 'bad run id with spaces' },
      }),
    ).toThrow(AgentSdkConfigurationError)
  })

  it('normalizes trailing slashes and constructs canonical zero-query URLs', async () => {
    const transport = createSyntheticAgentSdkTransport(({ correlationId, requestId }) =>
      createSyntheticJsonResponse(
        200,
        makeGarageResponse(
          {
            outcome: 'known',
            resource: makeDoorResource('door:garage-main'),
            value: { position: 'closed' },
            freshness: {
              status: 'fresh',
              observed_at: '2026-08-06T12:00:00.000Z',
              received_at: '2026-08-06T12:00:01.000Z',
              max_age_seconds: 60,
            },
          },
          {
            ...(correlationId !== undefined ? { correlationId } : {}),
            ...(requestId !== undefined ? { requestId } : {}),
          },
        ),
      ),
    )

    const sdk = createHouseholdAgentSdk({
      baseUrl: 'https://control-plane.local/api///',
      tokenProvider: () => TEST_BEARER_CREDENTIAL,
      transport,
    })

    const result = await sdk.getGarageDoorState({ doorId: 'door:garage-main' })
    expect(result.kind).toBe('ok')
    expect(transport.getCallCount()).toBe(1)
    expect(transport.getRecordedCalls()[0]?.url).toBe(
      'https://control-plane.local/api/v1/garage/doors/door%3Agarage-main/state',
    )
    expect(transport.getRecordedCalls()[0]?.url.includes('?')).toBe(false)

    // IPv6 bracketed hosts are accepted cleanly and normalized without trailing slashes.
    const ipv6Sdk = createHouseholdAgentSdk({
      baseUrl: 'https://[::1]:4100/',
      tokenProvider: () => TEST_BEARER_CREDENTIAL,
      transport,
    })
    const ipv6Result = await ipv6Sdk.getGarageDoorState({ doorId: 'door:garage-main' })
    expect(ipv6Result.kind).toBe('ok')
    expect(transport.getRecordedCalls()[1]?.url).toBe(
      'https://[::1]:4100/v1/garage/doors/door%3Agarage-main/state',
    )
  })
})

describe('@secure-home/agent-sdk — Local Fail-Closed Input Validation (Zero Transport Call)', () => {
  it('rejects raw HA entity IDs, human aliases, invalid formats, prototype keys, and extra fields BEFORE transport or token lookup', async () => {
    const tokenProvider = vi.fn(() => TEST_BEARER_CREDENTIAL)
    const transport = createSyntheticAgentSdkTransport(() => {
      throw new Error('Transport must never be called for invalid input')
    })

    const sdk = createHouseholdAgentSdk({
      baseUrl: TEST_BASE_URL,
      tokenProvider,
      transport,
    })

    const protoPolluted = JSON.parse(
      '{"doorId":"door:garage-main","__proto__":{"polluted":true}}',
    ) as unknown as GetGarageDoorStateInput

    const invalidInputs: readonly unknown[] = [
      { doorId: 'cover.garage_main' },
      { doorId: 'cover.main_garage_door' },
      { doorId: 'binary_sensor.main_garage_door_contact' },
      { doorId: 'lock.front_door' },
      { doorId: 'main garage' },
      { doorId: 'Door:Garage-Main' },
      { doorId: '' },
      { doorId: 'door/garage-main' },
      { doorId: 'door:garage..main' },
      { doorId: '__proto__' },
      { doorId: 'constructor' },
      { doorId: 'prototype' },
      { doorId: 'door:garage-main', extraField: 'unexpected' },
      protoPolluted,
      null,
      undefined,
      'door:garage-main',
      ['door:garage-main'],
      {},
    ]

    for (const candidate of invalidInputs) {
      const result = await sdk.getGarageDoorState(candidate as GetGarageDoorStateInput, {
        correlationId: 'corr-invalid-input',
        requestId: 'req-invalid-input',
        runAttribution: { runId: 'run-01', profileId: 'garage-reader', profileVersion: '1.0.0' },
      })

      expect(result.kind, `expected invalid_input for ${JSON.stringify(candidate)}`).toBe(
        'invalid_input',
      )
      if (result.kind === 'invalid_input') {
        expect(result.status).toBe(400)
        expect(result.code).toBe('validation.invalid_input')
        expect(result.source).toBe('client')
        expect(result.problem.instance).toBe('/v1/garage/doors/{doorId}/state')
        expect(result.problem.field_errors?.length ?? 0).toBeGreaterThan(0)
        expect(result.correlation.correlationId).toBe('corr-invalid-input')
        expect(result.correlation.requestId).toBe('req-invalid-input')
        expect(result.runAttribution).toEqual({
          runId: 'run-01',
          profileId: 'garage-reader',
          profileVersion: '1.0.0',
        })
        expect(JSON.stringify(result)).not.toContain('cover.garage_main')
        expect(JSON.stringify(result)).not.toContain('cover.main_garage_door')
      }
    }

    expect(transport.getCallCount()).toBe(0)
    expect(tokenProvider).not.toHaveBeenCalled()
  })

  it('rejects malformed call context fields locally before transport', async () => {
    const transport = createSyntheticAgentSdkTransport(() => {
      throw new Error('Transport must never be called for invalid context')
    })
    const sdk = createHouseholdAgentSdk({
      baseUrl: TEST_BASE_URL,
      tokenProvider: () => TEST_BEARER_CREDENTIAL,
      transport,
    })

    const badContexts = [
      { correlationId: 'bad corr\r\n' },
      { requestId: 'bad req id' },
      { causationId: 'bad causation!' },
      { timeoutMs: -10 },
      { timeoutMs: Number.NaN },
      { runAttribution: { runId: 'run-1', profileVersion: 'not-semver' } },
      { signal: { aborted: false, addEventListener: () => undefined } },
      { unexpectedContextKey: true },
    ]

    for (const badContext of badContexts) {
      const result = await sdk.getGarageDoorState(
        { doorId: 'door:garage-main' },
        badContext as never,
      )
      expect(result.kind).toBe('invalid_input')
      if (result.kind === 'invalid_input') {
        expect(result.source).toBe('client')
      }
    }
    expect(transport.getCallCount()).toBe(0)
  })
})

describe('@secure-home/agent-sdk — Complete Discriminated Outcome Matrix', () => {
  it('preserves known (fresh & stale), unknown, unavailable, ambiguous, and typed warnings cleanly', async () => {
    const outcomes: ReadonlyArray<{
      readonly label: string
      readonly outcome: GarageDoorStateOutcomeT
      readonly warnings?: readonly ResponseWarningT[]
    }> = [
      {
        label: 'known fresh closed',
        outcome: {
          outcome: 'known',
          resource: makeDoorResource(),
          value: { position: 'closed' },
          freshness: {
            status: 'fresh',
            observed_at: '2026-08-06T12:00:00.000Z',
            received_at: '2026-08-06T12:00:01.000Z',
            max_age_seconds: 60,
          },
        },
      },
      {
        label: 'known stale closed with warnings',
        outcome: {
          outcome: 'known',
          resource: makeDoorResource(),
          value: { position: 'closed' },
          freshness: {
            status: 'stale',
            observed_at: '2026-08-06T11:50:00.000Z',
            received_at: '2026-08-06T11:50:01.000Z',
            max_age_seconds: 60,
          },
        },
        warnings: [
          staleFreshnessWarning('Garage door reading is older than 60s.', 'door:garage-main'),
          {
            code: 'audit.buffered',
            message: 'Primary audit sink unavailable; event durably buffered locally.',
            dependency: 'audit-primary-sink',
          },
        ],
      },
      {
        label: 'unknown',
        outcome: {
          outcome: 'unknown',
          resource: makeDoorResource(),
          reason_code: 'sensor_indeterminate',
          detail: 'Companion contact sensor is missing.',
          evaluated_at: '2026-08-06T12:00:10.000Z',
        },
      },
      {
        label: 'unavailable',
        outcome: {
          outcome: 'unavailable',
          resource: makeDoorResource(),
          unavailable_dependency: 'home-assistant-readonly-adapter',
          reason_code: 'device_offline',
          detail: 'Companion sensor is offline.',
          evaluated_at: '2026-08-06T12:00:10.000Z',
        },
      },
      {
        label: 'ambiguous',
        outcome: {
          outcome: 'ambiguous',
          resource: makeDoorResource(),
          reason_code: 'conflicting_sensors',
          candidate_states: ['closed', 'open'],
          detail: 'Cover reports closed while contact sensor reports open.',
          evaluated_at: '2026-08-06T12:00:10.000Z',
        },
      },
    ]

    for (const entry of outcomes) {
      const transport = createSyntheticAgentSdkTransport(({ correlationId, requestId }) =>
        createSyntheticJsonResponse(
          200,
          makeGarageResponse(entry.outcome, {
            ...(correlationId !== undefined ? { correlationId } : {}),
            ...(requestId !== undefined ? { requestId } : {}),
            causationId: 'evt-state-read-01',
            ...(entry.warnings !== undefined ? { warnings: entry.warnings } : {}),
          }),
        ),
      )

      const sdk = createHouseholdAgentSdk({
        baseUrl: TEST_BASE_URL,
        tokenProvider: () => TEST_BEARER_CREDENTIAL,
        transport,
        defaultRunAttribution: {
          runId: 'run-matrix-01',
          profileId: 'household-garage-reader',
          profileVersion: '1.0.0',
        },
      })

      const result = await sdk.getGarageDoorState(
        { doorId: 'door:garage-main' },
        { correlationId: 'corr-matrix-1', requestId: 'req-matrix-1', causationId: 'evt-cause-0' },
      )

      expect(result.kind, entry.label).toBe('ok')
      if (result.kind === 'ok') {
        expect(result.status).toBe(200)
        expect(result.outcome).toEqual(entry.outcome)
        expect(result.response.data).toEqual(entry.outcome)
        expect(result.warnings).toEqual(entry.warnings ?? [])
        expect(result.correlation).toEqual({
          correlationId: 'corr-matrix-1',
          requestId: 'req-matrix-1',
          causationId: 'evt-state-read-01',
        })
        expect(result.runAttribution).toEqual({
          runId: 'run-matrix-01',
          profileId: 'household-garage-reader',
          profileVersion: '1.0.0',
        })
        if (entry.outcome.outcome === 'known') {
          expect(result.freshness).toEqual(entry.outcome.freshness)
        } else {
          expect(result.freshness).toBeUndefined()
        }
      }
    }
  })

  it('maps every RFC 9457 error branch (401, 403, 404, 409, 400 server, 503) without collapsing', async () => {
    const cases: ReadonlyArray<{
      readonly problem: ProblemDetailsT
      readonly expectedKind: string
      readonly expectedCode: string
      readonly expectedDependency?: string
      readonly expectedSource?: 'server'
    }> = [
      {
        problem: createProblemDetails({
          code: 'authentication.required',
          decidingControl: 'authentication',
          detail: 'Bearer authorization credential is required.',
          requestId: 'req-e1',
          correlationId: 'corr-e1',
        }),
        expectedKind: 'unauthenticated',
        expectedCode: 'authentication.required',
      },
      {
        problem: createProblemDetails({
          code: 'authentication.invalid',
          decidingControl: 'authentication',
          detail: 'Bearer token signature is invalid.',
          requestId: 'req-e2',
          correlationId: 'corr-e2',
        }),
        expectedKind: 'unauthenticated',
        expectedCode: 'authentication.invalid',
      },
      {
        problem: createProblemDetails({
          code: 'authentication.expired',
          decidingControl: 'authentication',
          detail: 'Bearer token has expired.',
          requestId: 'req-e3',
          correlationId: 'corr-e3',
        }),
        expectedKind: 'unauthenticated',
        expectedCode: 'authentication.expired',
      },
      {
        problem: createDeniedProblem({
          code: 'authorization.denied',
          decidingControl: 'authorization',
          detail: 'Authorization policy denied the requested household read.',
          requestId: 'req-e4',
          correlationId: 'corr-e4',
        }),
        expectedKind: 'denied',
        expectedCode: 'authorization.denied',
      },
      {
        problem: createDeniedProblem({
          code: 'authorization.delegation_denied',
          decidingControl: 'authorization',
          detail: 'Authorization policy denied the delegated household read.',
          requestId: 'req-e5',
          correlationId: 'corr-e5',
        }),
        expectedKind: 'denied',
        expectedCode: 'authorization.delegation_denied',
      },
      {
        problem: createBindingFailureProblem({
          detail: 'Authorization decision binding verification failed.',
          requestId: 'req-e6',
          correlationId: 'corr-e6',
        }),
        expectedKind: 'denied',
        expectedCode: 'authorization.binding_failure',
      },
      {
        problem: createProblemDetails({
          code: 'resource.not_found',
          detail: 'Requested household resource was not found.',
          requestId: 'req-e7',
          correlationId: 'corr-e7',
        }),
        expectedKind: 'not_found',
        expectedCode: 'resource.not_found',
      },
      {
        problem: createStateObservationProblem({
          stateKind: 'ambiguous',
          detail: 'The requested garage door has an ambiguous primary entity binding.',
          requestId: 'req-e8',
          correlationId: 'corr-e8',
        }),
        expectedKind: 'ambiguous_topology',
        expectedCode: 'state.ambiguous',
      },
      {
        problem: createValidationProblem(
          'Server rejected request parameters.',
          [{ path: 'params.doorId', code: 'invalid_format', message: 'Invalid door identifier.' }],
          { requestId: 'req-e9', correlationId: 'corr-e9' },
        ),
        expectedKind: 'invalid_input',
        expectedCode: 'validation.invalid_input',
        expectedSource: 'server',
      },
      {
        problem: createDegradedRefusalProblem({
          declaredClass: 'FAIL_CLOSED',
          unavailableDependency: 'policy-decision-point',
          detail: 'Household authorization dependency is unavailable.',
          requestId: 'req-e10',
          correlationId: 'corr-e10',
        }),
        expectedKind: 'degraded_unavailable',
        expectedCode: 'degraded.dependency_unavailable',
        expectedDependency: 'policy-decision-point',
      },
      {
        problem: createDegradedRefusalProblem({
          declaredClass: 'BOUNDED',
          unavailableDependency: 'audit-primary-sink',
          detail: 'Bounded degraded operation failed closed.',
          requestId: 'req-e11',
          correlationId: 'corr-e11',
        }),
        expectedKind: 'degraded_unavailable',
        expectedCode: 'degraded.bounded_fail_closed',
        expectedDependency: 'audit-primary-sink',
      },
      {
        problem: createStateObservationProblem({
          stateKind: 'unavailable',
          unavailableDependency: 'device-state-adapter',
          detail: 'Device state adapter is unreachable.',
          requestId: 'req-e12',
          correlationId: 'corr-e12',
        }),
        expectedKind: 'degraded_unavailable',
        expectedCode: 'state.unavailable',
        expectedDependency: 'device-state-adapter',
      },
    ]

    for (const c of cases) {
      const transport = createSyntheticAgentSdkTransport(() =>
        createSyntheticProblemResponse(c.problem),
      )
      const sdk = createHouseholdAgentSdk({
        baseUrl: TEST_BASE_URL,
        tokenProvider: () => TEST_BEARER_CREDENTIAL,
        transport,
      })

      const result = await sdk.getGarageDoorState(
        { doorId: 'door:garage-main' },
        {
          ...(c.problem.correlation_id !== undefined
            ? { correlationId: c.problem.correlation_id }
            : {}),
          ...(c.problem.request_id !== undefined ? { requestId: c.problem.request_id } : {}),
        },
      )

      expect(result.kind).toBe(c.expectedKind)
      if (result.kind !== 'ok' && result.kind !== 'transport_error') {
        expect(result.code).toBe(c.expectedCode)
        expect(result.status).toBe(c.problem.status)
        expect(result.problem).toEqual(c.problem)
      }
      if (result.kind === 'invalid_input') {
        expect(result.source).toBe(c.expectedSource)
      }
      if (result.kind === 'degraded_unavailable') {
        expect(result.unavailableDependency).toBe(c.expectedDependency)
      }
    }
  })
})

describe('@secure-home/agent-sdk — Wire Header Discipline, Token Zero-Leak, Timeouts & Malformed Responses', () => {
  it('sends ONLY strict allowlisted headers (ZERO spoofed identity/run headers) and redacts tokens everywhere', async () => {
    let observedHeaders: Readonly<Record<string, string>> | undefined
    const transport = createSyntheticAgentSdkTransport(({ request, correlationId, requestId }) => {
      observedHeaders = request.headers
      return createSyntheticJsonResponse(
        200,
        makeGarageResponse(
          {
            outcome: 'known',
            resource: makeDoorResource(),
            value: { position: 'open' },
            freshness: {
              status: 'fresh',
              observed_at: '2026-08-06T12:00:00.000Z',
              received_at: '2026-08-06T12:00:01.000Z',
            },
          },
          {
            ...(correlationId !== undefined ? { correlationId } : {}),
            ...(requestId !== undefined ? { requestId } : {}),
          },
        ),
      )
    })

    const sdk = createHouseholdAgentSdk({
      baseUrl: TEST_BASE_URL,
      tokenProvider: async () => Promise.resolve(TEST_BEARER_CREDENTIAL),
      transport,
      defaultRunAttribution: {
        runId: 'run-secret-check-1',
        profileId: 'garage-reader',
        profileVersion: '1.2.3',
      },
    })

    // SDK object must not serialize or expose credentials.
    expect(JSON.stringify(sdk)).not.toContain(TEST_BEARER_CREDENTIAL)

    const result = await sdk.getGarageDoorState(
      { doorId: 'door:garage-main' },
      {
        correlationId: 'corr-wire-1',
        requestId: 'req-wire-1',
        causationId: 'evt-wire-0',
      },
    )
    expect(result.kind).toBe('ok')
    expect(observedHeaders).toBeDefined()

    const sentHeaderNames = Object.keys(observedHeaders ?? {})
    for (const name of sentHeaderNames) {
      expect(ALLOWED_WIRE_HEADERS.has(name), `unexpected wire header "${name}"`).toBe(true)
    }
    for (const forbidden of FORBIDDEN_IDENTITY_HEADERS) {
      expect(sentHeaderNames).not.toContain(forbidden)
    }
    expect(observedHeaders?.['authorization']).toBe(`Bearer ${TEST_BEARER_CREDENTIAL}`)
    expect(observedHeaders?.['accept']).toBe('application/json, application/problem+json')
    expect(observedHeaders?.['x-correlation-id']).toBe('corr-wire-1')
    expect(observedHeaders?.['x-request-id']).toBe('req-wire-1')
    expect(observedHeaders?.['x-causation-id']).toBe('evt-wire-0')

    // Synthetic transport recorded call telemetry must redact Authorization.
    const recorded = transport.getRecordedCalls()
    expect(recorded).toHaveLength(1)
    expect(recorded[0]?.authorizationPresent).toBe(true)
    expect(recorded[0]?.headers['authorization']).toBe('[REDACTED]')
    expect(JSON.stringify(recorded)).not.toContain(TEST_BEARER_CREDENTIAL)
  })

  it('redacts Bearer tokens and secrets from transport_error messages and rejects malformed provider tokens locally', async () => {
    const failingTransport = createSyntheticAgentSdkTransport(() => {
      throw new Error(
        `socket hang up while sending Authorization: Bearer ${TEST_BEARER_CREDENTIAL} to https://user:pw@host`,
      )
    })

    const sdk = createHouseholdAgentSdk({
      baseUrl: TEST_BASE_URL,
      tokenProvider: () => TEST_BEARER_CREDENTIAL,
      transport: failingTransport,
    })

    const netErr = await sdk.getGarageDoorState({ doorId: 'door:garage-main' })
    expect(netErr.kind).toBe('transport_error')
    if (netErr.kind === 'transport_error') {
      expect(netErr.reason).toBe('network_error')
      expect(netErr.message).not.toContain(TEST_BEARER_CREDENTIAL)
      expect(netErr.message).not.toContain('user:pw')
      expect(netErr.message).toContain('[REDACTED]')
    }

    // Header-injection attempt inside tokenProvider must fail closed locally without touching transport.
    const spyTransport = createSyntheticAgentSdkTransport(() => {
      throw new Error('Transport must not run when token contains CRLF')
    })
    const injectedSecret = 'secret-token-value\r\nX-Injected: evil'
    const injectedSdk = createHouseholdAgentSdk({
      baseUrl: TEST_BASE_URL,
      tokenProvider: () => injectedSecret,
      transport: spyTransport,
    })
    const injectedResult = await injectedSdk.getGarageDoorState({ doorId: 'door:garage-main' })
    expect(injectedResult.kind).toBe('transport_error')
    if (injectedResult.kind === 'transport_error') {
      expect(injectedResult.reason).toBe('network_error')
      expect(injectedResult.message).not.toContain('secret-token-value')
    }
    expect(spyTransport.getCallCount()).toBe(0)

    // Throwing tokenProvider must never leak raw error secrets.
    const throwingSdk = createHouseholdAgentSdk({
      baseUrl: TEST_BASE_URL,
      tokenProvider: () => {
        throw new Error(`vault token ${TEST_BEARER_CREDENTIAL} expired`)
      },
      transport: spyTransport,
    })
    const throwResult = await throwingSdk.getGarageDoorState({ doorId: 'door:garage-main' })
    expect(throwResult.kind).toBe('transport_error')
    if (throwResult.kind === 'transport_error') {
      expect(throwResult.message).not.toContain(TEST_BEARER_CREDENTIAL)
    }
    expect(spyTransport.getCallCount()).toBe(0)
  })

  it('enforces timeouts via AbortController and caller AbortSignal cleanly', async () => {
    const slowTransport = createSyntheticAgentSdkTransport(
      ({ request }) =>
        new Promise((_resolve, reject) => {
          request.signal.addEventListener('abort', () => {
            reject(new Error('Aborted'))
          })
        }),
    )

    const sdk = createHouseholdAgentSdk({
      baseUrl: TEST_BASE_URL,
      tokenProvider: () => TEST_BEARER_CREDENTIAL,
      transport: slowTransport,
      defaultTimeoutMs: 25,
    })

    const timeoutResult = await sdk.getGarageDoorState({ doorId: 'door:garage-main' })
    expect(timeoutResult.kind).toBe('transport_error')
    if (timeoutResult.kind === 'transport_error') {
      expect(timeoutResult.reason).toBe('timeout')
    }

    // Caller AbortSignal cancellation
    const callerController = new AbortController()
    const cancelPromise = sdk.getGarageDoorState(
      { doorId: 'door:garage-main' },
      { timeoutMs: 5_000, signal: callerController.signal },
    )
    callerController.abort()
    const cancelResult = await cancelPromise
    expect(cancelResult.kind).toBe('transport_error')
    if (cancelResult.kind === 'transport_error') {
      expect(cancelResult.reason).toBe('network_error')
    }
  })

  it('fails closed on malformed 200 payloads, wrong content-types, resource-ID mismatch, invalid ProblemDetails, redirects, and oversized bodies', async () => {
    const badResponses: ReadonlyArray<{
      readonly label: string
      readonly response: {
        readonly status: number
        readonly headers: Readonly<Record<string, string>>
        readonly bodyText: string
      }
      readonly expectedReason: 'invalid_response' | 'unexpected_status'
    }> = [
      {
        label: '200 wrong content-type',
        response: {
          status: 200,
          headers: { 'content-type': 'text/plain' },
          bodyText: 'closed',
        },
        expectedReason: 'invalid_response',
      },
      {
        label: '200 malformed JSON',
        response: {
          status: 200,
          headers: { 'content-type': 'application/json' },
          bodyText: '{not-json',
        },
        expectedReason: 'invalid_response',
      },
      {
        label: '200 schema-invalid body',
        response: createSyntheticJsonResponse(200, {
          kind: 'resource',
          data: { outcome: 'closed' },
        }),
        expectedReason: 'invalid_response',
      },
      {
        label: '200 mismatched resource.id',
        response: createSyntheticJsonResponse(
          200,
          makeGarageResponse({
            outcome: 'known',
            resource: makeDoorResource('door:garage-other'),
            value: { position: 'closed' },
            freshness: {
              status: 'fresh',
              observed_at: '2026-08-06T12:00:00.000Z',
              received_at: '2026-08-06T12:00:01.000Z',
            },
          }),
        ),
        expectedReason: 'invalid_response',
      },
      {
        label: '200 mismatched operation_id',
        response: createSyntheticJsonResponse(
          200,
          makeGarageResponse(
            {
              outcome: 'known',
              resource: makeDoorResource('door:garage-main'),
              value: { position: 'closed' },
              freshness: {
                status: 'fresh',
                observed_at: '2026-08-06T12:00:00.000Z',
                received_at: '2026-08-06T12:00:01.000Z',
              },
            },
            { operationId: 'garage.otherOperation' },
          ),
        ),
        expectedReason: 'invalid_response',
      },
      {
        label: '403 with application/json instead of application/problem+json',
        response: {
          status: 403,
          headers: { 'content-type': 'application/json' },
          bodyText: JSON.stringify(
            createDeniedProblem({
              code: 'authorization.denied',
              decidingControl: 'authorization',
              detail: 'Denied.',
            }),
          ),
        },
        expectedReason: 'invalid_response',
      },
      {
        label: '403 ProblemDetails missing deciding_control',
        response: {
          status: 403,
          headers: { 'content-type': 'application/problem+json' },
          bodyText: JSON.stringify({
            contract_id: 'problem-details',
            contract_version: '2.0.0',
            type: 'urn:secure-home:problem:authorization:denied',
            title: 'Authorization denied',
            status: 403,
            code: 'authorization.denied',
            detail: 'Denied without deciding_control.',
          }),
        },
        expectedReason: 'invalid_response',
      },
      {
        label: '503 ProblemDetails status mismatch',
        response: {
          status: 503,
          headers: { 'content-type': 'application/problem+json' },
          bodyText: JSON.stringify(
            createProblemDetails({
              code: 'resource.not_found',
              detail: 'Not found.',
            }),
          ),
        },
        expectedReason: 'invalid_response',
      },
      {
        label: '302 redirect never followed',
        response: {
          status: 302,
          headers: { location: 'https://evil.example.invalid/steal' },
          bodyText: '',
        },
        expectedReason: 'unexpected_status',
      },
      {
        label: '500 unexpected status',
        response: {
          status: 500,
          headers: { 'content-type': 'application/problem+json' },
          bodyText: JSON.stringify(
            createProblemDetails({
              code: 'internal.unexpected',
              detail: 'Unexpected internal error.',
            }),
          ),
        },
        expectedReason: 'unexpected_status',
      },
    ]

    for (const item of badResponses) {
      const transport = createSyntheticAgentSdkTransport(() => item.response)
      const sdk = createHouseholdAgentSdk({
        baseUrl: TEST_BASE_URL,
        tokenProvider: () => TEST_BEARER_CREDENTIAL,
        transport,
      })

      const result = await sdk.getGarageDoorState({ doorId: 'door:garage-main' })
      expect(result.kind, item.label).toBe('transport_error')
      if (result.kind === 'transport_error') {
        expect(result.reason, item.label).toBe(item.expectedReason)
      }
    }

    // FetchAgentSdkTransport must pass redirect: 'manual' and reject oversized bodies.
    let capturedInit: RequestInit | undefined
    const fetchTransport = createFetchAgentSdkTransport({
      maxResponseBytes: 64,
      fetchImpl: (_input, init) => {
        capturedInit = init
        return Promise.resolve(
          new Response('x'.repeat(128), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        )
      },
    })
    const fetchSdk = createHouseholdAgentSdk({
      baseUrl: TEST_BASE_URL,
      tokenProvider: () => TEST_BEARER_CREDENTIAL,
      transport: fetchTransport,
    })
    const oversized = await fetchSdk.getGarageDoorState({ doorId: 'door:garage-main' })
    expect(capturedInit?.redirect).toBe('manual')
    expect(capturedInit?.method).toBe('GET')
    expect(oversized.kind).toBe('transport_error')
    if (oversized.kind === 'transport_error') {
      expect(oversized.reason).toBe('invalid_response')
    }
  })

  it('aborts streaming ReadableStream bodies early on byte-limit overflow and cancels body on Content-Length overflow (B1)', async () => {
    // 1. Chunked ReadableStream without Content-Length must abort early BEFORE full consumption.
    let streamPulls = 0
    let streamCancelled = false
    const chunkedStream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          streamPulls += 1
          if (streamPulls <= 20) {
            controller.enqueue(new Uint8Array(32).fill(0x78))
          } else {
            controller.close()
          }
        },
        cancel() {
          streamCancelled = true
        },
      },
      { highWaterMark: 0 },
    )

    const streamingTransport = createFetchAgentSdkTransport({
      maxResponseBytes: 64,
      fetchImpl: () =>
        Promise.resolve(
          new Response(chunkedStream, {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        ),
    })
    const streamingSdk = createHouseholdAgentSdk({
      baseUrl: TEST_BASE_URL,
      tokenProvider: () => TEST_BEARER_CREDENTIAL,
      transport: streamingTransport,
    })

    const streamingRes = await streamingSdk.getGarageDoorState({ doorId: 'door:garage-main' })
    expect(streamingRes.kind).toBe('transport_error')
    if (streamingRes.kind === 'transport_error') {
      expect(streamingRes.reason).toBe('invalid_response')
    }
    expect(streamCancelled).toBe(true)
    expect(streamPulls).toBe(3)

    // 2. Declared Content-Length overflow must cancel body immediately without reading chunks.
    let declaredPulls = 0
    let declaredCancelled = false
    const declaredStream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          declaredPulls += 1
          controller.enqueue(new Uint8Array(32).fill(0x78))
        },
        cancel() {
          declaredCancelled = true
        },
      },
      { highWaterMark: 0 },
    )

    const declaredTransport = createFetchAgentSdkTransport({
      maxResponseBytes: 64,
      fetchImpl: () =>
        Promise.resolve(
          new Response(declaredStream, {
            status: 200,
            headers: {
              'content-type': 'application/json',
              'content-length': '10000',
            },
          }),
        ),
    })
    const declaredSdk = createHouseholdAgentSdk({
      baseUrl: TEST_BASE_URL,
      tokenProvider: () => TEST_BEARER_CREDENTIAL,
      transport: declaredTransport,
    })

    const declaredRes = await declaredSdk.getGarageDoorState({ doorId: 'door:garage-main' })
    expect(declaredRes.kind).toBe('transport_error')
    if (declaredRes.kind === 'transport_error') {
      expect(declaredRes.reason).toBe('invalid_response')
    }
    expect(declaredCancelled).toBe(true)
    expect(declaredPulls).toBe(0)
  })

  it('rejects top-level and nested __proto__/constructor/prototype keys in 200 and 403 JSON responses (B2)', async () => {
    const valid200 = makeGarageResponse({
      outcome: 'known',
      resource: makeDoorResource('door:garage-main'),
      value: { position: 'closed' },
      freshness: {
        status: 'fresh',
        observed_at: '2026-08-06T12:00:00.000Z',
        received_at: '2026-08-06T12:00:01.000Z',
      },
    })
    const valid200Json = JSON.stringify(valid200)
    const valid403 = createDeniedProblem({
      code: 'authorization.denied',
      decidingControl: 'authorization',
      detail: 'Authorization policy denied the requested household read.',
    })
    const valid403Json = JSON.stringify(valid403)

    const hostileBodies: ReadonlyArray<{
      readonly label: string
      readonly status: number
      readonly contentType: string
      readonly bodyText: string
    }> = [
      {
        label: '200 top-level __proto__',
        status: 200,
        contentType: 'application/json',
        bodyText: `{"__proto__":{"polluted":true},${valid200Json.slice(1)}`,
      },
      {
        label: '200 nested __proto__ in data',
        status: 200,
        contentType: 'application/json',
        bodyText: valid200Json.replace(
          '"outcome":"known"',
          '"__proto__":{"x":1},"outcome":"known"',
        ),
      },
      {
        label: '200 nested constructor in meta',
        status: 200,
        contentType: 'application/json',
        bodyText: valid200Json.replace('"operation_id":', '"constructor":{"x":1},"operation_id":'),
      },
      {
        label: '403 top-level __proto__',
        status: 403,
        contentType: 'application/problem+json',
        bodyText: `{"__proto__":{"polluted":true},${valid403Json.slice(1)}`,
      },
      {
        label: '403 nested prototype in field_errors',
        status: 403,
        contentType: 'application/problem+json',
        bodyText: `${valid403Json.slice(0, -1)},"field_errors":[{"prototype":{"x":1},"path":"a","code":"b","message":"c"}]}`,
      },
    ]

    for (const hostile of hostileBodies) {
      const transport = createSyntheticAgentSdkTransport(() => ({
        status: hostile.status,
        headers: { 'content-type': hostile.contentType },
        bodyText: hostile.bodyText,
      }))
      const sdk = createHouseholdAgentSdk({
        baseUrl: TEST_BASE_URL,
        tokenProvider: () => TEST_BEARER_CREDENTIAL,
        transport,
      })
      const result = await sdk.getGarageDoorState({ doorId: 'door:garage-main' })
      expect(result.kind, hostile.label).toBe('transport_error')
      if (result.kind === 'transport_error') {
        expect(result.reason, hostile.label).toBe('invalid_response')
      }
    }
  })

  it('redacts JWS tokens and strips trailing baseUrl slashes in strict linear time without ReDoS (B3)', () => {
    const startRedaction = performance.now()
    const adversarialInput = `${'a-'.repeat(50_000)}.b`
    const redacted = redactSensitiveMessage(adversarialInput)
    const elapsedRedactionMs = performance.now() - startRedaction
    expect(elapsedRedactionMs).toBeLessThan(50)
    expect(redacted.length).toBeLessThanOrEqual(256)

    // Verify embedded JWS (signed and unsigned) still get redacted cleanly.
    const unsignedJws = `${Buffer.from('{"alg":"none"}', 'utf8').toString('base64url')}.${Buffer.from('{"sub":"user:1"}', 'utf8').toString('base64url')}.`
    expect(redactSensitiveMessage(`failed with ${TEST_BEARER_CREDENTIAL} ok`)).toBe(
      'failed with [REDACTED_TOKEN] ok',
    )
    expect(redactSensitiveMessage(`unsigned ${unsignedJws} end`)).toBe(
      'unsigned [REDACTED_TOKEN] end',
    )

    // Linear trailing-slash stripping on 50,000 trailing slashes.
    const startUrl = performance.now()
    const normalized = normalizeControlPlaneBaseUrl(`http://127.0.0.1:4100/${'/'.repeat(50_000)}`)
    const elapsedUrlMs = performance.now() - startUrl
    expect(elapsedUrlMs).toBeLessThan(50)
    expect(normalized).toBe('http://127.0.0.1:4100')
  })

  it('uses null-prototype header maps on synthetic responses and enforces GET-only at runtime in FetchAgentSdkTransport (N1, N2)', async () => {
    const jsonRes = createSyntheticJsonResponse(200, { ok: true })
    expect(Object.getPrototypeOf(jsonRes.headers)).toBeNull()

    const probRes = createSyntheticProblemResponse(
      createProblemDetails({
        code: 'resource.not_found',
        detail: 'Not found.',
      }),
    )
    expect(Object.getPrototypeOf(probRes.headers)).toBeNull()

    const fetchSpy = vi.fn(() => Promise.resolve(new Response('', { status: 200 })))
    const transport = createFetchAgentSdkTransport({ fetchImpl: fetchSpy })
    const controller = new AbortController()
    await expect(
      transport.send({
        method: 'POST' as unknown as 'GET',
        url: `${TEST_BASE_URL}/v1/garage/doors/door%3Agarage-main/state`,
        headers: {},
        signal: controller.signal,
      }),
    ).rejects.toThrow(RangeError)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('supports empty tokenProvider return by omitting Authorization header so control plane fails closed with 401', async () => {
    let seenRequest: AgentSdkTransportRequest | undefined
    const transport = createSyntheticAgentSdkTransport(({ request }) => {
      seenRequest = request
      return createSyntheticProblemResponse(
        createProblemDetails({
          code: 'authentication.required',
          decidingControl: 'authentication',
          detail: 'Bearer authorization credential is required.',
        }),
      )
    })

    const sdk = createHouseholdAgentSdk({
      baseUrl: TEST_BASE_URL,
      tokenProvider: () => '',
      transport,
    })

    const result = await sdk.getGarageDoorState({ doorId: 'door:garage-main' })
    expect(seenRequest?.headers['authorization']).toBeUndefined()
    expect(result.kind).toBe('unauthenticated')
    if (result.kind === 'unauthenticated') {
      expect(result.code).toBe('authentication.required')
    }
  })
})

describe('@secure-home/agent-sdk — Architecture & Public Export Surface Boundaries', () => {
  it('declares ONLY approved inward contract dependencies and ZERO substrate/control-plane/framework dependencies', () => {
    const manifest = JSON.parse(readFileSync(join(PACKAGE_DIR, 'package.json'), 'utf8')) as {
      readonly dependencies?: Record<string, string>
      readonly peerDependencies?: Record<string, string>
      readonly optionalDependencies?: Record<string, string>
    }

    const runtimeDeps = Object.keys(manifest.dependencies ?? {}).sort()
    expect(runtimeDeps).toEqual([
      '@secure-home/api-contracts',
      '@secure-home/contracts',
      '@secure-home/errors',
    ])
    expect(Object.keys(manifest.peerDependencies ?? {})).toEqual([])
    expect(Object.keys(manifest.optionalDependencies ?? {})).toEqual([])
  })

  it('production source imports ZERO forbidden packages (HA, OpenFGA, DB, control-plane, NestJS, Fastify, HTTP servers)', () => {
    const prodFiles = readdirSync(HERE)
      .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
      .sort()
    expect(prodFiles.length).toBeGreaterThan(0)

    const forbiddenPatterns: readonly RegExp[] = [
      /@secure-home\/control-plane/,
      /home-assistant/i,
      /openfga/i,
      /@nestjs\//,
      /fastify/i,
      /\bnode:(?:http|https|net|tls|fs|child_process)\b/,
      /\b(?:postgres|pg|sqlite|prisma|drizzle|typeorm|redis)\b/i,
    ]

    for (const file of prodFiles) {
      const source = readFileSync(join(HERE, file), 'utf8')
      const importLines = source
        .split('\n')
        .filter((line) => /^\s*(?:import|export)\s/.test(line) && line.includes('from'))
      for (const line of importLines) {
        for (const pattern of forbiddenPatterns) {
          expect(pattern.test(line), `${file} forbidden import line: ${line}`).toBe(false)
        }
      }
    }
  })

  it('exposes ONLY approved read-only garage and solar symbols (ZERO generic HTTP client or actuation methods)', () => {
    const exportedValueKeys = Object.keys(AgentSdkPublicSurface).sort()
    expect(exportedValueKeys).toEqual([
      'AGENT_SDK_APPROVED_TOOLS',
      'AGENT_SDK_CAPABILITY_CATALOG',
      'AgentSdkConfigurationError',
      'DEFAULT_AGENT_SDK_TIMEOUT_MS',
      'FetchAgentSdkTransport',
      'GARAGE_DOOR_STATE_TOOL_DECLARATION',
      'MAX_AGENT_SDK_RESPONSE_BYTES',
      'MAX_AGENT_SDK_TIMEOUT_MS',
      'SOLAR_GENERATION_STATE_TOOL_DECLARATION',
      'SyntheticAgentSdkTransport',
      'createFetchAgentSdkTransport',
      'createHouseholdAgentSdk',
      'createSyntheticAgentSdkTransport',
      'createSyntheticJsonResponse',
      'createSyntheticProblemResponse',
    ])

    const forbiddenSurfaceNames = [
      'request',
      'get',
      'post',
      'put',
      'patch',
      'delete',
      'fetch',
      'openGarageDoor',
      'closeGarageDoor',
      'toggleGarageDoor',
      'actuate',
      'exportBattery',
      'setReserve',
      'setBatteryMode',
      'getHomeLoad',
      'getCamera',
      'getLockState',
      'getAlarmState',
      'getPresence',
      'getHistory',
    ]

    const sdk = createHouseholdAgentSdk({
      baseUrl: TEST_BASE_URL,
      tokenProvider: () => TEST_BEARER_CREDENTIAL,
    })
    const instanceKeys = Object.keys(sdk).sort()
    expect(instanceKeys).toEqual(['capabilities', 'getGarageDoorState', 'getSolarGeneration'])
    expect(Object.isFrozen(sdk)).toBe(true)

    for (const forbidden of forbiddenSurfaceNames) {
      expect(exportedValueKeys).not.toContain(forbidden)
      expect(instanceKeys).not.toContain(forbidden)
      expect((sdk as unknown as Record<string, unknown>)[forbidden]).toBeUndefined()
    }
  })
})

describe('@secure-home/agent-sdk — Narrow Read-Only getSolarGeneration Operation', () => {
  function makeSolarResource(meterId = 'energy:solar-main') {
    return {
      kind: 'device' as const,
      id: meterId,
      sensitivity: 'non-sensitive' as const,
      home_id: 'home:primary',
      capability_class: 'capability:energy_telemetry',
    }
  }

  function makeSolarResponse(
    outcome: SolarGenerationStateOutcomeT,
    options: {
      readonly requestId?: string
      readonly correlationId?: string
      readonly warnings?: readonly ResponseWarningT[]
      readonly operationId?: string
    } = {},
  ): SolarGenerationStateResourceResponseT {
    return {
      kind: 'resource',
      data: outcome,
      meta: {
        operation_id: options.operationId ?? GetSolarGeneration.operationId,
        request_id: options.requestId ?? 'req-solar-001',
        correlation_id: options.correlationId ?? 'corr-solar-001',
        generated_at: '2026-08-06T12:00:10.000Z',
        schema_version: RESPONSE_ENVELOPE_VERSION,
        warnings: [...(options.warnings ?? [])],
      },
    }
  }

  it('validates meterId locally, enforces GET /v1/energy/solar/{meterId}/state, verifies resource ID match, and maps all typed outcomes', async () => {
    const transport = createSyntheticAgentSdkTransport(({ meterId, correlationId, requestId }) =>
      createSyntheticJsonResponse(
        200,
        makeSolarResponse(
          {
            outcome: 'known',
            resource: makeSolarResource(meterId ?? 'energy:solar-main'),
            value: { generation_w: 4250, generation_kw: 4.25, raw_reading_w: 4250 },
            freshness: {
              status: 'fresh',
              observed_at: '2026-08-06T12:00:00.000Z',
              received_at: '2026-08-06T12:00:01.000Z',
              max_age_seconds: 60,
            },
          },
          {
            ...(correlationId !== undefined ? { correlationId } : {}),
            ...(requestId !== undefined ? { requestId } : {}),
          },
        ),
      ),
    )

    const sdk = createHouseholdAgentSdk({
      baseUrl: TEST_BASE_URL,
      tokenProvider: () => TEST_BEARER_CREDENTIAL,
      transport,
    })

    // Local validation rejects raw substrate IDs before calling transport.
    const rawSubstrateRes = await sdk.getSolarGeneration({
      meterId: 'energy.solar_generation_w',
    } as GetSolarGenerationInput)
    expect(rawSubstrateRes.kind).toBe('invalid_input')
    if (rawSubstrateRes.kind === 'invalid_input') {
      expect(rawSubstrateRes.source).toBe('client')
    }
    expect(transport.getCallCount()).toBe(0)

    // Valid call dispatches canonical GET with zero query parameters.
    const okRes = await sdk.getSolarGeneration({ meterId: 'energy:solar-main' })
    expect(okRes.kind).toBe('ok')
    expect(transport.getCallCount()).toBe(1)
    expect(transport.getRecordedCalls()[0]?.url).toBe(
      `${TEST_BASE_URL}/v1/energy/solar/energy%3Asolar-main/state`,
    )
    expect(transport.getRecordedCalls()[0]?.meterId).toBe('energy:solar-main')
    if (okRes.kind === 'ok' && okRes.outcome.outcome === 'known') {
      expect(okRes.outcome.value).toEqual({
        generation_w: 4250,
        generation_kw: 4.25,
        raw_reading_w: 4250,
      })
      expect(okRes.freshness?.status).toBe('fresh')
    }

    // Resource ID mismatch in 200 payload fails closed as invalid_response.
    const mismatchTransport = createSyntheticAgentSdkTransport(() =>
      createSyntheticJsonResponse(
        200,
        makeSolarResponse({
          outcome: 'known',
          resource: makeSolarResource('energy:solar-other'),
          value: { generation_w: 4250, generation_kw: 4.25, raw_reading_w: 4250 },
          freshness: {
            status: 'fresh',
            observed_at: '2026-08-06T12:00:00.000Z',
            received_at: '2026-08-06T12:00:01.000Z',
          },
        }),
      ),
    )
    const mismatchSdk = createHouseholdAgentSdk({
      baseUrl: TEST_BASE_URL,
      tokenProvider: () => TEST_BEARER_CREDENTIAL,
      transport: mismatchTransport,
    })
    const mismatchRes = await mismatchSdk.getSolarGeneration({ meterId: 'energy:solar-main' })
    expect(mismatchRes.kind).toBe('transport_error')
    if (mismatchRes.kind === 'transport_error') {
      expect(mismatchRes.reason).toBe('invalid_response')
    }

    // 403 ProblemDetails maps to denied without collapsing.
    const deniedTransport = createSyntheticAgentSdkTransport(() =>
      createSyntheticProblemResponse(
        createDeniedProblem({
          code: 'authorization.denied',
          decidingControl: 'authorization',
          detail: 'Authorization policy denied the requested household read.',
        }),
      ),
    )
    const deniedSdk = createHouseholdAgentSdk({
      baseUrl: TEST_BASE_URL,
      tokenProvider: () => TEST_BEARER_CREDENTIAL,
      transport: deniedTransport,
    })
    const deniedRes = await deniedSdk.getSolarGeneration({ meterId: 'energy:solar-main' })
    expect(deniedRes.kind).toBe('denied')
    if (deniedRes.kind === 'denied') {
      expect(deniedRes.status).toBe(403)
      expect(deniedRes.code).toBe('authorization.denied')
    }
  })
})
