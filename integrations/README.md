# integrations/

Client-side integration adapters that connect external household substrates to
Secure Home's governed HTTP boundaries without embedding control-plane logic or
privileged credentials inside those substrates.

## Contents

| Directory | Purpose |
|---|---|
| [`home-assistant/`](home-assistant/README.md) | Home Assistant `2026.12.4` read-only `ConversationEntity` custom component (`secure_home_assist`) and integration architecture note |

## Boundary rules

- Adapters in this subtree are **untrusted clients** of Secure Home
  ([ADR-0004](../docs/decisions/ADR-0004-treat-agents-as-clients.md)), never
  policy decision points, never safety engines, and never credential vaults.
- No `pyproject.toml` belongs under `integrations/`
  ([ADR-0012](../docs/decisions/ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md)).
- No live household configuration, secrets, `.storage/` state, or raw device
  identifiers belong in Git.
- Consult [`governance/STATE.md`](../governance/STATE.md) for current decision
  and program state; authoring an adapter here neither deploys nor activates any
  runtime integration.

## Governed by

[`../AGENTS.md`](../AGENTS.md) and [`../docs/decisions/INDEX.md`](../docs/decisions/INDEX.md).
