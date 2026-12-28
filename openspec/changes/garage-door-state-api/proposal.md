# Change Proposal: garage-door-state-api

## Why

GitHub Issue #35 delivers the first governed read-only household product
endpoint inside `@secure-home/control-plane`:

```text
GET /v1/garage/doors/{doorId}/state
```

With the platform contract catalog (`#28` `@secure-home/api-contracts`),
read-only Home Assistant WebSocket client (`#29`), canonical household topology
(`#30`), topology-backed garage-door state normalization (`#31`), B3 caller
authentication (`#32`), offline OpenFGA household authorization (`#33`), and
typed outage-buffered audit (`#34`) all verified in place, the control plane
now needs to compose these existing modules end-to-end over real HTTP without
introducing any duplicate abstractions, convenience alias endpoints, actuation
paths, or MCP exposure.

## Problem

- **What happens today:** `services/control-plane` exposes only `/health` and
  `/ready`; there is no governed HTTP endpoint serving `GetGarageDoorState`
  (`GET /v1/garage/doors/{doorId}/state`), no unified 5-step fail-closed HTTP
  enforcement pipeline composing identity, contract validation, non-disclosing
  relationship authorization, canonical-ID state reads, and causally chained
  audit, and no executable offline HTTP demonstration.
- **What should be possible instead:** Callers (authenticated human household
  members and explicitly delegated agents) can query
  `GET /v1/garage/doors/{doorId}/state` using a canonical platform `doorId`,
  receiving strictly contract-validated `v2.0.0` `GarageDoorStateResourceResponse`
  payloads (`known` fresh/stale, `unknown`, `unavailable`, `ambiguous`) or
  non-disclosing RFC 9457 `ProblemDetails` (`400`/`401`/`403`/`404`/`503`) with
  guaranteed zero sensor reads on every denied, unauthenticated, invalid-input,
  or degraded request and a complete causally linked audit trace.
- **Who is affected:** Household web/API callers, delegated read-only agents,
  and operators validating the end-to-end vertical slice before live hardware
  integration.
- **Consequence of leaving unchanged:** Individual security and normalization
  modules remain uncomposed at the HTTP boundary, leaving non-disclosure,
  zero-read enforcement, audit outage buffering/overflow, and Track 2 state
  integrity unverified across live HTTP requests.

## Proposed Capability

Add `services/control-plane/src/garage-api/` composing existing modules cleanly:

1. **Exact Endpoint & Contract Alignment:** Expose strictly
   `GET /v1/garage/doors/{doorId}/state` (`@Controller('v1/garage/doors')`
   `@Get(':doorId/state')`), add `"@secure-home/api-contracts": "workspace:*"`
   to `services/control-plane/package.json`, validate every input and response
   through `validateOperationInput(GetGarageDoorState, ...)` and
   `validateOperationResponse(GetGarageDoorState, ...)`, preserve
   `mcp.eligible: false`, and verify OpenAPI 3.1.0 projection parity.
2. **Strict 5-Step Fail-Closed Pipeline (`GarageDoorApiService`):**
   - Step A: Correlation + B3 authentication + spoofing header rejection +
     `household.authn.succeeded` / `household.authn.failed` audit emission.
   - Step B: Contract input validation rejecting query parameters (`?fields=id`,
     `?includes=area`), aliases with spaces (`main garage`), and raw Home
     Assistant entity IDs (`cover.garage_main`) with `400 validation.invalid_input`
     and zero topology/sensor reads.
   - Step C: Canonical-ID-only topology lookup (`findCanonicalGarageDoor`) +
     OpenFGA relationship authorization BEFORE any sensor access and WITHOUT
     returning 404 before authorization (indistinguishable `403` across
     existing, nonexistent, and non-garage IDs; `503` on PDP `unavailable` /
     `model_mismatch` with `household.degraded.refused`; post-permit binding
     verification emitting `household.authz.binding_failure` and uniform `404`
     for unmapped/non-garage permits).
   - Step D: Canonical-ID-only state read (`readGarageDoorStateByCanonicalId`)
     strictly after `permit`, preserving all 4 Track 2 state-integrity
     invariants and reading strictly the bound `capability:garage_door` entities.
   - Step E: Causally chained `household.state.read` audit emission,
     `audit.buffered` warning propagation during primary audit outage, and
     fail-closed `503` on `AuditBufferOverflowError` (never returning unaudited
     household state).
3. **Default Bootstrap Compatibility & Opt-In Governed Runtime:** Keep default
   `ControlPlaneModule` / `createControlPlaneApp()` strictly fail-closed (zero
   sockets, zero secrets) while exposing `GarageApiModule.forGoverned(...)`,
   `createGovernedControlPlaneApp(...)`, and `startGovernedControlPlane(...)`.
4. **Executable Offline HTTP Demo & E2E Real-HTTP Test Suite:** Provide
   `garage-http-demo.ts` (`pnpm --filter @secure-home/control-plane run demo:garage-http`)
   and `garage-api.test.ts` executing real `fetch` requests against a loopback
   NestJS/Fastify server with zero-read instrumentation and full causal audit
   trace verification.

## Scope

### In scope

- `services/control-plane/package.json` & `pnpm-lock.yaml` (`@secure-home/api-contracts`, `deps`, `demo:garage-http`; `typecheck` & `build` byte-identical)
- `services/control-plane/src/garage-api/**`
- `services/control-plane/src/household-state/garage-door-state.service.ts` & `index.ts` (canonical-ID lookup/read + `extraWarnings`)
- `services/control-plane/src/http/problem-details.filter.ts` (canonical 503 degraded refusal support preserving B4 500 safety)
- `services/control-plane/src/app.module.ts`, `src/index.ts`, `README.md`
- `openspec/changes/garage-door-state-api/**`

### Out of scope

- Any second convenience or alias-resolving HTTP endpoint.
- Any actuation or write endpoint (`POST`/`PUT`/`DELETE` garage control).
- Enabling MCP tool exposure (`GetGarageDoorState.mcp.eligible` remains `false`).
- Live Home Assistant, Keycloak, OpenFGA, or database connections (`U1`, `U2`,
  `U3`, `U8`, `U9`, `U10`, and `U11` out of the current `U1-U11` set remain open).

## Affected Areas

- `services/control-plane/package.json`, `pnpm-lock.yaml`
- `services/control-plane/src/garage-api/**`
- `services/control-plane/src/household-state/garage-door-state.service.ts`, `index.ts`
- `services/control-plane/src/http/problem-details.filter.ts`
- `services/control-plane/src/app.module.ts`, `src/index.ts`, `README.md`
- `openspec/changes/garage-door-state-api/**`

## Governance

Governing accepted ADRs from `docs/decisions/INDEX.md`:

- **ADR-0001** — security-first architecture and fail-closed defaults.
- **ADR-0004** — distinct `user`/`service`/`agent` principal identity and explicit delegation attribution.
- **ADR-0005** — separated authentication, authorization, and state mediation with named `deciding_control` and mandatory audit.
- **ADR-0008** — OpenFGA relationship authorization, payload-free PDP boundary, canonical topology identity, and fail-closed `indeterminate` / binding verification.
- **ADR-0009** — degraded-mode fail-closed posture, explicit `unavailable_dependency`, and local audit outage buffering with `audit.buffered` warning and overflow refusal.
- **ADR-0012** — NestJS/Fastify modular composition, single-source Zod operation contracts, OpenAPI 3.1.0 projection, and RFC 9457 ProblemDetails.
- **ADR-0022** — repository-owned Oxlint compliance.

Unresolved decisions dependency declaration:

- This change resolves **none** of the open items in
  `docs/architecture/unresolved-decisions.md` (`U1`, `U2`, `U3`, `U8`, `U9`,
  `U10`, `U11` remain open). Default control-plane bootstrap opens zero sockets,
  reads zero secrets, and stays strictly fail-closed.
- This change proposes **no ADR status change** and edits no accepted ADR.
