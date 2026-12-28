# Design: household-authorization

## Context

This design implements GitHub Issue #33 (Offline Household Authorization Model
& Contract-Aligned Authorization Port) under accepted ADRs 0001, 0004, 0005,
0008, 0009, 0012, and 0022 while leaving unresolved decisions `U1`, `U8`, and
`U9` untouched and adding zero external npm dependencies.

## Goals

- Author the canonical versioned (`1.0.0`) OpenFGA `schema 1.1` household model
  (`household-model.fga`) modeling distinct `user`/`service`/`agent` principals,
  explicit agent delegation, capability scoping, `home` -> `area` -> `device` ->
  `entity` inheritance, conditional `not_expired` expiry, and sensitivity tiers.
- Provide a self-contained offline OpenFGA `schema 1.1` DSL parser, structural
  validator, and household architectural invariant checker (`fga-model-validator.ts`).
- Implement `HouseholdAuthorizationPort` strictly aligned with
  `@secure-home/contracts`'s `AuthorizationDecisionRequest` and
  `AuthorizationDecision`, rejecting request bodies, payloads, commands,
  credentials, and prototype keys before evaluation.
- Provide a deterministic, zero-caching, `Map`/`Set`-backed offline OpenFGA
  tuple-graph evaluator (`OpenFgaReferenceAuthorizationAdapter`) directly
  interpreting the parsed `.fga` AST with fault injection and synthetic fixtures.
- Provide a typed `AuthorizationAuditRecorder` seam compatible with both
  bootstrap `AuditPort` and Track 3's (`#163`) `HouseholdAuditSink` while
  keeping default `AuthorizationModule` startup fail-closed.

## Non-Goals

- Deploying or connecting to a live OpenFGA store or adding any `openfga` npm
  dependency (`architecture.test.ts` forbids it; blocked on `U8`).
- Implementing authorization decision caching or local bounded-authority
  replicas (blocked on `U1` and `U9` / issue #14).
- Modifying `services/control-plane/package.json` dependencies or `build` /
  `typecheck` scripts.
- Modifying `src/home-assistant/`, `src/topology/`, or breaking any existing
  control-plane bootstrap tests.

## Proposed Architecture

```text
services/control-plane/src/authorization/
  ├── household-model.fga            Canonical OpenFGA schema 1.1 model (v1.0.0)
  ├── fga-model-validator.ts         Zero-dep OpenFGA 1.1 DSL parser, validator & invariant checker
  ├── model.ts                       Version constants, canonical DSL, injective ref encoders, action catalog
  ├── household-authorization.port.ts Contract-aligned port, payload-free guard, FailClosed port, audit seam
  ├── reference-adapter.ts           Pure offline Map/Set AST tuple-graph evaluator + fault injection
  ├── fixtures.ts                    Synthetic garage-door & high-risk/sensitive policy fixtures
  ├── authorization.port.ts          Existing bootstrap FailClosedAuthorizationPort (preserved intact)
  ├── authorization.module.ts        Default fail-closed DI module + opt-in forHouseholdPort()
  ├── index.ts                       Bounded barrel exports
  ├── README.md                      Module documentation
  ├── authorization.test.ts          Existing bootstrap port tests (preserved intact)
  └── household-authorization.test.ts Full DSL, policy-scenario, security, audit, and DI test suite
```

## Decisions

### D1: Interpret the parsed `.fga` AST directly inside `OpenFgaReferenceAuthorizationAdapter`

- **Decision:** Parse `household-model.fga` into an immutable `ParsedFgaModel`
  AST via `fga-model-validator.ts` and execute tuple validation and recursive
  cycle-safe relation resolution directly over that AST.
- **Rationale:** Guarantees the offline reference adapter cannot drift from
  `household-model.fga` and requires zero external `openfga` npm packages or
  Docker pulls.
- **Alternatives considered:** Hardcoding permission rules separate from the
  `.fga` file (rejected: high drift risk); pulling an OpenFGA container or npm
  SDK (rejected: forbidden by `architecture.test.ts` and offline constraint).

### D2: Embed `HOUSEHOLD_MODEL_DSL` verified byte-for-byte against `household-model.fga`

- **Decision:** Keep `household-model.fga` as the canonical reviewable `.fga`
  artifact on disk, mirror the exact string in `HOUSEHOLD_MODEL_DSL` in
  `model.ts`, and assert byte-for-byte equality in automated tests.
- **Rationale:** Keeps `services/control-plane/package.json`'s `"build": "tsc -p tsconfig.build.json"`
  byte-identical (required by `tests/test_ts7_language_compatibility.py`) while
  ensuring compiled `dist/` works without non-TS asset copying.

### D3: Injective percent-encoded OpenFGA subject/object identifiers

- **Decision:** Encode `%`, `:`, `#`, `@`, and `*` in `encodeFgaId()` so every
  OpenFGA ref uses a single `:` (`<type>:<encoded_id>`) and principal types come
  strictly from `principal.principal_type`, never from parsing prefixes out of
  `principal.sub`, and literal `*` never collides with wildcard `user:*`.
- **Rationale:** Conforms to OpenFGA 1.1 single-colon tuple syntax and makes
  prefix-stripping identity aliasing (`user:alice` vs `alice`, or an `agent`
  spoofing `sub: "user:homeowner"`) impossible by construction.

### D4: Pre-Zod payload/credential/prototype walker + strict Zod contract parsing

- **Decision:** Run a cycle-safe recursive object inspector before
  `AuthorizationDecisionRequest.safeParse(...)` to classify prototype keys,
  forbidden payload/command keys, and credential fields without echoing values,
  throwing `HouseholdAuthorizationValidationError` before `onEvaluate` or any
  tuple evaluation executes.
- **Rationale:** Enforces ADR-0008 §2 structurally at the port boundary.

### D5: Direct typed `#163` `HouseholdAuditSink` & `HouseholdAuditTrace` integration alongside backward-compatible `AuditPort`

- **Decision:** Provide `createHouseholdAuditSinkAuthorizationRecorder(sink, options?)`
  and `createTraceAuthorizationAuditRecorder(sink, trace, options?)` in
  `household-authorization.port.ts` (unidirectional `authorization -> audit`
  dependency, zero cycles), emitting schema-validated `@secure-home/events`
  `household.authz.decided` events via `#163`'s `buildAuthzDecisionFromContract`
  and `HouseholdAuditTrace.authzDecided`, surfacing `audit.buffered` results via
  `onRecorded`, and propagating `AuditSinkUnavailableError` /
  `AuditBufferOverflowError` fail-closed. Keep `createAuditPortAuthorizationRecorder`
  intact and optionally inject `HOUSEHOLD_AUDIT_TOKENS.sink` into
  `FailClosedHouseholdAuthorizationPort`.
- **Rationale:** Satisfies ADR-0005 and ADR-0009 end-to-end with `#163`'s typed
  audit and VPS-outage buffering pipeline while preserving 100% backward
  compatibility with existing bootstrap callers.

## Decision Tables

### Principal & Acting Evaluation Matrix

| `principal_type` | `acting.kind` | Condition | Outcome | `reason_code` |
|---|---|---|---|---|
| `agent` | `autonomous` | sensitive, high-risk, or actuation | `deny` | `autonomous_not_permitted` |
| `agent` | `autonomous` | non-sensitive read, missing capability | `deny` | `capability_missing` |
| `agent` | `autonomous` | non-sensitive read, missing `autonomous_reader` | `deny` | `relationship_denied` |
| `agent` | `autonomous` | non-sensitive read, capability + `autonomous_reader` | `permit` | `relationship_permitted` |
| `agent` | `delegated` | no `delegated_to` tuple | `deny` | `delegation_missing` |
| `agent` | `delegated` | expired `delegated_to` or non-user actor | `deny` | `delegation_denied` |
| `agent` | `delegated` | missing operation-scoped `can_invoke_*` | `deny` | `capability_missing` |
| `agent` | `delegated` | delegating actor fails target relation | `deny` | `actor_unauthorized` |
| `agent` | `delegated` | all three pass | `permit` | `relationship_permitted` |
| `user` | `autonomous` | passes target relation (including `not_expired`) | `permit` | `relationship_permitted` |
| `user` | `autonomous` | fails target relation or expired guest | `deny` | `relationship_denied` |
| `service` | `autonomous` | capability + target relation pass | `permit` | `relationship_permitted` |
| any | any | PDP `unavailable` | `indeterminate` | `dependency_unavailable` |
| any | any | PDP `model_mismatch` | `indeterminate` | `policy_model_incompatible` |
| any | any | action not in `HOUSEHOLD_ACTION_CATALOG` | `deny` | `unclassified_capability` |

## Deferred Behavior

- Live OpenFGA store client and deployment topology -> blocked on `U8`.
- Bounded local authority and decision caching -> blocked on `U1` and `U9` (#14).
- Wiring into `GET /v1/garage/doors/:id/state` -> Issue #35.
