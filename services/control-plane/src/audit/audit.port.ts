import { randomUUID } from 'node:crypto'
import { Injectable } from '@nestjs/common'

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
  readonly actor?: string
  readonly action?: string
  readonly resource?: string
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
    this.maxRecords = maxRecords > 0 ? maxRecords : DEFAULT_MAX_RECORDS
  }

  public record(entry: AuditRecordInput): Promise<AuditRecord> {
    const captured: AuditRecord = Object.freeze({
      ...entry,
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
