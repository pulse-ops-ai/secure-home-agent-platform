# Design: governed-agent-sdk

## Context

This design implements GitHub Issue #36 — `@secure-home/agent-sdk` (Assignment
9 Track 3) — providing a narrow, capability-scoped TypeScript SDK over the
governed `#35` `GET /v1/garage/doors/{doorId}/state` control-plane endpoint
while strictly enforcing ADR-0001, ADR-0004, ADR-0005, ADR-0008, ADR-0009,
ADR-0012, and ADR-0022.

## Goals

- Register `@secure-home/agent-sdk` at Layer 4 with strictly inward contract
  dependencies (`contracts`, `errors`, `api-contracts`) and zero external
  runtime dependencies.
- Export execution-profile-ready capability declarations derived strictly from
  `GetGarageDoorState` (`mcp.eligible: false`).
- Expose strictly `getGarageDoorState(input, context?)` with zero generic HTTP
  methods and zero actuation capabilities.
- Enforce fail-closed local input validation, spoofing-safe wire headers,
  strict response/ProblemDetails contract validation, redacted error handling,
  bounded `AbortController` timeouts, real `FetchAgentSdkTransport`, and
  deterministic offline `SyntheticAgentSdkTransport`.
- Prove real end-to-end HTTP compatibility against `#35`'s
  `startGovernedControlPlane(...)` in `services/control-plane` dev-only
  contract tests.

## Non-Goals

- Exposing any generic HTTP request method (`request`, `get`, `post`, `fetch`).
- Exposing any actuation, camera, lock, alarm, presence, or history operation.
- Enabling MCP tool exposure (`mcp.eligible` remains `false`).
- Connecting to live Home Assistant, Keycloak, OpenFGA, or database services.

## Proposed Architecture

```text
packages/agent-sdk/
  ├── package.json            Layer 4, runtime deps: contracts, errors, api-contracts ONLY
  ├── tsconfig.json           Extends @secure-home/tsconfig/test (types: ["node"])
  ├── tsconfig.build.json     Extends @secure-home/tsconfig/library (types: ["node"])
  ├── vitest.config.ts        Shared package Vitest config
  ├── README.md               Boundary & capability documentation
  └── src/
      ├── types.ts            Narrow input, context, transport, and discriminated union types
      ├── capabilities.ts     GARAGE_DOOR_STATE_TOOL_DECLARATION & catalog from GetGarageDoorState
      ├── validation.ts       BaseUrl hardening, local GetGarageDoorState + raw HA ID validation, redaction
      ├── transport.ts        FetchAgentSdkTransport (redirect: manual) & SyntheticAgentSdkTransport
      ├── client.ts           createHouseholdAgentSdk exposing ONLY capabilities + getGarageDoorState
      ├── index.ts            Frozen narrow public export surface
      └── agent-sdk.test.ts   Unit, security, negative, and architecture boundary tests

services/control-plane/src/garage-api/
  └── agent-sdk.contract.test.ts   Live FetchAgentSdkTransport contract tests against #35 server
```

## Decisions

### D1: Single-source capability declarations from `GetGarageDoorState`

- **Decision:** Derive `GARAGE_DOOR_STATE_TOOL_DECLARATION`,
  `AGENT_SDK_APPROVED_TOOLS`, and `AGENT_SDK_CAPABILITY_CATALOG` directly from
  `GetGarageDoorState`, `GarageDoorStateParams`, and
  `GarageDoorStateResourceResponse`.
- **Rationale:** Guarantees execution profiles and agent tooling can never
  drift from the authoritative operation contract (`operationId`, `capability`,
  `sensitivity`, `sideEffect`, `degradedMode`, `mcp.eligible: false`, schemas).

### D2: Keep governed `runAttribution` client-side; send ONLY spoofing-safe wire headers

- **Decision:** Restrict outbound HTTP headers strictly to `accept`,
  `authorization`, `x-correlation-id`, `x-request-id`, and optional
  `x-causation-id`. Preserve `runAttribution` (`runId`, `profileId`,
  `profileVersion`) on typed SDK results without emitting `x-run-id`,
  `x-agent-profile-id`, or `x-secure-home-*` wire headers.
- **Rationale:** Aligns directly with `#32`'s `spoofing-guard.ts`, which
  rejects untrusted identity/run headers fail-closed (`401`). Verified
  principal/run claims enter the control plane solely through the Bearer token.

### D3: Local fail-closed `doorId` validation before credential lookup or transport

- **Decision:** Validate `{ doorId }` with
  `validateOperationInput(GetGarageDoorState, { params: input })` plus explicit
  guards against raw `<domain>.<object_id>` Home Assistant entity IDs,
  prototype keys (`__proto__`, `constructor`, `prototype`), and `..` traversal
  before invoking `tokenProvider` or `transport.send`.
- **Rationale:** Eliminates unnecessary credential touches and network traffic
  for malformed or substrate-shaped inputs while never echoing rejected raw
  identifiers into `ProblemDetails.instance` or diagnostics.

### D4: Non-collapsed discriminated result union with strict response validation

- **Decision:** Return a frozen `GetGarageDoorStateResult` discriminated union
  covering `ok`, `unauthenticated`, `denied`, `ambiguous_topology`,
  `not_found`, `invalid_input`, `degraded_unavailable`, and `transport_error`,
  requiring `application/json` + `validateOperationResponse` + matching
  `resource.id` on `200`, `application/problem+json` + `ProblemDetails` on
  handled error statuses, and `redirect: 'manual'` on `fetch`.
- **Rationale:** Prevents agent runtimes from collapsing staleness, ambiguity,
  denials, or degraded refusals into generic `Error` exceptions and prevents
  Bearer tokens from following unexpected HTTP redirects.
