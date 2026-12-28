# Household Authorization Module (`src/authorization/`)

Offline OpenFGA `schema 1.1` household relationship authorization model,
self-contained DSL validator, contract-aligned `HouseholdAuthorizationPort`,
fail-closed default binding, typed audit integration seam, and deterministic
offline reference tuple evaluator (GitHub issue #33; ADR-0004, ADR-0005,
ADR-0008, ADR-0009).

> **Posture:** Default control-plane startup keeps BOTH
> `CONTROL_PLANE_TOKENS.authorizationPort` (`FailClosedAuthorizationPort`) and
> `CONTROL_PLANE_TOKENS.householdAuthorizationPort`
> (`FailClosedHouseholdAuthorizationPort`) strictly fail-closed until
> [U1](../../../../docs/architecture/unresolved-decisions.md#u1),
> [U8](../../../../docs/architecture/unresolved-decisions.md#u8), and
> [U9](../../../../docs/architecture/unresolved-decisions.md#u9) are resolved.
> No live OpenFGA runtime, store deployment, credential, external `openfga` npm
> package, or decision caching exists here.

## Files

| File | Purpose |
|---|---|
| `household-model.fga` | Canonical versioned (`1.0.0`) OpenFGA `schema 1.1` household authorization model DSL. |
| `fga-model-validator.ts` | Self-contained, linear-time, prototype-safe OpenFGA `schema 1.1` DSL parser, structural validator, and household architectural invariant checker (verifying distinct `user`/`service`/`agent` types, explicit agent delegation, `not_expired` condition, zero coarse edge route types, zero wildcards, and zero privilege leaks to `autonomous_reader` or unprivileged `guest`). |
| `model.ts` | Version constants (`HOUSEHOLD_AUTHORIZATION_MODEL_VERSION = '1.0.0'`), canonical DSL export verified byte-for-byte against `household-model.fga`, injective OpenFGA reference encoders (`encodeFgaId`, `fgaPrincipalRef`, `fgaResourceRef`), and closed `HOUSEHOLD_ACTION_CATALOG`. |
| `household-authorization.port.ts` | Contract-aligned `HouseholdAuthorizationPort` strictly consuming `@secure-home/contracts`'s `AuthorizationDecisionRequest` and returning validated `AuthorizationDecision` (`permit` \| `deny` \| fail-closed `indeterminate`), strict payload/body/command/prototype rejection guard (`validateHouseholdAuthorizationRequest`), `FailClosedHouseholdAuthorizationPort`, and typed `AuthorizationAuditRecorder` adapters for both bootstrap `AuditPort` (`createAuditPortAuthorizationRecorder`) and `#163`'s typed `HouseholdAuditSink` / `HouseholdAuditTrace` (`createHouseholdAuditSinkAuthorizationRecorder`, `createTraceAuthorizationAuditRecorder`). |
| `reference-adapter.ts` | Deterministic, offline, zero-caching, `Map`/`Set`-backed OpenFGA tuple-graph evaluator directly interpreting the parsed `household-model.fga` AST with cycle detection, `not_expired(requested_at, expires_at)` condition evaluation, explicit 3-step agent delegation enforcement, autonomous-agent sensitive denial, and fault injection (`unavailable` \| `model_mismatch`). |
| `fixtures.ts` | Synthetic offline garage-door slice and high-risk/sensitive resource tuple fixtures and request helpers. |
| `authorization.port.ts` | Existing bootstrap `AuthorizationPort` and `FailClosedAuthorizationPort` (preserved intact for issue #26 and `HealthService`). |
| `authorization.module.ts` | Default fail-closed NestJS module plus opt-in `AuthorizationModule.forHouseholdPort(...)`. |

## Security Invariants

1. **Payload-free PDP boundary (ADR-0008 §2):** `validateHouseholdAuthorizationRequest`
   rejects any request body, household payload, device command, credential field,
   unknown property, or prototype key (`__proto__`, `constructor`, `prototype`)
   BEFORE any evaluator or tuple lookup runs.
2. **Distinct principals and explicit agent delegation (ADR-0004):** `user`,
   `service`, and `agent` are separate OpenFGA types encoded injectively
   (including `%2A` escaping of `*` so literal `*` never collides with
   wildcards). Delegated agent execution requires (a) valid `agent#can_act_for`
   delegation from a human `user`, (b) operation-scoped capability authorization
   (`capability_class#can_invoke_read`, `can_invoke_actuate_safe`, or
   `can_invoke_actuate_dangerous`), and (c) actor permission on the target
   resource. Autonomous agents are unconditionally denied `household-sensitive`,
   `high-risk`, and actuation operations.
3. **Strict guest expiry boundary & permit clamping:** `not_expired(requested_at,
   expires_at)` evaluates `requested_at < expires_at` using
   `max(clock(), req.requested_at)` with calendar-accurate RFC 3339 parsing,
   preventing backdated requests from reviving expired windows and clamping
   permit `expires_at` so a permit never outlives its granting condition window.
4. **Fail-closed `indeterminate` and zero caching (ADR-0008 §7, ADR-0009, U9):**
   `indeterminate` outcomes name `unavailable_dependency: "policy-decision-point"`,
   `isHouseholdAuthorizationPermit` returns `false`, and zero decisions are
   cached across calls.
5. **Mandatory audit propagation & `#163` outage buffering (ADR-0005, ADR-0009):**
   Every `permit`, `deny`, and `indeterminate` emits a correlated
   `AuthorizationAuditEntry` carrying `policyModelVersion` and `decisionId`
   before returning. `createHouseholdAuditSinkAuthorizationRecorder` and
   `createTraceAuthorizationAuditRecorder` emit schema-validated
   `@secure-home/events` `household.authz.decided` events to `HouseholdAuditSink`
   (including `BufferedHouseholdAuditSink`), preserve causal `causation_id`
   chaining and `agent_provenance`, surface `audit.buffered` warnings via
   `onRecorded`, and propagate sink errors including `AuditBufferOverflowError`
   fail-closed. Default NestJS DI (`FailClosedHouseholdAuthorizationPort`)
   automatically emits to both `AuditPort` and `HOUSEHOLD_AUDIT_TOKENS.sink`.

## Related

- [`services/control-plane/README.md`](../../README.md) — Control-plane service overview
- [`openspec/changes/household-authorization/`](../../../../openspec/changes/household-authorization/proposal.md) — Change proposal, specification, design, and assurance plan
- [`packages/contracts/src/household/authorization.ts`](../../../../packages/contracts/src/household/authorization.ts) — Canonical authorization contracts
