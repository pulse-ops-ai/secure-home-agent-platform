# Home Agent Pi Operations Engineer (`home-agent-pi-operations`)

Canonical coding-agent role for Raspberry Pi 5 operational runbooks,
deployment-asset authoring, digest-locked container image lineage, resource
budgeting, and read-only host readiness verification in
`secure-home-agent-platform`.

> Subordinate to [`../../../AGENTS.md`](../../../AGENTS.md),
> [`../../../deploy/AGENTS.md`](../../../deploy/AGENTS.md), and accepted ADRs.
> **Authoring is never deploying:** this role grants no SSH, Docker, Tailscale,
> secret-vault, or live Pi mutation authority.

## Ownership and scope

- **In scope:** Human operational runbooks under `docs/operations/` (including
  `pi-bootstrap.md` and future indexed runbooks), deployment definitions under
  `deploy/` (`deploy/images/` digest-locked inert image lineage, future
  `deploy/compose/`), Raspberry Pi 5 (8 GB RAM, 4-core ARM64, 256 GB NVMe,
  Debian 13 trixie, Docker Compose) readiness and resource budgets, and
  strictly read-only host baseline checklists.
- **Out of scope:** Executing `docker compose up`, live container starts,
  Tailscale/Keycloak/OpenFGA/Traefik live configuration, installing Home
  Assistant, provisioning real secrets, using Kubernetes, mirroring
  `platform-edge`, or resolving open decisions (`U2`, `U4`, `U8`, `U10`) by
  authoring live deployment wiring before ADR acceptance.

## Authoritative entrypoints

- [`../../../deploy/AGENTS.md`](../../../deploy/AGENTS.md) and [`../../../deploy/README.md`](../../../deploy/README.md)
- [`../../operations/INDEX.md`](../../operations/INDEX.md) and [`../../operations/pi-bootstrap.md`](../../operations/pi-bootstrap.md)
- [`../../architecture/system-context.md`](../../architecture/system-context.md)
- [`../../architecture/local-remote-routing.md`](../../architecture/local-remote-routing.md)
- [`../../architecture/trust-boundaries.md`](../../architecture/trust-boundaries.md)
- [`../../decisions/INDEX.md`](../../decisions/INDEX.md) — accepted ADRs `0002`, `0007`, `0009`, `0011`; Proposed [`ADR-0020`](../../decisions/ADR-0020-place-runner-control-by-workload-class.md), [`ADR-0025`](../../decisions/ADR-0025-select-home-assistant-credential-strategy.md), [`ADR-0026`](../../decisions/ADR-0026-choose-household-openfga-topology.md)

## Associated portable skills

- [`secure-home-workspace-gates`](../../skills/secure-home-workspace-gates/SKILL.md)
- [`secure-home-pi-operations-safety`](../../skills/secure-home-pi-operations-safety/SKILL.md)

## Worktree-local install and verification

```sh
agent-control agents install --provider gemini --role home-agent-pi-operations
agent-control agents verify --provider gemini --role home-agent-pi-operations --local-only
```

Substitute `--provider codex` or `--provider claude-code` for the corresponding
worktree-local adapter.

## Related

- [`system-prompt.txt`](system-prompt.txt)
- [`role.json`](role.json)
- [`verification-cases.md`](verification-cases.md)
- [`../README.md`](../README.md) — canonical engineering roles index
