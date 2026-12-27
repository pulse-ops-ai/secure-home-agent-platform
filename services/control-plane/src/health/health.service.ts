import { Inject, Injectable } from '@nestjs/common'

import { type AuditPort } from '../audit/index.js'
import { type AuthorizationPort } from '../authorization/index.js'
import { type ControlPlaneConfig } from '../config/index.js'
import { type HouseholdStateBoundaryPort } from '../household-state/index.js'
import { type IdentityBoundaryPort } from '../identity/index.js'
import { CONTROL_PLANE_TOKENS } from '../tokens.js'
import { type LifecycleState, type LivenessReport, type ReadinessReport } from './health.types.js'

@Injectable()
export class HealthService {
  private state: LifecycleState = 'starting'
  private readonly config: ControlPlaneConfig
  private readonly identityBoundary: IdentityBoundaryPort
  private readonly householdStateBoundary: HouseholdStateBoundaryPort
  private readonly authorizationPort: AuthorizationPort
  private readonly auditPort: AuditPort

  public constructor(
    @Inject(CONTROL_PLANE_TOKENS.config) config: ControlPlaneConfig,
    @Inject(CONTROL_PLANE_TOKENS.identityBoundary) identityBoundary: IdentityBoundaryPort,
    @Inject(CONTROL_PLANE_TOKENS.householdStateBoundary)
    householdStateBoundary: HouseholdStateBoundaryPort,
    @Inject(CONTROL_PLANE_TOKENS.authorizationPort) authorizationPort: AuthorizationPort,
    @Inject(CONTROL_PLANE_TOKENS.auditPort) auditPort: AuditPort,
  ) {
    this.config = config
    this.identityBoundary = identityBoundary
    this.householdStateBoundary = householdStateBoundary
    this.authorizationPort = authorizationPort
    this.auditPort = auditPort
  }

  public getLifecycleState(): LifecycleState {
    return this.state
  }

  public setLifecycleState(next: LifecycleState): void {
    this.state = next
  }

  public getLiveness(): LivenessReport {
    return {
      status: 'ok',
      service: this.config.serviceName,
      environment: this.config.environment,
      lifecycleState: this.state,
      timestamp: new Date().toISOString(),
    }
  }

  public getReadiness(): ReadinessReport {
    const lifecycleReady = this.state === 'ready'
    const identityStatus = this.identityBoundary.boundaryStatus()
    const householdStatus = this.householdStateBoundary.boundaryStatus()

    return {
      status: lifecycleReady ? 'ready' : 'not_ready',
      service: this.config.serviceName,
      lifecycleState: this.state,
      checks: {
        config: 'ok',
        lifecycle: lifecycleReady ? 'ok' : 'unavailable',
      },
      boundaries: {
        identity: identityStatus.mode,
        householdState: householdStatus.mode,
        authorization: this.authorizationPort.configured ? 'configured' : 'fail_closed_placeholder',
        audit: this.auditPort.durability,
      },
      timestamp: new Date().toISOString(),
    }
  }
}
