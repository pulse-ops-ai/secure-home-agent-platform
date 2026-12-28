/**
 * DI tokens, canonical RFC 9457 exception wrapper, and fail-closed default
 * `UnconfiguredEnergyTelemetryBoundary` for `GET /v1/energy/solar/{meterId}/state`.
 */
import { HttpException } from '@nestjs/common'
import {
  ProblemDetails,
  SolarGenerationStateOutcome,
  type HouseholdResourceRefT,
  type ProblemDetailsT,
  type SolarGenerationStateOutcomeT,
} from '@secure-home/contracts'

import {
  ENERGY_TELEMETRY_PROVIDER_DEPENDENCY,
  type SolarGenerationSubstrateReader,
} from '../gridwise/index.js'

export const ENERGY_API_TOKENS = Object.freeze({
  solarGenerationStateService: Symbol('CONTROL_PLANE_ENERGY_API_SOLAR_STATE_SERVICE'),
  energyTelemetryBoundary: Symbol('CONTROL_PLANE_ENERGY_TELEMETRY_BOUNDARY'),
  traceRegistry: Symbol('CONTROL_PLANE_ENERGY_API_AUDIT_TRACE_REGISTRY'),
  auditEventFactory: Symbol('CONTROL_PLANE_ENERGY_API_AUDIT_EVENT_FACTORY'),
  clock: Symbol('CONTROL_PLANE_ENERGY_API_CLOCK'),
})

export interface EnergyTelemetryBoundaryStatus {
  readonly configured: boolean
  readonly mode: 'unconfigured_placeholder' | 'configured'
  readonly dependency: typeof ENERGY_TELEMETRY_PROVIDER_DEPENDENCY
}

/**
 * Fail-closed default energy telemetry boundary wired into default unconfigured
 * control-plane bootstrap. Opens ZERO sockets and always returns `unavailable`
 * (`energy-telemetry-provider`), NEVER `0 W`.
 */
export class UnconfiguredEnergyTelemetryBoundary implements SolarGenerationSubstrateReader {
  readonly #clock: () => Date

  public constructor(clock: () => Date = () => new Date()) {
    this.#clock = clock
  }

  public boundaryStatus(): EnergyTelemetryBoundaryStatus {
    return Object.freeze({
      configured: false as const,
      mode: 'unconfigured_placeholder' as const,
      dependency: ENERGY_TELEMETRY_PROVIDER_DEPENDENCY,
    })
  }

  public readSolarGenerationState(
    resource: HouseholdResourceRefT,
  ): Promise<SolarGenerationStateOutcomeT> {
    return Promise.resolve(
      SolarGenerationStateOutcome.parse({
        outcome: 'unavailable',
        resource,
        unavailable_dependency: ENERGY_TELEMETRY_PROVIDER_DEPENDENCY,
        reason_code: 'adapter_unavailable',
        detail:
          'Energy telemetry boundary is not configured; refusing to synthesize 0 W generation.',
        evaluated_at: this.#clock().toISOString(),
      }),
    )
  }
}

/**
 * HTTP exception carrying a strictly validated `@secure-home/contracts`
 * RFC 9457 `ProblemDetails` document handled uniformly by `ProblemDetailsFilter`.
 */
export class EnergyApiProblemException extends HttpException {
  public readonly problem: ProblemDetailsT

  public constructor(problem: ProblemDetailsT) {
    const validated = Object.freeze(ProblemDetails.parse(problem))
    super(validated, validated.status)
    this.name = 'EnergyApiProblemException'
    this.problem = validated
  }
}
