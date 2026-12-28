# Offline Vertical-Slice Qualification (Issue #39 — Tier 1 Offline Gate)

## Purpose

Defines the dedicated offline (Tier 1) vertical-slice qualification suite,
clean-worktree invocation command, and explicit Tier 1 vs. Tier 2 boundary
documentation for GitHub Issue #39 (Assignment 9 Track 6). This capability
qualifies the offline governed read-only path end to end over real loopback
HTTP without closing Issue #39 or claiming live Tier 2 MVP acceptance.

---

## ADDED Requirements

### Requirement: Complete Real-HTTP Offline Vertical-Slice Qualification Across All Issue #39 Scenarios

`services/control-plane/src/garage-api/offline-vertical-slice.qualification.test.ts`
(invoked via root script `pnpm run test:qualification:offline`) SHALL exercise
the real vertical slice (`@secure-home/web` `InteractiveHomeStatusSession` /
`processReplLine` → `HomeStatusAgent` `R0` `v1.0.0` → `@secure-home/agent-sdk`
`FetchAgentSdkTransport` → real loopback HTTP
`GET /v1/garage/doors/{doorId}/state` → `#35` NestJS/Fastify control plane
composing `#32` authn, `#33` OpenFGA authz, `#30` topology, `#29`/`#31` HA
client + `FakeHomeAssistantServer`, and `#34` `BufferedHouseholdAuditSink`)
without direct fixture shortcuts or mocked HTTP responses, and SHALL verify:

1. All 5 physical garage-door states (`closed`, `open`, `opening`, `closing`,
   `stopped/partial`) with `confirmedClosed === true` strictly for fresh
   `closed`.
2. All 4 degraded/uncertain sensor states (`unknown`, `unavailable` with clean
   reconnect recovery back to fresh state, 15-minute `stale`, `contradictory`)
   strictly returning `confirmedClosed === false` with zero model fallback.
3. Authentication and authorization negative controls (missing, malformed, and
   expired `401`; unauthorized delegated `user:neighbor` `403`; autonomous
   undelegated `agent:home-status` `403`) with `0` substrate reads, zero
   household state disclosure, and complete causal audit chains.
4. Ungranted capability & profile-denial proofs (stripped `tools: []`, wrong
   tool, widened `mounts`, widened `network`, `R1` model route, non-refuse
   fallback, and interactive actuation prompts) failing closed with `0` HTTP
   requests, `0` substrate reads, and `0` HA actuation WebSocket frames.
5. OpenFGA PDP unavailability (`503 degraded.dependency_unavailable`,
   `policy-decision-point`, `0` substrate reads,
   `household.authn.succeeded -> household.authz.decided -> household.degraded.refused`).
6. Primary audit sink outage buffering (`audit.buffered`), exact FIFO replay on
   recovery without loss or duplicates, and fail-closed HTTP `503` returning
   zero household state on both pre-read and post-read local audit buffer
   exhaustion.
7. Simulated WAN-down local operation enforcing a loopback-only
   `globalThis.fetch` guard, primary audit outage buffering, `model_route === 'none'`,
   and `fallback === 'refuse'`, answering `"Is my garage closed?"` accurately
   with `confirmedClosed === true` and `audit.buffered`.
8. Missing & ambiguous topology handling (`multi-door` non-guessing and targeted
   left-door read, explicit unknown canonical door clarification, HTTP
   unconfigured canonical door `403`/`404` with `0` reads, and ambiguous
   primary entity `door:garage-ambiguous` returning `409 state.ambiguous` when
   authorized and `403` when unauthorized with `0` reads and zero candidate
   entity disclosure).
9. Direct Home Assistant entity-ID injection refusal in both the interactive
   CLI (`0` HTTP requests, `0` reads, zero echo) and HTTP API (`400`/`401`,
   `0` reads, raw HA ID absent from serialized responses and structured logs).
10. Cross-cutting full causal audit joins (`principal.sub`,
    `principal.acting.sub`, `runId`, `profileVersion`, `profileDigest`,
    `authorizedResourceId`, `canonicalSourceEntityIds`, `decision_id`,
    `correlationId`, `causationId`, outcome), zero model-inference fallback,
    and strict read-only Home Assistant WebSocket command allowlist across the
    entire suite.

#### Scenario: Clean-worktree offline qualification passes all Tier 1 vertical-slice proofs over real loopback HTTP

- **GIVEN** a clean build of `@secure-home/web` and `@secure-home/control-plane`
- **WHEN** an operator or CI job executes `pnpm run test:qualification:offline`
- **THEN** every Issue #39 offline scenario passes over real loopback HTTP with
  verified causal audit joins, zero non-loopback HTTP requests, zero substrate
  reads on all negative/refusal/PDP-outage paths, zero raw HA entity ID or
  secret leakage across responses and logs, and zero HA actuation commands

### Requirement: Explicit Tier 1 Offline vs. Tier 2 Live Qualification Boundary Documentation

`services/control-plane/src/garage-api/README.md` and this OpenSpec change
SHALL explicitly declare that `pnpm run test:qualification:offline` qualifies
strictly the **offline (Tier 1)** portion of Issue #39, SHALL NOT claim final
MVP acceptance or Issue #39 closure, and SHALL enumerate every simulated
dependency alongside the live Tier 2 gate required before closing Issue #39
(`SyntheticTokenIssuer` vs. live OIDC/Keycloak + U2/#7;
`OpenFgaReferenceAuthorizationAdapter` vs. local Pi OpenFGA ADR-0026/U8/#13;
`FakeHomeAssistantServer` vs. live HA Core ADR-0025/U10/#15; in-memory
`BufferedHouseholdAuditSink` vs. durable local disk/SQLite buffer & VPS
collector U11; placeholder `R0` profile digest vs. sandboxed runner L9/#57 &
U4/#9; loopback-only fetch guard vs. physical WAN unplug on `home-agent-pi`
#40).

#### Scenario: Reviewers inspect the qualification boundary before advancing to Tier 2 live acceptance

- **GIVEN** `services/control-plane/src/garage-api/README.md` and
  `openspec/changes/offline-vertical-slice-qualification/`
- **WHEN** a reviewer checks which dependencies are qualified offline versus
  simulated
- **THEN** all six simulated dependencies and their corresponding live Tier 2
  gates are listed explicitly without claiming Issue #39 closure or live Pi
  readiness
