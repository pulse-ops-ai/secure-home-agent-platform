/**
 * Read-only household energy operation contract: `GetSolarGeneration`
 * (Assignment 11 Track 3 — Offline Solar Generation Vertical Slice).
 *
 * Strictly read-only PV generation telemetry ONLY — zero battery controls,
 * zero household load (`home_w`), zero circuit history, zero personal utility
 * data, and MCP exposure explicitly disabled (`eligible: false`).
 *
 * Sensitivity rationale (`non-sensitive`):
 * Instantaneous rooftop photovoltaic generation reflects sunlight and weather
 * rather than human occupancy, whereas household load (`home_w`), per-circuit
 * consumption, and personal utility history reveal occupancy patterns and
 * remain strictly excluded (and classified at least `household-sensitive`).
 */
import { z } from 'zod'
import { PlatformResourceId, SolarGenerationStateResourceResponse } from '@secure-home/contracts'
import { defineOperation } from '../operation.js'

export const SolarMeterParams = z
  .strictObject({
    meterId: PlatformResourceId.meta({
      description: 'Stable, provider-neutral platform identifier for the solar generation meter.',
      examples: ['energy:solar-main'],
    }),
  })
  .meta({
    id: 'SolarMeterParams',
    title: 'Solar generation meter path parameters',
    description: 'Path parameters identifying a single solar generation meter resource.',
    examples: [{ meterId: 'energy:solar-main' }],
  })

export type SolarMeterParamsT = z.infer<typeof SolarMeterParams>

/**
 * Single-meter deterministic solar generation read operation. Accepts ONLY the
 * path parameter `{ meterId }` — any query parameter or request body is
 * rejected fail-closed as `unexpected_query` / `unexpected_body`.
 */
export const GetSolarGeneration = defineOperation({
  operationId: 'energy.getSolarGeneration',
  method: 'GET',
  path: '/v1/energy/solar/{meterId}/state',
  summary: 'Read the current deterministic solar photovoltaic generation of one solar meter.',
  description:
    'Returns the canonical read-only solar photovoltaic generation outcome for a single solar meter, keeping known (fresh/stale), unknown, unavailable, and ambiguous strictly distinct. Excludes household load, battery controls, and circuit-level telemetry.',
  params: SolarMeterParams,
  response: SolarGenerationStateResourceResponse,
  responseStatus: 200,
  errorResponses: [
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
  ],
  capability: 'household.energy.solar.read',
  sensitivity: 'non-sensitive',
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
    byRequester: {
      predeclared_local_automation: 'CONTINUE',
      interactive_human: 'FAIL_CLOSED',
      agent: 'FAIL_CLOSED',
    },
    note: 'Non-sensitive solar PV generation read (reflects sunlight/weather; household load and per-circuit data remain excluded as household-sensitive): interactive human and agent requests still require live authorization during outages; once authorized locally, stale freshness, unknown telemetry, or provider unavailability is surfaced explicitly without fabricating 0 W.',
  },
  mcp: {
    eligible: false,
    reason:
      'MCP tool exposure remains intentionally disabled pending dedicated MCP allowlist governance and runtime authorization enforcement.',
  },
})
