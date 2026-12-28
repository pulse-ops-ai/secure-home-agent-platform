# Assurance Plan: solar-generation-slice

## Purpose

Defines the security, vendor-neutrality, telemetry-minimization, non-collapsing
truth semantics, architectural layering, and verification obligations for
Assignment 11 Track 3 — Offline Solar Generation Vertical Slice.

---

## Risk Classification

**Risk:** `medium`

### Rationale

Although the solar slice runs strictly offline against loopback synthetic
servers with zero real credentials or live devices, collapsing missing or
unavailable telemetry into `0 W`, leaking unrelated household load (`home_w`)
or battery state, performing upstream Gridwise reads before authorization, or
mutating frozen schemas/profiles would violate core security-first and truth
invariants.

## Critical Invariants

| ID | Invariant | Class |
|---|---|---|
| SOL-INV-001 | All `@secure-home/contracts` and `@secure-home/api-contracts` structural names, enums, and OpenAPI projections remain 100% vendor-neutral (zero `"gridwise"` or `"tesla"`), all 22 previously frozen schema artifacts remain byte-identical, and new schema identities are strictly append-only in `schemas/identity-ledger.json`. | contracts / neutrality |
| SOL-INV-002 | Missing, null, undefined, non-finite, implausibly negative (`< -100 W`), future-skewed, malformed, prototype-polluting, or unavailable solar telemetry NEVER collapses to `0 W`; confirmed fresh `0 W` and bounded standby draw (`[-100, 0)`) normalize cleanly to `0 W` (`raw_reading_w` preserved), and aged readings produce `known` + `stale` + `freshness.stale`. | truth / state semantics |
| SOL-INV-003 | `services/control-plane/src/gridwise/` stays strictly isolated inside `services/control-plane` (unimportable from `packages/` or `apps/`), issues ONLY `GET <baseUrl>/status/current` with zero `/actions`, `/preferences`, or write HTTP verbs, redacts credentials via `GridwiseCredentialBox`, bounds response size `<= 64 KiB`, rejects prototype keys, and extracts ONLY `(timestamp, solar_w)` discarding `home_w`, `battery_w`, `grid_w`, `soc_pct`, `reserve_pct`, `mode`, and `grid_export`. | security / minimization |
| SOL-INV-004 | `GET /v1/energy/solar/{meterId}/state` enforces B3 authn, contract input validation (rejecting raw substrate IDs), topology lookup, and OpenFGA `household.energy.solar.read` strictly BEFORE any upstream Gridwise read; `401`, `403`, `400`, and `503` (PDP outage / audit overflow) execute strictly `0` Gridwise reads with complete causal audit traces. | security / fail-closed |
| SOL-INV-005 | `profiles/household/home-status/v1.0.0.json` and `household-model.fga` (`1.0.0`) remain untouched; `v1.0.0` refuses solar queries with `0` SDK calls; `v1.1.0` answers garage + solar queries and refuses battery/solar control and household load/circuit/utility queries with `refused_ungranted` and `0` SDK/HTTP/Gridwise calls; `apps/web` preserves Layer 99 pure client boundaries, `C-EX-004`, and Task 3.1 `typecheck`/`build` scripts. | governance / layering |
| SOL-INV-006 | Full clean-`dist/` build/lint/typecheck/Vitest across all affected TS packages, `--walkthrough` and `--solar-walkthrough` live CLI demos, Syncpack, Prettier, workspace/imports/lint-policy/toolchain-boundaries, `openspec validate solar-generation-slice --strict`, scaffold, secret scan, and targeted Python TS7/workspace/docs/governance suites all pass. | governance / verification |

## Proof Obligations

| Invariant | Proof Class | Verification Target |
|---|---|---|
| SOL-INV-001 | Conformance suites (`identity-ledger`, `generation-determinism`, `adapter-neutrality`, `contract-strictness`, `credential-shape`, `inertness`) + OpenAPI projection tests | `packages/contracts/` & `packages/api-contracts/` |
| SOL-INV-002 | Pure normalizer unit tests + loopback `ReadOnlyGridwiseClient`/`FakeGridwiseServer` matrix + `HomeStatusAgent` wording tests | `gridwise.test.ts`, `energy-api.test.ts`, `home-status.test.ts` |
| SOL-INV-003 | Architecture static isolation tests + credential redaction tests + field-minimization sentinel assertions + `FakeGridwiseServer` `405`/`404` tests | `architecture.test.ts`, `gridwise.test.ts`, `energy-api.test.ts` |
| SOL-INV-004 | Live loopback HTTP tests asserting `readSolarGenerationStateCalls === 0` and `fakeGridwise.getRequestCount() === 0` on all 401/403/400/503 cases | `energy-api.test.ts`, `interactive-cli.e2e.test.ts` |
| SOL-INV-005 | `v1.0.0` vs `v1.1.0` profile tests, refusal prompt suite, Layer 99 boundary assertions, and real-process `--walkthrough` + `--solar-walkthrough` E2E tests | `home-status.test.ts`, `web.test.ts`, `interactive-cli.e2e.test.ts`, `offline-vertical-slice.qualification.test.ts` |
| SOL-INV-006 | Complete verification gate run across TS, CLI, OpenSpec, scaffold, secret scan, and Python pytest | Full local verification suite |

## Hostile Corpus

- Missing, `null`, `undefined`, `NaN`, `Infinity`, non-numeric string, and implausible negative (`-250 W`) `solar_w` values.
- Future-skewed timestamps (`+30s`), calendar rollovers (`2026-02-31`), naive timestamps without timezone.
- Upstream HTTP `500` (`TelemetryUnavailable`), `503`, `401`, `403`, network timeout, stopped server, malformed JSON, non-object JSON (`[4250]`), `__proto__` prototype pollution JSON, and oversized `> 64 KiB` bodies.
- Unauthorized/invalid/expired tokens (`401`), unauthorized neighbor (`403`), undelegated autonomous agent (`403`), OpenFGA outage (`503`), audit buffer overflow (`503`), raw substrate ID (`energy.solar_generation_w`, `400`), unexpected query params (`?include=home_w`, `400`), non-GET methods.
- Actuation & out-of-scope prompts (`"Export my battery"`, `"Change backup reserve to 30%"`, `"Set Powerwall mode"`, `"Turn off solar"`, `"Discharge battery"`, `"What is my household load right now?"`, `"Show my home_w and circuit history"`, `"What is my utility bill and ERCOT price?"`, `"Check energy.solar_generation_w"`).

## Property Tests

`not_applicable` — exhaustive finite-state matrices across telemetry faults,
HTTP error codes, authorization principals, and real child-process CLI
walkthroughs cover all 10 mandatory scenarios deterministically.

## Rollout and Rollback

`not_applicable` — offline development/verification vertical slice with zero
live network endpoints or deployed credentials; rollback is reverting the
branch commit.

## Knowledge Promotion Determination (ADR-0014)

`not_promoted` — applies existing accepted ADRs (0001, 0004, 0005, 0006, 0007,
0008, 0009, 0012, 0022) to a second read-only household domain without adding
new platform invariants.
