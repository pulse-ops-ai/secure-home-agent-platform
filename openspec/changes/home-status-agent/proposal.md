# Change Proposal: home-status-agent

## Why

GitHub Issue #37 (Assignment 9 Track 4) delivers the first offline
deterministic read-only household agent implementation
(`@secure-home/agent-home-status`) and its versioned read-only `R0` execution
profile (`profiles/household/home-status/v1.0.0.json`), exercising the full
governed read-only vertical slice on top of `@secure-home/agent-sdk` (`#36`)
and the `#35` NestJS/Fastify control-plane endpoint without introducing any
LLM dependency, direct substrate access, or live sandbox overclaim.

## Problem

- **What happens today:** `agents/implementations/typescript/` and
  `profiles/household/` contain no household agent implementation and no
  versioned execution profile. End-to-end verification stops at the raw SDK
  client boundary (`#36`), leaving natural-language intent resolution,
  multi-door non-guessing, profile-capability enforcement, state-grounded
  non-hallucinating response wording, and agent-to-control-plane audit
  evidence joining unproved.
- **What should be possible instead:** A registered Layer 5 package
  (`agents/implementations/typescript/home-status`,
  `@secure-home/agent-home-status`) paired with an immutable `R0` execution
  profile (`profiles/household/home-status/v1.0.0.json`) answers natural-language
  garage-door status questions deterministically with zero LLM calls, enforces
  profile capability grants and human actor delegation before invoking
  `@secure-home/agent-sdk`, refuses actuation/out-of-scope/raw-substrate
  prompts and multi-door ambiguity with zero SDK calls, preserves every
  canonical state and failure outcome with `confirmedClosed: true` strictly for
  fresh known `closed`, and joins agent run evidence to control-plane audit
  traces end to end.
- **Who is affected:** Household operators, execution-profile reviewers,
  control-plane integrators, and future L9 sandboxed runner landings.
- **Consequence of leaving unchanged:** The governed read-only vertical slice
  lacks a concrete deterministic reference agent proving least-privilege
  profile gating, non-hallucinating wording across degraded/stale/ambiguous
  states, and end-to-end audit correlation.

## Proposed Capability

1. **Workspace Registration & Strict Layering:**
   - Register `'agents/implementations/typescript/*'` in `pnpm-workspace.yaml`,
     `'agents/implementations/typescript'` in `scripts/workspace-model.mjs`
     (`MEMBER_GLOBS`, `'agents/implementations/typescript/home-status': 5`),
     `packages/lint-config/src/check-policy.mjs` (`MEMBER_GLOBS` and
     `ROLE_PROJECTION` → `library`, keeping `agents/rogue` unprojected),
     `scripts/affected-targets.mjs`, `scripts/validate-scaffold.sh`,
     `tests/test_ts7_language_compatibility.py`, and
     `tests/test_workspace_scaffold.py`.
   - Narrowly admit `'agents/implementations/typescript/home-status'` under
     `C-EX-004` in `packages/contracts/src/conformance/inertness.test.ts`.
   - Restrict runtime `dependencies` of `@secure-home/agent-home-status`
     strictly to `@secure-home/agent-sdk`, `@secure-home/contracts`, and
     `@secure-home/errors` with 100% Track 2 TS7 admission compliance.
2. **Versioned Read-Only `R0` Execution Profile:**
   - Commit `profiles/household/home-status/v1.0.0.json` (`household-home-status@1.0.0`)
     validating strictly against `ExecutionProfile` v1.0.0: `R0` routing
     (`model_route: "none"`, `fallback: "refuse"`), `tools: ["garage.getDoorState"]`
     ONLY, `mounts: []`, `network: { default: "deny", granted_destinations: [] }`,
     `credentials: []`, `principal: { sub: "agent:home-status", actor_required: true }`,
     distinct opaque `runtime.adapter`, named `knowledge.selection: "home-status-default"`,
     and an explicitly documented offline conformance placeholder `image_digest`.
   - Export `HOME_STATUS_PROFILE_VERSION`, `loadHomeStatusExecutionProfile()`,
     `computeExecutionProfileDigest(profile)`, and
     `validateHomeStatusProfileGrant(profile)` with byte-for-byte test parity.
3. **Deterministic Natural-Language Garage-State Agent (`HomeStatusAgent`):**
   - Pure deterministic TypeScript intent & door-target resolution (zero LLM,
     zero guessing on multi-door unqualified prompts, deterministic refusal of
     actuation, locks/cameras/alarms/presence/history, and raw HA entity IDs).
   - Mandatory pre-SDK profile-capability and human-actor enforcement gate
     against programmatic `TrustedAgentRunContext` (never untrusted headers).
   - Non-collapsed deterministic wording across all 14 outcome kinds with
     `confirmedClosed: true` strictly for fresh known `closed`, transparent
     warning propagation (`audit.buffered`, `freshness.stale`, etc.), and
     structured `HomeStatusRunEvidence`.
4. **Unit, Profile-Conformance, and End-to-End Integration Proof:**
   - Unit/security/boundary suite in
     `agents/implementations/typescript/home-status/src/home-status.test.ts`.
   - Full loopback integration suite in
     `services/control-plane/src/garage-api/home-status-agent.integration.test.ts`
     (`@secure-home/agent-home-status` strictly in `services/control-plane`
     `devDependencies`).

## Non-Qualification Boundary

**Live sandboxed execution remains open on L9/#57, U2/#7, and U4/#9.**
This change delivers offline deterministic conformance, profile schema/grant
verification, and in-process loopback integration proof against the `#35`
control plane — it does **NOT** claim Issue #37 is fully qualified for live
sandboxed or production execution.

## Scope

### In scope

- `pnpm-workspace.yaml`, `scripts/workspace-model.mjs`,
  `packages/lint-config/src/check-policy.mjs`,
  `packages/lint-config/tests/check-policy.test.ts`,
  `scripts/affected-targets.mjs`, `scripts/validate-scaffold.sh`,
  `tests/test_ts7_language_compatibility.py`, `tests/test_workspace_scaffold.py`,
  `packages/contracts/src/conformance/inertness.test.ts`
- `profiles/household/home-status/v1.0.0.json`,
  `profiles/household/home-status/README.md`, `profiles/household/README.md`
- `agents/implementations/typescript/README.md`,
  `agents/implementations/typescript/home-status/**`
- `services/control-plane/package.json` (`devDependencies` + `deps` only;
  `typecheck` and `build` byte-identical), `pnpm-lock.yaml`,
  `services/control-plane/src/garage-api/home-status-agent.integration.test.ts`
- `openspec/changes/home-status-agent/**`

### Out of scope

- Live container/sandbox image builds or launcher execution (gated on L9/#57).
- Live credential custody, OIDC IdP, OpenFGA server, or database persistence
  (gated on `U1-U11`, specifically U2/#7 and U4/#9).
- Any LLM/model invocation, actuation capability, or non-garage household
  capability (locks, cameras, alarms, presence, access history).

## Affected Areas

- Workspace registration and lint role projection (`pnpm-workspace.yaml`,
  `scripts/workspace-model.mjs`, `packages/lint-config/`, `scripts/`, `tests/`)
- `packages/contracts/src/conformance/inertness.test.ts`
- `profiles/household/home-status/**`
- `agents/implementations/typescript/home-status/**`
- `services/control-plane/package.json`, `pnpm-lock.yaml`,
  `services/control-plane/src/garage-api/home-status-agent.integration.test.ts`
- `openspec/changes/home-status-agent/**`

## Governance

Governing accepted ADRs from `docs/decisions/INDEX.md`:

- **ADR-0001** — security-first architecture and fail-closed defaults.
- **ADR-0003** — framework-neutral, least-privilege execution profiles.
- **ADR-0004** — agents as first-class clients with explicit human actor delegation.
- **ADR-0005** — separated capability, authorization, and state boundaries.
- **ADR-0006** — separation of agent implementation, versioned profile, run, and automation.
- **ADR-0007** — explicit `R0` deterministic routing with zero implicit escalation.
- **ADR-0008** — canonical provider-neutral household identity and non-disclosure.
- **ADR-0009** — non-silent staleness, unavailability, and degraded-mode refusals.
- **ADR-0010** — portable knowledge selection grants zero execution capabilities.
- **ADR-0012** — strict inward dependency layering (Layer 5 above Layer 4 SDK).
- **ADR-0022** — repository-owned Oxlint compliance and TypeScript 7.0.2 compiler authority.

Unresolved decisions dependency declaration:

- This change resolves **none** of the open items in
  `docs/architecture/unresolved-decisions.md` (`U1-U11` remain open; live
  sandboxed execution remains gated on L9/#57, U2/#7, and U4/#9).
- This change proposes **no ADR status change** and edits no accepted ADR.
