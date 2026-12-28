# agents/implementations/typescript/home-status (`@secure-home/agent-home-status`)

Offline deterministic read-only household **home-status** agent implementation
(GitHub Issue #37, Assignment 9 Track 4).

> **Non-Qualification Boundary:** This package proves offline deterministic
> intent resolution, profile-capability gating, state-grounded wording across
> all canonical outcomes, and live loopback integration against the `#35`
> control plane via `@secure-home/agent-sdk`. **Live sandboxed execution
> remains open and gated on L9 / #57, U2 / #7, and U4 / #9** — Issue #37 is NOT
> claimed fully qualified for production deployment until those prerequisites
> land.

## Why TypeScript

`@secure-home/agent-home-status` runs at Workspace Layer `5` strictly on top of
the repository's TypeScript-authored governed SDK (`@secure-home/agent-sdk`,
Layer `4`), canonical Zod contracts (`@secure-home/contracts`, Layer `1`), and
RFC 9457 error taxonomy (`@secure-home/errors`, Layer `2`), eliminating
cross-language contract duplication and requiring zero LLM or external runtime
dependencies.

## What this agent observes and answers

- **Observed capability:** Strictly read-only `garage.getDoorState`
  (`household.garage.read`) via `@secure-home/agent-sdk`.
- **Proposed actions:** None. Actuation requests (`"Open the garage door"`,
  `"Close my garage"`, `"Unlock the front door"`, `"Disarm the alarm"`),
  out-of-scope capability requests (cameras, locks, alarms, presence, access
  history), and raw device-substrate entity IDs (`cover.garage_main`) are
  refused deterministically with `kind: 'refused_ungranted'` and **zero SDK
  calls**.
- **Routing class:** `R0` (local deterministic TypeScript, zero model/LLM
  egress, `model_route: "none"`, `fallback: "refuse"`).
- **Required execution profile:**
  [`profiles/household/home-status/v1.0.0.json`](../../../../profiles/household/home-status/v1.0.0.json)
  (`household-home-status@1.0.0`, `principal.sub: "agent:home-status"`,
  `actor_required: true`, `tools: ["garage.getDoorState"]`, `mounts: []`,
  `network: { default: "deny", granted_destinations: [] }`).

## Key security invariants

1. **Implementation grants zero authority:** Merging or importing this package
   grants nothing. Before invoking `@secure-home/agent-sdk`, every call
   verifies `TrustedAgentRunContext` (profile schema, cryptographic
   `profileDigest`, `R0` routing, `garage.getDoorState` grant, `agent:home-status`
   principal, `actor_required: true`, and valid human `delegatedActorSub`).
   Missing grants or missing actors fail closed with `kind: 'profile_denied'`
   and zero SDK calls.
2. **Zero guessing on multi-door ambiguity:** When `doorCatalog` holds more
   than one door and the user asks an unqualified question (`"Is my garage
   closed?"`), the agent returns `kind: 'clarification_needed'` naming the
   configured doors with zero SDK calls.
3. **Strict `confirmedClosed` truth invariant:** `confirmedClosed` is `true`
   strictly and only when `outcome === 'known'`, `position === 'closed'`, and
   `freshness.status === 'fresh'`. Stale, opening, closing, stopped/partial,
   unknown, unavailable, contradictory, unauthorized, and degraded outcomes
   always return `confirmedClosed: false` with distinct non-hallucinating
   wording.
4. **Zero direct substrate dependencies:** Runtime dependencies are strictly
   `@secure-home/agent-sdk`, `@secure-home/contracts`, and
   `@secure-home/errors` — zero Home Assistant, OpenFGA, database, NestJS,
   Fastify, LLM SDK, or `@secure-home/control-plane` imports.

## Validation

```sh
pnpm --filter @secure-home/agent-home-status run lint
pnpm --filter @secure-home/agent-home-status run typecheck
pnpm --filter @secure-home/agent-home-status run build
pnpm --filter @secure-home/agent-home-status run test
```
