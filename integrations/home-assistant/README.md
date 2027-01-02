# Home Assistant Conversation Integration (`secure_home_assist`)

Client-side Home Assistant `2026.12.4` `ConversationEntity` integration that
connects Home Assistant Assist pipelines (including Home Assistant Voice Preview
Edition) to Secure Home's local Voice Assist HTTP Bridge as a strictly read-only,
stateless client adapter.

> **Deployment status:** Authoring this custom integration does **not** deploy,
> install, or activate any Stage B runtime integration on `home-agent-pi`.
> Standalone Stage A Home Assistant Container descriptors remain isolated in
> [`deploy/home-assistant/`](../../deploy/home-assistant/README.md). Consult
> [`governance/STATE.md`](../../governance/STATE.md) for current governance
> state.

## Contents

| Path | Purpose |
|---|---|
| [`custom_components/`](custom_components/README.md) | Home Assistant `custom_components` root directory |
| [`custom_components/secure_home_assist/`](custom_components/secure_home_assist/README.md) | `secure_home_assist` custom integration implementing `ConversationEntity` |

---

## 1. Preserving local Whisper + Piper with zero duplicate speech processing

Home Assistant `2026.12.4`'s Assist pipeline executes speech-to-text once before
conversation handling and text-to-speech once after conversation handling:

```mermaid
flowchart LR
    VPE["Home Assistant Voice PE<br/>(microWakeWord + audio)"]
    STT["Local Wyoming Whisper 3.13.0<br/>(127.0.0.1:10300 · single STT)"]
    LOCAL["HA Built-in Local Intents<br/>(prefer_local_intents: true)<br/>time · timers · date"]
    ENTITY["SecureHomeConversationEntity<br/>conversation.secure_home_assist<br/>(supported_features = 0)"]
    BRIDGE["Secure Home Voice Assist<br/>HTTP Bridge (127.0.0.1)<br/>auth · OpenFGA · home-status"]
    TTS["Local Wyoming Piper 2.5.7<br/>(127.0.0.1:10200 · single TTS)"]

    VPE --> STT --> LOCAL
    LOCAL -->|"local match (e.g. 'What time is it?')"| TTS
    LOCAL -->|"no local match (garage unexposed)"| ENTITY
    ENTITY -->|"POST JSON + Bearer caller credential"| BRIDGE
    BRIDGE -->|"validated spokenText"| ENTITY
    ENTITY -->|"ConversationResult speech"| TTS
    TTS --> VPE
```

Empirical behavior verified against Home Assistant Core `2026.12.4`
(`homeassistant/components/assist_pipeline/default_pipeline.py` and
`homeassistant/components/conversation/entity.py`):

1. **`prefer_local_intents: true` stays enabled on the Assist pipeline** while
   setting `conversation_engine = conversation.secure_home_assist`.
2. Home Assistant runs sentence triggers and built-in local intents
   (`conversation.home_assistant`) **first**. Utterances such as
   `"What time is it?"`, timers, dates, and any explicitly exposed non-sensitive
   local entities resolve completely locally inside Home Assistant with **zero
   HTTP calls** to Secure Home.
3. **Zero duplicate speech processing:** Home Assistant's pipeline runs Wyoming
   Whisper once before `_async_handle_message` and runs Wyoming Piper once on
   the speech string returned inside `ConversationResult`. Secure Home's
   `VoiceAssistBridge` (`POST /v1/assist/conversation` in
   [`apps/web/src/voice-assist/assist-bridge.ts`](../../apps/web/src/voice-assist/assist-bridge.ts))
   supports omitting `piperClient` (`piperClient: undefined`) in native Home
   Assistant `ConversationEntity` mode, skipping bridge-side Piper synthesis
   cleanly (`tts.status === "skipped"`, `audioBytes: 0`, `chunkCount: 0`) so
   only Home Assistant's Assist pipeline synthesizes TTS.
4. **Modern `ConversationEntity` API:** `SecureHomeConversationEntity`
   subclasses `ConversationEntity` (never the deprecated `async_set_agent`
   registration path), implements `supported_languages` and
   `_async_handle_message(user_input, chat_log)`, appends `AssistantContent` to
   `ChatLog`, and sets `supported_features = ConversationEntityFeature(0)`
   (deliberately omitting `ConversationEntityFeature.CONTROL` so Home Assistant
   never treats it as an uncontrolled tool-calling device controller).

---

## 2. Why raw garage entities stay unexposed to Home Assistant Assist

Raw Home Assistant garage cover and contact-sensor entities (such as
`cover.*` and `binary_sensor.*`) MUST remain **unexposed** to Home Assistant
Assist:

1. **Deterministic fallthrough to governed mediation:** Because no garage cover
   or contact sensor is exposed to Assist's local intent matcher, asking
   `"Is my garage closed?"` does not match Home Assistant's built-in intent
   handler and falls through cleanly to `conversation.secure_home_assist`.
2. **No bypass of Secure Home controls:** Exposing raw garage entities to HA
   Assist would let built-in intents answer or act on them directly without
   passing through Secure Home's authentication, OpenFGA authorization, sensor
   freshness/consistency checks, or audit trail
   ([ADR-0004](../../docs/decisions/ADR-0004-treat-agents-as-clients.md),
   [ADR-0005](../../docs/decisions/ADR-0005-separate-capability-authorization-and-safety.md)).
3. **No entity-ID leakage:** Even if a downstream bridge ever misbehaves and
   echoes a raw HA entity ID (`cover.*`, `binary_sensor.*`, `lock.*`, etc.) or
   credential-shaped text in `spokenText`, `core.py` blocks the response fail
   closed and speaks a safe fallback instead.

---

## 3. Honest shared-satellite identity and delegation model

Empirical Home Assistant `2026.12.4` behavior
(`homeassistant/components/assist_satellite/entity.py` and
`homeassistant/components/esphome/assist_satellite.py`): when Voice PE initiates
an Assist pipeline, ESPHome calls `async_accept_pipeline_from_satellite(...)`
with `context=None`, causing Home Assistant to construct `Context()` with
**`context.user_id = None`** while populating `satellite_id` and `device_id`.

Accordingly, this integration enforces a strict, honest identity model:

| Caller path observed in HA | Local provenance classification | What crosses the HTTP bridge | What it NEVER claims |
|---|---|---|---|
| **Shared household voice satellite** (`context.user_id is None`, `satellite_id` present) | `shared_voice_satellite` | Dedicated host-staged `0400` bridge caller bearer credential representing a low-privilege non-human workload principal (`agent:ha-voice-satellite-*`), plus `{ conversationId, utterance, language, satelliteId?, wakeWord?, areaHint? }` | NEVER equates `satellite_id`, `device_id`, wake word, or LAN presence with `user:homeowner` or any human principal |
| **HA UI / mobile Assist caller** (`context.user_id` present) | `ha_user_context_unverified` | Same dedicated bridge caller bearer credential and exact JSON contract; `ha_context_user_id_present` stays local advisory audit metadata only | NEVER forwards raw HA `context.user_id` or self-asserts `user:*` in HTTP headers or JSON body |

Security invariants enforced by `core.py` and `conversation.py`:

- **Dedicated non-human workload delegation:** A shared household voice
  satellite authenticates to Secure Home's Voice Assist HTTP Bridge strictly as
  a dedicated, low-privilege workload principal (`agent:ha-voice-satellite-*`)
  using a host-staged mode-`0400` bridge caller credential file. That file is
  distinct from any Home Assistant long-lived access token (`svc_platform_ha_read`)
  and is never a homeowner credential. In Secure Home OpenFGA, the satellite
  principal is granted only an explicit owner-authorized read-only delegation
  scoped to low-sensitivity status queries (for example, `garage_door:read`) —
  never actuation, never high-sensitivity resources, and never user
  impersonation.
- **Strict outbound header allowlist:** Only `Authorization: Bearer <cred>`,
  `Content-Type: application/json`, and `X-Correlation-Id` are sent. Spoofable
  identity headers (`X-User-Id`, `X-Actor-Sub`, `X-Forwarded-User`,
  `X-Remote-User`, `X-Platform-Edge-*`, etc.) are prohibited and never emitted.
- **Exact JSON payload contract:** Matches
  `apps/web/src/voice-assist/assist-bridge.ts`:
  `{ conversationId, utterance, language, satelliteId?, wakeWord?, areaHint? }`.
- **Zero secrets in HA config storage:** `config_flow.py` accepts and persists
  only `bridge_url`, `token_file_path`, optional `allowed_satellite_ids`,
  `timeout_seconds`, and optional `expected_token_uid` / `expected_token_gid`
  (defaulting to the current process POSIX `os.getuid()` / `os.getgid()` so
  production Home Assistant always verifies file ownership on the opened
  descriptor). Raw credentials are rejected if submitted and are never written
  to `.storage/core.config_entries`.
- **Per-turn `0400` credential and ownership verification:** Each turn reads
  the credential file off the asyncio event loop (`hass.async_add_executor_job`)
  with `O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK`, verifying via `os.fstat(fd)` that
  it is a regular file with exact mode `0400` and exact expected UID/GID within
  bounded size, so credential rotation and revocation take effect immediately
  without restarting Home Assistant.
- **Strict request/response binding & contradiction refusal:** On HTTP `200`,
  `core.py` validates exact `conversationId` and `correlationId` binding,
  strict boolean `authenticated === true`, valid `requestId`, the closed
  `AssistConversationResponse.outcomeKind` vocabulary, exact `confirmedClosed`
  consistency (`true` only for `fresh_closed`), `warnings` and `tts` schema
  validity, and fails closed if `spokenText` affirmatively claims a closed
  garage while `confirmedClosed` is `false`.
- **Honest fail-closed posture for unattributed shared satellites today:** Under
  the currently landed household authorization contracts, unattributed shared
  Voice PE satellite calls (`context.user_id is None`, no verified human
  credential) fail closed (`HTTP 401` at the bridge when no human session exists;
  `HTTP 403` at live OpenFGA for autonomous `agent:home-status` or ungranted
  `service:voice-satellite:*` principals with zero Home Assistant reads).
  Authorized and revoked shared-satellite read grants await a separate
  shared-device authority decision (consult
  [`governance/STATE.md`](../../governance/STATE.md)).
- **Fail-closed everywhere:** Missing/unreadable/non-`0400`/wrong-owner/symlink
  credential file, unrecognized or missing `satellite_id` when an allowlist is
  configured, non-loopback plaintext `http://` URL, embedded URL credentials,
  whitespace/backslash/percent-encoded traversal paths, HTTP redirects,
  timeouts, HTTP `401`/`403`/`503`, oversized or malformed JSON, mismatched or
  contradictory responses, and entity-ID or active-credential leaks in
  `spokenText` all fail closed with safe spoken denials.
- **Strictly thin and stateless:** Zero authorization decisions inside Home
  Assistant, zero HA service calls or device actuation, zero persistence, and
  zero access to Home Assistant read credentials (`svc_platform_ha_read`).

---

## 4. Verification boundaries (five distinct layers — do not conflate)

| Verification layer | Command / artifact | Executed by | Proves | Does NOT prove |
|---|---|---|---|---|
| **1. Simulated bridge responses (pure-Python unit & disposable fixture)** | `uv run --offline pytest tests/test_ha_conversation_integration.py` | Coding agents & CI | Pure `core.py` invariants, `0400` + UID/GID + `O_NOFOLLOW` credential hygiene, URL/redirect/size/binding/contradiction/leak defenses, HA `2026.12.4` `ConversationEntity` & `prefer_local_intents` simulation, WebSocket framing, and E2E host-guardrail / `--dry-run` safety | Live control-plane authorization, real HA container boot, or real Wyoming audio |
| **2. Real loopback HTTP/TCP cross-language & OpenFGA transport** | `pnpm --filter @secure-home/web test` and `pnpm --filter @secure-home/control-plane test` | Coding agents & CI | Live Python `core.py` ↔ Node `VoiceAssistBridge` (`POST /v1/assist/conversation`, `piperClient: undefined`) for authenticated human sessions and fail-closed unattributed shared satellites; live `OpenFgaHttpAuthorizationAdapter` ↔ `FakeOpenFgaHttpServer` denying autonomous agents and ungranted `service:voice-satellite:*` principals with zero HA reads | Real HA container boot, neural Wyoming audio, or physical hardware |
| **3. Real Wyoming Whisper & Piper TCP services (disposable Docker)** | [`scripts/integration/ha-conversation-e2e/run-disposable-ha-voice-e2e.sh`](../../scripts/integration/ha-conversation-e2e/README.md) Stage (a) | Human operator on an engineering workstation (NEVER coding agents; NEVER `home-agent-pi`) | Real pinned Wyoming Whisper (`3.13.0`) + Piper (`2.5.7`) `describe`/`info` and live Piper TTS → Whisper STT audio round-trip | Native Raspberry Pi 5 ARM64 latency/RSS/NVMe benchmarks or physical Voice PE microphone/speaker |
| **4. Home Assistant intent-stage integration (disposable Docker)** | [`scripts/integration/ha-conversation-e2e/run-disposable-ha-voice-e2e.sh`](../../scripts/integration/ha-conversation-e2e/README.md) Stages (b)–(e) | Human operator on an engineering workstation (NEVER coding agents; NEVER `home-agent-pi`) | Real HA `2026.12.4` loads `secure_home_assist`, completes config flow, registers `conversation.secure_home_assist`, keeps `"What time is it?"` local, routes `"Is my garage closed?"` (`start_stage: "intent"`, `end_stage: "intent"`) once through bridge with `tts.status: "skipped"`, and fails closed on revocation | Full end-to-end audio pipeline inside HA or live `home-agent-pi` deployment |
| **5. Physical Voice PE hardware acceptance on `home-agent-pi`** | Future operator-authorized Stage B deployment procedure | Human owner / operator only | Live Voice PE microphone, on-device wake word, Stage B Pi control plane, real household garage sensor, and physical speaker playback | Not deployed or activated by this integration |

## Governed by

[`../../AGENTS.md`](../../AGENTS.md),
[ADR-0004](../../docs/decisions/ADR-0004-treat-agents-as-clients.md),
[ADR-0005](../../docs/decisions/ADR-0005-separate-capability-authorization-and-safety.md),
[ADR-0012](../../docs/decisions/ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md),
and [ADR-0028](../../docs/decisions/ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md).
