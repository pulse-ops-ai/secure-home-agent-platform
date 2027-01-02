# ADR-0027: Select short-lived, run-scoped workload identity for agent runs

- **Status:** Proposed
- **Date:** 2026-12-28
- **Deciders:** @mikegtech (repository owner) — acceptance is a separate human act
- **Decides:** [U2](../architecture/unresolved-decisions.md#u2) — workload-identity mechanism for runner credentials (GitHub issue #7). **U2 is not resolved while this ADR is `Proposed`.**
- **Gates:** issuing live run-scoped agent credentials to a runner sandbox and activating live workload-identity verification for agent callers across [`services/control-plane/`](../../services/control-plane/README.md) and [`services/runner-control/`](../../services/runner-control/README.md). Does **not** block offline caller-authentication verification (Issue #32, already landed), offline household authorization (Issue #33, already landed), offline typed audit contracts (Issue #34, already landed), offline governed read-only endpoints (`src/garage-api/` Issues #35/#38/#39 and `src/energy-api/`, already landed), or offline deterministic `home-status` agent execution (`agents/implementations/typescript/home-status`, Issue #37, and `profiles/household/home-status/v1.1.0.json`, already landed).
- **Depends on:** [ADR-0001](ADR-0001-adopt-security-first-architecture.md) (security-first layered control model and trust zones Z0–Z4), [ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md) (hybrid-home profile and local-first Pi operation), [ADR-0003](ADR-0003-use-framework-neutral-runner-profiles.md) (framework-neutral profiles and adapters), [ADR-0004](ADR-0004-treat-agents-as-clients.md) (agents as clients, distinct `principal_type=agent`, explicit `sub`/`actor` and autonomous separation), [ADR-0005](ADR-0005-separate-capability-authorization-and-safety.md) (three-control separation), [ADR-0006](ADR-0006-separate-agent-implementation-profile-run-and-automation.md) (implementation, profile, run, and automation separation), [ADR-0007](ADR-0007-route-local-remote-and-cloud-execution-explicitly.md) (R0–R3 routing classes), [ADR-0008](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md) (OpenFGA relationship authorization and bound approvals), [ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md) (fail-closed degraded posture and five outage modes), [ADR-0011](ADR-0011-keep-coding-agent-images-provider-specific.md) (provider-neutral base image and provider-specific derived images), [ADR-0012](ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md) (TypeScript/NestJS stack and single-process `services/control-plane` module boundary), [ADR-0013](ADR-0013-define-the-runner-adapter-spi.md) (adapter SPI and L6 empirical evidence), [ADR-0018](ADR-0018-separate-attempt-durable-fact-and-finalization-identity.md) (run/attempt/finalization identity and fencing), [ADR-0020](ADR-0020-place-runner-control-by-workload-class.md) (workload-class placement of `runner-control` for [U4](../architecture/unresolved-decisions.md#u4)), [ADR-0021](ADR-0021-establish-machine-readable-governance-state.md), [ADR-0023](ADR-0023-separate-governance-decision-dates-from-git-commit-timestamps.md), [ADR-0024](ADR-0024-permit-one-atomic-pre-registry-governance-acceptance-bridge.md), [ADR-0028](ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md) (Stage A/B boundary)
- **Coordinates cleanly with (does NOT decide or close):** [U3](../architecture/unresolved-decisions.md#u3) (L6 internal identity-envelope issuer, issue #8), [U1](../architecture/unresolved-decisions.md#u1) (`BOUNDED` still behaves as `FAIL CLOSED`), [U5](../architecture/unresolved-decisions.md#u5), [U8](../architecture/unresolved-decisions.md#u8) (addressed by [ADR-0026](ADR-0026-choose-household-openfga-topology.md)), [U9](../architecture/unresolved-decisions.md#u9), [U10](../architecture/unresolved-decisions.md#u10) (addressed by [ADR-0025](ADR-0025-select-home-assistant-credential-strategy.md)), [U11](../architecture/unresolved-decisions.md#u11), and Proposed [ADR-0030](ADR-0030-household-voice-entry-and-shared-device-authority.md) (shared household voice satellite entry and scoped per-satellite `service` principal authority — explicitly outside `ADR-0027`'s run-scoped `agent` workload-identity scope). Consult [`governance/STATE.md`](../../governance/STATE.md) or `node scripts/query-governance-state.mjs --json` for live decision lifecycle and question-resolution state.
- **Supersedes:** none
- **Governance boundary:** Proposed only. Grants no implementation authority, mints no live credentials, modifies no accepted ADR or frozen schema, introduces zero runtime dependencies on Appetura or `platform-edge`, and does **not** reuse the permanently expired [ADR-0024](ADR-0024-permit-one-atomic-pre-registry-governance-acceptance-bridge.md) pre-registry acceptance bridge. Acceptance is a separate governed human transition recorded through the live [ADR-0021](ADR-0021-establish-machine-readable-governance-state.md) / [ADR-0023](ADR-0023-separate-governance-decision-dates-from-git-commit-timestamps.md) governance registry (`governance/state.json`).

---

## Context

### The question ([U2](../architecture/unresolved-decisions.md#u2), Issue #7)

[ADR-0004](ADR-0004-treat-agents-as-clients.md) establishes the foundational invariant for every agent execution: **agents are clients, not insiders.** Every agent run must authenticate as a distinct `principal_type: 'agent'` using a short-lived workload-identity credential — never a shared static API key, never a human's credential, never a Home Assistant token, and never implicit co-location trust on a Docker Compose network or Tailscale tailnet ([`docs/architecture/trust-boundaries.md`](../architecture/trust-boundaries.md)).

[U2](../architecture/unresolved-decisions.md#u2) and GitHub Issue #7 ask the concrete mechanism question that [ADR-0004](ADR-0004-treat-agents-as-clients.md), [ADR-0013](ADR-0013-define-the-runner-adapter-spi.md), and [ADR-0020](ADR-0020-place-runner-control-by-workload-class.md) deliberately left open:

> How does a runner obtain short-lived, attributable, run-scoped credentials for an untrusted sandbox without distributing long-lived secrets into images, profiles, prompts, or workspace files — and without letting the sandbox mint its own credentials, escalate across runs or capability classes, or lose local household autonomy during WAN/VPS outages?

### Current repository baseline vs. future U2 requirements (`main` @ `9ea114ca`)

Substantial offline identity, authorization, audit, governed-API, `home-status` agent, and runner-contract foundations are already implemented and merged on `main`. This ADR explicitly separates what is **already landed** from the **concrete code-level gaps** that a post-acceptance U2 implementation must close:

| Layer / module | Already implemented and merged on `main` | Remaining U2 gap (gated on ADR-0027 acceptance + scoped task contract) |
|---|---|---|
| **B3 caller verification** ([`services/control-plane/src/identity/token-verifier.ts`](../../services/control-plane/src/identity/token-verifier.ts), Issue #32) | `LocalAsymmetricTokenVerifier` verifies RFC 7515/7519 compact JWS offline using built-in `node:crypto` (`EdDSA` Ed25519, `ES256` P-256 IEEE P1363, `RS256` >= 2048-bit). Rejects `alg: "none"`, `HS*`, embedded key headers (`jwk`, `jku`, `x5u`, `x5c`, `x5t`, `x5t#S256`), `crit`, `b64`, `zip`, duplicate JSON keys, prototype keys, and `alg`/`kid` mismatches; enforces `DEFAULT_CLOCK_SKEW_SECONDS = 5` (hard cap `60`). | Currently accepts a single `issuer` string in `TokenVerifierConfig` and has no run-revocation store check. Post-acceptance U2 requires **multi-issuer trust-bundle routing** (separate trust anchor and disjoint `kid` namespace for the Pi-local household workload issuer vs. external Keycloak vs. any coding-workload issuer) and a Pi-local `(run_id, jti)` **revocation check** (introducing a new `TOKEN_REVOKED` reason code in `TokenVerificationFailureReason`). |
| **Principal normalization** ([`services/control-plane/src/identity/principal-normalizer.ts`](../../services/control-plane/src/identity/principal-normalizer.ts), Issue #32) | `PrincipalNormalizer` derives `principal_type` (`user` \| `service` \| `agent`) strictly from configured `trustedClients` (`azp` / `client_id`), cross-checks signed `principal_type`, enforces `requiredSubjectPrefix`, validates RFC 8693 `act` (`{ sub, iss?, principal_type? }`), forbids flat `actor`/`delegated_actor`, forbids nested `act.act`, forbids self-impersonation (`act.sub === sub`), requires explicit `actor_attribution: "autonomous"` when `act` is absent, and validates output via `@secure-home/contracts`'s `HouseholdPrincipal.safeParse(...)`. | Currently treats `agent_profile_id` and `run_id` as **optional** metadata, does not validate `agent_id`, `profile_version`, `profile_digest`, `workload_class`, `capability_scope`, or `automation_id`, and currently requires `act.iss === claims.iss` (lines 376–384) — which must be updated so a Pi-local workload issuer (`claims.iss`) can carry a human actor verified against a configured trusted human-IdP issuer (`act.iss`) rather than forcing issuer equality. |
| **Spoofing guard & B3 boundary** ([`spoofing-guard.ts`](../../services/control-plane/src/identity/spoofing-guard.ts), [`verified-identity.boundary.ts`](../../services/control-plane/src/identity/verified-identity.boundary.ts), [`identity.port.ts`](../../services/control-plane/src/identity/identity.port.ts)) | Rejects client-supplied `x-platform-edge-*`, `x-secure-home-*`, `x-principal-*`, `x-actor-*`, `x-agent-id`, `x-agent-profile-id`, `x-run-id`, `x-forwarded-user`, etc. fail-closed (`SPOOFED_IDENTITY_HEADER`), even alongside a valid Bearer credential. Default startup retains `UnconfiguredIdentityBoundary` (`unresolvedDecisions: ['U2', 'U3']`). `test-issuer.ts` is strictly an ephemeral dev/test helper. | Wire live `WorkloadTokenIssuerPort` and `WorkloadTokenRevocationPort` behind B3 (never wiring `test-issuer.ts` into production), enforce `capability_scope` monotonic ceiling prior to B5 OpenFGA evaluation, and populate verified `AgentRunProvenance` directly from JWS claims (never from headers). |
| **Household OpenFGA model & authorization port** ([`services/control-plane/src/authorization/household-model.fga`](../../services/control-plane/src/authorization/household-model.fga), [`reference-adapter.ts`](../../services/control-plane/src/authorization/reference-adapter.ts), [`fixtures.ts`](../../services/control-plane/src/authorization/fixtures.ts), Issue #33 / PR #169) | Canonical OpenFGA `schema 1.1` model (`1.0.0`) with distinct `user`, `service`, `agent`, `capability_class`, `home`, `area`, `device`, `entity`. Evaluates `fgaAgentRef(principal.sub)` for 3-step delegated authorization (`agent#can_act_for`, `capability_class#can_invoke_*`, actor permission) and unconditional autonomous denial on `household-sensitive`, `high-risk`, and actuation. Rejects non-human `act.sub` (`agent:*`, `service:*`). | Preserve zero per-run OpenFGA tuple churn by aligning `sub = agent:<agent_id>` (matching `ExecutionProfile.principal.sub` and `fixtures.ts`'s `agent:home-status`) while cryptographically binding `run_id`, `jti`, `profile_version`, `profile_digest`, and `capability_scope` inside the signed run credential (§1.2). |
| **Typed audit & state provenance** ([`packages/events/src/household-audit-events.ts`](../../packages/events/src/household-audit-events.ts), [`services/control-plane/src/audit/audit-events.ts`](../../services/control-plane/src/audit/audit-events.ts), [`garage-door-state.service.ts`](../../services/control-plane/src/household-state/garage-door-state.service.ts), Issue #34 / PR #163) | `HouseholdAuditEvent` carries mandatory `principal` (`sub`, `principal_type`, `acting`), `correlation_id`, `request_id`, `causation_id`, `decision_id`, `policy_model_version`, and optional `agent_provenance: AgentRunProvenance` (`run_id`, `profile: { name, version, digest }`). `BufferedHouseholdAuditSink` handles VPS outages fail-closed (`AuditBufferOverflowError`). `GarageDoorInternalProvenance.sourceEntities` records canonical platform entity IDs (never raw HA entity IDs). | Populate `agent_provenance` automatically from verified U2 JWS claims on every agent-initiated `HouseholdAuditEvent`; project canonical provider-neutral `source_entities` onto `household.state.read` audit records in the governed endpoint slice (Issues #35 / #39) and add issuer/revocation audit events (§6). |
| **Governed endpoints & household agent (`home-status`)** ([`services/control-plane/src/garage-api/`](../../services/control-plane/src/garage-api/README.md), [`services/control-plane/src/energy-api/`](../../services/control-plane/src/energy-api/README.md), [`agents/implementations/typescript/home-status/`](../../agents/implementations/typescript/home-status/README.md), [`profiles/household/home-status/v1.1.0.json`](../../profiles/household/home-status/v1.1.0.json)) | Governed read-only `GET /v1/garage/doors/{doorId}/state` (Issues #35/#38/#39, Tier 1 offline vertical-slice qualification) and `GET /v1/energy/solar/{meterId}/state` enforce the full 5-step fail-closed pipeline (B3 authn → Zod validation → topology + B5 OpenFGA → read-only normalization → typed audit). `@secure-home/agent-home-status` (Issue #37, `R0`, `@secure-home/agent-sdk`) and reviewed profile `household-home-status@1.1.0` (`principal.sub: "agent:home-status"`, `actor_required: true`, `tools: ["garage.getDoorState", "energy.getSolarGeneration"]`, `wall_clock_seconds: 15`, `network.default: "deny"`, `credentials: []`) run offline against ephemeral `SyntheticTokenIssuer`. | Replace ephemeral `SyntheticTokenIssuer` with the Pi-local Ed25519 workload issuer (`WorkloadTokenIssuerPort`), bind `household-home-status@1.1.0` to `capability_scope: ["household.garage.read", "household.energy.solar.read"]`, and deliver run credentials via the Tier 1 per-run Unix-socket proxy (or Tier 2 `tmpfs`/FD fallback) once L9 sandbox launching and Stage B deployment are authorized. |
| **Runner contracts & orchestration** ([`packages/contracts/src/execution-profile/execution-profile.ts`](../../packages/contracts/src/execution-profile/execution-profile.ts), [`launch-assertion.ts`](../../packages/contracts/src/launch-assertion/launch-assertion.ts), [`credential-ref.ts`](../../packages/contracts/src/primitives/credential-ref.ts), [`services/runner-control/src/execution/ports.ts`](../../services/runner-control/src/execution/ports.ts)) | `ExecutionProfile` declares `principal: { sub, actor_required }`, `runtime: { image_digest, adapter }`, `limits.wall_clock_seconds`, `capability`, and `execution.routing_class`. `LaunchAssertion` forbids credential values (`contains_secret_values: false`). `CredentialRef` names env vars only. `ExecutionSessionPort` provides fenced `prepare`, `start`, `interrupt`, `close`. No launcher executes yet (gated on L9). | Deliver run credentials across B4 via a host-side per-run Unix-socket authenticating proxy (preferred; zero JWS bytes inside sandbox) or ephemeral `0400` `tmpfs`/FD boundary (fallback), never raw JWS bytes in `process.env` or `argv`; invoke `revokeRun({ run_id, jti })` on every terminal state, cancellation, timeout, and ADR-0018 fence loss (§5). |

### Empirical and architectural constraints

Five verified repository facts tightly constrain the solution space:

1. **Upstream `platform-edge` @ `b70894a8` provides no agent workload identity.** As recorded in [ADR-0001](ADR-0001-adopt-security-first-architecture.md), [ADR-0004](ADR-0004-treat-agents-as-clients.md), and [ADR-0008](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md), `platform-edge` classifies principals via a `preferred_username` heuristic (`service-account-*` ⇒ `service`, otherwise `user`), writes every OpenFGA subject as `user:<realm>__<sub>`, explicitly defers agent detection, and runs L4 audit-only.
2. **Upstream runner baseline had no platform workload identity.** The archived `runner-baseline-adoption` design table (`openspec/changes/archive/2026-08-09-runner-baseline-adoption/design.md`, line 394) classified platform workload identity (agent principal) as having nothing to adopt because the upstream baseline had no platform principal and deferred the mechanism to the U2 ADR (#7).
3. **Host credential stores and environment variables leak ([`SPIKE-05`](../spikes/l6-copilot-cli/SPIKE-05-credential-isolation.md), cataloged as `E1`–`E3` in [ADR-0020](ADR-0020-place-runner-control-by-workload-class.md)).** Empirical testing proved: (`E1`) host OS credential stores remain reusable after process termination; (`E2`) provider state writes outside redirected home directories (e.g., `~/.cache/copilot`); and (`E3`) same-user processes can read another process's environment via `/proc/<pid>/environ` during process lifetime.
4. **Local Pi household runs must survive WAN, shared-edge, and VPS outages ([ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md), [ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md)).** Any workload-identity design that requires calling an external Keycloak instance, `platform-edge`, or Appetura over the WAN to mint or verify a Pi-local agent run's credential violates local-first household autonomy.
5. **Container teardown is containment, not revocation ([ADR-0020 §8](ADR-0020-place-runner-control-by-workload-class.md)).** Destroying a container proves the terminated sandbox can no longer read a credential from the host; only issuer/verifier-side short TTL and explicit run-termination revocation prove an exfiltrated copy is rejected everywhere at B3.

---

## Decision

**Proposed working direction:** Adopt **Candidate W3** — a **dedicated, local-first Pi Household Workload Token Issuer** minting short-lived, single-run, asymmetric **Ed25519 (`EdDSA`)** compact JWS credentials (`typ: "at+jwt"`) strictly outside the untrusted sandbox (B4) and outside `runner-control`, paired with:

- **canonical `principal_type: "agent"` + `sub`/`agent_id` + mandatory signed run/profile/capability bindings + immutable RFC 8693 `act.sub` delegation** (§1);
- **short run-bounded TTLs, single-run `jti`, 3-phase `kid` overlap rotation, and immediate Pi-local `(run_id, jti)` revocation** with zero WAN lag (§2);
- **zero runtime dependency on Appetura or `platform-edge`** while aligning conceptually with shared workspace standards (§3);
- **strict trust-domain separation between local `home-agent-pi` household runs and off-Pi remote/cloud coding runs**, coordinated cleanly with open [U3](../architecture/unresolved-decisions.md#u3) (without deciding U3) and aligned with [ADR-0020](ADR-0020-place-runner-control-by-workload-class.md)'s workload-class placement ([U4](../architecture/unresolved-decisions.md#u4)) (§4);
- **host-side per-run authenticated Unix-domain-socket proxy delivery** (preferred: zero raw JWS bytes inside sandbox memory) with an **ephemeral `0400` `tmpfs` / read-only FD fallback**, and zero raw platform tokens in `process.env`, `argv`, images, profiles, prompts, or workspaces (§5);
- **end-to-end cryptographic audit correlation** joining `sub`, `acting`, `run_id`, `profile_version`/`profile_digest`, `decision_id`, and canonical `source_entities` (§6); and
- **strict fail-closed behavior under [ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md)** whenever any identity or revocation dependency is unavailable (§7).

While this ADR remains `Proposed`, this is the recommended **working direction** only: it resolves nothing in [`unresolved-decisions.md`](../architecture/unresolved-decisions.md), changes no accepted ADR or frozen schema, and authorizes no implementation.

---

### 1. Principal type, `sub`/`actor` representation, and adapter non-identity

#### 1.1 Three strictly distinct identities (never conflated)

Every agent execution involves three orthogonal identities that MUST NEVER substitute for one another ([ADR-0003](ADR-0003-use-framework-neutral-runner-profiles.md), [ADR-0006](ADR-0006-separate-agent-implementation-profile-run-and-automation.md), [ADR-0011](ADR-0011-keep-coding-agent-images-provider-specific.md), [ADR-0013](ADR-0013-define-the-runner-adapter-spi.md)):

| Identity | Canonical representation | Where it lives | Grants platform authority? |
|---|---|---|---|
| **1. Household / platform agent principal** | `principal_type: "agent"`, `sub: "agent:<agent_id>"` (e.g., `agent:home-status`), bound inside the signed run JWS to `(run_id, jti, agent_id, agent_profile_id, profile_version, profile_digest, capability_scope)` | [`ExecutionProfile.principal.sub`](../../packages/contracts/src/execution-profile/execution-profile.ts), OpenFGA `type agent` ([`household-model.fga`](../../services/control-plane/src/authorization/household-model.fga)), B3 `HouseholdPrincipal` ([`principal.ts`](../../packages/contracts/src/household/principal.ts)) | **Identity only (L3).** Authority comes strictly from reviewed profile capability grants + live OpenFGA (B5) + deterministic safety policy. |
| **2. Runtime / provider adapter identity** | Opaque `AdapterId` string (e.g., `"claude-code"`, `"copilot-cli"`, `"codex"`, `"custom-loop"`, `"pydantic-ai"`, `"langgraph"`) | [`ExecutionProfile.runtime.adapter`](../../packages/contracts/src/execution-profile/execution-profile.ts), [`EvidenceIdentities.adapter`](../../packages/events/src/evidence.ts), [`agents/adapters/`](../../agents/adapters/README.md) | **NEVER.** An adapter translates and reports; it is NEVER a `sub`, `agent_id`, `act.sub`, OpenFGA subject, or structural contract enum ([`adapter-neutrality.test.ts`](../../packages/contracts/src/conformance/adapter-neutrality.test.ts)). |
| **3. Third-party model / provider credential** | Outbound inference credential (e.g., provider API key or coding CLI credential referenced by `CredentialRef` env name on coding hosts) | Coding-host sandbox containment boundary only ([ADR-0020 §8](ADR-0020-place-runner-control-by-workload-class.md), [`SPIKE-05`](../spikes/l6-copilot-cli/SPIKE-05-credential-isolation.md)) | **NEVER.** Rejected cryptographically if presented at B3; never provisioned to R0/R1 household runs; never accepted as platform identity. |

**Proof that provider adapter identity (`claude-code`, `copilot-cli`) is NEVER the household agent identity:**
1. **Structural contract neutrality:** [`packages/contracts/src/conformance/adapter-neutrality.test.ts`](../../packages/contracts/src/conformance/adapter-neutrality.test.ts) mechanically bans `claude`, `copilot`, `codex`, `anthropic`, `openai`, `langgraph`, and `pydantic` from any structural position in published schemas (`properties`, `$defs`, `enum`, `const`).
2. **Issuer & normalizer enforcement:** Both the workload issuer at mint time and `PrincipalNormalizer` at B3 verification MUST reject any `sub` or `agent_id` whose identifier equals or embeds a registered adapter/provider identifier (`claude-code`, `copilot-cli`, `codex`, `claude`, `copilot`, `anthropic`, `openai`, `langgraph`, `pydantic-ai`, `custom-loop`). Switching a profile's runtime adapter from `custom-loop` to `pydantic-ai` changes `ExecutionProfile.runtime.adapter` and `EvidenceIdentities.adapter` — never `principal.sub` or OpenFGA tuples.
3. **Trust-domain isolation:** Coding adapters execute in `workload_class: "coding"` with zero `secure-home-control-plane` audience and zero access to the Pi household workload signing key (§4).

#### 1.2 Reconciling stable `sub` (`agent:<agent_id>`) with run-scoped cryptographic identity

A key architectural tension surfaced directly by inspecting landed `main` code must be resolved explicitly:

- [`ExecutionProfile.principal.sub`](../../packages/contracts/src/execution-profile/execution-profile.ts) declares `principal.sub` statically on the reviewed profile *before* any run exists.
- [`services/control-plane/src/authorization/fixtures.ts`](../../services/control-plane/src/authorization/fixtures.ts) and [`reference-adapter.ts`](../../services/control-plane/src/authorization/reference-adapter.ts) evaluate OpenFGA tuples directly on `fgaAgentRef(principal.sub)` (e.g., `agent:home-status` holding `delegated_to`, `capability_class#can_invoke_read`, and `autonomous_reader`).
- [`packages/events/src/household-audit-events.ts`](../../packages/events/src/household-audit-events.ts) already separates `principal: HouseholdPrincipal` (`sub`, `principal_type`, `acting`) from `agent_provenance: AgentRunProvenance` (`run_id`, `profile: { name, version, digest }`).

If `run_id` were embedded inside `sub` itself (e.g., `sub: "agent:home-status:run:run-01j..."`), then either: (a) every run launch would have to write and delete ephemeral OpenFGA relationship tuples into the household OpenFGA store (e.g., proposed Pi SQLite under [ADR-0026](ADR-0026-choose-household-openfga-topology.md)), turning OpenFGA into a high-churn per-run write path and risking stale-tuple garbage on crash, or (b) `AuthorizationDecisionRequest` and `OpenFgaReferenceAuthorizationAdapter` would have to parse `sub` strings or split a separate OpenFGA subject field out of `HouseholdPrincipal`.

**Selected resolution:** Keep `sub` equal to the canonical logical agent principal (`sub = "agent:<agent_id>"`, matching `ExecutionProfile.principal.sub` and OpenFGA `type agent` directly), and make the **workload credential itself strictly run-scoped** by binding mandatory signed claims `(run_id, jti, agent_id, agent_profile_id, profile_version, profile_digest, workload_class, capability_scope)` under the issuer's Ed25519 signature:

- **Zero per-run OpenFGA tuple churn:** OpenFGA evaluates stable `agent:<agent_id>` relationships cleanly with zero per-run tuple writes.
- **Strict per-run cryptographic identity & revocation:** Every issued JWS is uniquely identified by `(run_id, jti)` and revoked individually at run termination without affecting concurrent runs of the same `agent_id`.
- **Exact profile & capability pinning:** `agent_profile_id` + `profile_version` + `profile_digest` + `capability_scope` bind the credential to the exact reviewed execution profile revision, preventing a compromised run of one profile from attempting another capability class even if the same `agent_id` has broader tuples in OpenFGA.
- *(Note on illustrative examples: the documentary example `'agent:garage-reader-run-1'` in [`packages/contracts/src/household/principal.ts`](../../packages/contracts/src/household/principal.ts) is example metadata only; `PrincipalSub` validates any non-empty `1..256` string and imposes no schema change.)*

#### 1.3 Canonical run-scoped workload JWS claim contract

Every household agent workload credential minted under U2 is an RFC 7515/7519/9068 compact JWS carrying the exact header and claim contract below:

| Section / Claim | Required? | Canonical Value / Format | Security Enforcement & Semantics |
|---|---|---|---|
| Header `alg` | **Mandatory** | `"EdDSA"` (primary, Ed25519) or `"ES256"` (secondary, P-256 IEEE P1363) | Verified by `LocalAsymmetricTokenVerifier`; `alg: "none"`, `HS*`, embedded key params (`jwk`, `jku`, `x5u`, `x5c`, `x5t`, `x5t#S256`), `crit`, `b64`, `zip` strictly forbidden. |
| Header `typ` | **Mandatory** | `"at+jwt"` | Distinct from any future U3 L6 internal identity envelope `typ`. |
| Header `kid` | **Mandatory** | Pinned key ID (e.g., `"pi-wl-202612-01"`) | Exact match against issuer-scoped trusted public key bundle with `alg`/`kid` binding. |
| `iss` | **Mandatory** | Dedicated workload issuer URI (e.g., `"https://workload-issuer.pi.secure-home.internal"`) | Strictly distinct from external human Keycloak realm issuer and any coding-host issuer. Multi-issuer routing in `LocalAsymmetricTokenVerifier` restricts this `iss` to `principal_type: "agent"` and `workload_class: "household"` only. |
| `aud` | **Mandatory** | Single exact target audience string (e.g., `"secure-home-control-plane"`) | Never wildcard, never Home Assistant, never VPS DB. Coding runs never receive `"secure-home-control-plane"`. |
| `sub` | **Mandatory** | `"agent:<agent_id>"` (e.g., `"agent:home-status"`) | Matches `ExecutionProfile.principal.sub`, `requiredSubjectPrefix: "agent:"`, and OpenFGA `fgaAgentRef(sub)`. Never an adapter name. |
| `azp` | **Mandatory** | Trusted runner client ID (e.g., `"household-agent-runner"`) | `PrincipalNormalizer` derives `principal_type` strictly from `(iss, azp)` policy; conflicting `azp`/`client_id` fails closed. |
| `principal_type` | **Mandatory** | `"agent"` | Cross-checked against `(iss, azp)` rule; caller self-declaration is impossible. |
| `agent_id` | **Mandatory** | Canonical logical agent ID (e.g., `"home-status"`) | Verified `sub === "agent:" + agent_id`; rejected if matching any adapter/provider name. |
| `run_id` | **Mandatory** | `@secure-home/events` `RunId` (`/^[a-z0-9][a-z0-9-]{0,127}$/`) | Cryptographically binds token to exactly one run; populated into `AgentRunProvenance.run_id`. |
| `jti` | **Mandatory** | Unique per-token ID (`jti-<uuidv4>`) | Single-run revocation key (`(run_id, jti)`) and forensic correlation key. |
| `agent_profile_id` | **Mandatory** | `ProfileRef.name` (`/^[a-z][a-z0-9-]{0,63}$/`) | Populated into `AgentRunProvenance.profile.name`. |
| `profile_version` | **Mandatory** | Exact `SemVer` (`ProfileRef.version`, e.g., `"1.0.0"`) | Enforces [ADR-0006](ADR-0006-separate-agent-implementation-profile-run-and-automation.md) Rule 2 ("a run always names its profile version"); populated into `AgentRunProvenance.profile.version`. |
| `profile_digest` | **Mandatory** | Canonical `Digest` (`"sha256:<64-hex>"`, `ProfileIdentity.digest`) | Prevents profile-version tampering or unsigned drift; populated into `AgentRunProvenance.profile.digest`. |
| `workload_class` | **Mandatory** | `"household"` or `"coding"` | Enforces issuer-to-class separation; Pi household issuer signs `"household"` only; household B3 rejects `"coding"`. |
| `capability_scope` | **Mandatory** | Non-empty closed array of dotted `ActionCapability` identifiers bound to the resolved profile (e.g., `["household.garage.read", "household.energy.solar.read"]` for `household-home-status@1.1.0`) | **Monotonic narrowing ceiling ONLY — NEVER an authorization grant (ADR-0004/0008).** Requests outside `capability_scope` fail closed at B3/L7 (`capability_missing`) before reaching OpenFGA; requests *inside* `capability_scope` STILL require full live OpenFGA + safety policy evaluation. *(Contract alignment note: landed `ExecutionProfile` v1.0.0 [`CapabilityGrant`](../../packages/contracts/src/primitives/capability-grant.ts) holds `{ tools, mounts, network, credentials }`; `capability_scope` is therefore derived by the issuer from a reviewed, versioned profile-to-`ActionCapability` binding keyed by `(agent_profile_id, profile_version, profile_digest)` — or a future `ExecutionProfile` revision — without mutating frozen L2 contracts in this `Proposed` ADR.)* |
| `actor_attribution` | **Mandatory** | `"delegated"` or `"autonomous"` | Explicit per [ADR-0004 §6](ADR-0004-treat-agents-as-clients.md); omitting it fails closed (`MISSING_AGENT_ATTRIBUTION`). |
| `act` (RFC 8693) | **Present iff `actor_attribution === "delegated"`** | `{ "sub": "user:<human_id>", "principal_type": "user", "iss": "<verified_human_idp_iss>" }` | Immutable human actor attribution verified at mint time from an authenticated human credential (never caller-supplied text). At B3 normalization (`PrincipalNormalizer`), delegated household agent credentials MUST enforce `act.principal_type === "user"` alongside rejecting non-human `act.sub` (`agent:*`, `service:*`), nested `act.act`, flat `actor`/`delegated_actor`, and self-impersonation (`act.sub === sub`). *(Implementation note: [`principal-normalizer.ts`](../../services/control-plane/src/identity/principal-normalizer.ts) lines 376–384 currently require `act.iss === claims.iss`; post-acceptance U2 implementation MUST update `act.iss` validation to match the configured trusted human-IdP issuer allowlist instead of requiring equality with the workload issuer URI.)* |
| `automation_id` & `automation_version` | **Optional** (present iff automation-triggered) | Persisted automation identifier + exact bound version | Joins unattended runs to their expiring, profile-version-bound automation ([ADR-0006](ADR-0006-separate-agent-implementation-profile-run-and-automation.md), [U5](../architecture/unresolved-decisions.md#u5)); confers zero authority. |
| `iat`, `nbf`, `exp` | **Mandatory** | Numeric Unix seconds; `nbf < exp`, `iat <= exp`, `iat <= now + skew`, bounded `exp - iat <= MAX_RUN_TOKEN_TTL_SECONDS` | Enforced by `LocalAsymmetricTokenVerifier` with `DEFAULT_CLOCK_SKEW_SECONDS = 5` (hard cap `60`). |

---

### 2. Issuance, audience, TTL, key rotation, and immediate run-termination revocation

#### 2.1 Issuance boundary — why the sandbox and `runner-control` hold ZERO signing keys

A fundamental security invariant of [U2](../architecture/unresolved-decisions.md#u2) is: **the sandbox is untrusted and must hold nothing that lets it mint or widen a credential.** We go one step further to contain [ADR-0020](ADR-0020-place-runner-control-by-workload-class.md)'s `runner-control`-compromise threat: **`runner-control` itself holds NO workload-identity signing key either.**

1. **Dedicated trusted issuer seam (`WorkloadTokenIssuerPort`):**
   - Lives on the control-plane / identity side of B3 on the Raspberry Pi 5 (initially an isolated module inside unprivileged `services/control-plane` under [ADR-0012 §5](ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md), behind a clean port seam extractable into its own dedicated UID/container under the exact same mandatory process-extraction triggers defined in [ADR-0025 §4](ADR-0025-select-home-assistant-credential-strategy.md): before physical actuation under Issue #21, before public Path A exposure, or on attack-surface growth).
   - Holds the active Ed25519 private signing key exclusively via an OS-protected `0400` file mounted read-only outside Git, outside container images, and outside `runner-control`/B4 namespaces — wrapped in an opaque redacting custody box (private `#key` slot, never in `process.env`, rejecting `(mode & 0o077) !== 0` in production).
   - **Disjoint key from U3:** The U2 workload-token signing key MUST NEVER be shared with any future U3 L6 internal identity-envelope signing key.
2. **Preconditions enforced before minting any household run credential:**
   - **Profile verification:** The issuer resolves the immutable profile `(agent_profile_id, profile_version, profile_digest)` from reviewed profile definitions and extracts `principal.sub`, `principal.actor_required`, and `limits.wall_clock_seconds`, together with the reviewed `capability_scope` binding for that exact profile digest.
   - **Delegated runs (`actor_required === true` or interactive human invocation):** The issuer MUST directly verify the delegating human's live credential (via `LocalAsymmetricTokenVerifier` against cached Keycloak public JWKS) — NEVER accepting a bare unverified `actor_sub` string from `runner-control` or any caller. If the human credential is missing, invalid, or expired, issuance fails closed.
   - **Autonomous runs (`actor_required === false`, scheduled/automation-triggered):** The issuer verifies the calling trigger is an authorized, unexpired automation bound to that exact `(agent_profile_id, profile_version)` and stamps `actor_attribution: "autonomous"` with `act` strictly absent.
   - **Single-run handoff:** The issuer mints ONE compact JWS for that exact `(run_id, jti)` and hands the opaque bearer value to `runner-control` strictly for injection into that run's isolated sandbox boundary (§5). `runner-control` cannot alter claims, cannot re-sign, and cannot mint credentials for arbitrary humans or profiles.

#### 2.2 Strict audience and TTL bounds

Every minted workload credential obeys the exact expiry ceiling formula:

```text
effective_exp = min(
  now + profile.limits.wall_clock_seconds,
  now + MAX_RUN_TOKEN_TTL_SECONDS[workload_profile_tier],
  delegating_human_token.exp,      // when delegated; omitted for autonomous
  delegation_grant.expires_at      // when known at issuance time
)
```

- **Zero post-deadline settlement grace on sandbox tokens:** Per [ADR-0017](ADR-0017-classify-asynchronous-effects-at-runner-boundaries.md), terminal settlement runs in `runner-control` *after* the sandbox stops; the sandbox itself receives zero extra validity window beyond `profile.limits.wall_clock_seconds`.
- **Hard TTL ceilings (security parameters, reviewed at acceptance):**

| Workload tier | Default TTL | Hard ceiling (`MAX_RUN_TOKEN_TTL_SECONDS`) | Additional clamping |
|---|---|---|---|
| **Household read-only delegated (Slice 1, e.g., `home-status`)** | `min(wall_clock, 120s)` | **300 s (5 min)** | `<= delegating_human_token.exp` |
| **Household actuation-proposing delegated (future Issue #21)** | `min(wall_clock, 60s)` | **120 s (2 min)** | `<= delegating_human_token.exp`; every physical action still requires live OpenFGA + [ADR-0008 §3](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md) bound approval with its own shorter `authz_decision_exp` |
| **Household autonomous non-sensitive (R0/R1)** | `min(wall_clock, 180s)` | **300 s (5 min)** | Unconditionally denied `household-sensitive`, `high-risk`, and actuation in OpenFGA |
| **Future long-running household job (`wall_clock > 300s`)** | Per-lease **<= 300 s** | **300 s per minted JWS** | Host-side proxy refreshes sub-run JWS only while ADR-0018 `RunLeasePort` fence is active, non-cancelled, and no `run_id`-level terminal tombstone exists (§2.4), clamped `<= human_token.exp` if delegated; sandbox NEVER receives a refresh credential |

- **Zero long-lived secrets anywhere:** Container images (`deploy/images/`), execution profiles (`profiles/`), `LaunchAssertion` (`contains_secret_values: false`), prompts, OKF `knowledge/` ([ADR-0010](ADR-0010-use-okf-for-portable-knowledge-only.md), [ADR-0016](ADR-0016-hybrid-admission-assurance-for-prohibited-content.md)), and workspace files MUST NEVER contain any signing key, static API key, or minted workload token.

#### 2.3 Key rotation (planned 3-phase overlap and emergency revocation)

- **Recommended cadence:** **30-day** planned rotation (**90-day** hard ceiling) for the Pi-local Ed25519 signing key; monotonic `kid` format (`pi-wl-YYYYMM-NN`).
- **Zero-downtime 3-phase overlap sequence (total overlap window <= 6 minutes):**
  1. **Publish public key (`t0`):** Add `kid_new` public key to `LocalAsymmetricTokenVerifier`'s trusted key bundle alongside `kid_old`. Issuer continues signing with `kid_old`. Confirm healthy verifier reload.
  2. **Cutover signing key (`t1`):** Atomically install `kid_new` private key (`0400`, temp file + `fsync` + `rename(2)`) and signal issuer reload. New runs receive `kid_new`; in-flight runs on `kid_old` complete within `<= MAX_RUN_TOKEN_TTL_SECONDS` (<= 300 s).
  3. **Retire old key (`t2 >= t1 + MAX_RUN_TOKEN_TTL_SECONDS + MAX_CLOCK_SKEW_SECONDS`):** Remove `kid_old` from `LocalAsymmetricTokenVerifier`, securely shred `kid_old`'s private key, and emit a rotation audit record.
- **Emergency compromise rotation:** Immediately remove compromised `kid` from `LocalAsymmetricTokenVerifier` (halting acceptance of every token signed by `kid` at B3 without disturbing human Keycloak authentication), install `kid_emergency`, cut over signing, revoke all active run `jti` entries, and trigger incident containment.

#### 2.4 Immediate run-termination revocation — zero WAN lag vs. end-to-end propagation latency

Revocation distinguishes **attempt-level fencing loss** from **logical-run termination** ([ADR-0018](ADR-0018-separate-attempt-durable-fact-and-finalization-identity.md)):

- **Attempt-level revocation (`fenceLost`):** When an orchestration attempt loses its ADR-0018 lease fence (`fenceLost`), `runner-control` invokes `WorkloadTokenRevocationPort.revokeAttempt({ run_id, jti, revoked_at, reason: "fence_lost" })`, revoking **only that dispossessed attempt's `(run_id, jti)`** so a superseding valid attempt owning the same logical run is not disrupted.
- **Logical-run terminal tombstone:** Whenever a logical run transitions to **any** of the six platform terminal states (`COMPLETED`, `REFUSED`, `OPERATIONAL_FAILURE`, `CANCELLED`, `TIMED_OUT`, `INDETERMINATE` in [`run-record.ts`](../../packages/events/src/run-record.ts)) or permanently closes its execution session (`ExecutionSessionPort.interrupt()` / `close()` in [`services/runner-control/src/execution/ports.ts`](../../services/runner-control/src/execution/ports.ts)), `runner-control` invokes `WorkloadTokenRevocationPort.revokeRun({ run_id, jti, revoked_at, reason })` against the Pi-local B3 revocation registry. This commits **both** the active `(run_id, jti)` revocation **and a `run_id`-level terminal tombstone** — immediately invalidating **all sibling `jti`s** minted for that `run_id` (covering future refreshed multi-`jti` long-running jobs from §2.2) and blocking any further sub-run token refresh for that `run_id`.
- **Bounded durable Pi-local revocation storage:** Revoked `(run_id, jti, exp)` entries and `run_id`-level terminal tombstones (retained until `max_issued_exp_for_run + clock_skew_seconds`) are persisted to a tiny Pi-local append-only/WAL revocation file before acknowledging revocation and pruned automatically once past their expiry bound. Because `MAX_RUN_TOKEN_TTL_SECONDS <= 300 s`, the active file stays tiny (< 1 MiB) and **survives `services/control-plane` restarts** so a restart can never revive an unexpired revoked attempt or terminated run.
- **Explicit distinction — zero WAN lag is NOT zero end-to-end latency:**
  - **Zero WAN lag on local Pi:** Because `runner-control` (household deployment), the Pi-local issuer, and B3 `LocalAsymmetricTokenVerifier` + revocation store all run on `home-agent-pi`, run-termination revocation commits locally with **zero WAN round trip, zero external Keycloak introspection call, and zero VPS replication delay** — operating identically across `wan_down`, `shared_edge_down`, `vps_down`, and `idp_unreachable`.
  - **Non-zero end-to-end propagation latency across four physical layers:**
    1. **Kill & hook dispatch latency:** The elapsed milliseconds between cancellation/timeout detection (`SIGTERM`/`SIGKILL` of the container process tree + closing the per-run host socket proxy) and the local IPC call reaching `WorkloadTokenRevocationPort.revokeRun(...)`.
    2. **Local commit latency:** The time to durably commit `(run_id, jti)` to the Pi-local revocation store before subsequent B3 `verifyCallerIdentity()` calls observe `TOKEN_REVOKED`.
    3. **Already in-flight HTTP requests:** An HTTP request that already passed B3 verification milliseconds before revocation (and entered L6/L7 or received an unexpired L6 bound approval) completes or expires under its own request timeout and `authz_decision_exp` ([ADR-0008 §3](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md)); per [`runner-model.md`](../architecture/runner-model.md), any action already dispatched to `action-gateway` is observed to its terminal state rather than abandoned unrecorded.
    4. **Containment vs. validity separation ([ADR-0020 §8](ADR-0020-place-runner-control-by-workload-class.md)):** Tearing down the per-run proxy socket/tmpfs/container proves *no process on the host can read the credential anymore* (L9); recording `(run_id, jti)` in the B3 revocation store + short `exp` proves *any exfiltrated copy is rejected at B3* (U2). For third-party cloud coding-provider keys on an off-Pi coding host, container teardown still does **not** revoke the credential at the external cloud provider.

---

### 3. Evaluation of Appetura and `platform-edge` reuse WITHOUT runtime dependency

A recurring architectural question across the broader workspace is whether Secure Home should delegate agent workload identity to `platform-edge` or Appetura. This ADR draws a hard line between **conceptual/contractual alignment (permitted)** and **runtime, package, or trust-domain dependency (strictly prohibited)**.

| External system | What concepts / patterns CAN be aligned (zero runtime coupling) | Why Secure Home MUST NOT take a runtime dependency |
|---|---|---|
| **`platform-edge`** (`pulse-ops-ai/platform-edge` @ `b70894a8`, pinned reference in [ADR-0001](ADR-0001-adopt-security-first-architecture.md)) | (1) Shared L1–L8 control vocabulary and trust zones Z0–Z4; (2) separation of L3 identity from L4 authorization; (3) offline asymmetric JWS verification against published public keys; (4) correlation IDs joining edge, enforcement, and audit logs; (5) payload-free authorization sidecar discipline and `unknown` ⇒ fail-closed `deny`. | (1) **Missing agent semantics (verified @ `b70894a8`):** classifies principals via `preferred_username` heuristic (`service-account-*`), writes all OpenFGA subjects as `user:<realm>__<sub>`, defers agent detection, lacks RFC 8693 `act.sub` delegation and run/profile binding, and runs L4 audit-only ([ADR-0004](ADR-0004-treat-agents-as-clients.md), [ADR-0008](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md)). (2) **WAN/VPS availability coupling:** `platform-edge` lives on the remote VPS for Path A only ([ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md)); routing local Pi workload issuance or verification through it breaks Path B on every WAN or VPS outage ([ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md)). (3) **Distinct trust domain & spoofable headers:** `x-platform-edge-*` headers are rejected fail-closed at B3 without validated origin provenance ([`spoofing-guard.ts`](../../services/control-plane/src/identity/spoofing-guard.ts)) and must never become agent identity. |
| **Appetura** (sibling product explicitly excluded from runtime dependencies in [`openspec/changes/control-plane-bootstrap/proposal.md`](../../openspec/changes/control-plane-bootstrap/proposal.md)) | (1) Standards-based OAuth2/OIDC/RFC 7515/7519/8693/9068 claim naming (`iss`, `sub`, `aud`, `azp`, `act`, `jti`, `at+jwt`); (2) consistent `principal_type` (`user` \| `service` \| `agent`) and RFC 9457 `ProblemDetails` error taxonomy across workspace repositories so reviewers share one security model; (3) asymmetric `kid` overlap key-rotation conventions. *(Note: no Appetura source or runtime exists in this repository; this evaluation is grounded strictly in repository governance boundaries without assuming undocumented Appetura internals.)* | (1) **Offline Pi autonomy ([ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md), [ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md)):** Appetura is an external product surface outside the household Pi; calling an Appetura identity broker or service to mint or verify Pi agent tokens makes household agent availability depend on WAN connectivity and an unrelated external service lifecycle. (2) **Distinct trust domains & blast-radius isolation:** Physical home control (garage doors, locks, alarms, cameras) belongs to a private household trust domain anchored on `home-agent-pi`. Sharing signing keys, OIDC clients, or token brokers with an external product platform risks cross-product token confusion and couples security incidents. (3) **Clean repository & dependency boundary ([ADR-0012 §19](ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md)):** Secure Home owns self-contained, zero-external-IdP-runtime verification (`node:crypto` in [`services/control-plane/src/identity/`](../../services/control-plane/src/identity/README.md)); importing any Appetura SDK, client, or runtime service is prohibited. |

**Mandatory boundary rule:** Neither `services/control-plane/`, `services/runner-control/`, `packages/`, nor `deploy/` may add any npm/Python package, HTTP client call, signing key share, or runtime dependency on Appetura or `platform-edge` for workload identity issuance, verification, or revocation.

---

### 4. Local Pi vs. remote/cloud runs — clean interaction with U3 and alignment with ADR-0020 (U4)

Household runs and remote/cloud coding runs have fundamentally different availability requirements, network postures, and trust domains ([ADR-0007](ADR-0007-route-local-remote-and-cloud-execution-explicitly.md), [ADR-0020](ADR-0020-place-runner-control-by-workload-class.md)). This ADR assigns them **disjoint trust domains and issuers**, aligns directly with [ADR-0020](ADR-0020-place-runner-control-by-workload-class.md)'s workload-class placement ([U4](../architecture/unresolved-decisions.md#u4)), and carefully leaves [U3](../architecture/unresolved-decisions.md#u3) (which service mints the L6 internal identity envelope) open for its own ADR.

#### 4.1 Local `home-agent-pi` household runs (R0/R1, optional R2)

- **Trust domain:** Pi-local household workload issuer (`iss: "https://workload-issuer.pi.secure-home.internal"`, `workload_class: "household"`, `aud: "secure-home-control-plane"`).
- **During `wan_down`, `shared_edge_down`, or `vps_down`:**
  - **Autonomous R0/R1 runs** (predeclared, unexpired automations with `actor_required: false`): mint and verify 100% locally on the Pi using the Pi-local Ed25519 key and Pi-local revocation registry. Zero WAN or Keycloak round trip. OpenFGA still unconditionally denies `household-sensitive`, `high-risk`, and actuation operations for autonomous agents; durable audit buffers locally (`BufferedHouseholdAuditSink`).
  - **Delegated R0/R1 runs** (initiated by an in-home human holding an unexpired Keycloak JWT): B3 verifies the human's Keycloak JWT offline against cached public JWKS; the Pi-local issuer binds `act.sub` from that verified human principal and clamps `exp <= min(now + run_ttl, human_token.exp)`. Runs proceed locally until the human's Keycloak token expires, after which new delegated runs fail closed (§7).
- **Zero cloud/provider inference keys:** Per [ADR-0007](ADR-0007-route-local-remote-and-cloud-execution-explicitly.md), R0/R1 household runs receive zero third-party cloud API keys; an optional R2 household run (tailnet Exxact GPU workstation) receives only a separate scoped R2 inference credential when declared by the profile, completely separate from its B3 platform workload JWS.

#### 4.2 Remote / cloud coding runs (R3, off-Pi coding host)

- **Zero household workload identity:** Coding profiles have **zero household device access** ([ADR-0020 §4/§9](ADR-0020-place-runner-control-by-workload-class.md), [`profiles/README.md`](../../profiles/README.md)). A coding run therefore receives **NO** credential with `aud: "secure-home-control-plane"` and has **NO** access to the Pi-local household workload issuer or its signing key.
- **External LLM / coding-provider credentials stay separate:** Coding runs require an outbound third-party model/CLI credential (e.g., Anthropic, GitHub Copilot, OpenAI) strictly for R3 model inference on the coding host. That credential is **not** a Secure Home workload identity; its per-run host containment and cache teardown are L9 obligations ([ADR-0020 O4/O5](ADR-0020-place-runner-control-by-workload-class.md), [`SPIKE-05`](../spikes/l6-copilot-cli/SPIKE-05-credential-isolation.md)), while provider-side short-lived scoping/expiry is managed per provider (preferring short-lived provider tokens or host-side inference proxies wherever the provider supports them).
- **Future non-household coding platform APIs (if ever needed):** If a future coding profile explicitly declares access to a non-household platform surface (such as an evidence/artifact submission API), it MUST authenticate via a **disjoint coding-workload trust domain** (either an online Keycloak federated workload exchange — acceptable because coding runs are non-household-critical and already WAN-dependent under [ADR-0007](ADR-0007-route-local-remote-and-cloud-execution-explicitly.md) — or a separate coding-host issuer key) carrying `workload_class: "coding"` and a non-household `aud` (never `"secure-home-control-plane"`).

#### 4.3 Exact interaction with open U3 (`#8`) and alignment with ADR-0020 (`U4`)

| Decision | Boundary preserved by ADR-0027 | Interaction & deployment implications |
|---|---|---|
| **[U3](../architecture/unresolved-decisions.md#u3)** (L6 internal identity envelope issuer, Issue #8 — remains open) | U2 covers **B4 → B3 caller authentication** (`typ: "at+jwt"`, proving *who the run is*, carrying zero authorization decision and zero bound-action digest). U3 covers **L6 → L7 internal envelope minting** *after* B3 authentication and B5 OpenFGA authorization, carrying [ADR-0008 §3](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md) bound-approval claims (`action_type`, `resource_id`, `request_digest`, `context_digest`, `authz_decision_id`, `authz_decision_exp`, `policy_model_version`). U2 uses a **disjoint signing key, issuer URI, and `typ`** from U3. | **Three distinct regimes:** (1) **Offline implementation & testing:** `U3` does **not** block — `VerifiedIdentityBoundary` verifies caller JWS directly at B3 and populates `VerifiedAuthenticatedOutcome` (`envelopeId?: never`) without minting an L6 envelope (`UnconfiguredIdentityBoundary` and `VerifiedIdentityBoundary` report `unresolvedDecisions: ['U2', 'U3']` as status metadata). (2) **Single-process Pi Stage B local Path B read-only deployment (`Voice PE -> HA Assist -> Home Status Agent -> services/control-plane`):** Because `services/control-plane` is **one NestJS process** containing API + caller authn + authorization enforcement + safety policy + read-only ingestion per [ADR-0012 §5](ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md), there is **no cross-service L6→L7 network hop** on the local Pi read-only path; caller identity hands off in-process from `VerifiedIdentityBoundary` to B5 authorization and L7 route controllers. (3) **Multi-service L6→L7 splits, physical actuation, & Path A remote envelope verification:** `U3` remains formally `Open` until answered by its own ADR and is **strictly required before** extracting `action-gateway` or `ha-read-bridge` into a separate process ([ADR-0025 §4](ADR-0025-select-home-assistant-credential-strategy.md) Option P2 / Issue #21) or verifying internal L6 envelopes across remote Path A service hops ([`local-remote-routing.md`](../architecture/local-remote-routing.md)). **`U3` does NOT block accepting ADR-0025, ADR-0026, or ADR-0027**, nor post-acceptance U2 workload-identity implementation; before live Stage B single-process read-only deployment, either a narrow scope clarification in the Stage B deployment contract confirming single-process in-memory handoff or a dedicated small `U3` ADR suffices cleanly. |
| **[ADR-0020](ADR-0020-place-runner-control-by-workload-class.md)** ([U4](../architecture/unresolved-decisions.md#u4) — `runner-control` placement, Issue #9) | U2 defines the logical issuance (`WorkloadTokenIssuerPort`), injection, and revocation (`WorkloadTokenRevocationPort`) contract with **zero signing keys in `runner-control`**. | Aligns directly with [ADR-0020](ADR-0020-place-runner-control-by-workload-class.md)'s C1 workload-class placement (Pi-local household `runner-control` + off-Pi coding `runner-control`) without widening `runner-control`'s trust boundary; consult [`governance/STATE.md`](../../governance/STATE.md) for canonical lifecycle and question-resolution state. |

#### Workload-identity issuance, B3 verification, and U3/B5/B6 separation diagram

```mermaid
sequenceDiagram
    autonumber
    participant H as Human / Automation Trigger
    participant B3 as B3 Caller Authn (VerifiedIdentityBoundary)
    participant ISS as Pi Workload Issuer (0400 Ed25519 key, U2)
    participant RC as runner-control (zero signing keys)
    participant PXY as Per-Run Host Egress Proxy (0600 Unix socket)
    participant SBX as Agent Sandbox (B4 untrusted, zero JWS bytes)
    participant B5 as Household OpenFGA (B5 payload-free)
    participant L6 as Future L6 Envelope Issuer (U3 OPEN, disjoint key)

    H->>B3: Request household agent run (Keycloak JWT verified offline via JWKS)
    B3->>ISS: Issue run credential (verified act.sub OR unexpired automation + profile digest + run_id)
    ISS->>ISS: Validate profile, clamp exp ≤ min(wall_clock, ceiling, human.exp), sign EdDSA at+jwt
    ISS-->>RC: Opaque single-run JWS (run_id, jti, sub, act, profile_version, profile_digest, capability_scope)
    RC->>PXY: Bind per-run host proxy with run JWS + allowlisted B3 target only
    RC->>SBX: Launch pinned image with per-run /run/secure-home/api.sock (mode 0600, container UID, NO JWS in env/argv/fs)

    SBX->>PXY: Governed household API request over Unix socket
    PXY->>B3: Forward request + Authorization Bearer run-JWS
    B3->>B3: Reject spoofed headers, verify EdDSA/kid/iss/aud/exp, check local revocation store, enforce capability_scope
    B3->>B5: Payload-free Check (agent:agent_id, act.sub, capability_class, resource)
    B5-->>B3: permit + decision_id + policy_model_version
    B3->>L6: Hand verified principal + decision to L6/L7 (U3 boundary preserved)
    L6-->>SBX: Governed response (via PXY)

    Note over RC,PXY: Run ends (terminal state -> revokeRun + run_id tombstone, fenceLost -> revokeAttempt)
    RC->>PXY: Tear down per-run socket + kill container tree (L9 containment)
    RC->>B3: Commit local revocation to Pi-local durable revocation store (zero WAN lag)
```

#### 4.4 Boundary with shared household voice satellites (Proposed [ADR-0030](ADR-0030-household-voice-entry-and-shared-device-authority.md))

This ADR ([U2](../architecture/unresolved-decisions.md#u2)) governs **short-lived, run-scoped workload identity for untrusted agent runs (`principal_type: "agent"`) ONLY** and is explicitly reconciled with Proposed [ADR-0030](ADR-0030-household-voice-entry-and-shared-device-authority.md) along four non-negotiable boundaries:

1. **Zero relaxation of verified-human delegation:** Every delegated agent run under `ADR-0027` (including human-initiated [`profiles/household/home-status/v1.1.0.json`](../../profiles/household/home-status/v1.1.0.json) runs) STILL strictly requires a cryptographically verified human credential (`act.sub = user:*`) — never synthetic homeowner attribution and never acoustic/wake-word heuristics.
2. **Static/operator-rotated bridge credentials are NEVER `ADR-0027` agent credentials:** A host-staged `0400` loopback credential authenticating Home Assistant's thin `custom_components/secure_home_assist/` plugin to the `services/control-plane` voice-ingress bridge is a static/operator-rotated service-to-service bridge credential, **NOT** an `ADR-0027` run-scoped agent workload credential, and MUST NEVER be represented as one or accepted as `principal_type: "agent"`.
3. **Unauthenticated shared voice satellites do NOT invoke delegated agent runs:** Physical Home Assistant Voice PE turns (`Context(user_id=None)`) do NOT invoke `ADR-0027` delegated agent runs and do NOT relax autonomous `agent` restrictions (`autonomous_not_permitted` on `household-sensitive`, `high-risk`, and actuation remains unconditional).
4. **Separate governance under Proposed [ADR-0030](ADR-0030-household-voice-entry-and-shared-device-authority.md):** Shared household voice satellites are governed separately as explicitly allowlisted, owner-scoped, read-only per-satellite `service` principals (`service:voice-satellite:<canonical_id>`, `principal_type: "service"`, `acting: { kind: "autonomous" }`) under Proposed [ADR-0030](ADR-0030-household-voice-entry-and-shared-device-authority.md).

---

### 5. Credential injection boundary and sandbox exposure

Per [`SPIKE-05`](../spikes/l6-copilot-cli/SPIKE-05-credential-isolation.md) (`E1`–`E3`) and [ADR-0020 O4/O5](ADR-0020-place-runner-control-by-workload-class.md), delivering a platform workload token via `process.env` or shared host storage exposes credentials across `/proc/<pid>/environ`, `docker inspect`, child subprocesses, and surviving cache files. U2 establishes a two-tier B4 injection boundary with strict prohibitions:

#### 5.1 Tier 1 (Primary for all household agent runs): Host-side per-run authenticating Unix-domain-socket proxy

- **Mechanism:** Before starting a household run container, `runner-control` / the L9 launcher creates a dedicated per-run Unix domain socket on the host (mode `0600`, owned by the container's unique unprivileged UID, bind-mounted into an isolated per-run directory such as `/run/secure-home/api.sock`) backed by a lightweight per-run host-side proxy process/listener holding the run's minted JWS in host memory outside the container.
- **Inside the sandbox:** The agent implementation/SDK receives **only a non-secret socket path** (e.g., `SECURE_HOME_API_SOCKET=/run/secure-home/api.sock`) and makes standard HTTP requests to the governed household API over that socket.
- **Host-side behavior:** The per-run proxy forwards **only** to the configured Pi B3 `services/control-plane` endpoint, injects the run's signed `Authorization` (`Bearer` compact JWS) header outside the sandbox, rejects any sandbox-supplied `Authorization` header (never letting a sandbox substitute another token), and passes through any suspicious client headers untouched so B3's [`spoofing-guard.ts`](../../services/control-plane/src/identity/spoofing-guard.ts) fails closed loudly.
- **Security properties:**
  1. **Zero bearer-token bytes inside the untrusted sandbox:** Even total code execution or prompt injection inside B4 cannot read the JWS from `env`, `/proc/self/environ`, `/tmp`, workspace files, or container memory — eliminating token exfiltration at the source.
  2. **Zero cross-run reach:** Each run gets its own socket path in its own mount namespace; Run B cannot see or connect to Run A's socket.
  3. **Instant cut-off at teardown:** Closing the host listener during `ExecutionSessionPort.interrupt()`/`close()` terminates B3 access immediately alongside committing `(run_id, jti)` revocation.
  4. **Preserves full B3 enforcement ([ADR-0004](ADR-0004-treat-agents-as-clients.md)):** The proxy holds no authority, performs no authorization, and mints no L6 envelope; B3 verifies the full cryptographic JWS identically to any external client.

#### 5.2 Tier 2 (Controlled fallback when a runtime cannot use a Unix socket): Ephemeral `0400` `tmpfs` file or inherited read-only FD

- If a specific framework/SDK runtime strictly requires direct bearer presentation over loopback/TLS rather than a Unix socket:
  - Deliver the single-run JWS exclusively via a per-run memory-backed **`tmpfs`** mount (`mode=0400`, container non-root UID, `noexec,nosuid,nodev`, `size=64k`, e.g., `/run/secure-home/credentials/workload.jwt`) **or** an inherited read-only file descriptor (`FD`) closed immediately after reading.
  - Pass **only the file path or FD number** via a non-secret allowlisted env var (compatible with [`CredentialRef`](../../packages/contracts/src/primitives/credential-ref.ts) and [`LaunchAssertion`](../../packages/contracts/src/launch-assertion/launch-assertion.ts) `contains_secret_values: false`).
  - Enforce isolated PID, mount, network, and user namespaces, read-only rootfs, and zero shared host tmp/cache directories; destroy the `tmpfs` mount and revoke `(run_id, jti)` on teardown.

#### 5.3 Strict sandbox credential prohibitions

| Surface | Policy | Enforcement |
|---|---|---|
| Container images (`deploy/images/`), profiles (`profiles/`), `LaunchAssertion`, prompts, OKF `knowledge/`, Git workspaces | **ZERO** static keys, signing keys, or minted tokens | [`scripts/scan-secrets.sh`](../../scripts/scan-secrets.sh), [`credential-shape.test.ts`](../../packages/contracts/src/conformance/credential-shape.test.ts), [ADR-0016](ADR-0016-hybrid-admission-assurance-for-prohibited-content.md), L5/L9 checks |
| Container `Env` (`process.env`) & `argv` for **platform workload tokens** | **PROHIBITED** (prevents `/proc/<pid>/environ`, `/proc/<pid>/cmdline`, `docker inspect`, and child-subprocess leakage — `SPIKE-05` `E3`) | L9 launcher contract & conformance tests (CT-5) |
| External coding-provider keys (`COPILOT_GITHUB_TOKEN`, `ANTHROPIC_API_KEY`) on off-Pi coding host | Prefer host-side inference proxy where provider supports base-URL override; if a pinned coding CLI strictly requires an env var (`SPIKE-05`), permit **ONLY** on the non-household coding host inside a single-tenant isolated container with subprocess scrubbing (`--secret-env-vars`), throwaway `HOME` + `XDG_CACHE_HOME` (`~/.cache/copilot` explicitly ephemeral, refuting `E2`), and full teardown ([ADR-0020 O4/O5](ADR-0020-place-runner-control-by-workload-class.md)) | L9 coding-host launcher & conformance tests |
| B4 sandbox network egress to Workload Issuer, Signing Key, OpenFGA (B5), Home Assistant (B6), or VPS DB (B7) | **PROHIBITED** (default-deny egress; household sandbox reaches B3 control-plane API only) | L9 network namespace policy + [ADR-0004](ADR-0004-treat-agents-as-clients.md), [ADR-0025](ADR-0025-select-home-assistant-credential-strategy.md), [ADR-0026](ADR-0026-choose-household-openfga-topology.md) |

---

### 6. Audit correlation and full threat model

#### 6.1 Exact end-to-end audit correlation join

Every household agent action MUST join deterministically across all five audit surfaces using cryptographically verified claims — never caller-supplied headers (`x-run-id`, `x-agent-id`, `x-agent-profile-id` remain strictly blocked by [`spoofing-guard.ts`](../../services/control-plane/src/identity/spoofing-guard.ts)):

| Audit / evidence record | Primary join keys | Exact verified fields carried |
|---|---|---|
| **1. `runner-control` `RunRecord` & `EvidenceBundle`** ([`run-record.ts`](../../packages/events/src/run-record.ts), [`evidence.ts`](../../packages/events/src/evidence.ts)) | `run_id`, `profile.{name,version,digest}` | `run_id`, `profile: { name, version, digest }`, `identities.{image_digest, argv_digest, adapter, runtime}`, `principal.{sub, acting}`, `granted_capabilities`, `outcome.terminal_state` |
| **2. Workload Issuer issuance & revocation audit** (new U2 audit records) | `run_id`, `jti`, `correlation_id` | `iss`, `kid`, `sub`, `agent_id`, `acting`, `agent_profile_id`, `profile_version`, `profile_digest`, `workload_class`, `capability_scope`, `automation_id?`, `exp`, `revoked_at?`, `revocation_reason?` (**zero** raw JWS bytes) |
| **3. B3 Authentication event** (`household.authn.succeeded` / `household.authn.failed` in [`household-audit-events.ts`](../../packages/events/src/household-audit-events.ts)) | `correlation_id`, `request_id`, `event_id`, `agent_provenance.run_id` | `principal: { sub, principal_type: "agent", acting }`, `agent_provenance: { run_id, profile: { name, version, digest } }`, `deciding_control: "authentication"`, `reason_code` |
| **4. B5 Authorization event** (`household.authz.decided` in [`household-audit-events.ts`](../../packages/events/src/household-audit-events.ts)) | `correlation_id`, `request_id`, `causation_id`, `decision_id`, `agent_provenance.run_id` | `decision_id`, `policy_model_version`, `principal.{sub, principal_type, acting}`, `agent_provenance.{run_id, profile}`, `action`, `resource`, `outcome`, `deciding_control`, `reason_code` |
| **5. L7 State Read / Future Action Mediation event** (`household.state.read`, `household.authz.binding_failure`, future actuation) | `correlation_id`, `request_id`, `causation_id`, `decision_id`, `agent_provenance.run_id` | `principal.{sub, principal_type, acting}`, `agent_provenance.{run_id, profile}`, `decision_id`, `operation_id`, `resource`, `state_outcome`, `freshness_status`, and canonical provider-neutral **`source_entities`** (see alignment note below) |

**Explicit alignment note on `source_entities`:** On `main` @ `9ea114ca`, [`GarageDoorInternalProvenance.sourceEntities`](../../services/control-plane/src/household-state/garage-door-state.service.ts) already captures the canonical provider-neutral platform entity IDs (e.g., `entity:garage-main-cover`, never raw Home Assistant `cover.*`/`binary_sensor.*` IDs) for every garage-door read, while [`HouseholdStateReadEvent`](../../packages/events/src/household-audit-events.ts) carries `resource`, `decision_id`, `principal`, and `agent_provenance` without a `source_entities` field yet. Consistent with Roadmap Issue #4's MVP exit criterion (*"An audit record identifies caller, agent/profile version, entities read, and outcome"*), projecting canonical provider-neutral `source_entities` onto `household.state.read` audit records is recorded as a concrete cross-slice alignment obligation (Issues #35 / #39; obligation **CT-6**) without mutating frozen contracts in this `Proposed` ADR.

#### 6.2 Threat model and proof of non-escalation

| # | Threat scenario | Attack vector | Primary defenses & residual risk |
|---|---|---|---|
| **T1** | **Compromised run token exfiltration** | Prompt injection or compromised code inside B4 attempts to steal and exfiltrate the run's B3 credential. | **Tier 1 (host-side Unix socket proxy):** sandbox contains **zero** raw JWS bytes — bearer exfiltration from inside B4 is structurally impossible. **Tier 2 (`tmpfs`/FD fallback):** exfiltrated JWS is pinned to `(run_id, jti, sub, profile_digest, capability_scope, aud)` with TTL <= 300 s and immediately revoked on run teardown (`TOKEN_REVOKED`, zero WAN lag). Still faces live OpenFGA + safety policy + L6 bound approvals. |
| **T2** | **Cross-run replay** | Attacker replays Run A's token after Run A terminates, or inside Run B to hijack/attribute actions to Run A or Run B. | Unique `(run_id, jti)` per run; immediate durable Pi-local revocation on any terminal state, cancellation, timeout, or ADR-0018 `fenceLost` (survives `control-plane` restart); isolated per-run mount/PID/socket namespaces prevent Run B from reaching Run A's socket or `tmpfs`; short `exp` clamps any failure window. |
| **T3** | **Cross-capability-class escalation** | Compromised Run A (authorized for read-only `capability:garage_door`) attempts to invoke `household.lock.unlock`, `household.camera.read`, or `household.sensor.read`. | **Three independent walls:** (1) Signed `capability_scope` ceiling in JWS denies out-of-profile actions at B3/L7 (`capability_missing`) before OpenFGA; (2) OpenFGA (`household-model.fga`) independently enforces `capability_class#can_invoke_read` vs `can_invoke_actuate_safe` vs `can_invoke_actuate_dangerous`, plus `agent#can_act_for` and human actor permission; (3) Future actuation additionally requires deterministic safety policy ([ADR-0005](ADR-0005-separate-capability-authorization-and-safety.md)) and L6 cryptographic bound approval ([ADR-0008 §3](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md)). **Result: compromise of one run CANNOT authorize another run or capability class.** |
| **T4** | **Delegation spoofing & actor escalation** | Untrusted caller injects `x-actor-sub: user:homeowner`, supplies flat `actor` claims, nests `act.act`, self-impersonates (`act.sub === sub`), claims `act.sub: "agent:..."`, or upgrades an `autonomous` run to `delegated`. | `spoofing-guard.ts` fails closed on all spoofed headers even alongside a valid Bearer JWS (`SPOOFED_IDENTITY_HEADER`); sandbox and `runner-control` hold zero signing keys; issuer mints `act.sub` ONLY from a verified human credential (clamping `exp <= human_token.exp`); `PrincipalNormalizer` rejects flat `actor`, nested `act.act`, self-impersonation, omitted `actor_attribution`, and conflicting `autonomous` + `act`; `OpenFgaReferenceAuthorizationAdapter` rejects non-human `act.sub` and unconditionally denies autonomous agents on sensitive/high-risk/actuation actions. |
| **T5** | **Provider adapter impersonation** | Coding adapter (`claude-code`, `copilot-cli`) or coding-host workload claims household agent identity or presents a provider API key at B3. | Issuer and `PrincipalNormalizer` reject adapter names in `sub`/`agent_id`; `principal_type` is strictly derived from `(iss, azp)` policy; coding runs carry zero `secure-home-control-plane` audience and zero Pi issuer signing key; third-party API keys fail asymmetric JWS verification immediately. |
| **T6** | **Cryptographic & parser attacks** | `alg: "none"`, `HS256` public-key confusion, embedded `jwk`/`jku`/`x5c`, duplicate JSON keys, prototype pollution (`__proto__`), oversized tokens. | Enforced and tested in `LocalAsymmetricTokenVerifier` ([`token-verifier.ts`](../../services/control-plane/src/identity/token-verifier.ts)): strict `EdDSA`/`ES256`/`RS256` allowlist, `alg`/`kid` binding, forbidden header parameter rejection, linear-time duplicate-key & prototype scanner, `DEFAULT_MAX_COMPACT_JWS_BYTES = 8192`. |
| **T7** | **Clock skew & backdating** | Attacker or drifted Pi clock exploits skew to extend an expired run token or revive an expired delegation/guest window. | `LocalAsymmetricTokenVerifier` bounds skew (`DEFAULT_CLOCK_SKEW_SECONDS = 5`, hard cap `60`) and rejects contradictory `nbf >= exp`, `iat > exp`, `iat > now + skew`, and `now >= exp + skew`. OpenFGA anchors `not_expired` at `max(clock(), req.requested_at)` ([`reference-adapter.ts`](../../services/control-plane/src/authorization/reference-adapter.ts)). Pi NTP/monotonic drift alarms alert on backward jumps. |
| **T8** | **Pi workload-issuer signing key compromise** | Attacker compromises the host or process holding the Ed25519 private signing key. | **Honest residual blast radius:** Attacker can mint `principal_type: "agent"` tokens for `aud: "secure-home-control-plane"` (including forged `act.sub`) until `kid` is removed. **What stays bounded:** zero human `user` token forging (disjoint `iss`/`kid` from Keycloak), zero L6 envelope/bound-approval forging (disjoint key from U3), zero direct HA credential (B6 isolated per [ADR-0025](ADR-0025-select-home-assistant-credential-strategy.md)), zero VPS DB access (B7 isolated), and every forged agent token STILL faces live OpenFGA + safety policy + L6 bound approvals. Emergency removal of `kid` terminates all forged tokens immediately without disrupting human auth. Mitigated by `0400` file custody, zero `process.env` exposure, zero access from `runner-control`/B4, and optional dedicated-UID process extraction (§2.1). |
| **T9** | **`runner-control` compromise** | Attacker compromises `runner-control` on the Pi or coding host. | **Household `runner-control`:** holds zero signing key (cannot mint new tokens or forge `act.sub`), zero HA credential, zero VPS DB credential; exposure limited to tokens already handed to active launches (`<= 300 s`, scoped to that run's `capability_scope`). **Coding `runner-control` (off-Pi per [ADR-0020](ADR-0020-place-runner-control-by-workload-class.md)):** holds zero Pi signing key and zero household `aud` tokens. |

---

### 7. Failure behavior when identity services are unavailable ([ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md))

Silent fallback to unauthenticated access, ambient credentials, static tokens, or autonomous downgrades is **strictly prohibited** across every failure mode:

| Outage / failure condition | Affected runs | Required behavior (strict fail-closed) | Observable surface & audit |
|---|---|---|---|
| **`wan_down`, `shared_edge_down`, or `vps_down`** | Local Pi **autonomous** R0/R1 runs | **Issuance & B3 verification CONTINUE locally** (Pi-local issuer, verifier, and revocation store have zero WAN/VPS dependency). Sensitive operations stay denied for autonomous runs; audit buffers locally (`BufferedHouseholdAuditSink`, failing closed on `AuditBufferOverflowError`). | `audit.buffered` warning when VPS down; zero silent degradation. |
| **`wan_down` or `idp_unreachable` (Keycloak unreachable) with UNEXPIRED human token** | Local Pi **delegated** R0/R1 runs | Human's existing Keycloak JWT verifies offline against cached public JWKS at B3; Pi-local issuer mints delegated run token clamped to `exp <= min(now + run_ttl, human_token.exp)`. | Live local **B3 authentication** continues until `human_token.exp`; **B5 authorization** continues locally only when the household PDP is locally reachable (failing closed per [ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md) and open [U1](../architecture/unresolved-decisions.md#u1) otherwise); UI/health surfaces `idp_unreachable`. |
| **`idp_unreachable` with EXPIRED or missing human token** | Local Pi **delegated** runs | **FAIL CLOSED.** Issuer refuses to mint a delegated run credential; run terminates `REFUSED` before sandbox start. **NEVER** downgrades to `autonomous` or bypasses authentication. | HTTP 401 RFC 9457 (`authentication.expired` / `authentication.required`), audit naming `unavailable_dependency: "identity-provider"`. |
| **Pi Workload Issuer unavailable / signing key missing / `0400` mode check failed** | Any Pi agent run calling B3 | **FAIL CLOSED.** Startup or issuance refuses; `runner-control` aborts before launching sandbox (early-termination record per [ADR-0018](ADR-0018-separate-attempt-durable-fact-and-finalization-identity.md)). **NEVER** launches with an empty, static, or ambient credential. | `/ready` reports degraded (`workload-identity-issuer`), loud audit naming `unavailable_dependency: "workload-identity-issuer"`. |
| **Pi Revocation Store unavailable / unwritable (e.g., NVMe full or corrupt)** | Agent runs at issuance & B3 | **FAIL CLOSED for agent principals.** Issuer halts minting new agent tokens and B3 rejects agent calls until durable revocation storage recovers (direct human `user` Keycloak calls remain unaffected by agent-revocation store faults). | Loud security alert + audit naming `unavailable_dependency: "workload-revocation-store"`. |
| **External IdP or cloud provider unreachable** | Off-Pi remote/cloud coding runs (R3) | **FAIL CLOSED** (or declared downward fallback per [ADR-0007](ADR-0007-route-local-remote-and-cloud-execution-explicitly.md)). **Zero effect on household control plane.** | Recorded in coding `RunRecord` (`OPERATIONAL_FAILURE` / `REFUSED`). |
| **Deterministic `EMERGENCY` life-safety automations** (smoke/CO, leak shutoff, reviewed egress) | R0 deterministic interlocks | **Completely decoupled from U2** ([ADR-0009 §2](ADR-0009-define-degraded-mode-and-offline-authorization.md)). Never execute as agent runs and never require workload identity tokens. | Local annunciation + emergency audit. |

---

## Consequences

### Positive

- **True local-first Pi household agent operation:** Local R0/R1 household runs mint, verify, and revoke short-lived Ed25519 credentials with zero WAN, VPS, Keycloak, `platform-edge`, or Appetura runtime dependency.
- **Zero bearer bytes inside household sandboxes (Tier 1 proxy):** Prompt injection or malicious code inside B4 cannot read or exfiltrate a reusable JWS from `env`, `/proc`, disk, or memory.
- **Zero signing keys in `runner-control` or B4:** Compromising a sandbox or `runner-control` cannot forge `act.sub` human delegation or mint arbitrary run credentials.
- **Zero per-run OpenFGA tuple churn:** Keeping `sub = agent:<agent_id>` with mandatory signed `(run_id, jti, profile_version, profile_digest, capability_scope)` aligns cleanly with landed `ExecutionProfile`, `household-model.fga`, `OpenFgaReferenceAuthorizationAdapter`, and `HouseholdAuditEvent.agent_provenance`.
- **Immediate local revocation with zero WAN lag:** Compromised or terminated runs are invalidated locally on `home-agent-pi` across restarts without waiting for token expiry or external IdP introspection.
- **Strict blast-radius isolation for coding runs:** Off-Pi coding hosts hold zero Pi signing key and zero `secure-home-control-plane` audience credentials.
- **Zero external runtime coupling:** Reuses standards and layered concepts cleanly while keeping zero runtime/package dependency on `platform-edge` or Appetura.

### Negative

- **New Pi-local cryptographic custody surface:** Operating a Pi-local Ed25519 workload issuer introduces a local signing key (`0400` file, 30-day rotation cadence, public key distribution to `LocalAsymmetricTokenVerifier`) and a tiny durable Pi-local revocation store that must be monitored and rotated.
- **Code updates required before live activation:** `LocalAsymmetricTokenVerifier` must add multi-issuer trust-bundle routing and revocation-store lookup, and `PrincipalNormalizer` must require mandatory agent run/profile/capability claims and relax `act.iss === claims.iss` to validate `act.iss` against trusted human-IdP issuers.
- **Per-run host proxy engineering in L9:** Implementing Tier 1 host-side Unix-domain-socket proxying adds modest launcher complexity compared to raw env-var injection — an accepted cost because [`SPIKE-05`](../spikes/l6-copilot-cli/SPIKE-05-credential-isolation.md) (`E3`) proved env vars leak across same-user `/proc/<pid>/environ` and child processes.
- **Delegated runs remain bounded by human token TTL during extended `idp_unreachable` outages:** Once an in-home human's Keycloak token expires while Keycloak is unreachable, new delegated runs fail closed until IdP connectivity returns (intentional under [ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md); offline human re-authentication is outside U2).

### Neutral

- Leaves [U3](../architecture/unresolved-decisions.md#u3) (L6 envelope issuer), [U1](../architecture/unresolved-decisions.md#u1), [U5](../architecture/unresolved-decisions.md#u5), [U8](../architecture/unresolved-decisions.md#u8), [U9](../architecture/unresolved-decisions.md#u9), [U10](../architecture/unresolved-decisions.md#u10), and [U11](../architecture/unresolved-decisions.md#u11) untouched and unclosed (and coordinates cleanly with [ADR-0020](ADR-0020-place-runner-control-by-workload-class.md) for [U4](../architecture/unresolved-decisions.md#u4); consult [`governance/STATE.md`](../../governance/STATE.md) for live question-resolution state).
- Preserves a clean upgrade path to **sender-constrained tokens** (RFC 9449 DPoP or RFC 8705 mTLS `cnf` thumbprint binding) for Tier 2 direct-token runtimes later without altering the claim schema or OpenFGA model.

---

## Alternatives considered

### Candidates evaluated

| Candidate | Mechanism | Decision |
|---|---|---|
| **W1** | External Keycloak RFC 8693 Token Exchange / OIDC Client Credentials for every run | **Rejected** |
| **W2** | Per-run mTLS X.509 client certificates (SPIFFE / SPIRE or local PKI CA) as primary mechanism | **Rejected as primary** (retained as future sender-constraining upgrade via RFC 8705 `cnf` / RFC 9449 DPoP) |
| **W3** | **Dedicated Pi-local Ed25519 Workload Token Issuer + per-run host socket proxy + durable Pi-local revocation + disjoint coding trust domain** | **Proposed working direction** |
| **W3-RC** | `runner-control` holds the Ed25519 signing key directly and self-mints run tokens | **Rejected sub-variant** |
| **W4** | Reuse `platform-edge` and/or Appetura runtime identity services | **Rejected** |

### Weighted decision matrix

Weights match [ADR-0020](ADR-0020-place-runner-control-by-workload-class.md) and [ADR-0026](ADR-0026-choose-household-openfga-topology.md): local Pi autonomy, non-escalation/delegation integrity, sandbox containment, and blast-radius/trust-domain isolation dominate (`×3`); revocation fidelity, fit with landed `#32`/`#33`/`#34` contracts, and Pi 5 resource and operational simplicity are high-impact (`×2`); clean coordination with open U3 and ADR-0020 (U4) is real but recoverable (`×1`). Scores range from `−2` (severely bad) to `+2` (strongly good).

| Dimension | W | W1: External Keycloak | W2: Per-run mTLS / SPIRE | **W3: Pi-local Ed25519 issuer + host proxy** | W3-RC: `runner-control` signs | W4: `platform-edge` / Appetura |
|---|---:|---:|---:|---:|---:|---:|
| Local Pi autonomy (`wan_down` / `vps_down`) | 3 | **−2** | +2 | **+2** | +2 | **−2** |
| Non-escalation & delegation integrity (`act.sub`) | 3 | +2 | 0 | **+2** | **−1** | **−2** |
| Sandbox containment & zero static/env secrets | 3 | −1 | +2 | **+2** | +1 | −1 |
| Blast-radius & trust-domain isolation | 3 | 0 | +2 | **+2** | 0 | **−2** |
| Revocation fidelity (zero WAN lag on Pi) | 2 | **−2** | +1 | **+2** | +2 | **−2** |
| Fit with landed `#32` / `#33` / `#34` contracts | 2 | +1 | −1 | **+2** | +2 | −2 |
| Pi 5 resource & operational simplicity | 2 | +1 | −2 | **+1** | +2 | −1 |
| Clean coordination with open U3 & ADR-0020 (U4) | 1 | +1 | 0 | **+2** | 0 | −2 |
| **Weighted total** | | **−2** | **+14** | **+36** | **+18** | **−33** |

### Why each rejected candidate loses

- **W1 (External Keycloak token exchange for every run):** Violates [ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md) and [ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md). During `wan_down` or `idp_unreachable`, zero local household runs (even autonomous R0/R1 runs or delegated runs for an already-authenticated in-home human) could mint credentials. Also adds WAN latency to every local run start and cannot revoke terminated runs locally without online introspection.
- **W2 (Per-run mTLS X.509 / SPIRE as primary):** Strong proof-of-possession, but X.509 certificates do not natively express rich per-run RFC 8693 `act.sub`, `profile_version`, `profile_digest`, `capability_scope`, and `automation_id` claims without custom OIDs and L2 mTLS-to-header translation (which conflicts with B3's header-spoofing posture), and running a SPIRE server + agent + datastore adds unnecessary memory and PKI lifecycle complexity on an 8 GB Pi 5 when `LocalAsymmetricTokenVerifier` already verifies Ed25519 JWS directly at B3.
- **W3-RC (`runner-control` holds the signing key directly):** Collapses orchestration and identity-assertion authority. If `runner-control` is compromised, an attacker could unilaterally mint `delegated` tokens claiming `act.sub: "user:homeowner"` without any human authentication. Keeping the signing key behind B3 (`WorkloadTokenIssuerPort`) and requiring direct verification of the human credential eliminates unilateral actor forgery.
- **W4 (Runtime dependency on `platform-edge` or Appetura):** Disqualified on all `×3` criteria (§3): breaks offline Pi autonomy, couples household physical-control blast radius to external platforms, violates clean repository boundaries, and `platform-edge` @ `b70894a8` lacks agent principals and delegation entirely.
- **Encoding `run_id` inside `sub` (instead of `sub = agent:<agent_id>` + signed `run_id`):** Rejected as unnecessary churn against landed [`household-model.fga`](../../services/control-plane/src/authorization/household-model.fga) and [`reference-adapter.ts`](../../services/control-plane/src/authorization/reference-adapter.ts) (§1.2): it would force per-run OpenFGA tuple writes/deletes into the household OpenFGA store (e.g., proposed Pi SQLite under [ADR-0026](ADR-0026-choose-household-openfga-topology.md)) or split `sub` from OpenFGA subject resolution without adding any cryptographic security beyond mandatory signed `run_id` + `jti` + `capability_scope`.

---

## Security implications

1. **Compromise of one run cannot authorize another run or capability class:** Enforced jointly by single-run `(run_id, jti)`, Tier 1 zero-token-in-sandbox proxy delivery, immediate durable Pi-local revocation, monotonic `capability_scope` narrowing at B3/L7, live OpenFGA 3-step evaluation (`agent#can_act_for` + `capability_class#can_invoke_*` + actor resource permission), deterministic safety policy ([ADR-0005](ADR-0005-separate-capability-authorization-and-safety.md)), and future L6 bound approvals ([ADR-0008 §3](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md)).
2. **Provider adapters remain strictly non-authoritative:** Neither `claude-code`, `copilot-cli`, nor any future adapter can appear as a household agent identity or present third-party LLM credentials as B3 identity.
3. **No static or ambient credentials:** Enforces [ADR-0004](ADR-0004-treat-agents-as-clients.md) and [`SPIKE-05`](../spikes/l6-copilot-cli/SPIKE-05-credential-isolation.md) (`E1`–`E3`) by banning credentials in images, profiles, prompts, workspaces, and platform-token `process.env`.
4. **Honest non-guarantees:**
   - **Workload-issuer key compromise (T8):** Stolen Pi Ed25519 private key permits forging agent tokens until `kid` is removed, bounded by disjoint human Keycloak/U3 keys, live OpenFGA, safety policy, and B6 isolation.
   - **Third-party coding-provider keys:** Container teardown on the coding host removes local readable copies (L9) and does **not** revoke the external provider's API key unless the provider supports per-run revocation.
   - **Revocation latency physics:** Zero WAN lag on local Pi is explicitly distinct from non-zero local kill/commit/in-flight latency (§2.4).
   - **Process-level key custody:** Until the workload issuer is extracted to a dedicated UID/process (mandatory under [ADR-0025 §4](ADR-0025-select-home-assistant-credential-strategy.md) Triggers 1–3 before physical actuation or public Path A exposure), a memory-read RCE inside `services/control-plane` shares address space with the signing key box.

---

## Availability implications

- **Local-first resilience ([ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md), [ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md)):** Autonomous R0/R1 household runs operate indefinitely across `wan_down`, `shared_edge_down`, `vps_down`, and `idp_unreachable`; delegated in-home household runs operate offline until the human's locally verified Keycloak token expires.
- **Zero-downtime key rotation:** Because `MAX_RUN_TOKEN_TTL_SECONDS <= 300 s`, 3-phase `kid` overlap rotation completes cleanly within minutes without interrupting in-flight runs.
- **Minimal Pi 5 footprint:** Signing/verifying Ed25519 via built-in Node `node:crypto` adds zero external containers, negligible CPU (< 1 ms per sign/verify), and < 1 MiB for the pruned Pi-local revocation store.
- **Clean failure isolation:** Coding-host or external IdP outages never affect household control-plane availability; `EMERGENCY` life-safety automations never depend on workload identity; agent-revocation store faults fail closed for agents without disrupting direct human authentication.

---

## Validation and follow-up obligations

None of the future obligations below are implemented by this `Proposed` ADR. Every item remains gated on formal ADR acceptance and its own authorized implementation task contract.

### Acceptance reconciliation checklist (in the accepting change ONLY — never before)

- **O1 — Governed acceptance transition:** Execute acceptance strictly through the live [ADR-0021](ADR-0021-establish-machine-readable-governance-state.md) / [ADR-0023](ADR-0023-separate-governance-decision-dates-from-git-commit-timestamps.md) governance registry (`governance/state.json`), computing `reviewedIdentity` and `transitionDigest` against live `main` and verifying with `node scripts/check-governance-state.mjs --json` and `node scripts/check-governance-history.mjs`. **Never** reuse the permanently expired [ADR-0024](ADR-0024-permit-one-atomic-pre-registry-governance-acceptance-bridge.md) pre-registry acceptance bridge.
- **O2 — Canonical registry transition, projection regeneration, and structural index reconciliation (at acceptance):**
  1. Transition `ADR-0027` (`Proposed` → `Accepted`) with the verified owner acceptance envelope in [`governance/state.json`](../../governance/state.json) (resolving [U2](../architecture/unresolved-decisions.md#u2) automatically through the registry's `resolves: ["U2"]` declaration).
  2. Regenerate all deterministic governance projections (`governance/STATE.md`, the generated `decision-lifecycle` region in [`docs/decisions/INDEX.md`](INDEX.md), and the generated `question-summary` + `resolution-banners` regions in [`docs/architecture/unresolved-decisions.md`](../architecture/unresolved-decisions.md)) strictly via `node scripts/render-governance-state.mjs --write` (verifying `node scripts/render-governance-state.mjs --check` exits `0`, never hand-editing generated regions).
  3. Apply structural navigation updates only in [`docs/decisions/INDEX.md`](INDEX.md) (move `[ADR-0027]` from *Under review* to *Implementation decisions* and strip any `Proposed` qualifier in *Which ADRs apply*) **without** adding a `### ADR-0027 acceptance record` heading and **without** modifying any immutable pre-registry historical acceptance record section ([ADR-0021](ADR-0021-establish-machine-readable-governance-state.md) / `ADV-G54`).
  4. Update non-generated architectural rationale prose in [`docs/architecture/identity-and-authorization-flow.md`](../architecture/identity-and-authorization-flow.md), [`docs/architecture/trust-boundaries.md`](../architecture/trust-boundaries.md), [`docs/architecture/runner-model.md`](../architecture/runner-model.md), and [`docs/architecture/degraded-mode.md`](../architecture/degraded-mode.md) without reintroducing copied governance status tables or lifecycle assertions (`ADV-G24`), keeping [`AGENTS.md`](../../AGENTS.md) and [`docs/AGENTS.md`](../AGENTS.md) as stable pointers to canonical governance.

### Concrete conformance-test and implementation obligations (post-acceptance)

| # | Obligation | Target suite / package |
|---|---|---|
| **CT-1** | **Multi-issuer routing, mandatory agent claims, adapter rejection, and RFC 8693 `act` validation:** Extend `LocalAsymmetricTokenVerifier` and `PrincipalNormalizer` ([`services/control-plane/src/identity/`](../../services/control-plane/src/identity/README.md)) and prove: (a) household workload issuer can ONLY mint `principal_type: "agent"` + `workload_class: "household"`; (b) missing `run_id`, `jti`, `agent_id`, `agent_profile_id`, `profile_version`, `profile_digest`, `capability_scope`, or `actor_attribution` fails closed; (c) `sub !== "agent:" + agent_id` or adapter/provider names (`claude-code`, `copilot-cli`, `codex`, `langgraph`, `pydantic-ai`, `custom-loop`) in `sub`/`agent_id` fail closed; (d) `act.iss` validates against configured trusted human-IdP issuers (remediating `principal-normalizer.ts:376-384`), delegated household agent credentials enforce `act.principal_type === "user"` alongside rejecting non-human `act.sub` (`agent:*`, `service:*`), and flat `actor`, nested `act.act`, self-impersonation, and `autonomous` + `act` all fail closed; (e) `spoofing-guard.ts` rejects `x-run-id`, `x-agent-id`, `x-agent-profile-id`, `x-actor-*`, `x-platform-edge-*`, and `x-secure-home-*` even alongside a valid Bearer JWS. | `services/control-plane/src/identity/` (`caller-auth.test.ts` + new workload-identity tests) |
| **CT-2** | **Cryptography, TTL clamping, clock skew, and key rotation:** Prove `EdDSA` (Ed25519) and `ES256` succeed; `alg: "none"`, `HS256` confusion, unknown `kid`, `alg`/`kid` mismatch, embedded `jwk`/`jku`/`x5c`, duplicate JSON keys, and prototype keys fail closed; delegated `exp` is clamped `<= min(now + wall_clock, MAX_RUN_TOKEN_TTL_SECONDS, human_token.exp)`; clock skew bounds (`nbf`, `iat`, `exp`) enforce fail-closed; 3-phase overlap rotation (`kid_old` + `kid_new` → retire `kid_old`) and emergency `kid` removal work without disrupting human Keycloak verification. | `services/control-plane/src/identity/` |
| **CT-3** | **Immediate Pi-local run-termination revocation, `run_id` tombstones, & restart persistence:** Prove: (a) ADR-0018 `fenceLost` (`revokeAttempt({ run_id, jti })`) revokes ONLY the dispossessed attempt's `(run_id, jti)` without blocking a valid superseding attempt; (b) logical-run termination (`COMPLETED`, `REFUSED`, `OPERATIONAL_FAILURE`, `CANCELLED`, `TIMED_OUT`, `INDETERMINATE`) via `revokeRun({ run_id, jti })` commits both the active `(run_id, jti)` revocation and a `run_id`-level terminal tombstone rejecting all sibling `jti`s and blocking any further sub-run credential refreshes (`TOKEN_REVOKED`) with zero WAN calls; (c) revoking Run A does not affect concurrent Run B of the same `agent_id`; (d) unexpired `(run_id, jti)` revocations and `run_id` tombstones survive `services/control-plane` restart and prune automatically past `max_exp + skew`. | `services/control-plane/src/identity/` + `services/runner-control/` |
| **CT-4** | **Cross-run and cross-capability non-escalation (Issue #7 AC #3):** Prove a compromised Run A (`agent:home-status`, profile `garage-read@1.0.0`, `capability_scope: ["household.garage.read"]`) cannot authorize Run B, cannot invoke out-of-profile capabilities (`household.lock.unlock`, `household.camera.read`, `household.sensor.read`), cannot bypass live OpenFGA delegation/actor checks, cannot escalate `autonomous` → `delegated`, and that no coding-class credential can reach `aud: "secure-home-control-plane"`. | `tests/policy-scenarios/` + `services/control-plane/src/authorization/` |
| **CT-5** | **Sandbox credential-injection containment & zero-static-secret checks (Issue #7 AC #2 & L9):** Prove zero static credentials or signing keys exist in `deploy/images/`, `profiles/`, `LaunchAssertion`, prompts, OKF `knowledge/`, or workspaces (`scripts/scan-secrets.sh`, `credential-shape.test.ts`); prove Tier 1 per-run Unix-socket proxy keeps zero JWS bytes in container `env`, `/proc/<pid>/environ`, `argv`, disk, or memory and tears down cleanly on `interrupt()`/`close()` with zero cross-container socket reach; prove Tier 2 `tmpfs`/FD fallback (if enabled) enforces `0400` non-root UID, `noexec,nosuid,nodev`, zero `process.env` exposure, and unmount on teardown; prove issuer private key enforces `(mode & 0o077) === 0` in production, rejects raw key env vars, and is unmounted from `runner-control` and B4. | L9 substrate conformance + `scripts/scan-secrets.sh` + `packages/contracts/` |
| **CT-6** | **End-to-end audit correlation join & redaction:** Prove governed household agent calls emit causally linked `household.authn.succeeded` → `household.authz.decided` → `household.state.read` (and issuer/revocation events) carrying verified `principal.sub`, `principal.acting`, `agent_provenance.run_id`, `agent_provenance.profile.{name,version,digest}`, `decision_id`, `policy_model_version`, `correlation_id`, `request_id`, `causation_id`, and (aligned under Issues #35/#39) canonical provider-neutral `source_entities` — with zero raw JWS bytes in logs, audit events, or RFC 9457 `ProblemDetails`. | `services/control-plane/src/audit/` + Issues #35 / #39 end-to-end gate |
| **CT-7** | **Identity-outage fail-closed scenario matrix ([ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md)):** Prove exact fail-closed behavior and explicit `unavailable_dependency` naming across `wan_down`, `idp_unreachable` (unexpired vs expired human token), `workload-identity-issuer` unavailable, `workload-revocation-store` unwritable, and `vps_down` (`AuditBufferOverflowError`), confirming zero fallback to unauthenticated or static credentials and zero disruption to R0 `EMERGENCY` interlocks. | `tests/policy-scenarios/` + post-acceptance Pi drill (`docs/operations/`) |
| **CT-8** | **Zero Appetura / `platform-edge` runtime dependency guard & process-extraction gate:** Extend [`services/control-plane/src/architecture.test.ts`](../../services/control-plane/src/architecture.test.ts) and `services/runner-control` architecture checks to reject any package/runtime dependency on Appetura or `platform-edge` and any live external IdP fetch inside B3 verification; enforce [ADR-0025 §4](ADR-0025-select-home-assistant-credential-strategy.md) process-extraction evaluation for the workload issuer before physical actuation (Issue #21) or public Path A exposure; publish operator key-rotation and compromise-recovery runbooks in [`docs/operations/`](../operations/INDEX.md). | `services/control-plane/src/architecture.test.ts` + `docs/operations/` |

- **Promotion determination ([ADR-0014](ADR-0014-promote-durable-lessons-into-canonical-architecture-and-portable-knowledge.md)):** The workload-identity architecture, claim contract, injection boundary, threat model, and non-dependency boundary belong canonically in this ADR. Operator key-rotation and compromise-recovery steps belong in `docs/operations/` once authorized. No `knowledge/` projection is authorized while this ADR is `Proposed`, and secret/key material is permanently prohibited from `knowledge/` ([ADR-0010](ADR-0010-use-okf-for-portable-knowledge-only.md), [ADR-0016](ADR-0016-hybrid-admission-assurance-for-prohibited-content.md)).

---

## References

- [ADR-0001](ADR-0001-adopt-security-first-architecture.md) ·
  [ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md) ·
  [ADR-0003](ADR-0003-use-framework-neutral-runner-profiles.md) ·
  [ADR-0004](ADR-0004-treat-agents-as-clients.md) ·
  [ADR-0005](ADR-0005-separate-capability-authorization-and-safety.md) ·
  [ADR-0006](ADR-0006-separate-agent-implementation-profile-run-and-automation.md) ·
  [ADR-0007](ADR-0007-route-local-remote-and-cloud-execution-explicitly.md) ·
  [ADR-0008](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md) ·
  [ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md) ·
  [ADR-0010](ADR-0010-use-okf-for-portable-knowledge-only.md) ·
  [ADR-0011](ADR-0011-keep-coding-agent-images-provider-specific.md) ·
  [ADR-0012](ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md) ·
  [ADR-0013](ADR-0013-define-the-runner-adapter-spi.md) ·
  [ADR-0014](ADR-0014-promote-durable-lessons-into-canonical-architecture-and-portable-knowledge.md) ·
  [ADR-0016](ADR-0016-hybrid-admission-assurance-for-prohibited-content.md) ·
  [ADR-0017](ADR-0017-classify-asynchronous-effects-at-runner-boundaries.md) ·
  [ADR-0018](ADR-0018-separate-attempt-durable-fact-and-finalization-identity.md) ·
  [ADR-0020](ADR-0020-place-runner-control-by-workload-class.md) ·
  [ADR-0021](ADR-0021-establish-machine-readable-governance-state.md) ·
  [ADR-0023](ADR-0023-separate-governance-decision-dates-from-git-commit-timestamps.md) ·
  [ADR-0024](ADR-0024-permit-one-atomic-pre-registry-governance-acceptance-bridge.md) ·
  [ADR-0025](ADR-0025-select-home-assistant-credential-strategy.md) ·
  [ADR-0026](ADR-0026-choose-household-openfga-topology.md) ·
  [ADR-0028](ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md) ·
  [ADR-0030](ADR-0030-household-voice-entry-and-shared-device-authority.md)
- [`docs/architecture/unresolved-decisions.md#u2`](../architecture/unresolved-decisions.md#u2) ·
  [`docs/architecture/unresolved-decisions.md#u3`](../architecture/unresolved-decisions.md#u3) ·
  [`docs/architecture/unresolved-decisions.md#u4`](../architecture/unresolved-decisions.md#u4) ·
  [`docs/architecture/identity-and-authorization-flow.md`](../architecture/identity-and-authorization-flow.md) ·
  [`docs/architecture/trust-boundaries.md`](../architecture/trust-boundaries.md) ·
  [`docs/architecture/degraded-mode.md`](../architecture/degraded-mode.md) ·
  [`docs/architecture/local-remote-routing.md`](../architecture/local-remote-routing.md) ·
  [`docs/architecture/runner-model.md`](../architecture/runner-model.md) ·
  [`docs/architecture/system-context.md`](../architecture/system-context.md)
- [`docs/spikes/l6-copilot-cli/SPIKE-05-credential-isolation.md`](../spikes/l6-copilot-cli/SPIKE-05-credential-isolation.md) ·
  [`docs/operations/pi-bootstrap.md`](../operations/pi-bootstrap.md) ·
  [`docs/operations/INDEX.md`](../operations/INDEX.md)
- [`services/control-plane/src/identity/README.md`](../../services/control-plane/src/identity/README.md) ·
  [`token-verifier.ts`](../../services/control-plane/src/identity/token-verifier.ts) ·
  [`principal-normalizer.ts`](../../services/control-plane/src/identity/principal-normalizer.ts) ·
  [`spoofing-guard.ts`](../../services/control-plane/src/identity/spoofing-guard.ts) ·
  [`verified-identity.boundary.ts`](../../services/control-plane/src/identity/verified-identity.boundary.ts) ·
  [`identity.port.ts`](../../services/control-plane/src/identity/identity.port.ts) ·
  [`test-issuer.ts`](../../services/control-plane/src/identity/test-issuer.ts)
- [`services/control-plane/src/garage-api/README.md`](../../services/control-plane/src/garage-api/README.md) ·
  [`services/control-plane/src/energy-api/README.md`](../../services/control-plane/src/energy-api/README.md) ·
  [`agents/implementations/typescript/home-status/README.md`](../../agents/implementations/typescript/home-status/README.md) ·
  [`profiles/household/home-status/v1.1.0.json`](../../profiles/household/home-status/v1.1.0.json)
- [`services/control-plane/src/authorization/household-model.fga`](../../services/control-plane/src/authorization/household-model.fga) ·
  [`household-authorization.port.ts`](../../services/control-plane/src/authorization/household-authorization.port.ts) ·
  [`reference-adapter.ts`](../../services/control-plane/src/authorization/reference-adapter.ts) ·
  [`fixtures.ts`](../../services/control-plane/src/authorization/fixtures.ts)
- [`services/control-plane/src/audit/README.md`](../../services/control-plane/src/audit/README.md) ·
  [`audit-events.ts`](../../services/control-plane/src/audit/audit-events.ts) ·
  [`garage-door-state.service.ts`](../../services/control-plane/src/household-state/garage-door-state.service.ts) ·
  [`architecture.test.ts`](../../services/control-plane/src/architecture.test.ts)
- [`packages/contracts/src/household/principal.ts`](../../packages/contracts/src/household/principal.ts) ·
  [`authorization.ts`](../../packages/contracts/src/household/authorization.ts) ·
  [`degraded-mode.ts`](../../packages/contracts/src/household/degraded-mode.ts) ·
  [`execution-profile.ts`](../../packages/contracts/src/execution-profile/execution-profile.ts) ·
  [`launch-assertion.ts`](../../packages/contracts/src/launch-assertion/launch-assertion.ts) ·
  [`credential-ref.ts`](../../packages/contracts/src/primitives/credential-ref.ts) ·
  [`credential-shape.test.ts`](../../packages/contracts/src/conformance/credential-shape.test.ts) ·
  [`adapter-neutrality.test.ts`](../../packages/contracts/src/conformance/adapter-neutrality.test.ts)
- [`packages/events/src/household-audit-events.ts`](../../packages/events/src/household-audit-events.ts) ·
  [`run-record.ts`](../../packages/events/src/run-record.ts) ·
  [`evidence.ts`](../../packages/events/src/evidence.ts) ·
  [`services/runner-control/src/execution/ports.ts`](../../services/runner-control/src/execution/ports.ts) ·
  [`services/runner-control/src/ports/index.ts`](../../services/runner-control/src/ports/index.ts)
- Standards: RFC 7515 (JWS), RFC 7519 (JWT), RFC 8693 (OAuth 2.0 Token Exchange `act` claim), RFC 9068 (JWT Profile for OAuth 2.0 Access Tokens `at+jwt`), RFC 9457 (Problem Details for HTTP APIs), RFC 9449 (DPoP), RFC 8705 (OAuth 2.0 Mutual-TLS Client Authentication and Certificate-Bound Access Tokens)
- Upstream pinned references: `security-first-platform-architecture` @ `v0.3.0` · `platform-edge` @ `b70894a8` · [`openspec/changes/control-plane-bootstrap/proposal.md`](../../openspec/changes/control-plane-bootstrap/proposal.md)
- Issues: #7 (U2 — this decision) · #8 (U3 — L6 envelope issuer, remains open) · #9 (U4 — placement, addressed by [ADR-0020](ADR-0020-place-runner-control-by-workload-class.md)) · #32 (caller authentication) · #33 (household authorization) · #34 (typed audit events) · #35 / #37 / #38 / #39 (governed garage-state endpoint, `home-status` agent, interactive CLI, and offline qualification)
- [Decision Index](INDEX.md)
