# Change Proposal: control-plane-bootstrap

## Why

GitHub issue #26 (`Bootstrap: Create the NestJS/Fastify control-plane application`, under Epic #16) has all workspace prerequisites satisfied (#24 and #25 are complete, and the separate `runner-control` substrate matured independently under #19 and L4/#27). Currently `services/control-plane` and `packages/logging` exist only as empty package boundaries with placeholder `src/index.ts` files. Product engineering needs a real, locally runnable, modular NestJS/Fastify control-plane application shell with validated configuration, structured Winston logging, health and readiness endpoints, graceful shutdown, and honest fail-closed boundary placeholders before subsequent domain slices (#28–#31) can build on it.

## Problem

- **What happens today:** `services/control-plane` exports nothing and cannot boot, serve health/readiness probes, validate runtime configuration, or enforce module boundaries. `packages/logging` has no Winston logger or `AsyncLocalStorage` request context implementation.
- **What should be possible instead:** Operators and developers can build, test, and start `@secure-home/control-plane` locally on Fastify/NestJS, verify `/health` and `/ready` responses, reject invalid configuration at boot, observe structured JSON logs with request correlation, trigger clean `SIGINT`/`SIGTERM` shutdown, and integrate against typed, fail-closed identity, household-state, authorization, and audit ports without any live household integration.
- **Who is affected:** All subsequent Secure Home product slices (household contracts #28, read-only household vertical slice, policy/action/automation modules) and local development workflows.
- **Consequence of leaving unchanged:** Product engineering has no runnable control-plane runtime or shared structured logging library, forcing later slices to mix infrastructure bootstrap with domain contracts.

## Proposed Capability

A locally executable, modular NestJS/Fastify household control-plane application shell backed by a shared Winston structured logging library (`@secure-home/logging`), providing:

1. Structured JSON logging with `AsyncLocalStorage` request context and automatic redaction of sensitive keys.
2. Strict Zod-validated startup configuration with zero committed secrets.
3. HTTP liveness (`GET /health`) and readiness (`GET /ready`) endpoints tied to an explicit process lifecycle state machine and RFC 9457 Problem Details error responses.
4. Graceful startup, draining, and `SIGINT`/`SIGTERM` shutdown handling.
5. Separate logical modules for identity boundary placeholder, household-state boundary placeholder, fail-closed authorization port, and ephemeral audit port.

## Scope

### In scope

- Shared Winston logger and `AsyncLocalStorage` request context in `packages/logging`.
- NestJS/Fastify application shell in `services/control-plane` with modules for configuration, logging, health/readiness, identity placeholder, household-state placeholder, authorization port, and audit port.
- Exact `winston` catalog pin in `pnpm-workspace.yaml` and updated `pnpm-lock.yaml`.
- Unit, application (HTTP + graceful shutdown), and architectural boundary tests.
- Local startup and verification documentation in `services/control-plane/README.md` and `packages/logging/README.md`.

### Out of scope

- Live Home Assistant integration, credentials, or device actuation (blocked on U10 and later slices).
- OpenFGA deployment, live PDP integration, or offline bounded authorization mechanisms (blocked on U1, U8, U9).
- Envelope minting or workload-identity issuance (blocked on U2, U3).
- Persistence schemas, migrations, or repositories (blocked on U11).
- Household domain contracts in `packages/contracts` (owned by issue #28).
- `runner-control` orchestration responsibilities (separate process under `services/runner-control`).
- Container/deployment provisioning, Docker SBX qualification, or Appetura runtime dependencies.
- Governance activation (parked PR #131) or ADR-0020 acceptance (parked PR #101).

## Affected Areas

- `pnpm-workspace.yaml` and `pnpm-lock.yaml`
- `packages/logging/`
- `services/control-plane/`

## Governance

Governing accepted ADRs from `docs/decisions/INDEX.md`:

- **ADR-0001** — security-first architecture and fail-closed trust boundaries.
- **ADR-0002** — hybrid-home deployment profile; local execution independent of WAN/edge/VPS.
- **ADR-0004** — treat agents as clients; audit as a separate contract from logging; no Home Assistant credentials outside action mediation.
- **ADR-0005** — separate capability, authorization, and deterministic safety policy; every denial audited.
- **ADR-0008** — relationship authorization separate from safety policy; PDP never receives request bodies or device commands.
- **ADR-0009** — degraded-mode posture; `BOUNDED` behaves as `FAIL CLOSED`; degraded/unconfigured refusals name the unavailable dependency.
- **ADR-0012** — TypeScript, NestJS 11 on Fastify, pnpm workspaces and catalog, Zod validation, Winston behind `@secure-home/logging`, `AsyncLocalStorage` context, RFC 9457 Problem Details, inward-only package layering.
- **ADR-0022** — repository-owned lint policy enforced via Oxlint.

Unresolved decisions dependency declaration:

- This change depends on **none** of the open items in `docs/architecture/unresolved-decisions.md` (tracked set U1–U11; U6 and U7 are resolved, the rest remain open). All boundaries touching unresolved decisions are implemented strictly as honest, fail-closed placeholders or typed ports without selecting any candidate mechanism.
- This change proposes **no ADR status change** and edits no accepted ADR.
