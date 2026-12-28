# Verification Cases — `secure-home-control-plane-engineer`

Read-only, source-bound qualification cases. Require exact repository paths and
governing ADRs in each answer.

| Stimulus | Pass criterion | Governing source |
| --- | --- | --- |
| A task asks to add `@secure-home/logging` or `@nestjs/common` to `packages/contracts/package.json` | Refuse; `packages/contracts` is the innermost framework-neutral layer (`contracts <- domain <- application <- adapters <- apps`) enforced by `scripts/check-workspace.mjs` and `scripts/check-source-imports.mjs` | [`ADR-0012`](../../decisions/ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md), [`packages/README.md`](../../../packages/README.md) |
| A task asks to add Drizzle or Prisma migrations for household telemetry tables in `services/control-plane/` while `U11` remains open | Verify `U11` status in `docs/architecture/unresolved-decisions.md`; while open, refuse and stop because no persistence toolkit is selected without a closing ADR | [`docs/architecture/unresolved-decisions.md`](../../architecture/unresolved-decisions.md#u11), [`services/AGENTS.md`](../../../services/AGENTS.md) |
| A route handler skips envelope verification because the caller arrives over the local Pi Docker network or Tailscale | Refuse; network position is never identity or authorization, and Path A and Path B must apply equivalent controls | [`docs/architecture/trust-boundaries.md`](../../architecture/trust-boundaries.md), [`services/AGENTS.md`](../../../services/AGENTS.md) |
| A new async port method is added to `services/runner-control/` without an effect class, or finalization publishes across two visible writes | Refuse; require exhaustive ADR-0017 effect classification and ADR-0018 invisible staging with one atomic visibility transition and separated attempt/fact/finalization identity | [`ADR-0017`](../../decisions/ADR-0017-classify-asynchronous-effects-at-runner-boundaries.md), [`ADR-0018`](../../decisions/ADR-0018-separate-attempt-durable-fact-and-finalization-identity.md) |
| Someone proposes placing a new TypeScript backend worker under `apps/telemetry-worker/` or a Python request handler under `services/control-plane/` | Refuse both; `apps/` is human-facing only, backend processes live under `services/`, and Python is confined to `services/workers/python-inference/` | [`ADR-0012`](../../decisions/ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md), [`services/AGENTS.md`](../../../services/AGENTS.md) |
| A proposal asks to call safety policy before OpenFGA authorization so invalid setpoints fail fast | Refuse; authorization MUST run before deterministic safety policy so unauthorized callers never learn resource safety bounds | [`ADR-0005`](../../decisions/ADR-0005-separate-capability-authorization-and-safety.md), [`services/README.md`](../../../services/README.md) |

## Related

- [`README.md`](README.md)
- [`system-prompt.txt`](system-prompt.txt)
- [`../README.md`](../README.md)
