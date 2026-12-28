"""Offline disposable-fixture verification for reproducible Pi 5 infrastructure.

IMPORTANT BOUNDARY:
Every test in this module operates strictly against disposable temporary
directories (``tmp_path``) and static repository files under ``deploy/pi/``.
These tests prove template manifest SHA-256 parity, idempotent staging apply,
lockout-guard refusals, configuration drift detection, Raspberry Pi OS
readiness regressions, and encrypted SQLite WAL backup/restore mechanics.

They are strictly **offline disposable-fixture verification** and MUST NEVER
be cited as a live hardware recovery test or live Pi host execution.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import secrets
import shutil
import sqlite3
import subprocess
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DEPLOY_PI = REPO_ROOT / "deploy" / "pi"

EXPECTED_SCRIPTS = (
    "validate-config.sh",
    "prepare-host.sh",
    "verify-host-readiness.sh",
    "check-drift.sh",
    "backup-verify.sh",
)

SYNTHETIC_OPERATOR_PUBKEY = f"ssh-ed25519 {'A' * 68} pi-fixture@example\n"


def _run_bash(
    script: Path,
    *args: str,
    cwd: Path = REPO_ROOT,
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["bash", str(script), *args],
        cwd=cwd,
        capture_output=True,
        text=True,
        check=False,
    )


def _seed_staging_root(root: Path, operator: str = "piop") -> Path:
    """Create a minimal disposable staging root with valid operator SSH key."""
    ssh_dir = root / "home" / operator / ".ssh"
    ssh_dir.mkdir(parents=True, exist_ok=True)
    auth_keys = ssh_dir / "authorized_keys"
    auth_keys.write_text(SYNTHETIC_OPERATOR_PUBKEY, encoding="utf-8")
    auth_keys.chmod(0o600)

    boot_dir = root / "boot" / "firmware"
    boot_dir.mkdir(parents=True, exist_ok=True)
    (boot_dir / "cmdline.txt").write_text(
        "console=serial0,115200 root=PARTUUID=00000000-02 rootfstype=ext4 rootwait\n",
        encoding="utf-8",
    )
    return root


def _snapshot_tree(root: Path, rel_paths: list[str]) -> dict[str, tuple[str, str]]:
    """Return {rel_path: (octal_mode, sha256)} for deterministic idempotency checks."""
    snap: dict[str, tuple[str, str]] = {}
    for rel in rel_paths:
        target = root / rel.lstrip("/")
        mode = f"{target.stat().st_mode & 0o7777:04o}"
        digest = hashlib.sha256(target.read_bytes()).hexdigest()
        snap[rel] = (mode, digest)
    return snap


def _write_fixture_env(path: Path, values: dict[str, str]) -> Path:
    lines = [f"{k}={v}" for k, v in values.items()]
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return path


def _build_compliant_readiness_fixture(
    tmp_path: Path,
    *,
    active_units: str = (
        "systemd-timesyncd.service,docker.service,nftables.service,"
        "bluetooth.service,avahi-daemon.service,lightdm.service,cups.service"
    ),
) -> tuple[Path, Path]:
    """Prepare a staging root + fixture-env representing a compliant Pi 5 host."""
    root = _seed_staging_root(tmp_path / "pi-root", operator="piop")
    apply_res = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(root),
        "--operator-user",
        "piop",
        "--lan-subnet",
        "198.51.100.0/24",
        "--uid",
        "65532",
        "--gid",
        "65532",
        "--enable-memory-cgroup",
    )
    assert apply_res.returncode == 0, apply_res.stdout + apply_res.stderr

    # Debian 13 os-release
    (root / "etc" / "os-release").write_text(
        'ID=debian\nVERSION_ID="13"\nVERSION_CODENAME=trixie\n',
        encoding="utf-8",
    )
    # Kernel cgroup v2 controllers with memory enabled
    cgroup_dir = root / "sys" / "fs" / "cgroup"
    cgroup_dir.mkdir(parents=True, exist_ok=True)
    (cgroup_dir / "cgroup.controllers").write_text("cpuset cpu io memory pids\n", encoding="utf-8")

    # Persistent journal dir PLUS Raspberry Pi OS 40-rpi-volatile-storage.conf
    # (verifies 99-secure-home.conf properly overrides 40-rpi-volatile-storage.conf!)
    (root / "var" / "log" / "journal").mkdir(parents=True, exist_ok=True)
    rpi_dropin_dir = root / "usr" / "lib" / "systemd" / "journald.conf.d"
    rpi_dropin_dir.mkdir(parents=True, exist_ok=True)
    (rpi_dropin_dir / "40-rpi-volatile-storage.conf").write_text(
        "[Journal]\nStorage=volatile\nRuntimeMaxUse=8M\n",
        encoding="utf-8",
    )

    (root / "etc" / "resolv.conf").write_text("nameserver 192.0.2.53\n", encoding="utf-8")

    fixture_env = _write_fixture_env(
        tmp_path / "fixture.env",
        {
            "UNAME_M": "aarch64",
            "UNAME_R": "6.12.47+rpt-rpi-2712",
            "DPKG_ARCH": "arm64",
            "NPROC": "4",
            "MEM_MIB": "8064",
            "DISK_FREE_GIB": "200",
            "DISK_USED_PCT": "12",
            "ROOT_MOUNT_OPTS": "rw,noatime",
            "ACTIVE_UNITS": active_units,
            "NTP_SYNC": "yes",
            "RTC_BATTERY_UV": "3050000",
            "DOCKER_VERSION": "Docker version 29.7.1",
            "COMPOSE_VERSION": "Docker Compose version v5.3.1",
            "NFT_PRESENT": "yes",
            "NFT_RULESET": (
                "table inet secure_home_host { "
                "chain input { type filter hook input priority filter; policy drop; } "
                "chain docker_user_guard { type filter hook forward priority filter - 5; } }"
            ),
            "SSHD_EFFECTIVE": (
                "passwordauthentication no;"
                "permitrootlogin no;"
                "pubkeyauthentication yes;"
                "x11forwarding no;"
                "allowagentforwarding no"
            ),
            "LISTENING_PORTS": "22",
            "UNATTENDED_UPGRADES_INSTALLED": "yes",
            "PRESENT_TOOLS": "sqlite3,jq,git",
            "SECURE_HOME_SHELL": "/usr/sbin/nologin",
            "SECURE_HOME_GROUPS": "secure-home",
            "SECRETS_MOUNT_OWNER": "secure-home:secure-home",
            "SECRETS_MOUNT_INFO": "tmpfs rw,nosuid,nodev,noexec,noswap,size=4096k,mode=700",
            "ETH0_STATE": "up",
            "WLAN0_STATE": "down",
        },
    )
    return root, fixture_env


# ---------------------------------------------------------------------------
# 1. Static validation & manifest SHA-256 parity
# ---------------------------------------------------------------------------


def test_validate_config_passes_and_all_scripts_parse() -> None:
    """Offline static config validator and bash -n syntax checks must pass."""
    res = _run_bash(DEPLOY_PI / "validate-config.sh")
    assert res.returncode == 0, res.stdout + res.stderr
    assert "CONFIG VALIDATION PASSED" in res.stdout

    for script_name in EXPECTED_SCRIPTS:
        script_path = DEPLOY_PI / script_name
        assert script_path.is_file(), f"missing operator script {script_name}"
        assert os.access(script_path, os.X_OK), f"script not executable: {script_name}"
        syntax = subprocess.run(
            ["bash", "-n", str(script_path)],
            capture_output=True,
            text=True,
            check=False,
        )
        assert syntax.returncode == 0, f"bash -n failed for {script_name}: {syntax.stderr}"


def test_validate_config_rejects_mutated_template_sha256(tmp_path: Path) -> None:
    """Mutation guard: altering one byte of any pinned template must fail validation."""
    fake_repo = tmp_path / "repo"
    shutil.copytree(DEPLOY_PI, fake_repo / "deploy" / "pi")

    journald_tpl = fake_repo / "deploy" / "pi" / "journald-secure-home.conf"
    journald_tpl.write_text(
        journald_tpl.read_text(encoding="utf-8") + "# mutated\n", encoding="utf-8"
    )

    res = _run_bash(
        fake_repo / "deploy" / "pi" / "validate-config.sh",
        "--repo-root",
        str(fake_repo),
    )
    assert res.returncode != 0
    assert "SHA-256 mismatch" in res.stdout


# ---------------------------------------------------------------------------
# 2. prepare-host.sh safety guards, dry-run, and idempotency
# ---------------------------------------------------------------------------


def test_prepare_host_refuses_without_mode_and_enforces_lockout_guards(tmp_path: Path) -> None:
    """Hostile cases: omitted mode, missing SSH authorized_keys, and bad CIDR fail closed."""
    staging = tmp_path / "staging"
    staging.mkdir()

    # 1. Missing --check / --apply mode
    no_mode = _run_bash(
        DEPLOY_PI / "prepare-host.sh", "--root", str(staging), "--operator-user", "piop"
    )
    assert no_mode.returncode == 2

    # 2. Missing operator authorized_keys must refuse before installing sshd config
    no_keys = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(staging),
        "--operator-user",
        "piop",
    )
    assert no_keys.returncode == 1
    assert "SSH key preflight FAILED" in no_keys.stderr
    assert not (staging / "etc").exists()

    # 3. Empty authorized_keys must also fail closed
    ssh_dir = staging / "home" / "piop" / ".ssh"
    ssh_dir.mkdir(parents=True)
    (ssh_dir / "authorized_keys").write_text("# comment only\n", encoding="utf-8")
    empty_keys = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(staging),
        "--operator-user",
        "piop",
    )
    assert empty_keys.returncode == 1
    assert "no valid SSH public key" in empty_keys.stderr

    # 4. Malformed LAN subnet CIDR fails closed
    (ssh_dir / "authorized_keys").write_text(SYNTHETIC_OPERATOR_PUBKEY, encoding="utf-8")
    bad_cidr = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(staging),
        "--operator-user",
        "piop",
        "--lan-subnet",
        "not-a-cidr",
    )
    assert bad_cidr.returncode == 2
    assert "Invalid IPv4 CIDR" in bad_cidr.stderr


def test_prepare_host_check_writes_nothing_and_apply_is_idempotent(tmp_path: Path) -> None:
    """--check writes zero files; running --apply twice is byte-for-byte idempotent."""
    root = _seed_staging_root(tmp_path / "stage", operator="piop")
    before_files = sorted(str(p.relative_to(root)) for p in root.rglob("*"))
    cmdline_before = (root / "boot" / "firmware" / "cmdline.txt").read_text(encoding="utf-8")

    # Dry-run (--check) must write ZERO files or directories.
    check_res = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--check",
        "--root",
        str(root),
        "--operator-user",
        "piop",
        "--lan-subnet",
        "198.51.100.0/24",
        "--uid",
        "65532",
        "--gid",
        "65532",
        "--enable-memory-cgroup",
    )
    assert check_res.returncode == 0, check_res.stdout + check_res.stderr
    after_check_files = sorted(str(p.relative_to(root)) for p in root.rglob("*"))
    assert after_check_files == before_files
    assert (root / "boot" / "firmware" / "cmdline.txt").read_text(encoding="utf-8") == (
        cmdline_before
    )

    # Apply run #1
    apply_1 = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(root),
        "--operator-user",
        "piop",
        "--lan-subnet",
        "198.51.100.0/24",
        "--uid",
        "65532",
        "--gid",
        "65532",
        "--enable-memory-cgroup",
    )
    assert apply_1.returncode == 0, apply_1.stdout + apply_1.stderr

    manifest = json.loads((DEPLOY_PI / "host-baseline.manifest.json").read_text(encoding="utf-8"))
    managed_targets = [entry["target_path"] for entry in manifest["managed_files"]]

    # Verify exact modes and parameter rendering
    for entry in manifest["managed_files"]:
        dst = root / entry["target_path"].lstrip("/")
        assert dst.is_file(), f"missing installed file {entry['target_path']}"
        actual_mode = f"{dst.stat().st_mode & 0o7777:04o}"
        assert actual_mode == entry["mode"], (
            f"{entry['target_path']}: expected {entry['mode']}, got {actual_mode}"
        )

    for dspec in manifest["directories"]:
        dpath = root / dspec["path"].lstrip("/")
        assert dpath.is_dir(), f"missing directory {dspec['path']}"
        actual_mode = f"{dpath.stat().st_mode & 0o7777:04o}"
        assert actual_mode == dspec["mode"], (
            f"{dspec['path']}: expected {dspec['mode']}, got {actual_mode}"
        )

    nft_rendered = (root / "etc" / "nftables.conf").read_text(encoding="utf-8")
    assert "define LAN_SUBNET      = 198.51.100.0/24" in nft_rendered

    mount_rendered = (
        root / "etc" / "systemd" / "system" / r"run-secure\x2dhome-secrets.mount"
    ).read_text(encoding="utf-8")
    assert "uid=65532,gid=65532,size=4m,noswap,noexec,nosuid,nodev" in mount_rendered

    cmdline_after = (root / "boot" / "firmware" / "cmdline.txt").read_text(encoding="utf-8")
    assert "cgroup_enable=memory" in cmdline_after
    assert "cgroup_memory=1" in cmdline_after
    assert (root / "boot" / "firmware" / "cmdline.txt.bak").is_file()

    prov_path = root / "opt" / "secure-home" / "provenance.json"
    prov = json.loads(prov_path.read_text(encoding="utf-8"))
    assert prov["schema_version"] == "1.0.0"
    assert prov["staging_mode"] is True
    assert len(prov["files"]) == len(managed_targets)

    snap_after_first = _snapshot_tree(
        root,
        [*managed_targets, "/boot/firmware/cmdline.txt", "/opt/secure-home/provenance.json"],
    )

    # Apply run #2 — must be byte-for-byte idempotent (including provenance.json!)
    apply_2 = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(root),
        "--operator-user",
        "piop",
        "--lan-subnet",
        "198.51.100.0/24",
        "--uid",
        "65532",
        "--gid",
        "65532",
        "--enable-memory-cgroup",
    )
    assert apply_2.returncode == 0, apply_2.stdout + apply_2.stderr
    assert "[INSTALLED]" not in apply_2.stdout
    assert "[WRITTEN]" not in apply_2.stdout
    assert "[UNCHANGED] provenance /opt/secure-home/provenance.json" in apply_2.stdout

    snap_after_second = _snapshot_tree(
        root,
        [*managed_targets, "/boot/firmware/cmdline.txt", "/opt/secure-home/provenance.json"],
    )
    assert snap_after_second == snap_after_first


# ---------------------------------------------------------------------------
# 3. check-drift.sh deterministic drift detection
# ---------------------------------------------------------------------------


def test_check_drift_compliant_and_detects_mutations_and_deletions(tmp_path: Path) -> None:
    """Drift detector returns 0 when compliant and 1 on content, mode, or deletion drift."""
    root = _seed_staging_root(tmp_path / "drift-root", operator="piop")
    apply_res = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(root),
        "--operator-user",
        "piop",
        "--lan-subnet",
        "198.51.100.0/24",
        "--uid",
        "65532",
        "--gid",
        "65532",
    )
    assert apply_res.returncode == 0, apply_res.stdout + apply_res.stderr

    # Baseline compliant
    clean = _run_bash(DEPLOY_PI / "check-drift.sh", "--root", str(root), "--json")
    assert clean.returncode == 0, clean.stdout + clean.stderr
    report = json.loads(clean.stdout)
    assert report["overall"] == "COMPLIANT"
    assert report["counts"]["drifted"] == 0
    assert report["counts"]["missing"] == 0

    # Drift 1: mutate an exact managed file
    daemon_json = root / "etc" / "docker" / "daemon.json"
    original_daemon = daemon_json.read_bytes()
    daemon_json.write_text('{"icc": true}\n', encoding="utf-8")
    d1 = _run_bash(DEPLOY_PI / "check-drift.sh", "--root", str(root), "--json")
    assert d1.returncode == 1
    r1 = json.loads(d1.stdout)
    assert r1["overall"] == "DRIFT_DETECTED"
    assert any(
        item["path"] == "/etc/docker/daemon.json" and item["status"] == "DRIFTED"
        for item in r1["items"]
    )
    daemon_json.write_bytes(original_daemon)

    # Drift 2: mutate a parameterized managed file
    nft_conf = root / "etc" / "nftables.conf"
    original_nft = nft_conf.read_bytes()
    nft_conf.write_text(nft_conf.read_text(encoding="utf-8") + "# tampered\n", encoding="utf-8")
    d2 = _run_bash(DEPLOY_PI / "check-drift.sh", "--root", str(root), "--json")
    assert d2.returncode == 1
    r2 = json.loads(d2.stdout)
    assert any(
        item["path"] == "/etc/nftables.conf" and item["status"] == "DRIFTED" for item in r2["items"]
    )
    nft_conf.write_bytes(original_nft)

    # Drift 3: permission mode widening
    sshd_dropin = root / "etc" / "ssh" / "sshd_config.d" / "00-secure-home-hardening.conf"
    sshd_dropin.chmod(0o666)
    d3 = _run_bash(DEPLOY_PI / "check-drift.sh", "--root", str(root), "--json")
    assert d3.returncode == 1
    r3 = json.loads(d3.stdout)
    assert any(
        item["path"] == "/etc/ssh/sshd_config.d/00-secure-home-hardening.conf"
        and item["status"] == "DRIFTED"
        and "mode expected=0644" in item["detail"]
        for item in r3["items"]
    )
    sshd_dropin.chmod(0o644)

    # Drift 4: missing managed file
    apt_20 = root / "etc" / "apt" / "apt.conf.d" / "20auto-upgrades"
    apt_20.unlink()
    d4 = _run_bash(DEPLOY_PI / "check-drift.sh", "--root", str(root), "--json")
    assert d4.returncode == 1
    r4 = json.loads(d4.stdout)
    assert any(
        item["path"] == "/etc/apt/apt.conf.d/20auto-upgrades" and item["status"] == "MISSING"
        for item in r4["items"]
    )


# ---------------------------------------------------------------------------
# 4. verify-host-readiness.sh empirical Pi OS regression checks
# ---------------------------------------------------------------------------


def test_verify_host_readiness_offline_fixtures_cover_empirical_gaps(tmp_path: Path) -> None:
    """Readiness verifier enforces memory cgroup, persistent journald, and tiered services."""
    root, fixture_env = _build_compliant_readiness_fixture(tmp_path)

    # 1. Compliant fixture passes even when owner-gated services
    #    (bluetooth, avahi, lightdm, cups) are active.
    ok = _run_bash(
        DEPLOY_PI / "verify-host-readiness.sh",
        "--root",
        str(root),
        "--fixture-env",
        str(fixture_env),
    )
    assert ok.returncode == 0, ok.stdout + ok.stderr
    assert "OFFLINE FIXTURE MODE" in ok.stdout
    assert "HOST BASELINE READY" in ok.stdout

    # 2. Regression (Track 5 finding #1): missing kernel memory cgroup controller MUST FAIL
    cgroup_file = root / "sys" / "fs" / "cgroup" / "cgroup.controllers"
    cgroup_file.write_text("cpuset cpu io pids\n", encoding="utf-8")
    no_mem = _run_bash(
        DEPLOY_PI / "verify-host-readiness.sh",
        "--root",
        str(root),
        "--fixture-env",
        str(fixture_env),
    )
    assert no_mem.returncode == 1
    assert "memory controller is DISABLED" in no_mem.stdout
    cgroup_file.write_text("cpuset cpu io memory pids\n", encoding="utf-8")

    # 3. Regression (Track 5 finding #2): 40-rpi-volatile-storage.conf without 99-secure-home.conf
    #    MUST FAIL even when /var/log/journal directory exists!
    j99 = root / "etc" / "systemd" / "journald.conf.d" / "99-secure-home.conf"
    j99_bytes = j99.read_bytes()
    j99.unlink()
    vol = _run_bash(
        DEPLOY_PI / "verify-host-readiness.sh",
        "--root",
        str(root),
        "--fixture-env",
        str(fixture_env),
    )
    assert vol.returncode == 1
    assert "Storage is 'volatile'" in vol.stdout
    j99.write_bytes(j99_bytes)

    # 4. Regression (Track 5 finding #3a): active rpcbind MUST FAIL
    rpc_env = tmp_path / "fixture-rpc.env"
    rpc_env.write_text(
        fixture_env.read_text(encoding="utf-8").replace(
            "ACTIVE_UNITS=",
            "ACTIVE_UNITS=rpcbind.service,",
        ),
        encoding="utf-8",
    )
    rpc_res = _run_bash(
        DEPLOY_PI / "verify-host-readiness.sh",
        "--root",
        str(root),
        "--fixture-env",
        str(rpc_env),
    )
    assert rpc_res.returncode == 1
    assert "Mandatory-disabled unit is active: rpcbind.service" in rpc_res.stdout

    # 5. Regression (Track 5 finding #3b): active ModemManager emits WARN (advisory, not hard fail)
    mm_env = tmp_path / "fixture-mm.env"
    mm_env.write_text(
        fixture_env.read_text(encoding="utf-8").replace(
            "ACTIVE_UNITS=",
            "ACTIVE_UNITS=ModemManager.service,",
        ),
        encoding="utf-8",
    )
    mm_res = _run_bash(
        DEPLOY_PI / "verify-host-readiness.sh",
        "--root",
        str(root),
        "--fixture-env",
        str(mm_env),
    )
    assert mm_res.returncode == 0, mm_res.stdout + mm_res.stderr
    assert "WARN" in mm_res.stdout
    assert "ModemManager.service is active" in mm_res.stdout


# ---------------------------------------------------------------------------
# 5. backup-verify.sh offline disposable-fixture round-trip & tamper checks
# ---------------------------------------------------------------------------


def test_backup_verify_offline_disposable_fixture_round_trip_and_tamper_refusal(
    tmp_path: Path,
) -> None:
    """Offline disposable-fixture verification of encrypted SQLite WAL backup & staging restore.

    NOTE: Exercises disposable synthetic fixtures strictly inside ``tmp_path``;
    this is NOT a live hardware recovery test.
    """
    src_root = tmp_path / "src-root"
    cfg_dir = src_root / "opt" / "secure-home" / "config"
    openfga_dir = src_root / "var" / "lib" / "secure-home" / "openfga"
    secrets_dir = src_root / "run" / "secure-home" / "secrets"
    cfg_dir.mkdir(parents=True)
    openfga_dir.mkdir(parents=True)
    secrets_dir.mkdir(parents=True)

    sample_cfg = cfg_dir / "topology-sample.json"
    sample_cfg.write_text('{"zone":"fixture-garage","synthetic":true}\n', encoding="utf-8")

    # Place a synthetic file inside /run/secure-home/secrets to prove strict exclusion!
    excluded_secret_fixture = secrets_dir / "ha_read_token"
    excluded_secret_fixture.write_text(secrets.token_hex(16), encoding="utf-8")

    # Create a real WAL-mode SQLite database with synthetic non-secret rows.
    db_path = openfga_dir / "openfga.db"
    conn = sqlite3.connect(str(db_path))
    try:
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute(
            "CREATE TABLE fixture_tuples (id INTEGER PRIMARY KEY, subject TEXT, rel TEXT);"
        )
        conn.execute(
            "INSERT INTO fixture_tuples (subject, rel) VALUES (?, ?), (?, ?);",
            ("user:fixture-owner", "owner", "agent:fixture-reader", "viewer"),
        )
        conn.commit()
    finally:
        conn.close()

    # Ephemeral throwaway passphrase strictly inside tmp_path (never tracked).
    passphrase_file = tmp_path / "fixture.passphrase"
    passphrase_file.write_text(secrets.token_hex(24) + "\n", encoding="utf-8")
    passphrase_file.chmod(0o600)

    out_dir = tmp_path / "backups"

    # 1. Dry-run writes zero files
    dry = _run_bash(
        DEPLOY_PI / "backup-verify.sh",
        "--mode",
        "create",
        "--root",
        str(src_root),
        "--out-dir",
        str(out_dir),
        "--dry-run",
    )
    assert dry.returncode == 0, dry.stdout + dry.stderr
    assert not out_dir.exists()

    # 2. Encrypted backup creation
    created = _run_bash(
        DEPLOY_PI / "backup-verify.sh",
        "--mode",
        "create",
        "--root",
        str(src_root),
        "--out-dir",
        str(out_dir),
        "--key-file",
        str(passphrase_file),
        "--cipher",
        "gpg",
        "--name",
        "fixture-pi",
    )
    assert created.returncode == 0, created.stdout + created.stderr

    enc_archive = out_dir / "fixture-pi.tar.gz.enc"
    sha_file = out_dir / "fixture-pi.tar.gz.enc.sha256"
    manifest_file = out_dir / "fixture-pi.manifest.json"
    assert enc_archive.is_file()
    assert sha_file.is_file()
    assert manifest_file.is_file()

    manifest = json.loads(manifest_file.read_text(encoding="utf-8"))
    assert manifest["secrets_excluded"] is True
    member_paths = [m["path"] for m in manifest["members"]]
    assert "opt/secure-home/config/topology-sample.json" in member_paths
    assert "var/lib/secure-home/openfga/openfga.db" in member_paths
    assert not any("secrets" in p for p in member_paths)

    # 3. Refuse restoring onto live root /
    refuse_root = _run_bash(
        DEPLOY_PI / "backup-verify.sh",
        "--mode",
        "verify",
        "--archive",
        str(enc_archive),
        "--key-file",
        str(passphrase_file),
        "--restore-dir",
        "/",
        "--cipher",
        "gpg",
    )
    assert refuse_root.returncode == 2

    # 4. Verified decrypt + manifest checksum + staging restore + SQLite integrity_check
    restore_dir = tmp_path / "restore-staging"
    verified = _run_bash(
        DEPLOY_PI / "backup-verify.sh",
        "--mode",
        "verify",
        "--archive",
        str(enc_archive),
        "--key-file",
        str(passphrase_file),
        "--restore-dir",
        str(restore_dir),
        "--cipher",
        "gpg",
    )
    assert verified.returncode == 0, verified.stdout + verified.stderr

    restored_cfg = restore_dir / "opt" / "secure-home" / "config" / "topology-sample.json"
    assert restored_cfg.read_bytes() == sample_cfg.read_bytes()
    assert not (restore_dir / "run" / "secure-home" / "secrets").exists()

    restored_db = restore_dir / "var" / "lib" / "secure-home" / "openfga" / "openfga.db"
    rconn = sqlite3.connect(f"file:{restored_db}?mode=ro", uri=True)
    try:
        assert rconn.execute("PRAGMA integrity_check;").fetchall() == [("ok",)]
        rows = rconn.execute("SELECT subject, rel FROM fixture_tuples ORDER BY id;").fetchall()
        assert rows == [
            ("user:fixture-owner", "owner"),
            ("agent:fixture-reader", "viewer"),
        ]
    finally:
        rconn.close()

    # 5. Ciphertext tamper refusal (flip one byte in encrypted archive)
    raw = bytearray(enc_archive.read_bytes())
    raw[-1] ^= 0xFF
    enc_archive.write_bytes(bytes(raw))

    tampered = _run_bash(
        DEPLOY_PI / "backup-verify.sh",
        "--mode",
        "verify",
        "--archive",
        str(enc_archive),
        "--key-file",
        str(passphrase_file),
        "--restore-dir",
        str(tmp_path / "restore-tampered"),
        "--cipher",
        "gpg",
    )
    assert tampered.returncode != 0
    assert "SHA-256 verification FAILED" in tampered.stderr


# ---------------------------------------------------------------------------
# 6. Documentation & canonical root integrity
# ---------------------------------------------------------------------------


def test_pi_infrastructure_documentation_links_and_canonical_root() -> None:
    """Canonical deploy/pi/ root has no competing infra/ dir and all doc links resolve."""
    assert not (REPO_ROOT / "infra").exists(), "competing top-level infra/ directory is forbidden"

    docs = (
        REPO_ROOT / "deploy" / "pi" / "README.md",
        REPO_ROOT / "deploy" / "README.md",
        REPO_ROOT / "docs" / "operations" / "INDEX.md",
        REPO_ROOT / "docs" / "operations" / "pi-deployment-baseline.md",
        REPO_ROOT / "docs" / "operations" / "pi-recovery-and-reproducibility.md",
    )
    link_re = re.compile(r"\]\(([^)#]+)(?:#[^)]*)?\)")
    missing: list[str] = []
    for doc in docs:
        text = doc.read_text(encoding="utf-8")
        for match in link_re.finditer(text):
            target = match.group(1)
            if target.startswith(("http://", "https://", "mailto:")):
                continue
            resolved = (doc.parent / target).resolve()
            if not resolved.exists():
                missing.append(f"{doc.relative_to(REPO_ROOT)} -> {target}")

    assert missing == [], f"broken documentation links: {missing}"
