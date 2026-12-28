# Change Proposal: governed-agent-sdk

## Why

GitHub Issue #36 delivers `@secure-home/agent-sdk` — the narrow, governed,
capability-scoped household agent SDK for Assignment 9 Track 3.

With the platform operation catalog (`#28` `@secure-home/api-contracts`),
stable RFC 9457 error taxonomy (`@secure-home/errors`), and governed read-only
`GET /v1/garage/doors/{doorId}/state` product API (`#35`
`@secure-home/control-plane`) verified in place, agent runtimes need a
strictly bounded TypeScript SDK that exposes ONLY approved read-only household
operations without granting arbitrary HTTP egress, actuation methods, or
direct reach into Home Assistant, OpenFGA, databases, or control-plane
internals.

## Problem

- **What happens today:** There is no `@secure-home/agent-sdk` package in the
  workspace; any future agent implementation would have to hand-roll HTTP
  requests, header construction, contract validation, and RFC 9457 error
  mapping — inviting generic HTTP escape hatches, raw Home Assistant entity ID
  usage, spoofed identity header mistakes, collapsed error handling, or
  credential leakage.
- **What should be possible instead:** Agent runtimes import
  `@secure-home/agent-sdk` (Layer 4), obtain execution-profile-ready
  capability declarations (`GARAGE_DOOR_STATE_TOOL_DECLARATION`,
  `AGENT_SDK_APPROVED_TOOLS`, `AGENT_SDK_CAPABILITY_CATALOG`), invoke strictly
  `getGarageDoorState({ doorId }, context?)`, get fail-closed client-side
  contract validation before transport, receive a strict non-collapsed
  discriminated outcome union (`GetGarageDoorStateResult`), and test offline
  deterministically via `SyntheticAgentSdkTransport` or over real HTTP via
  `FetchAgentSdkTransport`.
- **Who is affected:** Future household agent runtimes, execution-profile
  governance, and control-plane contract verification suites.
- **Consequence of leaving unchanged:** Agents lack a governed, auditable,
  contract-enforced client boundary and risk collapsing `stale`, `unknown`,
  `unavailable`, `ambiguous`, `401`, `403`, `409`, and `503` into generic
  errors.

## Proposed Capability

Create `packages/agent-sdk/` (`@secure-home/agent-sdk`, Layer 4) and live `#35`
contract tests:

1. **Workspace Registration & Inward Layering:** Register
   `'packages/agent-sdk': 4` in `scripts/workspace-model.mjs`, narrowly admit
   `'packages/agent-sdk'` in `packages/contracts/src/conformance/inertness.test.ts`
   (`C-EX-004`), and declare ONLY `@secure-home/contracts`,
   `@secure-home/errors`, and `@secure-home/api-contracts` as runtime
   dependencies (zero external runtime dependencies, zero control-plane/HA/
   OpenFGA/DB/NestJS/Fastify dependencies), conforming 100% to Track 2 TS7
   admission and repository Oxlint policy.
2. **Narrow Read-Only Capability Surface:** Export
   `GARAGE_DOOR_STATE_TOOL_DECLARATION`, `AGENT_SDK_APPROVED_TOOLS`, and
   `AGENT_SDK_CAPABILITY_CATALOG` derived directly from `GetGarageDoorState`
   (`mcp.eligible: false`), and `createHouseholdAgentSdk` exposing strictly
   `getGarageDoorState(input, context?)` with ZERO generic HTTP methods and
   ZERO actuation or non-garage-read capabilities.
3. **Fail-Closed Client Validation, Spoofing-Safe Headers & Typed Union:**
   Validate `baseUrl` strictly at construction; validate `{ doorId }` locally
   via `validateOperationInput(GetGarageDoorState, ...)` plus raw Home
   Assistant entity ID and prototype-key rejection BEFORE reading credentials
   or touching transport; send ONLY `authorization`, `accept`,
   `x-correlation-id`, `x-request-id`, and optional `x-causation-id` (zero
   spoofed identity/run headers); validate every `200` body against
   `validateOperationResponse(GetGarageDoorState, ...)` and every error body
   against `ProblemDetails` (`application/problem+json`); return a strict
   non-collapsed `GetGarageDoorStateResult` discriminated union with redacted
   zero-leak transport errors, `AbortController` timeouts, `FetchAgentSdkTransport`,
   and deterministic offline `SyntheticAgentSdkTransport`.
4. **Unit, Boundary, and Live `#35` Contract Verification:** Add unit +
   architecture boundary tests in `packages/agent-sdk/src/agent-sdk.test.ts`
   and live real-HTTP contract tests in
   `services/control-plane/src/garage-api/agent-sdk.contract.test.ts` (wiring
   `@secure-home/agent-sdk` strictly in `services/control-plane`
   `devDependencies`).

## Scope

### In scope

- `scripts/workspace-model.mjs` (`'packages/agent-sdk': 4`)
- `packages/contracts/src/conformance/inertness.test.ts` (narrow Issue #36 admission)
- `packages/agent-sdk/**`
- `services/control-plane/package.json` (`devDependencies` + `deps` only; `typecheck` and `build` byte-identical) & `pnpm-lock.yaml`
- `services/control-plane/src/garage-api/agent-sdk.contract.test.ts`
- `openspec/changes/governed-agent-sdk/**`

### Out of scope

- Any generic HTTP client export (`request`, `get`, `post`, `fetch`, arbitrary URLs/paths).
- Any actuation, camera, lock, alarm, presence, or history capabilities.
- Enabling MCP tool exposure (`mcp.eligible` remains `false`).
- Live Home Assistant, Keycloak, OpenFGA, or database connections (`U1`, `U2`,
  `U3`, `U8`, `U9`, `U10`, and `U11` out of the current `U1-U11` set remain open).

## Affected Areas

- `scripts/workspace-model.mjs`
- `packages/contracts/src/conformance/inertness.test.ts`
- `packages/agent-sdk/**`
- `services/control-plane/package.json`, `pnpm-lock.yaml`, `services/control-plane/src/garage-api/agent-sdk.contract.test.ts`
- `openspec/changes/governed-agent-sdk/**`

## Governance

Governing accepted ADRs from `docs/decisions/INDEX.md`:

- **ADR-0001** — security-first architecture and fail-closed defaults.
- **ADR-0004** — distinct `user`/`service`/`agent` principal identity and anti-spoofing boundary discipline.
- **ADR-0005** — separated authentication, authorization, and state mediation with named `deciding_control`.
- **ADR-0008** — canonical provider-neutral household identity and non-disclosing authorization outcomes.
- **ADR-0009** — explicit degraded-mode refusal handling (`unavailable_dependency`) and non-silent staleness/warnings.
- **ADR-0012** — strict inward dependency layering, single-source Zod operation contracts, and RFC 9457 ProblemDetails.
- **ADR-0022** — repository-owned Oxlint compliance and TypeScript 7.0.2 compiler authority.

Unresolved decisions dependency declaration:

- This change resolves **none** of the open items in
  `docs/architecture/unresolved-decisions.md` (`U1-U11` remain open).
- This change proposes **no ADR status change** and edits no accepted ADR.
