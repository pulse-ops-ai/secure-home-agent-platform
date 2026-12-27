/**
 * Household control plane service (ADR-0012 §5, issue #26).
 *
 * Side-effect-free public surface: importing this module registers no signal
 * handlers and binds no network listener. Executable local startup lives in
 * `dist/main.js` (`pnpm --filter @secure-home/control-plane run start`).
 */

export { ControlPlaneModule, type ControlPlaneModuleOptions } from './app.module.js'
export {
  AuditModule,
  InMemoryAuditPort,
  type AuditDurability,
  type AuditOutcome,
  type AuditPort,
  type AuditRecord,
  type AuditRecordInput,
} from './audit/index.js'
export {
  AuthorizationModule,
  FailClosedAuthorizationPort,
  isPermit,
  type AuthorizationDecision,
  type AuthorizationDecisionRequest,
  type AuthorizationPort,
  type AuthorizationPrincipal,
  type AuthorizationSensitivity,
  type DenyAuthorizationDecision,
  type IndeterminateAuthorizationDecision,
  type PermitAuthorizationDecision,
} from './authorization/index.js'
export {
  attachSignalHandlers,
  createControlPlaneApp,
  startControlPlane,
  type ControlPlaneRuntime,
  type CreateControlPlaneOptions,
  type RunningControlPlane,
  type SignalHandlerOptions,
} from './bootstrap.js'
export {
  ConfigModule,
  ConfigurationValidationError,
  CONTROL_PLANE_ENV_KEYS,
  CONTROL_PLANE_ENV_PREFIX,
  CONTROL_PLANE_ENVIRONMENTS,
  ControlPlaneConfigSchema,
  parseControlPlaneConfig,
  type ConfigurationIssue,
  type ControlPlaneConfig,
  type ControlPlaneEnvironment,
} from './config/index.js'
export {
  HealthController,
  HealthModule,
  HealthService,
  type BoundaryReadinessSummary,
  type CheckStatus,
  type LifecycleState,
  type LivenessReport,
  type ReadinessReport,
} from './health/index.js'
export {
  HouseholdStateModule,
  UnconfiguredHouseholdStateBoundary,
  type HouseholdStateBoundaryPort,
  type HouseholdStateBoundaryStatus,
  type HouseholdStateReadOutcome,
  type HouseholdStateReadRequest,
  type HouseholdStateResolvedOutcome,
  type HouseholdStateUnavailableOutcome,
  type HouseholdStateUnknownOutcome,
} from './household-state/index.js'
export {
  ProblemDetailsFilter,
  registerRequestContextHooks,
  sanitizeCorrelationHeader,
  stripQueryString,
  type FastifyHookTarget,
  type ProblemDetails,
} from './http/index.js'
export {
  IdentityModule,
  UnconfiguredIdentityBoundary,
  type ActorAttribution,
  type AuthenticatedIdentityOutcome,
  type IdentityBoundaryPort,
  type IdentityBoundaryStatus,
  type IdentityVerificationInput,
  type IdentityVerificationOutcome,
  type PrincipalType,
  type UnauthenticatedIdentityOutcome,
} from './identity/index.js'
export { LoggingModule, NestStructuredLogger, type LoggingModuleOptions } from './logging/index.js'
export { CONTROL_PLANE_TOKENS } from './tokens.js'
