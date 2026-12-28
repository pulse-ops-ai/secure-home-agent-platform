/**
 * Framework-neutral operation contract builder and single-source Zod runtime
 * validator (Issue #28, ADR-0009, ADR-0012 §7/§8/§10).
 *
 * Zero NestJS, Fastify, or Ajv dependencies.
 */
import { z } from 'zod'
import {
  ActionCapability,
  DegradedModeClass,
  ResourceSensitivity,
  type ActionCapabilityT,
  type DegradedModeClassT,
  type DegradedRequesterClassT,
  type ProblemCodeT,
  type ProblemDetailsT,
  type ProblemFieldErrorT,
  type ResourceSensitivityT,
} from '@secure-home/contracts'
import { createValidationProblem, type ProblemCorrelation } from '@secure-home/errors'
import { HouseholdEventType, type HouseholdEventTypeT } from '@secure-home/events'
import {
  createQueryInputSchema,
  validateQueryAst,
  type AnyProjectionConfig,
  type ValidatedQueryAst,
} from '@secure-home/query-model'

export const HTTP_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] as const
export type HttpMethod = (typeof HTTP_METHODS)[number]

export const SIDE_EFFECT_CLASSES = ['read-only', 'proposed-action', 'actuation'] as const
export type SideEffectClass = (typeof SIDE_EFFECT_CLASSES)[number]

export const CONFIRMATION_POSTURES = ['none', 'user-confirm', 'actor-required'] as const
export type ConfirmationPosture = (typeof CONFIRMATION_POSTURES)[number]

export const IDEMPOTENCY_CLASSES = ['inherent', 'key-required', 'not-idempotent'] as const
export type IdempotencyClass = (typeof IDEMPOTENCY_CLASSES)[number]

export interface OperationAuditSpec {
  readonly onSuccess: HouseholdEventTypeT
  readonly onDenied: HouseholdEventTypeT
  readonly onDegradedRefusal?: HouseholdEventTypeT
}

export interface OperationDegradedModeSpec {
  readonly class: DegradedModeClassT
  readonly byRequester?: Readonly<Partial<Record<DegradedRequesterClassT, DegradedModeClassT>>>
  readonly note: string
}

export type OperationMcpSpec =
  | {
      readonly eligible: true
      readonly useWhen: string
      readonly doNotUseWhen: string
    }
  | {
      readonly eligible: false
      readonly reason: string
    }

export type AnyZodObject = z.ZodObject<z.ZodRawShape, z.core.$strict | z.core.$strip>

export interface OperationContractInput<
  TParams extends AnyZodObject | undefined = AnyZodObject | undefined,
  TQuery extends z.ZodType | undefined = z.ZodType | undefined,
  TBody extends z.ZodType | undefined = z.ZodType | undefined,
  TResponse extends z.ZodType = z.ZodType,
  TProjection extends AnyProjectionConfig | undefined = AnyProjectionConfig | undefined,
> {
  readonly operationId: string
  readonly method: HttpMethod
  readonly path: string
  readonly summary: string
  readonly description?: string
  readonly params?: TParams
  readonly query?: TQuery
  readonly body?: TBody
  readonly response: TResponse
  readonly responseStatus?: number
  readonly errorResponses?: readonly ProblemCodeT[]
  readonly projection?: TProjection
  readonly capability: ActionCapabilityT
  readonly sensitivity: ResourceSensitivityT
  readonly sideEffect: SideEffectClass
  readonly confirmation: ConfirmationPosture
  readonly idempotency: IdempotencyClass
  readonly audit: OperationAuditSpec
  readonly degradedMode: OperationDegradedModeSpec
  readonly mcp: OperationMcpSpec
}

export interface OperationContract<
  TParams extends AnyZodObject | undefined = AnyZodObject | undefined,
  TQuery extends z.ZodType | undefined = z.ZodType | undefined,
  TBody extends z.ZodType | undefined = z.ZodType | undefined,
  TResponse extends z.ZodType = z.ZodType,
  TProjection extends AnyProjectionConfig | undefined = AnyProjectionConfig | undefined,
> {
  readonly operationId: string
  readonly method: HttpMethod
  readonly path: string
  readonly normalizedPath: string
  readonly pathParamNames: readonly string[]
  readonly summary: string
  readonly description: string
  readonly params: TParams
  readonly query: TQuery
  readonly body: TBody
  readonly response: TResponse
  readonly responseStatus: number
  readonly errorResponses: readonly ProblemCodeT[]
  readonly projection?: TProjection
  readonly capability: ActionCapabilityT
  readonly sensitivity: ResourceSensitivityT
  readonly sideEffect: SideEffectClass
  readonly confirmation: ConfirmationPosture
  readonly idempotency: IdempotencyClass
  readonly audit: OperationAuditSpec
  readonly degradedMode: OperationDegradedModeSpec
  readonly mcp: OperationMcpSpec
}

export type AnyOperationContract = OperationContract<
  AnyZodObject | undefined,
  z.ZodType | undefined,
  z.ZodType | undefined,
  z.ZodType,
  AnyProjectionConfig | undefined
>

export class OperationContractError extends Error {
  public readonly operationId: string
  public readonly violations: readonly string[]

  public constructor(operationId: string, violations: readonly string[]) {
    super(`Invalid operation contract "${operationId}": ${violations.join('; ')}`)
    this.name = 'OperationContractError'
    this.operationId = operationId
    this.violations = violations
  }
}

const OPERATION_ID_RE = /^[a-z][a-z0-9]*(\.[a-z][a-zA-Z0-9]*)+$/
const PATH_PLACEHOLDER_RE = /\{([a-zA-Z][a-zA-Z0-9_]*)\}/g
const COLON_PARAM_RE = /\/:[a-zA-Z][a-zA-Z0-9_]*/

const DEFAULT_ERROR_RESPONSES: readonly ProblemCodeT[] = [
  'validation.invalid_input',
  'authentication.required',
  'authentication.invalid',
  'authorization.denied',
  'degraded.dependency_unavailable',
]

export const extractPathParams = (path: string): readonly string[] => {
  const params: string[] = []
  for (const match of path.matchAll(PATH_PLACEHOLDER_RE)) {
    const name = match[1]
    if (name !== undefined) params.push(name)
  }
  return params
}

export const normalizePathTemplate = (path: string): string =>
  path.replace(PATH_PLACEHOLDER_RE, '{}')

const isOptionalOrDefaultSchema = (schema: z.ZodType): boolean => {
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodDefault) return true
  return schema.safeParse(undefined).success
}

const assertPublishableSchema = (
  label: string,
  schema: z.ZodType,
  violations: string[],
  io: 'input' | 'output' = 'output',
): Record<string, unknown> | undefined => {
  try {
    return z.toJSONSchema(schema, {
      target: 'draft-2020-12',
      unrepresentable: 'throw',
      io,
      reused: 'ref',
    }) as Record<string, unknown>
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    violations.push(`${label} schema is not JSON-Schema publishable: ${message}`)
    return undefined
  }
}

export const validateOperationContractInput = (
  input: OperationContractInput<
    AnyZodObject | undefined,
    z.ZodType | undefined,
    z.ZodType | undefined,
    z.ZodType
  >,
): readonly string[] => {
  const violations: string[] = []

  if (!OPERATION_ID_RE.test(input.operationId)) {
    violations.push(`operationId "${input.operationId}" must match ${OPERATION_ID_RE.source}`)
  }

  if (!input.path.startsWith('/v1/')) {
    violations.push(`path "${input.path}" must start with "/v1/"`)
  }
  if (COLON_PARAM_RE.test(input.path)) {
    violations.push(
      `path "${input.path}" uses colon syntax; use canonical OpenAPI "{param}" placeholders`,
    )
  }
  if (input.summary.trim().length === 0) {
    violations.push('summary must be non-empty')
  }

  const pathParams = extractPathParams(input.path)
  const uniquePathParams = new Set(pathParams)
  if (uniquePathParams.size !== pathParams.length) {
    violations.push(`path "${input.path}" contains duplicate parameter placeholders`)
  }

  // Hard rule: no request body on GET or HEAD (ADR-0012 §9).
  if ((input.method === 'GET' || input.method === 'HEAD') && input.body !== undefined) {
    violations.push(`HTTP ${input.method} operations must not declare a request body`)
  }

  // Hard rule: path parameters must match route template 1-to-1, be strict, and never be optional (ADR-0012 §8).
  if (pathParams.length > 0 && input.params === undefined) {
    violations.push(
      `path "${input.path}" declares placeholders (${pathParams.join(', ')}) but no params schema was supplied`,
    )
  } else if (input.params !== undefined) {
    const schemaKeys = Object.keys(input.params.shape)
    if (pathParams.length === 0) {
      if (schemaKeys.length > 0) {
        violations.push(
          `params schema declares keys (${schemaKeys.join(', ')}) absent from path "${input.path}"`,
        )
      }
    } else {
      const schemaKeySet = new Set(schemaKeys)
      for (const placeholder of pathParams) {
        if (!schemaKeySet.has(placeholder)) {
          violations.push(`path placeholder "{${placeholder}}" is missing from params schema`)
        }
      }
      for (const key of schemaKeys) {
        if (!uniquePathParams.has(key)) {
          violations.push(`params schema field "${key}" does not appear in path "${input.path}"`)
        }
        const fieldSchema = input.params.shape[key]
        if (fieldSchema && isOptionalOrDefaultSchema(fieldSchema as z.ZodType)) {
          violations.push(
            `path parameter "${key}" must be required; optional or defaulted path parameters are contract errors (ADR-0012 §8)`,
          )
        }
      }
    }
    // Verify params schema is publishable AND strict (check input mode so strip-mode z.object is caught).
    const projectedParamsInput = assertPublishableSchema(
      'params',
      input.params,
      violations,
      'input',
    )
    if (projectedParamsInput !== undefined) {
      assertPublishableSchema('params', input.params, violations, 'output')
      if (projectedParamsInput['additionalProperties'] !== false) {
        violations.push('params schema must use z.strictObject(...)')
      }
    }
  }

  if (!ActionCapability.safeParse(input.capability).success) {
    violations.push(`capability "${input.capability}" is not a valid dotted capability identifier`)
  }
  if (!ResourceSensitivity.safeParse(input.sensitivity).success) {
    violations.push(`sensitivity "${input.sensitivity}" is invalid`)
  }

  if (input.sideEffect === 'read-only') {
    if (input.method !== 'GET' && input.method !== 'HEAD') {
      violations.push(`read-only operation must use GET or HEAD (got ${input.method})`)
    }
    if (input.idempotency !== 'inherent') {
      violations.push('read-only operation must declare idempotency: "inherent"')
    }
  }
  if (input.sideEffect === 'actuation') {
    if (input.method === 'GET' || input.method === 'HEAD') {
      violations.push('actuation operation cannot use GET or HEAD')
    }
    if (input.idempotency !== 'key-required') {
      violations.push('actuation operation must declare idempotency: "key-required"')
    }
  }

  if (!HouseholdEventType.safeParse(input.audit.onSuccess).success) {
    violations.push(`audit.onSuccess "${input.audit.onSuccess}" is not in HouseholdEventType`)
  }
  if (!HouseholdEventType.safeParse(input.audit.onDenied).success) {
    violations.push(`audit.onDenied "${input.audit.onDenied}" is not in HouseholdEventType`)
  }
  if (
    input.audit.onDegradedRefusal !== undefined &&
    !HouseholdEventType.safeParse(input.audit.onDegradedRefusal).success
  ) {
    violations.push(
      `audit.onDegradedRefusal "${input.audit.onDegradedRefusal}" is not in HouseholdEventType`,
    )
  }

  // ADR-0009 §2: No API operation invokes EMERGENCY behaviour.
  if (!DegradedModeClass.safeParse(input.degradedMode.class).success) {
    violations.push(`degradedMode.class "${input.degradedMode.class}" is invalid`)
  } else if (input.degradedMode.class === 'EMERGENCY') {
    violations.push(
      'degradedMode.class "EMERGENCY" is forbidden on API operations (ADR-0009 §2: no API invokes emergency behaviour)',
    )
  }
  if (input.degradedMode.byRequester !== undefined) {
    for (const [requester, cls] of Object.entries(input.degradedMode.byRequester)) {
      if (cls === 'EMERGENCY') {
        violations.push(
          `degradedMode.byRequester.${requester} cannot be "EMERGENCY" on an API operation`,
        )
      }
    }
  }
  if (input.degradedMode.note.trim().length === 0) {
    violations.push('degradedMode.note must be non-empty')
  }

  if (input.mcp.eligible) {
    if (input.mcp.useWhen.trim().length === 0) {
      violations.push('mcp.useWhen must be non-empty when mcp.eligible is true')
    }
    if (input.mcp.doNotUseWhen.trim().length === 0) {
      violations.push('mcp.doNotUseWhen must be non-empty when mcp.eligible is true')
    }
  } else if (input.mcp.reason.trim().length === 0) {
    violations.push('mcp.reason must be non-empty when mcp.eligible is false')
  }

  const status = input.responseStatus ?? 200
  if (!Number.isInteger(status) || status < 200 || status > 299) {
    violations.push(`responseStatus ${status} must be a 2xx integer status code`)
  }

  if (input.query !== undefined) assertPublishableSchema('query', input.query, violations)
  if (input.projection !== undefined) {
    try {
      assertPublishableSchema('projection', createQueryInputSchema(input.projection), violations)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      violations.push(`projection schema could not be derived: ${message}`)
    }
  }
  if (input.body !== undefined) assertPublishableSchema('body', input.body, violations)
  assertPublishableSchema('response', input.response, violations)

  return violations
}

export const defineOperation = <
  TParams extends AnyZodObject | undefined = undefined,
  TQuery extends z.ZodType | undefined = undefined,
  TBody extends z.ZodType | undefined = undefined,
  TResponse extends z.ZodType = z.ZodType,
  TProjection extends AnyProjectionConfig | undefined = undefined,
>(
  input: OperationContractInput<TParams, TQuery, TBody, TResponse, TProjection>,
): OperationContract<TParams, TQuery, TBody, TResponse, TProjection> => {
  const violations = validateOperationContractInput(input)
  if (violations.length > 0) {
    throw new OperationContractError(input.operationId, violations)
  }

  const pathParamNames = Object.freeze([...extractPathParams(input.path)])
  return Object.freeze({
    operationId: input.operationId,
    method: input.method,
    path: input.path,
    normalizedPath: normalizePathTemplate(input.path),
    pathParamNames,
    summary: input.summary,
    description: input.description ?? input.summary,
    params: input.params as TParams,
    query: input.query as TQuery,
    body: input.body as TBody,
    response: input.response,
    responseStatus: input.responseStatus ?? 200,
    errorResponses: Object.freeze([...(input.errorResponses ?? DEFAULT_ERROR_RESPONSES)]),
    ...(input.projection !== undefined ? { projection: input.projection } : {}),
    capability: input.capability,
    sensitivity: input.sensitivity,
    sideEffect: input.sideEffect,
    confirmation: input.confirmation,
    idempotency: input.idempotency,
    audit: Object.freeze({ ...input.audit }),
    degradedMode: Object.freeze({
      ...input.degradedMode,
      ...(input.degradedMode.byRequester !== undefined
        ? { byRequester: Object.freeze({ ...input.degradedMode.byRequester }) }
        : {}),
    }),
    mcp: Object.freeze({ ...input.mcp }),
  })
}

export interface RawOperationInput {
  readonly params?: unknown
  readonly query?: unknown
  readonly body?: unknown
}

export type OperationInputValidationResult<TParams, TQuery, TBody> =
  | {
      readonly ok: true
      readonly value: {
        readonly params: TParams
        readonly query: TQuery
        readonly body: TBody
      }
    }
  | { readonly ok: false; readonly problem: ProblemDetailsT }

export type OperationResponseValidationResult<TResponse> =
  | { readonly ok: true; readonly value: TResponse }
  | { readonly ok: false; readonly problem: ProblemDetailsT }

const toFieldErrors = (prefix: string, error: z.ZodError): ProblemFieldErrorT[] =>
  error.issues.map((issue) => ({
    path: issue.path.length > 0 ? `${prefix}.${issue.path.join('.')}` : prefix,
    code: issue.code,
    message: issue.message,
  }))

export type ResolvedOperationQuery<
  TQuery extends z.ZodType | undefined,
  TProjection extends AnyProjectionConfig | undefined,
> = TQuery extends z.ZodType
  ? z.infer<TQuery>
  : TProjection extends AnyProjectionConfig
    ? ValidatedQueryAst | undefined
    : undefined

/**
 * Single-source Zod runtime boundary validation (ADR-0012 §7) returning RFC 9457
 * ProblemDetails on any validation failure — zero Ajv or framework dependency.
 */
export const validateOperationInput = <
  TParams extends AnyZodObject | undefined,
  TQuery extends z.ZodType | undefined,
  TBody extends z.ZodType | undefined,
  TResponse extends z.ZodType,
  TProjection extends AnyProjectionConfig | undefined = undefined,
>(
  operation: OperationContract<TParams, TQuery, TBody, TResponse, TProjection>,
  raw: RawOperationInput,
  correlation?: ProblemCorrelation,
): OperationInputValidationResult<
  TParams extends z.ZodType ? z.infer<TParams> : undefined,
  ResolvedOperationQuery<TQuery, TProjection>,
  TBody extends z.ZodType ? z.infer<TBody> : undefined
> => {
  const fieldErrors: ProblemFieldErrorT[] = []
  let parsedParams: unknown = undefined
  let parsedQuery: unknown = undefined
  let parsedBody: unknown = undefined

  if (operation.params !== undefined) {
    const res = operation.params.safeParse(raw.params)
    if (!res.success) fieldErrors.push(...toFieldErrors('params', res.error))
    else parsedParams = res.data
  }
  if (operation.query !== undefined) {
    const res = operation.query.safeParse(raw.query)
    if (!res.success) fieldErrors.push(...toFieldErrors('query', res.error))
    else parsedQuery = res.data
  } else if (operation.projection !== undefined) {
    if (raw.query !== undefined) {
      const res = validateQueryAst(operation.projection, raw.query)
      if (!res.ok) {
        fieldErrors.push(
          ...res.errors.map((err) => ({
            path: err.path === 'query' || err.path.length === 0 ? 'query' : `query.${err.path}`,
            code: err.code,
            message: err.message,
          })),
        )
      } else {
        parsedQuery = res.ast
      }
    }
  } else if (raw.query !== undefined) {
    fieldErrors.push({
      path: 'query',
      code: 'unexpected_query',
      message: `Operation "${operation.operationId}" (${operation.method}) does not accept query parameters.`,
    })
  }
  if (operation.body !== undefined) {
    const res = operation.body.safeParse(raw.body)
    if (!res.success) fieldErrors.push(...toFieldErrors('body', res.error))
    else parsedBody = res.data
  } else if (raw.body !== undefined) {
    fieldErrors.push({
      path: 'body',
      code: 'unexpected_body',
      message: `Operation "${operation.operationId}" (${operation.method}) does not accept a request body.`,
    })
  }

  if (fieldErrors.length > 0) {
    return {
      ok: false,
      problem: createValidationProblem(
        `Request failed contract validation for operation "${operation.operationId}".`,
        fieldErrors,
        correlation,
      ),
    }
  }

  return {
    ok: true,
    value: {
      params: parsedParams as TParams extends z.ZodType ? z.infer<TParams> : undefined,
      query: parsedQuery as ResolvedOperationQuery<TQuery, TProjection>,
      body: parsedBody as TBody extends z.ZodType ? z.infer<TBody> : undefined,
    },
  }
}

export const validateOperationResponse = <TResponse extends z.ZodType>(
  operation: OperationContract<
    AnyZodObject | undefined,
    z.ZodType | undefined,
    z.ZodType | undefined,
    TResponse
  >,
  rawResponse: unknown,
  correlation?: ProblemCorrelation,
): OperationResponseValidationResult<z.infer<TResponse>> => {
  const res = operation.response.safeParse(rawResponse)
  if (!res.success) {
    return {
      ok: false,
      problem: createValidationProblem(
        `Response failed contract validation for operation "${operation.operationId}".`,
        toFieldErrors('response', res.error),
        correlation,
      ),
    }
  }
  return { ok: true, value: res.data }
}
