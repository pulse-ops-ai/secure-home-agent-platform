/**
 * Unit and hostile tests for household audit & outcome event contracts
 * (`household-domain-contracts`, Issue #28: EX-HH-003, ADV-005).
 */
import { describe, expect, it } from 'vitest'
import {
  HOUSEHOLD_AUDIT_EVENT_ID,
  HOUSEHOLD_AUDIT_EVENT_VERSION,
  HOUSEHOLD_EVENT_TYPES,
  HouseholdAuditEvent,
  type HouseholdAuditEventT,
} from './household-audit-events.js'

const BASE_ATTRIBUTION = {
  contract_id: HOUSEHOLD_AUDIT_EVENT_ID,
  contract_version: HOUSEHOLD_AUDIT_EVENT_VERSION,
  event_id: 'evt-01j0000000000000000000001',
  occurred_at: '2026-08-06T12:00:01Z',
  request_id: 'req-01j0000000000000000000001',
  correlation_id: 'corr-01j0000000000000000000001',
  causation_id: 'evt-01j0000000000000000000000',
  boundary: 'control_plane' as const,
  principal: {
    sub: 'agent:garage-reader-run-1',
    principal_type: 'agent' as const,
    acting: { kind: 'delegated' as const, sub: 'user:household-owner-1' },
  },
  agent_provenance: {
    run_id: 'run-01j0000000000000000000001',
    profile: {
      name: 'household-readonly',
      version: '1.0.0',
      digest: 'sha256:0000000000000000000000000000000000000000000000000000000000000000',
    },
  },
}

const GARAGE_RESOURCE = {
  kind: 'device' as const,
  id: 'door:garage-main',
  sensitivity: 'household-sensitive' as const,
  home_id: 'home:primary',
  area_id: 'area:garage',
  capability_class: 'capability:garage_door',
}

describe('household audit events (EX-HH-003, ADV-005)', () => {
  it('validates every closed dotted event variant with mandatory attribution', () => {
    const events: HouseholdAuditEventT[] = [
      HouseholdAuditEvent.parse({
        ...BASE_ATTRIBUTION,
        event_type: 'household.authn.succeeded',
        outcome: 'succeeded',
        deciding_control: 'authentication',
        reason_code: 'authentication_succeeded',
      }),
      HouseholdAuditEvent.parse({
        ...BASE_ATTRIBUTION,
        event_type: 'household.authn.failed',
        outcome: 'failed',
        deciding_control: 'authentication',
        reason_code: 'authentication_invalid',
      }),
      HouseholdAuditEvent.parse({
        ...BASE_ATTRIBUTION,
        boundary: 'policy_decision_point',
        event_type: 'household.authz.decided',
        outcome: 'denied',
        deciding_control: 'authorization',
        reason_code: 'delegation_missing',
        decision_id: 'dec-01j0000000000000000000001',
        action: 'household.garage.read',
        resource: GARAGE_RESOURCE,
        policy_model_version: '1.0.0',
      }),
      HouseholdAuditEvent.parse({
        ...BASE_ATTRIBUTION,
        boundary: 'action_mediation',
        event_type: 'household.authz.binding_failure',
        outcome: 'binding_failure',
        deciding_control: 'authorization',
        reason_code: 'binding_mismatch',
        decision_id: 'dec-01j0000000000000000000002',
        expected_action: 'household.garage.read',
        observed_action: 'household.garage.close',
        expected_resource_id: 'door:garage-side',
        observed_resource_id: 'door:garage-main',
        mismatch_kind: 'resource_id',
        policy_model_version: '1.0.0',
      }),
      HouseholdAuditEvent.parse({
        ...BASE_ATTRIBUTION,
        event_type: 'household.state.read',
        outcome: 'succeeded',
        deciding_control: 'authorization',
        reason_code: 'relationship_permitted',
        operation_id: 'garage.getDoorState',
        resource: GARAGE_RESOURCE,
        state_outcome: 'known',
        freshness_status: 'stale',
        decision_id: 'dec-01j0000000000000000000003',
      }),
      HouseholdAuditEvent.parse({
        ...BASE_ATTRIBUTION,
        principal: {
          sub: 'agent:autonomous-check-1',
          principal_type: 'agent',
          acting: { kind: 'autonomous' },
        },
        event_type: 'household.degraded.refused',
        outcome: 'degraded_refused',
        deciding_control: 'authorization',
        reason_code: 'bounded_authority_unimplemented',
        operation_id: 'garage.getDoorState',
        action: 'household.garage.read',
        resource: GARAGE_RESOURCE,
        outage_mode: 'authz_unreachable',
        declared_degraded_class: 'BOUNDED',
        effective_degraded_posture: 'FAIL_CLOSED',
        unavailable_dependency: 'policy-decision-point',
      }),
    ]

    expect(events.map((e) => e.event_type)).toEqual([...HOUSEHOLD_EVENT_TYPES])
  })

  it('keeps binding_failure strictly distinct from denied (ADV-005)', () => {
    expect(
      HouseholdAuditEvent.safeParse({
        ...BASE_ATTRIBUTION,
        boundary: 'action_mediation',
        event_type: 'household.authz.binding_failure',
        outcome: 'denied',
        deciding_control: 'authorization',
        reason_code: 'binding_mismatch',
        decision_id: 'dec-01j0000000000000000000002',
        expected_action: 'household.garage.read',
        observed_action: 'household.garage.close',
        expected_resource_id: 'door:garage-side',
        observed_resource_id: 'door:garage-main',
        mismatch_kind: 'resource_id',
      }).success,
    ).toBe(false)
  })

  it('requires unavailable_dependency on household.degraded.refused and rejects extra payload slots', () => {
    expect(
      HouseholdAuditEvent.safeParse({
        ...BASE_ATTRIBUTION,
        event_type: 'household.degraded.refused',
        outcome: 'degraded_refused',
        deciding_control: 'authorization',
        reason_code: 'degraded_fail_closed',
        operation_id: 'garage.getDoorState',
        action: 'household.garage.read',
        resource: GARAGE_RESOURCE,
        outage_mode: 'wan_down',
        declared_degraded_class: 'FAIL_CLOSED',
        effective_degraded_posture: 'FAIL_CLOSED',
      }).success,
    ).toBe(false)

    expect(
      HouseholdAuditEvent.safeParse({
        ...BASE_ATTRIBUTION,
        event_type: 'household.authn.failed',
        outcome: 'failed',
        deciding_control: 'authentication',
        reason_code: 'authentication_invalid',
        raw_payload: { extra: true },
      }).success,
    ).toBe(false)
  })

  it('enforces B3/B4 schema constraints: state.read only succeeded, indeterminate authz requires unavailable_dependency, authn.succeeded requires authentication_succeeded', () => {
    // household.state.read rejects denied or degraded_refused outcomes (routed to authz.decided / degraded.refused).
    for (const illegalOutcome of ['denied', 'degraded_refused']) {
      expect(
        HouseholdAuditEvent.safeParse({
          ...BASE_ATTRIBUTION,
          event_type: 'household.state.read',
          outcome: illegalOutcome,
          deciding_control: 'authorization',
          reason_code: 'relationship_denied',
          operation_id: 'garage.getDoorState',
          resource: GARAGE_RESOURCE,
          state_outcome: 'unknown',
        }).success,
      ).toBe(false)
    }

    // household.authz.decided with outcome: indeterminate requires unavailable_dependency.
    expect(
      HouseholdAuditEvent.safeParse({
        ...BASE_ATTRIBUTION,
        boundary: 'policy_decision_point',
        event_type: 'household.authz.decided',
        outcome: 'indeterminate',
        deciding_control: 'authorization',
        reason_code: 'dependency_unavailable',
        decision_id: 'dec-01j0000000000000000000009',
        action: 'household.garage.read',
        resource: GARAGE_RESOURCE,
      }).success,
    ).toBe(false)

    expect(
      HouseholdAuditEvent.parse({
        ...BASE_ATTRIBUTION,
        boundary: 'policy_decision_point',
        event_type: 'household.authz.decided',
        outcome: 'indeterminate',
        deciding_control: 'authorization',
        reason_code: 'dependency_unavailable',
        unavailable_dependency: 'policy-decision-point',
        decision_id: 'dec-01j0000000000000000000009',
        action: 'household.garage.read',
        resource: GARAGE_RESOURCE,
      }).outcome,
    ).toBe('indeterminate')

    // household.authn.succeeded rejects non-authn reason codes like relationship_permitted.
    expect(
      HouseholdAuditEvent.safeParse({
        ...BASE_ATTRIBUTION,
        event_type: 'household.authn.succeeded',
        outcome: 'succeeded',
        deciding_control: 'authentication',
        reason_code: 'relationship_permitted',
      }).success,
    ).toBe(false)
  })
})
