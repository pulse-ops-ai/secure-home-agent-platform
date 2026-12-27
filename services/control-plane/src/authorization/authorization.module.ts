import { Module } from '@nestjs/common'

import { AuditModule } from '../audit/index.js'
import { CONTROL_PLANE_TOKENS } from '../tokens.js'
import { FailClosedAuthorizationPort } from './authorization.port.js'

@Module({
  imports: [AuditModule],
  providers: [
    FailClosedAuthorizationPort,
    {
      provide: CONTROL_PLANE_TOKENS.authorizationPort,
      useExisting: FailClosedAuthorizationPort,
    },
  ],
  exports: [CONTROL_PLANE_TOKENS.authorizationPort],
})
export class AuthorizationModule {}
