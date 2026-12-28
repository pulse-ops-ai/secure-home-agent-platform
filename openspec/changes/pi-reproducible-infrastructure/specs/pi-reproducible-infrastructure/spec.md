# Pi Reproducible Infrastructure

## Purpose

Defines the observable requirements for the declarative Raspberry Pi 5 host
configuration baseline, static validation, idempotent host preparation,
readiness verification, drift detection, and encrypted backup/restore
verification under `deploy/pi/`.

---

## ADDED Requirements

### Requirement: Declarative SHA-256 Host Baseline Manifest and Static Validation

The repository SHALL maintain a declarative JSON manifest
(`deploy/pi/host-baseline.manifest.json`) pinning every managed host
configuration template and inert Compose template by exact SHA-256 digest,
target path, owner, group, octal mode, and render mode, and `validate-config.sh`
SHALL fail closed on any SHA-256 drift, template structural violation, bash
syntax error, or non-synthetic secret/IP/MAC/tailnet literal under `deploy/pi/`.

#### Scenario: Unmodified templates and scripts pass offline static validation

- **GIVEN** a clean repository checkout containing `deploy/pi/host-baseline.manifest.json` and all managed templates and scripts
- **WHEN** `bash deploy/pi/validate-config.sh` executes offline
- **THEN** it exits with status `0`
- **AND** verifies exact SHA-256 parity, Compose digest/resource/hardening invariants, executable bash syntax, and sanitization hygiene

#### Scenario: Mutating any pinned template fails validation closed

- **GIVEN** a copy of `deploy/pi/` where one managed template byte is altered without updating `host-baseline.manifest.json`
- **WHEN** `bash deploy/pi/validate-config.sh --repo-root <copy>` executes
- **THEN** it exits non-zero reporting the exact SHA-256 mismatch

### Requirement: Safe Idempotent Host Preparation, Persistent Rollback, and Post-Disable Service Verification

`deploy/pi/prepare-host.sh` SHALL require an explicit `--check` (dry-run) or
`--apply` flag, SHALL support `--root <staging-dir>` offline staging with zero
writes outside `--root` and zero live host/systemd/container side effects,
SHALL keep SSH hardening optional and **disabled by default** (preserving
existing SSH, `sudo`, and `tmux`), SHALL require BOTH valid operator
`authorized_keys` AND `--confirm-ssh-pubkey-verified` when `--harden-ssh` is
passed, SHALL refuse RFC 5737 TEST-NET-1/2/3 CIDRs on live `/`, SHALL snapshot
prior persistent `nftables`/`sshd` configs into a rollback directory with a
self-contained `restore-remote-access.sh` script and arm rollback STRICTLY
BEFORE mutating remote-access files (rolling back automatically on
`ERR`/`INT`/`TERM` with a `provenance.incomplete.json` marker), SHALL verify
disabled/masked service outcomes before reporting success, SHALL be idempotent
across repeated `--apply` runs, and SHALL record non-secret provenance in
`<root>/opt/secure-home/provenance.json`.

#### Scenario: Default apply preserves SSH and repeated apply runs are byte-for-byte idempotent

- **GIVEN** a staging root with synthetic TEST-NET CIDR `198.51.100.0/24` and no `--harden-ssh` flag
- **WHEN** `prepare-host.sh --apply --root <tmp> --lan-subnet 198.51.100.0/24` runs twice
- **THEN** both invocations exit `0`
- **AND** `/etc/ssh/sshd_config.d/00-secure-home-hardening.conf` is NOT created
- **AND** all required managed host files and canonical directories exist with exact declared modes and substituted parameters
- **AND** the second invocation leaves every managed file and `/opt/secure-home/provenance.json` byte-identical

#### Scenario: Opt-in SSH hardening requires both workstation attestation and valid authorized_keys

- **GIVEN** a staging root where `--harden-ssh` is passed without `--confirm-ssh-pubkey-verified`, or with missing/empty `authorized_keys`
- **WHEN** `prepare-host.sh --apply --root <tmp> --harden-ssh` executes
- **THEN** it exits non-zero before installing any host configuration file

#### Scenario: Interrupted apply restores prior persistent remote-access configs and writes incomplete marker

- **GIVEN** a staging root containing a prior custom `/etc/nftables.conf` and prior `/etc/ssh/sshd_config.d/00-secure-home-hardening.conf` (or absent prior drop-in)
- **WHEN** `prepare-host.sh --apply` encounters a mid-apply failure after remote-access files were written
- **THEN** the `ERR` trap automatically invokes `restore-remote-access.sh`, restoring exact prior `/etc/nftables.conf` and prior `sshd` state
- **AND** writes `/opt/secure-home/provenance.incomplete.json` recording rollback status and exits non-zero

#### Scenario: Post-disable service verification fails closed if a target service remains active

- **GIVEN** a unit targeted for disable/mask (`rpcbind.service`) whose `systemctl is-active` remains `active` or whose port `111` remains listening
- **WHEN** `disable_and_verify_unit` runs
- **THEN** it returns non-zero rather than reporting success

### Requirement: Deterministic Configuration Drift Detection

`deploy/pi/check-drift.sh` SHALL compare managed host files, permissions,
canonical directories, and `/opt/secure-home/provenance.json` against
`deploy/pi/host-baseline.manifest.json` in strictly read-only mode, returning
exit `0` only when every item is `COMPLIANT` and exit `1` whenever any item is
`DRIFTED` or `MISSING`.

#### Scenario: Freshly applied staging root reports zero drift

- **GIVEN** a staging root prepared by `prepare-host.sh --apply --root <tmp>`
- **WHEN** `bash deploy/pi/check-drift.sh --root <tmp> --json` executes
- **THEN** it exits `0` with `overall == "COMPLIANT"` and `drifted == 0`, `missing == 0`

#### Scenario: File mutation, permission change, or deletion is detected as drift

- **GIVEN** a compliant staging root where either an exact file, a parameterized file, a file mode, or file existence is altered
- **WHEN** `bash deploy/pi/check-drift.sh --root <tmp>` executes
- **THEN** it exits `1` reporting the exact `DRIFTED` or `MISSING` path

### Requirement: Accurate Readiness Verification for Raspberry Pi OS Empirical Gaps

`deploy/pi/verify-host-readiness.sh` SHALL operate strictly read-only (with
offline `--root` and `--fixture-env` support) and SHALL fail closed when the
kernel `memory` cgroup controller is absent, when effective `systemd-journald`
`Storage` is not `persistent` (including overrides from
`40-rpi-volatile-storage.conf`), or when mandatory-disabled RPC units
(`rpcbind*`, `nfs-blkmap`) are active, while keeping `ModemManager` advisory
(`WARN`) and owner-gated services (`bluetooth`, `avahi-daemon`, `lightdm`,
`cups`) non-fatal.

#### Scenario: Compliant offline fixture passes even with owner-gated services active

- **GIVEN** a prepared staging root with `memory` in `cgroup.controllers`, `40-rpi-volatile-storage.conf` overridden by `99-secure-home.conf`, `rpcbind` inactive, and owner-gated units (`bluetooth`, `avahi-daemon`, `lightdm`, `cups`) active
- **WHEN** `bash deploy/pi/verify-host-readiness.sh --root <tmp> --fixture-env <env>` executes
- **THEN** it exits `0`

#### Scenario: Disabled memory cgroup or volatile journald override fails closed

- **GIVEN** an offline fixture where either `cgroup.controllers` omits `memory` OR `40-rpi-volatile-storage.conf` forces `Storage=volatile` without `99-secure-home.conf` (even with `/var/log/journal` present)
- **WHEN** `bash deploy/pi/verify-host-readiness.sh --root <tmp> --fixture-env <env>` executes
- **THEN** it exits `1` naming the failing kernel or journald invariant

### Requirement: Verifiable Public-Key-Only `age` and Encrypted Backup / Staging Restore Without Secret Leakage

`deploy/pi/backup-verify.sh` SHALL snapshot SQLite databases using the WAL-safe
Online Backup API checkpointed to single-file `DELETE` mode, run
`PRAGMA integrity_check` before archiving and after restoring, exclude
`/run/secure-home/secrets` and secret-shaped files, require public-key-only
`--recipient-file` (`age1...`) for `--mode create --cipher age` while failing
closed if any private `AGE-SECRET-KEY-` or `--key-file` is supplied to `create`,
encrypt archives with SHA-256 checksum manifests, refuse restoring onto `/` or
live system roots, reject tar path traversal and unlisted tar members, and
detect ciphertext tampering fail-closed.

#### Scenario: Public-key-only `age` backup creation rejects private keys and accepts valid public recipient files

- **GIVEN** a recipient file containing a private `AGE-SECRET-KEY-` string or `--key-file` supplied to `--mode create --cipher age`
- **WHEN** `backup-verify.sh --mode create --cipher age` executes
- **THEN** it exits `2` fail-closed refusing to proceed with private key material on the Pi

#### Scenario: Disposable WAL SQLite database and config round-trip through encrypted backup and staging restore

- **GIVEN** a disposable staging root containing a WAL-mode SQLite database, non-secret config, and a synthetic `/run/secure-home/secrets/ha_read_token` file
- **WHEN** `backup-verify.sh --mode create` creates an encrypted archive and `backup-verify.sh --mode verify` restores into a clean `<tmp_restore>` directory
- **THEN** both commands exit `0`
- **AND** every restored member SHA-256 and SQLite `PRAGMA integrity_check == ok` and row payload match
- **AND** `/run/secure-home/secrets/ha_read_token` is absent from the backup archive and restore directory

#### Scenario: Tampered encrypted archive fails verification closed

- **GIVEN** an encrypted backup archive whose ciphertext has been modified by one byte
- **WHEN** `backup-verify.sh --mode verify` executes
- **THEN** it exits non-zero refusing to restore

---

## Failure Semantics

| Condition | Required outcome | Classification |
|---|---|---|
| Template byte drift, invalid manifest, or bash syntax error | `validate-config.sh` exits `1` | change-attributable |
| Missing operator SSH public key or invalid CIDR | `prepare-host.sh` exits non-zero without mutating host | fail-closed safety guard |
| Absent kernel `memory` cgroup or `Storage=volatile` journald | `verify-host-readiness.sh` exits `1` | operational / host readiness |
| Tampered archive checksum or corrupt SQLite DB | `backup-verify.sh` exits `1` before restore | fail-closed integrity |

## Compatibility

Existing `deploy/pi/` paths (`docker-daemon.json`, `journald-secure-home.conf`,
`nftables-home-pi.conf`, `docker-compose.template.yml`,
`verify-host-readiness.sh`) are preserved in place and enhanced backward-compatibly.

## Deferred Behavior

- Live execution of `prepare-host.sh`, `verify-host-readiness.sh`, and
  `check-drift.sh` against physical `home-agent-pi` hardware (requires
  authorized maintenance window).
- Live physical power-loss and replacement-NVMe hardware recovery drill
  (requires explicit owner authorization).
- Live container launch (`docker compose up`) and secret provisioning (gated on
  Proposed ADR-0025, Proposed ADR-0026, and explicit deployment authorization).
