# Design: typed-audit-events

## Context

This design implements GitHub issue #34 (Typed Audit Events, Correlation,
Redaction, and Local Outage-Buffering Sink Boundary) inside
`services/control-plane/src/audit/` under accepted ADRs 0001, 0004, 0005, 0008,
0009, 0012, and 0022.

## Goals

- Emit and validate every `HouseholdAuditEvent` variant defined in
  `@secure-home/events` with exact `contract_id`, `contract_version`, monotonic
  unique `event_id`, UTC ISO-8601 `occurred_at`, `request_id`, `correlation_id`,
  and causal `causation_id` chaining.
- Preserve principal classification (`user | service | agent`), explicit
  delegation (`delegated` vs `autonomous`), and optional `agent_provenance`
  (`run_id` + resolved `ProfileIdentity`) faithfully across an entire request
  trace.
- Enforce redaction-by-construction before event validation and again at sink
  and buffer boundaries using allowlisted field picking, prototype-pollution
  rejection, and linear-time regex scrubbing layered over `@secure-home/logging`.
- Provide clean `HouseholdAuditSink` and `LocalAuditBuffer` ports with pure
  in-memory/test adapters supporting simulated VPS outages, non-silent
  `audit.buffered` warning signaling, fail-closed `AuditBufferOverflowError`,
  and duplicate-free FIFO recovery.
- Keep `AuditPort` / `InMemoryAuditPort` / `FailClosedAuthorizationPort` and all
  125 pre-existing control-plane tests 100% compatible with zero regression.

## Non-Goals

- Implementing any database schema, SQLite/Postgres repository, or disk-backed
  durable queue (blocked on `U11`).
- Introducing any new external npm dependency, workspace package, or
  `tsconfig*.json` change.
- Modifying `src/topology/`, `src/home-assistant/`, `src/identity/`, or
  `src/authorization/`.

## Proposed Architecture

```text
services/control-plane/src/audit/
  ├── audit-redaction.ts  Allowlisted field picking, prototype-key rejection,
  │                       linear-time secret/cookie/JWT/URL/prompt detection &
  │                       idempotent scrubbing over @secure-home/logging
  ├── audit-events.ts     Typed builders for all 6 HouseholdAuditEvent variants,
  │                       AuthorizationDecision projection, HouseholdAuditEventFactory,
  │                       and stateful HouseholdAuditTrace causation chainer
  ├── audit-sink.ts       HouseholdAuditSink & LocalAuditBuffer ports, causal
  │                       orderAuditTrace, InMemoryHouseholdAuditSink, bounded FIFO
  │                       InMemoryAuditBuffer, and BufferedHouseholdAuditSink
  ├── audit.port.ts       Existing bootstrap AuditPort / InMemoryAuditPort (unchanged)
  ├── audit.module.ts     NestJS module exporting legacy auditPort + HOUSEHOLD_AUDIT_TOKENS
  ├── index.ts            Bounded barrel exports
  ├── README.md           Module documentation
  ├── audit.test.ts       Existing bootstrap AuditPort tests (unchanged)
  └── typed-audit.test.ts Correlation, attribution, outage-buffering, & redaction tests
```

## Decisions

### D1: Consume `@secure-home/events` inward from `services/control-plane`

- **Decision:** Add `"@secure-home/events": "workspace:*"` (layer 2) to
  `services/control-plane/package.json` (deployable layer 99), update `deps` to
  build `contracts` before `events`, `errors`, and `logging`, and update the
  existing C-EX-004 allowlist comment in `inertness.test.ts` to cite Issue #34.
- **Rationale:** Reuses the canonical `HouseholdAuditEvent` Zod schemas directly
  with zero contract duplication and zero new external npm dependencies.

### D2: Dual-layer redaction-by-construction (builders + sink/buffer defense-in-depth)

- **Decision:** Builders pick only allowlisted fields, reject prototype-pollution
  keys, reject secret-bearing identifiers (`AuditRedactionError` without echoing
  secrets), and scrub operational labels (`unavailable_dependency`,
  `operation_id`) via idempotent linear-time `redactAuditText`. Sinks and
  buffers re-run `validateHouseholdAuditEvent` (prototype check + secret leaf
  scan + strict Zod parse + deep freeze) before accepting any event.
- **Rationale:** Even if a future caller constructs a raw `HouseholdAuditEventT`
  directly without using the builders, raw secrets and extra payload fields can
  never reach any sink or buffer.

### D3: Serialized FIFO buffering with fail-closed overflow and `audit.buffered` warning

- **Decision:** `BufferedHouseholdAuditSink` serializes `record()` and
  `flushBuffer()` operations over an internal promise chain. When buffered
  events exist, incoming `record()` calls first attempt to drain buffered events
  to `primary` so FIFO ordering is never inverted after recovery; on
  `AuditSinkUnavailableError`, events enqueue into `LocalAuditBuffer` returning
  `{ status: 'buffered', warning: 'audit.buffered', responseWarning, bufferedCount }`.
  Non-outage errors (`AuditRedactionError`, `AuditEventValidationError`) are
  never buffered. Overflow throws `AuditBufferOverflowError`.
- **Rationale:** Honors ADR-0009 non-silent degradation and ADR-0012 §14
  zero-silent-drop audit semantics while remaining 100% deterministic and
  in-memory pending U11.

### D4: Deterministic causal ordering on trace queries

- **Decision:** `orderAuditTrace` performs a prototype-safe `Map`-backed
  topological sort over `causation_id -> event_id` edges, breaking ties by
  `(occurred_at, arrivalIndex, event_id)` and deduplicating by `event_id`.
- **Rationale:** Ensures `getTrace(correlationId)` and
  `queryByCorrelationId(correlationId)` return reproducible causal traces even
  when events arrive out of order or span primary + local buffer during an
  outage.

### D5: Coexist with bootstrap `AuditPort` via `HOUSEHOLD_AUDIT_TOKENS`

- **Decision:** Keep `CONTROL_PLANE_TOKENS.auditPort` (`InMemoryAuditPort`)
  completely unchanged in `AuditModule` and expose the new typed sink and buffer
  under `HOUSEHOLD_AUDIT_TOKENS`.
- **Rationale:** Preserves 100% backward compatibility with
  `FailClosedAuthorizationPort`, `HealthService`, and all 125 existing
  control-plane tests while avoiding merge conflicts on `src/tokens.ts`.

## Deferred Behavior

- Durable local disk/SQLite outage queue and primary remote persistence adapter
  -> blocked on `U11`.
- Wiring typed audit emission into live read-only endpoints (`GET /v1/garage/...`)
  -> Issue #35.
