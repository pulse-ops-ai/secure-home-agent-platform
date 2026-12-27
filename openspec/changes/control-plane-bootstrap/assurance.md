# Assurance Plan: control-plane-bootstrap

## Purpose

Defines the invariants, state-space coverage, proof obligations, and verification strategy proving that `control-plane-bootstrap` (issue #26) satisfies its specification and repository security boundaries before completion.

---

## Risk Classification

**Risk:** `medium`

### Rationale

This change introduces the first locally executable HTTP service in the repository (`services/control-plane`) and the shared structured logging library (`packages/logging`), including fail-closed placeholders for trust boundaries B3 (identity), B5 (authorization), and B6/B7 (household state/audit). It does **not** introduce live credentials, external network integrations, persistence migrations, or device actuation.

## Critical Invariants

| ID | Invariant | Class |
|---|---|---|
| CP-INV-001 | Invalid configuration or unrecognized `CONTROL_PLANE_*` keys fail before any listening socket is bound, without echoing sensitive values. | security / behavior |
| CP-INV-002 | Sensitive metadata keys (`authorization`, `token`, `password`, `secret`, `apiKey`, `cookie`, `credential`, `privateKey`) are recursively redacted before structured log emission. | security |
| CP-INV-003 | `GET /ready` returns HTTP `200` only when lifecycle state is `ready`, and returns HTTP `503` during `starting`, `draining`, or `stopped`. | behavior |
| CP-INV-004 | `UnconfiguredIdentityBoundary` always fails closed (`unauthenticated`) even when internal/edge headers or loopback addresses are present. | trust |
| CP-INV-005 | `FailClosedAuthorizationPort` always denies, names `decidingControl: "authorization"` and `unavailableDependency: "authorization-pdp"`, records an audit entry, and never swallows audit failures. | trust |
| CP-INV-006 | `UnconfiguredHouseholdStateBoundary` always returns `unavailable` and never fabricates household state or contacts Home Assistant. | trust |
| CP-INV-007 | Graceful shutdown transitions `ready -> draining -> stopped`, closes the Fastify listener, flushes Winston, is idempotent on repeated calls, and exits cleanly (`0`) on `SIGTERM`/`SIGINT`. | behavior |
| CP-INV-008 | Production source imports no forbidden dependencies (no HA client, OpenFGA SDK, persistence driver/ORM, `runner-control`, `console.*`, or direct `fastify` manifest dep) and respects ADR-0012 inward-only layering. | architecture / compatibility |

## State-Space Model

| Dimension | Values |
|---|---|
| Configuration input | empty defaults / valid overrides / out-of-range numeric / invalid enum / unknown `CONTROL_PLANE_*` key / unrelated ambient env |
| Lifecycle state | `starting` / `ready` / `draining` / `stopped` |
| HTTP route & headers | `/health` / `/ready` / unknown route × with or without `x-correlation-id` |
| Request log metadata | benign fields / nested sensitive keys |
| Identity input | missing credentials / spoofed `x-platform-edge-*` headers / loopback remote address |
| Authorization + Audit interaction | healthy `AuditPort` / failing `AuditPort` |
| Shutdown trigger | `close()` single call / concurrent double `close()` / live process `SIGTERM` |

## Decision Tables

See `design.md` § Decision Tables for readiness lifecycle and authorization/audit interaction tables. No undecidable state maps to `200 ready` or `permit`.

## Cross-Requirement Interactions

- **Request context + HTTP error handling:** Unknown routes (`404`) must still carry the `correlationId` bound by the Fastify `onRequest` hook inside the RFC 9457 Problem Details body and response headers.
- **Shutdown + Readiness + Logging:** Entering `draining` must immediately cause `/ready` to return `503` while the structured shutdown log still flushes through Winston before the stream closes.
- **Authorization + Audit:** Denial auditing must execute before returning the decision so an `AuditPort` write failure cannot result in an unaudited sensitive decision.

## Proof Obligations

| Invariant / Requirement | Proof Class | Verification Target |
|---|---|---|
| CP-INV-001 (config validation) | deterministic example + hostile fixtures | `services/control-plane/src/config/config.test.ts` |
| CP-INV-002 (logging & redaction) | deterministic example + hostile fixtures | `packages/logging/src/logging.test.ts` |
| CP-INV-003 (health/readiness/Problem Details) | unit + live HTTP application test | `services/control-plane/src/health/health.test.ts`, `services/control-plane/src/app.test.ts` |
| CP-INV-004 (identity fail-closed) | adversarial header/network test | `services/control-plane/src/identity/identity.test.ts` |
| CP-INV-005 (authorization + audit) | unit + failing-audit denial test | `services/control-plane/src/authorization/authorization.test.ts`, `services/control-plane/src/audit/audit.test.ts` |
| CP-INV-006 (household-state honest refusal) | deterministic unit test | `services/control-plane/src/household-state/household-state.test.ts` |
| CP-INV-007 (graceful shutdown & signal) | live process `SIGTERM` + idempotency test | `services/control-plane/src/app.test.ts` |
| CP-INV-008 (layering & boundary guards) | architectural test + repository gates | `services/control-plane/src/architecture.test.ts`, `pnpm run check:workspace`, `pnpm run check:imports`, `pnpm run deps:check`, `pnpm lint`, `pnpm typecheck`, `pnpm build` |

## Property Tests

`not_applicable` — the control-plane bootstrap shell has finite configuration enums/bounds and deterministic state transitions fully covered by explicit boundary, adversarial, and live-process tests; no complex algebraic/serialization state space is introduced in this slice.

## Hostile Corpus

- Out-of-range ports (`-1`, `65536`, `3.14`, `"abc"`, `""`), invalid enums, empty host/service name.
- Secret injection via unknown `CONTROL_PLANE_HA_TOKEN` / `CONTROL_PLANE_SECRET` (rejected without echoing value).
- Deeply nested sensitive keys (`authorization`, `token`, `apiKey`, `password`) in structured log payloads.
- Spoofed `x-platform-edge-sub` and `127.0.0.1` inputs to `UnconfiguredIdentityBoundary`.
- Throwing `AuditPort` during `FailClosedAuthorizationPort.authorize`.
- Requests to `/ready` during `draining` state and requests to undefined routes.

## Mutation Targets

Removing the `unknown CONTROL_PLANE_*` check, removing recursive log redaction, changing `/ready` to return `200` while `draining`, removing the `AuditPort.record` call in `FailClosedAuthorizationPort`, or flipping identity/authorization placeholders to allow must each fail the corresponding unit or application test immediately.

## Traceability Plan

| Requirement | Landing | Task IDs | Proving Test |
|---|---|---|---|
| Structured Winston Logging & Context | PR-1 | T1, T2 | `packages/logging/src/logging.test.ts` |
| Validated Startup Configuration | PR-1 | T3 | `services/control-plane/src/config/config.test.ts` |
| Health, Readiness & Problem Details | PR-1 | T4, T6 | `services/control-plane/src/health/health.test.ts`, `services/control-plane/src/app.test.ts` |
| Graceful Startup, Shutdown & Signals | PR-1 | T6 | `services/control-plane/src/app.test.ts` |
| Identity & Household-State Placeholders | PR-1 | T5 | `services/control-plane/src/identity/identity.test.ts`, `services/control-plane/src/household-state/household-state.test.ts` |
| Separate Authorization & Audit Ports | PR-1 | T5 | `services/control-plane/src/authorization/authorization.test.ts`, `services/control-plane/src/audit/audit.test.ts` |
| Architecture & Startup Documentation | PR-1 | T7, T8 | `services/control-plane/src/architecture.test.ts`, live startup verification & repository gates |

## Landing Plan

- Single atomic PR (`PR-1`, branch `feat/control-plane-bootstrap`) implementing issue #26: `@secure-home/logging` + `@secure-home/control-plane` + catalog pin + tests + README startup procedure.
- Authority posture: **inert regarding household execution** (no live integrations, no credentials, no deployment, all trust placeholders fail closed).

## Review Plan

- Repository structural & dependency gates (`validate-scaffold.sh`, `scan-secrets.sh`, `deps:check`, `check:workspace`, `check:imports`, `check:retirement`, `check:toolchain-boundaries`, `format:check`).
- Full TypeScript build, lint, typecheck, and Vitest suites across workspace.
- Applicable Python governance/scaffold/import tests.
- Live local startup, HTTP verification, and `SIGTERM` graceful shutdown demonstration.

## Rollout and Rollback

`not_applicable` — this change introduces a locally runnable application shell with no live deployment, no external dependencies, and no mutation of existing runtime services or governance state. Rollback is reverting the branch commit.

## Knowledge Promotion Determination (ADR-0014)

`not_promoted` — this bootstrap shell implements accepted ADR-0012 structure with no new reusable domain knowledge bundle or architectural precedent requiring promotion under ADR-0014; the adjacent `scripts/check-source-imports.mjs` stdout-flush fix is tracked in its own prerequisite PR with dedicated regression tests.

## Assurance Completeness

- Unresolved state-model questions: none for #26 scope.
- Requirements lacking proof: none.
- Scenarios intentionally deferred: household contracts (#28), live identity (U2/U3), live authorization (U1/U8/U9), Home Assistant integration (U10), persistence (U11).
- Design assumptions requiring human confirmation: none; all choices stay strictly within accepted ADR-0012 and issue #26.
