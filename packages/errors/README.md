# packages/errors

Problem details and the shared error taxonomy.

> **Status: household read-only error taxonomy and degraded-mode helpers implemented (#28).**
> `BOUNDED` resolves to `FAIL_CLOSED` until U1 is closed by an ADR (see `U1–U11`
> in [`../../docs/architecture/unresolved-decisions.md`](../../docs/architecture/unresolved-decisions.md)).

## What belongs here

- **RFC 9457** problem details builders backed by `@secure-home/contracts`: a
  stable `urn:secure-home:problem:...` `type` URI, a non-overlapping
  machine-readable `code`, and field-level detail.
- The shared **error taxonomy** every service and worker reports through,
  keeping `unknown`, `unavailable`, `ambiguous`, `stale`, `denied`,
  `binding_failure`, and `dependency_unavailable` strictly distinct.
- **Degraded-mode posture resolution** (`resolveEffectiveDegradedPosture`,
  `classifyDegradedOperation`) and typed response warning helpers
  (`freshness.stale`, `state.unavailable`, etc.).

## What does not belong here

- **Raw framework errors** reaching a caller.
- **Messages that leak** resource existence, bounds, entity identifiers, or
  internal structure to an unauthorized caller.
- **Denials without a reason.** Every denial names the deciding control.

## Governed by

[`../../AGENTS.md`](../../AGENTS.md) · ADRs [0005](../../docs/decisions/ADR-0005-separate-capability-authorization-and-safety.md), [0012](../../docs/decisions/ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md)

## Validation

```sh
pnpm --filter @secure-home/errors run lint
pnpm --filter @secure-home/errors run typecheck
pnpm --filter @secure-home/errors run build
```
