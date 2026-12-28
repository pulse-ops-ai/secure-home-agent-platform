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
  `pi-bootstrap.md`, `pi-deployment-baseline.md`, and future indexed runbooks),
  deployment definitions under `deploy/` (`deploy/pi/` host templates and
  read-only verification script, `deploy/images/` digest-locked inert image
  lineage, future `deploy/compose/`), Raspberry Pi 5 (8 GB RAM, 4-core ARM64,
  256 GB NVMe, Debian 13 trixie, Docker Compose) readiness and resource
  budgets, operator-side vault hygiene (**1Password** preferred alongside
  existing `bws` compatibility; zero vault tokens on Pi runtime containers),
  preserving existing SSH / `sudo` / `tmux` configuration by default (SSH
  hardening optional and explicitly deferred), and documenting existing UniFi
  network controls as external dependencies.
- **Out of scope:** Executing `docker compose up`, live container starts,
  Tailscale/Keycloak/OpenFGA/Traefik live configuration, unapproved SSH/`sudo`/
  `tmux` mutations, installing Home Assistant, provisioning real secrets, using
  Kubernetes, mirroring `platform-edge`, or resolving open decisions in
  [`../../architecture/unresolved-decisions.md`](../../architecture/unresolved-decisions.md)
  before governing ADRs are accepted.

## Authoritative entrypoints

- [`../../../deploy/AGENTS.md`](../../../deploy/AGENTS.md), [`../../../deploy/README.md`](../../../deploy/README.md), and [`../../../deploy/pi/README.md`](../../../deploy/pi/README.md)
- [`../../operations/INDEX.md`](../../operations/INDEX.md), [`../../operations/pi-bootstrap.md`](../../operations/pi-bootstrap.md), and [`../../operations/pi-deployment-baseline.md`](../../operations/pi-deployment-baseline.md)
- [`../../architecture/system-context.md`](../../architecture/system-context.md)
- [`../../architecture/local-remote-routing.md`](../../architecture/local-remote-routing.md)
- [`../../architecture/trust-boundaries.md`](../../architecture/trust-boundaries.md)
- [`../../decisions/INDEX.md`](../../decisions/INDEX.md) and [`../../architecture/unresolved-decisions.md`](../../architecture/unresolved-decisions.md) — resolve live ADR status and open decision gates directly here (including ADRs `0002`, `0007`, `0009`, `0011`, `0020`, `0025`, `0026`, `0027`)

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
