# Implementation Tasks: governed-agent-sdk

## Contract

Implementation is governed by:

- `proposal.md`
- `specs/governed-agent-sdk/spec.md`
- `design.md`
- `assurance.md`

---

## Implementation Authorization

This section RECORDS external authorization. It can never create it.

### External authority

| Field | Value |
|---|---|
| Source type | `github_issue` + `user_task` |
| Source id / link | GitHub issue #36 (`pulse-ops-ai/secure-home-agent-platform#36`) — Assignment 9 Track 3 `@secure-home/agent-sdk` (Governed Agent SDK) |
| Authorized scope | Create `packages/agent-sdk/` (`@secure-home/agent-sdk`, Layer 4) exposing strictly the governed read-only `garage.getDoorState` capability derived from `@secure-home/api-contracts` (`GetGarageDoorState`, `mcp.eligible: false`), with strict local input validation, spoofing-safe wire headers, non-collapsed discriminated outcome union, `FetchAgentSdkTransport`, deterministic `SyntheticAgentSdkTransport`, unit & architecture boundary tests, live `#35` real-HTTP contract tests in `services/control-plane`, README, and `openspec/changes/governed-agent-sdk/` artifacts. |
| Constraints | Zero generic HTTP methods (`request`/`get`/`post`/`fetch`); zero actuation or non-garage-read capabilities; runtime deps restricted strictly to `@secure-home/contracts`, `@secure-home/errors`, and `@secure-home/api-contracts`; 100% Track 2 TS7 workspace admission compliance; keep `services/control-plane/package.json` `typecheck` and `build` scripts byte-identical and add `@secure-home/agent-sdk` strictly to `devDependencies`; do not push commits. |
| Owner | `@mikegtech` / Assignment 9 Track 3 coordinator |
| Recorded at | `2026-12-28` on `feat/governed-agent-sdk` (base `faa03a4`) |

### Status

**`AUTHORIZED`**

---

## Tasks

- [x] **T1 — Register Layer 4 package `@secure-home/agent-sdk`, narrow `C-EX-004` inertness admission, and wire TS7-conforming manifests**
  - **Paths:** `scripts/workspace-model.mjs`, `packages/contracts/src/conformance/inertness.test.ts`, `packages/agent-sdk/package.json`, `packages/agent-sdk/tsconfig.json`, `packages/agent-sdk/tsconfig.build.json`, `packages/agent-sdk/vitest.config.ts`, `services/control-plane/package.json`, `pnpm-lock.yaml`
  - **Verification:** `pnpm run check:workspace && pnpm run check:imports && pnpm run deps:check`

- [x] **T2 — Implement capability declarations, fail-closed validation/redaction, `FetchAgentSdkTransport`, `SyntheticAgentSdkTransport`, and `createHouseholdAgentSdk`**
  - **Paths:** `packages/agent-sdk/src/types.ts`, `packages/agent-sdk/src/capabilities.ts`, `packages/agent-sdk/src/validation.ts`, `packages/agent-sdk/src/transport.ts`, `packages/agent-sdk/src/client.ts`, `packages/agent-sdk/src/index.ts`
  - **Verification:** `pnpm --filter @secure-home/agent-sdk... run build && pnpm --filter @secure-home/agent-sdk run lint && pnpm --filter @secure-home/agent-sdk run typecheck`

- [x] **T3 — Implement package unit/security/architecture tests and live `#35` real-HTTP contract tests**
  - **Paths:** `packages/agent-sdk/src/agent-sdk.test.ts`, `services/control-plane/src/garage-api/agent-sdk.contract.test.ts`
  - **Verification:** `pnpm --filter @secure-home/agent-sdk run test && pnpm --filter @secure-home/control-plane run test`

- [x] **T4 — Author package README, OpenSpec change artifacts, and run full clean-`dist/` + Track 2 TS7 validation suite**
  - **Paths:** `packages/agent-sdk/README.md`, `openspec/changes/governed-agent-sdk/**`
  - **Verification:** clean `dist/`, `pnpm install --frozen-lockfile --prefer-offline`, build/lint/typecheck/test across all affected packages and `control-plane`, Syncpack, Prettier, workspace/imports/lint-policy/toolchain-boundaries, `openspec validate governed-agent-sdk --strict`, scaffold, secret scan, and Python TS7 + workspace pytest suite all pass
