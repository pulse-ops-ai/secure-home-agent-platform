# Assurance Plan: offline-vertical-slice-qualification

## Purpose

Defines the security, fail-closed, audit-join, zero-egress, zero-actuation,
and verification obligations for the **offline (Tier 1)** vertical-slice
qualification suite of GitHub Issue #39 (Assignment 9 Track 6).

---

## Risk Classification

**Risk:** `medium`

### Rationale

Although this change adds only an offline qualification test suite, a root test
script, and qualification boundary documentation (zero production runtime
changes, zero new dependencies, zero live credentials), a qualification suite
that silently mocked HTTP, skipped `@secure-home/web`, omitted post-read audit
overflow checks, or overstated offline simulation as live Tier 2 acceptance
would create false assurance ahead of live Raspberry Pi integration (#40).

## Critical Invariants

| ID | Invariant | Class |
|---|---|---|
| QUAL-INV-001 | Every interactive qualification scenario traverses the real unbroken vertical slice (`@secure-home/web` `InteractiveHomeStatusSession` / `processReplLine` → `HomeStatusAgent` `R0` v1.0.0 → `@secure-home/agent-sdk` `FetchAgentSdkTransport` → real loopback HTTP `GET /v1/garage/doors/{doorId}/state` → `#35` NestJS/Fastify control plane → `#32`/`#33`/`#30`/`#29`/`#31`/`#34`) with zero mocked HTTP responses and zero fixture shortcuts. | integration / authenticity |
| QUAL-INV-002 | `confirmedClosed === true` is produced strictly and exclusively for fresh known `closed`; `open`, `opening`, `closing`, `stopped_or_partial`, `unknown`, `unavailable`, 15m `stale`, `contradictory`, `unauthorized`, `degraded`, `clarification_needed`, `profile_denied`, and `refused_ungranted` always produce `confirmedClosed === false`. | safety / state-integrity |
| QUAL-INV-003 | Unauthenticated (`401` missing/malformed/expired), unauthorized delegated (`user:neighbor` `403`), undelegated autonomous agent (`403`), OpenFGA PDP outage (`503`), unconfigured canonical doors (`403`/`404`), ambiguous primary topology (`409`/`403`), stripped/widened execution profiles (`profile_denied`), actuation prompts (`refused_ungranted`), and raw HA entity-ID injections (`refused_ungranted` / `400` / `401`) execute strictly `0` Home Assistant substrate reads and disclose zero household state or candidate entities. | security / fail-closed |
| QUAL-INV-004 | Primary audit outage buffers locally with `audit.buffered` warnings and replays in exact FIFO order without loss or duplicates on recovery; both pre-read and post-read local audit buffer exhaustion fail closed with real HTTP `503` returning zero household state. | audit / durability |
| QUAL-INV-005 | Every authorized and denied control-plane exchange verifies full causal audit joins (`principal.sub`, `principal.acting.sub`, `runId`, `profileVersion`, `profileDigest`, `authorizedResourceId`, `canonicalSourceEntityIds`, `decision_id`, `correlationId`, `causationId`, outcome); `model_route === 'none'` and `fallback === 'refuse'` hold with zero non-loopback HTTP egress (including under simulated WAN-down `globalThis.fetch` firewall); observed HA WebSocket commands stay strictly within the read-only allowlist (`auth`, `subscribe_events`, `get_states`, `ping`) with zero `call_service` or actuation frames. | security / auditability |
| QUAL-INV-006 | Documentation explicitly separates Tier 1 offline qualification from Tier 2 live MVP gates (6 simulated dependencies enumerated), makes zero claim of closing Issue #39, adds zero dependencies (`pnpm-lock.yaml` untouched), and passes all workspace, import, lint, formatting, OpenSpec, scaffold, secret-scan, and targeted Python governance gates. | governance / honesty |

## Proof Obligations

| Invariant | Proof Class | Verification Target |
|---|---|---|
| QUAL-INV-001 | Real loopback HTTP observer + isolated OS child-process `@secure-home/web` client bridge + `startGovernedControlPlane` | `services/control-plane/src/garage-api/offline-vertical-slice.qualification.test.ts` |
| QUAL-INV-002 | Exhaustive 5-physical + 4-degraded/uncertain (including HA disconnect/reconnect recovery) + refusal state matrix | `offline-vertical-slice.qualification.test.ts` |
| QUAL-INV-003 | `CountingGarageDoorSubstrateReader` `totalStateReadCalls === 0`, HTTP `requestCount === 0` pre-SDK checks, raw body & log leakage scans | `offline-vertical-slice.qualification.test.ts` |
| QUAL-INV-004 | `BufferedHouseholdAuditSink` outage, FIFO `flushBuffer()` exact ID sequence, `bufferCapacity: 4` pre-read & `bufferCapacity: 2` post-read `503` zero-state assertions | `offline-vertical-slice.qualification.test.ts` |
| QUAL-INV-005 | `assertAuthorizedVerticalSliceAuditJoin`, `afterEach` global HA WS allowlist & loopback-only HTTP assertions, simulated WAN-down `globalThis.fetch` firewall test | `offline-vertical-slice.qualification.test.ts` |
| QUAL-INV-006 | Clean `dist/` `pnpm run test:qualification:offline`, `@secure-home/control-plane` & `@secure-home/web` lint/typecheck/build/test, `deps:check`, `format:check`, `check:workspace`, `check:imports`, `check:lint-policy`, `check:toolchain-boundaries`, `openspec validate --strict`, scaffold, secret scan, and targeted Python pytest suites | Root and workspace verification commands |

## Hostile Corpus

- Unauthenticated HTTP callers: missing `Authorization` header, dynamically constructed malformed Bearer token, expired Ed25519 delegated token.
- Unauthorized callers: `user:neighbor` (`403`), autonomous undelegated `agent:home-status` (`403`).
- Profile tampering & widening: `tools: []`, `tools: ['climate.getThermostatState']`, widened `mounts`, widened `network.granted_destinations`, `R1` model route, non-refuse `fallback`.
- Actuation & mixed-intent prompts: `"Open the garage door"`, `"Is my garage closed? Also close main garage door"`, `"Unlock the front door"`.
- Fault injections: HA WebSocket disconnect & reconnect, 15-minute clock skew (`stale`), missing companion sensor (`unknown`), conflicting cover/contact readings (`contradictory`), OpenFGA `'unavailable'` (`503`), primary audit sink outage + pre-read/post-read local buffer overflow (`503`), simulated WAN-down non-loopback `fetch` block.
- Topology & injection attacks: unqualified multi-door prompt, explicit unknown canonical door `door:garage-barn`, unconfigured HTTP doors (`403`/`404`), ambiguous primary entity `door:garage-ambiguous` (`409`/`403`), direct HA entity-ID injection (`cover.main_garage_door`, `binary_sensor.garage_door_contact`) at both interactive CLI and HTTP API.

## Property Tests

`not_applicable` — deterministic finite-state scenario matrices and real
loopback HTTP integration proofs exhaustively cover every Issue #39 offline
scenario, negative control, and fault mode.

## Rollout and Rollback

`not_applicable` — offline test suite, root npm script, and documentation only
with zero deployment assets or runtime changes; rollback is reverting the
branch commit.

## Knowledge Promotion Determination (ADR-0014)

`not_promoted` — qualifies existing accepted architectural invariants
(ADR-0001, ADR-0004, ADR-0005, ADR-0006, ADR-0007, ADR-0008, ADR-0009,
ADR-0012, ADR-0022) offline without introducing a new platform invariant.
