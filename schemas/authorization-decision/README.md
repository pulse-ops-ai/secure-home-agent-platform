# schemas/authorization-decision/

The canonical schema for a discriminated **authorization decision**
(`permit` | `deny` | `indeterminate`).

> **Status: `1.0.0.json` generated** from the authored Zod contract in
> [`packages/contracts`](../../packages/contracts/) (`household-domain-contracts`,
> Issue #28) — regenerate via `pnpm --filter @secure-home/contracts run generate`;
> never hand-edit. The `$id` embeds the exact contract version and is recorded
> in [`../identity-ledger.json`](../identity-ledger.json).

## What this schema defines

- Three-valued verdict union (`permit`, `deny`, `indeterminate`) where
  `indeterminate` fails closed and is never coerced to `permit`
  ([ADR-0008 §7](../../docs/decisions/ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md)).
- Explicit `deciding_control` (`sandbox_capability`, `authentication`,
  `authorization`, `safety_policy`), `reason_code`, `decision_id`, `expires_at`,
  and `policy_model_version`.
- Required `unavailable_dependency` on `indeterminate` decisions
  ([ADR-0009](../../docs/decisions/ADR-0009-define-degraded-mode-and-offline-authorization.md)).
- Optional `bound_action` digest tuple on `permit` decisions (ADR-0008 §3).

## What does not belong here

- Handwritten schema edits (always edit the Zod source in `packages/contracts`).
- Credentials, signing keys, or provider-specific policy tuples.

## Governed by

[`../README.md`](../README.md) · ADRs
[0005](../../docs/decisions/ADR-0005-separate-capability-authorization-and-safety.md),
[0008](../../docs/decisions/ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md),
[0009](../../docs/decisions/ADR-0009-define-degraded-mode-and-offline-authorization.md),
[0012](../../docs/decisions/ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md)
