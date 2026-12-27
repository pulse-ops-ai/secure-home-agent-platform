import { randomUUID } from 'node:crypto'
import { Injectable } from '@nestjs/common'

import { type ActorAttribution, type PrincipalType } from '../identity/index.js'

export type AuditOutcome = 'permit' | 'deny' | 'binding_failure' | 'indeterminate' | 'unavailable'

export type AuditDurability = 'ephemeral_bootstrap_memory'

export interface AuditRecordInput {
  readonly eventName: string
  readonly boundary: string
  readonly outcome: AuditOutcome
  readonly decidingControl: string
  readonly reasonCode: string
  readonly correlationId: string
  readonly causationId?: string
  readonly principalSub?: string
  readonly principalType?: PrincipalType
  readonly actor?: ActorAttribution
  readonly action?: string
  readonly resource?: string
  readonly sensitivity?: string
  readonly unavailableDependency?: string
  readonly detail?: string
}

export interface AuditRecord extends AuditRecordInput {
  readonly eventId: string
  readonly occurredAt: string
  readonly durability: AuditDurability
}

/**
 * Audit is a separate contract from logging (ADR-0004, ADR-0012 §14).
 *
 * Losing a log line is tolerable; silently dropping an audit record for a
 * sensitive decision is not. Durable persistence awaits U11; this port
 * isolates callers so durable storage lands behind the same interface.
 */
export interface AuditPort {
  readonly durability: AuditDurability
  record(entry: AuditRecordInput): Promise<AuditRecord>
  listRecent(limit?: number): readonly AuditRecord[]
}

const DEFAULT_MAX_RECORDS = 1000

function freezeActor(actor: ActorAttribution): ActorAttribution {
  return actor.kind === 'delegated'
    ? Object.freeze({ kind: 'delegated', sub: actor.sub })
    : Object.freeze({ kind: 'autonomous' })
}

/**
 * Ephemeral in-memory bootstrap implementation of `AuditPort`.
 *
 * Explicitly non-durable (`ephemeral_bootstrap_memory`) so the bootstrap shell
 * never pretends to satisfy U11 persistence.
 */
@Injectable()
export class InMemoryAuditPort implements AuditPort {
  public readonly durability: AuditDurability = 'ephemeral_bootstrap_memory'
  private readonly maxRecords: number
  private readonly records: AuditRecord[] = []

  public constructor(maxRecords: number = DEFAULT_MAX_RECORDS) {
    this.maxRecords =
      Number.isSafeInteger(maxRecords) && maxRecords > 0 ? maxRecords : DEFAULT_MAX_RECORDS
  }

  public record(entry: AuditRecordInput): Promise<AuditRecord> {
    // Pick only declared AuditRecordInput fields so callers cannot smuggle
    // arbitrary payloads, request bodies, or credentials into audit records.
    const captured: AuditRecord = Object.freeze({
      eventName: entry.eventName,
      boundary: entry.boundary,
      outcome: entry.outcome,
      decidingControl: entry.decidingControl,
      reasonCode: entry.reasonCode,
      correlationId: entry.correlationId,
      ...(entry.causationId !== undefined ? { causationId: entry.causationId } : {}),
      ...(entry.principalSub !== undefined ? { principalSub: entry.principalSub } : {}),
      ...(entry.principalType !== undefined ? { principalType: entry.principalType } : {}),
      ...(entry.actor !== undefined ? { actor: freezeActor(entry.actor) } : {}),
      ...(entry.action !== undefined ? { action: entry.action } : {}),
      ...(entry.resource !== undefined ? { resource: entry.resource } : {}),
      ...(entry.sensitivity !== undefined ? { sensitivity: entry.sensitivity } : {}),
      ...(entry.unavailableDependency !== undefined
        ? { unavailableDependency: entry.unavailableDependency }
        : {}),
      ...(entry.detail !== undefined ? { detail: entry.detail } : {}),
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      durability: this.durability,
    })
    this.records.push(captured)
    if (this.records.length > this.maxRecords) {
      this.records.shift()
    }
    return Promise.resolve(captured)
  }

  public listRecent(limit?: number): readonly AuditRecord[] {
    if (limit === undefined || limit >= this.records.length) {
      return [...this.records]
    }
    if (limit <= 0) {
      return []
    }
    return this.records.slice(-limit)
  }
}
