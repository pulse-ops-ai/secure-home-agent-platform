# Implementation Tasks: household-topology

## Contract

Implementation is governed by:

- `proposal.md`
- `specs/household-topology/spec.md`
- `design.md`
- `assurance.md`

---

## Implementation Authorization

This section RECORDS external authorization. It can never create it.

### External authority

| Field | Value |
|---|---|
| Source type | `github_issue` + `user_task` |
| Source id / link | GitHub issue #30 (`pulse-ops-ai/secure-home-agent-platform#30`) — Track 2 household topology assignment |
| Authorized scope | Self-contained `services/control-plane/src/topology/` module (`schema.ts`, `resolver.ts`, `drift.ts`, `fixtures.ts`, `index.ts`, `README.md`, Vitest suites), inward workspace dependencies (`@secure-home/contracts`, `@secure-home/errors`) in `services/control-plane/package.json`, narrow C-EX-004 allowlist admission in `packages/contracts/src/conformance/inertness.test.ts`, and `openspec/changes/household-topology/` documentation. |
| Constraints | Zero new external npm dependencies; no new workspace package or `tsconfig*.json`; keep `tsc` scripts byte-identical; keep `services/control-plane` default startup and existing 37 tests untouched; zero live HA network calls, credentials, persistence, or U1–U11 resolution; do not touch `src/home-assistant/`. |
| Owner | `@mikegtech` / Track 2 coordinator |
| Recorded at | `2026-12-27` on `feat/household-topology` (base `7ebd810f`) |

### Status

**`AUTHORIZED`**

---

## Tasks

- [x] **T1 — Workspace dependency wiring and narrow C-EX-004 admission**
  - **Paths:** `services/control-plane/package.json`, `pnpm-lock.yaml`, `packages/contracts/src/conformance/inertness.test.ts`
  - **Verification:** `pnpm install --frozen-lockfile --prefer-offline`, `pnpm run deps:check`, `pnpm run check:workspace`, `pnpm run check:imports`

- [x] **T2 — Canonical topology schema, hygiene, sensitivity floors, and `HouseholdResourceRef` projection**
  - **Paths:** `services/control-plane/src/topology/schema.ts`, `services/control-plane/src/topology/topology.test.ts`
  - **Verification:** `pnpm --filter @secure-home/control-plane run test`

- [x] **T3 — Prototype-safe deterministic resolver and explicit ambiguity reporting**
  - **Paths:** `services/control-plane/src/topology/resolver.ts`, `services/control-plane/src/topology/resolver.test.ts`
  - **Verification:** `pnpm --filter @secure-home/control-plane run test`

- [x] **T4 — Offline substrate registry drift detector and synthetic fixtures**
  - **Paths:** `services/control-plane/src/topology/drift.ts`, `services/control-plane/src/topology/fixtures.ts`, `services/control-plane/src/topology/drift.test.ts`
  - **Verification:** `pnpm --filter @secure-home/control-plane run test`

- [x] **T5 — Bounded exports, module README, service README update, and OpenSpec artifacts**
  - **Paths:** `services/control-plane/src/topology/index.ts`, `services/control-plane/src/topology/README.md`, `services/control-plane/src/index.ts`, `services/control-plane/README.md`, `openspec/changes/household-topology/**`
  - **Verification:** `OPENSPEC_TELEMETRY=0 pnpm exec openspec validate household-topology --strict`, `bash scripts/validate-scaffold.sh`, `bash scripts/scan-secrets.sh`

- [x] **T6 — Full local validation suite (clean `dist/`, TS7, lint, typecheck, test, scaffold, secrets, Python gates)**
  - **Paths:** worktree-wide validation on `feat/household-topology`
  - **Verification:** all validation commands pass with zero errors
