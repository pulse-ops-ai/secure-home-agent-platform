# Change Proposal: solar-generation-slice

## Why

Assignment 11 Track 3 extends the governed read-only household vertical slice
from garage door status (`"Is my garage closed?"`) to real-time solar
photovoltaic generation telemetry (`"How much solar am I generating right now?"`)
completely offline using a strictly isolated read-only Gridwise adapter and
synthetic loopback telemetry server — proving the platform's contract,
authorization, telemetry-isolation, and deterministic agent architecture
generalizes cleanly to a second domain without widening trust boundaries or
breaking any frozen schemas or immutable agent profiles.

## Problem

- **What happens today:** The governed read-only vertical slice supports only
  `garage.getDoorState` (`GET /v1/garage/doors/{doorId}/state`) backed by the
  isolated read-only Home Assistant adapter and `home-status` profile `v1.0.0`.
  Users cannot ask `"How much solar am I generating right now?"` through the
  governed control plane, agent SDK, deterministic `HomeStatusAgent`, or
  interactive CLI.
- **What should be possible instead:** A homeowner using the interactive CLI
  (`pnpm run demo:home-status`, plus `--solar-walkthrough`) can ask BOTH
  `"Is my garage closed?"` and `"How much solar am I generating right now?"` in
  the same governed session over real loopback HTTP
  (`GET /v1/energy/solar/{meterId}/state`), backed by:
  - vendor-neutral solar generation contracts (`solar-generation-state@1.0.0`,
    `solar-generation-response@1.0.0`) appended cleanly to the frozen schema
    ledger,
  - governed API operation `energy.getSolarGeneration` (`household.energy.solar.read`,
    `non-sensitive`, read-only, `FAIL_CLOSED`),
  - OpenFGA `capability:energy_telemetry` authorization (`household-model.fga`
    untouched at `1.0.0`),
  - strictly isolated read-only `services/control-plane/src/gridwise/` adapter
    and loopback `FakeGridwiseServer` extracting ONLY `(timestamp, solar_w)` and
    discarding unrelated household load (`home_w`), battery, grid, and
    preference fields,
  - immutable `profiles/household/home-status/v1.0.0.json` left untouched while
    `v1.1.0.json` adds strictly `energy.getSolarGeneration`, and
  - strict non-collapsing truth semantics ensuring missing, null, future-skewed,
    malformed, or unavailable solar telemetry NEVER reports `0 W`.
- **Who is affected:** Household operators, reviewers validating multi-domain
  platform generalization, and downstream energy/telemetry integrations.
- **Consequence of leaving unchanged:** The platform remains demonstrated on a
  single Home Assistant garage-door slice without proving clean vendor-neutral
  generalization to an isolated energy telemetry provider.

## Proposed Capability

1. **Vendor-Neutral Solar Generation State Contracts (`packages/contracts/` + `schemas/`):**
   - `SolarGenerationKnownValue` (`generation_w >= 0`, `generation_kw >= 0`,
     `raw_reading_w`), `SolarGenerationStateOutcome` (`known` fresh/stale,
     `unknown`, `unavailable`, `ambiguous`), and
     `SolarGenerationStateResourceResponse`.
   - Append-only JSON Schema artifacts `schemas/solar-generation-state/1.0.0.json`
     and `schemas/solar-generation-response/1.0.0.json` registered in
     `schemas/identity-ledger.json` with zero mutations to existing frozen
     schemas.
2. **Governed Energy Operation Contract (`packages/api-contracts/`):**
   - `SolarMeterParams` (`{ meterId: PlatformResourceId }`) and
     `GetSolarGeneration` (`energy.getSolarGeneration`,
     `GET /v1/energy/solar/{meterId}/state`, `household.energy.solar.read`,
     `sensitivity: 'non-sensitive'` with explicit occupancy-privacy rationale,
     `read-only`, `FAIL_CLOSED`, `mcp.eligible: false`, 1-to-1 `ProblemDetails`
     error codes, OpenAPI 3.1.0 projection).
3. **Topology & Authorization (`services/control-plane/src/{topology,authorization}/`):**
   - Add `capability:energy_telemetry` (`minimumSensitivity: 'non-sensitive'`)
     and `household.energy.solar.read` while keeping `household-model.fga`
     untouched at `1.0.0`.
4. **Isolated Read-Only Gridwise Adapter & Loopback Fake Server (`services/control-plane/src/gridwise/`):**
   - `GridwiseCredentialBox` + `parseReadOnlyGridwiseConfig` (zero `process.env`,
     strict URL validation, full redaction).
   - `ReadOnlyGridwiseClient` strictly issuing `GET <baseUrl>/status/current`
     with `AbortController` timeout, `<= 64 KiB` streaming cap, prototype-key
     rejection, and strict field minimization (`timestamp` and `solar_w` ONLY).
   - Pure `normalizeSolarGenerationState` clamping bounded inverter standby draw
     (`[-100, 0)`) to `0 W` while preserving `raw_reading_w`, marking confirmed
     nighttime `0 W` as fresh, stale readings as `known` + `stale`, and missing,
     null, non-finite, implausible `< -100 W`, or future-skewed timestamps as
     `unknown` (never `0 W`).
   - `FakeGridwiseServer` on `127.0.0.1:0` enforcing bearer auth and rejecting
     non-GET / non-`/status/current` paths.
5. **Governed Energy HTTP Endpoint (`services/control-plane/src/energy-api/`):**
   - `GET /v1/energy/solar/:meterId/state` enforcing the exact 5-step fail-closed
     pipeline (`authn` -> contract input validation -> topology + OpenFGA authz
     strictly BEFORE any upstream read -> live read -> audit + response
     validation) with `UnconfiguredEnergyTelemetryBoundary` fail-closed default.
6. **Narrow Governed Agent SDK, Profile `v1.1.0`, Home Status Agent & Interactive CLI:**
   - `getSolarGeneration({ meterId }, context)` on `HouseholdAgentSdk`.
   - New immutable `profiles/household/home-status/v1.1.0.json` leaving
     `v1.0.0.json` byte-identical; `v1.0.0` continues refusing solar queries
     with `0` SDK calls while `v1.1.0` supports both garage + solar and refuses
     battery/solar control and household load/utility/circuit queries with `0`
     SDK calls.
   - Offline scenario server + Layer 99 pure client `@secure-home/web` +
     `scripts/run-home-status-cli.mjs` supporting 8 solar scenarios alongside
     all existing garage scenarios and `--solar-walkthrough`.

## Scope

### In scope

- `packages/contracts/**`, `schemas/{solar-generation-state,solar-generation-response}/**`,
  `schemas/identity-ledger.json`, `schemas/README.md`
- `packages/api-contracts/**`
- `services/control-plane/src/{topology,authorization,gridwise,energy-api,garage-api,app.module.ts,index.ts,architecture.test.ts}`
- `packages/agent-sdk/**`
- `profiles/household/home-status/{v1.1.0.json,README.md}`
- `agents/implementations/typescript/home-status/**`
- `apps/web/**`, `scripts/run-home-status-cli.mjs`
- `openspec/changes/solar-generation-slice/**`

### Out of scope

- Live Gridwise, `solar-pi`, Tesla, Home Assistant, or OpenFGA network access,
  real credentials, or private hostnames/IPs.
- Battery or solar actuation (`POST /actions/*`, `PUT /preferences/*`),
  household load (`home_w`), per-circuit history, or utility billing/tariff
  data.
- Any modification to `profiles/household/home-status/v1.0.0.json`,
  `household-model.fga`, existing frozen JSON Schemas, `C-EX-004`, or Task 3.1
  `typecheck`/`build` scripts.

## Affected Areas

- `@secure-home/contracts`, `@secure-home/api-contracts`, `@secure-home/agent-sdk`
- `@secure-home/agent-home-status`, `profiles/household/home-status/v1.1.0.json`
- `@secure-home/control-plane`, `@secure-home/web`, `scripts/run-home-status-cli.mjs`
- `schemas/`, `openspec/changes/solar-generation-slice/**`

## Governance

Governing accepted ADRs from `docs/decisions/INDEX.md`:

- **ADR-0001** — security-first architecture and fail-closed defaults.
- **ADR-0004** — single governed control-plane enforcement boundary for all
  human and agent reads.
- **ADR-0005** — separated capability, authorization, and telemetry state
  boundaries.
- **ADR-0006** — immutable versioned execution profiles (`v1.0.0` untouched;
  evolved via `v1.1.0`).
- **ADR-0007** — explicit `R0` deterministic routing with zero implicit model
  escalation.
- **ADR-0008** — canonical provider-neutral household identity and non-disclosure.
- **ADR-0009** — transparent staleness, unavailability, audit-buffering, and
  fail-closed degraded refusals.
- **ADR-0012** — strict inward dependency layering (`apps/web` Layer 99 pure
  client; `src/gridwise/` isolated within `services/control-plane`).
- **ADR-0022** — repository-owned Oxlint compliance and TypeScript 7.0.2
  compiler authority.

Unresolved decisions dependency declaration:

- This change resolves **none** of the open items in
  `docs/architecture/unresolved-decisions.md` (`U1-U11` remain open).
- This change proposes **no ADR status change** and edits no accepted ADR.
