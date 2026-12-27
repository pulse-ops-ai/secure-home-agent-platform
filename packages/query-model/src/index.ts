/**
 * Projection configuration and fail-closed validated Query AST
 * (Issue #28, ADR-0012 §12; zero SQL or ORM constructs per U11).
 */
export {
  ProjectionConfigError,
  defineProjectionConfig,
  describeProjectionMetadata,
} from './projection.js'
export {
  QueryValidationException,
  createQueryInputSchema,
  parseQueryAst,
  validateQueryAst,
} from './query-ast.js'
export {
  FILTER_OPERATORS,
  FilterOperator,
  QUERY_MODEL_VERSION,
  QueryScalarSchema,
  RawFilterInputSchema,
  RawIncludeInputSchema,
  RawQueryAstInputSchema,
  RawSortInputSchema,
  SORT_DIRECTIONS,
  SortDirection,
} from './types.js'
export type {
  AnyProjectionConfig,
  FieldFilterSpec,
  FieldProjectionSpec,
  FieldValueType,
  FilterOperatorT,
  IncludeProjectionSpec,
  ProjectionConfig,
  ProjectionConfigInput,
  ProjectionResourceMetadata,
  QueryFilterValue,
  QueryScalarValue,
  QueryValidationError,
  QueryValidationResult,
  SortClause,
  SortDirectionT,
  ValidatedFilterClause,
  ValidatedIncludeClause,
  ValidatedQueryAst,
} from './types.js'
