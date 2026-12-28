# Design: home-assistant-readonly-client

## Context

This design implements GitHub Issue #29 (*Offline read-only Home Assistant
TypeScript client*) inside `services/control-plane/src/home-assistant/` under
accepted ADRs 0001, 0004, 0005, 0009, 0012, and 0022.

## Goals

- Deliver an offline-verifiable, strictly read-only Home Assistant WebSocket
  client confined to `services/control-plane/src/home-assistant/`.
- Guarantee zero actuation capability at both compile time and runtime.
- Support non-admin Home Assistant accounts via
  `config/entity_registry/list_for_display`, `config/device_registry/list`, and
  `config/area_registry/list`.
- Guarantee zero credential leakage across logs, thrown errors, serialization,
  health snapshots, and normalized household state outputs while keeping U10
  strategy-neutral.
- Normalize Home Assistant garage-door states and connection health into
  validated `@secure-home/contracts` `GarageDoorStateOutcome` values with
  orthogonal `fresh`/`stale` freshness and `@secure-home/errors` helpers.
- Introduce zero new external npm dependencies and zero new workspace packages
  or `tsconfig*.json` files.

## Non-Goals

- Connecting to a live Home Assistant instance or wiring Home Assistant into
  default `ControlPlaneModule` bootstrap (gated on U10 and Issue #15).
- Supporting any actuation, service call, event firing, or script execution.
- Modifying `UnconfiguredHouseholdStateBoundary` or `services/control-plane/src/topology/`.
- Selecting a live Home Assistant credential provisioning mechanism (U10).

## Proposed Architecture

```text
services/control-plane/src/home-assistant/
  ├── credential.ts         HomeAssistantCredentialBox, HomeAssistantTokenProvider,
  │                         strict ws/wss URL & config Zod validation, text scrubber
  ├── protocol.ts           Closed 7-command read-only allowlist, wire-level runtime
  │                         guard, inbound frame + non-admin registry Zod parsers
  ├── normalizer.ts         Pure HA -> GarageDoorStateOutcome normalizer + freshness
  │                         + @secure-home/errors warning/ProblemDetails mappers
  ├── client.ts             ReadOnlyHomeAssistantClient (Node 24 global WebSocket,
  │                         handshake, subscribe-before-snapshot sync, heartbeat,
  │                         bounded exponential-backoff reconnect, clean close)
  ├── fake-server.ts        Zero-dependency RFC 6455 synthetic HA server fixture
  │                         (node:http + node:crypto) for offline testing
  ├── index.ts              Bounded production exports (excludes test fixture)
  ├── home-assistant.test.ts  End-to-end synthetic WS, compile/runtime read-only,
  │                           and credential zero-leak regression tests
  ├── normalizer.test.ts    Exhaustive garage-door normalization & freshness tests
  └── README.md             Module boundary, allowlist, and U10 gate documentation
```

### Trust and Authority Boundaries

- **Placement (ADR-0004, `packages/README.md`):** Home Assistant client code and
  credentials are confined strictly to `services/control-plane/src/home-assistant/`.
  `services/control-plane` (deployable layer 99) imports inward from
  `@secure-home/contracts` (layer 1), `@secure-home/errors` (layer 2), and
  `@secure-home/logging` (layer 4). Nothing outside `services/control-plane`
  imports the service or its Home Assistant module.
- **Wire-Egress Choke Point:** Every outbound message routes through a single
  private `#sendValidatedFrame()` method that validates the structured object
  via `assertReadOnlyOutboundMessage()` AND re-validates the exact serialized
  JSON string via `assertReadOnlyOutboundFrame()` immediately prior to
  `socket.send(...)`.
- **Credential Custody (U10-Neutral):** `HomeAssistantCredentialBox` stores its
  token in an ES private field (`#token`) and custom providers are wrapped
  behind a private `#provider` slot. Neither exposes enumerable keys or raw
  strings on `toString`, `toJSON`, `Symbol.toPrimitive`, or `util.inspect`.
  Errors thrown during token retrieval or send are scrubbed through
  `sanitizeHomeAssistantText()` and thrown outside the raw `catch` binding so
  no raw cause chain can carry a secret.

## Decisions

### D1: Confine client inside `services/control-plane/src/home-assistant/`

- **Decision:** Implement as an internal module under `services/control-plane`
  rather than creating a new workspace package.
- **Rationale:** `packages/README.md` restricts Home Assistant clients and
  credentials exclusively to `services/control-plane/`, Issue #29 AC #4 requires
  the client be usable only by the governed control-plane integration module,
  and `tests/test_ts7_language_compatibility.py` freezes the exact tracked set
  of `tsconfig*.json` files and `tsc` package scripts.

### D2: Zero external dependencies using Node 24 built-in `WebSocket` and `node:http` RFC 6455 fixture

- **Decision:** Default `ReadOnlyHomeAssistantClient` to Node 24's built-in
  global `WebSocket` behind an injectable `HaWebSocketFactory`, and implement
  `FakeHomeAssistantServer` directly on `node:http` + `node:crypto`.
- **Rationale:** Zero supply-chain expansion, preserves `architecture.test.ts`
  prohibition on third-party `home-assistant`/`hass` packages, and tests real
  RFC 6455 loopback WebSocket framing rather than only in-memory mocks.

### D3: Subscribe to `state_changed` before initial `get_states` snapshot

- **Decision:** During connect/reconnect sync, send `subscribe_events`
  (`state_changed`) first while buffering incoming events, then execute
  `get_states`, apply the snapshot, and replay buffered events.
- **Rationale:** Eliminates the classic missed-update race between snapshot
  retrieval and subscription activation.

### D4: Non-admin-safe `config/entity_registry/list_for_display` support

- **Decision:** Allowlist `config/entity_registry/list_for_display` (and forbid
  admin-only `config/entity_registry/list`), parsing Home Assistant Core's
  compact `{ entity_categories, entities: [{ ei, di, ai, en, pl, ec, hb, lb }] }`
  wire shape into normalized `HaEntityRegistryDisplayEntry` records.
- **Rationale:** Enables a dedicated minimally-privileged non-admin Home
  Assistant user under future U10 decisions.

## Decision Tables

### Connection State × Garage Door Read Outcome

| Connection State | Cached Readings | Result Outcome | Reason Code | Unavailable Dependency |
|---|---|---|---|---|
| `disconnected` / `connecting` / `authenticating` / `reconnecting` | Any | `unavailable` | `dependency_unreachable` | `home-assistant-readonly-adapter` |
| `auth_failed` / `closed` | Any | `unavailable` | `adapter_unavailable` | `home-assistant-readonly-adapter` |
| `connected` | None (`[]`) | `unknown` | `never_observed` | — |
| `connected` | Single `unavailable` | `unavailable` | `device_offline` | `home-assistant-readonly-adapter` |
| `connected` | Single `unknown` | `unknown` | `sensor_indeterminate` | — |
| `connected` | Observation timestamp exceeding `now + maxFutureSkewSeconds` | `unknown` | `sensor_indeterminate` | — |
| `connected` | Unmapped state or domain | `unknown` | `unmapped_source_state` | — |
| `connected` | `stopped` or `current_position` in `1..99` | `known` (`stopped_or_partial`) | — | — |
| `connected` | State vs `current_position` contradiction (`open`+`0` or `closed`+`100`) | `ambiguous` | `partial_transition_conflict` | — |
| `connected` | Multiple sensors agreeing on physical position | `known` (oldest `observed_at` freshness) | — | — |
| `connected` | Multiple sensors disagreeing (including `closed` vs `unavailable`) | `ambiguous` | `conflicting_sensors` | — |

### Auth Failure vs Transient Disconnect

| Event | Next State | Reconnect Scheduled? |
|---|---|---|
| `auth_invalid` on initial connect | `auth_failed` | No (fail closed) |
| `auth_invalid` on reconnect attempt | `auth_failed` | No (fail closed) |
| Unexpected socket drop while `connected` (`autoReconnect: true`) | `reconnecting` | Yes (bounded exponential backoff up to `reconnectMaxDelayMs` / `reconnectMaxAttempts`) |
| Heartbeat `ping` timeout while `connected` | `reconnecting` | Yes (bounded exponential backoff) |
| `close()` called in any state | `closed` | No (all timers cancelled) |

## Deferred Behavior

- Live Home Assistant connection wiring and credential provisioning → gated on
  U10 and Issue #15.
- Household topology repository/projection mapping HA registries into platform
  resources → parallel track (`services/control-plane/src/topology/`).
- Read-only HTTP endpoint wiring (`GetGarageDoorState`) → Issue #35 / subsequent
  control-plane vertical slice.
