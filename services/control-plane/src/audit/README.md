# Household Audit Module (`src/audit/`)

Typed household audit event construction, end-to-end correlation and causation
chaining, redaction-by-construction, and local VPS-outage buffering boundaries
(GitHub issue #34).

## Responsibilities

| File | Purpose |
|---|---|
| `audit-redaction.ts` | Redaction-by-construction helpers: explicit allowlisted field picking (`pickAllowlistedFields`), prototype-pollution rejection (`assertNoPrototypePollutionKeys`), linear-time secret/credential/prompt detection and scrubbing (`redactAuditText`, `containsForbiddenAuditSecret`, `assertSafeAuditIdentifier`, `sanitizeAuditLabel`, `sanitizeAuditMetadata`) layered over `@secure-home/logging`. |
| `audit-events.ts` | Typed builders (`buildAuthnSucceededEvent`, `buildAuthnFailedEvent`, `buildAuthzDecidedEvent`, `buildAuthzDecisionFromContract`, `buildBindingFailureEvent`, `buildStateReadEvent`, `buildDegradedRefusedEvent`), injectable-clock/ID `HouseholdAuditEventFactory`, correlated `HouseholdAuditTrace`, and `validateHouseholdAuditEvent` backed by `@secure-home/events`'s strict `HouseholdAuditEvent` Zod schemas. |
| `audit-sink.ts` | `HouseholdAuditSink` and `LocalAuditBuffer` ports, deterministic causal trace ordering (`orderAuditTrace`), pure in-memory adapters (`InMemoryHouseholdAuditSink`, `InMemoryAuditBuffer`), and `BufferedHouseholdAuditSink` with explicit `audit.buffered` warning signaling and fail-closed `AuditBufferOverflowError`. |
| `audit.port.ts` | Backward-compatible bootstrap `AuditPort` and `InMemoryAuditPort` (`ephemeral_bootstrap_memory`) consumed by `FailClosedAuthorizationPort` and `HealthService`. |
| `audit.module.ts` | NestJS `AuditModule` exporting both `CONTROL_PLANE_TOKENS.auditPort` and `HOUSEHOLD_AUDIT_TOKENS` (`primarySink`, `localBuffer`, `sink`). |

## Security and Reliability Invariants

1. **Contract-validated closed vocabulary (`@secure-home/events`):** Every
   emitted event carries exact `contract_id: "household-audit-event"`,
   `contract_version: "1.0.0"`, monotonic/unique `event_id`, UTC ISO-8601
   `occurred_at`, shared `request_id` and `correlation_id`, causal
   `causation_id`, explicit `principal` attribution (`delegated` vs
   `autonomous`), and optional `agent_provenance` (`run_id` + resolved
   `ProfileIdentity`).
2. **Redaction by construction (ADR-0004, ADR-0012 §14):** Event builders pick
   only allowlisted contract fields — arbitrary request/response objects are
   never spread. Raw Bearer/Basic/Digest headers, JWTs, known secret prefixes,
   passwords, cookies, URL userinfo/query strings, prompt text, raw household
   state payloads, and prototype-pollution keys (`__proto__`, `constructor`,
   `prototype`) are stripped or rejected before validation and re-verified at
   both sink and buffer boundaries.
3. **Non-silent VPS-outage buffering (ADR-0009):** When the primary audit sink
   throws `AuditSinkUnavailableError`, `BufferedHouseholdAuditSink` buffers
   events in a bounded FIFO `LocalAuditBuffer` and returns explicit
   `{ status: "buffered", warning: "audit.buffered", responseWarning, bufferedCount }`.
4. **Fail-closed overflow — zero silent audit loss:** When the primary sink is
   unavailable and the local buffer is at capacity, `InMemoryAuditBuffer` throws
   `AuditBufferOverflowError` rather than evicting or dropping audit records.
   Once the primary sink recovers, `flushBuffer()` / `drainTo()` replays
   buffered events in strict FIFO order without duplication.
5. **No premature persistence (U11):** Only pure in-memory/test sink and buffer
   implementations live here; durable storage adapters will implement
   `HouseholdAuditSink` and `LocalAuditBuffer` once U11 is decided.

## Usage Example

```ts
import {
  BufferedHouseholdAuditSink,
  createHouseholdPrincipal,
  HouseholdAuditEventFactory,
  InMemoryAuditBuffer,
  InMemoryHouseholdAuditSink,
} from './index.js'

const factory = new HouseholdAuditEventFactory()
const primary = new InMemoryHouseholdAuditSink()
const buffer = new InMemoryAuditBuffer({ maxCapacity: 256 })
const sink = new BufferedHouseholdAuditSink({ primary, buffer })

const trace = factory.startTrace({
  requestId: 'req-001',
  correlationId: 'corr-001',
  principal: createHouseholdPrincipal({
    subjectId: 'agent:garage-reader-run-1',
    principalType: 'agent',
    actorAttribution: 'delegated',
    delegatedActor: 'user:household-owner-1',
  }),
})

await sink.record(trace.authnSucceeded())
```

## Related

- [`services/control-plane/README.md`](../../README.md) — Control-plane service overview
- [`openspec/changes/typed-audit-events/`](../../../../openspec/changes/typed-audit-events/proposal.md) — Change proposal, specification, design, and assurance plan
- [`packages/events/src/household-audit-events.ts`](../../../../packages/events/src/household-audit-events.ts) — Canonical `HouseholdAuditEvent` contract
