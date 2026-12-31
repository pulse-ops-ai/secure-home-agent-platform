# deploy/pi/

Reviewable Raspberry Pi 5 (`linux/arm64`, Debian 13 `trixie`) host-hardening
configurations, bounded logging templates, read-only host-readiness verification
script, and an inert control-plane / Household OpenFGA Compose template.

> **Status: templates, offline-fixture verification, and read-only checks ONLY
> — NOT YET AUTHORIZED FOR LIVE LAUNCH.** Nothing in this directory is deployed,
> started, or applied to any live host by coding agents. Offline disposable-fixture
> tests verify script idempotency, drift detection, readiness checks, and encrypted
> SQLite backup/restore mechanics, while live Pi execution and hardware recovery
> drills remain pending explicit authorization. Live service deployment remains
> strictly gated on:
>
> 1. Formal acceptance of Proposed
>    [ADR-0025](../../docs/decisions/ADR-0025-select-home-assistant-credential-strategy.md)
>    ([U10](../../docs/architecture/unresolved-decisions.md#u10) / Issue #15 —
>    Home Assistant credential strategy);
> 2. Formal acceptance of Proposed
>    [ADR-0026](../../docs/decisions/ADR-0026-choose-household-openfga-topology.md)
>    ([U8](../../docs/architecture/unresolved-decisions.md#u8) / Issue #13 —
>    dedicated Pi OpenFGA runtime and empirical `home-agent-pi` benchmarks);
> 3. Explicit deployment authorization via a dedicated task contract.

## Contents

### Declarative host configuration templates & manifest

| Asset | Purpose | Host target (operator-applied) |
|---|---|---|
| [`host-baseline.manifest.json`](host-baseline.manifest.json) | Declarative baseline manifest pinning every template's SHA-256, target path, owner, octal mode, kernel `memory` cgroup requirement, APT repo provenance, and 3-tier service safety policy | Referenced by `validate-config.sh`, `prepare-host.sh`, and `check-drift.sh` |
| [`docker-daemon.json`](docker-daemon.json) | Hardened Docker Engine daemon baseline: `json-file` log rotation caps (`10m` × `5`, compressed), `live-restore`, `no-new-privileges`, `icc: false`, `userland-proxy: false` (IPv4 `127.0.0.1` loopback via `route_localnet=1`), bounded `nofile` ulimits | `/etc/docker/daemon.json` (`0644`) |
| [`journald-secure-home.conf`](journald-secure-home.conf) | Bounded persistent `systemd-journald` drop-in explicitly setting `Storage=persistent` (overriding Raspberry Pi OS `40-rpi-volatile-storage.conf`), `SystemMaxUse=512M`, `SystemKeepFree=10G`, `MaxRetentionSec=30day` | `/etc/systemd/journald.conf.d/99-secure-home.conf` (`0644`) |
| [`nftables-10-secure-home-table-scoped.conf`](nftables-10-secure-home-table-scoped.conf) | Systemd drop-in overriding Debian's default `nftables.service` `ExecStop=/usr/sbin/nft flush ruleset` with table-scoped `ExecStop=-/usr/sbin/nft delete table inet secure_home_host` so stopping/restarting `nftables.service` never wipes Docker or Tailscale tables | `/etc/systemd/system/nftables.service.d/10-secure-home-table-scoped.conf` (`0644`) |
| [`nftables-home-pi.conf`](nftables-home-pi.conf) | Commented default-deny inbound `nftables` firewall template allowing SSH only on Tailscale CGNAT and parameterized `<LAN_SUBNET_CIDR>` (RFC 5737 `192.0.2.0/24` placeholder) / `LAN_IFACE` / `TAILSCALE_IFACE`, pre-Docker `docker_user_guard` forward hook, and managed `# MANAGED_HA_FIREWALL_PHASE_RULES: none` slot (`--ha-firewall-phase none\|phase1\|phase2`, default `none`) | `/etc/nftables.conf` (`0640`) |
| [`sshd-00-secure-home-hardening.conf`](sshd-00-secure-home-hardening.conf) | **Optional / deferred by default** OpenSSH first-match-wins (`00-*`) hardening drop-in: `PermitRootLogin no`, pubkey-only authentication, no X11/agent forwarding (installed ONLY with `--harden-ssh --confirm-ssh-pubkey-verified`, preserving existing SSH/`sudo`/`tmux` by default) | `/etc/ssh/sshd_config.d/00-secure-home-hardening.conf` (`0644`, opt-in) |
| [`apt-20auto-upgrades`](apt-20auto-upgrades) | Periodic APT package-list refresh and daily unattended security upgrade schedule | `/etc/apt/apt.conf.d/20auto-upgrades` (`0644`) |
| [`apt-51secure-home-unattended`](apt-51secure-home-unattended) | Clears inherited `Origins-Pattern`/`Allowed-Origins` lists before restricting `unattended-upgrades` to `trixie-security` (`Debian-Security`) with `Automatic-Reboot "false"` | `/etc/apt/apt.conf.d/51secure-home-unattended` (`0644`) |
| [`tmpfiles-secure-home.conf`](tmpfiles-secure-home.conf) | Recreates `/run/secure-home` (`0750`) and `/run/secure-home/secrets` (`0700`) mountpoint on boot | `/etc/tmpfiles.d/secure-home.conf` (`0644`) |
| [`run-secure-home-secrets.mount`](run-secure-home-secrets.mount) | Dedicated `4m` `noswap,noexec,nosuid,nodev` `tmpfs` systemd mount unit isolating runtime `0400` secrets from `zram0` / `/var/swap` NVMe writeback (`@SECURE_HOME_UID@` / `@SECURE_HOME_GID@` parameterized) | `/etc/systemd/system/run-secure\x2dhome-secrets.mount` (`0644`) |
| [`docker-compose.template.yml`](docker-compose.template.yml) | Inert, non-authorized Compose skeleton for `household-openfga` (internal-only, SQLite WAL, `openfga migrate` prerequisite, native `/etc/openfga/config.yaml` Viper preshared-key mount, zero host ports, Playground disabled) and `control-plane` (IPv4 loopback-only `127.0.0.1:3000`, `read_only`, `cap_drop: [ALL]`, non-blocking `depends_on` (`required: false`), `tmpfs` `0400` secret mounts, placeholder digest pins) | Reviewed template only (not installed until authorized) |

### Operator entry points

| Script | Safety posture | Purpose |
|---|---|---|
| [`validate-config.sh`](validate-config.sh) | Read-only, offline | Validates manifest SHA-256 parity, JSON/Compose/template invariants, `bash -n` syntax, and zero secrets/real IPs/MACs/tailnets |
| [`prepare-host.sh`](prepare-host.sh) | Requires `--check` or `--apply`; supports `--root <dir>` staging | Supports standalone FAT32-safe boot prep (`--memory-cgroup-only` / `--phase boot`, requiring no `--lan-subnet` and touching zero users/firewall/Stage B files), Stage A vs. full scoping (`--stage stage-a\|full`), interface preflight (`--lan-iface`, `--tailscale-iface`), and managed HA firewall profiles (`--ha-firewall-phase none\|phase1\|phase2`, preserving recorded phase across repeat `--apply`); **refuses (exit `2`, zero host mutation)** on damaged, corrupt, invalid, or incomplete provenance (`provenance.json` / `provenance.incomplete.json`) rather than silently falling back to `full` (recovery requires explicit `--stage`, `--ha-firewall-phase`, and `--confirm-provenance-recovery`); installs `10-secure-home-table-scoped.conf`, keeps SSH hardening **disabled by default**, snapshots prior live `table inet secure_home_host` (`prior-secure-home-table.nft`) for atomic table-scoped rollback and post-restore live verification (never calling `systemctl stop nftables.service` or global `flush ruleset` reloads, recording `restored`, `outcome`, `nftables_verified`, and `errors` in `rollback-status.json`, and exiting nonzero on any rollback or verification failure), disarms the rollback timer on abort or post-disable service verification failure, and verifies post-disable service state |
| [`verify-host-readiness.sh`](verify-host-readiness.sh) | Strictly read-only; supports `--root <dir>`, `--stage stage-a\|full`, `--expected-ha-firewall-phase none\|phase1\|phase2`, `--require-onboarding-ready` (`--onboarding-ready`), & `--fixture-env` | Verifies Debian 13 ARM64, kernel `memory` cgroup controller, effective `journald` `Storage=persistent` + bounds, Docker/`daemon.json`, `nftables` + `10-secure-home-table-scoped.conf` drop-in + on-disk and **effective live kernel `table inet secure_home_host`** phase parity (failing closed on `LIVE_FIREWALL_PHASE_MISMATCH`, `HA_FIREWALL_PHASE_MISMATCH`, `MISSING_LIVE_TABLE`, or `LIVE_INSPECTION_UNAVAILABLE` and enforcing strict live Phase 1 onboarding isolation under `--require-onboarding-ready`, while preserving the separate human-operated external LAN/Tailscale reachability check), optional/deferred SSH posture (`--require-ssh-hardening` to enforce), tiered services (Bluetooth & Avahi retained), `unattended-upgrades`, 1Password (`op`) / `bws` ambient-token hygiene, stage-aware directories/`noswap` `tmpfs`, strict `provenance.json` validation (rejecting damaged JSON and invalid `stage`/`ha_firewall_phase`), and network determinism |
| [`check-drift.sh`](check-drift.sh) | Strictly read-only (on-disk configuration drift only); supports `--root <dir>`, `--stage stage-a\|full`, `--require-ssh-hardening`, & `--json` | Detects `DRIFTED`, `MISSING`, or `UNREADABLE` managed files, directories, modes, digests, damaged provenance or invalid recorded `stage`/`ha_firewall_phase` values, `ha_firewall_phase` config mismatches, or incomplete apply markers against `host-baseline.manifest.json` (treats deferred `ssh_hardening` as `SKIPPED_OPTIONAL` and Stage B-only items under `stage-a` as `SKIPPED_STAGE_B`; live kernel firewall inspection stays in `verify-host-readiness.sh`) |
| [`backup-verify.sh`](backup-verify.sh) | Explicit `--mode create\|verify`; fails closed without independent trust anchor; refuses `--restore-dir /` | Creates & verifies encrypted WAL-safe SQLite + config backup archives (excluding `/run/secure-home/secrets`) with SHA-256 manifests, optional zero-dependency OpenSSH `ssh-keygen -Y` detached manifest signing (`--sign-key` on `create`, `--allowed-signers` + `--signer-identity` on `verify`), independent `--expected-sha256` / `--expected-manifest` verification, outer↔inner manifest parity checks, and staging `PRAGMA integrity_check` (adjacent `.sha256`-only bit-rot mode requires explicit `--allow-adjacent-checksum-only`); uses **public-key-only** `age` (`--recipient-file`, refusing private `AGE-SECRET-KEY-` on Pi) for `create` and off-host `--key-file` for `verify` |

Full operational procedures, IaC rationale, APT keyring provenance, Tailscale
WAN-down lifecycle, replacement-NVMe rebuild checklists, RPO/RTO targets, and
recovery drills live in
[`docs/operations/pi-deployment-baseline.md`](../../docs/operations/pi-deployment-baseline.md)
and
[`docs/operations/pi-recovery-and-reproducibility.md`](../../docs/operations/pi-recovery-and-reproducibility.md).

## What this directory deliberately does NOT deploy or contain

- **No live deployment or container launch.** Coding agents must never run
  `docker compose up`, `docker build`, `nft -f`, or mutate host services
  ([`../AGENTS.md`](../AGENTS.md)).
- **No secrets, keys, tokens, personal LAN IPs, or personal Tailscale IPs.**
  Placeholders use RFC 5737 `192.0.2.0/24`, RFC 6598 Tailscale CGNAT
  `100.64.0.0/10`, and all-zero `sha256` digest placeholders.
- **No Home Assistant installation or configuration.** Home Assistant is not
  installed or managed from this repository ([`../README.md`](../README.md)).
- **No Traefik L2 or Tailscale ACL configuration.** Those remain placeholders
  under [`../traefik/`](../traefik/) and [`../tailscale/`](../tailscale/).
- **No execution-runtime selection or agent runner launcher.** Execution-runtime
  configuration stays reserved for [`../runtime/`](../runtime/) behind
  [U4](../../docs/architecture/unresolved-decisions.md#u4) and L9.
- **No `BWS_ACCESS_TOKEN`, `OP_SERVICE_ACCOUNT_TOKEN`, or runtime vault
  dependency.** 1Password (`op`, preferred operator vault aligned with
  `solar-pi`) and Bitwarden Secrets Manager (`bws`, compatible ADR-0025 option)
  are strictly operator-side; neither vault nor SSH hardening is required for
  standalone Home Assistant deployment.

## Resource limits and sizing rationale

Target container limits in
[`docker-compose.template.yml`](docker-compose.template.yml) are sized against
the verified Raspberry Pi 5 hardware baseline (`7.9 GiB` RAM, `4` ARM64 cores,
`238.5 GiB` NVMe, `~7.3 GiB` available at idle) while reserving `>= 2 GiB` of
headroom for Debian 13, OS page cache, Home Assistant Container, and future
household `runner-control` workloads (Proposed
[ADR-0026](../../docs/decisions/ADR-0026-choose-household-openfga-topology.md)):

| Service | CPU cap | Memory limit (reservation) | PID cap | Rationale |
|---|---:|---:|---:|---|
| `household-openfga` | `0.50` | `256M` (`64M`) | `64` | Single-household embedded SQLite graph (estimated ~100–2,000 tuples; engineering target pending empirical `home-agent-pi` benchmark per ADR-0026 O3) |
| `control-plane` | `1.00` | `512M` (`128M`) | `128` | NestJS/Fastify L6/L7 API, topology resolver, policy engine, and future read-only HA client; bounds accidental memory growth from starving the host |

Disk-growth bounds:

- Docker `json-file` driver capped at `10m` × `5` compressed files per container
  (`<= 50 MiB` uncompressed per container).
- Persistent `systemd-journald` capped at `SystemMaxUse=512M`, preserving at
  least `SystemKeepFree=10G` free on NVMe and rotating entries older than
  `30day`.

## Failure modes

| Asset / control | Failure mode | Expected behavior & mitigation |
|---|---|---|
| [`docker-daemon.json`](docker-daemon.json) | Malformed JSON, unsupported option, or IPv6 loopback expectation with `userland-proxy: false` | Validate with `python3 -m json.tool` before applying; keep `overlayfs` default untouched on Docker 29+; connect via IPv4 `127.0.0.1` (`route_localnet=1`, not `[::1]`) |
| [`journald-secure-home.conf`](journald-secure-home.conf) | Raspberry Pi OS `40-rpi-volatile-storage.conf` forces `Storage=volatile` (RAM-only) if `99-*` is absent; or high log volume hits `512M` cap | `99-secure-home.conf` explicitly sets `Storage=persistent` to override `40-*` and rotates oldest sealed files rather than exhausting NVMe; `verify-host-readiness.sh` checks effective `Storage=persistent` |
| [`nftables-home-pi.conf`](nftables-home-pi.conf) & [`nftables-10-secure-home-table-scoped.conf`](nftables-10-secure-home-table-scoped.conf) | Wrong `LAN_SUBNET` / interface name could drop operator SSH, Debian `nftables.service` `ExecStop=/usr/sbin/nft flush ruleset` could wipe Docker/Tailscale tables on stop/rollback, rollback reload could silently fail, damaged provenance could accidentally widen a Stage A host to `full`, or live kernel rules could drift from `/etc/nftables.conf` | `prepare-host.sh` refuses RFC 5737 TEST-NET CIDRs on live `/`, verifies `$LAN_IFACE` exists in `/sys/class/net` before applying `policy drop`, validates with `nft -c -f` before replacing, installs `10-secure-home-table-scoped.conf` (and runs `systemctl daemon-reload`) so even `systemctl stop nftables.service` deletes only `inet secure_home_host`, snapshots prior live `table inet secure_home_host` for atomic table-scoped rollback and post-restore live verification (never swallowing `nft`/`sshd` rollback errors, recording `restored`/`outcome`/`nftables_verified`/`errors` in `rollback-status.json`, and exiting nonzero on failure), refuses damaged/incomplete provenance (`exit 2`, zero host mutation) until recovered with explicit `--stage`, `--ha-firewall-phase`, and `--confirm-provenance-recovery`, preserves recorded `--ha-firewall-phase` across repeat `--apply`, and disarms the rollback timer on abort or service-verification failure; `verify-host-readiness.sh` verifies effective live kernel `table inet secure_home_host` rules (failing closed on `LIVE_FIREWALL_PHASE_MISMATCH`, `MISSING_LIVE_TABLE`, or `LIVE_INSPECTION_UNAVAILABLE` and enforcing Phase 1 isolation under `--require-onboarding-ready`) |
| [`sshd-00-secure-home-hardening.conf`](sshd-00-secure-home-hardening.conf) | Disabling password auth prematurely or without verified workstation pubkey login causes SSH lockout | **Disabled / deferred by default** (preserves existing SSH, `sudo`, and `tmux`). Opting in via `--harden-ssh` requires BOTH valid `authorized_keys` AND `--confirm-ssh-pubkey-verified`, snapshots prior drop-in state, and restores it automatically via `restore-remote-access.sh` on timeout or interruption |
| Kernel memory cgroup disabled (`/boot/firmware/cmdline.txt`) | Raspberry Pi OS omits `memory` from `/sys/fs/cgroup/cgroup.controllers`, silently ignoring Compose `256M`/`512M` memory caps; FAT32 `/boot/firmware` rejects POSIX `chmod`/`copystat` | `verify-host-readiness.sh` fails closed if `memory` is absent; run standalone `prepare-host.sh --apply --memory-cgroup-only` (FAT32-safe plain backup & write, no `--lan-subnet` or firewall/Stage B changes), reboot, and verify `grep -qw memory /sys/fs/cgroup/cgroup.controllers` |
| [`backup-verify.sh`](backup-verify.sh) — adjacent storage tampering or rollback | An attacker with backup-storage write access can replace both an encrypted archive and its adjacent `.sha256` sidecar (or roll back `v2` to `v1`) | `--mode verify` **fails closed by default** unless given an independent off-storage trust anchor: `--expected-sha256 <64-hex>` or `--expected-manifest <off-storage.manifest.json>` (both stop forgery and rollback), or `--allowed-signers` + `--signer-identity` (`ssh-keygen -Y verify`, paired with `--sign-key` on `create`, proving origin authenticity against forgery/cross-filename swaps — pair with `--expected-sha256`/`--expected-manifest` or unique timestamped `--name` + `created_at_utc` check for rollback resistance), checking outer↔inner manifest parity end-to-end (`--allow-adjacent-checksum-only` is an explicit loud-warning bit-rot escape hatch) |
| [`docker-compose.template.yml`](docker-compose.template.yml) — `tmpfs` secrets & rotation | Cold reboot clears `/run/secure-home/secrets`; standalone Compose bind-mounts single files (ignoring Compose `mode:` and pinning the original inode) | Enforce `0400` and `SECURE_HOME_UID:SECURE_HOME_GID` on the host `noswap` `tmpfs` files; recreate/restart the container after atomic `mv -f` rotation; services fail closed (`/ready` `HTTP 503`) until secrets are restored |
| [`docker-compose.template.yml`](docker-compose.template.yml) — OpenFGA unavailable | SQLite lock/corruption, missing `openfga migrate`, or container stop | `control-plane` uses non-blocking `depends_on` (`required: false`) so it boots and enforces ADR-0009 fail-closed `authz_unreachable` (`BOUNDED` behaves as `FAIL CLOSED`); bounded `on-failure:5` restart surfaces crash loops loudly |

## Verification

Run locally in the repository (offline static validation & disposable-fixture
tests — never starts containers or touches a live host):

```sh
bash deploy/pi/validate-config.sh
uv run pytest tests/test_pi_infrastructure.py
pnpm run format:check
bash scripts/validate-scaffold.sh
bash scripts/scan-secrets.sh
```

Run on the target Raspberry Pi 5 host (strictly read-only):

```sh
sudo bash deploy/pi/verify-host-readiness.sh
sudo bash deploy/pi/check-drift.sh
```

## Governed by

[`../README.md`](../README.md) → [`../AGENTS.md`](../AGENTS.md) ·
[`../../docs/operations/pi-deployment-baseline.md`](../../docs/operations/pi-deployment-baseline.md) ·
[`../../docs/operations/pi-recovery-and-reproducibility.md`](../../docs/operations/pi-recovery-and-reproducibility.md) ·
ADRs [0002](../../docs/decisions/ADR-0002-adopt-hybrid-home-deployment-profile.md),
[0004](../../docs/decisions/ADR-0004-treat-agents-as-clients.md),
[0008](../../docs/decisions/ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md),
[0009](../../docs/decisions/ADR-0009-define-degraded-mode-and-offline-authorization.md),
[0011](../../docs/decisions/ADR-0011-keep-coding-agent-images-provider-specific.md),
[0012](../../docs/decisions/ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md) ·
Proposed ADRs [0025](../../docs/decisions/ADR-0025-select-home-assistant-credential-strategy.md),
[0026](../../docs/decisions/ADR-0026-choose-household-openfga-topology.md) · Issue #40
