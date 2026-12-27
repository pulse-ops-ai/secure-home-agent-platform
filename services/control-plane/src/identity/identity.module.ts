import { Module } from '@nestjs/common'

import { CONTROL_PLANE_TOKENS } from '../tokens.js'
import { UnconfiguredIdentityBoundary } from './identity.port.js'

@Module({
  providers: [
    UnconfiguredIdentityBoundary,
    {
      provide: CONTROL_PLANE_TOKENS.identityBoundary,
      useExisting: UnconfiguredIdentityBoundary,
    },
  ],
  exports: [CONTROL_PLANE_TOKENS.identityBoundary],
})
export class IdentityModule {}
