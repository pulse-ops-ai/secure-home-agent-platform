import { Controller, Get, HttpStatus, Inject, Res } from '@nestjs/common'

import { CONTROL_PLANE_TOKENS } from '../tokens.js'
import { type HealthService } from './health.service.js'
import { type LivenessReport, type ReadinessReport } from './health.types.js'

interface StatusSetter {
  code(statusCode: number): unknown
}

@Controller()
export class HealthController {
  private readonly healthService: HealthService

  public constructor(@Inject(CONTROL_PLANE_TOKENS.healthService) healthService: HealthService) {
    this.healthService = healthService
  }

  @Get('health')
  public getHealth(): LivenessReport {
    return this.healthService.getLiveness()
  }

  @Get('ready')
  public getReady(@Res({ passthrough: true }) reply: StatusSetter): ReadinessReport {
    const report = this.healthService.getReadiness()
    reply.code(report.status === 'ready' ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE)
    return report
  }
}
