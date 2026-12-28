# Implementation Tasks: solar-generation-slice

## Contract

Implementation is governed by:

- `proposal.md`
- `specs/solar-generation-slice/spec.md`
- `design.md`
- `assurance.md`

---

## Implementation Authorization

This section RECORDS external authorization. It can never create it.

### External authority

| Field | Value |
|---|---|
| Source type | `user_task` |
| Source id / link | Assignment 11 Track 3 — Offline Solar Generation Vertical Slice (`feat/solar-generation-slice`) |
| Authorized scope | Add vendor-neutral solar generation contracts and append-only frozen schemas; add governed API operation `energy.getSolarGeneration`; add `capability:energy_telemetry` and `household.energy.solar.read` while leaving `household-model.fga` at `1.0.0`; implement isolated read-only Gridwise adapter and loopback `FakeGridwiseServer` under `services/control-plane/src/gridwise/`; implement governed `GET /v1/energy/solar/{meterId}/state` endpoint under `services/control-plane/src/energy-api/`; add `getSolarGeneration` to `@secure-home/agent-sdk`; add `profiles/household/home-status/v1.1.0.json` leaving `v1.0.0.json` untouched; extend `HomeStatusAgent`, offline scenario server, Layer 99 `@secure-home/web`, and `scripts/run-home-status-cli.mjs` (`--solar-walkthrough`) with comprehensive tests covering all 10 mandatory scenarios and `openspec/changes/solar-generation-slice/`. |
| Constraints | Zero live Gridwise / `solar-pi` / Tesla / Home Assistant network calls, zero real credentials, zero private IPs/hostnames/MACs; zero battery/solar actuation or unrelated household load/circuit/utility exposure; never treat missing/null/future-skewed/malformed/unavailable telemetry as `0 W`; preserve all existing frozen schemas, `v1.0.0.json`, `household-model.fga`, `C-EX-004`, and Task 3.1 `typecheck`/`build` scripts; keep contract structural names 100% vendor-neutral; do not push commits. |
| Owner | `@mikegtech` / Assignment 11 Track 3 coordinator |
| Recorded at | `2026-12-28` on `feat/solar-generation-slice` (branched from `main`) |

### Status

**`AUTHORIZED`**

---

## Tasks

- [x] **T1 — Add vendor-neutral solar generation contracts, append-only schemas, and `GetSolarGeneration` API operation**
  - **Paths:** `packages/contracts/src/household/{state.ts,envelopes.ts,household.test.ts}`, `packages/contracts/src/schema/contract-artifacts.ts`, `schemas/{solar-generation-state,solar-generation-response}/**`, `schemas/identity-ledger.json`, `schemas/README.md`, `packages/api-contracts/src/operations/{energy-solar.ts,garage-door.ts}`, `packages/api-contracts/src/{index.ts,api-contracts.test.ts}`
  - **Verification:** `@secure-home/contracts`, `@secure-home/events`, and `@secure-home/api-contracts` build, lint, typecheck, and conformance/unit tests pass

- [x] **T2 — Add topology/OpenFGA capability, isolated Gridwise adapter, loopback fake server, and governed `energy-api` endpoint**
  - **Paths:** `services/control-plane/src/topology/{schema.ts,topology.test.ts}`, `services/control-plane/src/authorization/{model.ts,household-authorization.test.ts}`, `services/control-plane/src/gridwise/**`, `services/control-plane/src/energy-api/**`, `services/control-plane/src/{app.module.ts,index.ts,architecture.test.ts}`, `services/control-plane/src/garage-api/{garage-api.module.ts,garage-http-demo.ts}`
  - **Verification:** `topology.test.ts`, `household-authorization.test.ts`, `architecture.test.ts`, `gridwise.test.ts`, and `energy-api.test.ts` pass across all 10 scenarios

- [x] **T3 — Add narrow Agent SDK operation, `v1.1.0` profile, `HomeStatusAgent` solar support, interactive CLI scenarios, E2E tests, and OpenSpec artifacts**
  - **Paths:** `packages/agent-sdk/src/**`, `profiles/household/home-status/{v1.1.0.json,README.md}`, `agents/implementations/typescript/home-status/src/**`, `services/control-plane/src/garage-api/{offline-scenario-server.ts,interactive-cli.e2e.test.ts,index.ts}`, `apps/web/src/{session.ts,repl.ts,web.test.ts}`, `scripts/run-home-status-cli.mjs`, `openspec/changes/solar-generation-slice/**`
  - **Verification:** Clean `dist/` build, lint, typecheck, Vitest across all affected packages, `--walkthrough` and `--solar-walkthrough` live demos, workspace/deps/format/imports/lint-policy/toolchain-boundaries, `openspec validate solar-generation-slice --strict`, scaffold, secret scan, and targeted Python pytest suites all pass
