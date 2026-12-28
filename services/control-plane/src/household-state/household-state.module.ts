import { type DynamicModule, Module } from '@nestjs/common'

import { CONTROL_PLANE_TOKENS } from '../tokens.js'
import {
  GarageDoorStateService,
  TopologyBackedHouseholdStateBoundary,
  type TopologyBackedHouseholdStateBoundaryOptions,
} from './garage-door-state.service.js'
import { UnconfiguredHouseholdStateBoundary } from './household-state.port.js'

export type HouseholdStateLiveAdapterOptions = TopologyBackedHouseholdStateBoundaryOptions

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
export class HouseholdStateModule {
  /**
   * Opt-in NestJS dynamic module wiring a caller-supplied topology and
   * read-only Home Assistant substrate reader behind
   * `CONTROL_PLANE_TOKENS.householdStateBoundary` (Issue #31).
   *
   * Never auto-wired at default control-plane boot — default startup retains
   * `UnconfiguredHouseholdStateBoundary` until U10 and Issue #15.
   */
  public static forLiveAdapter(options: HouseholdStateLiveAdapterOptions): DynamicModule {
    const service = new GarageDoorStateService(options)
    const boundary = new TopologyBackedHouseholdStateBoundary(options)

    return {
      module: HouseholdStateModule,
      providers: [
        {
          provide: GarageDoorStateService,
          useValue: service,
        },
        {
          provide: TopologyBackedHouseholdStateBoundary,
          useValue: boundary,
        },
        {
          provide: CONTROL_PLANE_TOKENS.householdStateBoundary,
          useValue: boundary,
        },
      ],
      exports: [
        CONTROL_PLANE_TOKENS.householdStateBoundary,
        TopologyBackedHouseholdStateBoundary,
        GarageDoorStateService,
      ],
    }
  }
}
