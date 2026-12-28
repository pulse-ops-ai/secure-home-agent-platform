/**
 * Explicit DI tokens for the control-plane NestJS composition root.
 *
 * Using explicit Symbol tokens keeps module wiring decoupled from concrete
 * classes and remains compatible with strict ESM (`verbatimModuleSyntax`)
 * and `consistent-type-imports` under TypeScript 7.
 */
export const CONTROL_PLANE_TOKENS = Object.freeze({
  config: Symbol('CONTROL_PLANE_CONFIG'),
  logger: Symbol('CONTROL_PLANE_LOGGER'),
  contextStore: Symbol('CONTROL_PLANE_CONTEXT_STORE'),
  healthService: Symbol('CONTROL_PLANE_HEALTH_SERVICE'),
  auditPort: Symbol('CONTROL_PLANE_AUDIT_PORT'),
  authorizationPort: Symbol('CONTROL_PLANE_AUTHORIZATION_PORT'),
  householdAuthorizationPort: Symbol('CONTROL_PLANE_HOUSEHOLD_AUTHORIZATION_PORT'),
  identityBoundary: Symbol('CONTROL_PLANE_IDENTITY_BOUNDARY'),
  householdStateBoundary: Symbol('CONTROL_PLANE_HOUSEHOLD_STATE_BOUNDARY'),
})
