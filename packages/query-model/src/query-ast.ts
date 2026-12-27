/**
 * Fail-closed Query AST validator and Zod query-input schema generator
 * (ADR-0012 §12; zero SQL or ORM constructs per U11).
 *
 * Every undeclared field, operator, sort key, include, or exceeded bound is
 * explicitly rejected — never silently dropped or passed through.
 */
import { z } from 'zod'
import { CountMode, OpaqueCursor } from '@secure-home/contracts'
import {
  FilterOperator,
  QUERY_MODEL_VERSION,
  QueryScalarSchema,
  RawQueryAstInputSchema,
  SortDirection,
  type AnyProjectionConfig,
  type FieldValueType,
  type FilterOperatorT,
  type QueryFilterValue,
  type QueryScalarValue,
  type QueryValidationError,
  type QueryValidationResult,
  type SortClause,
  type ValidatedFilterClause,
  type ValidatedIncludeClause,
  type ValidatedQueryAst,
} from './types.js'

const ISO_DATETIME_CHECK = z.iso.datetime()

export class QueryValidationException extends Error {
  public readonly errors: readonly QueryValidationError[]

  public constructor(resource: string, errors: readonly QueryValidationError[]) {
    super(
      `Query AST validation failed for "${resource}": ${errors.map((e) => `${e.path}: ${e.message}`).join('; ')}`,
    )
    this.name = 'QueryValidationException'
    this.errors = errors
  }
}

const matchesValueType = (value: QueryScalarValue, expected: FieldValueType): boolean => {
  switch (expected) {
    case 'string':
      return typeof value === 'string'
    case 'number':
      return typeof value === 'number' && Number.isFinite(value)
    case 'boolean':
      return typeof value === 'boolean'
    case 'iso_datetime':
      return typeof value === 'string' && ISO_DATETIME_CHECK.safeParse(value).success
  }
}

const isFilterArray = (value: QueryFilterValue): value is readonly QueryScalarValue[] =>
  Array.isArray(value)

const validateFilterValue = (
  operator: FilterOperatorT,
  value: QueryFilterValue,
  valueType: FieldValueType | undefined,
  path: string,
  errors: QueryValidationError[],
): void => {
  if (operator === 'in') {
    if (!isFilterArray(value) || value.length === 0) {
      errors.push({
        path,
        code: 'invalid_filter_value',
        message: 'Operator "in" requires a non-empty array value.',
      })
      return
    }
    if (valueType !== undefined) {
      for (const item of value) {
        if (!matchesValueType(item, valueType)) {
          errors.push({
            path,
            code: 'invalid_filter_value_type',
            message: `Every element of "in" must match expected value type "${valueType}".`,
          })
          return
        }
      }
    }
    return
  }

  if (operator === 'between') {
    if (!isFilterArray(value) || value.length !== 2) {
      errors.push({
        path,
        code: 'invalid_filter_value',
        message: 'Operator "between" requires a two-element [min, max] array.',
      })
      return
    }
    if (valueType !== undefined) {
      for (const item of value) {
        if (!matchesValueType(item, valueType)) {
          errors.push({
            path,
            code: 'invalid_filter_value_type',
            message: `Both "between" bounds must match expected value type "${valueType}".`,
          })
          return
        }
      }
    }
    return
  }

  if (isFilterArray(value)) {
    errors.push({
      path,
      code: 'invalid_filter_value',
      message: `Operator "${operator}" requires a scalar value, not an array.`,
    })
    return
  }

  if (operator === 'contains' && typeof value !== 'string') {
    errors.push({
      path,
      code: 'invalid_filter_value_type',
      message: 'Operator "contains" requires a string value.',
    })
    return
  }

  if (valueType !== undefined && !matchesValueType(value, valueType)) {
    errors.push({
      path,
      code: 'invalid_filter_value_type',
      message: `Filter value must match expected value type "${valueType}".`,
    })
  }
}

const ownGet = <T>(record: Readonly<Record<string, T>>, key: string): T | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined

const valueSchemaForType = (valueType: FieldValueType | undefined): z.ZodType => {
  switch (valueType) {
    case 'string':
      return z.string()
    case 'number':
      return z.number().finite()
    case 'boolean':
      return z.boolean()
    case 'iso_datetime':
      return z.iso.datetime()
    case undefined:
      return QueryScalarSchema
  }
}

export const validateQueryAst = (
  config: AnyProjectionConfig,
  rawInput: unknown,
): QueryValidationResult => {
  const parsed = RawQueryAstInputSchema.safeParse(rawInput)
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((issue) => ({
        path: issue.path.length > 0 ? issue.path.join('.') : 'query',
        code: issue.code,
        message: issue.message,
      })),
    }
  }

  const input = parsed.data
  const errors: QueryValidationError[] = []

  // 1. Validate projected fields.
  const selectedFields: string[] = []
  const seenFields = new Set<string>()
  const requestedFields = input.fields ?? [...config.defaultFields]
  if (input.fields !== undefined && input.fields.length === 0) {
    errors.push({
      path: 'fields',
      code: 'empty_fields',
      message: 'Explicit fields list cannot be empty.',
    })
  }
  for (let idx = 0; idx < requestedFields.length; idx += 1) {
    const field = requestedFields[idx]
    if (field === undefined) continue
    const spec = ownGet(config.fields, field)
    if (!spec) {
      errors.push({
        path: `fields[${idx}]`,
        code: 'undeclared_field',
        message: `Field "${field}" is not declared on resource "${config.resource}".`,
      })
      continue
    }
    if (!spec.selectable) {
      errors.push({
        path: `fields[${idx}]`,
        code: 'non_selectable_field',
        message: `Field "${field}" is not selectable on resource "${config.resource}".`,
      })
      continue
    }
    if (!seenFields.has(field)) {
      seenFields.add(field)
      selectedFields.push(field)
    }
  }
  for (const alwaysField of config.alwaysFields) {
    if (!seenFields.has(alwaysField)) {
      seenFields.add(alwaysField)
      selectedFields.push(alwaysField)
    }
  }

  // 2. Validate filters.
  const validatedFilters: ValidatedFilterClause[] = []
  for (let idx = 0; idx < (input.filters ?? []).length; idx += 1) {
    const clause = input.filters?.[idx]
    if (!clause) continue
    const spec = ownGet(config.fields, clause.field)
    if (!spec) {
      errors.push({
        path: `filters[${idx}].field`,
        code: 'undeclared_filter_field',
        message: `Filter field "${clause.field}" is not declared on resource "${config.resource}".`,
      })
      continue
    }
    if (!spec.filter) {
      errors.push({
        path: `filters[${idx}].field`,
        code: 'non_filterable_field',
        message: `Field "${clause.field}" does not allow filtering.`,
      })
      continue
    }
    const opResult = FilterOperator.safeParse(clause.operator)
    if (!opResult.success || !spec.filter.operators.includes(opResult.data)) {
      errors.push({
        path: `filters[${idx}].operator`,
        code: 'disallowed_operator',
        message: `Operator "${clause.operator}" is not permitted for field "${clause.field}".`,
      })
      continue
    }
    validateFilterValue(
      opResult.data,
      clause.value,
      spec.filter.valueType,
      `filters[${idx}].value`,
      errors,
    )
    validatedFilters.push({
      field: clause.field,
      operator: opResult.data,
      value: clause.value,
    })
  }

  // 3. Validate sort clauses and enforce stable unique tie-breaker.
  let validatedSort: SortClause[] = []
  let defaultSortApplied = false
  if (input.sort === undefined || input.sort.length === 0) {
    validatedSort = config.defaultSort.map((s) => ({ ...s }))
    defaultSortApplied = true
  } else {
    const seenSortFields = new Set<string>()
    for (let idx = 0; idx < input.sort.length; idx += 1) {
      const clause = input.sort[idx]
      if (!clause) continue
      const spec = ownGet(config.fields, clause.field)
      if (!spec) {
        errors.push({
          path: `sort[${idx}].field`,
          code: 'undeclared_sort_field',
          message: `Sort field "${clause.field}" is not declared on resource "${config.resource}".`,
        })
        continue
      }
      if (!spec.sortable) {
        errors.push({
          path: `sort[${idx}].field`,
          code: 'non_sortable_field',
          message: `Field "${clause.field}" is not sortable.`,
        })
        continue
      }
      if (seenSortFields.has(clause.field)) {
        errors.push({
          path: `sort[${idx}].field`,
          code: 'duplicate_sort_field',
          message: `Sort field "${clause.field}" appears more than once.`,
        })
        continue
      }
      seenSortFields.add(clause.field)
      validatedSort.push({ field: clause.field, direction: clause.direction })
    }
    const lastRequested = validatedSort[validatedSort.length - 1]
    const lastRequestedSpec = lastRequested ? ownGet(config.fields, lastRequested.field) : undefined
    if (lastRequestedSpec && !lastRequestedSpec.uniqueTieBreaker) {
      if (!seenSortFields.has(config.tieBreaker.field)) {
        validatedSort.push({ ...config.tieBreaker })
      }
    }
  }

  // 4. Validate bounded includes (depth, items, total cost).
  const validatedIncludes: ValidatedIncludeClause[] = []
  const seenIncludes = new Set<string>()
  let totalIncludeCost = 0
  for (let idx = 0; idx < (input.includes ?? []).length; idx += 1) {
    const inc = input.includes?.[idx]
    if (!inc) continue
    const spec = ownGet(config.includes, inc.name)
    if (!spec) {
      errors.push({
        path: `includes[${idx}].name`,
        code: 'undeclared_include',
        message: `Include "${inc.name}" is not declared on resource "${config.resource}".`,
      })
      continue
    }
    if (seenIncludes.has(inc.name)) {
      errors.push({
        path: `includes[${idx}].name`,
        code: 'duplicate_include',
        message: `Include "${inc.name}" was requested more than once.`,
      })
      continue
    }
    seenIncludes.add(inc.name)

    const depth = inc.depth ?? 1
    if (depth > spec.maxDepth || depth > config.maxIncludeDepth) {
      errors.push({
        path: `includes[${idx}].depth`,
        code: 'include_depth_exceeded',
        message: `Include "${inc.name}" depth ${depth} exceeds allowed maximum ${Math.min(spec.maxDepth, config.maxIncludeDepth)}.`,
      })
    }
    if (inc.limit !== undefined && spec.maxItems !== undefined && inc.limit > spec.maxItems) {
      errors.push({
        path: `includes[${idx}].limit`,
        code: 'include_items_exceeded',
        message: `Include "${inc.name}" limit ${inc.limit} exceeds allowed maximum ${spec.maxItems}.`,
      })
    }
    totalIncludeCost += spec.cost
    validatedIncludes.push({
      name: inc.name,
      depth,
      cost: spec.cost,
      ...(inc.limit !== undefined ? { limit: inc.limit } : {}),
    })
  }
  if (totalIncludeCost > config.maxIncludeCost) {
    errors.push({
      path: 'includes',
      code: 'include_cost_exceeded',
      message: `Combined include cost ${totalIncludeCost} exceeds maxIncludeCost ${config.maxIncludeCost}.`,
    })
  }

  // 5. Validate pageSize.
  const pageSize = input.pageSize ?? config.defaultPageSize
  if (pageSize < 1 || pageSize > config.maxPageSize) {
    errors.push({
      path: 'pageSize',
      code: 'page_size_out_of_range',
      message: `pageSize ${pageSize} must be between 1 and ${config.maxPageSize}.`,
    })
  }

  if (errors.length > 0) {
    return { ok: false, errors: Object.freeze(errors) }
  }

  const ast: ValidatedQueryAst = Object.freeze({
    queryModelVersion: QUERY_MODEL_VERSION,
    resource: config.resource,
    fields: Object.freeze(selectedFields),
    filters: Object.freeze(validatedFilters),
    sort: Object.freeze(validatedSort),
    defaultSortApplied,
    includes: Object.freeze(validatedIncludes),
    totalIncludeCost,
    pageSize,
    ...(input.cursor !== undefined ? { cursor: input.cursor } : {}),
    countMode: input.countMode ?? 'none',
  })

  return { ok: true, ast }
}

export const parseQueryAst = (
  config: AnyProjectionConfig,
  rawInput: unknown,
): ValidatedQueryAst => {
  const result = validateQueryAst(config, rawInput)
  if (!result.ok) {
    throw new QueryValidationException(config.resource, result.errors)
  }
  return result.ast
}

/**
 * Generates a strict publishable Zod schema for a module's query surface from
 * its single `ProjectionConfig` declaration (ADR-0012 §12).
 *
 * Per-field filter operators and value shapes, as well as per-include maxDepth
 * and maxItems bounds, are encoded directly into discriminated union branches
 * so the projected Zod / OpenAPI schema enforces the exact declared bounds.
 */
export const createQueryInputSchema = (config: AnyProjectionConfig): z.ZodType => {
  const selectable = Object.entries(config.fields)
    .filter(([, spec]) => spec.selectable)
    .map(([name]) => name)
  const sortable = Object.entries(config.fields)
    .filter(([, spec]) => spec.sortable)
    .map(([name]) => name)

  const selectableFieldEnum = z.enum(selectable as [string, ...string[]])
  const sortableFieldEnum = z.enum(sortable as [string, ...string[]])

  const filterBranches = Object.entries(config.fields)
    .filter(
      (entry): entry is [string, NonNullable<(typeof entry)[1]>] => entry[1].filter !== undefined,
    )
    .map(([name, spec]) => {
      const operators = spec.filter?.operators ?? []
      const scalar = valueSchemaForType(spec.filter?.valueType)
      const valueSchema = z.union([scalar, z.array(scalar).min(1)])
      return z.strictObject({
        field: z.literal(name),
        operator: z.enum(operators as [FilterOperatorT, ...FilterOperatorT[]]),
        value: valueSchema,
      })
    })

  const [firstFilter, ...restFilters] = filterBranches
  const filterItemSchema: z.ZodType =
    firstFilter === undefined
      ? z.never()
      : restFilters.length === 0
        ? firstFilter
        : z.discriminatedUnion('field', [firstFilter, ...restFilters])

  const includeBranches = Object.entries(config.includes).map(([name, spec]) => {
    const effectiveMaxDepth = Math.min(spec.maxDepth, config.maxIncludeDepth)
    const limitSchema =
      spec.maxItems !== undefined
        ? z.int().min(1).max(spec.maxItems).optional()
        : z.int().min(1).optional()
    return z.strictObject({
      name: z.literal(name),
      depth: z.int().min(1).max(effectiveMaxDepth).optional(),
      limit: limitSchema,
    })
  })

  const [firstInclude, ...restIncludes] = includeBranches
  const includeItemSchema: z.ZodType =
    firstInclude === undefined
      ? z.never()
      : restIncludes.length === 0
        ? firstInclude
        : z.discriminatedUnion('name', [firstInclude, ...restIncludes])

  return z
    .strictObject({
      fields: z
        .array(selectableFieldEnum)
        .min(1)
        .optional()
        .meta({
          description: `Declared selectable fields for ${config.resource}.`,
        }),
      filters: z
        .array(filterItemSchema)
        .optional()
        .meta({
          description: `Declared filter clauses for ${config.resource}.`,
        }),
      sort: z
        .array(
          z.strictObject({
            field: sortableFieldEnum,
            direction: SortDirection,
          }),
        )
        .min(1)
        .optional()
        .meta({
          description: `Declared sort clauses for ${config.resource}; stable tie-breaker "${config.tieBreaker.field}" is appended when omitted.`,
        }),
      includes: z
        .array(includeItemSchema)
        .optional()
        .meta({
          description: `Bounded includes for ${config.resource} (maxIncludeCost=${config.maxIncludeCost}).`,
        }),
      pageSize: z
        .int()
        .min(1)
        .max(config.maxPageSize)
        .optional()
        .meta({
          description: `Page size (1..${config.maxPageSize}; default ${config.defaultPageSize}).`,
        }),
      cursor: OpaqueCursor.optional(),
      countMode: CountMode.optional().meta({
        description: 'Count mode; defaults to "none" to avoid unbounded counts.',
      }),
    })
    .meta({
      id: `${config.resource}_query_input`,
      title: `${config.resource} query parameters`,
      description: `Validated Query AST input for resource "${config.resource}" (query model ${config.queryModelVersion}).`,
    })
}
