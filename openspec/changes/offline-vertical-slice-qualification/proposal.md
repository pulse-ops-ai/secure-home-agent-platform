# Change Proposal: offline-vertical-slice-qualification

## Why

GitHub Issue #39 (Assignment 9 Track 6) defines the end-to-end qualification
gate for the read-only Home Status vertical slice. Before live Tier 2
qualification on `home-agent-pi` (#40) can run against real OIDC/Keycloak,
dedicated Pi OpenFGA, live Home Assistant Core, durable audit persistence, and
sandboxed container execution, the repository needs a single dedicated **Tier 1
offline vertical-slice qualification suite** and explicit boundary
documentation proving the complete real-HTTP governed path offline without
shortcutting or overclaiming live readiness.

## Problem

- **What happens today:** Verification of the read-only garage-door vertical
  slice is split across unit/module suites (`garage-api.test.ts`,
  `home-status-agent.integration.test.ts`, `interactive-cli.e2e.test.ts`), and
  there is no single Issue #39 offline qualification suite or root command that
  exercises the complete `@secure-home/web` → `HomeStatusAgent` (`R0` v1.0.0) →
  `@secure-home/agent-sdk` (`FetchAgentSdkTransport`) → real loopback HTTP →
  `#35` control plane (`#32`/`#33`/`#30`/`#29`/`#31`/`#34`) path across every
  physical, degraded, negative-control, profile-denial, audit-outage/overflow,
  simulated WAN-down, topology-ambiguity, and entity-ID-injection scenario — nor
  one explicit boundary table separating offline Tier 1 proofs from live Tier 2
  MVP gates.
- **What should be possible instead:** A single clean-worktree command
  (`pnpm run test:qualification:offline`) executes
  `services/control-plane/src/garage-api/offline-vertical-slice.qualification.test.ts`
  proving every Issue #39 offline scenario over real loopback HTTP with
  complete causal audit joins, zero model-inference fallback, zero non-loopback
  egress, zero substrate reads on denied/unauthenticated/refused/PDP-outage
  paths, and zero Home Assistant actuation commands — paired with explicit
  Tier 1 vs. Tier 2 boundary documentation in
  `services/control-plane/src/garage-api/README.md` and this OpenSpec change.
- **Who is affected:** Reviewers evaluating Issue #39 offline qualification,
  maintainers gating Tier 2 live integration (`#40`), and operators verifying
  security-first invariants before live credentials or devices are attached.
- **Consequence of leaving unchanged:** Issue #39 lacks a unified offline
  qualification gate and risks conflating simulated offline test doubles with
  live Tier 2 MVP readiness.

## Proposed Capability

1. **Dedicated Offline Vertical-Slice Qualification Suite (`services/control-plane/src/garage-api/offline-vertical-slice.qualification.test.ts`):**
   - Exercises the full real path: `@secure-home/web`
     (`InteractiveHomeStatusSession` / `processReplLine`) → `HomeStatusAgent`
     (`R0` v1.0.0) → `@secure-home/agent-sdk` (`FetchAgentSdkTransport`) → real
     loopback HTTP `GET /v1/garage/doors/{doorId}/state` → `#35` control plane
     (`#32` authn → `#33` OpenFGA authz → `#30` topology → `#29`/`#31` HA
     client + `FakeHomeAssistantServer` → `#34` `BufferedHouseholdAuditSink`).
   - Proves all 5 physical states (`closed`, `open`, `opening`, `closing`,
     `stopped/partial`), all 4 degraded/uncertain states (`unknown`,
     `unavailable` + clean reconnect recovery, 15m `stale`, `contradictory`),
     authentication & authorization negative controls (missing/malformed/expired
     `401`, unauthorized `user:neighbor` `403`, autonomous undelegated agent
     `403`), ungranted/stripped/widened profile denials & actuation refusals
     (`0` HTTP/HA calls), OpenFGA PDP outage (`503`), primary audit sink outage
     + FIFO replay + pre-read and post-read buffer exhaustion fail-closed
     (`503`, zero household state returned), simulated WAN-down local operation
     (loopback-only `globalThis.fetch` guard + `wan_down` local audit buffering
     + `model_route === 'none'` + `fallback === 'refuse'`), missing/ambiguous
     topology (`multi-door` non-guessing, unknown canonical door, HTTP `403`/
     `404`, ambiguous `door:garage-ambiguous` `409`/`403` with zero candidate
     disclosure), and direct HA entity-ID injection refusal at both CLI and
     HTTP API (zero echo in responses or structured logs).
   - Enforces cross-cutting audit joins (`principal.sub`,
     `principal.acting.sub`, `runId`, `profileVersion`, `profileDigest`,
     `authorizedResourceId`, `canonicalSourceEntityIds`, `decision_id`,
     `correlationId`, `causationId`, outcome), zero model-inference fallback,
     and strict read-only HA WebSocket allowlist across every test.
2. **Root Qualification Command (`package.json`):**
   - Adds `"test:qualification:offline"` building `@secure-home/web...` and
     `@secure-home/control-plane...` and running the dedicated qualification
     suite with zero new dependencies and zero `pnpm-lock.yaml` changes.
3. **Explicit Tier 1 vs. Tier 2 Qualification Boundary Documentation (`services/control-plane/src/garage-api/README.md` & OpenSpec):**
   - Clearly documents that this delivers strictly the **offline (Tier 1)**
     portion of Issue #39, does **not** close Issue #39 or claim live Tier 2
     MVP acceptance, and explicitly enumerates all 6 simulated dependencies vs.
     live Tier 2 gates (`U2 #7`, `ADR-0026 / U8 #13`, `ADR-0025 / U10 #15`,
     `U11`, `L9 #57 & U4 #9`, and physical WAN unplug on `home-agent-pi #40`).

## Scope

### In scope

- `services/control-plane/src/garage-api/offline-vertical-slice.qualification.test.ts`
- `services/control-plane/src/garage-api/README.md`
- Root `package.json` (`"test:qualification:offline"` script only)
- `openspec/changes/offline-vertical-slice-qualification/**`

### Out of scope

- Closing GitHub Issue #39 or claiming final live Tier 2 MVP acceptance.
- Any live OIDC/Keycloak integration (`U2 #7`), live Pi OpenFGA runtime
  (`U8 #13` / proposed `ADR-0026`), live Home Assistant Core credentials
  (`U10 #15` / proposed `ADR-0025`), durable persistence (`U11`), sandboxed
  container runner (`L9 #57`, `U4 #9` / proposed `ADR-0020`), or physical WAN
  unplug on `home-agent-pi` (#40).
- Any new npm dependencies, `pnpm-lock.yaml` modifications, `C-EX-004` changes,
  package `typecheck`/`build` script changes, or edits under `docs/decisions/`,
  `profiles/README.md`, or `agents/README.md`.

## Affected Areas

- `services/control-plane/src/garage-api/offline-vertical-slice.qualification.test.ts`
- `services/control-plane/src/garage-api/README.md`
- `package.json`
- `openspec/changes/offline-vertical-slice-qualification/**`

## Governance

Governing accepted ADRs from `docs/decisions/INDEX.md`:

- **ADR-0001** — security-first architecture and fail-closed defaults.
- **ADR-0004** — agents as clients entering through the same governed boundary.
- **ADR-0005** — separated capability, authorization, and safety controls.
- **ADR-0006** — separation of agent implementation, versioned profile, and run.
- **ADR-0007** — explicit `R0` deterministic routing with zero implicit escalation.
- **ADR-0008** — OpenFGA relationship authorization and canonical non-disclosing identity.
- **ADR-0009** — degraded-mode classes, outage buffering, and local-first WAN-down posture.
- **ADR-0012** — workspace layering (Layer 99 `@secure-home/web` isolated from `@secure-home/control-plane`).
- **ADR-0022** — repository-owned Oxlint compliance and TypeScript 7.0.2 compiler authority.

Referenced proposed (non-accepted) ADRs documenting Tier 2 live prerequisites:
**ADR-0020** (`Proposed`, U4/#9), **ADR-0025** (`Proposed`, U10/#15), and
**ADR-0026** (`Proposed`, U8/#13).

Unresolved decisions dependency declaration:

- This change resolves **none** of the tracked items in
  `docs/architecture/unresolved-decisions.md` (`U1-U11` remain tracked; `U6`
  and `U7` were previously closed by ADR-0013 and ADR-0015, while `U1`, `U2`,
  `U3`, `U4`, `U5`, `U8`, `U9`, `U10`, and `U11` remain open).
- This change proposes **no ADR status change** and edits no accepted or
  proposed ADR.
