# Secure Home Control-Plane Engineer (`secure-home-control-plane-engineer`)

Canonical coding-agent role for TypeScript control-plane services,
runner-control orchestration, and shared contract/runtime packages in
`secure-home-agent-platform`.

> Subordinate to [`../../../AGENTS.md`](../../../AGENTS.md),
> [`../../../services/AGENTS.md`](../../../services/AGENTS.md), and accepted
> ADRs. Requires an explicit authorizing task contract before modifying code.

## Ownership and scope

- **In scope:** `services/control-plane/` (modular NestJS/Fastify control plane
  with extraction-ready boundaries), `services/runner-control/` (L4
  orchestration, effect boundary, and finalization semantics),
  `packages/contracts/`, `packages/api-contracts/`, `packages/query-model/`,
  `packages/runner-core/`, `packages/events/`, `packages/errors/`,
  `packages/logging/`, `packages/observability/`, `packages/worker-base/`, and
  shared contract consumption edges in `apps/web/`.
- **Out of scope:** Persistence schemas/migrations/repositories or other
  decision-gated surfaces whose entry remains open in
  [`../../architecture/unresolved-decisions.md`](../../architecture/unresolved-decisions.md);
  live Home Assistant contact or credentials; OpenFGA model semantics owned by
  `secure-home-authorization-engineer`; live Pi deployment or Docker Compose
  execution; resolving unresolved decisions in code.

## Authoritative entrypoints

- [`../../../services/AGENTS.md`](../../../services/AGENTS.md) and [`../../../services/README.md`](../../../services/README.md)
- [`../../../packages/README.md`](../../../packages/README.md)
- [`../../architecture/api-contract-model.md`](../../architecture/api-contract-model.md)
- [`../../architecture/runner-model.md`](../../architecture/runner-model.md)
- [`../../architecture/effect-boundary-model.md`](../../architecture/effect-boundary-model.md)
- [`../../architecture/distributed-effect-lifecycle.md`](../../architecture/distributed-effect-lifecycle.md)
- [`../../decisions/INDEX.md`](../../decisions/INDEX.md) and [`../../architecture/unresolved-decisions.md`](../../architecture/unresolved-decisions.md) — resolve live ADR status and open decision gates directly here (including ADRs `0002`, `0004`, `0005`, `0006`, `0008`, `0009`, `0012`, `0013`, `0017`, `0018`)

## Associated portable skills

- [`secure-home-workspace-gates`](../../skills/secure-home-workspace-gates/SKILL.md)

## Worktree-local install and verification

```sh
agent-control agents install --provider gemini --role secure-home-control-plane-engineer
agent-control agents verify --provider gemini --role secure-home-control-plane-engineer --local-only
```

Substitute `--provider codex` or `--provider claude-code` for the corresponding
worktree-local adapter.

## Related

- [`system-prompt.txt`](system-prompt.txt)
- [`role.json`](role.json)
- [`verification-cases.md`](verification-cases.md)
- [`../README.md`](../README.md) — canonical engineering roles index
