# Runbook: Raspberry Pi 5 reproducible infrastructure and recovery

Defines the reproducible host-infrastructure architecture, IaC tooling
evaluation, APT repository provenance, Tailscale WAN-down lifecycle, operator
entry points, drift detection, and replacement-NVMe / power-loss recovery
procedures for the Debian 13 (`trixie`) ARM64 Raspberry Pi 5 control-plane host.

> **Verification status — offline disposable-fixture verified ONLY (NO live Pi
> execution or hardware recovery drill yet):**
>
> - **Implemented and offline-fixture verified:** All host templates, SHA-256
>   manifest pinning (`deploy/pi/host-baseline.manifest.json`), static
>   configuration validation (`validate-config.sh`), idempotent staging apply
>   (`prepare-host.sh --check` / `--apply --root <tmp>`), drift detection
>   (`check-drift.sh`), readiness checks (`verify-host-readiness.sh --root`),
>   and encrypted SQLite backup/restore verification (`backup-verify.sh`) are
>   tested automatically against disposable offline fixtures in
>   [`tests/test_pi_infrastructure.py`](../../tests/test_pi_infrastructure.py).
> - **Pending authorized live execution:** Neither live host mutation nor a live
>   hardware power-loss / replacement-NVMe recovery drill has been executed on
>   physical Pi hardware. Do **not** treat offline fixture tests as proof of
>   live hardware recovery until an authorized live drill is performed and
>   recorded.
> - **Live service launch remains gated:** Deploying or starting Home Assistant,
>   Household OpenFGA, or `services/control-plane` stays blocked on Proposed
>   [ADR-0025](../decisions/ADR-0025-select-home-assistant-credential-strategy.md)
>   ([U10](../architecture/unresolved-decisions.md#u10)), Proposed
>   [ADR-0026](../decisions/ADR-0026-choose-household-openfga-topology.md)
>   ([U8](../architecture/unresolved-decisions.md#u8)), and explicit deployment
>   authorization.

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
| [`deploy/pi/prepare-host.sh`](../../deploy/pi/prepare-host.sh) | Requires `--check` (dry-run) or explicit `--apply`; supports `--root <dir>` staging | Idempotently creates `secure-home` dirs, renders/installs required managed configs, keeps SSH hardening **disabled/deferred by default** (opt-in `--harden-ssh --confirm-ssh-pubkey-verified` preserving existing SSH/`sudo`/`tmux`), snapshots prior persistent `nftables`/`sshd` configs into `/var/lib/secure-home/rollback/` with `restore-remote-access.sh`, arms 120s rollback BEFORE mutating remote-access files, rolls back automatically on `ERR`/`INT`/`TERM`, verifies post-disable service state, and writes `/opt/secure-home/provenance.json` |
| [`deploy/pi/verify-host-readiness.sh`](../../deploy/pi/verify-host-readiness.sh) | Strictly read-only; supports `--root <dir>`, `--fixture-env`, & `--require-ssh-hardening` | Verifies Debian 13 ARM64, kernel `memory` cgroup controller, effective `journald` `Storage=persistent` + caps, Docker/`daemon.json`, `nftables` `docker_user_guard`, optional/deferred SSH posture, tiered host service policy (Bluetooth & Avahi retained), `unattended-upgrades`, 1Password (`op`)/`bws` ambient-token hygiene, `noswap` `tmpfs`, `provenance.json`, and network determinism |
| [`deploy/pi/check-drift.sh`](../../deploy/pi/check-drift.sh) | Strictly read-only; supports `--root <dir>`, `--require-ssh-hardening`, & `--json` | Compares live or staged files, permissions, directories, and `provenance.json` against `host-baseline.manifest.json`; treats deferred `ssh_hardening` as `SKIPPED_OPTIONAL` by default, fails closed on `DRIFTED`/`MISSING`/`UNREADABLE` or incomplete-apply markers |
| [`deploy/pi/backup-verify.sh`](../../deploy/pi/backup-verify.sh) | Explicit `--mode create\|verify`; refuses `--restore-dir /` | Creates WAL-safe single-file SQLite snapshots + non-secret config archives (excluding `/run/secure-home/secrets`), verifies `PRAGMA integrity_check`, encrypts via **public-key-only `age`** (`--recipient-file`, refusing private keys on Pi) or symmetric `gpg`/`openssl`, emits `.enc.sha256` + manifest, and verifies off-host decrypt + exact manifest parity + staging restore |

### Managed host file inventory (`host-baseline.manifest.json`)

Every managed file has one canonical source in `deploy/pi/` pinned by SHA-256 in
[`deploy/pi/host-baseline.manifest.json`](../../deploy/pi/host-baseline.manifest.json):

| Manifest ID | Repository template | Target host path | Owner:Group | Mode | Render mode |
|---|---|---|---|---|---|
| `docker-daemon` | `deploy/pi/docker-daemon.json` | `/etc/docker/daemon.json` | `root:root` | `0644` | `exact` |
| `journald-secure-home` | `deploy/pi/journald-secure-home.conf` | `/etc/systemd/journald.conf.d/99-secure-home.conf` | `root:root` | `0644` | `exact` |
| `nftables-home-pi` | `deploy/pi/nftables-home-pi.conf` | `/etc/nftables.conf` | `root:root` | `0640` | `parameterized` (`LAN_SUBNET`) |
| `sshd-hardening` | `deploy/pi/sshd-00-secure-home-hardening.conf` | `/etc/ssh/sshd_config.d/00-secure-home-hardening.conf` | `root:root` | `0644` | `exact` (**optional/deferred by default**, `--harden-ssh`) |
| `apt-auto-upgrades` | `deploy/pi/apt-20auto-upgrades` | `/etc/apt/apt.conf.d/20auto-upgrades` | `root:root` | `0644` | `exact` |
| `apt-unattended-security` | `deploy/pi/apt-51secure-home-unattended` | `/etc/apt/apt.conf.d/51secure-home-unattended` | `root:root` | `0644` | `exact` |
| `tmpfiles-secure-home` | `deploy/pi/tmpfiles-secure-home.conf` | `/etc/tmpfiles.d/secure-home.conf` | `root:root` | `0644` | `exact` |
| `systemd-secrets-mount` | `deploy/pi/run-secure-home-secrets.mount` | `/etc/systemd/system/run-secure\x2dhome-secrets.mount` | `root:root` | `0644` | `parameterized` (`SECURE_HOME_UID`, `SECURE_HOME_GID`) |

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

- **Remediation:** Add `cgroup_enable=memory cgroup_memory=1` to the single line
  in `/boot/firmware/cmdline.txt` (manually or via
  `sudo bash deploy/pi/prepare-host.sh --apply --enable-memory-cgroup ...`) and
  reboot.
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
and **exclude** developer tooling (`nvm`, `pnpm`, `uv`, `vscode-server`, coding
agent CLIs) to minimize attack surface and disk churn.

### 4.1 Minimal Debian 13 (`trixie`) production packages

```sh
sudo apt-get update
sudo apt-get install -y --no-install-recommends \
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

> **Exclude developer tooling on clean runtime builds:** Do not install `nvm`,
> Node/pnpm, `uv`, `vscode-server`, or coding-agent CLIs on a clean production
> rebuild. Run repository CI/build validation on a developer workstation or
> GitHub Actions, and deploy only digest-pinned `linux/arm64` OCI images once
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
2. **Dedicated Tailscale server identity & restricted ACL (before January 30, 2027 key expiry):**
   - Interactive user-authenticated Tailscale nodes inherit tailnet key expiry
     (the current reference-host node key expires **January 30, 2027**), which
     would silently sever remote maintenance and VPS audit forwarding if left
     unmigrated.
   - Before **January 30, 2027**, migrate the Pi to a dedicated tagged server
     identity with restricted tailnet ACLs (for example, `tag:pi-control-plane`
     enrolled via a short-lived, single-use, pre-authorized auth key) so server
     key expiry is managed explicitly as infrastructure rather than tied to a
     human login session:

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
   aligned with `solar-pi`, holding owner credentials and private `age`
   recovery identity) — with Bitwarden Secrets Manager (`bws`) supported as an
   optional ADR-0025 machine-secret option, or local Home Assistant LLAT mint
   during an offline LAN emergency. Neither Bitwarden nor SSH hardening is
   required for standalone Home Assistant deployment.
4. **Latest verified encrypted backup archive** (`.tar.gz.enc` + `.sha256` +
   `.manifest.json`) created using public-key-only `age` (`--recipient-file`)
   from off-Pi storage.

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

# 5. Preview host preparation with --check (zero writes; SSH hardening stays deferred by default):
sudo bash deploy/pi/prepare-host.sh --check \
  --lan-subnet "<LAN_SUBNET_CIDR>" \
  --enable-memory-cgroup

# 6. Apply host baseline idempotently (snapshots prior persistent /etc/nftables.conf and
#    arms 120s restore-remote-access.sh rollback timer BEFORE mutating remote-access files;
#    preserves existing SSH, sudo 010_pi-nopasswd, tmux, Bluetooth, and Avahi by default):
#    Optional flags (only after confirming zero dependencies):
#      --disable-modem-manager  --disable-printing  --disable-desktop  --disable-autologin
#    Optional deferred SSH hardening (ONLY after empirically verifying workstation pubkey login
#    via `ssh -o PubkeyAuthentication=yes -o PasswordAuthentication=no <host> true`):
#      --harden-ssh --confirm-ssh-pubkey-verified --operator-user "<OPERATOR_USER>"
sudo bash deploy/pi/prepare-host.sh --apply \
  --lan-subnet "<LAN_SUBNET_CIDR>" \
  --enable-memory-cgroup

# 7. Verify a SECOND SSH session connects cleanly, then cancel the rollback timer:
sudo systemctl stop secure-home-remote-rollback.timer 2>/dev/null || true

# 8. Reboot once so /boot/firmware/cmdline.txt activates kernel memory cgroups:
sudo systemctl reboot

# 9. After reboot, verify readiness AND zero configuration drift (both must exit 0):
sudo bash deploy/pi/verify-host-readiness.sh
sudo bash deploy/pi/check-drift.sh
```

> **Stop here unless live deployment is authorized.** Step 10 below applies ONLY
> after Proposed ADR-0025 (`U10`), Proposed ADR-0026 (`U8`), and an explicit
> live deployment task contract are approved.

### Step 10 (Gated — post-authorization public-key backup & off-host verification)

1. **Create encrypted backups on the Pi with PUBLIC-KEY-ONLY `age` (private
   recovery key NEVER lives on the Pi — store `AGE-SECRET-KEY-...` strictly in
   owner's 1Password vault):**

   ```sh
   # Create a verified public-key-only encrypted backup on the Pi (`--recipient-file` holds
   # ONLY `age1...` public key(s); script fails closed if a private key is supplied):
   sudo bash deploy/pi/backup-verify.sh --mode create \
     --root / \
     --out-dir /var/lib/secure-home/backups \
     --cipher age \
     --recipient-file /opt/secure-home/config/backup-recipients.age.pub

   # Off-host / workstation restore verification (using private age identity retrieved
   # temporarily from owner's 1Password vault — NEVER persisted on the Pi):
   bash deploy/pi/backup-verify.sh --mode verify \
     --archive ./secure-home-backup.tar.gz.enc \
     --key-file "<WORKSTATION_TMPFS_AGE_IDENTITY_FILE>" \
     --restore-dir /tmp/secure-home-restore-staging \
     --cipher age
   ```

   *(Symmetric `--cipher gpg` or `--cipher openssl` with `--key-file` remain
   supported for offline fixtures and non-`age` workflows.)*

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
  missing operator SSH `authorized_keys`, and writes valid `provenance.json`.
- `check-drift.sh --root <tmp>` exits `0` when compliant and exits `1` when any
  exact file, parameterized file, mode, or file existence drifts.
- `verify-host-readiness.sh --root <tmp> --fixture-env <env>` fails closed when
  kernel `memory` cgroup is absent, when `40-rpi-volatile-storage.conf` forces
  `Storage=volatile` without `99-secure-home.conf`, or when `rpcbind` is active,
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
and additionally remove `/etc/apt/apt.conf.d/20auto-upgrades`,
`/etc/apt/apt.conf.d/51secure-home-unattended`, `/opt/secure-home/provenance.json`,
and restore `/boot/firmware/cmdline.txt.bak` if `--enable-memory-cgroup` was used.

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
