# schemas/problem-details/

The canonical schema for **RFC 9457 ProblemDetails** error responses and
degraded-mode diagnostics.

> **Status: `1.0.0.json` (superseded, retained) and `2.0.0.json` (current) generated** from the authored Zod contract in
> [`packages/contracts`](../../packages/contracts/) (`household-domain-contracts`,
> Issue #28) — regenerate via `pnpm --filter @secure-home/contracts run generate`;
> never hand-edit. The `$id` embeds the exact contract version and is recorded
> in [`../identity-ledger.json`](../identity-ledger.json).

## What this schema defines

- Stable RFC 9457 fields (`type` URN under `urn:secure-home:problem:...`,
  `title`, `status`, `detail`, optional `instance`) plus non-overlapping `code`,
  correlation identifiers, `deciding_control`, `unavailable_dependency`,
  `degraded_mode`, `effective_degraded_posture`, and structured `field_errors`.
- Distinct codes separating `unknown`, `unavailable`, `ambiguous`, `stale`,
  `denied`, `binding_failure`, and `dependency_unavailable`.
- In `2.0.0`, code-discriminated `oneOf` variants enforce required
  `deciding_control` on denial codes (`authentication.*`, `authorization.*`,
  `safety.policy_denied`, `sandbox.capability_denied`) and required
  `unavailable_dependency` on degraded/unavailable codes (`degraded.*`,
  `state.unavailable`) directly in the published JSON Schema.

## What does not belong here

- Raw framework stack traces, credentials, or handwritten schema edits.

## Governed by

[`../README.md`](../README.md) · ADRs
[0005](../../docs/decisions/ADR-0005-separate-capability-authorization-and-safety.md),
[0009](../../docs/decisions/ADR-0009-define-degraded-mode-and-offline-authorization.md),
[0012](../../docs/decisions/ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md)
