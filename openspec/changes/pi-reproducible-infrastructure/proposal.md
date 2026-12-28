# Change Proposal: pi-reproducible-infrastructure

## Why

Read-only inspection of the reference Debian 13 (`trixie`) ARM64 Raspberry Pi 5
control-plane host (`home-agent-pi`) revealed concrete gaps in the initial
PR #172 host-baseline templates and readiness checks:

1. Raspberry Pi OS disables the kernel `memory` cgroup controller by default
   (`/sys/fs/cgroup/cgroup.controllers` omits `memory` unless
   `cgroup_enable=memory cgroup_memory=1` is present in
   `/boot/firmware/cmdline.txt`), silently nullifying Docker Compose container
   memory limits (`256M`, `512M`).
2. Raspberry Pi OS ships `/usr/lib/systemd/journald.conf.d/40-rpi-volatile-storage.conf`
   forcing `Storage=volatile` (8 MiB RAM-only, lost on reboot) even when
   `/var/log/journal` exists on disk, causing a naive directory check to pass
   falsely.
3. The initial host-service checklist over-broadly grouped mandatory RPC
   hardening (`rpcbind`, `nfs-blkmap`) together with USB-dongle risk
   (`ModemManager`) and owner-gated services (`bluetooth`, `avahi-daemon`,
   `lightdm`, `cups`) that may be needed by future Home Assistant integrations
   or require explicit owner confirmation.
4. Managed host configs (`sshd`, `apt` unattended-upgrades, `tmpfiles`,
   `noswap` `tmpfs` mount unit) existed only as inline runbook snippets rather
   than SHA-256-pinned templates with idempotent preparation, offline drift
   detection, and verifiable encrypted SQLite backup/restore tooling.

## Problem

Without a single SHA-256-pinned declarative baseline manifest, idempotent host
preparation with safety preflights, drift detection, and offline-verified
backup/restore scripts under `deploy/pi/`, rebuilding a failed Raspberry Pi 5
NVMe depends on manual copy-pasting from runbooks and cannot detect
configuration drift or Raspberry Pi OS kernel/journald regressions
automatically.

## Proposed Capability

Provide reproducible, minimal, native Debian 13 + `systemd` + Bash + Docker
Compose infrastructure under the canonical `deploy/pi/` directory:

- Version-controlled, SHA-256-pinned host configuration templates for Docker
  daemon, persistent `journald`, `nftables`, optional/deferred `sshd`
  (disabled by default to preserve existing SSH, `sudo`, and `tmux`),
  `unattended-upgrades`, `tmpfiles`, and a dedicated `4m` `noswap` `tmpfs`
  mount unit governed by `deploy/pi/host-baseline.manifest.json`.
- Five idempotent, reviewable operator entry points under `deploy/pi/`:
  `validate-config.sh`, `prepare-host.sh` (with persistent-config remote-access
  rollback, `ERR`/`INT`/`TERM` interruption rollback, and post-disable service
  verification), `verify-host-readiness.sh`, `check-drift.sh`, and
  `backup-verify.sh` (public-key-only `age` backup creation via
  `--recipient-file` so private recovery keys never touch the Pi).
- Alignment with the Infrastructure Clarification: 1Password (`op`, aligned with
  `solar-pi`) as preferred operator vault (Bitwarden `bws` compatible for
  future ADR-0025 options; neither required for standalone Home Assistant),
  UniFi external network dependencies, owner-selected Track 4 host defaults
  (headless with recovery, opt-in autologin/printing/`ModemManager` disable,
  Bluetooth & Avahi retained), and dedicated Tailscale server identity &
  restricted ACL before January 30, 2027 key expiry.
- An automated offline disposable-fixture test suite
  (`tests/test_pi_infrastructure.py`) verifying static validation, idempotent
  staging apply, SSH/placeholder refusal guards, drift detection, readiness
  regressions, and encrypted SQLite WAL backup/restore integrity without
  touching any live host.
- Complete reproducibility, IaC evaluation, APT keyring provenance, Tailscale
  WAN-down lifecycle, and replacement-NVMe recovery documentation under
  `docs/operations/pi-recovery-and-reproducibility.md`.

## Scope

### In scope

- Version-controlled host configuration templates and SHA-256 manifest in
  `deploy/pi/`.
- Offline-testable operator scripts under `deploy/pi/` (`--check`, `--root`,
  `--fixture-env`, `--dry-run`).
- Automated offline disposable-fixture tests in `tests/test_pi_infrastructure.py`.
- Operational runbooks and README updates under `deploy/pi/`, `deploy/`, and
  `docs/operations/`.

### Out of scope

- Live execution against `home-agent-pi` or any physical hardware.
- Installing or configuring Home Assistant Container (owned separately by Track 4
  governance analysis).
- Modifying `deploy/AGENTS.md`, `docs/decisions/`, `profiles/README.md`, or
  `agents/README.md`.
- Launching Docker containers or provisioning live credentials (gated on
  Proposed ADR-0025 / U10, Proposed ADR-0026 / U8, and explicit deployment
  authorization).

## Affected Areas

- `deploy/pi/` (host config templates, manifest, operator scripts, README)
- `deploy/README.md`
- `docs/operations/` (`INDEX.md`, `pi-deployment-baseline.md`,
  `pi-recovery-and-reproducibility.md`)
- `tests/test_pi_infrastructure.py`
- `openspec/changes/pi-reproducible-infrastructure/`

## Governance

Governing accepted ADRs from
[`docs/decisions/INDEX.md`](../../../docs/decisions/INDEX.md):

- **ADR-0002** — Hybrid-home deployment profile; local-first household
  operation with zero WAN dependency on Path B and Tailscale as connectivity
  only.
- **ADR-0004** — Agents treated as untrusted clients; credentials isolated from
  agent runners.
- **ADR-0008** — Household authorization and deterministic safety policy
  separation.
- **ADR-0009** — Degraded-mode classes, bounded local audit buffer, and
  fail-closed recovery semantics.
- **ADR-0011** — Digest-pinned images and provider-specific runner boundary.
- **ADR-0014** — Durable operational lessons promoted to canonical home
  (`docs/operations/`), with explicit determination that no `knowledge/`
  projection is created here.

Unresolved-decision dependencies:

- **Depends on U1–U11:** `none` for inert host-baseline templates, offline
  validation, and disposable-fixture tests. Live deployment and service launch
  remain strictly blocked on **U8** (Proposed ADR-0026), **U10** (Proposed
  ADR-0025), and **U4** (Proposed ADR-0020).

This change proposes **no ADR status change**.

## Trust / Security / Data Considerations

- **Deployment and host isolation:** Keeps SSH hardening optional/deferred by
  default (preserving existing SSH/`sudo`/`tmux`); when opted in via
  `--harden-ssh`, requires both valid `authorized_keys` and explicit
  workstation verification attestation (`--confirm-ssh-pubkey-verified`);
  refuses RFC 5737 TEST-NET CIDRs on live firewall apply; snapshots prior
  persistent `nftables`/`sshd` configs and arms a 120s self-contained
  `restore-remote-access.sh` rollback timer STRICTLY BEFORE mutating
  remote-access files (with `ERR`/`INT`/`TERM` trap rollback and
  `provenance.incomplete.json` reporting); verifies post-disable service state;
  isolates `/run/secure-home/secrets` on a dedicated `4m` `noswap` `tmpfs`; and
  requires kernel `memory` cgroup enforcement.
- **Backup encryption & secret exclusion:** `backup-verify.sh` excludes
  `/run/secure-home/secrets` and secret-shaped files, verifies SQLite
  `PRAGMA integrity_check`, enforces public-key-only `age` (`--recipient-file`,
  refusing `AGE-SECRET-KEY-` private keys on the Pi), and keeps private
  recovery keys off-host in owner's 1Password vault.
- **Repository safety:** Zero secrets, zero real private IPs, zero real MAC
  addresses, zero real tailnet names, and zero live infrastructure mutation.

## Existing Evidence

- PR #172 (`297e9d4`) baseline templates and `docs/operations/pi-deployment-baseline.md`.
- Read-only empirical audit findings on `home-agent-pi` (kernel memory cgroup
  omission, `40-rpi-volatile-storage.conf` `Storage=volatile` override, tiered
  service posture, APT keyring hygiene, Tailscale server-tag lifecycle).
- `deploy/AGENTS.md` and `scripts/validate-scaffold.sh` / `scripts/scan-secrets.sh`.

## Dependencies

- Already implemented: PR #172 `deploy/pi/` initial templates and
  `docs/operations/pi-deployment-baseline.md`; existing Python (`uv`/`pytest`)
  and Node (`pnpm`/`prettier`/`openspec`) verification harness.
- External / deferred: Authorized live execution window on Raspberry Pi 5
  hardware for physical power-loss and replacement-NVMe drills.

## Success

An operator can validate all Pi infrastructure templates offline, apply the
host baseline idempotently to a staged root or fresh Debian 13 ARM64 host with
automated lockout guards and SHA-256 provenance, detect any file/mode/template
drift deterministically, verify kernel memory cgroup and persistent journald
readiness without false passes, and verify encrypted SQLite WAL backups against
an isolated staging restore — all backed by automated offline disposable-fixture
tests and clear distinction from unexecuted live hardware drills.

## Non-Goals

- Live Pi mutation, container startup, or claiming live hardware recovery
  without an executed hardware drill.
- Introducing Ansible, Terraform, Puppet, or Kubernetes (`deploy/AGENTS.md`).
- Installing or configuring Home Assistant Container.

## Open Questions

- None blocking this inert template and offline-verification landing. Live
  hardware recovery drills and service launch remain gated on owner
  authorization and Proposed ADRs 0020/0025/0026.
