import { describe, expect, it } from 'vitest'

import { UnconfiguredHouseholdStateBoundary } from './household-state.port.js'

describe('UnconfiguredHouseholdStateBoundary', () => {
  it('reports unconfigured placeholder status referencing #28, U10, and U11', () => {
    const boundary = new UnconfiguredHouseholdStateBoundary()
    expect(boundary.boundaryStatus()).toEqual({
      configured: false,
      mode: 'unconfigured_placeholder',
      blockedBy: ['#28', 'U10', 'U11'],
    })
  })

  it('refuses household state reads with unavailable rather than fabricating state', async () => {
    const boundary = new UnconfiguredHouseholdStateBoundary()
    const outcome = await boundary.readEntityState({
      resourceType: 'garage-door',
      resourceId: 'garage-main',
      correlationId: 'corr-state-1',
    })

    expect(outcome.outcome).toBe('unavailable')
    if (outcome.outcome === 'unavailable') {
      expect(outcome.reasonCode).toBe('HOUSEHOLD_STATE_BOUNDARY_NOT_CONFIGURED')
      expect(outcome.blockedBy).toEqual(['#28', 'U10', 'U11'])
    }
  })
})
