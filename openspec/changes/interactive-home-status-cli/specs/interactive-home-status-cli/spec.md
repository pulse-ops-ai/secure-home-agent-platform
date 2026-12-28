# Interactive Local Text Experience for Home Status

## Purpose

Defines the offline interactive local text/CLI experience for read-only Home
Status (GitHub Issue #38, Assignment 9 Track 5), connecting `@secure-home/web`
(Layer 99) through `@secure-home/agent-home-status` (`R0` v1.0.0) and
`@secure-home/agent-sdk` (`FetchAgentSdkTransport`) over real loopback HTTP to
a child-process `@secure-home/control-plane` offline scenario server across all
9 configurable synthetic household scenarios.

---

## ADDED Requirements

### Requirement: Pure Client Layering, Explicit Agent Selection, and Zero Local State Fabrication

`@secure-home/web` (`apps/web/`, Layer 99) SHALL declare runtime dependencies
strictly limited to `@secure-home/agent-home-status` and
`@secure-home/agent-sdk`, SHALL keep `typecheck` (`tsc --noEmit`) and `build`
(`tsc -p tsconfig.build.json`) scripts byte-identical to the Task 3.1 baseline,
SHALL hold zero `@secure-home/control-plane`, `@secure-home/contracts`, Home
Assistant, OpenFGA, database, Next.js, `console.*`, or direct `process`
dependencies in production source, SHALL require explicit agent selection
(`selectAgent("home-status")` / `/agent home-status`) before answering any
household question while refusing unknown agents cleanly, and SHALL route every
household question strictly through `HomeStatusAgent.ask(...)` and
`@secure-home/agent-sdk` rather than answering from local scenario fixtures.

#### Scenario: Unselected and unknown agents fail closed before any SDK or HTTP dispatch

- **GIVEN** a newly created `InteractiveHomeStatusSession` backed by a
  `ScenarioController` and SDK transport
- **WHEN** a user submits `"Is my garage closed?"` before selecting an agent or
  submits `/agent rogue`
- **THEN** the session returns a clean error requiring `/agent home-status`,
  performs zero SDK transport calls, and only unlocks questions once
  `/agent home-status` succeeds

### Requirement: Live Offline Scenario Switching Across All Nine Synthetic Household Scenarios Over Real Loopback HTTP

`services/control-plane/src/garage-api/offline-scenario-server.ts` SHALL boot
the real `#35` NestJS/Fastify governed control plane on `127.0.0.1:0` with
`FakeHomeAssistantServer`, `ReadOnlyHomeAssistantClient`,
`OpenFgaReferenceAuthorizationAdapter`, `BufferedHouseholdAuditSink`, and an
ephemeral Ed25519 `SyntheticTokenIssuer`, SHALL expose live scenario switching
across all 9 required scenarios (`closed`, `open`, `moving`, `contradictory`,
`stale`, `ha-disconnected`, `authz-denied`, `authz-unavailable`, `multi-door`)
plus sub-state variants (`opening`, `closing`, `partial`, `missing-sensor`,
`authz-undelegated`, `audit-buffered`) via JSON-lines IPC strictly for fixture
switching, sanitized audit/metrics queries, and shutdown, and SHALL serve every
household status query exclusively over real loopback HTTP
`GET /v1/garage/doors/{doorId}/state`.

#### Scenario: Real child-process walkthrough traverses all nine scenarios with zero-read denials, causal audit traces, and zero leakage

- **GIVEN** the clean-worktree launch command
  `pnpm run demo:home-status -- --walkthrough` spawning
  `offline-scenario-server.js` as a separate OS child process
- **WHEN** executing explicit agent selection, all 9 required scenarios,
  sub-state variants, audit buffering, and read-only actuation/raw-substrate
  refusals over real loopback HTTP (`FetchAgentSdkTransport`)
- **THEN** every scenario produces its exact non-collapsed `HomeStatusAgent`
  outcome with `confirmedClosed: true` strictly for fresh `closed`,
  `authz-denied` (HTTP `403`) and `authz-unavailable` (HTTP `503`) execute
  strictly zero Home Assistant substrate reads (`reads === 0`) with complete
  causal audit chains, `multi-door` asks for clarification on unqualified
  prompts without guessing and resolves named left/right doors via real HTTP,
  zero raw Home Assistant entity IDs, bearer tokens, or authorization internals
  appear in CLI output, zero Home Assistant actuation commands are issued, and
  the launcher shuts down cleanly with exit code `0`
