# schemas/solar-generation-response/

The canonical, vendor-neutral single-resource response envelope schema for
read-only **solar photovoltaic generation** (`solar-generation-response@1.0.0`).

> **Status: `1.0.0.json` generated** from the authored Zod contract in
> [`packages/contracts`](../../packages/contracts/) — regenerate via
> `pnpm --filter @secure-home/contracts run generate`; never hand-edit. The
> `$id` embeds the exact contract version and is recorded in
> [`../identity-ledger.json`](../identity-ledger.json).

## What this schema defines

- `SolarGenerationStateResourceResponse`: canonical `kind: "resource"` envelope
  wrapping `SolarGenerationStateOutcome` with correlation, causation, schema
  version, and typed response warnings (`freshness.stale`, `state.unknown`,
  `state.unavailable`, `state.ambiguous`, `audit.buffered`).

## What does not belong here

- Handwritten schema edits (always edit the Zod source in `packages/contracts`).
- Battery or inverter actuation responses or unrelated energy telemetry fields.

## Governed by

[`../README.md`](../README.md) · ADRs
[0009](../../docs/decisions/ADR-0009-define-degraded-mode-and-offline-authorization.md),
[0012](../../docs/decisions/ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md)
