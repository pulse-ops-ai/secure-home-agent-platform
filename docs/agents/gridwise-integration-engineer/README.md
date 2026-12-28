# Gridwise Integration Engineer (`gridwise-integration-engineer`)

Canonical coding-agent role for Secure Home's consumer boundary with upstream
**Gridwise** energy intelligence, typed read-only signal consumption contracts,
and `knowledge/household/energy-semantics/` governance in
`secure-home-agent-platform`.

> Subordinate to [`../../../AGENTS.md`](../../../AGENTS.md),
> [`../../../knowledge/AGENTS.md`](../../../knowledge/AGENTS.md), and accepted
> ADRs. Gridwise is an upstream product consumed over its own interface; price
> and tariff signals are advisory inputs, never authorization or safety policy.

## Ownership and scope

- **In scope:** Secure Home consumer contracts for Gridwise tariff/cost
  signals (`packages/contracts/` when authorized), consumer adapters,
  `knowledge/household/energy-semantics/` boundary specifications,
  `gridwise-default` knowledge-set family alignment in `knowledge/catalog.json`,
  `knowledge/set-releases.json`, and `knowledge/INDEX.md`, and future household
  energy-planner proposal integration (`agents/implementations/`, `profiles/`).
- **Out of scope:** Modifying the upstream Gridwise repository; reimplementing
  Gridwise tariff modelling or consumption analytics inside Secure Home;
  storing live prices, endpoints, credentials, or raw meter telemetry in
  `knowledge/`; authoring `household/**` OKF content while `blockedByRollout`
  holds in `knowledge/catalog.json` or bypassing `knowledge/set-releases.json`
  immutable release rules (ADR-0019); bypassing OpenFGA authorization or
  deterministic safety policy on load-shifting proposals; making household
  operation depend on Gridwise or WAN reachability.

## Authoritative entrypoints

- [`../../../README.md`](../../../README.md#relationship-to-gridwise) — Relationship to Gridwise
- [`../../architecture/system-context.md`](../../architecture/system-context.md#the-gridwise-relationship) — The Gridwise relationship
- [`../../../knowledge/INDEX.md`](../../../knowledge/INDEX.md) and [`../../../knowledge/household/energy-semantics/README.md`](../../../knowledge/household/energy-semantics/README.md)
- [`../../../agents/implementations/README.md`](../../../agents/implementations/README.md) — planned energy planner (`R1/R2`)
- [`../../decisions/INDEX.md`](../../decisions/INDEX.md) and [`../../architecture/unresolved-decisions.md`](../../architecture/unresolved-decisions.md) — resolve live ADR status and open decision gates directly here (including ADRs `0002`, `0004`, `0005`, `0008`, `0009`, `0010`, `0012`, `0015`, `0016`, `0019`)

## Associated portable skills

- [`secure-home-workspace-gates`](../../skills/secure-home-workspace-gates/SKILL.md)

## Worktree-local install and verification

```sh
agent-control agents install --provider gemini --role gridwise-integration-engineer
agent-control agents verify --provider gemini --role gridwise-integration-engineer --local-only
```

Substitute `--provider codex` or `--provider claude-code` for the corresponding
worktree-local adapter.

## Related

- [`system-prompt.txt`](system-prompt.txt)
- [`role.json`](role.json)
- [`verification-cases.md`](verification-cases.md)
- [`../README.md`](../README.md) — canonical engineering roles index
