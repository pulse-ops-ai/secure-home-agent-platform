# apps/web

The household client application (`@secure-home/web`, Workspace Layer 99).

> **Status: interactive local text/CLI experience implemented (GitHub Issue #38); no Next.js scaffold yet.** Provides a pure, I/O-injected local text session and REPL (`InteractiveHomeStatusSession`, `processReplLine`, `runInteractiveRepl`) traversing the complete governed read-only vertical slice over real loopback HTTP. Full Next.js web UI, Keycloak BFF, and L6 internal identity envelope issuance remain open on their respective issues and unresolved decisions ([U2](../../docs/architecture/unresolved-decisions.md#u2), [U3](../../docs/architecture/unresolved-decisions.md#u3)).

## What belongs here

- Human-facing client experiences (`InteractiveHomeStatusSession` and deterministic text REPL in `src/session.ts` and `src/repl.ts`, and future web routes/pages once scaffolded).
- Consuming household status strictly through [`@secure-home/agent-home-status`](../../agents/implementations/typescript/home-status/) and [`@secure-home/agent-sdk`](../../packages/agent-sdk/) over real control-plane HTTP (`FetchAgentSdkTransport`).
- Explicit agent selection (`/agent home-status`), repeated natural-language questions, structured turn history, transparent degraded/staleness/audit warning display, and live switching of remote offline synthetic scenarios through the injected `ScenarioController` seam.

## What does not belong here

- **Authorization decisions.** The client renders decisions; it never makes one. Hiding a control is not authorization.
- **Direct `@secure-home/control-plane`, Home Assistant, OpenFGA, or database dependencies.**
- **Direct fixture answers or local state fabrication.** Every household question traverses `HomeStatusAgent` → `@secure-home/agent-sdk` → real HTTP `GET /v1/garage/doors/{doorId}/state`.
- **Secrets, tokens, or raw Home Assistant entity IDs in client output.**
- **Backend process behaviour.** Deployable backends live under [`../../services/`](../../services/).

## Launch Locally from a Clean Worktree

Run the interactive local text CLI (spawns the offline `#35` control-plane scenario server in a separate OS child process and connects over real loopback HTTP):

```sh
pnpm run demo:home-status
```

Run the deterministic non-interactive walkthrough across all 9 required synthetic household scenarios, sub-states, audit buffering, and read-only refusals:

```sh
pnpm run demo:home-status -- --walkthrough
```

Inside the interactive CLI:

- `/agent home-status` — explicitly select the read-only `R0` Home Status agent (`v1.0.0`) before asking questions
- `/scenarios` — list all 9 primary synthetic household scenarios (`closed`, `open`, `moving`, `contradictory`, `stale`, `ha-disconnected`, `authz-denied`, `authz-unavailable`, `multi-door`) plus variants (`opening`, `closing`, `partial`, `missing-sensor`, `authz-undelegated`, `audit-buffered`)
- `/scenario <name>` — switch the offline household scenario live
- `/status` — display selected agent, active scenario, caller posture, and configured canonical doors
- `/audit` — inspect sanitized run & control-plane audit evidence for the last turn
- `/help`, `/quit`, `/exit` — show commands or exit cleanly

## Governed by

[`../../AGENTS.md`](../../AGENTS.md) · ADRs [0004](../../docs/decisions/ADR-0004-treat-agents-as-clients.md), [0006](../../docs/decisions/ADR-0006-separate-agent-implementation-profile-run-and-automation.md), [0007](../../docs/decisions/ADR-0007-route-local-remote-and-cloud-execution-explicitly.md), [0009](../../docs/decisions/ADR-0009-define-degraded-mode-and-offline-authorization.md), [0012](../../docs/decisions/ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md)

## Validation

```sh
pnpm --filter @secure-home/web... run build
pnpm --filter @secure-home/web run lint
pnpm --filter @secure-home/web run typecheck
pnpm --filter @secure-home/web run test
```

## Related

- [Control Plane Garage API](../../services/control-plane/src/garage-api/README.md) — Governed `GET /v1/garage/doors/{doorId}/state` endpoint and offline scenario server
- [Home Status Agent](../../agents/implementations/typescript/home-status/README.md) — Offline deterministic read-only `R0` home-status agent
- [OpenSpec Change](../../openspec/changes/interactive-home-status-cli/proposal.md) — Specification, design, and assurance plan for Issue #38
