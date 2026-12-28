import { type DynamicModule, Module } from '@nestjs/common'
import { type StructuredLogger } from '@secure-home/logging'

import { CONTROL_PLANE_TOKENS } from '../tokens.js'
import { UnconfiguredIdentityBoundary } from './identity.port.js'
import {
  CallerAuthGuard,
  VerifiedIdentityBoundary,
  type VerifiedIdentityBoundaryOptions,
} from './verified-identity.boundary.js'

/**
 * Default identity module preserves fail-closed bootstrap posture
 * (`UnconfiguredIdentityBoundary`) until an explicit local verifier
 * configuration is supplied via `IdentityModule.forVerifier(...)`.
 */
@Module({
  providers: [
    UnconfiguredIdentityBoundary,
    {
      provide: CONTROL_PLANE_TOKENS.identityBoundary,
      useExisting: UnconfiguredIdentityBoundary,
    },
    CallerAuthGuard,
  ],
  exports: [CONTROL_PLANE_TOKENS.identityBoundary, CallerAuthGuard],
})
export class IdentityModule {
  public static forVerifier(options: VerifiedIdentityBoundaryOptions): DynamicModule {
    return {
      module: IdentityModule,
      providers: [
        {
          provide: CONTROL_PLANE_TOKENS.identityBoundary,
          inject: [CONTROL_PLANE_TOKENS.logger],
          useFactory: (logger: StructuredLogger): VerifiedIdentityBoundary =>
            new VerifiedIdentityBoundary({
              verifier: options.verifier,
              normalization: options.normalization,
              logger: options.logger ?? logger.child({ component: 'identity' }),
            }),
        },
        CallerAuthGuard,
      ],
      exports: [CONTROL_PLANE_TOKENS.identityBoundary, CallerAuthGuard],
    }
  }
}
