# Governed Garage-Door State API (`src/garage-api/`)

First governed read-only household product endpoint in `@secure-home/control-plane`
(GitHub Issue #35):

```text
GET /v1/garage/doors/{doorId}/state
```

Contract-validated directly against `GetGarageDoorState` from
[`@secure-home/api-contracts`](../../../../packages/api-contracts/src/operations/garage-door.ts)
with `mcp.eligible: false`, zero convenience/alias routes, and zero actuation
endpoints.

## Composed Modules (Zero Duplicate Abstractions)

| Concern | Reused Module | Role on `GET /v1/garage/doors/{doorId}/state` |
|---|---|---|
| Contract validation & OpenAPI projection | `@secure-home/api-contracts` (#28) | `validateOperationInput(GetGarageDoorState, ...)`, `validateOperationResponse(GetGarageDoorState, ...)`, `projectOpenApiDocument(...)` |
| Caller authentication & spoofing defense | `src/identity/` (#32) | `IdentityBoundaryPort` (`UnconfiguredIdentityBoundary` in default bootstrap; `VerifiedIdentityBoundary` in governed mode) |
| Relationship authorization | `src/authorization/` (#33) | `HouseholdAuthorizationPort` (`FailClosedHouseholdAuthorizationPort` default; `OpenFgaReferenceAuthorizationAdapter` opt-in) |
| Canonical household topology | `src/topology/` (#30) | Exact canonical `device.id === doorId && capability_class === 'capability:garage_door'` binding only (zero alias/fuzzy/disambiguation resolution) |
| Read-only state normalization | `src/home-assistant/` (#29) + `src/household-state/` (#31) | `ReadOnlyHomeAssistantClient`, `FakeHomeAssistantServer`, `GarageDoorStateService.readGarageDoorStateByCanonicalId(...)` preserving all 4 Track 2 state-integrity invariants |
| Typed audit & outage buffering | `src/audit/` (#34) | `HouseholdAuditTrace`, `BufferedHouseholdAuditSink`, `AuditBufferOverflowError`, `audit.buffered` warning propagation |

## Strict 5-Step Fail-Closed Request Pipeline

Every request to `GET /v1/garage/doors/{doorId}/state` executes in strict order:

1. **Step A — Correlation, Authentication & Spoofing Defense:** Resolves canonical
   `CorrelationContext`, verifies caller via `IdentityBoundaryPort` using raw
   wire headers (`buildHeaderMapFromRawHeaders`) so duplicate `Authorization`
   and spoofed identity headers fail closed even alongside a valid Bearer token.
   Emits `household.authn.failed` on rejection (401 `authentication.*`, or 503
   when default bootstrap `UnconfiguredIdentityBoundary` is active) or starts a
   per-request `HouseholdAuditTrace` and emits `household.authn.succeeded`. Zero
   topology/sensor reads occur before authentication succeeds.
2. **Step B — Contract Input Validation:** Rejects any query parameter
   (`?fields=id`, `?includes=area`, etc.) with `400 validation.invalid_input`
   (`unexpected_query`), validates `params.doorId` against `GetGarageDoorState`,
   and rejects raw Home Assistant entity IDs (`cover.garage_main`) and aliases
   with spaces (`main garage`) with `400 validation.invalid_input` before any
   topology, authorization, or sensor access.
3. **Step C — Canonical Binding & Authorization Without Existence Disclosure:**
   Performs exact canonical topology lookup (`findCanonicalGarageDoor(doorId)`)
   without touching any substrate reader. **Never returns 404 before
   authorization**: unmapped IDs (`door:nonexistent`) and non-garage resources
   (`lock:front-door`) still build a uniform `HouseholdResourceRef` and pass
   through `HouseholdAuthorizationPort.authorize(...)` recorded onto the same
   `HouseholdAuditTrace`.
   - `deny` → uniform non-disclosing `403` (`authorization.delegation_denied`
     or `authorization.denied`), zero sensor reads.
   - `indeterminate` → emits `household.degraded.refused` (`outage_mode:
     "authz_unreachable"`) and returns `503 degraded.dependency_unavailable`,
     zero sensor reads.
   - `permit` → verifies decision expiry, optional `bound_action`, and canonical
     garage-door topology binding; unmapped or non-garage permits emit
     `household.authz.binding_failure` and return uniform `404`
     (`PUBLIC_RESOURCE_NOT_FOUND_DETAIL`) with zero sensor reads.
4. **Step D — Canonical-ID-Only Garage-Door State Read:** Invoked strictly after
   `permit` and post-permit binding checks via
   `GarageDoorStateService.readGarageDoorStateByCanonicalId(doorId)`, reading
   only the canonical `capability:garage_door` entities registered to that exact
   `device.id`.
5. **Step E — Audit Emission, Outage Handling & Response Validation:** Emits
   `household.state.read` causally chained from `household.authz.decided` on the
   same `HouseholdAuditTrace`. Any `audit.buffered` warning from
   `BufferedHouseholdAuditSink` is surfaced in `meta.warnings`; any
   `AuditBufferOverflowError` (at authn, authz, degraded refusal, or state read)
   fails closed with `503 degraded.dependency_unavailable` and never returns
   unaudited household state. Final `200` responses validate through
   `validateOperationResponse(GetGarageDoorState, response)`.

## Clean-Worktree Offline HTTP Demonstration

Run the self-contained loopback NestJS/Fastify + `FakeHomeAssistantServer` +
synthetic issuer + OpenFGA reference adapter + `BufferedHouseholdAuditSink`
demonstration from a clean worktree (zero live Home Assistant connections, zero
committed keys, zero actuation commands):

```sh
pnpm --filter @secure-home/control-plane... run build
pnpm --filter @secure-home/control-plane run demo:garage-http
# or JSON output:
node services/control-plane/dist/garage-api/garage-http-demo.js --json
```

## Offline Local Scenario Server & Interactive CLI (Issue #38)

`offline-scenario-server.ts` exports `startOfflineScenarioServer(...)` and runs
as a standalone loopback child process
(`node services/control-plane/dist/garage-api/offline-scenario-server.js`)
hosting the real `#35` `startGovernedControlPlane(...)` HTTP server with live
fixture switching across all 9 synthetic household scenarios (`closed`, `open`,
`moving`, `contradictory`, `stale`, `ha-disconnected`, `authz-denied`,
`authz-unavailable`, `multi-door`) plus sub-state variants. Stdin/stdout
JSON-lines IPC controls only synthetic scenario switching and sanitized audit
inspection; every household question executes over real loopback HTTP.

Launch the interactive CLI or scripted walkthrough from a clean worktree:

```sh
pnpm run demo:home-status
pnpm run demo:home-status -- --walkthrough
```

## Related

- [Household Client App (`apps/web`)](../../../../apps/web/README.md) — Local interactive text CLI client
- [Control Plane README](../../README.md) — Service overview and module table
- [Household State README](../household-state/README.md) — Topology-backed garage-door state normalization
- [Authorization README](../authorization/README.md) — Offline OpenFGA model and `HouseholdAuthorizationPort`
- [Typed Audit README](../audit/README.md) — `HouseholdAuditTrace` and `BufferedHouseholdAuditSink`
- [OpenSpec Change](../../../../openspec/changes/garage-door-state-api/proposal.md) — Specification, design, and assurance plan
