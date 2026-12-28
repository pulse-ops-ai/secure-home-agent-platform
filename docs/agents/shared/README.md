# docs/agents/shared/ — Shared Engineering Working Contract

Holds [`working-contract.txt`](working-contract.txt), the shared baseline
contract composed ahead of every canonical engineering role under
[`docs/agents/`](../README.md) by `agent-control agents install`.

## Composition and formatting contract

`agent-control` (ACP-AGI-1) composes each rendered role prompt as exact bytes:

```text
docs/agents/shared/working-contract.txt + LF (0x0a) + docs/agents/<role>/system-prompt.txt
```

To stay valid across Gemini, Codex, and Claude Code renderers:

- `working-contract.txt` and every `system-prompt.txt` MUST be regular
  non-executable UTF-8 files with LF (`\n`) line endings and no NUL bytes.
- Neither file may contain Markdown ATX heading lines (`# ...`) or setext /
  frontmatter delimiter lines (`---`, `===`), which Gemini body validation
  refuses with `AGENT_RENDER_INVALID`.
- Both files MUST be committed in `HEAD` and match the index and working tree
  byte-for-byte before `agent-control agents install` or `verify` runs
  (`AGENT_SOURCE_DIRTY` otherwise).

## What belongs here

- Repository-wide engineering working rules shared across all canonical coding
  agent roles (instruction precedence, coding-vs-household separation, standing
  linked-worktree policy, safety prohibitions, and evidence expectations).

## What does not belong here

- Role-specific instructions — those belong in `docs/agents/<role>/system-prompt.txt`.
- Architectural invariants or policy originals — those belong in accepted ADRs
  ([`../../decisions/INDEX.md`](../../decisions/INDEX.md)),
  [`../../../AGENTS.md`](../../../AGENTS.md), and
  [`../../../CONTRIBUTING.md`](../../../CONTRIBUTING.md). Cross-reference rather
  than duplicating prose.
- Live assignments, secrets, credentials, session IDs, or household runtime
  agent prompts.

## Governed by

[`../../../AGENTS.md`](../../../AGENTS.md) → [`../../AGENTS.md`](../../AGENTS.md) ·
[ADR-0014](../../decisions/ADR-0014-promote-durable-lessons-into-canonical-architecture-and-portable-knowledge.md)

## Validation

```sh
bash scripts/validate-scaffold.sh
bash scripts/scan-secrets.sh
agent-control agents verify --provider gemini --local-only
```

## Related

- [`../README.md`](../README.md) — canonical engineering roles index
- [`../../skills/README.md`](../../skills/README.md) — portable coding-agent skills
