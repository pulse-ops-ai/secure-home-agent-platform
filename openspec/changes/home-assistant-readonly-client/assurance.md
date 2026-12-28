# Assurance Plan: home-assistant-readonly-client

## Purpose

Defines the invariants, state-space coverage, proof obligations, and
verification strategy proving that `home-assistant-readonly-client` (Issue #29)
enforces strict read-only protocol safety, zero credential leakage, accurate
canonical state normalization, and clean offline isolation.

---

## Risk Classification

**Risk:** `high`

### Rationale

Although this module executes strictly offline in this landing (not wired into
control-plane bootstrap and holding no live credentials), it implements the
credential-bearing Home Assistant WebSocket transport boundary (B6) and
normalizes safety-relevant garage-door physical state (`closed` vs `open` /
`stopped_or_partial` / `unknown` / `unavailable` / `ambiguous`). A bug here
could enable unintended actuation, leak bearer credentials into logs/errors, or
misreport an unknown/partial door as `closed`.

## Critical Invariants

| ID | Invariant | Class |
|---|---|---|
| HA-INV-001 | Outbound WebSocket frames are restricted at compile time and runtime (including wire-level check before `socket.send`) to the closed 7-command non-admin read-only allowlist (`auth`, `ping`, `get_states`, `subscribe_events[state_changed]`, `config/entity_registry/list_for_display`, `config/device_registry/list`, `config/area_registry/list`); zero actuation APIs exist. | security / trust |
| HA-INV-002 | Credentials are accepted only via opaque `HomeAssistantCredentialBox` / `HomeAssistantTokenProvider` (raw strings and URL-embedded credentials/query params rejected) and never appear in logs, thrown error messages/causes, serialization, health snapshots, or normalized outputs. | security |
| HA-INV-003 | `auth_invalid` transitions to `auth_failed` and fails closed without scheduling reconnect loops. | security / behavior |
| HA-INV-004 | Normalized `GarageDoorStateOutcome` always validates against `@secure-home/contracts`, never exposes raw Home Assistant entity IDs, and never collapses `unknown`, `unavailable`, `stopped_or_partial`, or `ambiguous` into `closed`. | data-integrity / trust |
| HA-INV-005 | Freshness (`fresh` vs `stale`) remains strictly orthogonal to `known` vs `unknown`/`unavailable`, using conservative oldest `observed_at` when reconciling agreeing multi-sensor readings. | data-integrity |
| HA-INV-006 | Transient disconnects and heartbeat timeouts transition health to unhealthy (`reconnecting`), report `unavailable` naming `home-assistant-readonly-adapter` with preserved `last_known_observed_at`, and automatically reconnect with bounded exponential backoff, resubscribing and refreshing states. | behavior |
| HA-INV-007 | `close()` is idempotent, cancels all timers and pending requests, closes sockets cleanly, and leaves zero leaked handles. | behavior |
| HA-INV-008 | Module remains isolated to `services/control-plane/src/home-assistant/`, adds zero external dependencies or `tsconfig*.json` files, preserves default unconfigured control-plane startup, and respects ADR-0012 inward-only layering. | architecture / compatibility |

## State-Space Model

| Dimension | Values |
|---|---|
| Connection lifecycle | `disconnected` / `connecting` / `authenticating` / `connected` / `reconnecting` / `auth_failed` / `closed` |
| Outbound frame type | 7 allowlisted read-only commands / forbidden actuation (`call_service`, `fire_event`, `execute_script`) / admin-only (`config/entity_registry/list`) / unscoped or non-`state_changed` `subscribe_events` / extra properties |
| Credential input | `HomeAssistantCredentialBox` / custom `HomeAssistantTokenProvider` / throwing provider / raw string (rejected) / URL userinfo or query string (rejected) |
| HA cover state & position | `open`, `closed`, `opening`, `closing`, `stopped`, `current_position` `0` / `1..99` / `100` / out-of-range, `unknown`, `unavailable`, unmapped |
| Sensor cardinality | 0 readings / 1 reading / 2+ agreeing sensors / 2+ conflicting sensors |
| Freshness clock | `age <= maxAgeSeconds` within `maxFutureSkewSeconds` (`fresh`) / `age > maxAgeSeconds` (`stale`) / `observedAt > now + maxFutureSkewSeconds` (`stale` in freshness helper; `unknown` / `sensor_indeterminate` in normalizer) |

## Decision Tables

See `design.md` § Decision Tables for connection × reading normalization and
auth-failure vs transient-disconnect handling. No undecidable or conflicting
state maps to `known` `closed`.

## Cross-Requirement Interactions

- **Reconnect + Normalization:** During a transient disconnect, cached states
  remain in memory for `last_known_observed_at`, yet `readGarageDoorState` must
  immediately return `outcome: "unavailable"` rather than serving cached `known`
  state while the adapter is not `connected`.
- **Auth Failure + Logger + Error Scrubbing:** A failing custom token provider
  or rejected `auth_invalid` message must neither leak secrets into `error.cause`
  or Winston logs nor trigger background reconnect timers.
- **Partial Position + Multi-Sensor Reconciliation:** A `cover` with
  `state: "open"` and `current_position: 42` normalizes to `stopped_or_partial`,
  which then conflicts with a companion reed sensor reporting `off` (`closed`),
  yielding `ambiguous` rather than silently trusting either sensor.

## Proof Obligations

| Invariant | Proof Class | Verification Target |
|---|---|---|
| HA-INV-001 (read-only allowlist) | compile-time type test + runtime hostile fixture + wire capture | `services/control-plane/src/home-assistant/home-assistant.test.ts` |
| HA-INV-002 (credential zero-leak) | adversarial sentinel regression across logs/errors/inspect/JSON | `services/control-plane/src/home-assistant/home-assistant.test.ts` |
| HA-INV-003 (fail-closed `auth_invalid`) | synthetic RFC 6455 integration test (initial + reconnect revocation) | `services/control-plane/src/home-assistant/home-assistant.test.ts` |
| HA-INV-004 & HA-INV-005 (normalization & freshness) | exhaustive deterministic + contract schema validation tests | `services/control-plane/src/home-assistant/normalizer.test.ts` |
| HA-INV-006 & HA-INV-007 (reconnect, heartbeat, close) | synthetic RFC 6455 WebSocket integration tests | `services/control-plane/src/home-assistant/home-assistant.test.ts` |
| HA-INV-008 (isolation, zero deps, TS7 baseline) | architecture tests + workspace/import/TS7/secret-scan gates | `services/control-plane/src/architecture.test.ts`, `packages/contracts/src/conformance/inertness.test.ts`, repository gates |

## Property Tests

`not_applicable` — the Home Assistant read-only protocol allowlist, connection
state machine, and 7-state garage-door normalization domain are finite, small
enumerations covered exhaustively by deterministic boundary, hostile, and
real-loopback RFC 6455 integration tests.

## Hostile Corpus

- Outbound attempts: `call_service`, `fire_event`, `execute_script`,
  `config/entity_registry/list`, `config/entity_registry/update`,
  `subscribe_events` with missing/`*`/`call_service` `event_type`, extra keys,
  invalid IDs (`0`, `-1`), malformed JSON.
- Credential/URL attacks: raw string credential, `ws://user:secret@host`,
  `ws://host?access=secret`, `ws://host#secret`, `http://` / `https://`,
  control characters in token, provider throwing an error containing sentinel.
- State hazards: `open` + `current_position: 45`, `closed` + `current_position: 12`,
  `closed` + `current_position: 100`, `current_position: 150`, `jammed`,
  `closed` + companion `unavailable`, naive non-UTC timestamps.
- Transport faults: abrupt server drop, ignored `ping` frames, mid-session token
  revocation, HA `COMMAND_REJECTED` (`unauthorized`) response.

## Mutation Targets

Removing the wire-level `assertReadOnlyOutboundFrame` check, widening
`subscribe_events` to allow missing `event_type`, removing `HomeAssistantCredentialBox`
redaction hooks, allowing reconnect after `auth_invalid`, or collapsing
`stopped_or_partial`/`unknown`/`unavailable` to `closed` must immediately fail
the corresponding tests.

## Traceability Plan

| Requirement | Landing | Task IDs | Proving Test |
|---|---|---|---|
| Closed Read-Only Outbound Command Allowlist | PR-1 | T2, T5 | `home-assistant.test.ts`, `architecture.test.ts` |
| Opaque Credential Isolation and Zero Leakage | PR-1 | T1, T5 | `home-assistant.test.ts` |
| Synthetic WebSocket Lifecycle, Resilience, and Clean Teardown | PR-1 | T4, T5 | `home-assistant.test.ts` |
| Canonical Garage-Door State Normalization and Orthogonal Freshness | PR-1 | T3, T5 | `normalizer.test.ts`, `home-assistant.test.ts` |
| Control-Plane Boundary Isolation and Offline Bootstrap Posture | PR-1 | T1, T6 | `architecture.test.ts`, `inertness.test.ts`, repo gates |

## Landing Plan

- Single atomic PR (`PR-1`, branch `feat/home-assistant-readonly-client`)
  implementing Issue #29 offline inside `services/control-plane/src/home-assistant/`.
- Authority posture: **inert regarding live household execution** — zero live
  Home Assistant connections, zero credentials loaded at boot, and
  `UnconfiguredHouseholdStateBoundary` unchanged.

## Review Plan

- Full local build, Oxlint, TS7 typecheck, Vitest suites across `contracts`,
  `errors`, `logging`, and `control-plane`.
- Structural, dependency, import-direction, formatting, secret-scan, and TS7
  compiler-surface compatibility gates.
- Independent code review prior to push/PR creation.

## Rollout and Rollback

`not_applicable` — offline library module inside `services/control-plane` not
activated on default startup; rollback is reverting the branch commit.

## Assurance Completeness

- Unresolved state-model questions: none for Issue #29 offline scope.
- Requirements lacking proof: none.
- Scenarios intentionally deferred: live HA activation (U10 / Issue #15),
  topology projection (Track 2), HTTP route exposure (Issue #35).
- Design assumptions requiring human confirmation: none; U10 remains open.
