/**
 * Execution-profile-ready capability declarations derived strictly from the
 * single-source read-only operation contracts `GetGarageDoorState` and
 * `GetSolarGeneration` (`@secure-home/api-contracts`).
 *
 * Zero actuation tools, zero battery controls, zero household load/circuit/
 * utility tools, zero camera/lock/alarm/presence/history tools, and
 * `mcp.eligible: false` preserved directly from the canonical contracts.
 */
import {
  GarageDoorStateParams,
  GetGarageDoorState,
  GetSolarGeneration,
  SolarMeterParams,
} from '@secure-home/api-contracts'
import {
  GarageDoorStateResourceResponse,
  SolarGenerationStateResourceResponse,
} from '@secure-home/contracts'
import {
  type AgentSdkCapabilityCatalog,
  type GarageDoorStateToolDeclaration,
  type SolarGenerationStateToolDeclaration,
} from './types.js'

export const GARAGE_DOOR_STATE_TOOL_DECLARATION: GarageDoorStateToolDeclaration = Object.freeze({
  operationId: GetGarageDoorState.operationId,
  method: GetGarageDoorState.method,
  path: GetGarageDoorState.path,
  summary: GetGarageDoorState.summary,
  description: GetGarageDoorState.description,
  capability: GetGarageDoorState.capability,
  sensitivity: GetGarageDoorState.sensitivity,
  sideEffect: GetGarageDoorState.sideEffect,
  confirmation: GetGarageDoorState.confirmation,
  idempotency: GetGarageDoorState.idempotency,
  degradedMode: GetGarageDoorState.degradedMode,
  mcp: GetGarageDoorState.mcp,
  errorResponses: GetGarageDoorState.errorResponses,
  inputSchema: GarageDoorStateParams,
  outputSchema: GarageDoorStateResourceResponse,
})

export const SOLAR_GENERATION_STATE_TOOL_DECLARATION: SolarGenerationStateToolDeclaration =
  Object.freeze({
    operationId: GetSolarGeneration.operationId,
    method: GetSolarGeneration.method,
    path: GetSolarGeneration.path,
    summary: GetSolarGeneration.summary,
    description: GetSolarGeneration.description,
    capability: GetSolarGeneration.capability,
    sensitivity: GetSolarGeneration.sensitivity,
    sideEffect: GetSolarGeneration.sideEffect,
    confirmation: GetSolarGeneration.confirmation,
    idempotency: GetSolarGeneration.idempotency,
    degradedMode: GetSolarGeneration.degradedMode,
    mcp: GetSolarGeneration.mcp,
    errorResponses: GetSolarGeneration.errorResponses,
    inputSchema: SolarMeterParams,
    outputSchema: SolarGenerationStateResourceResponse,
  })

export const AGENT_SDK_APPROVED_TOOLS: readonly [
  GarageDoorStateToolDeclaration,
  SolarGenerationStateToolDeclaration,
] = Object.freeze([
  GARAGE_DOOR_STATE_TOOL_DECLARATION,
  SOLAR_GENERATION_STATE_TOOL_DECLARATION,
] as const)

export const AGENT_SDK_CAPABILITY_CATALOG: AgentSdkCapabilityCatalog = Object.freeze({
  sdkName: '@secure-home/agent-sdk' as const,
  capabilities: Object.freeze([
    GetGarageDoorState.capability,
    GetSolarGeneration.capability,
  ] as const),
  operations: Object.freeze([
    GetGarageDoorState.operationId,
    GetSolarGeneration.operationId,
  ] as const),
  allowlistedToolNames: Object.freeze([
    GetGarageDoorState.operationId,
    GetSolarGeneration.operationId,
  ] as const),
  tools: AGENT_SDK_APPROVED_TOOLS,
})
