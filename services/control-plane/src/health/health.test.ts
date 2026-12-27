import { describe, expect, it } from 'vitest'

import { InMemoryAuditPort } from '../audit/index.js'
import { FailClosedAuthorizationPort } from '../authorization/index.js'
import { parseControlPlaneConfig } from '../config/index.js'
import { UnconfiguredHouseholdStateBoundary } from '../household-state/index.js'
import { UnconfiguredIdentityBoundary } from '../identity/index.js'
import { HealthService } from './health.service.js'

describe('HealthService', () => {
  function createHealthService(): HealthService {
    const config = parseControlPlaneConfig({ CONTROL_PLANE_ENV: 'test' })
    const auditPort = new InMemoryAuditPort()
    return new HealthService(
      config,
      new UnconfiguredIdentityBoundary(),
      new UnconfiguredHouseholdStateBoundary(),
      new FailClosedAuthorizationPort(auditPort),
      auditPort,
    )
  }

  it('starts in starting state where liveness is ok and readiness is not_ready', () => {
    const health = createHealthService()
    expect(health.getLifecycleState()).toBe('starting')

    const liveness = health.getLiveness()
    expect(liveness.status).toBe('ok')
    expect(liveness.lifecycleState).toBe('starting')

    const readiness = health.getReadiness()
    expect(readiness.status).toBe('not_ready')
    expect(readiness.checks).toEqual({ config: 'ok', lifecycle: 'unavailable' })
    expect(readiness.boundaries).toEqual({
      identity: 'unconfigured_placeholder',
      householdState: 'unconfigured_placeholder',
      authorization: 'fail_closed_placeholder',
      audit: 'ephemeral_bootstrap_memory',
    })
  })

  it('reports ready only in ready state and not_ready during draining and stopped', () => {
    const health = createHealthService()

    health.setLifecycleState('ready')
    expect(health.getReadiness().status).toBe('ready')
    expect(health.getReadiness().checks.lifecycle).toBe('ok')

    health.setLifecycleState('draining')
    expect(health.getReadiness().status).toBe('not_ready')
    expect(health.getReadiness().checks.lifecycle).toBe('unavailable')

    health.setLifecycleState('stopped')
    expect(health.getReadiness().status).toBe('not_ready')
  })
})
