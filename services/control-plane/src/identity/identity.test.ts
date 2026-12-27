import { describe, expect, it } from 'vitest'

import { UnconfiguredIdentityBoundary } from './identity.port.js'

describe('UnconfiguredIdentityBoundary', () => {
  it('reports unconfigured status tied to unresolved decisions U2 and U3', () => {
    const identity = new UnconfiguredIdentityBoundary()
    expect(identity.boundaryStatus()).toEqual({
      configured: false,
      mode: 'unconfigured_placeholder',
      unresolvedDecisions: ['U2', 'U3'],
    })
  })

  it('fails closed even when spoofed edge headers or loopback source address are presented', async () => {
    const identity = new UnconfiguredIdentityBoundary()
    const result = await identity.verifyCallerIdentity({
      headers: {
        authorization: 'Bearer spoofed-token',
        'x-platform-edge-sub': 'owner@household.local',
        'x-forwarded-for': '127.0.0.1',
      },
      remoteAddress: '127.0.0.1',
      correlationId: 'corr-id-1',
    })

    expect(result.outcome).toBe('unauthenticated')
    if (result.outcome === 'unauthenticated') {
      expect(result.boundary).toBe('B3')
      expect(result.reasonCode).toBe('IDENTITY_BOUNDARY_NOT_CONFIGURED')
      expect(result.unresolvedDecisions).toEqual(['U2', 'U3'])
    }
  })
})
