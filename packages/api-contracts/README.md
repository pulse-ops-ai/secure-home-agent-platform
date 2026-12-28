# packages/api-contracts

Operation contracts and the operation catalog.

> **Status: framework-neutral operation contract builder, catalog validator, `GetGarageDoorState` read-only contract, and OpenAPI 3.1.0 schema projection implemented (#28).**
> Remains runtime-inert: zero NestJS/Fastify/Ajv dependencies, and MCP exposure
> is explicitly disabled (`eligible: false`) on the initial catalog.

## What belongs here

- `defineOperation`, `validateOperationInput`, `validateOperationResponse`, and
  `defineOperationCatalog`: `operationId`, method and path, Zod input/output
  schemas, capability, sensitivity, side-effect class, confirmation posture,
  idempotency, audit event names, degraded-mode semantics, and explicit MCP
  eligibility metadata
  ([ADR-0012 §10](../../docs/decisions/ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md)).
- The first read-only household operation contract (`GetGarageDoorState`, a
  narrow single-door read accepting only `{ doorId }` and rejecting unexpected
  query parameters) plus the reusable `GarageDoorProjectionConfig` exported for
  future multi-door collection endpoints, ready for downstream #35 control-plane
  wiring.
- Framework-neutral single-source OpenAPI 3.1.0 projection
  (`projectOpenApiDocument`, `validateProjectedOpenApiDocument`) derived
  directly from Zod schemas.

## What does not belong here

- **The Zod schemas themselves** — [`../contracts/`](../contracts/).
- **OpenAPI generation or the normalization pipeline** — that belongs with the
  service that produces the document.
- **Automatic MCP exposure.** Eligibility is a reviewed property of an operation,
  never a side effect of a route existing.

## Governed by

[`../../AGENTS.md`](../../AGENTS.md) · [ADR-0012](../../docs/decisions/ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md)

## Validation

```sh
pnpm --filter @secure-home/api-contracts run lint
pnpm --filter @secure-home/api-contracts run typecheck
pnpm --filter @secure-home/api-contracts run build
```
