# Design: garage-door-state-api

## Context

This design implements GitHub Issue #35 — the first governed read-only product
endpoint (`GET /v1/garage/doors/{doorId}/state`) in `@secure-home/control-plane`
— by composing the verified `#28`, `#29`, `#30`, `#31`, `#32`, `#33`, and `#34`
modules on NestJS/Fastify with zero duplicate abstractions and zero live
external integrations.

## Goals

- Expose strictly `GET /v1/garage/doors/{doorId}/state` aligned with
  `GetGarageDoorState` (`@secure-home/api-contracts`) and OpenAPI 3.1.0
  projection (`mcp.eligible: false`).
- Enforce the strict fail-closed 5-step pipeline (AuthN -> Contract Input
  Validation -> Non-Disclosing AuthZ & Canonical Binding -> Post-Permit State
  Read -> Causal Audit & Response Validation).
- Guarantee zero substrate/sensor reads on every unauthenticated, invalid-input,
  denied, authz-unavailable, or binding-failure request.
- Propagate `audit.buffered` warnings on `200` responses during primary audit
  sink outages and fail closed with `503` on `AuditBufferOverflowError` at any
  step.
- Preserve 100% compatibility with default fail-closed `ControlPlaneModule`
  bootstrap and provide an opt-in governed factory plus an executable offline
  HTTP demonstration (`demo:garage-http`).

## Non-Goals

- Adding any convenience alias route, collection route, or actuation endpoint.
- Enabling MCP tool exposure (`GetGarageDoorState.mcp.eligible` stays `false`).
- Connecting to live Home Assistant, Keycloak, OpenFGA, or database instances.
- Modifying `services/control-plane/package.json` `typecheck` or `build` scripts.

## Proposed Architecture

```text
services/control-plane/src/garage-api/
  ├── tokens.ts                    DI tokens, GarageApiProblemException, trace registry,
  │                                authorization audit recorder bridge, CountingGarageDoorSubstrateReader
  ├── garage-door-api.service.ts   Strict 5-step fail-closed orchestration service
  ├── garage-door.controller.ts    @Controller('v1/garage/doors') @Get(':doorId/state')
  ├── garage-api.module.ts         Default fail-closed GarageApiModule + forGoverned() +
  │                                createGovernedControlPlaneApp() / startGovernedControlPlane()
  ├── garage-http-demo.ts          Self-contained loopback HTTP demo (`demo:garage-http`)
  ├── garage-api.test.ts           Real-HTTP (`fetch`) end-to-end verification suite
  ├── index.ts                     Bounded barrel exports
  └── README.md                    Module documentation and clean-worktree demo command
```

## Decisions

### D1: Compose `AsyncLocalStorage`-backed `GarageApiAuditTraceRegistry` with `#33`'s dynamic `trace` + `onRecorded` recorder

- **Decision:** Bind each authenticated request's `HouseholdAuditTrace` and
  `audit.buffered` callback inside `AsyncLocalStorage<ActiveRequestAuditState>`
  (`runWithTrace(...)`), verifying `store.trace.requestId === requestId`, and
  connect `#33`'s `createHouseholdAuditSinkAuthorizationRecorder` directly to
  that registry.
- **Rationale:** Guarantees strict per-request isolation even when concurrent
  HTTP requests share identical caller-supplied `x-request-id` headers (zero
  cross-request bleed, zero HTTP 500 trace collisions, and zero duplicate
  `household.authz.decided` events), advances `trace.currentCausationId` for
  subsequent `household.state.read` / `household.degraded.refused` /
  `household.authz.binding_failure` events, propagates `audit.buffered` warnings
  back to the HTTP response, and propagates `AuditBufferOverflowError`
  fail-closed.

### D2: Add canonical-ID-only `findCanonicalGarageDoor` / `readGarageDoorStateByCanonicalId` on `GarageDoorStateService`

- **Decision:** Add exact `devicesById.get(doorId)` lookup scoped strictly to
  `capability:garage_door` on `GarageDoorStateService`, refactoring shared
  entity reading into `#readBoundGarageDoorEntities(...)`.
- **Rationale:** Guarantees zero alias/fuzzy/disambiguation execution on
  `GET /v1/garage/doors/{doorId}/state`, zero substrate access during Step C
  binding, and zero duplicated state normalization or provenance logic.

### D3: Reject raw HA entity IDs in Step B alongside `validateOperationInput`

- **Decision:** Validate every request through
  `validateOperationInput(GetGarageDoorState, ...)` (which enforces
  `PlatformResourceId` and `unexpected_query`), and explicitly reject
  `<domain>.<object_id>` substrate-shaped IDs (`cover.garage_main`) with
  `400 validation.invalid_input` before any topology or authorization call.
- **Rationale:** `PlatformResourceId` permits `.` and `_` in general, so an
  explicit substrate-shape guard at Step B ensures raw Home Assistant IDs never
  reach topology lookup or leak into responses.

### D4: Narrow canonical `ProblemDetailsFilter` 5xx allowance strictly to `503` `isDegradedProblem`

- **Decision:** Allow `ProblemDetailsFilter` to preserve canonical RFC 9457
  `ProblemDetailsT` on `503` ONLY when `isDegradedProblem(rawResponse)` holds,
  while keeping all `500` (`internal.unexpected`) and raw string 5xx exceptions
  routed through `SAFE_SERVER_DETAILS`.
- **Rationale:** Preserves `#32` B4 5xx safety (preventing `internal.unexpected`
  from leaking internal messages) while delivering contract-compliant `503`
  `degraded.dependency_unavailable` responses carrying `unavailable_dependency`.
