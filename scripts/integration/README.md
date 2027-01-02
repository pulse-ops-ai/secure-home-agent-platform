# scripts/integration/

Operator-runnable disposable integration verification harnesses.

## Contents

| Directory | Purpose |
|---|---|
| [`ha-conversation-e2e/`](ha-conversation-e2e/README.md) | Disposable Docker Home Assistant `2026.12.4` + Wyoming Whisper `3.13.0` + Piper `2.5.7` + loopback Voice Assist bridge E2E harness |

## Strict execution boundary

- Coding agents MUST NEVER run Docker containers, pull images, or mutate live
  hosts ([`../../AGENTS.md`](../../AGENTS.md),
  [`../../deploy/AGENTS.md`](../../deploy/AGENTS.md)).
- Harnesses in this subtree expose deterministic `--dry-run` plans and offline
  syntax/unit checks for coding agents and CI, while reserving container
  execution strictly for a human operator on an engineering workstation (never
  `home-agent-pi`).

## Governed by

[`../../AGENTS.md`](../../AGENTS.md) and [`../README.md`](../README.md).
