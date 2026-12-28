/**
 * Fail-closed client-side validation, baseUrl normalization, correlation and
 * run-attribution validation, and secret redaction for `@secure-home/agent-sdk`.
 */
import {
  GetGarageDoorState,
  GetSolarGeneration,
  validateOperationInput,
} from '@secure-home/api-contracts'
import {
  CorrelationId,
  SemVer,
  type CorrelationIdT,
  type PlatformResourceIdT,
  type ProblemDetailsT,
  type ProblemFieldErrorT,
} from '@secure-home/contracts'
import { createValidationProblem, type ProblemCorrelation } from '@secure-home/errors'
import {
  type AgentSdkCallContext,
  type AgentSdkCorrelation,
  type AgentSdkRunAttribution,
} from './types.js'

/** Configuration error thrown only on invalid SDK construction parameters. */
export class AgentSdkConfigurationError extends Error {
  public constructor(message: string) {
    super(message)
    this.name = 'AgentSdkConfigurationError'
  }
}

export const DEFAULT_AGENT_SDK_TIMEOUT_MS = 10_000
export const MAX_AGENT_SDK_TIMEOUT_MS = 120_000
export const MAX_AGENT_SDK_RESPONSE_BYTES = 1_048_576

const RAW_SUBSTRATE_ENTITY_ID_RE = /^[a-z][a-z0-9_]*\.[a-z0-9_]+$/
const PROFILE_ID_RE = /^[a-z][a-z0-9._:-]{0,127}$/
const FORBIDDEN_PROTOTYPE_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
])

const BEARER_HEADER_RE = /\bbearer\s+[^\s,;]+/gi
const URL_USERINFO_RE = /(https?:\/\/)([^/\s@]+)@/gi
const QUERY_SECRET_RE = /([?&](?:token|access_token|secret|password|key|auth)=)[^&\s]+/gi
const HTTP_SCHEME_PREFIX_RE = /^https?:\/\//i

const MAX_REDACTED_MESSAGE_LENGTH = 256

function isBase64UrlCharCode(code: number): boolean {
  return (
    (code >= 0x41 && code <= 0x5a) || // A-Z
    (code >= 0x61 && code <= 0x7a) || // a-z
    (code >= 0x30 && code <= 0x39) || // 0-9
    code === 0x5f || // _
    code === 0x2d // -
  )
}

/**
 * Linear-time O(N) compact JWS scanner replacing three-segment
 * `<b64url(>=8)>.<b64url(>=8)>.<b64url(>=0)>` tokens with `[REDACTED_TOKEN]`
 * without any regex backtracking hazard.
 */
function redactCompactJwsTokens(value: string): string {
  const len = value.length
  const parts: string[] = []
  let copiedUpTo = 0
  let i = 0

  while (i < len) {
    if (!isBase64UrlCharCode(value.charCodeAt(i))) {
      i += 1
      continue
    }

    const p1Start = i
    let p1End = p1Start
    while (p1End < len && isBase64UrlCharCode(value.charCodeAt(p1End))) {
      p1End += 1
    }

    if (p1End - p1Start >= 8 && p1End < len && value.charCodeAt(p1End) === 0x2e) {
      const p2Start = p1End + 1
      let p2End = p2Start
      while (p2End < len && isBase64UrlCharCode(value.charCodeAt(p2End))) {
        p2End += 1
      }

      if (p2End - p2Start >= 8 && p2End < len && value.charCodeAt(p2End) === 0x2e) {
        const p3Start = p2End + 1
        let p3End = p3Start
        while (p3End < len && isBase64UrlCharCode(value.charCodeAt(p3End))) {
          p3End += 1
        }
        parts.push(value.slice(copiedUpTo, p1Start), '[REDACTED_TOKEN]')
        copiedUpTo = p3End
        i = p3End
        continue
      }
    }

    i = p1End
  }

  if (copiedUpTo === 0) {
    return value
  }
  parts.push(value.slice(copiedUpTo))
  return parts.join('')
}

function hasForbiddenBaseUrlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    // Reject all ASCII control chars, whitespace (including space 0x20), DEL, and non-ASCII.
    if (code <= 0x20 || code > 0x7e) {
      return true
    }
  }
  return false
}

function hasInvalidHeaderTokenChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    // Strictly printable ASCII excluding space (0x20) and comma (0x2c)
    if (code <= 0x20 || code > 0x7e || code === 0x2c) {
      return true
    }
  }
  return false
}

/**
 * Redacts bearer tokens, JWTs, URL credentials, and explicit secret strings
 * from error messages before surfacing them in typed `transport_error` results.
 */
export function redactSensitiveMessage(
  rawMessage: string,
  sensitiveValues: readonly string[] = [],
): string {
  let sanitized = rawMessage
  for (const secret of sensitiveValues) {
    if (secret.length > 0 && sanitized.includes(secret)) {
      sanitized = sanitized.split(secret).join('[REDACTED]')
    }
  }
  sanitized = redactCompactJwsTokens(
    sanitized
      .replace(URL_USERINFO_RE, '$1[REDACTED]@')
      .replace(BEARER_HEADER_RE, 'Bearer [REDACTED]'),
  )
    .replace(QUERY_SECRET_RE, '$1[REDACTED]')
    .replace(/\s+/g, ' ')
    .trim()

  if (sanitized.length === 0) {
    return 'Request failed with an unspecified transport error.'
  }
  if (sanitized.length > MAX_REDACTED_MESSAGE_LENGTH) {
    return `${sanitized.slice(0, MAX_REDACTED_MESSAGE_LENGTH - 3)}...`
  }
  return sanitized
}

/**
 * Validates and normalizes the control-plane base URL.
 *
 * Accepts ONLY explicit `http://` or `https://` URLs with no whitespace or
 * control characters, no embedded userinfo (including empty `@`), no query
 * string, no fragment, and no path traversal segments. Never echoes the raw
 * input string in thrown errors so accidental credentials never leak.
 */
export function normalizeControlPlaneBaseUrl(rawBaseUrl: string): string {
  if (typeof rawBaseUrl !== 'string') {
    throw new AgentSdkConfigurationError('Control-plane baseUrl must be a non-empty string.')
  }
  if (rawBaseUrl.length === 0 || hasForbiddenBaseUrlChar(rawBaseUrl)) {
    throw new AgentSdkConfigurationError(
      'Control-plane baseUrl must be a non-empty printable ASCII URL without whitespace or control characters.',
    )
  }
  if (!HTTP_SCHEME_PREFIX_RE.test(rawBaseUrl)) {
    throw new AgentSdkConfigurationError(
      'Control-plane baseUrl must begin with http:// or https://.',
    )
  }
  if (rawBaseUrl.includes('?')) {
    throw new AgentSdkConfigurationError('Control-plane baseUrl must not include a query string.')
  }
  if (rawBaseUrl.includes('#')) {
    throw new AgentSdkConfigurationError('Control-plane baseUrl must not include a URL fragment.')
  }

  const schemeDelimiterIndex = rawBaseUrl.indexOf('://')
  const authorityStart = schemeDelimiterIndex + 3
  const firstSlash = rawBaseUrl.indexOf('/', authorityStart)
  const rawAuthority =
    firstSlash === -1
      ? rawBaseUrl.slice(authorityStart)
      : rawBaseUrl.slice(authorityStart, firstSlash)
  if (rawAuthority.length === 0) {
    throw new AgentSdkConfigurationError('Control-plane baseUrl must include a hostname.')
  }
  if (rawAuthority.includes('@')) {
    throw new AgentSdkConfigurationError(
      'Control-plane baseUrl must not contain embedded userinfo credentials.',
    )
  }

  let parsed: URL | undefined
  try {
    parsed = new URL(rawBaseUrl)
  } catch {
    parsed = undefined
  }
  if (parsed === undefined) {
    throw new AgentSdkConfigurationError('Control-plane baseUrl is not a valid URL.')
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new AgentSdkConfigurationError(
      'Control-plane baseUrl must use the http: or https: scheme.',
    )
  }
  if (parsed.hostname.length === 0) {
    throw new AgentSdkConfigurationError('Control-plane baseUrl must include a hostname.')
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw new AgentSdkConfigurationError(
      'Control-plane baseUrl must not contain embedded userinfo credentials.',
    )
  }
  if (parsed.search.length > 0) {
    throw new AgentSdkConfigurationError('Control-plane baseUrl must not include a query string.')
  }
  if (parsed.hash.length > 0) {
    throw new AgentSdkConfigurationError('Control-plane baseUrl must not include a URL fragment.')
  }

  const lowerRaw = rawBaseUrl.toLowerCase()
  const rawPath = firstSlash === -1 ? '' : rawBaseUrl.slice(firstSlash)
  if (
    parsed.pathname.includes('..') ||
    rawPath.split('/').some((segment) => segment === '..' || segment === '.') ||
    lowerRaw.includes('%2e') ||
    lowerRaw.includes('%2f') ||
    lowerRaw.includes('%5c') ||
    rawBaseUrl.includes('\\')
  ) {
    throw new AgentSdkConfigurationError(
      'Control-plane baseUrl path must not contain traversal or encoded path separators.',
    )
  }

  let pathEnd = parsed.pathname.length
  while (pathEnd > 0 && parsed.pathname.charCodeAt(pathEnd - 1) === 0x2f) {
    pathEnd -= 1
  }
  const normalizedPath = parsed.pathname.slice(0, pathEnd)
  return `${parsed.origin}${normalizedPath}`
}

/** Validates a positive finite timeout budget in milliseconds. */
export function validateTimeoutMs(value: unknown, fieldName: string): number {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > MAX_AGENT_SDK_TIMEOUT_MS
  ) {
    throw new AgentSdkConfigurationError(
      `${fieldName} must be an integer between 1 and ${String(MAX_AGENT_SDK_TIMEOUT_MS)} milliseconds.`,
    )
  }
  return value
}

/** Validates a single Bearer token value returned by `tokenProvider`. */
export type ValidatedBearerTokenResult =
  | { readonly ok: true; readonly token: string | undefined }
  | { readonly ok: false; readonly message: string }

export function validateBearerToken(rawToken: unknown): ValidatedBearerTokenResult {
  if (typeof rawToken !== 'string') {
    return Object.freeze({
      ok: false,
      message: 'Credential provider returned a non-string token value.',
    })
  }
  if (rawToken.length === 0) {
    return Object.freeze({ ok: true, token: undefined })
  }
  if (hasInvalidHeaderTokenChar(rawToken)) {
    return Object.freeze({
      ok: false,
      message: 'Credential provider returned a bearer token with forbidden characters.',
    })
  }
  return Object.freeze({ ok: true, token: rawToken })
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function findForbiddenPrototypeKeys(value: Record<string, unknown>): readonly string[] {
  const found: string[] = []
  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
      found.push(key)
    }
  }
  return found
}

export type RunAttributionValidationResult =
  | { readonly ok: true; readonly value: AgentSdkRunAttribution }
  | { readonly ok: false; readonly errors: readonly ProblemFieldErrorT[] }

/** Validates governed run attribution metadata strictly. */
export function validateRunAttribution(
  raw: unknown,
  pathPrefix = 'context.runAttribution',
): RunAttributionValidationResult {
  const errors: ProblemFieldErrorT[] = []
  if (!isPlainRecord(raw)) {
    return Object.freeze({
      ok: false,
      errors: Object.freeze([
        {
          path: pathPrefix,
          code: 'invalid_type',
          message: 'runAttribution must be a plain object.',
        },
      ]),
    })
  }

  const forbidden = findForbiddenPrototypeKeys(raw)
  if (forbidden.length > 0) {
    return Object.freeze({
      ok: false,
      errors: Object.freeze([
        {
          path: pathPrefix,
          code: 'forbidden_key',
          message: 'runAttribution must not contain prototype keys.',
        },
      ]),
    })
  }

  const allowedKeys = new Set(['runId', 'profileId', 'profileVersion'])
  for (const key of Object.keys(raw)) {
    if (!allowedKeys.has(key)) {
      errors.push({
        path: `${pathPrefix}.${key}`,
        code: 'unrecognized_key',
        message: 'Unexpected field on runAttribution.',
      })
    }
  }

  const parsedRunId = CorrelationId.safeParse(raw['runId'])
  if (!parsedRunId.success) {
    errors.push({
      path: `${pathPrefix}.runId`,
      code: 'invalid_format',
      message: 'runId must be a valid safe correlation identifier.',
    })
  }

  let profileId: string | undefined
  if (raw['profileId'] !== undefined) {
    if (typeof raw['profileId'] !== 'string' || !PROFILE_ID_RE.test(raw['profileId'])) {
      errors.push({
        path: `${pathPrefix}.profileId`,
        code: 'invalid_format',
        message: 'profileId must be a lowercase safe identifier (<=128 chars).',
      })
    } else {
      profileId = raw['profileId']
    }
  }

  let profileVersion: string | undefined
  if (raw['profileVersion'] !== undefined) {
    const parsedVersion = SemVer.safeParse(raw['profileVersion'])
    if (!parsedVersion.success) {
      errors.push({
        path: `${pathPrefix}.profileVersion`,
        code: 'invalid_format',
        message: 'profileVersion must be a valid semantic version.',
      })
    } else {
      profileVersion = parsedVersion.data
    }
  }

  if (errors.length > 0 || !parsedRunId.success) {
    return Object.freeze({ ok: false, errors: Object.freeze(errors) })
  }

  return Object.freeze({
    ok: true,
    value: Object.freeze({
      runId: parsedRunId.data,
      ...(profileId !== undefined ? { profileId } : {}),
      ...(profileVersion !== undefined ? { profileVersion } : {}),
    }),
  })
}

export interface ResolvedCallContextSuccess {
  readonly ok: true
  readonly correlation: AgentSdkCorrelation
  readonly runAttribution?: AgentSdkRunAttribution
  readonly timeoutMs: number
  readonly signal?: AbortSignal
}

export interface ResolvedCallContextFailure {
  readonly ok: false
  readonly correlation: AgentSdkCorrelation
  readonly runAttribution?: AgentSdkRunAttribution
  readonly problem: ProblemDetailsT
}

export type ResolvedCallContextResult = ResolvedCallContextSuccess | ResolvedCallContextFailure

function safeGenerateId(idGenerator: () => CorrelationIdT): CorrelationIdT {
  const generated = idGenerator()
  const parsed = CorrelationId.safeParse(generated)
  if (!parsed.success) {
    return globalThis.crypto.randomUUID()
  }
  return parsed.data
}

/**
 * Resolves and validates per-call correlation IDs, governed run attribution,
 * timeout, and abort signal before any request leaves the SDK.
 */
export function resolveCallContext(
  rawContext: AgentSdkCallContext | undefined,
  defaults: {
    readonly defaultTimeoutMs: number
    readonly defaultRunAttribution?: AgentSdkRunAttribution
    readonly idGenerator: () => CorrelationIdT
    readonly operationId?: string
    readonly operationPath?: string
  },
): ResolvedCallContextResult {
  const opId = defaults.operationId ?? GetGarageDoorState.operationId
  const opPath = defaults.operationPath ?? GetGarageDoorState.path
  const fallbackRequestId = safeGenerateId(defaults.idGenerator)
  const fallbackCorrelationId = safeGenerateId(defaults.idGenerator)
  const fallbackCorrelation: AgentSdkCorrelation = Object.freeze({
    correlationId: fallbackCorrelationId,
    requestId: fallbackRequestId,
  })

  if (rawContext === undefined) {
    return Object.freeze({
      ok: true,
      correlation: fallbackCorrelation,
      ...(defaults.defaultRunAttribution !== undefined
        ? { runAttribution: defaults.defaultRunAttribution }
        : {}),
      timeoutMs: defaults.defaultTimeoutMs,
    })
  }

  if (!isPlainRecord(rawContext)) {
    return Object.freeze({
      ok: false,
      correlation: fallbackCorrelation,
      ...(defaults.defaultRunAttribution !== undefined
        ? { runAttribution: defaults.defaultRunAttribution }
        : {}),
      problem: createValidationProblem(
        `Request failed client-side context validation for operation "${opId}".`,
        [
          {
            path: 'context',
            code: 'invalid_type',
            message: 'Call context must be a plain object.',
          },
        ],
        {
          requestId: fallbackCorrelation.requestId,
          correlationId: fallbackCorrelation.correlationId,
          instance: opPath,
        },
      ),
    })
  }

  const fieldErrors: ProblemFieldErrorT[] = []

  if (findForbiddenPrototypeKeys(rawContext).length > 0) {
    fieldErrors.push({
      path: 'context',
      code: 'forbidden_key',
      message: 'Call context must not contain prototype keys.',
    })
  }

  const allowedContextKeys = new Set([
    'correlationId',
    'requestId',
    'causationId',
    'runAttribution',
    'signal',
    'timeoutMs',
  ])
  for (const key of Object.keys(rawContext)) {
    if (!allowedContextKeys.has(key)) {
      fieldErrors.push({
        path: `context.${key}`,
        code: 'unrecognized_key',
        message: 'Unexpected field on call context.',
      })
    }
  }

  let requestId: CorrelationIdT = fallbackRequestId
  if (rawContext['requestId'] !== undefined) {
    const parsed = CorrelationId.safeParse(rawContext['requestId'])
    if (!parsed.success) {
      fieldErrors.push({
        path: 'context.requestId',
        code: 'invalid_format',
        message: 'requestId must be a valid safe correlation identifier.',
      })
    } else {
      requestId = parsed.data
    }
  }

  let correlationId: CorrelationIdT = fallbackCorrelationId
  if (rawContext['correlationId'] !== undefined) {
    const parsed = CorrelationId.safeParse(rawContext['correlationId'])
    if (!parsed.success) {
      fieldErrors.push({
        path: 'context.correlationId',
        code: 'invalid_format',
        message: 'correlationId must be a valid safe correlation identifier.',
      })
    } else {
      correlationId = parsed.data
    }
  }

  let causationId: CorrelationIdT | undefined
  if (rawContext['causationId'] !== undefined) {
    const parsed = CorrelationId.safeParse(rawContext['causationId'])
    if (!parsed.success) {
      fieldErrors.push({
        path: 'context.causationId',
        code: 'invalid_format',
        message: 'causationId must be a valid safe correlation identifier.',
      })
    } else {
      causationId = parsed.data
    }
  }

  let runAttribution = defaults.defaultRunAttribution
  if (rawContext['runAttribution'] !== undefined) {
    const validatedAttribution = validateRunAttribution(rawContext['runAttribution'])
    if (!validatedAttribution.ok) {
      fieldErrors.push(...validatedAttribution.errors)
    } else {
      runAttribution = validatedAttribution.value
    }
  }

  let timeoutMs = defaults.defaultTimeoutMs
  if (rawContext['timeoutMs'] !== undefined) {
    const rawTimeout = rawContext['timeoutMs']
    if (
      typeof rawTimeout !== 'number' ||
      !Number.isFinite(rawTimeout) ||
      !Number.isInteger(rawTimeout) ||
      rawTimeout < 1 ||
      rawTimeout > MAX_AGENT_SDK_TIMEOUT_MS
    ) {
      fieldErrors.push({
        path: 'context.timeoutMs',
        code: 'invalid_range',
        message: `timeoutMs must be an integer between 1 and ${String(MAX_AGENT_SDK_TIMEOUT_MS)} milliseconds.`,
      })
    } else {
      timeoutMs = rawTimeout
    }
  }

  let signal: AbortSignal | undefined
  if (rawContext['signal'] !== undefined) {
    const rawSignal = rawContext['signal']
    if (
      typeof rawSignal !== 'object' ||
      rawSignal === null ||
      typeof (rawSignal as AbortSignal).aborted !== 'boolean' ||
      typeof (rawSignal as AbortSignal).addEventListener !== 'function' ||
      typeof (rawSignal as AbortSignal).removeEventListener !== 'function'
    ) {
      fieldErrors.push({
        path: 'context.signal',
        code: 'invalid_type',
        message: 'signal must be a valid AbortSignal instance.',
      })
    } else {
      signal = rawSignal as AbortSignal
    }
  }

  const correlation: AgentSdkCorrelation = Object.freeze({
    correlationId,
    requestId,
    ...(causationId !== undefined ? { causationId } : {}),
  })

  if (fieldErrors.length > 0) {
    return Object.freeze({
      ok: false,
      correlation,
      ...(runAttribution !== undefined ? { runAttribution } : {}),
      problem: createValidationProblem(
        `Request failed client-side context validation for operation "${opId}".`,
        fieldErrors,
        {
          requestId: correlation.requestId,
          correlationId: correlation.correlationId,
          instance: opPath,
        },
      ),
    })
  }

  return Object.freeze({
    ok: true,
    correlation,
    ...(runAttribution !== undefined ? { runAttribution } : {}),
    timeoutMs,
    ...(signal !== undefined ? { signal } : {}),
  })
}

export type GarageDoorStateInputValidationResult =
  | { readonly ok: true; readonly doorId: PlatformResourceIdT }
  | { readonly ok: false; readonly problem: ProblemDetailsT }

/**
 * Strictly validates `GetGarageDoorStateInput` locally via
 * `validateOperationInput(GetGarageDoorState, { params: input })` BEFORE any
 * transport call, additionally rejecting raw Home Assistant entity IDs,
 * prototype keys, and path traversal segments fail-closed.
 */
export function validateGarageDoorStateInput(
  rawInput: unknown,
  correlation: AgentSdkCorrelation,
): GarageDoorStateInputValidationResult {
  const problemCorrelation: ProblemCorrelation = {
    requestId: correlation.requestId,
    correlationId: correlation.correlationId,
    instance: GetGarageDoorState.path,
  }

  if (!isPlainRecord(rawInput)) {
    return Object.freeze({
      ok: false,
      problem: createValidationProblem(
        `Request failed contract validation for operation "${GetGarageDoorState.operationId}".`,
        [
          {
            path: 'params',
            code: 'invalid_type',
            message: 'Input must be a plain object containing only { doorId }.',
          },
        ],
        problemCorrelation,
      ),
    })
  }

  if (findForbiddenPrototypeKeys(rawInput).length > 0) {
    return Object.freeze({
      ok: false,
      problem: createValidationProblem(
        `Request failed contract validation for operation "${GetGarageDoorState.operationId}".`,
        [
          {
            path: 'params',
            code: 'forbidden_key',
            message: 'Input must not contain prototype keys.',
          },
        ],
        problemCorrelation,
      ),
    })
  }

  const rawDoorId = rawInput['doorId']
  const isRawSubstrateId =
    typeof rawDoorId === 'string' && RAW_SUBSTRATE_ENTITY_ID_RE.test(rawDoorId)
  const isForbiddenDoorIdValue =
    typeof rawDoorId === 'string' && FORBIDDEN_PROTOTYPE_KEYS.has(rawDoorId)
  const hasTraversalSegment = typeof rawDoorId === 'string' && rawDoorId.includes('..')

  const validated = validateOperationInput(
    GetGarageDoorState,
    { params: rawInput },
    problemCorrelation,
  )

  if (!validated.ok) {
    const fieldErrors: ProblemFieldErrorT[] = (validated.problem.field_errors ?? []).map((fe) => ({
      path: fe.path,
      code: fe.code,
      message: redactSensitiveMessage(fe.message),
    }))
    if (isRawSubstrateId && !fieldErrors.some((fe) => fe.path === 'params.doorId')) {
      fieldErrors.push({
        path: 'params.doorId',
        code: 'invalid_format',
        message:
          'doorId must be a canonical provider-neutral platform resource identifier, not a raw device-substrate entity identifier.',
      })
    }
    return Object.freeze({
      ok: false,
      problem: createValidationProblem(validated.problem.detail, fieldErrors, problemCorrelation),
    })
  }

  if (isForbiddenDoorIdValue) {
    return Object.freeze({
      ok: false,
      problem: createValidationProblem(
        `Request failed contract validation for operation "${GetGarageDoorState.operationId}".`,
        [
          {
            path: 'params.doorId',
            code: 'forbidden_key',
            message: 'doorId must not be a reserved JavaScript prototype key.',
          },
        ],
        problemCorrelation,
      ),
    })
  }

  if (isRawSubstrateId) {
    return Object.freeze({
      ok: false,
      problem: createValidationProblem(
        `Request failed contract validation for operation "${GetGarageDoorState.operationId}".`,
        [
          {
            path: 'params.doorId',
            code: 'invalid_format',
            message:
              'doorId must be a canonical provider-neutral platform resource identifier, not a raw device-substrate entity identifier.',
          },
        ],
        problemCorrelation,
      ),
    })
  }

  if (hasTraversalSegment) {
    return Object.freeze({
      ok: false,
      problem: createValidationProblem(
        `Request failed contract validation for operation "${GetGarageDoorState.operationId}".`,
        [
          {
            path: 'params.doorId',
            code: 'invalid_format',
            message: 'doorId must not contain path traversal segments.',
          },
        ],
        problemCorrelation,
      ),
    })
  }

  return Object.freeze({
    ok: true,
    doorId: validated.value.params.doorId,
  })
}

/**
 * Constructs the canonical single-resource URL for `GetGarageDoorState` with
 * zero query parameters and strict path-segment encoding.
 */
export function buildGarageDoorStateUrl(
  normalizedBaseUrl: string,
  doorId: PlatformResourceIdT,
): string {
  return `${normalizedBaseUrl}/v1/garage/doors/${encodeURIComponent(doorId)}/state`
}

export type SolarGenerationInputValidationResult =
  | { readonly ok: true; readonly meterId: PlatformResourceIdT }
  | { readonly ok: false; readonly problem: ProblemDetailsT }

/**
 * Strictly validates `GetSolarGenerationInput` locally via
 * `validateOperationInput(GetSolarGeneration, { params: input })` BEFORE any
 * transport call, rejecting raw substrate entity IDs, prototype keys, and path
 * traversal segments fail-closed.
 */
export function validateSolarGenerationInput(
  rawInput: unknown,
  correlation: AgentSdkCorrelation,
): SolarGenerationInputValidationResult {
  const problemCorrelation: ProblemCorrelation = {
    requestId: correlation.requestId,
    correlationId: correlation.correlationId,
    instance: GetSolarGeneration.path,
  }

  if (!isPlainRecord(rawInput)) {
    return Object.freeze({
      ok: false,
      problem: createValidationProblem(
        `Request failed contract validation for operation "${GetSolarGeneration.operationId}".`,
        [
          {
            path: 'params',
            code: 'invalid_type',
            message: 'Input must be a plain object containing only { meterId }.',
          },
        ],
        problemCorrelation,
      ),
    })
  }

  if (findForbiddenPrototypeKeys(rawInput).length > 0) {
    return Object.freeze({
      ok: false,
      problem: createValidationProblem(
        `Request failed contract validation for operation "${GetSolarGeneration.operationId}".`,
        [
          {
            path: 'params',
            code: 'forbidden_key',
            message: 'Input must not contain prototype keys.',
          },
        ],
        problemCorrelation,
      ),
    })
  }

  const rawMeterId = rawInput['meterId']
  const isRawSubstrateId =
    typeof rawMeterId === 'string' && RAW_SUBSTRATE_ENTITY_ID_RE.test(rawMeterId)
  const isForbiddenMeterIdValue =
    typeof rawMeterId === 'string' && FORBIDDEN_PROTOTYPE_KEYS.has(rawMeterId)
  const hasTraversalSegment = typeof rawMeterId === 'string' && rawMeterId.includes('..')

  const validated = validateOperationInput(
    GetSolarGeneration,
    { params: rawInput },
    problemCorrelation,
  )

  if (!validated.ok) {
    const fieldErrors: ProblemFieldErrorT[] = (validated.problem.field_errors ?? []).map((fe) => ({
      path: fe.path,
      code: fe.code,
      message: redactSensitiveMessage(fe.message),
    }))
    if (isRawSubstrateId && !fieldErrors.some((fe) => fe.path === 'params.meterId')) {
      fieldErrors.push({
        path: 'params.meterId',
        code: 'invalid_format',
        message:
          'meterId must be a canonical provider-neutral platform resource identifier, not a raw device-substrate entity identifier.',
      })
    }
    return Object.freeze({
      ok: false,
      problem: createValidationProblem(validated.problem.detail, fieldErrors, problemCorrelation),
    })
  }

  if (isForbiddenMeterIdValue) {
    return Object.freeze({
      ok: false,
      problem: createValidationProblem(
        `Request failed contract validation for operation "${GetSolarGeneration.operationId}".`,
        [
          {
            path: 'params.meterId',
            code: 'forbidden_key',
            message: 'meterId must not be a reserved JavaScript prototype key.',
          },
        ],
        problemCorrelation,
      ),
    })
  }

  if (isRawSubstrateId) {
    return Object.freeze({
      ok: false,
      problem: createValidationProblem(
        `Request failed contract validation for operation "${GetSolarGeneration.operationId}".`,
        [
          {
            path: 'params.meterId',
            code: 'invalid_format',
            message:
              'meterId must be a canonical provider-neutral platform resource identifier, not a raw device-substrate entity identifier.',
          },
        ],
        problemCorrelation,
      ),
    })
  }

  if (hasTraversalSegment) {
    return Object.freeze({
      ok: false,
      problem: createValidationProblem(
        `Request failed contract validation for operation "${GetSolarGeneration.operationId}".`,
        [
          {
            path: 'params.meterId',
            code: 'invalid_format',
            message: 'meterId must not contain path traversal segments.',
          },
        ],
        problemCorrelation,
      ),
    })
  }

  return Object.freeze({
    ok: true,
    meterId: validated.value.params.meterId,
  })
}

/**
 * Constructs the canonical single-resource URL for `GetSolarGeneration` with
 * zero query parameters and strict path-segment encoding.
 */
export function buildSolarGenerationUrl(
  normalizedBaseUrl: string,
  meterId: PlatformResourceIdT,
): string {
  return `${normalizedBaseUrl}/v1/energy/solar/${encodeURIComponent(meterId)}/state`
}

/** Extracts the lowercased media type token (without `; charset=...` parameters). */
export function extractMediaType(contentTypeHeader: string | undefined): string | undefined {
  if (contentTypeHeader === undefined) {
    return undefined
  }
  const semi = contentTypeHeader.indexOf(';')
  const media = (semi === -1 ? contentTypeHeader : contentTypeHeader.slice(0, semi))
    .trim()
    .toLowerCase()
  return media.length > 0 ? media : undefined
}
