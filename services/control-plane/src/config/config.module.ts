import { type DynamicModule, Module } from '@nestjs/common'

import { CONTROL_PLANE_TOKENS } from '../tokens.js'
import { type ControlPlaneConfig } from './config.schema.js'

@Module({})
export class ConfigModule {
  public static forRoot(config: ControlPlaneConfig): DynamicModule {
    return {
      module: ConfigModule,
      global: true,
      providers: [
        {
          provide: CONTROL_PLANE_TOKENS.config,
          useValue: config,
        },
      ],
      exports: [CONTROL_PLANE_TOKENS.config],
    }
  }
}
