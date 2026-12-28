/**
 * Public type surface for `@secure-home/agent-sdk` (Issue #36).
 *
 * Defines the narrow, read-only garage-door state query input, correlation and
 * governed run-attribution context, transport abstraction, and the strict
 * non-collapsed discriminated outcome union (`GetGarageDoorStateResult`).
 */
import {
  type GarageDoorStateParams,
  type GetGarageDoorState,
  type GetSolarGeneration,
  type SolarMeterParams,
} from '@secure-home/api-contracts'
import {
  type CorrelationIdT,
  type GarageDoorStateOutcomeT,
  type GarageDoorStateResourceResponse,
  type GarageDoorStateResourceResponseT,
  type PlatformResourceIdT,
  type ProblemDetailsT,
  type ResponseWarningT,
  type SolarGenerationStateOutcomeT,
  type SolarGenerationStateResourceResponse,
  type SolarGenerationStateResourceResponseT,
  type StateFreshnessT,
} from '@secure-home/contracts'

/**
 * Opaque credential supplier invoked per request to obtain a short-lived
 * Bearer token. Never serialized, logged, or placed in URLs or query strings.
 */
export type AgentSdkTokenProvider = () => Promise<string> | string

/**
 * Safe request/correlation identifiers carried across the control-plane HTTP
 * boundary (`x-correlation-id`, `x-request-id`, optional `x-causation-id`).
 */
export interface AgentSdkCorrelation {
  readonly correlationId: CorrelationIdT
  readonly requestId: CorrelationIdT
  readonly causationId?: CorrelationIdT
}

/**
 * Client-side governed execution attribution carried into structured SDK
 * results for agent runtime audit correlation.
 *
 * Intentionally NEVER transmitted as untrusted identity/run HTTP headers
 * (`x-run-id`, `x-agent-profile-id`, `x-secure-home-*`, etc. are rejected
 * fail-closed by the control-plane B3 spoofing guard). Cryptographic caller
 * identity and run claims originate solely from the verified Bearer token.
 */
export interface AgentSdkRunAttribution {
  readonly runId: CorrelationIdT
  readonly profileId?: string
  readonly profileVersion?: string
}

/** Per-call context for correlation, run attribution, timeout, and cancellation. */
export interface AgentSdkCallContext {
  readonly correlationId?: CorrelationIdT
  readonly requestId?: CorrelationIdT
  readonly causationId?: CorrelationIdT
  readonly runAttribution?: AgentSdkRunAttribution
  readonly signal?: AbortSignal
  readonly timeoutMs?: number
}

/** Narrow input contract for `getGarageDoorState`. */
export interface GetGarageDoorStateInput {
  readonly doorId: PlatformResourceIdT
}

/** Narrow input contract for `getSolarGeneration`. */
export interface GetSolarGenerationInput {
  readonly meterId: PlatformResourceIdT
}

/** Read-only transport request passed to an `AgentSdkTransport`. */
export interface AgentSdkTransportRequest {
  readonly method: 'GET'
  readonly url: string
  readonly headers: Readonly<Record<string, string>>
  readonly signal: AbortSignal
}

/** Raw HTTP response returned by an `AgentSdkTransport`. */
export interface AgentSdkTransportResponse {
  readonly status: number
  readonly headers: Readonly<Record<string, string>>
  readonly bodyText: string
}

/** Narrow read-only transport seam (real `fetch` or deterministic offline synthetic). */
export interface AgentSdkTransport {
  send(request: AgentSdkTransportRequest): Promise<AgentSdkTransportResponse>
}

interface AgentSdkResultBase {
  readonly correlation: AgentSdkCorrelation
  readonly runAttribution?: AgentSdkRunAttribution
}

export interface GetGarageDoorStateOkResult extends AgentSdkResultBase {
  readonly kind: 'ok'
  readonly status: 200
  readonly response: GarageDoorStateResourceResponseT
  readonly outcome: GarageDoorStateOutcomeT
  readonly freshness?: StateFreshnessT
  readonly warnings: readonly ResponseWarningT[]
}

export interface GetSolarGenerationOkResult extends AgentSdkResultBase {
  readonly kind: 'ok'
  readonly status: 200
  readonly response: SolarGenerationStateResourceResponseT
  readonly outcome: SolarGenerationStateOutcomeT
  readonly freshness?: StateFreshnessT
  readonly warnings: readonly ResponseWarningT[]
}

export type AgentSdkUnauthenticatedCode =
  'authentication.required' | 'authentication.invalid' | 'authentication.expired'

export interface GetGarageDoorStateUnauthenticatedResult extends AgentSdkResultBase {
  readonly kind: 'unauthenticated'
  readonly status: 401
  readonly problem: ProblemDetailsT
  readonly code: AgentSdkUnauthenticatedCode
}

export type AgentSdkDeniedCode =
  'authorization.denied' | 'authorization.delegation_denied' | 'authorization.binding_failure'

export interface GetGarageDoorStateDeniedResult extends AgentSdkResultBase {
  readonly kind: 'denied'
  readonly status: 403
  readonly problem: ProblemDetailsT
  readonly code: AgentSdkDeniedCode
}

export interface GetGarageDoorStateAmbiguousTopologyResult extends AgentSdkResultBase {
  readonly kind: 'ambiguous_topology'
  readonly status: 409
  readonly problem: ProblemDetailsT
  readonly code: 'state.ambiguous'
}

export interface GetGarageDoorStateNotFoundResult extends AgentSdkResultBase {
  readonly kind: 'not_found'
  readonly status: 404
  readonly problem: ProblemDetailsT
  readonly code: 'resource.not_found'
}

export interface GetGarageDoorStateInvalidInputResult extends AgentSdkResultBase {
  readonly kind: 'invalid_input'
  readonly status: 400
  readonly problem: ProblemDetailsT
  readonly code: 'validation.invalid_input'
  readonly source: 'client' | 'server'
}

export type AgentSdkDegradedUnavailableCode =
  | 'degraded.dependency_unavailable'
  | 'degraded.bounded_fail_closed'
  | 'degraded.unclassified_fail_closed'
  | 'state.unavailable'

export interface GetGarageDoorStateDegradedUnavailableResult extends AgentSdkResultBase {
  readonly kind: 'degraded_unavailable'
  readonly status: 503
  readonly problem: ProblemDetailsT
  readonly code: AgentSdkDegradedUnavailableCode
  readonly unavailableDependency: string
}

export type AgentSdkTransportErrorReason =
  'network_error' | 'timeout' | 'invalid_response' | 'unexpected_status'

export interface GetGarageDoorStateTransportErrorResult extends AgentSdkResultBase {
  readonly kind: 'transport_error'
  readonly reason: AgentSdkTransportErrorReason
  readonly message: string
  readonly status?: number
}

/**
 * Exhaustive, non-collapsed discriminated union returned by
 * `HouseholdAgentSdk.getGarageDoorState`.
 *
 * Every governance boundary outcome (fresh/stale `known`, `unknown`,
 * `unavailable`, `ambiguous`, `401` unauthenticated, `403` denied / delegation
 * denied / binding failure, `404` not found, `409` ambiguous topology, `400`
 * client/server invalid input, `503` degraded dependency unavailable, and
 * fail-closed transport/protocol errors) remains strictly distinct.
 */
export type GetGarageDoorStateResult =
  | GetGarageDoorStateOkResult
  | GetGarageDoorStateUnauthenticatedResult
  | GetGarageDoorStateDeniedResult
  | GetGarageDoorStateAmbiguousTopologyResult
  | GetGarageDoorStateNotFoundResult
  | GetGarageDoorStateInvalidInputResult
  | GetGarageDoorStateDegradedUnavailableResult
  | GetGarageDoorStateTransportErrorResult

/**
 * Exhaustive, non-collapsed discriminated union returned by
 * `HouseholdAgentSdk.getSolarGeneration`.
 */
export type GetSolarGenerationResult =
  | GetSolarGenerationOkResult
  | GetGarageDoorStateUnauthenticatedResult
  | GetGarageDoorStateDeniedResult
  | GetGarageDoorStateAmbiguousTopologyResult
  | GetGarageDoorStateNotFoundResult
  | GetGarageDoorStateInvalidInputResult
  | GetGarageDoorStateDegradedUnavailableResult
  | GetGarageDoorStateTransportErrorResult

/**
 * Execution-profile-ready capability declaration for the approved read-only
 * garage-door state operation derived strictly from `GetGarageDoorState`.
 */
export interface GarageDoorStateToolDeclaration {
  readonly operationId: (typeof GetGarageDoorState)['operationId']
  readonly method: (typeof GetGarageDoorState)['method']
  readonly path: (typeof GetGarageDoorState)['path']
  readonly summary: string
  readonly description: string
  readonly capability: (typeof GetGarageDoorState)['capability']
  readonly sensitivity: (typeof GetGarageDoorState)['sensitivity']
  readonly sideEffect: (typeof GetGarageDoorState)['sideEffect']
  readonly confirmation: (typeof GetGarageDoorState)['confirmation']
  readonly idempotency: (typeof GetGarageDoorState)['idempotency']
  readonly degradedMode: (typeof GetGarageDoorState)['degradedMode']
  readonly mcp: (typeof GetGarageDoorState)['mcp']
  readonly errorResponses: (typeof GetGarageDoorState)['errorResponses']
  readonly inputSchema: typeof GarageDoorStateParams
  readonly outputSchema: typeof GarageDoorStateResourceResponse
}

/**
 * Execution-profile-ready capability declaration for the approved read-only
 * solar generation operation derived strictly from `GetSolarGeneration`.
 */
export interface SolarGenerationStateToolDeclaration {
  readonly operationId: (typeof GetSolarGeneration)['operationId']
  readonly method: (typeof GetSolarGeneration)['method']
  readonly path: (typeof GetSolarGeneration)['path']
  readonly summary: string
  readonly description: string
  readonly capability: (typeof GetSolarGeneration)['capability']
  readonly sensitivity: (typeof GetSolarGeneration)['sensitivity']
  readonly sideEffect: (typeof GetSolarGeneration)['sideEffect']
  readonly confirmation: (typeof GetSolarGeneration)['confirmation']
  readonly idempotency: (typeof GetSolarGeneration)['idempotency']
  readonly degradedMode: (typeof GetSolarGeneration)['degradedMode']
  readonly mcp: (typeof GetSolarGeneration)['mcp']
  readonly errorResponses: (typeof GetSolarGeneration)['errorResponses']
  readonly inputSchema: typeof SolarMeterParams
  readonly outputSchema: typeof SolarGenerationStateResourceResponse
}

export type AgentSdkApprovedToolDeclaration =
  GarageDoorStateToolDeclaration | SolarGenerationStateToolDeclaration

/** Frozen capability catalog exported for execution profiles and policy checks. */
export interface AgentSdkCapabilityCatalog {
  readonly sdkName: '@secure-home/agent-sdk'
  readonly capabilities: readonly [
    (typeof GetGarageDoorState)['capability'],
    (typeof GetSolarGeneration)['capability'],
  ]
  readonly operations: readonly [
    (typeof GetGarageDoorState)['operationId'],
    (typeof GetSolarGeneration)['operationId'],
  ]
  readonly allowlistedToolNames: readonly [
    (typeof GetGarageDoorState)['operationId'],
    (typeof GetSolarGeneration)['operationId'],
  ]
  readonly tools: readonly [GarageDoorStateToolDeclaration, SolarGenerationStateToolDeclaration]
}

/** Options accepted by `createHouseholdAgentSdk`. */
export interface HouseholdAgentSdkOptions {
  readonly baseUrl: string
  readonly tokenProvider: AgentSdkTokenProvider
  readonly transport?: AgentSdkTransport
  readonly defaultTimeoutMs?: number
  readonly defaultRunAttribution?: AgentSdkRunAttribution
  readonly idGenerator?: () => CorrelationIdT
}

/**
 * Narrow, capability-scoped household agent SDK interface.
 *
 * Intentionally exposes ZERO generic HTTP methods (`request`, `get`, `post`,
 * `fetch`), ZERO actuation methods, and ZERO direct substrate access.
 */
export interface HouseholdAgentSdk {
  readonly capabilities: AgentSdkCapabilityCatalog
  getGarageDoorState(
    input: GetGarageDoorStateInput,
    context?: AgentSdkCallContext,
  ): Promise<GetGarageDoorStateResult>
  getSolarGeneration(
    input: GetSolarGenerationInput,
    context?: AgentSdkCallContext,
  ): Promise<GetSolarGenerationResult>
}
