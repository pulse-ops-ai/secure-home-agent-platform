import { type DynamicModule, Module } from '@nestjs/common'

import { AuditModule } from '../audit/index.js'
import { CONTROL_PLANE_TOKENS } from '../tokens.js'
import { FailClosedAuthorizationPort } from './authorization.port.js'
import {
  FailClosedHouseholdAuthorizationPort,
  type HouseholdAuthorizationPort,
} from './household-authorization.port.js'

/**
 * Authorization module for the household control plane (issues #26 and #33).
 *
 * Default binding remains strictly fail-closed for BOTH the bootstrap
 * `AuthorizationPort` and the contract-aligned `HouseholdAuthorizationPort`
 * until U1, U8, and U9 are resolved. Offline tests and vertical-slice wiring
 * may opt into an explicit `HouseholdAuthorizationPort` (such as
 * `OpenFgaReferenceAuthorizationAdapter`) via `AuthorizationModule.forHouseholdPort(...)`.
 */
@Module({
  imports: [AuditModule],
  providers: [
    FailClosedAuthorizationPort,
    FailClosedHouseholdAuthorizationPort,
    {
      provide: CONTROL_PLANE_TOKENS.authorizationPort,
      useExisting: FailClosedAuthorizationPort,
    },
    {
      provide: CONTROL_PLANE_TOKENS.householdAuthorizationPort,
      useExisting: FailClosedHouseholdAuthorizationPort,
    },
  ],
  exports: [
    CONTROL_PLANE_TOKENS.authorizationPort,
    CONTROL_PLANE_TOKENS.householdAuthorizationPort,
  ],
})
export class AuthorizationModule {
  public static forHouseholdPort(port: HouseholdAuthorizationPort): DynamicModule {
    return {
      module: AuthorizationModule,
      imports: [AuditModule],
      providers: [
        FailClosedAuthorizationPort,
        {
          provide: CONTROL_PLANE_TOKENS.authorizationPort,
          useExisting: FailClosedAuthorizationPort,
        },
        {
          provide: CONTROL_PLANE_TOKENS.householdAuthorizationPort,
          useValue: port,
        },
      ],
      exports: [
        CONTROL_PLANE_TOKENS.authorizationPort,
        CONTROL_PLANE_TOKENS.householdAuthorizationPort,
      ],
    }
  }
}
