# schemas/response-envelope/

The canonical schema for non-error **API response envelopes**:
`ResourceResponse`, `CollectionResponse`, and `OperationAcceptedResponse`.

> **Status: `1.0.0.json` (superseded, retained) and `2.0.0.json` (current) generated** from the authored Zod contract in
> [`packages/contracts`](../../packages/contracts/) (`household-domain-contracts`,
> Issue #28) — regenerate via `pnpm --filter @secure-home/contracts run generate`;
> never hand-edit. The `$id` embeds the exact contract version and is recorded
> in [`../identity-ledger.json`](../identity-ledger.json).

## What this schema defines

- Single-resource envelope (`kind: "resource"`) with correlation, version, and
  typed warning metadata.
- Cursor-paginated collection envelope (`kind: "collection"`) with opaque
  cursors, explicit `count.mode` (`none` | `exact` | `estimated`), and echoed
  applied query metadata.
- Asynchronous acceptance envelope (`kind: "operation_accepted"`).
- `2.0.0` embeds the tightened `household-state@2.0.0` `GarageDoorStateOutcome`
  contract (distinct physical candidate states on `ambiguous` outcomes).

## What does not belong here

- Handwritten schema edits (always edit the Zod source in `packages/contracts`).
- Error responses (covered by [`../problem-details/`](../problem-details/)).

## Governed by

[`../README.md`](../README.md) · ADRs
[0009](../../docs/decisions/ADR-0009-define-degraded-mode-and-offline-authorization.md),
[0012](../../docs/decisions/ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md)
