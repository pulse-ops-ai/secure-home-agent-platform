# Governed Agent SDK

## Purpose

Defines `@secure-home/agent-sdk` (GitHub Issue #36, Assignment 9 Track 3) —
the narrow, capability-scoped read-only household agent SDK placed at Layer 4
strictly above `@secure-home/contracts` (1), `@secure-home/errors` (2), and
`@secure-home/api-contracts` (3) and strictly below agent runtimes and
deployable services.

---

## ADDED Requirements

### Requirement: Strict Layering, Zero Substrate Dependencies, and Narrow Read-Only Public Surface

`@secure-home/agent-sdk` SHALL be registered at Layer `4` in
`scripts/workspace-model.mjs`, SHALL declare ONLY `@secure-home/contracts`,
`@secure-home/errors`, and `@secure-home/api-contracts` in runtime
`dependencies`, SHALL contain ZERO Home Assistant, OpenFGA, database,
control-plane, NestJS, Fastify, or HTTP-server imports, and SHALL expose ONLY
the governed read-only `garage.getDoorState` capability (`getGarageDoorState`
plus execution-profile declarations `GARAGE_DOOR_STATE_TOOL_DECLARATION`,
`AGENT_SDK_APPROVED_TOOLS`, and `AGENT_SDK_CAPABILITY_CATALOG` with
`mcp.eligible: false`) with ZERO generic HTTP client methods and ZERO
actuation or non-garage-read capabilities.

#### Scenario: Architecture boundary and public surface checks reject generic HTTP or actuation methods

- **GIVEN** the `@secure-home/agent-sdk` package manifest, production source
  files, module exports, and a constructed `HouseholdAgentSdk` instance
- **WHEN** inspecting runtime dependencies, source imports, exported symbols,
  and SDK instance keys
- **THEN** runtime dependencies equal strictly
  `[@secure-home/api-contracts, @secure-home/contracts, @secure-home/errors]`
- **AND** the SDK instance exposes strictly `capabilities` and
  `getGarageDoorState`, with zero generic HTTP (`request`/`get`/`post`/`fetch`)
  or actuation/camera/lock/alarm/presence/history methods
- **AND** `GARAGE_DOOR_STATE_TOOL_DECLARATION` matches `GetGarageDoorState`
  (`operationId: "garage.getDoorState"`, `capability: "household.garage.read"`,
  `sideEffect: "read-only"`, `sensitivity: "household-sensitive"`,
  `mcp.eligible: false`)

### Requirement: Fail-Closed Client Input Validation and Spoofing-Safe Authenticated Transport

Before invoking `tokenProvider` or dispatching any transport request,
`getGarageDoorState` SHALL validate `{ doorId }` locally via
`validateOperationInput(GetGarageDoorState, { params: input })` and SHALL
reject raw Home Assistant entity IDs (`cover.garage_main`,
`cover.main_garage_door`), human aliases, prototype keys, traversal segments,
and unexpected extra fields with `{ kind: "invalid_input", status: 400,
code: "validation.invalid_input", source: "client" }` and zero transport
calls. Dispatched requests SHALL target strictly
`${normalizedBaseUrl}/v1/garage/doors/${encodeURIComponent(doorId)}/state`
with zero query parameters, `redirect: "manual"`, bounded `AbortController`
timeouts, and ONLY allowlisted headers (`accept`, `authorization`,
`x-correlation-id`, `x-request-id`, optional `x-causation-id`), never sending
spoofed identity or run headers and never leaking bearer tokens in errors,
URLs, or serialization.

#### Scenario: Raw Home Assistant entity IDs and malformed inputs fail closed locally with zero transport or HTTP traffic

- **GIVEN** a `HouseholdAgentSdk` connected to a `SyntheticAgentSdkTransport`
  or a live `#35` control plane
- **WHEN** calling `getGarageDoorState` with `cover.garage_main`,
  `cover.main_garage_door`, `main garage`, `__proto__`, `constructor`, or extra
  object fields
- **THEN** the SDK returns `{ kind: "invalid_input", status: 400, code:
  "validation.invalid_input", source: "client" }` with templated
  `problem.instance === "/v1/garage/doors/{doorId}/state"`
- **AND** zero transport calls, zero token lookups, zero HTTP requests, and
  zero substrate reads occur

#### Scenario: Wire headers exclude spoofed identity headers while preserving governed run attribution locally

- **GIVEN** a `HouseholdAgentSdk` configured with `defaultRunAttribution`
  (`runId`, `profileId`, `profileVersion`) and a `tokenProvider`
- **WHEN** calling `getGarageDoorState({ doorId: "door:garage-main" })`
- **THEN** outbound HTTP headers contain strictly allowlisted headers
  (`accept`, `authorization`, `x-correlation-id`, `x-request-id`, and optional
  `x-causation-id`) and zero `x-run-id`, `x-agent-profile-id`,
  `x-secure-home-*`, `x-principal-*`, `x-actor-*`, or `x-platform-edge-*`
  headers
- **AND** `runAttribution` is preserved on the returned typed result without
  ever leaking token material in errors, recorded synthetic calls, or
  `JSON.stringify(sdk)`

### Requirement: Non-Collapsed Typed Outcome Union and Live Control-Plane Contract Verification

`getGarageDoorState` SHALL strictly validate `200` responses via
`validateOperationResponse(GetGarageDoorState, ...)` (verifying
`application/json`, `operation_id`, and `resource.id === doorId`), SHALL
strictly validate `400`/`401`/`403`/`404`/`409`/`503` responses against
`ProblemDetails` (`application/problem+json` and matching status), SHALL fail
closed with `transport_error` (`invalid_response` / `unexpected_status` /
`timeout` / `network_error`) on any contract violation, redirect, oversized
body, or network fault, and SHALL preserve every canonical outcome in a strict
discriminated union (`ok`, `unauthenticated`, `denied`, `ambiguous_topology`,
`not_found`, `invalid_input`, `degraded_unavailable`, `transport_error`).

#### Scenario: Live FetchAgentSdkTransport against #35 governed control plane preserves all outcomes and causal audit joins

- **GIVEN** a running `#35` governed control plane (`startGovernedControlPlane`)
  backed by `FakeHomeAssistantServer`, `OpenFgaReferenceAuthorizationAdapter`,
  and `BufferedHouseholdAuditSink`
- **WHEN** invoking `createHouseholdAgentSdk` with real `FetchAgentSdkTransport`
  across authorized homeowner and delegated `agent:home-status` reads (`known`
  fresh/stale `closed`/`open`/`opening`/`closing`/`stopped_or_partial`,
  `unknown`, `unavailable`, `ambiguous`, and `audit.buffered` warning), `401`
  (missing/expired/invalid), `403` (neighbor and undelegated/rogue/expired
  agents), `404` (unmapped post-permit resource), `409` (ambiguous topology),
  and `503` (PDP unavailable plus pre-read and post-read audit buffer overflow)
- **THEN** every response maps to its exact non-collapsed `GetGarageDoorStateResult`
  branch, every unauthenticated/denied/ambiguous-topology/pre-read-degraded
  call executes zero substrate reads, post-read audit overflow returns zero
  household state, and `correlationId`/`requestId`/`causationId` join cleanly
  to the control-plane causal audit trace
