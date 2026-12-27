# schemas/authorization-decision-request/

The canonical schema for a **payload-free authorization decision request** sent
to the policy decision point.

> **Status: `1.0.0.json` generated** from the authored Zod contract in
> [`packages/contracts`](../../packages/contracts/) (`household-domain-contracts`,
> Issue #28) — regenerate via `pnpm --filter @secure-home/contracts run generate`;
> never hand-edit. The `$id` embeds the exact contract version and is recorded
> in [`../identity-ledger.json`](../identity-ledger.json).

## What this schema defines

- Relationship-question tuple: `principal` (`sub`, `principal_type`, explicit
  `acting`), `action` capability, `resource`, `correlation`, optional
  `context_digest`, and UTC `requested_at`.
- Strict object posture (`additionalProperties: false`) structurally rejecting
  request bodies, household payloads, and device commands
  ([ADR-0008 §2](../../docs/decisions/ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md)).

## What does not belong here

- Request bodies, household payloads, device commands, or credentials.
- Handwritten schema edits (always edit the Zod source in `packages/contracts`).

## Governed by

[`../README.md`](../README.md) · ADRs
[0004](../../docs/decisions/ADR-0004-treat-agents-as-clients.md),
[0005](../../docs/decisions/ADR-0005-separate-capability-authorization-and-safety.md),
[0008](../../docs/decisions/ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md),
[0012](../../docs/decisions/ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md)
