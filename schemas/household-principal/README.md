# schemas/household-principal/

The canonical schema for **household caller principal attribution**, explicit
delegation versus autonomous acting context, and correlation identifiers.

> **Status: `1.0.0.json` generated** from the authored Zod contract in
> [`packages/contracts`](../../packages/contracts/) (`household-domain-contracts`,
> Issue #28) — regenerate via `pnpm --filter @secure-home/contracts run generate`;
> never hand-edit. The `$id` embeds the exact contract version and is recorded
> in [`../identity-ledger.json`](../identity-ledger.json).

## What this schema defines

- First-class `principal_type` (`user`, `service`, `agent`) so agent principals
  are never collapsed into users ([ADR-0004](../../docs/decisions/ADR-0004-treat-agents-as-clients.md)).
- Discriminated `acting` union (`{ kind: "delegated", sub }` or
  `{ kind: "autonomous" }`) so actor absence is always an explicit declared
  value rather than an omitted or empty field.
- Correlation context (`request_id`, `correlation_id`, optional `causation_id`).

## What does not belong here

- Handwritten schema edits (always edit the Zod source in `packages/contracts`).
- Credentials, session secrets, or identity-provider-specific token formats
  (U2/U3 remain open in `U1–U11`).

## Governed by

[`../README.md`](../README.md) · ADRs
[0004](../../docs/decisions/ADR-0004-treat-agents-as-clients.md),
[0012](../../docs/decisions/ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md)
