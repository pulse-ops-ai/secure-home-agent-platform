/**
 * Execution-profile-ready capability declarations derived strictly from the
 * single-source operation contract `GetGarageDoorState`
 * (`@secure-home/api-contracts`).
 *
 * Zero actuation tools, zero camera/lock/alarm/presence/history tools, and
 * `mcp.eligible: false` preserved directly from the canonical contract.
 */
import { GarageDoorStateParams, GetGarageDoorState } from '@secure-home/api-contracts'
import { GarageDoorStateResourceResponse } from '@secure-home/contracts'
import { type AgentSdkCapabilityCatalog, type GarageDoorStateToolDeclaration } from './types.js'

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

export const AGENT_SDK_APPROVED_TOOLS: readonly [GarageDoorStateToolDeclaration] = Object.freeze([
  GARAGE_DOOR_STATE_TOOL_DECLARATION,
] as const)

export const AGENT_SDK_CAPABILITY_CATALOG: AgentSdkCapabilityCatalog = Object.freeze({
  sdkName: '@secure-home/agent-sdk' as const,
  capabilities: Object.freeze([GetGarageDoorState.capability] as const),
  operations: Object.freeze([GetGarageDoorState.operationId] as const),
  allowlistedToolNames: Object.freeze([GetGarageDoorState.operationId] as const),
  tools: AGENT_SDK_APPROVED_TOOLS,
})
