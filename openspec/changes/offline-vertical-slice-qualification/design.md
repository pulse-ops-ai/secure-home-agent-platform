# Design: offline-vertical-slice-qualification

## Context

GitHub Issue #39 requires complete end-to-end qualification of the read-only
Home Status vertical slice. While live Tier 2 hardware/runtime dependencies
(`U2 #7`, `U4 #9` / ADR-0020, `U8 #13` / ADR-0026, `U10 #15` / ADR-0025, `U11`,
`L9 #57`, and physical `home-agent-pi #40`) remain gated, all offline software
layers (`#28`–`#38`) are implemented and must be qualified together as one
unbroken real-HTTP vertical slice before Tier 2 live integration begins.

## Goals

- Exercise the real `@secure-home/web` (`InteractiveHomeStatusSession` /
  `processReplLine`) → `HomeStatusAgent` (`R0` v1.0.0) →
  `@secure-home/agent-sdk` (`FetchAgentSdkTransport`) → real loopback HTTP →
  `#35` NestJS/Fastify control plane (`#32`/`#33`/`#30`/`#29`/`#31`/`#34`) path
  with zero mocked HTTP and zero fixture shortcuts.
- Preserve strict ADR-0012 workspace layering and compatibility-seam static
  load discipline: `@secure-home/control-plane` declares zero dependency on
  Layer 99 `@secure-home/web` and contains zero cross-member or non-literal
  module imports; the qualification suite runs the built `@secure-home/web`
  bundle (`apps/web/dist/index.js`) inside an isolated child Node process
  talking to the `#35` control plane over real loopback TCP HTTP.
- Provide deep, non-invasive observability on every scenario: loopback-enforcing
  real `fetch` observer, `CountingGarageDoorSubstrateReader`,
  `FakeHomeAssistantServer.getReceivedCommandTypes()`, structured Winston log
  capture stream, and full `#34` `HouseholdAuditSink` / `LocalAuditBuffer`
  inspection.
- Provide a single root command (`pnpm run test:qualification:offline`) and an
  explicit Tier 1 vs. Tier 2 boundary table in
  `services/control-plane/src/garage-api/README.md`.

## Non-Goals

- Closing Issue #39 or asserting live Tier 2 acceptance on `home-agent-pi`.
- Adding any runtime or dev dependencies, altering `pnpm-lock.yaml`, modifying
  `C-EX-004`, changing any package `typecheck`/`build` scripts, or touching
  `docs/decisions/`, `profiles/README.md`, or `agents/README.md`.

## Architecture

```text
pnpm run test:qualification:offline
  1. Build @secure-home/web... and @secure-home/control-plane...
  2. Run Vitest on services/control-plane/src/garage-api/offline-vertical-slice.qualification.test.ts

Inside each qualification test:
  OS Process A — Client (`apps/web/dist/index.js` in isolated Node child process)
    ├── @secure-home/web: InteractiveHomeStatusSession + processReplLine
    ├── HomeStatusAgent (@secure-home/agent-home-status, R0 v1.0.0)
    ├── HouseholdAgentSdk (@secure-home/agent-sdk, FetchAgentSdkTransport)
    └── Loopback-enforcing globalThis.fetch firewall (fails closed on any non-loopback host)
          │
          │  REAL loopback TCP HTTP: GET http://127.0.0.1:<port>/v1/garage/doors/{doorId}/state
          ▼
  OS Process B — Control Plane (`startGovernedControlPlane`, NestJS/Fastify on 127.0.0.1:0)
    ├── #32 VerifiedIdentityBoundary + ephemeral Ed25519 SyntheticTokenIssuer
    ├── #33 OpenFgaReferenceAuthorizationAdapter (with live availability toggle)
    ├── #30 HouseholdTopology (canonical IDs + ambiguous-primary fixture)
    ├── #29/#31 ReadOnlyHomeAssistantClient + FakeHomeAssistantServer
    │           + CountingGarageDoorSubstrateReader + GarageDoorStateService
    ├── #34 BufferedHouseholdAuditSink (configurable capacity + primary outage + FIFO flush)
    └── Captured structured JSON log stream (verified for zero raw HA ID & secret leakage)
```

## Decisions

### D1: Isolated OS child-process `@secure-home/web` client bridge

- **Decision:** Build `@secure-home/web...` before running Vitest and execute
  the built `apps/web/dist/index.js` (`InteractiveHomeStatusSession` and
  `processReplLine`) inside an isolated Node child process connected to the
  `#35` control plane over real loopback TCP HTTP.
- **Rationale:** Mechanically upholds ADR-0012 (`check-workspace.mjs` and
  `check-source-imports.mjs` prohibit any service from depending on or
  importing an app) and the compatibility-seam literal-specifier rule
  (`checkCompatibilitySeam`), while executing the genuine client session and
  REPL across a true OS process boundary.

### D2: Dual-process loopback-enforcing real `fetch` firewall (never mocked HTTP)

- **Decision:** Wrap real `globalThis.fetch` in both OS Process A (the
  isolated `@secure-home/web` client process) and OS Process B (the control
  plane process, inside `try ... finally` during the WAN-down test) to require
  `http:`/`https:` protocol plus loopback hostname (`127.0.0.1`, `::1`,
  `[::1]`, `localhost`), fail closed with `WAN_DOWN_EGRESS_BLOCKED` on any
  disallowed target, preserve `Request.method`, keep explicit probe telemetry
  separate from runtime violation tracking, and capture raw HTTP status codes
  and response bodies while forwarding loopback traffic to real `fetch`.
- **Rationale:** Guarantees zero mocked HTTP shortcuts, enforces zero external
  or model-inference egress across both processes, and allows direct
  verification that `401`, `403`, `409`, and post-read `503` audit-overflow
  responses contain zero household state or raw HA entity IDs.

### D3: Explicit Tier 1 vs. Tier 2 boundary table

- **Decision:** Document every simulated offline double next to the exact live
  Tier 2 gate required before closing Issue #39 in
  `services/control-plane/src/garage-api/README.md` and the suite header.
- **Rationale:** Prevents accidental overclaiming of live MVP acceptance while
  making remaining Tier 2 prerequisites (`U2`, `U4`, `U8`, `U10`, `U11`, `L9`,
  `#40`) immediately auditable.
