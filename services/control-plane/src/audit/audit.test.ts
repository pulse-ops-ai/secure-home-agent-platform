import { describe, expect, it } from 'vitest'

import { type AuditRecordInput, InMemoryAuditPort } from './audit.port.js'

describe('InMemoryAuditPort', () => {
  it('records structured audit entries with UTC timestamps, ADR-0004 attribution, and explicit ephemeral durability', async () => {
    const port = new InMemoryAuditPort()
    expect(port.durability).toBe('ephemeral_bootstrap_memory')

    const record = await port.record({
      eventName: 'control_plane.authorization.denied',
      boundary: 'B5',
      outcome: 'deny',
      decidingControl: 'authorization',
      reasonCode: 'AUTHORIZATION_PDP_UNCONFIGURED',
      unavailableDependency: 'authorization-pdp',
      correlationId: 'corr-audit-1',
      principalSub: 'user-1',
      principalType: 'user',
      actor: { kind: 'delegated', sub: 'user-1' },
      action: 'garage:read',
      resource: 'door:garage-main',
      sensitivity: 'household-sensitive',
    })

    expect(record.eventId).toMatch(/^[0-9a-f-]{36}$/)
    expect(Number.isNaN(Date.parse(record.occurredAt))).toBe(false)
    expect(record.durability).toBe('ephemeral_bootstrap_memory')
    expect(record.principalType).toBe('user')
    expect(record.actor).toEqual({ kind: 'delegated', sub: 'user-1' })
    expect(port.listRecent()).toHaveLength(1)
    expect(port.listRecent()[0]).toEqual(record)
  })

  it('enforces bounded in-memory retention and rejects non-safe-integer limits like Infinity', async () => {
    const port = new InMemoryAuditPort(2)
    await port.record({
      eventName: 'e1',
      boundary: 'B5',
      outcome: 'deny',
      decidingControl: 'authorization',
      reasonCode: 'R1',
      correlationId: 'c1',
    })
    await port.record({
      eventName: 'e2',
      boundary: 'B5',
      outcome: 'deny',
      decidingControl: 'authorization',
      reasonCode: 'R2',
      correlationId: 'c2',
    })
    await port.record({
      eventName: 'e3',
      boundary: 'B5',
      outcome: 'deny',
      decidingControl: 'authorization',
      reasonCode: 'R3',
      correlationId: 'c3',
    })

    expect(port.listRecent().map((r) => r.eventName)).toEqual(['e2', 'e3'])
    expect(port.listRecent(1).map((r) => r.eventName)).toEqual(['e3'])
    expect(port.listRecent(0)).toEqual([])

    // Non-finite maxRecords falls back to finite default (1000) rather than growing unboundedly
    const bounded = new InMemoryAuditPort(Number.POSITIVE_INFINITY)
    for (let i = 0; i < 1005; i += 1) {
      await bounded.record({
        eventName: `ev-${String(i)}`,
        boundary: 'B5',
        outcome: 'deny',
        decidingControl: 'authorization',
        reasonCode: 'R',
        correlationId: `c-${String(i)}`,
      })
    }
    expect(bounded.listRecent()).toHaveLength(1000)
  })

  it('strips undeclared properties passed via type cast so payloads cannot leak into audit records', async () => {
    const port = new InMemoryAuditPort()
    const widened = {
      eventName: 'control_plane.authorization.denied',
      boundary: 'B5',
      outcome: 'deny',
      decidingControl: 'authorization',
      reasonCode: 'R1',
      correlationId: 'corr-strip',
      rawRequestBody: 'must-never-be-captured',
    } as unknown as AuditRecordInput

    const captured = await port.record(widened)
    expect('rawRequestBody' in captured).toBe(false)
  })
})
