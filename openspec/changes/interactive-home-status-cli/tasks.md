# Implementation Tasks: interactive-home-status-cli

## Contract

Implementation is governed by:

- `proposal.md`
- `specs/interactive-home-status-cli/spec.md`
- `design.md`
- `assurance.md`

---

## Implementation Authorization

This section RECORDS external authorization. It can never create it.

### External authority

| Field | Value |
|---|---|
| Source type | `github_issue` + `user_task` |
| Source id / link | GitHub issue #38 (`pulse-ops-ai/secure-home-agent-platform#38`) — Assignment 9 Track 5 Interactive Local Text Experience for Home Status |
| Authorized scope | Implement pure client `InteractiveHomeStatusSession` and deterministic text REPL in `apps/web/` (`@secure-home/web`, Layer 99, runtime deps `@secure-home/agent-home-status` + `@secure-home/agent-sdk` only); implement offline local scenario server harness in `services/control-plane/src/garage-api/offline-scenario-server.ts` covering all 9 configurable synthetic scenarios over real `#35` loopback HTTP; add clean-worktree launcher `scripts/run-home-status-cli.mjs` and root `"demo:home-status"` script; add unit and real-process E2E tests, READMEs, and `openspec/changes/interactive-home-status-cli/` artifacts. |
| Constraints | Zero Next.js frontend scaffold; zero direct fixture answers, zero direct HA access, zero hardcoded responses, zero authorization bypasses; keep `apps/web/package.json` `typecheck` and `build` scripts byte-identical to Task 3.1 baseline; keep `C-EX-004` untouched (zero `@secure-home/contracts` in `apps/web`); zero raw HA entity ID, bearer token, or internal authz leakage; do not push commits. |
| Owner | `@mikegtech` / Assignment 9 Track 5 coordinator |
| Recorded at | `2026-12-28` on `feat/interactive-home-status-cli` (base `e05e885`) |

### Status

**`AUTHORIZED`**

---

## Tasks

- [x] **T1 — Implement pure client session, deterministic REPL, and unit/boundary tests in `apps/web/`**
  - **Paths:** `apps/web/package.json`, `apps/web/tsconfig.json`, `apps/web/tsconfig.build.json`, `apps/web/src/session.ts`, `apps/web/src/repl.ts`, `apps/web/src/index.ts`, `apps/web/src/web.test.ts`, `apps/web/README.md`
  - **Verification:** `pnpm --filter @secure-home/web... run build && pnpm --filter @secure-home/web run lint && pnpm --filter @secure-home/web run typecheck && pnpm --filter @secure-home/web run test`

- [x] **T2 — Implement offline loopback scenario server harness in `services/control-plane/`**
  - **Paths:** `services/control-plane/src/garage-api/offline-scenario-server.ts`, `services/control-plane/src/garage-api/index.ts`, `services/control-plane/src/index.ts`, `services/control-plane/src/garage-api/README.md`, `services/control-plane/README.md`
  - **Verification:** `pnpm --filter @secure-home/control-plane... run build && pnpm --filter @secure-home/control-plane run lint && pnpm --filter @secure-home/control-plane run typecheck`

- [x] **T3 — Implement clean-worktree launcher, root script, real-process E2E tests, docs, and OpenSpec artifacts**
  - **Paths:** `scripts/run-home-status-cli.mjs`, `package.json`, `pnpm-lock.yaml`, `README.md`, `services/control-plane/src/garage-api/interactive-cli.e2e.test.ts`, `openspec/changes/interactive-home-status-cli/**`
  - **Verification:** Clean `dist/`, offline lockfile update, `pnpm run demo:home-status -- --walkthrough`, full build/lint/typecheck/test across affected packages, Syncpack, Prettier, workspace/imports/lint-policy/toolchain-boundaries, `openspec validate interactive-home-status-cli --strict`, scaffold, secret scan, and Python TS7 + workspace + docs pytest suites all pass
