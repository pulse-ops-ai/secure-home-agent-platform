# Assurance Plan: household-authorization

## Purpose

Defines the security and correctness invariants, hostile inputs, proof
obligations, and verification gates proving that `household-authorization`
(GitHub issue #33) satisfies ADR-0004, ADR-0005, ADR-0008, and ADR-0009.

---

## Risk Classification

**Risk:** `high`

### Rationale

The household relationship authorization model and port govern who may access
physical household resources (garage doors, locks, alarms, cameras, presence,
access history) and how agent delegation is verified. A defect in delegation
evaluation, guest expiry boundaries, sensitivity floors, or payload-free
enforcement would constitute a direct privilege-escalation or boundary breach.

## Critical Invariants

| ID | Invariant | Class |
|---|---|---|
| HA-INV-001 | `household-model.fga` (`1.0.0`) is valid OpenFGA `schema 1.1`, matches `HOUSEHOLD_MODEL_DSL` byte-for-byte, models distinct `user`/`service`/`agent` principals, forbids coarse route types and public wildcards, and statically prevents `autonomous_reader` or `guest` from reaching sensitive/high-risk/actuation relations. | security / model |
| HA-INV-002 | `AuthorizationDecisionRequest` structurally rejects any request body, household payload, device command, credential field, unknown property, or prototype key (`__proto__`, `constructor`, `prototype`) BEFORE reaching the evaluator, without echoing rejected credential values. | security / boundary |
| HA-INV-003 | Delegated agent execution requires ALL THREE of: valid `agent#can_act_for` delegation from a human `user`, operation-scoped `capability_class#can_invoke_read` / `can_invoke_actuate_safe` / `can_invoke_actuate_dangerous` authorization, and actor authorization on the target resource. Autonomous agents are unconditionally denied sensitive, high-risk, and actuation operations. | security / authorization |
| HA-INV-004 | Time-bounded `not_expired(requested_at, expires_at)` enforces strict `<` anchored at `max(clock(), req.requested_at)` with calendar-accurate RFC 3339 parsing; `===`, `>`, and backdated requests fail closed, tuple context cannot bind `requested_at`, and permit `expires_at` is clamped so it never outlives the granting proof window. | security / temporal |
| HA-INV-005 | PDP unavailability, model-version mismatch, and default bootstrap binding return fail-closed `verdict: "indeterminate"` naming `unavailable_dependency: "policy-decision-point"`; `isHouseholdAuthorizationPermit` returns `false`; zero decisions are cached across calls. | security / availability |
| HA-INV-006 | Every `permit`, `deny`, and `indeterminate` decision emits a correlated, schema-validated `household.authz.decided` audit record (`HouseholdAuditSink` / `HouseholdAuditTrace`) carrying `policy_model_version` and `decision_id`, buffers with `audit.buffered` warning during VPS outage, replays FIFO without duplicates on recovery, and propagates sink errors / `AuditBufferOverflowError` fail-closed. | security / audit |
| HA-INV-007 | Zero external npm dependencies (no `openfga` package), byte-identical `package.json` `build`/`typecheck` scripts, and 100% pass across all existing control-plane, workspace, TS7, lint, scaffold, and secret-scan gates. | compatibility / governance |

## Proof Obligations

| Invariant | Proof Class | Verification Target |
|---|---|---|
| HA-INV-001 | byte-identity test, valid parse/invariant test, negative DSL mutation tests | `services/control-plane/src/authorization/household-authorization.test.ts` |
| HA-INV-002 | hostile body/payload/command/credential/prototype fixtures + zero-call `onEvaluate` spy | `services/control-plane/src/authorization/household-authorization.test.ts` |
| HA-INV-003 | delegated permit, missing delegation, expired delegation, unauthorized actor, expired-guest actor, missing capability, agent-to-agent chaining, autonomous sensitive/high-risk/downgrade denial tests | `services/control-plane/src/authorization/household-authorization.test.ts` |
| HA-INV-004 | `<`, `===`, `>` boundary tests on active & expired guests and expired delegations | `services/control-plane/src/authorization/household-authorization.test.ts` |
| HA-INV-005 | `FailClosedHouseholdAuthorizationPort`, `unavailable`/`model_mismatch` fault injection, post-revocation immediate denial (zero cache), NestJS default DI test | `services/control-plane/src/authorization/household-authorization.test.ts` |
| HA-INV-006 | correlated audit assertions for all 3 verdicts + rejecting audit recorder & rejecting `AuditPort` propagation tests | `services/control-plane/src/authorization/household-authorization.test.ts` |
| HA-INV-007 | clean-`dist/` build, lint, typecheck, test, `architecture.test.ts`, Syncpack, Prettier, scaffold, secret scan, and Python TS7/workspace/import pytest gates | Full local validation command suite |

## Hostile Corpus

- Mutated `.fga` models: `schema 1.0`, undeclared types/conditions, non-direct TTU tuplesets, `type api_surface`, `[user:*]` wildcards, `autonomous_reader` / `guest` leaked into `can_read_sensitive`, unparenthesized mixed `or`/`and`.
- Payload/command smuggling: `body`, `payload`, `command`, `deviceCommand`, nested `resource.state`, extra unknown keys.
- Credential smuggling: synthetic credential key names with non-echo assertions.
- Prototype-pollution payloads: JSON-parsed `{"__proto__": ...}` and nested `constructor` properties.
- Spoofing & downgrade attempts: caller-supplied spoofed `resource.area_id`, sensitivity downgrade (`sensitivity: "non-sensitive"` on `door:garage-main`), sensor action disguise on garage door, agent-to-agent delegation chaining, prefix-collision principal subjects (`user:homeowner` vs `homeowner` vs `agent` claiming `sub: "user:homeowner"`), cyclic tuple graphs.

## Property Tests

`not_applicable` — deterministic boundary tests across all principal types, acting modes, sensitivity tiers, expiry comparison boundaries (`<`, `===`, `>`), and hostile DSL/request mutations directly cover the finite state space deterministically.

## Rollout and Rollback

`not_applicable` — purely offline authorization model, port, and reference adapter with default control-plane bootstrap remaining strictly fail-closed; rollback is reverting the branch commit.

## Knowledge Promotion Determination (ADR-0014)

`not_promoted` — implements accepted ADR-0004, ADR-0005, ADR-0008, and ADR-0009 directly without introducing a new cross-cutting platform invariant requiring a separate knowledge bundle.
