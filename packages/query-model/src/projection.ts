/**
 * `defineProjectionConfig` — declares and validates one API module's maximum
 * query surface (ADR-0012 §12, docs/architecture/api-contract-model.md §5).
 */
import {
  FILTER_OPERATORS,
  QUERY_MODEL_VERSION,
  type AnyProjectionConfig,
  type FieldProjectionSpec,
  type FilterOperatorT,
  type IncludeProjectionSpec,
  type ProjectionConfig,
  type ProjectionConfigInput,
  type ProjectionResourceMetadata,
} from './types.js'

const RESOURCE_NAME_RE = /^[a-z][a-z0-9_-]{0,63}$/
const FIELD_NAME_RE = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/
const VALID_OPERATOR_SET = new Set<string>(FILTER_OPERATORS)

const ownGet = <T>(record: Readonly<Record<string, T>>, key: string): T | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined

const toNullProtoFrozen = <T extends Readonly<Record<string, unknown>>>(source: T): T => {
  const copy = Object.create(null) as Record<string, unknown>
  for (const [key, value] of Object.entries(source)) {
    copy[key] = value
  }
  return Object.freeze(copy) as T
}

export class ProjectionConfigError extends Error {
  public readonly violations: readonly string[]

  public constructor(resource: string, violations: readonly string[]) {
    super(`Invalid projection config for "${resource}": ${violations.join('; ')}`)
    this.name = 'ProjectionConfigError'
    this.violations = violations
  }
}

export const defineProjectionConfig = <
  const TFields extends Readonly<Record<string, FieldProjectionSpec>>,
  const TIncludes extends Readonly<Record<string, IncludeProjectionSpec>> = Readonly<
    Record<string, never>
  >,
>(
  input: ProjectionConfigInput<TFields, TIncludes>,
): ProjectionConfig<TFields, TIncludes> => {
  const violations: string[] = []

  if (!RESOURCE_NAME_RE.test(input.resource)) {
    violations.push(`resource "${input.resource}" must match ${RESOURCE_NAME_RE.source}`)
  }

  const fieldNames = Object.keys(input.fields)
  if (fieldNames.length === 0) {
    violations.push('fields must declare at least one field')
  }

  const alwaysFields: (keyof TFields & string)[] = []
  for (const name of fieldNames) {
    if (!FIELD_NAME_RE.test(name)) {
      violations.push(
        `field "${name}" must be a simple identifier matching ${FIELD_NAME_RE.source}`,
      )
    }
    const spec = ownGet(input.fields, name)
    if (!spec) continue
    if (spec.always) {
      if (!spec.selectable) {
        violations.push(`field "${name}" is marked always:true but selectable:false`)
      }
      alwaysFields.push(name as keyof TFields & string)
    }
    if (spec.filter !== undefined) {
      if (spec.filter.operators.length === 0) {
        violations.push(`field "${name}" filter.operators must be non-empty`)
      }
      const seenOps = new Set<string>()
      for (const op of spec.filter.operators) {
        if (!VALID_OPERATOR_SET.has(op)) {
          violations.push(`field "${name}" declares unknown filter operator "${op}"`)
        }
        if (seenOps.has(op)) {
          violations.push(`field "${name}" declares duplicate filter operator "${op}"`)
        }
        seenOps.add(op)
      }
    }
  }

  if (input.defaultFields.length === 0) {
    violations.push('defaultFields must contain at least one selectable field')
  }
  const seenDefaults = new Set<string>()
  for (const name of input.defaultFields) {
    const spec = ownGet(input.fields, name)
    if (!spec) {
      violations.push(`defaultFields references undeclared field "${name}"`)
    } else if (!spec.selectable) {
      violations.push(`defaultFields references non-selectable field "${name}"`)
    }
    if (seenDefaults.has(name)) {
      violations.push(`defaultFields contains duplicate field "${name}"`)
    }
    seenDefaults.add(name)
  }

  if (input.defaultSort.length === 0) {
    violations.push(
      'defaultSort must contain at least one sortable field ending in a unique tie-breaker',
    )
  }
  const seenSort = new Set<string>()
  for (const clause of input.defaultSort) {
    const spec = ownGet(input.fields, clause.field)
    if (!spec) {
      violations.push(`defaultSort references undeclared field "${clause.field}"`)
    } else if (!spec.sortable) {
      violations.push(`defaultSort references non-sortable field "${clause.field}"`)
    }
    if (seenSort.has(clause.field)) {
      violations.push(`defaultSort contains duplicate field "${clause.field}"`)
    }
    seenSort.add(clause.field)
  }

  const lastSort = input.defaultSort[input.defaultSort.length - 1]
  if (lastSort !== undefined) {
    const lastSpec = ownGet(input.fields, lastSort.field)
    if (lastSpec !== undefined && !lastSpec.uniqueTieBreaker) {
      violations.push(
        `defaultSort must end in a field marked uniqueTieBreaker:true (got "${lastSort.field}")`,
      )
    }
  }

  const includes = (input.includes ?? {}) as TIncludes
  let maxDeclaredDepth = 1
  for (const [name, spec] of Object.entries(includes)) {
    if (!FIELD_NAME_RE.test(name)) {
      violations.push(`include "${name}" must be a simple identifier`)
    }
    if (!Number.isInteger(spec.maxDepth) || spec.maxDepth < 1) {
      violations.push(`include "${name}" maxDepth must be a positive integer`)
    } else if (spec.maxDepth > maxDeclaredDepth) {
      maxDeclaredDepth = spec.maxDepth
    }
    if (!Number.isInteger(spec.cost) || spec.cost < 1) {
      violations.push(`include "${name}" cost must be a positive integer`)
    }
    if (spec.maxItems !== undefined && (!Number.isInteger(spec.maxItems) || spec.maxItems < 1)) {
      violations.push(`include "${name}" maxItems must be a positive integer when declared`)
    }
  }

  if (!Number.isInteger(input.maxPageSize) || input.maxPageSize < 1 || input.maxPageSize > 1000) {
    violations.push('maxPageSize must be an integer between 1 and 1000')
  }
  const defaultPageSize = input.defaultPageSize ?? Math.min(25, input.maxPageSize)
  if (
    !Number.isInteger(defaultPageSize) ||
    defaultPageSize < 1 ||
    defaultPageSize > input.maxPageSize
  ) {
    violations.push('defaultPageSize must be a positive integer <= maxPageSize')
  }

  if (!Number.isInteger(input.maxIncludeCost) || input.maxIncludeCost < 0) {
    violations.push('maxIncludeCost must be a non-negative integer')
  }

  const maxIncludeDepth = input.maxIncludeDepth ?? maxDeclaredDepth
  if (!Number.isInteger(maxIncludeDepth) || maxIncludeDepth < 1) {
    violations.push('maxIncludeDepth must be a positive integer')
  }

  if (violations.length > 0 || lastSort === undefined) {
    throw new ProjectionConfigError(input.resource, violations)
  }

  return Object.freeze({
    queryModelVersion: QUERY_MODEL_VERSION,
    resource: input.resource,
    fields: toNullProtoFrozen(input.fields),
    includes: toNullProtoFrozen(includes),
    defaultFields: Object.freeze([...input.defaultFields]),
    alwaysFields: Object.freeze(alwaysFields),
    defaultSort: Object.freeze(input.defaultSort.map((s) => Object.freeze({ ...s }))),
    tieBreaker: Object.freeze({ ...lastSort }),
    maxPageSize: input.maxPageSize,
    defaultPageSize,
    maxIncludeCost: input.maxIncludeCost,
    maxIncludeDepth,
  })
}

export const describeProjectionMetadata = (
  config: AnyProjectionConfig,
): ProjectionResourceMetadata => {
  const selectableFields: string[] = []
  const sortableFields: string[] = []
  const filterableFields: Record<string, readonly FilterOperatorT[]> = {}

  for (const [name, spec] of Object.entries(config.fields)) {
    if (spec.selectable) selectableFields.push(name)
    if (spec.sortable) sortableFields.push(name)
    if (spec.filter !== undefined) {
      filterableFields[name] = [...spec.filter.operators]
    }
  }

  return Object.freeze({
    resource: config.resource,
    queryModelVersion: config.queryModelVersion,
    selectableFields: Object.freeze(selectableFields),
    alwaysFields: config.alwaysFields,
    defaultFields: config.defaultFields,
    filterableFields: Object.freeze(filterableFields),
    sortableFields: Object.freeze(sortableFields),
    defaultSort: config.defaultSort,
    tieBreaker: config.tieBreaker,
    includes: config.includes,
    maxPageSize: config.maxPageSize,
    defaultPageSize: config.defaultPageSize,
    maxIncludeCost: config.maxIncludeCost,
    maxIncludeDepth: config.maxIncludeDepth,
  })
}
