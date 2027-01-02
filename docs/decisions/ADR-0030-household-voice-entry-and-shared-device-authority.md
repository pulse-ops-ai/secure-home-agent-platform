# ADR-0030: Household Voice Entry and Shared Device Authority

- **Status:** Proposed
- **Date:** 2027-01-02
- **Deciders:** @mikegtech (repository owner) — acceptance is a separate human act
- **Scope:** Home Assistant `ConversationEntity` voice-entry mechanism and [ADR-0012](ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md) §6 reconciliation; shared household voice-device principal model (`service:voice-satellite:*`) and additive `household-authorization-model` `1.1.0` `nonsensitive_reader` relation; two-layer bridge authentication, host-staged `noswap` `tmpfs` credential custody/lifecycle, and four-class credential separation; and fail-closed native Assist exposure-drift verification across [`services/control-plane/`](../../services/control-plane/README.md), [`apps/web/`](../../apps/web/README.md), [`deploy/pi/`](../../deploy/pi/README.md), and future `integrations/home-assistant/custom_components/secure_home_assist/`
- **Closes:** no unresolved decision
- **Governing ADRs:** [ADR-0001](ADR-0001-adopt-security-first-architecture.md), [ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md), [ADR-0004](ADR-0004-treat-agents-as-clients.md), [ADR-0005](ADR-0005-separate-capability-authorization-and-safety.md), [ADR-0008](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md), [ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md), [ADR-0012](ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md), [ADR-0014](ADR-0014-promote-durable-lessons-into-canonical-architecture-and-portable-knowledge.md), [ADR-0016](ADR-0016-hybrid-admission-assurance-for-prohibited-content.md), [ADR-0021](ADR-0021-establish-machine-readable-governance-state.md), [ADR-0023](ADR-0023-separate-governance-decision-dates-from-git-commit-timestamps.md), [ADR-0024](ADR-0024-permit-one-atomic-pre-registry-governance-acceptance-bridge.md), [ADR-0028](ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md)
- **Coordinates cleanly with (does NOT close):** Proposed [ADR-0025](ADR-0025-select-home-assistant-credential-strategy.md) ([U10](../architecture/unresolved-decisions.md#u10) / Issue #15 — Home Assistant B6 read credential), Proposed [ADR-0026](ADR-0026-choose-household-openfga-topology.md) ([U8](../architecture/unresolved-decisions.md#u8) / Issue #13 — Pi-local Household OpenFGA runtime), Proposed [ADR-0027](ADR-0027-select-agent-run-workload-identity.md) ([U2](../architecture/unresolved-decisions.md#u2) / Issue #7 — run-scoped agent workload identity, reconciled in the same change), and open [U3](../architecture/unresolved-decisions.md#u3) (Issue #8 — L6 internal identity envelope issuer). Consult [`governance/STATE.md`](../../governance/STATE.md) or `node scripts/query-governance-state.mjs --json` for live decision lifecycle and question-resolution state.
- **Supersedes:** none
- **Governance boundary:** Proposed only. Grants no implementation or deployment authority, modifies no accepted ADR or frozen schema, provisions no credentials, resolves no item in U1–U11, and does **not** reuse the permanently expired [ADR-0024](ADR-0024-permit-one-atomic-pre-registry-governance-acceptance-bridge.md) pre-registry acceptance bridge. Acceptance is a separate governed human transition recorded through the live [ADR-0021](ADR-0021-establish-machine-readable-governance-state.md) / [ADR-0023](ADR-0023-separate-governance-decision-dates-from-git-commit-timestamps.md) governance registry (`governance/state.json`).

---

## Context

Under [ADR-0028](ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md), standalone Stage A Home Assistant Container (`2026.12.4`) with local Wyoming Whisper (`3.13.0`), Wyoming Piper (`2.5.7`), built-in Conversation, and physical **Home Assistant Voice Preview Edition (Voice PE)** hardware is operating on `home-agent-pi`. Connecting physical Voice PE hardware to Stage B governed household read queries — specifically the owner's three target voice use cases (*"Is my garage closed?"*, *"How much solar are we generating?"*, and *"What is the temperature upstairs?"*) — exposes six concrete architectural conflicts against landed contracts on `main`:

1. **Garage state is `household-sensitive`; solar/climate/sensor telemetry are `non-sensitive`.** [`services/control-plane/src/authorization/model.ts`](../../services/control-plane/src/authorization/model.ts) (`HOUSEHOLD_ACTION_CATALOG`) classifies `household.garage.read` (`capability:garage_door`) as `household-sensitive`, while `household.energy.solar.read` (`capability:energy_telemetry`), `household.climate.read` (`capability:climate`), and `household.sensor.read` (`capability:sensor`) are `non-sensitive`.
2. **Autonomous `agent` principals are unconditionally denied `household-sensitive` operations.** Both [`OpenFgaHttpAuthorizationAdapter`](../../services/control-plane/src/authorization/openfga-http-adapter.ts) and [`OpenFgaReferenceAuthorizationAdapter`](../../services/control-plane/src/authorization/reference-adapter.ts) unconditionally reject `principal_type: "agent"` with `acting: { kind: "autonomous" }` on `household-sensitive`, `high-risk`, and actuation operations (`autonomous_not_permitted`, enforcing [ADR-0004](ADR-0004-treat-agents-as-clients.md) and [ADR-0008](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md)).
3. **The reviewed `home-status` agent profile requires a verified human actor.** [`profiles/household/home-status/v1.1.0.json`](../../profiles/household/home-status/v1.1.0.json) declares `principal: { sub: "agent:home-status", actor_required: true }`, and [`apps/web/src/voice-assist/assist-bridge.ts`](../../apps/web/src/voice-assist/assist-bridge.ts) (`VoiceAssistBridge`) currently invokes `HomeStatusAgent` `v1.1.0` with a verified `delegatedActorSub`.
4. **Proposed [ADR-0027](ADR-0027-select-agent-run-workload-identity.md) ([U2](../architecture/unresolved-decisions.md#u2)) requires verified human credentials for delegated agent runs** and forbids static credentials as run-scoped agent credentials.
5. **Physical Home Assistant Voice PE provides no authenticated human speaker.** On Home Assistant Core `2026.12.4` (`esphome/assist_satellite.py` → `assist_satellite/entity.py:506`), every Assist pipeline turn initiated from a physical Voice PE executes with `Context(user_id=None)`. Wake words and acoustic proximity are never authentication.
6. **OpenFGA `household-model.fga` `1.0.0` couples `service` non-sensitive reads to safe actuation.** In [`household-model.fga`](../../services/control-plane/src/authorization/household-model.fga) (lines 67–102; [`model.ts`](../../services/control-plane/src/authorization/model.ts) lines 107–142), `service` principals already have read-only `sensitive_reader` on `area`, `device`, and `entity` (feeding only `can_read_sensitive`, with zero actuation). However, for `non-sensitive` resources (`solar`, `climate`, `sensor`), `can_read_nonsensitive` currently admits `service` principals **only** via `local_automation` — and `local_automation` **also implies `can_actuate_safe`**. Granting `local_automation` to a shared voice satellite would violate zero-actuation defense in depth.

Finally, Home Assistant's native Assist pipeline introduces a seventh operational threat: under `prefer_local_intents: true`, Home Assistant's built-in `conversation.home_assistant` handles any entity exposed to the `conversation` assistant **before** calling a custom `ConversationEntity`. Disabling our bridge alone therefore cannot prevent an exposure-drift bypass inside Home Assistant.

---

## Decision

Adopt four tightly scoped, implementation-oriented decisions that connect physical shared household voice satellites to Stage B governed read-only queries without weakening [ADR-0004](ADR-0004-treat-agents-as-clients.md), [ADR-0005](ADR-0005-separate-capability-authorization-and-safety.md), [ADR-0008](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md), [ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md), [ADR-0012](ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md), or Proposed [ADR-0027](ADR-0027-select-agent-run-workload-identity.md).

---

### Decision 1 — Mechanism: Home Assistant `ConversationEntity` Entry and `ADR-0012 §6` Reconciliation

1. **Native Home Assistant Assist entry with zero duplicate speech processing:**
   - Integrate governed household voice queries via a thin Home Assistant Core `ConversationEntity` custom component (`integrations/home-assistant/custom_components/secure_home_assist/`) installed into Stage A's Home Assistant Container (`2026.12.4`).
   - Reuse the existing local-first Stage A Assist pipeline ([ADR-0028](ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md)) unchanged: Voice PE on-device `microWakeWord` → ESPHome Native API (`6053/tcp`, Noise-encrypted) → loopback Wyoming Whisper STT (`3.13.0`, `127.0.0.1:10300`) → Assist pipeline (`prefer_local_intents: true`) → loopback Wyoming Piper TTS (`2.5.7`, `127.0.0.1:10200`) → Voice PE HTTP audio playback (`8123/tcp`). Secure Home MUST NOT run a parallel wake-word, STT, or TTS stack for physical Voice PE hardware.
2. **Coexistence of native Assist conversations and governed household queries:**
   - With `prefer_local_intents: true` enabled on the Assist pipeline, ordinary native Home Assistant conversations (*"What time is it?"*, timers, and explicitly owner-exposed non-sensitive devices) continue to execute locally inside Home Assistant's built-in intent handler with zero control-plane dependency.
   - Governed household queries (starting with *"Is my garage closed?"*, *"How much solar are we generating?"*, and *"What is the temperature upstairs?"*) do not match exposed native entities (enforced by Decision 4) and route to `SecureHomeConversationEntity`, which calls `VoiceAssistBridge` over host loopback (`127.0.0.1`) and returns concise, truth-preserving, leak-free spoken text for Piper TTS playback.
3. **Explicit reconciliation with [ADR-0012 §6](ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md) (Python language and responsibility boundaries):**
   - [ADR-0012 §6](ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md) restricts Python *in Secure Home's backend services* to isolated specialist inference workers (`services/workers/python-inference`) and forbids any Python component from owning authorization decisions, deterministic safety policy, Home Assistant credentials, device actuation, authoritative persistence, or identity-envelope minting/verification.
   - Because Home Assistant Core (`2026.12.4`) is an external Python application whose in-process `ConversationEntity` API exists exclusively in Python, `integrations/home-assistant/custom_components/secure_home_assist/` is explicitly classified as a **thin Home Assistant Core host-runtime adapter plugin**:
     - It lives under `integrations/home-assistant/` — **NOT** under `services/`, `apps/`, `packages/`, or `agents/`, and is **NOT** a Python `uv` workspace member (preserving [`scripts/validate-scaffold.sh`](../../scripts/validate-scaffold.sh)'s invariant of zero `pyproject.toml` files outside `services/workers/python-inference`).
     - It strictly obeys **every** [ADR-0012 §6](ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md) responsibility prohibition: it owns **zero** authorization decisions, **zero** deterministic safety policy, **zero** Home Assistant LLAT credentials, **zero** device actuation (`call_service` strictly prohibited), **zero** authoritative persistence, and **zero** identity-envelope minting or verification. Its sole responsibility is forwarding structured Assist turn fields (`conversationId`, `utterance`, `language`, `satelliteId`, `deviceId`, `haContextUserIdPresent`) over loopback HTTP to `VoiceAssistBridge` and returning the sanitized spoken string.

---

### Decision 2 — Principal: Shared Household Voice-Device Authority (`service:voice-satellite:*`) and Additive `nonsensitive_reader`

#### 2.1 Scoped per-satellite `service` principal + additive `household-authorization-model` `1.1.0`

1. **Per-satellite `service` principal (preserving the accepted 3-principal-type contract):**
   - Every owner-allowlisted physical Voice PE satellite authenticates to `services/control-plane` as a dedicated, individually identifiable **`service` principal**:
     - `principal_type: "service"`
     - `sub: "service:voice-satellite:<canonical_satellite_id>"` (e.g., `service:voice-satellite:kitchen-vpe`)
     - `acting: { kind: "autonomous" }`
   - This preserves the canonical 3-principal-type taxonomy (`user` | `service` | `agent`) across [ADR-0001](ADR-0001-adopt-security-first-architecture.md), [ADR-0004](ADR-0004-treat-agents-as-clients.md), [`packages/contracts/src/household/principal.ts`](../../packages/contracts/src/household/principal.ts), [`PrincipalNormalizer`](../../services/control-plane/src/identity/principal-normalizer.ts), and OpenFGA without introducing a cross-cutting breaking 4th principal type.
2. **Strictly additive, backward-compatible `household-authorization-model` `1.1.0`:**
   - Bump [`household-model.fga`](../../services/control-plane/src/authorization/household-model.fga) / [`model.ts`](../../services/control-plane/src/authorization/model.ts) from `1.0.0` to `1.1.0` by adding a strictly read-only **`nonsensitive_reader`** relation on `device` and `entity` ONLY (deliberately omitted from `home` and `area` to prevent home-wide or area-wide blanket grants for shared devices):

```diff
 type device
   relations
     ...
+    define nonsensitive_reader: [service, service with not_expired]
     define sensitive_reader: [user, user with not_expired, service, service with not_expired] or sensitive_reader from parent_area
     define high_risk_reader: [user, user with not_expired]
     define local_automation: [service, service with not_expired] or local_automation from parent_area or local_automation from parent_home
     define autonomous_reader: [agent, agent with not_expired] or autonomous_reader from parent_area or autonomous_reader from parent_home
-    define can_read_nonsensitive: member or guest or local_automation or autonomous_reader
+    define can_read_nonsensitive: member or guest or local_automation or autonomous_reader or nonsensitive_reader
     define can_read_sensitive: member or sensitive_reader
     define can_read_high_risk: owner or high_risk_reader
     define can_actuate_safe: member or local_automation
     define can_actuate_dangerous: owner

 type entity
   relations
     ...
+    define nonsensitive_reader: [service, service with not_expired] or nonsensitive_reader from parent_device
     define sensitive_reader: [user, user with not_expired, service, service with not_expired] or sensitive_reader from parent_device or sensitive_reader from parent_area
     define high_risk_reader: [user, user with not_expired] or high_risk_reader from parent_device
     define local_automation: [service, service with not_expired] or local_automation from parent_device or local_automation from parent_area or local_automation from parent_home
     define autonomous_reader: [agent, agent with not_expired] or autonomous_reader from parent_device or autonomous_reader from parent_area or autonomous_reader from parent_home
-    define can_read_nonsensitive: member or guest or local_automation or autonomous_reader
+    define can_read_nonsensitive: member or guest or local_automation or autonomous_reader or nonsensitive_reader
     define can_read_sensitive: member or sensitive_reader
     define can_read_high_risk: owner or high_risk_reader
     define can_actuate_safe: member or local_automation
     define can_actuate_dangerous: owner
```

   - **Strict exclusion invariant:** `nonsensitive_reader` feeds ONLY `can_read_nonsensitive`. It is strictly excluded from `can_actuate_safe`, `can_actuate_dangerous`, `can_read_sensitive`, and `can_read_high_risk` (enforced mechanically by extending [`fga-model-validator.ts`](../../services/control-plane/src/authorization/fga-model-validator.ts)'s `validateHouseholdModelInvariants()`).

#### 2.2 Explicit owner-granted OpenFGA tuples scoped by satellite, household, resource, and operation

Every permitted query requires **both** an explicit operation-scoped capability grant (`capability_class#can_invoke_read`) **and** an explicit per-resource read relation on a device/entity anchored to the household topology (`parent_home` / `parent_area` / `capability_class`). Using [`model.ts`](../../services/control-plane/src/authorization/model.ts)'s injective `encodeFgaId()` encoding (`:` → `%3A`, e.g., `fgaServiceRef("service:voice-satellite:kitchen-vpe")` → `service:service%3Avoice-satellite%3Akitchen-vpe`):

| Owner voice use case | Action & sensitivity | Required OpenFGA tuples (all independently revocable; optional `with not_expired`) |
|---|---|---|
| **1. *"Is my garage closed?"*** | `household.garage.read` (**`household-sensitive` — NOT downgraded**) | `(service:service%3Avoice-satellite%3A<id>, can_invoke_read, capability_class:capability%3Agarage_door)` **AND** `(service:service%3Avoice-satellite%3A<id>, sensitive_reader, device:door%3Agarage-main)` *(device bound to `home:home%3Aprimary` & `capability_class:capability%3Agarage_door`)* |
| **2. *"How much solar are we generating?"*** | `household.energy.solar.read` (`non-sensitive`) | `(service:service%3Avoice-satellite%3A<id>, can_invoke_read, capability_class:capability%3Aenergy_telemetry)` **AND** `(service:service%3Avoice-satellite%3A<id>, nonsensitive_reader, device:solar%3Amain)` *(device bound to `home:home%3Aprimary` & `capability_class:capability%3Aenergy_telemetry`)* |
| **3. *"What is the temperature upstairs?"*** | `household.climate.read` / `household.sensor.read` (`non-sensitive`) | `(service:service%3Avoice-satellite%3A<id>, can_invoke_read, capability_class:capability%3Aclimate)` (or `capability%3Asensor`) **AND** `(service:service%3Avoice-satellite%3A<id>, nonsensitive_reader, device:thermostat%3Aupstairs)` (or corresponding upstairs temperature sensor `device` / `entity`) |

Deleting any single tuple revokes that exact `(satellite, resource)` or `(satellite, capability)` grant immediately on the local Pi OpenFGA store without affecting other resources, other satellites, or any human account. Optional `with not_expired` conditions support time-bounded satellite grants natively.

#### 2.3 Strict separation across the three household authority models

| Authority class | Principal & `acting` | Execution route | Allowed sensitivity / actuation |
|---|---|---|---|
| **1. Authenticated human / human-delegated agent** | `user:<id>` (`autonomous`) or `agent:home-status` (`delegated`, `act.sub: "user:<id>"`) | Direct API or `VoiceAssistBridge` → [`profiles/household/home-status/v1.1.0.json`](../../profiles/household/home-status/v1.1.0.json) + [ADR-0027](ADR-0027-select-agent-run-workload-identity.md) | Governed by the verified human actor's live OpenFGA grants + 3-step agent delegation |
| **2. Shared household voice satellite** *(this ADR)* | `service:voice-satellite:<canonical_id>`, `principal_type: "service"`, `acting: { kind: "autonomous" }` | Dedicated deterministic read-only service-principal route in `VoiceAssistBridge` → `services/control-plane` (NEVER invokes `actor_required: true` profiles with a synthetic human!) | **Read-only ONLY** for explicitly granted `(satellite, capability, resource)` tuples (`nonsensitive_reader` or per-device/per-entity `sensitive_reader`); **ZERO** `high-risk`, **ZERO** actuation |
| **3. Autonomous household agent** *(unchanged)* | `agent:<id>`, `principal_type: "agent"`, `acting: { kind: "autonomous" }` | Governed runner sandbox per [ADR-0027](ADR-0027-select-agent-run-workload-identity.md) | **Unconditionally denied** `household-sensitive`, `high-risk`, and actuation (`autonomous_not_permitted`); non-sensitive reads only where explicitly granted |

#### 2.4 Non-negotiable prohibitions and complete audit attribution

- **Default deny:** Any unlisted satellite, missing capability tuple, or missing resource tuple fails closed with `HTTP 403`.
- **No fabricated human attribution:** `acting` is strictly `{ kind: "autonomous" }`. `VoiceAssistBridge` MUST NEVER synthesize `user:homeowner` or invoke `profiles/household/home-status/v1.1.0.json` (`actor_required: true`) for `Context(user_id=None)` turns. Authenticated human callers continue using `user:*` or human-delegated `HomeStatusAgent` `v1.1.0`.
- **No automatic household membership or blanket grants:** `service:voice-satellite:*` principals NEVER receive `home#owner`, `home#member`, `home#guest`, `local_automation`, `high_risk_reader` (cameras and access history remain owner-only), or home-wide/area-wide blanket grants (including `area#sensitive_reader`).
- **No sensitivity downgrade & no autonomous-agent relaxation:** `household.garage.read` remains `household-sensitive`; `principal_type: "agent"` with `acting: { kind: "autonomous" }` remains unconditionally denied `household-sensitive`, `high-risk`, and actuation.
- **Zero actuation capability:** `can_invoke_actuate_safe`, `can_invoke_actuate_dangerous`, `can_actuate_safe`, and `can_actuate_dangerous` are strictly prohibited for `service:voice-satellite:*` principals (enforced simultaneously by omitting `local_automation`, omitting `can_invoke_actuate_*` tuples, enforcing read-only `capability_scope` on the minted satellite service credential, and failing closed in B3/B5 invariant checks).
- **Complete audit attribution:** Every control-plane authn, authz, and state-read audit record attributes `principal: { sub: "service:voice-satellite:<canonical_id>", principal_type: "service", acting: { kind: "autonomous" } }`, joined via `correlation_id`, `request_id`, `decision_id`, and `policy_model_version` (`1.1.0`), alongside advisory voice provenance (`satelliteId`, `deviceId`, `haContextUserIdPresent: false`) in bridge audit logs — unambiguously distinguishing shared voice satellite reads from human-authenticated reads and from agent runs.

#### 2.5 Shared-Space Acoustic Disclosure Risk and Explicit Owner Acceptance

> **Explicit owner risk acceptance:** Authorizing a physical shared Voice PE satellite under this ADR means **any person physically present within earshot of that Voice PE device** — household members, guests, visitors, or contractors — can speak *"Hey Jarvis, is my garage closed?"*, *"How much solar are we generating?"*, or *"What is the temperature upstairs?"* and hear the answer spoken aloud without logging in.
>
> Accepting `ADR-0030` records the household owner's explicit, informed acceptance of this shared-space acoustic disclosure risk **strictly for the specific satellites and read-only resources the owner chooses to grant via OpenFGA tuples** (never for locks, alarms, cameras, access history, or any physical actuation). Because physical location determines who can speak to a satellite, the owner SHOULD restrict `sensitive_reader` grants (such as `door:garage-main`) only to satellites placed inside trusted interior spaces and revoke any satellite immediately if moved or exposed.

---

### Decision 3 — Credential: Two-Layer Bridge Authentication, OS Custody, Lifecycle, and Four-Class Separation

#### 3.1 Four strictly separate credential and identity classes (never conflated)

| # | Class | Authentic actor / proof | Custody & issuer | Hard boundary (what it is NEVER allowed to be) |
|---|---|---|---|---|
| **1** | **HA integration bridge credential** (`voice_bridge_token`) | Proves an HTTP request on `127.0.0.1` originated from local Home Assistant Container (`custom_components/secure_home_assist/`). | Operator-rotated static service-to-service credential staged in host `noswap` `tmpfs` `/run/secure-home/secrets/voice_bridge_token` (`0400`). | **NEVER** an [ADR-0027](ADR-0027-select-agent-run-workload-identity.md) run-scoped agent workload credential; **NEVER** accepted directly by `services/control-plane` B3; **NEVER** stored in HA `.storage/core.config_entries`. |
| **2** | **Physical satellite identity & short-lived B3 service credential** | Layer 2: HA ESPHome terminates a per-device authenticated **Noise-protocol TCP session** (`encryption_key` unique per Voice PE) binding each physical Voice PE to an immutable HA Device Registry `device_id` and `assist_satellite.<id>` (`satellite_id`). `VoiceAssistBridge` maps `(satellite_id, device_id)` via an explicit owner 1-to-1 allowlist to `service:voice-satellite:<canonical_id>` and obtains a short-lived (`<= 60 s`) read-only Ed25519 B3 `service` credential (`aud: "secure-home-control-plane"`). | Allowlist owned by `VoiceAssistBridge`; Ed25519 signing key stays outside HA Container on the Pi issuer side of B3 (disjoint `azp`/`client_id` rule enforcing `principal_type: "service"`, `requiredSubjectPrefix: "service:voice-satellite:"`, `allowDelegation: false`, read-only `capability_scope`). | **NEVER** mints `user:*` or `agent:*` credentials; **NEVER** trusts unallowlisted/missing `satellite_id`/`device_id`; **NEVER** accepts wake word or utterance as identity; **NEVER** grants actuation scope. |
| **3** | **Home Assistant B6 read credential** (`svc_platform_ha_read` LLAT) | Authenticates `services/control-plane` → Home Assistant `/api/websocket` (closed 7-command read-only allowlist, Proposed [ADR-0025](ADR-0025-select-home-assistant-credential-strategy.md) / [U10](../architecture/unresolved-decisions.md#u10)). | Host `noswap` `tmpfs` `/run/secure-home/secrets/ha_read_token` (`0400`), read solely by [`FileHomeAssistantTokenProvider`](../../services/control-plane/src/home-assistant/file-token-provider.ts) inside `services/control-plane`. | **NEVER** mounted into Home Assistant, `VoiceAssistBridge`, or B4 sandboxes; **NEVER** used for B3 caller auth. |
| **4** | **Governed agent-run workload credential** | Proves a single sandboxed agent execution `(run_id, jti)` with verified human `act.sub` (when delegated) under Proposed [ADR-0027](ADR-0027-select-agent-run-workload-identity.md) / [U2](../architecture/unresolved-decisions.md#u2). | Minted per run (`<= 300 s`, `typ: "at+jwt"`, `principal_type: "agent"`) by Pi Workload Issuer, injected via per-run host Unix socket proxy. | **NEVER** replaced by static HA bridge tokens; **NEVER** minted for `Context(user_id=None)` shared voice satellites. |

#### 3.2 Two-layer authentication flow and honest trust-assumption disclosure

```mermaid
sequenceDiagram
    autonumber
    participant VPE as "Voice PE (ESP32-S3, Noise PSK)"
    participant HA as "Home Assistant Container (2026.12.4 + Whisper/Piper)"
    participant BR as "VoiceAssistBridge (127.0.0.1, satellite allowlist)"
    participant CP as "services/control-plane (B3 Authn + B5 OpenFGA 1.1.0 + B6 Read)"

    VPE->>HA: "Wake word + audio over per-device Noise TCP (6053/tcp) -> immutable device_id & satellite_id"
    HA->>HA: "Loopback Whisper STT -> prefer_local_intents check -> SecureHomeConversationEntity (Context user_id=None)"
    HA->>BR: "Loopback POST /v1/assist/conversation + Layer-1 bridge credential (from 0400 tmpfs) + satelliteId/deviceId"
    BR->>BR: "Reject spoofed headers, verify Layer-1 bridge credential, match explicit (satelliteId, deviceId) -> service:voice-satellite:<id>"
    BR->>CP: "Governed read request + short-lived read-only service:voice-satellite:<id> JWS (acting: autonomous)"
    CP->>CP: "B3 verify EdDSA/service policy -> B5 OpenFGA Check (can_invoke_read AND sensitive_reader/nonsensitive_reader) -> B6 read-only state -> typed audit"
    CP-->>BR: "Normalized read-only household state (or fail-closed 403/503)"
    BR-->>HA: "Concise sanitized spoken text (zero raw entity IDs, zero secrets)"
    HA->>VPE: "Loopback Piper TTS -> LAN 8123/tcp audio playback"
```

- **Honest trust-assumption disclosure:** Under this two-layer boundary, Home Assistant Container acts as a **bounded satellite-origin attestor** strictly for the owner-allowlisted read-only satellites. A compromised Home Assistant Container holding the Layer 1 bridge credential could forge `satellite_id`/`device_id` *among already-allowlisted read-only satellites*. The blast radius of that compromise is tightly bounded by OpenFGA to the union of read-only tuples granted to allowlisted voice satellites (**zero** actuation, **zero** high-risk camera/access-history reads, **zero** human impersonation, **zero** agent execution). If Home Assistant ever moves off `home-agent-pi` or threat posture tightens, direct per-satellite cryptographic attestation (mTLS / hardware-bound device identity) is the designated future hardening path.

#### 3.3 Custody, provisioning, live rotation, revocation, and cold-boot recovery

Reusing the exact OS-custody discipline established by Proposed [ADR-0025 §3](ADR-0025-select-home-assistant-credential-strategy.md) and landed in [`FileHomeAssistantTokenProvider`](../../services/control-plane/src/home-assistant/file-token-provider.ts):

- **Host-staged `noswap` `tmpfs` with `0400` FD verification:** Stage the Layer 1 bridge credential in Linux `6.12` `noswap` `tmpfs` ([`deploy/pi/run-secure-home-secrets.mount`](../../deploy/pi/run-secure-home-secrets.mount)) as separate service-owned `0400` read-only mounts for `VoiceAssistBridge` and `custom_components/secure_home_assist/` (so each container verifies its own exact UID/GID without broadening group/world permissions). Both readers MUST enforce `lstat` + `open(O_RDONLY | O_NOFOLLOW | O_NONBLOCK)` + `fstat(fd)` verifying non-symlink regular file, exact POSIX mode `0400`, and exact expected UID/GID, zeroing temporary read buffers in `finally`, and failing closed on any mismatch.
- **Hard storage prohibitions:** The bridge credential MUST **NEVER** be persisted inside Home Assistant `.storage/core.config_entries` (the HA config entry stores **only** the non-secret loopback URL and secret file path, NEVER credential bytes), `configuration.yaml`, `secrets.yaml`, `process.env`, `argv`, container images, or Git. Zero ambient vault credentials (`OP_SERVICE_ACCOUNT_TOKEN` / `BWS_ACCESS_TOKEN`) may exist on `home-agent-pi`.
- **Operator provisioning:** Provisioned from an online operator workstation using **1Password** (`op` CLI, primary, aligned with [`docs/operations/pi-deployment-baseline.md`](../operations/pi-deployment-baseline.md) §5) or optional Bitwarden Secrets Manager (`bws`), streamed atomically via temp file + `chown` + `chmod 0400` + `fsync` + `rename(2)` into `/run/secure-home/secrets/`.
- **Live on-disk rotation (90-day recommended cadence):** Support zero-downtime rotation by writing the updated `0400` credential atomically via `rename(2)` and reloading `VoiceAssistBridge` (optionally honoring a short operator-controlled `current` + `previous` file slot cleared immediately after cutover, or coordinated `reload()` on bridge + HA integration file re-read on reload/401). Any failed `reload()` MUST clear cached credentials fail-closed rather than retaining a stale secret.
- **Immediate revocation:**
  - *Bridge-wide revocation:* Remove or atomically rotate `/run/secure-home/secrets/voice_bridge_token` and reload `VoiceAssistBridge` → immediate `HTTP 401` fail-closed for all Home Assistant calls.
  - *Single-satellite revocation:* Remove the satellite from `VoiceAssistBridge`'s allowlist and/or delete its OpenFGA tuples on the local Pi store → immediate `HTTP 403` fail-closed with zero WAN lag, without disturbing other satellites or any human account.
- **Cold-boot recovery:** Consistent with [ADR-0025 §3](ADR-0025-select-home-assistant-credential-strategy.md), complete Pi power loss / cold boot deliberately mounts `/run/secure-home/secrets` empty. Governed voice queries fail closed with explicit `voice-bridge-auth` degraded status (zero silent bypass, zero fallback to unauthenticated queries) while native Stage A local Assist (*"What time is it?"*) keeps working offline, until the human operator restages `/run/secure-home/secrets/` from **1Password** (or optional `bws`) and reloads.

---

### Decision 4 — Exposure Drift: Fail-Closed Native Assist Exposure-Drift Verification

#### 4.1 Why bridge disablement alone cannot stop a native Assist bypass

Because Home Assistant's built-in `conversation.home_assistant` runs natively inside Home Assistant Container — and under `prefer_local_intents: true` evaluates exposed entities **before** routing to `SecureHomeConversationEntity` — **disabling `VoiceAssistBridge`, revoking `voice_bridge_token`, or deleting `service:voice-satellite:*` OpenFGA tuples CANNOT prevent a native Assist bypass** if any protected physical entity (or a derived template/group/helper/script/sentence trigger referencing it) is exposed to Home Assistant's `conversation` assistant. An unauthenticated person within earshot could ask *"Open the garage"* or *"Is the garage open?"* and Home Assistant would answer or actuate directly with zero OpenFGA check, zero safety policy check, and zero Secure Home audit record.

#### 4.2 Reproducible, fail-closed exposure-drift verification mechanism

Before Stage B voice activation — and continuously after any Home Assistant upgrade, integration addition, or periodic operator drift check — a deterministic, read-only verifier (`check-ha-assist-exposure-drift`) MUST audit Home Assistant's exposure state and configuration against the canonical protected-entity / capability-class catalog (`household-sensitive` and `high-risk` entities: garage covers, garage tilt/contact binary sensors, locks, alarms, cameras, presence trackers, and access-history helpers) and exit non-zero on **any** violation or unreadable/corrupt input.

- **Inspected sources:**
  1. `.storage/homeassistant.exposed_entities` (and live read-only HA Assist `homeassistant/expose_entity/list` export during authorized operator audits),
  2. `.storage/core.entity_registry` (entity platform/integration, `device_id` linkage, disabled/hidden state, voice aliases),
  3. `.storage/core.config_entries` (sanitized structural inspection only — zero secret extraction — for template, group, helper, and conversation entries),
  4. Home Assistant YAML/UI config artifacts (`configuration.yaml`, `templates.yaml`, `groups.yaml`, `scripts.yaml`, `scenes.yaml`, `automations.yaml`, and custom `conversation` / `intent_script` declarations).
- **Mandatory drift detection classes (all fail closed):**
  1. **Direct protected entity exposure:** Any protected entity (garage cover, garage tilt/contact binary sensor, lock, alarm, camera, presence sensor) exposed to `conversation` (`assistants.conversation.should_expose: true` or inherited domain default).
  2. **Derived entities and helper mirrors:** Any exposed `template` cover/sensor/binary_sensor, `group` (or `cover`/`binary_sensor` group), or helper (`input_boolean`, `input_text`, `input_select`) whose template expression, member list, or backing automation reads or mirrors a protected entity ID.
  3. **Exposed scripts, scenes, and automations:** Any `script.*`, `scene.*`, or `automation.*` exposed to `conversation` that references, reads, or actuates a protected entity or protected domain service (`cover.*`, `lock.*`, `alarm_control_panel.*`, `camera.*`).
  4. **Custom Assist sentence triggers:** Any automation carrying `trigger: conversation` or any `intent_script` touching a protected entity or protected action (bypassing `SecureHomeConversationEntity` directly).
  5. **Permissive default-exposure rules & fail-closed input integrity:** `expose_new_entities` enabled for `conversation` (or permissive domain defaults covering `cover`, `lock`, `alarm_control_panel`, `camera`, `binary_sensor`, `script`, `scene`), **or** missing, unreadable, malformed, or schema-drifted storage/YAML inputs (never silently passing with "0 violations").
- **Actionable diagnostics contract:** Every violation MUST output structured machine- and human-readable diagnostics containing: (a) exact offending `entity_id` / automation ID / file path, (b) `exposure_mechanism` (`direct_entity`, `derived_template`, `derived_group`, `helper_mirror`, `exposed_script_or_scene`, `conversation_sentence_trigger`, `permissive_default_exposure`, or `unreadable_input`), (c) matched canonical protected resource, `capability_class`, and sensitivity (`household-sensitive` or `high-risk`), (d) concise remediation instruction, and (e) non-zero exit code.
- **Mandatory offline deterministic regression coverage:** The verifier MUST ship with offline unit/integration fixtures testing: (1) clean baseline (exit 0), (2) direct garage cover/sensor exposure (fail), (3) derived `template` binary sensor and `group` mirroring a garage sensor (fail), (4) exposed `script`/`scene` and `trigger: conversation` automation bypass (fail), (5) permissive `expose_new_entities` default (fail), and (6) missing or malformed `.storage/homeassistant.exposed_entities` failing closed (fail).
- **Safe human-operator remediation procedure:**
  1. Sign into Home Assistant over private LAN/Tailscale owner UI (**Settings → Voice assistants → Expose**) and unexpose every flagged entity, template, group, helper, script, or scene from the **Assist (`conversation`)** assistant;
  2. Disable automatic exposure of new entities for `conversation` and verify protected domains are excluded;
  3. Remove or isolate any flagged `trigger: conversation` automation or `intent_script` referencing protected entities;
  4. Capture an updated encrypted backup (`age -e -R` per [ADR-0028](ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md)) and re-run `check-ha-assist-exposure-drift` until it exits `0` with zero violations.

---

## Consequences

### Positive

- **Zero weakening of existing security invariants:** Preserves `household.garage.read` as `household-sensitive`, preserves unconditional autonomous-agent denial (`autonomous_not_permitted`), preserves `profiles/household/home-status/v1.1.0.json` (`actor_required: true`), preserves Proposed [ADR-0027](ADR-0027-select-agent-run-workload-identity.md)'s verified-human requirement for delegated agent runs, and preserves the 3-principal-type contract (`user` | `service` | `agent`).
- **True zero-actuation defense in depth for shared voice satellites:** Adding read-only `nonsensitive_reader` in `household-model.fga` `1.1.0` eliminates any temptation to assign `local_automation` (which grants `can_actuate_safe`).
- **Granular, instant local revocation:** Any single satellite or single `(satellite, resource)` grant can be revoked independently on the Pi with zero WAN lag and zero impact on human accounts or other satellites.
- **Preserves native Stage A voice UX with zero duplicate speech stack:** Ordinary local intents (*"What time is it?"*, timers) keep working offline through Stage A Whisper/Piper while governed queries route cleanly through B3/B5/B6 and emit complete audit trails.
- **Closes the native HA exposure-bypass blind spot:** Explicit fail-closed exposure-drift verification catches direct exposures, derived templates/groups/helpers, scripts/scenes, and `trigger: conversation` bypasses before and after activation.

### Negative

- **Two-path routing in `VoiceAssistBridge`:** `VoiceAssistBridge` must maintain both the existing authenticated human-delegated `HomeStatusAgent` `v1.1.0` path and a deterministic read-only shared-satellite service-principal path (strictly refusing to mix them).
- **Bounded HA-attestor trust assumption:** Compromising Home Assistant Container allows forging `satellite_id` among already-allowlisted read-only satellites until direct per-satellite cryptographic attestation is adopted (mitigated by strict read-only OpenFGA bounds and zero high-risk/actuation grants).
- **Additive model bump & operator checklist:** Requires bumping `household-authorization-model` from `1.0.0` to `1.1.0` (backward-compatible), maintaining the owner's satellite allowlist + per-satellite OpenFGA tuples, staging one additional `0400` `noswap` `tmpfs` secret file (`voice_bridge_token`), and running exposure-drift verification after HA configuration changes.
- **Shared-space acoustic disclosure:** Any person within earshot of an authorized Voice PE can hear the spoken state of resources granted to that satellite (explicitly accepted by the owner in Decision 2.5).

### Neutral

- Resolves no open item in [`unresolved-decisions.md`](../architecture/unresolved-decisions.md) (`U1`–`U11`), leaves [U2](../architecture/unresolved-decisions.md#u2) / [ADR-0027](ADR-0027-select-agent-run-workload-identity.md) strictly scoped to untrusted agent runs, and leaves [U3](../architecture/unresolved-decisions.md#u3) (Issue #8 — L6 internal identity envelope issuer) open for its own ADR.

---

## Alternatives considered

1. **Selected — Dedicated per-satellite `service` principal (`service:voice-satellite:*`) + additive `nonsensitive_reader` (`household-model.fga` `1.1.0`) + thin HA `ConversationEntity`.** Smallest governed change preserving the 3-principal-type contract, zero actuation, per-satellite/per-resource revocation, and Stage A Whisper/Piper reuse.
2. **Introduce a brand-new 4th principal type (`shared_device`).** *Rejected:* Requires cross-cutting breaking schema/contract changes across [ADR-0001](ADR-0001-adopt-security-first-architecture.md), [ADR-0004](ADR-0004-treat-agents-as-clients.md), `@secure-home/contracts` (`PrincipalType`), `PrincipalNormalizer`, audit schemas, and OpenFGA while delivering no stronger isolation than `service:voice-satellite:*` + `nonsensitive_reader` + strict read-only policy invariants.
3. **Relax autonomous `agent` restrictions or globally downgrade `household.garage.read` to `non-sensitive`.** *Rejected:* Directly violates [ADR-0004](ADR-0004-treat-agents-as-clients.md) and [ADR-0008](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md); weakens protection for every autonomous agent run in order to accommodate a physical shared microphone.
4. **Fabricate `user:homeowner` attribution or treat wake words / speaker-ID heuristics as authentication.** *Rejected:* Directly violates [ADR-0004](ADR-0004-treat-agents-as-clients.md), destroys audit integrity, silently grants owner-level access (including high-risk cameras/locks) to anyone within earshot, and fails catastrophically under voice spoofing or replay.
5. **Grant `local_automation` on `device`/`home` to voice satellites to satisfy `can_read_nonsensitive` under `household-model.fga` `1.0.0`.** *Rejected:* In `1.0.0`, `local_automation` implies `can_actuate_safe` — accidentally opening safe-direction actuation on shared voice satellites and violating zero-actuation defense in depth.
6. **Fold shared household voice authentication into Proposed [ADR-0027](ADR-0027-select-agent-run-workload-identity.md) ([U2](../architecture/unresolved-decisions.md#u2)).** *Rejected:* Conflates a static/operator-rotated loopback service credential (`custom_components/secure_home_assist/` → `VoiceAssistBridge`) with short-lived, single-run Ed25519 workload credentials for untrusted agent sandboxes (`principal_type: "agent"`).
7. **Store `voice_bridge_token` inside Home Assistant `.storage/core.config_entries` or build a separate non-Assist voice pipeline.** *Rejected:* `.storage/core.config_entries` persists plaintext secrets onto NVMe outside `noswap` `tmpfs` and `0400` custody; bypassing HA Assist duplicates Whisper/Piper speech processing and breaks native Stage A local voice intents.

---

## Security implications

- **Layered containment:** Every shared-satellite query traverses (1) ESPHome per-device Noise encryption (`6053/tcp`), (2) Layer 1 `0400` `noswap` `tmpfs` loopback bridge authentication + spoofing-header rejection, (3) explicit owner `(satellite_id, device_id)` allowlist, (4) short-lived read-only Ed25519 `service:voice-satellite:*` B3 verification, (5) live OpenFGA `1.1.0` `can_invoke_read` + `sensitive_reader`/`nonsensitive_reader` evaluation, (6) B6 read-only 7-command Home Assistant ingestion, and (7) typed audit emission.
- **Zero actuation and zero high-risk escalation:** Shared voice satellites can never actuate devices (`can_actuate_safe`/`can_actuate_dangerous` excluded structurally and by tuple/scope policy) and never receive `high_risk_reader` (cameras and access history stay owner-only).
- **Zero silent exposure bypass:** Decision 4's fail-closed exposure-drift verifier closes the native HA `conversation.home_assistant` bypass surface across direct entities, derived templates/groups/helpers, scripts/scenes, and `trigger: conversation` automations.
- **Honest residual risks:** (a) Anyone physically within earshot of an authorized Voice PE can trigger its granted read-only queries (accepted explicitly in Decision 2.5); (b) a compromised Home Assistant Container can impersonate among already-allowlisted read-only satellites (bounded strictly to their read-only OpenFGA tuples; zero human impersonation or actuation).

---

## Availability implications

- **100% local-first Path B voice operation ([ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md), [ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md)):** Because Voice PE, Home Assistant Container, Wyoming Whisper/Piper, `VoiceAssistBridge`, `services/control-plane`, and Pi-local Household OpenFGA (Proposed [ADR-0026](ADR-0026-choose-household-openfga-topology.md)) all run on `home-agent-pi`, authorized shared-satellite queries operate locally across `wan_down`, `shared_edge_down`, `vps_down` (with local audit buffering via `BufferedHouseholdAuditSink`), and `idp_unreachable` (no external Keycloak round trip required for `service:voice-satellite:*` reads).
- **Explicit fail-closed outage behavior:**

| Outage / fault | Shared-satellite governed reads | Native Stage A Assist (*"What time is it?"*) |
|---|---|---|
| `wan_down`, `shared_edge_down`, `idp_unreachable` | **Continue locally** (Pi-local issuer + Pi-local OpenFGA) | **Continue locally** |
| `vps_down` | **Continue locally** while audit buffers (`audit.buffered` warning); **fail closed** on `AuditBufferOverflowError` | **Continue locally** |
| `authz_unreachable` (Pi OpenFGA down) or `voice-bridge-auth` missing (cold boot before operator restages `noswap` `tmpfs`) | **Fail closed** (HTTP 503/401, concise truthful spoken refusal, explicit `unavailable_dependency` audit; zero fallback) | **Continue locally** (isolated from Stage B bridge) |
| `VoiceAssistBridge` or `services/control-plane` unreachable | **Fail closed** with bounded loopback timeout and concise spoken error | **Continue locally** |

- **Zero resource duplication on Pi 5:** Reusing Stage A's Whisper (`1024M`) and Piper (`512M`) containers adds zero additional speech-model RAM pressure to the 8 GB Pi 5 budget established in [ADR-0028](ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md).

---

## Validation and follow-up obligations

None of the obligations below are implemented by this `Proposed` ADR. Every item remains gated on formal owner acceptance and its own authorized implementation task contract.

### Acceptance reconciliation checklist (in the accepting change ONLY — never before)

- **O1 — Governed acceptance transition:** Execute acceptance strictly through the live [ADR-0021](ADR-0021-establish-machine-readable-governance-state.md) / [ADR-0023](ADR-0023-separate-governance-decision-dates-from-git-commit-timestamps.md) governance registry (`governance/state.json`), verifying `node scripts/check-governance-state.mjs --json` and `node scripts/check-governance-history.mjs`. **Never** reuse the permanently expired [ADR-0024](ADR-0024-permit-one-atomic-pre-registry-governance-acceptance-bridge.md) bridge.
- **O2 — Projection regeneration and index update (at acceptance):** Regenerate `governance/STATE.md` and `docs/decisions/INDEX.md` strictly via `node scripts/render-governance-state.mjs --write`, move `ADR-0030` from *Under review* to *Implementation decisions* in [`docs/decisions/INDEX.md`](INDEX.md), and strip the `Proposed` qualifier in *Which ADRs apply* without altering any immutable historical acceptance record (`ADV-G54`).

### Post-acceptance implementation and conformance obligations

| # | Obligation | Target surface |
|---|---|---|
| **V1** | **OpenFGA model `1.1.0` & invariant checks:** Add `nonsensitive_reader: [service, service with not_expired]` on `device` (and `or nonsensitive_reader from parent_device` on `entity`) in [`household-model.fga`](../../services/control-plane/src/authorization/household-model.fga) / [`model.ts`](../../services/control-plane/src/authorization/model.ts); extend [`fga-model-validator.ts`](../../services/control-plane/src/authorization/fga-model-validator.ts) to prove `nonsensitive_reader` is unreachable from `can_actuate_safe`, `can_actuate_dangerous`, `can_read_sensitive`, and `can_read_high_risk`, and never declared on `home`/`area`; add parity tests across `OpenFgaReferenceAuthorizationAdapter` and `OpenFgaHttpAuthorizationAdapter` covering all 3 owner use cases, independent single-tuple revocation, `not_expired` expiry, and actuation/high-risk denial. | `services/control-plane/src/authorization/` |
| **V2** | **Deterministic read-only shared-satellite route in `VoiceAssistBridge`:** Implement Layer 1 `0400` `noswap` `tmpfs` credential verification (`O_NOFOLLOW | O_NONBLOCK`, exact UID/GID on `fstat(fd)`, zeroed read buffer, fail-closed `reload()`), explicit `(satellite_id, device_id)` → `service:voice-satellite:<canonical_id>` allowlist, and short-lived (`<= 60 s`) read-only `service` credential handoff while keeping authenticated human callers on `HomeStatusAgent` `v1.1.0` and rejecting fabricated `user:*` actors fail-closed. | `apps/web/src/voice-assist/` + `services/control-plane/src/identity/` |
| **V3** | **Thin Home Assistant `ConversationEntity` plugin & `ADR-0012 §6` guard:** Author `integrations/home-assistant/custom_components/secure_home_assist/` reading the Layer 1 credential strictly from its mounted `0400` file path (never stored in `.storage/core.config_entries`), preserving zero `pyproject.toml` outside `services/workers/python-inference` and zero `call_service` / authz / policy / persistence / LLAT code; add automated architecture tests verifying those prohibitions. | `integrations/home-assistant/custom_components/secure_home_assist/` + `scripts/validate-scaffold.sh` |
| **V4** | **Fail-closed exposure-drift verifier & regression suite:** Implement `check-ha-assist-exposure-drift` inspecting `.storage/homeassistant.exposed_entities`, `.storage/core.entity_registry`, `.storage/core.config_entries`, HA Assist `homeassistant/expose_entity/list`, and YAML/UI declarations across all 5 drift classes (direct, derived templates/groups/helpers, exposed scripts/scenes/automations, `trigger: conversation` / `intent_script`, permissive `expose_new_entities` + malformed/missing fail-closed) with actionable diagnostics and full positive/negative offline fixture coverage. | `scripts/` + `tests/` |
| **V5** | **Audit attribution & degraded-mode conformance:** Prove every shared-satellite request emits causally joined `household.authn.*`, `household.authz.decided`, and `household.state.read` events attributed to `service:voice-satellite:<canonical_id>` (`principal_type: "service"`, `acting: { kind: "autonomous" }`) with zero credential leakage, and prove fail-closed handling on missing `voice_bridge_token`, unlisted satellite, revoked tuple, `authz_unreachable`, and `AuditBufferOverflowError`. | `services/control-plane/src/audit/` + `tests/policy-scenarios/` |
| **V6** | **Operator lifecycle runbooks:** Publish Stage B shared voice provisioning (1Password primary / optional `bws`), 90-day `voice_bridge_token` rotation, single-satellite revocation, cold-boot restaging, and exposure-drift remediation procedures in [`docs/operations/`](../operations/INDEX.md). | `docs/operations/` |

- **Promotion determination ([ADR-0014](ADR-0014-promote-durable-lessons-into-canonical-architecture-and-portable-knowledge.md)):** The four architectural decisions, authority invariants, four-class credential boundary, and exposure-drift verification contract belong canonically in this ADR (`docs/decisions/`). Operator provisioning, rotation, revocation, and drift-remediation steps belong in `docs/operations/` once authorized. No `knowledge/` projection is authorized while this ADR is `Proposed`, and credential material or live household HA registries are permanently prohibited from `knowledge/` ([ADR-0016](ADR-0016-hybrid-admission-assurance-for-prohibited-content.md)).

---

## References

- [ADR-0001](ADR-0001-adopt-security-first-architecture.md) ·
  [ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md) ·
  [ADR-0004](ADR-0004-treat-agents-as-clients.md) ·
  [ADR-0005](ADR-0005-separate-capability-authorization-and-safety.md) ·
  [ADR-0008](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md) ·
  [ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md) ·
  [ADR-0012](ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md) ·
  [ADR-0014](ADR-0014-promote-durable-lessons-into-canonical-architecture-and-portable-knowledge.md) ·
  [ADR-0016](ADR-0016-hybrid-admission-assurance-for-prohibited-content.md) ·
  [ADR-0021](ADR-0021-establish-machine-readable-governance-state.md) ·
  [ADR-0023](ADR-0023-separate-governance-decision-dates-from-git-commit-timestamps.md) ·
  [ADR-0024](ADR-0024-permit-one-atomic-pre-registry-governance-acceptance-bridge.md) ·
  [ADR-0025](ADR-0025-select-home-assistant-credential-strategy.md) ·
  [ADR-0026](ADR-0026-choose-household-openfga-topology.md) ·
  [ADR-0027](ADR-0027-select-agent-run-workload-identity.md) ·
  [ADR-0028](ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md)
- [`docs/architecture/unresolved-decisions.md`](../architecture/unresolved-decisions.md) ([U2](../architecture/unresolved-decisions.md#u2), [U3](../architecture/unresolved-decisions.md#u3), [U8](../architecture/unresolved-decisions.md#u8), [U10](../architecture/unresolved-decisions.md#u10)) ·
  [`docs/architecture/trust-boundaries.md`](../architecture/trust-boundaries.md) ·
  [`docs/architecture/degraded-mode.md`](../architecture/degraded-mode.md) ·
  [`docs/architecture/identity-and-authorization-flow.md`](../architecture/identity-and-authorization-flow.md)
- [`services/control-plane/src/authorization/model.ts`](../../services/control-plane/src/authorization/model.ts) ·
  [`household-model.fga`](../../services/control-plane/src/authorization/household-model.fga) ·
  [`openfga-http-adapter.ts`](../../services/control-plane/src/authorization/openfga-http-adapter.ts) ·
  [`reference-adapter.ts`](../../services/control-plane/src/authorization/reference-adapter.ts) ·
  [`fga-model-validator.ts`](../../services/control-plane/src/authorization/fga-model-validator.ts)
- [`services/control-plane/src/home-assistant/file-token-provider.ts`](../../services/control-plane/src/home-assistant/file-token-provider.ts) ·
  [`services/control-plane/src/identity/principal-normalizer.ts`](../../services/control-plane/src/identity/principal-normalizer.ts) ·
  [`services/control-plane/src/identity/spoofing-guard.ts`](../../services/control-plane/src/identity/spoofing-guard.ts)
- [`packages/contracts/src/household/principal.ts`](../../packages/contracts/src/household/principal.ts) ·
  [`profiles/household/home-status/v1.1.0.json`](../../profiles/household/home-status/v1.1.0.json) ·
  [`apps/web/src/voice-assist/assist-bridge.ts`](../../apps/web/src/voice-assist/assist-bridge.ts)
- [`deploy/pi/run-secure-home-secrets.mount`](../../deploy/pi/run-secure-home-secrets.mount) ·
  [`deploy/home-assistant/README.md`](../../deploy/home-assistant/README.md) ·
  [`docs/operations/pi-deployment-baseline.md`](../operations/pi-deployment-baseline.md) ·
  [`docs/operations/home-assistant-container-lifecycle.md`](../operations/home-assistant-container-lifecycle.md)
- [Decision Index](INDEX.md)
