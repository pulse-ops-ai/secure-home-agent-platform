# Typed Audit Events, Correlation, Redaction, and Local Outage-Buffering Sink Boundary

## Purpose

Defines typed household audit event builders validated against
`@secure-home/events`, single-request correlation and causation chaining,
redaction-by-construction, and the local VPS-outage buffering sink boundary
inside `@secure-home/control-plane` (GitHub issue #34).

---

## ADDED Requirements

### Requirement: Typed Contract-Validated Household Audit Events and Correlation Traces

The control-plane audit module (`services/control-plane/src/audit/`) SHALL build
and validate all household audit event variants against
`@secure-home/events`'s strict `HouseholdAuditEvent` contract
(`household.authn.succeeded`, `household.authn.failed`,
`household.authz.decided`, `household.authz.binding_failure`,
`household.state.read`, `household.degraded.refused`), attaching exact
`contract_id`, `contract_version`, monotonic unique `event_id`, UTC ISO-8601
`occurred_at`, shared `request_id` and `correlation_id`, causal `causation_id`,
explicit `principal` attribution, and optional `agent_provenance`.

#### Scenario: Single request joins authn, authz, entity read, and outcome into one causal trace

- **GIVEN** a `HouseholdAuditEventFactory` with injectable clock and event ID
  generator and an `InMemoryHouseholdAuditSink`
- **WHEN** a `HouseholdAuditTrace` emits `household.authn.succeeded`,
  `household.authz.decided` (with `policy_model_version` and `decision_id`),
  and `household.state.read` (with provider-neutral `HouseholdResourceRef` and
  `freshness_status`)
- **THEN** every event passes `HouseholdAuditEvent.parse(...)` with
  `contract_id: "household-audit-event"` and `contract_version: "1.0.0"`
- **AND** `getTrace(correlationId)` and `queryByCorrelationId(correlationId)`
  return the events in causal `causation_id` order regardless of ingestion order

#### Scenario: Agent delegation, run ID, and profile identity are preserved across every event

- **GIVEN** an agent principal with `principal_type: "agent"`,
  `acting: { kind: "delegated", sub: "user:household-owner-1" }`, and
  `agent_provenance` carrying `run_id` and resolved `profile`
- **WHEN** the trace emits authentication, authorization, and state-read events
- **THEN** every event preserves identical `principal` and `agent_provenance`
  without collapsing agents into users or dropping autonomous vs delegated
  attribution

#### Scenario: Denials, spoofed auth failures, binding failures, unknown states, and degraded refusals are audited explicitly

- **GIVEN** authentication failures, authorization denials or fail-closed
  `indeterminate` verdicts, binding mismatches, `unknown`/`unavailable`/
  `ambiguous` state reads, or degraded refusals
- **WHEN** the corresponding builders are invoked
- **THEN** denials name `deciding_control` and `reason_code`, `binding_failure`
  remains strictly distinct from `denied`, and `indeterminate` authorization and
  `household.degraded.refused` fail closed unless `unavailable_dependency` is
  named

### Requirement: Redaction by Construction and Prototype Safety

The audit module SHALL forbid and strip raw Bearer/Basic/Digest tokens, JWTs,
known secret prefixes, passwords, cookies, URL userinfo and query strings,
prompt text, raw household state payloads, and prototype-pollution keys
(`__proto__`, `constructor`, `prototype`) before validation, emission, or local
buffering using allowlisted field picking and linear-time redaction layered over
`@secure-home/logging`.

#### Scenario: Smuggled credentials, prompts, and raw household state are stripped by construction

- **GIVEN** builder inputs carrying extra smuggled properties (`authorization`,
  `cookie`, `headers`, `prompt`, `userPrompt`, `systemPrompt`, `rawPayload`,
  `rawState`) and dirty URLs or Bearer strings in `unavailableDependency` or
  `operationId`
- **WHEN** events are built and recorded or buffered
- **THEN** zero synthetic secret sentinels or smuggled fields survive in any
  emitted or buffered event

#### Scenario: Raw secrets in identifiers or manually crafted sink events fail closed without echoing secrets

- **GIVEN** a raw Bearer token, JWT, known secret prefix, credential URL,
  cookie, or prompt passed into an identifier/subject field or directly into a
  sink or buffer bypassing builders
- **WHEN** the builder, sink, or buffer processes the input
- **THEN** it throws `AuditRedactionError` without echoing the rejected secret
  value and records zero events

#### Scenario: Prototype-pollution keys and circular references are rejected safely

- **GIVEN** raw audit inputs or metadata containing own `__proto__`,
  `constructor`, or `prototype` keys or circular references
- **WHEN** processed by audit validators, builders, or metadata sanitizers
- **THEN** prototype-pollution inputs throw `AuditRedactionError` (or are
  stripped by `pickAllowlistedFields`/`sanitizeAuditMetadata`) and
  `Object.prototype` remains unmodified

### Requirement: Audit Sink Boundary and Fail-Closed Local Outage Buffering

The audit module SHALL provide `HouseholdAuditSink` and `LocalAuditBuffer` ports
backed by pure in-memory/test adapters (`InMemoryHouseholdAuditSink`,
`InMemoryAuditBuffer`, `BufferedHouseholdAuditSink`) that buffer locally with
explicit `audit.buffered` warning signaling during primary sink outages, replay
in exact FIFO order without duplication upon recovery, and fail closed with
`AuditBufferOverflowError` when full — while preserving existing `AuditPort` and
`InMemoryAuditPort` compatibility.

#### Scenario: Primary outage buffers locally with audit.buffered warning and replays FIFO upon recovery

- **GIVEN** a `BufferedHouseholdAuditSink` composing an
  `InMemoryHouseholdAuditSink` and a bounded `InMemoryAuditBuffer`
- **WHEN** the primary sink enters simulated outage (`AuditSinkUnavailableError`)
  and events are recorded
- **THEN** each `record()` call buffers the event and returns
  `status: "buffered"`, `warning: "audit.buffered"`, `responseWarning`, and
  accurate `bufferedCount`
- **AND** once the primary sink recovers, `flushBuffer()` delivers every
  buffered event in exact FIFO order with zero duplicates

#### Scenario: Full local outage buffer fails closed without dropping audit records

- **GIVEN** a `BufferedHouseholdAuditSink` whose primary sink is unavailable and
  whose `LocalAuditBuffer` has reached `maxCapacity`
- **WHEN** an additional audit event is recorded
- **THEN** `record()` rejects with `AuditBufferOverflowError`
- **AND** all previously buffered events remain intact for FIFO recovery once
  the primary sink returns
