# Change Proposal: household-domain-contracts

## Why

Roadmap #4's first vertical slice (*"is my garage closed?"*) and GitHub Issue #28
require a shared compile-time and runtime contract spine for household read-only
state, principal and delegation attribution, payload-free authorization decisions,
structured audit events, RFC 9457 errors with degraded-mode semantics, fail-closed
query projections, and governed operation contracts.

Today, `@secure-home/contracts` and `@secure-home/events` contain only the runner
domain slice (L2/#51), while `@secure-home/errors`, `@secure-home/query-model`,
and `@secure-home/api-contracts` are empty placeholder packages (`export {}`).
Without the household contract slice, downstream read-only control-plane work
(#29, #35) would have to invent parallel DTOs, error shapes, or validation layers
— violating ADR-0012 §7 ("One Zod definition per contract. Everything else is
generated.").

## Problem

- Household state observations have no canonical schema distinguishing a `known`
  physical position (with orthogonal `fresh` / `stale` freshness metadata) from
  `unknown`, `unavailable`, and `ambiguous` outcomes.
- Principal attribution has no household-level contract carrying `principal_type`
  (`user | service | agent`), explicit discriminated `acting` (`delegated` vs
  `autonomous`), and `request_id`/`correlation_id`/`causation_id?` context.
- There is no payload-free `AuthorizationDecisionRequest` or discriminated
  `AuthorizationDecision` (`permit | deny | indeterminate`) naming the deciding
  control, reason code, unavailable dependency, policy model version, and optional
  bound-action digest.
- `@secure-home/events` has no household audit/outcome event vocabulary separating
  ordinary `deny` from `binding_failure` and degraded-mode refusals.
- `@secure-home/errors`, `@secure-home/query-model`, and
  `@secure-home/api-contracts` are unimplemented placeholders, leaving no RFC 9457
  taxonomy, no fail-closed query AST validator, and no framework-neutral operation
  contract or OpenAPI 3.1 schema projection surface.

## Proposed Capability

Introduce the minimum complete **household read-only contract slice** across the
five shared contract-layer packages (`contracts`, `events`, `errors`,
`query-model`, `api-contracts`) and publish the generated draft-2020-12 JSON
Schemas under `schemas/` with append-only digest entries in
`schemas/identity-ledger.json`.

## Scope

### In scope

- Authored Zod schemas in `@secure-home/contracts` for household resource identity
  and sensitivity, principal/delegation/correlation attribution, garage-door state
  and canonical household state outcomes, payload-free authorization decision
  requests and decisions, core response envelopes, RFC 9457 `ProblemDetails`, and
  degraded-mode classification.
- Household audit & outcome event contracts in `@secure-home/events` with closed
  dotted event names, mandatory attribution, optional reused agent provenance
  (`RunId` + `ProfileIdentity`), and distinct `binding_failure` and
  `degraded_refused` outcomes.
- RFC 9457 `ProblemDetails` builders, stable `urn:secure-home:problem:...` error
  taxonomy, warning helpers, and degraded-mode posture resolution (`BOUNDED` ->
  `FAIL_CLOSED` until U1 is resolved) in `@secure-home/errors`.
- Framework- and storage-neutral `defineProjectionConfig` and fail-closed Query
  AST validation in `@secure-home/query-model` (zero SQL or ORM primitives).
- Framework-neutral `defineOperation`, operation catalog validation, the first
  read-only `GetGarageDoorState` operation contract (ready for #35, with MCP
  exposure explicitly disabled), and deterministic single-source OpenAPI 3.1
  schema projection in `@secure-home/api-contracts`.
- Generated JSON Schemas in `schemas/` with directory `README.md` files and
  append-only ledger entries in `schemas/identity-ledger.json` preserving all 11
  frozen runner identities byte-for-byte.
- Narrow update to the C-EX-004 consumer allowlist in
  `packages/contracts/src/conformance/inertness.test.ts` admitting
  `packages/errors`, `packages/query-model`, and `packages/api-contracts` as
  inward contract-layer consumers while keeping `services/control-plane` excluded.

### Out of scope

- Live integrations, Home Assistant clients, device actuation, or credentials.
- Persistence schemas, SQL builders, migrations, or ORM selection (blocked on U11).
- Bounded offline authorization mechanisms (blocked on U1; `BOUNDED` fails closed).
- Runtime NestJS controllers, pipes, decorators, HTTP listeners, or service wiring
  in `services/control-plane` (deferred to #29 and #35).
- Enabling MCP tool exposure on household operations (deferred to MCP governance
  and runtime authorization enforcement).
- Any change to existing runner domain schemas or `services/`.

## Affected Areas

- `packages/contracts` (Layer 1 — Zod-authored household schemas & conformance)
- `packages/events` (Layer 2 — household audit/outcome events & corpus equality)
- `packages/errors` (Layer 2 — RFC 9457 taxonomy, builders, degraded-mode helpers)
- `packages/query-model` (Layer 2 — projection configuration & Query AST validator)
- `packages/api-contracts` (Layer 3 — operation contracts, catalog, OpenAPI 3.1 projection)
- `schemas/` (generated JSON Schema directories, `README.md`s, and append-only ledger)
- `pnpm-lock.yaml` (workspace dependency links for existing catalog `zod` and inward `workspace:*` edges)

## Governance

Governing ADRs from [`docs/decisions/INDEX.md`](../../docs/decisions/INDEX.md):

- **ADR-0003** — framework- and provider-neutral contracts (no provider/framework names in structural positions).
- **ADR-0004** — agents as clients, distinct `principal_type`, explicit `sub` and `acting` (`delegated` vs `autonomous`), durable audit attribution.
- **ADR-0005** — strict separation of sandbox capability, authentication, platform authorization, and deterministic safety policy; every denial names the deciding control.
- **ADR-0008** — payload-free relationship authorization requests, fail-closed `indeterminate`, optional bound-action digest, and `binding_failure` audited distinctly from ordinary denial.
- **ADR-0009** — four degraded-mode response classes (`CONTINUE | BOUNDED | FAIL_CLOSED | EMERGENCY`), `BOUNDED` fails closed until U1 is resolved, unclassified capabilities fail closed, every degraded refusal names the unavailable dependency, no API invokes `EMERGENCY`.
- **ADR-0012** — Zod as single authored source (§7), generated JSON Schema in `schemas/` (§16), operation catalog (§10), projection config & Query AST (§12), persistence decoupled (§13), cross-cutting envelopes/RFC 9457 errors (§14), strict inward layering (§15), pnpm catalog & frozen lockfile (§19).

- **Depends on U1–U11:** none. All open items in `U1–U11` remain open and
  unresolved: `BOUNDED` resolves to `FAIL_CLOSED` (U1), no workload identity or
  envelope issuer is chosen (U2, U3), no Home Assistant credential strategy is
  chosen (U10), and no persistence toolkit or SQL/ORM layer is introduced (U11).

This change proposes **no ADR status change**. Amending or reversing an accepted
ADR requires a new superseding ADR through its own human review.

## Trust / Security / Data Considerations

- **Authentication and authorization:** Models principal attribution,
  payload-free authorization requests, and authorization decision outcomes;
  implements no live IdP or PDP client.
- **Public package and API contracts:** Introduces versioned Layer 1–3 package
  APIs and published JSON Schemas under `schemas/`.
- **Binding and audit integrity:** Separates `binding_failure` from `deny` across
  error taxonomy and audit events; excludes credential-value slots structurally.
- **Persistence / deployment / credentials:** Not applicable — zero persistence
  code, zero runtime deployment, zero secrets or credentials.

## Existing Evidence

- GitHub Issue #28 (`pulse-ops-ai/secure-home-agent-platform#28`).
- `docs/architecture/api-contract-model.md`,
  `docs/architecture/identity-and-authorization-flow.md`,
  `docs/architecture/degraded-mode.md`,
  `docs/architecture/unresolved-decisions.md`.
- Existing runner contract conformance suites in
  `packages/contracts/src/conformance/` and `packages/events/src/corpus-equality.test.ts`.
- Frozen TS7 compiler command & config baseline in
  `tests/evidence/ts7-compatibility-audit.json`.

## Dependencies

- **Already implemented:** `@secure-home/contracts` (runner slice + schema
  generator + conformance harness), `@secure-home/events` (runner events + corpus
  equality), workspace layering and TS7 toolchain gates.
- **Accepted, not yet implemented:** Downstream `services/control-plane` read-only
  runtime wiring (#29, #35) and OpenFGA household authorization runtime.
- **External dependencies:** Zero new external packages; reuses existing
  `zod: catalog:` (`4.4.3`).

## Success

Downstream household read-only implementation (#29, #35) can import a complete,
strict, framework-neutral, single-source Zod contract spine across `contracts`,
`events`, `errors`, `query-model`, and `api-contracts`, with deterministic
draft-2020-12 JSON Schemas published under `schemas/`, append-only ledger
integrity preserving all 11 existing runner identities, and all repository
structural, security, layering, and TS7 compiler-identity gates passing.

## Non-Goals

- Implementing any NestJS controller, HTTP server, Fastify adapter, or Ajv validator.
- Contacting Home Assistant or modelling device actuation execution.
- Adding new external npm or Python dependencies.
- Modifying existing runner schemas, `services/`, `tests/test_governance_state.py`,
  or `tests/evidence/ts7-compatibility-audit.json`.
- Resolving any open item in `U1–U11`.

## Open Questions

None for this read-only contract slice. All open architecture questions remain
tracked in `docs/architecture/unresolved-decisions.md` (`U1–U11`).
