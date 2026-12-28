/**
 * First read-only household operation contract: `GetGarageDoorState`
 * (Issue #28, ready for downstream #35 control-plane consumption).
 *
 * Read-only only — zero actuation, zero Home Assistant integration, and
 * MCP exposure explicitly disabled (`eligible: false`).
 */
import { z } from 'zod'
import { GarageDoorStateResourceResponse, PlatformResourceId } from '@secure-home/contracts'
import { defineProjectionConfig } from '@secure-home/query-model'
import { defineOperationCatalog } from '../catalog.js'
import { defineOperation } from '../operation.js'
import { GetSolarGeneration } from './energy-solar.js'

export const GarageDoorStateParams = z
  .strictObject({
    doorId: PlatformResourceId.meta({
      description: 'Stable, provider-neutral platform identifier for the garage door.',
      examples: ['door:garage-main'],
    }),
  })
  .meta({
    id: 'GarageDoorStateParams',
    title: 'Garage door state path parameters',
    description: 'Path parameters identifying a single garage door resource.',
    examples: [{ doorId: 'door:garage-main' }],
  })

export type GarageDoorStateParamsT = z.infer<typeof GarageDoorStateParams>

/**
 * Reusable collection-query projection configuration for future multi-door
 * list endpoints (e.g. `GET /v1/garage/doors`).
 *
 * Intentionally NOT attached to the single-door `GetGarageDoorState`
 * operation so single-resource reads accept only `{ doorId }` and reject
 * unimplemented collection query parameters fail-closed.
 */
export const GarageDoorProjectionConfig = defineProjectionConfig({
  resource: 'garage-door',
  fields: {
    id: {
      selectable: true,
      always: true,
      sortable: true,
      uniqueTieBreaker: true,
      filter: { operators: ['eq', 'in'], valueType: 'string' },
      description: 'Stable platform identifier for the garage door.',
    },
    area_id: {
      selectable: true,
      sortable: true,
      filter: { operators: ['eq', 'in'], valueType: 'string' },
      description: 'Platform area identifier enclosing this garage door.',
    },
    outcome: {
      selectable: true,
      filter: { operators: ['eq', 'in'], valueType: 'string' },
      sensitivity: 'household-sensitive',
      description: 'Canonical household state outcome (known | unknown | unavailable | ambiguous).',
    },
    position: {
      selectable: true,
      filter: { operators: ['eq', 'in'], valueType: 'string' },
      sensitivity: 'household-sensitive',
      description: 'Observed physical garage-door position when outcome is known.',
    },
    freshness_status: {
      selectable: true,
      filter: { operators: ['eq'], valueType: 'string' },
      description: 'Orthogonal freshness classification (fresh | stale).',
    },
    observed_at: {
      selectable: true,
      sortable: true,
      filter: { operators: ['lt', 'lte', 'gt', 'gte', 'between'], valueType: 'iso_datetime' },
      description: 'UTC timestamp of the latest physical observation.',
    },
  },
  includes: {
    area: {
      maxDepth: 1,
      cost: 1,
      description: 'Enclosing household area summary.',
    },
  },
  defaultFields: ['id', 'area_id', 'outcome', 'position', 'freshness_status', 'observed_at'],
  defaultSort: [
    { field: 'observed_at', direction: 'desc' },
    { field: 'id', direction: 'asc' },
  ],
  maxPageSize: 50,
  defaultPageSize: 20,
  maxIncludeCost: 4,
})

/**
 * Single-door deterministic state read operation. Accepts ONLY the path
 * parameter `{ doorId }` — collection query projection is intentionally not
 * attached so any query parameter is rejected fail-closed as `unexpected_query`.
 */
export const GetGarageDoorState = defineOperation({
  operationId: 'garage.getDoorState',
  method: 'GET',
  path: '/v1/garage/doors/{doorId}/state',
  summary: 'Read the current deterministic state of one garage door.',
  description:
    'Returns the canonical read-only state outcome for a single garage door, keeping known (fresh/stale), unknown, unavailable, and ambiguous strictly distinct.',
  params: GarageDoorStateParams,
  response: GarageDoorStateResourceResponse,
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
    byRequester: {
      predeclared_local_automation: 'CONTINUE',
      interactive_human: 'FAIL_CLOSED',
      agent: 'FAIL_CLOSED',
    },
    note: 'Household-sensitive read: interactive human and agent requests require live authorization during outages; once authorized locally, stale freshness or unavailable state is surfaced explicitly.',
  },
  mcp: {
    eligible: false,
    reason:
      'MCP tool exposure is intentionally disabled in the contract-only slice (#28) and awaits dedicated MCP allowlist governance and runtime authorization enforcement.',
  },
})

export const HOUSEHOLD_READ_OPERATIONS = Object.freeze([
  GetGarageDoorState,
  GetSolarGeneration,
] as const)

export const HOUSEHOLD_OPERATION_CATALOG = defineOperationCatalog(HOUSEHOLD_READ_OPERATIONS)
