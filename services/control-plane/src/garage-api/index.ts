/**
 * Governed read-only `GET /v1/garage/doors/{doorId}/state` product API module
 * (GitHub Issue #35, ADR-0004, ADR-0005, ADR-0008, ADR-0009, ADR-0012).
 */
export {
  buildGovernedGarageApiWiring,
  createGovernedControlPlaneApp,
  GarageApiModule,
  startGovernedControlPlane,
  type CreateGovernedControlPlaneOptions,
  type GovernedAuditOptions,
  type GovernedAuthorizationOption,
  type GovernedControlPlaneRuntime,
  type GovernedGarageApiOptions,
  type GovernedGarageApiWiring,
  type RunningGovernedControlPlane,
} from './garage-api.module.js'
export {
  GarageDoorApiService,
  type HandleGetGarageDoorStateInput,
  type HandleGetGarageDoorStateResult,
} from './garage-door-api.service.js'
export { GarageDoorController } from './garage-door.controller.js'
export {
  createGovernedDemoTopology,
  formatGarageHttpDemoReport,
  runGarageHttpOfflineDemo,
  type GarageHttpDemoScenarioRecord,
  type GarageHttpOfflineDemoReport,
} from './garage-http-demo.js'
export {
  CountingGarageDoorSubstrateReader,
  createGarageApiAuthorizationAuditRecorder,
  GARAGE_API_TOKENS,
  GarageApiAuditTraceRegistry,
  GarageApiProblemException,
  type CreateGarageApiAuthorizationAuditRecorderOptions,
  type RequestAuditTraceRegistration,
  type SubstrateReadMetricsSnapshot,
} from './tokens.js'
