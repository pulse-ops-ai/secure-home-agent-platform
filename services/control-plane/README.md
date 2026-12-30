# services/control-plane

Current governance state is not authored here. Use [the canonical registry](../../governance/state.json),
[its generated projection](../../governance/STATE.md), or
`node scripts/query-governance-state.mjs --json` from the repository root.
Registry data grants no implementation or runtime authority.

Household control plane.

> **Status: bootstrap application shell implemented (issue #26).** Provides a
> locally executable modular NestJS 11 / Fastify application with `/health` and
> `/ready` endpoints, Zod-validated startup configuration, structured Winston
> logging via [`@secure-home/logging`](../../packages/logging/), graceful
> `SIGINT`/`SIGTERM` shutdown, RFC 9457 Problem Details error responses,
> fail-closed identity and household-state placeholders, a fail-closed
> authorization port, and an ephemeral in-memory audit port.
>
> **Not implemented / still blocked:** no live Home Assistant integration or
> credentials ([U10](../../docs/architecture/unresolved-decisions.md#u10) — an
> isolated offline read-only client exists under `src/home-assistant/` for
> issue #29 and is not wired into default bootstrap), no OpenFGA deployment or
> bounded offline authorization
> ([U1](../../docs/architecture/unresolved-decisions.md#u1),
> [U8](../../docs/architecture/unresolved-decisions.md#u8),
> [U9](../../docs/architecture/unresolved-decisions.md#u9)), no L6 identity
> envelope issuer or workload identity
> ([U2](../../docs/architecture/unresolved-decisions.md#u2),
> [U3](../../docs/architecture/unresolved-decisions.md#u3)), no persistence
> schema or repository
> ([U11](../../docs/architecture/unresolved-decisions.md#u11)), and no
> deployment assets.

## What belongs here

- The household API surface and the governed enforcement point clients and agents
  re-enter through.
- Authorization enforcement, deterministic safety policy, action mediation, and
  automations — as **separate Nest modules in this one process**
  ([ADR-0012 §5](../../docs/decisions/ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md)).
  They sit on one request path behind one enforcement point and must fail closed
  together.

### Current modules

| Module | Directory | Bootstrap posture |
|---|---|---|
| Configuration | `src/config/` | Strict Zod validation over `CONTROL_PLANE_*` at boot; rejects unknown namespace keys; no committed secrets |
| Logging | `src/logging/` | Structured JSON Winston logger via `@secure-home/logging` with `AsyncLocalStorage` request context and key redaction |
| Health & Readiness | `src/health/` | `GET /health` (liveness) and `GET /ready` (readiness, returns `503` while `starting`/`draining`/`stopped`) |
| Identity Boundary | `src/identity/` | Fail-closed placeholder by default (`UnconfiguredIdentityBoundary`); explicit `VerifiedIdentityBoundary` & `CallerAuthGuard` for offline asymmetric JWS verification, canonical `HouseholdPrincipal` normalization, and spoofing protection (issue #32) |
| Household State | `src/household-state/` | Default honest `unavailable` placeholder (`UnconfiguredHouseholdStateBoundary`) plus opt-in topology-backed read-only garage-door state service (`GarageDoorStateService`, `TopologyBackedHouseholdStateBoundary`, `HouseholdStateModule.forLiveAdapter`) and offline executable demo (issues #26, #31) |
| Home Assistant Read-Only Client (Offline) | `src/home-assistant/` | Strictly isolated offline read-only WebSocket client, opaque `HomeAssistantCredentialBox`, non-admin registry reads (`list_for_display`), and canonical `GarageDoorStateOutcome` normalizer (issue #29); not wired into default bootstrap until U10 / issue #15 |
| Authorization Port | `src/authorization/` | Separate module; versioned offline OpenFGA `schema 1.1` household model (`household-model.fga` `1.0.0`), strict DSL validator, contract-aligned `HouseholdAuthorizationPort` rejecting payloads/commands, deterministic reference tuple evaluator, and typed audit integration (issue #33); default bootstrap remains fail-closed (`FailClosedAuthorizationPort` + `FailClosedHouseholdAuthorizationPort`) until U1/U8/U9 |
| Audit & Outage Buffering | `src/audit/` | Separate contract from logging; backward-compatible `InMemoryAuditPort` plus typed `@secure-home/events` builders, redaction-by-construction, causal correlation traces, and fail-closed local outage-buffered sink (`BufferedHouseholdAuditSink`) until U11 (issue #34) |
| Household Topology | `src/topology/` | Strict Zod canonical topology schema, mandatory sensitivity floors, zero-fuzzy deterministic resolver, and offline substrate registry drift detection (issue #30) |
| Governed Garage-Door API | `src/garage-api/` | Exposes strictly `GET /v1/garage/doors/{doorId}/state` (`GetGarageDoorState`, `mcp.eligible: false`), composing `#32` identity, `#33` OpenFGA authz, `#30` canonical topology, `#29`/`#31` read-only state normalization, and `#34` outage-buffered audit; default bootstrap fails closed (issue #35) |

### Governed Garage-Door State API (`src/garage-api/`)

GitHub issue #35 implements the first governed read-only product endpoint in
[`src/garage-api/`](src/garage-api/README.md), exposing strictly
`GET /v1/garage/doors/{doorId}/state` aligned with `GetGarageDoorState` in
[`@secure-home/api-contracts`](../../packages/api-contracts/) (`mcp.eligible:
false`, zero convenience alias endpoints, zero actuation endpoints):

- **Strict 5-step fail-closed pipeline (`garage-door-api.service.ts`, `garage-door.controller.ts`):**
  Enforces correlation and B3 authentication + spoofing header rejection (#32),
  single-source Zod contract validation via `validateOperationInput` /
  `validateOperationResponse` (rejecting query parameters, aliases, and raw HA
  entity IDs with `400 validation.invalid_input`), canonical-ID-only topology
  binding (#30) + OpenFGA relationship authorization BEFORE any sensor read and
  WITHOUT disclosing resource existence (`403` indistinguishable across existing,
  nonexistent, and non-garage IDs; `503` on PDP `unavailable` / `model_mismatch`),
  strictly post-permit normalized state reads preserving all 4 Track 2
  state-integrity invariants (#29/#31), and causally chained `HouseholdAuditTrace`
  emission (`household.authn.*` → `household.authz.decided` →
  `household.state.read` / `household.degraded.refused` /
  `household.authz.binding_failure`) with `audit.buffered` warning propagation
  and fail-closed `503` on `AuditBufferOverflowError` (#34).
- **Default bootstrap compatibility & opt-in governed composition (`garage-api.module.ts`):**
  Default `ControlPlaneModule` / `createControlPlaneApp()` remains strictly
  fail-closed (zero sockets, zero secrets, `UnconfiguredIdentityBoundary` → `503`),
  while `GarageApiModule.forGoverned(...)`, `createGovernedControlPlaneApp(...)`,
  and `startGovernedControlPlane(...)` wire the full offline stack.
- **Self-contained offline HTTP demonstration (`garage-http-demo.ts`):**
  Starts a real loopback NestJS/Fastify server (`127.0.0.1:0`) and exercises
  real HTTP (`fetch`) calls across all physical states, staleness, sensor
  faults/conflicts, disconnect/reconnect recovery, two independent doors, authn
  & spoofing rejections, non-disclosing authz/delegation denials, PDP outages,
  audit outage buffering/overflow/FIFO replay, and canonical-ID/query rejections
  with zero-read counters and causal audit-trace verification.

Run the offline HTTP demonstration from a clean worktree:

```sh
pnpm --filter @secure-home/control-plane... run build
pnpm --filter @secure-home/control-plane run demo:garage-http
# or JSON output:
node services/control-plane/dist/garage-api/garage-http-demo.js --json
```

Run the interactive local text CLI (GitHub Issue #38 — spawns
`services/control-plane/dist/garage-api/offline-scenario-server.js` in a
separate OS child process and drives `@secure-home/web` → `HomeStatusAgent` →
`@secure-home/agent-sdk` over real loopback HTTP across all 9 configurable
synthetic household scenarios):

```sh
pnpm run demo:home-status
# or scripted non-interactive walkthrough across all 9 scenarios:
pnpm run demo:home-status -- --walkthrough
```

See [`src/garage-api/README.md`](src/garage-api/README.md),
[`openspec/changes/garage-door-state-api/proposal.md`](../../openspec/changes/garage-door-state-api/proposal.md),
and [`openspec/changes/interactive-home-status-cli/proposal.md`](../../openspec/changes/interactive-home-status-cli/proposal.md)
for details.

### Offline Household Authorization Model & Port (`src/authorization/`)

GitHub issue #33 adds the canonical offline OpenFGA `schema 1.1` household
authorization model and contract-aligned `HouseholdAuthorizationPort` under
[`src/authorization/`](src/authorization/README.md) under accepted ADR-0004,
ADR-0005, ADR-0008, and ADR-0009:

- **Versioned `.fga` model & offline validator (`household-model.fga`, `fga-model-validator.ts`, `model.ts`):**
  Models distinct `user`, `service`, and `agent` principal types, explicit agent
  delegation (`agent#delegated_to` -> `user`), operation-scoped capability
  invocation (`capability_class#can_invoke_read`, `can_invoke_actuate_safe`,
  `can_invoke_actuate_dangerous`, unioned as `can_invoke_capability`), household
  hierarchy inheritance (`home` -> `area` -> `device` -> `entity`), time-bounded
  `not_expired` conditions (`requested_at < expires_at`), and separated
  read/actuation sensitivity relations — with zero coarse edge route types, zero
  public wildcards, and zero external `openfga` npm dependencies.
- **Contract-aligned port & typed `#163` audit integration (`household-authorization.port.ts`):**
  Consumes strict `@secure-home/contracts` `AuthorizationDecisionRequest`
  (structurally rejecting request bodies, household payloads, device commands,
  credential fields, and prototype keys before evaluation), returns strictly
  validated `permit` / `deny` / fail-closed `indeterminate`
  `AuthorizationDecision` values, and emits schema-validated
  `@secure-home/events` `household.authz.decided` events to `HouseholdAuditSink`
  / `BufferedHouseholdAuditSink` / `HouseholdAuditTrace` (propagating sink and
  `AuditBufferOverflowError` failures fail-closed) alongside backward-compatible
  `AuditPort` recording.
- **Deterministic offline reference adapter (`reference-adapter.ts`, `fixtures.ts`):**
  Pure `Map`/`Set`-backed, cycle-safe, zero-caching OpenFGA tuple evaluator
  directly interpreting the parsed `.fga` AST with fault injection
  (`unavailable`, `model_mismatch`) and synthetic garage-door/high-risk
  fixtures. Default `AuthorizationModule` bootstrap stays fail-closed until
  [U1](../../docs/architecture/unresolved-decisions.md#u1),
  [U8](../../docs/architecture/unresolved-decisions.md#u8), and
  [U9](../../docs/architecture/unresolved-decisions.md#u9) are resolved.

See [`src/authorization/README.md`](src/authorization/README.md) for API details
and [`openspec/changes/household-authorization/`](../../openspec/changes/household-authorization/proposal.md)
for the governing specification and assurance plan.

### Household Topology (`src/topology/`)

The deterministic household topology module (GitHub issue #30) owns canonical,
provider-neutral household identities (`home`, `area`, `device`, `entity`,
`capability_class`) projected into `@secure-home/contracts`'s
`HouseholdResourceRef`, while keeping Home Assistant identifiers isolated in
mapping metadata (`substrate_entity_id`, `substrate_device_id`,
`substrate_area_id`):

- **Schema & hygiene (`schema.ts`):** Rejects unknown fields, prototype keys
  (`__proto__`, `constructor`, `prototype`), credential/secret fields and
  token-bearing values, live device state fields, broken referential integrity,
  and any sensitivity downgrade of sensitive capability classes (`garage_door`,
  `lock`, `alarm`, `camera`, `presence`, `access_history`) to `non-sensitive`.
- **Deterministic resolution (`resolver.ts`):** Exact normalized lookup only
  (trim, collapse internal ASCII whitespace, lowercase) backed by prototype-safe
  `Map` indexes — zero fuzzy matching or model inference. Ambiguous aliases or
  equal-priority primary entities return explicit `outcome: "ambiguous"` naming
  every conflicting canonical candidate.
- **Offline registry drift detection (`drift.ts`):** Compares a validated
  topology against an immutable `SubstrateRegistrySnapshot` without mutating
  configuration or contacting Home Assistant.

See [`src/topology/README.md`](src/topology/README.md) for API usage and
[`openspec/changes/household-topology/`](../../openspec/changes/household-topology/proposal.md)
for the governing specification and assurance plan.

### Offline Read-Only Home Assistant Module (`src/home-assistant/`)

Issue #29 adds an isolated, offline-verified read-only Home Assistant
WebSocket client inside [`src/home-assistant/`](src/home-assistant/README.md):

- **Strict read-only protocol allowlist:** permits only `auth`, `ping`,
  `get_states`, `subscribe_events` (`event_type: "state_changed"` only),
  `config/entity_registry/list_for_display` (non-admin-safe),
  `config/device_registry/list`, and `config/area_registry/list`. Zero
  actuation, service-call, event-firing, or raw command-sending APIs exist.
- **Opaque credential custody:** requires `HomeAssistantCredentialBox` or
  `HomeAssistantTokenProvider` (never raw strings or URL query tokens) and
  redacts credentials across logs, errors, serialization, and health snapshots.
- **Canonical state normalization:** normalizes Home Assistant garage-door
  observations into validated `@secure-home/contracts` `GarageDoorStateOutcome`
  values with orthogonal `fresh`/`stale` freshness and explicit `unknown`,
  `unavailable`, `stopped_or_partial`, and `ambiguous` handling.
- **U10 gate preserved:** reads no environment variables, opens zero sockets on
  default control-plane startup, and keeps `UnconfiguredHouseholdStateBoundary`
  active until [U10](../../docs/architecture/unresolved-decisions.md#u10) and
  live integration (issue #15) are resolved.

### Topology-Backed Garage-Door State Integration (`src/household-state/`)

Issue #31 integrates [`src/topology/`](src/topology/README.md) (issue #30) and
[`src/home-assistant/`](src/home-assistant/README.md) (issue #29) inside
[`src/household-state/`](src/household-state/README.md) without duplicating
normalization, resolution, or WebSocket transport logic:

- **Deterministic composition (`garage-door-state.service.ts`):**
  `GarageDoorStateService` and `TopologyBackedHouseholdStateBoundary` resolve
  household references strictly against `capability:garage_door` via
  `HouseholdTopologyResolver`, read normalized `GarageDoorStateOutcome` values
  through the narrow read-only `GarageDoorSubstrateReader` seam satisfied by
  `ReadOnlyHomeAssistantClient`, attach `@secure-home/errors` warnings and
  RFC 9457 `ProblemDetails`, preserve canonical entity provenance without
  leaking raw Home Assistant entity IDs, and generate deterministic,
  non-hallucinating answers via `formatDeterministicGarageDoorAnswer`.
- **Opt-in NestJS wiring (`household-state.module.ts`):** Default
  `HouseholdStateModule` preserves `UnconfiguredHouseholdStateBoundary` for
  offline bootstrap; callers opt in via `HouseholdStateModule.forLiveAdapter(...)`.
- **Self-contained offline demonstration (`garage-state-demo.ts`):** Boots a
  loopback `FakeHomeAssistantServer` with an ephemeral synthetic credential and
  runs `"Is my garage closed?"` across all 12 scenarios (`closed` fresh/stale,
  `open`, `opening`, `closing`, `stopped_or_partial`, `unknown`, `unavailable`,
  missing companion sensor, contradictory sensors, disconnect/reconnect
  recovery, and multi-garage disambiguation) with zero live Home Assistant
  connections and zero actuation commands.

Run the offline demonstration locally after building:

```sh
pnpm --filter @secure-home/control-plane... run build
node services/control-plane/dist/household-state/garage-state-demo.js
# or JSON output:
node services/control-plane/dist/household-state/garage-state-demo.js --json
# or via workspace package script:
pnpm --filter @secure-home/control-plane run demo:garage-state
```

See [`src/household-state/README.md`](src/household-state/README.md) and
[`openspec/changes/garage-state-normalization/proposal.md`](../../openspec/changes/garage-state-normalization/proposal.md)
for details.

### Caller Authentication (`src/identity/`)

The caller authentication module (GitHub issue #32) implements B3 offline
asymmetric JWS verification, canonical `HouseholdPrincipal` normalization,
delegation handling, header-spoofing protection, and zero-leak RFC 9457
authentication failures while keeping default control-plane startup fail-closed
(`UnconfiguredIdentityBoundary`) and respecting unresolved decisions
[U2](../../docs/architecture/unresolved-decisions.md#u2) and
[U3](../../docs/architecture/unresolved-decisions.md#u3) (no L6 internal
identity envelope minting, no live Keycloak/JWKS fetches, and no authorization
decisions):

- **Header spoofing guard (`spoofing-guard.ts`):** Rejects untrusted
  client-supplied internal/edge identity headers (`x-platform-edge-*`,
  `x-forwarded-user`, `x-auth-request-*`, `x-authenticated-*`, `x-principal-*`,
  `x-actor-*`, `x-secure-home-*`, etc.) fail-closed even alongside a valid
  Bearer credential, and enforces strict single-header `Authorization: Bearer`
  extraction.
- **Offline asymmetric JWS verifier (`token-verifier.ts`):** Verifies compact
  JWS credentials with Node's built-in `node:crypto` (`EdDSA`, `RS256` >= 2048
  bits, `ES256` IEEE P1363) against explicit configured trusted keys (`kid` +
  algorithm binding), rejecting `alg: "none"`, `HS*` algorithm confusion,
  embedded key headers (`jwk`/`jku`/`x5u`), prototype keys, duplicate JSON
  keys, and invalid temporal/audience/issuer claims.
- **Canonical principal normalization (`principal-normalizer.ts`):** Maps
  verified claims into `@secure-home/contracts` `HouseholdPrincipal` strictly
  from configured trusted client rules (`azp`/`client_id`) rather than caller
  self-assertion or username heuristics, keeping `sub` and RFC 8693 `act.sub`
  strictly distinct and requiring explicit autonomous attribution for agents
  ([ADR-0004](../../docs/decisions/ADR-0004-treat-agents-as-clients.md)).
- **Verified boundary & HTTP guard (`verified-identity.boundary.ts`):**
  Provides `VerifiedIdentityBoundary`, `CallerAuthGuard`, correlation context
  extraction, and zero-leak RFC 9457 `ProblemDetails` (`authentication.required`,
  `authentication.invalid`, `authentication.expired`) via
  [`@secure-home/errors`](../../packages/errors/), alongside an ephemeral
  in-memory synthetic issuer (`test-issuer.ts`) for local development and tests.

See [`src/identity/README.md`](src/identity/README.md) for details and
[`openspec/changes/caller-authentication/`](../../openspec/changes/caller-authentication/proposal.md)
for the governing specification and assurance plan.

### Typed Household Audit Events & Outage Buffering (`src/audit/`)

The typed household audit module (GitHub issue #34) provides contract-validated
audit event construction, end-to-end correlation/causation tracing,
redaction-by-construction, and a local VPS-outage buffering boundary backed by
pure in-memory/test adapters (no database or persistence toolkit — U11 remains
open):

- **Typed builders & traces (`audit-events.ts`):** Builds and validates every
  `HouseholdAuditEvent` variant from `@secure-home/events`
  (`household.authn.succeeded`, `household.authn.failed`,
  `household.authz.decided`, `household.authz.binding_failure`,
  `household.state.read`, `household.degraded.refused`) with injectable UTC
  clocks, monotonic unique event IDs, explicit `principal` and
  `agent_provenance` attribution, and causal `causation_id` trace chaining.
- **Redaction by construction (`audit-redaction.ts`):** Uses explicit
  allowlisted field picking, prototype-pollution key rejection (`__proto__`,
  `constructor`, `prototype`), and linear-time secret/credential/cookie/URL/
  prompt scrubbing layered over `@secure-home/logging` before validation and
  emission.
- **Sink boundary & local outage buffer (`audit-sink.ts`):** Defines
  `HouseholdAuditSink` and `LocalAuditBuffer` ports with
  `InMemoryHouseholdAuditSink`, bounded FIFO `InMemoryAuditBuffer`, and
  `BufferedHouseholdAuditSink`. Primary outages buffer locally with explicit
  `audit.buffered` warning signaling (ADR-0009), replay in FIFO order without
  duplication on recovery (`flushBuffer()` / `drainTo()`), and fail closed with
  `AuditBufferOverflowError` when full (zero silent drops).

See [`src/audit/README.md`](src/audit/README.md) for API usage and
[`openspec/changes/typed-audit-events/`](../../openspec/changes/typed-audit-events/proposal.md)
for the governing specification and assurance plan.

## What does not belong here

- **Live Home Assistant connections, credentials, or actuation clients.** Only
  the governed action-mediation module once
  [U10](../../docs/architecture/unresolved-decisions.md#u10) is decided. The
  isolated `src/home-assistant/` module added for issue #29 is strictly offline
  and read-only, reads no environment variables, and is not wired into default
  bootstrap.
- **Persistence.** No toolkit is selected
  ([U11](../../docs/architecture/unresolved-decisions.md#u11)) — no schema, no
  migration, no repository.
- **Contract definitions** — those are [`packages/contracts`](../../packages/contracts/).
- **The runner substrate** — that is [`../runner-control/`](../runner-control/),
  a separate process on purpose.

## Configuration

All runtime configuration uses the `CONTROL_PLANE_*` namespace and is validated
at boot before any socket is bound. Unrecognized `CONTROL_PLANE_*` variables
cause an immediate startup refusal.

| Variable | Default | Allowed values |
|---|---|---|
| `CONTROL_PLANE_HOST` | `127.0.0.1` | Non-empty host or IP address |
| `CONTROL_PLANE_PORT` | `3000` | Integer `0`–`65535` (`0` selects an ephemeral OS port) |
| `CONTROL_PLANE_ENV` | `development` | `development`, `test`, `production` |
| `CONTROL_PLANE_LOG_LEVEL` | `info` | `error`, `warn`, `info`, `debug` |
| `CONTROL_PLANE_SHUTDOWN_TIMEOUT_MS` | `10000` | Integer `100`–`60000` |
| `CONTROL_PLANE_SERVICE_NAME` | `control-plane` | Non-empty service label |

## Local Startup and Verification Procedure

Prerequisites: Node.js `>= 22` (Node 24 LTS recommended) with Corepack `pnpm`.

1. **Install dependencies and build:**

   ```sh
   pnpm install --frozen-lockfile
   pnpm --filter @secure-home/control-plane... run build
   ```

2. **Start the service locally (loopback `127.0.0.1:3000` by default):**

   ```sh
   CONTROL_PLANE_HOST=127.0.0.1 \
   CONTROL_PLANE_PORT=3000 \
   CONTROL_PLANE_LOG_LEVEL=info \
   pnpm --filter @secure-home/control-plane run start
   ```

   Wait for the structured JSON log line with `"message":"control_plane.started"`.

3. **Verify liveness, readiness, and error handling from another terminal:**

   ```sh
   curl -i -H 'x-correlation-id: local-smoke-1' http://127.0.0.1:3000/health
   curl -i -H 'x-correlation-id: local-smoke-2' http://127.0.0.1:3000/ready
   curl -i -H 'x-correlation-id: local-smoke-3' http://127.0.0.1:3000/v1/nonexistent
   ```

   Expected outcomes:
   - `GET /health` → HTTP `200` with `"status":"ok"` and `"lifecycleState":"ready"`.
   - `GET /ready` → HTTP `200` with `"status":"ready"`, `"checks":{"config":"ok","lifecycle":"ok"}`, and explicit unconfigured/fail-closed placeholder statuses under `"boundaries"`.
   - `GET /v1/nonexistent` → HTTP `404` with `content-type: application/problem+json` and matching `"correlationId":"local-smoke-3"`.

4. **Verify configuration rejection at boot:**

   ```sh
   CONTROL_PLANE_PORT=99999 pnpm --filter @secure-home/control-plane run start
   ```

   Exits with status `1` and emits a structured `control_plane.config.invalid`
   JSON record to `stderr` without binding a port.

5. **Verify graceful shutdown:**

   Press `Ctrl+C` (`SIGINT`) or send `SIGTERM` to the running process. It
   transitions to `draining` (`/ready` returns `503`), closes the Fastify
   listener, logs `"control_plane.shutdown.completed"`, flushes Winston, and
   exits with status `0`.

## Governed by

[`../../AGENTS.md`](../../AGENTS.md) · ADRs [0002](../../docs/decisions/ADR-0002-adopt-hybrid-home-deployment-profile.md), [0004](../../docs/decisions/ADR-0004-treat-agents-as-clients.md), [0005](../../docs/decisions/ADR-0005-separate-capability-authorization-and-safety.md), [0008](../../docs/decisions/ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md), [0009](../../docs/decisions/ADR-0009-define-degraded-mode-and-offline-authorization.md), [0012](../../docs/decisions/ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md)

## Validation

```sh
pnpm --filter @secure-home/control-plane... run build
pnpm --filter @secure-home/control-plane run lint
pnpm --filter @secure-home/control-plane run typecheck
pnpm --filter @secure-home/control-plane run test
```
