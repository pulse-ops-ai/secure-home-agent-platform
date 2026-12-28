# Implementation Tasks: garage-state-normalization

## Contract

Implementation is governed by:

- `proposal.md`
- `specs/garage-state-normalization/spec.md`
- `design.md`
- `assurance.md`

---

## Implementation Authorization

### External authority

| Field | Value |
|---|---|
| Source type | `github_issue` + `user_task` |
| Source id / link | GitHub issue #31 (`https://github.com/pulse-ops-ai/secure-home-agent-platform/issues/31`) |
| Authorized scope | Topology-backed garage-door state normalization integration inside `services/control-plane/src/household-state/`, dual-sensor non-closed confirmation refinement in `normalizer.ts`, deterministic non-hallucinating agent wording helper, opt-in `HouseholdStateModule.forLiveAdapter(...)`, self-contained offline executable demonstration, comprehensive tests, READMEs, and OpenSpec artifacts |
| Constraints | Reuse #159 topology and #160 HA normalizer with zero duplicate abstractions; preserve default `UnconfiguredHouseholdStateBoundary` offline boot; zero new external npm deps; no `tsc` script or `tsconfig*.json` changes; no `console.*` in production `src/`; do not push without review |
| Owner | @mikegtech (repository owner) |
| Recorded at | 2026-12-28 / base `a93fdeaa` |

### Status

**`AUTHORIZED`**

---

## Landing Plan

| Landing | Ships | Authority posture | Completion condition |
|---|---|---|---|
| PR-1 | `services/control-plane/src/household-state/**`, surgical `normalizer.ts` dual-sensor non-closed refinement, `health.types.ts` mode union, public exports, non-`tsc` demo script, tests, docs, OpenSpec change | Offline-only — default boot remains `UnconfiguredHouseholdStateBoundary`; live activation gated on U10 / #15 | Clean-`dist/` build, lint, TS7 typecheck, Vitest, built CLI demo execution, scaffold, secret-scan, TS7 pytest, and strict OpenSpec validation all pass |

---

## Tasks

- [x] **T1 — Dual-sensor transitional/partial confirmation refinement in `normalizer.ts` and port type widening**
  - **Traces to:** Requirement "Dual-Sensor Transitional and Partial Confirmation With Fail-Closed Contradictions"; Design D1; GS-INV-004
  - **Paths:** `services/control-plane/src/home-assistant/normalizer.ts`, `services/control-plane/src/home-assistant/normalizer.test.ts`, `services/control-plane/src/household-state/household-state.port.ts`, `services/control-plane/src/health/health.types.ts`
  - **Verification:** `pnpm --filter @secure-home/control-plane run test`

- [x] **T2 — `GarageDoorStateService`, `TopologyBackedHouseholdStateBoundary`, deterministic agent wording, and opt-in `HouseholdStateModule.forLiveAdapter(...)`**
  - **Traces to:** Requirements "Topology-Backed Read-Only Garage-Door Resolution and Normalization", "Deterministic Non-Hallucinating Agent Wording", and "Opt-In Boundary Wiring Preserving Unconfigured Offline Bootstrap"; Design D2, D3; GS-INV-001, GS-INV-002, GS-INV-003, GS-INV-006
  - **Paths:** `services/control-plane/src/household-state/garage-door-state.service.ts`, `services/control-plane/src/household-state/household-state.module.ts`, `services/control-plane/src/household-state/index.ts`, `services/control-plane/src/index.ts`
  - **Verification:** `services/control-plane/src/household-state/garage-state.test.ts`, `services/control-plane/src/architecture.test.ts`

- [x] **T3 — Self-contained offline executable demonstration (`garage-state-demo.ts`) and package demo script**
  - **Traces to:** Requirement "Self-Contained Executable Offline Demonstration"; GS-INV-001, GS-INV-003, GS-INV-005
  - **Paths:** `services/control-plane/src/household-state/garage-state-demo.ts`, `services/control-plane/package.json`
  - **Verification:** `node services/control-plane/dist/household-state/garage-state-demo.js`, `node services/control-plane/dist/household-state/garage-state-demo.js --json`, `garage-state.test.ts`

- [x] **T4 — Comprehensive unit, integration, adversarial, DI, and architectural tests**
  - **Traces to:** GS-INV-001 through GS-INV-006
  - **Paths:** `services/control-plane/src/household-state/garage-state.test.ts`, `services/control-plane/src/architecture.test.ts`
  - **Verification:** `pnpm --filter @secure-home/control-plane run test`

- [x] **T5 — Documentation, OpenSpec artifacts, and full clean-`dist/` repository validation**
  - **Traces to:** Issue #31 acceptance criteria; GS-INV-006
  - **Paths:** `services/control-plane/src/household-state/README.md`, `services/control-plane/README.md`, `openspec/changes/garage-state-normalization/**`
  - **Verification:** Clean-`dist/` build, lint, typecheck, tests, offline demo execution, `deps:check`, `format:check`, `check:workspace`, `check:imports`, `validate-scaffold.sh`, `scan-secrets.sh`, pytest TS7 compatibility suite, and `OPENSPEC_TELEMETRY=0 pnpm exec openspec validate garage-state-normalization --strict`
