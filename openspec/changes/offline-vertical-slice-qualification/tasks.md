# Implementation Tasks: offline-vertical-slice-qualification

## Contract

Implementation is governed by:

- `proposal.md`
- `specs/offline-vertical-slice-qualification/spec.md`
- `design.md`
- `assurance.md`

---

## Implementation Authorization

This section RECORDS external authorization. It can never create it.

### External authority

| Field | Value |
|---|---|
| Source type | `github_issue` + `user_task` |
| Source id / link | GitHub issue #39 (`pulse-ops-ai/secure-home-agent-platform#39`) — Assignment 9 Track 6 Offline Portion of Complete Vertical-Slice Qualification |
| Authorized scope | Build dedicated offline vertical-slice qualification suite (`services/control-plane/src/garage-api/offline-vertical-slice.qualification.test.ts`) proving all Issue #39 offline scenarios over real loopback HTTP through `@secure-home/web` -> `HomeStatusAgent` -> `@secure-home/agent-sdk` -> `#35` control plane (`#32`/`#33`/`#30`/`#29`/`#31`/`#34`); add root `"test:qualification:offline"` script to `package.json`; document Tier 1 offline qualification vs. simulated dependencies and Tier 2 live MVP gates in `services/control-plane/src/garage-api/README.md` and `openspec/changes/offline-vertical-slice-qualification/`. |
| Constraints | Strictly offline Tier 1 qualification portion only — do NOT close Issue #39 or claim live Tier 2 MVP acceptance; zero mocked HTTP or fixture shortcuts; zero new npm dependencies; do NOT modify `pnpm-lock.yaml`, `C-EX-004`, any package `typecheck`/`build` scripts, `docs/decisions/`, `profiles/README.md`, or `agents/README.md`; zero static secret-shaped literals; do not push commits. |
| Owner | `@mikegtech` / Assignment 9 Track 6 coordinator |
| Recorded at | `2026-12-28` on `feat/offline-vertical-slice-qualification` (base `34c948d`) |

### Status

**`AUTHORIZED`**

---

## Tasks

- [x] **T1 — Implement dedicated offline vertical-slice qualification suite**
  - **Paths:** `services/control-plane/src/garage-api/offline-vertical-slice.qualification.test.ts`
  - **Verification:** Clean `dist/` rebuild + `pnpm run test:qualification:offline` + `@secure-home/control-plane` `lint`, `typecheck`, `build`, `vitest run src/garage-api/`

- [x] **T2 — Add root offline qualification script**
  - **Paths:** `package.json`
  - **Verification:** `pnpm run test:qualification:offline`, `pnpm run deps:check`, `pnpm run check:workspace`, `pnpm run check:toolchain-boundaries`

- [x] **T3 — Document Tier 1 offline vs. Tier 2 live qualification boundaries & OpenSpec artifacts**
  - **Paths:** `services/control-plane/src/garage-api/README.md`, `openspec/changes/offline-vertical-slice-qualification/{proposal.md,specs/offline-vertical-slice-qualification/spec.md,design.md,assurance.md,tasks.md}`
  - **Verification:** `OPENSPEC_TELEMETRY=0 pnpm exec openspec validate offline-vertical-slice-qualification --strict`, `pnpm run format:check`, `pnpm run check:imports`, `pnpm run check:lint-policy`, `bash scripts/validate-scaffold.sh`, `bash scripts/scan-secrets.sh`, and targeted Python pytest suites all pass
