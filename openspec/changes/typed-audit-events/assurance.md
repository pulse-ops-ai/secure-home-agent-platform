# Assurance Plan: typed-audit-events

## Purpose

Defines the critical invariants, hostile inputs, proof obligations, and
verification gates proving that `typed-audit-events` (GitHub issue #34) meets
all functional, security, reliability, and repository conformance requirements.

---

## Risk Classification

**Risk:** `medium`

### Rationale

Audit events are a security-critical accountability and intrusion-detection
surface (ADR-0004, ADR-0008 §3, ADR-0009, ADR-0012 §14). Bugs here could either
leak sensitive credentials/prompts/household payloads into audit trails or
silently lose audit records during a VPS outage, though this change introduces
no live network calls, production database, or device actuation.

## Critical Invariants

| ID | Invariant | Class |
|---|---|---|
| AE-INV-001 | Every emitted audit event strictly conforms to `@secure-home/events`'s `HouseholdAuditEvent` schema (`contract_id`, `contract_version`, monotonic unique `event_id`, UTC `occurred_at`, `request_id`, `correlation_id`, causal `causation_id`). | contract / behavior |
| AE-INV-002 | Principal classification (`user | service | agent`), explicit `delegated` vs `autonomous` acting attribution, and `agent_provenance` (`run_id` + `ProfileIdentity`) are preserved faithfully across every correlated event; `binding_failure` never collapses into `denied`. | security / attribution |
| AE-INV-003 | Raw Bearer/Basic/Digest tokens, JWTs, known secret prefixes, passwords, cookies, URL userinfo/query strings, prompts, raw household state payloads, and prototype-pollution keys (`__proto__`, `constructor`, `prototype`) never survive into any emitted or buffered audit event and never appear in error messages. | security |
| AE-INV-004 | All regex-based redaction and detection executes in strictly linear O(n) time without polynomial backtracking (no ReDoS / CodeQL hazards) and `redactAuditText` is idempotent. | security / availability |
| AE-INV-005 | Primary sink outages (`AuditSinkUnavailableError`) buffer locally with explicit `audit.buffered` warnings, replay in exact FIFO order without duplication upon recovery, and fail closed with `AuditBufferOverflowError` when full (zero silent audit loss). | availability / reliability |
| AE-INV-006 | Existing `AuditPort`, `InMemoryAuditPort`, `FailClosedAuthorizationPort`, all 125 pre-existing control-plane tests, workspace layering, Syncpack, Prettier, Oxlint, TS7 frozen scripts/configs, and secret scan remain 100% green with zero new external npm dependencies. | compatibility / governance |

## Proof Obligations

| Invariant | Proof Class | Verification Target |
|---|---|---|
| AE-INV-001 | full single-correlation trace & Zod round-trip tests (including out-of-order ingestion) | `services/control-plane/src/audit/typed-audit.test.ts` |
| AE-INV-002 | delegated agent trace, contract decision projection, spoofed auth denial, binding failure, unknown/degraded outcome tests | `services/control-plane/src/audit/typed-audit.test.ts` |
| AE-INV-003 | adversarial smuggled-field, identifier rejection, sink/buffer bypass rejection, and prototype-pollution tests using dynamic synthetic sentinels | `services/control-plane/src/audit/typed-audit.test.ts` |
| AE-INV-004 | idempotence assertions and long adversarial string timing smoke test | `services/control-plane/src/audit/typed-audit.test.ts` |
| AE-INV-005 | simulated VPS outage buffering, `audit.buffered` warning, FIFO flush, partial mid-flush outage, auto-FIFO on recovery, and fail-closed overflow tests | `services/control-plane/src/audit/typed-audit.test.ts` |
| AE-INV-006 | clean-`dist/` build, lint, typecheck, test, workspace, import, scaffold, secret-scan, OpenSpec strict validation, and Python TS7 gates | Full local validation suite |

## Hostile Corpus

- Dynamically assembled synthetic sentinels (zero assignment-shaped literals in
  tracked files): Bearer/Basic headers, JWTs, `ghp_`/`sk-`/`AKIA`/PEM private
  key markers, URL userinfo credentials, URL query tokens, `Cookie:` headers,
  `user_prompt:` lines, and `password=` assignments.
- Widened builder inputs smuggling `authorization`, `cookie`, `headers`,
  `prompt`, `userPrompt`, `systemPrompt`, `rawPayload`, `rawState`, and raw Home
  Assistant entity IDs.
- Manually constructed `HouseholdAuditEventT` payloads bypassing builders with
  raw credentials in `unavailable_dependency` passed directly to primary sink,
  buffer, and buffered sink.
- Prototype-pollution payloads parsed via `JSON.parse` (`{"__proto__": ...}`),
  `constructor`, `prototype`, and circular object references.
- Long repeated adversarial strings (`>10,000` chars) exercising regex linearity.

## Property Tests

`not_applicable` — deterministic causal ordering, idempotence across the full
secret-pattern corpus, and exhaustive state-transition tests for outage
buffering, partial mid-flush failure, and overflow provide direct coverage
without nondeterministic fuzzing.

## Rollout and Rollback

`not_applicable` — purely additive in-memory module inside
`services/control-plane/src/audit/` with backward-compatible `AuditModule`
exports and no live network or database state; rollback is reverting the branch
commit.

## Knowledge Promotion Determination (ADR-0014)

`not_promoted` — this change implements Issue #34 and accepted ADRs 0004, 0005,
0008, 0009, and 0012 without introducing a new cross-cutting platform invariant
requiring a separate knowledge bundle.
