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

### Requirement: Safe Idempotent Host Preparation and Non-Secret Provenance

`deploy/pi/prepare-host.sh` SHALL require an explicit `--check` (dry-run) or
`--apply` flag, SHALL support `--root <staging-dir>` offline staging with zero
writes outside `--root` and zero live host/systemd/container side effects,
SHALL enforce SSH public-key presence before installing `sshd` hardening, SHALL
refuse RFC 5737 TEST-NET-1 (`192.0.2.0/24`) on live `/`, SHALL be idempotent
across repeated `--apply` runs, and SHALL record non-secret provenance in
`<root>/opt/secure-home/provenance.json`.

#### Scenario: Dry-run check mode performs preflights and writes zero files

- **GIVEN** a staging root with a valid synthetic operator `authorized_keys` file
- **WHEN** `bash deploy/pi/prepare-host.sh --check --root <tmp> --operator-user <user>` executes
- **THEN** it exits with status `0`
- **AND** writes zero files or directories into `<tmp>`

#### Scenario: Repeated apply runs are byte-for-byte idempotent and record provenance

- **GIVEN** a staging root with a valid synthetic operator `authorized_keys` file and synthetic TEST-NET CIDR `198.51.100.0/24`
- **WHEN** `prepare-host.sh --apply --root <tmp> --operator-user <user> --lan-subnet 198.51.100.0/24` runs twice
- **THEN** both invocations exit `0`
- **AND** all managed host files and canonical directories exist with exact declared modes and substituted parameters
- **AND** the second invocation leaves every managed file and `/opt/secure-home/provenance.json` byte-identical

#### Scenario: Missing operator SSH authorized_keys fails closed

- **GIVEN** a staging root where `/home/<user>/.ssh/authorized_keys` is absent or empty
- **WHEN** `prepare-host.sh --apply --root <tmp> --operator-user <user>` executes
- **THEN** it exits non-zero before installing any host configuration file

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

### Requirement: Verifiable Encrypted Backup and Staging Restore Without Secret Leakage

`deploy/pi/backup-verify.sh` SHALL snapshot SQLite databases using the WAL-safe
Online Backup API, run `PRAGMA integrity_check` before archiving and after
restoring, exclude `/run/secure-home/secrets` and secret-shaped files, encrypt
archives with SHA-256 checksum manifests, refuse restoring onto `/`, reject tar
path traversal, and detect ciphertext tampering fail-closed.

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
