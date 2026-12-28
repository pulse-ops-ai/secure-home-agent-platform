# Implementation Tasks: caller-authentication

## Contract

Implementation is governed by:

- `proposal.md`
- `specs/caller-authentication/spec.md`
- `design.md`
- `assurance.md`

---

## Implementation Authorization

This section RECORDS external authorization. It can never create it.

### External authority

| Field | Value |
|---|---|
| Source type | `github_issue` + `user_task` |
| Source id / link | GitHub issue #32 (`pulse-ops-ai/secure-home-agent-platform#32`) — Track 4 caller authentication assignment |
| Authorized scope | `services/control-plane/src/identity/` (`spoofing-guard.ts`, `token-verifier.ts`, `principal-normalizer.ts`, `verified-identity.boundary.ts`, `identity.port.ts`, `identity.module.ts`, `test-issuer.ts`, `index.ts`, `README.md`, `caller-auth.test.ts`), backward-compatible canonical 4xx ProblemDetails preservation in `services/control-plane/src/http/problem-details.filter.ts`, `services/control-plane/src/health/health.types.ts`, `services/control-plane/src/index.ts`, `services/control-plane/README.md`, and `openspec/changes/caller-authentication/`. |
| Constraints | Zero new external npm dependencies; no L6 identity envelope minting (`U3` / Issue #8); no live Keycloak/JWKS network fetches; no household authorization decisions; keep default startup fail-closed (`UnconfiguredIdentityBoundary`) and all 125 existing control-plane tests green; do not touch `package.json`, `src/topology/`, or `src/home-assistant/`; zero static keys/JWT literals (`scripts/scan-secrets.sh` clean with 0 allowlist entries). |
| Owner | `@mikegtech` / Track 4 coordinator |
| Recorded at | `2026-12-28` on `feat/caller-authentication` (base `e43de3e2`) |

### Status

**`AUTHORIZED`**

---

## Tasks

- [x] **T1 — Header spoofing guard and strict single-header Bearer extractor**
  - **Paths:** `services/control-plane/src/identity/spoofing-guard.ts`
  - **Verification:** `pnpm --filter @secure-home/control-plane run test`

- [x] **T2 — Offline asymmetric JWS/JWT verifier (`EdDSA`, `RS256`, `ES256`) using `node:crypto`**
  - **Paths:** `services/control-plane/src/identity/token-verifier.ts`
  - **Verification:** `pnpm --filter @secure-home/control-plane run test`

- [x] **T3 — Policy-driven canonical `HouseholdPrincipal` normalizer and RFC 8693 delegation validation**
  - **Paths:** `services/control-plane/src/identity/principal-normalizer.ts`
  - **Verification:** `pnpm --filter @secure-home/control-plane run test`

- [x] **T4 — `VerifiedIdentityBoundary`, `CallerAuthGuard`, RFC 9457 ProblemDetails mapping, and ephemeral `test-issuer.ts`**
  - **Paths:** `services/control-plane/src/identity/verified-identity.boundary.ts`, `services/control-plane/src/identity/identity.port.ts`, `services/control-plane/src/identity/identity.module.ts`, `services/control-plane/src/identity/test-issuer.ts`, `services/control-plane/src/http/problem-details.filter.ts`, `services/control-plane/src/health/health.types.ts`
  - **Verification:** `pnpm --filter @secure-home/control-plane run test`

- [x] **T5 — Comprehensive unit, hostile, zero-leak, and NestJS/Fastify HTTP integration tests**
  - **Paths:** `services/control-plane/src/identity/caller-auth.test.ts`
  - **Verification:** `pnpm --filter @secure-home/control-plane run test`

- [x] **T6 — Exports, module & service READMEs, OpenSpec artifacts, and full clean-`dist/` validation suite**
  - **Paths:** `services/control-plane/src/identity/index.ts`, `services/control-plane/src/index.ts`, `services/control-plane/src/identity/README.md`, `services/control-plane/README.md`, `openspec/changes/caller-authentication/**`
  - **Verification:** `OPENSPEC_TELEMETRY=0 pnpm exec openspec validate caller-authentication --strict`, clean-`dist/` build/lint/typecheck/test, `scripts/validate-scaffold.sh`, `scripts/scan-secrets.sh`, and Python pytest gates
