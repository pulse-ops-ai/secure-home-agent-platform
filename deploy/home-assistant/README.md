# deploy/home-assistant/

Inert, digest-pinned **Stage A** Docker Compose deployment descriptor for
running standalone **Home Assistant Container** on `home-agent-pi` (Raspberry Pi
5, Debian 13 ARM64, NVMe), with optional loopback-only local speech companions
(`profiles: [voice-local]`) for **Home Assistant Voice Preview Edition**.

Governed by [`../AGENTS.md`](../AGENTS.md), [`../README.md`](../README.md),
[ADR-0002](../../docs/decisions/ADR-0002-adopt-hybrid-home-deployment-profile.md),
[ADR-0009](../../docs/decisions/ADR-0009-define-degraded-mode-and-offline-authorization.md),
[ADR-0011](../../docs/decisions/ADR-0011-keep-coding-agent-images-provider-specific.md),
and
[ADR-0028](../../docs/decisions/ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md)
(consult [`../../governance/STATE.md`](../../governance/STATE.md) for current
decision status).

> **Authoring is not deploying.** This directory contains inert deployment
> descriptors only. Coding agents may **never** execute `docker compose up`,
> pull images, or touch `home-agent-pi`. Standalone Stage A deployment on
> `home-agent-pi` (`2026-12-31` – `2027-01-01`) was performed personally by
> owner `@mikegtech` and retrospectively confirmed as owner-authorized on
> `2027-01-01` strictly for those completed Stage A operator activities
> (granting zero additional live infrastructure authority). Guaranteed
> WAN-outage availability and offline cold-start qualification remain
> **UNVERIFIED and owner-deferred**, the `HA-O4` clean-media restore drill plus
> recurring NAS backup automation remain deferred until the UniFi NAS arrives,
> and Stage B remains gated.

## What this directory deploys

| File | Purpose |
|---|---|
| [`docker-compose.yml`](docker-compose.yml) | Stage A Compose project (`secure-home-ha-stage-a`) defining core `home-assistant` plus optional `profiles: [voice-local]` loopback-only `wyoming-whisper` (STT) and `wyoming-piper` (TTS) services |
| [`.env.example`](.env.example) | Non-secret environment template holding verified `linux/arm64` SHA-256 image digests, disjoint NVMe path defaults, timezone, and local Whisper/Piper model settings |
| [`README.md`](README.md) | Operator deployment posture, pinned image inventory, Pi 5 resource math, LAN/UniFi networking, installation sequence, encrypted backup/recovery, schema-safe upgrade/rollback, failure modes, and offline verification |

Specifically, when authorized and launched by a human operator on
`home-agent-pi`:

- **Core `home-assistant` (always active):** Official Home Assistant Container
  (`ghcr.io/home-assistant/home-assistant`) in `network_mode: host`,
  non-privileged (`privileged: false`, `no-new-privileges:true`,
  `cap_drop: [ALL]` + minimal `s6-overlay` `cap_add`), `TZ=America/Chicago`,
  bound strictly to `/var/lib/home-assistant/config:/config`, with
  `restart: unless-stopped`, `stop_grace_period: 60s`, local `python3` HTTP
  healthcheck (`http://127.0.0.1:8123/manifest.json`), and capped `json-file`
  logging.
- **Optional `profiles: [voice-local]` (`wyoming-whisper` + `wyoming-piper`):**
  Local-first speech-to-text and text-to-speech workers attached strictly to the
  `voice_local` bridge network (reachability only, never trust) publishing
  strictly to host loopback (`127.0.0.1:10300` and `127.0.0.1:10200`),
  non-privileged with `cap_drop: [ALL]` and zero `cap_add`, writing downloaded
  model weights to `/var/lib/home-assistant/wyoming/{whisper,piper}` (`/data`),
  and exposing native Wyoming `Describe`/`Info` healthchecks.

## What this directory deliberately does NOT deploy

- **No Stage B control-plane integration:** Zero `services/control-plane`, zero
  `household-openfga`, zero `svc_platform_ha_read` service account, zero
  long-lived access tokens (LLATs), zero `/run/secure-home/secrets/` mounts,
  zero Bitwarden Secrets Manager (`bws`) dependency, zero agent runners, and
  zero device actuation path.
- **No cloud speech processing:** Zero Nabu Casa, cloud STT/TTS, or external
  LLM speech dependency. Outbound HTTPS is used solely for one-time model weight
  downloads into `/var/lib/home-assistant/wyoming/`, keeping local speech
  processing and existing offline capabilities preserved unchanged (guaranteed
  WAN-outage availability and offline cold-start qualification remain
  **UNVERIFIED and owner-deferred** from the immediate Stage A milestone; see
  the verification boundary below).
- **No Appetura or Gridwise dependency:** Zero runtime, network, or credential
  coupling to Appetura or Gridwise.
- **No external remote access:** WAN port forwarding, public reverse proxies,
  and Tailscale Funnel are explicitly deferred and prohibited here.
- **No household runtime state, secrets, or voice weights in Git:**
  `/var/lib/home-assistant/config` (`configuration.yaml`, `secrets.yaml`,
  `.storage/`, SQLite recorder `home-assistant_v2.db`), owner credentials,
  ESPHome Noise encryption keys, and `/var/lib/home-assistant/wyoming/` model
  weights never enter Git.
- **No host `deploy/pi/` firewall mutation:** Existing Phase 1 / Phase 2
  household LAN `nftables` policy in [`../pi/`](../pi/README.md) stays
  unchanged (zero cross-VLAN host rules).

## Pinned `linux/arm64` images and empirical upstream inspection

Every image digest below was verified directly against GHCR and Docker Hub on
`2026-12-31` for `linux/arm64` (exact `linux/arm64` manifest digests are pinned
in both [`docker-compose.yml`](docker-compose.yml) defaults and
[`.env.example`](.env.example), so core-only `docker compose config` / `up -d`
never fails interpolation before `--profile` filtering):

| Service | Upstream image & release | Build date | Pinned `linux/arm64` manifest digest | Parent multi-arch OCI index digest |
|---|---|---|---|---|
| `home-assistant` | `ghcr.io/home-assistant/home-assistant:2026.12.4` | `2026-12-28T19:57:11Z` | `sha256:f69e2ed497d2b2254c7646ee985d04c1761a290b6224b03d41bdd62f48490276` | `sha256:c3df3045f5b54ba0d889fe0f584284fb0c0feb249e2cfd93c1908e831d6cbfea` |
| `wyoming-whisper` *(profile `voice-local`)* | `rhasspy/wyoming-whisper:3.13.0` | `2026-12-15` | `sha256:cc2de7bc4e63d71761c549acc122401f7f72f525514f5986345008f749a98930` | `sha256:7f7a34703ccf5ba6bb9343be6c9194caa9422ef2be0cdadb2ea577f092b3dfdd` |
| `wyoming-piper` *(profile `voice-local`)* | `rhasspy/wyoming-piper:2.5.7` | `2026-12-15` | `sha256:4c1ad903203d95493e0cbf36e2b548acc55f445097a7b3eb5f0f475e87ec1ff5` | `sha256:c20e2b4db66e4deafab706bc9200243f6848e87d42e17aa9c7c22b7f8b9d7020` |

### Empirical image config findings (aligned with `HA-O3`)

- **`home-assistant` (`2026.12.4`):** `Entrypoint: ['/init']` (`s6-overlay`),
  `User: None` (`root`), `WorkingDir: /config`, `/usr/local/bin/python3`
  bundled, no upstream Dockerfile healthcheck. Compose configures a credential-free
  `python3` probe against `http://127.0.0.1:8123/manifest.json` and restricts
  capabilities to `cap_drop: [ALL]` + minimal `s6-overlay` `cap_add` (`CHOWN`,
  `DAC_OVERRIDE`, `FOWNER`, `SETGID`, `SETUID`) with zero `SYS_ADMIN`,
  `SYS_MODULE`, `SYS_PTRACE`, `SYS_RAWIO`, `NET_ADMIN`, or `NET_RAW`.
- **`wyoming-whisper` (`3.13.0`):** `User: None` (`root` — compatible with host
  `0750 root:root` `/var/lib/home-assistant/wyoming/whisper` mounted at `/data`
  under `cap_drop: [ALL]` + `no-new-privileges:true` with zero `cap_add`),
  `Env` sets `HF_HOME=/data`, `XDG_CACHE_HOME=/data`, and
  `MODELSCOPE_CACHE=/data/modelscope`, `Entrypoint: ['bash', 'docker_run.sh']`
  (sets `--uri tcp://0.0.0.0:10300 --data-dir /data --device cpu` and appends
  `"$@"`), supports `--model`, `--language`, `--download-dir /data`,
  `--compute-type`, and `--beam-size`, and ships native Wyoming
  `Describe`/`Info` healthcheck `['/usr/src/.venv/bin/python3', '-m',
  'wyoming_faster_whisper.health_check', '--uri', 'tcp://127.0.0.1:10300']`.
  Compose passes strictly two non-secret offline toggle variables driven by
  `WYOMING_WHISPER_OFFLINE` (`0` or `1`, default `0`):
  `WYO_WHISPER_LOCAL_FILES_ONLY` (read by `wyoming_faster_whisper` to pass
  `local_files_only=True` to `faster_whisper.WhisperModel(download_root="/data")`)
  and `HF_HUB_OFFLINE` (required because `rhasspy/faster-whisper-tiny-int8`
  omits `tokenizer.json`, so `faster_whisper` loads `openai/whisper-tiny` via
  `tokenizers` / `huggingface_hub` from
  `$HF_HOME/hub/models--openai--whisper-tiny` without forwarding
  `local_files_only=True`).
- **`wyoming-piper` (`2.5.7`):** `User: None` (`root` — compatible with host
  `0750 root:root` `/var/lib/home-assistant/wyoming/piper` mounted at `/data`
  under `cap_drop: [ALL]` + `no-new-privileges:true` with zero `cap_add`),
  `Entrypoint: ['bash', 'docker_run.sh']` (sets `--uri tcp://0.0.0.0:10200
  --data-dir /data`; optional web UI port `5000/tcp` stays disabled because
  `--web-server` is omitted and `5000/tcp` is never published), supports
  `--voice` and `--download-dir /data`, already loads cached `<voice>.onnx` +
  `<voice>.onnx.json` directly from `/data` with zero outbound network calls
  unless missing or `--update-voices` is passed (never passed; `environment`
  stays strictly empty), and ships native Wyoming `Describe`/`Info` healthcheck
  `['/usr/src/.venv/bin/python3', '-m', 'wyoming_piper.health_check', '--uri',
  'tcp://127.0.0.1:10200']`.

## Resource limits and Raspberry Pi 5 memory headroom

Raspberry Pi 5 provides `7.9 GiB` (`~8090 MiB`) RAM and 4 CPU cores. All
Stage A services declare explicit CPU, memory, reservation, PID, logging, and
graceful-stop bounds sized alongside future Stage B control-plane services so
no container can starve Debian 13 or co-located services:

| Service | Stage / Profile | CPU cap | Memory limit | Memory reservation | PID cap | Stop grace | Log cap (`json-file`) |
|---|---|---:|---:|---:|---:|---:|---|
| `home-assistant` | Stage A (core) | `2.00` | `2048M` | `512M` | `256` | `60s` | `10m` × `5` (compressed) |
| `wyoming-whisper` | Stage A (`voice-local`) | `2.00` | `1024M` | `256M` | `128` | `15s` | `10m` × `5` (compressed) |
| `wyoming-piper` | Stage A (`voice-local`) | `1.00` | `512M` | `128M` | `64` | `15s` | `10m` × `5` (compressed) |
| `control-plane` *(future)* | Stage B (`deploy/pi/`) | `1.00` | `512M` | `128M` | `128` | `10s` | `10m` × `5` (compressed) |
| `household-openfga` *(future)* | Stage B (`deploy/pi/`) | `0.50` | `256M` | `64M` | `64` | `10s` | `10m` × `5` (compressed) |

- **Combined worst-case memory cap:** `2048M + 1024M + 512M + 512M + 256M = 4352M`
  (`4.25 GiB`), leaving `~3.65 GiB` (`>= 2 GiB` required minimum) for Debian 13
  OS, NVMe page cache, `sshd`, `nftables`, and future headroom.
- **Mandatory kernel `memory` cgroup prerequisite:** Raspberry Pi OS disables
  the Linux `memory` cgroup controller by default. Before launching any
  container, a human operator MUST run
  `sudo bash deploy/pi/prepare-host.sh --apply --memory-cgroup-only`, reboot,
  and confirm `docker info --format '{{.MemoryLimit}}'` returns `true` (see
  [`docs/operations/home-assistant-container-lifecycle.md`](../../docs/operations/home-assistant-container-lifecycle.md#41-hard-prerequisite-enable-kernel-memory-cgroup-controller-on-pi-5)).
  Without this reboot, the kernel silently ignores all memory ceilings above.

## Stage A household LAN networking and UniFi posture

All examples use obvious placeholders (`<PI_STATIC_LAN_IP>`,
`<LAN_SUBNET_CIDR>`, `<DEFAULT_HOUSEHOLD_SSID>`, `<VOICE_PE_STATIC_IP>`) and
RFC 5737 TEST-NET-2 addresses (`198.51.100.0/24`, `198.51.100.10`) — never real
household network identifiers.

- **Same-LAN Voice PE placement (Stage A default):** Place **Home Assistant
  Voice Preview Edition** on the trusted Default household 2.4 GHz Wi-Fi
  (`<DEFAULT_HOUSEHOLD_SSID>`) on the same `<LAN_SUBNET_CIDR>` (e.g.,
  `198.51.100.0/24`) as `home-agent-pi`. Existing Phase 2 household LAN
  firewall policy in [`../pi/`](../pi/README.md) works unchanged without adding
  any cross-VLAN host exception rules.
- **Required UniFi Dream Machine Pro Max controls:** **UniFi Dream Machine Pro
  Max** is the authoritative perimeter and VLAN/firewall appliance (reachability
  only, never platform identity or authorization):
  - Assign static DHCP reservations for both `home-agent-pi` wired `eth0`
    (`<PI_STATIC_LAN_IP>`, e.g., `198.51.100.10`) and Voice PE
    (`<VOICE_PE_STATIC_IP>`).
  - Confirm zero WAN port-forwards (`8123/tcp`, `443/tcp`, `22/tcp`) and zero
    Tailscale Funnel configuration.
- **Mandatory `eth0` Local network URL pin:** Because `home-agent-pi` is
  multi-homed (`eth0` household LAN + `tailscale0` `100.64.0.0/10`), operators
  MUST select wired `eth0` and explicitly pin **Settings → System → Network →
  Local network URL** to `http://<PI_STATIC_LAN_IP>:8123` so Home Assistant
  never advertises an unreachable Tailscale CGNAT address to Voice PE for TTS
  playback.
- **Host firewall & loopback isolation:** Because `home-assistant` runs in
  `network_mode: host`, Docker's `DOCKER-USER` `forward` chain does **not**
  filter Home Assistant traffic; host `nftables` `table inet secure_home_host`
  `chain input` (`policy drop`) is the authoritative host packet filter.
  `wyoming-whisper` and `wyoming-piper` run on the `voice_local` bridge
  (reachability only, never trust) publishing strictly `127.0.0.1:10300` and
  `127.0.0.1:10200` (never `0.0.0.0`, never `[::]`, never `5000/tcp`), backed by
  `docker_user_guard` dropping unsolicited external ingress into `br-*`.
- **Optional future IoT VLAN path preserved:** Placing Voice PE on a separate
  UniFi IoT VLAN remains documented as an optional future posture in
  [`docs/operations/home-assistant-container-lifecycle.md`](../../docs/operations/home-assistant-container-lifecycle.md#93-local-first-voice-processing-profiles-voice-local-and-home-assistant-voice-preview-edition-v1)
  (§§7.2 and 9.3), without modifying `deploy/pi/` during Stage A.

## Human-operated Stage A installation sequence

Follow the full runbooks in
[`docs/operations/home-assistant-container-lifecycle.md`](../../docs/operations/home-assistant-container-lifecycle.md)
and
[`docs/operations/pi-recovery-and-reproducibility.md`](../../docs/operations/pi-recovery-and-reproducibility.md)
as the reusable human-operator installation and clean-media rebuild procedure
(initial Stage A deployment on `home-agent-pi` was completed by owner
`@mikegtech` and retrospectively confirmed `2027-01-01` strictly for those
completed Stage A activities; coding agents never run live deployments):

1. **Stage A host packages & standalone memory-cgroup boot prep + reboot:**
   - Install Stage A host prerequisites first so `verify-host-readiness.sh` and
     encrypted backups succeed on the first run:
     `sudo apt-get install -y --no-install-recommends age zstd unattended-upgrades sqlite3 jq`.
   - Run `sudo bash deploy/pi/prepare-host.sh --apply --memory-cgroup-only`
     (FAT32-safe single-line `/boot/firmware/cmdline.txt` update), reboot
     `home-agent-pi`, and verify `docker info --format '{{.MemoryLimit}}'`
     returns `true` and `timedatectl status` reports `America/Chicago` synced.
2. **Stage A host prep & Phase 1 onboarding lock-down:**
   - Run `sudo bash deploy/pi/prepare-host.sh --apply --stage stage-a --lan-subnet "<LAN_SUBNET_CIDR>" --ha-firewall-phase phase1`
     (installs `10-secure-home-table-scoped.conf`, `/etc/docker/daemon.json`,
     `99-secure-home.conf`, `unattended-upgrades`, and Phase 1 non-loopback
     `8123/tcp` drop; retains `bluez` & `avahi-daemon`; preserves existing SSH,
     `authorized_keys`, `sudo`, and `tmux`; skips all Stage B provisioning).
   - Confirm a second SSH session, cancel `secure-home-remote-rollback.timer`,
     and run BOTH:
     - `sudo bash deploy/pi/verify-host-readiness.sh --stage stage-a --expected-ha-firewall-phase phase1 --require-onboarding-ready`
     - `sudo bash deploy/pi/check-drift.sh --stage stage-a`
     plus a separate external workstation probe confirming `:8123` is
     unreachable over LAN and Tailscale.
3. **Stage descriptor & launch containers:**
   - Create disjoint NVMe roots (`0750 root:root` `/var/lib/home-assistant`,
     `/var/lib/home-assistant/wyoming/{whisper,piper}`,
     `/opt/secure-home/home-assistant`; `0700 root:root`
     `/var/lib/home-assistant/config`, `/var/lib/home-assistant/backups`), copy
     `docker-compose.yml` and a customized `.env` (from `.env.example`) into
     `/opt/secure-home/home-assistant/`, pull pinned `linux/arm64` digests, and
     launch `docker compose -f /opt/secure-home/home-assistant/docker-compose.yml --profile voice-local up -d`
     (omit `--profile voice-local` for core Home Assistant only).
   - Verify `home-assistant`, `wyoming-whisper`, and `wyoming-piper` report
     `healthy` and `sudo ss -tlpn | grep -E ':(10200|10300)\b'` lists strictly
     `127.0.0.1:10200` and `127.0.0.1:10300`.
4. **Phase 1 private owner onboarding (SSH loopback tunnel ONLY):**
   - From the operator workstation, open
     `ssh -N -L 127.0.0.1:8123:127.0.0.1:8123 home-pi` and navigate to
     `http://127.0.0.1:8123`.
   - Create the unique non-default owner account, enable **TOTP MFA**
     immediately, and store owner credentials + the **TOTP secret (seed / OTP
     URI)** in **1Password** (plus an optional secondary authenticator device;
     Home Assistant's built-in `auth_module.totp` does **not** issue recovery
     codes). For root-on-Pi lockout recovery:
     - **Password reset (interactive in-container `homeassistant.scripts.auth`):**
       Never pass plaintext passwords in host `sudo docker exec` arguments (which
       exposes credentials in `sudo` audit logs and Docker CLI argv) and never
       pass `--` to `python3 -m homeassistant --script auth` (HA `2026.12.4`'s
       outer `nargs=argparse.REMAINDER` parser rejects `--` with exit `2` and
       echoes the password to stderr). Follow **Account lockout recovery** below
       to prompt interactively inside the container, invoke
       `homeassistant.scripts.auth.run(...)` directly with `--`, confirm both
       `"Password changed"` and `"Auth valid"` fail-closed, restart
       `home-assistant`, verify interactive login (password + TOTP), and update
       **1Password**.
     - **Shared `.storage/auth_module.totp` recovery:**
       `/var/lib/home-assistant/config/.storage/auth_module.totp` is a **shared
       store for ALL Home Assistant users** — moving or removing the file
       disables TOTP MFA for **every user** on the instance (on multi-user
       instances, stop `home-assistant` and remove only the locked-out user's
       entry with `jq` instead of disabling MFA for all accounts). Always stop
       `home-assistant` first, move the original file into root-only `0700`
       `/var/lib/home-assistant/backups/` with strict `0600` (`root:root`)
       permissions (NEVER `/tmp`, NEVER world-readable), immediately re-enroll
       TOTP MFA under **Profile → Security** for every affected user, store the
       new secret in **1Password**, verify login requires TOTP, shred/remove
       the temporary backup copy, and take a fresh verified encrypted backup.
   - **UI-managed HTTP server IP banning (`2026.12.4`):** Do **not** add an
     `http:` block to `configuration.yaml` (`2026.12.4` migrates `http:` YAML
     once to `.storage/http` and ignores subsequent YAML with repair issue
     `yaml_still_present_after_migration`, `breaks_in_ha_version="2027.2.0"`;
     fresh installs default to `login_attempts_threshold: -1`, leaving
     automated IP banning inactive until set in the UI). Open **Settings →
     System → Network → HTTP server**, keep **Enable IP banning** enabled,
     set **Login attempts before ban** (`login_attempts_threshold`) to **`5`**,
     save (stages `.storage/http` `pending` and restarts HA), and confirm
     within the **5-minute confirmation trial** so `pending` promotes to
     `stable` (`pending: null`; unconfirmed or failed changes auto-revert after
     5 minutes). Verify `/var/lib/home-assistant/config/.storage/http` on Pi
     NVMe as `root` (`data.stable.ip_ban_enabled == true`,
     `data.stable.login_attempts_threshold == 5`, `data.pending == null`,
     `data.yaml_migration_done == true`, zero `http:` block in
     `configuration.yaml`, and zero HTTP repair issues in the UI). If
     `127.0.0.1` is ever accidentally banned during SSH-tunnel login, remove
     the entry from `/var/lib/home-assistant/config/ip_bans.yaml` and restart
     `home-assistant`.
   - Keep `recorder` purge retention (`purge_keep_days: 14`, `auto_purge: true`)
     and `logger: { default: warning }` in Pi NVMe
     `/var/lib/home-assistant/config/configuration.yaml` (still supported in
     YAML), then close the SSH tunnel (`Ctrl+C`).
5. **Backup #1 (post-onboarding encrypted snapshot):**
   - Run Cold Method A (`PRAGMA integrity_check;` = `ok`, `age -e -R` using
     public recipient file only, excluding `/var/lib/home-assistant/wyoming/`,
     writing post-encryption manifest and optional `ssh-keygen -Y sign`), copy
     off-host, record the trusted 5-tuple (`timestamp_utc`, `archive_filename`,
     `archive_sha256`, `manifest_sha256`, `repo_digest`) off-storage in
     **1Password**, and run workstation `0700`/`0600` freeze-and-verify + test
     decrypt.
6. **Phase 2 household LAN transition:**
   - Run `sudo bash deploy/pi/prepare-host.sh --apply --stage stage-a --lan-subnet "<LAN_SUBNET_CIDR>" --ha-firewall-phase phase2`,
     confirm second SSH session, cancel `secure-home-remote-rollback.timer`,
     and verify `sudo bash deploy/pi/verify-host-readiness.sh --stage stage-a --expected-ha-firewall-phase phase2`,
     `sudo bash deploy/pi/check-drift.sh --stage stage-a`, and separate
     external LAN/Tailscale `:8123` reachability.
7. **Local Voice PE Assist setup & physical `"Okay Nabu, what time is it?"` acceptance:**
   - Pin **Settings → System → Network → Local network URL** explicitly to
     `http://<PI_STATIC_LAN_IP>:8123` (preferring `eth0`).
   - Provision Voice PE onto `<DEFAULT_HOUSEHOLD_SSID>` (`<LAN_SUBNET_CIDR>`),
     adopt via the Home Assistant **ESPHome** integration, and save the ESPHome
     Noise encryption key in **1Password**.
   - Add two **Wyoming Protocol** integrations pointing to loopback:
     - Whisper STT: `127.0.0.1` port `10300`
     - Piper TTS: `127.0.0.1` port `10200`
   - Configure the default **Assist** pipeline using **Home Assistant** built-in
     local Conversation agent + **faster-whisper** (`127.0.0.1:10300`) +
     **piper** (`127.0.0.1:10200`), bind Voice PE with on-device
     `microWakeWord` (`Okay Nabu`), and verify **`"Okay Nabu, what time is it?"`**
     end-to-end locally over household LAN/loopback with zero cloud speech
     (guaranteed WAN-outage availability and offline cold-start qualification
     remain **UNVERIFIED and owner-deferred** from the immediate Stage A
     milestone).
8. **Backup #2 (post-Voice-PE encrypted snapshot):**
   - Immediately run Cold Method A again to capture the configured Voice PE
     ESPHome integration and Whisper/Piper Assist pipeline (still excluding
     `/var/lib/home-assistant/wyoming/`), transfer off-host, and record its
     trusted 5-tuple in **1Password**.

## Offline Whisper startup transition and controlled model refresh

On `rhasspy/wyoming-whisper:3.13.0`, `WYOMING_WHISPER_OFFLINE` defaults to `0`
so initial startup downloads both the faster-whisper model weights and the
`openai/whisper-tiny` tokenizer into `/var/lib/home-assistant/wyoming/whisper`
(`/data`). Once initial acquisition succeeds, transition to strict offline
startup so cold restarts avoid outbound Hugging Face calls:

1. **Verify both model AND tokenizer caches are complete and resolved on Pi NVMe (fail-closed; run as `root` / `sudo bash`):**
   Because `/var/lib/home-assistant/wyoming/whisper` is `0750 root:root`, run
   this verifier as `root` (for example, `sudo bash <<'EOF' ... EOF`). It
   checks directory readability, single-line strict-allowlist `refs/main`
   revision references, resolved `snapshots/<rev>/` directories, resolved
   non-empty regular files (`config.json`, `model.bin`, `vocabulary.txt` or
   `vocabulary.json`, and `tokenizer.json` — rejecting dangling symlinks and
   0-byte files), and zero `blobs/*.incomplete` downloads (traversing symlinked
   `blobs/` directories):

   ```bash
   set -euo pipefail
   WHISPER_DIR="${WHISPER_DIR:-/var/lib/home-assistant/wyoming/whisper}"
   if [ ! -d "$WHISPER_DIR" ] || [ ! -r "$WHISPER_DIR" ] || [ ! -x "$WHISPER_DIR" ]; then
     echo "UNREADABLE_WHISPER_DIR: ${WHISPER_DIR} (run as root / sudo bash)" >&2
     exit 1
   fi

   resolve_hf_snapshot() {
     repo_dir="$1"
     ref_file="${repo_dir}/refs/main"
     if [ ! -f "$ref_file" ] || [ ! -s "$ref_file" ]; then
       echo "MISSING_OR_EMPTY_REF: ${ref_file}" >&2
       return 1
     fi
     if ! line_count="$(awk 'END { print NR }' "$ref_file")"; then
       echo "REF_READ_FAILED: ${ref_file}" >&2
       return 1
     fi
     if [ "$line_count" -ne 1 ]; then
       echo "MULTILINE_REF: ${ref_file}" >&2
       return 1
     fi
     IFS= read -r rev < "$ref_file" || true
     rev="${rev%$'\r'}"
     case "$rev" in
       ""|"."|".."|-*|*..*|*[!A-Za-z0-9._-]*)
         echo "INVALID_REF_REVISION: ${ref_file}" >&2
         return 1
         ;;
     esac
     if [ -d "${repo_dir}/blobs" ]; then
       if ! incomplete="$(find "${repo_dir}/blobs/" -name '*.incomplete')"; then
         echo "BLOBS_SCAN_FAILED: ${repo_dir}/blobs" >&2
         return 1
       fi
       if [ -n "$incomplete" ]; then
         echo "INCOMPLETE_DOWNLOAD_BLOB: ${incomplete}" >&2
         return 1
       fi
     fi
     snap_dir="${repo_dir}/snapshots/${rev}"
     if [ ! -d "$snap_dir" ]; then
       echo "MISSING_SNAPSHOT_DIR: ${snap_dir}" >&2
       return 1
     fi
     printf '%s\n' "$snap_dir"
   }

   require_nonempty_file() {
     file_path="$1"
     if [ ! -f "$file_path" ] || [ ! -s "$file_path" ]; then
       echo "MISSING_OR_EMPTY_FILE: ${file_path}" >&2
       return 1
     fi
   }

   model_snap="$(resolve_hf_snapshot "${WHISPER_DIR}/models--rhasspy--faster-whisper-tiny-int8")"
   require_nonempty_file "${model_snap}/config.json"
   require_nonempty_file "${model_snap}/model.bin"
   if ! (require_nonempty_file "${model_snap}/vocabulary.txt" 2>/dev/null \
     || require_nonempty_file "${model_snap}/vocabulary.json" 2>/dev/null); then
     echo "MISSING_OR_EMPTY_VOCABULARY: ${model_snap}/vocabulary.{txt,json}" >&2
     exit 1
   fi

   tok_snap="$(resolve_hf_snapshot "${WHISPER_DIR}/hub/models--openai--whisper-tiny")"
   require_nonempty_file "${tok_snap}/tokenizer.json"

   echo "OK: Whisper model and tokenizer caches verified (${model_snap}, ${tok_snap})"
   ```

2. **Enable offline startup and recreate `wyoming-whisper`:**
   - Set `WYOMING_WHISPER_OFFLINE=1` in `/opt/secure-home/home-assistant/.env`
     (which sets both `HF_HUB_OFFLINE=1` and `WYO_WHISPER_LOCAL_FILES_ONLY=1`
     on `wyoming-whisper`; `wyoming-piper` already loads cached `.onnx` +
     `.onnx.json` offline without env vars).
   - Recreate strictly `wyoming-whisper`:
     `sudo docker compose -f /opt/secure-home/home-assistant/docker-compose.yml --profile voice-local up -d --no-deps wyoming-whisper`
     and confirm `sudo docker inspect --format '{{.State.Health.Status}}' wyoming-whisper`
     reports `healthy` (if either model or tokenizer cache is missing, startup
     fails clearly with `LocalEntryNotFoundError` / `OfflineModeIsEnabled`).
3. **Controlled model or digest refresh:** Temporarily set
   `WYOMING_WHISPER_OFFLINE=0`, update the model or pinned `linux/arm64` digest,
   recreate `wyoming-whisper`, re-run the fail-closed cache check above, then
   restore `WYOMING_WHISPER_OFFLINE=1` and recreate.

### Upgrading an existing Stage A deployment (`67fa8748` → PR `#198` descriptor)

When upgrading an already-deployed Stage A host originally staged from
`67fa8748` to the updated offline-capable descriptor without disturbing
`home-assistant` or `wyoming-piper`:

1. **Back up existing `.env` and `docker-compose.yml` (`0600` in root-only `0700` backups dir — never overwrite `.env` wholesale with `.env.example`):**

   ```bash
   set -euo pipefail
   umask 077
   TS="$(date -u +%Y%m%dT%H%M%SZ)"
   sudo install -m 0600 /opt/secure-home/home-assistant/.env \
     "/var/lib/home-assistant/backups/ha-env.${TS}.bak"
   sudo install -m 0600 /opt/secure-home/home-assistant/docker-compose.yml \
     "/var/lib/home-assistant/backups/ha-compose.${TS}.bak"
   ```

2. **Stage the updated `docker-compose.yml` (`0644`) and verify exact `sha256sum` parity with the checked-out repository copy (using `sudo sha256sum` to traverse `0750 root:root` `/opt/secure-home/home-assistant` and failing closed on mismatch):**

   ```bash
   set -euo pipefail
   SRC_COMPOSE="${SRC_COMPOSE:-deploy/home-assistant/docker-compose.yml}"
   DST_COMPOSE="${DST_COMPOSE:-/opt/secure-home/home-assistant/docker-compose.yml}"
   sudo install -o root -g root -m 0644 "$SRC_COMPOSE" "$DST_COMPOSE"
   src_sha="$(sha256sum "$SRC_COMPOSE" | awk '{print $1}')"
   dst_sha="$(sudo sha256sum "$DST_COMPOSE" | awk '{print $1}')"
   if [ -z "$src_sha" ] || [ "$src_sha" != "$dst_sha" ]; then
     echo "COMPOSE_SHA256_MISMATCH: src=${src_sha} dst=${dst_sha}" >&2
     exit 1
   fi
   printf 'OK: docker-compose.yml sha256 verified (%s)\n' "$dst_sha"
   ```

3. **Run the fail-closed Whisper cache readiness check above** (confirming
   `refs/main`, resolved `snapshots/<rev>/`, non-empty `config.json`,
   `model.bin`, `vocabulary.txt`/`vocabulary.json`, `tokenizer.json`, zero
   dangling symlinks, and zero `.incomplete` blobs).
4. **Add/update `WYOMING_WHISPER_OFFLINE=1` in `/opt/secure-home/home-assistant/.env`**
   (preserving all existing `.env` settings) and verify effective Compose
   rendering:

   ```sh
   sudo docker compose -f /opt/secure-home/home-assistant/docker-compose.yml \
     --profile voice-local config
   # Confirm wyoming-whisper renders HF_HUB_OFFLINE: "1" and WYO_WHISPER_LOCAL_FILES_ONLY: "1",
   # while home-assistant and wyoming-piper remain unchanged.
   ```

5. **Recreate `wyoming-whisper` ONLY and verify runtime environment, health, logs, and loopback listeners:**

   ```sh
   sudo docker compose -f /opt/secure-home/home-assistant/docker-compose.yml \
     --profile voice-local up -d --no-deps wyoming-whisper
   sudo docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' wyoming-whisper
   # Expect: HF_HUB_OFFLINE=1, WYO_WHISPER_LOCAL_FILES_ONLY=1, HF_HOME=/data
   sudo docker inspect --format 'Status={{.State.Status}} Health={{.State.Health.Status}} Restarts={{.RestartCount}}' wyoming-whisper
   # Expect: Status=running Health=healthy Restarts=0
   sudo docker logs --tail 100 wyoming-whisper
   # Expect: Ready (zero Hugging Face / offline errors)
   sudo ss -tlpn | grep -E ':(10200|10300)\b'
   # Expect strictly 127.0.0.1:10200 and 127.0.0.1:10300
   ```

6. **Explicit rollback:** Set `WYOMING_WHISPER_OFFLINE=0` (or restore the
   backed-up `0600` `.env` and `docker-compose.yml` from
   `/var/lib/home-assistant/backups/`), recreate strictly `wyoming-whisper` via
   `sudo docker compose -f /opt/secure-home/home-assistant/docker-compose.yml --profile voice-local up -d --no-deps wyoming-whisper`,
   re-verify Whisper cache readiness and `healthy` status, and re-enable
   `WYOMING_WHISPER_OFFLINE=1` only after verification passes.

> **Verification boundary for offline Whisper startup:**
> - **Static Compose validation & pinned-image source verification:** Verified
>   offline against `rhasspy/wyoming-whisper@sha256:cc2de7bc...` (`HF_HOME=/data`,
>   `WYO_WHISPER_LOCAL_FILES_ONLY` + `HF_HUB_OFFLINE`) and
>   `tests/test_home_assistant_deploy.py`.
> - **Disposable-fixture cache check:** Verified offline by executing the exact
>   fenced snippet above in `tests/test_home_assistant_deploy.py` (covering
>   symlinked HF caches, incomplete blobs, 0-byte files, missing/empty/invalid
>   `refs/main`, missing weights/config/vocabulary/tokenizer, and dangling
>   symlinks).
> - **Live WAN-outage availability & offline cold-start runtime verification:**
>   **Explicitly UNVERIFIED and owner-deferred** from the immediate Stage A
>   milestone (never represented as successfully tested; no additional outage
>   testing scheduled). During the owner's breaker-based outage test (not a
>   controlled WAN-only test), household voice functionality was unavailable and
>   resumed automatically when internet service was restored, without
>   configuration changes. Local speech processing, existing offline
>   capabilities, and all fail-closed authorization and safety behavior remain
>   preserved unchanged.

## Encrypted backup, recovery, and schema-safe digest upgrades

- **Public-key-only `age -e -R` backups:** `home-agent-pi` holds ONLY the public
  recipient file (`/opt/secure-home/config/backup-age-recipients.txt`). The
  `age` private decryption key lives strictly off-Pi in **1Password** (primary
  vault), complemented by optional secondary digital custody (e.g., in a second
  password manager such as Bitwarden) **and** a separate printed physical
  offline recovery sheet. `/var/lib/home-assistant/wyoming/` is excluded so
  backups stay compact and secret-scoped.
- **Clean-media / replacement-hardware recovery offline bootstrap:** Because
  `/var/lib/home-assistant/wyoming/` is excluded from encrypted config backups,
  a clean-media restore starts with an empty Whisper/Piper cache and MUST
  initially launch `--profile voice-local` with **`WYOMING_WHISPER_OFFLINE=0`**
  so `wyoming-whisper` downloads model weights + tokenizer and `wyoming-piper`
  downloads its `<voice>.onnx` + `<voice>.onnx.json` files. After startup, run
  the full Whisper cache readiness check above and confirm Piper's cached
  `<voice>.onnx` + `<voice>.onnx.json` are non-empty under
  `/var/lib/home-assistant/wyoming/piper`; **only then** set
  `WYOMING_WHISPER_OFFLINE=1` and recreate `wyoming-whisper`
  (`up -d --no-deps wyoming-whisper`) to restore strict offline startup.
- **Off-storage authenticity, rollback resistance, and planned UniFi NAS tier:**
  Never trust an adjacent `.sha256` sidecar on backup storage alone. Record the
  trusted 5-tuple (`timestamp_utc`, `archive_filename`, `archive_sha256`,
  `manifest_sha256`, `repo_digest`) in **1Password** (optionally paired with
  `ssh-keygen -Y sign` / `verify` in namespace `secure-home-backup`). Before
  streaming `age -d` on restore, freeze private `0600` copies in a `0700`
  workstation temp dir and verify exact **1Password** parity. The planned
  off-host backup destination uses a local **UniFi NAS** with **native
  NAS-managed replication to AWS S3 or UniFi Cloud Storage** (no custom
  cloud-storage adapters), deferred until NAS arrival alongside automated
  recurring backups and the `HA-O4` clean-media restore drill. Bare-metal
  replacement-hardware restore stays explicitly classified **UNVERIFIED** until
  live drill `HA-O4` completes.
- **Schema-safe digest upgrade & rollback:** Before bumping any pinned digest:
  1. Read every intermediate release note and verify the new `linux/arm64`
     SHA-256 manifest digest.
  2. Capture a Cold Method A pre-upgrade backup (recording pre-upgrade
     `repo_digest` in **1Password**).
  3. Run an offline read-only compatibility check (`--network none`,
     `/var/lib/home-assistant/config:/config:ro`,
     `python -m homeassistant --script check_config --config /config`).
  4. **Never downgrade `HA_IMAGE_DIGEST` across a SQLite recorder schema
     migration without restoring the matching pre-upgrade snapshot.** On
     rollback, stop cleanly (`stop_grace_period: 60s`), move failed `/config`
     aside, freeze-and-verify + restore the pre-upgrade snapshot with
     fail-closed `PRAGMA integrity_check;` = `ok`, and revert `HA_IMAGE_DIGEST`
     to the manifest's exact pre-upgrade `repo_digest`.

## Account lockout recovery (password reset & shared `.storage/auth_module.totp`)

For root-on-Pi password recovery on Home Assistant `2026.12.4`, prompt
interactively **inside** the container so credentials never appear in host
`sudo` audit logs, Docker CLI argv, `/proc/<pid>/cmdline`, or shell history,
and invoke `homeassistant.scripts.auth.run(...)` directly (bypassing
`homeassistant/__main__.py`'s `nargs=argparse.REMAINDER` outer parser while
protecting leading-dash values with `--` and failing closed when `auth.py`
prints `"User not found"` or `"Auth invalid"` while exiting `0`):

```bash
# Run interactively on home-agent-pi (credentials stay strictly inside the container TTY —
# never in host sudo audit logs, Docker CLI argv, /proc/<pid>/cmdline, or shell history):
set -euo pipefail
sudo docker exec -it home-assistant python3 -c '
import contextlib, getpass, io, sys
from homeassistant.scripts import auth

user = input("Username: ").strip()
pw = getpass.getpass("New password: ")
confirm = getpass.getpass("Confirm new password: ")
if not user or not pw:
    sys.exit("Username and password must be non-empty")
if pw != confirm:
    sys.exit("Password confirmation mismatch")

def redact(text: str) -> str:
    return text.replace(pw, "[REDACTED]") if pw else text

def invoke(args: list[str], expected: str, forbidden: str) -> None:
    out_buf, err_buf = io.StringIO(), io.StringIO()
    try:
        with contextlib.redirect_stdout(out_buf), contextlib.redirect_stderr(err_buf):
            auth.run(args)
    except SystemExit as exc:
        if exc.code not in (None, 0):
            code_str = redact(str(exc.code))
            detail = redact((err_buf.getvalue() or out_buf.getvalue() or str(exc.code)).strip())
            sys.exit(f"auth {args[2]} failed (exit {code_str}): {detail}")
    except Exception as exc:
        detail = redact(str(exc))
        sys.exit(f"auth {args[2]} raised {type(exc).__name__}: {detail}")
    lines = [ln.strip() for ln in out_buf.getvalue().splitlines() if ln.strip()]
    if forbidden in lines or expected not in lines:
        detail = redact((out_buf.getvalue() + "\n" + err_buf.getvalue()).strip())
        sys.exit(f"auth {args[2]} did not confirm {expected!r}: {detail}")

invoke(["-c", "/config", "change_password", "--", user, pw], "Password changed", "User not found")
invoke(["-c", "/config", "validate", "--", user, pw], "Auth valid", "Auth invalid")
print("OK: Password changed and validated")
'
sudo docker compose -f /opt/secure-home/home-assistant/docker-compose.yml restart home-assistant
```

Wait for `home-assistant` to report `healthy`, verify interactive login
(password + TOTP), and update **1Password** immediately.

## Failure modes

| Failure mode | Detection | Mitigation / recovery |
|---|---|---|
| Kernel `memory` cgroups disabled (`MemoryLimit=false`) | `docker info --format '{{.MemoryLimit}}'` | Hard pre-launch gate: run `prepare-host.sh --apply --memory-cgroup-only` + reboot before launch. |
| Unclaimed `:8123` reachable on LAN/Tailscale | `verify-host-readiness.sh --stage stage-a --expected-ha-firewall-phase phase1 --require-onboarding-ready` + external workstation probe | Keep Phase 1 `nftables` drop active until owner account + TOTP MFA + Backup #1 succeed. |
| Voice PE triggers wake word but plays no TTS audio | Missing audio reply on `"Okay Nabu, what time is it?"` | Pin `Settings → System → Network → Local network URL` explicitly to `http://<PI_STATIC_LAN_IP>:8123` (wired `eth0`). |
| First `--profile voice-local` startup takes > 60s | `docker logs wyoming-whisper wyoming-piper` | One-time model weight download into `/var/lib/home-assistant/wyoming/`; `start_period: 300s` absorbs first-boot fetch before healthcheck fails. |
| `wyoming-whisper` fails startup with `WYOMING_WHISPER_OFFLINE=1` | `LocalEntryNotFoundError` / `OfflineModeIsEnabled` in `docker logs wyoming-whisper` | Run the fail-closed Whisper cache check (`refs/main`, resolved `snapshots/<rev>/`, non-empty `config.json`/`model.bin`/`vocabulary.{txt,json}`/`tokenizer.json`, zero `.incomplete` blobs); temporarily set `WYOMING_WHISPER_OFFLINE=0` and recreate `wyoming-whisper` (`up -d --no-deps wyoming-whisper`) to acquire missing cache, re-verify, then restore `1`. |
| Owner TOTP device lost, password forgotten, or `127.0.0.1` banned | Login rejected / HTTP `403` over SSH tunnel | Restore TOTP from **1Password** secret (HA `auth_module.totp` does not issue recovery codes). For root-on-Pi TOTP reset, stop `home-assistant` first and note `.storage/auth_module.totp` is a **shared store for ALL users** (on multi-user instances remove only the locked-out user's entry with `jq`); move original file into `0700` `/var/lib/home-assistant/backups/` at `0600` `root:root` (never `/tmp`), re-enroll TOTP MFA immediately for every affected user, update **1Password**, shred/remove the temp copy, and take a fresh encrypted backup. For password reset, run the interactive in-container **Account lockout recovery** snippet above (invoking `homeassistant.scripts.auth.run` with `--`, confirming `"Password changed"` + `"Auth valid"`, then restarting `home-assistant`, verifying login, and updating **1Password**). Clear loopback ban in `ip_bans.yaml` + restart. |
| SQLite `home-assistant_v2.db` corruption on stop or downgrade | `PRAGMA integrity_check;` ≠ `ok` | `stop_grace_period: 60s` preserves WAL flush; never downgrade digest without restoring matching pre-upgrade backup snapshot. |
| Damaged host provenance or `nftables` rollback failure | `prepare-host.sh` exits `2` or `rollback-status.json` `restored: false` | Inspect `<rollback-dir>/rollback-status.json`; recover explicitly via `prepare-host.sh --confirm-provenance-recovery` with explicit `--stage` and `--ha-firewall-phase`. |

## Offline static verification (safe to run locally and in CI — zero container launches)

```sh
# 1. Core-only default rendering (must succeed with empty env — excludes voice-local):
docker compose -f deploy/home-assistant/docker-compose.yml config --quiet

# 2. Full V1 local-first voice profile rendering (with explicit .env.example):
docker compose -f deploy/home-assistant/docker-compose.yml \
  --env-file deploy/home-assistant/.env.example \
  --profile voice-local config --quiet

# 3. Offline Whisper mode rendering (WYOMING_WHISPER_OFFLINE=1):
WYOMING_WHISPER_OFFLINE=1 docker compose -f deploy/home-assistant/docker-compose.yml \
  --profile voice-local config --quiet

# 4. Wildcard profile rendering:
docker compose -f deploy/home-assistant/docker-compose.yml --profile '*' config --quiet

# 5. Deterministic Python regression & security-boundary suite:
uv run pytest tests/test_home_assistant_deploy.py

# 6. Repository scaffold, secret scan, and governance checks:
bash scripts/validate-scaffold.sh && bash scripts/scan-secrets.sh
node scripts/check-governance-state.mjs --json
```
