# Assurance Plan: interactive-home-status-cli

## Purpose

Defines the security, architectural layering, real-HTTP traversal, zero-leakage,
and verification obligations for GitHub Issue #38 (Assignment 9 Track 5 —
Interactive Local Text Experience for Home Status).

---

## Risk Classification

**Risk:** `medium`

### Rationale

Although the interactive CLI operates strictly offline against synthetic
household fixtures with zero live Home Assistant, OpenFGA, or production
credentials, a client shortcut bypassing HTTP/authorization, a leaked bearer
token or raw Home Assistant entity ID in terminal output, or an outward layer
import from `apps/web` into `services/control-plane` would undermine the
repository's security-first architectural guarantees.

## Critical Invariants

| ID | Invariant | Class |
|---|---|---|
| CLI-INV-001 | `@secure-home/web` (`apps/web/`, Layer 99) declares runtime dependencies strictly equal to `[@secure-home/agent-home-status, @secure-home/agent-sdk]`, preserves Task 3.1 `typecheck`/`build` scripts byte-identically, keeps `C-EX-004` untouched (zero `@secure-home/contracts`), and contains zero `@secure-home/control-plane`, Home Assistant, OpenFGA, DB, Next.js, `console.*`, or direct `process` usage in production source. | architecture / layering |
| CLI-INV-002 | `InteractiveHomeStatusSession` requires explicit `selectAgent("home-status")` before answering any question, refuses unknown agents cleanly with zero SDK/HTTP calls, and routes every question strictly through `HomeStatusAgent` -> `@secure-home/agent-sdk` (`FetchAgentSdkTransport`) -> real loopback HTTP `GET /v1/garage/doors/{doorId}/state`. | security / governance |
| CLI-INV-003 | `offline-scenario-server.ts` boots the real `#35` `startGovernedControlPlane(...)` on `127.0.0.1:0` and supports live switching across all 9 required scenarios (`closed`, `open`, `moving`, `contradictory`, `stale`, `ha-disconnected`, `authz-denied`, `authz-unavailable`, `multi-door`) plus sub-variants (`opening`, `closing`, `partial`, `missing-sensor`, `authz-undelegated`, `audit-buffered`) with side-effect-free imports and zero IPC answer shortcuts. | integration / completeness |
| CLI-INV-004 | `authz-denied` (`403`), `authz-undelegated` (`403`), and `authz-unavailable` (`503`) execute strictly zero Home Assistant substrate reads (`substrateReadCount === 0`) and produce complete causally chained audit traces; zero non-read-only HA commands ever reach `FakeHomeAssistantServer`. | security / fail-closed |
| CLI-INV-005 | Zero raw Home Assistant entity IDs (`cover.*`, `binary_sensor.*`, `lock.*`, `camera.*`), zero bearer/JWS credentials, and zero internal OpenFGA tuples appear in any CLI output, session status, turn history, or sanitized `/audit` summary. | security / redaction |
| CLI-INV-006 | Clean-`dist/` workspace build/lint/typecheck/test, `pnpm run demo:home-status -- --walkthrough`, Syncpack, Prettier, workspace/imports/lint-policy/toolchain-boundaries, `openspec validate interactive-home-status-cli --strict`, scaffold, secret scan, and Python TS7 + workspace pytest suites all pass. | governance / toolchain |

## Proof Obligations

| Invariant | Proof Class | Verification Target |
|---|---|---|
| CLI-INV-001 | Manifest & production-source boundary assertions + `check:workspace`, `check:imports`, `check:lint-policy`, `inertness.test.ts` | `apps/web/src/web.test.ts` & workspace gates |
| CLI-INV-002 | Explicit agent selection, unknown-agent rejection, repeated questions, and 9-scenario unit/REPL tests over `SyntheticAgentSdkTransport` | `apps/web/src/web.test.ts` |
| CLI-INV-003 | Live child-process `--walkthrough` and piped interactive session tests + programmatic `startOfflineScenarioServer` scenario-transition tests | `services/control-plane/src/garage-api/interactive-cli.e2e.test.ts` |
| CLI-INV-004 | Real loopback HTTP assertions for `reads === 0`, causal audit event sequences, and `zeroActuationCommands === true` | `services/control-plane/src/garage-api/interactive-cli.e2e.test.ts` |
| CLI-INV-005 | Sentinel scanning across session state, REPL transcripts, walkthrough output, and piped CLI output | `apps/web/src/web.test.ts` & `interactive-cli.e2e.test.ts` |
| CLI-INV-006 | Full clean-`dist/` verification matrix, `--walkthrough` execution, OpenSpec strict validation, secret scan, scaffold, and Python TS7/workspace suites | Full validation command suite |

## Hostile Corpus

- Asking questions before agent selection; selecting unknown/blank agents (`/agent rogue`, `/agent ""`).
- Unknown slash commands (`/unknown`), unknown scenarios (`/scenario nonexistent`), blank inputs, EOF termination.
- Read-only refusal prompts (`Open the garage door`, `Close my garage`, `Unlock the front door`, `Show front porch camera`, `Check cover.main_garage_door`, `Read binary_sensor.main_garage_door_contact`).
- Authorization & fault scenarios: unauthorized delegated caller (`user:neighbor` -> HTTP `403`), undelegated autonomous agent (HTTP `403`), OpenFGA fault mode `'unavailable'` (HTTP `503`), Home Assistant disconnect and subsequent reconnect recovery, stale 15-minute-old reading, contradictory sensors, missing companion sensor, primary audit sink outage (`audit.buffered`), and multi-door unqualified prompts.

## Property Tests

`not_applicable` — deterministic finite-state scenario matrices, synthetic
transport tests, and real child-process loopback E2E transcripts exhaustively
verify all 9 required scenarios, slash commands, and failure modes.

## Rollout and Rollback

`not_applicable` — offline local developer/demo CLI only with zero deployment
assets or runtime credentials; rollback is reverting the branch commit.

## Knowledge Promotion Determination (ADR-0014)

`not_promoted` — composes existing accepted ADRs (0001, 0004, 0005, 0006, 0007,
0008, 0009, 0012, 0022) without creating a new platform invariant.
