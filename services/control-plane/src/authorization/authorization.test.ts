import { describe, expect, it } from 'vitest'

import {
  type AuditPort,
  type AuditRecord,
  type AuditRecordInput,
  InMemoryAuditPort,
} from '../audit/index.js'
import { FailClosedAuthorizationPort, isPermit } from './authorization.port.js'

describe('FailClosedAuthorizationPort', () => {
  it('always denies fail-closed, names decidingControl and unavailableDependency, and audits the denial', async () => {
    const auditPort = new InMemoryAuditPort()
    const authz = new FailClosedAuthorizationPort(auditPort)

    expect(authz.configured).toBe(false)
    expect(authz.unresolvedDecisions).toEqual(['U1', 'U8', 'U9'])

    const decision = await authz.authorize({
      principal: { sub: 'member-1', type: 'human' },
      actor: 'browser',
      action: 'garage:read',
      resource: 'garage-door:north',
      sensitivity: 'household-sensitive',
      correlationId: 'corr-authz-1',
      causationId: 'cause-authz-1',
    })

    expect(isPermit(decision)).toBe(false)
    expect(decision.outcome).toBe('deny')
    expect(decision.decidingControl).toBe('authorization')
    if (decision.outcome === 'deny') {
      expect(decision.reasonCode).toBe('AUTHORIZATION_PDP_UNCONFIGURED')
      expect(decision.unavailableDependency).toBe('authorization-pdp')
    }

    const audited = auditPort.listRecent()
    expect(audited).toHaveLength(1)
    expect(audited[0]).toMatchObject({
      eventName: 'control_plane.authorization.denied',
      boundary: 'B5',
      outcome: 'deny',
      decidingControl: 'authorization',
      reasonCode: 'AUTHORIZATION_PDP_UNCONFIGURED',
      unavailableDependency: 'authorization-pdp',
      correlationId: 'corr-authz-1',
      causationId: 'cause-authz-1',
      principalSub: 'member-1',
      actor: 'browser',
      action: 'garage:read',
      resource: 'garage-door:north',
    })
  })

  it('propagates audit sink failures rather than silently dropping audit records', async () => {
    const failingAuditPort: AuditPort = {
      durability: 'ephemeral_bootstrap_memory',
      record(_entry: AuditRecordInput): Promise<AuditRecord> {
        return Promise.reject(new Error('audit buffer unavailable'))
      },
      listRecent(): readonly AuditRecord[] {
        return []
      },
    }
    const authz = new FailClosedAuthorizationPort(failingAuditPort)

    await expect(
      authz.authorize({
        principal: { sub: 'agent-1', type: 'agent' },
        actor: 'runner-sandbox',
        action: 'lock:unlock',
        resource: 'door:front',
        sensitivity: 'high-risk',
        correlationId: 'corr-authz-2',
      }),
    ).rejects.toThrow('audit buffer unavailable')
  })

  it('treats indeterminate and deny decisions as non-permit', () => {
    expect(
      isPermit({
        outcome: 'indeterminate',
        decidingControl: 'authorization',
        reasonCode: 'PDP_TIMEOUT',
        detail: 'timed out',
        unavailableDependency: 'authorization-pdp',
      }),
    ).toBe(false)
    expect(
      isPermit({
        outcome: 'permit',
        decidingControl: 'authorization',
        decisionId: 'dec-1',
        boundActionDigest: 'sha256:abc',
        expiresAt: new Date().toISOString(),
      }),
    ).toBe(true)
  })
})
