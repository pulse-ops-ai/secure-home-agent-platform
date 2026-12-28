# Garage-Door State Normalization & Topology Integration

## Purpose

Defines the observable topology-integration, canonical state normalization,
non-leakage provenance, deterministic non-hallucinating wording, opt-in
boundary wiring, and offline demonstration requirements for GitHub Issue #31 in
`services/control-plane/src/household-state/`.

---

## ADDED Requirements

### Requirement: Topology-Backed Read-Only Garage-Door Resolution and Normalization

The household-state module SHALL compose `HouseholdTopologyResolver` and a
narrow read-only `GarageDoorSubstrateReader` interface (directly satisfied by
`ReadOnlyHomeAssistantClient`) without duplicating resolver, normalizer, or
WebSocket logic, resolving caller references strictly against
`capability:garage_door` and evaluating all `capability:garage_door` entities
bound to the resolved garage door device together.

#### Scenario: Single-garage reference resolves deterministically and validates canonical contract output

- **GIVEN** `SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY` and a connected `ReadOnlyHomeAssistantClient` holding agreeing fresh `closed` cover and `off` contact readings
- **WHEN** `GarageDoorStateService.readByReference("garage door")` or `readById("door:garage-main")` executes
- **THEN** it returns `kind: "state"` with a `HouseholdStateContract`-valid envelope containing `outcome: "known"`, `value.position: "closed"`, and `freshness.status: "fresh"`
- **AND** it preserves canonical entity provenance (`entity:garage-main-cover`, `entity:garage-main-contact`) without leaking raw Home Assistant entity IDs anywhere in the serialized result

#### Scenario: Multi-garage ambiguous reference fails closed with canonical candidates and RFC 9457 ProblemDetails

- **GIVEN** `MULTI_GARAGE_HOUSEHOLD_TOPOLOGY` declaring `door:garage-left` and `door:garage-right` with shared alias `"garage door"`
- **WHEN** `readByReference("garage door")` executes
- **THEN** it returns `kind: "topology_ambiguous"` listing both canonical door candidates (`door:garage-left`, `door:garage-right`) without arbitrary selection
- **AND** it attaches a `validation.invalid_input` RFC 9457 `ProblemDetails` and omits raw substrate entity IDs from every candidate and message

#### Scenario: Unknown, out-of-scope, wrong-capability, or raw-substrate queries return structured not_found

- **GIVEN** `SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY`
- **WHEN** `readByReference` is called with an unknown label, mismatched area, non-garage-door device (`"front lock"`), or raw substrate ID (`"cover.main_garage_door"`)
- **THEN** it returns `kind: "not_found"` with a uniform non-disclosing `resource.not_found` RFC 9457 `ProblemDetails` (`PUBLIC_RESOURCE_NOT_FOUND_DETAIL`)
- **AND** it does not disclose out-of-scope resource existence or echo raw Home Assistant substrate IDs in user-facing error details or answer text

#### Scenario: Non-garage-door sibling entities do not corrupt garage-door reconciliation

- **GIVEN** a garage-door device that also binds a `capability:lighting` courtesy lamp entity alongside its `capability:garage_door` cover and contact entities
- **WHEN** `readByReference("garage door")` executes
- **THEN** only `capability:garage_door` entities participate in garage-door state reconciliation

### Requirement: Dual-Sensor Transitional and Partial Confirmation With Fail-Closed Contradictions

Multi-sensor garage-door reconciliation SHALL preserve exact transitional or
partial cover positions (`opening`, `closing`, `stopped_or_partial`) when all
companion `binary_sensor` garage-door contact sensors independently confirm
`on` (not-closed), while failing closed to `ambiguous` on every contradiction,
missing companion sensor, or future-skewed observation.

#### Scenario: Transitional or partial cover paired with open contact sensor yields known non-closed position

- **GIVEN** a garage door device with `cover.main_garage_door` reporting `opening`, `closing`, or `open` with `current_position: 45` and `binary_sensor.main_garage_door_contact` reporting `on`
- **WHEN** `readByReference("garage door")` executes
- **THEN** it returns `outcome: "known"` with exact position `opening`, `closing`, or `stopped_or_partial` and conservative oldest-observation freshness

#### Scenario: Contradictory, missing, offline, or future-skewed companion sensors never confirm closed

- **GIVEN** `cover.main_garage_door` reporting `closed` while `binary_sensor.main_garage_door_contact` is absent, reporting `on`, reporting `unavailable`, or reporting a future-skewed timestamp beyond `maxFutureSkewSeconds`
- **WHEN** `readByReference("garage door")` executes
- **THEN** a physical contradiction (`closed` vs `on`) returns `outcome: "ambiguous"` (`conflicting_sources`) with strictly physical `GarageDoorKnownPosition` candidates (`["open", "closed"]`), a missing/unknown/future-skewed companion returns `outcome: "unknown"` (`sensor_indeterminate`), and an offline companion returns `outcome: "unavailable"` (`device_offline`)
- **AND** `answer.confirmedClosed` is `false` and every state outcome validates against `v2.0.0` `GarageDoorStateResourceResponse`

### Requirement: Deterministic Non-Hallucinating Agent Wording

`formatDeterministicGarageDoorAnswer` SHALL set `confirmedClosed: true` ONLY
when `outcome === "known"`, `value.position === "closed"`, and
`freshness.status === "fresh"`, and SHALL explicitly disclose staleness, exact
non-closed position, unknown/unavailable/ambiguous posture, unavailable
dependencies, or disambiguation candidates for every other outcome.

#### Scenario: Every non-fresh-closed outcome refuses to confirm closed

- **GIVEN** outcomes covering stale `closed`, `open`, `opening`, `closing`, `stopped_or_partial`, `unknown` (with historical `last_known_observed_at`), `unavailable` (with dependency name), `ambiguous` (with conflicting candidates), `topology_ambiguous`, and `not_found`
- **WHEN** `formatDeterministicGarageDoorAnswer` formats each outcome
- **THEN** `confirmedClosed` is strictly `false` in every case
- **AND** `stale` closed explicitly discloses staleness and `observed_at`, `open`/`opening`/`closing`/`stopped_or_partial` state NOT closed with the exact position, `unknown`/`unavailable` refuse to infer closure from historical timestamps, and `ambiguous`/`topology_ambiguous` list conflicting candidates without guessing

### Requirement: Opt-In Boundary Wiring Preserving Unconfigured Offline Bootstrap

`HouseholdStateModule` SHALL preserve `UnconfiguredHouseholdStateBoundary` as
the default control-plane bootstrap provider and SHALL expose opt-in
`HouseholdStateModule.forLiveAdapter(...)` binding
`TopologyBackedHouseholdStateBoundary` behind
`CONTROL_PLANE_TOKENS.householdStateBoundary`.

#### Scenario: Default HouseholdStateModule remains unconfigured while opt-in forLiveAdapter wires the topology-backed boundary

- **GIVEN** two NestJS application contexts — one importing default `HouseholdStateModule` and one importing `HouseholdStateModule.forLiveAdapter(...)`
- **WHEN** `CONTROL_PLANE_TOKENS.householdStateBoundary` is resolved from each container
- **THEN** the default container resolves `UnconfiguredHouseholdStateBoundary` (`configured: false`, `mode: "unconfigured_placeholder"`)
- **AND** the opt-in container resolves `TopologyBackedHouseholdStateBoundary` (`configured: true`, `mode: "topology_backed_readonly"`) compatible with `HealthService`

### Requirement: Self-Contained Executable Offline Demonstration

The control plane SHALL provide a side-effect-free importable and directly
executable offline demonstration (`garage-state-demo.ts`, built to
`dist/household-state/garage-state-demo.js`) using a loopback
`FakeHomeAssistantServer` and ephemeral synthetic `HomeAssistantCredentialBox`
that verifies all 12 required garage-door scenarios with zero external network
calls, zero `console.*` usage, zero actuation frames, zero substrate ID leakage,
and zero credential leakage.

#### Scenario: Built offline demonstration executes cleanly with exit code 0 and verifies all invariants

- **GIVEN** the built control-plane artifact `dist/household-state/garage-state-demo.js`
- **WHEN** executed directly in default human-readable mode or `--json` mode
- **THEN** it completes cleanly with exit code `0`, empty `stderr`, and zero leaked handles
- **AND** all 15 scenario checks pass with `allValidV2Responses: true`, `zeroActuationCommands: true`, `zeroSubstrateLeakage: true`, and `zeroCredentialLeakage: true`
