# Change Proposal: household-authorization

## Why

GitHub Issue #33 and accepted ADR-0004, ADR-0005, ADR-0008, and ADR-0009 require
a canonical, versioned offline household OpenFGA authorization model and a
contract-aligned `HouseholdAuthorizationPort` inside `@secure-home/control-plane`
before any vertical-slice read-only household handler (#35) can enforce
relationship authorization without adopting the coarse shared-edge `api_surface`
model or collapsing agent principals into users.

Today, `@secure-home/contracts` defines strict `AuthorizationDecisionRequest`
and discriminated `AuthorizationDecision` schemas (Issue #28), while
`services/control-plane/src/authorization/` only exposes the bootstrap
`FailClosedAuthorizationPort` shell (Issue #26) with no `.fga` household model,
no offline DSL validator, no contract-aligned port, and no deterministic offline
policy-scenario reference evaluator.

## Problem

- **What happens today:** `services/control-plane` lacks a versioned household
  OpenFGA `schema 1.1` relationship model, has no offline DSL syntax/invariant
  verifier, and has no `@secure-home/contracts`-aligned `HouseholdAuthorizationPort`
  or deterministic reference tuple evaluator for policy-scenario verification.
- **What should be possible instead:** Operators and downstream handlers have a
  versioned (`1.0.0`) OpenFGA `schema 1.1` household model (`household-model.fga`)
  with distinct `user`/`service`/`agent` principal types, explicit agent
  delegation, `home` -> `area` -> `device` -> `entity` inheritance, conditional
  `not_expired` guest/delegation windows, and strict sensitivity separation; a
  strict payload-free `HouseholdAuthorizationPort` with a typed audit seam; and
  a deterministic offline reference adapter executing directly against the
  parsed `.fga` AST while default control-plane bootstrap remains strictly
  fail-closed.
- **Who is affected:** Downstream control-plane read-only handlers (#35), audit
  pipeline integration (#163), and policy-scenario security tests.
- **Consequence of leaving unchanged:** Household enforcement would risk reusing
  coarse shared-edge route authorization, omitting explicit agent delegation
  verification, or failing to enforce payload-free and fail-closed `indeterminate`
  boundaries.

## Proposed Capability

Extend `services/control-plane/src/authorization/` with:

1. **Canonical versioned OpenFGA `schema 1.1` model (`household-model.fga`, `model.ts`):**
   Model version `1.0.0` covering distinct `user`, `service`, and `agent`
   principals, explicit `agent#delegated_to` / `agent#can_act_for` delegation,
   operation-scoped `capability_class#can_invoke_read` /
   `can_invoke_actuate_safe` / `can_invoke_actuate_dangerous` (unioned as
   `can_invoke_capability`), `home` -> `area` -> `device` -> `entity` hierarchy
   inheritance, `not_expired(requested_at, expires_at)` condition, and explicit
   `can_read_nonsensitive`, `can_read_sensitive`, `can_read_high_risk`,
   `can_actuate_safe`, and `can_actuate_dangerous` relations.
2. **Self-contained offline OpenFGA `schema 1.1` DSL parser & validator (`fga-model-validator.ts`):**
   Zero-dependency linear-time parser, structural OpenFGA validator, and static
   AST invariant verifier enforcing distinct principals, zero coarse edge route
   types, zero public wildcards, and zero privilege leaks to autonomous agents
   or unprivileged guests.
3. **Contract-aligned `HouseholdAuthorizationPort` & direct `#163` typed audit integration (`household-authorization.port.ts`):**
   Strictly validates `@secure-home/contracts` `AuthorizationDecisionRequest`
   (structurally rejecting request bodies, household payloads, device commands,
   credential fields, unknown keys, and prototype keys BEFORE evaluation),
   returns strictly validated `AuthorizationDecision` (`permit` | `deny` |
   fail-closed `indeterminate`), keeps `FailClosedHouseholdAuthorizationPort` as
   the default NestJS binding (wired to both `AuditPort` and
   `HOUSEHOLD_AUDIT_TOKENS.sink`), and emits contract-validated
   `@secure-home/events` `household.authz.decided` events through
   `createHouseholdAuditSinkAuthorizationRecorder` /
   `createTraceAuthorizationAuditRecorder` (propagating sink and
   `AuditBufferOverflowError` failures fail-closed).
4. **Deterministic offline reference adapter & fixtures (`reference-adapter.ts`, `fixtures.ts`):**
   Prototype-safe `Map`/`Set`-backed, cycle-safe, zero-caching OpenFGA tuple
   evaluator directly interpreting the parsed `.fga` AST with deterministic
   fault injection (`unavailable`, `model_mismatch`) and synthetic garage-door
   and high-risk/sensitive policy fixtures.

## Scope

### In scope

- `services/control-plane/src/authorization/household-model.fga`
- `services/control-plane/src/authorization/fga-model-validator.ts`
- `services/control-plane/src/authorization/model.ts`
- `services/control-plane/src/authorization/household-authorization.port.ts`
- `services/control-plane/src/authorization/reference-adapter.ts`
- `services/control-plane/src/authorization/fixtures.ts`
- `services/control-plane/src/authorization/household-authorization.test.ts`
- `services/control-plane/src/authorization/authorization.module.ts`, `index.ts`, `README.md`
- `services/control-plane/src/tokens.ts`, `services/control-plane/src/index.ts`, `services/control-plane/README.md`
- `openspec/changes/household-authorization/**`

### Out of scope

- Live OpenFGA store deployment, network clients, or adding any `openfga` npm
  dependency (explicitly forbidden by `services/control-plane/src/architecture.test.ts`
  and blocked on `U8`).
- Authorization decision caching or local bounded-authority replicas (blocked on
  `U1` and `U9` / issue #14).
- Adding external npm dependencies or modifying `services/control-plane/package.json`
  `build`/`typecheck` scripts.
- Modifying `services/control-plane/src/home-assistant/`, `services/control-plane/src/topology/`,
  or default fail-closed bootstrap behavior (`FailClosedAuthorizationPort`,
  `app.test.ts`, `authorization.test.ts`).

## Affected Areas

- `services/control-plane/src/authorization/**`
- `services/control-plane/src/tokens.ts`
- `services/control-plane/src/index.ts`
- `services/control-plane/README.md`
- `openspec/changes/household-authorization/**`

## Governance

Governing accepted ADRs from `docs/decisions/INDEX.md`:

- **ADR-0001** — security-first architecture and fail-closed defaults.
- **ADR-0004** — treat agents as clients with distinct `agent` principal identity
  and explicit `sub` + `actor` delegation evaluation.
- **ADR-0005** — separate capability, relationship authorization, and
  deterministic safety policy; every decision audited with named deciding control.
- **ADR-0008** — OpenFGA for relationship authorization, payload-free PDP
  boundary (§2), household model distinct from coarse shared edge (§5), and
  fail-closed `unknown`/`indeterminate` posture (§7).
- **ADR-0009** — degraded-mode posture naming unavailable dependencies and
  failing closed on sensitive operations without unapproved caching.
- **ADR-0012** — TypeScript/NestJS modular service structure, Zod contracts, and
  inward-only workspace layering.
- **ADR-0022** — repository-owned Oxlint compliance.

Unresolved decisions dependency declaration:

- This change resolves **none** of the open items in
  `docs/architecture/unresolved-decisions.md` (current set `U1-U11`; `U6` and
  `U7` are resolved, the rest remain open). In particular, `U1` (bounded local
  authority), `U8` (shared vs dedicated OpenFGA store/runtime), and `U9`
  (authorization decision caching) remain explicitly open, default bootstrap
  stays fail-closed, and zero caching or live OpenFGA runtime is introduced.
- This change proposes **no ADR status change** and edits no accepted ADR.
