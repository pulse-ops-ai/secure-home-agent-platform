# Garage-Door State API

## Purpose

Defines the first governed read-only household product endpoint
(`GET /v1/garage/doors/{doorId}/state`) in `@secure-home/control-plane`
(GitHub issue #35), composing `@secure-home/api-contracts`, B3 caller
authentication, OpenFGA relationship authorization, canonical household
topology, read-only garage-door state normalization, and typed outage-buffered
audit end-to-end over HTTP.

---

## ADDED Requirements

### Requirement: Single Contract-Aligned Read-Only Garage-Door Endpoint

The control plane SHALL expose **exactly one** household product route —
`GET /v1/garage/doors/{doorId}/state` — validated directly against
`GetGarageDoorState` (`@secure-home/api-contracts`) using
`validateOperationInput` and `validateOperationResponse`, with
`mcp.eligible: false`, zero convenience/alias routes, zero actuation routes,
and exact parity with `projectOpenApiDocument(HOUSEHOLD_OPERATION_CATALOG, ...)`.

#### Scenario: Live route matches OpenAPI 3.1.0 projection and rejects extra methods or routes

- **GIVEN** the projected OpenAPI 3.1.0 document for `HOUSEHOLD_OPERATION_CATALOG`
  and a running governed control-plane HTTP server
- **WHEN** comparing projected paths/methods/parameters/schemas and issuing
  `POST`/`PUT`/`DELETE` requests or convenience/actuation paths
  (`/v1/garage/doors`, `/v1/garage/doors/door:garage-main/close`)
- **THEN** the projected document contains strictly
  `GET /v1/garage/doors/{doorId}/state` with required path parameter `doorId`,
  zero query parameters, `200` (`application/json`) ->
  `GarageDoorStateResourceResponse`, `default` (`application/problem+json`) ->
  `ProblemDetails`, `GetGarageDoorState.errorResponses` aligned 1-to-1 with
  runtime error codes (including `authorization.binding_failure` and
  `state.ambiguous`), and `x-mcp.eligible === false`
- **AND** disallowed methods (including implicit `HEAD`) and extra routes fail
  closed with `404` and zero substrate reads

### Requirement: Fail-Closed Authentication, Spoofing Rejection, and Contract Input Validation

Every request to `GET /v1/garage/doors/{doorId}/state` SHALL authenticate via
`IdentityBoundaryPort` (using raw wire headers to reject duplicate
`Authorization` headers and spoofed identity headers even alongside a valid
Bearer token) BEFORE input validation, topology lookup, or sensor reads, and
SHALL validate path and query inputs strictly against `GetGarageDoorState`
(rejecting query parameters, aliases with spaces, and raw Home Assistant entity
IDs with `400 validation.invalid_input` and zero sensor reads).

#### Scenario: Missing, expired, invalid, or spoofed credentials fail closed with 401 and zero sensor reads

- **GIVEN** an HTTP request with no Bearer token, an expired token, an invalid
  or `alg: "none"` / `HS256` / wrong-key token, or a spoofed header such as
  `x-platform-edge-sub` alongside a valid Bearer token
- **WHEN** `GET /v1/garage/doors/door:garage-main/state` is invoked
- **THEN** the server returns `401` RFC 9457 `ProblemDetails`
  (`authentication.required`, `authentication.expired`, or
  `authentication.invalid`) without echoing any token or secret
- **AND** emits `household.authn.failed` to `HouseholdAuditSink`
- **AND** invokes `GarageDoorSubstrateReader` zero times

#### Scenario: Default bootstrap remains fail-closed without sockets or secrets

- **GIVEN** the default `ControlPlaneModule` / `startControlPlane()` bootstrap
- **WHEN** `GET /v1/garage/doors/door:garage-main/state` is invoked
- **THEN** the endpoint fails closed at `UnconfiguredIdentityBoundary` with
  `503 degraded.dependency_unavailable` (`unavailable_dependency:
  "identity-boundary"`) and emits `household.authn.failed` without reading any
  topology, secrets, or Home Assistant state

#### Scenario: Aliases, raw HA entity IDs, and query parameters fail closed with 400 and zero sensor reads

- **GIVEN** an authenticated caller sending `main%20garage`, `cover.garage_main`,
  `?fields=id`, or `?includes=area`
- **WHEN** `GET /v1/garage/doors/{doorId}/state` is invoked
- **THEN** the server returns `400` RFC 9457 `ProblemDetails`
  (`validation.invalid_input`) with structured `field_errors` and templated
  `instance: "/v1/garage/doors/{doorId}/state"` without echoing raw Home
  Assistant entity IDs or secret-shaped path segments in HTTP responses,
  headers, or structured logs
- **AND** invokes `GarageDoorSubstrateReader` zero times

### Requirement: Non-Disclosing Relationship Authorization and Post-Permit Canonical Binding Before Any Sensor Read

Canonical-ID-only topology lookup (`device.id === doorId && capability_class ===
"capability:garage_door"`) SHALL never return `404` before authorization; every
valid canonical `doorId` (registered garage door, nonexistent ID, or non-garage
device) SHALL pass through `HouseholdAuthorizationPort.authorize(...)` on the
request's `HouseholdAuditTrace` BEFORE any substrate read occurs.

#### Scenario: Unauthorized caller receives indistinguishable 403 across existing, nonexistent, and non-garage IDs

- **GIVEN** authenticated unauthorized caller `user:neighbor`
- **WHEN** requesting `door:garage-main`, `door:nonexistent`, and
  `lock:front-door`
- **THEN** all three requests return identical non-disclosing `403`
  `authorization.denied` payloads (excluding per-request `instance`,
  `request_id`, `correlation_id`)
- **AND** emit causally linked `household.authn.succeeded` ->
  `household.authz.decided` (`outcome: "denied"`) audit events
- **AND** invoke `GarageDoorSubstrateReader` zero times

#### Scenario: Missing, expired, or autonomous agent delegation fails closed with 403 and zero sensor reads

- **GIVEN** `agent:rogue`, `agent:expired-delegate`, or autonomous
  `agent:home-status`
- **WHEN** requesting `GET /v1/garage/doors/door:garage-main/state`
- **THEN** the server returns `403` `authorization.delegation_denied`
- **AND** invokes `GarageDoorSubstrateReader` zero times

#### Scenario: Authorization PDP unavailable or model_mismatch fails closed with 503 and zero sensor reads

- **GIVEN** `OpenFgaReferenceAuthorizationAdapter` set to `"unavailable"` or
  `"model_mismatch"` (or `FailClosedHouseholdAuthorizationPort`)
- **WHEN** an authorized homeowner requests `door:garage-main`
- **THEN** the server emits `household.authz.decided` (`indeterminate`) ->
  `household.degraded.refused` (`outage_mode: "authz_unreachable"`) on the same
  trace, returns `503 degraded.dependency_unavailable`
  (`unavailable_dependency: "policy-decision-point"`), and invokes
  `GarageDoorSubstrateReader` zero times

#### Scenario: Post-permit binding verification blocks unmapped, non-garage, or ambiguous-primary permits

- **GIVEN** a permissive authorization decision for an unmapped ID (`door:ghost`)
  or non-garage device (`lock:front-door`), OR a garage door whose topology
  declares multiple equal-priority primary `capability:garage_door` entities
  without an explicit `primary_entity_id` (`door:garage-ambiguous`)
- **WHEN** Step C verifies canonical topology binding after `permit`
- **THEN** unmapped or non-garage permits emit `household.authz.binding_failure`
  on the trace, return uniform non-disclosing `404`
  (`PUBLIC_RESOURCE_NOT_FOUND_DETAIL`), and invoke `GarageDoorSubstrateReader`
  zero times
- **AND** ambiguous-primary doors return uniform non-disclosing `403` to
  unauthorized callers and fail closed for authorized callers with `409
  state.ambiguous`, `household.authz.binding_failure`, zero candidate/substrate
  disclosure, and zero substrate reads

### Requirement: Post-Permit Normalized Garage-Door State Reads, Track 2 State Integrity, and Outage-Buffered Audit

Strictly after `permit` and canonical binding verification, the server SHALL
read only the bound canonical `capability:garage_door` entities for that
`device.id`, preserve all 4 Track 2 state-integrity invariants, emit causally
chained `household.state.read` audit events, propagate `audit.buffered` warnings
during primary audit sink outage, and fail closed with `503` on
`AuditBufferOverflowError`.

#### Scenario: Authorized reads return contract-validated v2.0.0 responses across all physical states, faults, and Track 2 regressions

- **GIVEN** an authorized human (`user:homeowner`) or delegated agent
  (`agent:home-status` acting for `user:homeowner`)
- **WHEN** querying `GET /v1/garage/doors/{doorId}/state` across fresh `closed`,
  `open`, `opening`, `closing`, `stopped_or_partial`, stale observations,
  missing/offline/contradictory companion sensors, `unknown`/`unavailable`,
  disconnect/reconnect recovery, two independent doors (`door:garage-left` and
  `door:garage-right`), and all 4 Track 2 state-integrity regressions
  (mismatched `entity_id` rejection, future-skew clock catch-up non-promotion,
  snapshot-omission watermark non-resurrection, and microsecond same-ms
  ordering + exact-microsecond conflicting tie failure)
- **THEN** every `200` response passes `validateOperationResponse(GetGarageDoorState, ...)`,
  reads only the authorized door's canonical entities, leaks zero raw HA entity
  IDs or secrets, and joins a complete causal audit trace
  (`household.authn.succeeded` -> `household.authz.decided` ->
  `household.state.read`) via matching `correlation_id` and `causation_id`

#### Scenario: Primary audit outage buffers with audit.buffered warning, replays FIFO without duplicates, and overflows fail-closed with 503

- **GIVEN** `BufferedHouseholdAuditSink` whose primary sink is in simulated outage
- **WHEN** buffer capacity remains during an authorized read
- **THEN** the `200` response includes a typed `audit.buffered` warning in
  `meta.warnings`, and restoring the primary sink replays all buffered events in
  FIFO order with zero duplicates
- **WHEN** `AuditBufferOverflowError` occurs at authentication, authorization,
  degraded refusal, or `household.state.read`
- **THEN** the server fails closed with `503 degraded.dependency_unavailable`
  (`unavailable_dependency: "audit-primary-sink"`) and never returns unaudited
  household state
