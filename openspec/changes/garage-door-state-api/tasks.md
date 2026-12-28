# Implementation Tasks: garage-door-state-api

## Contract

Implementation is governed by:

- `proposal.md`
- `specs/garage-door-state-api/spec.md`
- `design.md`
- `assurance.md`

---

## Implementation Authorization

This section RECORDS external authorization. It can never create it.

### External authority

| Field | Value |
|---|---|
| Source type | `github_issue` + `user_task` |
| Source id / link | GitHub issue #35 (`pulse-ops-ai/secure-home-agent-platform#35`) — Track 6 governed read-only `GET /v1/garage/doors/{doorId}/state` product API |
| Authorized scope | Expose strictly `GET /v1/garage/doors/{doorId}/state` in `@secure-home/control-plane` aligned with `@secure-home/api-contracts` (`GetGarageDoorState`, `mcp.eligible: false`), composing `#29`/`#30`/`#31`/`#32`/`#33`/`#34` without duplicate abstractions, adding canonical-ID-only read support on `GarageDoorStateService`, executable offline HTTP demo (`demo:garage-http`), comprehensive real-HTTP end-to-end test suite, READMEs, and `openspec/changes/garage-door-state-api/` artifacts. |
| Constraints | No second convenience endpoint; no actuation endpoints; `mcp.eligible: false` preserved; keep `services/control-plane/package.json` `typecheck` and `build` scripts byte-identical; default bootstrap remains strictly fail-closed with zero sockets and zero secrets; do not push commits. |
| Owner | `@mikegtech` / Track 6 coordinator |
| Recorded at | `2026-12-28` on `feat/garage-door-state-api` (base `31c8d8a`) |

### Status

**`AUTHORIZED`**

---

## Tasks

- [x] **T1 — Wire `@secure-home/api-contracts`, canonical-ID-only `GarageDoorStateService` lookup/read, and canonical 503 degraded `ProblemDetailsFilter` support**
  - **Paths:** `services/control-plane/package.json`, `pnpm-lock.yaml`, `services/control-plane/src/household-state/garage-door-state.service.ts`, `services/control-plane/src/household-state/index.ts`, `services/control-plane/src/http/problem-details.filter.ts`
  - **Verification:** `pnpm --filter @secure-home/control-plane... run build && pnpm --filter @secure-home/control-plane run test`

- [x] **T2 — Implement governed `src/garage-api/` module, strict 5-step fail-closed service, `GET /v1/garage/doors/{doorId}/state` controller, and opt-in governed runtime factory**
  - **Paths:** `services/control-plane/src/garage-api/tokens.ts`, `services/control-plane/src/garage-api/garage-door-api.service.ts`, `services/control-plane/src/garage-api/garage-door.controller.ts`, `services/control-plane/src/garage-api/garage-api.module.ts`, `services/control-plane/src/garage-api/index.ts`, `services/control-plane/src/app.module.ts`, `services/control-plane/src/index.ts`
  - **Verification:** `pnpm --filter @secure-home/control-plane run lint && pnpm --filter @secure-home/control-plane run typecheck`

- [x] **T3 — Implement executable offline HTTP demonstration (`garage-http-demo.ts`) and comprehensive real-HTTP end-to-end test suite (`garage-api.test.ts`)**
  - **Paths:** `services/control-plane/src/garage-api/garage-http-demo.ts`, `services/control-plane/src/garage-api/garage-api.test.ts`
  - **Verification:** `pnpm --filter @secure-home/control-plane run test && pnpm --filter @secure-home/control-plane run demo:garage-http`

- [x] **T4 — Documentation, OpenSpec change artifacts, and full clean-`dist/` validation suite**
  - **Paths:** `services/control-plane/src/garage-api/README.md`, `services/control-plane/README.md`, `openspec/changes/garage-door-state-api/**`
  - **Verification:** clean `dist/`, `pnpm install --frozen-lockfile --prefer-offline`, build/lint/typecheck/test, `demo:garage-http` (text + `--json`), Syncpack, Prettier, workspace/imports, `openspec validate garage-door-state-api --strict`, scaffold, secret scan, and Python pytest suite all pass
