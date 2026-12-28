import { Injectable } from '@nestjs/common'

import { type HaConnectionState } from '../home-assistant/index.js'

export interface HouseholdStateReadRequest {
  readonly resourceType: string
  readonly resourceId: string
  readonly correlationId: string
}

export interface HouseholdStateUnavailableOutcome {
  readonly outcome: 'unavailable'
  readonly reasonCode: string
  readonly detail: string
  readonly blockedBy: readonly string[]
}

export interface HouseholdStateUnknownOutcome {
  readonly outcome: 'unknown'
  readonly reasonCode: string
  readonly observedAt: string
}

export interface HouseholdStateResolvedOutcome {
  readonly outcome: 'resolved'
  readonly resourceType: string
  readonly resourceId: string
  readonly observedAt: string
  readonly freshness: 'fresh' | 'stale'
  readonly attributes: Readonly<Record<string, unknown>>
}

export interface HouseholdStateAmbiguousOutcome {
  readonly outcome: 'ambiguous'
  readonly reasonCode: string
  readonly detail: string
  readonly evaluatedAt: string
  readonly candidates: readonly string[]
}

export interface HouseholdStateNotFoundOutcome {
  readonly outcome: 'not_found'
  readonly reasonCode: string
  readonly detail: string
}

export type HouseholdStateReadOutcome =
  | HouseholdStateResolvedOutcome
  | HouseholdStateUnknownOutcome
  | HouseholdStateUnavailableOutcome
  | HouseholdStateAmbiguousOutcome
  | HouseholdStateNotFoundOutcome

export interface UnconfiguredHouseholdStateBoundaryStatus {
  readonly configured: false
  readonly mode: 'unconfigured_placeholder'
  readonly blockedBy: readonly string[]
}

export interface ConfiguredHouseholdStateBoundaryStatus {
  readonly configured: true
  readonly mode: 'topology_backed_readonly'
  readonly healthy: boolean
  readonly connectionState: HaConnectionState
  readonly adapterDependency: string
}

export type HouseholdStateBoundaryStatus =
  UnconfiguredHouseholdStateBoundaryStatus | ConfiguredHouseholdStateBoundaryStatus

/**
 * Read-only household-state boundary port (issue #26, issue #31).
 *
 * Isolates household state retrieval behind a typed port so the bootstrap
 * shell contains zero Home Assistant client code, zero credentials, and zero
 * persistence schemas (contracts in #28, HA credentials U10, persistence U11).
 */
export interface HouseholdStateBoundaryPort {
  boundaryStatus(): HouseholdStateBoundaryStatus
  readEntityState(request: HouseholdStateReadRequest): Promise<HouseholdStateReadOutcome>
}

/**
 * Honest bootstrap placeholder: refuses state reads with `unavailable` rather
 * than returning fabricated device positions or contacting Home Assistant.
 */
@Injectable()
export class UnconfiguredHouseholdStateBoundary implements HouseholdStateBoundaryPort {
  private readonly blockers: readonly string[] = Object.freeze(['#28', 'U10', 'U11'])

  public boundaryStatus(): UnconfiguredHouseholdStateBoundaryStatus {
    return Object.freeze({
      configured: false,
      mode: 'unconfigured_placeholder',
      blockedBy: this.blockers,
    })
  }

  public readEntityState(_request: HouseholdStateReadRequest): Promise<HouseholdStateReadOutcome> {
    return Promise.resolve(
      Object.freeze({
        outcome: 'unavailable',
        reasonCode: 'HOUSEHOLD_STATE_BOUNDARY_NOT_CONFIGURED',
        detail:
          'Household-state boundary is not configured in the bootstrap shell (contracts in #28; HA strategy U10; persistence U11); refusing rather than fabricating state.',
        blockedBy: this.blockers,
      }),
    )
  }
}
