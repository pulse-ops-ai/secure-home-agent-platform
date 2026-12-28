# Assurance Plan: pi-reproducible-infrastructure

## Risk classification

**Medium** — touches host-hardening templates, firewall/SSH configuration
automation, backup/restore verification scripts, and operational recovery
documentation. All artifacts remain **inert** in this landing (zero live host
mutation, zero container launch, zero secret materialization).

## Invariants

- **INV-PI-01 (Canonical root):** All Pi host templates, manifest, and operator
  scripts live under `deploy/pi/`; no competing `infra/` directory exists.
- **INV-PI-02 (Manifest SHA-256 parity):** Every managed template and Compose
  template matches its exact pinned `template_sha256` in
  `deploy/pi/host-baseline.manifest.json`.
- **INV-PI-03 (Dry-run zero mutation):** `prepare-host.sh --check --root <tmp>`
  writes zero files or directories.
- **INV-PI-04 (Idempotency):** Running `prepare-host.sh --apply --root <tmp>`
  twice produces byte-identical managed files, modes, and `provenance.json` with
  zero side effects outside `<tmp>`.
- **INV-PI-05 (Fail-closed lockout, rollback, & service-verification guards):**
  `prepare-host.sh` keeps SSH hardening disabled by default (preserving
  existing SSH, `sudo`, and `tmux`), requires both valid `authorized_keys` and
  `--confirm-ssh-pubkey-verified` for `--harden-ssh`, refuses malformed/host-bit
  CIDRs and live RFC 5737 overlaps, snapshots prior persistent remote-access
  configs and arms `restore-remote-access.sh` rollback BEFORE mutating
  remote-access files (rolling back automatically on `ERR`/`INT`/`TERM` with
  `provenance.incomplete.json`), and fails closed if any disabled/masked target
  service remains active.
- **INV-PI-06 (Deterministic drift detection):** `check-drift.sh` returns `0`
  only when all managed files, modes, directories, and provenance match; any
  content, mode, or existence mutation returns `1`.
- **INV-PI-07 (Empirical Pi OS regression coverage):**
  `verify-host-readiness.sh` fails closed if kernel `memory` cgroup is absent,
  if `40-rpi-volatile-storage.conf` forces `Storage=volatile` without
  `99-secure-home.conf`, or if `rpcbind` is active, while keeping `ModemManager`
  advisory (`WARN`) and owner-gated services non-fatal.
- **INV-PI-08 (Public-key-only `age` & backup integrity):** `backup-verify.sh`
  excludes `/run/secure-home/secrets`, enforces public-key-only
  `--recipient-file` (`age1...`) for `create --cipher age` (refusing private
  `AGE-SECRET-KEY-` keys on the Pi), verifies SQLite `PRAGMA integrity_check`,
  enforces exact tar-to-manifest parity, detects ciphertext tamper, and
  restores cleanly into an isolated staging directory.
- **INV-PI-09 (Sanitization & truth boundary):** Zero secrets, real private
  IPs, real MACs, or real tailnet names exist in tracked files; offline fixture
  tests are never misrepresented as live hardware recovery proof.

## State-space model

- `prepare-host.sh`: mode (`omitted` | `--check` | `--apply`), target
  (`staging` | `live`), SSH `authorized_keys` (`valid` | `missing` | `empty`),
  `LAN_SUBNET` (`valid` | `malformed` | `TEST-NET`).
- `check-drift.sh`: state (`compliant` | `exact file mutated` | `parameterized
  file mutated` | `mode drifted` | `file missing`).
- `verify-host-readiness.sh`: `cgroup.controllers` (`has memory` | `no memory`),
  `journald` (`40-volatile only` | `40-volatile + 99-persistent`), services
  (`rpcbind active` | `ModemManager active` | `owner-gated active`).
- `backup-verify.sh`: mode (`create --dry-run` | `create` | `verify`), archive
  integrity (`intact` | `1-byte tampered`), restore target (`staging` | `/`).

## Decision tables

See `design.md` Decision Tables for `prepare-host.sh` and `check-drift.sh`. Every
ambiguous or unsafe condition fails closed with non-zero exit code.

## Cross-requirement interactions

- `prepare-host.sh` renders parameterized `nftables.conf` and `.mount` units and
  records `installed_sha256` + `template_sha256` in `provenance.json`;
  `check-drift.sh` validates both hashes so neither host-side mutation nor
  repo-side template updates escape detection.
- `prepare-host.sh --enable-memory-cgroup` updates `cmdline.txt` without
  duplicating parameters, aligning directly with `verify-host-readiness.sh`'s
  `memory` cgroup check.

## Proof obligations

- **EX-01:** `bash deploy/pi/validate-config.sh` passes exit `0` on the real
  repository (`test_validate_config_passes_and_all_scripts_parse`,
  `test_apt_unattended_clears_inherited_origins_empirically`).
- **EX-02:** `prepare-host.sh --check` writes zero files, default `--apply`
  leaves SSH hardening deferred and is byte-for-byte idempotent, opt-in
  `--harden-ssh` requires `--confirm-ssh-pubkey-verified`, symlinked ancestors
  under `--root` fail closed with zero external/rollback writes across
  `prepare-host.sh`, `restore-remote-access.sh`, `check-drift.sh`,
  `verify-host-readiness.sh`, and `backup-verify.sh`, interrupted apply
  automatically rolls back persistent `nftables`/`sshd` configs and writes
  `provenance.incomplete.json`, and `disable_and_verify_unit` fails closed if a
  service remains active
  (`test_prepare_host_check_writes_nothing_and_apply_is_idempotent`,
  `test_prepare_host_persistent_rollback_and_interruption_safety`,
  `test_prepare_host_disable_and_verify_unit_post_check`,
  `test_prepare_host_and_sibling_scripts_reject_symlinked_ancestors`).
- **EX-03:** `check-drift.sh` passes when compliant and fails on exact mutation,
  parameterized mutation, chmod drift, deletion, and unreadable/corrupt inputs
  (`test_check_drift_compliant_and_detects_mutations_and_deletions`).
- **EX-04:** `verify-host-readiness.sh` passes compliant fixture (including
  active owner-gated services) and fails on missing `memory` cgroup,
  `40-rpi-volatile-storage.conf` without `99-secure-home.conf`, or active
  `rpcbind` (`test_verify_host_readiness_offline_fixtures_cover_empirical_gaps`).
- **EX-05:** `backup-verify.sh` dry-run, encrypted create/verify across `gpg`
  and `openssl`, public-key-only `age` `--recipient-file` validation and
  private-key refusal (plus full `age` round-trip via stub/binary), SQLite
  `PRAGMA integrity_check == ok`, secret exclusion, tamper refusal, `--name`
  validation, `--restore-dir` canonicalization guard, and unlisted
  tar-member/manifest-traversal rejection
  (`test_backup_verify_offline_disposable_fixture_round_trip_and_tamper_refusal`,
  `test_backup_verify_rejects_path_traversal_unlisted_members_and_unsafe_restore_dirs`,
  `test_backup_verify_age_public_key_only_contract`).
- **EX-06:** Repository gates (`validate-scaffold.sh`, `scan-secrets.sh`,
  `format:check`, `check:workspace`, `check:imports`, `check:lint-policy`,
  `ruff`, `mypy`, `pytest` sharding & doc authority).

## Property tests

`not_applicable` — deterministic finite state space across 8 templates and 5
operator scripts is exhaustively covered by parameterized example and hostile
fixture tests.

## Hostile corpus

- **ADV-01:** Mutating a copied template breaks `validate-config.sh` SHA-256 parity.
- **ADV-02:** Missing/empty operator `authorized_keys` causes `prepare-host.sh` to refuse.
- **ADV-03:** Malformed `--lan-subnet` or omitted mode causes `prepare-host.sh` to refuse.
- **ADV-04:** `40-rpi-volatile-storage.conf` forcing `Storage=volatile` with an
  existing `/var/log/journal` directory causes `verify-host-readiness.sh` to fail.
- **ADV-05:** Missing `memory` in `cgroup.controllers` causes readiness failure.
- **ADV-06:** 1-byte tamper in `.tar.gz.enc` or `--restore-dir /` causes
  `backup-verify.sh` to fail closed.

## Mutation targets

- **MUT-01:** Altering a single byte of any managed template fails `validate-config.sh`
  and `check-drift.sh`.
- **MUT-02:** Altering a managed file mode (`0644` -> `0666`) fails `check-drift.sh`.
- **MUT-03:** Removing `99-secure-home.conf` under `40-rpi-volatile-storage.conf`
  fails `verify-host-readiness.sh`.

## Traceability plan

| Requirement / Scenario | Landing | Task | Proving test |
|---|---|---|---|
| Manifest SHA-256 & static validation | PR-1 | 1.1, 1.2, 2.1 | `tests/test_pi_infrastructure.py::test_validate_config_passes_and_all_scripts_parse`, `test_validate_config_rejects_mutated_template_sha256` |
| Safe idempotent `prepare-host.sh` | PR-1 | 1.3, 2.1 | `tests/test_pi_infrastructure.py::test_prepare_host_refuses_without_mode_and_enforces_lockout_guards`, `test_prepare_host_check_writes_nothing_and_apply_is_idempotent` |
| Deterministic `check-drift.sh` | PR-1 | 1.4, 2.1 | `tests/test_pi_infrastructure.py::test_check_drift_compliant_and_detects_mutations_and_deletions` |
| Empirical Pi OS readiness fixes | PR-1 | 1.5, 2.1 | `tests/test_pi_infrastructure.py::test_verify_host_readiness_offline_fixtures_cover_empirical_gaps` |
| Encrypted backup & staging restore | PR-1 | 1.6, 2.1 | `tests/test_pi_infrastructure.py::test_backup_verify_offline_disposable_fixture_round_trip_and_tamper_refusal`, `test_backup_verify_rejects_path_traversal_unlisted_members_and_unsafe_restore_dirs` |
| Live hardware execution & recovery drill | Deferred (owner maintenance window) | Deferred | Requires authorized physical Pi drill |

## Landing plan

Single atomic PR (`PR-1`, inert authority posture) shipping all templates,
manifest, scripts, docs, OpenSpec artifacts, and automated offline pytest
coverage together.

## Review plan

- Evidence review of local command outputs and offline disposable-fixture tests.
- Repository-aware semantic review confirming zero live mutations, zero secrets
  or real host identifiers, and clear distinction between offline verification
  and pending live hardware recovery drills.

## Rollout and rollback

`not_applicable` — this landing is strictly inert (no live service deployment
or live host execution). Live host rollback steps are documented in
`docs/operations/pi-deployment-baseline.md` §10 and
`docs/operations/pi-recovery-and-reproducibility.md` §9.

## Assurance completeness

- All current-scope invariants have automated offline fixture proof obligations.
- Live hardware execution and physical power-loss/replacement-NVMe drills are
  explicitly deferred and never claimed as proven.
