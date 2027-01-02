# Disposable Home Assistant + Wyoming Voice E2E Harness

Operator-runnable end-to-end integration test harness that exercises the real
`secure_home_assist` Home Assistant `2026.12.4` `ConversationEntity` custom
component against disposable local containers for Home Assistant, Wyoming
Whisper (`3.13.0`), Wyoming Piper (`2.5.7`), and a loopback Voice Assist HTTP
bridge fixture.

## Why coding agents do NOT run Docker here

[`AGENTS.md`](../../../AGENTS.md) rule 3 and
[`deploy/AGENTS.md`](../../../deploy/AGENTS.md) prohibit coding agents from
executing `docker run`, `docker compose up`, `docker pull`, or `docker build`
on any host. Coding agents and CI verify this harness offline via `--dry-run`,
sentinel-`docker` refusal tests, multi-source `home-agent-pi` host-guardrail
tests, and `harness.py --check-syntax` inside
[`tests/test_ha_conversation_integration.py`](../../../tests/test_ha_conversation_integration.py).

## Pinned multi-arch OCI image digests

These parent multi-arch OCI index digests match the release pins recorded in
[`deploy/home-assistant/docker-compose.yml`](../../../deploy/home-assistant/docker-compose.yml)
so engineering workstations (`linux/amd64` or `linux/arm64`) run the exact same
Home Assistant and Wyoming releases as `home-agent-pi`:

| Component | Release | Parent multi-arch OCI digest |
|---|---|---|
| Home Assistant Container | `2026.12.4` | `ghcr.io/home-assistant/home-assistant@sha256:c3df3045f5b54ba0d889fe0f584284fb0c0feb249e2cfd93c1908e831d6cbfea` |
| Wyoming Whisper (STT) | `3.13.0` | `rhasspy/wyoming-whisper@sha256:7f7a34703ccf5ba6bb9343be6c9194caa9422ef2be0cdadb2ea577f092b3dfdd` |
| Wyoming Piper (TTS) | `2.5.7` | `rhasspy/wyoming-piper@sha256:c20e2b4db66e4deafab706bc9200243f6848e87d42e17aa9c7c22b7f8b9d7020` |

## Safety guardrails

- **Multi-source production-host refusal:** Checks four distinct OS sources —
  `hostname`, `uname -n`, `/etc/hostname`, and `/proc/sys/kernel/hostname` —
  using fixed OS binary paths (`/usr/bin/...` or `/bin/...`, never mutable
  `$PATH`) in live mode. If ANY source resolves to `home-agent-pi`
  (case-insensitive, with or without domain suffix) or fewer than two distinct
  sources succeed, the script refuses fail closed before invoking `docker`.
- **No override in execution mode:** `--test-hostname` and test override
  environment variables (`HOSTNAME_BIN`, `UNAME_BIN`, `ETC_HOSTNAME_PATH`,
  `PROC_HOSTNAME_PATH`) are strictly rejected unless paired with `--dry-run`.
- **Zero live host mounts:** Mounts ONLY
  `integrations/home-assistant/custom_components/secure_home_assist` read-only
  and a disposable `mktemp -d` configuration directory. Never touches
  `/var/lib/home-assistant/`, `/var/lib/secure-home/`, `/run/secure-home/`, or
  `/var/run/docker.sock`.
- **Loopback-only ephemeral ports & single-shot cleanup trap:** Binds strictly
  to `127.0.0.1` on ephemeral ports and removes all disposable containers,
  networks, and temporary files once via `trap cleanup EXIT` (`INT` → `130`,
  `TERM` → `143`).

## Usage

### Offline plan check (safe anywhere, zero Docker calls)

```sh
bash scripts/integration/ha-conversation-e2e/run-disposable-ha-voice-e2e.sh --dry-run
```

### Companion driver syntax & protocol self-check (offline)

```sh
python3 scripts/integration/ha-conversation-e2e/harness.py --check-syntax
```

### Operator execution (engineering workstation ONLY — never `home-agent-pi`, never coding agents)

```sh
bash scripts/integration/ha-conversation-e2e/run-disposable-ha-voice-e2e.sh
```

The operator run verifies five stages:

1. **(a) Wyoming Whisper + Piper round-trip:** `describe` → `info` on both
   services plus real Piper TTS audio synthesized and transcribed back through
   Whisper STT.
2. **(b) HA `2026.12.4` custom component load:** Disposable HA loads
   `custom_components/secure_home_assist`, completes config flow, registers
   `conversation.secure_home_assist`, configures `prefer_local_intents: true`,
   and keeps `cover.disposable_garage_door` unexposed to Assist.
3. **(c) Local intent preservation:** `"What time is it?"` resolves locally via
   built-in HA intents with **zero** calls to the loopback Secure Home bridge.
4. **(d) Governed garage routing via HA intent stage (bridge TTS skipped):**
   Executes Home Assistant's intent stage (`start_stage: "intent"`,
   `end_stage: "intent"`) for `"Is my garage closed?"` and verifies it routes
   once through `SecureHomeConversationEntity` to the loopback Voice Assist
   bridge (`POST /v1/assist/conversation`) with only `Authorization`,
   `Content-Type`, and `X-Correlation-Id` headers and returns clean speech with
   `tts.status: "skipped"` (matching production `VoiceAssistBridge` with
   `piperClient: undefined` while Stage (a) verifies live Wyoming Piper +
   Whisper TCP services).
5. **(e) Fail-closed revocation:** Revoking the satellite bridge credential
   causes `"Is my garage closed?"` to fail closed with a safe spoken denial and
   zero credential or entity-ID leakage.

## Evidence Boundary (Five Distinct Layers)

Keep the five verification layers explicitly separated when reporting results:

1. **Simulated bridge responses:** `harness.py --serve-bridge` (and pure-Python
   unit tests) emulate `AssistConversationResponse` payloads without running
   live control-plane OpenFGA evaluation.
2. **Real loopback HTTP/TCP transport:** Cross-language Python `core.py` ↔ Node
   `VoiceAssistBridge` (`POST /v1/assist/conversation`) and
   `OpenFgaHttpAuthorizationAdapter` ↔ `FakeOpenFgaHttpServer` run in the
   workspace test suites (`apps/web` and `services/control-plane`).
3. **Real Wyoming Whisper/Piper services:** Exercised exclusively by an
   operator run of Stage (a) in this disposable Docker harness (never by coding
   agents).
4. **Home Assistant intent-stage testing:** Stages (b)–(e) exercise real HA
   `2026.12.4` via `assist_pipeline/run` with `start_stage: "intent"` and
   `end_stage: "intent"` (verifying `prefer_local_intents` and
   `SecureHomeConversationEntity` routing without duplicate TTS).
5. **Physical Voice PE hardware acceptance:** Live Voice PE microphone,
   wake-word, speaker, and `home-agent-pi` Stage B runtime remain a future
   operator-authorized household milestone.

## Architecture & Performance Boundary (`x86_64` vs. Native ARM64)

- On an `x86_64` engineering workstation (Precision),
  `run-disposable-ha-voice-e2e.sh` pulls the native `linux/amd64` manifests
  from the pinned parent multi-arch OCI index digests for functional
  integration verification of `ConversationEntity`, `prefer_local_intents`,
  Wyoming Whisper/Piper, and the loopback bridge.
- Emulating `linux/arm64` via QEMU/binfmt on `x86_64` **cannot establish actual
  Raspberry Pi 5 production latency, RSS memory footprint, or NVMe/SQLite WAL
  performance**; native ARM64 benchmark measurements (per
  [ADR-0026](../../../docs/decisions/ADR-0026-choose-household-openfga-topology.md)
  obligation `O3`) require subsequent explicit authorization on native ARM64
  hardware.

## Files

| File | Purpose |
|---|---|
| `run-disposable-ha-voice-e2e.sh` | Host-guarded operator launcher and `--dry-run` JSON plan generator |
| `harness.py` | Stdlib Python 3.13 Wyoming protocol client, loopback Voice Assist bridge fixture, and HA `2026.12.4` E2E verification driver |

## Governed by

[`../../../AGENTS.md`](../../../AGENTS.md),
[`../../../deploy/AGENTS.md`](../../../deploy/AGENTS.md), and
[ADR-0028](../../../docs/decisions/ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md).
