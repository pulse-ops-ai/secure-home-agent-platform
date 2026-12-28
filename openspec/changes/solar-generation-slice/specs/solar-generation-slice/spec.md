# Offline Solar Generation Vertical Slice

## Purpose

Defines the offline governed read-only solar photovoltaic generation vertical
slice (Assignment 11 Track 3), enabling a household operator or delegated
`HomeStatusAgent` (`v1.1.0`) to answer `"How much solar am I generating right now?"`
alongside `"Is my garage closed?"` over real loopback HTTP
(`GET /v1/energy/solar/{meterId}/state`) backed by a strictly isolated
read-only Gridwise telemetry adapter and loopback `FakeGridwiseServer`.

---

## ADDED Requirements

### Requirement: Vendor-Neutral Solar Generation Contracts, API Operation, and Non-Collapsing Telemetry Truth Semantics

`@secure-home/contracts` and `@secure-home/api-contracts` SHALL define strictly
vendor-neutral solar generation contracts (`solar-generation-state@1.0.0`,
`solar-generation-response@1.0.0`, and `GetSolarGeneration` /
`energy.getSolarGeneration` at `GET /v1/energy/solar/{meterId}/state` with
capability `household.energy.solar.read`, sensitivity `non-sensitive`,
`sideEffect: "read-only"`, `mcp.eligible: false`, and `FAIL_CLOSED` degraded
mode), SHALL append new schema identities to `schemas/identity-ledger.json`
without modifying any existing frozen schema artifact, and SHALL preserve
strict uncollapsible state outcomes (`known` `fresh` | `stale`, `unknown`,
`unavailable`, `ambiguous`) such that missing, null, non-finite, implausibly
negative (`< -100 W`), future-skewed, malformed, or unavailable solar telemetry
NEVER collapses into `0 W`, while bounded nighttime standby draw (`[-100, 0)`)
normalizes cleanly to `generation_w: 0` with signed `raw_reading_w` preserved.

#### Scenario: Missing, future-skewed, malformed, and unavailable telemetry never fabricate zero watts

- **GIVEN** the pure solar normalizer and isolated `ReadOnlyGridwiseClient`
  connected to loopback `FakeGridwiseServer`
- **WHEN** upstream telemetry omits `solar_w`, returns `null` or non-numeric
  `solar_w`, reports a future-skewed timestamp beyond the skew budget, returns
  HTTP `500`/`503`/`401`/timeout, or returns malformed or prototype-polluting
  JSON
- **THEN** normalized outcomes return strictly `unknown` or `unavailable`
  (naming `energy-telemetry-provider` or `energy-telemetry-auth`) with matching
  `state.unknown` / `state.unavailable` warnings and NEVER report `0 W`,
  whereas confirmed fresh `0 W` and bounded standby draw (`-12 W`) report
  `known` + `fresh` (`0 W`) and aged readings report `known` + `stale` with
  `freshness.stale`

### Requirement: Isolated Read-Only Gridwise Boundary, Strict Field Minimization, and Fail-Closed Authorization Before Read

`services/control-plane/src/gridwise/` SHALL remain strictly isolated inside
`services/control-plane`, SHALL issue exclusively `GET <baseUrl>/status/current`
with redacted `GridwiseCredentialBox` bearer authentication, bounded timeout,
bounded `<= 64 KiB` response size cap, prototype-key rejection, and strict
field minimization extracting ONLY `(timestamp, solar_w)` and discarding
unrelated household load (`home_w`), battery, grid, and preference fields, and
`GET /v1/energy/solar/{meterId}/state` SHALL enforce B3 authentication,
contract input validation (rejecting raw substrate IDs), canonical topology
binding, and OpenFGA `household.energy.solar.read` authorization strictly
BEFORE any upstream Gridwise read.

#### Scenario: Authentication failures, authorization denials, and PDP outages execute strictly zero upstream Gridwise reads

- **GIVEN** the governed control plane wired to `CountingSolarGenerationSubstrateReader`
  and loopback `FakeGridwiseServer`
- **WHEN** callers submit unauthenticated (`401`), expired (`401`),
  unauthorized neighbor (`403`), undelegated autonomous agent (`403`), raw
  substrate ID (`400`), or OpenFGA-unavailable (`503`) requests to
  `GET /v1/energy/solar/{meterId}/state`
- **THEN** the control plane fails closed with aligned RFC 9457 `ProblemDetails`
  and causal audit events while performing strictly `0` upstream Gridwise
  reads, and healthy reads never expose `home_w`, `battery_w`, `soc_pct`,
  `reserve_pct`, `grid_export`, or bearer tokens in responses, logs, or audit
  records

### Requirement: Versioned Profile Evolution (`v1.1.0`), Non-Actuating Refusals, and Dual-Domain Interactive CLI

`profiles/household/home-status/v1.0.0.json` SHALL remain byte-identically
untouched and SHALL continue refusing solar generation queries with `0` SDK
calls; `profiles/household/home-status/v1.1.0.json` SHALL grant strictly
`["garage.getDoorState", "energy.getSolarGeneration"]` (`R0`, `model_route: "none"`,
`fallback: "refuse"`), enabling `HomeStatusAgent` and the Layer 99 pure client
`@secure-home/web` interactive CLI (`pnpm run demo:home-status` and
`--solar-walkthrough`) to answer BOTH `"Is my garage closed?"` and
`"How much solar am I generating right now?"` over real loopback HTTP while
refusing battery/solar actuation and household load/circuit/utility questions
with `refused_ungranted` and strictly `0` SDK/HTTP/Gridwise calls.

#### Scenario: Interactive CLI answers both garage and solar questions in one session and refuses actuation with zero upstream calls

- **GIVEN** `pnpm run demo:home-status -- --solar-walkthrough` spawning
  `offline-scenario-server.js` with both `FakeHomeAssistantServer` and
  `FakeGridwiseServer` on loopback
- **WHEN** selecting `home-status` (`v1.1.0`), querying garage door status,
  traversing all solar scenarios (`solar-generating`, `solar-zero`,
  `solar-missing`, `solar-stale`, `solar-future-skew`, `solar-unavailable`,
  `solar-authz-denied`, `solar-malformed`), and submitting battery/solar
  control and household load prompts
- **THEN** garage and fresh/zero/stale/unknown/unavailable/denied solar
  outcomes render accurately without fabricating `0 W`, actuation and
  out-of-scope energy prompts return `refused_ungranted` with `0` upstream
  reads, `ZeroActuationHA=true`, `ZeroActuationGridwise=true`,
  `ZeroLeakage=true`, and exit code `0`
