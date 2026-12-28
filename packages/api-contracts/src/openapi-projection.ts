/**
 * Framework-neutral OpenAPI 3.1.0 JSON Schema projection derived directly from
 * the authored Zod operation contracts (Issue #28, ADR-0012 §7/§9).
 *
 * Proves single-source schema projection without NestJS, Swagger decorators,
 * or Ajv.
 */
import { z } from 'zod'
import { ProblemDetails } from '@secure-home/contracts'
import {
  createQueryInputSchema,
  describeProjectionMetadata,
  type ProjectionResourceMetadata,
} from '@secure-home/query-model'
import type { OperationCatalog } from './catalog.js'
import { extractPathParams, HTTP_METHODS, type AnyOperationContract } from './operation.js'

export interface OpenApiDocumentInfo {
  readonly title: string
  readonly version: string
  readonly description?: string
}

export interface OpenApiParameterObject {
  readonly name: string
  readonly in: 'path' | 'query'
  readonly required: boolean
  readonly description?: string
  readonly schema: Record<string, unknown>
}

export interface OpenApiMediaTypeObject {
  readonly schema: Record<string, unknown>
}

export interface OpenApiJsonResponseObject {
  readonly description: string
  readonly content: {
    readonly 'application/json': OpenApiMediaTypeObject
  }
}

export interface OpenApiProblemResponseObject {
  readonly description: string
  readonly content: {
    readonly 'application/problem+json': OpenApiMediaTypeObject
  }
}

export type OpenApiResponseObject = OpenApiJsonResponseObject | OpenApiProblemResponseObject

export interface OpenApiResponsesObject {
  readonly default: OpenApiProblemResponseObject
  readonly [statusCode: `${number}`]: OpenApiJsonResponseObject
  readonly [statusCode: string]: OpenApiResponseObject
}

export interface OpenApiOperationObject {
  readonly operationId: string
  readonly summary: string
  readonly description: string
  readonly parameters?: readonly OpenApiParameterObject[]
  readonly requestBody?: {
    readonly required: true
    readonly content: {
      readonly 'application/json': OpenApiMediaTypeObject
    }
  }
  readonly responses: OpenApiResponsesObject
  readonly 'x-capability': string
  readonly 'x-sensitivity': string
  readonly 'x-side-effect': string
  readonly 'x-confirmation': string
  readonly 'x-idempotency': string
  readonly 'x-audit': Readonly<Record<string, unknown>>
  readonly 'x-degraded-mode': Readonly<Record<string, unknown>>
  readonly 'x-mcp': Readonly<Record<string, unknown>>
  readonly 'x-query-capabilities'?: ProjectionResourceMetadata
}

export interface ProjectedOpenApiDocument {
  readonly openapi: '3.1.0'
  readonly jsonSchemaDialect: 'https://json-schema.org/draft/2020-12/schema'
  readonly info: OpenApiDocumentInfo
  readonly paths: Readonly<Record<string, Readonly<Record<string, OpenApiOperationObject>>>>
  readonly components: {
    readonly schemas: Readonly<Record<string, Record<string, unknown>>>
  }
}

export class OpenApiProjectionError extends Error {
  public readonly violations: readonly string[]

  public constructor(violations: readonly string[]) {
    super(`OpenAPI projection validation failed: ${violations.join('; ')}`)
    this.name = 'OpenApiProjectionError'
    this.violations = violations
  }
}

const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const ALLOWED_LOWER_HTTP_METHODS = new Set<string>(HTTP_METHODS.map((m) => m.toLowerCase()))
const VALID_OPENAPI_PATH = /^\/[^\s]*$/u

const assertSafeDictionaryKey = (key: string, label: string): void => {
  if (FORBIDDEN_OBJECT_KEYS.has(key)) {
    throw new OpenApiProjectionError([`${label} "${key}" is a forbidden prototype key`])
  }
}

const defineSafeProperty = <T>(
  target: Record<string, T>,
  key: string,
  value: T,
  label: string,
): void => {
  assertSafeDictionaryKey(key, label)
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  })
}

const validateProjectedOperationKey = (
  op: AnyOperationContract,
): { path: string; method: string } => {
  const violations: string[] = []
  if (typeof op.path !== 'string' || !VALID_OPENAPI_PATH.test(op.path)) {
    violations.push(`operation "${op.operationId}": invalid OpenAPI path "${String(op.path)}"`)
  } else if (FORBIDDEN_OBJECT_KEYS.has(op.path)) {
    violations.push(`operation "${op.operationId}": forbidden path key "${op.path}"`)
  }
  const methodKey = typeof op.method === 'string' ? op.method.toLowerCase() : ''
  if (!ALLOWED_LOWER_HTTP_METHODS.has(methodKey)) {
    violations.push(`operation "${op.operationId}": unsupported HTTP method "${String(op.method)}"`)
  }
  if (violations.length > 0) {
    throw new OpenApiProjectionError(violations)
  }
  return { path: op.path, method: methodKey }
}

const toDraft2020Schema = (schema: z.ZodType): Record<string, unknown> =>
  z.toJSONSchema(schema, {
    target: 'draft-2020-12',
    unrepresentable: 'throw',
    io: 'output',
    reused: 'ref',
  }) as Record<string, unknown>

const rewriteRefs = (node: unknown, defNameMap: ReadonlyMap<string, string>): unknown => {
  if (Array.isArray(node)) {
    return node.map((item) => rewriteRefs(item, defNameMap))
  }
  if (node === null || typeof node !== 'object') return node

  const record = node as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(record)) {
    if (key === '$schema' || key === '$defs') continue
    if (key === '$ref' && typeof value === 'string' && value.startsWith('#/$defs/')) {
      const localName = value.slice('#/$defs/'.length)
      const mapped = defNameMap.get(localName) ?? localName
      defineSafeProperty(out, key, `#/components/schemas/${mapped}`, 'schema key')
      continue
    }
    defineSafeProperty(out, key, rewriteRefs(value, defNameMap), 'schema key')
  }
  return out
}

const hoistSchema = (
  zodSchema: z.ZodType,
  fallbackPrefix: string,
  components: Map<string, Record<string, unknown>>,
): Record<string, unknown> => {
  const projected = toDraft2020Schema(zodSchema)
  const localDefs = (projected['$defs'] ?? {}) as Record<string, Record<string, unknown>>

  const defNameMap = new Map<string, string>()
  for (const localName of Object.keys(localDefs).sort()) {
    const targetName = localName.startsWith('__schema')
      ? `${fallbackPrefix}_${localName}`
      : localName
    assertSafeDictionaryKey(targetName, 'component schema name')
    defNameMap.set(localName, targetName)
  }

  for (const localName of Object.keys(localDefs).sort()) {
    if (!Object.hasOwn(localDefs, localName)) continue
    const rawDef = localDefs[localName]
    if (!rawDef) continue
    const targetName = defNameMap.get(localName) ?? localName
    const rewritten = rewriteRefs(rawDef, defNameMap) as Record<string, unknown>
    if (!components.has(targetName)) {
      components.set(targetName, rewritten)
    }
  }

  const rootBody = rewriteRefs(projected, defNameMap) as Record<string, unknown>
  const meta = zodSchema.meta()
  const declaredId = typeof meta?.id === 'string' && meta.id.length > 0 ? meta.id : undefined
  if (declaredId !== undefined) {
    assertSafeDictionaryKey(declaredId, 'component schema id')
    if (!components.has(declaredId)) {
      components.set(declaredId, rootBody)
    }
    return { $ref: `#/components/schemas/${declaredId}` }
  }
  return rootBody
}

const unwrapOptionalSchema = (
  schema: z.ZodType,
): { readonly inner: z.ZodType; readonly required: boolean; readonly description?: string } => {
  const outerMeta = schema.meta()
  const outerDesc = typeof outerMeta?.description === 'string' ? outerMeta.description : undefined

  if (schema instanceof z.ZodOptional) {
    const inner = schema.unwrap() as z.ZodType
    const innerMeta = inner.meta()
    const innerDesc = typeof innerMeta?.description === 'string' ? innerMeta.description : undefined
    return {
      inner,
      required: false,
      ...(outerDesc !== undefined
        ? { description: outerDesc }
        : innerDesc !== undefined
          ? { description: innerDesc }
          : {}),
    }
  }

  if (schema instanceof z.ZodDefault) {
    const inner = schema.unwrap() as z.ZodType
    const innerMeta = inner.meta()
    const innerDesc = typeof innerMeta?.description === 'string' ? innerMeta.description : undefined
    return {
      inner,
      required: false,
      ...(outerDesc !== undefined
        ? { description: outerDesc }
        : innerDesc !== undefined
          ? { description: innerDesc }
          : {}),
    }
  }

  const required = !schema.safeParse(undefined).success
  return {
    inner: schema,
    required,
    ...(outerDesc !== undefined ? { description: outerDesc } : {}),
  }
}

const projectParameters = (
  op: AnyOperationContract,
  components: Map<string, Record<string, unknown>>,
): OpenApiParameterObject[] => {
  const parameters: OpenApiParameterObject[] = []
  const prefix = op.operationId.replace(/[^a-zA-Z0-9]/g, '_')

  if (op.params !== undefined) {
    for (const paramName of op.pathParamNames) {
      if (!Object.hasOwn(op.params.shape, paramName)) continue
      const fieldSchema = op.params.shape[paramName] as z.ZodType | undefined
      if (!fieldSchema) continue
      const schemaRef = hoistSchema(fieldSchema, `${prefix}_param_${paramName}`, components)
      const meta = fieldSchema.meta()
      const description = typeof meta?.description === 'string' ? meta.description : undefined
      parameters.push({
        name: paramName,
        in: 'path',
        required: true,
        ...(description !== undefined ? { description } : {}),
        schema: schemaRef,
      })
    }
  }

  const effectiveQuerySchema =
    op.query ?? (op.projection !== undefined ? createQueryInputSchema(op.projection) : undefined)

  if (effectiveQuerySchema !== undefined) {
    if (effectiveQuerySchema instanceof z.ZodObject) {
      for (const paramName of Object.keys(effectiveQuerySchema.shape)) {
        assertSafeDictionaryKey(paramName, 'query parameter name')
        if (!Object.hasOwn(effectiveQuerySchema.shape, paramName)) continue
        const rawFieldSchema = effectiveQuerySchema.shape[paramName] as z.ZodType | undefined
        if (!rawFieldSchema) continue
        const { inner, required, description } = unwrapOptionalSchema(rawFieldSchema)
        const schemaRef = hoistSchema(inner, `${prefix}_query_${paramName}`, components)
        parameters.push({
          name: paramName,
          in: 'query',
          required,
          ...(description !== undefined ? { description } : {}),
          schema: schemaRef,
        })
      }
    } else {
      const hoistedQuery = hoistSchema(effectiveQuerySchema, `${prefix}_query`, components)
      parameters.push({
        name: 'query',
        in: 'query',
        required: false,
        description: 'Validated query AST parameters.',
        schema: hoistedQuery,
      })
    }
  }

  return parameters
}

/**
 * Deterministically projects an OpenAPI 3.1.0 document from the governed
 * operation catalog using the single authored Zod source.
 *
 * Uses `Map`-backed intermediate accumulation and validated `Object.defineProperty`
 * materialization so untrusted operation paths, methods, or schema identifiers
 * can never pollute `Object.prototype`.
 */
export const projectOpenApiDocument = (
  catalog: OperationCatalog,
  info: OpenApiDocumentInfo,
): ProjectedOpenApiDocument => {
  const components = new Map<string, Record<string, unknown>>()
  const problemRef = hoistSchema(ProblemDetails, 'ProblemDetails', components)

  const pathMaps = new Map<string, Map<string, OpenApiOperationObject>>()
  const sortedOps = [...catalog.operations].sort((a, b) =>
    a.path === b.path ? a.method.localeCompare(b.method) : a.path.localeCompare(b.path),
  )

  for (const op of sortedOps) {
    const { path: safePath, method: methodKey } = validateProjectedOperationKey(op)
    const prefix = op.operationId.replace(/[^a-zA-Z0-9]/g, '_')
    const parameters = projectParameters(op, components)
    const responseSchema = hoistSchema(op.response, `${prefix}_response`, components)

    let methodMap = pathMaps.get(safePath)
    if (methodMap === undefined) {
      methodMap = new Map<string, OpenApiOperationObject>()
      pathMaps.set(safePath, methodMap)
    }

    const requestBody =
      op.body !== undefined && op.method !== 'GET' && op.method !== 'HEAD'
        ? {
            required: true as const,
            content: {
              'application/json': {
                schema: hoistSchema(op.body, `${prefix}_body`, components),
              },
            },
          }
        : undefined

    const responses: Record<string, OpenApiResponseObject> = {}
    defineSafeProperty<OpenApiResponseObject>(
      responses,
      String(op.responseStatus),
      {
        description: op.summary,
        content: {
          'application/json': {
            schema: responseSchema,
          },
        },
      },
      'response status',
    )
    defineSafeProperty<OpenApiResponseObject>(
      responses,
      'default',
      {
        description: 'RFC 9457 ProblemDetails error response.',
        content: {
          'application/problem+json': {
            schema: problemRef,
          },
        },
      },
      'response status',
    )

    methodMap.set(methodKey, {
      operationId: op.operationId,
      summary: op.summary,
      description: op.description,
      ...(parameters.length > 0 ? { parameters } : {}),
      ...(requestBody !== undefined ? { requestBody } : {}),
      responses: responses as OpenApiResponsesObject,
      'x-capability': op.capability,
      'x-sensitivity': op.sensitivity,
      'x-side-effect': op.sideEffect,
      'x-confirmation': op.confirmation,
      'x-idempotency': op.idempotency,
      'x-audit': op.audit as unknown as Readonly<Record<string, unknown>>,
      'x-degraded-mode': op.degradedMode as unknown as Readonly<Record<string, unknown>>,
      'x-mcp': op.mcp as unknown as Readonly<Record<string, unknown>>,
      ...(op.projection !== undefined
        ? { 'x-query-capabilities': describeProjectionMetadata(op.projection) }
        : {}),
    })
  }

  const paths: Record<string, Record<string, OpenApiOperationObject>> = {}
  for (const [pathKey, methodMap] of pathMaps.entries()) {
    const pathObject: Record<string, OpenApiOperationObject> = {}
    for (const [methodKey, operationObj] of methodMap.entries()) {
      defineSafeProperty(pathObject, methodKey, operationObj, 'HTTP method')
    }
    defineSafeProperty(paths, pathKey, pathObject, 'OpenAPI path')
  }

  const sortedSchemas: Record<string, Record<string, unknown>> = {}
  for (const key of [...components.keys()].sort()) {
    const value = components.get(key)
    if (value !== undefined) {
      defineSafeProperty(sortedSchemas, key, value, 'component schema')
    }
  }

  return {
    openapi: '3.1.0',
    jsonSchemaDialect: 'https://json-schema.org/draft/2020-12/schema',
    info,
    paths,
    components: {
      schemas: sortedSchemas,
    },
  }
}

const validateSchemaExamples = (
  label: string,
  schema: z.ZodType,
  violations: string[],
  visited: Set<z.ZodType> = new Set(),
): void => {
  if (visited.has(schema)) return
  visited.add(schema)

  const meta = schema.meta()
  const examples = meta?.['examples']
  if (Array.isArray(examples)) {
    for (let idx = 0; idx < examples.length; idx += 1) {
      const res = schema.safeParse(examples[idx])
      if (!res.success) {
        violations.push(`${label} example[${idx}] fails its own Zod schema: ${res.error.message}`)
      }
    }
  }

  // Recurse into nested object, array, optional/nullable, and union schemas so
  // nested component examples are validated alongside top-level examples.
  if (schema instanceof z.ZodObject) {
    for (const [key, child] of Object.entries(schema.shape)) {
      validateSchemaExamples(`${label}.${key}`, child as z.ZodType, violations, visited)
    }
  } else if (schema instanceof z.ZodArray) {
    validateSchemaExamples(`${label}[]`, schema.element as z.ZodType, violations, visited)
  } else if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable) {
    validateSchemaExamples(label, schema.unwrap() as z.ZodType, violations, visited)
  } else if (schema instanceof z.ZodUnion || schema instanceof z.ZodDiscriminatedUnion) {
    const options = schema.options as readonly z.ZodType[]
    for (let idx = 0; idx < options.length; idx += 1) {
      const option = options[idx]
      if (option) validateSchemaExamples(`${label}[union:${idx}]`, option, violations, visited)
    }
  }
}

/**
 * Validates OpenAPI 3.1.0 normalization invariants (ADR-0012 §9):
 *   - unique operationIds matching the catalog;
 *   - zero requestBody on GET/HEAD;
 *   - path parameter presence and required:true;
 *   - all schema examples validate against their authored Zod schemas.
 */
export const validateProjectedOpenApiDocument = (
  document: ProjectedOpenApiDocument,
  catalog: OperationCatalog,
): readonly string[] => {
  const violations: string[] = []
  const seenOperationIds = new Set<string>()

  for (const [path, methods] of Object.entries(document.paths)) {
    const placeholders = new Set(extractPathParams(path))
    for (const [method, op] of Object.entries(methods)) {
      if (seenOperationIds.has(op.operationId)) {
        violations.push(`duplicate operationId "${op.operationId}" in projected OpenAPI document`)
      }
      seenOperationIds.add(op.operationId)

      if ((method === 'get' || method === 'head') && op.requestBody !== undefined) {
        violations.push(`${method.toUpperCase()} ${path} illegally carries a requestBody`)
      }

      const defaultContent = op.responses.default?.content as Record<string, unknown> | undefined
      if (defaultContent?.['application/problem+json'] === undefined) {
        violations.push(
          `${op.operationId}: default error response must use "application/problem+json"`,
        )
      }

      const seenParams = new Set<string>()
      for (const p of op.parameters ?? []) {
        const paramKey = `${p.in}:${p.name}`
        if (seenParams.has(paramKey)) {
          violations.push(`${op.operationId}: duplicate ${p.in} parameter "${p.name}"`)
        }
        seenParams.add(paramKey)
      }

      const pathParams = (op.parameters ?? []).filter((p) => p.in === 'path')
      const pathParamNames = new Set(pathParams.map((p) => p.name))
      for (const p of pathParams) {
        if (!p.required) {
          violations.push(`${op.operationId}: path parameter "${p.name}" is not required:true`)
        }
        if (!placeholders.has(p.name)) {
          violations.push(`${op.operationId}: path parameter "${p.name}" missing from "${path}"`)
        }
      }
      for (const placeholder of placeholders) {
        if (!pathParamNames.has(placeholder)) {
          violations.push(
            `${op.operationId}: route placeholder "{${placeholder}}" missing from parameters`,
          )
        }
      }
    }
  }

  for (const op of catalog.operations) {
    if (!seenOperationIds.has(op.operationId)) {
      violations.push(`catalog operation "${op.operationId}" missing from projected OpenAPI`)
    }
    if (op.params !== undefined)
      validateSchemaExamples(`${op.operationId}.params`, op.params, violations)
    if (op.query !== undefined)
      validateSchemaExamples(`${op.operationId}.query`, op.query, violations)
    else if (op.projection !== undefined)
      validateSchemaExamples(
        `${op.operationId}.projection`,
        createQueryInputSchema(op.projection),
        violations,
      )
    if (op.body !== undefined) validateSchemaExamples(`${op.operationId}.body`, op.body, violations)
    validateSchemaExamples(`${op.operationId}.response`, op.response, violations)
  }

  validateSchemaExamples('ProblemDetails', ProblemDetails, violations)

  return violations
}
