/**
 * Framework- and storage-neutral projection configuration and Query AST types
 * (Issue #28, ADR-0012 §12; zero SQL or ORM constructs per U11).
 */
import { z } from 'zod'
import {
  CountMode,
  OpaqueCursor,
  type CountModeT,
  type OpaqueCursorT,
  type ResourceSensitivityT,
} from '@secure-home/contracts'

export const QUERY_MODEL_VERSION = '1.0.0' as const

export const FILTER_OPERATORS = [
  'eq',
  'neq',
  'in',
  'lt',
  'lte',
  'gt',
  'gte',
  'between',
  'contains',
] as const

export const FilterOperator = z.enum(FILTER_OPERATORS).meta({
  id: 'QueryFilterOperator',
  title: 'Query filter operator',
  description: 'Closed vocabulary of storage-neutral filter operators allowed in a Query AST.',
  examples: ['eq', 'in', 'between'],
})

export const SORT_DIRECTIONS = ['asc', 'desc'] as const

export const SortDirection = z.enum(SORT_DIRECTIONS).meta({
  id: 'QuerySortDirection',
  title: 'Query sort direction',
  description: 'Sort ordering direction.',
  examples: ['asc', 'desc'],
})

export type FilterOperatorT = z.infer<typeof FilterOperator>
export type SortDirectionT = z.infer<typeof SortDirection>
export type FieldValueType = 'string' | 'number' | 'boolean' | 'iso_datetime'
export type QueryScalarValue = string | number | boolean
export type QueryFilterValue = QueryScalarValue | readonly QueryScalarValue[]

export interface FieldFilterSpec {
  readonly operators: readonly FilterOperatorT[]
  readonly valueType?: FieldValueType
}

export interface FieldProjectionSpec {
  readonly selectable: boolean
  readonly always?: boolean
  readonly filter?: FieldFilterSpec
  readonly sortable?: boolean
  readonly uniqueTieBreaker?: boolean
  readonly sensitivity?: ResourceSensitivityT
  readonly description?: string
}

export interface IncludeProjectionSpec {
  readonly maxDepth: number
  readonly cost: number
  readonly maxItems?: number
  readonly description?: string
}

export interface SortClause<TField extends string = string> {
  readonly field: TField
  readonly direction: SortDirectionT
}

export interface ProjectionConfigInput<
  TFields extends Readonly<Record<string, FieldProjectionSpec>> = Readonly<
    Record<string, FieldProjectionSpec>
  >,
  TIncludes extends Readonly<Record<string, IncludeProjectionSpec>> = Readonly<
    Record<string, IncludeProjectionSpec>
  >,
> {
  readonly resource: string
  readonly fields: TFields
  readonly includes?: TIncludes
  readonly defaultFields: readonly (keyof TFields & string)[]
  readonly defaultSort: readonly SortClause<keyof TFields & string>[]
  readonly maxPageSize: number
  readonly defaultPageSize?: number
  readonly maxIncludeCost: number
  readonly maxIncludeDepth?: number
}

export interface ProjectionConfig<
  TFields extends Readonly<Record<string, FieldProjectionSpec>> = Readonly<
    Record<string, FieldProjectionSpec>
  >,
  TIncludes extends Readonly<Record<string, IncludeProjectionSpec>> = Readonly<
    Record<string, IncludeProjectionSpec>
  >,
> {
  readonly queryModelVersion: typeof QUERY_MODEL_VERSION
  readonly resource: string
  readonly fields: TFields
  readonly includes: TIncludes
  readonly defaultFields: readonly (keyof TFields & string)[]
  readonly alwaysFields: readonly (keyof TFields & string)[]
  readonly defaultSort: readonly SortClause<keyof TFields & string>[]
  readonly tieBreaker: SortClause<keyof TFields & string>
  readonly maxPageSize: number
  readonly defaultPageSize: number
  readonly maxIncludeCost: number
  readonly maxIncludeDepth: number
}

export interface AnyProjectionConfig {
  readonly queryModelVersion: typeof QUERY_MODEL_VERSION
  readonly resource: string
  readonly fields: Readonly<Record<string, FieldProjectionSpec>>
  readonly includes: Readonly<Record<string, IncludeProjectionSpec>>
  readonly defaultFields: readonly string[]
  readonly alwaysFields: readonly string[]
  readonly defaultSort: readonly SortClause[]
  readonly tieBreaker: SortClause
  readonly maxPageSize: number
  readonly defaultPageSize: number
  readonly maxIncludeCost: number
  readonly maxIncludeDepth: number
}

export interface ValidatedFilterClause {
  readonly field: string
  readonly operator: FilterOperatorT
  readonly value: QueryFilterValue
}

export interface ValidatedIncludeClause {
  readonly name: string
  readonly depth: number
  readonly cost: number
  readonly limit?: number
}

export interface ValidatedQueryAst {
  readonly queryModelVersion: typeof QUERY_MODEL_VERSION
  readonly resource: string
  readonly fields: readonly string[]
  readonly filters: readonly ValidatedFilterClause[]
  readonly sort: readonly SortClause[]
  readonly defaultSortApplied: boolean
  readonly includes: readonly ValidatedIncludeClause[]
  readonly totalIncludeCost: number
  readonly pageSize: number
  readonly cursor?: OpaqueCursorT
  readonly countMode: CountModeT
}

export interface QueryValidationError {
  readonly path: string
  readonly code: string
  readonly message: string
}

export type QueryValidationResult =
  | { readonly ok: true; readonly ast: ValidatedQueryAst }
  | { readonly ok: false; readonly errors: readonly QueryValidationError[] }

export interface ProjectionResourceMetadata {
  readonly resource: string
  readonly queryModelVersion: typeof QUERY_MODEL_VERSION
  readonly selectableFields: readonly string[]
  readonly alwaysFields: readonly string[]
  readonly defaultFields: readonly string[]
  readonly filterableFields: Readonly<Record<string, readonly FilterOperatorT[]>>
  readonly sortableFields: readonly string[]
  readonly defaultSort: readonly SortClause[]
  readonly tieBreaker: SortClause
  readonly includes: Readonly<Record<string, IncludeProjectionSpec>>
  readonly maxPageSize: number
  readonly defaultPageSize: number
  readonly maxIncludeCost: number
  readonly maxIncludeDepth: number
}

export const QueryScalarSchema = z.union([z.string(), z.number().finite(), z.boolean()])

export const RawFilterInputSchema = z.strictObject({
  field: z.string().min(1),
  operator: z.string().min(1),
  value: z.union([QueryScalarSchema, z.array(QueryScalarSchema)]),
})

export const RawSortInputSchema = z.strictObject({
  field: z.string().min(1),
  direction: SortDirection,
})

export const RawIncludeInputSchema = z.strictObject({
  name: z.string().min(1),
  depth: z.int().positive().optional(),
  limit: z.int().positive().optional(),
})

export const RawQueryAstInputSchema = z.strictObject({
  fields: z.array(z.string().min(1)).optional(),
  filters: z.array(RawFilterInputSchema).optional(),
  sort: z.array(RawSortInputSchema).optional(),
  includes: z.array(RawIncludeInputSchema).optional(),
  pageSize: z.int().optional(),
  cursor: OpaqueCursor.optional(),
  countMode: CountMode.optional(),
})
