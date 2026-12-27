import { Module } from '@nestjs/common'

import { AuditModule } from '../audit/index.js'
import { AuthorizationModule } from '../authorization/index.js'
import { HouseholdStateModule } from '../household-state/index.js'
import { IdentityModule } from '../identity/index.js'
import { CONTROL_PLANE_TOKENS } from '../tokens.js'
import { HealthController } from './health.controller.js'
import { HealthService } from './health.service.js'

@Module({
  imports: [AuditModule, AuthorizationModule, IdentityModule, HouseholdStateModule],
  controllers: [HealthController],
  providers: [
    HealthService,
    {
      provide: CONTROL_PLANE_TOKENS.healthService,
      useExisting: HealthService,
    },
  ],
  exports: [CONTROL_PLANE_TOKENS.healthService],
})
export class HealthModule {}
