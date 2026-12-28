/**
 * Unit, integration, outage-buffering, and adversarial redaction tests for
 * typed household audit events and sink boundaries (Issue #34, ADR-0004,
 * ADR-0005, ADR-0008 §3, ADR-0009, ADR-0012 §14).
 */
import { NestFactory } from '@nestjs/core'
import {
  AUTHORIZATION_DECISION_ID,
  AUTHORIZATION_DECISION_VERSION,
  type AuthorizationDecisionT,
  type HouseholdResourceRefT,
} from '@secure-home/contracts'
import {
  HOUSEHOLD_AUDIT_EVENT_ID,
  HOUSEHOLD_AUDIT_EVENT_VERSION,
  HouseholdAuditEvent,
  type HouseholdAuditEventT,
} from '@secure-home/events'
import { REDACTED_VALUE } from '@secure-home/logging'
import { describe, expect, it } from 'vitest'

import { CONTROL_PLANE_TOKENS } from '../tokens.js'
import {
  assertEventContainsNoSecrets,
  assertNoPrototypePollutionKeys,
  AuditBufferOverflowError,
  AuditEventValidationError,
  AuditModule,
  AuditRedactionError,
  AuditSinkUnavailableError,
  BufferedHouseholdAuditSink,
  buildAuthnFailedEvent,
  buildAuthzDecidedEvent,
  buildAuthzDecisionFromContract,
  buildDegradedRefusedEvent,
  buildStateReadEvent,
  containsForbiddenAuditSecret,
  createAgentRunProvenance,
  createHouseholdPrincipal,
  createMonotonicEventIdGenerator,
  createUnauthenticatedPrincipal,
  HOUSEHOLD_AUDIT_TOKENS,
  HouseholdAuditEventFactory,
  InMemoryAuditBuffer,
  InMemoryAuditPort,
  InMemoryHouseholdAuditSink,
  orderAuditTrace,
  pickAllowlistedFields,
  redactAuditText,
  sanitizeAuditMetadata,
  validateHouseholdAuditEvent,
  type AuditPort,
  type AuthnSucceededAuditInput,
  type HouseholdAuditSink,
  type StateReadAuditInput,
} from './index.js'

const GARAGE_RESOURCE: HouseholdResourceRefT = Object.freeze({
  kind: 'device',
  id: 'door:garage-main',
  sensitivity: 'household-sensitive',
  home_id: 'home:primary',
  area_id: 'area:garage',
  capability_class: 'capability:garage_door',
})

const SECONDARY_GARAGE_RESOURCE: HouseholdResourceRefT = Object.freeze({
  kind: 'device',
  id: 'door:garage-side',
  sensitivity: 'household-sensitive',
  home_id: 'home:primary',
  area_id: 'area:garage',
  capability_class: 'capability:garage_door',
})

const AGENT_PROFILE = Object.freeze({
  name: 'household-readonly',
  version: '1.0.0',
  digest: 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
})

function createSteppingClock(startIso = '2026-08-06T12:00:00.000Z'): () => string {
  let cursorMs = Date.parse(startIso)
  return (): string => {
    const value = new Date(cursorMs).toISOString()
    cursorMs += 1000
    return value
  }
}

function createDeterministicIds(prefix = 'evt-test'): () => string {
  let seq = 0
  return (): string => {
    seq += 1
    return `${prefix}-${String(seq).padStart(4, '0')}`
  }
}

// Dynamically build synthetic test sentinels from short fragments so no
// assignment-shaped secret literal or known secret prefix appears in source.
function buildSyntheticSentinels(): {
  readonly rawSentinel: string
  readonly bearerHeader: string
  readonly basicHeader: string
  readonly jwtValue: string
  readonly ghPrefixed: string
  readonly skPrefixed: string
  readonly awsPrefixed: string
  readonly pemHeader: string
  readonly urlWithUserinfo: string
  readonly urlWithQuery: string
  readonly cookieHeader: string
  readonly promptLine: string
  readonly passwordText: string
} {
  const rawSentinel = ['synth', 'audit', 'sentinel', '9f3c7a21'].join('-')
  const authHeaderName = ['Auth', 'orization'].join('')
  const bearerScheme = ['Bea', 'rer'].join('')
  const basicScheme = ['Ba', 'sic'].join('')
  const jwtPartA = ['ey', 'JhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9'].join('')
  const jwtPartB = ['ey', 'JzdWIiOiJ1c2VyLWhvdXNlaG9sZC0xIn0'].join('')
  const jwtPartC = ['c2lnbmF0dXJlLXN5bnRoZXRpYy05ZjNj'].join('')
  const queryKey = ['access', '_', 'tok', 'en'].join('')
  const cookieLabel = ['Coo', 'kie'].join('')
  const promptLabel = ['user', 'prompt'].join('_')
  const pwdLabel = ['pass', 'word'].join('')

  return {
    rawSentinel,
    bearerHeader: `${authHeaderName}: ${bearerScheme} ${rawSentinel}`,
    basicHeader: `${basicScheme} dXNlcjpzeW50aC1hdWRpdC1zZW50aW5lbA`,
    jwtValue: `${jwtPartA}.${jwtPartB}.${jwtPartC}`,
    ghPrefixed: ['gh', 'p_', '0123456789abcdefghij1234'].join(''),
    skPrefixed: ['sk', '-', '0123456789abcdefghij1234'].join(''),
    awsPrefixed: ['AK', 'IA', '0123456789ABCDEF'].join(''),
    pemHeader: ['-----BEGIN', ' RSA PRIVATE KEY-----'].join(''),
    urlWithUserinfo: `https://ha-user:${rawSentinel}@ha.local:8123/api/states`,
    urlWithQuery: `https://ha.local:8123/api/states?${queryKey}=${rawSentinel}`,
    cookieHeader: `${cookieLabel}: session_id=${rawSentinel}; theme=dark`,
    promptLine: `${promptLabel}: check garage with ${rawSentinel}`,
    passwordText: `${pwdLabel}=${rawSentinel}`,
  }
}

describe('typed household audit events & single-correlation trace (Issue #34)', () => {
  it('builds, validates, and joins authn -> authz (with policy_model_version) -> entity read -> outcome in one correlation trace', async () => {
    const factory = new HouseholdAuditEventFactory({
      clock: createSteppingClock('2026-08-06T12:00:00.000Z'),
      generateEventId: createDeterministicIds('evt-trace'),
    })
    const sink = new InMemoryHouseholdAuditSink()

    const principal = createHouseholdPrincipal({
      subjectId: 'user:household-owner-1',
      principalType: 'user',
      actorAttribution: 'autonomous',
    })

    const trace = factory.startTrace({
      requestId: 'req-garage-001',
      correlationId: 'corr-garage-001',
      principal,
    })

    const authnEvent = trace.authnSucceeded({ boundary: 'ingress' })
    const authzEvent = trace.authzDecided({
      boundary: 'policy_decision_point',
      outcome: 'permitted',
      decidingControl: 'authorization',
      reasonCode: 'relationship_permitted',
      decisionId: 'dec-garage-001',
      action: 'household.garage.read',
      resource: GARAGE_RESOURCE,
      policyModelVersion: '1.2.0',
    })
    const stateReadEvent = trace.stateRead({
      boundary: 'control_plane',
      operationId: 'garage.getDoorState',
      resource: GARAGE_RESOURCE,
      stateOutcome: 'known',
      freshnessStatus: 'fresh',
      decisionId: 'dec-garage-001',
    })
    const secondaryReadEvent = trace.stateRead({
      boundary: 'control_plane',
      operationId: 'garage.getDoorState',
      resource: SECONDARY_GARAGE_RESOURCE,
      stateOutcome: 'known',
      freshnessStatus: 'stale',
      decisionId: 'dec-garage-001',
    })

    // Record intentionally out-of-order to verify causal ordering in sink.getTrace()
    await sink.record(secondaryReadEvent)
    await sink.record(authzEvent)
    await sink.record(stateReadEvent)
    await sink.record(authnEvent)

    const joined = sink.getTrace('corr-garage-001')
    expect(joined).toHaveLength(4)
    expect(joined.map((e) => e.event_id)).toEqual([
      'evt-trace-0001',
      'evt-trace-0002',
      'evt-trace-0003',
      'evt-trace-0004',
    ])
    expect(joined.map((e) => e.event_type)).toEqual([
      'household.authn.succeeded',
      'household.authz.decided',
      'household.state.read',
      'household.state.read',
    ])

    // Causal causation_id chain and shared correlation/request IDs
    expect(joined[0]?.causation_id).toBeUndefined()
    expect(joined[1]?.causation_id).toBe(joined[0]?.event_id)
    expect(joined[2]?.causation_id).toBe(joined[1]?.event_id)
    expect(joined[3]?.causation_id).toBe(joined[2]?.event_id)

    for (const event of joined) {
      expect(event.contract_id).toBe(HOUSEHOLD_AUDIT_EVENT_ID)
      expect(event.contract_version).toBe(HOUSEHOLD_AUDIT_EVENT_VERSION)
      expect(event.correlation_id).toBe('corr-garage-001')
      expect(event.request_id).toBe('req-garage-001')
      expect(Number.isNaN(Date.parse(event.occurred_at))).toBe(false)
      expect(Object.isFrozen(event)).toBe(true)
      // Strict @secure-home/events Zod round-trip verification
      expect(() => HouseholdAuditEvent.parse(event)).not.toThrow()
    }

    const decided = joined[1]
    expect(decided?.event_type).toBe('household.authz.decided')
    if (decided?.event_type === 'household.authz.decided') {
      expect(decided.policy_model_version).toBe('1.2.0')
      expect(decided.decision_id).toBe('dec-garage-001')
      expect(decided.resource.id).toBe('door:garage-main')
    }

    const queried = await sink.queryByCorrelationId('corr-garage-001')
    expect(queried).toEqual(joined)
  })

  it('preserves agent delegation, run_id, and profile attribution faithfully across every event in a trace', async () => {
    const factory = new HouseholdAuditEventFactory({
      clock: createSteppingClock(),
      generateEventId: createMonotonicEventIdGenerator('evt-agent'),
    })
    const sink = new InMemoryHouseholdAuditSink()

    const agentPrincipal = createHouseholdPrincipal({
      subjectId: 'agent:garage-reader-run-1',
      principalType: 'agent',
      actorAttribution: 'delegated',
      delegatedActor: 'user:household-owner-1',
    })
    const provenance = createAgentRunProvenance({
      runId: 'run-01j0000000000000000000001',
      profile: AGENT_PROFILE,
    })

    const trace = factory.startTrace({
      requestId: 'req-agent-001',
      correlationId: 'corr-agent-001',
      initialCausationId: 'evt-edge-0000',
      principal: agentPrincipal,
      agentProvenance: provenance,
    })

    const e1 = trace.authnSucceeded()
    const e2 = trace.authzDecided({
      outcome: 'permitted',
      decidingControl: 'authorization',
      reasonCode: 'relationship_permitted',
      decisionId: 'dec-agent-001',
      action: 'household.garage.read',
      resource: GARAGE_RESOURCE,
      policyModelVersion: '1.0.0',
    })
    const e3 = trace.stateRead({
      operationId: 'garage.getDoorState',
      resource: GARAGE_RESOURCE,
      stateOutcome: 'known',
      freshnessStatus: 'fresh',
      decisionId: 'dec-agent-001',
    })

    await sink.record(e1)
    await sink.record(e2)
    await sink.record(e3)

    const events = sink.getTrace('corr-agent-001')
    expect(events).toHaveLength(3)
    // Monotonic unique IDs preserve lexical order
    expect(events[0]?.event_id.startsWith('evt-agent-000001-')).toBe(true)
    expect(events[1]?.event_id.startsWith('evt-agent-000002-')).toBe(true)
    expect(events[2]?.event_id.startsWith('evt-agent-000003-')).toBe(true)
    expect(events[0]?.causation_id).toBe('evt-edge-0000')
    expect(events[1]?.causation_id).toBe(events[0]?.event_id)
    expect(events[2]?.causation_id).toBe(events[1]?.event_id)

    for (const event of events) {
      expect(event.principal).toEqual({
        sub: 'agent:garage-reader-run-1',
        principal_type: 'agent',
        acting: { kind: 'delegated', sub: 'user:household-owner-1' },
      })
      expect(event.agent_provenance).toEqual({
        run_id: 'run-01j0000000000000000000001',
        profile: AGENT_PROFILE,
      })
      expect(() => HouseholdAuditEvent.parse(event)).not.toThrow()
    }
  })

  it('rejects delegated principal creation when delegatedActor is omitted', () => {
    expect(() =>
      createHouseholdPrincipal({
        subjectId: 'agent:garage-reader-run-1',
        principalType: 'agent',
        actorAttribution: 'delegated',
      }),
    ).toThrow(AuditEventValidationError)
  })

  it('projects canonical @secure-home/contracts AuthorizationDecision (permit, deny, indeterminate) cleanly', () => {
    const principal = createHouseholdPrincipal({
      subjectId: 'agent:garage-reader-run-2',
      principalType: 'agent',
      actorAttribution: 'autonomous',
    })

    const permitDecision: AuthorizationDecisionT = {
      contract_id: AUTHORIZATION_DECISION_ID,
      contract_version: AUTHORIZATION_DECISION_VERSION,
      decision_id: 'dec-contract-permit',
      correlation: {
        request_id: 'req-c-1',
        correlation_id: 'corr-c-1',
        causation_id: 'evt-c-0',
      },
      verdict: 'permit',
      deciding_control: 'authorization',
      reason_code: 'relationship_permitted',
      policy_model_version: '2.1.0',
      decided_at: '2026-08-06T12:00:00Z',
      expires_at: '2026-08-06T12:01:00Z',
    }

    const denyDecision: AuthorizationDecisionT = {
      contract_id: AUTHORIZATION_DECISION_ID,
      contract_version: AUTHORIZATION_DECISION_VERSION,
      decision_id: 'dec-contract-deny',
      correlation: {
        request_id: 'req-c-2',
        correlation_id: 'corr-c-2',
      },
      verdict: 'deny',
      deciding_control: 'safety_policy',
      reason_code: 'safety_envelope_exceeded',
      policy_model_version: '2.1.0',
      decided_at: '2026-08-06T12:00:00Z',
      expires_at: '2026-08-06T12:00:00Z',
    }

    const indeterminateDecision: AuthorizationDecisionT = {
      contract_id: AUTHORIZATION_DECISION_ID,
      contract_version: AUTHORIZATION_DECISION_VERSION,
      decision_id: 'dec-contract-indet',
      correlation: {
        request_id: 'req-c-3',
        correlation_id: 'corr-c-3',
      },
      verdict: 'indeterminate',
      deciding_control: 'authorization',
      reason_code: 'dependency_unavailable',
      unavailable_dependency: 'policy-decision-point',
      decided_at: '2026-08-06T12:00:00Z',
      expires_at: '2026-08-06T12:00:00Z',
    }

    const ePermit = buildAuthzDecisionFromContract({
      principal,
      action: 'household.garage.read',
      resource: GARAGE_RESOURCE,
      decision: permitDecision,
    })
    const eDeny = buildAuthzDecisionFromContract({
      principal,
      action: 'household.garage.read',
      resource: GARAGE_RESOURCE,
      decision: denyDecision,
    })
    const eIndet = buildAuthzDecisionFromContract({
      principal,
      action: 'household.garage.read',
      resource: GARAGE_RESOURCE,
      decision: indeterminateDecision,
    })

    expect(ePermit.outcome).toBe('permitted')
    expect(ePermit.policy_model_version).toBe('2.1.0')
    expect(ePermit.causation_id).toBe('evt-c-0')
    expect(eDeny.outcome).toBe('denied')
    expect(eDeny.deciding_control).toBe('safety_policy')
    expect(eIndet.outcome).toBe('indeterminate')
    expect(eIndet.unavailable_dependency).toBe('policy-decision-point')
  })

  it('records auth failures, denials, binding failures, unknown/unavailable/ambiguous state reads, and degraded refusals', async () => {
    const factory = new HouseholdAuditEventFactory({
      clock: createSteppingClock(),
      generateEventId: createDeterministicIds('evt-fail'),
    })
    const sink = new InMemoryHouseholdAuditSink()

    // 1. Spoofed / failed authentication denial
    const spoofedAuth = buildAuthnFailedEvent({
      requestId: 'req-spoof-1',
      correlationId: 'corr-spoof-1',
      boundary: 'ingress',
      principal: createUnauthenticatedPrincipal('agent'),
      reasonCode: 'authentication_invalid',
    })
    await sink.record(spoofedAuth)
    expect(spoofedAuth.event_type).toBe('household.authn.failed')
    expect(spoofedAuth.outcome).toBe('failed')
    expect(spoofedAuth.principal.sub).toBe('unauthenticated')

    // 2. Authorization denial & fail-closed indeterminate (requires unavailable_dependency)
    const userPrincipal = createHouseholdPrincipal({
      subjectId: 'user:guest-1',
      principalType: 'user',
      actorAttribution: 'autonomous',
    })
    const denied = buildAuthzDecidedEvent({
      requestId: 'req-deny-1',
      correlationId: 'corr-deny-1',
      principal: userPrincipal,
      outcome: 'denied',
      decidingControl: 'authorization',
      reasonCode: 'relationship_denied',
      decisionId: 'dec-deny-1',
      action: 'household.garage.read',
      resource: GARAGE_RESOURCE,
      policyModelVersion: '1.0.0',
    })
    await sink.record(denied)

    expect(() =>
      buildAuthzDecidedEvent({
        requestId: 'req-indet-bad',
        correlationId: 'corr-indet-bad',
        principal: userPrincipal,
        outcome: 'indeterminate',
        decidingControl: 'authorization',
        reasonCode: 'dependency_unavailable',
        decisionId: 'dec-indet-bad',
        action: 'household.garage.read',
        resource: GARAGE_RESOURCE,
      }),
    ).toThrow(AuditEventValidationError)

    const indeterminate = buildAuthzDecidedEvent({
      requestId: 'req-indet-1',
      correlationId: 'corr-indet-1',
      principal: userPrincipal,
      outcome: 'indeterminate',
      decidingControl: 'authorization',
      reasonCode: 'dependency_unavailable',
      unavailableDependency: 'policy-decision-point',
      decisionId: 'dec-indet-1',
      action: 'household.garage.read',
      resource: GARAGE_RESOURCE,
    })
    await sink.record(indeterminate)
    expect(indeterminate.unavailable_dependency).toBe('policy-decision-point')

    // 3. Binding failure kept strictly distinct from ordinary denial
    const trace = factory.startTrace({
      requestId: 'req-bind-1',
      correlationId: 'corr-bind-1',
      principal: userPrincipal,
    })
    const bindingFailure = trace.bindingFailure({
      decisionId: 'dec-bind-1',
      expectedAction: 'household.garage.read',
      observedAction: 'household.garage.close',
      expectedResourceId: 'door:garage-side',
      observedResourceId: 'door:garage-main',
      mismatchKind: 'resource_id',
      policyModelVersion: '1.0.0',
    })
    await sink.record(bindingFailure)
    expect(bindingFailure.event_type).toBe('household.authz.binding_failure')
    expect(bindingFailure.outcome).toBe('binding_failure')

    // 4. Unknown, unavailable, and ambiguous state outcomes
    const unknownRead = buildStateReadEvent({
      requestId: 'req-unk-1',
      correlationId: 'corr-unk-1',
      principal: userPrincipal,
      operationId: 'garage.getDoorState',
      resource: GARAGE_RESOURCE,
      stateOutcome: 'unknown',
      decisionId: 'dec-unk-1',
    })
    const unavailableRead = buildStateReadEvent({
      requestId: 'req-unav-1',
      correlationId: 'corr-unav-1',
      principal: userPrincipal,
      operationId: 'garage.getDoorState',
      resource: GARAGE_RESOURCE,
      stateOutcome: 'unavailable',
      unavailableDependency: 'device-state-adapter',
      decisionId: 'dec-unav-1',
    })
    const ambiguousRead = buildStateReadEvent({
      requestId: 'req-amb-1',
      correlationId: 'corr-amb-1',
      principal: userPrincipal,
      operationId: 'garage.getDoorState',
      resource: GARAGE_RESOURCE,
      stateOutcome: 'ambiguous',
      decisionId: 'dec-amb-1',
    })
    await sink.record(unknownRead)
    await sink.record(unavailableRead)
    await sink.record(ambiguousRead)
    expect(unknownRead.state_outcome).toBe('unknown')
    expect(unavailableRead.state_outcome).toBe('unavailable')
    expect(unavailableRead.unavailable_dependency).toBe('device-state-adapter')
    expect(ambiguousRead.state_outcome).toBe('ambiguous')

    // 5. Degraded refusal always names unavailable_dependency and FAIL_CLOSED posture
    const degradedRefusal = buildDegradedRefusedEvent({
      requestId: 'req-deg-1',
      correlationId: 'corr-deg-1',
      principal: userPrincipal,
      decidingControl: 'authorization',
      reasonCode: 'bounded_authority_unimplemented',
      operationId: 'garage.getDoorState',
      action: 'household.garage.read',
      resource: GARAGE_RESOURCE,
      outageMode: 'authz_unreachable',
      declaredDegradedClass: 'BOUNDED',
      unavailableDependency: 'policy-decision-point',
    })
    await sink.record(degradedRefusal)
    expect(degradedRefusal.outcome).toBe('degraded_refused')
    expect(degradedRefusal.effective_degraded_posture).toBe('FAIL_CLOSED')
    expect(degradedRefusal.unavailable_dependency).toBe('policy-decision-point')

    for (const recorded of sink.listAll()) {
      expect(() => HouseholdAuditEvent.parse(recorded)).not.toThrow()
    }
  })
})

describe('VPS-outage buffering, FIFO recovery, and fail-closed overflow (Issue #34, ADR-0009)', () => {
  function makeSampleEvents(count: number): readonly HouseholdAuditEventT[] {
    const factory = new HouseholdAuditEventFactory({
      clock: createSteppingClock('2026-08-06T13:00:00.000Z'),
      generateEventId: createDeterministicIds('evt-outage'),
    })
    const principal = createHouseholdPrincipal({
      subjectId: 'agent:garage-reader-outage',
      principalType: 'agent',
      actorAttribution: 'delegated',
      delegatedActor: 'user:household-owner-1',
    })
    const trace = factory.startTrace({
      requestId: 'req-outage-1',
      correlationId: 'corr-outage-1',
      principal,
    })

    const list: HouseholdAuditEventT[] = []
    for (let i = 0; i < count; i += 1) {
      if (i === 0) {
        list.push(trace.authnSucceeded())
      } else if (i === 1) {
        list.push(
          trace.authzDecided({
            outcome: 'permitted',
            decidingControl: 'authorization',
            reasonCode: 'relationship_permitted',
            decisionId: 'dec-outage-1',
            action: 'household.garage.read',
            resource: GARAGE_RESOURCE,
            policyModelVersion: '1.0.0',
          }),
        )
      } else {
        list.push(
          trace.stateRead({
            operationId: 'garage.getDoorState',
            resource: GARAGE_RESOURCE,
            stateOutcome: 'known',
            freshnessStatus: 'fresh',
            decisionId: 'dec-outage-1',
          }),
        )
      }
    }
    return list
  }

  it('buffers with audit.buffered warning during primary outage and flushes FIFO without duplicates upon recovery', async () => {
    const primary = new InMemoryHouseholdAuditSink({ dependencyName: 'vps-audit-sink' })
    const buffer = new InMemoryAuditBuffer({ maxCapacity: 4, dependencyName: 'vps-audit-sink' })
    const bufferedSink = new BufferedHouseholdAuditSink({
      primary,
      buffer,
      dependencyName: 'vps-audit-sink',
    })

    const [e1, e2, e3, e4] = makeSampleEvents(4)
    expect(e1 && e2 && e3 && e4).toBeDefined()
    if (!e1 || !e2 || !e3 || !e4) return

    // Primary healthy -> records directly
    const r1 = await bufferedSink.record(e1)
    expect(r1.status).toBe('recorded')
    expect((await bufferedSink.getHealth()).status).toBe('healthy')

    // Simulate VPS outage -> events e2 & e3 buffered locally with explicit audit.buffered warning
    primary.simulateOutage('VPS tunnel disconnected', 'vps_down')
    const r2 = await bufferedSink.record(e2)
    expect(r2.status).toBe('buffered')
    if (r2.status === 'buffered') {
      expect(r2.warning).toBe('audit.buffered')
      expect(r2.responseWarning.code).toBe('audit.buffered')
      expect(r2.responseWarning.dependency).toBe('vps-audit-sink')
      expect(r2.bufferedCount).toBe(1)
      expect(r2.bufferCapacity).toBe(4)
      expect(r2.unavailableDependency).toBe('vps-audit-sink')
    }

    const r3 = await bufferedSink.record(e3)
    expect(r3.status).toBe('buffered')
    if (r3.status === 'buffered') {
      expect(r3.bufferedCount).toBe(2)
    }

    const degradedHealth = await bufferedSink.getHealth()
    expect(degradedHealth.status).toBe('degraded_buffering')
    expect(degradedHealth.primaryAvailable).toBe(false)
    expect(degradedHealth.bufferedCount).toBe(2)
    expect(degradedHealth.warning?.code).toBe('audit.buffered')

    // Querying during outage still returns the buffered correlated events
    const outageTrace = await bufferedSink.queryByCorrelationId('corr-outage-1')
    expect(outageTrace.map((e) => e.event_id)).toEqual([e2.event_id, e3.event_id])

    // Primary recovers -> flushBuffer() delivers e2, e3 in exact FIFO order without duplication
    primary.restore()
    const flushed = await bufferedSink.flushBuffer()
    expect(flushed.flushedCount).toBe(2)
    expect(flushed.remainingCount).toBe(0)
    expect(flushed.stoppedByOutage).toBe(false)
    expect(flushed.flushedEventIds).toEqual([e2.event_id, e3.event_id])

    // Second flush is idempotent no-op with zero duplicates
    const secondFlush = await bufferedSink.flushBuffer()
    expect(secondFlush.flushedCount).toBe(0)
    expect(secondFlush.remainingCount).toBe(0)

    // Subsequent record goes directly to primary
    const r4 = await bufferedSink.record(e4)
    expect(r4.status).toBe('recorded')

    expect(primary.listAll().map((e) => e.event_id)).toEqual([
      e1.event_id,
      e2.event_id,
      e3.event_id,
      e4.event_id,
    ])
    expect((await bufferedSink.getHealth()).status).toBe('healthy')
  })

  it('preserves strict FIFO ordering when a new event arrives after primary recovery prior to explicit flushBuffer()', async () => {
    const primary = new InMemoryHouseholdAuditSink()
    const buffer = new InMemoryAuditBuffer({ maxCapacity: 4 })
    const bufferedSink = new BufferedHouseholdAuditSink({ primary, buffer })

    const [e1, e2, e3] = makeSampleEvents(3)
    if (!e1 || !e2 || !e3) return

    primary.simulateOutage('WAN down', 'wan_down')
    expect((await bufferedSink.record(e1)).status).toBe('buffered')
    expect((await bufferedSink.record(e2)).status).toBe('buffered')

    primary.restore()
    const r3 = await bufferedSink.record(e3)
    expect(r3.status).toBe('recorded')

    expect(primary.listAll().map((e) => e.event_id)).toEqual([
      e1.event_id,
      e2.event_id,
      e3.event_id,
    ])
    expect((await buffer.getStatus()).bufferedCount).toBe(0)
  })

  it('fails closed with AuditBufferOverflowError when primary is unavailable and buffer is full (zero silent drop)', async () => {
    const primary = new InMemoryHouseholdAuditSink({
      dependencyName: 'vps-audit-sink',
      initialUnavailable: true,
      initialOutageMode: 'vps_down',
    })
    const buffer = new InMemoryAuditBuffer({ maxCapacity: 2, dependencyName: 'vps-audit-sink' })
    const bufferedSink = new BufferedHouseholdAuditSink({
      primary,
      buffer,
      dependencyName: 'vps-audit-sink',
    })

    const [e1, e2, e3] = makeSampleEvents(3)
    if (!e1 || !e2 || !e3) return

    expect((await bufferedSink.record(e1)).status).toBe('buffered')
    expect((await bufferedSink.record(e2)).status).toBe('buffered')

    const fullHealth = await bufferedSink.getHealth()
    expect(fullHealth.status).toBe('unavailable')
    expect(fullHealth.bufferedCount).toBe(2)

    await expect(bufferedSink.record(e3)).rejects.toThrow(AuditBufferOverflowError)

    // Existing buffered events were NEVER evicted or corrupted
    const peeked = await buffer.peekBatch()
    expect(peeked.map((e) => e.event_id)).toEqual([e1.event_id, e2.event_id])

    // Once primary returns, existing buffered events still flush cleanly
    primary.restore()
    const flushed = await bufferedSink.flushBuffer()
    expect(flushed.flushedEventIds).toEqual([e1.event_id, e2.event_id])
    expect(primary.listAll().map((e) => e.event_id)).toEqual([e1.event_id, e2.event_id])
  })

  it('handles partial outage mid-flush without duplicating already acknowledged events', async () => {
    const buffer = new InMemoryAuditBuffer({ maxCapacity: 5 })
    const [e1, e2, e3, e4] = makeSampleEvents(4)
    if (!e1 || !e2 || !e3 || !e4) return

    for (const event of [e1, e2, e3, e4]) {
      await buffer.enqueue(event)
    }

    const primary = new InMemoryHouseholdAuditSink()
    let failOnCount = 2
    const flakySink: HouseholdAuditSink = {
      async record(event) {
        if (failOnCount <= 0) {
          throw new AuditSinkUnavailableError(
            'vps-audit-sink',
            'Link dropped mid-flush',
            'vps_down',
          )
        }
        failOnCount -= 1
        return primary.record(event)
      },
      queryByCorrelationId: (id) => primary.queryByCorrelationId(id),
      getHealth: () => primary.getHealth(),
    }

    const firstPass = await buffer.drainTo(flakySink, 2)
    expect(firstPass.flushedCount).toBe(2)
    expect(firstPass.remainingCount).toBe(2)
    expect(firstPass.stoppedByOutage).toBe(true)
    expect(firstPass.flushedEventIds).toEqual([e1.event_id, e2.event_id])

    // Remaining events stay in exact FIFO order and drain cleanly once primary recovers
    const secondPass = await buffer.flush(primary, 2)
    expect(secondPass.flushedCount).toBe(2)
    expect(secondPass.remainingCount).toBe(0)
    expect(secondPass.stoppedByOutage).toBe(false)
    expect(primary.listAll().map((e) => e.event_id)).toEqual([
      e1.event_id,
      e2.event_id,
      e3.event_id,
      e4.event_id,
    ])
  })

  it('supports InMemoryAuditBuffer peekBatch, acknowledge, deduplication, and rejects invalid capacities', async () => {
    expect(() => new InMemoryAuditBuffer({ maxCapacity: 0 })).toThrow(RangeError)
    expect(() => new InMemoryAuditBuffer({ maxCapacity: -5 })).toThrow(RangeError)
    expect(() => new InMemoryAuditBuffer({ maxCapacity: Number.POSITIVE_INFINITY })).toThrow(
      RangeError,
    )

    const buffer = new InMemoryAuditBuffer({ maxCapacity: 3 })
    const [e1, e2] = makeSampleEvents(2)
    if (!e1 || !e2) return

    const first = await buffer.enqueue(e1)
    const duplicate = await buffer.enqueue(e1)
    expect(first.deduplicated).toBe(false)
    expect(duplicate.deduplicated).toBe(true)
    expect((await buffer.getStatus()).bufferedCount).toBe(1)

    await buffer.enqueue(e2)
    expect((await buffer.peekBatch(1)).map((e) => e.event_id)).toEqual([e1.event_id])
    expect(await buffer.peekBatch(0)).toEqual([])
    expect(await buffer.acknowledge([e1.event_id])).toBe(1)
    expect((await buffer.peekBatch()).map((e) => e.event_id)).toEqual([e2.event_id])
  })

  it('wires both legacy AuditPort and typed HouseholdAuditSink through NestJS AuditModule', async () => {
    const appCtx = await NestFactory.createApplicationContext(AuditModule, { logger: false })

    try {
      const legacyPort = appCtx.get<AuditPort>(CONTROL_PLANE_TOKENS.auditPort)
      const typedSink = appCtx.get<BufferedHouseholdAuditSink>(HOUSEHOLD_AUDIT_TOKENS.sink)
      const primarySink = appCtx.get<InMemoryHouseholdAuditSink>(HOUSEHOLD_AUDIT_TOKENS.primarySink)
      const localBuffer = appCtx.get<InMemoryAuditBuffer>(HOUSEHOLD_AUDIT_TOKENS.localBuffer)

      expect(legacyPort).toBeInstanceOf(InMemoryAuditPort)
      expect(typedSink).toBeInstanceOf(BufferedHouseholdAuditSink)
      expect(primarySink).toBeInstanceOf(InMemoryHouseholdAuditSink)
      expect(localBuffer).toBeInstanceOf(InMemoryAuditBuffer)
      expect((await typedSink.getHealth()).status).toBe('healthy')
    } finally {
      await appCtx.close()
    }
  })
})

describe('adversarial redaction-by-construction & prototype safety (Issue #34)', () => {
  it('strips smuggled credentials, headers, cookies, prompts, and raw household state payloads from builder inputs', async () => {
    const sentinels = buildSyntheticSentinels()
    const factory = new HouseholdAuditEventFactory({
      clock: createSteppingClock(),
      generateEventId: createDeterministicIds('evt-redact'),
    })
    const primary = new InMemoryHouseholdAuditSink({ initialUnavailable: true })
    const buffer = new InMemoryAuditBuffer({ maxCapacity: 4 })
    const bufferedSink = new BufferedHouseholdAuditSink({ primary, buffer })

    const principal = createHouseholdPrincipal({
      subjectId: 'user:household-owner-1',
      principalType: 'user',
      actorAttribution: 'autonomous',
    })

    const smuggledAuthInput = {
      requestId: 'req-red-1',
      correlationId: 'corr-red-1',
      principal,
      authorization: sentinels.bearerHeader,
      cookie: sentinels.cookieHeader,
      prompt: sentinels.promptLine,
      userPrompt: sentinels.promptLine,
      systemPrompt: sentinels.promptLine,
      rawPayload: { secretData: sentinels.rawSentinel },
      headers: { authorization: sentinels.bearerHeader, cookie: sentinels.cookieHeader },
    } as unknown as AuthnSucceededAuditInput

    const smuggledReadInput = {
      requestId: 'req-red-1',
      correlationId: 'corr-red-1',
      principal,
      operationId: `garage.getDoorState ${sentinels.urlWithQuery}`,
      resource: GARAGE_RESOURCE,
      stateOutcome: 'unavailable',
      unavailableDependency: `ha-adapter ${sentinels.urlWithUserinfo} ${sentinels.bearerHeader}`,
      rawState: {
        entity_id: 'cover.main_garage_door',
        attributes: { accessCode: sentinels.rawSentinel, jwt: sentinels.jwtValue },
      },
      prompt: sentinels.promptLine,
    } as unknown as StateReadAuditInput

    const authEvent = factory.buildAuthnSucceeded(smuggledAuthInput)
    const readEvent = factory.buildStateRead(smuggledReadInput)

    // Record during outage so BOTH emitted and buffered representations are verified
    await bufferedSink.record(authEvent)
    await bufferedSink.record(readEvent)

    const bufferedEvents = await buffer.peekBatch()
    expect(bufferedEvents).toHaveLength(2)

    const serialized = JSON.stringify(bufferedEvents)
    expect(serialized).not.toContain(sentinels.rawSentinel)
    expect(serialized).not.toContain(sentinels.jwtValue)
    expect(serialized).not.toContain('ha-user:')
    expect(serialized).not.toContain('access_token')
    expect(serialized).not.toContain('session_id')
    expect(serialized).not.toContain('rawState')
    expect(serialized).not.toContain('rawPayload')
    expect(serialized).not.toContain('userPrompt')
    expect(serialized).not.toContain('systemPrompt')
    expect(serialized).not.toContain('cover.main_garage_door')

    // Scrubbed dependency and operation_id retain non-secret context with [REDACTED]
    expect(readEvent.unavailable_dependency).toContain(REDACTED_VALUE)
    expect(readEvent.unavailable_dependency).not.toContain(sentinels.rawSentinel)
    expect(readEvent.operation_id).not.toContain(sentinels.rawSentinel)

    for (const event of bufferedEvents) {
      expect(() => HouseholdAuditEvent.parse(event)).not.toThrow()
      expect(() => assertEventContainsNoSecrets(event)).not.toThrow()
    }
  })

  it('forbids raw Bearer tokens, JWTs, known secret prefixes, cookies, URLs, and prompts in identifiers without echoing secrets', () => {
    const sentinels = buildSyntheticSentinels()
    const forbiddenValues = [
      sentinels.bearerHeader,
      sentinels.basicHeader,
      sentinels.jwtValue,
      sentinels.ghPrefixed,
      sentinels.skPrefixed,
      sentinels.awsPrefixed,
      sentinels.pemHeader,
      sentinels.urlWithUserinfo,
      sentinels.urlWithQuery,
      sentinels.cookieHeader,
      sentinels.promptLine,
      sentinels.passwordText,
    ]

    for (const value of forbiddenValues) {
      expect(containsForbiddenAuditSecret(value)).toBe(true)

      let caught: unknown
      try {
        createHouseholdPrincipal({
          subjectId: value,
          principalType: 'user',
          actorAttribution: 'autonomous',
        })
      } catch (error: unknown) {
        caught = error
      }
      expect(caught).toBeInstanceOf(AuditRedactionError)
      if (caught instanceof Error) {
        expect(caught.message).not.toContain(sentinels.rawSentinel)
        expect(caught.message).not.toContain(sentinels.jwtValue)
        expect(caught.message).not.toContain(sentinels.ghPrefixed)
      }

      // redactAuditText scrubs every forbidden pattern cleanly and is strictly idempotent
      const scrubbed = redactAuditText(value)
      expect(scrubbed).not.toContain(sentinels.rawSentinel)
      expect(scrubbed).not.toContain(sentinels.jwtValue)
      expect(scrubbed).not.toContain(sentinels.ghPrefixed)
      expect(scrubbed).not.toContain(sentinels.skPrefixed)
      expect(scrubbed).not.toContain(sentinels.awsPrefixed)
      expect(scrubbed).not.toContain(sentinels.pemHeader)
      expect(containsForbiddenAuditSecret(scrubbed)).toBe(false)
      expect(redactAuditText(scrubbed)).toBe(scrubbed)
    }
  })

  it('fails closed at sink and buffer boundaries even if a manually crafted event bypasses builders with raw secrets', async () => {
    const sentinels = buildSyntheticSentinels()
    const primary = new InMemoryHouseholdAuditSink()
    const buffer = new InMemoryAuditBuffer({ maxCapacity: 4 })
    const bufferedSink = new BufferedHouseholdAuditSink({ primary, buffer })

    const poisonedEvent: HouseholdAuditEventT = {
      contract_id: HOUSEHOLD_AUDIT_EVENT_ID,
      contract_version: HOUSEHOLD_AUDIT_EVENT_VERSION,
      event_id: 'evt-poison-1',
      occurred_at: '2026-08-06T12:00:01Z',
      request_id: 'req-poison-1',
      correlation_id: 'corr-poison-1',
      boundary: 'control_plane',
      principal: {
        sub: 'user:household-owner-1',
        principal_type: 'user',
        acting: { kind: 'autonomous' },
      },
      event_type: 'household.degraded.refused',
      outcome: 'degraded_refused',
      deciding_control: 'authorization',
      reason_code: 'degraded_fail_closed',
      operation_id: 'garage.getDoorState',
      action: 'household.garage.read',
      resource: GARAGE_RESOURCE,
      outage_mode: 'vps_down',
      declared_degraded_class: 'FAIL_CLOSED',
      effective_degraded_posture: 'FAIL_CLOSED',
      unavailable_dependency: sentinels.bearerHeader,
    }

    await expect(primary.record(poisonedEvent)).rejects.toThrow(AuditRedactionError)
    await expect(buffer.enqueue(poisonedEvent)).rejects.toThrow(AuditRedactionError)

    // Even when primary is unavailable, redaction errors MUST NOT be buffered
    primary.simulateOutage('VPS down', 'vps_down')
    await expect(bufferedSink.record(poisonedEvent)).rejects.toThrow(AuditRedactionError)
    expect((await buffer.getStatus()).bufferedCount).toBe(0)
  })

  it('rejects prototype-pollution keys and circular references safely without mutating Object.prototype', () => {
    const protoPayload = JSON.parse(
      '{"__proto__":{"auditPolluted":true},"requestId":"req-p-1","correlationId":"corr-p-1"}',
    ) as unknown
    expect(() => assertNoPrototypePollutionKeys(protoPayload)).toThrow(AuditRedactionError)
    expect(({} as Record<string, unknown>)['auditPolluted']).toBeUndefined()

    const constructorPayload = { constructor: { prototype: {} } }
    expect(() => assertNoPrototypePollutionKeys(constructorPayload)).toThrow(AuditRedactionError)

    const circular: Record<string, unknown> = { ok: true }
    circular['self'] = circular
    expect(() => assertNoPrototypePollutionKeys(circular)).toThrow(AuditRedactionError)

    expect(() => validateHouseholdAuditEvent(protoPayload)).toThrow(AuditRedactionError)

    // pickAllowlistedFields and sanitizeAuditMetadata strip prototype keys and redact sensitive/prompt/raw-state keys
    const sentinels = buildSyntheticSentinels()
    const rawMeta = JSON.parse(
      `{"__proto__":{"polluted":true},"safe":"ok","prompt":"${sentinels.rawSentinel}","rawState":{"secret":"${sentinels.rawSentinel}"},"note":"${sentinels.urlWithQuery}"}`,
    ) as Record<string, unknown>

    const picked = pickAllowlistedFields(rawMeta, ['safe', '__proto__' as 'safe'])
    expect(Object.getOwnPropertyNames(picked)).toEqual(['safe'])

    const sanitized = sanitizeAuditMetadata(rawMeta)
    expect(Object.prototype.hasOwnProperty.call(sanitized, '__proto__')).toBe(false)
    expect(sanitized['safe']).toBe('ok')
    expect(sanitized['prompt']).toBe(REDACTED_VALUE)
    expect(sanitized['rawState']).toBe(REDACTED_VALUE)
    expect(JSON.stringify(sanitized)).not.toContain(sentinels.rawSentinel)
  })

  it('handles adversarial long strings in linear time (no ReDoS) and orders cyclic/disconnected traces deterministically', () => {
    const longHostile = `${'a'.repeat(10_000)} ${'Bearer '.repeat(500)} ${'https://'.repeat(500)}`
    const startMs = Date.now()
    const scrubbed = redactAuditText(longHostile)
    const elapsedMs = Date.now() - startMs
    expect(scrubbed.length).toBeGreaterThan(0)
    expect(elapsedMs).toBeLessThan(1000)

    const factory = new HouseholdAuditEventFactory({
      clock: createSteppingClock(),
      generateEventId: createDeterministicIds('evt-order'),
    })
    const principal = createHouseholdPrincipal({
      subjectId: 'user:household-owner-1',
      principalType: 'user',
      actorAttribution: 'autonomous',
    })
    const e1 = factory.buildAuthnSucceeded({
      requestId: 'req-o-1',
      correlationId: 'corr-o-1',
      principal,
    })
    const e2 = factory.buildStateRead({
      requestId: 'req-o-1',
      correlationId: 'corr-o-1',
      causationId: e1.event_id,
      principal,
      operationId: 'garage.getDoorState',
      resource: GARAGE_RESOURCE,
      stateOutcome: 'known',
      freshnessStatus: 'fresh',
    })
    expect(orderAuditTrace([e2, e1]).map((e) => e.event_id)).toEqual([e1.event_id, e2.event_id])
  })

  it('supports injectable Date clocks and Date occurredAt inputs while rejecting invalid Date values', () => {
    const fixedDate = new Date('2026-08-06T14:30:00.000Z')
    const factory = new HouseholdAuditEventFactory({
      clock: () => fixedDate,
      generateEventId: createDeterministicIds('evt-date'),
    })
    const principal = createHouseholdPrincipal({
      subjectId: 'user:household-owner-1',
      principalType: 'user',
      actorAttribution: 'autonomous',
    })

    const fromClock = factory.buildAuthnSucceeded({
      requestId: 'req-d-1',
      correlationId: 'corr-d-1',
      principal,
    })
    expect(fromClock.occurred_at).toBe('2026-08-06T14:30:00.000Z')

    const explicitDate = factory.buildAuthnSucceeded({
      requestId: 'req-d-2',
      correlationId: 'corr-d-2',
      occurredAt: new Date('2026-08-06T15:00:00.000Z'),
      principal,
    })
    expect(explicitDate.occurred_at).toBe('2026-08-06T15:00:00.000Z')

    expect(() =>
      factory.buildAuthnSucceeded({
        requestId: 'req-d-3',
        correlationId: 'corr-d-3',
        occurredAt: new Date('not-a-valid-date'),
        principal,
      }),
    ).toThrow(AuditEventValidationError)
  })

  it('serializes concurrent writes in FIFO order and merges primary + buffered events on queryByCorrelationId', async () => {
    const primary = new InMemoryHouseholdAuditSink({ dependencyName: 'vps-audit-sink' })
    const buffer = new InMemoryAuditBuffer({ maxCapacity: 6, dependencyName: 'vps-audit-sink' })
    const bufferedSink = new BufferedHouseholdAuditSink({
      primary,
      buffer,
      dependencyName: 'vps-audit-sink',
    })

    const factory = new HouseholdAuditEventFactory({
      clock: createSteppingClock('2026-08-06T16:00:00.000Z'),
      generateEventId: createDeterministicIds('evt-conc'),
    })
    const principal = createHouseholdPrincipal({
      subjectId: 'user:household-owner-1',
      principalType: 'user',
      actorAttribution: 'autonomous',
    })
    const trace = factory.startTrace({
      requestId: 'req-conc-1',
      correlationId: 'corr-conc-1',
      principal,
    })
    const e1 = trace.authnSucceeded()
    const e2 = trace.authzDecided({
      outcome: 'permitted',
      decidingControl: 'authorization',
      reasonCode: 'relationship_permitted',
      decisionId: 'dec-conc-1',
      action: 'household.garage.read',
      resource: GARAGE_RESOURCE,
      policyModelVersion: '1.0.0',
    })
    const e3 = trace.stateRead({
      operationId: 'garage.getDoorState',
      resource: GARAGE_RESOURCE,
      stateOutcome: 'known',
      freshnessStatus: 'fresh',
      decisionId: 'dec-conc-1',
    })

    // Record e1 directly, then simulate outage and enqueue e2, e3 concurrently
    expect((await bufferedSink.record(e1)).status).toBe('recorded')
    primary.simulateOutage('VPS outage', 'vps_down')
    const [r2, r3] = await Promise.all([bufferedSink.record(e2), bufferedSink.record(e3)])
    expect(r2.status).toBe('buffered')
    expect(r3.status).toBe('buffered')

    // Restore primary (without flushing yet) -> queryByCorrelationId merges primary + buffer cleanly
    primary.restore()
    const merged = await bufferedSink.queryByCorrelationId('corr-conc-1')
    expect(merged.map((e) => e.event_id)).toEqual([e1.event_id, e2.event_id, e3.event_id])

    // Flush delivers remaining buffered events in exact FIFO order
    const flushed = await bufferedSink.flushBuffer()
    expect(flushed.flushedEventIds).toEqual([e2.event_id, e3.event_id])
    expect(primary.listAll().map((e) => e.event_id)).toEqual([
      e1.event_id,
      e2.event_id,
      e3.event_id,
    ])
  })

  it('prevents polynomial ReDoS on adversarial URL, path, PEM, and prompt inputs (B1, R1, R2)', () => {
    const pemPrefix = ['-----BEGIN', ' '].join('')
    const hostileInputs = [
      '(/'.repeat(10_000),
      '(https://'.repeat(5_000),
      'https://'.repeat(10_000),
      'a://'.repeat(10_000),
      pemPrefix.repeat(10_000),
      'prompt'.repeat(5_000),
    ]

    for (const input of hostileInputs) {
      const startMs = Date.now()
      const detected = containsForbiddenAuditSecret(input)
      const scrubbed = redactAuditText(input)
      const elapsedMs = Date.now() - startMs

      expect(detected).toBe(false)
      expect(scrubbed).toBe(input)
      expect(elapsedMs).toBeLessThan(500)
    }
  })

  it('scrubs mid-sentence Authorization and standalone Digest consistently without failing event validation (B2)', () => {
    const sentinels = buildSyntheticSentinels()
    const digestScheme = ['Dig', 'est'].join('')
    const midSentenceAuth = `ha-adapter ${sentinels.bearerHeader} timed out`
    const standaloneDigest = `${digestScheme} ${sentinels.rawSentinel}`
    const midSentenceDigest = `ha-adapter ${standaloneDigest} timed out`

    for (const dirty of [midSentenceAuth, standaloneDigest, midSentenceDigest]) {
      expect(containsForbiddenAuditSecret(dirty)).toBe(true)
      const scrubbed = redactAuditText(dirty)
      expect(scrubbed).not.toContain(sentinels.rawSentinel)
      expect(containsForbiddenAuditSecret(scrubbed)).toBe(false)
      expect(redactAuditText(scrubbed)).toBe(scrubbed)
    }

    const principal = createHouseholdPrincipal({
      subjectId: 'user:household-owner-1',
      principalType: 'user',
      actorAttribution: 'autonomous',
    })

    const degraded = buildDegradedRefusedEvent({
      requestId: 'req-b2-1',
      correlationId: 'corr-b2-1',
      principal,
      decidingControl: 'authorization',
      reasonCode: 'degraded_fail_closed',
      operationId: `garage.getDoorState ${standaloneDigest}`,
      action: 'household.garage.read',
      resource: GARAGE_RESOURCE,
      outageMode: 'vps_down',
      declaredDegradedClass: 'FAIL_CLOSED',
      unavailableDependency: midSentenceAuth,
    })

    const stateRead = buildStateReadEvent({
      requestId: 'req-b2-2',
      correlationId: 'corr-b2-2',
      principal,
      operationId: 'garage.getDoorState',
      resource: GARAGE_RESOURCE,
      stateOutcome: 'unavailable',
      unavailableDependency: midSentenceDigest,
    })

    const serialized = JSON.stringify([degraded, stateRead])
    expect(serialized).not.toContain(sentinels.rawSentinel)
    expect(() => HouseholdAuditEvent.parse(degraded)).not.toThrow()
    expect(() => HouseholdAuditEvent.parse(stateRead)).not.toThrow()
  })

  it('closes all 5 secret-detection and redaction bypass vectors (B3, M2)', () => {
    const sentinels = buildSyntheticSentinels()
    const authHeaderName = ['Auth', 'orization'].join('')
    const pemFooter = ['-----END', ' RSA PRIVATE KEY-----'].join('')
    const pemBody = ['MIIEowIBAAKCAQEA', 'syntheticKeyBody0123456789abcdef'].join('')

    // 1. Forged Authorization header with raw token followed by [REDACTED]
    const forgedAuth = `${authHeaderName}: ${sentinels.rawSentinel} ${REDACTED_VALUE}`
    expect(containsForbiddenAuditSecret(forgedAuth)).toBe(true)
    const scrubbedForgedAuth = redactAuditText(forgedAuth)
    expect(scrubbedForgedAuth).not.toContain(sentinels.rawSentinel)
    expect(containsForbiddenAuditSecret(scrubbedForgedAuth)).toBe(false)
    // Safe scheme followed by [REDACTED] remains clean
    expect(
      containsForbiddenAuditSecret(
        `${authHeaderName}: ${['Bea', 'rer'].join('')} ${REDACTED_VALUE}`,
      ),
    ).toBe(false)

    // 2. Colon/equals-prefixed scheme URL, combined userinfo+query URL, IPv6 URL, and path queries
    const colonUrl = `ha:https://ha.local:8123/api/states?code=${sentinels.rawSentinel}`
    const combinedUserinfoQueryUrl = `url=https://ha-user:${sentinels.rawSentinel}@ha.local:8123/api/states?code=${sentinels.rawSentinel}`
    const ipv6QueryUrl = `https://[::1]:8123/api/states?code=${sentinels.rawSentinel}`
    const equalsPath = `endpoint=/api/states?code=${sentinels.rawSentinel}`
    for (const candidate of [colonUrl, combinedUserinfoQueryUrl, ipv6QueryUrl, equalsPath]) {
      expect(containsForbiddenAuditSecret(candidate)).toBe(true)
      const scrubbed = redactAuditText(candidate)
      expect(scrubbed).not.toContain(sentinels.rawSentinel)
      expect(scrubbed).not.toContain('ha-user:')
      expect(scrubbed).not.toContain('code=')
      expect(containsForbiddenAuditSecret(scrubbed)).toBe(false)
      expect(redactAuditText(scrubbed)).toBe(scrubbed)
    }
    expect(redactAuditText(combinedUserinfoQueryUrl)).toBe(
      `url=https://${REDACTED_VALUE}@ha.local:8123/api/states`,
    )
    expect(redactAuditText(ipv6QueryUrl)).toBe('https://[::1]:8123/api/states')

    // 3. Full PEM private key block AND truncated PEM block (entire base64 body scrubbed)
    const fullPem = `prefix ${sentinels.pemHeader}\n${pemBody}\n${pemFooter} suffix`
    const truncatedPem = `prefix ${sentinels.pemHeader}\n${pemBody}`
    for (const pemCandidate of [fullPem, truncatedPem]) {
      expect(containsForbiddenAuditSecret(pemCandidate)).toBe(true)
      const scrubbed = redactAuditText(pemCandidate)
      expect(scrubbed).not.toContain(pemBody)
      expect(scrubbed).not.toContain('PRIVATE KEY')
      expect(scrubbed).toContain(REDACTED_VALUE)
      expect(containsForbiddenAuditSecret(scrubbed)).toBe(false)
    }
    expect(redactAuditText(fullPem)).toBe(`prefix ${REDACTED_VALUE} suffix`)

    // 4. Compound prompt keys with multi-word values (including after earlier key: val)
    const rawUserPrompt = `${['raw', 'user', 'prompt'].join('_')}: check door ${sentinels.rawSentinel} now`
    const promptText = `foo: ok ${['prompt', 'text'].join('_')}=open garage ${sentinels.rawSentinel} please`
    for (const promptCandidate of [rawUserPrompt, promptText]) {
      expect(containsForbiddenAuditSecret(promptCandidate)).toBe(true)
      const scrubbed = redactAuditText(promptCandidate)
      expect(scrubbed).not.toContain(sentinels.rawSentinel)
      expect(scrubbed).not.toContain('now')
      expect(scrubbed).not.toContain('please')
      expect(containsForbiddenAuditSecret(scrubbed)).toBe(false)
      expect(redactAuditText(scrubbed)).toBe(scrubbed)
    }

    // 5. Underscore-prefixed JWT and known secret prefixes
    const prefixedSecrets = [
      `user_${sentinels.jwtValue}`,
      `id_${sentinels.ghPrefixed}`,
      `id_${sentinels.skPrefixed}`,
      `id_${sentinels.awsPrefixed}`,
    ]
    for (const prefixed of prefixedSecrets) {
      expect(containsForbiddenAuditSecret(prefixed)).toBe(true)
      const scrubbed = redactAuditText(prefixed)
      expect(scrubbed).not.toContain(sentinels.jwtValue)
      expect(scrubbed).not.toContain(sentinels.ghPrefixed)
      expect(scrubbed).not.toContain(sentinels.skPrefixed)
      expect(scrubbed).not.toContain(sentinels.awsPrefixed)
      expect(containsForbiddenAuditSecret(scrubbed)).toBe(false)
    }

    // M2: Header matching does not cross newlines
    expect(containsForbiddenAuditSecret(`${authHeaderName}:\nhello`)).toBe(false)
  })

  it('never drops events during concurrent flushBuffer() and queryByCorrelationId() with async primary (B4, M5)', async () => {
    const backing = new InMemoryHouseholdAuditSink({ dependencyName: 'async-vps-sink' })
    const buffer = new InMemoryAuditBuffer({ maxCapacity: 4, dependencyName: 'async-vps-sink' })

    const factory = new HouseholdAuditEventFactory({
      clock: createSteppingClock('2026-08-06T17:00:00.000Z'),
      generateEventId: createDeterministicIds('evt-race'),
    })
    const principal = createHouseholdPrincipal({
      subjectId: 'user:household-owner-1',
      principalType: 'user',
      actorAttribution: 'autonomous',
    })
    const trace = factory.startTrace({
      requestId: 'req-race-1',
      correlationId: 'corr-race-1',
      principal,
    })
    const e1 = trace.authnSucceeded()
    const e2 = trace.stateRead({
      operationId: 'garage.getDoorState',
      resource: GARAGE_RESOURCE,
      stateOutcome: 'known',
      freshnessStatus: 'fresh',
    })

    // Seed buffer during simulated outage
    await buffer.enqueue(e1)
    await buffer.enqueue(e2)

    let releasePrimaryRecord!: () => void
    let notifyRecordStarted!: () => void
    const recordStarted = new Promise<void>((resolve) => {
      notifyRecordStarted = resolve
    })
    const recordGate = new Promise<void>((resolve) => {
      releasePrimaryRecord = resolve
    })

    let recordCalls = 0
    const asyncPrimary: HouseholdAuditSink = {
      async record(event) {
        recordCalls += 1
        if (recordCalls === 1) {
          notifyRecordStarted()
          await recordGate
        }
        return backing.record(event)
      },
      async queryByCorrelationId(correlationId) {
        await Promise.resolve()
        return backing.queryByCorrelationId(correlationId)
      },
      getHealth: () => backing.getHealth(),
    }

    const bufferedSink = new BufferedHouseholdAuditSink({
      primary: asyncPrimary,
      buffer,
      dependencyName: 'async-vps-sink',
    })

    // Start flushBuffer(); pause while e1 is in-flight to async primary
    const flushPromise = bufferedSink.flushBuffer(1)
    await recordStarted

    // Launch query while flush is mid-flight, then immediately allow flush to finish
    const queryPromise = bufferedSink.queryByCorrelationId('corr-race-1')
    releasePrimaryRecord()

    const [flushed, queried] = await Promise.all([flushPromise, queryPromise])
    expect(flushed.flushedEventIds).toEqual([e1.event_id, e2.event_id])
    expect(queried.map((e) => e.event_id)).toEqual([e1.event_id, e2.event_id])

    // M5: Direct concurrent InMemoryAuditBuffer.drainTo() calls are serialized without double-delivering
    const directBuffer = new InMemoryAuditBuffer({ maxCapacity: 4 })
    await directBuffer.enqueue(e1)
    await directBuffer.enqueue(e2)
    let directRecordCalls = 0
    const countingBacking = new InMemoryHouseholdAuditSink()
    const countingAsyncPrimary: HouseholdAuditSink = {
      async record(event) {
        directRecordCalls += 1
        await new Promise((resolve) => setTimeout(resolve, 5))
        return countingBacking.record(event)
      },
      queryByCorrelationId: (id) => countingBacking.queryByCorrelationId(id),
      getHealth: () => countingBacking.getHealth(),
    }

    const [d1, d2] = await Promise.all([
      directBuffer.drainTo(countingAsyncPrimary),
      directBuffer.drainTo(countingAsyncPrimary),
    ])
    expect(directRecordCalls).toBe(2)
    expect(d1.flushedCount + d2.flushedCount).toBe(2)
    expect(countingBacking.listAll().map((e) => e.event_id)).toEqual([e1.event_id, e2.event_id])
  })

  it('orders epoch timestamps accurately, rejects conflicting principal/verdict inputs, and checks keys for secrets (M1, M3, M4)', () => {
    const sentinels = buildSyntheticSentinels()
    const factory = new HouseholdAuditEventFactory({
      generateEventId: createDeterministicIds('evt-minor'),
    })
    const principal = createHouseholdPrincipal({
      subjectId: 'user:household-owner-1',
      principalType: 'user',
      actorAttribution: 'autonomous',
    })

    // M1: Z timestamp without fractional seconds is 500ms earlier than .500Z even though 'Z' > '.' lexically
    const earlierInstant = factory.buildAuthnSucceeded({
      requestId: 'req-m1',
      correlationId: 'corr-m1',
      occurredAt: '2026-08-06T12:00:00Z',
      principal,
    })
    const laterInstant = factory.buildAuthnSucceeded({
      requestId: 'req-m1',
      correlationId: 'corr-m1',
      occurredAt: '2026-08-06T12:00:00.500Z',
      principal,
    })
    expect(orderAuditTrace([laterInstant, earlierInstant]).map((e) => e.event_id)).toEqual([
      earlierInstant.event_id,
      laterInstant.event_id,
    ])

    // M3: Conflicting delegatedActor on autonomous, invalid runtime actorAttribution, invalid verdict
    expect(() =>
      createHouseholdPrincipal({
        subjectId: 'user:household-owner-1',
        principalType: 'user',
        actorAttribution: 'autonomous',
        delegatedActor: 'user:other',
      }),
    ).toThrow(AuditEventValidationError)

    expect(() =>
      createHouseholdPrincipal({
        subjectId: 'user:household-owner-1',
        principalType: 'user',
        actorAttribution: 'unexpected' as 'autonomous',
      }),
    ).toThrow(AuditEventValidationError)

    expect(() =>
      buildAuthzDecisionFromContract({
        principal,
        action: 'household.garage.read',
        resource: GARAGE_RESOURCE,
        decision: {
          contract_id: AUTHORIZATION_DECISION_ID,
          contract_version: AUTHORIZATION_DECISION_VERSION,
          decision_id: 'dec-bad-verdict',
          correlation: { request_id: 'req-m3', correlation_id: 'corr-m3' },
          verdict: 'allow' as 'permit',
          deciding_control: 'authorization',
          reason_code: 'relationship_permitted',
          policy_model_version: '1.0.0',
          decided_at: '2026-08-06T12:00:00Z',
          expires_at: '2026-08-06T12:01:00Z',
        },
      }),
    ).toThrow(AuditEventValidationError)

    // M4: Secret-bearing property key rejected by assertEventContainsNoSecrets without echoing secret
    const poisonedKeyEvent: Record<string, unknown> = {
      ...earlierInstant,
      [sentinels.bearerHeader]: 'harmless',
    }
    let caughtKeyError: unknown
    try {
      validateHouseholdAuditEvent(poisonedKeyEvent)
    } catch (error: unknown) {
      caughtKeyError = error
    }
    expect(caughtKeyError).toBeInstanceOf(AuditRedactionError)
    if (caughtKeyError instanceof Error) {
      expect(caughtKeyError.message).not.toContain(sentinels.rawSentinel)
    }
  })
})
