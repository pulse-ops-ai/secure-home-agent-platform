/**
 * Default fail-closed `EnergyApiModule` mounted in `ControlPlaneModule`.
 * Uses `UnconfiguredIdentityBoundary`, `FailClosedHouseholdAuthorizationPort`,
 * `UnconfiguredEnergyTelemetryBoundary`, and `AuditModule` with ZERO live
 * network sockets opened until configured.
 */
import 'reflect-metadata'
import { Module } from '@nestjs/common'

import { AuditModule, HouseholdAuditEventFactory } from '../audit/index.js'
import { AuthorizationModule } from '../authorization/index.js'
import { GarageApiAuditTraceRegistry } from '../garage-api/tokens.js'
import { IdentityModule } from '../identity/index.js'
import { SolarGenerationApiService } from './solar-generation-api.service.js'
import { SolarGenerationController } from './solar-generation.controller.js'
import { ENERGY_API_TOKENS, UnconfiguredEnergyTelemetryBoundary } from './tokens.js'

@Module({
  imports: [AuditModule, AuthorizationModule, IdentityModule],
  controllers: [SolarGenerationController],
  providers: [
    {
      provide: ENERGY_API_TOKENS.energyTelemetryBoundary,
      useFactory: (): UnconfiguredEnergyTelemetryBoundary =>
        new UnconfiguredEnergyTelemetryBoundary(),
    },
    {
      provide: ENERGY_API_TOKENS.traceRegistry,
      useFactory: (): GarageApiAuditTraceRegistry => new GarageApiAuditTraceRegistry(),
    },
    {
      provide: ENERGY_API_TOKENS.auditEventFactory,
      useFactory: (): HouseholdAuditEventFactory => new HouseholdAuditEventFactory(),
    },
    SolarGenerationApiService,
  ],
  exports: [ENERGY_API_TOKENS.energyTelemetryBoundary, SolarGenerationApiService],
})
export class EnergyApiModule {}
