import {
  GarageDoorStateOutcome,
  type GarageDoorKnownPositionT,
  type GarageDoorPositionT,
  type GarageDoorStateOutcomeT,
  type HouseholdResourceRefT,
  type ProblemDetailsT,
  type ResponseWarningT,
  type StateFreshnessStatusT,
  type UnknownStateReasonT,
} from '@secure-home/contracts'
import {
  ambiguousStateWarning,
  createStateObservationProblem,
  staleFreshnessWarning,
  unavailableStateWarning,
  unknownStateWarning,
  type ProblemCorrelation,
} from '@secure-home/errors'

import { DEFAULT_MAX_FUTURE_SKEW_SECONDS, MAX_ALLOWED_FUTURE_SKEW_SECONDS } from './credential.js'
import { type HaEntityState } from './protocol.js'

export { DEFAULT_MAX_FUTURE_SKEW_SECONDS, MAX_ALLOWED_FUTURE_SKEW_SECONDS }

export const HA_READONLY_ADAPTER_DEPENDENCY = 'home-assistant-readonly-adapter' as const

export const HA_CONNECTION_STATES = [
  'disconnected',
  'connecting',
  'authenticating',
  'connected',
  'reconnecting',
  'auth_failed',
  'closed',
] as const

export type HaConnectionState = (typeof HA_CONNECTION_STATES)[number]

export interface CachedHaEntityState {
  readonly state: HaEntityState
  /** UTC ISO-8601 timestamp when Home Assistant observed or confirmed the state. */
  readonly observedAt: string
  /** UTC ISO-8601 timestamp when this read-only client received the state. */
  readonly receivedAt: string
}

export interface NormalizeGarageDoorStateInput {
  readonly resource: HouseholdResourceRefT
  readonly readings: readonly CachedHaEntityState[]
  readonly connectionState: HaConnectionState
  readonly maxAgeSeconds: number
  readonly now: Date
  readonly lastKnownObservedAt?: string
  /**
   * Maximum allowable future clock skew (in seconds) before a sensor's
   * observation timestamp is treated as untrusted (`unknown` /
   * `sensor_indeterminate`). Defaults to 5 seconds (bounded 0..60).
   */
  readonly maxFutureSkewSeconds?: number
  /**
   * Number of configured companion sensors for this garage door that have not
   * yet reported any cached state. When > 0 alongside other readings, missing
   * sensors are treated as unobserved (`unknown`) so multi-sensor safety never
   * silently drops a missing sensor and claims an unambiguous `closed` state.
   */
  readonly missingSensorCount?: number
}

type SingleReadingClassification =
  | {
      readonly kind: 'known'
      readonly position: GarageDoorKnownPositionT
      readonly observedAt: string
      readonly receivedAt: string
    }
  | {
      readonly kind: 'unknown'
      readonly reasonCode: UnknownStateReasonT
      readonly detail: string
    }
  | {
      readonly kind: 'unavailable'
      readonly detail: string
    }
  | {
      readonly kind: 'ambiguous'
      readonly candidates: readonly [GarageDoorPositionT, GarageDoorPositionT]
      readonly detail: string
    }

const POSITION_SORT_ORDER: Readonly<Record<GarageDoorPositionT, number>> = {
  open: 0,
  closed: 1,
  opening: 2,
  closing: 3,
  stopped_or_partial: 4,
  unavailable: 5,
  unknown: 6,
}

/**
 * Selects the most recent valid UTC ISO-8601 observation timestamp recorded on
 * a Home Assistant state object (`last_reported`, `last_updated`, `last_changed`).
 */
export function resolveHaObservedAt(state: HaEntityState): string {
  const candidates = [state.last_changed, state.last_updated]
  if (state.last_reported !== undefined) {
    candidates.push(state.last_reported)
  }
  let best = state.last_updated
  let bestMs = Date.parse(best)
  for (const candidate of candidates) {
    const ms = Date.parse(candidate)
    if (Number.isFinite(ms) && (!Number.isFinite(bestMs) || ms > bestMs)) {
      best = candidate
      bestMs = ms
    }
  }
  return best
}

function isValidFutureSkewSeconds(value: number): boolean {
  return Number.isFinite(value) && value >= 0 && value <= MAX_ALLOWED_FUTURE_SKEW_SECONDS
}

/**
 * Returns true when an observation timestamp is invalid or exceeds the allowed
 * future clock-skew tolerance relative to `now`.
 */
export function isFutureSkewedTimestamp(
  observedAt: string,
  now: Date,
  maxFutureSkewSeconds: number = DEFAULT_MAX_FUTURE_SKEW_SECONDS,
): boolean {
  const observedMs = Date.parse(observedAt)
  const nowMs = now.getTime()
  if (
    !Number.isFinite(observedMs) ||
    !Number.isFinite(nowMs) ||
    !isValidFutureSkewSeconds(maxFutureSkewSeconds)
  ) {
    return true
  }
  return observedMs - nowMs > maxFutureSkewSeconds * 1000
}

/**
 * Evaluates orthogonal freshness (`fresh` vs `stale`) from an observation
 * timestamp against `now`, `maxAgeSeconds`, and `maxFutureSkewSeconds`.
 * Fails closed to `stale` for invalid or future-dated timestamps exceeding
 * allowable clock skew, and never collapses `stale` into `unknown` or
 * `unavailable`.
 */
export function computeStateFreshnessStatus(
  observedAt: string,
  now: Date,
  maxAgeSeconds: number,
  maxFutureSkewSeconds: number = DEFAULT_MAX_FUTURE_SKEW_SECONDS,
): StateFreshnessStatusT {
  const observedMs = Date.parse(observedAt)
  const nowMs = now.getTime()
  if (
    !Number.isFinite(observedMs) ||
    !Number.isFinite(nowMs) ||
    !Number.isFinite(maxAgeSeconds) ||
    maxAgeSeconds <= 0 ||
    !isValidFutureSkewSeconds(maxFutureSkewSeconds)
  ) {
    return 'stale'
  }
  if (observedMs - nowMs > maxFutureSkewSeconds * 1000) {
    return 'stale'
  }
  const ageMs = nowMs - observedMs
  return ageMs > maxAgeSeconds * 1000 ? 'stale' : 'fresh'
}

function classifyCoverReading(reading: CachedHaEntityState): SingleReadingClassification {
  const rawState = reading.state.state.trim().toLowerCase()
  const rawCurrentPosition = reading.state.attributes['current_position']

  if (rawState === 'unavailable') {
    return {
      kind: 'unavailable',
      detail: 'Garage door state source reported the device as unavailable.',
    }
  }

  if (rawState === 'unknown') {
    return {
      kind: 'unknown',
      reasonCode: 'sensor_indeterminate',
      detail: 'Garage door state source reported an indeterminate unknown state.',
    }
  }

  if (rawState === 'opening') {
    return {
      kind: 'known',
      position: 'opening',
      observedAt: reading.observedAt,
      receivedAt: reading.receivedAt,
    }
  }

  if (rawState === 'closing') {
    return {
      kind: 'known',
      position: 'closing',
      observedAt: reading.observedAt,
      receivedAt: reading.receivedAt,
    }
  }

  if (rawState === 'stopped') {
    return {
      kind: 'known',
      position: 'stopped_or_partial',
      observedAt: reading.observedAt,
      receivedAt: reading.receivedAt,
    }
  }

  if (rawState === 'open' || rawState === 'closed') {
    if (rawCurrentPosition !== undefined && rawCurrentPosition !== null) {
      if (
        typeof rawCurrentPosition !== 'number' ||
        !Number.isFinite(rawCurrentPosition) ||
        rawCurrentPosition < 0 ||
        rawCurrentPosition > 100
      ) {
        return {
          kind: 'unknown',
          reasonCode: 'sensor_indeterminate',
          detail: 'Garage door position attribute was outside the valid 0..100 range.',
        }
      }

      if (rawCurrentPosition > 0 && rawCurrentPosition < 100) {
        // Never collapse a partially-open cover into "closed" or fully "open".
        return {
          kind: 'known',
          position: 'stopped_or_partial',
          observedAt: reading.observedAt,
          receivedAt: reading.receivedAt,
        }
      }

      if (rawState === 'open' && rawCurrentPosition === 0) {
        return {
          kind: 'ambiguous',
          candidates: ['open', 'closed'],
          detail: 'Garage door cover state and numeric position attribute disagree.',
        }
      }

      if (rawState === 'closed' && rawCurrentPosition === 100) {
        return {
          kind: 'ambiguous',
          candidates: ['open', 'closed'],
          detail: 'Garage door cover state and numeric position attribute disagree.',
        }
      }
    }

    return {
      kind: 'known',
      position: rawState,
      observedAt: reading.observedAt,
      receivedAt: reading.receivedAt,
    }
  }

  return {
    kind: 'unknown',
    reasonCode: 'unmapped_source_state',
    detail: 'Garage door state source reported an unmapped cover state value.',
  }
}

function classifyBinaryGarageDoorReading(
  reading: CachedHaEntityState,
): SingleReadingClassification {
  const rawState = reading.state.state.trim().toLowerCase()
  switch (rawState) {
    case 'on':
      return {
        kind: 'known',
        position: 'open',
        observedAt: reading.observedAt,
        receivedAt: reading.receivedAt,
      }
    case 'off':
      return {
        kind: 'known',
        position: 'closed',
        observedAt: reading.observedAt,
        receivedAt: reading.receivedAt,
      }
    case 'unavailable':
      return {
        kind: 'unavailable',
        detail: 'Garage door binary sensor reported unavailable.',
      }
    case 'unknown':
      return {
        kind: 'unknown',
        reasonCode: 'sensor_indeterminate',
        detail: 'Garage door binary sensor reported unknown.',
      }
    default:
      return {
        kind: 'unknown',
        reasonCode: 'unmapped_source_state',
        detail: 'Garage door binary sensor reported an unmapped state value.',
      }
  }
}

function classifySingleReading(reading: CachedHaEntityState): SingleReadingClassification {
  const entityId = reading.state.entity_id
  if (entityId.startsWith('cover.')) {
    return classifyCoverReading(reading)
  }
  if (
    entityId.startsWith('binary_sensor.') &&
    reading.state.attributes['device_class'] === 'garage_door'
  ) {
    return classifyBinaryGarageDoorReading(reading)
  }
  return {
    kind: 'unknown',
    reasonCode: 'unmapped_source_state',
    detail: 'Source entity domain is not a supported garage door sensor.',
  }
}

function sortCandidateStates(candidates: ReadonlySet<GarageDoorPositionT>): GarageDoorPositionT[] {
  return Array.from(candidates).sort((a, b) => POSITION_SORT_ORDER[a] - POSITION_SORT_ORDER[b])
}

/**
 * Pure normalization of one or more Home Assistant garage-door entity readings
 * plus adapter connection health into the canonical `@secure-home/contracts`
 * `GarageDoorStateOutcome` schema.
 *
 * Guarantees:
 * - Output is always validated with `GarageDoorStateOutcome.parse(...)`.
 * - Never exposes credentials or raw Home Assistant entity IDs in output.
 * - Never collapses `unknown`, `unavailable`, `stopped_or_partial`, or
 *   `ambiguous` into `closed`.
 * - Keeps freshness (`fresh` | `stale`) orthogonal to `known` vs `unknown` /
 *   `unavailable`.
 */
export function normalizeGarageDoorState(
  input: NormalizeGarageDoorStateInput,
): GarageDoorStateOutcomeT {
  const evaluatedAt = input.now.toISOString()
  const maxFutureSkewSeconds = input.maxFutureSkewSeconds ?? DEFAULT_MAX_FUTURE_SKEW_SECONDS
  const safeLastKnownObservedAt =
    input.lastKnownObservedAt !== undefined &&
    !isFutureSkewedTimestamp(input.lastKnownObservedAt, input.now, maxFutureSkewSeconds)
      ? input.lastKnownObservedAt
      : undefined

  if (input.connectionState !== 'connected') {
    const reasonCode =
      input.connectionState === 'auth_failed' || input.connectionState === 'closed'
        ? 'adapter_unavailable'
        : 'dependency_unreachable'

    const detail =
      input.connectionState === 'auth_failed'
        ? 'Read-only Home Assistant adapter authentication failed and is closed.'
        : input.connectionState === 'closed'
          ? 'Read-only Home Assistant adapter is closed.'
          : 'Read-only Home Assistant adapter is not currently connected.'

    return GarageDoorStateOutcome.parse({
      outcome: 'unavailable',
      resource: input.resource,
      unavailable_dependency: HA_READONLY_ADAPTER_DEPENDENCY,
      reason_code: reasonCode,
      detail,
      evaluated_at: evaluatedAt,
      ...(safeLastKnownObservedAt !== undefined
        ? { last_known_observed_at: safeLastKnownObservedAt }
        : {}),
    })
  }

  const missingCount = Math.max(0, Math.floor(input.missingSensorCount ?? 0))

  if (input.readings.length === 0) {
    return GarageDoorStateOutcome.parse({
      outcome: 'unknown',
      resource: input.resource,
      reason_code: 'never_observed',
      detail: 'No garage door state observation has been received since startup.',
      evaluated_at: evaluatedAt,
      ...(safeLastKnownObservedAt !== undefined
        ? { last_known_observed_at: safeLastKnownObservedAt }
        : {}),
    })
  }

  const classifications: SingleReadingClassification[] = input.readings.map((reading) => {
    const classified = classifySingleReading(reading)
    if (
      classified.kind === 'known' &&
      isFutureSkewedTimestamp(classified.observedAt, input.now, maxFutureSkewSeconds)
    ) {
      return {
        kind: 'unknown',
        reasonCode: 'sensor_indeterminate',
        detail:
          'Sensor observation timestamp exceeds allowable future clock skew; state cannot be established as current.',
      }
    }
    return classified
  })
  for (let i = 0; i < missingCount; i += 1) {
    classifications.push({
      kind: 'unknown',
      reasonCode: 'never_observed',
      detail: 'A configured garage door sensor has not reported any state.',
    })
  }

  if (classifications.length === 1) {
    const single = classifications[0]
    if (single === undefined) {
      return GarageDoorStateOutcome.parse({
        outcome: 'unknown',
        resource: input.resource,
        reason_code: 'never_observed',
        detail: 'No garage door state observation has been received since startup.',
        evaluated_at: evaluatedAt,
      })
    }

    switch (single.kind) {
      case 'known':
        return GarageDoorStateOutcome.parse({
          outcome: 'known',
          resource: input.resource,
          value: { position: single.position },
          freshness: {
            status: computeStateFreshnessStatus(
              single.observedAt,
              input.now,
              input.maxAgeSeconds,
              maxFutureSkewSeconds,
            ),
            observed_at: single.observedAt,
            received_at: single.receivedAt,
            max_age_seconds: input.maxAgeSeconds,
          },
        })
      case 'unavailable':
        return GarageDoorStateOutcome.parse({
          outcome: 'unavailable',
          resource: input.resource,
          unavailable_dependency: HA_READONLY_ADAPTER_DEPENDENCY,
          reason_code: 'device_offline',
          detail: single.detail,
          evaluated_at: evaluatedAt,
          ...(safeLastKnownObservedAt !== undefined
            ? { last_known_observed_at: safeLastKnownObservedAt }
            : {}),
        })
      case 'unknown':
        return GarageDoorStateOutcome.parse({
          outcome: 'unknown',
          resource: input.resource,
          reason_code: single.reasonCode,
          detail: single.detail,
          evaluated_at: evaluatedAt,
          ...(safeLastKnownObservedAt !== undefined
            ? { last_known_observed_at: safeLastKnownObservedAt }
            : {}),
        })
      case 'ambiguous':
        return GarageDoorStateOutcome.parse({
          outcome: 'ambiguous',
          resource: input.resource,
          reason_code: 'partial_transition_conflict',
          candidate_states: sortCandidateStates(new Set(single.candidates)),
          detail: single.detail,
          evaluated_at: evaluatedAt,
        })
    }
  }

  // Multi-sensor reconciliation: never pick an arbitrary winner when sensors disagree.
  const candidatePositions = new Set<GarageDoorPositionT>()
  const knownReadings: Array<{
    readonly position: GarageDoorKnownPositionT
    readonly observedAt: string
    readonly receivedAt: string
  }> = []
  let allUnavailable = true
  let allUnknown = true
  const unknownReasons = new Set<UnknownStateReasonT>()

  for (const classification of classifications) {
    switch (classification.kind) {
      case 'known':
        allUnavailable = false
        allUnknown = false
        candidatePositions.add(classification.position)
        knownReadings.push(classification)
        break
      case 'unavailable':
        allUnknown = false
        candidatePositions.add('unavailable')
        break
      case 'unknown':
        allUnavailable = false
        candidatePositions.add('unknown')
        unknownReasons.add(classification.reasonCode)
        break
      case 'ambiguous':
        allUnavailable = false
        allUnknown = false
        candidatePositions.add(classification.candidates[0])
        candidatePositions.add(classification.candidates[1])
        break
    }
  }

  if (allUnavailable) {
    return GarageDoorStateOutcome.parse({
      outcome: 'unavailable',
      resource: input.resource,
      unavailable_dependency: HA_READONLY_ADAPTER_DEPENDENCY,
      reason_code: 'device_offline',
      detail: 'All configured garage door sensors reported unavailable.',
      evaluated_at: evaluatedAt,
      ...(safeLastKnownObservedAt !== undefined
        ? { last_known_observed_at: safeLastKnownObservedAt }
        : {}),
    })
  }

  if (allUnknown) {
    const unifiedReason: UnknownStateReasonT =
      unknownReasons.size === 1
        ? (Array.from(unknownReasons)[0] ?? 'sensor_indeterminate')
        : 'sensor_indeterminate'
    return GarageDoorStateOutcome.parse({
      outcome: 'unknown',
      resource: input.resource,
      reason_code: unifiedReason,
      detail: 'All configured garage door sensors reported indeterminate or unmapped states.',
      evaluated_at: evaluatedAt,
      ...(safeLastKnownObservedAt !== undefined
        ? { last_known_observed_at: safeLastKnownObservedAt }
        : {}),
    })
  }

  if (candidatePositions.size === 1 && knownReadings.length === classifications.length) {
    const agreed = knownReadings[0]
    if (agreed !== undefined) {
      // Conservative freshness: use the oldest observation across agreeing sensors
      // so a stale sensor is never masked as fresh by a newer sibling.
      let oldestObservedAt = agreed.observedAt
      let oldestObservedMs = Date.parse(oldestObservedAt)
      let latestReceivedAt = agreed.receivedAt
      let latestReceivedMs = Date.parse(latestReceivedAt)

      for (const reading of knownReadings) {
        const obsMs = Date.parse(reading.observedAt)
        if (Number.isFinite(obsMs) && obsMs < oldestObservedMs) {
          oldestObservedAt = reading.observedAt
          oldestObservedMs = obsMs
        }
        const recMs = Date.parse(reading.receivedAt)
        if (Number.isFinite(recMs) && recMs > latestReceivedMs) {
          latestReceivedAt = reading.receivedAt
          latestReceivedMs = recMs
        }
      }

      return GarageDoorStateOutcome.parse({
        outcome: 'known',
        resource: input.resource,
        value: { position: agreed.position },
        freshness: {
          status: computeStateFreshnessStatus(
            oldestObservedAt,
            input.now,
            input.maxAgeSeconds,
            maxFutureSkewSeconds,
          ),
          observed_at: oldestObservedAt,
          received_at: latestReceivedAt,
          max_age_seconds: input.maxAgeSeconds,
        },
      })
    }
  }

  return GarageDoorStateOutcome.parse({
    outcome: 'ambiguous',
    resource: input.resource,
    reason_code: 'conflicting_sensors',
    candidate_states: sortCandidateStates(candidatePositions),
    detail: 'Multiple sensors reported conflicting garage door states.',
    evaluated_at: evaluatedAt,
  })
}

/**
 * Produces typed `@secure-home/errors` warnings for non-fresh or non-known
 * garage-door outcomes so callers never silently degrade (ADR-0009).
 */
export function buildWarningsForGarageDoorOutcome(
  outcome: GarageDoorStateOutcomeT,
): readonly ResponseWarningT[] {
  switch (outcome.outcome) {
    case 'known':
      if (outcome.freshness.status === 'stale') {
        return Object.freeze([
          staleFreshnessWarning(
            `Garage door state observation is older than the configured freshness budget (observed_at=${outcome.freshness.observed_at}).`,
            outcome.resource.id,
          ),
        ])
      }
      return Object.freeze([])
    case 'unavailable':
      return Object.freeze([
        unavailableStateWarning(
          outcome.unavailable_dependency,
          outcome.detail,
          outcome.resource.id,
        ),
      ])
    case 'unknown':
      return Object.freeze([unknownStateWarning(outcome.detail, outcome.resource.id)])
    case 'ambiguous':
      return Object.freeze([ambiguousStateWarning(outcome.detail, outcome.resource.id)])
  }
}

/**
 * Maps a non-known (or stale, when strict freshness is required) garage-door
 * state outcome into a canonical RFC 9457 ProblemDetails payload via
 * `@secure-home/errors`.
 */
export function buildProblemDetailsForGarageDoorOutcome(
  outcome: GarageDoorStateOutcomeT,
  options?: {
    readonly treatStaleAsProblem?: boolean
    readonly correlation?: ProblemCorrelation
  },
): ProblemDetailsT | undefined {
  const correlation = options?.correlation
  switch (outcome.outcome) {
    case 'known':
      if (options?.treatStaleAsProblem === true && outcome.freshness.status === 'stale') {
        return createStateObservationProblem({
          stateKind: 'stale',
          detail: `Garage door state observation is stale (observed_at=${outcome.freshness.observed_at}).`,
          ...correlation,
        })
      }
      return undefined
    case 'unavailable':
      return createStateObservationProblem({
        stateKind: 'unavailable',
        detail: outcome.detail,
        unavailableDependency: outcome.unavailable_dependency,
        ...correlation,
      })
    case 'unknown':
      return createStateObservationProblem({
        stateKind: 'unknown',
        detail: outcome.detail,
        ...correlation,
      })
    case 'ambiguous':
      return createStateObservationProblem({
        stateKind: 'ambiguous',
        detail: outcome.detail,
        ...correlation,
      })
  }
}
