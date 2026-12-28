# schemas/solar-generation-state/

The canonical, vendor-neutral schema for deterministic, read-only **solar
photovoltaic generation state outcomes** (`solar-generation-state@1.0.0`).

> **Status: `1.0.0.json` generated** from the authored Zod contract in
> [`packages/contracts`](../../packages/contracts/) — regenerate via
> `pnpm --filter @secure-home/contracts run generate`; never hand-edit. The
> `$id` embeds the exact contract version and is recorded in
> [`../identity-ledger.json`](../identity-ledger.json).

## What this schema defines

- Strict 4-branch discriminated outcome union keeping `known`, `unknown`,
  `unavailable`, and `ambiguous` strictly distinct and uncollapsible.
- `SolarGenerationKnownValue` carrying non-negative `generation_w`,
  non-negative `generation_kw`, and signed `raw_reading_w` (to preserve bounded
  inverter standby draw while normalizing reported generation cleanly to `0`).
- Orthogonal freshness metadata (`fresh` | `stale`, UTC `observed_at`,
  `received_at`, optional `max_age_seconds`) attached only to `known` states.
- Zero vendor names, zero household load (`home_w`), zero battery controls, and
  zero circuit-level energy fields.

## What does not belong here

- Handwritten schema edits (always edit the Zod source in `packages/contracts`).
- Vendor-specific telemetry fields, household load, utility billing data, or
  battery/inverter actuation commands.

## Governed by

[`../README.md`](../README.md) · ADRs
[0001](../../docs/decisions/ADR-0001-prioritize-security-over-convenience.md),
[0008](../../docs/decisions/ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md),
[0009](../../docs/decisions/ADR-0009-define-degraded-mode-and-offline-authorization.md),
[0012](../../docs/decisions/ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md)
