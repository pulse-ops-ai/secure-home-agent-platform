# Design: solar-generation-slice

## Context

Assignment 11 Track 3 extends the governed read-only Home Status vertical slice
to answer `"How much solar am I generating right now?"` alongside
`"Is my garage closed?"` completely offline, proving multi-domain
generalization across contracts, OpenFGA authorization, isolated provider
adapters, agent SDK, immutable versioned profiles, and the Layer 99 pure client
interactive CLI.

## Goals

- Add vendor-neutral solar generation contracts (`solar-generation-state@1.0.0`,
  `solar-generation-response@1.0.0`) and append-only frozen schemas without
  modifying any existing schema identity.
- Add governed read-only operation `energy.getSolarGeneration`
  (`GET /v1/energy/solar/{meterId}/state`, `household.energy.solar.read`,
  `non-sensitive`, `FAIL_CLOSED`, `mcp.eligible: false`).
- Add `capability:energy_telemetry` (`non-sensitive` floor) while keeping
  `household-model.fga` untouched at `1.0.0`.
- Implement a strictly isolated read-only Gridwise telemetry adapter and
  loopback `FakeGridwiseServer` in `services/control-plane/src/gridwise/` with
  strict field minimization (`timestamp` and `solar_w` ONLY), bounded timeout,
  bounded `<= 64 KiB` streaming response cap, prototype-key rejection, and
  redacted credential boxing.
- Expose `GET /v1/energy/solar/:meterId/state` in
  `services/control-plane/src/energy-api/` enforcing the exact 5-step
  fail-closed governance pipeline with `UnconfiguredEnergyTelemetryBoundary`
  fail-closed default.
- Add narrow `getSolarGeneration({ meterId }, context)` to
  `@secure-home/agent-sdk`, evolve `HomeStatusAgent` cleanly via
  `profiles/household/home-status/v1.1.0.json` (leaving `v1.0.0.json`
  untouched), and extend the offline scenario server + interactive CLI (`apps/web`
  Layer 99 pure client) with 8 solar scenarios and `--solar-walkthrough`.

## Non-Goals

- Zero live Gridwise, `solar-pi`, Tesla, Home Assistant, or OpenFGA network
  traffic; zero real credentials or private hostnames/IPs.
- Zero battery or solar actuation (`POST /actions/*`, `PUT /preferences/*`),
  household load (`home_w`), per-circuit history, or personal utility data.

## Architecture

```text
OS Process 1 (Client CLI — Layer 99 pure client):
  scripts/run-home-status-cli.mjs
    └── @secure-home/web (deps: @secure-home/agent-home-status, @secure-home/agent-sdk ONLY)
          └── HomeStatusAgent (profiles/household/home-status/v1.1.0.json, R0)
                └── HouseholdAgentSdk (FetchAgentSdkTransport)
                      ├── GET /v1/garage/doors/{doorId}/state
                      └── GET /v1/energy/solar/{meterId}/state
                            │  REAL loopback TCP HTTP
                            ▼
OS Process 2 (Control Plane Harness):
  services/control-plane/dist/garage-api/offline-scenario-server.js
    └── startGovernedControlPlane (127.0.0.1:0)
          ├── Step A: VerifiedIdentityBoundary (Ed25519 JWS + spoofing guard + authn audit)
          ├── Step B: validateOperationInput(GetSolarGeneration) + raw substrate rejection
          ├── Step C: Canonical Topology + OpenFGA (household.energy.solar.read) BEFORE read
          ├── Step D: ReadOnlyGridwiseClient -> FakeGridwiseServer (GET /status/current ONLY)
          │           Strict field minimization: extracts ONLY (timestamp, solar_w)
          │           Discards home_w, battery_w, grid_w, soc_pct, reserve_pct, mode, grid_export
          └── Step E: household.state.read audit + audit.buffered + validateOperationResponse
```

## Decisions

### D1: `non-sensitive` classification for PV generation with explicit privacy boundary

- **Decision:** Classify `capability:energy_telemetry` and
  `household.energy.solar.read` as `non-sensitive` while strictly excluding
  `home_w`, `battery_w`, `soc_pct`, per-circuit readings, and utility billing.
- **Rationale:** Instantaneous solar PV output reflects ambient sunlight/weather
  rather than human occupancy, whereas household load (`home_w`) and circuit
  traces reveal occupancy patterns and remain excluded/`household-sensitive`.

### D2: Bounded standby clamp vs strict non-collapsing unknown/unavailable

- **Decision:** Clamp `-100 <= solar_w < 0` (inverter nighttime standby draw)
  to `generation_w: 0, generation_kw: 0` while preserving `raw_reading_w`, and
  map `< -100 W`, missing/null/non-finite `solar_w`, or future timestamp skew
  (`> maxFutureSkewSeconds`) to `unknown` (never `0 W`).
- **Rationale:** Real PV inverters draw a few watts at night; clamping within a
  small bounded floor avoids noisy negative watts while guaranteeing telemetry
  loss, sensor corruption, or clock skew can never fabricate `0 W`.

### D3: Immutable profile evolution (`v1.0.0` preserved; `v1.1.0` additive)

- **Decision:** Keep `profiles/household/home-status/v1.0.0.json` untouched and
  introduce `v1.1.0.json` granting `["garage.getDoorState", "energy.getSolarGeneration"]`.
- **Rationale:** Enforces ADR-0006 immutability: existing `v1.0.0` runs and
  qualification tests continue verifying garage-only behavior and refusing solar
  queries with zero SDK calls, while `v1.1.0` enables dual-domain Home Status.
