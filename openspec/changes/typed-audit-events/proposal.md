# Change Proposal: typed-audit-events

## Why

Roadmap #4's first read-only vertical slice (*"is my garage closed?"*) and
GitHub Issue #34 require typed, contract-validated household audit events,
end-to-end correlation and causation tracing, strict redaction-by-construction,
and a local VPS-outage buffering sink boundary inside
`@secure-home/control-plane`.

Today, `@secure-home/events` defines the canonical `HouseholdAuditEvent`
contract family (Issue #28), while `services/control-plane/src/audit/` only
contains the bootstrap `InMemoryAuditPort` with untyped string fields and
ring-buffer eviction. Without typed builders, redaction-by-construction, and a
fail-closed local outage-buffering sink boundary, downstream authentication,
authorization, and read-only household state handlers cannot emit joinable,
secret-free, ADR-0009-compliant audit traces.

## Problem

- **What happens today:** `services/control-plane/src/audit/` has no
  `@secure-home/events` event builders, no single-request `correlation_id` /
  `causation_id` trace chaining, no explicit redaction-by-construction boundary
  for tokens/JWTs/cookies/URLs/prompts/raw state, and no bounded FIFO outage
  buffer signaling `audit.buffered` or failing closed on overflow.
- **What should be possible instead:** Control-plane boundaries can emit and
  validate every `HouseholdAuditEvent` variant (`authn.succeeded`,
  `authn.failed`, `authz.decided`, `authz.binding_failure`, `state.read`,
  `degraded.refused`), link them into one causally ordered correlation trace,
  preserve agent delegation/run/profile attribution faithfully, guarantee raw
  secrets and bulk household state never survive into emitted or buffered audit
  records, buffer locally during VPS/sink outages with explicit `audit.buffered`
  warnings, replay FIFO on recovery without duplicates, and fail closed with
  `AuditBufferOverflowError` when full.
- **Who is affected:** Control-plane identity, authorization, household-state,
  and read-only endpoint handlers (#35), plus security review and incident
  investigation workflows.
- **Consequence of leaving unchanged:** Unvalidated audit payloads, broken
  request-to-decision-to-read traces, accidental credential/prompt leakage into
  audit trails, or silent audit event drops during VPS outages.

## Proposed Capability

An extension of `services/control-plane/src/audit/` (preserving 100% backward
compatibility with `AuditPort` / `InMemoryAuditPort` / `AuditModule`) providing:

1. **Redaction by construction (`audit-redaction.ts`):** Allowlisted field
   picking, prototype-pollution rejection (`__proto__`, `constructor`,
   `prototype`), and linear-time secret/credential/JWT/cookie/URL/prompt
   detection and scrubbing layered over `@secure-home/logging`.
2. **Typed audit event builders & correlation traces (`audit-events.ts`):**
   Builders for all 6 `@secure-home/events` `HouseholdAuditEvent` variants,
   `AuthorizationDecision` contract projection, injectable UTC clock and
   monotonic unique event ID generation, and stateful `HouseholdAuditTrace`
   chaining `correlation_id`, `request_id`, and `causation_id`.
3. **Audit sink boundary & local VPS-outage buffering (`audit-sink.ts`):**
   `HouseholdAuditSink` and `LocalAuditBuffer` ports, pure in-memory adapters
   (`InMemoryHouseholdAuditSink`, `InMemoryAuditBuffer`), deterministic causal
   trace ordering (`orderAuditTrace`), and `BufferedHouseholdAuditSink` with
   non-silent `audit.buffered` warnings, FIFO recovery without duplication, and
   fail-closed `AuditBufferOverflowError`.

## Scope

### In scope

- Adding `"@secure-home/events": "workspace:*"` (layer 2, inward-only) to
  `services/control-plane/package.json` with topological `deps` build order and
  updated `pnpm-lock.yaml` (zero new external npm dependencies).
- Updating the C-EX-004 allowlist comment in
  `packages/contracts/src/conformance/inertness.test.ts` to also cite Issue #34.
- Implementing `audit-redaction.ts`, `audit-events.ts`, `audit-sink.ts`,
  `typed-audit.test.ts`, `README.md`, and wiring `HOUSEHOLD_AUDIT_TOKENS` in
  `audit.module.ts` while preserving `CONTROL_PLANE_TOKENS.auditPort` untouched.
- Side-effect-free re-exports from `services/control-plane/src/audit/index.ts`
  and `services/control-plane/src/index.ts`.
- Documentation updates in `services/control-plane/README.md` and
  `openspec/changes/typed-audit-events/`.

### Out of scope

- Production database, SQLite/Postgres schema, migrations, or durable disk
  persistence (blocked on `U11`).
- New external npm dependencies, new workspace packages, or changes to
  `tsconfig*.json` / `typecheck` / `build` scripts.
- Modifying `services/control-plane/src/topology/`, `src/home-assistant/`,
  `src/identity/`, or `src/authorization/`.

## Affected Areas

- `services/control-plane/package.json` and `pnpm-lock.yaml`
- `services/control-plane/src/audit/**`
- `services/control-plane/src/index.ts`
- `services/control-plane/README.md`
- `packages/contracts/src/conformance/inertness.test.ts`
- `openspec/changes/typed-audit-events/**`

## Governance

Governing accepted ADRs from `docs/decisions/INDEX.md`:

- **ADR-0001** — security-first architecture and fail-closed boundaries.
- **ADR-0004** — first-class agent principals with explicit delegated vs
  autonomous attribution and durable audit attribution.
- **ADR-0005** — every denial names its deciding control and reason code.
- **ADR-0008** — `binding_failure` strictly separated from ordinary `denied`,
  provider-neutral resource identity, and policy model version attribution.
- **ADR-0009** — non-silent degradation (`audit.buffered` warning) and explicit
  naming of every `unavailable_dependency`.
- **ADR-0012** — Zod schema validation (§7), separate audit contract from
  logging (§14), inward-only package layering (§15), workspace catalog/lockfile
  rules (§19).
- **ADR-0022** — repository-owned Oxlint policy compliance.

Unresolved decisions dependency declaration:

- This change depends on **none** of the open items in
  `docs/architecture/unresolved-decisions.md` (tracked set `U1–U11`; `U6` and
  `U7` are resolved, the rest remain open). Only pure in-memory/test sink and
  buffer adapters are implemented here, keeping durable persistence (`U11`) open.
- This change proposes **no ADR status change** and edits no accepted ADR.
