# Change Proposal: interactive-home-status-cli

## Why

GitHub Issue #38 (Assignment 9 Track 5) delivers the smallest practical
interactive local text/CLI experience demonstrating the complete governed
read-only Home Status application path end to end over real loopback HTTP —
without adding Next.js frontend infrastructure, direct fixture answers, direct
Home Assistant access, or authorization bypasses.

## Problem

- **What happens today:** `@secure-home/web` (`apps/web/`) is an empty package
  boundary, and verifying the governed read-only vertical slice requires
  running unit/integration tests or the non-interactive `#35` HTTP report
  script rather than asking repeated natural-language questions interactively
  and switching household scenarios live across real OS processes.
- **What should be possible instead:** A single documented clean-worktree
  command (`pnpm run demo:home-status`, plus `--walkthrough` for deterministic
  verification) launches a pure client local text CLI (`@secure-home/web`,
  Layer 99) wired to `HomeStatusAgent` (`@secure-home/agent-home-status`, `R0`
  `v1.0.0`) and `HouseholdAgentSdk` (`@secure-home/agent-sdk`,
  `FetchAgentSdkTransport`) communicating over REAL loopback TCP HTTP
  (`GET /v1/garage/doors/{doorId}/state`) with a separate child-process
  `services/control-plane` offline scenario server (`#32` authn → `#33` OpenFGA
  authz → `#30` topology → `#29`/`#31` HA client + `FakeHomeAssistantServer` →
  `#34` `BufferedHouseholdAuditSink`), with live scenario switching across all
  9 required synthetic household scenarios.
- **Who is affected:** Household operators, reviewers validating the governed
  read-only vertical slice, and future web UI/BFF authors building on
  `apps/web`.
- **Consequence of leaving unchanged:** The completed control plane (`#35`),
  agent SDK (`#36`), and deterministic Home Status agent (`#37`) lack an
  interactive local human-facing demonstration proving end-to-end real-HTTP
  governance, explicit agent selection, degraded/authz refusal behavior, and
  zero secret/substrate leakage.

## Proposed Capability

1. **Pure Client Session & Deterministic Text REPL (`apps/web/`, Layer 99):**
   - Runtime dependencies restricted strictly to `@secure-home/agent-home-status`
     (Layer 5) and `@secure-home/agent-sdk` (Layer 4) — zero
     `@secure-home/control-plane`, zero `@secure-home/contracts` (`C-EX-004`
     untouched), zero Home Assistant, zero OpenFGA, zero database, zero
     Next.js.
   - `apps/web/src/session.ts` (`InteractiveHomeStatusSession`): opaque
     credential provider, mandatory explicit agent selection
     (`selectAgent('home-status')`), repeated interactive questions with fresh
     trusted `runId`/`correlationId`/`requestId`, injected `ScenarioController`
     seam (switches remote offline fixtures only; never answers questions),
     structured turn history, warnings, and sanitized audit/run evidence.
   - `apps/web/src/repl.ts` (`processReplLine`, `runInteractiveRepl`): pure
     I/O-injected text REPL supporting natural-language questions and `/help`,
     `/agent <id>`, `/scenarios`, `/scenario <name>`, `/status`, `/audit`,
     `/quit`, `/exit` with zero `console.*` or direct `process` usage.
   - `apps/web/src/web.test.ts`: unit, REPL, security/leakage, and Layer 99
     boundary suite.
2. **Offline Local Scenario Server Harness (`services/control-plane/`):**
   - `services/control-plane/src/garage-api/offline-scenario-server.ts`
     (side-effect-free on import, runnable standalone as a child process):
     boots `startGovernedControlPlane(...)` on `127.0.0.1:0` with
     `FakeHomeAssistantServer`, `ReadOnlyHomeAssistantClient`,
     `OpenFgaReferenceAuthorizationAdapter`, `BufferedHouseholdAuditSink`, and
     ephemeral Ed25519 `SyntheticTokenIssuer`.
   - Supports live switching across all 9 required scenarios (`closed`, `open`,
     `moving`, `contradictory`, `stale`, `ha-disconnected`, `authz-denied`,
     `authz-unavailable`, `multi-door`) plus sub-state variants (`opening`,
     `closing`, `partial`, `missing-sensor`, `authz-undelegated`,
     `audit-buffered`) and JSON-lines stdin/stdout IPC strictly for scenario
     control, sanitized audit summaries, metrics, and shutdown.
3. **Clean-Worktree Launcher & Real-Process E2E Verification:**
   - `scripts/run-home-status-cli.mjs` and root `"demo:home-status"` script
     supporting both interactive terminal/piped REPL and `--walkthrough` mode.
   - `services/control-plane/src/garage-api/interactive-cli.e2e.test.ts`
     proving real child-process loopback HTTP traversal, zero-read denials,
     causal audit chains, zero HA actuation, and zero secret/raw-HA-ID leakage.

## Scope

### In scope

- `apps/web/{package.json,tsconfig.json,tsconfig.build.json,README.md,src/{index.ts,session.ts,repl.ts,web.test.ts}}`
- `services/control-plane/src/garage-api/{offline-scenario-server.ts,interactive-cli.e2e.test.ts,index.ts,README.md}`,
  `services/control-plane/src/index.ts`, `services/control-plane/README.md`
- `scripts/run-home-status-cli.mjs`, root `package.json`, `pnpm-lock.yaml`,
  `README.md`
- `openspec/changes/interactive-home-status-cli/**`

### Out of scope

- Next.js web UI, browser BFF, live Keycloak OIDC authentication, or L6
  internal identity envelope issuance (`U2`, `U3`).
- Live Home Assistant, live OpenFGA deployment, durable database persistence,
  or sandboxed container execution (`U1–U11`, L9/#57).
- Any actuation capability or non-garage household capability.

## Affected Areas

- `apps/web/**` (`@secure-home/web`)
- `services/control-plane/src/garage-api/**`, `services/control-plane/src/index.ts`
- `scripts/run-home-status-cli.mjs`, root `package.json`, `pnpm-lock.yaml`, `README.md`
- `openspec/changes/interactive-home-status-cli/**`

## Governance

Governing accepted ADRs from `docs/decisions/INDEX.md`:

- **ADR-0001** — security-first architecture and fail-closed defaults.
- **ADR-0004** — agents and human-facing clients enter through the same governed enforcement boundary.
- **ADR-0005** — separated capability, authorization, and state boundaries.
- **ADR-0006** — separation of agent implementation, versioned profile, and run.
- **ADR-0007** — explicit `R0` deterministic routing with zero implicit escalation.
- **ADR-0008** — canonical provider-neutral household identity and non-disclosure.
- **ADR-0009** — transparent staleness, unavailability, audit-buffering, and fail-closed degraded refusals.
- **ADR-0012** — strict inward dependency layering (`apps/web` Layer 99 -> Layers 5 & 4 only; zero backend processes under `apps/`).
- **ADR-0022** — repository-owned Oxlint compliance and TypeScript 7.0.2 compiler authority.

Unresolved decisions dependency declaration:

- This change resolves **none** of the open items in
  `docs/architecture/unresolved-decisions.md` (`U1-U11` remain open).
- This change proposes **no ADR status change** and edits no accepted ADR.
