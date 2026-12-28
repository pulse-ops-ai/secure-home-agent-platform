# Control-Plane Read-Only Home Assistant Client (`src/home-assistant/`)

Offline, strictly read-only Home Assistant WebSocket API client and canonical
state normalizer implementing GitHub Issue #29 inside the governed
`services/control-plane` integration boundary.

> **Live usage status: offline-only until U10 and Issue #15.**
> This module is **not** auto-wired into `ControlPlaneModule` bootstrap, reads
> zero environment variables, and initiates zero network connections by default.
> Default control-plane startup retains `UnconfiguredHouseholdStateBoundary`
> until [U10](../../../../docs/architecture/unresolved-decisions.md#u10)
> (Home Assistant credential strategy) is resolved by ADR and live household
> integration (Issue #15) is authorized.

## Non-Admin Read-Only Protocol Allowlist

Every outbound WebSocket frame is restricted at compile time and validated at
runtime (including a wire-level check immediately before `socket.send(...)`)
to this closed set of 7 Home Assistant WebSocket commands:

| Command | Purpose | Non-Admin HA Compatible |
|---|---|---|
| `auth` | WebSocket authentication handshake | Yes |
| `ping` | Heartbeat / connection liveness probe | Yes |
| `get_states` | Initial and on-demand entity state snapshot | Yes |
| `subscribe_events` (`event_type: "state_changed"` only) | Live entity state change stream | Yes |
| `config/entity_registry/list_for_display` | Entity registry metadata for display (compact HA Core schema) | Yes (unlike admin-only `config/entity_registry/list`) |
| `config/device_registry/list` | Device registry metadata | Yes |
| `config/area_registry/list` | Area registry metadata | Yes |

No actuation, service call, script execution, event firing, or generic raw
command-sending API exists anywhere in this module.

## Credential Isolation Guarantees

- Credentials are accepted strictly through `HomeAssistantCredentialBox` or the
  `HomeAssistantTokenProvider` interface — raw string credentials are rejected
  at compile time and runtime.
- `HomeAssistantCredentialBox` stores its secret in a private ES `#token` slot
  and returns `"[REDACTED]"` from `toString()`, `toJSON()`,
  `[Symbol.toPrimitive]()`, and `[Symbol.for('nodejs.util.inspect.custom')]()`.
- WebSocket URLs containing embedded userinfo, query parameters, or fragments
  are rejected at configuration validation time.
- Credentials never appear in structured logs, thrown error messages/causes,
  health snapshots, or normalized `@secure-home/contracts` state outcomes.
- Invalid credentials (`auth_invalid`) transition the client to `auth_failed`
  and fail closed without reconnect loops.

## State Normalization Guarantees

`normalizeGarageDoorState` maps Home Assistant `cover.*` (and
`binary_sensor.*` with `device_class: "garage_door"`) readings into validated
`@secure-home/contracts` `GarageDoorStateOutcome` values while preserving:

- `known` with orthogonal `fresh` / `stale` freshness (`observed_at`,
  `received_at`, `max_age_seconds`) — `stale` never collapses into `unknown` or
  `unavailable`.
- Future-dated observation timestamps exceeding allowable clock skew
  (`maxFutureSkewSeconds`, default `5`s, bounded `0..60`s) fail closed as
  `stale` in `computeStateFreshnessStatus` and as `unknown`
  (`sensor_indeterminate`) in `normalizeGarageDoorState` — never producing an
  unjustified fresh `closed` or `open` result, and never polluting
  `last_known_observed_at`.
- Monotonic client cache ordering drops strictly older live `state_changed`
  updates and deletions, tracks bounded deletion tombstones to prevent
  pre-deletion events or delayed `refreshStates()` snapshots from resurrecting
  deleted entities or clobbering newer live events, and allows valid
  current-time readings to supersede future-skewed entries immediately.
- `stopped_or_partial` for `stopped` covers and partial `current_position`
  (`1..99`) — never collapsed into `closed`.
- `unknown` (`never_observed`, `sensor_indeterminate`, `unmapped_source_state`).
- `unavailable` (`dependency_unreachable`, `adapter_unavailable`,
  `device_offline`) explicitly naming `home-assistant-readonly-adapter`.
- `ambiguous` (`conflicting_sources`, `partial_transition_conflict`) carrying
  only distinct physical `GarageDoorKnownPosition` candidates whenever multiple
  sensors or state/position attributes report conflicting physical positions
  (while missing/unknown/skewed companions reconcile to `unknown` /
  `sensor_indeterminate` and offline companions reconcile to `unavailable` /
  `device_offline`).

## Files

| File | Responsibility |
|---|---|
| `credential.ts` | `HomeAssistantCredentialBox`, `HomeAssistantTokenProvider`, strict URL/config Zod validation, text sanitization |
| `protocol.ts` | Closed read-only command allowlist, `assertReadOnlyOutboundMessage`, wire guard, inbound frame & registry Zod parsers |
| `normalizer.ts` | Pure normalization into `@secure-home/contracts` `GarageDoorStateOutcome` + `@secure-home/errors` warning/problem mappers |
| `client.ts` | `ReadOnlyHomeAssistantClient` lifecycle, handshake, microsecond-ordered state cache, non-admin registry reads, heartbeat, bounded reconnect |
| `registry-bridge.ts` | Lossless `toSubstrateRegistrySnapshot()` bridge from `HaRegistrySnapshot` to validated `SubstrateRegistrySnapshot` for `detectTopologyDrift()` |
| `fake-server.ts` | Self-contained zero-dependency RFC 6455 synthetic HA WebSocket server fixture (`node:http` + `node:crypto`) |
| `index.ts` | Bounded production module exports (excludes test fixture) |
