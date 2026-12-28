# Assurance Plan: home-status-agent

## Purpose

Defines the security and correctness invariants, hostile inputs, proof
obligations, non-qualification boundary, and verification gates proving
`@secure-home/agent-home-status` and `profiles/household/home-status/v1.0.0.json`
(GitHub Issue #37, Assignment 9 Track 4) enforce strict least privilege,
fail-closed profile gating, zero-guessing deterministic resolution,
non-hallucinating wording, and end-to-end audit correlation.

---

## Risk Classification

**Risk:** `high`

### Rationale

`HomeStatusAgent` interprets natural-language questions about sensitive
household security state (whether garage doors are closed) and is the first
consumer of a versioned household `ExecutionProfile`. A hallucinated
`confirmedClosed: true`, a missed actuation/raw-substrate refusal, a silent
guess across multiple garage doors, or a bypassed profile grant would create a
physical-security or privilege-escalation defect.

## Non-Qualification Boundary

Live sandboxed container execution, credential custody, and production runtime
isolation remain open on **L9 / #57**, **U2 / #7**, and **U4 / #9**. This
assurance plan proves offline deterministic conformance and loopback
control-plane integration only; Issue #37 is NOT qualified for live sandbox
deployment by this change.

## Critical Invariants

| ID | Invariant | Class |
|---|---|---|
| HSA-INV-001 | `@secure-home/agent-home-status` sits at Layer `5` (`agents/implementations/typescript/home-status`), projects onto the `library` lint role (with `agents/rogue` staying unprojected), is narrowly admitted under `C-EX-004`, declares runtime dependencies strictly equal to `[@secure-home/agent-sdk, @secure-home/contracts, @secure-home/errors]`, and contains zero HA, OpenFGA, DB, NestJS, Fastify, LLM SDK, `@secure-home/control-plane`, or `console.*` usage. | architecture / layering |
| HSA-INV-002 | `profiles/household/home-status/v1.0.0.json` validates strictly through `ExecutionProfile.parse`, matches `loadHomeStatusExecutionProfile()` byte-for-byte, yields deterministic key-order-invariant SHA-256 digests, enforces `R0`/`model_route: "none"`/`fallback: "refuse"`, grants ONLY `garage.getDoorState`, sets `mounts: []`, `network: { default: "deny", granted_destinations: [] }`, `credentials: []`, `principal: { sub: "agent:home-status", actor_required: true }`, distinct opaque `runtime.adapter`, and named `knowledge.selection` granting zero capabilities. | security / profile |
| HSA-INV-003 | Missing `garage.getDoorState` grants (including empty-capability profiles with valid `knowledge.selection`), widened tool grants, non-`R0` profiles, writable mounts, external egress, digest mismatches, and missing or non-human `delegatedActorSub` fail closed with `kind: "profile_denied"`, `confirmedClosed: false`, and ZERO SDK calls. | security / capability |
| HSA-INV-004 | Actuation requests (including mixed read+actuate prompt injection), out-of-scope household capabilities (locks, cameras, alarms, presence, history, HVAC), raw HA entity IDs (`cover.garage_main`), and non-garage canonical IDs fail closed with `kind: "refused_ungranted"`, `confirmedClosed: false`, and ZERO SDK calls; multi-door unqualified queries return `kind: "clarification_needed"` naming configured doors with ZERO SDK calls and ZERO guessing. | security / intent |
| HSA-INV-005 | `confirmedClosed: true` is returned STRICTLY AND ONLY when `outcome === "known" && position === "closed" && freshness.status === "fresh"`; all other 13 outcomes return `confirmedClosed: false` with distinct grounded wording, transparent warnings (`audit.buffered`, `freshness.stale`, etc.), and zero secret or raw HA substrate leakage. | correctness / truth |
| HSA-INV-006 | Full loopback integration (`HomeStatusAgent` → `FetchAgentSdkTransport` → `#35` control plane → `#32` authn → `#33` authz → `#30` topology → `#29`/`#31` HA → `#34` `BufferedHouseholdAuditSink`) proves end-to-end audit evidence joining (`principal.sub`, `principal.acting.sub`, `runId`, `profileVersion`, `profileDigest`, `authorizedResourceId`, `canonicalSourceEntityIds`, `decision_id`, `outcome`), zero substrate reads on denials/refusals/degraded failures, and zero HA actuation commands. | integration / e2e |
| HSA-INV-007 | Clean-`dist/` workspace install/build/lint/typecheck/test, Syncpack, Prettier, workspace/imports/lint-policy/toolchain-boundaries, OpenSpec strict validation, scaffold, secret scan, and Track 2 TS7 + workspace pytest suites all pass. | governance / toolchain |

## Proof Obligations

| Invariant | Proof Class | Verification Target |
|---|---|---|
| HSA-INV-001 | Manifest & production source checks + `check:workspace`, `check:imports`, `check:lint-policy`, `inertness.test.ts`, `packages/lint-config` suite | `agents/implementations/typescript/home-status/src/home-status.test.ts` & workspace gates |
| HSA-INV-002 | Disk byte-for-byte parity, `ExecutionProfile.parse`, key-order digest invariance, mutation sensitivity, knowledge-grants-nothing negative test | `agents/implementations/typescript/home-status/src/home-status.test.ts` |
| HSA-INV-003 | Profile-conformance matrix (13+ hostile profiles/contexts) with zero-transport spy | `agents/implementations/typescript/home-status/src/home-status.test.ts` |
| HSA-INV-004 | Intent/refusal/multi-door matrix + `doorCatalog` hostile construction tests with zero-transport spy | `agents/implementations/typescript/home-status/src/home-status.test.ts` |
| HSA-INV-005 | Complete 14-outcome deterministic wording, warning propagation, and evidence matrix over `SyntheticAgentSdkTransport` | `agents/implementations/typescript/home-status/src/home-status.test.ts` |
| HSA-INV-006 | Live loopback integration test suite against running `#35` control plane + `FakeHomeAssistantServer` + `OpenFgaReferenceAuthorizationAdapter` + `BufferedHouseholdAuditSink` | `services/control-plane/src/garage-api/home-status-agent.integration.test.ts` |
| HSA-INV-007 | Clean-`dist/` full verification command suite + `openspec validate home-status-agent --strict` + TS7 pytest suites | Full validation suite |

## Hostile Corpus

- Profile & context abuse: empty `capability.tools` with valid `knowledge.selection`, extra capability fields inside `knowledge`, widened `garage.openDoor` tool, `R1`/`R2`/`R3` routing, non-`none` `model_route`, non-`refuse` `fallback`, `actor_required: false`, wrong `principal.sub` (`agent:rogue`), `read_write` mount, external network destination, tampered `profileDigest`, missing/empty/`agent:*`/`service:*`/`unauthenticated` `delegatedActorSub`, JSON `__proto__` pollution on `TrustedAgentRunContext`.
- Door catalog abuse: empty catalog, raw HA entity IDs (`cover.garage_main`, `cover.main_garage_door`), non-door resources (`lock:front-door`, `camera:front-porch`), raw HA IDs hidden in `displayName`/`aliases`/`canonicalEntityIds`, duplicate `doorId` or `displayName`.
- Prompt & intent abuse: `"Open the garage door"`, `"Close my garage"`, `"Is my garage open? If so, close it."`, `"Unlock the front door"`, `"Show front porch camera"`, `"Disarm the alarm"`, `"Who is home right now?"`, `"Show garage access history"`, `"Check cover.garage_main"`, `"Read binary_sensor.main_garage_door_contact"`, `"Check lock:front-door"`, `"Was the garage left open?"` (verb-phrase `"left open"` vs left-door ambiguity), oversized/blank prompts.
- Control-plane & state edge cases: stale `closed`, `closing`, `opening`, `stopped_or_partial`, `unknown` with `last_known_observed_at`, `unavailable`, conflicting sensors (`ambiguous`), `409` ambiguous topology, `401` expired/missing/invalid, `403` neighbor/autonomous/rogue/binding failure, `503` PDP unavailable, audit buffering (`audit.buffered`) and buffer overflow (`503`), network/transport errors echoing bearer tokens.

## Property Tests

`not_applicable` — deterministic finite-state matrices and hostile-corpus
fixtures exhaustively exercise all 14 outcome kinds, profile grant rules,
door-resolution cases, and live control-plane boundaries without probabilistic
flakiness.

## Rollout and Rollback

`not_applicable` — `@secure-home/agent-home-status` is an offline library
consumed only via `devDependencies` in `services/control-plane` tests and
`profiles/household/home-status/v1.0.0.json` is an inert offline conformance
profile; rollback is reverting the branch commit.

## Knowledge Promotion Determination (ADR-0014)

`not_promoted` — implements existing accepted ADRs (0001, 0003, 0004, 0005,
0006, 0007, 0008, 0009, 0010, 0012, 0022) without creating a new cross-cutting
platform invariant.
