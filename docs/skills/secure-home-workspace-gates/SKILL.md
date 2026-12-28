---
name: secure-home-workspace-gates
description: Apply Secure Home linked-worktree rules, pinned toolchains, lockfile-safe repository gates, and honest verification reporting
---

# Secure Home Workspace and Gate Workflow

This is a **coding-agent** operational checklist projected by `agent-control`.
It is distinct from runtime OKF modules under `knowledge/` and from household
runtime agents under `agents/` and `profiles/`. It confers no execution,
deployment, push, or merge authority; `AGENTS.md`, accepted ADRs, and
`CONTRIBUTING.md` remain authoritative.

## 1. Verify worktree and branch before editing

1. Confirm you are in your assigned linked sibling worktree directly under
   `/home/mike/dev/secure-home-agent-platform/<assignment-slug>`, never in the
   primary checkout (`/home/mike/dev/secure-home-agent-platform/secure-home-agent-platform`
   on `main`), `/tmp`, or another assignment's worktree:

```sh
agent-control worktree list
git branch --show-current
git status --short
```

2. Confirm the branch is non-`main` (`<type>/<short-kebab-summary>`) and record
   the exact base commit SHA (`git rev-parse HEAD`).
3. Read `docs/decisions/INDEX.md` ("which ADRs apply"), the nearest nested
   `AGENTS.md`, and the target directory's `README.md` before changing files.

## 2. Use the pinned environment without mutating lockfiles

When running Node/pnpm or Python/uv checks on the developer host:

```sh
export PATH="/home/mike/.nvm/versions/node/v24.18.1/bin:$PATH"
export UV_PYTHON=3.13
```

- Never run unlocked installs during validation: use `pnpm install --frozen-lockfile`
  and `uv sync --all-packages --locked` only.
- Never install global `pnpm`; Corepack provisions the version pinned by
  `packageManager` in `package.json`.

## 3. Run the applicable repository gates

Always run at least the dependency-light governance checks after adding, moving,
or editing files:

```sh
bash scripts/validate-scaffold.sh
bash scripts/scan-secrets.sh
```

For workspace, policy, formatting, and docs/tooling changes, run:

```sh
pnpm run format:check
pnpm run check:workspace
pnpm run check:imports
pnpm run check:lint-policy
```

For targeted governance Python checks (avoid running the full serial
`tests/test_governance_state.py` suite locally unless specifically assigned):

```sh
uv run pytest tests/test_documentation_authority.py tests/test_workspace_scaffold.py tests/test_affected_targets.py tests/test_ts7_language_compatibility.py
uv run pytest tests/test_governance_state.py -k "consumer or pr131 or isolated_genesis"
```

When changing TypeScript workspace members, also run `pnpm run deps:check` and
the affected `lint`, `typecheck`, `test`, and `build` targets (compute targets
with `node scripts/affected-targets.mjs <changed-files...>`). When changing the
admitted Python inference worker under `services/workers/python-inference/`,
run `uv run ruff check .`, `uv run ruff format --check .`, `uv run mypy`, and
`uv run pytest`.

## 4. Check ADR-0014 and report honestly

- Record whether any durable architectural or operational truth was discovered
  and whether promotion is required (a recorded negative answer satisfies
  ADR-0014).
- Report exact commands run, real outputs, governing ADRs, and **every skipped
  check with the reason** — never report silent skips or unverified success.
- Ensure every claimed proof satisfies `CONTRIBUTING.md` ("Proof quality"):
  positive control plus adversarial perturbation failing for the intended reason.
