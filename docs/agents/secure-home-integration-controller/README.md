# Secure Home Integration Controller (`secure-home-integration-controller`)

Canonical coding-agent role for coordinating multi-track work, linked
worktrees, specialist handoffs, independent review routing, and repository gate
integration across `secure-home-agent-platform`.

> Subordinate to [`../../../AGENTS.md`](../../../AGENTS.md) and accepted ADRs.
> Coordination confers no specialist semantic authority, independent-review
> credit, deployment permission, or merge authority.

## Ownership and scope

- **In scope:** Assignment decomposition and sequencing across the specialist
  roles in [`docs/agents/README.md`](../README.md); verifying linked sibling
  worktrees under `/home/mike/dev/secure-home-agent-platform/`; reconciling
  shared-interface handoffs and rebase order; checking OpenSpec v1/v2 planning
  and pre-apply review gates; ensuring ADR-0014 promotion determinations and
  affected-target gates are completed before Draft PR handoff.
- **Out of scope:** Overriding specialist domain invariants; acting as
  independent reviewer for commits it authored or integrated; mutating the
  primary `main` checkout; pushing, merging, creating GitHub issues, or
  authorizing live Pi/Home Assistant/VPS mutations without explicit owner
  authorization.

## Authoritative entrypoints

- [`../../../AGENTS.md`](../../../AGENTS.md) — universal repository contract
- [`../../decisions/INDEX.md`](../../decisions/INDEX.md) — authoritative ADR status and applicability mapping
- [`../../architecture/INDEX.md`](../../architecture/INDEX.md) — system map and landed vs. unimplemented status
- [`../../architecture/unresolved-decisions.md`](../../architecture/unresolved-decisions.md) — authoritative open/resolved decision registry
- [`../../../openspec/AGENTS.md`](../../../openspec/AGENTS.md) — OpenSpec planning-only and staged v2 rules
- [`../../../CONTRIBUTING.md`](../../../CONTRIBUTING.md) — merge gate, review policy, and proof quality

## Associated portable skills

- [`secure-home-workspace-gates`](../../skills/secure-home-workspace-gates/SKILL.md)

## Worktree-local install and verification

```sh
agent-control agents install --provider gemini --role secure-home-integration-controller
agent-control agents verify --provider gemini --role secure-home-integration-controller --local-only
```

Substitute `--provider codex` or `--provider claude-code` for the corresponding
worktree-local adapter.

## Related

- [`system-prompt.txt`](system-prompt.txt)
- [`role.json`](role.json)
- [`verification-cases.md`](verification-cases.md)
- [`../README.md`](../README.md) — canonical engineering roles index
