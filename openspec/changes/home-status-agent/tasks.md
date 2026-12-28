# Implementation Tasks: home-status-agent

## Contract

Implementation is governed by:

- `proposal.md`
- `specs/home-status-agent/spec.md`
- `design.md`
- `assurance.md`

---

## Implementation Authorization

This section RECORDS external authorization. It can never create it.

### External authority

| Field | Value |
|---|---|
| Source type | `github_issue` + `user_task` |
| Source id / link | GitHub issue #37 (`pulse-ops-ai/secure-home-agent-platform#37`) — Assignment 9 Track 4 Offline Deterministic Home Status Agent & Versioned Read-Only Execution Profile |
| Authorized scope | Register `agents/implementations/typescript/home-status` (`@secure-home/agent-home-status`, Layer 5, `library` lint role, narrow `C-EX-004` admission); author `profiles/household/home-status/v1.0.0.json` and README; implement deterministic zero-LLM `HomeStatusAgent`, profile loader/digest/grant validation, fail-closed profile & human-actor gating, multi-door non-guessing, 14-outcome grounded wording, structured `HomeStatusRunEvidence`, unit/boundary tests, live loopback `#35` control-plane integration tests, READMEs, and `openspec/changes/home-status-agent/` artifacts. |
| Constraints | Runtime deps restricted strictly to `@secure-home/agent-sdk`, `@secure-home/contracts`, and `@secure-home/errors`; zero HA, OpenFGA, DB, NestJS, Fastify, LLM SDK, or `@secure-home/control-plane` imports; `agents/rogue` stays unprojected; 100% Track 2 TS7 admission compliance; keep `services/control-plane/package.json` `typecheck` and `build` scripts byte-identical and add `@secure-home/agent-home-status` strictly to `devDependencies`; document explicitly that live sandboxed execution remains open on L9/#57, U2/#7, and U4/#9 (do NOT claim #37 fully qualified); do not push commits. |
| Owner | `@mikegtech` / Assignment 9 Track 4 coordinator |
| Recorded at | `2026-12-28` on `feat/home-status-agent` (base `1cb9145`) |

### Status

**`AUTHORIZED`**

---

## Tasks

- [x] **T1 — Register Layer 5 agent package, lint role projection, TS7/scaffold globs, and narrow `C-EX-004` inertness admission**
  - **Paths:** `pnpm-workspace.yaml`, `scripts/workspace-model.mjs`, `packages/lint-config/src/check-policy.mjs`, `packages/lint-config/tests/check-policy.test.ts`, `scripts/affected-targets.mjs`, `scripts/validate-scaffold.sh`, `tests/test_ts7_language_compatibility.py`, `tests/test_workspace_scaffold.py`, `packages/contracts/src/conformance/inertness.test.ts`, `agents/implementations/typescript/home-status/package.json`, `agents/implementations/typescript/home-status/tsconfig.json`, `agents/implementations/typescript/home-status/tsconfig.build.json`, `agents/implementations/typescript/home-status/vitest.config.ts`, `services/control-plane/package.json`, `pnpm-lock.yaml`
  - **Verification:** `pnpm run check:workspace && pnpm run check:imports && pnpm run check:lint-policy && pnpm run deps:check`

- [x] **T2 — Author versioned read-only `R0` execution profile and profile validation helpers**
  - **Paths:** `profiles/household/home-status/v1.0.0.json`, `profiles/household/home-status/README.md`, `profiles/household/README.md`, `agents/implementations/typescript/home-status/src/profile.ts`
  - **Verification:** `ExecutionProfile.parse`, byte-for-byte parity, digest determinism, and knowledge-grants-nothing assertions pass

- [x] **T3 — Implement deterministic zero-LLM `HomeStatusAgent`, intent/door resolver, and 14-outcome grounded wording**
  - **Paths:** `agents/implementations/typescript/home-status/src/types.ts`, `agents/implementations/typescript/home-status/src/intent.ts`, `agents/implementations/typescript/home-status/src/wording.ts`, `agents/implementations/typescript/home-status/src/agent.ts`, `agents/implementations/typescript/home-status/src/index.ts`, `agents/implementations/typescript/home-status/README.md`, `agents/implementations/typescript/README.md`
  - **Verification:** `pnpm --filter @secure-home/agent-home-status... run build && pnpm --filter @secure-home/agent-home-status run lint && pnpm --filter @secure-home/agent-home-status run typecheck`

- [x] **T4 — Implement unit/profile/boundary tests, live `#35` end-to-end integration tests, OpenSpec artifacts, and full clean-`dist/` validation**
  - **Paths:** `agents/implementations/typescript/home-status/src/home-status.test.ts`, `services/control-plane/src/garage-api/home-status-agent.integration.test.ts`, `openspec/changes/home-status-agent/**`
  - **Verification:** Clean `dist/`, offline lockfile install, build/lint/typecheck/test across `@secure-home/agent-sdk`, `@secure-home/agent-home-status`, `@secure-home/lint-config`, `@secure-home/contracts`, and `@secure-home/control-plane`, Syncpack, Prettier, workspace/imports/lint-policy/toolchain-boundaries, `openspec validate home-status-agent --strict`, scaffold, secret scan, and Python TS7 + workspace pytest suites all pass
