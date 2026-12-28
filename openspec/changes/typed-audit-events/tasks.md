# Implementation Tasks: typed-audit-events

## Contract

Implementation is governed by:

- `proposal.md`
- `specs/typed-audit-events/spec.md`
- `design.md`
- `assurance.md`

---

## Implementation Authorization

This section RECORDS external authorization. It can never create it.

### External authority

| Field | Value |
|---|---|
| Source type | `github_issue` + `user_task` |
| Source id / link | GitHub issue #34 (`pulse-ops-ai/secure-home-agent-platform#34`) — Track 5 typed household audit events, correlation, redaction, and outage-buffering sink boundary |
| Authorized scope | `services/control-plane/src/audit/` (`audit-redaction.ts`, `audit-events.ts`, `audit-sink.ts`, `audit.module.ts`, `index.ts`, `README.md`, `typed-audit.test.ts`), inward workspace dependency `@secure-home/events` in `services/control-plane/package.json` and `pnpm-lock.yaml`, C-EX-004 comment update in `packages/contracts/src/conformance/inertness.test.ts`, re-exports in `services/control-plane/src/index.ts`, service `README.md`, and `openspec/changes/typed-audit-events/`. |
| Constraints | Pure in-memory/test adapters only (no DB or external service; U11 remains open); zero new external npm dependencies; keep `typecheck` and `build` scripts byte-identical; preserve `AuditPort` / `InMemoryAuditPort` / `FailClosedAuthorizationPort` and all 125 pre-existing control-plane tests; do not touch `src/topology/`, `src/home-assistant/`, or `src/identity/`. |
| Owner | `@mikegtech` / Track 5 coordinator |
| Recorded at | `2026-12-28` on `feat/typed-audit-events` (base `e43de3e2`) |

### Status

**`AUTHORIZED`**

---

## Tasks

- [x] **T1 — Wire `@secure-home/events` inward dependency and update C-EX-004 comment**
  - **Paths:** `services/control-plane/package.json`, `pnpm-lock.yaml`, `packages/contracts/src/conformance/inertness.test.ts`
  - **Verification:** `pnpm install --frozen-lockfile --prefer-offline`, `pnpm run deps:check`, `pnpm run check:workspace`, `pnpm run check:imports`

- [x] **T2 — Implement redaction-by-construction and prototype hygiene**
  - **Paths:** `services/control-plane/src/audit/audit-redaction.ts`
  - **Verification:** `pnpm --filter @secure-home/control-plane run test`

- [x] **T3 — Implement typed `@secure-home/events` audit builders and correlated traces**
  - **Paths:** `services/control-plane/src/audit/audit-events.ts`
  - **Verification:** `pnpm --filter @secure-home/control-plane run test`

- [x] **T4 — Implement audit sink boundary, bounded FIFO outage buffer, and NestJS wiring**
  - **Paths:** `services/control-plane/src/audit/audit-sink.ts`, `services/control-plane/src/audit/audit.module.ts`, `services/control-plane/src/audit/index.ts`, `services/control-plane/src/index.ts`
  - **Verification:** `pnpm --filter @secure-home/control-plane run test`

- [x] **T5 — Write comprehensive unit, integration, outage-recovery, and adversarial redaction tests**
  - **Paths:** `services/control-plane/src/audit/typed-audit.test.ts`
  - **Verification:** `pnpm --filter @secure-home/control-plane run test`, `bash scripts/scan-secrets.sh`

- [x] **T6 — Author module/service READMEs, OpenSpec artifacts, and run full clean-`dist/` validation**
  - **Paths:** `services/control-plane/src/audit/README.md`, `services/control-plane/README.md`, `openspec/changes/typed-audit-events/**`
  - **Verification:** `OPENSPEC_TELEMETRY=0 pnpm exec openspec validate typed-audit-events --strict`, full validation command list
