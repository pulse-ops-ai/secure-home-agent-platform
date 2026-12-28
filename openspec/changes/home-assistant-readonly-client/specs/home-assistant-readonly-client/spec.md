# Home Assistant Read-Only Client

## Purpose

Defines the observable protocol-restriction, credential-isolation, connection
lifecycle, non-admin registry read, and canonical garage-door state
normalization requirements for the offline read-only Home Assistant TypeScript
client in `services/control-plane/src/home-assistant/` (GitHub Issue #29).

---

## ADDED Requirements

### Requirement: Closed Read-Only Outbound Command Allowlist

The Home Assistant client module SHALL restrict all outbound WebSocket messages
at both compile time and runtime to the closed set of 7 non-admin-safe read-only
commands: `auth`, `ping`, `get_states`, `subscribe_events` (with explicit
`event_type: "state_changed"` only), `config/entity_registry/list_for_display`,
`config/device_registry/list`, and `config/area_registry/list`, and SHALL expose
zero actuation, service-call, event-firing, script-execution, or raw-send APIs.

#### Scenario: Allowlisted read-only commands pass validation and wire transmission

- **GIVEN** a `ReadOnlyHomeAssistantClient` connected to a synthetic Home Assistant server
- **WHEN** the client authenticates, subscribes to `state_changed`, snapshots states, reads entity/device/area registries, and sends `ping`
- **THEN** every frame transmitted on the wire belongs strictly to the closed 7-command allowlist
- **AND** entity registry reads use `config/entity_registry/list_for_display` rather than admin-only `config/entity_registry/list`

#### Scenario: Actuation, admin-only, wildcard subscription, or extra-property frames are rejected

- **GIVEN** an outbound payload attempting `call_service`, `fire_event`, `execute_script`, `config/entity_registry/list`, `subscribe_events` without `event_type: "state_changed"`, or unexpected extra properties
- **WHEN** `assertReadOnlyOutboundMessage` or `assertReadOnlyOutboundFrame` evaluates the payload
- **THEN** it throws `ReadOnlyProtocolViolationError`
- **AND** the thrown error message does not echo credentials or raw payload values

### Requirement: Opaque Credential Isolation and Zero Leakage

The Home Assistant client module SHALL accept credentials exclusively via
`HomeAssistantCredentialBox` or `HomeAssistantTokenProvider`, SHALL reject raw
string credentials and URL-embedded credentials or query parameters, and SHALL
never expose credential material in logs, thrown errors, serialization, health
snapshots, or normalized outputs.

#### Scenario: Credential box redacts itself across serialization and inspection

- **GIVEN** a `HomeAssistantCredentialBox` constructed with a synthetic bearer sentinel
- **WHEN** inspected with `Object.keys`, `Object.entries`, `JSON.stringify`, `String`, template coercion, or `util.inspect`
- **THEN** `Object.keys` and `Object.entries` are empty
- **AND** every string/JSON/inspect representation returns `"[REDACTED]"` (or redacted box label) without containing the sentinel

#### Scenario: Bearer sentinel never leaks across normal operation, auth failure, or provider errors

- **GIVEN** a `ReadOnlyHomeAssistantClient` wired to a capturing `@secure-home/logging` logger across successful connect, `auth_invalid`, and a throwing `HomeAssistantTokenProvider`
- **WHEN** logs, thrown error messages and causes, client serialization, health snapshots, and normalized state outcomes are inspected
- **THEN** none of the synthetic bearer sentinels appear in any output

### Requirement: Synthetic WebSocket Lifecycle, Resilience, and Clean Teardown

The `ReadOnlyHomeAssistantClient` SHALL execute the Home Assistant WebSocket
authentication handshake, synchronize initial states and live `state_changed`
events, read non-admin entity/device/area registries, fail closed on
`auth_invalid` without reconnect loops, automatically reconnect with bounded
exponential backoff after transient disconnects or heartbeat timeouts, and
provide idempotent `close()` teardown with zero leaked handles.

#### Scenario: Forced disconnect triggers unavailable reporting, bounded reconnect, state refresh, and resubscription

- **GIVEN** a connected `ReadOnlyHomeAssistantClient` caching a known `closed` garage door reading
- **WHEN** the server drops the connection, updates the garage door to `open`, and allows reconnection
- **THEN** while reconnecting, `readGarageDoorState` returns `outcome: "unavailable"` naming `home-assistant-readonly-adapter` and preserving `last_known_observed_at`
- **AND** after automatic reconnect, the client refreshes states (`open`) and continues receiving live `state_changed` pushes

#### Scenario: Invalid credentials fail closed without reconnect loops

- **GIVEN** a `ReadOnlyHomeAssistantClient` configured with `autoReconnect: true` and a token rejected by the server (`auth_invalid`)
- **WHEN** `connect()` executes
- **THEN** it throws `HomeAssistantAuthenticationError`, sets health state to `"auth_failed"` (`isHealthy: false`), and initiates zero subsequent reconnect attempts

#### Scenario: Monotonic ordering protects live updates, deletions, and in-flight refresh snapshots

- **GIVEN** a connected `ReadOnlyHomeAssistantClient` receiving live `state_changed` events and executing `refreshStates()` or reconnect snapshots
- **WHEN** out-of-order older `state_changed` updates, older `new_state: null` deletions, pre-deletion stale updates, or delayed `get_states` snapshots arrive
- **THEN** strictly older updates and deletions are ignored without mutating the cache, downgrading `last_known_observed_at`, or emitting regressive notifications
- **AND** bounded deletion tombstones prevent pre-deletion events and stale snapshots from resurrecting deleted entities until a strictly newer recreation arrives
- **AND** delayed `refreshStates()` or reconnect snapshots never overwrite newer live updates or prune entities created or updated during the `get_states` flight

### Requirement: Canonical Garage-Door State Normalization and Orthogonal Freshness

The normalizer SHALL map Home Assistant garage-door entity readings and
adapter connection health into validated `@secure-home/contracts`
`GarageDoorStateOutcome` values without leaking raw Home Assistant entity IDs,
keeping `known` (`fresh` | `stale`), `stopped_or_partial`, `unknown`,
`unavailable`, and `ambiguous` strictly distinct.

#### Scenario: Physical positions, partial openings, unknown, unavailable, and multi-sensor conflicts stay distinct

- **GIVEN** Home Assistant `cover.*` (and optional companion `binary_sensor.*` with `device_class: "garage_door"`) readings
- **WHEN** `normalizeGarageDoorState` evaluates `open`, `closed`, `opening`, `closing`, `stopped`, partial `current_position` (`1..99`), `unknown`, `unavailable`, unmapped strings, or conflicting sensor pairs
- **THEN** partial positions and `stopped` map to `known` with `position: "stopped_or_partial"` (never `"closed"`)
- **AND** `unknown` and unmapped states map to `outcome: "unknown"`, device/adapter unavailability maps to `outcome: "unavailable"` naming `home-assistant-readonly-adapter`, and conflicting sensors map to `outcome: "ambiguous"`
- **AND** every outcome passes `GarageDoorStateOutcome.parse(...)` and omits raw Home Assistant entity IDs

#### Scenario: Freshness degrades orthogonally from fresh to stale as injectable clock advances

- **GIVEN** a known `closed` reading observed at `T0` with `maxAgeSeconds: 60`
- **WHEN** the injectable clock advances past `T0 + 60s`
- **THEN** `normalizeGarageDoorState` still returns `outcome: "known"` and `value.position: "closed"` with `freshness.status: "stale"` and original `observed_at`
- **AND** `buildWarningsForGarageDoorOutcome` emits a `freshness.stale` warning

#### Scenario: Future-dated timestamps beyond allowable clock skew fail closed and recover on valid readings

- **GIVEN** a sensor observation with `observedAt` ahead of `now` by more than `maxFutureSkewSeconds` (default `5` seconds)
- **WHEN** `computeStateFreshnessStatus` and `normalizeGarageDoorState` evaluate the reading
- **THEN** `computeStateFreshnessStatus` returns `"stale"` (never `"fresh"`)
- **AND** `normalizeGarageDoorState` returns `outcome: "unknown"` with `reason_code: "sensor_indeterminate"` without polluting `last_known_observed_at`
- **AND** when a valid non-future reading subsequently arrives, `ReadOnlyHomeAssistantClient` supersedes the future-skewed cached entry and recovers to `outcome: "known"` with `freshness.status: "fresh"`

### Requirement: Control-Plane Boundary Isolation and Offline Bootstrap Posture

The read-only Home Assistant client SHALL remain isolated inside
`services/control-plane/src/home-assistant/`, SHALL NOT be imported by
`packages/` or `apps/`, SHALL NOT add third-party Home Assistant or `ws`
dependencies, and SHALL preserve default offline `UnconfiguredHouseholdStateBoundary`
control-plane bootstrap semantics.

#### Scenario: Default control-plane bootstrap stays offline and unconfigured

- **GIVEN** default control-plane startup configuration (`parseControlPlaneConfig({})`)
- **WHEN** `UnconfiguredHouseholdStateBoundary` handles a state read
- **THEN** it continues returning `outcome: "unavailable"` without contacting Home Assistant or requiring Home Assistant environment variables
