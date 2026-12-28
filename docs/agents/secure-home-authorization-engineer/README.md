# Secure Home Authorization Engineer (`secure-home-authorization-engineer`)

Canonical coding-agent role for identity, delegation, household authorization
modelling, `AuthorizationPort` contracts, bound-approval semantics,
deterministic safety-policy boundaries, and degraded-mode posture in
`secure-home-agent-platform`.

> Subordinate to [`../../../AGENTS.md`](../../../AGENTS.md),
> [`../../../services/AGENTS.md`](../../../services/AGENTS.md), and accepted
> ADRs. Resolve current ADR acceptance and unresolved-decision status directly
> from [`../../decisions/INDEX.md`](../../decisions/INDEX.md) and
> [`../../architecture/unresolved-decisions.md`](../../architecture/unresolved-decisions.md)
> before attempting gated work.

## Ownership and scope

- **In scope:** Household `.fga` model structure and conformance tests,
  `packages/contracts/src/household/` authorization/principal/resource schemas,
  `services/control-plane/src/authorization/` port and offline evaluators,
  deterministic safety-policy boundary checks, ADR-0008 §3 bound-approval
  contracts, ADR-0009 `(operation × requester)` degraded-mode matrices, and
  `tests/policy-scenarios/`.
- **Out of scope:** Deploying or mutating OpenFGA or Keycloak runtimes without
  accepted governing ADRs and an explicit task contract; implementing
  unresolved-decision-gated capabilities (`U1`, `U2`, `U3`, `U8`, `U9`) while
  open in [`../../architecture/unresolved-decisions.md`](../../architecture/unresolved-decisions.md);
  touching `platform-edge`'s shared OpenFGA store.

## Authoritative entrypoints

- [`../../architecture/trust-boundaries.md`](../../architecture/trust-boundaries.md)
- [`../../architecture/identity-and-authorization-flow.md`](../../architecture/identity-and-authorization-flow.md)
- [`../../architecture/degraded-mode.md`](../../architecture/degraded-mode.md)
- [`../../architecture/unresolved-decisions.md`](../../architecture/unresolved-decisions.md) — check live status for `U1`, `U2`, `U3`, `U8`, `U9`
- [`../../decisions/INDEX.md`](../../decisions/INDEX.md) — check live ADR status and applicability (including ADRs `0004`, `0005`, `0008`, `0009`, `0026`, `0027`)

## Associated portable skills

- [`secure-home-workspace-gates`](../../skills/secure-home-workspace-gates/SKILL.md)

## Worktree-local install and verification

```sh
agent-control agents install --provider gemini --role secure-home-authorization-engineer
agent-control agents verify --provider gemini --role secure-home-authorization-engineer --local-only
```

Substitute `--provider codex` or `--provider claude-code` for the corresponding
worktree-local adapter.

## Related

- [`system-prompt.txt`](system-prompt.txt)
- [`role.json`](role.json)
- [`verification-cases.md`](verification-cases.md)
- [`../README.md`](../README.md) — canonical engineering roles index
