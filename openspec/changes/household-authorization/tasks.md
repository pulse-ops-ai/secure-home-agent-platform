# Implementation Tasks: household-authorization

## Contract

Implementation is governed by:

- `proposal.md`
- `specs/household-authorization/spec.md`
- `design.md`
- `assurance.md`

---

## Implementation Authorization

This section RECORDS external authorization. It can never create it.

### External authority

| Field | Value |
|---|---|
| Source type | `github_issue` + `user_task` |
| Source id / link | GitHub issue #33 (`pulse-ops-ai/secure-home-agent-platform#33`) — Track 5 offline household authorization model & contract-aligned port |
| Authorized scope | Canonical `household-model.fga` (`1.0.0`), offline OpenFGA `schema 1.1` DSL parser/validator, contract-aligned `HouseholdAuthorizationPort`, fail-closed default binding, typed audit integration seam, deterministic offline reference tuple evaluator, synthetic fixtures, comprehensive unit/policy-scenario tests, READMEs, and `openspec/changes/household-authorization/` artifacts. |
| Constraints | Zero external npm dependencies (no `openfga` dependency); byte-identical `package.json` `typecheck`/`build` scripts; keep default `AuthorizationModule` strictly fail-closed; zero live OpenFGA store, credentials, or decision caching (blocked on U1/U8/U9); do not touch `src/home-assistant/` or `src/topology/`. |
| Owner | `@mikegtech` / Track 5 coordinator |
| Recorded at | `2026-12-28` on `feat/household-authorization` (base `2b096136`) |

### Status

**`AUTHORIZED`**

---

## Tasks

- [x] **T1 — Author canonical OpenFGA `schema 1.1` model (`household-model.fga`), offline validator (`fga-model-validator.ts`), and versioned `model.ts`**
  - **Paths:** `services/control-plane/src/authorization/household-model.fga`, `services/control-plane/src/authorization/fga-model-validator.ts`, `services/control-plane/src/authorization/model.ts`
  - **Verification:** `pnpm --filter @secure-home/control-plane run test`

- [x] **T2 — Implement contract-aligned `HouseholdAuthorizationPort`, payload-free validator, `FailClosedHouseholdAuthorizationPort`, and typed audit seam**
  - **Paths:** `services/control-plane/src/authorization/household-authorization.port.ts`, `services/control-plane/src/tokens.ts`, `services/control-plane/src/authorization/authorization.module.ts`
  - **Verification:** `pnpm --filter @secure-home/control-plane run test`

- [x] **T3 — Implement deterministic zero-caching OpenFGA reference adapter and synthetic fixtures**
  - **Paths:** `services/control-plane/src/authorization/reference-adapter.ts`, `services/control-plane/src/authorization/fixtures.ts`
  - **Verification:** `pnpm --filter @secure-home/control-plane run test`

- [x] **T4 — Comprehensive unit, negative DSL, policy-scenario, security, audit, and DI test suite**
  - **Paths:** `services/control-plane/src/authorization/household-authorization.test.ts`
  - **Verification:** `pnpm --filter @secure-home/control-plane run test`

- [x] **T5 — Bounded exports, module & service READMEs, and OpenSpec artifacts**
  - **Paths:** `services/control-plane/src/authorization/index.ts`, `services/control-plane/src/authorization/README.md`, `services/control-plane/src/index.ts`, `services/control-plane/README.md`, `openspec/changes/household-authorization/**`
  - **Verification:** `OPENSPEC_TELEMETRY=0 pnpm exec openspec validate household-authorization --strict`

- [x] **T6 — Direct typed `#163` `HouseholdAuditSink` / `HouseholdAuditTrace` / `BufferedHouseholdAuditSink` integration and full clean-`dist/` local validation suite**
  - **Paths:** `services/control-plane/src/authorization/household-authorization.port.ts`, `services/control-plane/src/authorization/household-authorization.test.ts`, `services/control-plane/src/authorization/index.ts`, `services/control-plane/src/index.ts`, `services/control-plane/src/authorization/README.md`, `openspec/changes/household-authorization/**`
  - **Verification:** clean `dist/`, `pnpm install --frozen-lockfile --prefer-offline`, deps/format/workspace/imports checks, build/lint/typecheck/test across `@secure-home/control-plane...`, `openspec validate household-authorization --strict`, scaffold & secret scan, and Python conformance tests all pass
