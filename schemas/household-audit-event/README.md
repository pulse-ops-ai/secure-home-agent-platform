# schemas/household-audit-event/

The canonical schema for durable **household audit and outcome events**.

> **Status: `1.0.0.json` generated** from the authored Zod contract in
> [`packages/events`](../../packages/events/) (`household-domain-contracts`,
> Issue #28) — regenerate via `pnpm --filter @secure-home/events run generate`;
> never hand-edit. The `$id` embeds the exact contract version and is recorded
> in [`../identity-ledger.json`](../identity-ledger.json).

## What this schema defines

- Closed dotted versioned vocabulary covering authentication
  (`household.authn.succeeded`, `household.authn.failed`), authorization
  decisions (`household.authz.decided`), approval binding failures
  (`household.authz.binding_failure`, strictly distinct from ordinary denial),
  state reads (`household.state.read`), and degraded-mode refusals
  (`household.degraded.refused`).
- Mandatory attribution (`event_id`, `occurred_at`, `request_id`,
  `correlation_id`, optional `causation_id`, `boundary`, `principal` with
  explicit `delegated`/`autonomous` acting context, optional agent provenance
  reusing `RunId` and `ProfileIdentity`, `outcome`, `deciding_control`,
  `reason_code`, and `unavailable_dependency` where required).
- Zero secret or request-payload slots.

## What does not belong here

- Handwritten schema edits (always edit the Zod source in `packages/events`).
- Credentials, raw request bodies, or device actuation payloads.

## Governed by

[`../README.md`](../README.md) · ADRs
[0004](../../docs/decisions/ADR-0004-treat-agents-as-clients.md),
[0005](../../docs/decisions/ADR-0005-separate-capability-authorization-and-safety.md),
[0008](../../docs/decisions/ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md),
[0009](../../docs/decisions/ADR-0009-define-degraded-mode-and-offline-authorization.md),
[0012](../../docs/decisions/ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md)
