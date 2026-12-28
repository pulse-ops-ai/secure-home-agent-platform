# Offline Deterministic Home Status Agent

## Purpose

Defines `@secure-home/agent-home-status` (`agents/implementations/typescript/home-status`,
Layer 5) and its versioned read-only `R0` execution profile
(`profiles/household/home-status/v1.0.0.json`) for GitHub Issue #37 (Assignment
9 Track 4). Live sandboxed execution remains open and gated on L9/#57, U2/#7,
and U4/#9.

---

## ADDED Requirements

### Requirement: Workspace Registration, Layer 5 Isolation, and Versioned R0 Execution Profile

`@secure-home/agent-home-status` SHALL be registered at Layer `5` in
`scripts/workspace-model.mjs` (strictly above `@secure-home/agent-sdk` Layer 4
and strictly below `packages/testing` Layer 6 and deployables Layer 99), SHALL
project onto the `library` lint role in `packages/lint-config/src/check-policy.mjs`
while leaving unplaced paths such as `agents/rogue` unprojected, SHALL declare
ONLY `@secure-home/agent-sdk`, `@secure-home/contracts`, and
`@secure-home/errors` in runtime `dependencies` with zero Home Assistant,
OpenFGA, database, NestJS, Fastify, LLM SDK, or `@secure-home/control-plane`
imports, and SHALL pair with `profiles/household/home-status/v1.0.0.json`
validating strictly through `ExecutionProfile.parse` with `routing_class: "R0"`,
`model_route: "none"`, `fallback: "refuse"`, `tools: ["garage.getDoorState"]`,
`mounts: []`, `network: { default: "deny", granted_destinations: [] }`,
`principal: { sub: "agent:home-status", actor_required: true }`, distinct
opaque `runtime.adapter`, named `knowledge.selection`, and an offline
placeholder `runtime.image_digest`.

#### Scenario: Committed v1.0.0 profile matches loader byte-for-byte and enforces least privilege

- **GIVEN** `profiles/household/home-status/v1.0.0.json` and
  `loadHomeStatusExecutionProfile()` / `computeExecutionProfileDigest()` /
  `validateHomeStatusProfileGrant()`
- **WHEN** parsing the committed profile through `ExecutionProfile.parse` and
  validating its grant
- **THEN** the loaded profile matches the committed file byte-for-byte, yields
  a deterministic SHA-256 digest invariant to key ordering, passes
  `validateHomeStatusProfileGrant`, and grants strictly `garage.getDoorState`
  (`household.garage.read`) with zero writes, zero external egress, zero LLM
  routing, and `actor_required: true`

### Requirement: Fail-Closed Profile-Capability Gate and Zero-Guessing Deterministic Intent Resolution

Before invoking `@secure-home/agent-sdk`, `HomeStatusAgent.ask` SHALL validate
the programmatic `TrustedAgentRunContext` (`runId`, `profile`, matching
`profileDigest`, human `delegatedActorSub`, `correlationId`) and fail closed
with `kind: "profile_denied"`, `confirmedClosed: false`, and zero SDK calls
whenever the profile lacks `garage.getDoorState`, widens capabilities, uses a
non-`R0` routing class, omits human delegation, or has a digest mismatch. For
valid run contexts, intent and door-target resolution SHALL execute in pure
deterministic TypeScript with zero LLM calls, SHALL refuse actuation requests,
out-of-scope household capabilities, and raw device-substrate entity IDs with
`kind: "refused_ungranted"` and zero SDK calls, and SHALL refuse to guess on
unqualified multi-door questions by returning `kind: "clarification_needed"`
listing the configured doors with zero SDK calls.

#### Scenario: Empty-capability profile, missing actor, actuation, and raw HA entity IDs execute zero SDK calls

- **GIVEN** a `HomeStatusAgent` backed by a `SyntheticAgentSdkTransport` or
  live `#35` control plane
- **WHEN** invoking `ask` with an empty-capability profile, a missing or
  non-human `delegatedActorSub`, `"Open the garage door"`, `"Close my garage"`,
  `"Unlock the front door"`, `"Show front porch camera"`, `"Disarm the alarm"`,
  or `"Check cover.garage_main"`
- **THEN** profile/context violations return `kind: "profile_denied"`,
  ungranted/substrate prompts return `kind: "refused_ungranted"`,
  `confirmedClosed` is `false`, `evidence.authorizedResourceId` is `undefined`,
  and zero SDK transport calls or HTTP requests occur

#### Scenario: Multi-door household requests clarification without guessing and resolves explicitly named doors

- **GIVEN** a `HomeStatusAgent` configured with `door:garage-left` (`Left
  garage door`) and `door:garage-right` (`Right garage door`)
- **WHEN** asking `"Is my garage closed?"` versus `"Is the left garage door
  closed?"` and `"Is the right garage door open?"`
- **THEN** the unqualified question returns `kind: "clarification_needed"`
  listing both door display names with `confirmedClosed: false` and zero SDK
  calls
- **AND** the named questions invoke `sdk.getGarageDoorState` strictly for
  `door:garage-left` and `door:garage-right` respectively

### Requirement: Strict confirmedClosed Truth Invariant, Non-Collapsed Wording, and End-to-End Audit Evidence Join

`HomeStatusAgent.ask` SHALL set `confirmedClosed: true` STRICTLY AND ONLY when
`sdkResult.kind === "ok"`, `outcome === "known"`, `position === "closed"`, and
`freshness.status === "fresh"`. All other outcomes (`fresh_open`, `opening`,
`closing`, `stopped_or_partial`, `stale`, `unknown`, `unavailable`,
`contradictory`, `unauthorized`, `degraded`, `clarification_needed`,
`refused_ungranted`, `profile_denied`) SHALL set `confirmedClosed: false`,
render distinct non-hallucinating deterministic wording without leaking raw
substrate IDs or credentials, surface response warnings (`audit.buffered`,
`freshness.stale`, `state.unknown`, `state.unavailable`, `state.ambiguous`),
and return structured `HomeStatusRunEvidence` joining `runId`, `profileName`,
`profileVersion`, `profileDigest`, `principalSub`, `delegatedActorSub`,
`correlationId`, `requestId`, `causationId`, `authorizedResourceId`,
`canonicalSourceEntityIds`, and `outcomeKind`.

#### Scenario: End-to-end live loopback integration joins agent run evidence to control-plane audit traces

- **GIVEN** a `HomeStatusAgent` calling `@secure-home/agent-sdk`
  (`FetchAgentSdkTransport`) against a running `#35` NestJS/Fastify control
  plane (`startGovernedControlPlane`) with `FakeHomeAssistantServer`,
  `OpenFgaReferenceAuthorizationAdapter`, and `BufferedHouseholdAuditSink`
- **WHEN** exercising fresh closed, fresh open, transitional, stale, unknown,
  unavailable, contradictory sensors, `409` ambiguous topology, `401`/`403`
  unauthorized, `503` PDP unavailable, audit outage buffering (`audit.buffered`)
  and overflow (`503`), and multi-door scenarios
- **THEN** every outcome maps to its exact non-collapsed `HomeStatusAgentResult`
  variant with `confirmedClosed: true` ONLY on fresh closed, every
  unauthorized/ambiguous-topology/degraded/refused/clarification path executes
  zero substrate reads, zero raw HA entity IDs or credentials leak, zero HA
  actuation commands are sent, and every executed read joins cleanly via
  `correlationId`/`causationId`/`decision_id` to durable control-plane audit
  events attributed to `agent:home-status` acting for `user:homeowner`
