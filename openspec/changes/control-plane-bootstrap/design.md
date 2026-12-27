# Design: control-plane-bootstrap

## Context

This design implements GitHub issue #26 (`Bootstrap: Create the NestJS/Fastify control-plane application`) under accepted ADRs 0001, 0002, 0004, 0005, 0008, 0009, 0012, and 0022. See `proposal.md` and `specs/control-plane-bootstrap/spec.md` for scope and normative requirements.

## Goals

- Provide a clean, runnable NestJS 11 + Fastify control-plane process with modular internal boundaries.
- Implement shared structured Winston JSON logging + `AsyncLocalStorage` request context in `@secure-home/logging`.
- Validate all startup configuration via Zod before binding any listening socket.
- Expose accurate `/health` (liveness) and `/ready` (readiness) endpoints and RFC 9457 Problem Details error responses.
- Guarantee deterministic, idempotent graceful shutdown on `SIGINT`/`SIGTERM`.
- Keep identity, household-state, authorization, and audit as independent NestJS modules communicating only through typed ports and explicit DI tokens.

## Non-Goals

- Implementing live Home Assistant integration, credentials, or device actuation (U10).
- Implementing OpenFGA, local authorization replicas, signed grants, or decision caching (U1, U8, U9).
- Implementing L6 identity envelope issuance or workload identity (U2, U3).
- Selecting or wiring a persistence toolkit or schema (U11).
- Authoring household domain schemas in `packages/contracts` (issue #28).
- Absorbing `services/runner-control` orchestration or container/sandbox execution.

## Current Architecture

- `packages/logging` (layer 4) is an empty package shell exporting `{}`.
- `services/control-plane` (deployable layer 99) is an empty package shell exporting `{}`.
- `@nestjs/common`, `@nestjs/core`, `@nestjs/platform-fastify`, `reflect-metadata`, `rxjs`, and `zod` are already pinned in `pnpm-workspace.yaml`. `winston` is not yet in the catalog.

## Proposed Architecture

```text
packages/logging (layer 4, framework-free)
  ├── context.ts         AsyncLocalStorage<RequestContext>
  ├── redaction.ts       recursive sensitive-key redaction
  ├── logger.ts          Winston JSON logger factory (no process global)
  └── index.ts

services/control-plane (deployable layer 99)
  └── src/
      ├── tokens.ts                explicit Symbol DI tokens
      ├── config/                  ConfigModule + Zod ControlPlaneConfigSchema
      ├── logging/                 LoggingModule + NestStructuredLogger adapter
      ├── health/                  HealthModule + lifecycle state machine + /health & /ready
      ├── audit/                   AuditModule + AuditPort + InMemoryAuditPort (ephemeral)
      ├── authorization/           AuthorizationModule + AuthorizationPort + FailClosedAuthorizationPort
      ├── identity/                IdentityModule + IdentityBoundaryPort + UnconfiguredIdentityBoundary
      ├── household-state/         HouseholdStateModule + HouseholdStateBoundaryPort + UnconfiguredHouseholdStateBoundary
      ├── http/                    request-context Fastify hook + ProblemDetailsFilter (RFC 9457)
      ├── app.module.ts            ControlPlaneModule.register(...)
      ├── bootstrap.ts             createControlPlaneApp / startControlPlane / signal wiring
      ├── main.ts                  CLI/process entrypoint (node dist/main.js)
      └── index.ts                 side-effect-free public exports
```

### Trust and Authority Boundaries

- **Layering (ADR-0012 §15):** `services/control-plane` (layer 99) depends inward on `@secure-home/logging` (layer 4). `@secure-home/logging` imports no workspace package and no NestJS/Fastify framework code.
- **Boundary B3 (Identity):** `UnconfiguredIdentityBoundary` refuses all callers with `unauthenticated` regardless of edge or loopback headers until U2/U3 are resolved.
- **Boundary B5 (Authorization):** `AuthorizationDecisionRequest` carries only `{ principal, actor, action, resource, sensitivity, correlationId }` — no request bodies or device commands. `FailClosedAuthorizationPort` denies every request and records an audit entry via `AuditPort`.
- **Boundary B6/B7 (Household state & persistence):** `UnconfiguredHouseholdStateBoundary` returns `unavailable` with no Home Assistant client and no persistence code. `InMemoryAuditPort` is explicitly tagged `ephemeral_bootstrap_memory` so it cannot be mistaken for durable persistence (U11).

## Decisions

### D1: Implement Winston and `AsyncLocalStorage` in `packages/logging`

- **Decision:** Add `winston: 3.19.0` to `pnpm-workspace.yaml` catalog and implement the structured logger and request-context store in `@secure-home/logging`, keeping the package framework-free and free of `process` globals (injecting a `Writable` stream from callers).
- **Rationale:** Matches ADR-0012 §14, `packages/logging/README.md`, and Oxlint's `library` role restriction (`no-restricted-globals: process`), allowing future services and workers to reuse the exact same logger.
- **Alternatives considered:** Placing Winston directly inside `services/control-plane` (rejected: contradicts ADR-0012 §14 "Winston behind a shared logging package").

### D2: Explicit `@Inject(TOKEN)` DI wiring

- **Decision:** Wire all NestJS providers and controllers via explicit `Symbol` injection tokens (`CONTROL_PLANE_TOKENS`) rather than relying on class-type reflection metadata alone.
- **Rationale:** Compatible with `verbatimModuleSyntax: true`, `typescript/consistent-type-imports`, TypeScript 7, and Vitest transforms without brittle `emitDecoratorMetadata` edge cases.
- **Alternatives considered:** Implicit constructor class-token injection (rejected: conflicts with `inline-type-imports` lint enforcement and fragile across ESM bundlers/test runners).

### D3: Reach Fastify solely through `@nestjs/platform-fastify`

- **Decision:** Do not add `fastify` as a direct dependency in `pnpm-workspace.yaml` or `services/control-plane/package.json`; use `FastifyAdapter` and `NestFastifyApplication` from `@nestjs/platform-fastify`.
- **Rationale:** Matches the existing `pnpm-workspace.yaml` rule preventing a second version authority for Fastify.
- **Alternatives considered:** Pinning `fastify` directly in the catalog (rejected: duplicates version authority).

### D4: Strict `CONTROL_PLANE_*` environment namespace validation

- **Decision:** Validate configuration exclusively from the `CONTROL_PLANE_*` prefix, defaulting `host` to `127.0.0.1` and `port` to `3000`, and rejecting unknown `CONTROL_PLANE_*` keys.
- **Rationale:** Fails loudly on typos or accidental secret injection (e.g., `CONTROL_PLANE_HA_TOKEN`) while safely ignoring unrelated ambient developer environment variables.
- **Alternatives considered:** Reading global `PORT`/`HOST`/`NODE_ENV` or ignoring unknown keys (rejected: silent misconfiguration and accidental secret acceptance).

### D5: Side-effect-free `src/index.ts` and separated `src/main.ts`

- **Decision:** Importing `@secure-home/control-plane` (`src/index.ts`) binds no port and registers no signal handlers; `dist/main.js` is the dedicated executable entrypoint invoked by `pnpm --filter @secure-home/control-plane run start`.
- **Rationale:** Keeps unit/application tests deterministic and prevents accidental socket binding on module import.
- **Alternatives considered:** Auto-booting in `src/index.ts` (rejected: causes side effects on import).

## Decision Tables

### Readiness Probe Behavior

| Lifecycle State | Config Valid | `GET /health` | `GET /ready` |
|---|---|---|---|
| `starting` | yes | `200 ok` | `503 not_ready` |
| `ready` | yes | `200 ok` | `200 ready` |
| `draining` | yes | `200 ok` | `503 not_ready` |
| `stopped` | yes | n/a (closed) | n/a (closed) |

### Bootstrap Authorization Port Behavior

| Request | AuditPort Status | Outcome | Deciding Control | Unavailable Dependency |
|---|---|---|---|---|
| Any valid decision request | healthy (records entry) | `deny` | `authorization` | `authorization-pdp` |
| Any valid decision request | throws / fails | propagates error (never permits) | `authorization` | `audit-sink` |

## Deferred Behavior

- Household domain contracts and JSON Schema generation → issue #28.
- Live identity verification and L6 envelope issuance → blocked on U2/U3.
- Live OpenFGA authorization and offline bounded authority → blocked on U1/U8/U9.
- Home Assistant client and credential management → blocked on U10.
- Durable PostgreSQL/TimescaleDB persistence for audit and household state → blocked on U11.
- Container/deployment definitions → separate deployment slice.
