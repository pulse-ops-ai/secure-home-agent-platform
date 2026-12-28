/**
 * Operation contracts, operation catalog, read-only household operations, and
 * framework-neutral OpenAPI 3.1.0 schema projection (Issue #28, ADR-0012 §7/§9/§10).
 */
export { OperationCatalogError, defineOperationCatalog } from './catalog.js'
export type { CatalogOverview, OperationCatalog, OperationMetadataView } from './catalog.js'
export {
  OpenApiProjectionError,
  projectOpenApiDocument,
  validateProjectedOpenApiDocument,
} from './openapi-projection.js'
export type {
  OpenApiDocumentInfo,
  OpenApiJsonResponseObject,
  OpenApiMediaTypeObject,
  OpenApiOperationObject,
  OpenApiParameterObject,
  OpenApiProblemResponseObject,
  OpenApiResponseObject,
  OpenApiResponsesObject,
  ProjectedOpenApiDocument,
} from './openapi-projection.js'
export {
  CONFIRMATION_POSTURES,
  HTTP_METHODS,
  IDEMPOTENCY_CLASSES,
  OperationContractError,
  SIDE_EFFECT_CLASSES,
  defineOperation,
  extractPathParams,
  normalizePathTemplate,
  validateOperationContractInput,
  validateOperationInput,
  validateOperationResponse,
} from './operation.js'
export type {
  AnyOperationContract,
  AnyZodObject,
  ConfirmationPosture,
  HttpMethod,
  IdempotencyClass,
  OperationAuditSpec,
  OperationContract,
  OperationContractInput,
  OperationDegradedModeSpec,
  OperationInputValidationResult,
  OperationMcpSpec,
  OperationResponseValidationResult,
  RawOperationInput,
  ResolvedOperationQuery,
  SideEffectClass,
} from './operation.js'
export { GetSolarGeneration, SolarMeterParams } from './operations/energy-solar.js'
export type { SolarMeterParamsT } from './operations/energy-solar.js'
export {
  GarageDoorProjectionConfig,
  GarageDoorStateParams,
  GetGarageDoorState,
  HOUSEHOLD_OPERATION_CATALOG,
  HOUSEHOLD_READ_OPERATIONS,
} from './operations/garage-door.js'
export type { GarageDoorStateParamsT } from './operations/garage-door.js'
