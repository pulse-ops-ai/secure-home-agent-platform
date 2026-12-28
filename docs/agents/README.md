# docs/agents/ — Canonical Engineering Agents

Canonical, provider-neutral **coding-agent** role definitions for
`secure-home-agent-platform`, structured to the Appetura `agent-control`
worktree-local installation contract (ACP-AGI-1 and ACP-AGI-2).

> **Coding agents vs. household runtime agents.** Everything in this directory
> defines **engineering coding-agent roles** that operate on this repository in
> a developer worktree. It is strictly separate from **household runtime agents**
> under [`../../agents/`](../../agents/) and [`../../profiles/`](../../profiles/),
> which are untrusted product components governed by the platform's own runtime
> controls ([ADR-0004](../decisions/ADR-0004-treat-agents-as-clients.md),
> [`../../AGENTS.md`](../../AGENTS.md#two-kinds-of-agent--do-not-confuse-them)).

> **Subordinate to repository authority.** These source definitions never
> override accepted ADRs ([`../decisions/INDEX.md`](../decisions/INDEX.md)),
> [`../architecture/INDEX.md`](../architecture/INDEX.md), or the applicable
> [`../../AGENTS.md`](../../AGENTS.md) and nested `AGENTS.md` files. Resolve
> current ADR lifecycle status, unresolved-decision status, and governance state
> directly from [`../decisions/INDEX.md`](../decisions/INDEX.md),
> [`../architecture/unresolved-decisions.md`](../architecture/unresolved-decisions.md),
> [`../../AGENTS.md`](../../AGENTS.md), and canonical governance state once
> activated — never from duplicated status snapshots. Installing a role renders
> worktree-local provider files only; it grants no execution, deployment, merge,
> credential, or Home Assistant authority
> ([ADR-0014](../decisions/ADR-0014-promote-durable-lessons-into-canonical-architecture-and-portable-knowledge.md)).

## What belongs here

- [`shared/working-contract.txt`](shared/working-contract.txt) — shared
  engineering contract composed ahead of every role prompt by `agent-control`.
- One directory per canonical engineering role (`docs/agents/<role>/`) holding:
  - `system-prompt.txt` — role-specific plain-text instructions (UTF-8, LF,
    without ATX headings or setext/frontmatter delimiter lines so Gemini
    projection succeeds deterministically).
  - `role.json` — `agent-control-role/v1` description and portable skill
    associations (`docs/skills/<skill-id>/`).
  - `README.md` — human-readable role reference, authoritative entrypoints, and
    boundaries.
  - `verification-cases.md` — read-only, source-bound verification cases.

## What does not belong here

- **Household agents, runtime adapters, or execution profiles** — those live in
  [`../../agents/`](../../agents/) and [`../../profiles/`](../../profiles/).
- **Runtime OKF portable knowledge modules** — those live in
  [`../../knowledge/`](../../knowledge/).
- **Existing provider adapters** — [`../../CLAUDE.md`](../../CLAUDE.md),
  [`../../.github/copilot-instructions.md`](../../.github/copilot-instructions.md),
  [`../../.github/agents/`](../../.github/agents/), and the tracked OpenSpec
  workflow under [`../../.claude/`](../../.claude/) remain preserved in place.
- **Mutable ADR status inventories, live assignments, task routes, session IDs,
  secrets, or generated provider outputs** — generated files live untracked and
  Git-ignored inside the active worktree.

## Canonical engineering roles

| Role | Primary ownership | Key boundaries | Portable skills | Files |
| --- | --- | --- | --- | --- |
| `secure-home-integration-controller` | Multi-track assignment coordination, linked worktrees, handoffs, review routing, and gate integration | No specialist semantic takeover; never self-reviews; no primary edits; no unauthorized push/merge/issue creation | `secure-home-workspace-gates` | [README](secure-home-integration-controller/README.md) · [prompt](secure-home-integration-controller/system-prompt.txt) · [manifest](secure-home-integration-controller/role.json) · [cases](secure-home-integration-controller/verification-cases.md) |
| `secure-home-control-plane-engineer` | `services/control-plane/`, `services/runner-control/`, shared TypeScript packages (`contracts`, `runner-core`, `worker-base`), Zod single-source contracts | Inward dependency rule; no network-position trust; honor open persistence/runtime decision gates; no live HA or real secrets | `secure-home-workspace-gates` | [README](secure-home-control-plane-engineer/README.md) · [prompt](secure-home-control-plane-engineer/system-prompt.txt) · [manifest](secure-home-control-plane-engineer/role.json) · [cases](secure-home-control-plane-engineer/verification-cases.md) |
| `secure-home-authorization-engineer` | Identity/delegation flows, household OpenFGA model structure, `AuthorizationPort`, bound approvals, deterministic safety policy, ADR-0009 degraded mode | Three-control separation; payload-free PDP; no model in safety path; fail closed on undecidable authz; honor open offline-authz/caching/topology gates | `secure-home-workspace-gates` | [README](secure-home-authorization-engineer/README.md) · [prompt](secure-home-authorization-engineer/system-prompt.txt) · [manifest](secure-home-authorization-engineer/role.json) · [cases](secure-home-authorization-engineer/verification-cases.md) |
| `home-agent-pi-operations` | Raspberry Pi 5 runbooks (`docs/operations/`), `deploy/` assets (`deploy/pi/`, `deploy/images/`), digest-locked inert image lineage, host readiness and resource budgets | Authoring is not deploying; no unauthorized live Pi mutation; 1Password preferred vault (alongside `bws` compatibility), preserve existing SSH/`sudo`/`tmux` by default, UniFi documented external dependency; no Kubernetes or real secrets/tailnet IDs | `secure-home-workspace-gates`, `secure-home-pi-operations-safety` | [README](home-agent-pi-operations/README.md) · [prompt](home-agent-pi-operations/system-prompt.txt) · [manifest](home-agent-pi-operations/role.json) · [cases](home-agent-pi-operations/verification-cases.md) |
| `secure-home-device-integration-engineer` | Offline Home Assistant read-only WebSocket client, household topology/state ingestion, future extraction-ready `action-gateway` mediation | Zero live HA contact or actuation; keep 7-command allowlist closed; single B6 credential boundary; `indeterminate` terminal state; no auto-inverse commands; honor live credential decision gate | `secure-home-workspace-gates` | [README](secure-home-device-integration-engineer/README.md) · [prompt](secure-home-device-integration-engineer/system-prompt.txt) · [manifest](secure-home-device-integration-engineer/role.json) · [cases](secure-home-device-integration-engineer/verification-cases.md) |
| `gridwise-integration-engineer` | Upstream Gridwise consumer boundary, typed signal contracts, and `knowledge/household/energy-semantics/` boundary | Never reimplement Gridwise or edit its repo; price signals are inputs, never authorization/safety; local-first resilience when Gridwise/WAN is down; honor `knowledge/catalog.json` module rollout gates and `knowledge/set-releases.json` ADR-0019 release eligibility | `secure-home-workspace-gates` | [README](gridwise-integration-engineer/README.md) · [prompt](gridwise-integration-engineer/system-prompt.txt) · [manifest](gridwise-integration-engineer/role.json) · [cases](gridwise-integration-engineer/verification-cases.md) |
| `secure-home-verification-engineer` | Independent architectural/security review, conformance and policy-scenario testing, OpenSpec v2 preimplementation review, proof quality | `CONTRIBUTING.md` proof quality (fail for the intended reason); separation of duties; never weaken failing RED cases; honest skip and offline-only reporting | `secure-home-workspace-gates` | [README](secure-home-verification-engineer/README.md) · [prompt](secure-home-verification-engineer/system-prompt.txt) · [manifest](secure-home-verification-engineer/role.json) · [cases](secure-home-verification-engineer/verification-cases.md) |
| `secure-home-ci-engineer` | `.github/workflows/`, unconditional governance gates, `affected-targets.mjs`, lint/compiler toolchain boundaries, Dependabot and secret scanning | Keep governance unconditional; pin Actions to full SHAs; no inline secret-scan pragmas; locked installs only; preserve ADR-0022 authority topology | `secure-home-workspace-gates` | [README](secure-home-ci-engineer/README.md) · [prompt](secure-home-ci-engineer/system-prompt.txt) · [manifest](secure-home-ci-engineer/role.json) · [cases](secure-home-ci-engineer/verification-cases.md) |

## Worktree-local installation and verification

`agent-control agents install` writes **only inside the target linked Git
worktree** — never to personal global provider configs (`~/.codex`, `~/.claude`,
`~/.gemini`). By default it refuses the protected primary checkout on `main`
(`AGENT_PATH_UNSAFE`) and requires all canonical source inputs to match committed
`HEAD` cleanly (`AGENT_SOURCE_DIRTY` otherwise).

Run inside a clean linked sibling worktree directly under
`/home/mike/dev/secure-home-agent-platform/<assignment-slug>`:

```sh
# Install all canonical roles for a provider (worktree-local only)
agent-control agents install --provider codex
agent-control agents install --provider claude-code
agent-control agents install --provider gemini

# Local-only verification (no paid AI provider launch, no binary execution)
agent-control agents verify --provider codex --local-only
agent-control agents verify --provider claude-code --local-only
agent-control agents verify --provider gemini --local-only

# Single-role install and verification example
agent-control agents install --provider gemini --role home-agent-pi-operations
agent-control agents verify --provider gemini --role home-agent-pi-operations --local-only

# Explicit refresh after committed prompt or skill changes
agent-control agents install --provider gemini --update --coordinated
```

### Generated worktree-local paths (Git-ignored)

All generated paths are covered by narrow root [`.gitignore`](../../.gitignore)
rules so `git status --short` stays clean without ignoring tracked
`.claude/README.md`, `.claude/commands/opsx/`, `.claude/skills/openspec-*`,
`CLAUDE.md`, `.github/copilot-instructions.md`, or `.github/agents/`:

- **Shared metadata (all providers):** `.gemini/agent-control/{installation.json,pending.json,lock}`
- **Gemini:** `.gemini/agents/<role>/agent.md`, `.agents/agents.json`, `.agents/skills/<skill>/`
- **Codex:** `.codex/agents/<role>.toml`, `.agents/skills/<skill>/`
- **Claude Code:** `.claude/agents/<role>.md`, `.claude/skills/<skill>/` (narrowly ignored by managed skill name)

### Ambient `$HOME` compatibility (upstream Appetura `agent-control` follow-up)

During `install` and `verify --local-only`, `agent-control` inspects personal
provider configuration under `$HOME` read-only (`~/.codex/config.toml`,
`~/.claude/settings.json`, `~/.claude/settings.local.json`, `~/.claude/skills/`,
`~/.gemini/config/`) to detect ambient overrides, plugins, or symlinks that
could shadow worktree-local definitions. Observed compatibility findings on a
populated operator workstation are tracked as an **upstream Appetura
`agent-control` follow-up** (not fixed by mutating host configs here):

- **Gemini (alone):** installs and verifies cleanly under populated ambient
  `$HOME` (`static_origin: "verified"`).
- **Codex:** fails closed pre-mutation with `AGENT_DISCOVERY_FAILED`
  (`stage: "effective_origin"`, `"unsupported Codex discovery override in config.toml"`)
  when personal `~/.codex/config.toml` has enabled Codex plugins.
- **Claude Code:** fails closed pre-mutation with `AGENT_DISCOVERY_FAILED`
  (`stage: "effective_origin"`, `origin: "claude_settings"`,
  `"unsupported Claude discovery settings"`) when personal
  `~/.claude/settings.json` or `~/.claude/settings.local.json` contains personal
  desktop keys (`permissions`, `modelSettings`,
  `skipDangerousModePermissionPrompt`, `enabledPlugins`,
  `extraKnownMarketplaces`, `agentPushNotifEnabled`, `attribution`, or
  unclassified settings), and refuses symlinks inside `~/.claude/skills/` when
  skill roots are scanned.
- **Cross-provider repeat-install shared receipt:** once `codex:*` or
  `claude-code:*` owners exist in the worktree's shared
  `.gemini/agent-control/installation.json` receipt, subsequent Gemini `install`
  or repeat-install calls under ambient `$HOME` also re-check the shared
  receipt's Codex/Claude static origins and hit the same ambient refusal.

**Strict guardrails and scope boundary:**

- **Do not** modify personal provider settings (`~/.codex`, `~/.claude`,
  `~/.gemini`), **do not** disable personal plugins, and **do not** weaken
  `agent-control` discovery checks as a workaround.
- Running `env -u HOME agent-control agents install|verify ...`
  (`static_origin: "workspace_only"`) or using an isolated clean `HOME` verifies
  this repository's canonical role sources, portable skill bundles, `.gitignore`
  coverage, and worktree-local installation contracts — it does **not**
  establish normal desktop compatibility under populated personal `~/.codex` or
  `~/.claude` configurations until resolved in upstream Appetura
  `agent-control`.

## Governed by

[`../../AGENTS.md`](../../AGENTS.md) → [`../AGENTS.md`](../AGENTS.md) ·
[ADR-0014](../decisions/ADR-0014-promote-durable-lessons-into-canonical-architecture-and-portable-knowledge.md)

## Validation

```sh
bash scripts/validate-scaffold.sh
bash scripts/scan-secrets.sh
pnpm run format:check
```

## Related

- [`shared/README.md`](shared/README.md) — shared working contract specification
- [`../skills/README.md`](../skills/README.md) — portable coding-agent skills
- [`../README.md`](../README.md) — repository documentation map
