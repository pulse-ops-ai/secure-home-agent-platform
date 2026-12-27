# packages/logging

Structured logging and request-context propagation.

> **Status: implemented (issue #26).** Provides a framework-free structured JSON logger built on **Winston** (pinned in the workspace catalog), **`AsyncLocalStorage`** request context, and recursive redaction of sensitive keys.

## What belongs here

- A structured JSON logger built on **Winston** (`createLogger`), with UTC
  timestamps, child bindings, and correlation/causation identifiers bound
  automatically when a `RequestContextStore` is provided.
- **`AsyncLocalStorage`** request context (`createRequestContextStore`) carrying
  request id, correlation id, causation id, principal `sub`, and `actor` — never
  threaded through function signatures by hand
  ([ADR-0012 §14](../../docs/decisions/ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md)).
- Recursive redaction of sensitive metadata keys (`authorization`, `token`,
  `password`, `secret`, `apiKey`, `cookie`, `credential`, `privateKey`).

## What does not belong here

- **Audit.** Audit is a **separate durable contract**, not logging: losing an
  audit record blocks a sensitive action, losing a log line does not
  ([ADR-0004](../../docs/decisions/ADR-0004-treat-agents-as-clients.md)).
- **Secrets, tokens, or household PII in log lines.** Ever.
- **`console` or direct `process` access.** Callers inject a destination
  `Writable` stream (such as `process.stdout` from a service) so the library
  stays pure and testable.

## Governed by

[`../../AGENTS.md`](../../AGENTS.md) · ADRs [0004](../../docs/decisions/ADR-0004-treat-agents-as-clients.md), [0012](../../docs/decisions/ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md)

## Validation

```sh
pnpm --filter @secure-home/logging run lint
pnpm --filter @secure-home/logging run typecheck
pnpm --filter @secure-home/logging run test
pnpm --filter @secure-home/logging run build
```
