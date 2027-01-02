# Runbook: Raspberry Pi 5 reproducible infrastructure and recovery

Defines the reproducible host-infrastructure architecture, IaC tooling
evaluation, APT repository provenance, Tailscale WAN-down lifecycle, operator
entry points, drift detection, and replacement-NVMe / power-loss recovery
procedures for the Debian 13 (`trixie`) ARM64 Raspberry Pi 5 control-plane host.

> **Verification status — offline disposable-fixture verified + Stage A host
> prep applied by human owner (NO live hardware recovery drill or Stage B
> launch yet):**
>
> - **Implemented and offline-fixture verified:** All host templates, SHA-256
>   manifest pinning (`deploy/pi/host-baseline.manifest.json`), static
>   configuration validation (`validate-config.sh`), idempotent staging apply
>   (`prepare-host.sh --check` / `--apply --root <tmp>`), drift detection
>   (`check-drift.sh`), readiness checks (`verify-host-readiness.sh --root`),
>   and encrypted SQLite backup/restore verification (`backup-verify.sh`) are
>   tested automatically against disposable offline fixtures in
>   [`tests/test_pi_infrastructure.py`](../../tests/test_pi_infrastructure.py).
> - **Stage A host prep applied; hardware recovery drill (`HA-O4`) still
>   unverified and deferred:** Standalone Stage A boot prep
>   (`--memory-cgroup-only` + reboot), `--stage stage-a` Phase 1/2 firewall and
>   host baseline, and standalone Home Assistant Container (`2026.12.4`) + local
>   Wyoming Whisper (`3.13.0`) / Piper (`2.5.7`) were applied on `home-agent-pi`
>   by the human owner under
>   [ADR-0028](../decisions/ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md)
>   (retrospectively confirmed by `@mikegtech` on `2027-01-01` strictly for
>   those completed Stage A operator activities, granting zero additional live
>   infrastructure authority). **No live hardware power-loss or
>   clean-media/replacement-NVMe recovery drill (`HA-O4`) has been executed on
>   physical Pi hardware** — `HA-O4`, recurring encrypted backup automation,
>   UniFi NAS integration, and native NAS remote backup replication remain
>   deferred until the UniFi NAS arrives, and guaranteed WAN-outage availability
>   / offline cold-start qualification remain **UNVERIFIED and owner-deferred**.
>   Do **not** treat offline fixture tests as proof of live hardware recovery
>   until an authorized live drill is performed and recorded.
> - **Stage B live service launch remains gated:** Deploying or starting
>   **Stage B** services (`--stage full`, Household OpenFGA, or
>   `services/control-plane`) stays blocked on Proposed
>   [ADR-0025](../decisions/ADR-0025-select-home-assistant-credential-strategy.md)
>   ([U10](../architecture/unresolved-decisions.md#u10)), Proposed
>   [ADR-0026](../decisions/ADR-0026-choose-household-openfga-topology.md)
>   ([U8](../architecture/unresolved-decisions.md#u8)), Proposed
>   [ADR-0027](../decisions/ADR-0027-select-agent-run-workload-identity.md)
>   ([U2](../architecture/unresolved-decisions.md#u2)), and explicit Stage B
>   deployment authorization.

## Audience and relationship to companion runbooks

- **Audience:** A human operator rebuilding or auditing the Raspberry Pi 5
  control-plane host from a clean Debian 13 (`trixie`) ARM64 image without
  relying on chat history or a specific developer workstation.
- **Companion runbooks:**
  - [`pi-bootstrap.md`](pi-bootstrap.md) — developer checkout and repo toolchain
    verification (for development machines, not required on a clean production
    runtime Pi).
  - [`pi-deployment-baseline.md`](pi-deployment-baseline.md) — security
    hardening invariants, operator-side 1Password (preferred) / `bws` secret
    materialization, RPO/RTO targets, and host-level / full-stack drill
    checklists.
  - [`deploy/pi/README.md`](../../deploy/pi/README.md) — canonical template
    inventory, resource ceilings, and failure modes.

---

## 1. Infrastructure-as-Code (IaC) tool evaluation

Per [ADR-0002](../decisions/ADR-0002-adopt-hybrid-home-deployment-profile.md)
and [`deploy/AGENTS.md`](../../deploy/AGENTS.md), the household control plane
targets **one Raspberry Pi 5 (`linux/arm64`, Debian 13 `trixie`) running Docker
Compose**. We evaluated mainstream IaC tools against this concrete single-host,
local-first, WAN-independent constraint:

| Option | Operational overhead | WAN-down local recovery | Drift & provenance | Verdict |
|---|---|---|---|---|
| **Native Debian configs + `systemd` + POSIX/Bash (`set -euo pipefail`) + Docker Compose + SHA-256 manifest** (`deploy/pi/`) | **Minimal** — uses only Debian base packages (`bash`, `python3`, `systemd`, `nft`, `docker compose`) | **Native** — runs directly on local console or LAN SSH with zero external control node or remote state backend | **Deterministic** — `host-baseline.manifest.json` pins exact template SHA-256s; `provenance.json` + `check-drift.sh` detect byte/mode drift | **Selected** |
| **Ansible** | Moderate — adds Python controller venv, Galaxy collection pinning, Jinja templating, and inventory layers for a single host | Requires a second control host or local `ansible-pull`/controller install on the Pi | Requires `--check --diff` against external inventory; extra abstraction over 8 plain config files | Rejected (unnecessary layer for 1 Pi) |
| **Terraform / OpenTofu** | High — designed for cloud API CRUD with remote state files and provider binaries; weak for OS file/systemd lifecycle | Poor fit — state-file locking and provider registries hurt offline LAN rebuilds | Tracks API state rather than native OS unit/mode invariants | Rejected (wrong abstraction layer) |
| **Puppet / Chef / Salt** | High — agent/master daemon overhead on 8 GiB Pi 5 | Heavyweight local masterless mode | Overkill for a single household host | Rejected |
| **Kubernetes (`k3s` / `kubeadm`)** | Very high — control-plane RAM/CPU/etcd write amplification on consumer NVMe | Complex recovery after unclean power loss | Explicitly prohibited by [`deploy/AGENTS.md`](../../deploy/AGENTS.md) ("No Kubernetes") | Rejected (prohibited) |

**Decision rationale:** Keeping every managed host configuration as a plain,
reviewable file under [`deploy/pi/`](../../deploy/pi/README.md) governed by a
single SHA-256 manifest (`host-baseline.manifest.json`) and five small,
idempotent Bash scripts yields zero external runtime dependencies, complete
offline inspectability during an ISP outage, and direct CI/pytest testability
via `--root <staging-dir>` fixtures.

---

## 2. Operator entry points and deterministic provenance

All host-infrastructure automation lives under `deploy/pi/` (canonical
infrastructure root per [`deploy/AGENTS.md`](../../deploy/AGENTS.md); no
competing top-level `infra/` directory exists):

| Entry point | Mode / safety | Responsibility |
|---|---|---|
| [`deploy/pi/validate-config.sh`](../../deploy/pi/validate-config.sh) | Strictly read-only, offline | Verifies `host-baseline.manifest.json` SHA-256 parity against every template, Docker daemon JSON, Compose schema/digest/resource invariants, `nftables`/unit templates, `bash -n` on all scripts, and zero real secrets/IPs/MACs/tailnets |
| [`deploy/pi/prepare-host.sh`](../../deploy/pi/prepare-host.sh) | Requires `--check` (dry-run) or explicit `--apply`; supports `--root <dir>` staging | Supports standalone FAT32-safe boot prep (`--memory-cgroup-only` / `--phase boot`, no `--lan-subnet`, zero user/firewall/Stage B changes), Stage A vs. full scoping (`--stage stage-a\|full`, skipping Stage B `secure-home` user / `openfga` / `audit-buffer` / `/run/secure-home/secrets` under `stage-a`), interface preflight (`--lan-iface`, `--tailscale-iface`), and managed HA firewall profiles (`--ha-firewall-phase none\|phase1\|phase2`, preserved on repeat `--apply`); **fails closed (exit `2`, zero host mutation)** on damaged/corrupt/unreadable/invalid `provenance.json`, lingering `provenance.incomplete.json`, conflicting file phase records, or `lan_iface == tailscale_iface` (preventing accidental Stage B leakage; explicit recovery requires `--confirm-provenance-recovery` with BOTH explicit `--stage` and `--ha-firewall-phase`, incompatible with `--memory-cgroup-only`); installs `10-secure-home-table-scoped.conf`, keeps SSH hardening **disabled/deferred by default**, snapshots prior persistent configs and live `table inet secure_home_host` (`prior-secure-home-table.nft`/`.existed`/`.absent`/`.inspect_error`) into `/var/lib/secure-home/rollback/`, arms a 120s table-scoped `restore-remote-access.sh` rollback timer BEFORE mutating remote-access files (validating with `nft -c -f`, atomically restoring ONLY `table inet secure_home_host` while preserving Docker/Tailscale tables, never running `systemctl stop nftables.service` or global `flush ruleset`, verifying post-restore live kernel state, recording truthful `rollback-status.json` `restored`/`outcome`/`nftables_verified`/`errors`/`exit_code`, and exiting nonzero on any rollback failure), disarms the timer on abort/failure, verifies post-disable service state, and writes `/opt/secure-home/provenance.json` |
| [`deploy/pi/verify-host-readiness.sh`](../../deploy/pi/verify-host-readiness.sh) | Strictly read-only; supports `--root <dir>`, `--stage stage-a\|full`, `--expected-ha-firewall-phase none\|phase1\|phase2`, `--require-onboarding-ready` (`--onboarding-ready`), `--fixture-env`, & `--require-ssh-hardening` | Verifies Debian 13 ARM64, kernel `memory` cgroup controller, effective `journald` `Storage=persistent` + caps, Docker/`daemon.json`, `nftables` + `10-secure-home-table-scoped.conf` drop-in + on-disk AND **effective live kernel `table inet secure_home_host`** phase parity (rejecting `jump`/`goto`/`vmap` or broad accepts, failing closed with `MISSING_LIVE_TABLE`, `LIVE_INSPECTION_UNAVAILABLE`, `LIVE_FIREWALL_PHASE_MISMATCH`, or `ONBOARDING_NOT_READY` under `--require-onboarding-ready`; checks local kernel rules only — never replaces a separate human external reachability check), optional/deferred SSH posture, tiered host service policy (Bluetooth & Avahi retained), `unattended-upgrades`, 1Password (`op`)/`bws` ambient-token hygiene, stage-aware directories/`noswap` `tmpfs`, strict `provenance.json` integrity, and network determinism |
| [`deploy/pi/check-drift.sh`](../../deploy/pi/check-drift.sh) | Strictly read-only (on-disk configuration drift only — zero live `nft` inspection); supports `--root <dir>`, `--stage stage-a\|full`, `--require-ssh-hardening`, & `--json` | Compares live or staged files, permissions, directories, recorded `ha_firewall_phase`, and `provenance.json` against `host-baseline.manifest.json`; treats deferred `ssh_hardening` as `SKIPPED_OPTIONAL` and Stage B-only items under `stage-a` as `SKIPPED_STAGE_B`, failing closed on `DRIFTED`/`MISSING`/`UNREADABLE`, damaged/invalid provenance, conflicting per-file phase records, `lan_iface == tailscale_iface`, or `provenance.incomplete.json` (live kernel firewall inspection stays in `verify-host-readiness.sh`) |
| [`deploy/pi/backup-verify.sh`](../../deploy/pi/backup-verify.sh) | Explicit `--mode create\|verify`; fails closed without independent trust anchor; refuses `--restore-dir /` | Creates WAL-safe single-file SQLite snapshots + non-secret config archives (excluding `/run/secure-home/secrets`), verifies `PRAGMA integrity_check`, encrypts via **public-key-only `age`** (`--recipient-file`, refusing private keys on Pi) or symmetric `gpg`/`openssl`, emits `.manifest.json` + optional detached OpenSSH `ssh-keygen -Y sign` signature (`--sign-key`, namespace `secure-home-backup`), freezes private `0600` copies before auth, and **fails closed** on `verify` unless given an independent off-storage trust anchor (`--expected-sha256`, `--expected-manifest`, or `--allowed-signers` + `--signer-identity`; `--allow-adjacent-checksum-only` is a loud-warning bit-rot escape hatch) |

### Managed host file inventory (`host-baseline.manifest.json`)

Every managed file has one canonical source in `deploy/pi/` pinned by SHA-256 in
[`deploy/pi/host-baseline.manifest.json`](../../deploy/pi/host-baseline.manifest.json):

| Manifest ID | Repository template | Target host path | Owner:Group | Mode | Render mode |
|---|---|---|---|---|---|
| `docker-daemon` | `deploy/pi/docker-daemon.json` | `/etc/docker/daemon.json` | `root:root` | `0644` | `exact` |
| `journald-secure-home` | `deploy/pi/journald-secure-home.conf` | `/etc/systemd/journald.conf.d/99-secure-home.conf` | `root:root` | `0644` | `exact` |
| `nftables-table-scoped-dropin` | `deploy/pi/nftables-10-secure-home-table-scoped.conf` | `/etc/systemd/system/nftables.service.d/10-secure-home-table-scoped.conf` | `root:root` | `0644` | `exact` (table-scoped `ExecStop` override) |
| `nftables-home-pi` | `deploy/pi/nftables-home-pi.conf` | `/etc/nftables.conf` | `root:root` | `0640` | `parameterized` (`LAN_SUBNET`, `LAN_IFACE`, `TAILSCALE_IFACE`, `ha_firewall_phase`) |
| `sshd-hardening` | `deploy/pi/sshd-00-secure-home-hardening.conf` | `/etc/ssh/sshd_config.d/00-secure-home-hardening.conf` | `root:root` | `0644` | `exact` (**optional/deferred by default**, `--harden-ssh`) |
| `apt-auto-upgrades` | `deploy/pi/apt-20auto-upgrades` | `/etc/apt/apt.conf.d/20auto-upgrades` | `root:root` | `0644` | `exact` |
| `apt-unattended-security` | `deploy/pi/apt-51secure-home-unattended` | `/etc/apt/apt.conf.d/51secure-home-unattended` | `root:root` | `0644` | `exact` |
| `tmpfiles-secure-home` | `deploy/pi/tmpfiles-secure-home.conf` | `/etc/tmpfiles.d/secure-home.conf` | `root:root` | `0644` | `exact` (`stage-b` only — skipped by `--stage stage-a`) |
| `systemd-secrets-mount` | `deploy/pi/run-secure-home-secrets.mount` | `/etc/systemd/system/run-secure\x2dhome-secrets.mount` | `root:root` | `0644` | `parameterized` (`SECURE_HOME_UID`, `SECURE_HOME_GID`; `stage-b` only — skipped by `--stage stage-a`) |

---

## 3. Empirical Raspberry Pi OS gaps addressed by this baseline

Read-only inspection of the reference Raspberry Pi 5 host surfaced three subtle
Raspberry Pi OS defaults that silent checklists miss:

### 3.1 Kernel memory cgroup controller disabled by default

Raspberry Pi OS enables only `cpuset cpu io pids` in
`/sys/fs/cgroup/cgroup.controllers` by default. Without the `memory` controller,
Docker emits `WARNING: No memory limit support` and every Compose memory ceiling
(`256M`, `512M`) is **silently unenforced**, allowing a misbehaving container
to OOM the household host.

- **Remediation:** Run standalone FAT32-safe boot prep (which requires no
  `--lan-subnet` and modifies ONLY `/boot/firmware/cmdline.txt` +
  `/boot/firmware/cmdline.txt.bak`, touching zero users, firewall files, or
  Stage B resources):
  `sudo bash deploy/pi/prepare-host.sh --apply --memory-cgroup-only` (alias
  `--phase boot`), then reboot.
- **Verification:**

  ```sh
  grep -qw memory /sys/fs/cgroup/cgroup.controllers && echo "OK: memory cgroup active"
  ```

### 3.2 `systemd-journald` volatile override (`40-rpi-volatile-storage.conf`)

Raspberry Pi OS ships
`/usr/lib/systemd/journald.conf.d/40-rpi-volatile-storage.conf` forcing
`Storage=volatile` (RAM-only `8M`, erased on reboot) **even when
`/var/log/journal` exists on disk**. Checking only `[ -d /var/log/journal ]`
produces a false pass.

- **Remediation:** Install `deploy/pi/journald-secure-home.conf` at
  `/etc/systemd/journald.conf.d/99-secure-home.conf` so `99-*` sorts strictly
  after `40-*` and explicitly sets `Storage=persistent` alongside
  `SystemMaxUse=512M`, `SystemKeepFree=10G`, and `MaxRetentionSec=30day`.
- **Verification:** `verify-host-readiness.sh` inspects effective merged
  configuration via `systemd-analyze cat-config systemd/journald.conf` (and an
  equivalent drop-in precedence evaluator in `--root` staging mode) and fails
  unless effective `Storage=persistent` AND `SystemMaxUse` are set.

### 3.3 Tiered host service safety policy & owner-selected Track 4 host defaults

Do **not** blindly mask every non-server daemon on a household Pi. The host
baseline aligns with owner-selected Track 4 host planning defaults (headless
operation with recovery capability, opt-in autologin disable, Bluetooth & Avahi
retained, and opt-in printing / `ModemManager` disable only after confirming
zero operational dependencies):

| Tier | Units | Default `prepare-host.sh` action | `verify-host-readiness.sh` result if active | Rationale |
|---|---|---|---|---|
| **1. Mandatory disabled (verified post-disable)** | `rpcbind.socket`, `rpcbind.service`, `nfs-blkmap.service` | Disabled, masked, and verified inactive (`is-active`, `is-enabled`, port `111` closed) by default | **FAIL** (and FAIL if port 111 is listening) | Zero need on the Pi control plane; exposes `0.0.0.0:111` RPC surface |
| **2. Recommended opt-in hardening** | `ModemManager.service` | Unchanged unless `--disable-modem-manager` passed **after confirming zero operational dependencies** (verified post-disable) | **WARN** (advisory) | Known hazard that probes and disrupts USB Zigbee/Z-Wave/Thread serial dongles |
| **3. Retained by default (HA integrations)** | `bluetooth.service`, `avahi-daemon.socket`, `avahi-daemon.service` | **Retained by default** (`avahi-daemon` never auto-disabled) | **INFO only (never FAIL)** | Required for future Home Assistant Bluetooth and mDNS LAN integrations |
| **4. Owner-gated opt-in** | `cups.socket`, `cups.service`, `cups-browsed.service`, `lightdm.service`, console/display autologin | **Unchanged by default** (explicit `--disable-printing`/`--disable-cups`, `--disable-desktop`, `--disable-autologin` after confirming zero dependencies; verified post-disable) | **INFO only (never FAIL)** | Printing, desktop, and autologin removal require explicit owner confirmation while keeping local console recovery intact |

---

## 4. Third-party APT provenance and minimal production package set

A fresh production runtime Pi should install **only** verified official packages
and **exclude** developer tooling (`nvm`, `pnpm`, `uv`, `vscode-server`,
coding-agent CLIs) to enforce infrastructure separation and minimize attack
surface and disk churn: persistent general-purpose coding agents and
`home-agent-pi-operations` sessions belong on dedicated engineering
infrastructure (e.g., long-lived `tmux` / Claude Remote Control sessions on an
engineering host), never installed on the production Pi, while existing human
operator administration on the Pi via SSH, `tmux`, and `sudo` remains fully
supported.

### 4.1 Minimal Debian 13 (`trixie`) production packages

```sh
sudo apt-get update
sudo apt-get install -y --no-install-recommends \
  age \
  zstd \
  nftables \
  unattended-upgrades \
  apt-listchanges \
  sqlite3 \
  jq \
  ca-certificates \
  curl \
  gnupg \
  git
```

### 4.2 Official Docker Engine & Compose APT repository (signed-by deb822)

Install strictly from Docker's official Debian `arm64` repository with an
explicit per-repository keyring (never deprecated `apt-key` or `curl | sh`):

```sh
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod 0644 /etc/apt/keyrings/docker.asc

sudo tee /etc/apt/sources.list.d/docker.sources >/dev/null <<'EOF'
Types: deb
URIs: https://download.docker.com/linux/debian
Suites: trixie
Components: stable
Architectures: arm64
Signed-By: /etc/apt/keyrings/docker.asc
EOF

sudo apt-get update
sudo apt-get install -y --no-install-recommends \
  docker-ce docker-ce-cli containerd.io docker-compose-plugin
```

### 4.3 Official Tailscale APT repository (signed-by keyring)

```sh
sudo install -m 0755 -d /usr/share/keyrings
curl -fsSL https://pkgs.tailscale.com/stable/debian/trixie.noarmor.gpg \
  | sudo tee /usr/share/keyrings/tailscale-archive-keyring.gpg >/dev/null
curl -fsSL https://pkgs.tailscale.com/stable/debian/trixie.tailscale-keyring.list \
  | sudo tee /etc/apt/sources.list.d/tailscale.list >/dev/null

sudo apt-get update
sudo apt-get install -y --no-install-recommends tailscale
```

> **Infrastructure separation — exclude developer tooling and coding-agent CLIs on clean production builds:**
> Do not install `nvm`, Node/pnpm, `uv`, `vscode-server`, or coding-agent CLIs
> on a clean production Pi rebuild. Persistent general-purpose coding agents
> and `home-agent-pi-operations` sessions belong on dedicated engineering
> infrastructure (such as long-lived `tmux` / Claude Remote Control sessions on
> an engineering host) — never on the production Pi — without implying ambient
> administrative SSH access, interactive owner credentials, Docker socket
> access, unrestricted logs, household secrets, or GitHub write credentials.
> Any future Pi diagnostics run strictly through explicitly authorized,
> restricted, read-only observation interfaces; existing human operator
> administration via SSH, `tmux`, and `sudo` on the Pi remains supported. Run
> repository CI/build validation on engineering infrastructure or GitHub
> Actions, and deploy only digest-pinned `linux/arm64` OCI images once
> authorized.

---

## 5. External UniFi dependencies, Tailscale lifecycle, and WAN-down resilience

Consistent with [ADR-0002](../decisions/ADR-0002-adopt-hybrid-home-deployment-profile.md)
(UniFi network policies and Tailscale ACLs are reachability controls only, never
identity or authorization; Path B local household operation must have zero WAN
dependency):

1. **External UniFi network dependencies:**
   - Existing **UniFi** network policies (LAN VLAN/firewall isolation and
     gateway static DHCP reservation for wired `eth0`) are external
     infrastructure dependencies managed outside this repository (no real
     private IPs, MACs, or personal tailnet names are committed in Git).
   - Keep `wlan0` disabled (`sudo nmcli radio wifi off`) so all household LAN
     traffic stays deterministic on wired `eth0`.
2. **Dedicated Tailscale server identity & key-expiration hygiene:**
   - Interactive user-authenticated Tailscale nodes inherit tailnet key expiry
     (the pre-Stage-A reference-host node key was set to expire January 30,
     2027; the human owner completed Tailscale key-expiration remediation on
     `home-agent-pi` during Stage A closeout on `2027-01-01`).
   - On clean-media rebuilds (or when migrating further to a dedicated tagged
     server identity with restricted tailnet ACLs such as
     `tag:pi-control-plane`), enroll via a short-lived, single-use,
     pre-authorized auth key so server key expiry is managed explicitly as
     infrastructure rather than tied to a human login session:

     ```sh
     # Operator-executed only during authorized enrollment (never embed auth keys in scripts or Git):
     sudo tailscale up --auth-key="<EPHEMERAL_SINGLE_USE_TAGGED_AUTH_KEY>" --ssh=false
     ```

   - Keep `--ssh=false` so OpenSSH remains the single audited SSH daemon
     (existing SSH/`sudo`/`tmux` access stays preserved unless you later opt
     into `--harden-ssh`).
3. **Controlled updates (`--auto-update=false` vs maintenance windows):**
   - Review `tailscale set --auto-update=false` so `tailscaled` does not
     self-restart unexpectedly during active household operation; upgrade
     `tailscale` intentionally via APT during scheduled maintenance windows.
4. **Local NTP & RTC resilience:**
   - Configure a local router/LAN NTP server (if available) as `FallbackNTP` or
     primary `NTP=` in `/etc/systemd/timesyncd.conf.d/` and install a Raspberry
     Pi 5 RTC backup battery so cold boots during an ISP outage preserve valid
     timestamps for JWT/certificate expiry and audit logs.
5. **Zero MagicDNS dependency on Path B:**
   - Never point local control-plane or Home Assistant endpoints at
     `example.ts.net` MagicDNS hostnames or rely on `100.100.100.100` for local
     household paths. Use Docker Compose internal DNS (`household-openfga`) and
     static RFC 1918 LAN IPs / `/etc/hosts` `.home.arpa` entries.

---

## 6. Replacement-NVMe / fresh Debian 13 rebuild checklist

A full rebuild onto a replacement NVMe or fresh Raspberry Pi 5 requires
**exactly four inputs** — zero chat history and zero dependency on a specific
developer workstation:

1. **Pinned Git revision** of `secure-home-agent-platform` (verified commit SHA).
2. **Documented external prerequisites** (Debian 13 `trixie` `arm64` image,
   official Docker + Tailscale APT keyrings, external UniFi VLAN/firewall
   policy and static DHCP lease for `eth0`).
3. **Owner-controlled secrets** in **1Password** (preferred operator vault,
   aligned with `solar-pi`, holding owner credentials and primary custody of
   the private `age` recovery identity, complemented by optional secondary
   digital custody such as Bitwarden **and** a separate printed physical
   offline recovery sheet) — with Bitwarden Secrets Manager (`bws`) supported
   as an optional ADR-0025 machine-secret option, or local Home Assistant LLAT
   mint during an offline LAN emergency. Neither Bitwarden nor SSH hardening is
   required for standalone Home Assistant deployment.
4. **Latest verified encrypted backup archive** (`.tar.gz.enc` + `.sha256` +
   `.manifest.json`) created using public-key-only `age` (`--recipient-file`)
   from off-Pi storage.

### Pre-rebuild SSH preservation and verification loop safety

When preserving repositories, `git bundle` archives, or backup artifacts from a
host over SSH prior to clean-media rebuilds, follow four fail-closed rules:

1. **Always pass `ssh -n -o BatchMode=yes` inside `while IFS= read -r` loops**
   so `ssh` never consumes loop stdin or hangs prompting interactively.
2. **Validate discovered `.git` entries fail-closed (never discard stderr):**
   Capture stdout, stderr, and exit code separately from
   `git -C ${q_repo} rev-parse --is-inside-work-tree`. Accept strictly stdout
   `"true"` on `rc=0` (cleanly skipping `"false"` bare repos), skip `rc=128`
   **only** when line-anchored stderr matches strictly
   `^fatal: (not a git repository|invalid gitfile format)` without permission,
   ownership, or I/O errors (`permission denied`, `cannot open`,
   `unable to read`, `dubious ownership`, `input/output error`,
   `operation not permitted`, `stale file handle`) **AND** a remote `.git`
   classification probe confirms exact correspondence (`ABSENT` paired with
   `not a git repository`, or readable non-symlink `NON_GITDIR_FILE` whose
   first line does not start with `gitdir:` — such as an empty `uv` cache
   `.git` marker — paired with `invalid gitfile format`). Any `.git` directory
   (`DIR`), linked worktree `gitdir:` file (`GITDIR_FILE`, including broken or
   unreadable worktree admin dirs / `HEAD`), symlink (`SYMLINK`), unreadable
   file (`UNREADABLE_FILE`), probe/stderr mismatch, SSH transport / auth
   failure (`rc=255`), permission / ownership / I/O error, missing `git`
   (`rc=127`), or unexpected stdout/Git error **aborts nonzero immediately**.
3. **Run `git bundle verify` from a valid Git repository context** using an
   **absolute** `$CAPTURED_BUNDLE_PATH`
   (`git -C "$LOCAL_VALID_GIT_REPO" bundle verify -- "$CAPTURED_BUNDLE_PATH"`,
   because `git -C` changes working directory before resolving relative paths).
4. **Never append `|| true`** or swallow nonzero exit codes on any backup,
   checksum, signature, or `git bundle verify` verification command (reserve
   `|| true` strictly for genuinely optional discovery/teardown such as
   stopping an already-stopped timer or probing optional `mmcli`).

```bash
# Example fail-closed preservation verification pattern (operator workstation):
set -euo pipefail

REMOTE_HOST="${REMOTE_HOST:-<OPERATOR_USER>@<PI_STATIC_LAN_IP>}"
CANDIDATE_LIST="${CANDIDATE_LIST:-./candidate-repo-paths.txt}"
LOCAL_VALID_GIT_REPO="${LOCAL_VALID_GIT_REPO:-<LOCAL_VALID_GIT_REPO>}"
# Must be an absolute path (git -C changes working directory before resolving paths):
CAPTURED_BUNDLE_PATH="${CAPTURED_BUNDLE_PATH:-<ABSOLUTE_CAPTURED_BUNDLE_PATH>}"

err_file="$(mktemp)"
trap 'rm -f -- "$err_file"' EXIT

# 1. Discover genuine Git repositories on the remote host (skips only confirmed plain
#    non-repo dirs and readable non-gitdir .git markers like empty uv cache files; fails
#    closed on unreadable/corrupt .git dirs, inaccessible/dangling linked worktree gitdir
#    files, .git symlinks, SSH transport/auth, permission, ownership, I/O, or unknown Git
#    errors; OpenSSH joins remote args and evaluates them in the remote login shell, so
#    explicitly single-quote each path):
while IFS= read -r repo || [ -n "$repo" ]; do
  [ -n "$repo" ] || continue
  q_repo="'$(printf '%s' "$repo" | sed "s/'/'\\\\''/g")'"
  : > "$err_file"
  rc=0
  out="$(ssh -n -o BatchMode=yes "$REMOTE_HOST" \
    "git -C ${q_repo} rev-parse --is-inside-work-tree" 2>"$err_file")" || rc=$?
  if [ "$rc" -eq 0 ]; then
    case "$out" in
      true)
        printf 'verified repo: %s\n' "$repo"
        ;;
      false)
        printf 'skipped non-worktree repo: %s\n' "$repo" >&2
        ;;
      *)
        printf 'ERROR: unexpected git rev-parse stdout for %s: %s\n' "$repo" "$out" >&2
        exit 1
        ;;
    esac
  elif [ "$rc" -eq 128 ]; then
    err_text="$(cat "$err_file")"
    git_err_kind=""
    if grep -qiE '^fatal: not a git repository' "$err_file"; then
      git_err_kind="not_a_repo"
    elif grep -qiE '^fatal: invalid gitfile format' "$err_file"; then
      git_err_kind="invalid_gitfile"
    fi
    if [ -n "$git_err_kind" ] \
      && ! grep -qiE 'permission denied|cannot open|unable to read|dubious ownership|input/output error|operation not permitted|stale file handle' "$err_file"; then
      : > "$err_file"
      probe_rc=0
      probe_cmd="p=${q_repo}/.git; if [ -L \"\$p\" ]; then printf 'SYMLINK\\n'; elif [ -d \"\$p\" ]; then printf 'DIR\\n'; elif [ -f \"\$p\" ]; then if [ ! -r \"\$p\" ]; then printf 'UNREADABLE_FILE\\n'; elif ! first_line=\$(head -n 1 \"\$p\"); then printf 'READ_ERROR\\n'; elif printf '%s\\n' \"\$first_line\" | grep -qiE '^[[:space:]]*gitdir:'; then printf 'GITDIR_FILE\\n'; else printf 'NON_GITDIR_FILE\\n'; fi; elif [ -e \"\$p\" ]; then printf 'OTHER\\n'; else printf 'ABSENT\\n'; fi"
      probe_out="$(ssh -n -o BatchMode=yes "$REMOTE_HOST" "$probe_cmd" 2>"$err_file")" || probe_rc=$?
      if [ "$probe_rc" -ne 0 ]; then
        probe_err="$(cat "$err_file")"
        printf 'ERROR: SSH_PROBE_FAILED (rc=%s) for %s: %s\n' "$probe_rc" "$repo" "$probe_err" >&2
        exit "$probe_rc"
      fi
      if [ "$probe_out" = "ABSENT" ] && [ "$git_err_kind" = "not_a_repo" ]; then
        printf 'skipped non-repo path: %s\n' "$repo" >&2
      elif [ "$probe_out" = "NON_GITDIR_FILE" ] && [ "$git_err_kind" = "invalid_gitfile" ]; then
        printf 'skipped non-repo .git marker file: %s\n' "$repo" >&2
      elif [ "$probe_out" = "DIR" ]; then
        printf 'ERROR: UNREADABLE_OR_CORRUPT_GIT_DIR (probe=%s) for %s: %s\n' "$probe_out" "$repo" "$err_text" >&2
        exit 1
      elif [ "$probe_out" = "GITDIR_FILE" ]; then
        printf 'ERROR: INACCESSIBLE_OR_AMBIGUOUS_LINKED_WORKTREE (probe=%s) for %s: %s\n' "$probe_out" "$repo" "$err_text" >&2
        exit 1
      else
        printf 'ERROR: INACCESSIBLE_OR_AMBIGUOUS_GIT_ENTRY (probe=%s, git_err=%s) for %s: %s\n' "$probe_out" "$git_err_kind" "$repo" "$err_text" >&2
        exit 1
      fi
    else
      printf 'ERROR: git check failed (rc=%s) for %s: %s\n' "$rc" "$repo" "$err_text" >&2
      exit "$rc"
    fi
  else
    err_text="$(cat "$err_file")"
    printf 'ERROR: remote git check aborted (rc=%s) for %s: %s\n' "$rc" "$repo" "$err_text" >&2
    exit "$rc"
  fi
done < "$CANDIDATE_LIST"

# 2. Verify a captured git bundle strictly from inside a valid Git repository context
#    ($CAPTURED_BUNDLE_PATH MUST be an absolute path; NEVER suppress failure with `|| true`):
git -C "$LOCAL_VALID_GIT_REPO" bundle verify -- "$CAPTURED_BUNDLE_PATH"
```

### Step-by-step bare-metal rebuild procedure

```sh
# 1. Flash Debian 13 (trixie) ARM64 onto the replacement NVMe, configure wired eth0
#    and operator SSH access, and verify external UniFi static DHCP lease.

# 2. Install minimal production packages + official Docker & Tailscale repos (Section 4).

# 3. Clone repository at the pinned release commit (read-only reference copy):
git clone https://github.com/pulse-ops-ai/secure-home-agent-platform.git /tmp/secure-home-repo
cd /tmp/secure-home-repo
git checkout "<PINNED_GIT_COMMIT_SHA>"

# 4. Validate templates and manifests offline before touching the host:
bash deploy/pi/validate-config.sh
bash scripts/validate-scaffold.sh
bash scripts/scan-secrets.sh

# 5. Standalone FAT32-safe boot prep for kernel memory cgroups (no --lan-subnet,
#    zero firewall/user/Stage B changes), then reboot once:
sudo bash deploy/pi/prepare-host.sh --check --memory-cgroup-only
sudo bash deploy/pi/prepare-host.sh --apply --memory-cgroup-only
sudo systemctl reboot

# 6. After reboot, verify kernel memory cgroups are active, then preview host prep
#    (use `--stage stage-a` for Stage A standalone HA — skips Stage B secure-home user,
#    openfga/audit-buffer dirs, tmpfiles, and /run/secure-home/secrets mount; use
#    `--stage full` ONLY when Stage B control-plane deployment is authorized):
grep -qw memory /sys/fs/cgroup/cgroup.controllers && echo "OK: memory cgroup active"
sudo bash deploy/pi/prepare-host.sh --check \
  --stage stage-a \
  --lan-subnet "<LAN_SUBNET_CIDR>" \
  --ha-firewall-phase phase1

# 7. Apply host baseline idempotently (installs 10-secure-home-table-scoped.conf,
#    snapshots prior persistent /etc/nftables.conf, provenance.json, and live
#    `table inet secure_home_host` (`prior-secure-home-table.nft`), and arms a
#    120s table-scoped restore-remote-access.sh rollback timer BEFORE mutating
#    remote-access files; preserves existing SSH, sudo 010_pi-nopasswd, tmux,
#    Bluetooth, and Avahi by default; fails closed with exit 2 and zero mutation
#    if provenance.json is damaged or provenance.incomplete.json exists — recover
#    only with explicit --confirm-provenance-recovery + --stage + --ha-firewall-phase):
#    Optional flags (only after confirming zero dependencies):
#      --disable-modem-manager  --disable-printing  --disable-desktop  --disable-autologin
#    Optional deferred SSH hardening (ONLY after empirically verifying workstation pubkey login
#    via `ssh -o PubkeyAuthentication=yes -o PasswordAuthentication=no <host> true`):
#      --harden-ssh --confirm-ssh-pubkey-verified --operator-user "<OPERATOR_USER>"
#    Managed HA firewall transition (Stage A):
#      --ha-firewall-phase phase1  (before unclaimed HA onboarding)
#      --ha-firewall-phase phase2  (ONLY after owner account + MFA + Backup #1)
#    (Repeat `--apply` runs without `--ha-firewall-phase` preserve the recorded phase.)
sudo bash deploy/pi/prepare-host.sh --apply \
  --stage stage-a \
  --lan-subnet "<LAN_SUBNET_CIDR>" \
  --ha-firewall-phase phase1

# 8. Verify a SECOND SSH session connects cleanly, then disarm the rollback timer:
sudo systemctl stop secure-home-remote-rollback.timer 2>/dev/null || true

# 9. Verify live kernel firewall readiness AND on-disk configuration drift (both must exit 0;
#    replace `--expected-ha-firewall-phase phase1 --require-onboarding-ready` with
#    `--expected-ha-firewall-phase phase2` after Phase 2 transition, or `--stage full` ONLY
#    when authorized for Stage B; `check-drift.sh` checks on-disk config drift only):
sudo bash deploy/pi/verify-host-readiness.sh \
  --stage stage-a \
  --expected-ha-firewall-phase phase1 \
  --require-onboarding-ready
sudo bash deploy/pi/check-drift.sh --stage stage-a
# Note: `verify-host-readiness.sh` checks local kernel rules only — operators must
# still run a separate external reachability check from a workstation/LAN device
# before claiming external isolation or accessibility.
```

> **Stop here unless live deployment is authorized.** Step 10 below applies ONLY
> after Proposed ADR-0025 (`U10`), Proposed ADR-0026 (`U8`), and an explicit
> live deployment task contract are approved.

### Step 10 (Gated — post-authorization public-key backup & off-host verification)

1. **Create encrypted backups on the Pi with PUBLIC-KEY-ONLY `age` and verify
   off-host using independent trust anchors (private `age` recovery key NEVER
   lives on the Pi — store `AGE-SECRET-KEY-...` and trusted backup digests /
   `allowed_signers` strictly off-storage in owner's 1Password vault):**

   ```sh
   # Create a verified public-key-only encrypted backup on the Pi (`--recipient-file` holds
   # ONLY `age1...` public key(s); script fails closed if a private key is supplied;
   # optional `--sign-key` uses a dedicated Pi Ed25519 backup-signing key distinct from age):
   sudo bash deploy/pi/backup-verify.sh --mode create \
     --root / \
     --out-dir /var/lib/secure-home/backups \
     --cipher age \
     --recipient-file /opt/secure-home/config/backup-recipients.age.pub \
     --sign-key /etc/secure-home/backup-signing/id_ed25519

   # Record the printed archive SHA-256 and manifest off-storage in 1Password!
   # Off-host / workstation restore verification FAILS CLOSED unless an independent trust
   # anchor is supplied (`--expected-sha256` and/or `--expected-manifest` stop both forgery
   # and rollback/swap; `--allowed-signers` + `--signer-identity` proves origin authenticity):
   bash deploy/pi/backup-verify.sh --mode verify \
     --archive ./secure-home-backup.tar.gz.enc \
     --key-file "<WORKSTATION_TMPFS_AGE_IDENTITY_FILE>" \
     --restore-dir /tmp/secure-home-restore-staging \
     --cipher age \
     --expected-sha256 "<TRUSTED_ARCHIVE_SHA256_FROM_1PASSWORD>" \
     --allowed-signers "<OFF_STORAGE_ALLOWED_SIGNERS_FILE>" \
     --signer-identity "home-agent-pi-backup"
   ```

   *(Adjacent `.sha256` sidecars on backup storage are bit-rot helpers only and
   are refused by default unless `--allow-adjacent-checksum-only` is explicitly
   passed. Symmetric `--cipher gpg` or `--cipher openssl` with `--key-file`
   remain supported for offline fixtures and non-`age` workflows.)*

2. **Complete the offline-revocation RPO operator sign-off gate**
   ([`pi-deployment-baseline.md` §7.3](pi-deployment-baseline.md#73-explicit-rpo-and-rto-expectations)):
   audit any outage window preceding NVMe loss, prune expired guest tuples, and
   re-apply any unshipped local revocations before bringing traffic online.
3. **Re-materialize `/run/secure-home/secrets/*` (`0400`)** from 1Password
   (preferred) / `bws` or offline LAN recovery
   ([`pi-deployment-baseline.md` §5](pi-deployment-baseline.md#5-operator-credential-vault-boundary-1password-preferred-bws-compatible)),
   confirm `openfga migrate` and `(store_id, authorization_model_id)` pin parity,
   and record post-recovery verification results.

---

## 7. Power-loss recovery & RPO / RTO summary

Authoritative RPO/RTO targets and the full power-loss / WAN-severed drill
checklists are maintained in a single source of truth at
[`pi-deployment-baseline.md` §7.3 & §8](pi-deployment-baseline.md#73-explicit-rpo-and-rto-expectations).
Summary of operational expectations:

| Scenario | Target RPO | Target RTO | Live drill status |
|---|---|---|---|
| Container crash / Docker daemon restart | `0` (SQLite WAL + `live-restore: true`) | `< 1 min` | Pending authorized deployment |
| Power loss / cold reboot (strict ephemeral `noswap` `tmpfs` secrets) | `0` committed WAL / fsynced audit buffer | `< 15 min` (operator secret re-materialization) | **Unverified on live hardware** (host-level drill pending authorization) |
| Replacement NVMe / bare-metal rebuild (VPS reachable) | `<= 15 min` periodic encrypted export; `0` Git configs & VPS audit | `<= 60 min` | **Offline fixture verified only** (`tests/test_pi_infrastructure.py`); live hardware drill pending |
| NVMe loss after offline revocation during `wan_down`/`vps_down` | Bounded by unshipped local revocations | **Fail-closed until human operator audit sign-off** | Policy & staging checks defined; live drill pending |

---

## 8. Offline verification (safe anywhere — zero live mutation)

Run the offline validation and disposable-fixture test suite on any developer
workstation or CI runner:

```sh
bash deploy/pi/validate-config.sh
uv run pytest tests/test_pi_infrastructure.py
bash scripts/validate-scaffold.sh
bash scripts/scan-secrets.sh
```

What these offline tests **do** verify:
- Exact SHA-256 parity between `host-baseline.manifest.json` and every template.
- `prepare-host.sh --check --root <tmp>` makes zero writes; `--apply --root <tmp>`
  is byte-for-byte idempotent on repeat runs, enforces exact modes, rejects
  missing operator SSH `authorized_keys`, writes valid `provenance.json`, fails
  closed (`exit 2`, zero mutation) on damaged/incomplete provenance until
  explicit `--confirm-provenance-recovery --stage <stage-a|full> --ha-firewall-phase <none|phase1|phase2>`
  is supplied, and generates truthful table-scoped `restore-remote-access.sh` /
  `rollback-status.json` rollback artifacts (preserving Docker/Tailscale tables).
- `check-drift.sh --root <tmp>` exits `0` when compliant and exits `1` when any
  exact file, parameterized file, mode, file existence, or provenance record
  drifts (strictly on-disk configuration drift; zero live `nft` inspection).
- `verify-host-readiness.sh --root <tmp> --fixture-env <env>` fails closed when
  kernel `memory` cgroup is absent, when `40-rpi-volatile-storage.conf` forces
  `Storage=volatile` without `99-secure-home.conf`, when `rpcbind` is active,
  or when live kernel `table inet secure_home_host` is missing, unreadable, or
  mismatches `--expected-ha-firewall-phase` / `--require-onboarding-ready`,
  while keeping owner-gated units (`bluetooth`, `avahi-daemon`, `lightdm`,
  `cups`) non-fatal.
- `backup-verify.sh` creates an encrypted archive from a disposable WAL-mode
  SQLite DB + synthetic config, excludes `/run/secure-home/secrets`, detects
  archive tampering, restores into a clean staging directory, and verifies
  `PRAGMA integrity_check == ok`.

What these offline tests **do NOT** verify:
- Live Raspberry Pi 5 firmware boot, NVMe `ext4` journal recovery under real
  power loss, live kernel `nftables` / `sshd` reload, or live container runtime
  recovery. Those require a separately authorized hardware drill.

---

## 9. Undo / rollback

To revert host files installed by `prepare-host.sh` on a non-production Pi,
follow [`pi-deployment-baseline.md` §10](pi-deployment-baseline.md#10-undo--rollback)
with one critical **table-scoped `nftables` safety rule**:

- **Retain `/etc/systemd/system/nftables.service.d/10-secure-home-table-scoped.conf`
  while `nftables.service` stays active.** NEVER execute
  `sudo systemctl stop nftables.service` or
  `sudo systemctl disable --now nftables.service` unless
  `systemctl show -p ExecStop nftables.service` confirms the table-scoped
  `ExecStop=-/usr/sbin/nft delete table inet secure_home_host` override is
  loaded — Debian's stock `ExecStop=/usr/sbin/nft flush ruleset` wipes live
  Docker (`ip filter/nat`) and Tailscale (`inet tailscale`) firewall tables.
- **Inspect truthful rollback telemetry (`rollback-status.json`) after any
  automatic or manual rollback:** After `secure-home-remote-rollback` fires or
  `"$(cat /var/lib/secure-home/rollback/LATEST)/restore-remote-access.sh"` runs,
  inspect `"$(cat /var/lib/secure-home/rollback/LATEST)/rollback-status.json"`
  for `restored` (`true`/`false`), `outcome` (`"restored"`\|`"partial"`\|`"failed"`),
  `nftables_verified` (`true`/`false`), `errors`, and `exit_code`. Because
  `restore-remote-access.sh` exits nonzero (`1`) whenever live kernel
  `table inet secure_home_host` restoration cannot be confirmed, treat any
  `"partial"` or `"failed"` outcome as requiring manual inspection: review
  `errors`, check `sudo nft list table inet secure_home_host` and
  `sudo nft list tables` (confirming Docker/Tailscale tables remain intact),
  fix `/etc/nftables.conf`, and reload cleanly.
- **Recovering from damaged or incomplete provenance (`--confirm-provenance-recovery`):**
  If a rollback or interrupted run leaves `/opt/secure-home/provenance.incomplete.json`
  or `/opt/secure-home/provenance.json` becomes damaged/corrupt/invalid (or
  records identical `lan_iface` and `tailscale_iface`), `prepare-host.sh`
  refuses (`exit 2`, zero host mutation) so Stage A hosts can never silently
  leak into `full` Stage B provisioning. After inspecting `rollback-status.json`
  and current host state, re-establish explicit intent with BOTH `--stage` AND
  `--ha-firewall-phase` (incompatible with `--memory-cgroup-only`):

  ```sh
  sudo bash deploy/pi/prepare-host.sh --apply \
    --stage stage-a \
    --lan-subnet "<LAN_SUBNET_CIDR>" \
    --ha-firewall-phase phase1 \
    --confirm-provenance-recovery
  ```
- To drop only our host table safely without touching Docker or Tailscale, run
  `sudo nft delete table inet secure_home_host 2>/dev/null || true` (and
  `sudo systemctl disable nftables.service` without `--now` if disabling
  persistence), remove `/etc/apt/apt.conf.d/20auto-upgrades`,
  `/etc/apt/apt.conf.d/51secure-home-unattended`, and
  `/opt/secure-home/provenance.json`, and restore
  `/boot/firmware/cmdline.txt.bak` if `--memory-cgroup-only` or
  `--enable-memory-cgroup` was used.

---

## 10. Related documents

- [`INDEX.md`](INDEX.md) — Operational runbooks index
- [`pi-bootstrap.md`](pi-bootstrap.md) — Developer checkout & workspace toolchain bootstrap
- [`pi-deployment-baseline.md`](pi-deployment-baseline.md) — Host hardening, operator-side 1Password (preferred) / `bws` secret boundary, RPO/RTO targets, and power-loss drills
- [`deploy/pi/README.md`](../../deploy/pi/README.md) — Template inventory, resource caps, and operator scripts
- [`deploy/AGENTS.md`](../../deploy/AGENTS.md) — Deployment asset boundaries (no live execution by coding agents, no Kubernetes)
- [ADR-0002](../decisions/ADR-0002-adopt-hybrid-home-deployment-profile.md) — Hybrid-home deployment profile and local-first availability
- [ADR-0009](../decisions/ADR-0009-define-degraded-mode-and-offline-authorization.md) — Degraded-mode classes and fail-closed recovery
- [ADR-0014](../decisions/ADR-0014-promote-durable-lessons-into-canonical-architecture-and-portable-knowledge.md) — Canonical-home promotion rule (operational procedures live in `docs/operations/`, no `knowledge/` projection created)
