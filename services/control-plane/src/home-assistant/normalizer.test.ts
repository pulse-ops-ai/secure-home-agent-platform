import { GarageDoorStateOutcome, type HouseholdResourceRefT } from '@secure-home/contracts'
import { describe, expect, it } from 'vitest'

import {
  DEFAULT_MAX_FUTURE_SKEW_SECONDS,
  HA_READONLY_ADAPTER_DEPENDENCY,
  buildProblemDetailsForGarageDoorOutcome,
  buildWarningsForGarageDoorOutcome,
  computeStateFreshnessStatus,
  isFutureSkewedTimestamp,
  normalizeGarageDoorState,
  resolveHaObservedAt,
  type CachedHaEntityState,
} from './normalizer.js'
import { normalizeHaTimestampToUtcIso, parseIsoUtcMicros, type HaEntityState } from './protocol.js'

const GARAGE_RESOURCE: HouseholdResourceRefT = {
  kind: 'device',
  id: 'door:garage-main',
  sensitivity: 'household-sensitive',
  home_id: 'home:primary',
  area_id: 'area:garage',
  capability_class: 'capability:garage_door',
}

function makeReading(
  overrides: Partial<HaEntityState> & {
    readonly observedAt?: string
    readonly receivedAt?: string
    readonly untrustedFutureSkewAtReceipt?: boolean
    readonly conflictingTieAtSameInstant?: boolean
    readonly conflictingTieStates?: readonly HaEntityState[]
  } = {},
): CachedHaEntityState {
  const state: HaEntityState = {
    entity_id: overrides.entity_id ?? 'cover.garage_main',
    state: overrides.state ?? 'closed',
    attributes: overrides.attributes ?? { device_class: 'garage' },
    last_changed: overrides.last_changed ?? '2026-08-06T12:00:00.000Z',
    last_updated: overrides.last_updated ?? '2026-08-06T12:00:00.000Z',
    ...(overrides.last_reported !== undefined ? { last_reported: overrides.last_reported } : {}),
  }
  return {
    state,
    observedAt: overrides.observedAt ?? resolveHaObservedAt(state),
    receivedAt: overrides.receivedAt ?? '2026-08-06T12:00:01.000Z',
    ...(overrides.untrustedFutureSkewAtReceipt !== undefined
      ? { untrustedFutureSkewAtReceipt: overrides.untrustedFutureSkewAtReceipt }
      : {}),
    ...(overrides.conflictingTieAtSameInstant !== undefined
      ? { conflictingTieAtSameInstant: overrides.conflictingTieAtSameInstant }
      : {}),
    ...(overrides.conflictingTieStates !== undefined
      ? { conflictingTieStates: overrides.conflictingTieStates }
      : {}),
  }
}

describe('parseIsoUtcMicros and normalizeHaTimestampToUtcIso', () => {
  it('preserves full microsecond precision without collapsing sub-millisecond timestamps', () => {
    const earlier = parseIsoUtcMicros('2026-12-28T12:00:00.123456+00:00')
    const later = parseIsoUtcMicros('2026-12-28T12:00:00.123789+00:00')
    expect(earlier).toBeDefined()
    expect(later).toBeDefined()
    if (earlier !== undefined && later !== undefined) {
      expect(earlier.isoUtc).toBe('2026-12-28T12:00:00.123456Z')
      expect(earlier.isoUtcMillis).toBe('2026-12-28T12:00:00.123Z')
      expect(later.isoUtc).toBe('2026-12-28T12:00:00.123789Z')
      expect(later.isoUtcMillis).toBe('2026-12-28T12:00:00.123Z')
      expect(later.epochMicros - earlier.epochMicros).toBe(333n)
    }

    expect(normalizeHaTimestampToUtcIso('2026-08-06T12:00:00.123456+00:00')).toBe(
      '2026-08-06T12:00:00.123456Z',
    )
    expect(normalizeHaTimestampToUtcIso('2026-08-06T12:00:00.123000+00:00')).toBe(
      '2026-08-06T12:00:00.123Z',
    )
    expect(normalizeHaTimestampToUtcIso('2026-08-06T08:00:00-04:00')).toBe(
      '2026-08-06T12:00:00.000Z',
    )
    expect(normalizeHaTimestampToUtcIso('2026-08-06T12:00:00Z')).toBe('2026-08-06T12:00:00.000Z')
  })

  it('rejects naive timestamps, invalid calendar dates, and invalid offsets', () => {
    expect(normalizeHaTimestampToUtcIso('2026-08-06T12:00:00')).toBeUndefined()
    expect(normalizeHaTimestampToUtcIso('not-a-timestamp')).toBeUndefined()
    expect(parseIsoUtcMicros('2026-02-30T12:00:00Z')).toBeUndefined()
    expect(parseIsoUtcMicros('2026-08-06T24:00:00Z')).toBeUndefined()
    expect(parseIsoUtcMicros('2026-08-06T12:00:00+25:00')).toBeUndefined()
  })

  it('selects the most recent microsecond timestamp in resolveHaObservedAt', () => {
    const resolved = resolveHaObservedAt({
      entity_id: 'cover.garage_main',
      state: 'open',
      attributes: {},
      last_changed: '2026-12-28T12:00:00.123456Z',
      last_updated: '2026-12-28T12:00:00.123789Z',
    })
    expect(resolved).toBe('2026-12-28T12:00:00.123789Z')
  })
})

describe('normalizeGarageDoorState (Issue #29)', () => {
  const nowFresh = new Date('2026-08-06T12:00:30.000Z')

  it('maps established Home Assistant cover physical positions into validated known outcomes', () => {
    const cases = [
      { state: 'open', attributes: {}, expected: 'open' },
      { state: 'open', attributes: { current_position: 100 }, expected: 'open' },
      { state: 'closed', attributes: {}, expected: 'closed' },
      { state: 'closed', attributes: { current_position: 0 }, expected: 'closed' },
      { state: 'opening', attributes: {}, expected: 'opening' },
      { state: 'closing', attributes: {}, expected: 'closing' },
      { state: 'stopped', attributes: {}, expected: 'stopped_or_partial' },
      { state: 'open', attributes: { current_position: 1 }, expected: 'stopped_or_partial' },
      { state: 'open', attributes: { current_position: 45 }, expected: 'stopped_or_partial' },
      { state: 'open', attributes: { current_position: 99 }, expected: 'stopped_or_partial' },
      { state: 'closed', attributes: { current_position: 12 }, expected: 'stopped_or_partial' },
    ] as const

    for (const testCase of cases) {
      const outcome = normalizeGarageDoorState({
        resource: GARAGE_RESOURCE,
        readings: [makeReading({ state: testCase.state, attributes: testCase.attributes })],
        connectionState: 'connected',
        maxAgeSeconds: 60,
        now: nowFresh,
      })

      expect(() => GarageDoorStateOutcome.parse(outcome)).not.toThrow()
      expect(outcome.outcome).toBe('known')
      if (outcome.outcome === 'known') {
        expect(outcome.value.position).toBe(testCase.expected)
        expect(outcome.freshness.status).toBe('fresh')
        expect(outcome.freshness.observed_at).toBe('2026-08-06T12:00:00.000Z')
        expect(outcome.freshness.received_at).toBe('2026-08-06T12:00:01.000Z')
        expect(outcome.freshness.max_age_seconds).toBe(60)
      }
      // Provider-neutral contract guarantee: never leak HA entity_id in normalized output.
      expect(JSON.stringify(outcome)).not.toContain('cover.garage_main')
    }
  })

  it('keeps freshness orthogonal: stale transitions preserve known position without collapsing to unknown or unavailable', () => {
    const reading = makeReading({
      state: 'closed',
      observedAt: '2026-08-06T12:00:00.000Z',
      receivedAt: '2026-08-06T12:00:01.000Z',
    })

    expect(
      computeStateFreshnessStatus(
        '2026-08-06T12:00:00.000Z',
        new Date('2026-08-06T12:01:00.000Z'),
        60,
      ),
    ).toBe('fresh')
    expect(
      computeStateFreshnessStatus(
        '2026-08-06T12:00:00.000Z',
        new Date('2026-08-06T12:01:00.001Z'),
        60,
      ),
    ).toBe('stale')
    // Invalid timestamps must fail closed as stale rather than returning fresh (M5).
    expect(
      computeStateFreshnessStatus('not-a-date', new Date('2026-08-06T12:00:05.000Z'), 60),
    ).toBe('stale')
    expect(computeStateFreshnessStatus('2026-08-06T12:00:00.000Z', new Date('invalid'), 60)).toBe(
      'stale',
    )

    const staleOutcome = normalizeGarageDoorState({
      resource: GARAGE_RESOURCE,
      readings: [reading],
      connectionState: 'connected',
      maxAgeSeconds: 60,
      now: new Date('2026-08-06T12:02:00.000Z'),
    })

    expect(staleOutcome.outcome).toBe('known')
    if (staleOutcome.outcome === 'known') {
      expect(staleOutcome.value.position).toBe('closed')
      expect(staleOutcome.freshness.status).toBe('stale')
      expect(staleOutcome.freshness.observed_at).toBe('2026-08-06T12:00:00.000Z')
    }

    const warnings = buildWarningsForGarageDoorOutcome(staleOutcome)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]?.code).toBe('freshness.stale')

    expect(buildProblemDetailsForGarageDoorOutcome(staleOutcome)).toBeUndefined()
    const strictProblem = buildProblemDetailsForGarageDoorOutcome(staleOutcome, {
      treatStaleAsProblem: true,
    })
    expect(strictProblem?.code).toBe('state.stale')
  })

  it('preserves unknown, unmapped, never_observed, and unavailable explicitly and never collapses them into closed', () => {
    const unknownOutcome = normalizeGarageDoorState({
      resource: GARAGE_RESOURCE,
      readings: [makeReading({ state: 'unknown' })],
      connectionState: 'connected',
      maxAgeSeconds: 60,
      now: nowFresh,
      lastKnownObservedAt: '2026-08-06T11:30:00.000Z',
    })
    expect(unknownOutcome.outcome).toBe('unknown')
    if (unknownOutcome.outcome === 'unknown') {
      expect(unknownOutcome.reason_code).toBe('sensor_indeterminate')
      expect(unknownOutcome.last_known_observed_at).toBe('2026-08-06T11:30:00.000Z')
    }

    const unmappedOutcome = normalizeGarageDoorState({
      resource: GARAGE_RESOURCE,
      readings: [makeReading({ state: 'jammed' })],
      connectionState: 'connected',
      maxAgeSeconds: 60,
      now: nowFresh,
    })
    expect(unmappedOutcome.outcome).toBe('unknown')
    if (unmappedOutcome.outcome === 'unknown') {
      expect(unmappedOutcome.reason_code).toBe('unmapped_source_state')
    }

    const badPositionOutcome = normalizeGarageDoorState({
      resource: GARAGE_RESOURCE,
      readings: [makeReading({ state: 'closed', attributes: { current_position: 150 } })],
      connectionState: 'connected',
      maxAgeSeconds: 60,
      now: nowFresh,
    })
    expect(badPositionOutcome.outcome).toBe('unknown')
    if (badPositionOutcome.outcome === 'unknown') {
      expect(badPositionOutcome.reason_code).toBe('sensor_indeterminate')
    }

    const neverObservedOutcome = normalizeGarageDoorState({
      resource: GARAGE_RESOURCE,
      readings: [],
      connectionState: 'connected',
      maxAgeSeconds: 60,
      now: nowFresh,
    })
    expect(neverObservedOutcome.outcome).toBe('unknown')
    if (neverObservedOutcome.outcome === 'unknown') {
      expect(neverObservedOutcome.reason_code).toBe('never_observed')
    }

    const deviceUnavailableOutcome = normalizeGarageDoorState({
      resource: GARAGE_RESOURCE,
      readings: [makeReading({ state: 'unavailable' })],
      connectionState: 'connected',
      maxAgeSeconds: 60,
      now: nowFresh,
      lastKnownObservedAt: '2026-08-06T11:45:00.000Z',
    })
    expect(deviceUnavailableOutcome.outcome).toBe('unavailable')
    if (deviceUnavailableOutcome.outcome === 'unavailable') {
      expect(deviceUnavailableOutcome.unavailable_dependency).toBe(HA_READONLY_ADAPTER_DEPENDENCY)
      expect(deviceUnavailableOutcome.reason_code).toBe('device_offline')
      expect(deviceUnavailableOutcome.last_known_observed_at).toBe('2026-08-06T11:45:00.000Z')
    }

    expect(buildWarningsForGarageDoorOutcome(unknownOutcome)[0]?.code).toBe('state.unknown')
    expect(buildWarningsForGarageDoorOutcome(deviceUnavailableOutcome)[0]?.code).toBe(
      'state.unavailable',
    )
    expect(buildProblemDetailsForGarageDoorOutcome(deviceUnavailableOutcome)?.code).toBe(
      'state.unavailable',
    )
    expect(buildProblemDetailsForGarageDoorOutcome(unknownOutcome)?.code).toBe('state.unknown')
  })

  it('reports unavailable naming home-assistant-readonly-adapter whenever adapter is not connected', () => {
    const cachedClosed = makeReading({ state: 'closed' })

    for (const transientState of [
      'disconnected',
      'connecting',
      'authenticating',
      'reconnecting',
    ] as const) {
      const outcome = normalizeGarageDoorState({
        resource: GARAGE_RESOURCE,
        readings: [cachedClosed],
        connectionState: transientState,
        maxAgeSeconds: 60,
        now: nowFresh,
        lastKnownObservedAt: '2026-08-06T12:00:00.000Z',
      })
      expect(outcome.outcome).toBe('unavailable')
      if (outcome.outcome === 'unavailable') {
        expect(outcome.unavailable_dependency).toBe(HA_READONLY_ADAPTER_DEPENDENCY)
        expect(outcome.reason_code).toBe('dependency_unreachable')
        expect(outcome.last_known_observed_at).toBe('2026-08-06T12:00:00.000Z')
      }
    }

    for (const terminalState of ['auth_failed', 'closed'] as const) {
      const outcome = normalizeGarageDoorState({
        resource: GARAGE_RESOURCE,
        readings: [cachedClosed],
        connectionState: terminalState,
        maxAgeSeconds: 60,
        now: nowFresh,
      })
      expect(outcome.outcome).toBe('unavailable')
      if (outcome.outcome === 'unavailable') {
        expect(outcome.unavailable_dependency).toBe(HA_READONLY_ADAPTER_DEPENDENCY)
        expect(outcome.reason_code).toBe('adapter_unavailable')
      }
    }
  })

  it('produces ambiguous outcomes when state and current_position disagree or when multiple sensors conflict', () => {
    const contradictoryClosed = normalizeGarageDoorState({
      resource: GARAGE_RESOURCE,
      readings: [makeReading({ state: 'closed', attributes: { current_position: 100 } })],
      connectionState: 'connected',
      maxAgeSeconds: 60,
      now: nowFresh,
    })
    expect(contradictoryClosed.outcome).toBe('ambiguous')
    if (contradictoryClosed.outcome === 'ambiguous') {
      expect(contradictoryClosed.reason_code).toBe('partial_transition_conflict')
      expect(contradictoryClosed.candidate_states).toEqual(['open', 'closed'])
    }

    const conflictingSensors = normalizeGarageDoorState({
      resource: GARAGE_RESOURCE,
      readings: [
        makeReading({ entity_id: 'cover.garage_main', state: 'closed' }),
        makeReading({
          entity_id: 'binary_sensor.garage_main_reed',
          state: 'on',
          attributes: { device_class: 'garage_door' },
        }),
      ],
      connectionState: 'connected',
      maxAgeSeconds: 60,
      now: nowFresh,
    })
    expect(conflictingSensors.outcome).toBe('ambiguous')
    if (conflictingSensors.outcome === 'ambiguous') {
      expect(conflictingSensors.reason_code).toBe('conflicting_sensors')
      expect(conflictingSensors.candidate_states).toEqual(['open', 'closed'])
    }
    expect(buildWarningsForGarageDoorOutcome(conflictingSensors)[0]?.code).toBe('state.ambiguous')
    expect(buildProblemDetailsForGarageDoorOutcome(conflictingSensors)?.code).toBe(
      'state.ambiguous',
    )

    // Never trust "closed" if a companion sensor is unavailable or unknown.
    const closedVsUnavailable = normalizeGarageDoorState({
      resource: GARAGE_RESOURCE,
      readings: [
        makeReading({ entity_id: 'cover.garage_main', state: 'closed' }),
        makeReading({
          entity_id: 'binary_sensor.garage_main_tilt',
          state: 'unavailable',
          attributes: { device_class: 'garage_door' },
        }),
      ],
      connectionState: 'connected',
      maxAgeSeconds: 60,
      now: nowFresh,
    })
    expect(closedVsUnavailable.outcome).toBe('ambiguous')
    if (closedVsUnavailable.outcome === 'ambiguous') {
      expect(closedVsUnavailable.candidate_states).toEqual(['closed', 'unavailable'])
    }

    // Never trust "closed" if a configured companion sensor has not reported any state (M4).
    const closedWithMissingCompanion = normalizeGarageDoorState({
      resource: GARAGE_RESOURCE,
      readings: [makeReading({ entity_id: 'cover.garage_main', state: 'closed' })],
      missingSensorCount: 1,
      connectionState: 'connected',
      maxAgeSeconds: 60,
      now: nowFresh,
    })
    expect(closedWithMissingCompanion.outcome).toBe('ambiguous')
    if (closedWithMissingCompanion.outcome === 'ambiguous') {
      expect(closedWithMissingCompanion.reason_code).toBe('conflicting_sensors')
      expect(closedWithMissingCompanion.candidate_states).toEqual(['closed', 'unknown'])
    }
  })

  it('reconciles agreeing multi-sensor readings with conservative oldest-observation freshness', () => {
    const agreeing = normalizeGarageDoorState({
      resource: GARAGE_RESOURCE,
      readings: [
        makeReading({
          entity_id: 'cover.garage_main',
          state: 'closed',
          observedAt: '2026-08-06T12:00:25.000Z',
          receivedAt: '2026-08-06T12:00:26.000Z',
        }),
        makeReading({
          entity_id: 'binary_sensor.garage_main_reed',
          state: 'off',
          attributes: { device_class: 'garage_door' },
          observedAt: '2026-08-06T11:58:00.000Z',
          receivedAt: '2026-08-06T12:00:20.000Z',
        }),
      ],
      connectionState: 'connected',
      maxAgeSeconds: 60,
      now: nowFresh,
    })

    expect(agreeing.outcome).toBe('known')
    if (agreeing.outcome === 'known') {
      expect(agreeing.value.position).toBe('closed')
      expect(agreeing.freshness.status).toBe('stale')
      expect(agreeing.freshness.observed_at).toBe('2026-08-06T11:58:00.000Z')
    }
  })

  it('fails closed on future-dated sensor timestamps beyond allowable clock skew and allows benign small NTP jitter', () => {
    expect(DEFAULT_MAX_FUTURE_SKEW_SECONDS).toBe(5)
    const now = new Date('2026-08-06T12:00:30.000Z')

    // Benign small jitter within default 5s tolerance stays fresh.
    expect(isFutureSkewedTimestamp('2026-08-06T12:00:32.000Z', now)).toBe(false)
    expect(isFutureSkewedTimestamp('2026-08-06T12:00:35.000Z', now)).toBe(false)
    expect(computeStateFreshnessStatus('2026-08-06T12:00:32.000Z', now, 60)).toBe('fresh')
    expect(computeStateFreshnessStatus('2026-08-06T12:00:35.000Z', now, 60)).toBe('fresh')

    const benignJitterOutcome = normalizeGarageDoorState({
      resource: GARAGE_RESOURCE,
      readings: [
        makeReading({
          state: 'closed',
          observedAt: '2026-08-06T12:00:32.000Z',
          receivedAt: '2026-08-06T12:00:30.000Z',
        }),
      ],
      connectionState: 'connected',
      maxAgeSeconds: 60,
      now,
    })
    expect(benignJitterOutcome.outcome).toBe('known')
    if (benignJitterOutcome.outcome === 'known') {
      expect(benignJitterOutcome.value.position).toBe('closed')
      expect(benignJitterOutcome.freshness.status).toBe('fresh')
    }

    // Future-dated timestamps exceeding maxFutureSkewSeconds must NEVER be fresh.
    expect(isFutureSkewedTimestamp('2026-08-06T12:00:35.001Z', now)).toBe(true)
    expect(isFutureSkewedTimestamp('2026-08-06T12:10:30.000Z', now)).toBe(true)
    expect(computeStateFreshnessStatus('2026-08-06T12:00:35.001Z', now, 60)).toBe('stale')
    expect(computeStateFreshnessStatus('2026-08-06T12:10:30.000Z', now, 60)).toBe('stale')
    expect(computeStateFreshnessStatus('2026-08-06T14:00:30.000Z', now, 60)).toBe('stale')

    // Strict zero-skew mode rejects even 1ms in the future while accepting exact `now`.
    expect(computeStateFreshnessStatus('2026-08-06T12:00:30.000Z', now, 60, 0)).toBe('fresh')
    expect(computeStateFreshnessStatus('2026-08-06T12:00:30.001Z', now, 60, 0)).toBe('stale')

    // Invalid skew/age bounds fail closed as stale.
    expect(computeStateFreshnessStatus('2026-08-06T12:00:25.000Z', now, 60, -1)).toBe('stale')
    expect(computeStateFreshnessStatus('2026-08-06T12:00:25.000Z', now, 60, 61)).toBe('stale')
    expect(computeStateFreshnessStatus('2026-08-06T12:00:25.000Z', now, 60, Number.NaN)).toBe(
      'stale',
    )
    expect(computeStateFreshnessStatus('2026-08-06T12:00:25.000Z', now, 0)).toBe('stale')

    // Future-dated closed OR open readings must fail closed as unknown/sensor_indeterminate,
    // never producing an unjustified fresh closed or open result.
    for (const rawPosition of ['closed', 'open'] as const) {
      const futureOutcome = normalizeGarageDoorState({
        resource: GARAGE_RESOURCE,
        readings: [
          makeReading({
            state: rawPosition,
            observedAt: '2026-08-06T12:10:30.000Z',
            receivedAt: '2026-08-06T12:00:30.000Z',
          }),
        ],
        connectionState: 'connected',
        maxAgeSeconds: 60,
        now,
        lastKnownObservedAt: '2026-08-06T12:00:00.000Z',
      })
      expect(() => GarageDoorStateOutcome.parse(futureOutcome)).not.toThrow()
      expect(futureOutcome.outcome).toBe('unknown')
      if (futureOutcome.outcome === 'unknown') {
        expect(futureOutcome.reason_code).toBe('sensor_indeterminate')
        expect(futureOutcome.last_known_observed_at).toBe('2026-08-06T12:00:00.000Z')
      }
    }

    // Future-dated lastKnownObservedAt must be omitted rather than surfaced as history.
    const pollutedHistoryOutcome = normalizeGarageDoorState({
      resource: GARAGE_RESOURCE,
      readings: [
        makeReading({
          state: 'closed',
          observedAt: '2026-08-06T12:10:30.000Z',
          receivedAt: '2026-08-06T12:00:30.000Z',
        }),
      ],
      connectionState: 'connected',
      maxAgeSeconds: 60,
      now,
      lastKnownObservedAt: '2026-08-06T12:10:30.000Z',
    })
    expect(pollutedHistoryOutcome.outcome).toBe('unknown')
    if (pollutedHistoryOutcome.outcome === 'unknown') {
      expect(pollutedHistoryOutcome.last_known_observed_at).toBeUndefined()
    }

    // Multi-sensor safety: one future-dated closed sensor + one fresh closed sensor yields ambiguous.
    const mixedSkewOutcome = normalizeGarageDoorState({
      resource: GARAGE_RESOURCE,
      readings: [
        makeReading({
          entity_id: 'cover.garage_main',
          state: 'closed',
          observedAt: '2026-08-06T12:10:30.000Z',
          receivedAt: '2026-08-06T12:00:30.000Z',
        }),
        makeReading({
          entity_id: 'binary_sensor.garage_main_reed',
          state: 'off',
          attributes: { device_class: 'garage_door' },
          observedAt: '2026-08-06T12:00:25.000Z',
          receivedAt: '2026-08-06T12:00:26.000Z',
        }),
      ],
      connectionState: 'connected',
      maxAgeSeconds: 60,
      now,
    })
    expect(mixedSkewOutcome.outcome).toBe('ambiguous')
    if (mixedSkewOutcome.outcome === 'ambiguous') {
      expect(mixedSkewOutcome.reason_code).toBe('conflicting_sensors')
      expect(mixedSkewOutcome.candidate_states).toEqual(['closed', 'unknown'])
    }

    // Strict maxFutureSkewSeconds: 0 downgrades even +1s reading to unknown/sensor_indeterminate.
    const strictZeroOutcome = normalizeGarageDoorState({
      resource: GARAGE_RESOURCE,
      readings: [
        makeReading({
          state: 'closed',
          observedAt: '2026-08-06T12:00:31.000Z',
          receivedAt: '2026-08-06T12:00:30.000Z',
        }),
      ],
      connectionState: 'connected',
      maxAgeSeconds: 60,
      maxFutureSkewSeconds: 0,
      now,
    })
    expect(strictZeroOutcome.outcome).toBe('unknown')
    if (strictZeroOutcome.outcome === 'unknown') {
      expect(strictZeroOutcome.reason_code).toBe('sensor_indeterminate')
    }
  })

  it('never promotes a receipt-time future-skewed reading to known/fresh after local clock catches up', () => {
    const caughtUpNow = new Date('2026-08-06T12:10:35.000Z')

    // Flagged untrusted at receipt (T0=12:00:30, observedAt=12:10:30), evaluated after clock catches up at 12:10:35.
    expect(
      computeStateFreshnessStatus('2026-08-06T12:10:30.000Z', caughtUpNow, 60, 5, {
        receivedAt: '2026-08-06T12:00:30.000Z',
        untrustedFutureSkewAtReceipt: true,
      }),
    ).toBe('stale')

    // Even without the explicit boolean, receivedAt < observedAt - maxFutureSkewSeconds fails closed.
    expect(
      computeStateFreshnessStatus('2026-08-06T12:10:30.000Z', caughtUpNow, 60, 5, {
        receivedAt: '2026-08-06T12:00:30.000Z',
      }),
    ).toBe('stale')

    const caughtUpByFlag = normalizeGarageDoorState({
      resource: GARAGE_RESOURCE,
      readings: [
        makeReading({
          state: 'closed',
          observedAt: '2026-08-06T12:10:30.000Z',
          receivedAt: '2026-08-06T12:00:30.000Z',
          untrustedFutureSkewAtReceipt: true,
        }),
      ],
      connectionState: 'connected',
      maxAgeSeconds: 60,
      now: caughtUpNow,
    })
    expect(() => GarageDoorStateOutcome.parse(caughtUpByFlag)).not.toThrow()
    expect(caughtUpByFlag.outcome).toBe('unknown')
    if (caughtUpByFlag.outcome === 'unknown') {
      expect(caughtUpByFlag.reason_code).toBe('sensor_indeterminate')
    }

    const caughtUpByReceiptTimestamp = normalizeGarageDoorState({
      resource: GARAGE_RESOURCE,
      readings: [
        makeReading({
          state: 'closed',
          observedAt: '2026-08-06T12:10:30.000Z',
          receivedAt: '2026-08-06T12:00:30.000Z',
        }),
      ],
      connectionState: 'connected',
      maxAgeSeconds: 60,
      now: caughtUpNow,
    })
    expect(caughtUpByReceiptTimestamp.outcome).toBe('unknown')
    if (caughtUpByReceiptTimestamp.outcome === 'unknown') {
      expect(caughtUpByReceiptTimestamp.reason_code).toBe('sensor_indeterminate')
    }
  })

  it('fails closed on unorderable conflicting microsecond ties without picking an arbitrary winner', () => {
    const tieTimestamp = '2026-12-28T12:00:00.123456Z'
    const tieNow = new Date('2026-12-28T12:00:05.000Z')

    const physicalTie = normalizeGarageDoorState({
      resource: GARAGE_RESOURCE,
      readings: [
        makeReading({
          state: 'open',
          last_changed: tieTimestamp,
          last_updated: tieTimestamp,
          observedAt: tieTimestamp,
          receivedAt: '2026-12-28T12:00:01.000Z',
          conflictingTieAtSameInstant: true,
          conflictingTieStates: [
            {
              entity_id: 'cover.garage_main',
              state: 'open',
              attributes: { device_class: 'garage' },
              last_changed: tieTimestamp,
              last_updated: tieTimestamp,
            },
            {
              entity_id: 'cover.garage_main',
              state: 'closed',
              attributes: { device_class: 'garage' },
              last_changed: tieTimestamp,
              last_updated: tieTimestamp,
            },
          ],
        }),
      ],
      connectionState: 'connected',
      maxAgeSeconds: 60,
      now: tieNow,
    })
    expect(() => GarageDoorStateOutcome.parse(physicalTie)).not.toThrow()
    expect(physicalTie.outcome).toBe('ambiguous')
    if (physicalTie.outcome === 'ambiguous') {
      expect(physicalTie.reason_code).toBe('conflicting_sources')
      expect(physicalTie.candidate_states).toEqual(['open', 'closed'])
    }

    const nonPhysicalTie = normalizeGarageDoorState({
      resource: GARAGE_RESOURCE,
      readings: [
        makeReading({
          state: 'jammed',
          last_changed: tieTimestamp,
          last_updated: tieTimestamp,
          observedAt: tieTimestamp,
          receivedAt: '2026-12-28T12:00:01.000Z',
          conflictingTieAtSameInstant: true,
        }),
      ],
      connectionState: 'connected',
      maxAgeSeconds: 60,
      now: tieNow,
    })
    expect(() => GarageDoorStateOutcome.parse(nonPhysicalTie)).not.toThrow()
    expect(nonPhysicalTie.outcome).toBe('unknown')
    if (nonPhysicalTie.outcome === 'unknown') {
      expect(nonPhysicalTie.reason_code).toBe('sensor_indeterminate')
    }
  })
})
