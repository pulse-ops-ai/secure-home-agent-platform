# Implementation Tasks: control-plane-bootstrap

## Contract

Implementation is governed by:

- `proposal.md`
- `specs/control-plane-bootstrap/spec.md`
- `design.md`
- `assurance.md`

---

## Implementation Authorization

### External authority

| Field | Value |
|---|---|
| Source type | `github_issue` + `user_task` |
| Source id / link | GitHub issue #26 (`https://github.com/pulse-ops-ai/secure-home-agent-platform/issues/26`) and Assignment 3 controller instruction |
| Authorized scope | Full application bootstrap scope of issue #26 (NestJS/Fastify shell, health/readiness, Zod config, Winston structured logging via catalog, graceful shutdown/signals, identity & household-state placeholders, authorization & audit ports, tests, local startup docs) |
| Constraints | No live HA/OpenFGA/DB/credentials/deployment; no U1–U11 resolution; no `runner-control` absorption; no modification to `main`, PR #131, or PR #101; no publication/merge without separate authorization |
| Owner | @mikegtech (repository owner) |
| Recorded at | 2026-12-26 / base `4e050d314fce1b1aeef79acbd65869525f1bcf80` |

### Status

**`AUTHORIZED`**

---

## Landing Plan

| Landing | Ships | Authority posture | Completion condition |
|---|---|---|---|
| PR-1 | `@secure-home/logging` Winston implementation + `@secure-home/control-plane` NestJS/Fastify application shell, tests, OpenSpec change, and local startup guide | local shell only — all external trust boundaries fail closed | All tests, live startup/shutdown check, OpenSpec strict validation, and applicable repository gates pass |

---

## Tasks

- [x] **T1 — Catalog and workspace manifest wiring**
  - **Traces to:** Design D1, D3; CP-INV-008
  - **Paths:** `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `packages/logging/package.json`, `packages/logging/tsconfig*.json`, `services/control-plane/package.json`, `services/control-plane/tsconfig*.json`
  - **Verification:** `pnpm install --frozen-lockfile`, `pnpm run deps:check`, `pnpm run check:workspace`

- [x] **T2 — Structured Winston logging and `AsyncLocalStorage` context (`@secure-home/logging`)**
  - **Traces to:** Requirement "Structured Winston Logging and Request Context"; CP-INV-002
  - **Paths:** `packages/logging/src/**`, `packages/logging/README.md`
  - **Verification:** `pnpm --filter @secure-home/logging run lint && typecheck && test && build`

- [x] **T3 — Validated Zod configuration module**
  - **Traces to:** Requirement "Validated Control-Plane Startup Configuration"; Design D4; CP-INV-001
  - **Paths:** `services/control-plane/src/config/**`, `services/control-plane/src/tokens.ts`
  - **Verification:** `services/control-plane/src/config/config.test.ts`

- [x] **T4 — Logging adapter, request-context hook, RFC 9457 Problem Details filter, and health/readiness module**
  - **Traces to:** Requirement "Health and Readiness HTTP Endpoints"; CP-INV-003
  - **Paths:** `services/control-plane/src/logging/**`, `services/control-plane/src/http/**`, `services/control-plane/src/health/**`
  - **Verification:** `services/control-plane/src/health/health.test.ts`

- [x] **T5 — Separate identity placeholder, household-state placeholder, authorization port, and audit port modules**
  - **Traces to:** Requirements "Fail-Closed Identity and Household-State Boundary Placeholders" and "Separate Authorization and Audit Ports"; CP-INV-004, CP-INV-005, CP-INV-006
  - **Paths:** `services/control-plane/src/audit/**`, `services/control-plane/src/authorization/**`, `services/control-plane/src/identity/**`, `services/control-plane/src/household-state/**`
  - **Verification:** Unit tests per module covering fail-closed behavior and denial auditing

- [x] **T6 — NestJS/Fastify `ControlPlaneModule`, graceful bootstrap/shutdown/signal handling, and executable entrypoint**
  - **Traces to:** Requirement "Graceful Startup, Shutdown, and Signal Handling"; Design D2, D5; CP-INV-007
  - **Paths:** `services/control-plane/src/app.module.ts`, `services/control-plane/src/bootstrap.ts`, `services/control-plane/src/main.ts`, `services/control-plane/src/index.ts`
  - **Verification:** `services/control-plane/src/app.test.ts` (live HTTP + `draining` 503 + Problem Details + live process `SIGTERM`)

- [x] **T7 — Architectural boundary conformance tests and local startup documentation**
  - **Traces to:** CP-INV-008; Issue #26 acceptance criteria
  - **Paths:** `services/control-plane/src/architecture.test.ts`, `services/control-plane/README.md`
  - **Verification:** `services/control-plane/src/architecture.test.ts` + live CLI startup & curl verification

- [x] **T8 — Full workspace & repository verification**
  - **Traces to:** Assurance Review Plan
  - **Paths:** worktree-wide validation
  - **Verification:** `openspec validate control-plane-bootstrap --strict`, `validate-scaffold.sh`, `scan-secrets.sh`, `deps:check`, `format:check`, `check:workspace`, `check:imports`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`, applicable Python tests, live server verification
