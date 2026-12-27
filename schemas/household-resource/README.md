# schemas/household-resource/

The canonical schema for a **household resource reference** and its declared
sensitivity classification.

> **Status: `1.0.0.json` generated** from the authored Zod contract in
> [`packages/contracts`](../../packages/contracts/) (`household-domain-contracts`,
> Issue #28) — regenerate via `pnpm --filter @secure-home/contracts run generate`;
> never hand-edit. The `$id` embeds the exact contract version and is recorded
> in [`../identity-ledger.json`](../identity-ledger.json).

## What this schema defines

- Canonical household resource kinds (`home`, `area`, `device`, `entity`,
  `capability_class`).
- Provider-neutral platform resource identifiers (never requiring a
  device-substrate entity ID).
- Explicit sensitivity classification (`non-sensitive`, `household-sensitive`,
  `high-risk`).

## What does not belong here

- Handwritten schema edits (always edit the Zod source in `packages/contracts`).
- Live device topology or provider-specific entity mappings.

## Governed by

[`../README.md`](../README.md) · ADRs
[0003](../../docs/decisions/ADR-0003-use-framework-neutral-runner-profiles.md),
[0008](../../docs/decisions/ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md),
[0012](../../docs/decisions/ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md)
