# Change Proposal: home-assistant-readonly-client

## Why

GitHub Issue #29 (*Implement offline read-only Home Assistant TypeScript client*)
advances the first household vertical slice (*"is my garage closed?"*) by
building the strictly read-only Home Assistant WebSocket integration module
inside `services/control-plane/src/home-assistant/`, verified entirely offline
against a synthetic RFC 6455 WebSocket server with zero live Home Assistant
connection, zero new external npm dependencies, and zero live credentials.

Today, `services/control-plane` contains only the bootstrap application shell
(#26) with `UnconfiguredHouseholdStateBoundary`, while `@secure-home/contracts`
and `@secure-home/errors` (#28) define canonical `GarageDoorStateOutcome`,
freshness, and RFC 9457 error contracts. Without an isolated, strictly read-only
Home Assistant client and state normalizer inside `services/control-plane`,
subsequent read-only household vertical slice work cannot consume Home Assistant
state streams or entity/device/area registries without risking actuation
exposure, admin-only command coupling, or credential leakage.

## Problem

- There is no Home Assistant WebSocket client in `services/control-plane` that
  implements authentication handshake, `get_states`, `subscribe_events`
  (`state_changed`), non-admin-safe registry reads, heartbeat monitoring, and
  bounded reconnect offline.
- There is no structural compile-time and runtime enforcement preventing
  outbound actuation commands (`call_service`, `fire_event`, `execute_script`),
  admin-only registry commands (`config/entity_registry/list`), or wildcard
  event subscriptions from crossing the Home Assistant WebSocket boundary.
- There is no pure normalizer mapping Home Assistant `cover.*` (and
  `binary_sensor.*` garage-door) states, partial positions, multi-sensor
  conflicts, freshness budgets, and connection health into canonical
  `@secure-home/contracts` `GarageDoorStateOutcome` values.
- There is no opaque credential container (`HomeAssistantCredentialBox` /
  `HomeAssistantTokenProvider`) proving zero credential leakage across logs,
  errors, serialization, and diagnostics while keeping U10 unresolved.

## Proposed Capability

Introduce an isolated, offline, strictly read-only Home Assistant TypeScript
WebSocket client and state normalizer in
`services/control-plane/src/home-assistant/`:

1. Opaque credential wrapper (`HomeAssistantCredentialBox` and
   `HomeAssistantTokenProvider`) plus strict Zod configuration validation
   rejecting raw string credentials, URL userinfo, query parameters, and
   non-WebSocket protocols.
2. Closed compile-time and runtime outbound command allowlist limited strictly
   to 7 non-admin-safe read-only Home Assistant WebSocket commands (`auth`,
   `ping`, `get_states`, `subscribe_events` for `state_changed` only,
   `config/entity_registry/list_for_display`, `config/device_registry/list`,
   `config/area_registry/list`).
3. Pure state normalization into validated `@secure-home/contracts`
   `GarageDoorStateOutcome` values preserving `known` (`fresh` | `stale`),
   `stopped_or_partial`, `unknown`, `unavailable`, and `ambiguous` strictly
   distinct, paired with `@secure-home/errors` warning and problem helpers.
4. Resilient `ReadOnlyHomeAssistantClient` using Node 24's built-in `WebSocket`
   (injectable for testing) with initial sync, live `state_changed` cache,
   heartbeat, bounded exponential-backoff reconnect, fail-closed `auth_invalid`,
   and idempotent `close()`.
5. Self-contained, zero-dependency RFC 6455 synthetic Home Assistant server
   fixture (`FakeHomeAssistantServer`) over `node:http` + `node:crypto`.

## Scope

### In scope

- `services/control-plane/src/home-assistant/` (`credential.ts`, `protocol.ts`,
  `normalizer.ts`, `client.ts`, `fake-server.ts`, `index.ts`, `README.md`, and
  Vitest suites `home-assistant.test.ts` + `normalizer.test.ts`).
- Narrow inward workspace dependencies on `@secure-home/contracts` (Layer 1)
  and `@secure-home/errors` (Layer 2) in `services/control-plane/package.json`
  and `pnpm-lock.yaml`, plus narrow C-EX-004 admission in
  `packages/contracts/src/conformance/inertness.test.ts`.
- Expanded architectural boundary tests in
  `services/control-plane/src/architecture.test.ts`.
- Offline documentation update in `services/control-plane/README.md`.

### Out of scope

- Live Home Assistant server connection, live credentials, or wiring into
  default `ControlPlaneModule` bootstrap (remains gated on U10 and Issue #15).
- Device actuation, service calls, script execution, or event firing.
- Household topology modeling (`services/control-plane/src/topology/`, owned by
  a parallel track).
- Modifying `UnconfiguredHouseholdStateBoundary` default bootstrap behavior.
- Adding new external npm dependencies or new workspace packages/`tsconfig.json`
  files.
- Resolving any open item in `U1–U11`.

## Affected Areas

- `services/control-plane/src/home-assistant/**`
- `services/control-plane/src/architecture.test.ts`
- `services/control-plane/package.json` and `pnpm-lock.yaml`
- `services/control-plane/README.md`
- `packages/contracts/src/conformance/inertness.test.ts`

## Governance

Governing accepted ADRs from [`docs/decisions/INDEX.md`](../../docs/decisions/INDEX.md):

- **ADR-0001** — security-first fail-closed boundaries.
- **ADR-0004** — Home Assistant credentials isolated strictly inside the
  governed control-plane integration boundary; no agent or shared package holds
  Home Assistant credentials or clients.
- **ADR-0005** — strict separation between read-only state observation and any
  future safety/authorization-governed actuation path.
- **ADR-0009** — explicit `unavailable` outcomes naming the unavailable
  dependency (`home-assistant-readonly-adapter`); no silent degradation or
  staleness masking.
- **ADR-0012** — single Zod contract source (`@secure-home/contracts`), shared
  RFC 9457 error helpers (`@secure-home/errors`), shared structured logging
  (`@secure-home/logging`), strict inward layering (§15), no redundant packages.
- **ADR-0022** — repository-owned Oxlint policy enforcement.

Unresolved decisions dependency declaration:

- This change depends on **none** of the open items in
  `docs/architecture/unresolved-decisions.md` (tracked set `U1–U11`; U6 and U7
  are resolved, the rest remain open). In particular, **U10** (Home Assistant
  credential strategy) remains open: the client accepts credentials strictly
  through the strategy-neutral `HomeAssistantTokenProvider` /
  `HomeAssistantCredentialBox` seam, reads no ambient environment variables,
  and is not activated during control-plane startup.
- This change proposes **no ADR status change** and edits no accepted ADR.
