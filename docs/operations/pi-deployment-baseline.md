# Runbook: Raspberry Pi 5 deployment, secrets, logging, and recovery baseline

Defines the deterministic Debian 13 (`trixie`) ARM64 host-hardening baseline,
service-account and filesystem layout, operator-side 1Password (preferred) /
Bitwarden Secrets Manager (`bws`) credential boundary, bounded Docker/journald
logging limits, configuration provenance, backup/rebuild procedures, RPO/RTO
targets, and power-loss recovery drills for the household control-plane host.

> **Status: baseline documentation and reviewable templates ONLY — NOT YET
> AUTHORIZED FOR LIVE DEPLOYMENT.**
>
> Preparing and verifying the Pi host stops strictly before deploying or
> starting Home Assistant, Household OpenFGA, or `services/control-plane`. Live
> deployment remains gated on:
>
> 1. Formal acceptance of Proposed
>    [ADR-0025](../decisions/ADR-0025-select-home-assistant-credential-strategy.md)
>    ([U10](../architecture/unresolved-decisions.md#u10) / Issue #15 — Home
>    Assistant credential strategy);
> 2. Formal acceptance of Proposed
>    [ADR-0026](../decisions/ADR-0026-choose-household-openfga-topology.md)
>    ([U8](../architecture/unresolved-decisions.md#u8) / Issue #13 — Dedicated
>    Pi OpenFGA runtime and empirical `home-agent-pi` SQLite benchmarks);
> 3. Explicit live-deployment authorization under a separate task contract
>    (along with any remaining launch prerequisites in
>    [`unresolved-decisions.md`](../architecture/unresolved-decisions.md)).
>
> Coding agents must **never** apply these steps to a live host or run
> `docker compose up` ([`deploy/AGENTS.md`](../../deploy/AGENTS.md)).

## Audience and relationship to `pi-bootstrap.md`

- **Audience:** A human operator with local console or SSH access to the
  Raspberry Pi 5.
- **Companion runbooks:**
  - [`pi-bootstrap.md`](pi-bootstrap.md) covers initial repository checkout and
    developer toolchain verification (`uv`, Node/Corepack) on development
    machines.
  - [`pi-recovery-and-reproducibility.md`](pi-recovery-and-reproducibility.md)
    covers the IaC tool evaluation, official APT keyring provenance, Tailscale
    WAN-down lifecycle, idempotent operator scripts (`prepare-host.sh`,
    `validate-config.sh`, `check-drift.sh`, `backup-verify.sh`), and the
    replacement-NVMe rebuild checklist.
  - This runbook owns the host-hardening baseline, operator-side 1Password
    (preferred) / `bws` secret boundary, bounded logging limits, RPO/RTO
    targets, and power-loss recovery drills paired with
    [`deploy/pi/`](../../deploy/pi/README.md).

---

## 1. Verified reference host profile vs. portable templates

This runbook deliberately separates **observed facts on the reference host**
(`home-agent-pi`, verified via read-only inspection on 2026-12-28) from the
**portable templates** under [`deploy/pi/`](../../deploy/pi/README.md). No
template contains host-specific IP addresses, Tailscale node addresses, device
serials, or credentials; every step below applies cleanly to any Debian 13
ARM64 Raspberry Pi 5 (or equivalent >= 8 GiB RAM, >= 4-core ARM64 NVMe host)
verified with [`deploy/pi/verify-host-readiness.sh`](../../deploy/pi/verify-host-readiness.sh).

### Verified reference host (`home-agent-pi`, inspected 2026-12-28)

| Property | Verified value | Operational relevance |
|---|---|---|
| **Reference hostname** | `home-agent-pi` | Reference unit only; templates are hostname-agnostic |
| **Hardware** | Raspberry Pi 5 Model B Rev 1.1 (`aarch64`, 4 cores) | Target `linux/arm64` control-plane host ([ADR-0002](../decisions/ADR-0002-adopt-hybrid-home-deployment-profile.md)) |
| **Memory & swap** | `7.9 GiB` RAM (`~7.3 GiB` available at idle); `zram0` (`2 GiB`) + `loop0` (`2 GiB`) swap | Container memory limits must preserve `>= 2 GiB` OS/page-cache headroom; active `loop0` NVMe swap makes `noswap` mandatory on `/run/secure-home/secrets` (`tmpfs`, supported by Linux `6.12`) |
| **Storage** | `238.5 GiB` Samsung NVMe (`MZ9LQ256HBJD-00BVL`), `ext4`, `noatime`, `~212 GiB` free | Single consumer NVMe — authoritative durable history stays on the VPS ([ADR-0002](../decisions/ADR-0002-adopt-hybrid-home-deployment-profile.md)) |
| **OS & kernel** | Debian GNU/Linux 13.2 (`trixie`), Linux `6.12.47+rpt-rpi-2712` (`aarch64`) | Matches repository ARM64 target |
| **Logging & clock** | `/var/log/journal` directory present (empty) but `/usr/lib/systemd/journald.conf.d/40-rpi-volatile-storage.conf` forces `Storage=volatile` (8M RAM-only, lost on reboot); `systemd-timesyncd` active & synced | Must install `/etc/systemd/journald.conf.d/99-secure-home.conf` setting `Storage=persistent` + explicit `SystemMaxUse` to override `40-*` |
| **Container runtime** | Docker `29.7.1`, Docker Compose `v5.3.1` (`overlayfs`, `systemd` cgroups, `seccomp`, `cgroupns`); `/etc/docker/daemon.json` absent; kernel `memory` cgroup controller disabled (`cpuset cpu io pids` only) | Leave Docker 29 `overlayfs` snapshotter untouched; install hardened `/etc/docker/daemon.json`; add `cgroup_enable=memory cgroup_memory=1` to `/boot/firmware/cmdline.txt` and reboot so container memory limits are enforced |
| **Tooling present** | Node `v24.18.1` + `pnpm 11.18.0` (`~/.nvm`), Python `3.13.5` + `uv 0.12.1`, Git `2.47.3`, Bitwarden Secrets Manager CLI `bws 2.1.0` (`aarch64` at `/usr/local/bin/bws`) | `bws` is strictly for operator-side retrieval — never runtime Pi automation |
| **Networking posture** | Wired `eth0` via DHCP (needs static router reservation); `wlan0` DOWN; Tailscale `tailscale0` active with MagicDNS managing `/etc/resolv.conf` | Local Path B resolution must **not** depend on WAN or Tailscale MagicDNS |

### Observed host gaps remediated by this baseline

Read-only inspection of `home-agent-pi` identified ten concrete gaps that this
runbook and [`pi-recovery-and-reproducibility.md`](pi-recovery-and-reproducibility.md)
remediate deterministically before any future deployment:

1. **Kernel memory cgroup controller disabled by default:**
   `/boot/firmware/cmdline.txt` lacks `cgroup_enable=memory cgroup_memory=1`,
   leaving `/sys/fs/cgroup/cgroup.controllers` without `memory` and rendering
   Docker Compose memory limits (`256M`, `512M`) silently unenforced.
2. **Volatile `systemd-journald` override:** Raspberry Pi OS ships
   `/usr/lib/systemd/journald.conf.d/40-rpi-volatile-storage.conf` forcing
   `Storage=volatile` (RAM-only, lost on reboot) even when `/var/log/journal`
   exists, with no `/etc/systemd/journald.conf.d/99-secure-home.conf` override.
3. **No active host firewall:** `INPUT` policy is `accept`, `ufw` is absent,
   and `nftables.service` is inactive.
4. **SSH password authentication enabled:** `sshd` permits
   `PasswordAuthentication yes` on `0.0.0.0:22` and `[::]:22`.
5. **Unneeded RPC exposure & service safety nuances:** `rpcbind` listening on
   `0.0.0.0:111` / `[::]:111` and `nfs-blkmap` have zero need and must be
   disabled/masked; `ModemManager.service` is a known hazard for future USB
   Zigbee/Z-Wave/Thread serial dongles (recommended opt-in disable); while
   `bluetooth`, `avahi-daemon`, `lightdm`, and `cups` are explicitly kept
   **owner-gated opt-in** rather than blindly disabled.
6. **Unconfigured Docker daemon:** `/etc/docker/daemon.json` is absent, leaving
   container JSON logs unbounded and `live-restore` / `no-new-privileges` unset.
7. **No automatic security patching:** `unattended-upgrades` is not installed.
8. **Missing operational inspection utilities:** `sqlite3` and `jq` are absent
   (while clean production rebuilds exclude developer tooling such as `nvm`,
   `pnpm`, `uv`, `vscode-server`, and coding CLIs).
9. **Dynamic LAN lease & MagicDNS dependency risk:** `eth0` lacks a static
   router DHCP reservation, and Tailscale MagicDNS manages `/etc/resolv.conf`.
10. **No host configuration provenance / drift check:** No `/opt/secure-home/provenance.json`
    manifest tying installed host configs to reviewed Git SHA-256 templates.

---

## 2. Deterministic, idempotent Debian 13 ARM64 host-prep checklist

### Prerequisites

- Debian 13 (`trixie`) `aarch64` installed on NVMe root storage.
- Non-root operator account with `sudo` and **verified SSH public-key login
  already working** before modifying `sshd` or enabling `nftables`.
- Wired Ethernet (`eth0`) connected to the household LAN.
- Access to the repository working copy (see [`pi-bootstrap.md`](pi-bootstrap.md)).

### 2.1 Verify hardware, OS, storage, and clock sync

Run these read-only checks on any Debian 13 ARM64 candidate host:

```sh
cat /etc/os-release                        # expect: Debian GNU/Linux 13 (trixie)
uname -m && dpkg --print-architecture      # expect: aarch64 and arm64
nproc && free -h                           # expect: >= 4 cores, >= 7.5 GiB RAM
df -h / && findmnt -no FSTYPE,OPTIONS /    # expect: ext4 with noatime, >= 20 GiB free
timedatectl status                         # expect: System clock synchronized: yes
```

### 2.2 Install required operational packages and enable `fstrim.timer`

Every command below is idempotent and may be re-run safely:

```sh
sudo apt-get update
sudo apt-get install -y --no-install-recommends \
  nftables \
  unattended-upgrades \
  apt-listchanges \
  sqlite3 \
  jq \
  ca-certificates \
  curl

sudo systemctl enable --now fstrim.timer
```

### 2.3 Verify Docker Engine and Compose baseline

Confirm Docker and Compose are present and using `systemd` cgroups, `seccomp`,
and `cgroupns` (do **not** add the `secure-home` service user or any household
agent workload to the `docker` group):

```sh
docker --version
docker compose version
docker info --format 'Driver={{.Driver}} CgroupDriver={{.CgroupDriver}} Arch={{.Architecture}}'
```

---

## 3. Service account, filesystem layout, and permissions contract

### 3.1 Create the unprivileged `secure-home` service account

`secure-home` owns host-mounted data directories and `0400` credential files
consumed by non-root containers. It has no interactive login shell and holds
zero `sudo` or `docker` privileges:

```sh
if ! id -u secure-home >/dev/null 2>&1; then
  sudo adduser --system --group --no-create-home --shell /usr/sbin/nologin secure-home
fi

id secure-home
# Record the numeric UID and GID for future SECURE_HOME_UID / SECURE_HOME_GID bindings:
id -u secure-home
id -g secure-home
```

### 3.2 Canonical directory and ownership layout

| Path | Filesystem | Owner:Group | Mode | Purpose |
|---|---|---|---|---|
| `/opt/secure-home` | NVMe (`ext4`) | `root:secure-home` | `0750` | Reviewed deployment templates, provenance manifest, and read-only verification scripts |
| `/opt/secure-home/config` | NVMe (`ext4`) | `root:secure-home` | `0750` | Non-secret runtime configuration (topology config, `.fga` model pin manifest) |
| `/var/lib/secure-home` | NVMe (`ext4`) | `secure-home:secure-home` | `0750` | Persistent local operational state root |
| `/var/lib/secure-home/openfga` | NVMe (`ext4`) | `secure-home:secure-home` | `0700` | Dedicated Household OpenFGA SQLite DB & WAL (pending Proposed ADR-0026 acceptance) |
| `/var/lib/secure-home/audit-buffer` | NVMe (`ext4`) | `secure-home:secure-home` | `0700` | Local bounded audit spool during `vps_down` / `wan_down` ([ADR-0009](../decisions/ADR-0009-define-degraded-mode-and-offline-authorization.md)) |
| `/var/lib/secure-home/backups` | NVMe (`ext4`) | `root:root` | `0700` | Short-lived staging directory for encrypted off-Pi export archives prior to off-Pi transfer |
| `/var/lib/secure-home/rollback` | NVMe (`ext4`) | `root:root` | `0700` | Persistent remote-access rollback snapshots (`nftables.conf.orig`, opt-in `sshd` snapshot, and self-contained `restore-remote-access.sh`) |
| `/run/secure-home` | `tmpfs` (`/run`) | `root:secure-home` | `0750` | Ephemeral runtime parent directory |
| `/run/secure-home/secrets` | Dedicated `tmpfs` | `secure-home:secure-home` | `0700` | RAM-backed secret mount holding individual `0400` credential files (`noswap,noexec,nosuid,nodev,size=4m`) |

Create the persistent directories idempotently:

```sh
sudo install -d -o root -g secure-home -m 0750 /opt/secure-home /opt/secure-home/config
sudo install -d -o secure-home -g secure-home -m 0750 /var/lib/secure-home
sudo install -d -o secure-home -g secure-home -m 0700 \
  /var/lib/secure-home/openfga \
  /var/lib/secure-home/audit-buffer
sudo install -d -o root -g root -m 0700 /var/lib/secure-home/backups
```

### 3.3 Dedicated `tmpfs` mount for `/run/secure-home/secrets`

Configure a dedicated, size-bounded `tmpfs` mount via `systemd-tmpfiles` and a
systemd `.mount` unit so `/run/secure-home/secrets` is recreated automatically on
every boot with strict `0700` permissions and `noswap,noexec,nosuid,nodev`
(`noswap` is supported on Linux `6.12` and prevents secret bytes from paging out
to the active `2 GiB` `loop0` swap file on NVMe):

```sh
sudo tee /etc/tmpfiles.d/secure-home.conf >/dev/null <<'EOF'
d /run/secure-home 0750 root secure-home -
d /run/secure-home/secrets 0700 secure-home secure-home -
EOF
sudo systemd-tmpfiles --create /etc/tmpfiles.d/secure-home.conf

SECURE_HOME_UID="$(id -u secure-home)"
SECURE_HOME_GID="$(id -g secure-home)"

sudo tee '/etc/systemd/system/run-secure\x2dhome-secrets.mount' >/dev/null <<EOF
[Unit]
Description=Ephemeral noswap tmpfs for secure-home 0400 secret files
DefaultDependencies=no
Before=local-fs.target docker.service

[Mount]
What=tmpfs
Where=/run/secure-home/secrets
Type=tmpfs
Options=mode=0700,uid=${SECURE_HOME_UID},gid=${SECURE_HOME_GID},size=4m,noswap,noexec,nosuid,nodev

[Install]
WantedBy=local-fs.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now 'run-secure\x2dhome-secrets.mount'
findmnt -o TARGET,FSTYPE,OPTIONS --mountpoint /run/secure-home/secrets
```

#### Explicit trade-off: pure RAM `tmpfs` (`noswap`) vs. unattended cold-boot secret staging

Because `/run/secure-home/secrets` lives strictly in non-swappable RAM
(`tmpfs` with `noswap`), a power loss or cold reboot clears all `0400`
credential files and prevents secret pages from spilling to `loop0` NVMe swap:

- **Default baseline posture (strict ephemeral `tmpfs`):** Zero plaintext
  secret bytes ever touch the Pi NVMe. After a power loss or cold reboot,
  credentialed services fail closed cleanly (surfacing `home-assistant-auth` /
  `policy-decision-point` via `/ready` `HTTP 503` per
  [ADR-0009](../decisions/ADR-0009-define-degraded-mode-and-offline-authorization.md))
  until the human operator re-materializes `/run/secure-home/secrets/*` (online
  via `bws`, or offline over home LAN per §5.2). Deterministic R0 life-safety
  automations continue ungated regardless.
- **Unattended cold-boot alternative (explicit risk trade-off, not default):**
  If a household requires unattended recovery of credentialed services after a
  power loss during an ISP outage, an operator must explicitly choose either
  (a) host full-disk encryption / `systemd-creds` (`LoadCredentialEncrypted=`,
  noting Raspberry Pi 5 ships without a discrete TPM unless an add-on TPM HAT is
  installed) or (b) a root-owned `0700` sealed host staging directory
  (`/etc/secure-home/secrets`, `0400` files, excluded from Git, images, and
  unencrypted backups) copied into `/run/secure-home/secrets` at boot by a root
  oneshot unit. Never store secrets in `.env` files, Compose `environment:`, or
  world/group-readable paths under either posture.

---

## 4. Host hardening baseline

> **Reminder ([ADR-0002](../decisions/ADR-0002-adopt-hybrid-home-deployment-profile.md) &
> [`trust-boundaries.md`](../architecture/trust-boundaries.md)):** Host firewall
> rules, LAN segmentation, and Tailscale ACLs constrain **reachability only**.
> They never grant identity or authorization to any platform request.

### 4.1 Default-deny `nftables` firewall and `DOCKER-USER` guardrails

Docker creates `iptables-nft` `FORWARD` rules that can bypass a host's `input`
chain if a container publishes a port on `0.0.0.0`. This baseline applies two
layers together:

1. **Template rule:** Internal containers (`household-openfga`) publish zero
   host ports on `internal: true` bridges; `control-plane` binds strictly to
   `127.0.0.1`.
2. **Host firewall template ([`deploy/pi/nftables-home-pi.conf`](../../deploy/pi/nftables-home-pi.conf)):**
   Enforces `policy drop` on `inet secure_home_host input` (allowing only `lo`,
   established/related, rate-limited ICMP/ICMPv6, and SSH from Tailscale CGNAT
   `100.64.0.0/10` or the household LAN CIDR) AND enforces a `docker_user_guard`
   forward hook at `priority filter - 5` (before Docker's `filter` priority `0`
   / `DOCKER-USER` rules) dropping unsolicited external ingress to `docker0` and
   `br-*`.

Apply safely without risking remote SSH lockout or wiping Docker/Tailscale
firewall tables (installing the table-scoped `nftables.service` drop-in FIRST so
Debian's default `ExecStop=/usr/sbin/nft flush ruleset` can never wipe Docker or
Tailscale rules):

```sh
# 1. Install the table-scoped nftables.service ExecStop drop-in and reload systemd:
sudo install -d -o root -g root -m 0755 /etc/systemd/system/nftables.service.d
sudo install -o root -g root -m 0644 \
  deploy/pi/nftables-10-secure-home-table-scoped.conf \
  /etc/systemd/system/nftables.service.d/10-secure-home-table-scoped.conf
sudo systemctl daemon-reload

# 2. Copy the template to /etc/nftables.conf (or apply via prepare-host.sh --apply
#    --stage stage-a|full --lan-subnet <CIDR> [--lan-iface <iface>] [--ha-firewall-phase none|phase1|phase2]):
sudo install -o root -g root -m 0640 deploy/pi/nftables-home-pi.conf /etc/nftables.conf

# 3. Replace the RFC 5737 placeholder (192.0.2.0/24) with your real household LAN CIDR
#    and verify interface names via `ip -br link` before editing:
sudoedit /etc/nftables.conf

# 4. Syntax-check without applying:
sudo nft -c -f /etc/nftables.conf

# 5. Arm an automatic 120-second table-scoped rollback timer if applying over remote SSH:
sudo systemd-run --unit=nft-rollback --on-active=120s /usr/sbin/nft delete table inet secure_home_host

# 6. Apply ruleset immediately (rollback timer protects remote SSH):
sudo nft -f /etc/nftables.conf

# 7. Open a SECOND SSH session to verify connectivity, cancel the rollback timer,
#    and activate nftables.service so the unit is immediately active and persists across reboot:
sudo systemctl stop nft-rollback.timer 2>/dev/null || true
sudo systemctl enable --now nftables.service
sudo nft list table inet secure_home_host
```

Inspect Docker's complementary `DOCKER-USER` chain whenever Docker is running:

```sh
sudo nft list chain ip filter DOCKER-USER 2>/dev/null || true
```

### 4.2 SSH hardening (OPTIONAL / DEFERRED by default; OpenSSH first-match-wins)

> **Infrastructure Clarification — Deferred by Default:** Existing SSH
> authentication methods, `authorized_keys`, user accounts, `sudo` configuration
> (`010_pi-nopasswd`), and `tmux` workflows are **preserved by default**.
> `deploy/pi/prepare-host.sh` does **not** install
> `/etc/ssh/sshd_config.d/00-secure-home-hardening.conf` unless explicitly
> opted in with `--harden-ssh --confirm-ssh-pubkey-verified`, and standalone
> Home Assistant deployment does **not** require SSH hardening.

When you later choose to opt into pubkey-only SSH hardening:

OpenSSH evaluates `Include /etc/ssh/sshd_config.d/*.conf` using
**first-match-wins** precedence: the *first* matching directive wins, so a late
file such as `99-*` can be silently overridden by an earlier drop-in (for
example, `50-cloud-init.conf` setting `PasswordAuthentication yes`). Always name
the hardening drop-in `00-secure-home-hardening.conf`, inspect existing
drop-ins for conflicting directives, and **empirically verify workstation
public-key login first** (`ssh -o PubkeyAuthentication=yes -o PasswordAuthentication=no <OPERATOR_USER>@<PI_HOST> true`)
before applying `--harden-ssh --confirm-ssh-pubkey-verified`:

```sh
# Inspect existing drop-ins for conflicting PasswordAuthentication / PermitRootLogin entries:
sudo grep -rnEi '^[[:space:]]*(PasswordAuthentication|KbdInteractiveAuthentication|PermitRootLogin)' \
  /etc/ssh/sshd_config.d/ /etc/ssh/sshd_config 2>/dev/null || true

# Replace <OPERATOR_USER> with your non-root operator account (never secure-home).
sudo tee /etc/ssh/sshd_config.d/00-secure-home-hardening.conf >/dev/null <<'EOF'
# Hardened SSH drop-in (00-* wins under OpenSSH first-match-wins precedence).
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
AuthenticationMethods publickey
PermitEmptyPasswords no
X11Forwarding no
AllowAgentForwarding no
MaxAuthTries 3
ClientAliveInterval 300
ClientAliveCountMax 2
# Uncomment after verifying your operator username:
# AllowUsers <OPERATOR_USER>
EOF

sudo chmod 0644 /etc/ssh/sshd_config.d/00-secure-home-hardening.conf
sudo sshd -t
sudo systemctl reload ssh
sudo sshd -T | grep -E '^(passwordauthentication|kbdinteractiveauthentication|permitrootlogin|pubkeyauthentication|authenticationmethods) '
```

Test a brand-new SSH connection in a separate terminal before closing your
existing session.

### 4.3 Disable and mask unnecessary host services (tiered safety policy)

Follow a three-tier safety policy instead of blindly disabling every daemon:

1. **Mandatory disabled (applied by default in `prepare-host.sh`):**
   `rpcbind.socket`, `rpcbind.service`, and `nfs-blkmap.service` have zero need
   on the Pi and expose RPC port `111`:

   ```sh
   for unit in rpcbind.socket rpcbind.service nfs-blkmap.service; do
     if systemctl list-unit-files "$unit" --no-legend 2>/dev/null | grep -q .; then
       sudo systemctl disable --now "$unit" || true
       sudo systemctl mask "$unit" || true
     fi
   done
   ```

2. **Recommended opt-in hardening (`--disable-modem-manager`):**
   `ModemManager.service` probes USB serial devices and is a known hazard for
   future Zigbee/Z-Wave/Thread USB coordinators. Disable and mask it **only via
   opt-in after confirming zero operational dependencies**:

   ```sh
   sudo systemctl disable --now ModemManager.service && sudo systemctl mask ModemManager.service
   ```

3. **Owner-gated optional units (Bluetooth & Avahi retained by default):**
   - **Retained by default:** Keep `bluetooth.service` and `avahi-daemon`
     enabled so future Home Assistant Bluetooth and mDNS integrations work
     without host-level surprises.
   - **Opt-in printing disable (`--disable-printing` / `--disable-cups`):**
     Disable `cups.socket`, `cups.service`, and `cups-browsed.service` **only
     via opt-in after confirming zero printing dependencies**.
   - **Opt-in headless & autologin disable (`--disable-desktop`,
     `--disable-autologin`):** Headless operation with local console recovery
     capability and disabling automatic login are opt-in steps during future
     authorized host preparation (available in
     [`deploy/pi/prepare-host.sh`](../../deploy/pi/prepare-host.sh)).
   - **Post-disable verification:** `prepare-host.sh` verifies every targeted
     disabled/masked unit reports inactive and `masked`/`disabled` (and port
     `111` closed for `rpcbind`) before reporting success.

```sh
# Confirm port 111 is no longer listening and only expected sockets remain:
sudo ss -tulnp
```

### 4.4 Enable security-only `unattended-upgrades`

Configure Debian 13 `trixie-security` unattended patches with automatic reboots
disabled so kernel updates never cause an unexpected mid-day household outage
(monitor `/var/run/reboot-required` during maintenance windows). Explicitly
`#clear` both inherited `Unattended-Upgrade::Origins-Pattern` and
`Unattended-Upgrade::Allowed-Origins` lists before declaring the security-only
origin pattern so earlier APT fragments (such as `50unattended-upgrades`) cannot
append non-security origins:

```sh
sudo tee /etc/apt/apt.conf.d/20auto-upgrades >/dev/null <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
APT::Periodic::AutocleanInterval "7";
EOF

sudo tee /etc/apt/apt.conf.d/51secure-home-unattended >/dev/null <<'EOF'
#clear Unattended-Upgrade::Origins-Pattern;
#clear Unattended-Upgrade::Allowed-Origins;

Unattended-Upgrade::Origins-Pattern {
  "origin=Debian,codename=${distro_codename}-security,label=Debian-Security";
};
Unattended-Upgrade::Remove-Unused-Dependencies "true";
Unattended-Upgrade::Automatic-Reboot "false";
EOF

apt-config dump Unattended-Upgrade::Origins-Pattern Unattended-Upgrade::Allowed-Origins
sudo unattended-upgrade --dry-run --debug | tail -n 30
```

### 4.5 Network determinism, UniFi external dependencies & zero-WAN local resolution

1. **External UniFi network dependencies:** Household LAN VLAN/firewall
   isolation policies and the wired `eth0` static DHCP reservation are managed
   externally on the household **UniFi** gateway/controller (not authored in
   this repository; zero real private IPs, MACs, or personal tailnet names are
   committed here). Bind `eth0`'s MAC address to a static DHCP reservation in
   UniFi so the Pi's local IP never shifts after router or power restarts.
   UniFi firewall rules remain reachability controls only and never substitute
   for platform identity or authorization ([ADR-0002](../decisions/ADR-0002-adopt-hybrid-home-deployment-profile.md)).
2. **Keep `wlan0` disabled:** Prevent dual-homed routing asymmetry and remove
   unnecessary wireless exposure:

   ```sh
   sudo nmcli radio wifi off 2>/dev/null || sudo rfkill block wifi
   ```

3. **Decouple local household resolution from Tailscale MagicDNS (critical):**
   On `home-agent-pi`, Tailscale MagicDNS manages `/etc/resolv.conf`
   (`100.100.100.100`). During a WAN outage, external DNS fails and MagicDNS
   must never sit on the Path B local household dependency chain
   ([ADR-0002](../decisions/ADR-0002-adopt-hybrid-home-deployment-profile.md)):
   - Pi-local container-to-container calls (such as `control-plane` →
     `household-openfga`) use Docker Compose internal DNS on an `internal: true`
     bridge network or host loopback (`127.0.0.1`).
   - Any LAN-reachable Home Assistant endpoint uses a static RFC 1918 LAN IP
     reservation (and optional static `/etc/hosts` entry using the RFC 8375
     `.home.arpa` local domain, e.g. `<HA_STATIC_LAN_IP> homeassistant.home.arpa`)
     — **never** a `.ts.net` MagicDNS hostname or public DNS record.
   - Verify local resolution works without WAN DNS via `getent hosts homeassistant.home.arpa`
     (once configured during authorized deployment).

---

## 5. Operator credential vault boundary (1Password preferred; `bws` compatible)

> **Infrastructure Clarification — Vault Preference & Standalone HA Boundary:**
> **1Password** (`op` CLI, aligned with the `solar-pi` operating model) is the
> **preferred operator credential vault** for owner credentials, off-host
> backup recovery keys (`AGE-SECRET-KEY-...`), and operator-side secret
> retrieval. Bitwarden Secrets Manager (`bws`) remains a supported/compatible
> machine-secret option for future Proposed
> [ADR-0025](../decisions/ADR-0025-select-home-assistant-credential-strategy.md)
> workflows. **Neither Bitwarden (`bws`) nor SSH hardening is required for
> standalone Home Assistant deployment.**

Aligned with Proposed
[ADR-0025 §3 & §6](../decisions/ADR-0025-select-home-assistant-credential-strategy.md).
**No live credentials are provisioned by this runbook** until ADR-0025 and
ADR-0026 are accepted and live deployment is authorized.

### Non-negotiable custody invariants

1. **Zero secrets in tracked or built artifacts:** Never place credentials in
   Git, `.env` files, Compose `environment:` blocks, CLI arguments (`argv`),
   Docker image layers, VPS PostgreSQL/TimescaleDB, or OKF `knowledge/`.
2. **Zero runtime vault or WAN startup dependency:** `services/control-plane`,
   `household-openfga`, and every container on the Pi **never** receive
   `OP_SERVICE_ACCOUNT_TOKEN` or `BWS_ACCESS_TOKEN`, **never** import a vault
   SDK, and **never** call 1Password or Bitwarden APIs at boot or runtime.
3. **Zero ambient vault-token persistence on the Pi:** Neither
   `OP_SERVICE_ACCOUNT_TOKEN` nor `BWS_ACCESS_TOKEN` may **ever** be saved in
   `~/.bashrc`, `~/.profile`, `/etc/environment`, systemd units, or shell
   history. Retrieve secrets on the operator workstation via 1Password (`op read`
   — preferred) or `bws` (optional ADR-0025 compatible path) and stream raw
   bytes over SSH stdin directly into `/run/secure-home/secrets` (`tmpfs`).
4. **Zero secret stdout output:** Every retrieval writes directly to a
   `0600` → `0400` sibling temporary file inside `/run/secure-home/secrets`
   (`tmpfs`), flushes (`sync`), and atomically renames (`mv -f`) without ever
   echoing secret bytes to stdout, stderr, or process command lines.
5. **Single-boundary confinement:** Only credential-holding B6/B5 services mount
   their respective `/run/secrets/*` `0400` file; household agent runner
   sandboxes (B4), `services/runner-control`, `apps/web`, and
   `services/workers/*` receive zero secret mounts.

```mermaid
flowchart LR
    OP["Human operator (online workstation or ephemeral SSH session)"]
    VAULT["Operator Vault: 1Password (preferred, op CLI) or Bitwarden (bws compatible)"]

    subgraph PI["Raspberry Pi 5 (zero runtime WAN or vault CLI dependency)"]
        TMPFS["/run/secure-home/secrets (tmpfs, mode 0700, noswap/noexec/nosuid/nodev)"]
        FILE["0400 file owned by secure-home UID/GID (atomic temp + rename)"]
        SVC["Future credential-holding container (read-only mount /run/secrets/*)"]
        RUN["Future B4 household agent sandboxes and runner-control"]
    end

    OP -->|"1. Short-lived op / bws session (zero stdout, unset token after)"| VAULT
    OP -->|"2. Atomic 0400 write into tmpfs (never .env or Compose env)"| TMPFS
    TMPFS --> FILE
    FILE -->|"3. Docker Compose secrets: read-only mount"| SVC
    RUN -.->|"BLOCKED: zero secret mount, zero vault tokens"| TMPFS
```

### 5.1 Atomic operator-side materialization pattern (zero stdout, atomic swap)

The preferred path runs **1Password (`op read`)** (aligned with `solar-pi`;
Bitwarden `bws` remains supported as an optional ADR-0025 compatible path) on
the operator's trusted workstation and streams raw secret bytes over SSH stdin
into a remote `sudo bash -c '...'` atomic writer on the Pi so neither
`OP_SERVICE_ACCOUNT_TOKEN` nor `BWS_ACCESS_TOKEN` ever enters the Pi's memory.

> **Important stdin rule:** Never combine a pipe (`op read ... | ssh ...` or
> `bws | jq | ssh ...`) with a heredoc (`<<'REMOTE'`) on the same `ssh` command
> — the heredoc replaces the pipe as `ssh`'s stdin and writes zero secret bytes.
> Pass the remote writer command via `-c '...'` so `ssh` stdin carries **only**
> the secret bytes, and use `op read --no-newline` / `jq -j` for raw bearer
> credentials so no trailing newline is appended.

Allowed target filenames in `/run/secure-home/secrets`:

- `ha_read_token` — raw Home Assistant LLAT mounted at `/run/secrets/ha_read_token` in `control-plane` (post-ADR-0025).
- `openfga_client_key` — raw OpenFGA bearer key mounted at `/run/secrets/openfga_client_key` in `control-plane` (post-ADR-0026).
- `openfga_authn_config.yaml` — native OpenFGA Viper configuration file mounted at `/etc/openfga/config.yaml` inside distroless `openfga/openfga` (which has no `_FILE` env var; declares `authn.method: preshared` and `authn.preshared.keys`, post-ADR-0026).

```sh
# Run on the OPERATOR WORKSTATION (replace placeholders only after ADR-0025/0026
# acceptance and explicit deployment authorization).
# Disables command tracing and sets restrictive umask.
set -euo pipefail
set +x
umask 077

# Portable helper: validates target filename locally and passes the remote atomic
# writer via `sudo bash -ceu "..." _ <name>` (POSIX /bin/sh-safe, zero stdin
# collision with ssh, and rejects non-tmpfs or non-noswap targets).
push_secret() {
  local target_name="$1"
  case "$target_name" in
    ha_read_token|openfga_client_key|openfga_authn_config.yaml) ;;
    *) echo "Refusing unexpected secret filename" >&2; return 2 ;;
  esac
  ssh "<OPERATOR_USER>@<PI_HOST>" 'sudo bash -ceu "
    set -o pipefail; set +x; umask 077
    NAME=\$1
    case \$NAME in
      ha_read_token|openfga_client_key|openfga_authn_config.yaml) ;;
      *) echo Refusing_unexpected_secret_filename >&2; exit 2 ;;
    esac
    DIR=/run/secure-home/secrets
    test -d \"\$DIR\"
    MNT=\$(findmnt -no FSTYPE,OPTIONS --mountpoint \"\$DIR\")
    read -r FS OPTS <<< \"\$MNT\"
    test \"\$FS\" = tmpfs
    case ,\$OPTS, in *,noswap,*) ;; *) echo Missing_noswap_mount_option >&2; exit 2 ;; esac
    TMP=\$(mktemp \"\${DIR}/.\${NAME}.tmp.XXXXXX\")
    trap \"rm -f \\\"\$TMP\\\"\" EXIT
    cat > \"\$TMP\"
    test -s \"\$TMP\"
    chown secure-home:secure-home \"\$TMP\"
    chmod 0400 \"\$TMP\"
    sync \"\$TMP\"
    mv -f \"\$TMP\" \"\${DIR}/\${NAME}\"
    trap - EXIT
  " _ '"$target_name"
}

# Option A (PREFERRED — 1Password CLI `op`, aligned with solar-pi):
# Sign in interactively on your operator workstation (`eval "$(op signin)"`), never on the Pi.
op read --no-newline "op://<VAULT>/<HA_READ_ITEM>/credential" | push_secret "ha_read_token"
op read --no-newline "op://<VAULT>/<OPENFGA_KEY_ITEM>/credential" | push_secret "openfga_client_key"
op read --no-newline "op://<VAULT>/<OPENFGA_KEY_ITEM>/credential" \
  | jq -Rs '{authn: {method: "preshared", preshared: {keys: [.]}}}' \
  | push_secret "openfga_authn_config.yaml"

# Option B (COMPATIBLE ADR-0025 OPTION — Bitwarden Secrets Manager `bws`):
# read -r -s -p "BWS machine access token: " BWS_ACCESS_TOKEN; printf '\n'
# export BWS_ACCESS_TOKEN; trap 'unset BWS_ACCESS_TOKEN' EXIT
# bws secret get "<BWS_HA_READ_UUID>" | jq -j '.value' | push_secret "ha_read_token"
# bws secret get "<BWS_OPENFGA_KEY_UUID>" | jq -j '.value' | push_secret "openfga_client_key"
# bws secret get "<BWS_OPENFGA_KEY_UUID>" \
#   | jq '{authn: {method: "preshared", preshared: {keys: [.value]}}}' \
#   | push_secret "openfga_authn_config.yaml"
# unset BWS_ACCESS_TOKEN
```

Verify permissions on the Pi without ever printing file contents:

```sh
sudo stat -c '%a %U:%G %s bytes %n' /run/secure-home/secrets/*
# Expect mode 400, owner secure-home:secure-home, non-zero byte count
```

#### Standalone Docker Compose `secrets:` caveats (permissions & rotation)

1. **Host permissions are authoritative:** In standalone (non-Swarm) Docker
   Compose, file-based `secrets:` are bind mounts and the Compose `mode: 0400`
   field is advisory. Access control is enforced by the host file's `0400`
   permissions and `secure-home:secure-home` (`SECURE_HOME_UID:SECURE_HOME_GID`)
   ownership set by the atomic writer above.
2. **Inode pinning on single-file bind mounts:** Binding a single file pins the
   original host inode inside the running container. Because `mv -f` atomically
   swaps in a new inode, rotating a secret requires recreating or restarting the
   consuming container (once authorized, e.g. `docker compose up -d --force-recreate <service>`)
   so it opens the new inode — unless the service mounts the parent read-only
   secret directory instead of individual files.

### 5.2 Offline-LAN emergency recovery when WAN / `bws` is unreachable

Consistent with Proposed
[ADR-0025 §6.5](../decisions/ADR-0025-select-home-assistant-credential-strategy.md):
if the Pi reboots during a WAN outage (clearing `tmpfs`) and `bws` cannot be
reached:

1. Connect directly over the local household LAN (`eth0` static reservation).
2. Sign into Pi-local Home Assistant as the dedicated non-admin `local_only: true`
   service user (`svc_platform_ha_read` once authorized) and mint a fresh
   bounded LLAT.
3. Pipe the token via stdin into the same atomic `0400` writer into
   `/run/secure-home/secrets/ha_read_token` (zero stdout, zero NVMe write).
4. Reload the credential-holding service and confirm `/ready` recovers.
5. Once WAN returns, reconcile the new token and rotation metadata back into
   Bitwarden Secrets Manager (`bws`) and revoke the superseded LLAT in Home
   Assistant.

---

## 6. Bounded disk growth and logging baseline

Unbounded container logs or systemd journals will exhaust a 238.5 GiB NVMe
during a fault loop and freeze SQLite writes. Both layers are capped explicitly.

### 6.1 Docker Engine (`/etc/docker/daemon.json`)

Install [`deploy/pi/docker-daemon.json`](../../deploy/pi/docker-daemon.json)
(validates `json-file` `10m` × `5` compressed log caps, `live-restore: true`,
`no-new-privileges: true`, `icc: false`, `userland-proxy: false`, and `nofile`
ulimits while leaving Docker 29.7.1's `overlayfs` snapshotter intact). Note that
with `"userland-proxy": false`, Docker routes loopback-published ports such as
`127.0.0.1:3000:3000` via kernel netfilter and `route_localnet=1`, which serves
IPv4 `127.0.0.1` only (not IPv6 `[::1]`):

```sh
python3 -m json.tool deploy/pi/docker-daemon.json >/dev/null
sudo install -o root -g root -m 0644 deploy/pi/docker-daemon.json /etc/docker/daemon.json
sudo systemctl restart docker
docker info --format 'Logging={{.LoggingDriver}} LiveRestore={{.LiveRestoreEnabled}} Driver={{.Driver}}'
```

### 6.2 Persistent `systemd-journald` drop-in

Raspberry Pi OS ships `/usr/lib/systemd/journald.conf.d/40-rpi-volatile-storage.conf`
forcing `Storage=volatile` (RAM-only, lost on reboot) even when
`/var/log/journal` exists. Install
[`deploy/pi/journald-secure-home.conf`](../../deploy/pi/journald-secure-home.conf)
at `99-secure-home.conf` so it sorts lexically after `40-*` and explicitly
restores `Storage=persistent` alongside `Compress=yes`, `SystemMaxUse=512M`,
`SystemKeepFree=10G`, `SystemMaxFileSize=64M`, `MaxRetentionSec=30day`, and
`RuntimeMaxUse=128M`:

```sh
sudo install -d -o root -g root -m 0755 /etc/systemd/journald.conf.d
sudo install -o root -g root -m 0644 \
  deploy/pi/journald-secure-home.conf \
  /etc/systemd/journald.conf.d/99-secure-home.conf
sudo systemctl restart systemd-journald
systemd-analyze cat-config systemd/journald.conf | grep -E '^(Storage|SystemMaxUse|SystemKeepFree|MaxRetentionSec)='
journalctl --disk-usage
```

### 6.3 Local audit-buffer and NVMe headroom budgets

- **NVMe free-space thresholds:** Maintain `>= 20%` free (`>= 45 GiB` on a
  `238.5 GiB` NVMe; baseline verified `~212 GiB` free). Warning alert at `75%`
  used; critical alert and read-only diagnostic freeze at `85%` used.
- **Local audit buffer (`/var/lib/secure-home/audit-buffer`):** Target cap
  `<= 512 MiB` during `vps_down` / `wan_down`. Per
  [ADR-0009](../decisions/ADR-0009-define-degraded-mode-and-offline-authorization.md),
  if the local audit buffer is full or unwritable, sensitive actions **must fail
  closed** rather than proceeding unrecorded.

---

## 7. Configuration provenance, backup, rebuild, and RPO / RTO expectations

### 7.1 Configuration provenance record

Record non-secret deployment provenance in `/opt/secure-home/provenance.json`
whenever baseline host configs or authorized service manifests change:

- Exact Git commit SHA of `secure-home-agent-platform`
- SHA-256 digests of installed host configs (`/etc/docker/daemon.json`,
  `/etc/systemd/journald.conf.d/99-secure-home.conf`, `/etc/nftables.conf`,
  `/etc/ssh/sshd_config.d/00-secure-home-hardening.conf`)
- Exact immutable `linux/arm64` OCI image digests (`@sha256:...` — never
  floating tags, per [`deploy/AGENTS.md`](../../deploy/AGENTS.md))
- Pinned OpenFGA `(store_id, authorization_model_id)` ↔ `policy_model_version`
  manifest (Proposed [ADR-0026 §5](../decisions/ADR-0026-choose-household-openfga-topology.md))

Generate a host-config checksum snapshot (strictly non-secret):

```sh
sudo sha256sum \
  /etc/docker/daemon.json \
  /etc/systemd/journald.conf.d/99-secure-home.conf \
  /etc/nftables.conf \
  /etc/ssh/sshd_config.d/00-secure-home-hardening.conf
```

### 7.2 Authoritative state classification & backup boundary

Per [ADR-0002](../decisions/ADR-0002-adopt-hybrid-home-deployment-profile.md)
and Proposed
[ADR-0026 §3](../decisions/ADR-0026-choose-household-openfga-topology.md), the
Pi is a rebuildable operational node — never the sole authoritative vault:

| State class | Authoritative source | Backup mechanism | Encrypted before leaving Pi? |
|---|---|---|---|
| Host hardening templates, Compose definitions, `.fga` household authorization model, canonical topology config | **Git** (`secure-home-agent-platform`) | Standard Git remote + reviewed commit SHAs | Public/internal repo (zero secrets) |
| Telemetry, durable audit history, run evidence | **VPS PostgreSQL/TimescaleDB** (B7) | VPS database backup policy | Transport encrypted over Tailscale |
| Service credentials, `age` recovery keys, & rotation metadata | **1Password** (preferred operator vault, aligned with `solar-pi`); **Bitwarden (`bws`)** compatible ADR-0025 option | Encrypted owner vault (operator-side only; private `age` recovery keys NEVER stored on Pi) | Always encrypted in vault; never placed in Pi/VPS data backups |
| Pi-local Household OpenFGA SQLite tuples (post-ADR-0026) | Pi operational SQLite (direct local write) + **encrypted async off-Pi export on VPS** | Periodic (every 15 min) + post-mutation `fga store export` / paginated tuple snapshot encrypted with **public-key-only `age`** (`--recipient-file` containing `age1...` public key; private key stays off-Pi in 1Password) prior to shipping off-Pi | **Mandatory** (Proposed ADR-0026 S8 — relationship graph exposes occupancy & guest windows) |
| Local SQLite integrity check & independent backup verification | `/var/lib/secure-home/openfga/openfga.db` | Offline WAL-safe snapshot via `deploy/pi/backup-verify.sh --mode create` (with optional dedicated Ed25519 `--sign-key` emitting a detached `ssh-keygen -Y` `.sig` in namespace `secure-home-backup`) + `PRAGMA integrity_check;`. Off-host `--mode verify` **fails closed by default** unless supplied an independent off-storage trust anchor: `--expected-sha256` or off-storage `--expected-manifest` (stopping both forgery and rollback), or `--allowed-signers` + `--signer-identity` (proving origin authenticity against forgery and cross-filename swaps; pair with `--expected-sha256`/`--expected-manifest` or unique timestamped `--name` + `created_at_utc` check for rollback resistance), checking outer↔inner manifest parity end-to-end (adjacent `.sha256`-only bit-rot checks require explicit `--allow-adjacent-checksum-only`) | Encrypted before transfer |

### 7.3 Explicit RPO and RTO expectations

| Failure scenario | Target RPO | Target RTO | Operational posture & constraints |
|---|---|---|---|
| **Single container crash / OOM / Docker daemon restart** | **0** (SQLite WAL on NVMe; `live-restore: true`) | **< 1 min** | Bounded `on-failure:5` restart surfaces crash loops loudly; `authz_unreachable` fails closed while restarting |
| **Unclean power loss / cold reboot (strict ephemeral `tmpfs` secret posture)** | **0** for committed SQLite WAL and fsynced audit buffer; in-flight uncommitted writes lost | **< 15 min** (operator-assisted secret re-materialization) | Services fail closed on missing `/run/secure-home/secrets/*` until operator restores `0400` files via `bws` (online) or local HA LLAT mint (offline LAN); R0 life-safety continues independently |
| **Unclean power loss / cold reboot (optional encrypted/sealed unattended staging)** | **0** for committed SQLite WAL and fsynced audit buffer | **< 3 min** (automatic host boot + healthcheck) | Requires explicit operator opt-in and disk/sealed-credential custody (§3.3); standing automations never replay missed triggers unless explicitly declared ([ADR-0009](../decisions/ADR-0009-define-degraded-mode-and-offline-authorization.md)) |
| **Planned credential rotation / emergency revocation** | **0** | **0 s downtime** (overlap rotation) / **< 5 min** (emergency revocation + replacement) | HA `async_auth_revoked` drops active WS immediately; `control-plane` enters explicit `home-assistant-auth` degraded `/ready` (`HTTP 503`) without tight retry loops (Proposed ADR-0025 §6.2) |
| **Total Pi NVMe failure / bare-metal rebuild (VPS reachable)** | **<= 15 min** for periodic encrypted OpenFGA tuple export (near-0 for post-mutation export while VPS online); **0** for Git models & VPS audit/telemetry | **<= 60 min** (OS flash + host prep + `verify-host-readiness.sh` + secret restore + OpenFGA restore + pin verification) | Deterministically rebuilt from Git `.fga` + canonical topology + verified encrypted VPS tuple snapshot; expired guest tuples pruned |
| **Offline-revocation RPO edge case (Proposed ADR-0026 §3 & O6):** Pi NVMe total loss *after* a local guest/agent revocation during `wan_down`/`vps_down` before async encrypted export reached VPS | **Bounded by unshipped local revocations since last successful VPS export** (non-zero revocation regression risk if restored blindly!) | **Fail-closed indefinitely until human operator sign-off** | **Mandatory DR gate:** Rebuilt `control-plane` MUST remain fail-closed (`/ready` `HTTP 503`) until the operator explicitly audits the outage window, prunes expired guest tuples, re-applies any unshipped offline revocations, and confirms `(store_id, authorization_model_id)` pin integrity before enabling traffic |

### 7.4 Deterministic bare-metal rebuild procedure

Execute in order when replacing a failed NVMe or provisioning a fresh Pi 5:

1. **Flash & boot Debian 13 (`trixie`) ARM64** onto the replacement NVMe with
   wired `eth0` and your operator SSH public key.
2. **Confirm static router DHCP reservation** matches the host's `eth0` MAC.
3. **Run [`pi-bootstrap.md`](pi-bootstrap.md)** to clone the repository and
   verify repository integrity (`bash scripts/validate-scaffold.sh && bash scripts/scan-secrets.sh`).
4. **Apply Sections 2–4 and 6 of this runbook** (packages, `secure-home` user,
   directory/tmpfs layout, `nftables`, `sshd`, disabled services,
   `unattended-upgrades`, `daemon.json`, `journald`).
5. **Run read-only readiness verification** (`sudo bash deploy/pi/verify-host-readiness.sh`)
   and require **0 failures** before proceeding.
6. *(Gated on ADR-0025 + ADR-0026 acceptance and live deployment authorization)*:
   - Restore the latest verified encrypted OpenFGA tuple snapshot from the VPS,
     run `openfga migrate`, load the Git-pinned `.fga` model, verify
     `(store_id, authorization_model_id)` ↔ `policy_model_version`, prune
     expired guest tuples, and **complete the offline-revocation RPO operator
     review checklist** (re-applying any revocations made during an outage
     preceding the NVMe failure).
   - Materialize `/run/secure-home/secrets/*` (`0400`) via `bws` (§5.1) or
     offline LAN recovery (§5.2).
   - Start authorized services, verify `/health` and `/ready` (`HTTP 200`),
     confirm local audit-buffer flush, and record the new provenance manifest in
     `/opt/secure-home/provenance.json`.

---

## 8. Concrete power-loss and reboot recovery drills

### 8.1 Pre-deployment host-level power-loss & reboot drill (safe before stack launch)

Run this drill after applying host hardening (Sections 2–4 and 6) and **before**
any household service is ever authorized to launch:

1. **Capture pre-drill baseline (read-only):**

   ```sh
   sudo bash deploy/pi/verify-host-readiness.sh
   sudo nft list table inet secure_home_host
   sudo ss -tulnp
   journalctl --disk-usage
   findmnt -o TARGET,FSTYPE,OPTIONS --mountpoint /
   findmnt -o TARGET,FSTYPE,OPTIONS --mountpoint /run/secure-home/secrets
   ```

2. **Execute graceful reboot test:**

   ```sh
   sudo systemctl reboot
   ```

3. **Verify post-reboot invariants (expected within 90 seconds of power-on):**
   - SSH succeeds **only** with public key (test `ssh -o PubkeyAuthentication=no -o PasswordAuthentication=yes <OPERATOR_USER>@<PI_HOST>` and verify `Permission denied (publickey)`).
   - `eth0` holds its static reserved LAN IP; `wlan0` remains `DOWN`.
   - `sudo bash deploy/pi/verify-host-readiness.sh` and
     `sudo bash deploy/pi/check-drift.sh` both exit **`0`** with 0 failures:
     - kernel `memory` cgroup controller active in `/sys/fs/cgroup/cgroup.controllers`;
     - `nftables.service` active with `policy drop` and `docker_user_guard`;
     - `rpcbind*` and `nfs-blkmap` inactive and port `111` closed (with
       `ModemManager` reviewed and owner-gated units left intact unless opted out);
     - `docker.service` active with `/etc/docker/daemon.json` settings applied;
     - `systemd-timesyncd` synchronized;
     - effective `journald` `Storage=persistent` (overriding
       `40-rpi-volatile-storage.conf`) and bounded by `SystemMaxUse=512M`;
     - `/run/secure-home/secrets` mounted as a dedicated `tmpfs` (`0700`,
       `noswap,noexec,nosuid,nodev`) and **empty** (proving zero plaintext
       secrets survived reboot);
     - `/opt/secure-home/provenance.json` valid and matching
       `deploy/pi/host-baseline.manifest.json`.
4. **Execute controlled hard power-loss test (non-production validation window):**
   - Disconnect power cleanly at the PSU/UPS outlet for 15 seconds, then restore
     power.
   - After boot, check kernel `ext4` journal recovery (`journalctl -b -k | grep -iE 'ext4|nvme|error'`),
     re-run `sudo bash deploy/pi/verify-host-readiness.sh` (expect exit `0`), and
     record drill date + result in operator maintenance notes.

### 8.2 Post-authorization full-stack recovery & WAN-severed drill (gated)

> **Gated:** Do **not** execute until ADR-0025, ADR-0026, and live deployment
> are formally authorized (satisfies ADR-0009 obligation #6 and Proposed
> ADR-0026 obligation O7).

Once authorized services are running, extend the power-loss drill to verify:

1. **SQLite WAL crash integrity:** Run read-only integrity check against
   `/var/lib/secure-home/openfga/openfga.db` (`sqlite3 -readonly ... "PRAGMA integrity_check;"` → `ok`).
2. **Fail-closed on absent `tmpfs` secret:** Before re-materializing
   `/run/secure-home/secrets/ha_read_token`, verify `control-plane` `/ready`
   returns `HTTP 503` explicitly naming `home-assistant-auth` (zero silent
   degradation, zero reconnect storm).
3. **Fail-closed on `authz_unreachable`:** Stop `household-openfga` briefly and
   verify sensitive reads and `BOUNDED` / dangerous actions refuse naming
   `unavailable_dependency: "policy-decision-point"`.
4. **WAN-severed Path B verification:** Disconnect upstream WAN while preserving
   local LAN; verify local non-sensitive reads, predeclared safe automations,
   local live OpenFGA checks (for unexpired tokens), local audit buffering, and
   zero reliance on Tailscale MagicDNS or Bitwarden `bws`.
5. **Clean restoration:** Restore WAN and secrets; verify buffered audit flushes
   to VPS, standing automations do **not** replay missed triggers unless
   declared, and degraded flags clear only after confirmed health + state
   resync ([`degraded-mode.md`](../architecture/degraded-mode.md)).

---

## 9. ARM64 validation commands

### Read-only repository template checks (run anywhere before copying to Pi)

```sh
# 1. Full offline static validation (manifest SHA-256 parity, JSON, Compose, templates, bash -n, sanitization)
bash deploy/pi/validate-config.sh

# 2. Offline disposable-fixture verification suite (idempotent staging apply, drift detection, readiness, backup/restore)
uv run pytest tests/test_pi_infrastructure.py

# 3. Repository formatting, scaffold, and tracked-secret checks
pnpm run format:check
bash scripts/validate-scaffold.sh
bash scripts/scan-secrets.sh
```

### Read-only target-host ARM64 verification (run on the Pi)

```sh
# Full baseline host-readiness and configuration drift checks (strictly read-only; never prints secrets)
sudo bash deploy/pi/verify-host-readiness.sh
sudo bash deploy/pi/check-drift.sh

# Assert an expected HA firewall phase against provenance.json, /etc/nftables.conf,
# AND the live kernel `table inet secure_home_host` (plus strict Phase 1 onboarding readiness):
sudo bash deploy/pi/verify-host-readiness.sh \
  --stage stage-a \
  --expected-ha-firewall-phase phase1 \
  --require-onboarding-ready
# Note: live kernel verification complements — never replaces — a separate external
# LAN/Tailscale reachability check from an operator workstation.

# Verify kernel memory cgroup controller, ARM64 userspace, and Docker platform alignment
grep -qw memory /sys/fs/cgroup/cgroup.controllers && echo "memory cgroup OK"
uname -m && dpkg --print-architecture && docker info --format '{{.Architecture}}'

# Validate installed host configs without mutating state
python3 -m json.tool /etc/docker/daemon.json >/dev/null
sudo nft -c -f /etc/nftables.conf
sudo sshd -t
systemd-analyze cat-config systemd/journald.conf | grep -E '^(Storage|SystemMaxUse|SystemKeepFree|MaxRetentionSec)='
```

---

## 10. Undo / rollback

Each host-hardening drop-in is isolated so an operator can revert it cleanly on
a non-production Pi (keep local console access available when changing firewall
or SSH rules):

```sh
# Remove ONLY the isolated secure_home_host table and disable nftables.service.
# Retain 10-secure-home-table-scoped.conf while nftables.service is active so a
# subsequent stop/restart/shutdown NEVER executes Debian's default ExecStop
# (`nft flush ruleset`) and wipes Docker or Tailscale rules.
# (Only remove the drop-in after confirming the table-scoped override is loaded,
# stopping nftables.service cleanly with that override active, and verifying
# `systemctl is-active nftables.service` reports `inactive`.)
sudo nft delete table inet secure_home_host 2>/dev/null || true
sudo systemctl disable nftables.service
sudo rm -f /etc/nftables.conf
# Optional: only if transitioning nftables.service to inactive first with the drop-in loaded:
# sudo systemctl show -p ExecStop nftables.service | grep -q 'delete table inet secure_home_host' \
#   && sudo systemctl stop nftables.service \
#   && sudo rm -f /etc/systemd/system/nftables.service.d/10-secure-home-table-scoped.conf \
#   && sudo systemctl daemon-reload

# Remove SSH hardening drop-in (only if rolling back a test host)
sudo rm -f /etc/ssh/sshd_config.d/00-secure-home-hardening.conf
sudo sshd -t && sudo systemctl reload ssh

# Remove Docker daemon and journald drop-ins
sudo rm -f /etc/docker/daemon.json && sudo systemctl restart docker
sudo rm -f /etc/systemd/journald.conf.d/99-secure-home.conf && sudo systemctl restart systemd-journald

# Unmount and remove tmpfs secret unit
sudo systemctl disable --now 'run-secure\x2dhome-secrets.mount' 2>/dev/null || true
sudo rm -f '/etc/systemd/system/run-secure\x2dhome-secrets.mount' /etc/tmpfiles.d/secure-home.conf
sudo systemctl daemon-reload
```

---

## 11. Troubleshooting

| Symptom | Likely cause | Remediation |
|---|---|---|
| `verify-host-readiness.sh` fails with `LIVE_INSPECTION_UNAVAILABLE` or warns about `sshd -T` | Script ran without `sudo` (unprivileged user cannot read kernel netfilter tables or run `sshd -T`; live kernel firewall verification fails closed rather than silently passing) | Re-run read-only with `sudo bash deploy/pi/verify-host-readiness.sh` (pass `--expected-ha-firewall-phase <none\|phase1\|phase2>` or `--require-onboarding-ready` when asserting a specific HA firewall phase) |
| `prepare-host.sh` exits `2` with `DAMAGED_PROVENANCE`, `INCOMPLETE_PROVENANCE`, `INVALID_STAGE`, or `INVALID_HA_FIREWALL_PHASE` | `/opt/secure-home/provenance.json` is damaged/invalid or `provenance.incomplete.json` remains from an interrupted or rolled-back run; script refused with zero host mutation rather than guessing `stage=full` | Inspect `/var/lib/secure-home/rollback/LATEST` (including `rollback-status.json` `restored`/`outcome`/`nftables_verified`/`errors`), verify current host state, and either restore from rollback or re-establish intent explicitly with `sudo bash deploy/pi/prepare-host.sh --apply --stage <stage-a\|full> --ha-firewall-phase <none\|phase1\|phase2> --confirm-provenance-recovery ...` |
| `restore-remote-access.sh` exits nonzero with `restored: false` (`outcome: "partial"` or `"failed"`) | Live kernel `table inet secure_home_host` restoration, post-restore verification, or `sshd` reload failed; errors are recorded in `<rollback-dir>/rollback-status.json` | Inspect `<rollback-dir>/rollback-status.json` `errors`, verify live rules via `sudo nft list table inet secure_home_host` and `sudo nft list tables` (confirming Docker/Tailscale tables remain intact), fix `/etc/nftables.conf`, and reload cleanly |
| `docker.service` fails to start after installing `/etc/docker/daemon.json` | Malformed JSON or conflicting `storage-driver` override on Docker 29 `overlayfs` | Run `python3 -m json.tool /etc/docker/daemon.json` and `journalctl -u docker -n 50 --no-pager`; ensure `storage-driver` is not forced to legacy `overlay2` |
| Remote SSH stops responding after applying `nftables` | `LAN_SUBNET` placeholder (`192.0.2.0/24`) was not replaced or wrong interface name | Wait 120 seconds for the `nft-rollback` timer (or use local console), check `ip -br link` and `ip -br addr`, update `LAN_SUBNET` in `/etc/nftables.conf`, re-run `nft -c -f` |
| Local name lookups hang during WAN-down drill | Local service pointed at a `.ts.net` MagicDNS name or external DNS | Switch local Path B endpoints to Docker Compose internal DNS (`household-openfga`) or static LAN RFC 1918 IP / `/etc/hosts` `.home.arpa` entry |
| `/run/secure-home/secrets` is empty after reboot | Expected behavior of RAM-backed `tmpfs` under strict ephemeral secret posture (§3.3) | Re-materialize `0400` credential files via `bws` (§5.1) or offline LAN recovery (§5.2) |
| `verify-host-readiness.sh` fails on `BWS_ACCESS_TOKEN` | Token remained exported in shell or persisted in `/etc/environment` | Run `unset BWS_ACCESS_TOKEN`, remove any entry from shell profiles or `/etc/environment`, and rotate the machine token if written to disk |

---

## 12. Governance and related documents

- **Promotion determination ([ADR-0014](../decisions/ADR-0014-promote-durable-lessons-into-canonical-architecture-and-portable-knowledge.md)):**
  This Pi host-hardening, secret-delivery, logging, and recovery baseline is a
  human operational procedure whose single canonical home is this runbook under
  `docs/operations/`. No `knowledge/` projection is authorized or created here
  (`knowledge/runbooks/` is individually allowlisted per ADR-0016 §7a, and
  credentials/live deployment configs are permanently prohibited from
  `knowledge/`).
- **Runbooks & templates:**
  - [`INDEX.md`](INDEX.md) — Operations runbook index
  - [`pi-bootstrap.md`](pi-bootstrap.md) — Initial Pi checkout and developer toolchain bootstrap
  - [`pi-recovery-and-reproducibility.md`](pi-recovery-and-reproducibility.md) — IaC tool evaluation, APT provenance, Tailscale WAN-down lifecycle, operator entry points, and replacement-NVMe rebuild checklist
  - [`deploy/pi/README.md`](../../deploy/pi/README.md) — Reviewable Pi configs, Compose template, manifest, and operator scripts
  - [`deploy/README.md`](../../deploy/README.md) & [`deploy/AGENTS.md`](../../deploy/AGENTS.md) — Deployment asset boundaries
- **Governing architecture & ADRs:**
  - [ADR-0002](../decisions/ADR-0002-adopt-hybrid-home-deployment-profile.md) (hybrid-home profile & local-first availability)
  - [ADR-0004](../decisions/ADR-0004-treat-agents-as-clients.md) (agents as untrusted clients)
  - [ADR-0008](../decisions/ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md) (OpenFGA & deterministic safety policy separation)
  - [ADR-0009](../decisions/ADR-0009-define-degraded-mode-and-offline-authorization.md) & [`degraded-mode.md`](../architecture/degraded-mode.md) (degraded-mode classes, audit buffering, and recovery rules)
  - [ADR-0011](../decisions/ADR-0011-keep-coding-agent-images-provider-specific.md) & [ADR-0012](../decisions/ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md)
  - [`trust-boundaries.md`](../architecture/trust-boundaries.md) & [`unresolved-decisions.md`](../architecture/unresolved-decisions.md)
  - Proposed [ADR-0020](../decisions/ADR-0020-place-runner-control-by-workload-class.md) (U4 — remains `Proposed`)
  - Proposed [ADR-0025](../decisions/ADR-0025-select-home-assistant-credential-strategy.md) (U10 / Issue #15 — remains `Proposed`, gates live HA credential provisioning)
  - Proposed [ADR-0026](../decisions/ADR-0026-choose-household-openfga-topology.md) (U8 / Issue #13 — remains `Proposed`, gates live OpenFGA deployment)
