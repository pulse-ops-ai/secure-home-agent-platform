# Runbook: Home Assistant Container installation, hardening, and lifecycle on `home-agent-pi`

Defines the end-to-end operational strategy, host prerequisites, container
runtime specification (including optional V1 local-first voice processing under
`profiles: [voice-local]` for **Home Assistant Voice Preview Edition**), LAN
discovery and `nftables` boundary, privilege and radio isolation, encrypted
off-host backup, schema-safe upgrade rollback, bare-metal hardware restore, and
Stage A / Stage B authorization matrix for running **Home Assistant Container**
on Debian 13 ARM64 (`home-agent-pi`).

> **Status: Stage A operational closeout recorded on `2027-01-01`
> (retrospectively confirmed by owner `@mikegtech`); Stage B and deferred
> drills (`HA-O4`) remain gated.**
>
> This runbook is the operational companion to
> [ADR-0028](../decisions/ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md)
> (consult [`governance/STATE.md`](../../governance/STATE.md) for current
> decision lifecycle). The inert Stage A deployment descriptor lives in
> [`deploy/home-assistant/`](../../deploy/home-assistant/README.md); live
> household Home Assistant config and downloaded voice model weights remain
> permanently excluded from Git.
>
> - **Retrospective owner confirmation (`2027-01-01`):** Owner `@mikegtech`
>   explicitly confirmed on `2027-01-01` that the completed Stage A physical
>   deployment and operator activities on `home-agent-pi`
>   (`2026-12-31` – `2027-01-01`) were owner-authorized and personally performed
>   by the owner. This retrospective confirmation applies **exclusively** to
>   those completed Stage A operator activities and grants **zero** additional
>   live infrastructure authority:
>   1. Physical installation and operation of Home Assistant Container
>      (`2026.12.4`, pinned `linux/arm64` digest) on `home-agent-pi`.
>   2. Local Wyoming Whisper (`3.13.0`), Piper (`2.5.7`), and built-in
>      Conversation integration on loopback (`127.0.0.1:10300`,
>      `127.0.0.1:10200`).
>   3. Physical Voice Preview Edition onboarding (pinned `eth0` Local network
>      URL, ESPHome Noise key in 1Password) and successful local voice
>      interaction.
>   4. Both encrypted milestone backups (**Backup #1** post-onboarding and
>      **Backup #2** post-Voice-PE, `age -e -R` excluding
>      `/var/lib/home-assistant/wyoming/`).
>   5. Printed physical offline emergency recovery sheet for the `age` private
>      key.
>   6. Secondary digital recovery-key custody (Bitwarden alongside primary
>      1Password vault).
>   7. Tailscale key-expiration remediation on `home-agent-pi`.
>   8. GitHub CLI (`gh`) logout on the production Pi.
>   9. Onboard Bluetooth integration housekeeping (unused integration disabled).
> - **WAN outage observation & owner disposition (honest verification
>   boundary):** During the owner's breaker-based outage test, household voice
>   functionality was unavailable; normal operation resumed automatically when
>   internet service was restored, without configuration changes. That test was
>   **not** a controlled WAN-only test. Guaranteed WAN-outage availability and
>   offline cold-start qualification are removed from the immediate Stage A
>   product milestone and remain explicitly recorded as **UNVERIFIED and
>   owner-deferred** (never represented as successfully tested; no additional
>   outage testing is scheduled). Local speech processing, existing offline
>   capabilities, and all fail-closed authorization and safety behavior
>   ([ADR-0002](../decisions/ADR-0002-adopt-hybrid-home-deployment-profile.md),
>   [ADR-0009](../decisions/ADR-0009-define-degraded-mode-and-offline-authorization.md))
>   are **preserved unchanged**.
> - **Explicitly deferred until UniFi NAS arrival:** Task `3.2` / `HA-O4`
>   clean-media/replacement-hardware restore drill, automated recurring encrypted
>   backups, UniFi NAS integration, and native NAS-managed remote backup
>   replication.
> - **Coding agents may NEVER run deployment commands or touch a live host**
>   ([`deploy/AGENTS.md`](../../deploy/AGENTS.md)).
> - **Stage A independence & Stage B gate:** Stage A remains **proven
>   independent** of Proposed ADR-0025 (`U10` / Bitwarden), Proposed ADR-0026
>   (`U8` / OpenFGA), agent runners / workload identity (`ADR-0020`/`ADR-0027`),
>   cloud speech providers, and Gridwise (§9.3, §14, §15). **Stage B** (Secure
>   Home control-plane read-only integration — including later governed
>   read-only household voice requests such as **`"Okay Nabu, is my garage
>   closed?"`**) remains strictly gated on Proposed
>   [ADR-0025](../decisions/ADR-0025-select-home-assistant-credential-strategy.md),
>   Proposed
>   [ADR-0026](../decisions/ADR-0026-choose-household-openfga-topology.md),
>   Proposed
>   [ADR-0027](../decisions/ADR-0027-select-agent-run-workload-identity.md)
>   (for governed agent runs), live ADR-0021/ADR-0023 governance acceptance
>   transitions, and explicit Stage B authorization.

## Audience, external infrastructure, and prerequisites

- **Audience:** The household owner or an explicitly authorized human operator
  with local console or SSH access to the Raspberry Pi 5 (`home-agent-pi`).
- **Human operator authority vs. coding-agent authoring authority:**
  - **Human operator authority** governs all live host administration,
    deployment execution, onboarding, and recovery on `home-agent-pi` via local
    console or existing SSH, `tmux`, and `sudo`.
  - **Coding-agent authoring authority** (`home-agent-pi-operations` denotes
    ownership/expertise for the target Pi) operates strictly from dedicated
    engineering infrastructure — preserving long-lived `tmux` / Claude Remote
    Control sessions on an engineering host — without requiring or implying a
    coding-agent CLI installed on the production Pi, ambient administrative SSH
    access, interactive owner credentials, Docker socket access, unrestricted
    logs, household secrets, or GitHub write credentials. Any future Pi
    diagnostics run solely through explicitly authorized, restricted, read-only
    observation interfaces.
- **Owner-selected Track 4 Path 1B operating choices:**
  - **Path 1B deployment model (including optional `profiles: [voice-local]`):**
    Version-controlled, inert, digest-pinned descriptor under
    `deploy/home-assistant/` (governed by ADR-0028), supporting both standalone
    Home Assistant Container and optional loopback-only local Wyoming STT/TTS
    companions (`rhasspy/wyoming-whisper`, `rhasspy/wyoming-piper`) for existing
    **Home Assistant Voice Preview Edition** hardware; household config, UI
    state, `.storage/`, and recorder DB live exclusively on Pi NVMe
    (`/var/lib/home-assistant/config`) + encrypted off-host backups, while
    cached voice model weights live separately in
    `/var/lib/home-assistant/wyoming/` (never in Git and excluded from config
    backups).
  - **Operator credential vault (`solar-pi` operating model):** **1Password**
    is the preferred operator credential vault for Stage A owner credentials,
    the TOTP MFA secret (seed / OTP URI; Home Assistant's built-in
    `auth_module.totp` does **not** issue recovery codes), the Voice PE ESPHome
    Noise encryption key, and the off-Pi `age` private decryption key.
    **Bitwarden Secrets Manager (`bws`) is NOT required for Stage A** (it
    remains documented solely as a future Stage B machine-secret option under
    Proposed ADR-0025).
  - **SSH hardening is OPTIONAL and explicitly DEFERRED for Stage A:** Preserve
    existing SSH authentication, `authorized_keys`, `sudo`, and `tmux` setup on
    `home-agent-pi`; do **not** require `sshd` mutation as a Stage A standalone
    Home Assistant prerequisite.
  - **Headless operation with recovery capability & autologin posture:** Target
    headless `multi-user.target` while preserving physical local HDMI/keyboard
    console recovery; disable automatic login during future authorized host
    prep without removing local recovery login access.
  - **Retained host services:** Retain onboard Bluetooth (`bluez` / `hci0`) and
    `avahi-daemon` (UDP `5353` mDNS) on `home-agent-pi`. Disable printing
    (`cups*`) and `ModemManager.service` **only conditionally** after confirming
    no operational dependencies (matching PR #181's opt-in
    `--disable-modem-manager` — required strictly before attaching a USB
    Zigbee/Z-Wave/Thread serial coordinator).
  - **External UniFi Dream Machine Pro Max (UDM Pro Max) network perimeter:**
    **UniFi Dream Machine Pro Max** is the authoritative network perimeter,
    VLAN segmentation, and network security appliance (including static DHCP
    reservations for wired `eth0` and Voice PE), while `home-agent-pi` retains
    lightweight host `nftables`, `docker_user_guard`, table-scoped rollback,
    and drift detection (explicitly NOT expanding into a general network policy
    engine, outbound filtering framework, UniFi automation platform, or extra
    firewall service; reachability only, never platform identity or
    authorization per ADR-0002).
  - **Tailscale server identity & ACL hygiene:** Keep Tailscale strictly as
    private connectivity (zero Tailscale Funnel). Tailscale key-expiration
    remediation on `home-agent-pi` was completed by the human owner during
    Stage A closeout (`2027-01-01`); restricted ACL hardening and dedicated
    tagged server-identity conventions remain documented for ongoing hygiene and
    clean-media rebuilds.
  - **Zero coupling to Secure Home control-plane services:** Standalone Stage A
    Home Assistant has **zero** dependency on or coupling to OpenFGA, agent
    runners, workload identity, Bitwarden `bws`, or Gridwise, and Stage A host
    prep MUST use `--stage stage-a` (zero accidental Stage B `secure-home` user,
    `openfga`/`audit-buffer` directories, or `/run/secure-home/secrets` mount).
- **Prerequisite baselines (reused directly for Stage A readiness and recovery):**
  1. [`pi-bootstrap.md`](pi-bootstrap.md) — initial Debian 13 ARM64 checkout
     and repository verification.
  2. Track 3 Pi host-hardening & reproducibility baseline
     ([`pi-deployment-baseline.md`](pi-deployment-baseline.md),
     [`pi-recovery-and-reproducibility.md`](pi-recovery-and-reproducibility.md),
     and [`deploy/pi/`](../../deploy/pi/README.md)) — idempotent operator
     scripts (`prepare-host.sh` supporting standalone `--memory-cgroup-only`,
     `--stage stage-a`, managed `--ha-firewall-phase phase1|phase2`, truthful
     table-scoped rollback via `prior-secure-home-table.nft` +
     `rollback-status.json`, and fail-closed damaged-provenance protection via
     `--confirm-provenance-recovery`; `validate-config.sh`;
     `verify-host-readiness.sh --stage stage-a --expected-ha-firewall-phase <phase1|phase2>`
     with `--require-onboarding-ready` inspecting live kernel
     `table inet secure_home_host`; `check-drift.sh --stage stage-a` strictly
     for on-disk configuration drift; `backup-verify.sh` with fail-closed
     independent trust anchors), `nftables` (`inet secure_home_host` +
     `docker_user_guard` + table-scoped `10-secure-home-table-scoped.conf`
     systemd drop-in), `/etc/docker/daemon.json`, persistent capped
     `systemd-journald` (`99-secure-home.conf` overriding
     `40-rpi-volatile-storage.conf`), `cgroup_enable=memory cgroup_memory=1`
     kernel flag + reboot, `unattended-upgrades`, static wired `eth0` DHCP
     reservation, and public-key-only `age` backups + off-storage **1Password**
     trust anchors (with SSH hardening optional & deferred,
     `bluez`/`avahi-daemon` retained, and `ModemManager`/`cups*` opt-in for
     Stage A).
- **Placeholder convention:** All examples strictly use RFC 5737 TEST-NET
  placeholders (`192.0.2.0/24`, `192.0.2.10`), RFC 6598 Tailscale CGNAT
  (`100.64.0.0/10`), RFC 8375 `.home.arpa`, and `<PLACEHOLDER>` markers. Never
  commit real LAN IPs, MAC addresses, tailnet domains, or credentials into Git.

---

## 1. Host baseline and empirical pre-launch gaps (`home-agent-pi`)

Read-only inspection of the target Raspberry Pi 5 (`home-agent-pi`) verified
Debian 13.2 (`trixie`), Linux `6.12.47+rpt-rpi-2712` (`aarch64`/`arm64`), 4 CPU
cores, `~8 GiB` RAM (`~7.3 GiB` free at idle), `238.5 GiB` Samsung NVMe (`ext4`,
`noatime`, `~212 GiB` free), Docker Engine `29.7.1`, Docker Compose `v5.3.1`,
and timezone `America/Chicago`.

Four empirically observed host states MUST be classified accurately before
starting Home Assistant Container (distinguishing hard Stage A blockers from
conditional/retained items):

| # | Observed state on `home-agent-pi` | Stage A classification | Risk if unmanaged | Required posture for Stage A launch |
|---|---|---|---|---|
| **G1** | Kernel `memory` cgroup controller is **disabled** (`/boot/firmware/cmdline.txt` lacks `cgroup_enable=memory cgroup_memory=1`) | **Hard blocker** | Docker silently ignores `memory` / `mem_limit` ceilings; a runaway HA integration can OOM-kill `sshd`, `household-openfga`, or `control-plane` | Append `cgroup_enable=memory cgroup_memory=1` to `/boot/firmware/cmdline.txt`, reboot, and verify `docker info --format '{{.MemoryLimit}}'` returns `true` (§4.1). |
| **G2** | `ModemManager.service` is active; zero USB radio sticks currently attached (`/dev/ttyUSB*` / `/dev/ttyACM*` empty) | **Recommended / conditional** (NOT a blocker while zero USB radio sticks are attached) | ModemManager probes `/dev/ttyACM*` / `/dev/ttyUSB*` with AT commands, locking or corrupting USB Zigbee/Z-Wave/Thread coordinators once attached | Confirm no cellular/modem operational dependency exists, then disable/mask via PR #181's opt-in `--disable-modem-manager` (or §9.2) **strictly before** attaching any USB radio stick. |
| **G3** | `nftables` is inactive (`INPUT policy accept`); onboard Bluetooth 5.0 (`hci0`, `bluez`) and `avahi-daemon` (UDP `5353`) are active | **`nftables`: hard blocker** · **`bluez` & `avahi`: retained** | Unclaimed `:8123` would be exposed on household LAN / tailnet if launched with `INPUT policy accept` | Apply **Phase 1 onboarding lock-down** in host `nftables` `input` (explicitly dropping TCP `8123` on ALL non-loopback interfaces) before starting HA (§6, §7.2); retain host `bluez` & `avahi-daemon` (§7.1, §9.1). Keep SSH auth untouched (SSH hardening optional & deferred). |
| **G4** | `systemd-journald` is volatile (`40-rpi-volatile-storage.conf`) and `/etc/docker/daemon.json` is absent | **Hard blocker** | Container JSON logs can exhaust the 238.5 GiB NVMe, and host logs vanish across power loss | Install Track 3 `/etc/docker/daemon.json` (`10m` × `5` compressed) and `/etc/systemd/journald.conf.d/99-secure-home.conf` (`Storage=persistent`, `SystemMaxUse=512M`, lexicographically overriding `40-rpi-volatile-storage.conf`) (§4.3). |

---

## 2. Official ARM64 image pinning and controlled upgrade workflow

### 2.1 Immutable `linux/arm64` SHA-256 manifest digest pins

Home Assistant Container and its optional `profiles: [voice-local]` speech
companions MUST run exclusively from official upstream OCI repositories pinned
to verified `linux/arm64` digests:

- **Home Assistant Core repository:** `ghcr.io/home-assistant/home-assistant`
- **Optional V1 local STT (`profiles: [voice-local]`):** `rhasspy/wyoming-whisper`
- **Optional V1 local TTS (`profiles: [voice-local]`):** `rhasspy/wyoming-piper`
- **Platform:** `linux/arm64`
- **Pinning rule ([`deploy/AGENTS.md`](../../deploy/AGENTS.md)):** Reference
  ONLY immutable SHA-256 digests (`@sha256:<PINNED_LINUX_ARM64_DIGEST>`). Never
  reference floating tags (`:stable`, `:latest`, `:beta`, or `:2026.12`) in any
  deployment descriptor.

Resolve and verify the exact `linux/arm64` digest for each chosen image release
on an online operator workstation (or read-only on the Pi) before updating any
descriptor:

```sh
# Replace <HA_RELEASE_TAG> with the exact reviewed release (e.g. 2026.12.3).
# Inspect the multi-arch manifest index and extract the linux/arm64 digest:
docker buildx imagetools inspect "ghcr.io/home-assistant/home-assistant:<HA_RELEASE_TAG>"

# Repeat for optional V1 local voice companion images (profiles: [voice-local]):
docker buildx imagetools inspect "rhasspy/wyoming-whisper:<WHISPER_RELEASE_TAG>"
docker buildx imagetools inspect "rhasspy/wyoming-piper:<PIPER_RELEASE_TAG>"

# Alternative querying the OCI registry manifest index directly via standard Docker CLI
# (no image pull required; extracts the linux/arm64 manifest digest from .manifests[]):
# docker manifest inspect "ghcr.io/home-assistant/home-assistant:<HA_RELEASE_TAG>" \
#   | jq -r '.manifests[] | select(.platform.os=="linux" and .platform.architecture=="arm64") | .digest'
#
# Or, after pulling explicitly for linux/arm64, inspect the local image's RepoDigests:
# docker pull --platform linux/arm64 "ghcr.io/home-assistant/home-assistant:<HA_RELEASE_TAG>"
# docker image inspect --format '{{index .RepoDigests 0}}' "ghcr.io/home-assistant/home-assistant:<HA_RELEASE_TAG>"
```

Record three non-secret provenance facts alongside every pin bump (and in
`/opt/secure-home/provenance.json` on the Pi):

1. Release version tag for each pinned service (`home-assistant`, and `wyoming-whisper` / `wyoming-piper` when enabled);
2. Exact immutable `linux/arm64` manifest digest (`sha256:...`) for each image;
3. Upgrade date and link to reviewed release notes.

### 2.2 Reference container specification (aligned with inert `deploy/home-assistant/docker-compose.yml`)

The authored inert Stage A deployment descriptor lives in
[`deploy/home-assistant/docker-compose.yml`](../../deploy/home-assistant/docker-compose.yml)
(strictly inert in Git — coding agents never run live deployments; the human
owner completed Stage A physical deployment on `home-agent-pi` and recorded
retrospective confirmation on `2027-01-01` strictly for those completed Stage A
activities). Every service pins a concrete verified `linux/arm64` SHA-256
default (`${VAR:-sha256:...}`) so core-only `docker compose up -d` never fails
variable interpolation before `--profile` filtering:

```yaml
# ILLUSTRATIVE REFERENCE ALIGNED WITH deploy/home-assistant/docker-compose.yml
# INERT DESCRIPTOR — LIVE EXECUTION REQUIRES HUMAN OPERATOR AUTHORIZATION.
name: secure-home-ha-stage-a

services:
  home-assistant:
    image: 'ghcr.io/home-assistant/home-assistant@${HA_IMAGE_DIGEST:-sha256:f69e2ed497d2b2254c7646ee985d04c1761a290b6224b03d41bdd62f48490276}'
    container_name: home-assistant
    platform: linux/arm64
    # NETWORKING & FIREWALL INVARIANT (aligned verbatim with ADR-0028 & §7.2):
    # `network_mode: host` places Home Assistant in the host network namespace, so
    # Docker's `DOCKER-USER` forward chain does NOT filter HA traffic. The host
    # `nftables` `inet secure_home_host input` chain is the authoritative packet
    # filter: Phase 1 explicitly drops non-loopback TCP 8123 (onboarding strictly
    # via operator SSH local port-forward), and Phase 2 opens LAN/tailnet 8123 +
    # LAN-only mDNS/SSDP only after owner account + MFA + first age backup exist.
    network_mode: host
    privileged: false
    security_opt:
      - no-new-privileges:true
    cap_drop:
      - ALL
    # Minimal baseline capabilities for official s6-overlay init (verify empirically
    # against the exact pinned ARM64 digest during Stage A operator acceptance test;
    # NEVER add SYS_ADMIN, SYS_MODULE, SYS_PTRACE, SYS_RAWIO; omit NET_RAW/NET_ADMIN
    # unless an explicitly opted-in integration requires them — see §8).
    cap_add:
      - CHOWN
      - DAC_OVERRIDE
      - FOWNER
      - SETGID
      - SETUID
    environment:
      TZ: '${TZ:-America/Chicago}'
    volumes:
      - type: bind
        source: '${HA_CONFIG_DIR:-/var/lib/home-assistant/config}'
        target: /config
        read_only: false
      # OPTIONAL (OMIT BY DEFAULT — see §9.1): host `bluez` is retained on
      # home-agent-pi; uncomment ONLY if opting into onboard Pi BLE inside HA
      # instead of ESPHome Bluetooth Proxies:
      # - type: bind
      #   source: /run/dbus
      #   target: /run/dbus
      #   read_only: true
    # OPTIONAL (OMIT BY DEFAULT — see §9.2): map future USB Zigbee/Z-Wave/Thread
    # coordinator strictly via deterministic /dev/serial/by-id/... symlink:
    # devices:
    #   - '/dev/serial/by-id/<USB_COORDINATOR_ID>:/dev/ttyUSB-coordinator'
    deploy:
      resources:
        limits:
          cpus: '2.00'
          memory: 2048M
          pids: 256
        reservations:
          memory: 512M
    # Equivalent Compose top-level aliases: mem_limit: 2048m, mem_reservation: 512m, pids_limit: 256
    restart: unless-stopped
    stop_grace_period: 60s
    healthcheck:
      test:
        - CMD
        - python3
        - '-c'
        - "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8123/manifest.json', timeout=5)"
      interval: 30s
      timeout: 10s
      retries: 5
      start_period: 90s
    logging:
      driver: json-file
      options:
        max-size: 10m
        max-file: '5'
        compress: 'true'

  # ============================================================================
  # OPTIONAL V1 LOCAL-FIRST VOICE PROCESSING (`profiles: [voice-local]`)
  # Start with: `docker compose --profile voice-local up -d`
  # - Loopback-only publish (127.0.0.1:10300 / 127.0.0.1:10200 — ZERO LAN ports)
  # - Model cache strictly outside /var/lib/home-assistant/config (backup-excluded)
  # - ZERO Home Assistant admin/API tokens; ZERO /var/lib/home-assistant/config mount
  # - One-time outbound HTTPS model download on first start (local speech cached
  #   on NVMe; live WAN-outage availability & offline cold-start unverified and
  #   owner-deferred)
  # ============================================================================
  wyoming-whisper:
    profiles:
      - voice-local
    image: 'rhasspy/wyoming-whisper@${WYOMING_WHISPER_IMAGE_DIGEST:-sha256:cc2de7bc4e63d71761c549acc122401f7f72f525514f5986345008f749a98930}'
    container_name: wyoming-whisper
    platform: linux/arm64
    command:
      - '--model'
      - '${WYOMING_WHISPER_MODEL:-tiny-int8}'
      - '--language'
      - '${WYOMING_WHISPER_LANGUAGE:-en}'
      - '--download-dir'
      - '/data'
      - '--compute-type'
      - '${WYOMING_WHISPER_COMPUTE_TYPE:-int8}'
      - '--beam-size'
      - '${WYOMING_WHISPER_BEAM_SIZE:-1}'
    environment:
      HF_HUB_OFFLINE: '${WYOMING_WHISPER_OFFLINE:-0}'
      WYO_WHISPER_LOCAL_FILES_ONLY: '${WYOMING_WHISPER_OFFLINE:-0}'
    networks:
      - voice_local
    ports:
      - '127.0.0.1:10300:10300'
    privileged: false
    security_opt:
      - no-new-privileges:true
    cap_drop:
      - ALL
    volumes:
      - type: bind
        source: '${HA_WYOMING_DIR:-/var/lib/home-assistant/wyoming}/whisper'
        target: /data
        read_only: false
    deploy:
      resources:
        limits:
          cpus: '2.00'
          memory: 1024M
          pids: 128
        reservations:
          memory: 256M
    restart: unless-stopped
    stop_grace_period: 15s
    healthcheck:
      test:
        - CMD
        - /usr/src/.venv/bin/python3
        - '-m'
        - wyoming_faster_whisper.health_check
        - '--uri'
        - 'tcp://127.0.0.1:10300'
      interval: 30s
      timeout: 15s
      retries: 3
      start_period: 300s
    logging:
      driver: json-file
      options:
        max-size: 10m
        max-file: '5'
        compress: 'true'

  wyoming-piper:
    profiles:
      - voice-local
    image: 'rhasspy/wyoming-piper@${WYOMING_PIPER_IMAGE_DIGEST:-sha256:4c1ad903203d95493e0cbf36e2b548acc55f445097a7b3eb5f0f475e87ec1ff5}'
    container_name: wyoming-piper
    platform: linux/arm64
    command:
      - '--voice'
      - '${WYOMING_PIPER_VOICE:-en_US-lessac-medium}'
      - '--download-dir'
      - '/data'
    networks:
      - voice_local
    ports:
      - '127.0.0.1:10200:10200'
    privileged: false
    security_opt:
      - no-new-privileges:true
    cap_drop:
      - ALL
    volumes:
      - type: bind
        source: '${HA_WYOMING_DIR:-/var/lib/home-assistant/wyoming}/piper'
        target: /data
        read_only: false
    deploy:
      resources:
        limits:
          cpus: '1.00'
          memory: 512M
          pids: 64
        reservations:
          memory: 128M
    restart: unless-stopped
    stop_grace_period: 15s
    healthcheck:
      test:
        - CMD
        - /usr/src/.venv/bin/python3
        - '-m'
        - wyoming_piper.health_check
        - '--uri'
        - 'tcp://127.0.0.1:10200'
      interval: 30s
      timeout: 15s
      retries: 3
      start_period: 300s
    logging:
      driver: json-file
      options:
        max-size: 10m
        max-file: '5'
        compress: 'true'

networks:
  voice_local:
    driver: bridge
```

---

## 3. Persistent NVMe directory layout and strict filesystem isolation

Home Assistant persistent state MUST live under its own dedicated NVMe root,
strictly disjoint from the Secure Home control-plane directories defined by the
Track 3 Pi baseline (`docs/operations/pi-deployment-baseline.md`).

| Path | Filesystem | Owner:Group | Mode | Contents | Mounted by Home Assistant? | Mounted by Secure Home (`control-plane`, `openfga`, runners)? |
|---|---|---|---|---|---|---|
| `/var/lib/home-assistant` | NVMe (`ext4`, `noatime`) | `root:root` | `0750` | Parent root for Home Assistant runtime state | No | **NEVER** |
| `/var/lib/home-assistant/config` | NVMe (`ext4`, `noatime`) | `root:root` | `0700` | Live household `configuration.yaml`, `automations.yaml`, `secrets.yaml`, `.storage/` (`auth`, config entries, ESPHome Noise keys, registries), `home-assistant_v2.db` SQLite recorder | **Yes (`/config`, RW)** *(NEVER mounted by Wyoming services)* | **NEVER** |
| `/var/lib/home-assistant/wyoming` (`/whisper`, `/piper`) | NVMe (`ext4`, `noatime`) | `root:root` | `0750` | Persistent Whisper/Piper speech model weights downloaded once on first startup of `--profile voice-local` — strictly outside `/config` and **excluded from `age -e -R` config backups** | **No** *(mounted `/data` RW ONLY by its respective Wyoming container)* | **NEVER** |
| `/var/lib/home-assistant/backups` | NVMe (`ext4`, `noatime`) | `root:root` | `0700` | Short-lived root-only staging directory for SQLite snapshots and public-key-only `age -e -R` encryption of `/config` ONLY before off-host transfer | **NEVER** | **NEVER** |
| `/opt/secure-home/home-assistant` | NVMe (`ext4`, `noatime`) | `root:root` | `0750` | Operator-staged copy of reviewed `deploy/home-assistant/` (`docker-compose.yml` and non-secret `.env` image digest pin) once Tier (b)/(c) authorized | **NEVER** | **NEVER** |
| `/var/lib/secure-home/*` | NVMe (`ext4`, `noatime`) | `secure-home:secure-home` | `0700` | Household OpenFGA SQLite DB, local audit buffer, Secure Home backup staging | **NEVER** | Stage B control plane / OpenFGA only (never B4 runners) |
| `/opt/secure-home/config` | NVMe (`ext4`, `noatime`) | `root:secure-home` | `0750` | Reviewed Secure Home configs, `.fga` model pins, public backup recipient key (and `/opt/secure-home/provenance.json`) | **NEVER** | Stage B control plane (RO) |
| `/run/secure-home/secrets` | Dedicated `noswap` `tmpfs` | `secure-home:secure-home` | `0700` | Stage B `0400` credential files (`ha_read_token`, `openfga_client_key`, `openfga_authn_config.yaml`) | **NEVER** | Stage B credential-holding containers only (never B4 runners) |
| `/var/run/docker.sock` | Host socket | `root:docker` | `0660` | Docker Engine control socket | **NEVER** | **NEVER** |

Idempotent Stage A directory creation (operator-executed only after Tier c
authorization):

```sh
sudo install -d -o root -g root -m 0750 \
  /var/lib/home-assistant \
  /var/lib/home-assistant/wyoming \
  /var/lib/home-assistant/wyoming/whisper \
  /var/lib/home-assistant/wyoming/piper \
  /opt/secure-home/home-assistant
sudo install -d -o root -g root -m 0700 /var/lib/home-assistant/config /var/lib/home-assistant/backups
stat -c '%a %U:%G %n' \
  /var/lib/home-assistant \
  /var/lib/home-assistant/config \
  /var/lib/home-assistant/wyoming \
  /var/lib/home-assistant/wyoming/whisper \
  /var/lib/home-assistant/wyoming/piper \
  /var/lib/home-assistant/backups \
  /opt/secure-home/home-assistant
```

**Hard Git hygiene rule:** Nothing inside `/var/lib/home-assistant/config` ever
enters Git. Never copy `configuration.yaml`, `secrets.yaml`, `.storage/*`, or
`home-assistant_v2.db` into the repository working tree.

---

## 4. Timezone, clock sync, kernel memory cgroups, resource ceilings, and bounded logs

### 4.1 Hard prerequisite: enable kernel `memory` cgroup controller on Pi 5

Track 5 auditing confirmed that `home-agent-pi` currently boots with the Linux
`memory` cgroup controller **disabled**. Without it, Docker reports
`WARNING: No memory limit support` and ignores container memory limits.

Check current state (read-only):

```sh
awk '$1=="memory" {print}' /proc/cgroups
docker info --format 'MemoryLimit={{.MemoryLimit}} SwapLimit={{.SwapLimit}} PidsLimit={{.PidsLimit}}'
```

If `MemoryLimit=false` (or the fourth column of `/proc/cgroups` for `memory` is
`0`), apply the standalone FAT32-safe boot-prep mode via
[`deploy/pi/prepare-host.sh`](../../deploy/pi/prepare-host.sh) (which requires
no `--lan-subnet` and touches zero users, firewall rules, or Stage B files)
during an authorized Stage A maintenance window:

```sh
# 1. Preview standalone FAT32-safe cmdline.txt update (zero writes):
sudo bash deploy/pi/prepare-host.sh --check --memory-cgroup-only

# 2. Apply standalone boot-prep update (backs up cmdline.txt -> cmdline.txt.bak via
#    FAT32-safe plain copy and appends `cgroup_enable=memory cgroup_memory=1` single-line):
sudo bash deploy/pi/prepare-host.sh --apply --memory-cgroup-only

# 3. Verify exactly one line exists and contains both parameters before rebooting:
wc -l /boot/firmware/cmdline.txt
cat /boot/firmware/cmdline.txt

# 4. Reboot cleanly and verify after reconnection:
sudo systemctl reboot
```

Post-reboot verification (MUST return `MemoryLimit=true` and `PidsLimit=true`
before starting Home Assistant Container):

```sh
awk '$1=="memory" {print}' /proc/cgroups
docker info --format 'MemoryLimit={{.MemoryLimit}} PidsLimit={{.PidsLimit}}'
```

### 4.2 Raspberry Pi 5 resource budget (`7.9 GiB` RAM, 4 cores)

Container limits are sized together with the Track 3 Pi baseline
(`deploy/pi/docker-compose.template.yml`) so Home Assistant cannot starve
Debian 13, `control-plane`, or `household-openfga`:

| Component | Stage | CPU cap | Memory limit (`mem_limit`) | Memory reservation (`mem_reservation`) | PID cap (`pids_limit`) | Notes |
|---|---|---:|---:|---:|---:|---|
| **Home Assistant Container** | Stage A | `2.00` | `2048M` | `512M` | `256` | Python asyncio core + integrations + built-in Conversation agent + SQLite recorder; caps runaway integrations at 50% CPU and ~25% RAM |
| **`wyoming-whisper`** *(optional `profiles: [voice-local]`)* | Stage A (V1 voice) | `2.00` | `1024M` | `256M` | `128` | Local STT (`tiny-int8`/`base-int8` on Pi 5 CPU); intermittent utterance bursts only; loopback `127.0.0.1:10300`, `stop_grace_period: 15s` |
| **`wyoming-piper`** *(optional `profiles: [voice-local]`)* | Stage A (V1 voice) | `1.00` | `512M` | `128M` | `64` | Local neural TTS (`en_US-*`); loopback `127.0.0.1:10200`, `stop_grace_period: 15s` |
| **`control-plane`** (future) | Stage B | `1.00` | `512M` | `128M` | `128` | Aligned with Track 3 `deploy/pi/docker-compose.template.yml` |
| **`household-openfga`** (future) | Stage B | `0.50` | `256M` | `64M` | `64` | Aligned with Track 3 `deploy/pi/docker-compose.template.yml` (pending ADR-0026 Pi benchmarks) |
| **Debian 13 OS + page cache + future Traefik / B4 headroom** | Always | Unreserved headroom | `~3.65 GiB` unallocated even if all 5 limits peak simultaneously (`4352M` combined cap) | `>= 2 GiB` OS floor | Host limit | Preserves NVMe page cache, `sshd`, `nftables`, and future household runner headroom |

### 4.3 Timezone, synchronized clock, and bounded storage growth

1. **Timezone & NTP clock sync:** Set `TZ: America/Chicago` in the container
   environment and confirm host NTP synchronization before launch:

   ```sh
   timedatectl status
   # Expect: Time zone: America/Chicago, System clock synchronized: yes, NTP service: active
   ```

   Accurate host time is mandatory for Home Assistant recorder timestamps,
   time-based automations, TLS certificate checks, and Stage B JWT/LLAT `iat` /
   `exp` validation.
2. **Docker container log bounds:** Track 3 installs `/etc/docker/daemon.json`
   with `json-file` (`max-size: 10m`, `max-file: 5`, `compress: true`), and the
   Home Assistant Compose service repeats the same `logging:` stanza explicitly
   (capping container stdout/stderr at `<= 50 MiB` uncompressed).
3. **Host `systemd-journald` persistence and bounds:** Track 5 observed
   `/etc/systemd/journald.conf.d/40-rpi-volatile-storage.conf`. Installing
   Track 3's `/etc/systemd/journald.conf.d/99-secure-home.conf`
   (`Storage=persistent`, `SystemMaxUse=512M`, `SystemKeepFree=10G`,
   `MaxRetentionSec=30day`) overrides `40-rpi-volatile-storage.conf` by
   lexicographic drop-in order. Verify effective configuration:

   ```sh
   systemd-analyze cat-config systemd/journald.conf \
     | grep -E '^(Storage|SystemMaxUse|SystemKeepFree|MaxRetentionSec)='
   ```

4. **Home Assistant internal recorder and file-log bounds (operator-managed in `/var/lib/home-assistant/config/configuration.yaml`):**
   Bound SQLite growth and on-disk `home-assistant.log` verbosity inside the
   live NVMe config (never in Git) so recorder history cannot exhaust the
   `>= 20%` NVMe free-space budget:

   ```yaml
   # Example operator-managed snippet for /var/lib/home-assistant/config/configuration.yaml
   # (Lives ONLY on Pi NVMe + encrypted backups — NEVER in Git)
   recorder:
     auto_purge: true
     purge_keep_days: 14
     commit_interval: 5

   logger:
     default: warning
   ```

---

## 5. Restart policy, graceful shutdown, and local health check

1. **Restart policy (`restart: unless-stopped`):**
   - Automatically restarts Home Assistant Container after power restoration,
     planned Pi reboots, or transient runtime crashes — ensuring the household
     retains local device control without waiting for operator login
     ([ADR-0002](../decisions/ADR-0002-adopt-hybrid-home-deployment-profile.md)).
   - Honors an explicit operator `docker compose stop` during cold backups,
     maintenance, or incident containment (unlike `restart: always`, which can
     unexpectedly resurrect a stopped container after Docker daemon restart).
   - **Anti-silent-crash-loop check:** Because `unless-stopped` does not cap
     restart attempts, operators MUST check restart counts during health audits
     and after every upgrade:

     ```sh
     docker inspect --format 'Status={{.State.Status}} Health={{.State.Health.Status}} Restarts={{.RestartCount}} OOMKilled={{.State.OOMKilled}}' home-assistant
     ```

2. **Graceful shutdown (`stop_grace_period: 60s`):**
   - Docker's default `10s` stop grace period routinely delivers `SIGKILL` before
     Home Assistant finishes `EVENT_HOMEASSISTANT_STOP` →
     `EVENT_HOMEASSISTANT_FINAL_WRITE` → SQLite WAL checkpoint, risking
     `home-assistant_v2.db` corruption.
   - `stop_grace_period: 60s` provides a full minute for graceful integration
     teardown and SQLite WAL flush before `SIGKILL`.
3. **Local health check:**
   - Probes `http://127.0.0.1:8123/manifest.json` (`interval: 30s`,
     `timeout: 5s`, `retries: 3`, `start_period: 60s`). `/manifest.json`
     returns `HTTP 200` both during initial onboarding and after authentication
     is configured, without requiring any bearer credential inside the health
     probe.
   - Verify on first pull of the pinned `linux/arm64` digest that `curl` is
     present in the image (otherwise substitute `python3 -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8123/manifest.json', timeout=4)"`).

---

## 6. Two-phase private owner onboarding (Stage A — SSH tunnel ONLY while unclaimed)

**CRITICAL SECURITY RULE:** An unclaimed Home Assistant instance exposes an
unauthenticated initial-account-creation wizard on TCP `8123`. **NEVER expose
unclaimed TCP `8123` to the household LAN (`$LAN_SUBNET`) or Tailscale tailnet
(`$TAILSCALE_CGNAT` / `tailscale0`).**

Stage A onboarding uses a strict **Two-Phase Network Policy**:

- **Phase 1 — Temporary Unclaimed Onboarding Lock-Down:** Host `nftables`
  `inet secure_home_host input` explicitly **drops TCP `8123` on ALL
  non-loopback interfaces** (`eth0`, `tailscale0`, `wlan0`, WAN) while allowing
  loopback (`iifname "lo" accept`) and existing operator SSH (`22/tcp`). The
  owner completes onboarding **exclusively over an explicitly authorized
  operator SSH local port-forward**.
- **Phase 2 — Post-Onboarding Household Network & Device Discovery Policy:**
  Applied **ONLY AFTER** the strong unique owner account, TOTP MFA (stored in
  **1Password**), post-onboarding HA hygiene, and first verified `age -e -R`
  encrypted backup are confirmed.

### Phase 1 onboarding sequence (strictly loopback via operator SSH tunnel)

1. **Enforce Phase 1 lock-down BEFORE starting Home Assistant Container:**
   - Verify router/UniFi has **zero** WAN port-forwarding rules targeting the
     Pi (`8123/tcp`, `443/tcp`, `22/tcp`) and places `home-agent-pi` on the
     intended UniFi LAN VLAN with a static DHCP reservation for `eth0`.
   - Verify Tailscale Funnel is disabled:

     ```sh
     tailscale funnel status 2>/dev/null || true
     # Expect: Funnel not configured / off
     ```

   - Apply **Phase 1** via
     `sudo bash deploy/pi/prepare-host.sh --apply --stage stage-a --lan-subnet "<LAN_SUBNET_CIDR>" --ha-firewall-phase phase1`
     (dropping TCP `8123` on all non-loopback interfaces) and verify live
     kernel isolation with
     `sudo bash deploy/pi/verify-host-readiness.sh --stage stage-a --expected-ha-firewall-phase phase1 --require-onboarding-ready`
     and on-disk compliance with `sudo bash deploy/pi/check-drift.sh --stage stage-a`
     (confirming **zero** accept rules permit `8123/tcp` from `$LAN_IFACE` or
     `$TAILSCALE_IFACE`, plus separate external reachability verification from
     an operator workstation/LAN device).
2. **Start Home Assistant Container and confirm loopback-only reachability:**
   - Start container (`docker compose -f /opt/secure-home/home-assistant/docker-compose.yml up -d`)
     and wait until `docker inspect --format '{{.State.Health.Status}}' home-assistant`
     reports `healthy`.
   - Confirm from another LAN/tailnet device (optional negative test) that
     `http://<PI_STATIC_LAN_IP>:8123` is dropped/unreachable while
     `curl -fsS http://127.0.0.1:8123/manifest.json` succeeds on the Pi.
3. **Open the authorized operator SSH local port-forward from the operator workstation:**

   ```sh
   # Run on the OPERATOR WORKSTATION (`home-pi` is the operator's SSH config alias
   # for home-agent-pi; binds strictly to workstation loopback 127.0.0.1:8123):
   ssh -N -L 127.0.0.1:8123:127.0.0.1:8123 home-pi
   ```

   Open **`http://127.0.0.1:8123`** in a browser on the operator workstation.
4. **Create the single human owner account with strong credentials and TOTP MFA (stored in 1Password):**
   - Choose a non-default owner username (avoid trivial defaults like `admin`
     or `root`) and a unique high-entropy passphrase stored **exclusively in
     1Password** (the preferred operator credential vault following the
     `solar-pi` operating model — zero Bitwarden Secrets Manager dependency in
     Stage A).
   - Complete location, unit system, and timezone (`America/Chicago`).
   - Immediately open **Profile → Security → Multi-factor authentication
     modules** and enable **TOTP Authenticator App**. Save the **TOTP secret
     (seed / OTP URI)** in **1Password** (plus an optional secondary
     authenticator device). Home Assistant's built-in `auth_module.totp` does
     **not** issue TOTP recovery codes; if locked out, follow the full
     root-on-Pi lockout recovery procedure in §16 (**Account lockout recovery**
     — interactive in-container `homeassistant.scripts.auth.run` password reset
     + validation + `restart`, and shared `.storage/auth_module.totp`
     `0700`/`0600` retention + mandatory MFA re-enrollment).
5. **Apply post-onboarding Home Assistant security hygiene:**
   - **Configure HTTP server IP banning strictly in the UI (`2026.12.4`):**
     Do **not** add an `http:` block to
     `/var/lib/home-assistant/config/configuration.yaml`. In Home Assistant
     `2026.12.4`, `http:` YAML configuration is migrated once
     (`yaml_migration_done`) to `.storage/http` (`stable`/`pending` pair) and
     subsequently **ignored** with repair issue
     `yaml_still_present_after_migration` (*"HTTP YAML configuration is ignored
     after migration"*, `breaks_in_ha_version="2027.2.0"`). Fresh `2026.12.4`
     boots without an `http:` YAML block mark `yaml_migration_done: true` with
     defaults `ip_ban_enabled: true` and `login_attempts_threshold: -1`
     (**automated IP banning is inactive** until configured in the UI).
     1. Open **Settings → System → Network → HTTP server**.
     2. Keep **Enable IP banning** enabled and set **Login attempts before
        ban** (`login_attempts_threshold`) to **`5`**.
     3. Save — Home Assistant stages the update under `.storage/http`
        `pending`, restarts, and begins a **5-minute confirmation trial**
        (`AUTO_REVERT_DELAY = 5 minutes`). Confirm within 5 minutes to promote
        `pending` → `stable` (`pending: null`); if unconfirmed after 5 minutes,
        if apply fails, or in recovery mode, Home Assistant automatically
        reverts to `stable`.
     4. Verify the effective persisted configuration on Pi NVMe as `root`
        (never in Git) and confirm zero `http:` block in `configuration.yaml`
        and zero HTTP repair issues in the UI:

        ```sh
        sudo jq '{
          ip_ban_enabled: .data.stable.ip_ban_enabled,
          login_attempts_threshold: .data.stable.login_attempts_threshold,
          pending: .data.pending,
          yaml_migration_done: .data.yaml_migration_done
        }' /var/lib/home-assistant/config/.storage/http
        # Expect: ip_ban_enabled=true, login_attempts_threshold=5, pending=null, yaml_migration_done=true
        ```

     5. **Loopback SSH-tunnel IP-ban caveat:** If repeated failed logins over
        the Phase 1 SSH tunnel ever ban `127.0.0.1`, remove the `127.0.0.1`
        entry from `/var/lib/home-assistant/config/ip_bans.yaml` as `root` and
        restart `home-assistant`.
   - Keep `recorder:` (`purge_keep_days: 14`, `auto_purge: true`,
     `commit_interval: 5`) and `logger: { default: warning }` in
     `/var/lib/home-assistant/config/configuration.yaml` (§4.3 — still
     supported in YAML).

   - **Do NOT enable arbitrary command-execution integrations** (`shell_command`,
     `command_line` services, or unguarded `rest_command`) without separate
     security review — aligned with Proposed
     [ADR-0025 §2.4](../decisions/ADR-0025-select-home-assistant-credential-strategy.md).
   - **Do NOT create any Secure Home service user, LLAT, OpenFGA store, agent
     runner, or Gridwise connection during Stage A.** No onboarding tokens,
     session cookies, or owner credentials may ever enter Git or
     `/run/secure-home/secrets/`.
6. **Close the temporary SSH tunnel (`Ctrl+C`) and take the initial verified
   public-key-only `age -e -R` encrypted backup** (§10) BEFORE advancing to
   Phase 2.
7. **Transition to Phase 2 (`nftables` steady-state rules, §7.2):** ONLY after
   owner account, TOTP MFA, HA hygiene, and **Backup #1** are verified, run
   `sudo bash deploy/pi/prepare-host.sh --apply --stage stage-a --lan-subnet "<LAN_SUBNET_CIDR>" --ha-firewall-phase phase2`,
   confirm a second SSH session and disarm `secure-home-remote-rollback.timer`,
   verify live kernel rules via
   `sudo bash deploy/pi/verify-host-readiness.sh --stage stage-a --expected-ha-firewall-phase phase2`
   and on-disk drift via `sudo bash deploy/pi/check-drift.sh --stage stage-a`,
   and separately verify external LAN/Tailscale `:8123` reachability from an
   operator workstation.

---

## 7. Household LAN access, device discovery trade-offs, and two-phase `nftables` rules

### 7.1 Trade-off analysis: `network_mode: host` vs. Docker bridge networking

| Dimension | `network_mode: host` **(Recommended Default)** | Docker bridge (`ports: 8123:8123`) |
|---|---|---|
| **mDNS / Zeroconf (`5353/udp`)** | Works natively on `$LAN_IFACE` (`224.0.0.251`, `ff02::fb`) alongside retained host `avahi-daemon` (`SO_REUSEPORT`) | **Broken** across Docker NAT bridge without a host mDNS reflector |
| **SSDP / UPnP (`1900/udp`)** | Works natively on `$LAN_IFACE` (`239.255.255.250`) | **Broken** across NAT bridge |
| **DHCP / ARP discovery & local IoT push (HomeKit, Matter/Thread IPv6 link-local, Kasa UDP `9999`, UniFi, Ecobee)** | Full native LAN multicast, broadcast, and IPv6 link-local reachability | Partially or completely broken; Matter/HomeKit pairing and local push callbacks frequently fail or require `macvlan` + custom host shim routing |
| **Firewall perimeter (CRITICAL)** | **Docker's `DOCKER-USER` `forward` chain does NOT filter HA traffic.** Host `nftables` `inet secure_home_host input` chain (`policy drop`) is the sole authoritative host packet filter for `8123/tcp`, `5353/udp`, and `1900/udp` | Traverses Docker `FORWARD` / `docker_user_guard`; easy to accidentally publish on `0.0.0.0` |
| **Co-located loopback surface (`127.0.0.1`)** | Container shares host network namespace and can reach `127.0.0.1` ports (future Stage B `control-plane` on `127.0.0.1:3000`); also enables Phase 1 loopback-only SSH tunnel onboarding (`127.0.0.1:8123`) cleanly | Container isolated from host `127.0.0.1` |
| **Platform trust-boundary impact ([ADR-0002](../decisions/ADR-0002-adopt-hybrid-home-deployment-profile.md), [`trust-boundaries.md`](../architecture/trust-boundaries.md))** | **Safe under platform invariants:** loopback reachability grants **zero** authority (every `control-plane` endpoint requires cryptographic identity + live OpenFGA authorization); `household-openfga` remains strictly on `authz_internal` (`internal: true`, zero host ports) | Slightly tighter loopback isolation, at severe operational cost to household LAN device discovery |

**Decision:** Adopt `network_mode: host` (consistent verbatim across
ADR-0028, §2.2's inert `deploy/home-assistant/docker-compose.yml`
descriptor, and §7.2 below) paired with the **two-phase host `nftables` `input`
policy** and external **UniFi** VLAN/firewall isolation. Retain host
`avahi-daemon` (UDP `5353`, `SO_REUSEPORT` multicast) per the owner's Track 4
choice.

*(Narrow fallback: if a household deploys zero multicast/local-discovery
devices, an operator may alternatively run bridge networking with an explicit
loopback/LAN binding and corresponding `docker_user_guard` rule.)*

### 7.2 Concrete two-phase `nftables` `input` rules managed via `deploy/pi/prepare-host.sh`

Stage A host firewall transitions are managed declaratively through
[`deploy/pi/prepare-host.sh`](../../deploy/pi/prepare-host.sh) using
`--stage stage-a` and `--ha-firewall-phase phase1|phase2` (never hand-editing
`/etc/nftables.conf` out of band, which causes `check-drift.sh` drift!). Both
phases extend [`deploy/pi/nftables-home-pi.conf`](../../deploy/pi/nftables-home-pi.conf)
(`table inet secure_home_host`, `chain input`, `policy drop`, `docker_user_guard`
forward hook) and install
[`deploy/pi/nftables-10-secure-home-table-scoped.conf`](../../deploy/pi/nftables-10-secure-home-table-scoped.conf)
(`/etc/systemd/system/nftables.service.d/10-secure-home-table-scoped.conf`,
overriding Debian's default `ExecStop=/usr/sbin/nft flush ruleset` with
table-scoped `ExecStop=-/usr/sbin/nft delete table inet secure_home_host` so
Docker and Tailscale tables are never wiped).

> **Important `network_mode: host` invariant:** Because Home Assistant uses
> `network_mode: host`, inbound packets to `8123/tcp`, `5353/udp`, and
> `1900/udp` traverse `chain input` (NOT Docker's `FORWARD` / `DOCKER-USER`
> chain). All Phase 1 and Phase 2 rules therefore live strictly inside
> `table inet secure_home_host { chain input { ... } }`.
>
> **Authoritative perimeter vs. lightweight host firewall:** **UniFi Dream
> Machine Pro Max (UDM Pro Max)** is the authoritative household network
> perimeter, VLAN segmentation, and network security appliance. `home-agent-pi`
> intentionally retains only lightweight host `nftables`, `docker_user_guard`,
> table-scoped rollback, and drift detection (`check-drift.sh --stage stage-a`)
> — NOT a general network policy engine, outbound filtering framework, UniFi
> automation platform, or extra firewall service.
>
> **Reminder ([ADR-0002](../decisions/ADR-0002-adopt-hybrid-home-deployment-profile.md)):**
> `nftables` rules, UniFi VLANs, and Tailscale ACLs constrain **reachability
> only** — they never grant identity or authorization.

#### Managed Stage A firewall transition commands (`prepare-host.sh --stage stage-a`)

```sh
# Phase 1 — BEFORE starting an unclaimed Home Assistant Container
# (renders `# MANAGED_HA_FIREWALL_PHASE_RULES: phase1`, installs
# 10-secure-home-table-scoped.conf, snapshots live `table inet secure_home_host`
# into `prior-secure-home-table.nft`, skips all Stage B users/dirs/mounts, and
# arms a 120s table-scoped rollback timer automatically):
sudo bash deploy/pi/prepare-host.sh --apply \
  --stage stage-a \
  --lan-subnet "<LAN_SUBNET_CIDR>" \
  --ha-firewall-phase phase1
# Verify a second SSH session works, disarm the rollback timer, and confirm
# live kernel Phase 1 onboarding isolation AND on-disk configuration compliance:
sudo systemctl stop secure-home-remote-rollback.timer 2>/dev/null || true
sudo bash deploy/pi/verify-host-readiness.sh \
  --stage stage-a \
  --expected-ha-firewall-phase phase1 \
  --require-onboarding-ready
sudo bash deploy/pi/check-drift.sh --stage stage-a
# Also run a separate external probe from an operator workstation/LAN device
# confirming `:8123` is unreachable externally before starting HA onboarding.

# Phase 2 — ONLY AFTER Phase 1 owner account + TOTP MFA + Backup #1 succeed
# (transitions `# MANAGED_HA_FIREWALL_PHASE_RULES: phase2`; subsequent repeat
# `--apply` runs without `--ha-firewall-phase` preserve the recorded phase):
sudo bash deploy/pi/prepare-host.sh --apply \
  --stage stage-a \
  --lan-subnet "<LAN_SUBNET_CIDR>" \
  --ha-firewall-phase phase2
sudo systemctl stop secure-home-remote-rollback.timer 2>/dev/null || true
sudo bash deploy/pi/verify-host-readiness.sh \
  --stage stage-a \
  --expected-ha-firewall-phase phase2
sudo bash deploy/pi/check-drift.sh --stage stage-a
# Separately confirm external LAN/Tailscale `:8123` reachability from an operator workstation.
```

- **Live kernel readiness vs. on-disk drift & external probe boundaries:**
  - `verify-host-readiness.sh` inspects **both** `/etc/nftables.conf` /
    `provenance.json` **and** the **live kernel `table inet secure_home_host`**,
    rejecting `jump`/`goto`/`vmap` or broad accepts and failing closed with
    `MISSING_LIVE_TABLE`, `LIVE_INSPECTION_UNAVAILABLE`,
    `LIVE_FIREWALL_PHASE_MISMATCH`, or `ONBOARDING_NOT_READY`. Because it
    inspects local host kernel rules only, operators MUST still perform the
    separate human external reachability test from a workstation or LAN device
    before claiming external isolation or accessibility.
  - `deploy/pi/check-drift.sh` stays strictly **on-disk configuration-drift
    focused** (zero live `nft` inspection); run both scripts.
- **Truthful table-scoped rollback & damaged-provenance isolation:**
  - Before mutating `/etc/nftables.conf`, `prepare-host.sh` snapshots prior
    live `table inet secure_home_host` (`prior-secure-home-table.nft`,
    `.existed`, `.absent`, or `.inspect_error`, refusing to mutate the live
    firewall if prior inspection fails). Generated `restore-remote-access.sh`
    validates (`nft -c -f`) and atomically restores ONLY
    `table inet secure_home_host` (never touching Docker/Tailscale tables and
    never invoking `systemctl stop nftables.service` or global `flush ruleset`),
    verifies post-restore kernel state, writes
    `<rollback-dir>/rollback-status.json` (`restored: true|false`,
    `outcome: "restored"|"partial"|"failed"`, `nftables_verified: true|false`,
    `errors`, `exit_code`), and exits nonzero (`1`) whenever restoration cannot
    be confirmed.
  - If `/opt/secure-home/provenance.json` is damaged/unreadable/corrupt,
    `provenance.incomplete.json` exists, recorded `stage`/`ha_firewall_phase`
    is invalid or conflicts with managed file records, or
    `lan_iface == tailscale_iface`, `prepare-host.sh` exits **`2` with zero
    host mutation** (and `check-drift.sh` / `verify-host-readiness.sh` fail
    closed) — preventing accidental Stage B leakage on retries. Recover only
    after inspecting `<rollback-dir>/rollback-status.json` and host state,
    passing explicit `--confirm-provenance-recovery` together with BOTH
    explicit `--stage <stage-a|full>` AND explicit
    `--ha-firewall-phase <none|phase1|phase2>` (incompatible with
    `--memory-cgroup-only`).

#### Phase 1 — Temporary Unclaimed Onboarding Lock-Down (rendered `input` rules)

Rendered inside `table inet secure_home_host { chain input { ... } }` by
`--ha-firewall-phase phase1` **before** starting Home Assistant for the first
time. TCP `8123` is explicitly dropped on **every non-loopback interface**
(zero LAN and zero Tailscale access); `iifname "lo" accept` and operator SSH
(`22/tcp`) allow onboarding strictly via
`ssh -N -L 127.0.0.1:8123:127.0.0.1:8123 home-pi`:

```nft
# MANAGED_HA_FIREWALL_PHASE_RULES: phase1 (Stage A onboarding lock-down)
iifname != "lo" tcp dport 8123 limit rate 5/minute log prefix "secure-home-ha-onboarding-drop: " flags all
iifname != "lo" tcp dport 8123 counter drop comment "Stage A Phase 1: block unclaimed HA 8123/tcp on all non-loopback interfaces"
```

#### Phase 2 — Post-Onboarding Household Network & Device Discovery Policy (rendered `input` rules)

Rendered by `--ha-firewall-phase phase2` **ONLY AFTER** Phase 1 owner account
creation, TOTP MFA (saved in **1Password**), HA security hygiene, and **Backup
#1** (with off-storage 1Password digest custody) are complete:

```nft
# MANAGED_HA_FIREWALL_PHASE_RULES: phase2 (Stage A post-onboarding steady-state)
iifname $LAN_IFACE ip saddr $LAN_SUBNET tcp dport 8123 ct state new counter accept comment "Stage A Phase 2: Home Assistant UI/WS from household LAN only"
iifname $TAILSCALE_IFACE ip saddr $TAILSCALE_CGNAT tcp dport 8123 ct state new counter accept comment "Stage A Phase 2: Home Assistant UI/WS from private Tailscale CGNAT only"
iifname $LAN_IFACE ip saddr $LAN_SUBNET udp dport { 5353, 1900 } counter accept comment "Stage A Phase 2: LAN-only mDNS and SSDP device discovery (IPv4)"
iifname $LAN_IFACE ip6 saddr fe80::/10 udp dport 5353 counter accept comment "Stage A Phase 2: LAN-only link-local IPv6 mDNS discovery"
```

- **Loopback-only Wyoming (`profiles: [voice-local]`):** `wyoming-whisper`
  (`127.0.0.1:10300`) and `wyoming-piper` (`127.0.0.1:10200`) publish strictly
  on loopback on their dedicated bridge network. **Never** open `10300/tcp` or
  `10200/tcp` in `chain input`; `iifname "lo" accept` permits HA → Wyoming,
  `docker_user_guard` drops unsolicited external ingress into `br-*`, and
  one-time outbound HTTPS model downloads traverse `FORWARD` under
  `docker_user_guard` (`policy accept` + `ct state established,related accept`)
  and Docker NAT.
- **UDM Pro Max separate IoT-VLAN Voice PE compatibility gap & smallest managed exception:**
  - Outbound HA → Voice PE **`6053/tcp`** (ESPHome Native API) already works
    under default Phase 2 with zero host `nftables` change (`chain output`
    `policy accept` + `ct state established,related accept`).
  - Inbound Voice PE → HA **`8123/tcp`** (Piper TTS audio fetch) **IS blocked**
    by default Phase 2 when Voice PE resides on a separate UDM Pro Max IoT VLAN
    (`$IOT_VLAN_SUBNET ≠ $LAN_SUBNET`), because default Phase 2 permits
    `8123/tcp` strictly from `$LAN_SUBNET` and `$TAILSCALE_CGNAT`.
  - If Voice PE is placed on a separate IoT VLAN, keep the host exception
    minimal via a narrow opt-in Phase-2-only parameter in a dedicated
    `deploy/pi/` follow-up (e.g., `--ha-voice-clients <static-ip-csv>`)
    rendering ONLY:

    ```nft
    # Narrow Phase-2-only IoT-VLAN Voice PE TTS exception (RFC 5737 TEST-NET-2 example IP):
    # Strictly Phase 2 ONLY, strictly 8123/tcp ONLY — NEVER expands SSH 22/tcp,
    # sudo, tmux, Tailscale, or loopback-only Wyoming ports (10200/10300).
    iifname $LAN_IFACE ip saddr { 198.51.100.42 } tcp dport 8123 ct state new counter accept comment "Stage A Phase 2: Voice PE IoT-VLAN TTS fetch only"
    ```

- **Stage B rule (disabled in Stage A):** Narrow `br-*` (`$CP_BRIDGE_SUBNET`) →
  `8123/tcp` input rule for `services/control-plane`'s
  `ReadOnlyHomeAssistantClient` stays completely omitted in Stage A and is
  added ONLY after Proposed ADR-0025, Proposed ADR-0026, Proposed ADR-0027, and
  Stage B deployment authorization.

> **CRITICAL table-scoped rollback & service safety rule:** Always retain
> `/etc/systemd/system/nftables.service.d/10-secure-home-table-scoped.conf`
> while `nftables.service` is active. **NEVER** run
> `sudo systemctl stop nftables.service` or
> `sudo systemctl disable --now nftables.service` unless `systemctl show -p ExecStop nftables.service`
> confirms the table-scoped `ExecStop=-/usr/sbin/nft delete table inet secure_home_host`
> drop-in is loaded — Debian's stock `ExecStop=/usr/sbin/nft flush ruleset`
> wipes live Docker (`ip filter/nat`) and Tailscale (`inet tailscale`) tables.

---

## 8. Minimum necessary privileges

| Control | Required posture | Rationale |
|---|---|---|
| **`privileged: true`** | **STRICTLY PROHIBITED** | Grants full host kernel/device access (`CAP_SYS_ADMIN`, all host `/dev/*` nodes), breaking Pi control-plane containment. |
| **`/var/run/docker.sock`** | **NEVER mounted** | Equivalent to root on the Pi host. |
| **`no-new-privileges:true`** | **Mandatory** (both in `/etc/docker/daemon.json` and per-service `security_opt:`) | Blocks `setuid`/`setgid`/file-capability privilege escalation inside the container. |
| **`cap_drop: [ALL]` + minimal `cap_add`** | **Mandatory** | Official `ghcr.io/home-assistant/home-assistant` boots via `s6-overlay` (`/init`) as container UID `0`. Start with `cap_drop: [ALL]` and the minimal `s6-overlay` init set (`CHOWN`, `DAC_OVERRIDE`, `FOWNER`, `SETGID`, `SETUID`), verify clean boot and config save on the exact pinned `linux/arm64` digest during Stage A acceptance testing, and prune any capability proven unnecessary. |
| **Forbidden capabilities** | **NEVER grant `SYS_ADMIN`, `SYS_MODULE`, `SYS_PTRACE`, `SYS_RAWIO`, `SYS_BOOT`, `DAC_READ_SEARCH`** | Eliminates kernel module loading, container-escape syscalls, and host process tracing. |
| **Conditional network/BLE capabilities (`NET_RAW`, `NET_ADMIN`)** | **OMITTED by default** | Add `NET_RAW` only if the owner explicitly enables ICMP ping or DHCP packet-sniffing discovery; add `NET_ADMIN` + `NET_RAW` only if the owner explicitly opts into onboard Pi BLE (§9.1) and verification confirms BlueZ requires them. |
| **Root filesystem writes** | Keep container rootfs ephemeral (mutable data strictly in `/config`); test `read_only: true` + `tmpfs` (`/run`, `/tmp`, `/var/log`) only if verified not to break HA runtime integration wheel installs | Home Assistant's `s6-overlay` writes runtime supervisor state to `/run` and may install integration dependencies into `/config/deps` or `/tmp`. Never mount host `/` or `/etc` read-write. |

---

## 9. Bluetooth, Avahi, conditional USB radios, and V1 local-first Voice PE pipeline

### 9.1 Onboard Pi Bluetooth (`hci0`, `bluez`) and `avahi-daemon` — retained on host; container D-Bus opt-in

Track 5 observed onboard Bluetooth 5.0 (`hci0`, `bluez`) and `avahi-daemon`
(UDP `5353`) active on `home-agent-pi`. Under the owner's Track 4 operating
choices, **both host `bluez` and `avahi-daemon` are retained** on
`home-agent-pi` (do not mask them unconditionally during Stage A host prep).

- **Default container posture (zero host D-Bus mount until opted in):** Omit
  `/run/dbus` from the Home Assistant container by default; **ESPHome Bluetooth
  Proxies** (small ESP32 Ethernet/Wi-Fi proxies on the household LAN) remain
  the lowest-surface-area option for whole-house BLE without mounting host
  D-Bus into Home Assistant or adding `NET_ADMIN`/`NET_RAW`.
- **Owner opt-in for onboard Pi BLE (`hci0`) inside Home Assistant:** Because
  host `bluez` (`bluetooth.service`) is already retained:
  1. Confirm `systemctl is-active bluetooth.service` reports `active`.
  2. Add **strictly read-only** `/run/dbus:/run/dbus:ro` to the container
     volumes (never read-write, never mount `/sys` or `/dev` wholesale).
  3. Confirm whether the pinned HA + BlueZ version works without additional
     capabilities (D-Bus client calls to host `bluetoothd` generally avoid
     requiring `CAP_NET_ADMIN` inside the container); add `NET_ADMIN`/`NET_RAW`
     only if empirically required and documented.
  4. **Reverting opt-in:** Remove the `/run/dbus:ro` bind mount and recreate
     the container.

### 9.2 Future USB Zigbee / Z-Wave / Thread coordinator dongles (`ModemManager` conditional)

Track 5 verified zero USB radio sticks are currently attached (`/dev/ttyUSB*`
and `/dev/ttyACM*` are empty) and `ModemManager.service` is currently active.

1. **Conditional pre-connection step — disable and mask `ModemManager.service`
   ONLY after confirming no cellular/modem operational dependency (aligned with
   PR #181's opt-in `--disable-modem-manager`):**
   - While zero USB radio sticks are attached, `ModemManager.service` masking
     is **recommended / conditional**, NOT a hard blocker for Stage A
     standalone Home Assistant launch.
   - **Strictly BEFORE** ever plugging a USB Zigbee/Z-Wave/Thread coordinator
     into `home-agent-pi`, verify no cellular/USB modem dependency exists
     (`mmcli -L 2>/dev/null || true`) and disable/mask `ModemManager.service`
     (via PR #181's `prepare-host.sh --apply --disable-modem-manager` or the
     idempotent commands below). Likewise, disable printing (`cups*`) only after
     confirming no operational printing dependency exists.

   ```sh
   # Confirm zero cellular modems managed before disabling:
   mmcli -L 2>/dev/null || true
   sudo systemctl disable --now ModemManager.service 2>/dev/null || true
   sudo systemctl mask ModemManager.service
   systemctl is-enabled ModemManager.service   # expect: masked
   ```

2. **Deterministic `/dev/serial/by-id/...` mapping ONLY:**
   Never map `/dev/ttyUSB0` or `/dev/ttyACM0` (kernel enumeration order changes
   across reboots or USB hubs), and **never** use `privileged: true` or mount
   `/dev:/dev`. After plugging in a coordinator (preferring a short shielded
   USB 2.0 extension cable on Raspberry Pi 5 to reduce 2.4 GHz USB 3.0 / NVMe
   RF interference), inspect its deterministic udev symlink:

   ```sh
   ls -la /dev/serial/by-id/
   ```

   Map ONLY that exact symlink inside the future Compose `devices:` section:

   ```yaml
   devices:
     - '/dev/serial/by-id/<USB_COORDINATOR_ID>:/dev/ttyUSB-coordinator'
   ```

   *(Note: if adopting a multi-protocol or separate daemon architecture such as
   Zigbee2MQTT or OpenThread Border Router in the future, assign the USB device
   exclusively to that single dedicated, digest-pinned container — never share
   one serial device concurrently across two containers.)*

### 9.3 Local-first voice processing (`profiles: [voice-local]`) and Home Assistant Voice Preview Edition (V1)

Because Home Assistant Container intentionally omits Home Assistant OS Add-ons,
**V1 local-first voice processing** runs as an optional Compose profile
(`profiles: [voice-local]`) inside `deploy/home-assistant/docker-compose.yml`
pairing the household's existing **Home Assistant Voice Preview Edition**
(ESP32-S3 / ESPHome) with:

- **On-device `microWakeWord`** natively on Voice PE (no audio streamed prior
  to wake-word detection; Improv BLE Wi-Fi provisioning runs directly between
  phone and Voice PE with **zero** Pi `/run/dbus` mount required);
- **Home Assistant built-in local Conversation agent** (in-process, zero cloud
  LLM or Stage B control-plane calls);
- **Wyoming Whisper STT** (`rhasspy/wyoming-whisper`, `127.0.0.1:10300`,
  `tiny-int8` or `base-int8`, `2.00` CPU / `1024M` / `128` PIDs); and
- **Wyoming Piper TTS** (`rhasspy/wyoming-piper`, `127.0.0.1:10200`,
  `en_US-lessac-medium`, `1.00` CPU / `512M` / `64` PIDs).

#### Security, storage, and offline invariants

1. **Loopback-only Wyoming listeners:** Both speech containers run on the
   dedicated `voice_local` bridge network publishing **only** to
   `127.0.0.1:10300` and `127.0.0.1:10200`. Verify after startup that zero LAN
   or Tailscale listeners exist on ports `10300` or `10200`:

   ```sh
   sudo ss -tlpn | grep -E ':(10200|10300)\b'
   # Expect strictly 127.0.0.1:10200 and 127.0.0.1:10300 (NEVER 0.0.0.0 or [::])
   ```

2. **Zero HA admin tokens, disjoint model storage, & strict offline Whisper startup:**
   Neither Wyoming container mounts `/var/lib/home-assistant/config` nor
   receives any Home Assistant credential. Model weights download once over
   outbound HTTPS on first startup into
   `/var/lib/home-assistant/wyoming/{whisper,piper}` (excluded from
   `age -e -R` config backups), keeping local speech processing and existing
   offline capabilities preserved unchanged with **zero cloud speech
   processing** (note: guaranteed WAN-outage availability and offline
   cold-start qualification remain **UNVERIFIED and owner-deferred** from the
   immediate Stage A milestone; see the verification boundary below).
   - **Offline Whisper startup transition (`rhasspy/wyoming-whisper:3.13.0`,
     `sha256:cc2de7bc...`):** The pinned Whisper image sets `HF_HOME=/data`.
     `WYO_WHISPER_LOCAL_FILES_ONLY=1` causes `wyoming_faster_whisper` to pass
     `local_files_only=True` to `faster_whisper.WhisperModel(download_root="/data")`,
     while `HF_HUB_OFFLINE=1` is **also** required because
     `rhasspy/faster-whisper-tiny-int8` omits `tokenizer.json` and
     `faster_whisper` calls `tokenizers.Tokenizer.from_pretrained("openai/whisper-tiny")`
     without forwarding `local_files_only=True` (loading the cached tokenizer
     from `$HF_HOME/hub/models--openai--whisper-tiny` without outbound Hugging
     Face revision checks only when `HF_HUB_OFFLINE=1`). `wyoming-piper:2.5.7`
     already loads cached `<voice>.onnx` + `<voice>.onnx.json` directly from
     `/data` with zero outbound network calls unless missing or
     `--update-voices` is passed (never passed), so `wyoming-piper` keeps
     `environment` strictly empty.
   - **Transition steps (after initial model + tokenizer download succeeds):**
     1. Confirm **both** model and tokenizer caches are complete and resolved on
        Pi NVMe (fail-closed; because `/var/lib/home-assistant/wyoming/whisper`
        is `0750 root:root`, run as `root`, e.g., `sudo bash <<'EOF' ... EOF` —
        checks directory readability, single-line strict-allowlist `refs/main`,
        resolved `snapshots/<rev>/`, resolved non-empty `config.json`,
        `model.bin`, `vocabulary.txt` or `vocabulary.json`, and
        `tokenizer.json`, rejecting dangling symlinks, 0-byte files, and
        `blobs/*.incomplete` downloads including symlinked `blobs/`):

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

     2. Set `WYOMING_WHISPER_OFFLINE=1` in `/opt/secure-home/home-assistant/.env`
        (default `0` preserves first-time acquisition), recreate
        `wyoming-whisper`
        (`sudo docker compose -f /opt/secure-home/home-assistant/docker-compose.yml --profile voice-local up -d --no-deps wyoming-whisper`),
        and verify `sudo docker inspect --format '{{.State.Health.Status}}' wyoming-whisper`
        reports `healthy`.
     3. **Controlled model refresh:** Temporarily set
        `WYOMING_WHISPER_OFFLINE=0`, update the model or pinned `linux/arm64`
        digest, recreate `wyoming-whisper`, re-run the fail-closed cache check
        above, then restore `WYOMING_WHISPER_OFFLINE=1` and recreate.
   - **Upgrading an existing Stage A deployment (`67fa8748` → PR `#198` descriptor):**
     1. Back up existing `/opt/secure-home/home-assistant/.env` and
        `/opt/secure-home/home-assistant/docker-compose.yml` (`0600` in
        root-only `0700` `/var/lib/home-assistant/backups/`; **never** overwrite
        `.env` wholesale with `.env.example`):

        ```bash
        set -euo pipefail
        umask 077
        TS="$(date -u +%Y%m%dT%H%M%SZ)"
        sudo install -m 0600 /opt/secure-home/home-assistant/.env \
          "/var/lib/home-assistant/backups/ha-env.${TS}.bak"
        sudo install -m 0600 /opt/secure-home/home-assistant/docker-compose.yml \
          "/var/lib/home-assistant/backups/ha-compose.${TS}.bak"
        ```

     2. Replace `/opt/secure-home/home-assistant/docker-compose.yml` (`0644`)
        with the checked-out `deploy/home-assistant/docker-compose.yml` and
        verify exact `sha256sum` parity (using `sudo sha256sum` to traverse
        `0750 root:root` `/opt/secure-home/home-assistant` and failing closed
        on mismatch):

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

     3. Run the fail-closed Whisper cache readiness check above.
     4. Set `WYOMING_WHISPER_OFFLINE=1` in `/opt/secure-home/home-assistant/.env`
        and verify effective Compose rendering via
        `sudo docker compose -f /opt/secure-home/home-assistant/docker-compose.yml --profile voice-local config`
        (confirming `HF_HUB_OFFLINE: "1"` and `WYO_WHISPER_LOCAL_FILES_ONLY: "1"`
        on `wyoming-whisper`, with `home-assistant` and `wyoming-piper`
        unchanged).
     5. Recreate `wyoming-whisper` ONLY and verify runtime env, health, logs,
        and loopback-only listeners:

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
        `/var/lib/home-assistant/backups/`), recreate `wyoming-whisper` via
        `sudo docker compose -f /opt/secure-home/home-assistant/docker-compose.yml --profile voice-local up -d --no-deps wyoming-whisper`,
        re-verify Whisper cache readiness and `healthy` status, and re-enable
        `WYOMING_WHISPER_OFFLINE=1` only after verification passes.
   - **Verification boundary (honest status separation):**
     - **Static Compose validation & pinned-image source inspection:** Verified
       offline (`tests/test_home_assistant_deploy.py`, inspecting pinned
       `rhasspy/wyoming-whisper@sha256:cc2de7bc...`).
     - **Disposable-fixture cache-layout check:** Verified offline by executing
       the exact fenced cache-check snippet above in
       `tests/test_home_assistant_deploy.py` (covering symlinked HF caches,
       incomplete blobs, 0-byte files, missing/empty/invalid `refs/main`,
       missing weights/config/vocabulary/tokenizer, and dangling symlinks).
     - **Live WAN-outage availability & offline cold-start runtime
       verification:** **Explicitly UNVERIFIED and owner-deferred** from the
       immediate Stage A milestone (never represented as successfully tested;
       no additional outage testing scheduled). During the owner's
       breaker-based outage test (not a controlled WAN-only test), household
       voice functionality was unavailable and resumed automatically when
       internet service was restored, without configuration changes. Local
       speech processing, existing offline capabilities, and all fail-closed
       authorization and safety behavior remain preserved unchanged.
3. **Critical multi-homed `eth0` Local network URL pin:** Because
   `home-agent-pi` has both wired `eth0` (`$LAN_SUBNET`) and `tailscale0`
   (`100.64.x.y`), open **Settings → System → Network** in Home Assistant and:
   - Select wired `eth0` as the preferred network adapter;
   - Pin **Local network URL** explicitly to **`http://<PI_STATIC_LAN_IP>:8123`**
     (using your real static LAN IP on the Pi, never committed to Git).
   Without this pin, Home Assistant can advertise an unreachable `100.64.x.y`
   Tailscale URL to Voice PE for TTS audio playback, causing silent voice
   replies.
4. **UniFi Dream Machine Pro Max (UDM Pro Max) same-VLAN vs. separate IoT-VLAN placement:**
   - **Recommended default:** Place Voice PE on the same `$LAN_SUBNET` UDM Pro
     Max VLAN as `home-agent-pi` (with static DHCP reservations for both Pi
     `eth0` and Voice PE). Default managed Phase 2 `nftables` (`5353/udp` mDNS
     + `8123/tcp` LAN TTS fetch + outbound `6053/tcp` ESPHome API) works out of
     the box.
   - **Separate UDM Pro Max IoT VLAN (`$IOT_VLAN_SUBNET ≠ $LAN_SUBNET` — manual
     UDM Pro Max config, zero UniFi automation):**
     - **Minimum UDM Pro Max operator settings:**
       1. Static DHCP reservations for both `home-agent-pi` (`eth0`) and the
          Voice PE unit;
       2. **Inter-VLAN Allow #1:** `home-agent-pi` (`eth0` static IP) → Voice
          PE (static IP) **`TCP 6053`** (ESPHome Native API) + established /
          related return traffic;
       3. **Inter-VLAN Allow #2:** Voice PE (static IP) → `home-agent-pi`
          (`eth0` static IP) **`TCP 8123` ONLY** (Home Assistant TTS playback)
          — **NEVER** `22/tcp` (SSH) and **NEVER** `10200`/`10300` (Wyoming);
       4. Adopt Voice PE by **direct static IP** in Home Assistant's ESPHome
          integration (avoiding cross-VLAN mDNS reflection altogether), or
          optionally enable UDM Pro Max's built-in mDNS reflector.
     - **Host `nftables` compatibility:** Outbound `6053/tcp` already passes
       with zero Pi firewall change; inbound Voice PE → Pi `8123/tcp` requires
       the narrow Phase-2-only static-IP exception documented in §7.2 (strictly
       `8123/tcp` ONLY, never expanding SSH `22/tcp`, `sudo`, `tmux`,
       Tailscale, or Wyoming `10200`/`10300`).
5. **Voice PE adoption, Assist pipeline setup, & mandatory Backup #2 (Phase 2 ONLY):**
   - Complete Improv BLE Wi-Fi provisioning via the Home Assistant Companion
     App (or ESPHome Web), adopt Voice PE into the Home Assistant **ESPHome**
     integration (using direct static IP if on a separate IoT VLAN), and store
     the generated **ESPHome Noise encryption key** in **1Password**.
   - Add two **Wyoming Protocol** integrations in Home Assistant:
     - Whisper STT: host `127.0.0.1`, port `10300`
     - Piper TTS: host `127.0.0.1`, port `10200`
   - Under **Settings → Voice assistants → Assist**, configure the default
     local pipeline with **Conversation agent = Home Assistant** (built-in
     local), **Speech-to-text = faster-whisper** (`127.0.0.1:10300`), and
     **Text-to-speech = piper** (`127.0.0.1:10200`), and bind Voice PE to that
     pipeline with on-device **`microWakeWord`** (`Okay Nabu`).
6. **Physical Voice PE acceptance milestones & mandatory post-Voice-PE Backup #2:**
   - **Stage A physical acceptance demonstration (local-only, required in Step 6
     of §14.2):** Speak **`"Okay Nabu, what time is it?"`** to the Voice PE
     unit. Confirm: wake-word LED ring triggers on-device, Whisper transcribes
     on `127.0.0.1:10300`, built-in Conversation computes local `America/Chicago`
     time, Piper synthesizes speech on `127.0.0.1:10200`, and Voice PE speaks
     the answer clearly via `http://<PI_STATIC_LAN_IP>:8123` — with zero cloud
     speech and zero control-plane containers running.
   - **Mandatory post-Voice-PE Backup #2 (immediately after `"Okay Nabu, what
     time is it?"` passes):** Capture a **second** verified encrypted backup
     (§10.2) preserving the live configured Voice PE ESPHome integration and
     local Whisper/Piper Assist pipeline (still excluding
     `/var/lib/home-assistant/wyoming/`), and record its `timestamp_utc`,
     `archive_filename`, `archive_sha256`, `manifest_sha256`, and `repo_digest`
     off-storage in **1Password**.
   - **Stage B later governed read-only household request (NOT Stage A):**
     **`"Okay Nabu, is my garage closed?"`** stays strictly deferred to Stage B
     after Proposed ADR-0025, Proposed ADR-0026, Proposed ADR-0027, and
     authorized Secure Home control-plane read-only integration are complete.
7. **Speech-to-Phrase (`rhasspy/wyoming-speech-to-phrase`) note:** As evaluated
   in ADR-0028 §4.10, `rhasspy/wyoming-speech-to-phrase` is a lighter,
   sub-second deterministic closed-vocabulary STT option for supported household
   commands, deliberately **not** added as a fourth initial Stage A container
   so Stage A stays minimal and token-free. It remains a clean optional later
   swap on the exact same `127.0.0.1:10300` loopback boundary if desired.

---

## 10. Backup encryption, off-host retention, and key custody

`/var/lib/home-assistant/config` contains highly sensitive household secrets and
privacy data (`.storage/auth`, `.storage/core.config_entries` device/cloud
tokens, `secrets.yaml`, camera/lock metadata, and occupancy/presence history in
`home-assistant_v2.db`). **Plaintext backups must NEVER leave the Pi.**

### 10.1 Key custody separation, backup authenticity, & rollback protection

Standardize on **public-key-only `age`** (`age -e -R <pub.txt>`) paired with
**off-storage trust anchors in 1Password** (and optional zero-dependency
OpenSSH `ssh-keygen -Y` manifest signing):

- **On `home-agent-pi` (encryption only — cannot decrypt):** Store **ONLY** the
  public recipient file `/opt/secure-home/config/backup-age-recipients.txt`
  (`0644 root:root`, containing one or more `age1...` public keys — strictly
  non-secret). The Pi can encrypt backups autonomously using `age -e -R` but
  **cannot decrypt its own backups**.
- **Strictly OFF the Pi (NEVER on `home-agent-pi` NVMe):** Generate the `age`
  keypair on the operator workstation (`age-keygen`) and store the private
  decryption key (`AGE-SECRET-KEY-...`) exclusively off-Pi in **1Password**
  (primary vault), complemented by optional secondary digital custody (e.g., a
  second password manager such as Bitwarden) **and** a separate printed
  physical offline emergency recovery sheet — **never** on `home-agent-pi`,
  **never** in Git, and **never** on the off-host backup server holding the
  encrypted archives.
- **Why adjacent `.sha256` sidecars alone are NOT sufficient (Finding D):**
  A `.sha256` file sitting beside `.tar.zst.age` on the same backup storage
  detects accidental bit-rot ONLY — an attacker with write access to backup
  storage can replace the archive, manifest, and `.sha256` together (dual
  replacement forgery) or substitute an older genuine archive (silent
  rollback/swap). Therefore:
  1. **Post-encryption manifest binding:** Write `ha-config-${TS}.manifest.json`
     **AFTER** `age -e -R` encryption so the manifest binds `timestamp_utc`,
     `archive_filename`, `archive_sha256`, `configured_image`, `image_id`, and
     `repo_digest`.
  2. **Mandatory off-storage 1Password ledger (forgery + rollback defense):**
     Record the trusted five-tuple (`timestamp_utc`, `archive_filename`,
     `archive_sha256`, `manifest_sha256`, and `repo_digest`) in **1Password**
     after every Stage A backup (Backup #1 post-onboarding, Backup #2
     post-Voice-PE, and every pre-upgrade snapshot). Comparing frozen restore
     files against **1Password** defeats **both** dual-replacement forgery AND
     silent rollback/swap.
  3. **Optional zero-dependency OpenSSH manifest signing (origin authenticity):**
     Optionally generate a dedicated Pi Ed25519 backup-signing key
     (`/etc/secure-home/backup-signing/id_ed25519`, `0600 root:root` — strictly
     distinct from the `age` decryption key and unable to decrypt any backup)
     and sign `"$MANIFEST"` with `ssh-keygen -Y sign -n secure-home-backup`,
     storing the matching `allowed_signers` line off-storage in **1Password**
     (`home-agent-pi-backup ssh-ed25519 <PUBKEY>`). Note the security boundary
     clearly: `ssh-keygen -Y verify` proves **origin authenticity** (defeating
     forgery and cross-filename swaps when verified with manifest parity),
     whereas off-storage **1Password** digest/timestamp pinning provides
     **rollback resistance** against an attacker serving an older genuinely
     signed backup.

### 10.2 Consistent SQLite capture and on-host encryption procedure

**Execution prerequisites:**

- **Privileges:** Run both backup methods as **`root`** (via `sudo` or a root
  `systemd` timer) so the script can read `0700 root:root`
  `/var/lib/home-assistant/config` and stage files in `0700 root:root`
  `/var/lib/home-assistant/backups`.
- **Host packages:** Requires `age`, `zstd`, `unattended-upgrades`, `sqlite3`,
  `jq`, and `openssh-client` (`ssh-keygen` for optional `-Y sign`; install the
  Stage A package set up front with
  `sudo apt-get install -y --no-install-recommends age zstd unattended-upgrades sqlite3 jq`
  so `verify-host-readiness.sh` and encrypted backups pass on the first run).

**Backup separation for optional V1 voice models:** `/var/lib/home-assistant/wyoming/`
lives strictly outside `/var/lib/home-assistant/config` and is deliberately
**excluded** from both Method A and Method B encrypted config backups below
(model weights are large, reproducible, non-secret artifacts automatically
re-populated by `wyoming-whisper` and `wyoming-piper` on startup).

**Never `tar` or `cp` a live `home-assistant_v2.db` while Home Assistant holds
open SQLite WAL descriptors.** Choose one of two consistent methods:

- **Method A — Cold-consistent capture (recommended for Backup #1, post-Voice-PE
  Backup #2, pre-upgrade, and maintenance windows; ~10–20 s local pause; run as
  `root`):**

  ```sh
  set -euo pipefail
  umask 077

  TS="$(date -u +%Y%m%dT%H%M%SZ)"
  STAGE="/var/lib/home-assistant/backups"
  ARCHIVE_PLAIN="${STAGE}/ha-config-${TS}.tar.zst"
  ARCHIVE_ENC="${STAGE}/ha-config-${TS}.tar.zst.age"
  MANIFEST="${STAGE}/ha-config-${TS}.manifest.json"
  BACKUP_SIGN_KEY="/etc/secure-home/backup-signing/id_ed25519"
  trap 'rm -f "$ARCHIVE_PLAIN"' EXIT

  # 1. Stop Home Assistant cleanly (honors stop_grace_period: 60s for WAL flush):
  docker compose -f /opt/secure-home/home-assistant/docker-compose.yml stop home-assistant

  # 2. Verify SQLite recorder integrity before archiving (fail closed: sqlite3 exits 0 even
  #    on corruption; leave HA stopped on failure to avoid further writes to a damaged DB):
  if [ -f /var/lib/home-assistant/config/home-assistant_v2.db ]; then
    INTEGRITY="$(sqlite3 -readonly /var/lib/home-assistant/config/home-assistant_v2.db 'PRAGMA integrity_check;')"
    if [ "$INTEGRITY" != "ok" ]; then
      echo "SQLite integrity_check failed: ${INTEGRITY}" >&2
      exit 1
    fi
  fi

  # 3. Inspect exact running OCI image provenance (fail closed — never suppress errors):
  CONFIGURED_IMAGE="$(docker inspect --format '{{.Config.Image}}' home-assistant)"
  IMAGE_ID="$(docker inspect --format '{{.Image}}' home-assistant)"
  REPO_DIGEST="$(docker image inspect --format '{{index .RepoDigests 0}}' "$IMAGE_ID")"

  # 4. Create compressed archive of /config ONLY (wyoming/ excluded), then restart HA immediately:
  tar --zstd -cf "$ARCHIVE_PLAIN" \
    --exclude='home-assistant.log*' \
    --exclude='OZW_Log.txt' \
    --exclude='tts/*' \
    --exclude='deps/*' \
    -C /var/lib/home-assistant config

  docker compose -f /opt/secure-home/home-assistant/docker-compose.yml start home-assistant

  # 5. Encrypt with public-key-only `age -e -R <pub.txt>` (private key NEVER on Pi)
  #    and remove plaintext archive BEFORE writing the manifest:
  age -e -R /opt/secure-home/config/backup-age-recipients.txt -o "$ARCHIVE_ENC" "$ARCHIVE_PLAIN"
  rm -f "$ARCHIVE_PLAIN"

  # 6. Write manifest AFTER encryption binding archive_filename, archive_sha256,
  #    timestamp_utc, configured_image, image_id, and repo_digest:
  ARCHIVE_FILENAME="$(basename "$ARCHIVE_ENC")"
  ARCHIVE_SHA256="$(sha256sum "$ARCHIVE_ENC" | awk '{print $1}')"
  jq -n \
    --arg ts "$TS" \
    --arg archive_filename "$ARCHIVE_FILENAME" \
    --arg archive_sha256 "$ARCHIVE_SHA256" \
    --arg configured_image "$CONFIGURED_IMAGE" \
    --arg image_id "$IMAGE_ID" \
    --arg repo_digest "$REPO_DIGEST" \
    '{timestamp_utc: $ts, archive_filename: $archive_filename, archive_sha256: $archive_sha256, configured_image: $configured_image, image_id: $image_id, repo_digest: $repo_digest}' \
    > "$MANIFEST"
  MANIFEST_SHA256="$(sha256sum "$MANIFEST" | awk '{print $1}')"

  # 7. Optional zero-dependency OpenSSH manifest signature (origin authenticity;
  #    dedicated Pi Ed25519 key cannot decrypt age backups; emits "${MANIFEST}.sig"):
  if [ -r "$BACKUP_SIGN_KEY" ]; then
    ssh-keygen -Y sign -f "$BACKUP_SIGN_KEY" -n secure-home-backup "$MANIFEST"
  fi

  # 8. Emit local bit-rot helper AND print the exact 5-tuple to record off-storage in 1Password:
  (cd "$STAGE" && sha256sum "$ARCHIVE_FILENAME" "$(basename "$MANIFEST")" > "ha-config-${TS}.sha256")
  printf 'RECORD OFF-STORAGE IN 1PASSWORD:\n  timestamp_utc=%s\n  archive_filename=%s\n  archive_sha256=%s\n  manifest_sha256=%s\n  repo_digest=%s\n' \
    "$TS" "$ARCHIVE_FILENAME" "$ARCHIVE_SHA256" "$MANIFEST_SHA256" "$REPO_DIGEST"
  ```

- **Method B — Online zero-downtime consistent capture (daily automated
  snapshots; run as `root`):**
  1. Create a temporary staging tree (`WORK="$(mktemp -d "${STAGE}/.work.${TS}.XXXXXX")"`,
     cleaned up unconditionally in the `EXIT` trap) containing `config/`.
  2. Copy `/var/lib/home-assistant/config` into `${WORK}/config` excluding live
     SQLite files (`home-assistant_v2.db*`) and transient logs/caches
     (`home-assistant.log*`, `OZW_Log.txt`, `tts/*`, `deps/*`).
  3. Capture a consistent online SQLite snapshot directly at the canonical
     member path **`${WORK}/config/home-assistant_v2.db`** via
     `sqlite3 /var/lib/home-assistant/config/home-assistant_v2.db ".backup '${WORK}/config/home-assistant_v2.db'"`,
     and fail closed unless
     `sqlite3 -readonly "${WORK}/config/home-assistant_v2.db" 'PRAGMA integrity_check;'`
     returns exact `"ok"`.
  4. Archive `-C "$WORK" config` (so the archive member path is identically
     `config/home-assistant_v2.db` and restores cleanly with §11's
     `tar --zstd -xf - -C /var/lib/home-assistant`), encrypt first via
     `age -e -R /opt/secure-home/config/backup-age-recipients.txt`, remove all
     plaintext staging files, **then** write the identical post-encryption
     `ha-config-${TS}.manifest.json` binding `timestamp_utc`,
     `archive_filename`, `archive_sha256`, `configured_image`, `image_id`, and
     `repo_digest`, optionally sign `"$MANIFEST"` via
     `ssh-keygen -Y sign -f /etc/secure-home/backup-signing/id_ed25519 -n secure-home-backup`,
     and record/sync the trusted 5-tuple (`timestamp_utc`, `archive_filename`,
     `archive_sha256`, `manifest_sha256`, `repo_digest`) off-storage in
     **1Password** (never trusting an adjacent `.sha256` sidecar alone).

### 10.3 Off-host retention and verification cadence

| Tier | Retention target | Storage location | Verification |
|---|---|---|---|
| **Stage A milestone snapshots (Backup #1 post-onboarding & Backup #2 post-Voice-PE)** | Retain `>= 30` days | Encrypted transfer to off-host storage + trusted 5-tuple (`timestamp_utc`, `archive_filename`, `archive_sha256`, `manifest_sha256`, `repo_digest`) custodied off-storage in **1Password** | Freeze-and-verify against **1Password** digests (+ optional `ssh-keygen -Y verify`) and test decrypt on workstation (§11 Step 3) |
| **Daily encrypted snapshot** | `7` most recent daily archives | Encrypted transfer (SSH/rsync/SFTP over Tailscale) to off-host storage (VPS backup bucket or separate household NAS) | Record/verify trusted `archive_sha256` & `manifest_sha256` (or `ssh-keygen -Y verify` + timestamp monotonic check); prune local `/var/lib/home-assistant/backups` staging after confirmed off-host receipt |
| **Weekly encrypted snapshot** | `4` most recent weekly archives | Off-host storage | Monthly freeze-and-verify against independent trust anchor + decryption + `tar --list` + `PRAGMA integrity_check;` spot check on the operator workstation |
| **Monthly encrypted snapshot** | `3` most recent monthly archives | Off-host storage | Quarterly review of retention size, `allowed_signers`, & key custody |
| **Pre-upgrade snapshot** | Mandatory before every Home Assistant digest bump; retain `>= 30` days | Off-host storage + trusted 5-tuple in **1Password** + temporary local encrypted copy during upgrade window | Verified against **1Password** `archive_sha256` / `manifest_sha256` / `repo_digest` before any rollback (§12) |

- **Planned off-host backup destination (UniFi NAS tier):** The planned
  off-host backup architecture uses a local **UniFi NAS** destination with
  **native NAS-managed replication to AWS S3 or UniFi Cloud Storage** (no
  custom cloud-storage adapters in this repository), explicitly deferred until
  the UniFi NAS arrives alongside automated recurring encrypted backups and the
  `HA-O4` clean-media restore drill.

---

## 11. Restore to replacement hardware (bare-metal recovery)

> **UNVERIFIED STATUS WARNING (DEFERRED UNTIL UNIFI NAS ARRIVAL):** This
> hardware restore procedure is designed from first principles and empirical
> host inspection, and is explicitly **UNVERIFIED until an authorized live
> recovery drill is executed** on replacement or clean staging storage
> (ADR-0028 obligation `HA-O4`, explicitly deferred until the UniFi NAS arrives
> alongside recurring backup automation and native NAS replication). Never
> claim recovery readiness before completing and recording that drill.

### Target RPO / RTO expectations (Stage A Home Assistant Container)

| Failure scenario | Target RPO | Target RTO | Notes |
|---|---|---|---|
| **Container crash / host reboot / power loss** | **0** (committed SQLite WAL on NVMe) | **< 2 min** | `restart: unless-stopped` brings Home Assistant back automatically on power restoration |
| **Total Pi 5 / NVMe hardware loss** | **<= 24 hours** (daily encrypted off-host snapshot; **0** for pre-upgrade snapshot) | **<= 60 min** (OS flash + Stage A Pi baseline + `cgroup` reboot + backup decrypt/restore + pinned digest pull) | Requires operator access to off-host encrypted backup and off-Pi `age` private decryption key in **1Password** |

### Cold-hardware rebuild sequence

1. **Provision clean Debian 13 (`trixie`) ARM64 on replacement Pi 5 + NVMe:**
   - Flash Debian 13 ARM64, attach wired `eth0`, update router static DHCP
     reservation to the replacement Pi's `eth0` MAC address, and run
     [`pi-bootstrap.md`](pi-bootstrap.md).
2. **Apply Stage A Pi host baseline and memory cgroups (zero Stage B provisioning):**
   - Run standalone boot prep:
     `sudo bash deploy/pi/prepare-host.sh --apply --memory-cgroup-only` →
     `sudo systemctl reboot` → confirm `grep -qw memory /sys/fs/cgroup/cgroup.controllers`
     and `docker info --format '{{.MemoryLimit}}'` = `true` (§4.1).
   - Apply Stage A baseline with Phase 1 (or Phase 2 when restoring an
     already-claimed backup that includes owner account + MFA):
     `sudo bash deploy/pi/prepare-host.sh --apply --stage stage-a --lan-subnet "<LAN_SUBNET_CIDR>" --ha-firewall-phase phase2`
     (installs `10-secure-home-table-scoped.conf`, `/etc/nftables.conf`,
     `/etc/docker/daemon.json`, `99-secure-home.conf`, `unattended-upgrades`,
     retaining `bluez` & `avahi-daemon`, keeping SSH hardening deferred, and
     skipping all Stage B `secure-home` user / `openfga` / `/run/secure-home/secrets`
     provisioning).
   - Confirm
     `sudo bash deploy/pi/verify-host-readiness.sh --stage stage-a --expected-ha-firewall-phase phase2`
     (or `--expected-ha-firewall-phase phase1 --require-onboarding-ready` if
     rebuilding unclaimed) and `sudo bash deploy/pi/check-drift.sh --stage stage-a`
     exit `0`, verify external reachability separately from an operator
     workstation, and create
     `/var/lib/home-assistant/{config,backups,wyoming/whisper,wyoming/piper}` (§3).
3. **Freeze, independently authenticate, decrypt, and restore the verified off-host backup:**
   - **Never trust an adjacent `.sha256` sidecar on backup storage alone.** On
     the **operator workstation** (retrieving the `age` private decryption key
     and trusted 5-tuple from **1Password** — never copying the private key
     onto the Pi!), freeze private `0600` copies inside a `0700` temporary
     directory, verify exact **1Password** digest/timestamp/image parity (and
     optional `ssh-keygen -Y verify` signature) **BEFORE** streaming `age -d`
     over SSH into `/var/lib/home-assistant/`:

     ```sh
     # Run on the OPERATOR WORKSTATION (private age key NEVER touches the Pi):
     set -euo pipefail
     umask 077

     SRC_ARCHIVE="./ha-config-<TS>.tar.zst.age"
     SRC_MANIFEST="./ha-config-<TS>.manifest.json"
     SRC_SIG="./ha-config-<TS>.manifest.json.sig"             # optional if signed
     AGE_PRIVATE_KEY="/path/to/owner-private.age"             # temporary workstation tmpfs copy from 1Password
     ALLOWED_SIGNERS_FILE=""                                  # optional off-storage allowed_signers from 1Password

     # Trusted 5-tuple retrieved independently from 1Password (NEVER from backup storage):
     EXPECTED_TIMESTAMP_UTC="<TRUSTED_TIMESTAMP_UTC_FROM_1PASSWORD>"
     EXPECTED_ARCHIVE_SHA256="<TRUSTED_ARCHIVE_SHA256_FROM_1PASSWORD>"
     EXPECTED_MANIFEST_SHA256="<TRUSTED_MANIFEST_SHA256_FROM_1PASSWORD>"
     EXPECTED_REPO_DIGEST="<TRUSTED_REPO_DIGEST_FROM_1PASSWORD>"

     # 1. Freeze private 0600 copies in a 0700 temp dir (eliminates TOCTOU on shared storage):
     WORK="$(mktemp -d)"
     chmod 0700 "$WORK"
     trap 'rm -rf "$WORK"' EXIT
     FROZEN_ARCHIVE="${WORK}/$(basename "$SRC_ARCHIVE")"
     FROZEN_MANIFEST="${WORK}/$(basename "$SRC_MANIFEST")"
     install -m 0600 "$SRC_ARCHIVE" "$FROZEN_ARCHIVE"
     install -m 0600 "$SRC_MANIFEST" "$FROZEN_MANIFEST"
     if [ -n "$ALLOWED_SIGNERS_FILE" ]; then
       FROZEN_SIG="${WORK}/$(basename "$SRC_SIG")"
       install -m 0600 "$SRC_SIG" "$FROZEN_SIG"
     fi

     # 2. Verify independent 1Password digests (defeats dual-replacement forgery AND rollback/swap):
     ACTUAL_MANIFEST_SHA256="$(sha256sum "$FROZEN_MANIFEST" | awk '{print $1}')"
     ACTUAL_ARCHIVE_SHA256="$(sha256sum "$FROZEN_ARCHIVE" | awk '{print $1}')"
     [ "$ACTUAL_MANIFEST_SHA256" = "$EXPECTED_MANIFEST_SHA256" ] || { echo "Manifest SHA-256 mismatch" >&2; exit 1; }
     [ "$ACTUAL_ARCHIVE_SHA256" = "$EXPECTED_ARCHIVE_SHA256" ]   || { echo "Archive SHA-256 mismatch" >&2; exit 1; }

     # 3. Optional origin authenticity check via OpenSSH allowed_signers from 1Password:
     if [ -n "$ALLOWED_SIGNERS_FILE" ]; then
       ssh-keygen -Y verify -f "$ALLOWED_SIGNERS_FILE" -I home-agent-pi-backup \
         -n secure-home-backup -s "$FROZEN_SIG" < "$FROZEN_MANIFEST"
     fi

     # 4. Verify manifest <-> archive <-> pinned repo_digest parity BEFORE decrypting:
     [ "$(jq -r '.timestamp_utc' "$FROZEN_MANIFEST")"    = "$EXPECTED_TIMESTAMP_UTC" ]  || { echo "timestamp_utc mismatch" >&2; exit 1; }
     [ "$(jq -r '.archive_filename' "$FROZEN_MANIFEST")" = "$(basename "$FROZEN_ARCHIVE")" ] || { echo "archive_filename mismatch" >&2; exit 1; }
     [ "$(jq -r '.archive_sha256' "$FROZEN_MANIFEST")"   = "$ACTUAL_ARCHIVE_SHA256" ]   || { echo "manifest archive_sha256 mismatch" >&2; exit 1; }
     [ "$(jq -r '.repo_digest' "$FROZEN_MANIFEST")"      = "$EXPECTED_REPO_DIGEST" ]    || { echo "repo_digest mismatch" >&2; exit 1; }

     # 5. ONLY after all trust checks pass, decrypt the frozen archive over SSH:
     age -d -i "$AGE_PRIVATE_KEY" "$FROZEN_ARCHIVE" \
       | ssh "<OPERATOR_USER>@<PI_STATIC_LAN_IP>" \
           'sudo tar --zstd -xf - -C /var/lib/home-assistant'
     ```

   - On the Pi, verify ownership, permissions, and fail-closed SQLite
     integrity before starting the container:

     ```sh
     sudo chmod 0700 /var/lib/home-assistant/config
     if [ -f /var/lib/home-assistant/config/home-assistant_v2.db ]; then
       INTEGRITY="$(sudo sqlite3 -readonly /var/lib/home-assistant/config/home-assistant_v2.db 'PRAGMA integrity_check;')"
       if [ "$INTEGRITY" != "ok" ]; then
         echo "Restored SQLite integrity_check failed: ${INTEGRITY}" >&2
         exit 1
       fi
     fi
     ```

4. **Stage the reviewed descriptor, pull the exact matching pinned `linux/arm64` digest, and start container:**
   - Stage the reviewed `deploy/home-assistant/` descriptor into
     `/opt/secure-home/home-assistant/` (`docker-compose.yml` and non-secret
     `.env`, `0750 root:root`), setting `HA_IMAGE_DIGEST` to the exact
     `sha256:<64-hex>` digest recorded in `ha-config-<TS>.manifest.json`'s
     `repo_digest` / `configured_image` (never a newer floating tag — avoids
     unexpected schema migration during disaster recovery!).
   - **Clean-media / replacement-hardware `--profile voice-local` offline bootstrap:**
     Because `/var/lib/home-assistant/wyoming/` is excluded from encrypted
     `age -e -R` config backups, clean-media recovery starts with an empty
     Whisper/Piper cache. Initially keep **`WYOMING_WHISPER_OFFLINE=0`** in
     `/opt/secure-home/home-assistant/.env` and launch
     `sudo docker compose -f /opt/secure-home/home-assistant/docker-compose.yml --profile voice-local up -d`
     (omit `--profile voice-local` for core Home Assistant only) so
     `wyoming-whisper` acquires model weights + tokenizer and `wyoming-piper`
     acquires its `<voice>.onnx` + `<voice>.onnx.json` files. After both
     containers report `healthy`, run the full fail-closed Whisper cache
     readiness check (§9.3) and confirm Piper's cached `<voice>.onnx` +
     `<voice>.onnx.json` exist and are non-empty under
     `/var/lib/home-assistant/wyoming/piper`; **only then** switch
     `/opt/secure-home/home-assistant/.env` to `WYOMING_WHISPER_OFFLINE=1`,
     recreate `wyoming-whisper`
     (`sudo docker compose -f /opt/secure-home/home-assistant/docker-compose.yml --profile voice-local up -d --no-deps wyoming-whisper`),
     and confirm `healthy` status to restore strict offline startup.
5. **Re-attach any USB radio hardware (if used):**
   - Plug coordinator(s) in (confirming `ModemManager.service` is `masked`),
     check `/dev/serial/by-id/`, update the Compose `devices:` path if
     replacement hardware has a new serial ID, and restore coordinator NVM
     backup if the dongle itself was replaced.
6. **Verify restored service integrity:**
   - Healthcheck reports `healthy` (`http://127.0.0.1:8123/manifest.json` `HTTP 200`;
     plus `wyoming-whisper` / `wyoming-piper` `healthy` and loopback-only on
     `127.0.0.1:10300` / `127.0.0.1:10200` when `--profile voice-local` is active).
   - Owner login + TOTP MFA succeed over LAN/Tailscale `:8123`, pinned `eth0`
     Local network URL (`http://<PI_STATIC_LAN_IP>:8123`) is intact, and Voice
     PE passes **`"Okay Nabu, what time is it?"`** locally when `--profile voice-local`
     is enabled.
   - Devices, entities, areas, automations, and recent recorder history load
     cleanly with zero SQLite errors in `docker logs home-assistant`.
   - Record recovery drill / rebuild completion in operator maintenance log.

---

## 12. Controlled upgrades, rollback, and configuration compatibility

### 12.1 Controlled upgrade sequence

1. **Review release notes & breaking changes:** Read the Home Assistant release
   notes for **every** minor release between the currently pinned version and
   the target version (skipping multiple major/minor releases without reading
   intermediate breaking changes is prohibited).
2. **Resolve and verify the new `linux/arm64` SHA-256 digest** (§2.1).
3. **Capture a verified encrypted pre-upgrade backup** using Cold Method A
   (§10.2), recording the exact **pre-upgrade `linux/arm64` digest**.
4. **Run offline configuration compatibility check against the new image
   digest** (mounting `/config` read-only so the probe cannot mutate state or
   trigger migrations):

   ```sh
   docker run --rm \
     --platform linux/arm64 \
     --network none \
     --security-opt no-new-privileges:true \
     -v /var/lib/home-assistant/config:/config:ro \
     "ghcr.io/home-assistant/home-assistant@sha256:<NEW_LINUX_ARM64_DIGEST>" \
     python -m homeassistant --script check_config --config /config
   ```

   Fix any deprecated YAML or breaking config errors before proceeding.
5. **Update the digest pin** in the reviewed deployment descriptor (via PR when
   version-controlled in `deploy/home-assistant/`), pull the new digest, and
   recreate the container (`docker compose up -d`).
6. **Verify post-upgrade health:**
   - Wait for `healthcheck` (`healthy`) and inspect startup logs for migration
     completion (`docker logs --tail 200 home-assistant`).
   - Verify owner UI, key integrations, entity states, and `RestartCount` (`0`).

### 12.2 Critical rollback warning: SQLite recorder schema compatibility

> **CRITICAL WARNING — NEVER DOWNGRADE THE IMAGE DIGEST ALONE:**
> Home Assistant minor releases frequently execute **one-way SQLite recorder
> schema migrations** (`schema_changes` in `home-assistant_v2.db`) and
> `.storage/` JSON format version upgrades at first startup. Reverting
> `HA_IMAGE_DIGEST` to an older digest while pointing at a post-upgrade
> `/var/lib/home-assistant/config` directory risks startup failure, corrupted
> `.storage/` entries, or irreversible SQLite recorder corruption.

### 12.3 Safe rollback sequence (snapshot + previous pinned digest together)

1. **Stop the failing upgraded container cleanly** (waiting up to
   `stop_grace_period: 60s`):

   ```sh
   docker compose -f /opt/secure-home/home-assistant/docker-compose.yml stop home-assistant
   ```

2. **Preserve the failed post-upgrade state for forensics** (never overwrite in
   place before archiving):

   ```sh
   TS="$(date -u +%Y%m%dT%H%M%SZ)"
   sudo mv /var/lib/home-assistant/config "/var/lib/home-assistant/config.failed.${TS}"
   sudo install -d -o root -g root -m 0700 /var/lib/home-assistant/config
   ```

3. **Restore the exact pre-upgrade backup snapshot** (§11 step 3) and enforce
   the same fail-closed `[ "$INTEGRITY" = "ok" ]` check on
   `sqlite3 -readonly /var/lib/home-assistant/config/home-assistant_v2.db 'PRAGMA integrity_check;'`.
4. **Revert `HA_IMAGE_DIGEST` in `/opt/secure-home/home-assistant/` to the exact
   pre-upgrade `linux/arm64` SHA-256 digest** recorded in
   `ha-config-<TS>.manifest.json` (`repo_digest` / `configured_image`).
5. **Start the container (`docker compose -f /opt/secure-home/home-assistant/docker-compose.yml up -d`)** and verify `healthy` status,
   owner login, entity availability, and clean logs. Delete
   `/var/lib/home-assistant/config.failed.<TS>` only after confirming stable
   operation and capturing any needed root-cause notes.

---

## 13. Strict separation from Secure Home service credentials

Home Assistant's private owner credentials and Secure Home's future control-plane
service credentials are **strictly non-overlapping trust domains**:

| Credential / identity | Owner & lifecycle stage | Storage & custody | Who may touch it? | Who is PERMANENTLY BLOCKED? |
|---|---|---|---|---|
| **Home Assistant Owner account (`is_owner: true`, TOTP MFA)** | Human owner — **Stage A** | **1Password** (owner vault per `solar-pi` model) + HA `/var/lib/home-assistant/config/.storage/auth` | Human owner interactively (Phase 1 via SSH loopback tunnel `127.0.0.1:8123`; Phase 2 over LAN/Tailscale `:8123`) | `wyoming-whisper`, `wyoming-piper`, `services/control-plane`, `household-openfga`, `services/runner-control`, B4 agent sandboxes, Git, Stage B machine-secret stores, Gridwise |
| **Voice PE ESPHome Native API Noise encryption key** | Household LAN device — **Stage A** | **1Password** (owner vault) + HA `/var/lib/home-assistant/config/.storage/core.config_entries` | Home Assistant Container (outbound `6053/tcp` to Voice PE) & human owner recovery | `wyoming-whisper`, `wyoming-piper`, `services/control-plane`, `household-openfga`, B4 agent sandboxes, `/run/secure-home/secrets/`, Git |
| **Optional V1 Wyoming speech workers (`wyoming-whisper`, `wyoming-piper`)** | Local stateless audio/text workers — **Stage A** | **ZERO credentials / ZERO HA admin tokens** (model weights only in `/var/lib/home-assistant/wyoming/`) | Home Assistant Container over loopback (`127.0.0.1:10300`, `127.0.0.1:10200`) | Direct LAN/Tailscale clients (zero LAN port publish), `/var/lib/home-assistant/config`, `/run/secure-home/secrets/`, `/var/lib/secure-home/` |
| **Future Secure Home read-only HA user (`svc_platform_ha_read`, non-admin, `local_only: true`, bounded LLAT)** | Platform control plane — **Stage B ONLY** (gated on Proposed [ADR-0025](../decisions/ADR-0025-select-home-assistant-credential-strategy.md) acceptance) | Future Stage B operator vault option (e.g. Bitwarden Secrets Manager `bws` per Proposed ADR-0025; **NOT required for Stage A**) → atomically materialized `0400` file in `noswap` `tmpfs` `/run/secure-home/secrets/ha_read_token` | `services/control-plane/src/home-assistant/` (`HomeAssistantCredentialBox`) only | **Home Assistant container itself** (never mounts `/run/secure-home/secrets/`), `household-openfga`, `services/runner-control`, B4 agent sandboxes, `apps/web`, `services/workers/*`, Git |
| **Future OpenFGA keys (`openfga_client_key`, `openfga_authn_config.yaml`) & Agent Workload signing keys** | Platform control plane — **Stage B / Post-ADR-0026 & ADR-0027 ONLY** | `noswap` `tmpfs` `/run/secure-home/secrets/` (`0400`) | Dedicated Secure Home control-plane / OpenFGA containers only | **Home Assistant container** (zero filesystem or network reach), B4 agent sandboxes, Git |
| **Backup decryption key (`age` private key)** | Human owner — **Stage A+** | **1Password** + optional secondary digital custody (e.g., Bitwarden) + separate printed physical offline emergency recovery sheet (`age -e -R` public recipient file only on Pi) | Human owner on trusted workstation during verified restore | **`home-agent-pi` NVMe**, Home Assistant container, Secure Home containers, off-host backup server, Git |

**Key invariant:** Stage A requires **zero** Secure Home credentials, **zero**
Bitwarden Secrets Manager (`bws`) configuration, **zero** OpenFGA stores,
**zero** agent runners/workload identity, and **zero** Gridwise coupling.
Nothing in `/run/secure-home/secrets/` is created, populated, or mounted in
Stage A.

---

## 14. Path 1B operator execution plan, host recovery prerequisites, owner onboarding checklist, and rollback plan

> **STAGE A OPERATIONAL CLOSEOUT RECORDED (`2027-01-01`); `HA-O4` DEFERRED;
> CODING AGENTS NEVER EXECUTE LIVE COMMANDS:** Steps 0–6 below were completed
> on `home-agent-pi` (`2026-12-31` – `2027-01-01`) and retrospectively
> confirmed as owner-authorized by `@mikegtech` on `2027-01-01` **exclusively**
> for those completed Stage A operator activities (granting **zero** additional
> live infrastructure authority). Guaranteed WAN-outage availability and
> offline cold-start qualification remain **UNVERIFIED and owner-deferred**
> (no additional outage testing scheduled; local speech processing, existing
> offline capabilities, and fail-closed authorization/safety remain preserved
> unchanged). Step 7 (`HA-O4` restore drill) plus recurring NAS backup
> automation remain deferred until the UniFi NAS arrives. Coding agents may
> **never** execute live commands on `home-agent-pi`.

### 14.1 Host recovery prerequisites (verify BEFORE touching host config)

1. **Preserve existing operator access:** Confirm existing SSH access (`ssh home-pi`),
   `authorized_keys`, `sudo`, and `tmux` work cleanly. **Do NOT apply SSH
   hardening** during Stage A (explicitly optional and deferred).
2. **Confirm physical console recovery:** Ensure local HDMI/keyboard console
   login remains reachable if a firewall or boot-cmdline change needs
   out-of-band recovery. When disabling automatic login during future
   authorized host prep (transitioning to headless `multi-user.target`), verify
   standard password/console login still prompts cleanly on `tty1`.
3. **Confirm external UniFi controls:** Verify `home-agent-pi` has a static
   router DHCP reservation on wired `eth0`, sits on the intended household LAN
   VLAN with WAN port-forwards disabled (`8123/tcp`, `443/tcp`, `22/tcp`), and
   has zero Tailscale Funnel configuration.
4. **Confirm 1Password + `age` keypair readiness (off-Pi):** Generate the `age`
   keypair on the operator workstation, save the private key in **1Password**
   (plus secondary digital custody such as Bitwarden) and a separate printed
   physical offline recovery sheet, and stage **only** the public recipient key
   (`age1...`) into `/opt/secure-home/config/backup-age-recipients.txt` on the
   Pi.
5. **Confirm Tailscale key-expiration hygiene:** Tailscale key-expiration
   remediation on `home-agent-pi` was completed by the owner during Stage A
   closeout (`2027-01-01`); on future clean-media rebuilds, continue managing
   server key expiry explicitly (and keep Tailscale Funnel disabled).
6. **Confirm backups of host boot/firewall files:** Run
   `prepare-host.sh --apply --memory-cgroup-only` (which writes the FAT32-safe
   `/boot/firmware/cmdline.txt.bak` backup before editing `cmdline.txt`) and
   keep a working second SSH session while `prepare-host.sh --apply --stage stage-a`
   snapshots prior live `table inet secure_home_host` and arms the 120-second
   `secure-home-remote-rollback` timer before mutating `/etc/nftables.conf`.

### 14.2 Path 1B operator execution plan (ordered Stage A sequence)

| Step | Action | Verification gate |
|---|---|---|
| **0. Governance gate** | Confirm `ADR-0028` accepted via the live `ADR-0021`/`ADR-0023` governance registry, narrow `deploy/` amendment + `deploy/home-assistant/` merged (PR-2), and explicit operator execution authorization granted. | Reviewed `linux/arm64` `@sha256:` digests pinned in `deploy/home-assistant/` (`home-assistant` + optional `wyoming-whisper` & `wyoming-piper`). |
| **1. Standalone boot prep (memory cgroup)** | Install Stage A host prerequisites (`sudo apt-get install -y --no-install-recommends age zstd unattended-upgrades sqlite3 jq`) so `verify-host-readiness.sh` passes on the first run, run `sudo bash deploy/pi/prepare-host.sh --apply --memory-cgroup-only` (FAT32-safe, requires no `--lan-subnet`, touches zero users/firewall/Stage B files), and reboot cleanly. | `grep -qw memory /sys/fs/cgroup/cgroup.controllers`; `docker info --format '{{.MemoryLimit}}'` = `true`; `timedatectl` synced (`America/Chicago`). |
| **2. Stage A host prep & Phase 1 `nftables` lock-down** | Run `sudo bash deploy/pi/prepare-host.sh --apply --stage stage-a --lan-subnet "<LAN_SUBNET_CIDR>" --ha-firewall-phase phase1` (installs `10-secure-home-table-scoped.conf`, `/etc/docker/daemon.json`, `99-secure-home.conf`, `unattended-upgrades`, and Phase 1 non-loopback `8123/tcp` drop; snapshots prior live `table inet secure_home_host`; **retains** `bluez` & `avahi-daemon`; preserves existing SSH `authorized_keys`/`sshd`/`sudo`/`tmux`; skips all Stage B `secure-home` user / `openfga` / `/run/secure-home/secrets` provisioning; arms 120s table-scoped `secure-home-remote-rollback` timer); verify second SSH session, cancel rollback timer, and create `/var/lib/home-assistant/{config,backups,wyoming/whisper,wyoming/piper}` + `/opt/secure-home/home-assistant`. | `sudo bash deploy/pi/verify-host-readiness.sh --stage stage-a --expected-ha-firewall-phase phase1 --require-onboarding-ready` (live kernel Phase 1 isolation) and `sudo bash deploy/pi/check-drift.sh --stage stage-a` (on-disk drift only) both exit `0`; separate external workstation probe confirms `:8123` is unreachable over LAN/Tailscale; zero Stage B `secure-home` user or `/run/secure-home/secrets` mount exists. |
| **3. Stage & launch HA Container (+ optional `voice-local`)** | Stage reviewed `deploy/home-assistant/` into `/opt/secure-home/home-assistant/`, pull pinned `linux/arm64` digests, and run `docker compose -f /opt/secure-home/home-assistant/docker-compose.yml --profile voice-local up -d` (omit `--profile voice-local` if deploying core HA only). | `docker inspect` shows `Health=healthy`, `Restarts=0`, `Privileged=false`, `NetworkMode=host`, `Memory=2147483648` for HA; `wyoming-whisper` & `wyoming-piper` report `healthy` (empirically confirming pinned image entrypoint, container UID, and Python socket healthcheck compatibility against `0750` `/data` per PR-2 / `HA-O3`) with `sudo ss -tlpn` showing ONLY `127.0.0.1:10300` and `127.0.0.1:10200` (zero LAN ports); remote LAN/Tailscale probe to `:8123` is dropped. |
| **4. Phase 1 Owner Onboarding** | Execute the Owner Onboarding Checklist (§14.3) **exclusively** via `ssh -N -L 127.0.0.1:8123:127.0.0.1:8123 home-pi` → `http://127.0.0.1:8123`, storing credentials + TOTP secret (seed / OTP URI) in **1Password**. | Owner account + TOTP MFA active; UI-managed HTTP IP-ban threshold (`5`) confirmed in `.storage/http` (`pending: null`, zero `http:` YAML block); `recorder` purge & `logger: warning` set in `configuration.yaml`; SSH tunnel closed. |
| **5. Backup #1 (post-onboarding encrypted snapshot)** | Run Cold Method A (§10.2) as `root` with `age -e -R /opt/secure-home/config/backup-age-recipients.txt` (capturing `/var/lib/home-assistant/config` ONLY, excluding `/var/lib/home-assistant/wyoming/`, writing post-encryption manifest & optional `ssh-keygen -Y sign`), copy off-host, record the trusted 5-tuple (`timestamp_utc`, `archive_filename`, `archive_sha256`, `manifest_sha256`, `repo_digest`) off-storage in **1Password**, and freeze-and-verify + test decrypt on workstation (§11 Step 3). | `PRAGMA integrity_check;` = `ok`; workstation freeze-and-verify against **1Password** digests (+ optional `ssh-keygen -Y verify`) passes; test decrypt succeeds; zero plaintext archive left on Pi; archive excludes Wyoming model weights. |
| **6. Phase 2 steady-state `nftables`, Voice PE validation, & mandatory Backup #2** | Transition host firewall cleanly via `sudo bash deploy/pi/prepare-host.sh --apply --stage stage-a --lan-subnet "<LAN_SUBNET_CIDR>" --ha-firewall-phase phase2`, confirm second SSH session, cancel rollback timer, and verify `sudo bash deploy/pi/verify-host-readiness.sh --stage stage-a --expected-ha-firewall-phase phase2` + `sudo bash deploy/pi/check-drift.sh --stage stage-a` (if Voice PE sits on a separate UDM Pro Max IoT VLAN, apply minimum UDM Pro Max rules + narrow Phase-2-only static-IP `8123/tcp` exception per §7.2/§9.3). Pin **Settings → System → Network → Local network URL** to `http://<PI_STATIC_LAN_IP>:8123` (preferring `eth0`), adopt Voice PE via ESPHome (store Noise encryption key in **1Password**), configure Wyoming Whisper (`127.0.0.1:10300`), built-in Conversation, and Wyoming Piper (`127.0.0.1:10200`) on the local Assist pipeline, execute the physical Stage A demonstration **`"Okay Nabu, what time is it?"`** (§9.3), and immediately capture **Backup #2** (§10.2) preserving the configured Voice PE & Assist pipeline with its trusted 5-tuple recorded off-storage in **1Password**. | `verify-host-readiness.sh --stage stage-a --expected-ha-firewall-phase phase2` and `check-drift.sh --stage stage-a` exit `0`; separate operator workstation check confirms `:8123` reaches HA over LAN/Tailscale with MFA while WAN and Tailscale Funnel remain blocked; Voice PE answers **`"Okay Nabu, what time is it?"`** 100% locally with zero cloud speech; Backup #2 verified off-host against **1Password**; zero Stage B services/secrets touched. |
| **7. Recovery drill (`HA-O4`)** | Schedule and record an authorized backup freeze-and-verify + decryption + clean-directory/replacement-media restore drill (proving dual-replacement forgery and rollback/swap are refused and verifying `/var/lib/home-assistant/wyoming/` rebuilds cleanly) to retire the `UNVERIFIED` restore caveat (§11). | Drill evidence recorded; restored SQLite `PRAGMA integrity_check;` = `ok`. |

### 14.3 Owner onboarding checklist (Phase 1 → Phase 2 handoff & Voice PE acceptance)

*(Reusable operator checklist template for clean-media rebuilds and audits.
Completion of initial Stage A execution on `home-agent-pi` — retrospectively
confirmed by owner `@mikegtech` on `2027-01-01` strictly for those completed
Stage A activities — is recorded in
[`openspec/changes/home-assistant-container-lifecycle/tasks.md`](../../openspec/changes/home-assistant-container-lifecycle/tasks.md)
Task `3.1`.)*

- [ ] UDM Pro Max WAN port-forwards (`8123`, `443`, `22`) confirmed absent; `tailscale funnel status` confirmed off.
- [ ] Standalone boot prep (`prepare-host.sh --apply --memory-cgroup-only` + reboot) and Stage A Phase 1 (`prepare-host.sh --apply --stage stage-a --ha-firewall-phase phase1`) verified via `verify-host-readiness.sh --stage stage-a --expected-ha-firewall-phase phase1 --require-onboarding-ready` (live kernel Phase 1 isolation) and `check-drift.sh --stage stage-a` (on-disk drift only), plus separate external workstation probe confirming `:8123` is unreachable over LAN/Tailscale (zero Stage B provisioning; `10-secure-home-table-scoped.conf` loaded).
- [ ] Authorized operator tunnel opened: `ssh -N -L 127.0.0.1:8123:127.0.0.1:8123 home-pi`.
- [ ] Navigated to `http://127.0.0.1:8123` on operator workstation and created unique non-default owner account (high-entropy password saved in **1Password**).
- [ ] TOTP MFA enabled immediately under **Profile → Security** (TOTP secret / OTP URI saved in **1Password** + optional secondary authenticator; HA `auth_module.totp` does not issue recovery codes).
- [ ] Timezone `America/Chicago` verified; UI-managed HTTP server IP banning configured under **Settings → System → Network → HTTP server** (**Enable IP banning** enabled, **Login attempts before ban** = `5`, confirmed within the 5-minute restart trial, verified in `/var/lib/home-assistant/config/.storage/http` with `data.stable.ip_ban_enabled == true`, `data.stable.login_attempts_threshold == 5`, `data.pending == null`, `data.yaml_migration_done == true`, zero `http:` YAML block, and zero HTTP repair issues); `recorder` (`purge_keep_days: 14`, `auto_purge: true`) and `logger: warning` configured in `/var/lib/home-assistant/config/configuration.yaml`; zero `shell_command`/`command_line` integrations enabled.
- [ ] Zero Secure Home service accounts, LLATs, Bitwarden tokens, OpenFGA stores, or Gridwise couplings created; zero HA tokens provided to Wyoming speech containers.
- [ ] Temporary SSH tunnel closed (`Ctrl+C`).
- [ ] **Backup #1** (`age -e -R` of `/var/lib/home-assistant/config` excluding `/var/lib/home-assistant/wyoming/`, post-encryption manifest + optional `ssh-keygen -Y sign`) captured as `root`, transferred off-host, trusted 5-tuple recorded off-storage in **1Password**, and freeze-and-verified + spot-decrypted on workstation (private key never on Pi).
- [ ] Only after all items above pass: Phase 2 transition applied via `prepare-host.sh --apply --stage stage-a --ha-firewall-phase phase2` and verified via `verify-host-readiness.sh --stage stage-a --expected-ha-firewall-phase phase2`, `check-drift.sh --stage stage-a`, and a separate external workstation reachability check.
- [ ] *(When `--profile voice-local` enabled for Voice PE):* `sudo ss -tlpn` confirms `127.0.0.1:10300` and `127.0.0.1:10200` loopback-only; **Local network URL** pinned to `http://<PI_STATIC_LAN_IP>:8123` (wired `eth0`); UDM Pro Max same-VLAN (or explicit IoT-VLAN `6053/tcp` + `8123/tcp` + narrow Phase-2 host exception) verified; Voice PE adopted with ESPHome Noise encryption key saved in **1Password**; physical Stage A voice test **`"Okay Nabu, what time is it?"`** passes 100% locally with zero cloud speech.
- [ ] **Backup #2** captured immediately after Voice PE validation passes, preserving the live Voice PE ESPHome integration and local Whisper/Piper Assist pipeline, with its trusted 5-tuple (`timestamp_utc`, `archive_filename`, `archive_sha256`, `manifest_sha256`, `repo_digest`) recorded off-storage in **1Password**.

### 14.4 Path 1B rollback plan (by failure domain)

| Failure point | Immediate rollback procedure | Recovery verification |
|---|---|---|
| **Phase 1 or Phase 2 `nftables` lockout / rule regression** | Wait 120s for `secure-home-remote-rollback` timer (or run `"$(cat /var/lib/secure-home/rollback/LATEST)/restore-remote-access.sh"` at local console) to perform a validated, atomic **table-scoped** rollback of `inet secure_home_host` (leaving Docker/Tailscale tables and `10-secure-home-table-scoped.conf` intact; **never** run `systemctl stop nftables.service` without verified table-scoped `ExecStop` via `systemctl show -p ExecStop nftables.service`). Inspect `"$(cat /var/lib/secure-home/rollback/LATEST)/rollback-status.json"` (`restored`, `outcome`: `"restored"`\|`"partial"`\|`"failed"`, `nftables_verified`, `errors`, `exit_code`). If `outcome` is `"partial"` or `"failed"`, resolve `errors` and verify `sudo nft list tables` before reloading. If `provenance.incomplete.json` remains or `provenance.json` is damaged, re-establish intent explicitly with `prepare-host.sh --apply --stage stage-a --lan-subnet "<LAN_SUBNET_CIDR>" --ha-firewall-phase <none\|phase1\|phase2> --confirm-provenance-recovery`. | `rollback-status.json` confirms `restored: true`, `outcome: "restored"`, `nftables_verified: true` (or manual remediation verified); operator SSH and intended Phase 1/Phase 2 kernel policy verified via `verify-host-readiness.sh --stage stage-a --expected-ha-firewall-phase <phase1\|phase2>` (plus `--require-onboarding-ready` for Phase 1) and `check-drift.sh --stage stage-a`. |
| **Boot regression after `/boot/firmware/cmdline.txt` edit** | Mount NVMe boot partition via local recovery media or restore `sudo cp /boot/firmware/cmdline.txt.bak /boot/firmware/cmdline.txt` and reboot. | Host boots cleanly to Debian 13; re-verify single-line `cmdline.txt` syntax before retrying. |
| **Failed Home Assistant digest upgrade / schema migration** | Execute §12.3 safe rollback: graceful `docker compose stop` (`60s` grace) → move failed `/var/lib/home-assistant/config` aside → freeze-and-verify pre-upgrade `age` snapshot against **1Password** digests + fail-closed `PRAGMA integrity_check;` = `ok` → revert `HA_IMAGE_DIGEST` to exact pre-upgrade `repo_digest` → `docker compose up -d`. | Container `healthy`, owner login + MFA succeed, entities & recorder intact. |
| **Full Stage A rollback / decommission** | Run §16 Undo: `docker compose -f /opt/secure-home/home-assistant/docker-compose.yml --profile '*' down` → capture final `age -e -R` backup → revert firewall to baseline via `prepare-host.sh --apply --stage stage-a --lan-subnet "<LAN_SUBNET_CIDR>" --ha-firewall-phase none` (retaining `10-secure-home-table-scoped.conf` while `nftables.service` stays active) → optionally remove `/var/lib/home-assistant` only after off-host backup verification. | Zero HA or `voice-local` Wyoming containers running; host returns cleanly to pre-Stage-A Debian 13 baseline without touching Docker/Tailscale nftables rules. |

---

## 15. Authorization matrix (Stage A vs. Stage B)

| Tier | Activities covered | Prerequisites | Current status |
|---|---|---|---|
| **(a) Planning & V1 voice revision** | Authoring/revising [ADR-0028](../decisions/ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md) (including V1 local-first voice processing and Speech-to-Phrase evaluation), this lifecycle strategy & runbook, and OpenSpec package [`openspec/changes/home-assistant-container-lifecycle/`](../../openspec/changes/home-assistant-container-lifecycle/proposal.md) | Scoped planning task contract; consult [`governance/STATE.md`](../../governance/STATE.md) for current decision lifecycle | **COMPLETED** |
| **(b) Stage A Repo Authoring — Path 1B** | Narrow amendment to [`deploy/AGENTS.md`](../../deploy/AGENTS.md), [`deploy/README.md`](../../deploy/README.md), and [`deploy/compose/README.md`](../../deploy/compose/README.md); authoring inert `deploy/home-assistant/` (`docker-compose.yml` with core HA + optional loopback-only `profiles: [voice-local]` Wyoming Whisper/Piper companions, pinned `linux/arm64` SHA-256 digests, non-secret `.env.example`, `README.md`) + static `HA-O2` verification guard | Formal owner acceptance of `ADR-0028` via live `ADR-0021`/`ADR-0023` governance registry + explicit Stage A authoring task contract | **COMPLETED (INERT IN GIT)** |
| **(c) Human Operator Stage A Execution (Live Launch, Two-Phase Onboarding, Voice PE Validation, & Post-Launch Drill `HA-O4`)** | Executing §14.2 Path 1B plan (`deploy/pi/` readiness/drift checks, `cgroup_enable=memory cgroup_memory=1` + reboot, `daemon.json`, persistent `journald`, retaining `bluez`/`avahi`, optional deferred SSH hardening, Phase 1 non-loopback `8123` drop, `docker compose --profile voice-local up -d`, SSH local-forward owner onboarding + **1Password** MFA, Backup #1, Phase 2 LAN/Tailscale `nftables`, pinned `eth0` Local network URL, Voice PE adoption + local speech demonstration, Backup #2, printed offline recovery sheet, secondary digital key custody, Tailscale key-expiry remediation, Pi `gh` logout, Bluetooth housekeeping; plus deferred `HA-O4` restore drill & NAS backup automation) | **Human operator authority** (human owner via local console or existing SSH + `tmux`); coding agents remain permanently prohibited from live execution. **Explicitly independent of Proposed ADR-0025 (`U10` / Bitwarden), Proposed ADR-0026 (`U8` / OpenFGA), Proposed ADR-0027 (`U2`), agent runners / workload identity, cloud speech, and Gridwise.** | **TASK `3.1` / `HA-O3` COMPLETE (owner-confirmed `2027-01-01` strictly for completed Stage A activities — grants zero additional live authority); WAN-OUTAGE & OFFLINE COLD-START UNVERIFIED & OWNER-DEFERRED; TASK `3.2` / `HA-O4` & NAS AUTOMATION DEFERRED UNTIL UNIFI NAS ARRIVAL** |
| **(d) Requires Stage B Governance Gates (Secure Home Read-Only Integration & Governed Voice Requests)** | Creating `svc_platform_ha_read` in HA, materializing `/run/secure-home/secrets/ha_read_token`, enabling narrow `br-*` → `8123/tcp` `nftables` rule, starting `household-openfga` and `control-plane`, wiring `ReadOnlyHomeAssistantClient`, and enabling governed read-only household voice requests such as **`"Okay Nabu, is my garage closed?"`** | Formal acceptance of Proposed [ADR-0025](../decisions/ADR-0025-select-home-assistant-credential-strategy.md) (`U10` / `#15`), Proposed [ADR-0026](../decisions/ADR-0026-choose-household-openfga-topology.md) (`U8` / `#13`) + Pi SQLite benchmarks, Proposed [ADR-0027](../decisions/ADR-0027-select-agent-run-workload-identity.md) (`U2` / `#7`) for governed agent runs, recorded in live `ADR-0021`/`ADR-0023` governance state, plus explicit Stage B live deployment authorization | **NOT AUTHORIZED YET** |

---

## 16. Verification, undo, and troubleshooting

### Read-only pre-flight checks (safe to run before Stage A launch)

```sh
# 1. Confirm ARM64 hardware, Debian 13, NVMe free space (>= 20% free), and clock sync:
cat /etc/os-release && uname -m && dpkg --print-architecture
df -h / && timedatectl status

# 2. Confirm kernel memory cgroup controller is enabled (MUST be true before HA launch):
awk '$1=="memory" {print}' /proc/cgroups
docker info --format 'MemoryLimit={{.MemoryLimit}} PidsLimit={{.PidsLimit}} Logging={{.LoggingDriver}}'

# 3. Confirm journald is persistent + capped, Phase 1 nftables is active, Funnel is off,
#    and inspect optional ModemManager / retained bluez & avahi status:
systemd-analyze cat-config systemd/journald.conf | grep -E '^(Storage|SystemMaxUse|SystemKeepFree)='
sudo nft list table inet secure_home_host
tailscale funnel status 2>/dev/null || true
systemctl is-enabled ModemManager.service bluetooth.service avahi-daemon.service 2>/dev/null || true
```

### Undo (cleanly decommissioning Stage A on `home-agent-pi`)

```sh
# 1. Stop and remove Home Assistant and any active profile containers (including
#    wyoming-whisper and wyoming-piper under `voice-local`) gracefully (honors 60s HA grace):
docker compose -f /opt/secure-home/home-assistant/docker-compose.yml --profile '*' down

# 2. Take a final public-key-only `age -e -R` backup (with off-storage 1Password digest)
#    before removing local state (recommended — see §10.2).

# 3. Revert Stage A HA firewall rules cleanly via prepare-host.sh (retains
#    10-secure-home-table-scoped.conf while nftables.service stays active; NEVER run
#    `systemctl stop` or `systemctl disable --now` without verified table-scoped ExecStop):
sudo bash deploy/pi/prepare-host.sh --apply \
  --stage stage-a \
  --lan-subnet "<LAN_SUBNET_CIDR>" \
  --ha-firewall-phase none
sudo systemctl stop secure-home-remote-rollback.timer 2>/dev/null || true
sudo bash deploy/pi/check-drift.sh --stage stage-a

# 4. Optionally remove local HA directories ONLY after confirming off-host encrypted backup:
# sudo rm -rf /var/lib/home-assistant
```

### Troubleshooting

| Symptom | Likely cause | Remediation |
|---|---|---|
| `docker info` shows `MemoryLimit=false` or Compose warns about memory limits | `/boot/firmware/cmdline.txt` lacks `cgroup_enable=memory cgroup_memory=1` or host has not rebooted | Follow §4.1, ensure `/boot/firmware/cmdline.txt` stays a single line, reboot, and re-verify before launching HA. |
| Cannot reach `http://127.0.0.1:8123` during Phase 1 onboarding | SSH tunnel (`ssh -N -L 127.0.0.1:8123:127.0.0.1:8123 home-pi`) not active, or container not yet `healthy` | Confirm `docker inspect` health is `healthy`, test `curl -fsS http://127.0.0.1:8123/manifest.json` on the Pi, and re-open the SSH local forward. |
| Container fails to start after `cap_drop: [ALL]` | Pinned `s6-overlay` image version needs an additional non-privileged init capability | Inspect `docker logs home-assistant` for exact `EPERM` syscall, verify against §8 forbidden capability list (never add `SYS_ADMIN`/`privileged: true`), and record the verified minimal `cap_add` set in `deploy/home-assistant/README.md`. |
| LAN devices (HomeKit/Matter/Kasa/mDNS/SSDP) are not discovered in Phase 2 | Phase 1 lock-down still active, `nftables` dropped `5353/udp` / `1900/udp` / unicast SSDP `M-SEARCH` replies (`sport 1900`), wrong `$LAN_SUBNET`, or UniFi VLAN firewall isolation | Confirm Phase 2 `nftables` rules replaced Phase 1 (`verify-host-readiness.sh --stage stage-a --expected-ha-firewall-phase phase2`), inspect `journalctl -k \| grep nft-input-drop`, verify `$LAN_SUBNET` and UniFi inter-VLAN mDNS/SSDP rules, check `ss -ulnp \| grep 5353`, and if unicast SSDP `M-SEARCH` replies are dropped, add an optional LAN-only `iifname $LAN_IFACE ip saddr $LAN_SUBNET udp sport 1900 counter accept` rule via a managed `deploy/pi/` template update. |
| `verify-host-readiness.sh` fails with `MISSING_LIVE_TABLE`, `LIVE_INSPECTION_UNAVAILABLE`, `LIVE_FIREWALL_PHASE_MISMATCH`, or `ONBOARDING_NOT_READY` | Script ran without `sudo`, live kernel `table inet secure_home_host` is missing or drifted from `/etc/nftables.conf`, or Phase 2 / broad accept / `jump`/`goto`/`vmap` rules exist during Phase 1 onboarding | Re-run with `sudo`, inspect `sudo nft list table inet secure_home_host`, re-apply managed phase via `sudo bash deploy/pi/prepare-host.sh --apply --stage stage-a --lan-subnet "<LAN_SUBNET_CIDR>" --ha-firewall-phase <phase1\|phase2>`, and re-verify before onboarding (plus separate external workstation reachability check). |
| `prepare-host.sh` exits `2` (`DAMAGED_PROVENANCE`, `INCOMPLETE_PROVENANCE`, `INVALID_STAGE`, `INVALID_HA_FIREWALL_PHASE`, or `INVALID_PROVENANCE_INTERFACE`) | `/opt/secure-home/provenance.json` is damaged/corrupt/invalid, `provenance.incomplete.json` remains from an interrupted or rolled-back run, or `lan_iface == tailscale_iface`; script failed closed with zero host mutation to prevent Stage B leakage | Inspect `"$(cat /var/lib/secure-home/rollback/LATEST)/rollback-status.json"` and host state, then either restore from rollback or recover explicitly with `sudo bash deploy/pi/prepare-host.sh --apply --stage stage-a --lan-subnet "<LAN_SUBNET_CIDR>" --ha-firewall-phase <none\|phase1\|phase2> --confirm-provenance-recovery` (requires BOTH explicit `--stage` and `--ha-firewall-phase`; incompatible with `--memory-cgroup-only`). |
| `restore-remote-access.sh` exits `1` with `restored: false` (`outcome: "partial"` or `"failed"`) | Live `table inet secure_home_host` validation/reload, post-restore kernel verification, or `sshd` reload failed; truthful errors recorded in `<rollback-dir>/rollback-status.json` | Inspect `<rollback-dir>/rollback-status.json` (`errors`, `nftables_verified`), verify `sudo nft list tables` confirms Docker/Tailscale tables remain intact (never run `nft flush ruleset` or `systemctl stop nftables.service` without verified table-scoped `ExecStop`), fix `/etc/nftables.conf`, and reload cleanly. |
| USB Zigbee/Z-Wave stick disconnects or fails to open | `ModemManager.service` is active or device mapped via volatile `/dev/ttyUSB0` | Confirm no cellular modem dependency, mask `ModemManager.service` (§9.2 / PR #181 `--disable-modem-manager`), switch to `/dev/serial/by-id/...`, and use a short shielded USB 2.0 extension cable. |
| `home-assistant_v2.db` reports corruption after upgrade/rollback or crash | `SIGKILL` occurred mid-WAL-flush or image digest was downgraded without snapshot restore | Never downgrade without snapshot restore (§12.2–§12.3); confirm `stop_grace_period: 60s`, restore the verified pre-upgrade backup, and enforce `[ "$INTEGRITY" = "ok" ]`. |
| Voice PE triggers wake word and transcribes, but speaks no audio reply | Home Assistant advertised an unreachable `100.64.x.y` Tailscale TTS URL, or Voice PE on a separate UniFi IoT VLAN cannot reach `8123/tcp` | Pin **Settings → System → Network → Local network URL** explicitly to `http://<PI_STATIC_LAN_IP>:8123` (preferring `eth0`, §9.3); if on a separate UniFi IoT VLAN, allow Voice PE → Pi `8123/tcp` in both UniFi and host `nftables` (§7.2). |
| `sudo ss -tlpn` shows port `10300` or `10200` bound to `0.0.0.0` or `[::]` | Compose `ports:` omitted `127.0.0.1:` loopback prefix | Stop `--profile voice-local` immediately; enforce `'127.0.0.1:10300:10300'` and `'127.0.0.1:10200:10200'` and re-verify `sudo ss -tlpn`. |
| First `--profile voice-local` startup times out or Whisper latency feels slow on Pi 5 | One-time model weight download still in progress, or `base-int8` exceeds preferred latency | Check `docker logs wyoming-whisper wyoming-piper` and `/var/lib/home-assistant/wyoming/`; switch `WYOMING_WHISPER_MODEL=tiny-int8` (or evaluate optional future loopback swap to `rhasspy/wyoming-speech-to-phrase` per ADR-0028 §4.10). |
| `wyoming-whisper` fails startup after setting `WYOMING_WHISPER_OFFLINE=1` | Incomplete/dangling/missing cache under `/var/lib/home-assistant/wyoming/whisper` (`LocalEntryNotFoundError` / `OfflineModeIsEnabled`) | Run the §9.3 fail-closed Whisper cache check (`refs/main`, resolved `snapshots/<rev>/`, non-empty `config.json`/`model.bin`/`vocabulary.{txt,json}`/`tokenizer.json`, zero `.incomplete` blobs); temporarily set `WYOMING_WHISPER_OFFLINE=0`, recreate `wyoming-whisper` (`up -d --no-deps wyoming-whisper`), re-verify cache + health, then restore `WYOMING_WHISPER_OFFLINE=1`. |
| UI shows HTTP repair issue `yaml_still_present_after_migration`, IP banning reverted after 5 minutes, or `127.0.0.1` is banned (`403`) | Stale `http:` block left in `configuration.yaml`, UI confirmation trial was not confirmed within 5 minutes, or failed logins over SSH tunnel triggered loopback ban | Remove any `http:` block from `configuration.yaml` and configure under **Settings → System → Network → HTTP server** (confirming within 5 minutes and verifying `.storage/http` per §6 Step 5); if `127.0.0.1` is banned, remove it from `/var/lib/home-assistant/config/ip_bans.yaml` as `root` and restart `home-assistant`. |
| Owner TOTP authenticator lost or owner password forgotten | HA's built-in `auth_module.totp` does not issue recovery codes | Re-import the TOTP secret (seed / OTP URI) from **1Password**; if unavailable, execute **Account lockout recovery** below (prompt interactively inside the container via `homeassistant.scripts.auth.run` — never pass plaintext passwords in `sudo docker exec` argv or `--script auth ... --` — and never discard `.storage/auth_module.totp` into `/tmp`). |

### Account lockout recovery (password reset & shared `.storage/auth_module.totp`)

Home Assistant's built-in `auth_module.totp` does **not** issue TOTP recovery
codes. When recovering access as `root` on `home-agent-pi`:

1. **Password reset (interactive in-container `homeassistant.scripts.auth.run` — `2026.12.4`):**
   Do **not** pass plaintext passwords in host `sudo docker exec` CLI arguments
   (which exposes credentials in `sudo` audit logs and Docker CLI argv), and do
   **not** pass `--` to `python3 -m homeassistant --script auth` (HA
   `2026.12.4`'s outer `nargs=argparse.REMAINDER` parser rejects `--` with exit
   `2` and prints the password to stderr, while `auth.py` prints `"User not
   found"` / `"Auth invalid"` while exiting `0`). Prompt interactively inside
   the container with fixed non-secret inline code, invoke
   `homeassistant.scripts.auth.run(...)` directly with `--`, confirm both
   `"Password changed"` and `"Auth valid"` fail-closed, then restart
   `home-assistant`:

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

2. **TOTP lockout recovery (shared `.storage/auth_module.totp` consequences, `0700`/`0600` retention, & mandatory re-enrollment):**
   - **Shared multi-user store warning:**
     `/var/lib/home-assistant/config/.storage/auth_module.totp` stores TOTP
     secrets for **ALL Home Assistant users**. Moving or removing the entire
     file disables TOTP MFA for **every user** on the instance. If multiple
     users exist, keep the file in place (while `home-assistant` is stopped)
     and remove **only** the locked-out user's entry with `jq` rather than
     disabling MFA for all accounts.
   - **Stop first & retain securely (`0700` dir, `0600` `root:root` — NEVER `/tmp`):**
     Because `.storage/auth_module.totp` contains plaintext TOTP secrets,
     always stop `home-assistant` first and move the original file into
     root-only `0700` `/var/lib/home-assistant/backups/` with strict `0600`
     (`root:root`) permissions:

     ```bash
     set -euo pipefail
     umask 077
     TS="$(date -u +%Y%m%dT%H%M%SZ)"
     sudo docker compose -f /opt/secure-home/home-assistant/docker-compose.yml stop home-assistant
     # Single-owner instance ONLY (for multi-user instances, edit in place with jq after backing up
     # so other users' TOTP MFA remains active):
     sudo install -o root -g root -m 0600 \
       /var/lib/home-assistant/config/.storage/auth_module.totp \
       "/var/lib/home-assistant/backups/auth_module.totp.${TS}.bak"
     sudo rm -f /var/lib/home-assistant/config/.storage/auth_module.totp
     sudo docker compose -f /opt/secure-home/home-assistant/docker-compose.yml start home-assistant
     ```

   - **Mandatory MFA re-enrollment & cleanup:** Immediately after regaining
     access, re-enroll TOTP MFA under **Profile → Security** for the owner (and
     every other affected user if the shared store was removed), save the new
     TOTP secret in **1Password**, confirm interactive login requires TOTP,
     shred/remove `/var/lib/home-assistant/backups/auth_module.totp.<TS>.bak`
     (`sudo shred -u ...` or `sudo rm -f ...`), and capture a fresh verified
     encrypted backup (§10.2).

---

## 17. Related documents

- **Governing decision:**
  [ADR-0028](../decisions/ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md)
  (consult [`governance/STATE.md`](../../governance/STATE.md) for current
  lifecycle)
- **Governing accepted ADRs:**
  [ADR-0002](../decisions/ADR-0002-adopt-hybrid-home-deployment-profile.md),
  [ADR-0004](../decisions/ADR-0004-treat-agents-as-clients.md),
  [ADR-0009](../decisions/ADR-0009-define-degraded-mode-and-offline-authorization.md),
  [ADR-0011](../decisions/ADR-0011-keep-coding-agent-images-provider-specific.md),
  [ADR-0014](../decisions/ADR-0014-promote-durable-lessons-into-canonical-architecture-and-portable-knowledge.md)
- **Coordinating Stage B proposals (not required for Stage A):**
  Proposed [ADR-0025](../decisions/ADR-0025-select-home-assistant-credential-strategy.md) (`U10`),
  Proposed [ADR-0026](../decisions/ADR-0026-choose-household-openfga-topology.md) (`U8`),
  Proposed [ADR-0027](../decisions/ADR-0027-select-agent-run-workload-identity.md) (`U2`)
- **Operations & governance:**
  [`INDEX.md`](INDEX.md) ·
  [`pi-bootstrap.md`](pi-bootstrap.md) ·
  [`pi-deployment-baseline.md`](pi-deployment-baseline.md) ·
  [`pi-recovery-and-reproducibility.md`](pi-recovery-and-reproducibility.md) ·
  [`deploy/pi/README.md`](../../deploy/pi/README.md) ·
  [`deploy/AGENTS.md`](../../deploy/AGENTS.md) ·
  [`deploy/README.md`](../../deploy/README.md) ·
  [`deploy/compose/README.md`](../../deploy/compose/README.md) ·
  [`docs/architecture/trust-boundaries.md`](../architecture/trust-boundaries.md) ·
  [`docs/architecture/unresolved-decisions.md`](../architecture/unresolved-decisions.md)
- **OpenSpec planning package:**
  [`openspec/changes/home-assistant-container-lifecycle/proposal.md`](../../openspec/changes/home-assistant-container-lifecycle/proposal.md)
