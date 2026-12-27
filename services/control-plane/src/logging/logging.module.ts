import { type DynamicModule, Module } from '@nestjs/common'
import { type RequestContextStore, type StructuredLogger } from '@secure-home/logging'

import { CONTROL_PLANE_TOKENS } from '../tokens.js'

export interface LoggingModuleOptions {
  readonly logger: StructuredLogger
  readonly contextStore: RequestContextStore
}

@Module({})
export class LoggingModule {
  public static forRoot(options: LoggingModuleOptions): DynamicModule {
    return {
      module: LoggingModule,
      global: true,
      providers: [
        {
          provide: CONTROL_PLANE_TOKENS.logger,
          useValue: options.logger,
        },
        {
          provide: CONTROL_PLANE_TOKENS.contextStore,
          useValue: options.contextStore,
        },
      ],
      exports: [CONTROL_PLANE_TOKENS.logger, CONTROL_PLANE_TOKENS.contextStore],
    }
  }
}
