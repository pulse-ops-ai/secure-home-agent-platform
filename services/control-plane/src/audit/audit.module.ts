import { Module } from '@nestjs/common'

import { CONTROL_PLANE_TOKENS } from '../tokens.js'
import { InMemoryAuditPort } from './audit.port.js'

@Module({
  providers: [
    {
      provide: CONTROL_PLANE_TOKENS.auditPort,
      useFactory: () => new InMemoryAuditPort(),
    },
  ],
  exports: [CONTROL_PLANE_TOKENS.auditPort],
})
export class AuditModule {}
