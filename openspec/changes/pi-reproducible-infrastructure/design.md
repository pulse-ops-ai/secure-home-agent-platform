# Technical Design: pi-reproducible-infrastructure

## Architecture and Component Responsibilities

All Pi host infrastructure assets stay under the canonical `deploy/pi/` root
(per `deploy/AGENTS.md`; zero top-level `infra/` directory):

1. **Declarative Single Source of Truth (`deploy/pi/host-baseline.manifest.json`):**
   Pins every managed host file (`id`, `template_path`, `target_path`, `owner`,
   `group`, `mode`, `render_mode`, `template_sha256`), inert Compose template
   (`live_launch_authorized: false`), target hardware/OS bounds, kernel `memory`
   cgroup requirements, official APT repository provenance, canonical directory
   permissions, and the 3-tier host service policy.
2. **Managed Templates (`deploy/pi/*`):**
   Plain native Debian / `systemd` / `nftables` / `sshd` / Docker config files:
   `docker-daemon.json`, `journald-secure-home.conf`, `nftables-home-pi.conf`,
   `sshd-00-secure-home-hardening.conf`, `apt-20auto-upgrades`,
   `apt-51secure-home-unattended`, `tmpfiles-secure-home.conf`, and
   `run-secure-home-secrets.mount`.
3. **Operator Scripts (`deploy/pi/*.sh`):**
   - `validate-config.sh` — offline static verification of manifest SHA-256
     parity, JSON/Compose/template invariants, `bash -n`, and sanitization.
   - `prepare-host.sh` — idempotent applier supporting `--check` and `--root`
     staging, enforcing SSH key preflight, live `LAN_SUBNET` placeholder guard,
     120s `nftables` rollback timer, tiered opt-in service controls, optional
     `cmdline.txt` memory cgroup helper, and atomic `provenance.json` output.
   - `verify-host-readiness.sh` — strictly read-only readiness checker with
     `--root` and `--fixture-env` offline testing, covering kernel `memory`
     cgroup controller, effective `journald` drop-in precedence
     (`40-rpi-volatile-storage.conf` vs `99-secure-home.conf`), tiered service
     policy, `noswap` `tmpfs`, and `provenance.json`.
   - `check-drift.sh` — read-only drift comparator checking live or staged files,
     modes, directories, and `provenance.json` against
     `host-baseline.manifest.json`.
   - `backup-verify.sh` — encrypted WAL-safe SQLite + non-secret config backup
     creation, SHA-256 verification, safe tar extraction, and staging restore
     with `PRAGMA integrity_check`.

## Trust and Authority Boundaries

- Coding agents author and offline-test templates/scripts only; coding agents
  never execute live host mutation, `docker compose up`, or credential
  provisioning (`deploy/AGENTS.md`).
- Network firewall rules (`nftables-home-pi.conf`) and Tailscale ACLs enforce
  reachability only, never platform identity or authorization (ADR-0002).
- `/run/secure-home/secrets` is isolated on a `4m` `noswap,noexec,nosuid,nodev`
  `tmpfs` mount and excluded from backups, Git, and container images.

## Decision Table: `prepare-host.sh` Execution Safety

| Mode | `--root` | `LAN_SUBNET` | `--harden-ssh` | `--confirm-ssh-pubkey-verified` & `authorized_keys` | Outcome |
|---|---|---|---|---|---|
| omitted | any | any | any | any | Fail closed (exit `2`), zero writes |
| `--check` | any | valid canonical CIDR (non-RFC5737 on `/`) | off (default) | not required | Dry-run plan (exit `0`), zero writes |
| `--apply` | `<staging>` | valid canonical CIDR | off (default) | not required | Idempotent staged install (SSH untouched) + `provenance.json` (exit `0`) |
| `--apply` | `/` (live) | RFC 5737 overlap or omitted | any | any | Fail closed (exit `1`), prevents LAN SSH lockout |
| `--apply` | any | valid canonical CIDR | on | attestation missing OR `authorized_keys` missing/empty | Fail closed (exit `2`/`1`), prevents SSH lockout |
| `--apply` | any | valid canonical CIDR | on | BOTH present & valid | Snapshots prior configs, arms persistent rollback BEFORE mutation, installs & reloads cleanly |

## Decision Table: `check-drift.sh` Classification

| Render mode | Condition | Status | Exit code |
|---|---|---|---|
| `exact` | File exists, mode matches, SHA-256 equals manifest `template_sha256` | `COMPLIANT` | `0` (if all compliant) |
| `exact` | SHA-256 or mode mismatch | `DRIFTED` | `1` |
| `parameterized` | File exists, mode matches, `provenance.json` matches current manifest `template_sha256` AND file SHA-256 equals `installed_sha256` | `COMPLIANT` | `0` (if all compliant) |
| `parameterized` | Template updated in repo OR host file/mode mutated | `DRIFTED` | `1` |
| any | Target file or directory absent | `MISSING` | `1` |

## Alternatives Considered and Rejected

- **Ansible / Terraform / Puppet / Kubernetes:** Rejected for a single Debian 13
  ARM64 Pi 5 host due to extra control-node/state/runtime overhead, weaker
  offline LAN emergency inspectability, and `deploy/AGENTS.md`'s explicit "No
  Kubernetes" boundary (documented in
  `docs/operations/pi-recovery-and-reproducibility.md` §1).
- **Separate top-level `infra/` directory:** Rejected to keep `deploy/` as the
  single canonical infrastructure root (`deploy/AGENTS.md`).

## Security Implications

- Prevents silent unenforced container memory caps via explicit kernel `memory`
  cgroup verification.
- Prevents silent loss of audit/diagnostic journals across reboots by verifying
  effective `Storage=persistent` over `40-rpi-volatile-storage.conf`.
- Prevents operator lockout by keeping SSH hardening deferred by default
  (preserving existing SSH, `sudo`, and `tmux`), requiring workstation pubkey
  attestation (`--confirm-ssh-pubkey-verified`) when opted in, refusing RFC
  5737 CIDRs on live `/`, snapshotting prior persistent `nftables`/`sshd`
  configs and arming `restore-remote-access.sh` rollback strictly BEFORE
  mutating remote-access files, rolling back automatically on `ERR`/`INT`/`TERM`,
  and verifying post-disable service outcomes.
- Protects runtime secrets from NVMe swap writeback (`noswap` `tmpfs`),
  excludes secret paths from backups, enforces public-key-only `age`
  (`--recipient-file`) on the Pi while keeping private recovery keys off-host
  in owner's 1Password vault, and documents external UniFi network dependencies.

## Landing Seam

Single atomic PR landing inert host templates, manifest, operator scripts,
offline disposable-fixture pytest suite (`tests/test_pi_infrastructure.py`),
and operational runbooks. Live host execution and hardware recovery drills are
explicitly deferred to an owner-authorized live execution window.
