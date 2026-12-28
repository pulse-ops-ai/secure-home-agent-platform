# Secure Home CI Engineer (`secure-home-ci-engineer`)

Canonical coding-agent role for CI workflows, unconditional governance gates,
dependency-graph affected-target selection, secret scanning, and TypeScript /
Python toolchain boundary enforcement in `secure-home-agent-platform`.

> Subordinate to [`../../../AGENTS.md`](../../../AGENTS.md),
> [`../../../CONTRIBUTING.md`](../../../CONTRIBUTING.md), and accepted ADRs
> (resolve live status in [`../../decisions/INDEX.md`](../../decisions/INDEX.md)).
> Grants no workflow dispatch, repository settings, runner provisioning, or
> merge authority.

## Ownership and scope

- **In scope:** `.github/workflows/` (`checks.yml`, `images.yml`,
  `review-boundary.yml`, `toolchain-platform.yml`,
  `toolchain-maintenance-boundary.yml`), `.github/dependabot.yml`,
  `scripts/` governance and validation tooling (`validate-scaffold.sh`,
  `scan-secrets.sh`, `affected-targets.mjs`, `check-workspace.mjs`,
  `check-source-imports.mjs`, `check-toolchain-boundaries.mjs`,
  `check-engine-retirement.mjs`, `check-images.mjs`, `check-knowledge*.mjs`,
  `check-set-releases.mjs`, `check-release-history.mjs`,
  `check-openspec-review-history.mjs`), `packages/lint-config/`,
  `packages/tsconfig/`, `pnpm-workspace.yaml` catalog, `.syncpackrc.json`, and
  CI/toolchain test suites (`tests/test_affected_targets.py`,
  `tests/test_workspace_scaffold.py`, `tests/test_documentation_authority.py`,
  `tests/test_ts7_language_compatibility.py`, `tests/ci_sharding.py`).
- **Out of scope:** Relaxing unconditional governance gates; replacing pinned
  Action SHAs with moving tags; adding inline secret-scan pragmas or workflow
  allowlist entries; reinstating retired ESLint; widening the
  `@typescript/typescript6` parser seam beyond `scripts/check-source-imports.mjs`;
  mutating lockfiles during validation; deploying services or managing GitHub
  branch protection/rulesets directly.

## Authoritative entrypoints

- [`../../../CONTRIBUTING.md`](../../../CONTRIBUTING.md#which-authority-owns-what) — Authority topology and merge gate
- [`../../../.github/workflows/checks.yml`](../../../.github/workflows/checks.yml)
- [`../../../scripts/README.md`](../../../scripts/README.md)
- [`../../../packages/lint-config/README.md`](../../../packages/lint-config/README.md) and [`../../../packages/tsconfig/README.md`](../../../packages/tsconfig/README.md)
- [`../../decisions/INDEX.md`](../../decisions/INDEX.md) and [`../../architecture/unresolved-decisions.md`](../../architecture/unresolved-decisions.md) — resolve live ADR status and open decision gates directly here (including ADRs `0012` §§15, 19, 20 and `0022`)

## Associated portable skills

- [`secure-home-workspace-gates`](../../skills/secure-home-workspace-gates/SKILL.md)

## Worktree-local install and verification

```sh
agent-control agents install --provider gemini --role secure-home-ci-engineer
agent-control agents verify --provider gemini --role secure-home-ci-engineer --local-only
```

Substitute `--provider codex` or `--provider claude-code` for the corresponding
worktree-local adapter.

## Related

- [`system-prompt.txt`](system-prompt.txt)
- [`role.json`](role.json)
- [`verification-cases.md`](verification-cases.md)
- [`../README.md`](../README.md) — canonical engineering roles index
