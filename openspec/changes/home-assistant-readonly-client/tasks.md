# Implementation Tasks: home-assistant-readonly-client

## Contract

Implementation is governed by:

- `proposal.md`
- `specs/home-assistant-readonly-client/spec.md`
- `design.md`
- `assurance.md`

---

## Implementation Authorization

### External authority

| Field | Value |
|---|---|
| Source type | `github_issue` + `user_task` |
| Source id / link | GitHub issue #29 (`https://github.com/pulse-ops-ai/secure-home-agent-platform/issues/29`) |
| Authorized scope | Offline read-only Home Assistant TypeScript WebSocket client, opaque credential container, canonical garage-door normalizer, synthetic RFC 6455 server fixture, tests, and OpenSpec documentation confined to `services/control-plane/src/home-assistant/` |
| Constraints | Zero new external npm deps; no new workspace package or `tsconfig*.json`; no live HA connection or U10 resolution; preserve unconfigured control-plane startup and existing 37 tests; do not touch `src/topology/` or push/open PR without review |
| Owner | @mikegtech (repository owner) |
| Recorded at | 2026-12-27 / base `7ebd810f` |

### Status

**`AUTHORIZED`**

---

## Landing Plan

| Landing | Ships | Authority posture | Completion condition |
|---|---|---|---|
| PR-1 | `services/control-plane/src/home-assistant/**`, narrow C-EX-004 admission, inward `contracts`/`errors` deps, architecture & Vitest suites, OpenSpec change, README docs | Offline-only — not wired into default bootstrap; live activation gated on U10 / #15 | All workspace, build, lint, TS7 typecheck, Vitest, scaffold, secret-scan, and Python compatibility gates pass |

---

## Tasks

- [x] **T1 — Inward workspace dependency wiring and narrow C-EX-004 admission**
  - **Traces to:** Design D1; HA-INV-008
  - **Paths:** `services/control-plane/package.json`, `pnpm-lock.yaml`, `packages/contracts/src/conformance/inertness.test.ts`
  - **Verification:** `pnpm install --frozen-lockfile --prefer-offline`, `pnpm run deps:check`, `pnpm run check:workspace`, `pnpm run check:imports`

- [x] **T2 — Opaque credential box, strict config validation, and closed read-only protocol allowlist**
  - **Traces to:** Requirements "Closed Read-Only Outbound Command Allowlist" & "Opaque Credential Isolation and Zero Leakage"; HA-INV-001, HA-INV-002
  - **Paths:** `services/control-plane/src/home-assistant/credential.ts`, `services/control-plane/src/home-assistant/protocol.ts`
  - **Verification:** `services/control-plane/src/home-assistant/home-assistant.test.ts`

- [x] **T3 — Pure canonical garage-door state normalizer and `@secure-home/errors` mappers**
  - **Traces to:** Requirement "Canonical Garage-Door State Normalization and Orthogonal Freshness"; HA-INV-004, HA-INV-005
  - **Paths:** `services/control-plane/src/home-assistant/normalizer.ts`
  - **Verification:** `services/control-plane/src/home-assistant/normalizer.test.ts`

- [x] **T4 — `ReadOnlyHomeAssistantClient`, synthetic RFC 6455 `FakeHomeAssistantServer`, and bounded exports**
  - **Traces to:** Requirement "Synthetic WebSocket Lifecycle, Resilience, and Clean Teardown"; Design D2, D3, D4; HA-INV-001, HA-INV-003, HA-INV-006, HA-INV-007
  - **Paths:** `services/control-plane/src/home-assistant/client.ts`, `services/control-plane/src/home-assistant/fake-server.ts`, `services/control-plane/src/home-assistant/index.ts`
  - **Verification:** `services/control-plane/src/home-assistant/home-assistant.test.ts`

- [x] **T5 — Comprehensive Vitest suites and expanded control-plane architecture isolation checks**
  - **Traces to:** HA-INV-001 through HA-INV-008
  - **Paths:** `services/control-plane/src/home-assistant/home-assistant.test.ts`, `services/control-plane/src/home-assistant/normalizer.test.ts`, `services/control-plane/src/architecture.test.ts`
  - **Verification:** `pnpm --filter @secure-home/control-plane run test`

- [x] **T6 — Module & service README documentation, OpenSpec artifacts, and full local validation**
  - **Traces to:** Issue #29 acceptance criteria; HA-INV-008
  - **Paths:** `services/control-plane/src/home-assistant/README.md`, `services/control-plane/README.md`, `openspec/changes/home-assistant-readonly-client/**`
  - **Verification:** Full local validation suite (clean build, frozen-lockfile install, syncpack, prettier, workspace, imports, lint, typecheck, tests, scaffold, secrets, pytest TS7 compatibility, `openspec validate home-assistant-readonly-client --strict`)
