/**
 * Narrow, capability-scoped household agent SDK client (`createHouseholdAgentSdk`)
 * exposing ONLY the governed read-only `getGarageDoorState` operation (Issue #36).
 *
 * Security invariants:
 * - Exposes ZERO generic HTTP methods (`request`, `get`, `post`, `fetch`) and
 *   ZERO actuation or non-garage-read capabilities.
 * - Validates input strictly via `validateOperationInput(GetGarageDoorState, ...)`
 *   plus raw Home Assistant entity ID and prototype-key rejection BEFORE
 *   touching the transport.
 * - Never sends spoofed identity headers (`x-run-id`, `x-agent-profile-id`,
 *   `x-principal-*`, `x-actor-*`, `x-secure-home-*`, etc.); sends ONLY
 *   `authorization`, `accept`, `x-correlation-id`, `x-request-id`, and
 *   optional `x-causation-id`.
 * - Validates every `200` body against `validateOperationResponse(GetGarageDoorState, ...)`
 *   and every error body against `ProblemDetails` (`application/problem+json`),
 *   failing closed on any contract, media-type, or resource-ID mismatch.
 * - Never leaks credential material in returned objects, errors, or serialization.
 */
import {
  GetGarageDoorState,
  GetSolarGeneration,
  validateOperationResponse,
} from '@secure-home/api-contracts'
import {
  CorrelationId,
  ProblemDetails,
  type CorrelationIdT,
  type PlatformResourceIdT,
  type ProblemDetailsT,
} from '@secure-home/contracts'
import { AGENT_SDK_CAPABILITY_CATALOG } from './capabilities.js'
import { AgentSdkResponseSizeLimitError, createFetchAgentSdkTransport } from './transport.js'
import {
  type AgentSdkCallContext,
  type AgentSdkCorrelation,
  type AgentSdkDegradedUnavailableCode,
  type AgentSdkDeniedCode,
  type AgentSdkRunAttribution,
  type AgentSdkTokenProvider,
  type AgentSdkTransport,
  type AgentSdkTransportResponse,
  type AgentSdkUnauthenticatedCode,
  type GetGarageDoorStateInput,
  type GetGarageDoorStateResult,
  type GetSolarGenerationInput,
  type GetSolarGenerationResult,
  type HouseholdAgentSdk,
  type HouseholdAgentSdkOptions,
} from './types.js'
import {
  AgentSdkConfigurationError,
  buildGarageDoorStateUrl,
  buildSolarGenerationUrl,
  DEFAULT_AGENT_SDK_TIMEOUT_MS,
  extractMediaType,
  normalizeControlPlaneBaseUrl,
  redactSensitiveMessage,
  resolveCallContext,
  validateBearerToken,
  validateGarageDoorStateInput,
  validateRunAttribution,
  validateSolarGenerationInput,
  validateTimeoutMs,
} from './validation.js'

const UNAUTHENTICATED_CODES: ReadonlySet<string> = new Set<AgentSdkUnauthenticatedCode>([
  'authentication.required',
  'authentication.invalid',
  'authentication.expired',
])

const DENIED_CODES: ReadonlySet<string> = new Set<AgentSdkDeniedCode>([
  'authorization.denied',
  'authorization.delegation_denied',
  'authorization.binding_failure',
])

const DEGRADED_UNAVAILABLE_CODES: ReadonlySet<string> = new Set<AgentSdkDegradedUnavailableCode>([
  'degraded.dependency_unavailable',
  'degraded.bounded_fail_closed',
  'degraded.unclassified_fail_closed',
  'state.unavailable',
])

const PROBLEM_HANDLED_STATUSES: ReadonlySet<number> = new Set([400, 401, 403, 404, 409, 503])

const FORBIDDEN_JSON_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])

function containsForbiddenJsonKey(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      if (containsForbiddenJsonKey(item)) {
        return true
      }
    }
    return false
  }
  const record = value as Record<string, unknown>
  for (const key of Object.getOwnPropertyNames(record)) {
    if (FORBIDDEN_JSON_KEYS.has(key)) {
      return true
    }
    if (containsForbiddenJsonKey(record[key])) {
      return true
    }
  }
  return false
}

function parseJsonSafely(
  bodyText: string,
): { readonly ok: true; readonly value: unknown } | { readonly ok: false } {
  if (bodyText.trim().length === 0) {
    return Object.freeze({ ok: false })
  }
  let forbiddenKeyDetected = false
  let parsed: unknown
  try {
    parsed = JSON.parse(bodyText, (key, value: unknown) => {
      if (FORBIDDEN_JSON_KEYS.has(key)) {
        forbiddenKeyDetected = true
      }
      return value
    }) as unknown
  } catch {
    return Object.freeze({ ok: false })
  }
  if (forbiddenKeyDetected || containsForbiddenJsonKey(parsed)) {
    return Object.freeze({ ok: false })
  }
  return Object.freeze({ ok: true, value: parsed })
}

function resolveEffectiveCorrelation(
  sent: AgentSdkCorrelation,
  overrides: {
    readonly correlationId?: string
    readonly requestId?: string
    readonly causationId?: string
  },
): AgentSdkCorrelation {
  const correlationParsed =
    overrides.correlationId !== undefined
      ? CorrelationId.safeParse(overrides.correlationId)
      : undefined
  const requestParsed =
    overrides.requestId !== undefined ? CorrelationId.safeParse(overrides.requestId) : undefined
  const causationParsed =
    overrides.causationId !== undefined ? CorrelationId.safeParse(overrides.causationId) : undefined

  const correlationId = correlationParsed?.success ? correlationParsed.data : sent.correlationId
  const requestId = requestParsed?.success ? requestParsed.data : sent.requestId
  const causationId = causationParsed?.success ? causationParsed.data : sent.causationId

  return Object.freeze({
    correlationId,
    requestId,
    ...(causationId !== undefined ? { causationId } : {}),
  })
}

function buildResultMeta(
  correlation: AgentSdkCorrelation,
  runAttribution: AgentSdkRunAttribution | undefined,
): {
  readonly correlation: AgentSdkCorrelation
  readonly runAttribution?: AgentSdkRunAttribution
} {
  return {
    correlation,
    ...(runAttribution !== undefined ? { runAttribution } : {}),
  }
}

function mapProblemResponse(
  status: number,
  problem: ProblemDetailsT,
  sentCorrelation: AgentSdkCorrelation,
  runAttribution: AgentSdkRunAttribution | undefined,
): GetGarageDoorStateResult {
  const correlation = resolveEffectiveCorrelation(sentCorrelation, {
    ...(problem.correlation_id !== undefined ? { correlationId: problem.correlation_id } : {}),
    ...(problem.request_id !== undefined ? { requestId: problem.request_id } : {}),
  })
  const meta = buildResultMeta(correlation, runAttribution)

  if (status === 400 && problem.code === 'validation.invalid_input') {
    return Object.freeze({
      kind: 'invalid_input' as const,
      status: 400 as const,
      problem,
      code: 'validation.invalid_input' as const,
      source: 'server' as const,
      ...meta,
    })
  }

  if (status === 401 && UNAUTHENTICATED_CODES.has(problem.code)) {
    return Object.freeze({
      kind: 'unauthenticated' as const,
      status: 401 as const,
      problem,
      code: problem.code as AgentSdkUnauthenticatedCode,
      ...meta,
    })
  }

  if (status === 403 && DENIED_CODES.has(problem.code)) {
    return Object.freeze({
      kind: 'denied' as const,
      status: 403 as const,
      problem,
      code: problem.code as AgentSdkDeniedCode,
      ...meta,
    })
  }

  if (status === 404 && problem.code === 'resource.not_found') {
    return Object.freeze({
      kind: 'not_found' as const,
      status: 404 as const,
      problem,
      code: 'resource.not_found' as const,
      ...meta,
    })
  }

  if (status === 409 && problem.code === 'state.ambiguous') {
    return Object.freeze({
      kind: 'ambiguous_topology' as const,
      status: 409 as const,
      problem,
      code: 'state.ambiguous' as const,
      ...meta,
    })
  }

  if (
    status === 503 &&
    DEGRADED_UNAVAILABLE_CODES.has(problem.code) &&
    problem.unavailable_dependency !== undefined
  ) {
    return Object.freeze({
      kind: 'degraded_unavailable' as const,
      status: 503 as const,
      problem,
      code: problem.code as AgentSdkDegradedUnavailableCode,
      unavailableDependency: problem.unavailable_dependency,
      ...meta,
    })
  }

  return Object.freeze({
    kind: 'transport_error' as const,
    reason: 'unexpected_status' as const,
    status,
    message: `Unexpected problem code "${problem.code}" for HTTP status ${String(status)}.`,
    ...meta,
  })
}

function readResponseHeader(
  headers: Readonly<Record<string, string>>,
  lowerName: string,
): string | undefined {
  for (const [name, value] of Object.entries(headers)) {
    if (name.trim().toLowerCase() === lowerName) {
      return value
    }
  }
  return undefined
}

function mapTransportResponse(
  response: AgentSdkTransportResponse,
  requestedDoorId: PlatformResourceIdT,
  sentCorrelation: AgentSdkCorrelation,
  runAttribution: AgentSdkRunAttribution | undefined,
): GetGarageDoorStateResult {
  const responseCorrelationId = readResponseHeader(response.headers, 'x-correlation-id')
  const responseRequestId = readResponseHeader(response.headers, 'x-request-id')
  const headerCorrelation = resolveEffectiveCorrelation(sentCorrelation, {
    ...(responseCorrelationId !== undefined ? { correlationId: responseCorrelationId } : {}),
    ...(responseRequestId !== undefined ? { requestId: responseRequestId } : {}),
  })
  const mediaType = extractMediaType(readResponseHeader(response.headers, 'content-type'))

  if (response.status === 200) {
    if (mediaType !== 'application/json') {
      return Object.freeze({
        kind: 'transport_error' as const,
        reason: 'invalid_response' as const,
        status: 200,
        message: 'Expected application/json content type for 200 garage door state response.',
        ...buildResultMeta(headerCorrelation, runAttribution),
      })
    }

    const parsedJson = parseJsonSafely(response.bodyText)
    if (!parsedJson.ok) {
      return Object.freeze({
        kind: 'transport_error' as const,
        reason: 'invalid_response' as const,
        status: 200,
        message: 'Control plane returned malformed JSON for 200 garage door state response.',
        ...buildResultMeta(headerCorrelation, runAttribution),
      })
    }

    const validated = validateOperationResponse(GetGarageDoorState, parsedJson.value, {
      requestId: headerCorrelation.requestId,
      correlationId: headerCorrelation.correlationId,
      instance: GetGarageDoorState.path,
    })
    if (!validated.ok) {
      return Object.freeze({
        kind: 'transport_error' as const,
        reason: 'invalid_response' as const,
        status: 200,
        message: 'Control plane 200 response failed GetGarageDoorState contract validation.',
        ...buildResultMeta(headerCorrelation, runAttribution),
      })
    }

    const payload = validated.value
    if (payload.meta.operation_id !== GetGarageDoorState.operationId) {
      return Object.freeze({
        kind: 'transport_error' as const,
        reason: 'invalid_response' as const,
        status: 200,
        message: 'Control plane 200 response operation_id did not match garage.getDoorState.',
        ...buildResultMeta(headerCorrelation, runAttribution),
      })
    }

    if (payload.data.resource.id !== requestedDoorId) {
      return Object.freeze({
        kind: 'transport_error' as const,
        reason: 'invalid_response' as const,
        status: 200,
        message: 'Control plane 200 response resource identifier did not match the requested door.',
        ...buildResultMeta(headerCorrelation, runAttribution),
      })
    }

    const responseCorrelation = resolveEffectiveCorrelation(headerCorrelation, {
      correlationId: payload.meta.correlation_id,
      requestId: payload.meta.request_id,
      ...(payload.meta.causation_id !== undefined
        ? { causationId: payload.meta.causation_id }
        : {}),
    })

    const outcome = payload.data
    return Object.freeze({
      kind: 'ok' as const,
      status: 200 as const,
      response: payload,
      outcome,
      ...(outcome.outcome === 'known' ? { freshness: outcome.freshness } : {}),
      warnings: Object.freeze([...payload.meta.warnings]),
      ...buildResultMeta(responseCorrelation, runAttribution),
    })
  }

  if (PROBLEM_HANDLED_STATUSES.has(response.status)) {
    if (mediaType !== 'application/problem+json') {
      return Object.freeze({
        kind: 'transport_error' as const,
        reason: 'invalid_response' as const,
        status: response.status,
        message: `Expected application/problem+json content type for HTTP ${String(response.status)} error response.`,
        ...buildResultMeta(headerCorrelation, runAttribution),
      })
    }

    const parsedJson = parseJsonSafely(response.bodyText)
    if (!parsedJson.ok) {
      return Object.freeze({
        kind: 'transport_error' as const,
        reason: 'invalid_response' as const,
        status: response.status,
        message: `Control plane returned malformed JSON for HTTP ${String(response.status)} error response.`,
        ...buildResultMeta(headerCorrelation, runAttribution),
      })
    }

    const parsedProblem = ProblemDetails.safeParse(parsedJson.value)
    if (!parsedProblem.success || parsedProblem.data.status !== response.status) {
      return Object.freeze({
        kind: 'transport_error' as const,
        reason: 'invalid_response' as const,
        status: response.status,
        message: `Control plane HTTP ${String(response.status)} body failed RFC 9457 ProblemDetails contract validation.`,
        ...buildResultMeta(headerCorrelation, runAttribution),
      })
    }

    return mapProblemResponse(
      response.status,
      parsedProblem.data,
      headerCorrelation,
      runAttribution,
    )
  }

  return Object.freeze({
    kind: 'transport_error' as const,
    reason: 'unexpected_status' as const,
    status: response.status,
    message: `Control plane returned unexpected HTTP status ${String(response.status)}.`,
    ...buildResultMeta(headerCorrelation, runAttribution),
  })
}

function mapSolarTransportResponse(
  response: AgentSdkTransportResponse,
  requestedMeterId: PlatformResourceIdT,
  sentCorrelation: AgentSdkCorrelation,
  runAttribution: AgentSdkRunAttribution | undefined,
): GetSolarGenerationResult {
  const responseCorrelationId = readResponseHeader(response.headers, 'x-correlation-id')
  const responseRequestId = readResponseHeader(response.headers, 'x-request-id')
  const headerCorrelation = resolveEffectiveCorrelation(sentCorrelation, {
    ...(responseCorrelationId !== undefined ? { correlationId: responseCorrelationId } : {}),
    ...(responseRequestId !== undefined ? { requestId: responseRequestId } : {}),
  })
  const mediaType = extractMediaType(readResponseHeader(response.headers, 'content-type'))

  if (response.status === 200) {
    if (mediaType !== 'application/json') {
      return Object.freeze({
        kind: 'transport_error' as const,
        reason: 'invalid_response' as const,
        status: 200,
        message: 'Expected application/json content type for 200 solar generation response.',
        ...buildResultMeta(headerCorrelation, runAttribution),
      })
    }

    const parsedJson = parseJsonSafely(response.bodyText)
    if (!parsedJson.ok) {
      return Object.freeze({
        kind: 'transport_error' as const,
        reason: 'invalid_response' as const,
        status: 200,
        message: 'Control plane returned malformed JSON for 200 solar generation response.',
        ...buildResultMeta(headerCorrelation, runAttribution),
      })
    }

    const validated = validateOperationResponse(GetSolarGeneration, parsedJson.value, {
      requestId: headerCorrelation.requestId,
      correlationId: headerCorrelation.correlationId,
      instance: GetSolarGeneration.path,
    })
    if (!validated.ok) {
      return Object.freeze({
        kind: 'transport_error' as const,
        reason: 'invalid_response' as const,
        status: 200,
        message: 'Control plane 200 response failed GetSolarGeneration contract validation.',
        ...buildResultMeta(headerCorrelation, runAttribution),
      })
    }

    const payload = validated.value
    if (payload.meta.operation_id !== GetSolarGeneration.operationId) {
      return Object.freeze({
        kind: 'transport_error' as const,
        reason: 'invalid_response' as const,
        status: 200,
        message: 'Control plane 200 response operation_id did not match energy.getSolarGeneration.',
        ...buildResultMeta(headerCorrelation, runAttribution),
      })
    }

    if (payload.data.resource.id !== requestedMeterId) {
      return Object.freeze({
        kind: 'transport_error' as const,
        reason: 'invalid_response' as const,
        status: 200,
        message:
          'Control plane 200 response resource identifier did not match the requested solar meter.',
        ...buildResultMeta(headerCorrelation, runAttribution),
      })
    }

    const responseCorrelation = resolveEffectiveCorrelation(headerCorrelation, {
      correlationId: payload.meta.correlation_id,
      requestId: payload.meta.request_id,
      ...(payload.meta.causation_id !== undefined
        ? { causationId: payload.meta.causation_id }
        : {}),
    })

    const outcome = payload.data
    return Object.freeze({
      kind: 'ok' as const,
      status: 200 as const,
      response: payload,
      outcome,
      ...(outcome.outcome === 'known' ? { freshness: outcome.freshness } : {}),
      warnings: Object.freeze([...payload.meta.warnings]),
      ...buildResultMeta(responseCorrelation, runAttribution),
    })
  }

  if (PROBLEM_HANDLED_STATUSES.has(response.status)) {
    if (mediaType !== 'application/problem+json') {
      return Object.freeze({
        kind: 'transport_error' as const,
        reason: 'invalid_response' as const,
        status: response.status,
        message: `Expected application/problem+json content type for HTTP ${String(response.status)} error response.`,
        ...buildResultMeta(headerCorrelation, runAttribution),
      })
    }

    const parsedJson = parseJsonSafely(response.bodyText)
    if (!parsedJson.ok) {
      return Object.freeze({
        kind: 'transport_error' as const,
        reason: 'invalid_response' as const,
        status: response.status,
        message: `Control plane returned malformed JSON for HTTP ${String(response.status)} error response.`,
        ...buildResultMeta(headerCorrelation, runAttribution),
      })
    }

    const parsedProblem = ProblemDetails.safeParse(parsedJson.value)
    if (!parsedProblem.success || parsedProblem.data.status !== response.status) {
      return Object.freeze({
        kind: 'transport_error' as const,
        reason: 'invalid_response' as const,
        status: response.status,
        message: `Control plane HTTP ${String(response.status)} body failed RFC 9457 ProblemDetails contract validation.`,
        ...buildResultMeta(headerCorrelation, runAttribution),
      })
    }

    return mapProblemResponse(
      response.status,
      parsedProblem.data,
      headerCorrelation,
      runAttribution,
    ) as GetSolarGenerationResult
  }

  return Object.freeze({
    kind: 'transport_error' as const,
    reason: 'unexpected_status' as const,
    status: response.status,
    message: `Control plane returned unexpected HTTP status ${String(response.status)}.`,
    ...buildResultMeta(headerCorrelation, runAttribution),
  })
}

/**
 * Creates a narrow, capability-scoped household agent SDK exposing ONLY
 * `getGarageDoorState`, `getSolarGeneration`, and their frozen capability catalog.
 */
export function createHouseholdAgentSdk(options: HouseholdAgentSdkOptions): HouseholdAgentSdk {
  if (typeof options !== 'object' || options === null) {
    throw new AgentSdkConfigurationError('HouseholdAgentSdk options must be an object.')
  }

  const normalizedBaseUrl = normalizeControlPlaneBaseUrl(options.baseUrl)

  if (typeof options.tokenProvider !== 'function') {
    throw new AgentSdkConfigurationError('HouseholdAgentSdk requires a tokenProvider function.')
  }
  const tokenProvider: AgentSdkTokenProvider = options.tokenProvider

  const defaultTimeoutMs =
    options.defaultTimeoutMs !== undefined
      ? validateTimeoutMs(options.defaultTimeoutMs, 'defaultTimeoutMs')
      : DEFAULT_AGENT_SDK_TIMEOUT_MS

  let defaultRunAttribution: AgentSdkRunAttribution | undefined
  if (options.defaultRunAttribution !== undefined) {
    const validated = validateRunAttribution(
      options.defaultRunAttribution,
      'options.defaultRunAttribution',
    )
    if (!validated.ok) {
      throw new AgentSdkConfigurationError(
        `Invalid defaultRunAttribution: ${validated.errors.map((e) => e.message).join('; ')}`,
      )
    }
    defaultRunAttribution = validated.value
  }

  if (options.transport !== undefined && typeof options.transport.send !== 'function') {
    throw new AgentSdkConfigurationError('transport must implement send(request).')
  }
  const transport: AgentSdkTransport = options.transport ?? createFetchAgentSdkTransport()

  if (options.idGenerator !== undefined && typeof options.idGenerator !== 'function') {
    throw new AgentSdkConfigurationError('idGenerator must be a function.')
  }
  const idGenerator: () => CorrelationIdT =
    options.idGenerator ?? ((): CorrelationIdT => globalThis.crypto.randomUUID())

  const getGarageDoorState = async (
    input: GetGarageDoorStateInput,
    context?: AgentSdkCallContext,
  ): Promise<GetGarageDoorStateResult> => {
    const resolvedContext = resolveCallContext(context, {
      defaultTimeoutMs,
      ...(defaultRunAttribution !== undefined ? { defaultRunAttribution } : {}),
      idGenerator,
    })

    if (!resolvedContext.ok) {
      return Object.freeze({
        kind: 'invalid_input' as const,
        status: 400 as const,
        problem: resolvedContext.problem,
        code: 'validation.invalid_input' as const,
        source: 'client' as const,
        ...buildResultMeta(resolvedContext.correlation, resolvedContext.runAttribution),
      })
    }

    const { correlation, runAttribution, timeoutMs, signal: callerSignal } = resolvedContext

    // Step 1 — Validate doorId locally against GetGarageDoorState BEFORE
    // reading credentials or invoking the transport.
    const validatedInput = validateGarageDoorStateInput(input, correlation)
    if (!validatedInput.ok) {
      return Object.freeze({
        kind: 'invalid_input' as const,
        status: 400 as const,
        problem: validatedInput.problem,
        code: 'validation.invalid_input' as const,
        source: 'client' as const,
        ...buildResultMeta(correlation, runAttribution),
      })
    }

    const doorId = validatedInput.doorId
    const meta = buildResultMeta(correlation, runAttribution)

    // Step 2 — Obtain opaque Bearer token without ever logging or leaking it.
    let rawToken: unknown
    try {
      rawToken = await tokenProvider()
    } catch {
      return Object.freeze({
        kind: 'transport_error' as const,
        reason: 'network_error' as const,
        message: 'Credential provider failed to supply an authorization token.',
        ...meta,
      })
    }

    const tokenValidation = validateBearerToken(rawToken)
    if (!tokenValidation.ok) {
      return Object.freeze({
        kind: 'transport_error' as const,
        reason: 'network_error' as const,
        message: tokenValidation.message,
        ...meta,
      })
    }
    const bearerToken = tokenValidation.token

    // Step 3 — Build strict allowlisted headers (ZERO spoofed identity headers)
    // and canonical URL (ZERO query parameters).
    const headers = Object.create(null) as Record<string, string>
    headers['accept'] = 'application/json, application/problem+json'
    headers['x-correlation-id'] = correlation.correlationId
    headers['x-request-id'] = correlation.requestId
    if (correlation.causationId !== undefined) {
      headers['x-causation-id'] = correlation.causationId
    }
    if (bearerToken !== undefined) {
      headers['authorization'] = `Bearer ${bearerToken}`
    }

    const url = buildGarageDoorStateUrl(normalizedBaseUrl, doorId)

    // Step 4 — Execute read-only GET with bounded AbortController timeout and
    // clean listener/timer teardown.
    const controller = new AbortController()
    let timedOut = false
    let callerAborted = false

    const onCallerAbort = (): void => {
      callerAborted = true
      controller.abort()
    }

    if (callerSignal !== undefined) {
      if (callerSignal.aborted) {
        return Object.freeze({
          kind: 'transport_error' as const,
          reason: 'network_error' as const,
          message: 'Request was aborted before dispatch.',
          ...meta,
        })
      }
      callerSignal.addEventListener('abort', onCallerAbort, { once: true })
    }

    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, timeoutMs)

    let response: AgentSdkTransportResponse
    try {
      response = await transport.send(
        Object.freeze({
          method: 'GET' as const,
          url,
          headers: Object.freeze(headers),
          signal: controller.signal,
        }),
      )
    } catch (error: unknown) {
      if (timedOut) {
        return Object.freeze({
          kind: 'transport_error' as const,
          reason: 'timeout' as const,
          message: `Request timed out after ${String(timeoutMs)}ms.`,
          ...meta,
        })
      }
      if (callerAborted) {
        return Object.freeze({
          kind: 'transport_error' as const,
          reason: 'network_error' as const,
          message: 'Request was aborted by caller signal.',
          ...meta,
        })
      }
      if (error instanceof AgentSdkResponseSizeLimitError) {
        return Object.freeze({
          kind: 'transport_error' as const,
          reason: 'invalid_response' as const,
          message: error.message,
          ...meta,
        })
      }
      const rawMessage = error instanceof Error ? error.message : String(error)
      const sensitive = bearerToken !== undefined ? [bearerToken] : []
      return Object.freeze({
        kind: 'transport_error' as const,
        reason: 'network_error' as const,
        message: redactSensitiveMessage(rawMessage, sensitive),
        ...meta,
      })
    } finally {
      clearTimeout(timer)
      if (callerSignal !== undefined) {
        callerSignal.removeEventListener('abort', onCallerAbort)
      }
    }

    return mapTransportResponse(response, doorId, correlation, runAttribution)
  }

  const getSolarGeneration = async (
    input: GetSolarGenerationInput,
    context?: AgentSdkCallContext,
  ): Promise<GetSolarGenerationResult> => {
    const resolvedContext = resolveCallContext(context, {
      defaultTimeoutMs,
      ...(defaultRunAttribution !== undefined ? { defaultRunAttribution } : {}),
      idGenerator,
      operationId: GetSolarGeneration.operationId,
      operationPath: GetSolarGeneration.path,
    })

    if (!resolvedContext.ok) {
      return Object.freeze({
        kind: 'invalid_input' as const,
        status: 400 as const,
        problem: resolvedContext.problem,
        code: 'validation.invalid_input' as const,
        source: 'client' as const,
        ...buildResultMeta(resolvedContext.correlation, resolvedContext.runAttribution),
      })
    }

    const { correlation, runAttribution, timeoutMs, signal: callerSignal } = resolvedContext

    const validatedInput = validateSolarGenerationInput(input, correlation)
    if (!validatedInput.ok) {
      return Object.freeze({
        kind: 'invalid_input' as const,
        status: 400 as const,
        problem: validatedInput.problem,
        code: 'validation.invalid_input' as const,
        source: 'client' as const,
        ...buildResultMeta(correlation, runAttribution),
      })
    }

    const meterId = validatedInput.meterId
    const meta = buildResultMeta(correlation, runAttribution)

    let rawToken: unknown
    try {
      rawToken = await tokenProvider()
    } catch {
      return Object.freeze({
        kind: 'transport_error' as const,
        reason: 'network_error' as const,
        message: 'Credential provider failed to supply an authorization token.',
        ...meta,
      })
    }

    const tokenValidation = validateBearerToken(rawToken)
    if (!tokenValidation.ok) {
      return Object.freeze({
        kind: 'transport_error' as const,
        reason: 'network_error' as const,
        message: tokenValidation.message,
        ...meta,
      })
    }
    const bearerToken = tokenValidation.token

    const headers = Object.create(null) as Record<string, string>
    headers['accept'] = 'application/json, application/problem+json'
    headers['x-correlation-id'] = correlation.correlationId
    headers['x-request-id'] = correlation.requestId
    if (correlation.causationId !== undefined) {
      headers['x-causation-id'] = correlation.causationId
    }
    if (bearerToken !== undefined) {
      headers['authorization'] = `Bearer ${bearerToken}`
    }

    const url = buildSolarGenerationUrl(normalizedBaseUrl, meterId)

    const controller = new AbortController()
    let timedOut = false
    let callerAborted = false

    const onCallerAbort = (): void => {
      callerAborted = true
      controller.abort()
    }

    if (callerSignal !== undefined) {
      if (callerSignal.aborted) {
        return Object.freeze({
          kind: 'transport_error' as const,
          reason: 'network_error' as const,
          message: 'Request was aborted before dispatch.',
          ...meta,
        })
      }
      callerSignal.addEventListener('abort', onCallerAbort, { once: true })
    }

    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, timeoutMs)

    let response: AgentSdkTransportResponse
    try {
      response = await transport.send(
        Object.freeze({
          method: 'GET' as const,
          url,
          headers: Object.freeze(headers),
          signal: controller.signal,
        }),
      )
    } catch (error: unknown) {
      if (timedOut) {
        return Object.freeze({
          kind: 'transport_error' as const,
          reason: 'timeout' as const,
          message: `Request timed out after ${String(timeoutMs)}ms.`,
          ...meta,
        })
      }
      if (callerAborted) {
        return Object.freeze({
          kind: 'transport_error' as const,
          reason: 'network_error' as const,
          message: 'Request was aborted by caller signal.',
          ...meta,
        })
      }
      if (error instanceof AgentSdkResponseSizeLimitError) {
        return Object.freeze({
          kind: 'transport_error' as const,
          reason: 'invalid_response' as const,
          message: error.message,
          ...meta,
        })
      }
      const rawMessage = error instanceof Error ? error.message : String(error)
      const sensitive = bearerToken !== undefined ? [bearerToken] : []
      return Object.freeze({
        kind: 'transport_error' as const,
        reason: 'network_error' as const,
        message: redactSensitiveMessage(rawMessage, sensitive),
        ...meta,
      })
    } finally {
      clearTimeout(timer)
      if (callerSignal !== undefined) {
        callerSignal.removeEventListener('abort', onCallerAbort)
      }
    }

    return mapSolarTransportResponse(response, meterId, correlation, runAttribution)
  }

  return Object.freeze({
    capabilities: AGENT_SDK_CAPABILITY_CATALOG,
    getGarageDoorState,
    getSolarGeneration,
  })
}
