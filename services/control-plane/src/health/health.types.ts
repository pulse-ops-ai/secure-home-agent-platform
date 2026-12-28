import { type IdentityBoundaryStatus } from '../identity/index.js'

export type LifecycleState = 'starting' | 'ready' | 'draining' | 'stopped'

export type CheckStatus = 'ok' | 'unavailable'

export interface LivenessReport {
  readonly status: 'ok'
  readonly service: string
  readonly environment: string
  readonly lifecycleState: LifecycleState
  readonly timestamp: string
}

export interface BoundaryReadinessSummary {
  readonly identity: IdentityBoundaryStatus['mode']
  readonly householdState: 'unconfigured_placeholder' | 'topology_backed_readonly'
  readonly authorization: 'configured' | 'fail_closed_placeholder'
  readonly audit: 'ephemeral_bootstrap_memory'
}

export interface ReadinessReport {
  readonly status: 'ready' | 'not_ready'
  readonly service: string
  readonly lifecycleState: LifecycleState
  readonly checks: {
    readonly config: CheckStatus
    readonly lifecycle: CheckStatus
  }
  readonly boundaries: BoundaryReadinessSummary
  readonly timestamp: string
}
