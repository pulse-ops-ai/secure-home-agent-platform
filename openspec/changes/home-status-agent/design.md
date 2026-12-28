# Design: home-status-agent

## Context

This design implements GitHub Issue #37 (Assignment 9 Track 4) — the first
offline deterministic read-only household agent implementation
(`@secure-home/agent-home-status`) and its versioned read-only `R0` execution
profile (`profiles/household/home-status/v1.0.0.json`), layered strictly above
`@secure-home/agent-sdk` (Track 3, Layer 4) and verified end to end against
the `#35` governed NestJS/Fastify control plane.

## Goals

- Place `@secure-home/agent-home-status` at Workspace Layer `5` under
  `agents/implementations/typescript/home-status`, projected onto the `library`
  lint role, narrowly admitted under `C-EX-004`, with runtime dependencies
  restricted strictly to `@secure-home/agent-sdk`, `@secure-home/contracts`,
  and `@secure-home/errors`.
- Commit `profiles/household/home-status/v1.0.0.json` validating strictly
  against `ExecutionProfile` v1.0.0 with `R0` deterministic routing, strictly
  `garage.getDoorState` capability, `actor_required: true`, distinct opaque
  `runtime.adapter`, named `knowledge.selection: "home-status-default"`, zero
  writes, zero external network egress, and an offline conformance placeholder
  `image_digest`.
- Implement pure deterministic TypeScript intent/door resolution (zero LLM,
  zero multi-door guessing, fail-closed actuation/capability/raw-HA-ID refusal).
- Enforce profile capability and human delegation against programmatic
  `TrustedAgentRunContext` BEFORE any SDK invocation.
- Render distinct, non-hallucinating wording across all 14 outcomes with
  `confirmedClosed: true` representable ONLY on `fresh_closed`, while surfacing
  warnings and structured `HomeStatusRunEvidence`.
- Prove full end-to-end audit evidence joining against `#35` control plane in
  `services/control-plane` dev-only integration tests.

## Non-Goals & Non-Qualification Boundary

- **Live sandboxed execution is NOT delivered here:** `runtime.image_digest` is
  an offline conformance placeholder; live container/sandbox execution remains
  open and gated on **L9 / #57**, **U2 / #7**, and **U4 / #9**. Issue #37 is
  explicitly NOT claimed fully qualified until those landings close.
- No LLM/model integration, no actuation, no cameras/locks/alarms/presence/
  access-history, and no live Home Assistant, OpenFGA, Keycloak, or database
  connections.

## Proposed Architecture

```text
profiles/household/home-status/
  ├── v1.0.0.json           Immutable read-only R0 ExecutionProfile v1.0.0
  └── README.md             Grant justification, omissions, offline placeholder notice

agents/implementations/typescript/home-status/
  ├── package.json          Layer 5, runtime deps: agent-sdk, contracts, errors ONLY
  ├── tsconfig.json         Extends @secure-home/tsconfig/test (types: ["node"])
  ├── tsconfig.build.json   Extends @secure-home/tsconfig/library (types: ["node"])
  ├── vitest.config.ts      Shared package Vitest config
  ├── README.md             Boundary, routing class, non-qualification notice
  └── src/
      ├── types.ts          Discriminated 14-variant HomeStatusAgentResult & evidence types
      ├── profile.ts        v1.0.0 loader, SHA-256 digest, profile/run-context gates
      ├── intent.ts         Zero-LLM intent classifier, refusals, zero-guessing door catalog
      ├── wording.ts        State-grounded deterministic wording & HomeStatusRunEvidence builder
      ├── agent.ts          HomeStatusAgent / createHomeStatusAgent 4-gate pipeline
      ├── index.ts          Narrow explicit public export surface
      └── home-status.test.ts  Unit, profile-conformance, wording & boundary suite

services/control-plane/src/garage-api/
  └── home-status-agent.integration.test.ts  Full loopback e2e proof + audit join
```

## Decisions

### D1: Programmatic `TrustedAgentRunContext` verified before SDK dispatch

- **Decision:** Require callers to supply a validated programmatic
  `TrustedAgentRunContext` (`runId`, `profile`, `profileDigest`,
  `delegatedActorSub`, `correlationId`, optional `requestId`/`causationId`) and
  enforce `validateHomeStatusProfileGrant` + digest equality + human `user:*`
  actor check before intent dispatch or SDK invocation.
- **Rationale:** Guarantees that merging agent code or attaching a knowledge
  selection grants zero authority, prevents profile tampering via digest
  verification, and never trusts caller-supplied HTTP identity/run headers.

### D2: Pure deterministic intent & door resolution with explicit non-guessing

- **Decision:** Classify raw HA entity IDs, non-garage canonical IDs,
  imperative/embedded actuation verbs, and out-of-scope capability domains
  deterministically before matching configured doors; treat generic category
  phrases (`"garage"`, `"garage door"`) as non-disambiguating when
  `doorCatalog.length > 1` and refuse unmatched directional qualifiers on
  single-door catalogs.
- **Rationale:** Satisfies `R0` deterministic execution with zero LLM egress
  and prevents silent door substitution or prompt-injected actuation.

### D3: Compile-time & runtime `confirmedClosed: true` confinement

- **Decision:** Type `confirmedClosed: true` exclusively on
  `HomeStatusFreshClosedResult` and `confirmedClosed: false` on all other 13
  result variants, emitting `fresh_closed` strictly when `outcome === 'known'`,
  `position === 'closed'`, and `freshness.status === 'fresh'`.
- **Rationale:** Makes false closure confirmation unrepresentable for stale,
  closing, partial, unknown, unavailable, contradictory, unauthorized, or
  degraded states.

### D4: Byte-for-byte parity between `profiles/household/home-status/v1.0.0.json` and `loadHomeStatusExecutionProfile()`

- **Decision:** Embed the canonical formatted profile bytes in `src/profile.ts`
  (parsed via `ExecutionProfile.parse` and deep-frozen) rather than reading
  relative repo paths at runtime, and assert byte-for-byte parity with
  `profiles/household/home-status/v1.0.0.json` in `src/home-status.test.ts`.
- **Rationale:** Keeps the library CWD-independent, `check-source-imports`
  compliant (zero cross-member relative imports), and strictly bound to the
  committed profile artifact.

### D5: Canonical-only audit evidence join without substrate disclosure

- **Decision:** Carry `authorizedResourceId` and `canonicalSourceEntityIds` on
  `HomeStatusRunEvidence` ONLY for authorized `200` SDK outcomes, clearing both
  (`undefined` / `[]`) on every denied, unauthenticated, ambiguous-topology,
  degraded, refused, clarification, or profile-denied path.
- **Rationale:** Preserves end-to-end audit correlation (`runId`, profile
  identity/digest, correlation/causation IDs, canonical entities) while
  upholding ADR-0008 non-disclosure on unauthorized requests.
