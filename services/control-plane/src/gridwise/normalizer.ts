/**
 * Pure deterministic solar photovoltaic generation telemetry normalizer.
 *
 * Maps extracted `(timestamp, solar_w)` pairs or upstream availability faults
 * into the vendor-neutral `@secure-home/contracts` `SolarGenerationStateOutcome`
 * schema.
 *
 * Truth & safety invariants:
 * - Missing, null, undefined, NaN, non-finite, unparseable, future-skewed, or
 *   implausibly negative (`< -100 W`) readings NEVER collapse to `0 W`; they
 *   yield `unknown`.
 * - Bounded nighttime inverter standby draw (`-100 <= solar_w < 0`) clamps
 *   cleanly to `generation_w: 0, generation_kw: 0` while preserving signed
 *   `raw_reading_w`.
 * - Confirmed nighttime `solar_w === 0` yields `known` + `fresh` (`0 W`).
 * - Readings older than `maxAgeSeconds` yield `known` + `stale` +
 *   `freshness.stale` warning (never collapsed into `unknown` or `unavailable`).
 * - Network failures, timeouts, HTTP 5xx, malformed/proto-polluted JSON, or
 *   upstream 401/403 yield `unavailable` naming a vendor-neutral dependency
 *   (`energy-telemetry-provider` or `energy-telemetry-auth`), NEVER `0 W`.
 */
import {
  SolarGenerationStateOutcome,
  type HouseholdResourceRefT,
  type ResponseWarningT,
  type SolarGenerationStateOutcomeT,
  type UnavailableStateReasonT,
} from '@secure-home/contracts'
import {
  ambiguousStateWarning,
  staleFreshnessWarning,
  unavailableStateWarning,
  unknownStateWarning,
} from '@secure-home/errors'

import {
  DEFAULT_GRIDWISE_MAX_AGE_SECONDS,
  DEFAULT_GRIDWISE_MAX_FUTURE_SKEW_SECONDS,
  MAX_GRIDWISE_ALLOWED_FUTURE_SKEW_SECONDS,
} from './credential.js'

export const ENERGY_TELEMETRY_PROVIDER_DEPENDENCY = 'energy-telemetry-provider' as const
export const ENERGY_TELEMETRY_AUTH_DEPENDENCY = 'energy-telemetry-auth' as const

export type EnergyTelemetryDependency =
  typeof ENERGY_TELEMETRY_PROVIDER_DEPENDENCY | typeof ENERGY_TELEMETRY_AUTH_DEPENDENCY

/**
 * Lowest plausible inverter standby self-consumption draw in watts. Readings
 * in `[-100, 0)` normalize cleanly to `0 W` generation with `raw_reading_w`
 * preserved; readings `< -100 W` are treated as indeterminate (`unknown`).
 */
export const MIN_PLAUSIBLE_SOLAR_STANDBY_W = -100

export type SolarTelemetrySourceInput =
  | {
      readonly kind: 'reading'
      readonly timestamp: unknown
      readonly solarW: unknown
      readonly receivedAt: string
    }
  | {
      readonly kind: 'unavailable'
      readonly dependency: EnergyTelemetryDependency
      readonly reasonCode: UnavailableStateReasonT
      readonly detail: string
    }

export interface NormalizeSolarGenerationInput {
  readonly resource: HouseholdResourceRefT
  readonly source: SolarTelemetrySourceInput
  readonly now: Date
  readonly maxAgeSeconds?: number
  readonly maxFutureSkewSeconds?: number
  readonly lastKnownObservedAt?: string
}

const STRICT_ISO_DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2}):(\d{2}))$/

const MAX_SAFE_SECONDS_FOR_MICROS = 9_000_000_000

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
}

function daysInMonth(year: number, month: number): number {
  switch (month) {
    case 1:
    case 3:
    case 5:
    case 7:
    case 8:
    case 10:
    case 12:
      return 31
    case 4:
    case 6:
    case 9:
    case 11:
      return 30
    case 2:
      return isLeapYear(year) ? 29 : 28
    default:
      return 0
  }
}

interface ParsedUtcMicros {
  readonly epochMicros: bigint
  readonly isoUtc: string
}

/**
 * Strictly parses an RFC 3339 / ISO-8601 UTC or offset datetime into exact
 * epoch microseconds and canonical UTC ISO string, rejecting calendar
 * rollovers (e.g. `2026-02-31`) and naive timestamps without timezone.
 */
export function parseStrictSolarTimestampMicros(raw: unknown): ParsedUtcMicros | undefined {
  if (typeof raw !== 'string') {
    return undefined
  }
  const match = STRICT_ISO_DATETIME_RE.exec(raw)
  if (match === null) {
    return undefined
  }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = Number(match[6])
  const fracRaw = match[7]
  const tzRaw = match[8]
  const tzSign = match[9]
  const tzHourRaw = match[10]
  const tzMinRaw = match[11]

  if (year < 1000) return undefined
  if (month < 1 || month > 12) return undefined
  if (day < 1 || day > daysInMonth(year, month)) return undefined
  if (hour < 0 || hour > 23) return undefined
  if (minute < 0 || minute > 59) return undefined
  if (second < 0 || second > 59) return undefined

  let microsInSecond = 0n
  if (fracRaw !== undefined) {
    const padded = fracRaw.slice(0, 6).padEnd(6, '0')
    microsInSecond = BigInt(padded)
  }

  let tzOffsetSeconds = 0
  if (tzRaw !== 'Z') {
    const tzHour = Number(tzHourRaw)
    const tzMin = Number(tzMinRaw)
    if (tzHour < 0 || tzHour > 23 || tzMin < 0 || tzMin > 59) {
      return undefined
    }
    const sign = tzSign === '+' ? 1 : -1
    tzOffsetSeconds = sign * (tzHour * 3600 + tzMin * 60)
  }

  const baseMs = Date.UTC(year, month - 1, day, hour, minute, second, 0)
  if (!Number.isFinite(baseMs)) {
    return undefined
  }

  const epochMicros =
    BigInt(Math.trunc(baseMs)) * 1_000n - BigInt(tzOffsetSeconds) * 1_000_000n + microsInSecond
  const epochMs = Number(epochMicros / 1_000n)
  if (!Number.isFinite(epochMs)) {
    return undefined
  }
  const isoUtc = new Date(epochMs).toISOString()
  return { epochMicros, isoUtc }
}

function dateToEpochMicros(date: Date): bigint | undefined {
  const ms = date.getTime()
  if (!Number.isFinite(ms)) {
    return undefined
  }
  return BigInt(Math.trunc(ms)) * 1_000n
}

function secondsToMicros(seconds: number): bigint {
  return BigInt(Math.round(seconds * 1_000_000))
}

function wattsToKilowatts(watts: number): number {
  const kw = Math.round((watts / 1_000) * 1_000_000) / 1_000_000
  return Object.is(kw, -0) ? 0 : kw
}

/**
 * Pure deterministic normalization of solar generation telemetry into the
 * canonical `@secure-home/contracts` `SolarGenerationStateOutcome` schema.
 */
export function normalizeSolarGenerationState(
  input: NormalizeSolarGenerationInput,
): SolarGenerationStateOutcomeT {
  const evaluatedAt = input.now.toISOString()
  const nowMicros = dateToEpochMicros(input.now)
  const maxAgeSeconds = input.maxAgeSeconds ?? DEFAULT_GRIDWISE_MAX_AGE_SECONDS
  const maxFutureSkewSeconds =
    input.maxFutureSkewSeconds ?? DEFAULT_GRIDWISE_MAX_FUTURE_SKEW_SECONDS

  const validSkewBudget =
    Number.isFinite(maxFutureSkewSeconds) &&
    maxFutureSkewSeconds >= 0 &&
    maxFutureSkewSeconds <= MAX_GRIDWISE_ALLOWED_FUTURE_SKEW_SECONDS
  const validAgeBudget =
    Number.isFinite(maxAgeSeconds) &&
    maxAgeSeconds >= 1 &&
    maxAgeSeconds <= MAX_SAFE_SECONDS_FOR_MICROS

  const skewMicros = validSkewBudget ? secondsToMicros(maxFutureSkewSeconds) : 0n

  let safeLastKnownObservedAt: string | undefined
  if (input.lastKnownObservedAt !== undefined && nowMicros !== undefined && validSkewBudget) {
    const parsedHistory = parseStrictSolarTimestampMicros(input.lastKnownObservedAt)
    if (parsedHistory !== undefined && parsedHistory.epochMicros - nowMicros <= skewMicros) {
      safeLastKnownObservedAt = parsedHistory.isoUtc
    }
  }

  if (input.source.kind === 'unavailable') {
    return SolarGenerationStateOutcome.parse({
      outcome: 'unavailable',
      resource: input.resource,
      unavailable_dependency: input.source.dependency,
      reason_code: input.source.reasonCode,
      detail: input.source.detail,
      evaluated_at: evaluatedAt,
      ...(safeLastKnownObservedAt !== undefined
        ? { last_known_observed_at: safeLastKnownObservedAt }
        : {}),
    })
  }

  const { solarW, timestamp, receivedAt } = input.source

  if (solarW === null || solarW === undefined) {
    return SolarGenerationStateOutcome.parse({
      outcome: 'unknown',
      resource: input.resource,
      reason_code: 'sensor_indeterminate',
      detail:
        'Solar generation reading was missing or null; current solar output cannot be established.',
      evaluated_at: evaluatedAt,
      ...(safeLastKnownObservedAt !== undefined
        ? { last_known_observed_at: safeLastKnownObservedAt }
        : {}),
    })
  }

  if (typeof solarW !== 'number' || !Number.isFinite(solarW)) {
    return SolarGenerationStateOutcome.parse({
      outcome: 'unknown',
      resource: input.resource,
      reason_code: 'unmapped_source_state',
      detail:
        'Solar generation reading was non-numeric or non-finite; current solar output cannot be established.',
      evaluated_at: evaluatedAt,
      ...(safeLastKnownObservedAt !== undefined
        ? { last_known_observed_at: safeLastKnownObservedAt }
        : {}),
    })
  }

  if (solarW < MIN_PLAUSIBLE_SOLAR_STANDBY_W) {
    return SolarGenerationStateOutcome.parse({
      outcome: 'unknown',
      resource: input.resource,
      reason_code: 'sensor_indeterminate',
      detail:
        'Solar generation reading fell below the plausible inverter standby draw floor; current solar output cannot be established.',
      evaluated_at: evaluatedAt,
      ...(safeLastKnownObservedAt !== undefined
        ? { last_known_observed_at: safeLastKnownObservedAt }
        : {}),
    })
  }

  const parsedObserved = parseStrictSolarTimestampMicros(timestamp)
  const parsedReceived = parseStrictSolarTimestampMicros(receivedAt)

  if (parsedObserved === undefined || parsedReceived === undefined || nowMicros === undefined) {
    return SolarGenerationStateOutcome.parse({
      outcome: 'unknown',
      resource: input.resource,
      reason_code: 'sensor_indeterminate',
      detail:
        'Solar generation observation timestamp was missing or unparseable; current solar output cannot be established.',
      evaluated_at: evaluatedAt,
      ...(safeLastKnownObservedAt !== undefined
        ? { last_known_observed_at: safeLastKnownObservedAt }
        : {}),
    })
  }

  if (
    !validSkewBudget ||
    parsedObserved.epochMicros - nowMicros > skewMicros ||
    parsedObserved.epochMicros - parsedReceived.epochMicros > skewMicros
  ) {
    return SolarGenerationStateOutcome.parse({
      outcome: 'unknown',
      resource: input.resource,
      reason_code: 'sensor_indeterminate',
      detail:
        'Solar generation observation timestamp exceeded allowable future clock skew; current solar output cannot be established.',
      evaluated_at: evaluatedAt,
      ...(safeLastKnownObservedAt !== undefined
        ? { last_known_observed_at: safeLastKnownObservedAt }
        : {}),
    })
  }

  const ageMicros = nowMicros - parsedObserved.epochMicros
  const freshnessStatus =
    !validAgeBudget || ageMicros > secondsToMicros(maxAgeSeconds) ? 'stale' : 'fresh'

  const rawReadingW = Object.is(solarW, -0) ? 0 : solarW
  const generationW = rawReadingW < 0 ? 0 : rawReadingW
  const generationKw = wattsToKilowatts(generationW)

  return SolarGenerationStateOutcome.parse({
    outcome: 'known',
    resource: input.resource,
    value: {
      generation_w: generationW,
      generation_kw: generationKw,
      raw_reading_w: rawReadingW,
    },
    freshness: {
      status: freshnessStatus,
      observed_at: parsedObserved.isoUtc,
      received_at: parsedReceived.isoUtc,
      ...(validAgeBudget ? { max_age_seconds: Math.trunc(maxAgeSeconds) } : {}),
    },
  })
}

/**
 * Produces typed non-silent response warnings for a normalized solar
 * generation outcome (`freshness.stale`, `state.unknown`, `state.unavailable`,
 * `state.ambiguous`, or empty array for fresh `known`).
 */
export function buildWarningsForSolarGenerationOutcome(
  outcome: SolarGenerationStateOutcomeT,
): readonly ResponseWarningT[] {
  switch (outcome.outcome) {
    case 'known':
      if (outcome.freshness.status === 'stale') {
        return Object.freeze([
          staleFreshnessWarning(
            `Solar generation observation at ${outcome.freshness.observed_at} exceeded the configured freshness budget.`,
            outcome.resource.id,
          ),
        ])
      }
      return Object.freeze([])

    case 'unknown':
      return Object.freeze([unknownStateWarning(outcome.detail, outcome.resource.id)])

    case 'unavailable':
      return Object.freeze([
        unavailableStateWarning(
          outcome.unavailable_dependency,
          outcome.detail,
          outcome.resource.id,
        ),
      ])

    case 'ambiguous':
      return Object.freeze([ambiguousStateWarning(outcome.detail, outcome.resource.id)])
  }
}
