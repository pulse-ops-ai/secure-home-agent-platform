import 'reflect-metadata'
import { type DynamicModule, Module } from '@nestjs/common'
import { type RequestContextStore, type StructuredLogger } from '@secure-home/logging'

import { AuditModule } from './audit/index.js'
import { AuthorizationModule } from './authorization/index.js'
import { ConfigModule, type ControlPlaneConfig } from './config/index.js'
import { EnergyApiModule } from './energy-api/index.js'
import { GarageApiModule } from './garage-api/index.js'
import { HealthModule } from './health/index.js'
import { HouseholdStateModule } from './household-state/index.js'
import { IdentityModule } from './identity/index.js'
import { LoggingModule } from './logging/index.js'

export interface ControlPlaneModuleOptions {
  readonly config: ControlPlaneConfig
  readonly logger: StructuredLogger
  readonly contextStore: RequestContextStore
}

/**
 * Root NestJS composition module for the household control plane (issue #26).
 *
 * Logical policy/authorization, audit, identity, household-state, governed API,
 * health, logging, and configuration boundaries remain separate modules so
 * future extraction is a deployment change rather than a rewrite (ADR-0012 §5).
 */
@Module({})
export class ControlPlaneModule {
  public static register(options: ControlPlaneModuleOptions): DynamicModule {
    return {
      module: ControlPlaneModule,
      imports: [
        ConfigModule.forRoot(options.config),
        LoggingModule.forRoot({
          logger: options.logger,
          contextStore: options.contextStore,
        }),
        AuditModule,
        AuthorizationModule,
        IdentityModule,
        HouseholdStateModule,
        HealthModule,
        GarageApiModule,
        EnergyApiModule,
      ],
    }
  }
}
