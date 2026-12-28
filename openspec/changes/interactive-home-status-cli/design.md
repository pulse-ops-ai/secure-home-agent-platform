# Design: interactive-home-status-cli

## Context

GitHub Issue #38 (Assignment 9 Track 5) delivers an interactive local text/CLI
experience proving the complete governed read-only vertical slice from a human
user prompt through `@secure-home/web`, `@secure-home/agent-home-status` (`R0`
`v1.0.0`), `@secure-home/agent-sdk` (`FetchAgentSdkTransport`), and real
loopback HTTP to `@secure-home/control-plane` (`#35` API composing `#32` authn,
`#33` OpenFGA authz, `#30` topology, `#29`/`#31` HA read-only state
normalization, and `#34` outage-buffered audit).

## Goals

- Implement a pure, I/O-injected client session and REPL inside `apps/web/`
  (`@secure-home/web`, Layer 99) with runtime dependencies strictly limited to
  `@secure-home/agent-home-status` and `@secure-home/agent-sdk` (leaving
  `C-EX-004` untouched and preserving Task 3.1 `typecheck`/`build` scripts).
- Implement an offline local scenario server harness in
  `services/control-plane/src/garage-api/offline-scenario-server.ts` hosting
  the real `#35` control plane on `127.0.0.1:0` with live scenario switching
  across all 9 required synthetic household scenarios and sub-variants.
- Provide a single clean-worktree launcher (`scripts/run-home-status-cli.mjs`,
  `pnpm run demo:home-status`) enforcing true OS process isolation between the
  client CLI and the control-plane server, supporting interactive TTY, piped
  stdin, and deterministic `--walkthrough` modes.
- Prove zero raw HA entity ID leakage, zero bearer token leakage, zero
  substrate reads on denied/unavailable authz requests, zero HA actuation
  commands, and clean shutdown via unit and real-process E2E tests.

## Non-Goals

- No Next.js web application, browser BFF, live Keycloak OIDC, live Home
  Assistant, live OpenFGA deployment, durable database, or sandboxed container
  execution (`U1–U11` remain open).
- No actuation commands or non-garage household capabilities.

## Architecture

```text
OS Process 1 (Client CLI):
  scripts/run-home-status-cli.mjs
    └── @secure-home/web (Layer 99 — pure client, injected I/O)
          ├── src/session.ts  InteractiveHomeStatusSession (explicit /agent,
          │                   opaque tokenProvider, ScenarioController seam,
          │                   per-turn trusted runId/correlationId/requestId)
          ├── src/repl.ts     Deterministic slash commands & output formatting
          └── @secure-home/agent-home-status (Layer 5, R0 v1.0.0)
                └── @secure-home/agent-sdk (Layer 4, FetchAgentSdkTransport)
                      │
                      │  REAL loopback TCP HTTP
                      │  GET http://127.0.0.1:<port>/v1/garage/doors/{doorId}/state
                      ▼
OS Process 2 (Control Plane Harness):
  services/control-plane/dist/garage-api/offline-scenario-server.js
    └── startGovernedControlPlane (#35 Fastify/NestJS on 127.0.0.1:0)
          ├── #32 VerifiedIdentityBoundary + ephemeral Ed25519 SyntheticTokenIssuer
          ├── #33 OpenFgaReferenceAuthorizationAdapter (live fault injection)
          ├── #30 HouseholdTopology (canonical IDs only)
          ├── #29/#31 FakeHomeAssistantServer + ReadOnlyHomeAssistantClient
          │           + CorrelatedGarageDoorSubstrateReader
          └── #34 BufferedHouseholdAuditSink + HouseholdAuditTrace

  JSON-lines stdin/stdout IPC (launcher <-> server):
    ONLY ready / set_scenario / get_audit_summary / get_metrics / shutdown.
    ZERO household question answering over IPC.
```

## Decisions

### D1: True OS process separation between client CLI and control plane

- **Decision:** Spawn `services/control-plane/dist/garage-api/offline-scenario-server.js`
  as a dedicated child process from `scripts/run-home-status-cli.mjs`, while
  `@secure-home/web` holds zero dependency on `@secure-home/control-plane`.
- **Rationale:** Mechanically prevents accidental in-process fixture shortcuts,
  preserves ADR-0012 Layer 99 isolation, and ensures every household question
  traverses real TCP sockets, HTTP parsing, JWS authentication, OpenFGA
  authorization, and RFC 9457 / JSON contract validation.

### D2: Narrow `ScenarioController` seam with zero answer methods

- **Decision:** Inject a `ScenarioController` interface into
  `InteractiveHomeStatusSession` exposing strictly `listScenarios`,
  `getCurrentScenario`, `selectScenario`, and optional `getAuditSummary`.
- **Rationale:** Keeps fixture switching cleanly decoupled from the governed
  read path so scenario harnesses cannot fabricate household answers.

### D3: Monotonic logical clock & per-correlation substrate read tracking

- **Decision:** Advance a monotonic logical clock in `offline-scenario-server.ts`
  on every scenario switch (jumping +15 minutes for `stale` and re-minting fresh
  session tokens anchored to the current logical clock) and attribute
  `CountingGarageDoorSubstrateReader` calls via `controlPlane.contextStore.get()?.correlationId`.
- **Rationale:** Guarantees arbitrary live scenario switching order (including
  repeated `stale` and `ha-disconnected` -> `closed` transitions) works
  deterministically and proves `substrateReadCount === 0` per correlation ID on
  every authorization denial and PDP outage.
