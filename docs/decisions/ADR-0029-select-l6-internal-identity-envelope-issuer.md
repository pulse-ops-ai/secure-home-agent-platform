# ADR-0029: Select the L6 internal identity-envelope issuer

- **Status:** Proposed
- **Date:** 2027-01-02
- **Deciders:** @mikegtech (repository owner) — acceptance is a separate human act
- **Decides:** [U3](../architecture/unresolved-decisions.md#u3) — which service issues the L6 internal identity envelope (GitHub issue #8). **U3 is not resolved while this ADR is `Proposed`.**
- **Depends on:** [ADR-0001](ADR-0001-adopt-security-first-architecture.md) (security-first eight-layer control model, trust zones Z0–Z4, L6-only envelope issuance), [ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md) (hybrid-home profile, Path A / Path B equivalence, Pi-local enforcement), [ADR-0004](ADR-0004-treat-agents-as-clients.md) (agents as clients, distinct `principal_type`, explicit `sub`/`actor` and autonomous separation), [ADR-0005](ADR-0005-separate-capability-authorization-and-safety.md) (three-control separation and chained bound approvals), [ADR-0008](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md) (OpenFGA relationship PDP, payload-free B5 crossing, and §3 cryptographic action-bound approvals), [ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md) (fail-closed degraded posture and five distinct outage modes), [ADR-0012](ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md) (TypeScript/NestJS stack and §5 extraction-ready `services/control-plane` module topology), [ADR-0014](ADR-0014-promote-durable-lessons-into-canonical-architecture-and-portable-knowledge.md) (canonical-home promotion rules), [ADR-0020](ADR-0020-place-runner-control-by-workload-class.md) (workload-class placement of `runner-control`), [ADR-0021](ADR-0021-establish-machine-readable-governance-state.md), [ADR-0023](ADR-0023-separate-governance-decision-dates-from-git-commit-timestamps.md), [ADR-0024](ADR-0024-permit-one-atomic-pre-registry-governance-acceptance-bridge.md), [ADR-0028](ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md) (Stage A standalone Home Assistant Container vs. undeployed Stage B platform runtime boundary)
- **Coordinates cleanly with (does NOT decide or close):** Proposed [ADR-0025](ADR-0025-select-home-assistant-credential-strategy.md) ([U10](../architecture/unresolved-decisions.md#u10) — Home Assistant credential strategy and process-extraction triggers), Proposed [ADR-0026](ADR-0026-choose-household-openfga-topology.md) ([U8](../architecture/unresolved-decisions.md#u8) — dedicated Pi-local household OpenFGA runtime), Proposed [ADR-0027](ADR-0027-select-agent-run-workload-identity.md) ([U2](../architecture/unresolved-decisions.md#u2) — run-scoped agent workload identity; accepting `ADR-0029` supersedes the interim single-process in-memory handoff wording in Proposed `ADR-0027 §4.3` Regime 2, to be reconciled in `ADR-0027` separately without modifying `ADR-0027` here), a separate proposed shared-device voice authorization ADR (governing shared household Voice PE per-satellite service-principal authorization semantics), and open items [U1](../architecture/unresolved-decisions.md#u1) (`BOUNDED` remains `FAIL CLOSED`), [U5](../architecture/unresolved-decisions.md#u5), [U9](../architecture/unresolved-decisions.md#u9), and [U11](../architecture/unresolved-decisions.md#u11). Consult [`governance/STATE.md`](../../governance/STATE.md) or `node scripts/query-governance-state.mjs --json` for live lifecycle and question-resolution state.
- **Supersedes:** none
- **Governance boundary:** Proposed only. Grants no implementation or deployment authority, wires no live issuer or signing key, amends no accepted ADR or frozen schema, resolves no item in [`unresolved-decisions.md`](../architecture/unresolved-decisions.md), and does **not** reuse the permanently expired [ADR-0024](ADR-0024-permit-one-atomic-pre-registry-governance-acceptance-bridge.md) pre-registry acceptance bridge. Acceptance is a separate governed human transition recorded through the live [ADR-0021](ADR-0021-establish-machine-readable-governance-state.md) / [ADR-0023](ADR-0023-separate-governance-decision-dates-from-git-commit-timestamps.md) governance registry (`governance/state.json`).

---

## Context

### 1. The question ([U3](../architecture/unresolved-decisions.md#u3), GitHub issue #8)

[ADR-0001](ADR-0001-adopt-security-first-architecture.md) inherits a strict boundary rule from `security-first-platform-architecture` @ `v0.3.0`: **only L6 mints the internal identity envelope, and every L7 service verifies it.** [ADR-0008 §3](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md) strengthens that contract for household physical safety: the signed envelope must cryptographically bind the authorization permit to the exact action (`action_type`, `resource_id`, canonical `request_digest`, `context_digest`, `sub`/`actor`, `authz_decision_id`, `authz_decision_exp`, `policy_model_version`, `correlation_id`), and L7 / action mediation must verify that binding before executing or dispatching anything physical.

[U3](../architecture/unresolved-decisions.md#u3) and GitHub issue #8 ask the concrete architectural placement and contract question:

> Which service issues the L6 internal identity envelope across local Path B, remote Path A, shared household voice, and agent-run traffic — how are its cryptographic claims, signing-key custody, replay protection, anti-spoofing, and degraded-mode posture defined — and may single-process co-location inside `services/control-plane` skip cryptographic envelope signing and L7 verification?

Until `U3` is settled and implemented under an authorizing task contract, no L7 module can verify a real L6 envelope, and physical actuation (future Issue #21) remains structurally blocked because [ADR-0008 §3](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md) requires bound-approval verification before any device actuation.

### 2. Fixed architectural constraints

Five accepted decisions tightly bound every candidate answer:

1. **Both ingress paths must converge on identical enforcement ([ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md), [`local-remote-routing.md`](../architecture/local-remote-routing.md)).** Local Path B (in-home clients, Home Assistant Voice PE, local household agent runs) enters Pi ingress directly with zero WAN round trip. Remote Path A (remote browsers and mobile clients) traverses `platform-edge` (L1–L5) and Tailscale before terminating at the exact same Pi ingress. `platform-edge` @ `b70894a8` runs L4 audit-only, classifies every subject as `user:<realm>__<sub>`, defers agent detection, and **mints no internal identity envelope** ([ADR-0001](ADR-0001-adopt-security-first-architecture.md)).
2. **Co-location and network position never grant authority ([`trust-boundaries.md`](../architecture/trust-boundaries.md)).** On `home-agent-pi` (Raspberry Pi 5, `8 GiB` RAM, `256 GiB` NVMe, Debian 13 ARM64, Docker Compose), `services/control-plane`, Home Assistant Container, household OpenFGA, and household agent sandboxes share one host. Neither Docker networking nor Tailscale nor co-location inside one process substitutes for verifiable cryptographic evidence.
3. **Cryptographic bound-approval verification is mandatory, never an optional optimization ([ADR-0008 §3](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md), [`identity-and-authorization-flow.md`](../architecture/identity-and-authorization-flow.md)).** [ADR-0008 §3](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md) states verbatim: *"Verification is the action-mediation service's obligation, not an optional optimization."* [`identity-and-authorization-flow.md`](../architecture/identity-and-authorization-flow.md) states verbatim: *"Every L7 service verifies it — signature, audience, expiry, replay. A service that skips verification is a defect, not an optimization."*
4. **Initial single-process modular monolith with zero-rewrite extraction seams ([ADR-0012 §5](ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md)).** `services/control-plane` hosts `pi-api`, `policy-engine`, `action-gateway`, and `automation-service` initially as isolated NestJS modules in one unprivileged process on `home-agent-pi`, with boundaries drawn so extraction into separate OS processes/containers is a deployment change rather than a contract rewrite. `apps/web` is strictly a human-facing frontend; `services/runner-control` is a separate process; Python workers ([ADR-0012 §6](ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md)) may never own envelope minting or verification as an enforcement point.
5. **Explicit degraded-mode fidelity across five distinct outage modes ([ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md), [`degraded-mode.md`](../architecture/degraded-mode.md)).** `wan_down`, `shared_edge_down`, `authz_unreachable`, `idp_unreachable`, and `vps_down` are distinct regimes; sensitive reads, dangerous-direction actions, access mutations, and unimplemented `BOUNDED` operations must fail closed while explicitly naming the unavailable dependency.

### 3. Current repository baseline vs. future U3 requirements

Substantial offline identity, authorization, audit, governed-API, voice-bridge, and Pi host-baseline foundations already exist on `main`. This ADR distinguishes what is **already landed** from what remains **blocked on U3 acceptance and a subsequent implementation task contract**:

| Layer / module | Already landed on `main` | Remaining U3 gap (blocked on ADR-0029 acceptance + authorizing task contract) |
|---|---|---|
| **B3 caller authentication & spoofing guard** ([`services/control-plane/src/identity/`](../../services/control-plane/src/identity/README.md)) | `VerifiedIdentityBoundary`, `LocalAsymmetricTokenVerifier` (`node:crypto` `EdDSA`/`ES256`/`RS256`), `PrincipalNormalizer`, and `spoofing-guard.ts` (which ALREADY rejects `x-identity-envelope`, `x-internal-identity`, `x-actor-*`, `x-principal-*`, `x-platform-edge-*`, `x-secure-home-*` fail-closed even alongside a valid Bearer credential). `AuthenticatedIdentityOutcome` explicitly reserves `envelopeId?: string` and `VerifiedAuthenticatedOutcome` pins `envelopeId?: never` while `U3` is open. Default startup retains `UnconfiguredIdentityBoundary` (`unresolvedDecisions: ['U2', 'U3']`). | Wire the isolated L6 envelope issuer module (`services/control-plane/src/envelope-issuer/`) downstream of B3 authentication and B5 authorization; populate verified `envelopeId` (`jti`) strictly from L6 minting; keep raw caller tokens strictly out of L7 domain services. |
| **B5 household authorization** ([`services/control-plane/src/authorization/`](../../services/control-plane/src/authorization/README.md)) | Canonical offline OpenFGA `schema 1.1` model (`household-model.fga` `1.0.0`), strict payload-free `AuthorizationDecisionRequest`, discriminated `AuthorizationDecision` (`permit` \| `deny` \| `indeterminate`) with `decision_id`, `expires_at`, `policy_model_version`, and optional `bound_action` (`BoundActionDigest` in [`packages/contracts/src/household/authorization.ts`](../../packages/contracts/src/household/authorization.ts)). | Require L6 ingress to pass `action_type`, `resource_id`, canonical `request_digest`, `context_digest`, `decision_id`, `expires_at`, and `policy_model_version` into the signed L6 envelope after a `permit` verdict — never minting an envelope on `deny` or `indeterminate`. |
| **Governed L7 read modules** ([`services/control-plane/src/garage-api/`](../../services/control-plane/src/garage-api/README.md), [`services/control-plane/src/energy-api/`](../../services/control-plane/src/energy-api/README.md)) | Offline governed read pipelines (`GET /v1/garage/doors/{doorId}/state`, `GET /v1/energy/solar/{meterId}/state`) compose B3 authn, Zod validation, topology binding, B5 OpenFGA, state normalization, and typed audit directly inside each module; already declare `authorization.binding_failure` (`ProblemDetails`) and `household.authz.binding_failure` (`HouseholdBindingFailureEvent`). | Refactor L7 domain handlers to require a cryptographically verified L6 internal identity envelope (`InternalIdentityEnvelopeVerifierPort`) carrying bound claims + single-use replay verification, rather than trusting in-process caller/decision objects directly. |
| **Canonical action schema & `action-gateway`** ([`schemas/action/README.md`](../../schemas/action/README.md)) | Action schema, canonicalization fixtures, `policy-engine`, and `action-gateway` are **not yet implemented**. | Author canonical action serialization and digest test vectors in `schemas/action/` before any physical actuation (blocking prerequisite of [ADR-0008 §3](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md)); require `action-gateway` to verify L6 envelopes before any Home Assistant dispatch. |
| **Client & voice surfaces** ([`apps/web/README.md`](../../apps/web/README.md), [`apps/web/src/voice-assist/assist-bridge.ts`](../../apps/web/src/voice-assist/assist-bridge.ts)) | Interactive local text CLI (`@secure-home/web`) and offline loopback `VoiceAssistBridge` (`POST /v1/assist/conversation`, strictly an offline test/demo harness and client library — never a deployable Pi backend daemon per [ADR-0012 §5](ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md)) run with zero `@secure-home/control-plane`, Home Assistant, or OpenFGA coupling; no Next.js BFF is deployed yet. | Keep `apps/web` (including offline `VoiceAssistBridge`) strictly outside L6 envelope minting; route live Stage B Home Assistant `ConversationEntity` requests directly to a `services/control-plane` voice-ingress module at L6 ingress. |
| **Pi host secrets baseline & Stage A/B separation** ([`deploy/pi/README.md`](../../deploy/pi/README.md), [`deploy/home-assistant/README.md`](../../deploy/home-assistant/README.md)) | Standalone Stage A Home Assistant Container (`2026.12.4`) with local Wyoming Whisper/Piper and Voice PE operates under [ADR-0028](ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md); Pi host `noswap` `tmpfs` `/run/secure-home/secrets` baseline (`run-secure-home-secrets.mount`) is landed. **Zero Stage B platform runtime is deployed.** | Stage the dedicated L6 Ed25519 signing key (`0400`) inside a dedicated single-consumer `noswap` `tmpfs` directory `/run/secure-home/secrets/l6-envelope-issuer/` (`0700`) only after `U3` acceptance and Stage B authorization. |

---

## Decision

**Proposed working direction:** Select the **`services/control-plane` L6 ingress module** (`pi-api` L6 ingress boundary on `home-agent-pi`) as the **single authoritative L6 internal identity-envelope issuer** for the entire household platform, and **explicitly REJECT skipping cryptographic envelope signing and L7 verification inside single-process `services/control-plane`.**

While this ADR remains `Proposed`, this is the recommended working direction only: it resolves no unresolved decision, amends no accepted ADR, and grants no implementation or deployment authority.

---

### 1. Selected issuer: `services/control-plane` L6 ingress module (`pi-api` L6 boundary)

1. **One authoritative L6 issuer for every household ingress path:**
   - The isolated L6 ingress module inside [`services/control-plane/`](../../services/control-plane/README.md) (logical `pi-api` L6 boundary on `home-agent-pi`) is the **sole component** permitted to mint internal identity envelopes.
   - All household callers — Path B local interactive humans, Path A remote humans arriving through `platform-edge`, shared household Voice PE requests arriving through Home Assistant `ConversationEntity` → `services/control-plane`'s voice-ingress module (leaving `apps/web/src/voice-assist/` strictly as an offline test/demo harness per [ADR-0012 §5](ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md), never a deployable Pi backend daemon), delegated household agent runs ([ADR-0027](ADR-0027-select-agent-run-workload-identity.md)), and autonomous household agent runs ([ADR-0027](ADR-0027-select-agent-run-workload-identity.md)) — terminate at this single L6 ingress boundary.
   - `apps/web` (human UI, offline `VoiceAssistBridge` harness, and future Next.js BFF), `platform-edge` (remote shared L1–L5), `services/runner-control`, B4 agent sandboxes, Python workers ([ADR-0012 §6](ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md)), and every L7 domain/enforcement module hold **zero** L6 envelope signing keys and **never** mint an internal identity envelope.
2. **Alignment with [ADR-0012 §5](ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md) and Pi 5 resource discipline:**
   - In Stage B read-only slices, `services/control-plane` runs as one unprivileged NestJS/Fastify process on `home-agent-pi` containing isolated modules (`identity` + `envelope-issuer` at L6; `garage-api`, `energy-api`, and future `policy-engine`, `action-gateway`, `automation-service` at L7).
   - Every L6→L7 handoff traverses a typed port carrying the signed compact JWS envelope (`InternalIdentityEnvelope`) and the validated action/request object — never shared mutable request objects and never direct private-key access.
3. **Mandatory process-extraction triggers (aligned with [ADR-0025 §4](ADR-0025-select-home-assistant-credential-strategy.md) and [ADR-0027 §2.1](ADR-0027-select-agent-run-workload-identity.md)):**
   - Co-locating L6 and L7 modules inside one Node.js process is strictly bounded to Stage B read-only slices. Process/container extraction into distinct Linux UIDs MUST be enacted **before crossing any of the following security thresholds**:
     - **Trigger 1 — Physical device actuation (Issue #21 / `action-gateway`):** Before provisioning `svc_platform_ha_actuate` or dispatching any physical Home Assistant command, `action-gateway` MUST be extracted into a dedicated OS process/container under its own Linux UID holding `/run/secrets/ha_actuate_token` and ONLY the **public** L6 verification key bundle — while `services/control-plane` L6 holds the L6 **private** signing key and ZERO Home Assistant actuation credentials. An HTTP-layer RCE in `control-plane` then cannot simultaneously exfiltrate the actuation credential and bypass `action-gateway`, and `action-gateway` enforces [ADR-0008 §3](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md) bound-approval verification across a genuine OS process boundary.
     - **Trigger 2 — Public / remote Path A ingress exposure:** Before enabling internet-reachable Path A traffic through `platform-edge`, evaluate extracting either L6 ingress/envelope-issuer or high-value credential holders (`ha-read-bridge` / `action-gateway`) into separate UIDs so internet-facing HTTP parsing does not share heap memory with long-lived Home Assistant tokens or signing keys.
     - **Trigger 3 — Splitting any L7 module out-of-process (`policy-engine`, `automation-service`, `garage-api`, `energy-api`) or material HTTP attack-surface growth:** Because L6 already mints real Ed25519 JWS envelopes and L7 already performs full cryptographic, audience, expiry, replay, and digest verification from day one, extracting any L7 module into its own container is a **zero-rewrite deployment change** ([ADR-0012 §5](ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md)).

---

### 2. Evaluation and explicit rejection of the single-process "skip crypto" optimization

Because [ADR-0012 §5](ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md) initially co-locates L6 (`pi-api`) and L7 modules inside one `services/control-plane` Node.js process, a natural optimization question arises: *can L6 pass an in-memory TypeScript object (or `AsyncLocalStorage` context) to co-located L7 modules and defer real Ed25519 signing, canonical `request_digest` recomputation, `jti` replay tracking, and L7 cryptographic verification until modules split across containers?*

**Honest evaluation against accepted ADRs: NO. This ADR explicitly REJECTS skipping cryptographic envelope minting and L7 verification inside single-process `services/control-plane`.**

Four decisive grounds require full cryptographic signing and L7 verification even inside a single process:

1. **Accepted normative contracts forbid skipping verification.** [ADR-0008 §3](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md) is accepted and immutable: *"Verification is the action-mediation service's obligation, not an optional optimization."* [`docs/architecture/identity-and-authorization-flow.md`](../architecture/identity-and-authorization-flow.md) reinforces this without exception: *"Every L7 service verifies it — signature, audience, expiry, replay. A service that skips verification is a defect, not an optimization."* A `Proposed` ADR cannot quietly waive an accepted security invariant; doing so would require explicitly superseding [ADR-0008 §3](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md), which this ADR refuses to weaken.
2. **Skipping crypto breaks [ADR-0012 §5](ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md)'s zero-rewrite extraction invariant.** If Stage B code passes trusted TypeScript objects instead of signed envelopes, then canonicalization (`request_digest`), key-rotation overlap, `jti` replay persistence, `authz_decision_exp` enforcement, and `authorization.binding_failure` alerting remain dead, untested code until the highest-risk milestone (physical actuation or multi-container extraction). Testing the exact cryptographic contract on every Stage B read request proves extraction parity continuously.
3. **Intra-process integrity and bug containment.** Even before process extraction, a single-process modular monolith contains HTTP middleware, pipes, guards, interceptors, and orchestration code. Recomputing canonical `request_digest`, `action_type`, `resource_id`, and `context_digest` inside L7 catches any accidental or malicious request mutation between B5 authorization and L7 execution — closing the exact substitution class [ADR-0008 §3](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md) targets.
4. **Negligible runtime cost on Pi 5.** Using Node 24's built-in `node:crypto` (zero external crypto packages, zero network hops, zero database queries), one Ed25519 sign + verify pair costs **~0.1–0.2 ms** on Raspberry Pi 5 ARM64 — orders of magnitude smaller than local OpenFGA HTTP evaluation or Home Assistant state transport.

**Coordination note with Proposed [ADR-0027](ADR-0027-select-agent-run-workload-identity.md) §4.3 (Regime 2):** Proposed `ADR-0027 §4.3` contained interim wording describing an in-process single-process handoff while `U3` remained open. Accepting `ADR-0029` supersedes that interim Regime 2 wording so that every Stage B single-process L6→L7 handoff carries a real signed `sechome-envelope+jwt` verified cryptographically by L7; `ADR-0027` will be reconciled cleanly in its own change (without mutating `ADR-0027` here).

#### What Stage B single-process co-location DOES save vs. what it NEVER skips

| Stage B single-process co-location **DOES save** | Stage B single-process co-location **NEVER skips** |
|---|---|
| One extra Docker container and Node.js V8 heap (~60–120 MiB RAM saved on the 8 GiB Raspberry Pi 5) | B3 asymmetric caller token verification (`LocalAsymmetricTokenVerifier`) and unconditional spoofing-header rejection (`spoofing-guard.ts`) |
| Extra inter-container loopback/TCP HTTP framing, TLS/UDS socket plumbing, and extra service-discovery wiring between L6 and Stage B read-only L7 modules | B5 payload-free household OpenFGA evaluation (`HouseholdAuthorizationPort`) before minting any envelope |
| Extra container health-check, restart-ordering, and deployment-unit orchestration during initial Stage B read-only slices | Isolated private-key custody (`EnvelopeSigningKeyBox` private `#signingKey` slot inaccessible to L7 modules) |
| — | Real Ed25519 compact JWS minting (`typ: "sechome-envelope+jwt"`) with single-target `aud`, short `exp`, single-use `jti`, and all [ADR-0008 §3](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md) bound-approval claims |
| — | Full L7 cryptographic verification against L6's public key bundle ONLY: signature, `typ`, `iss`, `aud`, `exp`, durable single-use `jti` replay check, `sub`/`acting`, `action_type`, `resource_id`, recomputed canonical `request_digest`, `context_digest`, `authz_decision_id`, `authz_decision_exp`, and `policy_model_version` |
| — | Distinct `authorization.binding_failure` (`HTTP 403`) + `household.authz.binding_failure` intrusion-signal audit & alerting on any binding or replay mismatch |

---

### 3. Authoritative minting boundary and caller anti-spoofing

1. **Single minting choke point:** Only `services/control-plane/src/envelope-issuer/` (`InternalIdentityEnvelopeIssuerPort`) may sign an L6 envelope, and ONLY after:
   - Step 1 (B3): caller anti-spoofing check, Bearer extraction, asymmetric JWS verification, and canonical `HouseholdPrincipal` normalization (`sub`, `principal_type`, `acting`, and verified `agent_provenance` if `agent`) succeed;
   - Step 2 (Validation & Topology): Zod input validation and canonical resource resolution (`PlatformResourceId`, `HouseholdResourceRef`) succeed without leaking unauthorized resource existence;
   - Step 3 (B5): live household OpenFGA evaluation returns explicit `verdict: "permit"` with non-expired `expires_at` and pinned `policy_model_version`.
   - On `deny` or `indeterminate`, **zero L6 envelope is minted.**
2. **Defense-in-depth caller anti-spoofing (fail-closed rejection, never silent acceptance):**
   - **L2 perimeter (Pi Traefik):** Strips untrusted client-supplied internal headers before forwarding into the internal network as outer defense in depth.
   - **L6 ingress (`services/control-plane/src/identity/spoofing-guard.ts`):** Unconditionally inspects raw wire headers (`IncomingMessage.rawHeaders`) and **rejects fail-closed (`HTTP 401 authentication.invalid`, `SPOOFED_IDENTITY_HEADER`)** if ANY request carries `x-identity-envelope`, `x-internal-identity`, `x-actor-*`, `x-principal-*`, `x-platform-edge-*`, `x-secure-home-*`, `x-forwarded-user`, `x-auth-request-*`, `x-authenticated-*`, `x-run-id`, `x-agent-id`, or `x-agent-profile-id` — **even when accompanied by a valid `Authorization: Bearer` token.** Callers can NEVER self-assert `sub`, `actor`, `principal_type`, `authz_decision_id`, `run_id`, or bound action claims.
   - **Future Path A origin provenance rule:** When remote Path A through `platform-edge` is later activated and origin provenance is cryptographically proven (tracked in [`trust-boundaries.md`](../architecture/trust-boundaries.md)), at most an explicit allowlisted correlation header may be accepted from the verified edge origin; **even provenance-verified `x-platform-edge-*` headers NEVER supply `sub`, `actor`, `principal_type`, `authz_decision_id`, or an internal identity envelope.**
3. **Never crosses the edge boundary outward:** An internal identity envelope is strictly internal to L6→L7. It MUST NEVER appear in HTTP responses, RFC 9457 `ProblemDetails`, structured logs (`@secure-home/logging`), durable audit events (`@secure-home/events`), `apps/web` browser/CLI state, or B4 agent sandboxes.

---

### 4. Signed internal identity-envelope claim contract

Every internal identity envelope is an RFC 7515 / RFC 7519 compact JWS signed by L6 using Node 24's built-in `node:crypto` (zero external JWS/JWT libraries required).

#### 4.1 JOSE protected header

| Header | Required? | Canonical Value / Rule | Security Enforcement |
|---|---|---|---|
| `alg` | **Mandatory** | `"EdDSA"` (primary, Ed25519) or `"ES256"` (secondary, P-256 IEEE P1363) | Strictly asymmetric; `alg: "none"`, `HS*`, `RS*`, embedded key headers (`jwk`, `jku`, `x5u`, `x5c`, `x5t`, `x5t#S256`), `crit`, `b64`, `zip`, duplicate JSON keys, and prototype keys (`__proto__`, `constructor`, `prototype`) fail closed — matching [`token-verifier.ts`](../../services/control-plane/src/identity/token-verifier.ts) hardening. |
| `typ` | **Mandatory** | `"sechome-envelope+jwt"` | **Strictly disjoint** from [ADR-0027](ADR-0027-select-agent-run-workload-identity.md)'s `"at+jwt"` and Keycloak's `"JWT"`/`"at+jwt"`. Prevents cross-protocol token-type confusion: an L3 caller or workload token can never validate as an L6 envelope, and an L6 envelope can never validate as an L3 caller credential. |
| `kid` | **Mandatory** | Pinned key ID in dedicated namespace (e.g., `"pi-l6-env-202701-01"`) | Exact match against L7's L6-only public key bundle with strict `alg`/`kid` binding; strictly disjoint from [ADR-0027](ADR-0027-select-agent-run-workload-identity.md)'s `"pi-wl-*"` and Keycloak `kid` namespaces. |

#### 4.2 Signed payload claims

| Claim | Required? | Canonical Value / Format | Security Enforcement & Binding Rule |
|---|---|---|---|
| `iss` | **Mandatory** | Dedicated L6 issuer URI (e.g., `"https://l6-envelope-issuer.pi.secure-home.internal"`) | Strictly distinct from external Keycloak realm URI and [ADR-0027](ADR-0027-select-agent-run-workload-identity.md)'s workload-issuer URI. |
| `aud` | **Mandatory** | **Single** exact target L7 module/service audience string (e.g., `"l7:garage-api"`, `"l7:energy-api"`, `"l7:policy-engine"`, `"l7:action-gateway"`, `"l7:automation-service"`, `"l7:vps-data-boundary"`) | **Never wildcard, never an array of multiple L7 modules.** Prevents cross-module replay (presenting an envelope minted for `l7:garage-api` to `l7:action-gateway`). |
| `jti` | **Mandatory** | Single-use UUIDv4 (`"env-<uuidv4>"`) | Atomically recorded in the durable Pi-local `(aud, jti)` replay store on first L7 verification; any second presentation triggers `authorization.binding_failure`. |
| `iat`, `nbf`, `exp` | **Mandatory** | Numeric Unix seconds; `nbf <= iat < exp` | Strict short TTL ceilings: **`<= 15 s`** for actuation / mutating / `action-gateway` envelopes; **`<= 30 s`** for governed read envelopes (`garage-api`, `energy-api`, sensitive reads). **Hard clamping:** `exp <= min(iat + MAX_ENVELOPE_TTL[tier], authz_decision_exp, caller_token_exp)`. Max verification clock skew: **`<= 2 s`** on Pi-local L6→L7 (`<= 5 s` hard cap when crossing to B7 VPS data boundary). |
| `sub` | **Mandatory** | Canonical `PrincipalSub` (`"user:*"`, `"service:*"`, `"agent:*"`) | Matches `@secure-home/contracts` `HouseholdPrincipal.sub` verified at B3. |
| `principal_type` | **Mandatory** | `"user"` \| `"service"` \| `"agent"` | Derived strictly from B3 trusted-client policy ([ADR-0004](ADR-0004-treat-agents-as-clients.md)); never caller-asserted. |
| `acting` | **Mandatory** | Discriminated object `{ "kind": "delegated", "sub": "user:<id>" }` OR `{ "kind": "autonomous" }` | Exact canonical representation of [ADR-0004 §5–§6](ADR-0004-treat-agents-as-clients.md) / [ADR-0008 §3](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md) `actor` attribution matching `@secure-home/contracts` `ActingContext`. Absence of a delegating human is always explicit (`{ "kind": "autonomous" }`), never omitted/empty/null; flat `actor` claim is forbidden to prevent dual-claim drift. |
| `agent_provenance` | **Mandatory iff `principal_type === "agent"`** (forbidden otherwise) | `{ "run_id": "<RunId>", "profile": { "name": "<ProfileRef.name>", "version": "<SemVer>", "digest": "sha256:<64-hex>" } }` | Copied verbatim from verified [ADR-0027](ADR-0027-select-agent-run-workload-identity.md) workload JWS claims (never from headers); binds every L7 execution and durable audit record to the exact run and immutable profile digest. |
| `action_type` | **Mandatory** | Dotted `ActionCapability` including physical direction (e.g., `"household.garage.read"`, `"household.garage.close"`, `"household.lock.unlock"`) | Prevents direction/operation substitution (e.g., swapping `close` for `open`). |
| `resource_id` | **Mandatory** | Fully-qualified canonical `PlatformResourceId` (e.g., `"door:garage-main"`, `"lock:front-door"`) | Prevents resource substitution (swapping back door for front door). Raw Home Assistant entity IDs are strictly prohibited. |
| `request_digest` | **Mandatory** | `"sha256:<64-hex>"` over the schema-defined canonical form of the exact approved action/request parameters | Computed via deterministic domain-separated canonicalization (`"sechome-req-v1\n"` + RFC 8785 JCS / [`schemas/action/`](../../schemas/action/README.md) canonical form, never serializer defaults). Recomputed by L7 from the exact action/request in hand and compared in constant time. |
| `context_digest` | **Mandatory** | `"sha256:<64-hex>"` over the canonical evaluation context the authorization decision relied on | Computed over canonicalized `{ home_id, area_id, capability_class, sensitivity, evaluation_context }` with explicit domain prefix (`"sechome-ctx-v1\n"`). Prevents replaying an approval under altered context. |
| `authz_decision_id` | **Mandatory** | Exact `AuthorizationDecision.decision_id` from B5 OpenFGA | Joins L7 execution and audit directly to the B5 decision record. |
| `authz_decision_exp` | **Mandatory** | Integer Unix seconds computed strictly via `Math.floor(Date.parse(AuthorizationDecision.expires_at) / 1000)` (never `Math.round` or `Math.ceil`, so sub-second truncation never extends validity) | Verified independently by L7 with strict inequality (`now < authz_decision_exp`); prevents using a stale authorization decision inside a fresh envelope. |
| `policy_model_version` | **Mandatory** | Exact SemVer string (e.g., `"1.0.0"`) from B5 OpenFGA | Verified by L7 against its configured active policy model version; prevents acting on a decision rendered under a superseded model. |
| `safety_verdict_id` | **Mandatory iff `aud === "l7:action-gateway"`** (future actuation) | Unique `CorrelationId` of the deterministic `policy-engine` approval verdict | Joins physical dispatch in `action-gateway` to both B5 authorization and deterministic [ADR-0005](ADR-0005-separate-capability-authorization-and-safety.md) safety evaluation (never substitutes for bound approval). |
| `correlation_id` | **Mandatory** | End-to-end `CorrelationId` | Joins edge, L6, B5, L7, safety policy, action mediation, and durable audit. |
| `request_id` | **Mandatory** | Per-request `CorrelationId` | Unique single-request audit identifier. |
| `causation_id` | **Optional** (mandatory when `principal_type === "agent"`) | Preceding event/request `CorrelationId` | Preserves causal trace chaining across `@secure-home/events`. |

#### 4.3 Multi-hop orchestration rule (preserving single-use `jti` and single-target `aud`)

To enforce **both** strict single-target `aud` (never wildcard) **and** strict single-use `jti` across multi-stage actuation flows (`L6 → policy-engine → action-gateway`):

1. **Single-stage governed reads (`garage-api`, `energy-api`):** L6 mints ONE envelope with `aud: "l7:garage-api"` (or `"l7:energy-api"`), `exp <= min(iat + 30s, authz_decision_exp, caller_token_exp)`. The target module verifies and consumes `(aud, jti)` once.
2. **Multi-stage future actuation (`policy-engine` → `action-gateway`):** L6 holds the validated canonical action and:
   - First mints a single-use envelope with `aud: "l7:policy-engine"` (`exp <= min(iat + 15s, authz_decision_exp, caller_token_exp)`). `policy-engine` verifies the envelope, consumes its `jti`, evaluates deterministic offline safety bounds ([ADR-0005](ADR-0005-separate-capability-authorization-and-safety.md)), and returns an approved verdict carrying `safety_verdict_id` (or denies and stops).
   - ONLY after deterministic safety policy approves does L6 verify `now < authz_decision_exp` and mint a **fresh, dedicated single-use** envelope with `aud: "l7:action-gateway"`, a new `jti`, the exact same bound `(action_type, resource_id, request_digest, context_digest, authz_decision_id, authz_decision_exp, policy_model_version)`, plus `safety_verdict_id` (still strictly clamped `<= min(iat + 15s, authz_decision_exp, caller_token_exp)`). `action-gateway` verifies every bound claim, recomputes `request_digest` from the exact Home Assistant command it is about to dispatch, consumes its `jti`, and dispatches.
3. Neither `policy-engine` nor `action-gateway` ever shares or forwards a single bearer envelope, and `policy-engine` holds zero L6 signing key.

---

### 5. Signing-key custody, isolation, and rotation

1. **Strict key separation:** The L6 envelope signing key pair is a dedicated Ed25519 key pair strictly disjoint from:
   - [ADR-0027](ADR-0027-select-agent-run-workload-identity.md)'s Pi-local workload-identity Ed25519 signing key (`pi-wl-*`);
   - [ADR-0025](ADR-0025-select-home-assistant-credential-strategy.md)'s Home Assistant LLATs (`ha_read_token`, future `ha_actuate_token`);
   - External Keycloak realm signing keys; and
   - Off-Pi backup `age` keys ([ADR-0026](ADR-0026-choose-household-openfga-topology.md)).
2. **Host staging and OS file custody (`noswap` `tmpfs` directory mount, never `process.env`, never single-file bind mount):**
   - Staged on `home-agent-pi` inside a **dedicated single-consumer `noswap` `tmpfs` directory** `/run/secure-home/secrets/l6-envelope-issuer/` (`mode=0700`, owned by the unprivileged `control-plane` UID/GID on [`deploy/pi/run-secure-home-secrets.mount`](../../deploy/pi/run-secure-home-secrets.mount)), containing `l6_envelope_signing_key` with exact POSIX mode `0400`.
   - The directory `/run/secure-home/secrets/l6-envelope-issuer/` is mounted read-only **as a directory** into `services/control-plane` (L6 issuer ONLY) at `/run/secrets/l6-envelope-issuer/` — **never** as a single-file bind mount. On Linux VFS, a single-file bind mount pins the original inode so a host-side atomic `rename(2)` replaces the host directory entry without becoming visible inside the container until restart; mounting the single-consumer `0700` directory read-only ensures atomic `rename(2)` live rotation is immediately visible to `reload()` with zero container restart while keeping the L6 key directory isolated from all other consumers (including extracted L7 containers under Trigger 1).
   - `services/control-plane` receives **only the file path** via `CONTROL_PLANE_L6_ENVELOPE_SIGNING_KEY_FILE` (pointing to `/run/secrets/l6-envelope-issuer/l6_envelope_signing_key`). Raw private key environment variables (such as `CONTROL_PLANE_L6_ENVELOPE_SIGNING_KEY`) MUST be rejected at boot by `parseControlPlaneConfig()` — directly upholding [`SPIKE-05`](../spikes/l6-copilot-cli/SPIKE-05-credential-isolation.md)'s `/proc/<pid>/environ` exposure finding (`E3` in [ADR-0020](ADR-0020-place-runner-control-by-workload-class.md)).
   - **Hardened file-custody verification (matching landed [`file-token-provider.ts`](../../services/control-plane/src/home-assistant/file-token-provider.ts)):** On startup and on every explicit `reload()`, the key loader MUST execute `lstat` (rejecting symlinks and non-regular files), open with `O_RDONLY | O_NOFOLLOW | O_NONBLOCK` (rejecting symlinks and FIFOs), re-verify via `fstat(fd)` on the open descriptor (closing TOCTOU races) that the descriptor is a regular non-symlink file with **exact POSIX mode `0400`** (`(mode & 0o7777) === 0o400`, rejecting owner-writable `0600`, execute, group/world, and setuid/setgid/sticky bits) and **exact expected service UID and GID**, perform a bounded read into a zero-initialized `Buffer.alloc(...)` explicitly zeroed (`buffer.fill(0)`) in `finally`, and fail closed on any error (clearing any cached key box on failed `reload()` and NEVER auto-generating an ephemeral fallback key in production).
   - Operator vault custody follows [`docs/operations/pi-deployment-baseline.md`](../operations/pi-deployment-baseline.md) §5: **1Password** primary (`op` CLI from an operator workstation over Tailscale SSH or local LAN console), with optional Bitwarden (`bws`) or offline Pi local key generation during WAN outages. Zero vault SDKs or vault service tokens ever reside on the Pi.
3. **In-memory private-key custody & L7 confinement:**
   - Inside `services/control-plane/src/envelope-issuer/`, the parsed Ed25519 private `KeyObject` is held strictly inside a frozen, redacting `EnvelopeSigningKeyBox` (private ES `#signingKey` slot, `Object.freeze(this)`, returning `"[REDACTED]"` from `toString()`, `toJSON()`, `[Symbol.toPrimitive]()`, and custom `util.inspect` — mirroring `HomeAssistantCredentialBox` in [ADR-0025](ADR-0025-select-home-assistant-credential-strategy.md)).
   - L7 modules (`garage-api`, `energy-api`, `policy-engine`, `action-gateway`, `automation-service`) receive ONLY the immutable **public-key verification bundle** (`EnvelopeVerifierKeyBundle`), enforced mechanically by [`services/control-plane/src/architecture.test.ts`](../../services/control-plane/src/architecture.test.ts).
   - Once Trigger 1 extracts `action-gateway` into a separate container/UID, `/run/secrets/l6-envelope-issuer/` is mounted ONLY into the L6 issuer container — never into `action-gateway`, `runner-control`, B4 sandboxes, `apps/web`, or `services/workers/*`.
4. **Planned 3-phase overlap rotation and emergency compromise rotation:**
   - **Cadence:** **30-day** recommended rotation (**90-day** hard ceiling); monotonic `kid` naming (`pi-l6-env-YYYYMM-NN`).
   - **Zero-downtime 3-phase overlap (total overlap window <= 45 seconds):**
     1. **Publish public key (`t0`):** Load `kid_new` public key into all L7 verifier bundles alongside `kid_old`. L6 continues signing with `kid_old`. Confirm healthy verifier reload.
     2. **Cutover signing key (`t1`):** Atomically stage `kid_new` private key inside `/run/secure-home/secrets/l6-envelope-issuer/` (write temp file in the same `tmpfs` directory → `chown` to `control-plane` UID/GID → `chmod 0400` → `fsync` → atomic `rename(2)` over `l6_envelope_signing_key`) and trigger `EnvelopeSigningKeyBox.reload()` (immediately visible via the read-only directory mount with zero container restart). New requests receive `kid_new`; in-flight envelopes on `kid_old` drain naturally within `<= MAX_ENVELOPE_TTL + MAX_CLOCK_SKEW` (`<= 35 s`).
     3. **Retire old key (`t2 >= t1 + MAX_ENVELOPE_TTL + MAX_CLOCK_SKEW`):** Remove `kid_old` from all L7 verifier bundles, zero/shred superseded private key material, and emit a key-rotation audit event.
   - **Emergency compromise rotation:** Immediately strip the compromised `kid` from all L7 verifier bundles (halting acceptance of every forged or in-flight envelope under that `kid` within milliseconds without disrupting human Keycloak sessions), stage `kid_emergency`, cut over signing, advance replay-store key epoch, and trigger incident containment.

---

### 6. Replay detection and binding-failure intrusion alerting

1. **Bounded durable Pi-local single-use `jti` replay store:**
   - **Atomic pre-execution commit (`fsync`):** Every L7 verifier MUST perform an **atomic, concurrency-serialized** check-and-durable-commit (`fsync` to the Pi-local NVMe WAL/append-only replay ledger) of `(aud, jti, exp)` **strictly BEFORE executing ANY domain read, safety evaluation, or physical dispatch** — never after execution or "before L7 returns". Two concurrent requests presenting the same envelope serialize on `(aud, jti)` so at most one executes, and a crash immediately after dispatch can never permit a post-restart replay.
   - **Retention with NTP clock-step safety margin:** Entries are retained until **`exp + clock_skew_seconds + compaction_safety_margin`** (recommended `compaction_safety_margin = 60 s`, total retention `<= ~95 s`) and pruned automatically thereafter, defending against small backward NTP (`systemd-timesyncd`) clock steps while keeping active WAL size well under `1 MiB` even under sustained burst load.
   - **Restart durability & per-UID WAL isolation on extraction:** Matching [ADR-0027 §2.4](ADR-0027-select-agent-run-workload-identity.md)'s revocation durability hygiene, the WAL is reloaded at startup before serving L7 requests. Once Trigger 1 or Trigger 2 extracts L7 services under separate Linux UIDs, **each extracted L7 deployment unit owns its own UID-isolated `0700` directory and `0600` replay WAL file** — never sharing one writable WAL file across distinct UIDs (cleanly partitioned 1-to-1 by each service's single-target `aud`).
   - **Replay-store fault posture:** If the replay store is unwritable, unreadable, or corrupt, L7 verification **fails closed immediately** (`HTTP 503 degraded.dependency_unavailable`, `unavailable_dependency: "envelope-replay-store"`), never skipping replay verification.
2. **Mandatory 10-step L7 verification checklist (executed on EVERY L7 request):**
   1. Parse compact JWS strictly (reject `alg: "none"`, `HS*`, embedded key headers, duplicate JSON keys, prototype keys, oversized inputs); assert `typ === "sechome-envelope+jwt"`.
   2. Verify Ed25519 (or ES256) signature against L7's L6-only public key bundle for exact pinned `(kid, alg)`.
   3. Verify `iss` equals the configured L6 envelope issuer URI and `aud` equals **this exact L7 module's audience** (never wildcard).
   4. Verify `nbf <= now + skew`, `iat <= now + skew`, strict expiry **`now < exp + skew`**, and `exp - iat <= MAX_ENVELOPE_TTL[tier]`.
   5. Atomically, under concurrency serialization, check-and-durably-commit (`fsync`) `(aud, jti, exp)` in the Pi-local replay WAL **strictly before** any domain read, safety evaluation, or physical dispatch; reject any duplicate as replay.
   6. Verify `sub`, `principal_type`, `acting` (and `agent_provenance` iff `agent`) match the request attribution context with zero conflict.
   7. Verify `action_type` and `resource_id` match the exact operation (including direction) and canonical `PlatformResourceId` in hand.
   8. **Recompute** canonical `request_digest` from the exact validated action/request parameters about to execute and compare against bound `request_digest` using constant-time `crypto.timingSafeEqual`.
   9. **Recompute** canonical `context_digest` (`"sechome-ctx-v1\n"` + canonical JSON) directly from L7's own authoritative canonical resource and policy metadata (`home_id`, `area_id`, `capability_class`, `sensitivity`) plus the active evaluation context (never trusting caller- or transport-supplied context metadata) and compare against bound `context_digest` using constant-time `crypto.timingSafeEqual`.
   10. Verify strict decision expiry **`now < authz_decision_exp`** (independent of envelope `exp`, matching §4.3, `garage-api.test.ts` `N2a`, and `household-model.fga` `requested_at < expires_at`) and confirm `policy_model_version` matches L7's active expected policy model version (plus `safety_verdict_id` presence when `aud === "l7:action-gateway"`).
3. **Distinct intrusion-signal auditing and alerting ([ADR-0008 §3](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md)):**
   - Any failure on steps 1–10 — including malformed envelope, invalid signature, wrong `aud`, replay (`jti` reuse), `sub`/`acting` mismatch, `action_type` mismatch, `resource_id` mismatch, recomputed `request_digest` mismatch, recomputed `context_digest` mismatch, expired `authz_decision_exp`, or superseded `policy_model_version` — MUST:
     - Refuse execution immediately with `HTTP 403` RFC 9457 `ProblemDetails` (`code: "authorization.binding_failure"`, `deciding_control: "authorization"`),
     - Emit the dedicated `@secure-home/events` `household.authz.binding_failure` (`outcome: "binding_failure"`) durable audit event naming exact `mismatch_kind`, `observed_action`, `observed_resource_id`, `correlation_id`, `request_id`, and — ONLY when signature verification succeeded — verified `decision_id`, `expected_action`, `expected_resource_id`, `policy_model_version`, and `principal` (**NEVER collapsed into ordinary `authorization.denied` (`household.authz.decided` `outcome: "denied"`)**), and
     - Trigger high-priority operational intrusion alerting. An ordinary denial is healthy policy enforcement; a binding failure means an internal component or transport path is forging, replaying, or rewriting requests between authorization and execution.
   - **Pre-signature failure contract evolution (`HouseholdBindingFailureEvent`):** Landed [`packages/events/src/household-audit-events.ts`](../../packages/events/src/household-audit-events.ts) `BindingMismatchKind` currently enumerates `action_type | resource_id | request_digest | context_digest | decision_expired | policy_model_version` and requires `decision_id`, `expected_action`, `expected_resource_id`, and `principal`. Post-acceptance U3 implementation SHALL evolve `HouseholdBindingFailureEvent` in a versioned schema bump so that: (a) `BindingMismatchKind` additionally distinguishes `replay_detected`, `principal_mismatch`, `audience_mismatch`, `signature_invalid`, and `malformed_envelope`; and (b) when verification fails **before** cryptographic signature verification (`signature_invalid` or `malformed_envelope`), envelope-derived fields (`decision_id`, `expected_action`, `expected_resource_id`, `policy_model_version`) are optional/omitted and `principal` records an explicit unverified/unknown marker rather than trusting unverified attacker-controlled JWS payload claims — preventing both Zod schema-validation crashes and forged audit attribution!

---

### 7. Local Path B vs. Remote Path A equivalence ([ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md))

| Property | Path B — Local household path | Path A — Remote/public path |
|---|---|---|
| **Network path** | In-home client / HA Voice / local agent → LAN or tailnet → Pi Traefik (L2) → `services/control-plane` L6 ingress | Remote browser/mobile → public internet → shared `platform-edge` (L1–L5) → tailnet → Pi Traefik (L2) → `services/control-plane` L6 ingress |
| **Shared edge role** | Not traversed | Coarse L1–L5 defense in depth only (**L4 audit-only today**; **NEVER** mints an L6 envelope; **NEVER** replaces household authorization) |
| **B3 token verification & anti-spoofing** | Executed by `services/control-plane` L6 ingress (`LocalAsymmetricTokenVerifier` + `spoofing-guard.ts`) | **Identical** — `services/control-plane` re-verifies caller token locally and rejects spoofed identity headers |
| **B5 household authorization** | Executed against Pi-local household OpenFGA ([ADR-0026](ADR-0026-choose-household-openfga-topology.md)) | **Identical** — exact same Pi-local household OpenFGA runtime, model pin, and tuples |
| **L6 envelope issuer** | **`services/control-plane` L6 ingress module** | **Identical — `services/control-plane` L6 ingress module** |
| **L7 verification, safety policy, & audit** | Identical Ed25519 envelope verification, `jti` replay store, bound-approval digest check, safety policy, and `HouseholdAuditEvent` chain | **Identical** |

**Equivalence invariant:** Path A adds coarse edge controls strictly in front of Pi ingress and substitutes for **nothing** inside the house. Because both paths converge on the single L6 envelope issuer before entering any L7 module, a policy or binding change automatically governs both paths simultaneously.

---

### 8. End-to-end interaction flows (all five caller topologies)

#### Flow 1 — Local Path B interactive human request

```mermaid
sequenceDiagram
    autonumber
    actor Human as In-Home Human Client
    participant Traefik as Pi Traefik L2
    participant L6 as Control-Plane L6 Ingress
    participant PDP as Pi Household OpenFGA B5
    participant L7 as L7 Domain Module / Action Gateway
    participant Audit as Household Audit Sink

    Human->>Traefik: HTTPS Request + Bearer Keycloak JWT (Path B LAN/Tailnet)
    Traefik->>L6: Strip untrusted edge headers + forward request
    L6->>L6: Reject spoofed headers + verify JWT offline (JWKS) + normalize user:*
    L6->>Audit: Emit household.authn.succeeded (correlation_id, request_id)
    L6->>L6: Zod validate input + resolve canonical PlatformResourceId + compute request_digest and context_digest
    L6->>PDP: Payload-free AuthorizationDecisionRequest (user:*, action, resource, context_digest)
    PDP-->>L6: permit (decision_id, expires_at, policy_model_version)
    L6->>Audit: Emit household.authz.decided (permitted, decision_id)
    L6->>L6: Mint Ed25519 sechome-envelope+jwt (aud=l7:target, single-use jti, exp clamped <= decision_exp, bound claims)
    L6->>L7: Invoke typed L7 port with signed envelope + validated request
    L7->>L7: Verify Ed25519 sig, typ, iss, aud, exp, durable jti replay, sub/acting, recomputed request_digest, decision_exp, model_version
    L7->>Audit: Emit household.state.read (or action outcome) joined by correlation_id + decision_id
    L7-->>L6: Canonical response (envelope stripped, never returned)
    L6-->>Human: HTTP 200 canonical response
```

#### Flow 2 — Remote Path A human request (through shared platform edge)

```mermaid
sequenceDiagram
    autonumber
    actor Remote as Remote Human Client
    participant Edge as Shared Platform Edge L1-L5
    participant Traefik as Pi Traefik L2
    participant L6 as Control-Plane L6 Ingress
    participant PDP as Pi Household OpenFGA B5
    participant L7 as L7 Domain Module
    participant Audit as Household Audit Sink

    Remote->>Edge: HTTPS Request + Bearer Keycloak JWT (Path A Public Internet)
    Edge->>Edge: Coarse L1-L5 check (L4 audit-only today; mints NO household envelope)
    Edge->>Traefik: Forward over Tailscale tailnet (transport reachability only)
    Traefik->>L6: Forward to Pi control-plane ingress
    L6->>L6: Reject spoofed identity headers + locally re-verify Keycloak JWT (never trusts edge assertions as authority)
    L6->>Audit: Emit household.authn.succeeded
    L6->>PDP: Payload-free household OpenFGA Check (identical to Path B)
    PDP-->>L6: permit (decision_id, expires_at, policy_model_version)
    L6->>Audit: Emit household.authz.decided (permitted)
    L6->>L6: Mint Ed25519 sechome-envelope+jwt (identical Path B claim contract + single-use jti)
    L6->>L7: Invoke typed L7 port with signed envelope + validated request
    L7->>L7: Full Ed25519 + replay + recomputed request_digest + decision_exp verification
    L7->>Audit: Emit household.state.read joined by correlation_id
    L7-->>L6: Canonical response (zero internal envelope bytes)
    L6-->>Remote: HTTP 200 via Traefik and Shared Edge
```

#### Flow 3 — Shared household Voice PE request

Shared household voice hardware (`Voice Preview Edition`) routes from Home Assistant `ConversationEntity` directly to **`services/control-plane`'s voice-ingress module** (leaving `apps/web/src/voice-assist/` strictly as an offline test/demo harness and client library per [ADR-0012 §5](ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md), never a deployable Pi backend daemon). Each registered Voice PE satellite authenticates as its own **per-satellite scoped non-human service principal** (`sub: "service:voice-satellite:<canonical_id>"`, `principal_type: "service"`, `acting: { kind: "autonomous" }`) with **zero fabricated human `user:*` attribution** and no collapsed single `service:voice-assist` identity (wake word, microphone, satellite ID, and area hint never grant human identity). `services/control-plane` returns **sanitized spoken text only** (`tts.status: "skipped"`), and Home Assistant Container invokes loopback `wyoming-piper` (`127.0.0.1:10200`) and streams WAV playback to Voice PE over `8123/tcp` (matching accepted [ADR-0028](ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md) §4.10 with zero duplicate TTS synthesis). Detailed shared-device voice authorization policy is governed separately by a separate proposed shared-device voice authorization ADR; this flow defines how L6 envelope issuance and L7 verification treat the authenticated per-satellite service principal.

```mermaid
sequenceDiagram
    autonumber
    actor Speaker as Household Voice PE Satellite
    participant HA as HA Assist / ConversationEntity
    participant VoiceIng as Control-Plane Voice Ingress
    participant L6 as Control-Plane L6 Ingress
    participant PDP as Pi Household OpenFGA B5
    participant L7 as L7 garage-api Module
    participant Audit as Household Audit Sink
    participant Piper as Local Wyoming Piper (127.0.0.1:10200)

    Speaker->>HA: Spoken utterance (local Wyoming Whisper STT 127.0.0.1:10300)
    HA->>VoiceIng: Assist request + per-satellite service credential (NEVER fabricates user:* attribution)
    VoiceIng->>L6: Forward to L6 ingress (Path B loopback; reject spoofed headers)
    L6->>L6: Verify service JWS offline + normalize sub=service:voice-satellite:{canonical_id}, principal_type=service, acting=autonomous
    L6->>Audit: Emit household.authn.succeeded (per-satellite service principal, zero fabricated user)
    L6->>PDP: Payload-free Check per household model and shared-device voice policy
    PDP-->>L6: permit (scoped read-only capability, decision_id, expires_at)
    L6->>Audit: Emit household.authz.decided (permitted)
    L6->>L6: Mint Ed25519 sechome-envelope+jwt (aud=l7:garage-api, single-use jti, bound read claims)
    L6->>L7: Invoke garage-api with signed envelope
    L7->>L7: Verify Ed25519 sig, aud, pre-exec durable replay jti, per-satellite service principal, recomputed request_digest + context_digest, decision_exp
    L7->>Audit: Emit household.state.read
    L7-->>VoiceIng: Canonical garage state (no raw HA entity IDs)
    VoiceIng-->>HA: HTTP 200 sanitized spoken text only (tts.status=skipped; zero internal envelope bytes)
    HA->>Piper: Synthesize TTS over loopback 127.0.0.1:10200 (ADR-0028 §4.10)
    Piper-->>HA: Local WAV PCM frames
    HA-->>Speaker: Stream WAV audio playback over 8123/tcp (zero duplicate TTS)
```

#### Flow 4 — Delegated household agent run request ([ADR-0027](ADR-0027-select-agent-run-workload-identity.md))

```mermaid
sequenceDiagram
    autonumber
    participant Sandbox as B4 Household Agent Sandbox
    participant Proxy as Host Per-Run UDS Auth Proxy
    participant L6 as Control-Plane L6 Ingress
    participant Revoke as Pi Revocation Store (ADR-0027)
    participant PDP as Pi Household OpenFGA B5
    participant L7 as L7 Domain Module / Action Gateway
    participant Audit as Household Audit Sink

    Sandbox->>Proxy: API call over isolated per-run Unix socket (zero JWS bytes inside B4)
    Proxy->>L6: Inject ADR-0027 run-scoped at+jwt (sub=agent:home-status, act.sub=user:*, run_id, profile_digest, capability_scope)
    L6->>L6: Verify at+jwt against Pi workload issuer key (disjoint from L6 key) + reject spoofed headers
    L6->>Revoke: Check (run_id, jti) not revoked and no run_id tombstone
    Revoke-->>L6: active
    L6->>L6: Enforce monotonic capability_scope ceiling + normalize acting=delegated(user:*) + agent_provenance
    L6->>Audit: Emit household.authn.succeeded (sub, acting=delegated, agent_provenance)
    L6->>PDP: Payload-free Check (agent#can_act_for user, capability_class, actor permission on resource)
    PDP-->>L6: permit (decision_id, expires_at, policy_model_version)
    L6->>Audit: Emit household.authz.decided (permitted, sub, acting, agent_provenance)
    L6->>L6: Mint Ed25519 sechome-envelope+jwt (typ=sechome-envelope+jwt, sub, acting=delegated, agent_provenance, bound approval)
    L6->>L7: Invoke target L7 module with signed envelope
    L7->>L7: Verify Ed25519 sig, typ, aud, durable jti replay, sub/acting/provenance, recomputed request_digest, decision_exp
    L7->>Audit: Emit household.state.read or action audit joined by correlation_id + run_id + decision_id
    L7-->>L6: Canonical response (envelope stripped)
    L6-->>Proxy: HTTP 200 canonical response
    Proxy-->>Sandbox: Canonical response (zero internal envelope bytes)
```

#### Flow 5 — Autonomous agent run request (non-sensitive permit vs. household-sensitive fail-closed denial)

```mermaid
sequenceDiagram
    autonumber
    participant Sandbox as B4 Autonomous Agent Sandbox
    participant Proxy as Host Per-Run UDS Auth Proxy
    participant L6 as Control-Plane L6 Ingress
    participant PDP as Pi Household OpenFGA B5
    participant L7 as L7 Domain Module
    participant Audit as Household Audit Sink

    Sandbox->>Proxy: Scheduled/triggered API read over per-run Unix socket
    Proxy->>L6: Inject ADR-0027 at+jwt (sub=agent:*, actor_attribution=autonomous, act absent)
    L6->>L6: Verify at+jwt + revocation check + normalize acting=autonomous + agent_provenance
    L6->>Audit: Emit household.authn.succeeded (acting=autonomous)

    alt Non-sensitive household read (e.g. ambient temperature or solar meter)
        L6->>PDP: Payload-free Check (agent:*, acting=autonomous, non-sensitive resource)
        PDP-->>L6: permit (autonomous_reader, decision_id, expires_at, policy_model_version)
        L6->>Audit: Emit household.authz.decided (permitted)
        L6->>L6: Mint Ed25519 sechome-envelope+jwt (explicit acting=autonomous, bound read claims)
        L6->>L7: Invoke L7 module with signed envelope
        L7->>L7: Verify Ed25519 sig, aud, replay jti, explicit acting=autonomous, recomputed request_digest
        L7->>Audit: Emit household.state.read (acting=autonomous)
        L7-->>L6: Canonical read response
        L6-->>Sandbox: HTTP 200 via proxy
    else Household-sensitive resource or actuation (e.g. garage door, lock, camera, presence)
        L6->>PDP: Payload-free Check (agent:*, acting=autonomous, household-sensitive resource)
        PDP-->>L6: deny (reason_code=autonomous_not_permitted)
        L6->>Audit: Emit household.authz.decided (denied, autonomous_not_permitted)
        Note over L6,L7: ZERO L6 envelope minted; L7 module is NEVER invoked
        L6-->>Sandbox: HTTP 403 authorization.delegation_denied via proxy
    end
```

---

### 9. Failure and degraded-mode behavior ([ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md))

Every outage mode from [ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md) and [`docs/architecture/degraded-mode.md`](../architecture/degraded-mode.md), plus the two local L6-specific dependency faults, has an explicit fail-closed posture. Silent degradation is strictly prohibited; every refusal names the exact `unavailable_dependency` and emits a durable audit event.

| Failure / outage mode | Reachable on `home-agent-pi` | L6 Envelope Issuer & L7 Verifier behavior | HTTP / Audit outcome & `unavailable_dependency` |
|---|---|---|---|
| **`wan_down`** | Pi, LAN, HA, Pi OpenFGA, L6 signing key (`tmpfs`), replay WAL, local audit buffer | **Path A fails visibly.** **Path B continues 100% offline** with zero WAN calls: L6 verifies unexpired cached-JWKS human tokens and Pi-local [ADR-0027](ADR-0027-select-agent-run-workload-identity.md) agent tokens, queries Pi-local OpenFGA, mints real Ed25519 envelopes, and L7 verifies signatures + replay + digests locally (subject to local audit buffering). | Path B succeeds normally (with `audit.buffered` warning when VPS audit sink is unreachable); new Keycloak logins fail visibly once WAN loss prevents token refresh. |
| **`shared_edge_down`** | Everything local, tailnet, VPS, Pi OpenFGA, L6/L7 | **Path A fails visibly.** **Path B completely unaffected** — L6 envelope minting and L7 verification have zero runtime coupling to `platform-edge`. | Path B unaffected; Path A returns edge outage error. |
| **`vps_down`** | Pi, LAN, HA, Pi OpenFGA, L6/L7, local `BufferedHouseholdAuditSink` | **Path B L6/L7 continues while local audit buffer has capacity** (attaching explicit `audit.buffered` warning). Once local audit buffer overflows (`AuditBufferOverflowError`), sensitive reads and all actuation **fail closed** — L6/L7 never execute an unaudited sensitive action ([ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md)). | While buffered: `200` with `audit.buffered` warning. On buffer overflow: `HTTP 503 degraded.dependency_unavailable`, `unavailable_dependency: "audit-sink"`. |
| **`idp_unreachable`** | Pi, LAN, HA, Pi OpenFGA, L6/L7, cached Keycloak public JWKS | **Slow failure:** Unexpired human tokens verify offline against cached Keycloak JWKS; L6 continues minting envelopes clamped `<= caller_token_exp`. Expired tokens fail closed (`HTTP 401 authentication.expired`); new delegated logins/refreshes cannot start. Pi-local autonomous [ADR-0027](ADR-0027-select-agent-run-workload-identity.md) runs continue unaffected. | Valid token: normal Path B. Expired/missing token: `HTTP 401 authentication.expired` / `authentication.required` (`household.authn.failed`). |
| **`authz_unreachable`** *(Pi OpenFGA down, unhealthy, or `policy_model_version` mismatch)* | Pi, LAN, HA, L6 signing key, replay WAL | **100% fail-closed for all sensitive reads, dangerous-direction actions, access mutations, and unimplemented `BOUNDED` operations** (`BOUNDED` remains `FAIL CLOSED` until [U1](../architecture/unresolved-decisions.md#u1) closes). L6 **NEVER** mints a forged `relationship_permitted` envelope when OpenFGA returns `indeterminate`. *(R0 `EMERGENCY` life-safety interlocks sit outside the L6/L7 API path by design per [ADR-0009 §2](ADR-0009-define-degraded-mode-and-offline-authorization.md). Any future `CONTINUE` degraded local read/light route must carry an explicit reviewed `degraded_continue_permitted` contract rather than impersonating a live OpenFGA permit.)* | `HTTP 503 degraded.dependency_unavailable`, `unavailable_dependency: "policy-decision-point"`, `household.degraded.refused` + `household.authz.decided` (`indeterminate`) audited. |
| **Missing / unreadable / overly permissive L6 signing key** *(e.g., unattended Pi cold boot cleared volatile `noswap` `tmpfs` `/run/secure-home/secrets/l6-envelope-issuer/`)* | Pi host booted, `control-plane` running without staged exact-`0400` key | **100% fail-closed.** L6 refuses to mint any envelope; **NEVER** falls back to unsigned envelopes or ephemeral auto-generated production keys. `/ready` reports `HTTP 503` naming the missing key dependency until human operator atomically restages `/run/secure-home/secrets/l6-envelope-issuer/l6_envelope_signing_key` (`0400` inside `0700` dir) from 1Password (or offline Pi recovery ceremony) and triggers `reload()`. | `/ready`: `HTTP 503`; governed APIs: `HTTP 503 degraded.dependency_unavailable`, `unavailable_dependency: "l6-envelope-signing-key"`; audited visibly. |
| **Replay-store fault** *(Pi-local `(aud, jti)` replay WAL unwritable, unreadable, or corrupt)* | L6 may still sign, but L7 cannot durably record `jti` consumption | **100% fail-closed at L7.** L7 refuses EVERY envelope rather than skipping single-use replay detection; zero silent fallback to memory-only unpersisted tracking on actuation/sensitive paths. | `HTTP 503 degraded.dependency_unavailable`, `unavailable_dependency: "envelope-replay-store"`, audited visibly. |

---

## Consequences

### Positive

- **Zero Path A / Path B divergence:** One authoritative L6 issuer on `home-agent-pi` enforces identical B3 verification, B5 authorization, envelope claim binding, and L7 verification across every ingress path and caller class.
- **Unconditional fidelity to accepted [ADR-0008 §3](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md):** Cryptographic signing, canonical `request_digest` recomputation, `authz_decision_exp` enforcement, single-use `jti` replay protection, and distinct `authorization.binding_failure` intrusion alerting are real and continuously exercised from Stage B day one — never deferred to an untested future refactor.
- **Zero-rewrite process extraction ([ADR-0012 §5](ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md)):** Extracting `action-gateway` (Trigger 1) or any L7 service into its own container/UID requires zero changes to envelope contracts, signing, replay detection, or verification logic.
- **Local-first resilience on Pi 5:** Zero extra container RAM in Stage B read-only slices, zero external JWS npm dependencies (`node:crypto` only), ~0.1–0.2 ms Ed25519 overhead, and full offline survival across `wan_down`, `shared_edge_down`, and `vps_down`.
- **Clean multi-ADR coordination:** Disjoint `typ` (`"sechome-envelope+jwt"` vs. [ADR-0027](ADR-0027-select-agent-run-workload-identity.md)'s `"at+jwt"`), disjoint `kid`/`iss`/keys, alignment with [ADR-0025](ADR-0025-select-home-assistant-credential-strategy.md)'s `noswap` `tmpfs` secret staging and extraction triggers, and alignment with [ADR-0026](ADR-0026-choose-household-openfga-topology.md)'s Pi-local OpenFGA model pinning.

### Negative

- **Canonicalization becomes a mandatory engineering discipline:** Every governed L7 operation — and especially [`schemas/action/`](../../schemas/action/README.md) before physical actuation — must define and test an unambiguous canonical form for `request_digest` and `context_digest`.
- **Small local NVMe I/O for durable replay persistence:** Synchronously `fsync`-committing consumed `(aud, jti, exp)` entries to a Pi-local WAL prior to execution adds small NVMe write overhead per governed request (mitigated by tiny fixed-size records and automatic expiry + 60-second safety-margin compaction).
- **Cold-boot key restaging requirement:** Because `/run/secure-home/secrets/l6-envelope-issuer/l6_envelope_signing_key` lives in volatile RAM-backed `noswap` `tmpfs`, an unattended Pi power loss leaves Stage B L6 fail-closed until the human operator restages the key (matching [ADR-0025 §3](ADR-0025-select-home-assistant-credential-strategy.md) — deliberate security choice over storing plaintext private keys on NVMe).
- **Co-resident heap until Trigger 1/2 extraction:** While L6 and read-only L7 modules share one Stage B Node.js process, an RCE inside `services/control-plane` shares one address space; this residual risk is explicitly bounded by keeping Stage B Slice 1 strictly read-only and mandating OS process/UID extraction of `action-gateway` before any physical actuation credential exists.

### Neutral

- Selecting `services/control-plane` L6 ingress keeps [`packages/contracts/`](../../packages/contracts/README.md) vendor-neutral and requires zero changes to `platform-edge`, Home Assistant Core, or Stage A standalone Home Assistant operation ([ADR-0028](ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md)).

---

## Alternatives considered

### 1. Skip cryptographic envelope signing and L7 verification inside single-process `services/control-plane`

- **How it would work:** L6 stores verified principal and OpenFGA decision metadata in a frozen TypeScript object or `AsyncLocalStorage` context; co-located L7 modules read that object directly without Ed25519 signing, `jti` replay tracking, or recomputing `request_digest`, deferring crypto until services split across containers.
- **Why rejected:** Directly violates accepted [ADR-0008 §3](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md) (*"Verification is the action-mediation service's obligation, not an optional optimization"*) and [`identity-and-authorization-flow.md`](../architecture/identity-and-authorization-flow.md) (*"A service that skips verification is a defect, not an optimization"*). Also destroys [ADR-0012 §5](ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md)'s extraction parity, leaves canonicalization and `binding_failure` detection untested until physical actuation, and saves only ~0.1–0.2 ms per request.

### 2. `apps/web` Next.js BFF as the L6 envelope issuer

- **How it would work:** A Next.js BFF under `apps/web/` terminates user sessions, calls OpenFGA, and mints internal identity envelopes for backend APIs.
- **Why rejected:** Works only for browser traffic. In-home Voice PE (`HA ConversationEntity` → `services/control-plane` voice ingress), local CLI clients, and B4 household agent runs ([ADR-0004](ADR-0004-treat-agents-as-clients.md)) do not traverse a web browser BFF. Placing L6 signing authority in `apps/web` would either force routing all voice and agent traffic through a human-facing frontend (violating [ADR-0012 §5](ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md)'s taxonomy and availability posture) or force adding a second L6 issuer for non-browser callers.

### 3. Dual L6 issuers (`platform-edge` on Path A + `pi-api` on Path B)

- **How it would work:** `platform-edge` on the VPS mints internal identity envelopes for remote Path A requests, while `pi-api` on the Pi mints envelopes for local Path B requests.
- **Why rejected:** Directly undermines [ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md)'s Path A / Path B equivalence requirement. `platform-edge` @ `b70894a8` lives in a separate repository, has no household OpenFGA model, has no `agent` type or delegation relations, runs L4 audit-only, and cannot evaluate household canonical topology or action digests. Maintaining two envelope issuers across two hosts and two repositories doubles signing-key exposure, splits canonicalization logic, and invites silent enforcement divergence.

### 4. Separate standalone L6 envelope-issuer daemon/container on the Pi from Stage B day one

- **How it would work:** Deploy a dedicated Node.js or Go `envelope-issuer` container in Docker Compose on `home-agent-pi` immediately for Stage B Slice 1 read-only endpoints, sitting in front of `services/control-plane` over an internal Compose network.
- **Why rejected for initial Stage B read-only slices (deferred to mandatory extraction triggers):** Adds ~60–120 MiB extra RAM on the 8 GiB Pi 5, an extra internal HTTP/UDS hop, and extra container health/lifecycle management before any physical actuation credential or public Path A ingress exists. Because our selected design enforces full cryptographic signing and L7 verification inside `services/control-plane` from day one, extracting the issuer or `action-gateway` into its own container when Trigger 1 or Trigger 2 fires achieves the exact same process-isolation boundary with zero rework.

### 5. Bare `authz_decision_id` reference dereferenced at L7 / `action-gateway`

- **How it would work:** L6 passes only `authz_decision_id` in the envelope, and `action-gateway` queries the PDP or decision store to fetch the approved tuple before dispatching.
- **Why rejected:** Reinforces [ADR-0008 §3](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md): bare references either collapse into bearer tokens (if not dereferenced against the complete approved tuple) or introduce an extra round trip to the decision store at actuation time, adding latency and failure modes exactly when local degraded-path simplicity matters most.

### 6. Sharing one Ed25519 signing key between [ADR-0027](ADR-0027-select-agent-run-workload-identity.md) workload tokens and L6 envelopes

- **How it would work:** Reuse the Pi-local Ed25519 workload-identity signing key (`pi-wl-*`) to sign both `at+jwt` agent run credentials and L6 internal identity envelopes.
- **Why rejected:** Conflates L3 caller authentication with L6 bound authorization approval under a single cryptographic trust anchor. Disjoint signing keys, disjoint `kid`/`iss` namespaces, and disjoint `typ` headers (`"at+jwt"` vs. `"sechome-envelope+jwt"`) enforce structural cryptographic domain separation so compromising or misconfiguring one boundary cannot forge artifacts for the other.

---

## Security implications

| Threat vector | Controlling mechanism in this ADR | Residual risk & bound |
|---|---|---|
| **External caller header spoofing** (`x-identity-envelope`, `x-actor-*`, `x-platform-edge-*`) | L2 Traefik header stripping + unconditional L6 `spoofing-guard.ts` fail-closed `HTTP 401 SPOOFED_IDENTITY_HEADER` rejection on raw wire headers, even alongside a valid Bearer token (§3). | Zero silent trust of edge or caller headers; future Path A correlation forwarding requires validated origin provenance and still never supplies identity/envelope claims. |
| **Action / resource / parameter substitution between L6 and L7** | Signed `action_type`, `resource_id`, recomputed canonical `request_digest`, and `context_digest` verified by L7 before execution; any mismatch emits `authorization.binding_failure` + `household.authz.binding_failure` intrusion alert (§4, §6). | Depends on unambiguous canonicalization in [`schemas/action/`](../../schemas/action/README.md) — enforced as a blocking pre-actuation test obligation (`T1`, `T10`). |
| **Envelope replay (same process, concurrent race, or across restart)** | Single-use UUIDv4 `jti` checked and synchronously committed (`fsync`) under concurrency serialization to a bounded durable Pi-local `(aud, jti, exp)` WAL **strictly before** any domain read, safety evaluation, or dispatch, retained through `exp + skew + 60 s` safety margin and isolated per Linux UID on extraction; replay-store failure fails closed (`HTTP 503`) (§6). | Replay window bounded to zero pre-execution; concurrent race permits at most one winner; small backward NTP clock steps cannot resurrect pruned entries; replay-store corruption refuses requests rather than failing open. |
| **Cross-module audience confusion** | Single-target `aud` (never wildcard/array) verified against each L7 module's exact identity; multi-hop actuation mints separate single-use envelopes for `l7:policy-engine` and `l7:action-gateway` (§4.2, §4.3). | An envelope minted for a read module can never be accepted by `action-gateway`. |
| **Cross-protocol token confusion** | Disjoint `typ` (`"sechome-envelope+jwt"` vs. `"at+jwt"`), disjoint `iss`, disjoint `kid`, and disjoint Ed25519 key pairs (§4.1, §5). | L3 tokens cannot enter L7; L6 envelopes cannot enter B3. |
| **Stale authorization decision or superseded policy model** | `authz_decision_exp` (`Math.floor` conversion) independently verified by L7 with strict `now < authz_decision_exp` and envelope `exp` clamped `<= min(TTL, authz_decision_exp, caller_token_exp)`; `policy_model_version` pinned and verified (§4.2, §6). | Stale permits and superseded models fail closed as `binding_failure`. |
| **Single-process RCE heap co-residency** | Stage B Slice 1 is strictly read-only with zero actuation credentials; Trigger 1 mandates extracting `action-gateway` (holding HA actuation credential + L6 **public** key only) into its own OS UID/container before Issue #21 physical actuation (§1.3, §5). | Accepted bounded risk for Stage B read-only slices only; eliminated across OS process boundaries before physical actuation. |
| **Signing-key exfiltration, TOCTOU, or accidental logging** | Exact-`0400` service-owned file inside a dedicated single-consumer `0700` `noswap` `tmpfs` directory mounted read-only as a directory (enabling atomic `rename(2)` reload without restart), `lstat` + `open(O_RDONLY \| O_NOFOLLOW \| O_NONBLOCK)` + `fstat(fd)` verification, zeroed read buffer, raw key env vars rejected at boot (`SPIKE-05` `E3`), frozen private `#signingKey` redacting `EnvelopeSigningKeyBox` confined to `src/envelope-issuer/`, 30-day rotation, and immediate emergency `kid` revocation (§5). | Zero plaintext key on NVMe, swap, Git, container images, logs, or `process.env`. |
| **Shared Voice PE human-attribution fabrication** | `services/control-plane` voice ingress authenticates each satellite strictly as a per-satellite scoped `service:voice-satellite:<canonical_id>` principal (`principal_type: "service"`, `acting: { kind: "autonomous" }`), never collapsing satellites into one shared identity and never forging `user:*` attribution; shared-device voice authorization policy stays governed by a separate proposed shared-device voice authorization ADR (§8 Flow 3). | Zero ambient human authority from wake words or shared microphones. |

---

## Availability implications

- **Local-first Path B continuity:** Because L6 envelope issuance, L7 Ed25519 verification, and the `(aud, jti)` replay WAL run entirely on `home-agent-pi` with zero WAN dependencies, local household operation survives `wan_down`, `shared_edge_down`, and `vps_down` (while the local audit buffer holds) and survives `idp_unreachable` until existing caller tokens expire.
- **Pi 5 hardware budget:** Zero extra container memory in Stage B read-only slices, ~0.1–0.2 ms Ed25519 sign + verify latency, and < 1 MiB NVMe footprint for the auto-pruning replay WAL (`exp + skew + 60 s` margin) fit comfortably alongside Stage A Home Assistant Container ([ADR-0028](ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md)), `household-openfga` ([ADR-0026](ADR-0026-choose-household-openfga-topology.md)), and household `runner-control` ([ADR-0020](ADR-0020-place-runner-control-by-workload-class.md)).
- **Unattended Pi cold-boot trade-off (`noswap` `tmpfs`):** Complete Pi power loss intentionally clears volatile `/run/secure-home/secrets/l6-envelope-issuer/l6_envelope_signing_key`, causing `services/control-plane` to fail closed cleanly (`HTTP 503`, `unavailable_dependency: "l6-envelope-signing-key"`) until the human operator restages the exact-`0400` key inside the `0700` directory from 1Password (or offline Pi recovery ceremony) and triggers `reload()`. Unattended post-power-loss hardware-sealed/TPM key recovery is explicitly out of scope here and requires a separate future ADR (aligned with [ADR-0025 §3](ADR-0025-select-home-assistant-credential-strategy.md)).
- **Preserves [ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md) boundaries:** R0 `EMERGENCY` life-safety interlocks remain outside the L6/L7 API path and unaffected by L6 key, replay-store, or OpenFGA faults. [U1](../architecture/unresolved-decisions.md#u1) remains open and `BOUNDED` continues to behave as `FAIL CLOSED`.

---

## Validation and follow-up obligations

Acceptance of this ADR settles the L6 internal identity-envelope architecture for [U3](../architecture/unresolved-decisions.md#u3); it grants **no** implementation or deployment authority.

### Acceptance reconciliation obligations (O1–O2)

| ID | Obligation | Governed mechanism |
|---|---|---|
| **O1** | **Canonical governance acceptance transition:** Transition `ADR-0029` from `Proposed` → `Accepted` and record `U3` resolution strictly through the live [ADR-0021](ADR-0021-establish-machine-readable-governance-state.md) / [ADR-0023](ADR-0023-separate-governance-decision-dates-from-git-commit-timestamps.md) canonical registry (`governance/state.json`) in a separate owner-reviewed acceptance change (never reusing the permanently expired [ADR-0024](ADR-0024-permit-one-atomic-pre-registry-governance-acceptance-bridge.md) pre-registry bridge), and regenerate all projections via `node scripts/render-governance-state.mjs --write` (`governance/STATE.md`, `docs/decisions/INDEX.md`, `docs/architecture/unresolved-decisions.md`). | `governance/state.json` + `scripts/render-governance-state.mjs` + `scripts/check-governance-state.mjs` + `scripts/check-governance-history.mjs` |
| **O2** | **Index & cross-document reconciliation (zero `ADV-G54` regressions):** Update `docs/decisions/INDEX.md` structural navigation (`Implementation decisions`, `Under review`, `Which ADRs apply to what I am changing?`) **with zero `### ADR-0029 acceptance record` heading** (per post-activation `ADV-G54` witness rules, `governance/state.json` owns post-activation acceptance records); reconcile Proposed [ADR-0027](ADR-0027-select-agent-run-workload-identity.md) §4.3 (Regime 2) interim single-process in-memory handoff wording in its own change; and reconcile [`docs/architecture/identity-and-authorization-flow.md`](../architecture/identity-and-authorization-flow.md) and [`docs/architecture/trust-boundaries.md`](../architecture/trust-boundaries.md) in a follow-on change once accepted. | `docs/decisions/INDEX.md`, `ADR-0027` (separate change), `docs/architecture/` |

### Executable conformance and test matrix

Any subsequent authorizing implementation task contract MUST satisfy every executable obligation below before activation:

| ID | Obligation | Target suite / package |
|---|---|---|
| **T1** | **Parameter, action, resource, and context substitution (`ADR-0008 §3`):** Mutating `action_type` (`close` → `open`), `resource_id` (`door:back` → `door:front`), any action/query parameter (changing recomputed `request_digest`), or authoritative resource/evaluation context (changing recomputed `context_digest`, compared via `crypto.timingSafeEqual`) after L6 minting MUST fail closed with `HTTP 403 authorization.binding_failure` and emit a distinct `household.authz.binding_failure` audit event & alert — NEVER collapsed into ordinary `authorization.denied`. | `services/control-plane/src/envelope-issuer/` + `src/garage-api/` + `tests/policy-scenarios/` |
| **T2** | **Single-use `jti` replay rejection (concurrent, in-process, restart, & per-UID WAL):** Presenting an identical valid signed envelope twice — including concurrently under race conditions AND across simulated `services/control-plane` restart — MUST succeed at most once (with `fsync` committed strictly before execution) and fail closed on replay as `authorization.binding_failure` (`replay_detected`); assert `exp + skew + 60 s` retention margin against backward NTP clock steps and per-UID `0700`/`0600` WAL isolation on extraction. | `services/control-plane/src/envelope-issuer/` + `tests/policy-scenarios/` |
| **T3** | **Strict single-target audience (`aud`) isolation:** An envelope minted for `l7:garage-api` presented to `l7:energy-api`, `l7:policy-engine`, or `l7:action-gateway` MUST fail closed as `authorization.binding_failure`; wildcard or multi-element `aud` claims MUST fail closed at both minting and verification; multi-hop actuation MUST verify separate single-use envelopes for `policy-engine` and `action-gateway`. | `services/control-plane/src/envelope-issuer/` + `tests/policy-scenarios/` |
| **T4** | **Strict `<` expiry boundaries, `Math.floor` conversion, & `policy_model_version` enforcement:** An envelope whose own `exp` is unexpired but whose bound `authz_decision_exp` satisfies `now >= authz_decision_exp` (strict `<`, including exact boundary equality `now === authz_decision_exp` and sub-second `Math.floor` conversion) MUST fail closed as `authorization.binding_failure` (`decision_expired`); exact `now === exp + skew` MUST fail closed; a `policy_model_version` mismatch MUST fail closed as `authorization.binding_failure` (`policy_model_version`); envelope `exp` clamping (`<= min(TTL, authz_decision_exp, caller_token_exp)`) and Pi-local clock skew limits (`<= 2 s`) MUST be asserted. | `services/control-plane/src/envelope-issuer/` |
| **T5** | **Cross-protocol, cryptographic confusion, & pre-signature audit safety:** Presenting an [ADR-0027](ADR-0027-select-agent-run-workload-identity.md) `at+jwt` workload token or Keycloak JWT to an L7 envelope verifier MUST fail closed; presenting a `sechome-envelope+jwt` to B3 `LocalAsymmetricTokenVerifier` MUST fail closed; `alg: "none"`, `HS256`, embedded `jwk`/`jku`/`x5c`, unknown `kid`, `alg`/`kid` mismatch, duplicate JSON keys, prototype keys, and malformed/forged JWS payloads MUST fail closed and emit schema-valid `household.authz.binding_failure` events (`signature_invalid` / `malformed_envelope`) with unverified payload fields omitted rather than persisted as trusted principal/decision attribution; 3-phase overlap `kid` rotation via atomic `rename(2)` inside the `0700` directory mount + `reload()` and immediate emergency `kid` removal MUST pass without disturbing L3 authn. | `services/control-plane/src/envelope-issuer/` + `src/identity/` + `packages/events/` |
| **T6** | **Ingress caller anti-spoofing & zero envelope leakage:** Client-supplied `x-identity-envelope`, `x-internal-identity`, `x-actor-*`, `x-principal-*`, `x-platform-edge-*`, and `x-secure-home-*` headers MUST fail closed (`HTTP 401 SPOOFED_IDENTITY_HEADER`) even alongside a valid Bearer credential; signed envelope bytes MUST NEVER appear in HTTP responses, RFC 9457 `ProblemDetails`, Winston logs, or `HouseholdAuditEvent` records. | `services/control-plane/src/identity/` + `src/garage-api/` + `src/audit/` |
| **T7** | **Hardened file-custody & degraded-mode fail-closed matrix ([ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md)):** Missing, unreadable, symlinked, FIFO, wrong-UID/GID, `0600`, or `0644` L6 signing key file (enforced via `lstat` + `open(O_RDONLY \| O_NOFOLLOW \| O_NONBLOCK)` + `fstat(fd)` + exact `(mode & 0o7777) === 0o400` + zeroed read buffer + fail-closed `reload()`) or raw private key env var MUST fail closed (`unavailable_dependency: "l6-envelope-signing-key"`, zero ephemeral production fallback); unwritable/corrupt replay WAL MUST fail closed (`unavailable_dependency: "envelope-replay-store"`); OpenFGA `unavailable`/`model_mismatch` MUST fail closed without minting any envelope (`unavailable_dependency: "policy-decision-point"`); `AuditBufferOverflowError` MUST fail closed (`unavailable_dependency: "audit-sink"`); all five [ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md) outage modes MUST pass scenario verification. | `services/control-plane/` + `tests/policy-scenarios/` |
| **T8** | **Path A vs. Path B decision equivalence ([ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md)):** Representative allow, deny, delegation-deny, autonomous-deny, and binding-failure scenarios traversed over Path A (via simulated shared-edge ingress) and Path B (direct local ingress) MUST produce identical authorization, envelope-binding, and audit outcomes. | `tests/policy-scenarios/` |
| **T9** | **Caller-class attribution & provenance fidelity:** Assert end-to-end envelope claims and audit correlation across all five flows: interactive human (`user:*`), shared Voice PE (per-satellite `service:voice-satellite:<canonical_id>`, `principal_type: "service"`, `acting: autonomous`, zero fabricated `user:*`, sanitized spoken text only with `tts.status: "skipped"` to HA `ConversationEntity`), delegated agent (`agent:*`, `acting: delegated(user:*)`, `agent_provenance`), autonomous agent non-sensitive permit (`acting: autonomous`), and autonomous agent household-sensitive denial (zero envelope minted). | `services/control-plane/src/garage-api/` + `src/energy-api/` + `tests/policy-scenarios/` |
| **T10** | **Architectural confinement, canonicalization suite, `HouseholdBindingFailureEvent` schema evolution, extraction gate, & runbooks:** Extend [`services/control-plane/src/architecture.test.ts`](../../services/control-plane/src/architecture.test.ts) to prove no L7 module, `apps/web`, `services/runner-control`, `services/workers/*`, or `packages/` imports `EnvelopeSigningKeyBox` or the private key loader; land [`schemas/action/`](../../schemas/action/README.md) canonicalization collision/equivalence fixtures as a blocking prerequisite before physical actuation; enforce Trigger 1 OS process extraction of `action-gateway` before Issue #21; publish L6 key-rotation (`0700` directory + `rename(2)` + `reload()`) and compromise-recovery runbooks in [`docs/operations/`](../operations/INDEX.md); evolve `HouseholdBindingFailureEvent` and `BindingMismatchKind` in `@secure-home/events` (`household-audit-events.ts`) to distinguish `replay_detected`, `principal_mismatch`, `audience_mismatch`, `signature_invalid`, and `malformed_envelope` with optional/unverified envelope-derived fields when pre-signature verification fails. | `services/control-plane/src/architecture.test.ts` + `schemas/action/` + `packages/events/` + `docs/operations/` |

### Promotion determination ([ADR-0014](ADR-0014-promote-durable-lessons-into-canonical-architecture-and-portable-knowledge.md))

- **Canonical architectural home:** This ADR is the canonical decision record for `U3`. Once accepted in a separate human-reviewed transition, [`docs/architecture/identity-and-authorization-flow.md`](../architecture/identity-and-authorization-flow.md) and [`docs/architecture/trust-boundaries.md`](../architecture/trust-boundaries.md) will be updated in a follow-on reconciliation change to point to this accepted ADR instead of marking the L6 issuer unresolved.
- **Canonical operational home:** L6 signing-key staging, 3-phase `kid` rotation, cold-boot recovery, and emergency compromise procedures belong in [`docs/operations/`](../operations/INDEX.md) once authorized.
- **Portable knowledge determination:** No `knowledge/` module projection is authored or authorized while this ADR is `Proposed`. Signing keys, secrets, and host-specific identifiers remain permanently prohibited from `knowledge/` ([ADR-0010](ADR-0010-use-okf-for-portable-knowledge-only.md), [ADR-0016](ADR-0016-hybrid-admission-assurance-for-prohibited-content.md)).

---

## References

- [ADR-0001](ADR-0001-adopt-security-first-architecture.md) ·
  [ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md) ·
  [ADR-0004](ADR-0004-treat-agents-as-clients.md) ·
  [ADR-0005](ADR-0005-separate-capability-authorization-and-safety.md) ·
  [ADR-0008](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md) ·
  [ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md) ·
  [ADR-0010](ADR-0010-use-okf-for-portable-knowledge-only.md) ·
  [ADR-0012](ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md) ·
  [ADR-0014](ADR-0014-promote-durable-lessons-into-canonical-architecture-and-portable-knowledge.md) ·
  [ADR-0016](ADR-0016-hybrid-admission-assurance-for-prohibited-content.md) ·
  [ADR-0020](ADR-0020-place-runner-control-by-workload-class.md) ·
  [ADR-0021](ADR-0021-establish-machine-readable-governance-state.md) ·
  [ADR-0023](ADR-0023-separate-governance-decision-dates-from-git-commit-timestamps.md) ·
  [ADR-0024](ADR-0024-permit-one-atomic-pre-registry-governance-acceptance-bridge.md) ·
  [ADR-0025](ADR-0025-select-home-assistant-credential-strategy.md) ·
  [ADR-0026](ADR-0026-choose-household-openfga-topology.md) ·
  [ADR-0027](ADR-0027-select-agent-run-workload-identity.md) ·
  [ADR-0028](ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md)
- [`docs/architecture/unresolved-decisions.md#u3`](../architecture/unresolved-decisions.md#u3) ·
  [`docs/architecture/identity-and-authorization-flow.md`](../architecture/identity-and-authorization-flow.md) ·
  [`docs/architecture/local-remote-routing.md`](../architecture/local-remote-routing.md) ·
  [`docs/architecture/trust-boundaries.md`](../architecture/trust-boundaries.md) ·
  [`docs/architecture/degraded-mode.md`](../architecture/degraded-mode.md) ·
  [`docs/architecture/runner-model.md`](../architecture/runner-model.md) ·
  [`docs/architecture/system-context.md`](../architecture/system-context.md)
- [`docs/operations/pi-deployment-baseline.md`](../operations/pi-deployment-baseline.md) ·
  [`docs/operations/INDEX.md`](../operations/INDEX.md) ·
  [`docs/spikes/l6-copilot-cli/SPIKE-05-credential-isolation.md`](../spikes/l6-copilot-cli/SPIKE-05-credential-isolation.md)
- [`services/control-plane/README.md`](../../services/control-plane/README.md) ·
  [`services/control-plane/src/identity/README.md`](../../services/control-plane/src/identity/README.md) ·
  [`spoofing-guard.ts`](../../services/control-plane/src/identity/spoofing-guard.ts) ·
  [`token-verifier.ts`](../../services/control-plane/src/identity/token-verifier.ts) ·
  [`principal-normalizer.ts`](../../services/control-plane/src/identity/principal-normalizer.ts) ·
  [`identity.port.ts`](../../services/control-plane/src/identity/identity.port.ts) ·
  [`verified-identity.boundary.ts`](../../services/control-plane/src/identity/verified-identity.boundary.ts) ·
  [`services/control-plane/src/authorization/README.md`](../../services/control-plane/src/authorization/README.md) ·
  [`household-model.fga`](../../services/control-plane/src/authorization/household-model.fga) ·
  [`services/control-plane/src/garage-api/README.md`](../../services/control-plane/src/garage-api/README.md) ·
  [`garage-door-api.service.ts`](../../services/control-plane/src/garage-api/garage-door-api.service.ts) ·
  [`services/control-plane/src/energy-api/README.md`](../../services/control-plane/src/energy-api/README.md) ·
  [`services/control-plane/src/audit/README.md`](../../services/control-plane/src/audit/README.md) ·
  [`audit-events.ts`](../../services/control-plane/src/audit/audit-events.ts) ·
  [`file-token-provider.ts`](../../services/control-plane/src/home-assistant/file-token-provider.ts) ·
  [`architecture.test.ts`](../../services/control-plane/src/architecture.test.ts)
- [`packages/contracts/src/household/principal.ts`](../../packages/contracts/src/household/principal.ts) ·
  [`authorization.ts`](../../packages/contracts/src/household/authorization.ts) ·
  [`problem-details.ts`](../../packages/contracts/src/household/problem-details.ts) ·
  [`degraded-mode.ts`](../../packages/contracts/src/household/degraded-mode.ts) ·
  [`packages/events/src/household-audit-events.ts`](../../packages/events/src/household-audit-events.ts)
- [`apps/web/README.md`](../../apps/web/README.md) ·
  [`apps/web/src/voice-assist/assist-bridge.ts`](../../apps/web/src/voice-assist/assist-bridge.ts) ·
  [`schemas/action/README.md`](../../schemas/action/README.md) ·
  [`tests/policy-scenarios/README.md`](../../tests/policy-scenarios/README.md) ·
  [`deploy/pi/README.md`](../../deploy/pi/README.md) ·
  [`deploy/pi/run-secure-home-secrets.mount`](../../deploy/pi/run-secure-home-secrets.mount) ·
  [`deploy/home-assistant/README.md`](../../deploy/home-assistant/README.md)
- Standards: RFC 7515 (JWS), RFC 7519 (JWT), RFC 8693 (OAuth 2.0 Token Exchange `act`), RFC 8785 (JSON Canonicalization Scheme — JCS), RFC 9068 (JWT Profile for OAuth 2.0 Access Tokens `at+jwt`), RFC 9457 (Problem Details for HTTP APIs)
- Upstream pinned references: `security-first-platform-architecture` @ `v0.3.0` · `platform-edge` @ `b70894a8`
- Issues: #8 (U3 — this decision) · #7 (U2) · #13 (U8) · #15 (U10) · #21 (future device actuation) · #32–#35, #38–#39 (offline identity, authorization, audit, governed garage API, CLI, qualification)
- [Decision Index](INDEX.md)
