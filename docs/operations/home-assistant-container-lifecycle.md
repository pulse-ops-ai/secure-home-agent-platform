# Runbook: Home Assistant Container installation, hardening, and lifecycle on `home-agent-pi`

Defines the end-to-end operational strategy, host prerequisites, container
runtime specification, LAN discovery and `nftables` boundary, privilege and
radio isolation, encrypted off-host backup, schema-safe upgrade rollback,
bare-metal hardware restore, and Stage A / Stage B authorization matrix for
running **Home Assistant Container** on Debian 13 ARM64 (`home-agent-pi`).

> **Status: lifecycle design and reviewable operational procedure ONLY — NOT
> YET AUTHORIZED FOR LIVE EXECUTION.**
>
> This runbook is the operational companion to Proposed
> [ADR-0028](../decisions/ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md).
> No Home Assistant Compose file or configuration file exists under
> [`deploy/`](../../deploy/README.md), neither
> [`deploy/AGENTS.md`](../../deploy/AGENTS.md) nor
> [`deploy/README.md`](../../deploy/README.md) has been amended, and no command
> below has been applied to `home-agent-pi`.
>
> - **Coding agents may NEVER run deployment commands or touch a live host**
>   ([`deploy/AGENTS.md`](../../deploy/AGENTS.md)).
> - **Stage A (Path 1B standalone private Home Assistant Container)** requires
>   owner acceptance of Proposed ADR-0028 + narrow `deploy/` governance
>   amendment + explicit operator execution authorization — and is **proven
>   independent** of Proposed ADR-0025 (`U10` / Bitwarden), Proposed ADR-0026
>   (`U8` / OpenFGA), `#131` governance activation, agent runners / workload
>   identity (`ADR-0020`/`ADR-0027`), and Gridwise (§14, §15).
> - **Stage B** (Secure Home control-plane read-only integration) remains
>   strictly gated on Proposed
>   [ADR-0025](../decisions/ADR-0025-select-home-assistant-credential-strategy.md),
>   Proposed
>   [ADR-0026](../decisions/ADR-0026-choose-household-openfga-topology.md),
>   `#131` governance readiness, and explicit Stage B authorization.

## Audience, external infrastructure, and prerequisites

- **Audience:** The household owner or an explicitly authorized human operator
  with local console or SSH access to the Raspberry Pi 5 (`home-agent-pi`).
- **Owner-selected Track 4 Path 1B operating choices:**
  - **Path 1B deployment model:** Version-controlled, inert, digest-pinned
    descriptor under `deploy/home-assistant/` (authored only after ADR-0028
    acceptance and Stage A authoring authorization); household config, UI
    state, `.storage/`, and recorder DB remain exclusively on Pi NVMe +
    encrypted off-host backups.
  - **Operator credential vault (`solar-pi` operating model):** **1Password**
    is the preferred operator credential vault for Stage A owner credentials,
    TOTP MFA seeds/recovery codes, and the off-Pi `age` private decryption key.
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
  - **External UniFi network controls:** Rely on existing household **UniFi**
    VLAN/firewall isolation and static router DHCP reservation for wired `eth0`
    as complementary network-layer dependencies alongside host `nftables`
    (reachability only, never platform identity or authorization per ADR-0002).
  - **Tailscale server identity & ACL roadmap:** Keep Tailscale strictly as
    private connectivity (zero Tailscale Funnel) and complete planned migration
    to a dedicated Tailscale server identity + restricted ACL policy **before
    the January 30, 2027 key expiry**.
  - **Zero coupling to Secure Home control-plane services:** Standalone Stage A
    Home Assistant has **zero** dependency on or coupling to OpenFGA, agent
    runners, workload identity, Bitwarden `bws`, or Gridwise.
- **Prerequisite baselines:**
  1. [`pi-bootstrap.md`](pi-bootstrap.md) — initial Debian 13 ARM64 checkout
     and repository verification.
  2. Track 3 Pi host-hardening baseline ([`pi-deployment-baseline.md`](pi-deployment-baseline.md)
     and [`deploy/pi/`](../../deploy/pi/README.md), merged in PR #172;
     opt-in automation in PR #181) — `nftables` (`inet secure_home_host`),
     `/etc/docker/daemon.json`, persistent capped `systemd-journald`
     (`99-secure-home.conf`), `unattended-upgrades`, and static wired `eth0`
     DHCP reservation (with SSH hardening optional & deferred, `bluez`/`avahi`
     retained, and `ModemManager`/`cups*` opt-in for Stage A).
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

### 2.1 Immutable `linux/arm64` SHA-256 manifest digest pin

Home Assistant Container MUST run exclusively from the official upstream OCI
repository:

- **Repository:** `ghcr.io/home-assistant/home-assistant`
- **Platform:** `linux/arm64`
- **Pinning rule ([`deploy/AGENTS.md`](../../deploy/AGENTS.md)):** Reference
  ONLY an immutable SHA-256 digest (`ghcr.io/home-assistant/home-assistant@sha256:<PINNED_LINUX_ARM64_DIGEST>`).
  Never reference floating tags (`:stable`, `:latest`, `:beta`, or `:2026.12`)
  in any deployment descriptor.

Resolve and verify the exact `linux/arm64` digest for a chosen Home Assistant
release on an online operator workstation (or read-only on the Pi) before
updating any descriptor:

```sh
# Replace <HA_RELEASE_TAG> with the exact reviewed release (e.g. 2026.12.3).
# Inspect the multi-arch manifest index and extract the linux/arm64 digest:
docker buildx imagetools inspect "ghcr.io/home-assistant/home-assistant:<HA_RELEASE_TAG>"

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

1. Home Assistant release version tag (e.g. `2026.12.3`);
2. Exact immutable `linux/arm64` manifest digest (`sha256:...`);
3. Upgrade date and link to reviewed release notes.

### 2.2 Reference container specification (non-authorized preview — NOT in `deploy/` yet)

Until ADR-0028 is accepted and Tier (b) authoring is authorized, no file is
created under `deploy/home-assistant/`. The target declarative posture for that
future descriptor combines every control defined in §§2–9:

```yaml
# REFERENCE SPECIFICATION ONLY — NOT INSTALLED UNDER deploy/ UNTIL ADR-0028
# ACCEPTANCE AND EXPLICIT STAGE A AUTHORIZATION.
name: home-assistant-pi

services:
  home-assistant:
    image: 'ghcr.io/home-assistant/home-assistant@sha256:${HA_IMAGE_DIGEST:?Set pinned linux/arm64 SHA-256 digest}'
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
      TZ: America/Chicago
    volumes:
      - type: bind
        source: /var/lib/home-assistant/config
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
        - curl
        - '-fsS'
        - '--max-time'
        - '4'
        - 'http://127.0.0.1:8123/manifest.json'
      interval: 30s
      timeout: 5s
      retries: 3
      start_period: 60s
    logging:
      driver: json-file
      options:
        max-size: 10m
        max-file: '5'
        compress: 'true'
```

---

## 3. Persistent NVMe directory layout and strict filesystem isolation

Home Assistant persistent state MUST live under its own dedicated NVMe root,
strictly disjoint from the Secure Home control-plane directories defined by the
Track 3 Pi baseline (`docs/operations/pi-deployment-baseline.md`).

| Path | Filesystem | Owner:Group | Mode | Contents | Mounted by Home Assistant? | Mounted by Secure Home (`control-plane`, `openfga`, runners)? |
|---|---|---|---|---|---|---|
| `/var/lib/home-assistant` | NVMe (`ext4`, `noatime`) | `root:root` | `0750` | Parent root for Home Assistant runtime state | No | **NEVER** |
| `/var/lib/home-assistant/config` | NVMe (`ext4`, `noatime`) | `root:root` | `0700` | Live household `configuration.yaml`, `automations.yaml`, `secrets.yaml`, `.storage/` (`auth`, config entries, registries), `home-assistant_v2.db` SQLite recorder | **Yes (`/config`, RW)** | **NEVER** |
| `/var/lib/home-assistant/backups` | NVMe (`ext4`, `noatime`) | `root:root` | `0700` | Short-lived root-only staging directory for SQLite snapshots and public-key-only `age -e -R` encryption before off-host transfer | **NEVER** | **NEVER** |
| `/opt/secure-home/home-assistant` | NVMe (`ext4`, `noatime`) | `root:root` | `0750` | Operator-staged copy of reviewed `deploy/home-assistant/` (`docker-compose.yml` and non-secret `.env` image digest pin) once Tier (b)/(c) authorized | **NEVER** | **NEVER** |
| `/var/lib/secure-home/*` | NVMe (`ext4`, `noatime`) | `secure-home:secure-home` | `0700` | Household OpenFGA SQLite DB, local audit buffer, Secure Home backup staging | **NEVER** | Stage B control plane / OpenFGA only (never B4 runners) |
| `/opt/secure-home/config` | NVMe (`ext4`, `noatime`) | `root:secure-home` | `0750` | Reviewed Secure Home configs, `.fga` model pins, public backup recipient key (and `/opt/secure-home/provenance.json`) | **NEVER** | Stage B control plane (RO) |
| `/run/secure-home/secrets` | Dedicated `noswap` `tmpfs` | `secure-home:secure-home` | `0700` | Stage B `0400` credential files (`ha_read_token`, `openfga_client_key`, `openfga_authn_config.yaml`) | **NEVER** | Stage B credential-holding containers only (never B4 runners) |
| `/var/run/docker.sock` | Host socket | `root:docker` | `0660` | Docker Engine control socket | **NEVER** | **NEVER** |

Idempotent Stage A directory creation (operator-executed only after Tier c
authorization):

```sh
sudo install -d -o root -g root -m 0750 /var/lib/home-assistant /opt/secure-home/home-assistant
sudo install -d -o root -g root -m 0700 /var/lib/home-assistant/config /var/lib/home-assistant/backups
stat -c '%a %U:%G %n' /var/lib/home-assistant /var/lib/home-assistant/config /var/lib/home-assistant/backups /opt/secure-home/home-assistant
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
`0`), apply the single-line `/boot/firmware/cmdline.txt` update during an
authorized Stage A maintenance window:

```sh
# 1. Back up the current boot cmdline first (plain `cp` — /boot/firmware is FAT32/vfat, so `cp -a` fails/warns preserving POSIX ownership):
sudo cp /boot/firmware/cmdline.txt /boot/firmware/cmdline.txt.bak

# 2. Inspect existing line (CRITICAL: /boot/firmware/cmdline.txt MUST remain ONE single line):
cat /boot/firmware/cmdline.txt

# 3. Append `cgroup_enable=memory cgroup_memory=1` safely if absent (single-line preserving):
if ! grep -qw 'cgroup_memory=1' /boot/firmware/cmdline.txt; then
  sudo sed -i '1 s|$| cgroup_enable=memory cgroup_memory=1|' /boot/firmware/cmdline.txt
fi

# 4. Verify exactly one line exists and contains both parameters before rebooting:
wc -l /boot/firmware/cmdline.txt
cat /boot/firmware/cmdline.txt

# 5. Reboot cleanly and verify after reconnection:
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
| **Home Assistant Container** | Stage A | `2.00` | `2048M` | `512M` | `256` | Python asyncio core + integrations + SQLite recorder; caps runaway integrations at 50% CPU and ~25% RAM |
| **`control-plane`** (future) | Stage B | `1.00` | `512M` | `128M` | `128` | Aligned with Track 3 `deploy/pi/docker-compose.template.yml` |
| **`household-openfga`** (future) | Stage B | `0.50` | `256M` | `64M` | `64` | Aligned with Track 3 `deploy/pi/docker-compose.template.yml` (pending ADR-0026 Pi benchmarks) |
| **Debian 13 OS + page cache + future Traefik / B4 headroom** | Always | `>= 0.50` unreserved | `~5.1 GiB` unallocated headroom | `>= 2 GiB` OS floor | Host limit | Preserves NVMe page cache, `sshd`, `nftables`, and future household runner headroom |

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

   - Apply the **Phase 1** `nftables` `input` rules from §7.2 (dropping TCP
     `8123` on all non-loopback interfaces) and verify with
     `sudo nft list chain inet secure_home_host input` that **zero** accept
     rules permit `8123/tcp` from `$LAN_IFACE` or `$TAILSCALE_IFACE`.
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
     modules** and enable **TOTP Authenticator App** (save TOTP seed and
     recovery codes in **1Password**).
5. **Apply post-onboarding Home Assistant security hygiene:**
   - Configure HTTP brute-force protection and recorder/log caps in
     `/var/lib/home-assistant/config/configuration.yaml`:

     ```yaml
     # Operator-managed on Pi NVMe ONLY (never in Git)
     http:
       ip_ban_enabled: true
       login_attempts_threshold: 5
     ```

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
   owner account, TOTP MFA, HA hygiene, and first encrypted backup are
   verified, replace the Phase 1 `8123/tcp` drop rule with the Phase 2
   post-onboarding LAN/Tailscale + LAN-only discovery rules in `/etc/nftables.conf`
   and verify via `sudo nft -c -f /etc/nftables.conf`.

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
Proposed ADR-0028, §2.2's proposed `deploy/home-assistant/docker-compose.yml`
descriptor, and §7.2 below) paired with the **two-phase host `nftables` `input`
policy** and external **UniFi** VLAN/firewall isolation. Retain host
`avahi-daemon` (UDP `5353`, `SO_REUSEPORT` multicast) per the owner's Track 4
choice.

*(Narrow fallback: if a household deploys zero multicast/local-discovery
devices, an operator may alternatively run bridge networking with an explicit
loopback/LAN binding and corresponding `docker_user_guard` rule.)*

### 7.2 Concrete two-phase `nftables` `input` rules extending Track 3 baseline

These rules extend Track 3's [`deploy/pi/nftables-home-pi.conf`](../../deploy/pi/nftables-home-pi.conf)
(`table inet secure_home_host`, `chain input`, `policy drop`) **without**
allowing WAN ingress, **without** allowing Tailscale multicast/discovery, and
**without** opening `docker0`/`br-*` to external networks.

> **Important `network_mode: host` invariant:** Because Home Assistant uses
> `network_mode: host`, inbound packets to `8123/tcp`, `5353/udp`, and
> `1900/udp` traverse `chain input` (NOT Docker's `FORWARD` / `DOCKER-USER`
> chain). All Phase 1 and Phase 2 rules therefore live strictly inside
> `table inet secure_home_host { chain input { ... } }`.
>
> **Reminder ([ADR-0002](../decisions/ADR-0002-adopt-hybrid-home-deployment-profile.md)):**
> `nftables` rules, UniFi VLANs, and Tailscale ACLs constrain **reachability
> only** — they never grant identity or authorization.

#### Phase 1 — Temporary Unclaimed Onboarding Lock-Down (`nftables` `input` snippet)

Apply this snippet **before** starting Home Assistant for the first time. TCP
`8123` is explicitly dropped on **every non-loopback interface** (zero LAN and
zero Tailscale access); `iifname "lo" accept` and operator SSH (`22/tcp`) allow
onboarding strictly via `ssh -N -L 127.0.0.1:8123:127.0.0.1:8123 home-pi`:

```nft
# ==============================================================================
# STAGE A — PHASE 1 (TEMPORARY UNCLAIMED ONBOARDING LOCK-DOWN)
# Place inside `table inet secure_home_host { chain input { ... } }` right after
# `iifname "lo" accept` / `ct state established,related accept` BEFORE starting
# an unclaimed Home Assistant Container.
# ==============================================================================

define HA_HTTP_PORT = 8123

# Explicitly block TCP 8123 on ALL non-loopback interfaces (eth0, tailscale0,
# wlan0, WAN) while Home Assistant is unclaimed. Owner onboards strictly via
# `ssh -N -L 127.0.0.1:8123:127.0.0.1:8123 home-pi` -> http://127.0.0.1:8123.
iifname != "lo" tcp dport $HA_HTTP_PORT \
  limit rate 5/minute log prefix "nft-ha-onboarding-drop: "
iifname != "lo" tcp dport $HA_HTTP_PORT counter drop \
  comment "Stage A Phase 1: block unclaimed HA 8123/tcp on all non-loopback interfaces"
```

#### Phase 2 — Post-Onboarding Household Network & Device Discovery Policy (`nftables` `input` snippet)

Apply **ONLY AFTER** Phase 1 owner account creation, TOTP MFA (saved in
**1Password**), HA security hygiene, and first verified `age -e -R` backup are
complete. Remove the Phase 1 non-loopback `8123/tcp` drop rule above and enable
these steady-state `input` rules aligned with external UniFi VLAN policy:

```nft
# ==============================================================================
# STAGE A — PHASE 2 (POST-ONBOARDING STEADY-STATE RULES)
# Add inside `table inet secure_home_host { chain input { ... } }` ONLY AFTER
# Phase 1 owner onboarding + MFA + first encrypted backup are verified.
# Replace RFC 5737 placeholder `192.0.2.0/24` with real `<LAN_SUBNET_CIDR>` in
# `/etc/nftables.conf` on the Pi (NEVER commit real LAN CIDRs to Git).
# ==============================================================================

define HA_HTTP_PORT = 8123
define MDNS_UDP     = 5353
define SSDP_UDP     = 1900

# 1. Home Assistant Web UI / WebSocket (8123/tcp) — household LAN only (per UniFi + host policy):
iifname $LAN_IFACE ip saddr $LAN_SUBNET tcp dport $HA_HTTP_PORT \
  ct state new accept \
  comment "Stage A Phase 2: Home Assistant UI/WS from household LAN only"

# 2. Home Assistant Web UI / WebSocket (8123/tcp) — private Tailscale owner access only:
#    (Tailscale Funnel MUST remain disabled; migrate to dedicated server identity +
#    restricted ACL policy before 2027-01-30 key expiry; connectivity only, never authz)
iifname $TAILSCALE_IFACE ip saddr $TAILSCALE_CGNAT tcp dport $HA_HTTP_PORT \
  ct state new accept \
  comment "Stage A Phase 2: Home Assistant UI/WS from private Tailscale CGNAT only"

# 3. Household LAN device discovery (mDNS 5353/udp, SSDP 1900/udp) — strictly $LAN_IFACE:
#    NEVER permitted on $TAILSCALE_IFACE or WAN.
iifname $LAN_IFACE ip saddr $LAN_SUBNET udp dport { $MDNS_UDP, $SSDP_UDP } accept \
  comment "Stage A Phase 2: LAN-only mDNS and SSDP device discovery (IPv4)"

# Optional active-SSDP M-SEARCH reply rule (enable ONLY if active SSDP devices
# fail discovery and `nft-input-drop` logs dropped LAN replies from sport 1900):
# Linux conntrack `established,related` does NOT match unicast UDP replies to an
# outbound multicast SSDP M-SEARCH (239.255.255.250:1900). Keep strictly $LAN_IFACE.
# iifname $LAN_IFACE ip saddr $LAN_SUBNET udp sport $SSDP_UDP accept \
#   comment "Optional: LAN-only unicast replies to outbound SSDP M-SEARCH"

# Optional IPv6 link-local mDNS for HomeKit / Matter / Thread devices on $LAN_IFACE only:
iifname $LAN_IFACE ip6 saddr fe80::/10 udp dport $MDNS_UDP accept \
  comment "Stage A Phase 2: LAN-only link-local IPv6 mDNS discovery"

# Optional HomeKit / Matter integration TCP/UDP ports (enable ONLY if those
# integrations are explicitly configured by the owner; keep strictly $LAN_IFACE):
# iifname $LAN_IFACE ip saddr $LAN_SUBNET tcp dport 21063-21064 ct state new accept \
#   comment "Optional: HomeKit Bridge on household LAN only"

# ==============================================================================
# STAGE B RULE (DISABLED IN STAGE A — ENABLE ONLY AFTER ADR-0025 + ADR-0026 +
# #131 + STAGE B DEPLOYMENT AUTHORIZATION):
# Narrow host-input allow rule so bridged `services/control-plane` (on its
# dedicated `control_plane_ingress` Docker bridge subnet) can reach Pi-local
# Home Assistant `/api/websocket` on 8123/tcp. B4 runner sandboxes MUST NEVER
# attach to this bridge subnet.
# ==============================================================================
# define CP_BRIDGE_SUBNET = 198.51.100.0/24  # Replace with pinned control_plane_ingress subnet
# iifname "br-*" ip saddr $CP_BRIDGE_SUBNET tcp dport $HA_HTTP_PORT \
#   ct state new accept \
#   comment "Stage B ONLY: bridged control-plane ReadOnlyHomeAssistantClient to HA WS"
```

Always validate syntax with `sudo nft -c -f /etc/nftables.conf` and arm the
120-second `nft-rollback` safety timer (per Track 3 baseline) before applying
firewall changes over remote SSH.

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

## 9. Bluetooth, Avahi, and conditional USB radio strategy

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

---

## 10. Backup encryption, off-host retention, and key custody

`/var/lib/home-assistant/config` contains highly sensitive household secrets and
privacy data (`.storage/auth`, `.storage/core.config_entries` device/cloud
tokens, `secrets.yaml`, camera/lock metadata, and occupancy/presence history in
`home-assistant_v2.db`). **Plaintext backups must NEVER leave the Pi.**

### 10.1 Key custody separation (public-key-only `age` via `age -e -R <pub.txt>`)

Standardize on **public-key-only `age`** (`age -e -R <pub.txt>`) following the
`solar-pi` / Track 4 operating model:

- **On `home-agent-pi`:** Store **ONLY** the public recipient file
  `/opt/secure-home/config/backup-age-recipients.txt` (`0644 root:root`,
  containing one or more `age1...` public keys — strictly non-secret). The Pi
  can encrypt backups autonomously using `age -e -R` but **cannot decrypt its
  own backups**.
- **Strictly OFF the Pi (NEVER on `home-agent-pi` NVMe):** Generate the `age`
  keypair on the operator workstation (`age-keygen`) and store the private
  decryption key (`AGE-SECRET-KEY-...`) exclusively in **1Password** and an
  offline emergency recovery sheet — **never** on `home-agent-pi`, **never** in
  Git, and **never** on the off-host backup server holding the encrypted
  archives.

### 10.2 Consistent SQLite capture and on-host encryption procedure

**Execution prerequisites:**

- **Privileges:** Run both backup methods as **`root`** (via `sudo` or a root
  `systemd` timer) so the script can read `0700 root:root`
  `/var/lib/home-assistant/config` and stage files in `0700 root:root`
  `/var/lib/home-assistant/backups`.
- **Host packages:** Requires `age`, `zstd`, `sqlite3`, and `jq`
  (`sqlite3` and `jq` are installed by the Track 3 baseline; install `age` and
  `zstd` with `sudo apt-get install -y --no-install-recommends age zstd`).

**Never `tar` or `cp` a live `home-assistant_v2.db` while Home Assistant holds
open SQLite WAL descriptors.** Choose one of two consistent methods:

- **Method A — Cold-consistent capture (recommended for pre-upgrade and
  scheduled maintenance windows; ~10–20 s local pause; run as `root`):**

  ```sh
  set -euo pipefail
  umask 077

  TS="$(date -u +%Y%m%dT%H%M%SZ)"
  STAGE="/var/lib/home-assistant/backups"
  ARCHIVE_PLAIN="${STAGE}/ha-config-${TS}.tar.zst"
  ARCHIVE_ENC="${STAGE}/ha-config-${TS}.tar.zst.age"
  MANIFEST="${STAGE}/ha-config-${TS}.manifest.json"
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

  # 3. Record exact running OCI image provenance alongside the backup (fail closed:
  #    query container .Config.Image/.Image, then image .RepoDigests — never suppress errors):
  CONFIGURED_IMAGE="$(docker inspect --format '{{.Config.Image}}' home-assistant)"
  IMAGE_ID="$(docker inspect --format '{{.Image}}' home-assistant)"
  REPO_DIGEST="$(docker image inspect --format '{{index .RepoDigests 0}}' "$IMAGE_ID")"
  jq -n \
    --arg ts "$TS" \
    --arg configured_image "$CONFIGURED_IMAGE" \
    --arg image_id "$IMAGE_ID" \
    --arg repo_digest "$REPO_DIGEST" \
    '{timestamp_utc: $ts, configured_image: $configured_image, image_id: $image_id, repo_digest: $repo_digest}' \
    > "$MANIFEST"

  # 4. Create compressed archive excluding transient logs/caches, then restart HA immediately:
  tar --zstd -cf "$ARCHIVE_PLAIN" \
    --exclude='home-assistant.log*' \
    --exclude='OZW_Log.txt' \
    --exclude='tts/*' \
    --exclude='deps/*' \
    -C /var/lib/home-assistant config

  docker compose -f /opt/secure-home/home-assistant/docker-compose.yml start home-assistant

  # 5. Encrypt with public-key-only `age -e -R <pub.txt>` (private key NEVER on Pi),
  #    remove plaintext archive, and hash basenames so `sha256sum -c` works off-host:
  age -e -R /opt/secure-home/config/backup-age-recipients.txt -o "$ARCHIVE_ENC" "$ARCHIVE_PLAIN"
  rm -f "$ARCHIVE_PLAIN"
  (cd "$STAGE" && sha256sum "$(basename "$ARCHIVE_ENC")" "$(basename "$MANIFEST")" > "ha-config-${TS}.sha256")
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
     `tar --zstd -xf - -C /var/lib/home-assistant`), write the identical
     fail-closed `ha-config-${TS}.manifest.json` (`configured_image`,
     `image_id`, `repo_digest`), encrypt with public-key-only
     `age -e -R /opt/secure-home/config/backup-age-recipients.txt`, hash
     basenames inside `$STAGE`, and remove all plaintext staging files.

### 10.3 Off-host retention and verification cadence

| Tier | Retention target | Storage location | Verification |
|---|---|---|---|
| **Daily encrypted snapshot** | `7` most recent daily archives | Encrypted transfer (SSH/rsync/SFTP over Tailscale) to off-host storage (VPS backup bucket or separate household NAS) | `sha256sum -c` after transfer; prune local `/var/lib/home-assistant/backups` staging after confirmed off-host receipt |
| **Weekly encrypted snapshot** | `4` most recent weekly archives | Off-host storage | Monthly decryption + `tar --list` + `PRAGMA integrity_check;` spot check on the operator workstation |
| **Monthly encrypted snapshot** | `3` most recent monthly archives | Off-host storage | Quarterly review of retention size & key custody |
| **Pre-upgrade snapshot** | Mandatory before every Home Assistant digest bump; retain `>= 30` days | Off-host storage + temporary local encrypted copy during upgrade window | Verified encrypted archive + recorded pre-upgrade `linux/arm64` SHA-256 digest (§12) |

---

## 11. Restore to replacement hardware (bare-metal recovery)

> **UNVERIFIED STATUS WARNING:** This hardware restore procedure is designed
> from first principles and empirical host inspection, and is explicitly
> **UNVERIFIED until an authorized live recovery drill is executed** on
> replacement or clean staging storage (ADR-0028 obligation `HA-O4`). Never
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
2. **Apply Pi host baseline and memory cgroups:**
   - Apply the Stage A Pi baseline ([`pi-deployment-baseline.md`](pi-deployment-baseline.md):
     `nftables`, `/etc/docker/daemon.json`, `99-secure-home.conf` journald cap,
     `unattended-upgrades`; retain `bluez` & `avahi-daemon`; keep SSH hardening
     optional/deferred; disable `ModemManager.service` / `cups*` only after
     confirming no operational dependency or before plugging USB radio sticks;
     preserve local console recovery and disable automatic login during
     authorized host prep).
   - Enable `cgroup_enable=memory cgroup_memory=1` in `/boot/firmware/cmdline.txt`,
     reboot, and confirm `docker info --format '{{.MemoryLimit}}'` is `true`
     (§4.1) and `sudo bash deploy/pi/verify-host-readiness.sh` reports no
     blocking failures.
   - Apply **Phase 1** (or **Phase 2** once restoring an already-claimed
     backup that includes owner account + MFA) `nftables` `input` rules (§7.2)
     and create `/var/lib/home-assistant/config` (`0700`, `root:root`, §3).
3. **Decrypt and restore the verified off-host backup:**
   - On the **operator workstation** (retrieving the `age` private decryption
     key from **1Password** — never copying the private key onto the Pi!),
     verify `sha256sum -c ha-config-<TS>.sha256`, inspect
     `ha-config-<TS>.manifest.json` (`repo_digest` and `configured_image`) to
     read the **exact pinned `linux/arm64` SHA-256 digest** matching that
     backup, and stream-decrypt over SSH into `/var/lib/home-assistant/`:

     ```sh
     # Run on the OPERATOR WORKSTATION (private age key never touches the Pi):
     age -d -i /path/to/owner-private.age "ha-config-<TS>.tar.zst.age" \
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
     `sha256` hex digest recorded in `ha-config-<TS>.manifest.json`'s
     `repo_digest` / `configured_image` (never a newer floating tag — avoids
     unexpected schema migration during disaster recovery!).
   - Run `docker compose -f /opt/secure-home/home-assistant/docker-compose.yml up -d`
     (operator-executed only).
5. **Re-attach any USB radio hardware (if used):**
   - Plug coordinator(s) in (confirming `ModemManager.service` is `masked`),
     check `/dev/serial/by-id/`, update the Compose `devices:` path if
     replacement hardware has a new serial ID, and restore coordinator NVM
     backup if the dongle itself was replaced.
6. **Verify restored service integrity:**
   - Healthcheck reports `healthy` (`http://127.0.0.1:8123/manifest.json` `HTTP 200`).
   - Owner login + TOTP MFA succeed over LAN/Tailscale `:8123`.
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
| **Home Assistant Owner account (`is_owner: true`, TOTP MFA)** | Human owner — **Stage A** | **1Password** (owner vault per `solar-pi` model) + HA `/var/lib/home-assistant/config/.storage/auth` | Human owner interactively (Phase 1 via SSH loopback tunnel `127.0.0.1:8123`; Phase 2 over LAN/Tailscale `:8123`) | `services/control-plane`, `household-openfga`, `services/runner-control`, B4 agent sandboxes, Git, Stage B machine-secret stores, Gridwise |
| **Future Secure Home read-only HA user (`svc_platform_ha_read`, non-admin, `local_only: true`, bounded LLAT)** | Platform control plane — **Stage B ONLY** (gated on Proposed [ADR-0025](../decisions/ADR-0025-select-home-assistant-credential-strategy.md) acceptance) | Future Stage B operator vault option (e.g. Bitwarden Secrets Manager `bws` per Proposed ADR-0025; **NOT required for Stage A**) → atomically materialized `0400` file in `noswap` `tmpfs` `/run/secure-home/secrets/ha_read_token` | `services/control-plane/src/home-assistant/` (`HomeAssistantCredentialBox`) only | **Home Assistant container itself** (never mounts `/run/secure-home/secrets/`), `household-openfga`, `services/runner-control`, B4 agent sandboxes, `apps/web`, `services/workers/*`, Git |
| **Future OpenFGA keys (`openfga_client_key`, `openfga_authn_config.yaml`) & Agent Workload signing keys** | Platform control plane — **Stage B / Post-ADR-0026 & ADR-0027 ONLY** | `noswap` `tmpfs` `/run/secure-home/secrets/` (`0400`) | Dedicated Secure Home control-plane / OpenFGA containers only | **Home Assistant container** (zero filesystem or network reach), B4 agent sandboxes, Git |
| **Backup decryption key (`age` private key)** | Human owner — **Stage A+** | **1Password** + offline emergency recovery sheet (`age -e -R` public recipient file only on Pi) | Human owner on trusted workstation during verified restore | **`home-agent-pi` NVMe**, Home Assistant container, Secure Home containers, off-host backup server, Git |

**Key invariant:** Stage A requires **zero** Secure Home credentials, **zero**
Bitwarden Secrets Manager (`bws`) configuration, **zero** OpenFGA stores,
**zero** agent runners/workload identity, and **zero** Gridwise coupling.
Nothing in `/run/secure-home/secrets/` is created, populated, or mounted in
Stage A.

---

## 14. Path 1B operator execution plan, host recovery prerequisites, owner onboarding checklist, and rollback plan

> **GATED (`NOT_AUTHORIZED` TODAY):** Do **not** execute any step below until
> Tier (b) (`ADR-0028` accepted + `deploy/home-assistant/` merged) and Tier (c)
> (explicit human operator execution authorization) are satisfied. Coding
> agents may **never** execute live commands on `home-agent-pi`.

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
   keypair on the operator workstation, save the private key in **1Password** +
   offline recovery sheet, and stage **only** the public recipient key
   (`age1...`) into `/opt/secure-home/config/backup-age-recipients.txt` on the
   Pi.
5. **Confirm Tailscale roadmap item:** Track migration to a dedicated
   Tailscale server identity + restricted ACL policy **before January 30, 2027**
   key expiry (non-blocking for Stage A Phase 1 onboarding, which uses loopback
   SSH tunneling only).
6. **Confirm backups of host boot/firewall files:** Back up
   `/boot/firmware/cmdline.txt` via plain `cp` (§4.1) and keep a working second
   SSH session + 120-second `nft-rollback` timer armed before loading
   `/etc/nftables.conf`.

### 14.2 Path 1B operator execution plan (ordered Stage A sequence)

| Step | Action | Verification gate |
|---|---|---|
| **0. Governance gate** | Confirm `ADR-0028` accepted, narrow `deploy/` amendment + `deploy/home-assistant/` merged (PR-2), and explicit operator execution authorization granted. | Reviewed `linux/arm64` `@sha256:` digest pinned in `deploy/home-assistant/`. |
| **1. Host prep** | Install `age` and `zstd` (plus Track 3's `nftables`, `sqlite3`, `jq`, `unattended-upgrades`); install `/etc/docker/daemon.json` and `99-secure-home.conf` persistent capped `journald`; append `cgroup_enable=memory cgroup_memory=1` to `/boot/firmware/cmdline.txt` (single line) and reboot; create `/var/lib/home-assistant/{config,backups}` (`0700`) and `/opt/secure-home/home-assistant` (`0750`). **Retain** `bluez` & `avahi-daemon`; keep existing SSH untouched; disable `ModemManager.service` / `cups*` **only** if dependency check confirms none needed (or defer `ModemManager` until USB radio stick attachment). | `docker info --format '{{.MemoryLimit}}'` = `true`; `timedatectl` synced (`America/Chicago`); `journald` `Storage=persistent`; `daemon.json` active. |
| **2. Phase 1 `nftables` lock-down** | Install `/etc/nftables.conf` with `inet secure_home_host input` (`policy drop`) + **Phase 1 rule** explicitly dropping `iifname != "lo" tcp dport 8123` (§7.2); validate via `sudo nft -c -f /etc/nftables.conf`, arm 120s rollback timer, apply, verify second SSH session, cancel timer, enable `nftables.service`. | `sudo nft list chain inet secure_home_host input` shows non-loopback `8123/tcp` drop and zero LAN/Tailscale `8123/tcp` accepts. |
| **3. Stage & launch HA Container** | Stage reviewed `deploy/home-assistant/` into `/opt/secure-home/home-assistant/`, pull pinned `linux/arm64` digest, and run `docker compose -f /opt/secure-home/home-assistant/docker-compose.yml up -d`. | `docker inspect` shows `Health=healthy`, `Restarts=0`, `Privileged=false`, `NetworkMode=host`, `Memory=2147483648`; remote LAN/Tailscale probe to `:8123` is dropped. |
| **4. Phase 1 Owner Onboarding** | Execute the Owner Onboarding Checklist (§14.3) **exclusively** via `ssh -N -L 127.0.0.1:8123:127.0.0.1:8123 home-pi` → `http://127.0.0.1:8123`, storing credentials + TOTP MFA in **1Password**. | Owner account + TOTP MFA active; `http.ip_ban_enabled: true` + `recorder` purge set; SSH tunnel closed. |
| **5. First encrypted backup** | Run Cold Method A (§10.2) as `root` with `age -e -R /opt/secure-home/config/backup-age-recipients.txt`, copy encrypted archive + manifest + `.sha256` off-host, and verify `sha256sum -c` + test decryption on workstation using the **1Password** private key. | `PRAGMA integrity_check;` = `ok`; `sha256sum -c` passes off-host; test decrypt succeeds; zero plaintext archive left on Pi. |
| **6. Phase 2 steady-state `nftables`** | Remove Phase 1 non-loopback `8123/tcp` drop and enable **Phase 2** LAN/Tailscale `8123/tcp` + LAN-only `5353/udp` & `1900/udp` rules (§7.2) via `nft -c -f` + rollback timer. | Owner reaches `:8123` over LAN/Tailscale with MFA; LAN discovery works; WAN and Tailscale Funnel remain blocked; zero Stage B services/secrets touched. |
| **7. Recovery drill (`HA-O4`)** | Schedule and record an authorized backup-decrypt + clean-directory/replacement-media restore drill to retire the `UNVERIFIED` restore caveat (§11). | Drill evidence recorded; restored SQLite `PRAGMA integrity_check;` = `ok`. |

### 14.3 Owner onboarding checklist (Phase 1 → Phase 2 handoff)

- [ ] UniFi WAN port-forwards (`8123`, `443`, `22`) confirmed absent; `tailscale funnel status` confirmed off.
- [ ] Phase 1 `nftables` `input` rule confirmed dropping `iifname != "lo" tcp dport 8123` (unclaimed `:8123` unreachable from household LAN and Tailscale).
- [ ] Authorized operator tunnel opened: `ssh -N -L 127.0.0.1:8123:127.0.0.1:8123 home-pi`.
- [ ] Navigated to `http://127.0.0.1:8123` on operator workstation and created unique non-default owner account (high-entropy password saved in **1Password**).
- [ ] TOTP MFA enabled immediately under **Profile → Security** (seed + recovery codes saved in **1Password**).
- [ ] Timezone `America/Chicago`, `http.ip_ban_enabled: true`, `recorder` (`purge_keep_days: 14`, `auto_purge: true`), and `logger: warning` configured on Pi NVMe (`/var/lib/home-assistant/config/configuration.yaml`); zero `shell_command`/`command_line` integrations enabled.
- [ ] Zero Secure Home service accounts, LLATs, Bitwarden tokens, OpenFGA stores, or Gridwise couplings created.
- [ ] Temporary SSH tunnel closed (`Ctrl+C`).
- [ ] Initial `age -e -R` encrypted backup captured as `root`, transferred off-host, checksum-verified, and spot-decrypted on workstation (private key never on Pi).
- [ ] Only after all items above pass: Phase 2 `nftables` `input` rules applied and verified.

### 14.4 Path 1B rollback plan (by failure domain)

| Failure point | Immediate rollback procedure | Recovery verification |
|---|---|---|
| **Phase 1 or Phase 2 `nftables` lockout / rule regression** | Wait 120s for `nft-rollback` timer (or use local console) to delete `inet secure_home_host`, fix `/etc/nftables.conf`, re-check with `sudo nft -c -f /etc/nftables.conf`. | Operator SSH and intended Phase 1/Phase 2 port policy verified via `sudo nft list table inet secure_home_host`. |
| **Boot regression after `/boot/firmware/cmdline.txt` edit** | Mount NVMe boot partition via local recovery media or restore `sudo cp /boot/firmware/cmdline.txt.bak /boot/firmware/cmdline.txt` and reboot. | Host boots cleanly to Debian 13; re-verify single-line `cmdline.txt` syntax before retrying. |
| **Failed Home Assistant digest upgrade / schema migration** | Execute §12.3 safe rollback: graceful `docker compose stop` (`60s` grace) → move failed `/var/lib/home-assistant/config` aside → restore exact pre-upgrade `age` snapshot + fail-closed `PRAGMA integrity_check;` = `ok` → revert `HA_IMAGE_DIGEST` to exact pre-upgrade `repo_digest` → `docker compose up -d`. | Container `healthy`, owner login + MFA succeed, entities & recorder intact. |
| **Full Stage A rollback / decommission** | Run §16 Undo: `docker compose down` → capture final `age -e -R` backup → remove Stage A `nftables` rules and reload → optionally remove `/var/lib/home-assistant` only after off-host backup verification. | Zero HA container running; host returns cleanly to pre-Stage-A Debian 13 baseline. |

---

## 15. Authorization matrix (Stage A vs. Stage B)

| Tier | Activities covered | Prerequisites | Current status |
|---|---|---|---|
| **(a) Permitted Today (this PR)** | Authoring Proposed [ADR-0028](../decisions/ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md), this lifecycle strategy & runbook, index links in [`docs/decisions/INDEX.md`](../decisions/INDEX.md) and [`INDEX.md`](INDEX.md), and OpenSpec package [`openspec/changes/home-assistant-container-lifecycle/`](../../openspec/changes/home-assistant-container-lifecycle/proposal.md) | Track 4 task contract; strictly zero edits to `deploy/AGENTS.md`, `deploy/README.md`, `deploy/`, or `home-agent-pi` | **AUTHORIZED (completed in this PR)** |
| **(b) Requires Next Authorization Step (Stage A Repo Authoring — Path 1B)** | Narrow amendment to [`deploy/AGENTS.md`](../../deploy/AGENTS.md), [`deploy/README.md`](../../deploy/README.md), and [`deploy/compose/README.md`](../../deploy/compose/README.md); authoring inert `deploy/home-assistant/` (`docker-compose.yml` with pinned `linux/arm64` SHA-256 digest, non-secret `.env.example`, `README.md`) + static verification guard | Formal owner acceptance of `ADR-0028` + explicit Stage A authoring task contract | **NOT AUTHORIZED YET** |
| **(c) Requires Operator Execution Authorization (Stage A Live Launch & Two-Phase Onboarding)** | Executing §14.2 Path 1B plan (`cgroup_enable=memory cgroup_memory=1` + reboot, `daemon.json`, persistent `journald`, retaining `bluez`/`avahi`, optional deferred SSH hardening, conditional `ModemManager`/`cups*` disable, Phase 1 non-loopback `8123` drop, `docker compose up -d`, SSH local-forward owner onboarding + **1Password** MFA, `age -e -R` encrypted backup, Phase 2 LAN/Tailscale `nftables`, and live restore drill `HA-O4`) | Human owner execution or explicitly authorized `home-agent-pi-operations` session. **Explicitly independent of Proposed ADR-0025 (`U10` / Bitwarden), Proposed ADR-0026 (`U8` / OpenFGA), `#131` governance activation, agent runners / workload identity, and Gridwise.** | **NOT AUTHORIZED YET** (coding agents may never run live deployments) |
| **(d) Requires Stage B Governance Gates (Secure Home Read-Only Integration)** | Creating `svc_platform_ha_read` in HA, materializing `/run/secure-home/secrets/ha_read_token`, enabling narrow `br-*` → `8123/tcp` `nftables` rule, starting `household-openfga` and `control-plane`, and wiring `ReadOnlyHomeAssistantClient` | Formal acceptance of Proposed [ADR-0025](../decisions/ADR-0025-select-home-assistant-credential-strategy.md) (`U10` / `#15`), Proposed [ADR-0026](../decisions/ADR-0026-choose-household-openfga-topology.md) (`U8` / `#13`) + Pi SQLite benchmarks, `#131` governance readiness, and explicit Stage B live deployment authorization | **NOT AUTHORIZED YET** |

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
# 1. Stop and remove container gracefully (honors 60s stop grace):
docker compose -f /opt/secure-home/home-assistant/docker-compose.yml down

# 2. Take a final public-key-only `age -e -R` backup before removing local state (recommended — see §10.2).

# 3. Remove Stage A Phase 1/Phase 2 nftables rules from /etc/nftables.conf, validate, and reload:
sudo nft -c -f /etc/nftables.conf && sudo nft -f /etc/nftables.conf

# 4. Optionally remove local HA directories ONLY after confirming off-host encrypted backup:
# sudo rm -rf /var/lib/home-assistant
```

### Troubleshooting

| Symptom | Likely cause | Remediation |
|---|---|---|
| `docker info` shows `MemoryLimit=false` or Compose warns about memory limits | `/boot/firmware/cmdline.txt` lacks `cgroup_enable=memory cgroup_memory=1` or host has not rebooted | Follow §4.1, ensure `/boot/firmware/cmdline.txt` stays a single line, reboot, and re-verify before launching HA. |
| Cannot reach `http://127.0.0.1:8123` during Phase 1 onboarding | SSH tunnel (`ssh -N -L 127.0.0.1:8123:127.0.0.1:8123 home-pi`) not active, or container not yet `healthy` | Confirm `docker inspect` health is `healthy`, test `curl -fsS http://127.0.0.1:8123/manifest.json` on the Pi, and re-open the SSH local forward. |
| Container fails to start after `cap_drop: [ALL]` | Pinned `s6-overlay` image version needs an additional non-privileged init capability | Inspect `docker logs home-assistant` for exact `EPERM` syscall, verify against §8 forbidden capability list (never add `SYS_ADMIN`/`privileged: true`), and record the verified minimal `cap_add` set in `deploy/home-assistant/README.md`. |
| LAN devices (HomeKit/Matter/Kasa/mDNS/SSDP) are not discovered in Phase 2 | Phase 1 lock-down still active, `nftables` dropped `5353/udp` / `1900/udp` / unicast SSDP `M-SEARCH` replies (`sport 1900`), wrong `$LAN_SUBNET`, or UniFi VLAN firewall isolation | Confirm Phase 2 `nftables` rules replaced Phase 1, inspect `journalctl -k | grep nft-input-drop`, verify `$LAN_SUBNET` and UniFi inter-VLAN mDNS/SSDP rules, check `ss -ulnp | grep 5353`, and enable the optional LAN-only `udp sport $SSDP_UDP` rule in §7.2 if SSDP replies are dropped. |
| USB Zigbee/Z-Wave stick disconnects or fails to open | `ModemManager.service` is active or device mapped via volatile `/dev/ttyUSB0` | Confirm no cellular modem dependency, mask `ModemManager.service` (§9.2 / PR #181 `--disable-modem-manager`), switch to `/dev/serial/by-id/...`, and use a short shielded USB 2.0 extension cable. |
| `home-assistant_v2.db` reports corruption after upgrade/rollback or crash | `SIGKILL` occurred mid-WAL-flush or image digest was downgraded without snapshot restore | Never downgrade without snapshot restore (§12.2–§12.3); confirm `stop_grace_period: 60s`, restore the verified pre-upgrade backup, and enforce `[ "$INTEGRITY" = "ok" ]`. |

---

## 17. Related documents

- **Governing proposal:** Proposed
  [ADR-0028](../decisions/ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md)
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
  [`deploy/pi/README.md`](../../deploy/pi/README.md) ·
  [`deploy/AGENTS.md`](../../deploy/AGENTS.md) ·
  [`deploy/README.md`](../../deploy/README.md) ·
  [`deploy/compose/README.md`](../../deploy/compose/README.md) ·
  [`docs/architecture/trust-boundaries.md`](../architecture/trust-boundaries.md) ·
  [`docs/architecture/unresolved-decisions.md`](../architecture/unresolved-decisions.md)
- **OpenSpec planning package:**
  [`openspec/changes/home-assistant-container-lifecycle/proposal.md`](../../openspec/changes/home-assistant-container-lifecycle/proposal.md)
