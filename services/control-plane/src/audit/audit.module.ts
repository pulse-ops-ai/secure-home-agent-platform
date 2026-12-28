import { Module } from '@nestjs/common'

import { CONTROL_PLANE_TOKENS } from '../tokens.js'
import { InMemoryAuditPort } from './audit.port.js'
import {
  BufferedHouseholdAuditSink,
  InMemoryAuditBuffer,
  InMemoryHouseholdAuditSink,
  type HouseholdAuditSink,
  type LocalAuditBuffer,
} from './audit-sink.js'

export const HOUSEHOLD_AUDIT_TOKENS = Object.freeze({
  primarySink: Symbol('CONTROL_PLANE_HOUSEHOLD_AUDIT_PRIMARY_SINK'),
  localBuffer: Symbol('CONTROL_PLANE_HOUSEHOLD_AUDIT_LOCAL_BUFFER'),
  sink: Symbol('CONTROL_PLANE_HOUSEHOLD_AUDIT_SINK'),
})

@Module({
  providers: [
    {
      provide: CONTROL_PLANE_TOKENS.auditPort,
      useFactory: (): InMemoryAuditPort => new InMemoryAuditPort(),
    },
    {
      provide: HOUSEHOLD_AUDIT_TOKENS.primarySink,
      useFactory: (): InMemoryHouseholdAuditSink => new InMemoryHouseholdAuditSink(),
    },
    {
      provide: HOUSEHOLD_AUDIT_TOKENS.localBuffer,
      useFactory: (): InMemoryAuditBuffer => new InMemoryAuditBuffer(),
    },
    {
      provide: HOUSEHOLD_AUDIT_TOKENS.sink,
      inject: [HOUSEHOLD_AUDIT_TOKENS.primarySink, HOUSEHOLD_AUDIT_TOKENS.localBuffer],
      useFactory: (
        primary: HouseholdAuditSink,
        buffer: LocalAuditBuffer,
      ): BufferedHouseholdAuditSink => new BufferedHouseholdAuditSink({ primary, buffer }),
    },
  ],
  exports: [
    CONTROL_PLANE_TOKENS.auditPort,
    HOUSEHOLD_AUDIT_TOKENS.primarySink,
    HOUSEHOLD_AUDIT_TOKENS.localBuffer,
    HOUSEHOLD_AUDIT_TOKENS.sink,
  ],
})
export class AuditModule {}
