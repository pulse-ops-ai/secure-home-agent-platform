import {
  GarageDoorStateOutcome,
  type AmbiguousStateReasonT,
  type GarageDoorKnownPositionT,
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
import { parseIsoUtcMicros, type HaEntityState } from './protocol.js'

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
  /**
   * True when `observedAt` exceeded allowable future clock skew relative to
   * receipt time. Preserved so the reading NEVER auto-promotes into `known` /
   * `fresh` merely because the local clock later catches up.
   */
  readonly untrustedFutureSkewAtReceipt?: boolean
  /**
   * True when conflicting states arrived at the exact same microsecond ordering
   * key (`observedAt`, `last_updated`, `time_fired`), making winner selection
   * unorderable until a strictly newer observation arrives.
   */
  readonly conflictingTieAtSameInstant?: boolean
  /**
   * Distinct raw HA states observed at the conflicting microsecond instant when
   * `conflictingTieAtSameInstant` is true.
   */
  readonly conflictingTieStates?: readonly HaEntityState[]
}

export interface StateFreshnessReceiptMetadata {
  readonly receivedAt?: string
  readonly untrustedFutureSkewAtReceipt?: boolean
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
      readonly sourceKind: 'cover' | 'binary_sensor'
      readonly position: GarageDoorKnownPositionT
      readonly observedAt: string
      readonly receivedAt: string
      readonly untrustedFutureSkewAtReceipt?: boolean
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
      readonly reasonCode: AmbiguousStateReasonT
      readonly candidates: readonly GarageDoorKnownPositionT[]
      readonly detail: string
    }

const BINARY_OPEN_COMPATIBLE_COVER_POSITIONS: ReadonlySet<GarageDoorKnownPositionT> = new Set([
  'opening',
  'closing',
  'stopped_or_partial',
])

const KNOWN_POSITION_SORT_ORDER: Readonly<Record<GarageDoorKnownPositionT, number>> = {
  open: 0,
  closed: 1,
  opening: 2,
  closing: 3,
  stopped_or_partial: 4,
}

/**
 * Selects the most recent valid UTC ISO-8601 observation timestamp recorded on
 * a Home Assistant state object (`last_reported`, `last_updated`, `last_changed`)
 * using exact microsecond precision.
 */
export function resolveHaObservedAt(state: HaEntityState): string {
  const candidates = [state.last_changed, state.last_updated]
  if (state.last_reported !== undefined) {
    candidates.push(state.last_reported)
  }
  let best = state.last_updated
  let bestParsed = parseIsoUtcMicros(best)
  for (const candidate of candidates) {
    const parsed = parseIsoUtcMicros(candidate)
    if (
      parsed !== undefined &&
      (bestParsed === undefined || parsed.epochMicros > bestParsed.epochMicros)
    ) {
      best = parsed.isoUtc
      bestParsed = parsed
    }
  }
  return bestParsed !== undefined ? bestParsed.isoUtc : best
}

const MAX_SAFE_SECONDS_FOR_MICROS = 9_000_000_000

function isValidFutureSkewSeconds(value: number): boolean {
  return Number.isFinite(value) && value >= 0 && value <= MAX_ALLOWED_FUTURE_SKEW_SECONDS
}

function secondsToMicros(seconds: number): bigint {
  return BigInt(Math.round(seconds * 1_000_000))
}

function dateToEpochMicros(date: Date): bigint | undefined {
  const ms = date.getTime()
  if (!Number.isFinite(ms)) {
    return undefined
  }
  return BigInt(Math.trunc(ms)) * 1_000n
}

function isFutureSkewedAgainstMicros(
  observedAt: string,
  referenceMicros: bigint,
  maxFutureSkewSeconds: number,
): boolean {
  const parsed = parseIsoUtcMicros(observedAt)
  if (parsed === undefined || !isValidFutureSkewSeconds(maxFutureSkewSeconds)) {
    return true
  }
  return parsed.epochMicros - referenceMicros > secondsToMicros(maxFutureSkewSeconds)
}

function isFutureSkewedAtReceipt(
  observedAt: string,
  receivedAt: string,
  maxFutureSkewSeconds: number,
): boolean {
  const receivedParsed = parseIsoUtcMicros(receivedAt)
  if (receivedParsed === undefined) {
    return true
  }
  return isFutureSkewedAgainstMicros(observedAt, receivedParsed.epochMicros, maxFutureSkewSeconds)
}

/**
 * Returns true when an observation timestamp is invalid or exceeds the allowed
 * future clock-skew tolerance relative to `now` (evaluated at exact microsecond
 * precision).
 */
export function isFutureSkewedTimestamp(
  observedAt: string,
  now: Date,
  maxFutureSkewSeconds: number = DEFAULT_MAX_FUTURE_SKEW_SECONDS,
): boolean {
  const nowMicros = dateToEpochMicros(now)
  if (nowMicros === undefined) {
    return true
  }
  return isFutureSkewedAgainstMicros(observedAt, nowMicros, maxFutureSkewSeconds)
}

/**
 * Evaluates orthogonal freshness (`fresh` vs `stale`) from an observation
 * timestamp against `now`, `maxAgeSeconds`, `maxFutureSkewSeconds`, and
 * optional receipt-time trust metadata. Fails closed to `stale` for invalid,
 * future-dated, or receipt-time-untrusted timestamps, and never collapses
 * `stale` into `unknown` or `unavailable`.
 */
export function computeStateFreshnessStatus(
  observedAt: string,
  now: Date,
  maxAgeSeconds: number,
  maxFutureSkewSeconds: number = DEFAULT_MAX_FUTURE_SKEW_SECONDS,
  receipt?: StateFreshnessReceiptMetadata,
): StateFreshnessStatusT {
  const observedParsed = parseIsoUtcMicros(observedAt)
  const nowMicros = dateToEpochMicros(now)
  if (
    observedParsed === undefined ||
    nowMicros === undefined ||
    !Number.isFinite(maxAgeSeconds) ||
    maxAgeSeconds <= 0 ||
    maxAgeSeconds > MAX_SAFE_SECONDS_FOR_MICROS ||
    !isValidFutureSkewSeconds(maxFutureSkewSeconds)
  ) {
    return 'stale'
  }
  if (receipt?.untrustedFutureSkewAtReceipt === true) {
    return 'stale'
  }
  if (
    receipt?.receivedAt !== undefined &&
    isFutureSkewedAtReceipt(observedAt, receipt.receivedAt, maxFutureSkewSeconds)
  ) {
    return 'stale'
  }
  if (observedParsed.epochMicros - nowMicros > secondsToMicros(maxFutureSkewSeconds)) {
    return 'stale'
  }
  const ageMicros = nowMicros - observedParsed.epochMicros
  return ageMicros > secondsToMicros(maxAgeSeconds) ? 'stale' : 'fresh'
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
      sourceKind: 'cover',
      position: 'opening',
      observedAt: reading.observedAt,
      receivedAt: reading.receivedAt,
    }
  }

  if (rawState === 'closing') {
    return {
      kind: 'known',
      sourceKind: 'cover',
      position: 'closing',
      observedAt: reading.observedAt,
      receivedAt: reading.receivedAt,
    }
  }

  if (rawState === 'stopped' || rawState === 'partial') {
    return {
      kind: 'known',
      sourceKind: 'cover',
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
          sourceKind: 'cover',
          position: 'stopped_or_partial',
          observedAt: reading.observedAt,
          receivedAt: reading.receivedAt,
        }
      }

      if (rawState === 'open' && rawCurrentPosition === 0) {
        return {
          kind: 'ambiguous',
          reasonCode: 'partial_transition_conflict',
          candidates: ['open', 'closed'],
          detail: 'Garage door cover state and numeric position attribute disagree.',
        }
      }

      if (rawState === 'closed' && rawCurrentPosition === 100) {
        return {
          kind: 'ambiguous',
          reasonCode: 'partial_transition_conflict',
          candidates: ['open', 'closed'],
          detail: 'Garage door cover state and numeric position attribute disagree.',
        }
      }
    }

    return {
      kind: 'known',
      sourceKind: 'cover',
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
        sourceKind: 'binary_sensor',
        position: 'open',
        observedAt: reading.observedAt,
        receivedAt: reading.receivedAt,
      }
    case 'off':
      return {
        kind: 'known',
        sourceKind: 'binary_sensor',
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

function classifyConflictingTieReading(reading: CachedHaEntityState): SingleReadingClassification {
  const tieStates = reading.conflictingTieStates
  if (tieStates !== undefined && tieStates.length >= 2) {
    const physicalPositions = new Set<GarageDoorKnownPositionT>()
    for (const candidateState of tieStates) {
      const sub = classifySingleReading({
        state: candidateState,
        observedAt: reading.observedAt,
        receivedAt: reading.receivedAt,
      })
      switch (sub.kind) {
        case 'known':
          physicalPositions.add(sub.position)
          break
        case 'ambiguous':
          for (const candidate of sub.candidates) {
            physicalPositions.add(candidate)
          }
          break
        case 'unavailable':
        case 'unknown':
          break
      }
    }
    if (physicalPositions.size >= 2) {
      return {
        kind: 'ambiguous',
        reasonCode: 'conflicting_sources',
        candidates: sortCandidateStates(physicalPositions),
        detail:
          'Conflicting garage door states arrived at the exact same microsecond timestamp and cannot be ordered safely.',
      }
    }
  }
  return {
    kind: 'unknown',
    reasonCode: 'sensor_indeterminate',
    detail:
      'Conflicting garage door readings arrived at the exact same microsecond timestamp and cannot be ordered safely.',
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

function sortCandidateStates(
  candidates: ReadonlySet<GarageDoorKnownPositionT>,
): GarageDoorKnownPositionT[] {
  return Array.from(candidates).sort(
    (a, b) => KNOWN_POSITION_SORT_ORDER[a] - KNOWN_POSITION_SORT_ORDER[b],
  )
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
    if (reading.conflictingTieAtSameInstant === true) {
      if (
        reading.untrustedFutureSkewAtReceipt === true ||
        isFutureSkewedTimestamp(reading.observedAt, input.now, maxFutureSkewSeconds) ||
        isFutureSkewedAtReceipt(reading.observedAt, reading.receivedAt, maxFutureSkewSeconds)
      ) {
        return {
          kind: 'unknown',
          reasonCode: 'sensor_indeterminate',
          detail:
            'Sensor observation timestamp exceeded allowable future clock skew; state cannot be established as current.',
        }
      }
      return classifyConflictingTieReading(reading)
    }

    const classified = classifySingleReading(reading)
    if (classified.kind === 'known') {
      if (
        reading.untrustedFutureSkewAtReceipt === true ||
        isFutureSkewedTimestamp(classified.observedAt, input.now, maxFutureSkewSeconds) ||
        isFutureSkewedAtReceipt(classified.observedAt, reading.receivedAt, maxFutureSkewSeconds)
      ) {
        return {
          kind: 'unknown',
          reasonCode: 'sensor_indeterminate',
          detail:
            'Sensor observation timestamp exceeds allowable future clock skew; state cannot be established as current.',
        }
      }
      return {
        ...classified,
        ...(reading.untrustedFutureSkewAtReceipt !== undefined
          ? { untrustedFutureSkewAtReceipt: reading.untrustedFutureSkewAtReceipt }
          : {}),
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
              {
                receivedAt: single.receivedAt,
                ...(single.untrustedFutureSkewAtReceipt !== undefined
                  ? { untrustedFutureSkewAtReceipt: single.untrustedFutureSkewAtReceipt }
                  : {}),
              },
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
          reason_code: single.reasonCode,
          candidate_states: sortCandidateStates(new Set(single.candidates)),
          detail: single.detail,
          evaluated_at: evaluatedAt,
        })
    }
  }

  // Multi-sensor reconciliation (household-state@2.0.0):
  // - Compatible cover + companion binary_sensor non-closed confirmation:
  //   A binary garage-door contact/tilt sensor can only report `off` (`closed`)
  //   or `on` (`open` / not-closed). When every cover reading agrees on a single
  //   transitional or partial non-closed state (`opening`, `closing`, or
  //   `stopped_or_partial`), every companion binary sensor reports `open`
  //   (not-closed), and no individual sensor reported an internal ambiguity,
  //   those physical readings are compatible rather than conflicting.
  // - Any genuine physical conflict (>= 2 distinct non-compatible
  //   GarageDoorKnownPosition values) always yields `ambiguous`
  //   (`conflicting_sources`) with ONLY physical candidates.
  // - Otherwise, any missing, unknown, unparseable, or future-skewed companion
  //   sensor fails closed as `unknown` (`sensor_indeterminate`, or unified
  //   unknown reason when all sensors are unknown) — never collapsing to
  //   `known/closed`.
  // - Otherwise, any unavailable/offline companion sensor fails closed as
  //   `unavailable` (`device_offline`, naming `home-assistant-readonly-adapter`).
  // - Only unanimous (or compatible non-closed cover + binary_sensor)
  //   established physical observations reconcile to `known`.
  const physicalPositions = new Set<GarageDoorKnownPositionT>()
  const knownReadings: Array<{
    readonly sourceKind: 'cover' | 'binary_sensor'
    readonly position: GarageDoorKnownPositionT
    readonly observedAt: string
    readonly receivedAt: string
    readonly untrustedFutureSkewAtReceipt?: boolean
  }> = []
  let hasSingleReadingAmbiguous = false
  let hasUnknown = false
  let hasUnavailable = false
  let allUnavailable = true
  let allUnknown = true
  const unknownReasons = new Set<UnknownStateReasonT>()

  for (const classification of classifications) {
    switch (classification.kind) {
      case 'known':
        allUnavailable = false
        allUnknown = false
        physicalPositions.add(classification.position)
        knownReadings.push(classification)
        break
      case 'unavailable':
        allUnknown = false
        hasUnavailable = true
        break
      case 'unknown':
        allUnavailable = false
        hasUnknown = true
        unknownReasons.add(classification.reasonCode)
        break
      case 'ambiguous':
        allUnavailable = false
        allUnknown = false
        hasSingleReadingAmbiguous = true
        for (const candidate of classification.candidates) {
          physicalPositions.add(candidate)
        }
        break
    }
  }

  let compatibleNonClosedCoverPosition: GarageDoorKnownPositionT | undefined
  if (!hasSingleReadingAmbiguous && physicalPositions.size === 2) {
    const coverPositions = new Set<GarageDoorKnownPositionT>()
    const binaryPositions = new Set<GarageDoorKnownPositionT>()
    for (const reading of knownReadings) {
      if (reading.sourceKind === 'cover') {
        coverPositions.add(reading.position)
      } else {
        binaryPositions.add(reading.position)
      }
    }
    if (coverPositions.size === 1 && binaryPositions.size === 1 && binaryPositions.has('open')) {
      const candidateCoverPosition = Array.from(coverPositions)[0]
      if (
        candidateCoverPosition !== undefined &&
        BINARY_OPEN_COMPATIBLE_COVER_POSITIONS.has(candidateCoverPosition)
      ) {
        compatibleNonClosedCoverPosition = candidateCoverPosition
      }
    }
  }

  if (physicalPositions.size >= 2 && compatibleNonClosedCoverPosition === undefined) {
    return GarageDoorStateOutcome.parse({
      outcome: 'ambiguous',
      resource: input.resource,
      reason_code: 'conflicting_sources',
      candidate_states: sortCandidateStates(physicalPositions),
      detail: 'Multiple sensors reported conflicting physical garage door positions.',
      evaluated_at: evaluatedAt,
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

  if (hasUnknown) {
    return GarageDoorStateOutcome.parse({
      outcome: 'unknown',
      resource: input.resource,
      reason_code: 'sensor_indeterminate',
      detail:
        'One or more configured garage door sensors are missing, unknown, or have an untrusted timestamp; current state cannot be established.',
      evaluated_at: evaluatedAt,
      ...(safeLastKnownObservedAt !== undefined
        ? { last_known_observed_at: safeLastKnownObservedAt }
        : {}),
    })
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

  if (hasUnavailable) {
    return GarageDoorStateOutcome.parse({
      outcome: 'unavailable',
      resource: input.resource,
      unavailable_dependency: HA_READONLY_ADAPTER_DEPENDENCY,
      reason_code: 'device_offline',
      detail:
        'One or more configured garage door sensors reported unavailable; current state cannot be confirmed.',
      evaluated_at: evaluatedAt,
      ...(safeLastKnownObservedAt !== undefined
        ? { last_known_observed_at: safeLastKnownObservedAt }
        : {}),
    })
  }

  const buildReconciledKnownOutcome = (
    position: GarageDoorKnownPositionT,
  ): GarageDoorStateOutcomeT => {
    const firstReading = knownReadings[0]
    // Conservative freshness: use the oldest observation across agreeing sensors
    // (evaluated at exact microsecond precision) so a stale sensor is never
    // masked as fresh by a newer sibling.
    let oldestObservedAt = firstReading?.observedAt ?? evaluatedAt
    let oldestObservedMicros = parseIsoUtcMicros(oldestObservedAt)?.epochMicros
    let latestReceivedAt = firstReading?.receivedAt ?? evaluatedAt
    let latestReceivedMicros = parseIsoUtcMicros(latestReceivedAt)?.epochMicros
    let oldestReceivedAt = firstReading?.receivedAt ?? evaluatedAt
    let anyUntrustedReceipt = firstReading?.untrustedFutureSkewAtReceipt === true

    for (const reading of knownReadings) {
      if (reading.untrustedFutureSkewAtReceipt === true) {
        anyUntrustedReceipt = true
      }
      const obsMicros = parseIsoUtcMicros(reading.observedAt)?.epochMicros
      if (
        obsMicros !== undefined &&
        (oldestObservedMicros === undefined || obsMicros < oldestObservedMicros)
      ) {
        oldestObservedAt = reading.observedAt
        oldestObservedMicros = obsMicros
        oldestReceivedAt = reading.receivedAt
      }
      const recMicros = parseIsoUtcMicros(reading.receivedAt)?.epochMicros
      if (
        recMicros !== undefined &&
        (latestReceivedMicros === undefined || recMicros > latestReceivedMicros)
      ) {
        latestReceivedAt = reading.receivedAt
        latestReceivedMicros = recMicros
      }
    }

    return GarageDoorStateOutcome.parse({
      outcome: 'known',
      resource: input.resource,
      value: { position },
      freshness: {
        status: computeStateFreshnessStatus(
          oldestObservedAt,
          input.now,
          input.maxAgeSeconds,
          maxFutureSkewSeconds,
          {
            receivedAt: oldestReceivedAt,
            ...(anyUntrustedReceipt ? { untrustedFutureSkewAtReceipt: true } : {}),
          },
        ),
        observed_at: oldestObservedAt,
        received_at: latestReceivedAt,
        max_age_seconds: input.maxAgeSeconds,
      },
    })
  }

  if (knownReadings.length === classifications.length) {
    if (physicalPositions.size === 1) {
      const agreed = knownReadings[0]
      if (agreed !== undefined) {
        return buildReconciledKnownOutcome(agreed.position)
      }
    }
    if (compatibleNonClosedCoverPosition !== undefined) {
      return buildReconciledKnownOutcome(compatibleNonClosedCoverPosition)
    }
  }

  return GarageDoorStateOutcome.parse({
    outcome: 'unknown',
    resource: input.resource,
    reason_code: 'sensor_indeterminate',
    detail: 'Garage door state could not be established from the configured sensors.',
    evaluated_at: evaluatedAt,
    ...(safeLastKnownObservedAt !== undefined
      ? { last_known_observed_at: safeLastKnownObservedAt }
      : {}),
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
