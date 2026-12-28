# `@secure-home/agent-sdk`

Governed, capability-scoped household agent SDK (GitHub Issue #36).

## Purpose

`@secure-home/agent-sdk` gives household agent runtimes a narrow, typed,
fail-closed client over the control-plane HTTP API without ever granting raw
HTTP access, actuation capabilities, or direct reach into Home Assistant,
OpenFGA, databases, or `@secure-home/control-plane` internals.

## Approved Capability Surface

This package currently exposes **exactly one** read-only household operation,
derived strictly from `GetGarageDoorState` in `@secure-home/api-contracts`:

| Operation ID | Capability | Side Effect | Sensitivity | MCP Eligible |
| --- | --- | --- | --- | --- |
| `garage.getDoorState` | `household.garage.read` | `read-only` | `household-sensitive` | `false` |

Execution-profile declarations are exported as:

- `GARAGE_DOOR_STATE_TOOL_DECLARATION`
- `AGENT_SDK_APPROVED_TOOLS`
- `AGENT_SDK_CAPABILITY_CATALOG`

## Security & Boundary Invariants

1. **No generic HTTP escape hatch:** The SDK exposes ONLY
   `getGarageDoorState(input, context?)` and `capabilities`. There are zero
   `request`, `get`, `post`, `put`, `delete`, or `fetch` methods and zero
   actuation, camera, lock, alarm, presence, or history methods.
2. **Client-side contract validation before transport:** Every call validates
   `{ doorId }` locally via `validateOperationInput(GetGarageDoorState, ...)`
   and explicitly rejects raw Home Assistant entity IDs (`cover.garage_main`),
   human aliases (`main garage`), prototype keys, traversal segments, and extra
   fields with `kind: 'invalid_input', source: 'client'` before reading
   credentials or sending a request.
3. **Spoofing-safe wire headers:** Sends only `authorization`, `accept`,
   `x-correlation-id`, `x-request-id`, and optional `x-causation-id`. Never
   sends untrusted identity/run headers (`x-run-id`, `x-agent-profile-id`,
   `x-secure-home-*`, `x-principal-*`, `x-actor-*`, etc.). Governed
   `runAttribution` is preserved on structured results for local runtime audit
   correlation.
4. **Non-collapsed typed outcomes:** Returns a strict discriminated union
   (`GetGarageDoorStateResult`) preserving `ok` (`known` fresh/stale, `unknown`,
   `unavailable`, `ambiguous` + typed warnings), `unauthenticated` (`401`),
   `denied` (`403` including `authorization.delegation_denied` and
   `authorization.binding_failure`), `not_found` (`404`),
   `ambiguous_topology` (`409`), `invalid_input` (`400`),
   `degraded_unavailable` (`503`), and fail-closed `transport_error`.
5. **Strict response validation & zero credential leaks:** Validates `200`
   bodies via `validateOperationResponse(GetGarageDoorState, ...)`, validates
   error bodies via `ProblemDetails` (`application/problem+json`), disables
   automatic HTTP redirects (`redirect: 'manual'`), enforces bounded timeouts
   via `AbortController`, and redacts tokens from errors and synthetic call
   telemetry.

## Layering & Dependencies

Placed at Layer `4` in `scripts/workspace-model.mjs`, depending strictly inward
on:

- `@secure-home/contracts` (Layer 1)
- `@secure-home/errors` (Layer 2)
- `@secure-home/api-contracts` (Layer 3)

Zero external runtime dependencies.

## Validation

```sh
pnpm --filter @secure-home/agent-sdk... run build
pnpm --filter @secure-home/agent-sdk run lint
pnpm --filter @secure-home/agent-sdk run typecheck
pnpm --filter @secure-home/agent-sdk run test
```
