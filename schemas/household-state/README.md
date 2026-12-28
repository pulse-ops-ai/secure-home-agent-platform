# schemas/household-state/

The canonical schema for deterministic, read-only **household state outcomes**
(initial vertical slice: garage-door state).

> **Status: `1.0.0.json` (superseded, retained) and `2.0.0.json` (current) generated** from the authored Zod contract in
> [`packages/contracts`](../../packages/contracts/) (`household-domain-contracts`,
> Issue #28) — regenerate via `pnpm --filter @secure-home/contracts run generate`;
> never hand-edit. The `$id` embeds the exact contract version and is recorded
> in [`../identity-ledger.json`](../identity-ledger.json).

## What this schema defines

- Strict 4-branch discriminated outcome union keeping `known`, `unknown`,
  `unavailable`, and `ambiguous` strictly distinct and uncollapsible.
- Orthogonal freshness metadata (`fresh` | `stale`, UTC `observed_at`,
  `received_at`, optional `max_age_seconds`) attached only to `known` states.
- Garage-door known positions (`open`, `closed`, `opening`, `closing`,
  `stopped_or_partial`) and full 7-state observation vocabulary.
- Required `unavailable_dependency` on `unavailable` outcomes and at least two
  distinct conflicting physical candidate states (`uniqueItems: true`,
  `GarageDoorKnownPosition` excluding `unknown` and `unavailable` in `2.0.0`)
  on `ambiguous` outcomes.

## What does not belong here

- Handwritten schema edits (always edit the Zod source in `packages/contracts`).
- Device actuation commands or device-substrate client code.

## Governed by

[`../README.md`](../README.md) · ADRs
[0003](../../docs/decisions/ADR-0003-use-framework-neutral-runner-profiles.md),
[0009](../../docs/decisions/ADR-0009-define-degraded-mode-and-offline-authorization.md),
[0012](../../docs/decisions/ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md)
