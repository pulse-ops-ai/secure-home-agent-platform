import { Module } from '@nestjs/common'

import { CONTROL_PLANE_TOKENS } from '../tokens.js'
import { UnconfiguredHouseholdStateBoundary } from './household-state.port.js'

@Module({
  providers: [
    UnconfiguredHouseholdStateBoundary,
    {
      provide: CONTROL_PLANE_TOKENS.householdStateBoundary,
      useExisting: UnconfiguredHouseholdStateBoundary,
    },
  ],
  exports: [CONTROL_PLANE_TOKENS.householdStateBoundary],
})
export class HouseholdStateModule {}
