import { Injectable } from '@nestjs/common'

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

export type HouseholdStateReadOutcome =
  HouseholdStateResolvedOutcome | HouseholdStateUnknownOutcome | HouseholdStateUnavailableOutcome

export interface HouseholdStateBoundaryStatus {
  readonly configured: false
  readonly mode: 'unconfigured_placeholder'
  readonly blockedBy: readonly string[]
}

/**
 * Read-only household-state boundary port (issue #26).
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

  public boundaryStatus(): HouseholdStateBoundaryStatus {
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
