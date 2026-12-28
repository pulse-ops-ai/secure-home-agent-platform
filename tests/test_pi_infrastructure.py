"""Offline disposable-fixture verification for reproducible Pi 5 infrastructure.

IMPORTANT BOUNDARY:
Every test in this module operates strictly against disposable temporary
directories (``tmp_path``) and static repository files under ``deploy/pi/``.
These tests prove template manifest SHA-256 parity, idempotent staging apply,
deferred SSH hardening defaults, workstation pubkey attestation guards,
persistent remote-access rollback on interruption, post-disable service
verification, configuration drift detection, Raspberry Pi OS readiness
regressions, and public-key-only ``age`` / encrypted SQLite WAL backup &
staging restore mechanics.

They are strictly **offline disposable-fixture verification** and MUST NEVER
be cited as a live hardware recovery test or live Pi host execution.
"""

from __future__ import annotations

import hashlib
import io
import json
import os
import re
import secrets
import shutil
import sqlite3
import subprocess
import tarfile
from pathlib import Path

import pytest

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
SYNTHETIC_AGE_PUBLIC_RECIPIENT = "age1" + "q" * 58
SYNTHETIC_AGE_PRIV_MARKER = "AGE-SEC" + "RET-KEY-1" + "Q" * 58


def _run_bash(
    script: Path,
    *args: str,
    cwd: Path = REPO_ROOT,
    env_extra: dict[str, str] | None = None,
) -> subprocess.CompletedProcess[str]:
    env = dict(os.environ)
    if env_extra:
        env.update(env_extra)
    return subprocess.run(
        ["bash", str(script), *args],
        cwd=cwd,
        env=env,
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
    sshd_effective: str = (
        "passwordauthentication yes;permitrootlogin prohibit-password;pubkeyauthentication yes"
    ),
) -> tuple[Path, Path]:
    """Prepare a staging root + fixture-env representing a compliant Pi 5 host (SSH deferred)."""
    root = _seed_staging_root(tmp_path / "pi-root", operator="piop")
    apply_res = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(root),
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
            "SSHD_EFFECTIVE": sshd_effective,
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


def _craft_encrypted_tar(
    tmp_path: Path,
    name: str,
    passphrase_file: Path,
    files: dict[str, bytes],
    *,
    symlinks: dict[str, str] | None = None,
) -> Path:
    """Create an openssl-encrypted tar archive + valid .sha256 for hostile verify tests."""
    plain = tmp_path / f"{name}.tar.gz"
    with tarfile.open(plain, "w:gz") as tf:
        for rel, content in files.items():
            info = tarfile.TarInfo(name=rel)
            info.size = len(content)
            tf.addfile(info, io.BytesIO(content))
        for link_name, link_target in (symlinks or {}).items():
            sinfo = tarfile.TarInfo(name=link_name)
            sinfo.type = tarfile.SYMTYPE
            sinfo.linkname = link_target
            tf.addfile(sinfo)

    enc = tmp_path / f"{name}.tar.gz.enc"
    enc_res = subprocess.run(
        [
            "openssl",
            "enc",
            "-aes-256-cbc",
            "-pbkdf2",
            "-iter",
            "100000",
            "-salt",
            "-in",
            str(plain),
            "-out",
            str(enc),
            "-pass",
            f"file:{passphrase_file}",
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert enc_res.returncode == 0, enc_res.stderr
    plain.unlink()

    digest = hashlib.sha256(enc.read_bytes()).hexdigest()
    (tmp_path / f"{name}.tar.gz.enc.sha256").write_text(f"{digest}  {enc.name}\n", encoding="utf-8")
    return enc


# ---------------------------------------------------------------------------
# 1. Static validation & manifest SHA-256 parity
# ---------------------------------------------------------------------------


def test_validate_config_passes_and_all_scripts_parse() -> None:
    """Offline static config validator and bash -n syntax checks must pass."""
    res = _run_bash(DEPLOY_PI / "validate-config.sh")
    assert res.returncode == 0, res.stdout + res.stderr
    assert "CONFIG VALIDATION PASSED" in res.stdout
    assert "sshd-hardening is declared optional=true" in res.stdout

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
# 2. prepare-host.sh safety guards, opt-in SSH, rollback, & service verification
# ---------------------------------------------------------------------------


def test_prepare_host_refuses_without_mode_and_enforces_lockout_guards(tmp_path: Path) -> None:
    """Hostile cases: mode, opt-in SSH attestation/keys, UID/GID, CIDRs, symlinks, rollback."""
    staging = tmp_path / "staging"
    staging.mkdir()

    # 1. Missing --check / --apply mode
    no_mode = _run_bash(DEPLOY_PI / "prepare-host.sh", "--root", str(staging))
    assert no_mode.returncode == 2

    # 2. --harden-ssh WITHOUT --confirm-ssh-pubkey-verified fails closed (exit 2)
    no_attest = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(staging),
        "--harden-ssh",
        "--operator-user",
        "piop",
    )
    assert no_attest.returncode == 2
    assert "--confirm-ssh-pubkey-verified" in no_attest.stderr
    assert not (staging / "etc").exists()

    # 3. --harden-ssh + attestation with missing authorized_keys fails closed (exit 1)
    no_keys = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(staging),
        "--harden-ssh",
        "--confirm-ssh-pubkey-verified",
        "--operator-user",
        "piop",
    )
    assert no_keys.returncode == 1
    assert "SSH key preflight FAILED" in no_keys.stderr
    assert not (staging / "etc").exists()

    # 4. --harden-ssh + attestation with empty authorized_keys fails closed (exit 1)
    ssh_dir = staging / "home" / "piop" / ".ssh"
    ssh_dir.mkdir(parents=True)
    (ssh_dir / "authorized_keys").write_text("# comment only\n", encoding="utf-8")
    empty_keys = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(staging),
        "--harden-ssh",
        "--confirm-ssh-pubkey-verified",
        "--operator-user",
        "piop",
    )
    assert empty_keys.returncode == 1
    assert "no valid SSH public key" in empty_keys.stderr

    # 5. Malformed or non-canonical host-bit LAN subnet CIDR fails closed (B6)
    (ssh_dir / "authorized_keys").write_text(SYNTHETIC_OPERATOR_PUBKEY, encoding="utf-8")
    for bad_net in ("not-a-cidr", "192.0.2.1/24", "198.51.100.7/24"):
        bad_cidr = _run_bash(
            DEPLOY_PI / "prepare-host.sh",
            "--apply",
            "--root",
            str(staging),
            "--lan-subnet",
            bad_net,
        )
        assert bad_cidr.returncode == 2, f"expected exit 2 for {bad_net}: {bad_cidr.stderr}"

    # 6. Live / refuses ANY subnet overlapping RFC 5737 TEST-NET-1/2/3 (B6; safe --check)
    for test_net in ("192.0.2.0/24", "192.0.2.0/25", "198.51.100.0/24", "203.0.113.0/24"):
        live_refuse = _run_bash(
            DEPLOY_PI / "prepare-host.sh",
            "--check",
            "--root",
            "/",
            "--lan-subnet",
            test_net,
        )
        assert live_refuse.returncode == 1, f"expected RFC 5737 refusal for {test_net}"
        assert "RFC 5737 TEST-NET" in live_refuse.stderr

    # 7. UID/GID colon injection, root 0, and overflow rejected separately (B6)
    for bad_flag, bad_val in (
        ("--uid", "65532:65532"),
        ("--gid", "100:200"),
        ("--uid", "0"),
        ("--gid", "0"),
        ("--uid", "70000"),
        ("--gid", "abc"),
    ):
        bad_id = _run_bash(
            DEPLOY_PI / "prepare-host.sh",
            "--apply",
            "--root",
            str(staging),
            bad_flag,
            bad_val,
        )
        assert bad_id.returncode == 2, f"expected exit 2 for {bad_flag}={bad_val}"

    # 8. Refuses empty cmdline.txt (NB8)
    boot_dir = staging / "boot" / "firmware"
    boot_dir.mkdir(parents=True)
    (boot_dir / "cmdline.txt").write_text("   \n", encoding="utf-8")
    empty_cmd = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(staging),
        "--enable-memory-cgroup",
    )
    assert empty_cmd.returncode == 1
    assert "empty kernel cmdline" in empty_cmd.stderr
    (boot_dir / "cmdline.txt").unlink()

    # 9. Refuses writing through a symlink at a managed target path (NB8)
    sym_root = _seed_staging_root(tmp_path / "sym-staging", operator="piop")
    (sym_root / "etc" / "docker").mkdir(parents=True)
    outside_file = tmp_path / "outside-target.txt"
    outside_file.write_text("untouched\n", encoding="utf-8")
    (sym_root / "etc" / "docker" / "daemon.json").symlink_to(outside_file)
    sym_res = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(sym_root),
    )
    assert sym_res.returncode == 1
    assert "Refusing to operate on symlink" in sym_res.stderr
    assert outside_file.read_text(encoding="utf-8") == "untouched\n"

    # 10. Opt-in --harden-ssh succeeds when BOTH valid authorized_keys and attestation are given
    ssh_ok_root = _seed_staging_root(tmp_path / "ssh-optin-root", operator="piop")
    optin_res = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(ssh_ok_root),
        "--harden-ssh",
        "--confirm-ssh-pubkey-verified",
        "--operator-user",
        "piop",
        "--lan-subnet",
        "198.51.100.0/24",
    )
    assert optin_res.returncode == 0, optin_res.stdout + optin_res.stderr
    sshd_dst = ssh_ok_root / "etc" / "ssh" / "sshd_config.d" / "00-secure-home-hardening.conf"
    assert sshd_dst.is_file()
    assert f"{sshd_dst.stat().st_mode & 0o7777:04o}" == "0644"
    optin_prov = json.loads(
        (ssh_ok_root / "opt" / "secure-home" / "provenance.json").read_text(encoding="utf-8")
    )
    assert optin_prov["enabled_features"] == ["ssh_hardening"]
    strict_drift = _run_bash(
        DEPLOY_PI / "check-drift.sh",
        "--root",
        str(ssh_ok_root),
        "--require-ssh-hardening",
        "--json",
    )
    assert strict_drift.returncode == 0, strict_drift.stdout + strict_drift.stderr

    # 11. Structural guard for rollback sequencing: systemd-run rollback timer armed
    #     WITHOUT `|| true` and strictly BEFORE installing managed files.
    prep_src = (DEPLOY_PI / "prepare-host.sh").read_text(encoding="utf-8")
    rollback_lines = [
        ln.strip()
        for ln in prep_src.splitlines()
        if "systemd-run --unit=secure-home-remote-rollback" in ln
    ]
    assert len(rollback_lines) == 1
    assert "|| true" not in rollback_lines[0]
    assert prep_src.index("systemd-run --unit=secure-home-remote-rollback") < prep_src.index(
        "# Phase 6: Apply directories, managed files"
    )
    assert 'if file_changed "docker-daemon"' in prep_src


def test_prepare_host_check_writes_nothing_and_apply_is_idempotent(tmp_path: Path) -> None:
    """Default apply leaves SSH deferred, writes zero files in --check, and is idempotent."""
    root = _seed_staging_root(tmp_path / "stage", operator="piop")
    # Seed autologin fixtures to verify opt-in --disable-autologin
    getty_dir = root / "etc" / "systemd" / "system" / "getty@tty1.service.d"
    getty_dir.mkdir(parents=True)
    (getty_dir / "autologin.conf").write_text("[Service]\nExecStart=\n", encoding="utf-8")
    (root / "etc" / "lightdm").mkdir(parents=True)
    (root / "etc" / "lightdm" / "lightdm.conf").write_text(
        "[Seat:*]\nautologin-user=piop\n", encoding="utf-8"
    )

    before_files = sorted(str(p.relative_to(root)) for p in root.rglob("*"))
    cmdline_before = (root / "boot" / "firmware" / "cmdline.txt").read_text(encoding="utf-8")

    # Dry-run (--check) must write ZERO files or directories.
    check_res = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--check",
        "--root",
        str(root),
        "--lan-subnet",
        "198.51.100.0/24",
        "--uid",
        "65532",
        "--gid",
        "65532",
        "--enable-memory-cgroup",
        "--disable-autologin",
    )
    assert check_res.returncode == 0, check_res.stdout + check_res.stderr
    after_check_files = sorted(str(p.relative_to(root)) for p in root.rglob("*"))
    assert after_check_files == before_files
    assert (root / "boot" / "firmware" / "cmdline.txt").read_text(encoding="utf-8") == (
        cmdline_before
    )

    # Apply run #1 (default: SSH hardening OFF!)
    apply_1 = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(root),
        "--lan-subnet",
        "198.51.100.0/24",
        "--uid",
        "65532",
        "--gid",
        "65532",
        "--enable-memory-cgroup",
        "--disable-autologin",
    )
    assert apply_1.returncode == 0, apply_1.stdout + apply_1.stderr

    # SSH hardening drop-in MUST NOT be created by default!
    sshd_dst = root / "etc" / "ssh" / "sshd_config.d" / "00-secure-home-hardening.conf"
    assert not sshd_dst.exists(), "SSH hardening must remain disabled/deferred by default"

    # Opt-in --disable-autologin worked cleanly
    assert not (getty_dir / "autologin.conf").exists()
    assert "# disabled-by-secure-home: autologin-user=piop" in (
        root / "etc" / "lightdm" / "lightdm.conf"
    ).read_text(encoding="utf-8")

    manifest = json.loads((DEPLOY_PI / "host-baseline.manifest.json").read_text(encoding="utf-8"))
    required_entries = [entry for entry in manifest["managed_files"] if not entry.get("optional")]
    required_targets = [entry["target_path"] for entry in required_entries]

    for entry in required_entries:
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
    assert prov["status"] == "COMPLETE"
    assert prov["staging_mode"] is True
    assert prov["enabled_features"] == []
    assert len(prov["files"]) == len(required_targets)

    snap_after_first = _snapshot_tree(
        root,
        [*required_targets, "/boot/firmware/cmdline.txt", "/opt/secure-home/provenance.json"],
    )

    # Apply run #2 — must be byte-for-byte idempotent (including provenance.json!)
    apply_2 = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(root),
        "--lan-subnet",
        "198.51.100.0/24",
        "--uid",
        "65532",
        "--gid",
        "65532",
        "--enable-memory-cgroup",
        "--disable-autologin",
    )
    assert apply_2.returncode == 0, apply_2.stdout + apply_2.stderr
    assert "[INSTALLED]" not in apply_2.stdout
    assert "[WRITTEN]" not in apply_2.stdout
    assert "[UNCHANGED] provenance /opt/secure-home/provenance.json" in apply_2.stdout

    snap_after_second = _snapshot_tree(
        root,
        [*required_targets, "/boot/firmware/cmdline.txt", "/opt/secure-home/provenance.json"],
    )
    assert snap_after_second == snap_after_first


def test_prepare_host_persistent_rollback_and_interruption_safety(tmp_path: Path) -> None:
    """Interrupted apply automatically restores prior persistent nftables & sshd configs."""
    # Case A: Prior custom /etc/nftables.conf AND prior custom sshd drop-in exist
    root_a = _seed_staging_root(tmp_path / "rollback-existing", operator="piop")
    (root_a / "etc" / "ssh" / "sshd_config.d").mkdir(parents=True)
    orig_nft = "# prior custom nftables\ntable inet prior_custom {}\n"
    orig_sshd = "# prior custom sshd drop-in\nMaxAuthTries 5\n"
    nft_path_a = root_a / "etc" / "nftables.conf"
    sshd_path_a = root_a / "etc" / "ssh" / "sshd_config.d" / "00-secure-home-hardening.conf"
    nft_path_a.write_text(orig_nft, encoding="utf-8")
    nft_path_a.chmod(0o600)
    sshd_path_a.write_text(orig_sshd, encoding="utf-8")
    sshd_path_a.chmod(0o640)

    aborted_a = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(root_a),
        "--harden-ssh",
        "--confirm-ssh-pubkey-verified",
        "--operator-user",
        "piop",
        "--lan-subnet",
        "198.51.100.0/24",
        env_extra={"SECURE_HOME_TEST_FAIL_AFTER_REMOTE": "1"},
    )
    assert aborted_a.returncode != 0
    # Exact prior persistent bytes AND modes must be restored!
    assert nft_path_a.read_text(encoding="utf-8") == orig_nft
    assert f"{nft_path_a.stat().st_mode & 0o7777:04o}" == "0600"
    assert sshd_path_a.read_text(encoding="utf-8") == orig_sshd
    assert f"{sshd_path_a.stat().st_mode & 0o7777:04o}" == "0640"

    latest_dir_a = Path(
        (root_a / "var" / "lib" / "secure-home" / "rollback" / "LATEST")
        .read_text(encoding="utf-8")
        .strip()
    )
    rb_status_a = json.loads((latest_dir_a / "rollback-status.json").read_text(encoding="utf-8"))
    assert rb_status_a["restored"] is True
    assert rb_status_a["nftables_action"] == "restored_original"
    assert rb_status_a["sshd_action"] == "restored_original"

    inc_a = json.loads(
        (root_a / "opt" / "secure-home" / "provenance.incomplete.json").read_text(encoding="utf-8")
    )
    assert inc_a["status"] == "FAILED_ROLLED_BACK"
    assert inc_a["rollback_exit_code"] == 0

    # check-drift.sh MUST fail closed on provenance.incomplete.json
    drift_inc = _run_bash(DEPLOY_PI / "check-drift.sh", "--root", str(root_a), "--json")
    assert drift_inc.returncode == 1
    assert any(
        item["path"] == "/opt/secure-home/provenance.incomplete.json"
        for item in json.loads(drift_inc.stdout)["items"]
    )

    # Case B: Neither /etc/nftables.conf nor sshd drop-in existed prior -> rollback removes both!
    root_b = _seed_staging_root(tmp_path / "rollback-absent", operator="piop")
    aborted_b = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(root_b),
        "--harden-ssh",
        "--confirm-ssh-pubkey-verified",
        "--operator-user",
        "piop",
        "--lan-subnet",
        "198.51.100.0/24",
        env_extra={"SECURE_HOME_TEST_FAIL_AFTER_REMOTE": "1"},
    )
    assert aborted_b.returncode != 0
    assert not (root_b / "etc" / "nftables.conf").exists()
    assert not (root_b / "etc" / "ssh" / "sshd_config.d" / "00-secure-home-hardening.conf").exists()
    latest_dir_b = Path(
        (root_b / "var" / "lib" / "secure-home" / "rollback" / "LATEST")
        .read_text(encoding="utf-8")
        .strip()
    )
    rb_status_b = json.loads((latest_dir_b / "rollback-status.json").read_text(encoding="utf-8"))
    assert rb_status_b["nftables_action"] == "removed_new"
    assert rb_status_b["sshd_action"] == "removed_new"

    # Case C (B1): Genuine SIGTERM after remote-access mutation MUST roll back,
    # write provenance.incomplete.json, and exit 143 (NEVER exit 0!).
    root_c = _seed_staging_root(tmp_path / "rollback-sigterm", operator="piop")
    (root_c / "etc" / "ssh" / "sshd_config.d").mkdir(parents=True)
    nft_path_c = root_c / "etc" / "nftables.conf"
    sshd_path_c = root_c / "etc" / "ssh" / "sshd_config.d" / "00-secure-home-hardening.conf"
    nft_path_c.write_text(orig_nft, encoding="utf-8")
    nft_path_c.chmod(0o600)
    sshd_path_c.write_text(orig_sshd, encoding="utf-8")
    sshd_path_c.chmod(0o640)

    sigterm_res = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(root_c),
        "--harden-ssh",
        "--confirm-ssh-pubkey-verified",
        "--operator-user",
        "piop",
        "--lan-subnet",
        "198.51.100.0/24",
        env_extra={"SECURE_HOME_TEST_SIGNAL_AFTER_REMOTE": "TERM"},
    )
    assert sigterm_res.returncode == 143, (
        f"expected exit 143 on SIGTERM, got {sigterm_res.returncode}: "
        f"{sigterm_res.stdout}{sigterm_res.stderr}"
    )
    assert nft_path_c.read_text(encoding="utf-8") == orig_nft
    assert sshd_path_c.read_text(encoding="utf-8") == orig_sshd
    inc_c = json.loads(
        (root_c / "opt" / "secure-home" / "provenance.incomplete.json").read_text(encoding="utf-8")
    )
    assert inc_c["status"] == "FAILED_ROLLED_BACK"
    assert inc_c["reason"] == "apply_aborted_sigterm_rc_143"

    # Case D (B3): Previously-inactive nftables.service rollback MUST NOT run `nft -f`
    # (which would flush live Docker chains if Debian default /etc/nftables.conf has
    # `flush ruleset`); previously-active nftables.service DOES reload `nft -f`.
    for prior_active, expect_nft_f, expect_live_action in (
        (False, False, "deleted_secure_home_table_only"),
        (True, True, "reloaded_prior_active_ruleset"),
    ):
        tag = "active" if prior_active else "inactive"
        rb_root = tmp_path / f"nft-state-{tag}"
        (rb_root / "etc").mkdir(parents=True)
        orig_flush = "#!/usr/sbin/nft -f\nflush ruleset\ntable inet filter {}\n"
        (rb_root / "etc" / "nftables.conf").write_text(orig_flush, encoding="utf-8")

        stub_dir = tmp_path / f"nft-stubs-{tag}"
        stub_dir.mkdir()
        nft_log = stub_dir / "nft.log"
        sc_log = stub_dir / "systemctl.log"
        stub_nft = stub_dir / "nft"
        stub_nft.write_text(
            f'#!/usr/bin/env bash\necho "$*" >> "{nft_log}"\nexit 0\n', encoding="utf-8"
        )
        stub_nft.chmod(0o755)
        stub_sc = stub_dir / "systemctl"
        active_rc = "0" if prior_active else "3"
        stub_sc.write_text(
            f'#!/usr/bin/env bash\necho "$*" >> "{sc_log}"\n'
            'case "$1" in\n'
            f"  is-active|is-enabled) exit {active_rc} ;;\n"
            "  *) exit 0 ;;\n"
            "esac\n",
            encoding="utf-8",
        )
        stub_sc.chmod(0o755)

        snap_cmd = (
            f'source "{DEPLOY_PI / "prepare-host.sh"}" && '
            f'create_remote_access_rollback_snapshot "{rb_root}" 1 0'
        )
        snap_res = subprocess.run(
            ["bash", "-c", snap_cmd],
            env={
                **os.environ,
                "SECURE_HOME_TEST_SNAPSHOT_NFT_STATE": "1",
                "SYSTEMCTL_BIN": str(stub_sc),
                "NFT_BIN": str(stub_nft),
            },
            capture_output=True,
            text=True,
            check=False,
        )
        assert snap_res.returncode == 0, snap_res.stderr
        rb_dir = Path(snap_res.stdout.strip())
        # Overwrite /etc/nftables.conf to simulate apply mutation, then run restore script
        (rb_root / "etc" / "nftables.conf").write_text("# mutated\n", encoding="utf-8")
        nft_log.write_text("", encoding="utf-8")
        sc_log.write_text("", encoding="utf-8")

        run_rb = subprocess.run(
            ["bash", str(rb_dir / "restore-remote-access.sh")],
            env={
                **os.environ,
                "SECURE_HOME_TEST_RUN_LIVE_NFT_RESTORE": "1",
                "SYSTEMCTL_BIN": str(stub_sc),
                "NFT_BIN": str(stub_nft),
            },
            capture_output=True,
            text=True,
            check=False,
        )
        assert run_rb.returncode == 0, run_rb.stderr
        assert (rb_root / "etc" / "nftables.conf").read_text(encoding="utf-8") == orig_flush
        nft_calls = nft_log.read_text(encoding="utf-8")
        assert "delete table inet secure_home_host" in nft_calls
        assert ("-f " in nft_calls) is expect_nft_f
        status_obj = json.loads((rb_dir / "rollback-status.json").read_text(encoding="utf-8"))
        assert status_obj["nftables_live_action"] == expect_live_action
        if not prior_active:
            sc_calls = sc_log.read_text(encoding="utf-8")
            assert "stop nftables.service" in sc_calls
            assert "disable nftables.service" in sc_calls

    # Case E (NB6 & NB7): Symlink refusal on rollback dir/marker + FAILED_INCOMPLETE label
    sym_rb_root = tmp_path / "sym-rb-root"
    (sym_rb_root / "var" / "lib" / "secure-home").mkdir(parents=True)
    outside_dir = tmp_path / "outside-rb"
    outside_dir.mkdir()
    (sym_rb_root / "var" / "lib" / "secure-home" / "rollback").symlink_to(outside_dir)
    sym_rb_res = subprocess.run(
        [
            "bash",
            "-c",
            f'source "{DEPLOY_PI / "prepare-host.sh"}" && '
            f'create_remote_access_rollback_snapshot "{sym_rb_root}" 1 0',
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert sym_rb_res.returncode == 1
    assert "symlink" in sym_rb_res.stderr

    inc_root = tmp_path / "inc-label-root"
    inc_root.mkdir()
    inc_res = subprocess.run(
        [
            "bash",
            "-c",
            f'source "{DEPLOY_PI / "prepare-host.sh"}" && '
            f'write_incomplete_provenance_marker "{inc_root}" 1 "service_failed" "none" "0"',
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert inc_res.returncode == 0, inc_res.stderr
    inc_payload = json.loads(
        (inc_root / "opt" / "secure-home" / "provenance.incomplete.json").read_text(
            encoding="utf-8"
        )
    )
    assert inc_payload["status"] == "FAILED_INCOMPLETE"


def test_prepare_host_disable_and_verify_unit_post_check(tmp_path: Path) -> None:
    """disable_and_verify_unit enforces mask exit, inactive, masked state, & port 111 closed."""

    def _make_stubs(
        sub: str,
        *,
        is_active: str,
        is_enabled: str,
        port_111_open: bool,
        mask_rc: int = 0,
    ) -> tuple[Path, Path]:
        d = tmp_path / sub
        d.mkdir(parents=True)
        sc = d / "systemctl"
        sc.write_text(
            "#!/usr/bin/env bash\n"
            'case "$1" in\n'
            '  list-unit-files) echo "rpcbind.service enabled" ;;\n'
            "  disable) exit 0 ;;\n"
            f"  mask) exit {mask_rc} ;;\n"
            f'  is-active) echo "{is_active}"; '
            f'[ "{is_active}" = "active" ] && exit 0 || exit 3 ;;\n'
            f'  is-enabled) echo "{is_enabled}"; exit 0 ;;\n'
            "esac\n",
            encoding="utf-8",
        )
        sc.chmod(0o755)

        ss = d / "ss"
        ss_out = "tcp LISTEN 0 128 0.0.0.0:111 0.0.0.0:*" if port_111_open else ""
        ss.write_text(f'#!/usr/bin/env bash\necho "{ss_out}"\n', encoding="utf-8")
        ss.chmod(0o755)
        return sc, ss

    def _invoke_unit(
        sc: Path, ss: Path, unit: str = "rpcbind.service"
    ) -> subprocess.CompletedProcess[str]:
        # Run inside `if !` to mirror live main() call context (catches B2 `set -e` pitfall!).
        cmd = (
            f'source "{DEPLOY_PI / "prepare-host.sh"}" && '
            f'if ! disable_and_verify_unit "{unit}"; then exit 1; fi'
        )
        return subprocess.run(
            ["bash", "-c", cmd],
            env={**os.environ, "SYSTEMCTL_BIN": str(sc), "SS_BIN": str(ss)},
            capture_output=True,
            text=True,
            check=False,
        )

    def _invoke_port_111(ss: Path) -> subprocess.CompletedProcess[str]:
        cmd = (
            f'source "{DEPLOY_PI / "prepare-host.sh"}" && '
            "if ! verify_port_111_closed; then exit 1; fi"
        )
        return subprocess.run(
            ["bash", "-c", cmd],
            env={**os.environ, "SS_BIN": str(ss)},
            capture_output=True,
            text=True,
            check=False,
        )

    # 1. Compliant: inactive + masked + port 111 closed -> PASS (exit 0)
    sc_ok, ss_ok = _make_stubs("ok", is_active="inactive", is_enabled="masked", port_111_open=False)
    res_ok = _invoke_unit(sc_ok, ss_ok)
    assert res_ok.returncode == 0, res_ok.stdout + res_ok.stderr
    assert "verified inactive" in res_ok.stdout
    assert _invoke_port_111(ss_ok).returncode == 0

    # 2. B2: Failed `systemctl mask` inside `if !` MUST FAIL CLOSED (exit 1)
    sc_mf, ss_mf = _make_stubs(
        "maskfail", is_active="inactive", is_enabled="masked", port_111_open=False, mask_rc=1
    )
    assert _invoke_unit(sc_mf, ss_mf).returncode == 1

    # 3. B2: Unmasked `disabled` state after mask on a present unit MUST FAIL CLOSED (exit 1)
    sc_dis, ss_dis = _make_stubs(
        "unmasked-dis", is_active="inactive", is_enabled="disabled", port_111_open=False
    )
    res_dis = _invoke_unit(sc_dis, ss_dis)
    assert res_dis.returncode == 1
    assert "expected masked" in res_dis.stderr

    # 4. Still active after disable/mask -> FAIL CLOSED (exit 1)
    sc_act, ss_act = _make_stubs(
        "act", is_active="active", is_enabled="masked", port_111_open=False
    )
    res_act = _invoke_unit(sc_act, ss_act)
    assert res_act.returncode == 1
    assert "still 'active'" in res_act.stderr

    # 5. Still enabled -> FAIL CLOSED (exit 1)
    sc_en, ss_en = _make_stubs(
        "en", is_active="inactive", is_enabled="enabled", port_111_open=False
    )
    res_en = _invoke_unit(sc_en, ss_en)
    assert res_en.returncode == 1
    assert "enabled state is 'enabled'" in res_en.stderr

    # 6. NB5: Port 111 still listening after masking both rpcbind units -> FAIL CLOSED (exit 1)
    _, ss_p = _make_stubs("p111", is_active="inactive", is_enabled="masked", port_111_open=True)
    res_p = _invoke_port_111(ss_p)
    assert res_p.returncode == 1
    assert "port 111 (rpcbind) is still listening" in res_p.stderr


# ---------------------------------------------------------------------------
# 3. check-drift.sh deterministic drift detection
# ---------------------------------------------------------------------------


def test_check_drift_compliant_and_detects_mutations_and_deletions(tmp_path: Path) -> None:
    """Drift detector treats deferred SSH as SKIPPED_OPTIONAL and fails on real drift/unreadable."""
    root = _seed_staging_root(tmp_path / "drift-root", operator="piop")
    apply_res = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(root),
        "--lan-subnet",
        "198.51.100.0/24",
        "--uid",
        "65532",
        "--gid",
        "65532",
    )
    assert apply_res.returncode == 0, apply_res.stdout + apply_res.stderr

    # Baseline compliant with SSH hardening deferred (SKIPPED_OPTIONAL)
    clean = _run_bash(DEPLOY_PI / "check-drift.sh", "--root", str(root), "--json")
    assert clean.returncode == 0, clean.stdout + clean.stderr
    report = json.loads(clean.stdout)
    assert report["overall"] == "COMPLIANT"
    assert report["counts"]["skipped_optional"] == 1
    assert report["counts"]["drifted"] == 0
    assert report["counts"]["missing"] == 0
    assert report["counts"]["unreadable"] == 0

    # Opt-in --require-ssh-hardening detects missing deferred sshd drop-in
    req_ssh = _run_bash(
        DEPLOY_PI / "check-drift.sh", "--root", str(root), "--require-ssh-hardening", "--json"
    )
    assert req_ssh.returncode == 1
    assert any(
        item["path"] == "/etc/ssh/sshd_config.d/00-secure-home-hardening.conf"
        and item["status"] == "MISSING"
        for item in json.loads(req_ssh.stdout)["items"]
    )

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
    j99 = root / "etc" / "systemd" / "journald.conf.d" / "99-secure-home.conf"
    j99.chmod(0o666)
    d3 = _run_bash(DEPLOY_PI / "check-drift.sh", "--root", str(root), "--json")
    assert d3.returncode == 1
    r3 = json.loads(d3.stdout)
    assert any(
        item["path"] == "/etc/systemd/journald.conf.d/99-secure-home.conf"
        and item["status"] == "DRIFTED"
        and "mode expected=0644" in item["detail"]
        for item in r3["items"]
    )
    j99.chmod(0o644)

    # Drift 4 (NB9): unreadable managed file emits valid JSON with UNREADABLE (no traceback)
    if os.geteuid() != 0:
        nft_conf.chmod(0o000)
        try:
            unreadable = _run_bash(DEPLOY_PI / "check-drift.sh", "--root", str(root), "--json")
            assert unreadable.returncode == 1
            ru = json.loads(unreadable.stdout)
            assert ru["counts"]["unreadable"] == 1
            assert any(
                item["path"] == "/etc/nftables.conf" and item["status"] == "UNREADABLE"
                for item in ru["items"]
            )
        finally:
            nft_conf.chmod(0o640)

    # Drift 5: missing managed file
    apt_20 = root / "etc" / "apt" / "apt.conf.d" / "20auto-upgrades"
    apt_20.unlink()
    d4 = _run_bash(DEPLOY_PI / "check-drift.sh", "--root", str(root), "--json")
    assert d4.returncode == 1
    r4 = json.loads(d4.stdout)
    assert any(
        item["path"] == "/etc/apt/apt.conf.d/20auto-upgrades" and item["status"] == "MISSING"
        for item in r4["items"]
    )

    # Drift 6 (NB9): corrupt manifest JSON exits 2 cleanly without Python traceback
    bad_manifest = tmp_path / "corrupt-manifest.json"
    bad_manifest.write_text("{not-valid-json\n", encoding="utf-8")
    corrupt_res = _run_bash(
        DEPLOY_PI / "check-drift.sh",
        "--root",
        str(root),
        "--manifest",
        str(bad_manifest),
        "--json",
    )
    assert corrupt_res.returncode == 2
    assert "Traceback" not in corrupt_res.stderr
    assert json.loads(corrupt_res.stdout)["overall"] == "ERROR"


# ---------------------------------------------------------------------------
# 4. verify-host-readiness.sh empirical Pi OS & deferred-SSH checks
# ---------------------------------------------------------------------------


def test_verify_host_readiness_offline_fixtures_cover_empirical_gaps(tmp_path: Path) -> None:
    """Readiness verifier enforces memory cgroup, journald, tiered services, and deferred SSH."""
    root, fixture_env = _build_compliant_readiness_fixture(tmp_path)

    # 1. Default readiness PASSES even with SSH hardening deferred (PasswordAuthentication yes)
    #    and owner-gated services (bluetooth, avahi, lightdm, cups) active!
    ok = _run_bash(
        DEPLOY_PI / "verify-host-readiness.sh",
        "--root",
        str(root),
        "--fixture-env",
        str(fixture_env),
    )
    assert ok.returncode == 0, ok.stdout + ok.stderr
    assert "OFFLINE FIXTURE MODE" in ok.stdout
    assert "SSH hardening is optional/deferred by default" in ok.stdout
    assert "HOST BASELINE READY" in ok.stdout

    # 1b. Regression (Finding 2): stripping #clear directives from 51secure-home-unattended FAILS
    apt51 = root / "etc" / "apt" / "apt.conf.d" / "51secure-home-unattended"
    apt51_orig = apt51.read_bytes()
    apt51.write_text(
        "Unattended-Upgrade::Origins-Pattern {\n"
        '  "origin=Debian,codename=${distro_codename}-security,label=Debian-Security";\n'
        "};\n"
        'Unattended-Upgrade::Automatic-Reboot "false";\n',
        encoding="utf-8",
    )
    no_clear = _run_bash(
        DEPLOY_PI / "verify-host-readiness.sh",
        "--root",
        str(root),
        "--fixture-env",
        str(fixture_env),
    )
    assert no_clear.returncode == 1
    assert "51secure-home-unattended" in no_clear.stdout
    apt51.write_bytes(apt51_orig)

    # 2. Opt-in --require-ssh-hardening FAILS when PasswordAuthentication is yes
    req_ssh_fail = _run_bash(
        DEPLOY_PI / "verify-host-readiness.sh",
        "--root",
        str(root),
        "--fixture-env",
        str(fixture_env),
        "--require-ssh-hardening",
    )
    assert req_ssh_fail.returncode == 1
    assert "PasswordAuthentication is yes" in req_ssh_fail.stdout

    # 3. NB10: Fixed-string matching (rpcbindXservice must NOT falsely match rpcbind.service)
    dot_env = tmp_path / "fixture-dot.env"
    dot_env.write_text(
        fixture_env.read_text(encoding="utf-8").replace(
            "ACTIVE_UNITS=",
            "ACTIVE_UNITS=rpcbindXservice,",
        ),
        encoding="utf-8",
    )
    dot_res = _run_bash(
        DEPLOY_PI / "verify-host-readiness.sh",
        "--root",
        str(root),
        "--fixture-env",
        str(dot_env),
    )
    assert dot_res.returncode == 0, dot_res.stdout + dot_res.stderr

    # 4. Regression (Track 5 finding #1): missing kernel memory cgroup controller MUST FAIL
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

    # 5. Regression (Track 5 finding #2): 40-rpi-volatile-storage.conf without 99-secure-home.conf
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

    # 6. Regression (Track 5 finding #3a): active rpcbind MUST FAIL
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

    # 7. Regression (Track 5 finding #3b): active ModemManager emits WARN (advisory, not hard fail)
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

    # 8. Ambient OP_SERVICE_ACCOUNT_TOKEN MUST FAIL readiness
    op_res = _run_bash(
        DEPLOY_PI / "verify-host-readiness.sh",
        "--root",
        str(root),
        "--fixture-env",
        str(fixture_env),
        env_extra={"OP_SERVICE_ACCOUNT_TOKEN": secrets.token_hex(8)},
    )
    assert op_res.returncode == 1
    assert "OP_SERVICE_ACCOUNT_TOKEN" in op_res.stdout


# ---------------------------------------------------------------------------
# 5. backup-verify.sh offline disposable-fixture round-trip & hostile checks
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("cipher", ["gpg", "openssl"])
def test_backup_verify_offline_disposable_fixture_round_trip_and_tamper_refusal(
    tmp_path: Path,
    cipher: str,
) -> None:
    """Offline disposable-fixture verification of encrypted SQLite WAL backup & staging restore.

    NOTE: Exercises disposable synthetic fixtures strictly inside ``tmp_path``;
    this is NOT a live hardware recovery test.
    """
    src_root = tmp_path / f"src-{cipher}"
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
    passphrase_file = tmp_path / f"fixture-{cipher}.passphrase"
    passphrase_file.write_text(secrets.token_hex(24) + "\n", encoding="utf-8")
    passphrase_file.chmod(0o600)

    out_dir = tmp_path / f"backups-{cipher}"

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

    # 2. Encrypted backup creation (verifies 0600 mode on encrypted archive)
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
        cipher,
        "--name",
        f"fixture-pi-{cipher}",
    )
    assert created.returncode == 0, created.stdout + created.stderr

    enc_archive = out_dir / f"fixture-pi-{cipher}.tar.gz.enc"
    sha_file = out_dir / f"fixture-pi-{cipher}.tar.gz.enc.sha256"
    manifest_file = out_dir / f"fixture-pi-{cipher}.manifest.json"
    assert enc_archive.is_file()
    assert f"{enc_archive.stat().st_mode & 0o7777:04o}" == "0600"
    assert sha_file.is_file()
    assert manifest_file.is_file()

    manifest = json.loads(manifest_file.read_text(encoding="utf-8"))
    assert manifest["secrets_excluded"] is True
    member_paths = [m["path"] for m in manifest["members"]]
    assert "opt/secure-home/config/topology-sample.json" in member_paths
    assert "var/lib/secure-home/openfga/openfga.db" in member_paths
    assert not any("secrets" in p for p in member_paths)

    # 3. Verified decrypt + exact manifest parity + staging restore + SQLite integrity_check
    restore_dir = tmp_path / f"restore-{cipher}"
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
        cipher,
    )
    assert verified.returncode == 0, verified.stdout + verified.stderr

    restored_cfg = restore_dir / "opt" / "secure-home" / "config" / "topology-sample.json"
    assert restored_cfg.read_bytes() == sample_cfg.read_bytes()
    assert not (restore_dir / "run" / "secure-home" / "secrets").exists()

    restored_db = restore_dir / "var" / "lib" / "secure-home" / "openfga" / "openfga.db"
    rconn = sqlite3.connect(f"{restored_db.resolve().as_uri()}?mode=ro", uri=True)
    try:
        assert rconn.execute("PRAGMA integrity_check;").fetchall() == [("ok",)]
        rows = rconn.execute("SELECT subject, rel FROM fixture_tuples ORDER BY id;").fetchall()
        assert rows == [
            ("user:fixture-owner", "owner"),
            ("agent:fixture-reader", "viewer"),
        ]
    finally:
        rconn.close()

    # 4. Ciphertext tamper refusal (flip one byte in encrypted archive)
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
        str(tmp_path / f"restore-tampered-{cipher}"),
        "--cipher",
        cipher,
    )
    assert tampered.returncode != 0
    assert "SHA-256 verification FAILED" in tampered.stderr


def test_backup_verify_rejects_path_traversal_unlisted_members_and_unsafe_restore_dirs(
    tmp_path: Path,
) -> None:
    """Hostile regression tests for B1 (--name), B2 (--restore-dir), B3 (tar/manifest), B4 (gpg)."""
    src_root = tmp_path / "src"
    cfg_dir = src_root / "opt" / "secure-home" / "config"
    cfg_dir.mkdir(parents=True)
    cfg_bytes = b'{"ok":true}\n'
    (cfg_dir / "cfg.json").write_text('{"ok":true}\n', encoding="utf-8")

    passphrase_file = tmp_path / "hostile.passphrase"
    passphrase_file.write_text(secrets.token_hex(24) + "\n", encoding="utf-8")
    passphrase_file.chmod(0o600)

    out_dir = tmp_path / "out"

    # B1 & NB8: Reject malicious --name values (traversal, slash, leading dot/dash, .., newline)
    for bad_name in ("../escape", "sub/dir", ".hidden", "-flag", "bad..name", "good\n../evil"):
        bad_res = _run_bash(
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
            "openssl",
            "--name",
            bad_name,
        )
        assert bad_res.returncode == 2, f"expected exit 2 for --name={bad_name}"
        assert not out_dir.exists()

    # Build one valid archive to test B2 restore-dir canonicalization guards
    valid_create = _run_bash(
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
        "openssl",
        "--name",
        "valid-b2",
    )
    assert valid_create.returncode == 0, valid_create.stdout + valid_create.stderr
    valid_enc = out_dir / "valid-b2.tar.gz.enc"

    # B2: Reject /, ///, /., /tmp/.., system roots, live secure-home paths,
    #     and symlinks resolving to / or /etc.
    symlink_root = tmp_path / "link-to-root"
    symlink_root.symlink_to("/")
    symlink_etc = tmp_path / "link-to-etc"
    symlink_etc.symlink_to("/etc")

    parent_escape_to_root = f"{tmp_path.anchor}{'tmp'}/.."
    for bad_restore in (
        "/",
        "///",
        "/.",
        parent_escape_to_root,
        "/etc",
        "/var/lib/secure-home",
        str(symlink_root),
        str(symlink_etc),
    ):
        refuse = _run_bash(
            DEPLOY_PI / "backup-verify.sh",
            "--mode",
            "verify",
            "--archive",
            str(valid_enc),
            "--key-file",
            str(passphrase_file),
            "--restore-dir",
            bad_restore,
            "--cipher",
            "openssl",
        )
        assert refuse.returncode == 2, f"expected exit 2 for --restore-dir={bad_restore}"
        assert "Refusing unsafe --restore-dir" in refuse.stderr

    # B3a: Unlisted extra tar member not declared in backup-manifest.json MUST FAIL CLOSED
    cfg_sha = hashlib.sha256(cfg_bytes).hexdigest()
    good_manifest = json.dumps(
        {
            "schema_version": "1.0.0",
            "members": [
                {
                    "path": "opt/secure-home/config/cfg.json",
                    "kind": "config",
                    "size_bytes": len(cfg_bytes),
                    "sha256": cfg_sha,
                }
            ],
        }
    ).encode("utf-8")

    unlisted_enc = _craft_encrypted_tar(
        tmp_path,
        "unlisted-member",
        passphrase_file,
        {
            "backup-manifest.json": good_manifest,
            "opt/secure-home/config/cfg.json": cfg_bytes,
            "opt/secure-home/config/sneaky-extra.txt": b"unlisted payload\n",
        },
    )
    res_unlisted = _run_bash(
        DEPLOY_PI / "backup-verify.sh",
        "--mode",
        "verify",
        "--archive",
        str(unlisted_enc),
        "--key-file",
        str(passphrase_file),
        "--restore-dir",
        str(tmp_path / "restore-unlisted"),
        "--cipher",
        "openssl",
    )
    assert res_unlisted.returncode == 1
    assert "Unlisted tar member(s)" in res_unlisted.stderr

    # B3b: Unlisted secret tar member MUST FAIL CLOSED before extraction
    unlisted_secret_enc = _craft_encrypted_tar(
        tmp_path,
        "unlisted-secret",
        passphrase_file,
        {
            "backup-manifest.json": good_manifest,
            "opt/secure-home/config/cfg.json": cfg_bytes,
            "run/secure-home/secrets/ha_read_token": b"synthetic-marker\n",
        },
    )
    res_secret = _run_bash(
        DEPLOY_PI / "backup-verify.sh",
        "--mode",
        "verify",
        "--archive",
        str(unlisted_secret_enc),
        "--key-file",
        str(passphrase_file),
        "--restore-dir",
        str(tmp_path / "restore-secret"),
        "--cipher",
        "openssl",
    )
    assert res_secret.returncode == 1
    assert "forbidden secret-shaped tar member" in res_secret.stderr

    # B3c: Manifest entry["path"] traversal (../outside) MUST FAIL CLOSED
    traversal_manifest = json.dumps(
        {
            "schema_version": "1.0.0",
            "members": [
                {
                    "path": "../outside.txt",
                    "kind": "config",
                    "size_bytes": len(cfg_bytes),
                    "sha256": cfg_sha,
                }
            ],
        }
    ).encode("utf-8")
    traversal_enc = _craft_encrypted_tar(
        tmp_path,
        "manifest-traversal",
        passphrase_file,
        {
            "backup-manifest.json": traversal_manifest,
            "opt/secure-home/config/cfg.json": cfg_bytes,
        },
    )
    res_trav = _run_bash(
        DEPLOY_PI / "backup-verify.sh",
        "--mode",
        "verify",
        "--archive",
        str(traversal_enc),
        "--key-file",
        str(passphrase_file),
        "--restore-dir",
        str(tmp_path / "restore-trav"),
        "--cipher",
        "openssl",
    )
    assert res_trav.returncode == 1
    assert "path traversal rejected" in res_trav.stderr

    # B3d: Symlink tar member MUST FAIL CLOSED
    symlink_enc = _craft_encrypted_tar(
        tmp_path,
        "symlink-member",
        passphrase_file,
        {
            "backup-manifest.json": good_manifest,
            "opt/secure-home/config/cfg.json": cfg_bytes,
        },
        symlinks={"opt/secure-home/config/link": "/etc/passwd"},
    )
    res_sym = _run_bash(
        DEPLOY_PI / "backup-verify.sh",
        "--mode",
        "verify",
        "--archive",
        str(symlink_enc),
        "--key-file",
        str(passphrase_file),
        "--restore-dir",
        str(tmp_path / "restore-sym"),
        "--cipher",
        "openssl",
    )
    assert res_sym.returncode == 1
    assert "non-regular/non-directory tar member" in res_sym.stderr

    # B4: Verify gpg creates GNUPGHOME strictly inside WORK_DIR and openssl uses -iter 100000
    bv_src = (DEPLOY_PI / "backup-verify.sh").read_text(encoding="utf-8")
    assert 'mktemp -d "${WORK_DIR}/gnupg.XXXXXX"' in bv_src
    assert "-pbkdf2 -iter 100000" in bv_src


def test_backup_verify_age_public_key_only_contract(tmp_path: Path) -> None:
    """Public-key-only age contract: create refuses private keys and uses `age -e -R`."""
    src_root = tmp_path / "age-src"
    cfg_dir = src_root / "opt" / "secure-home" / "config"
    cfg_dir.mkdir(parents=True)
    (cfg_dir / "sample.json").write_text('{"age":"public-key-only"}\n', encoding="utf-8")

    priv_file = tmp_path / "private-identity.txt"
    priv_file.write_text(
        f"# public key: {SYNTHETIC_AGE_PUBLIC_RECIPIENT}\n{SYNTHETIC_AGE_PRIV_MARKER}\n",
        encoding="utf-8",
    )
    pub_file = tmp_path / "public-recipients.txt"
    pub_file.write_text(f"{SYNTHETIC_AGE_PUBLIC_RECIPIENT}\n", encoding="utf-8")
    bad_pub_file = tmp_path / "bad-recipients.txt"
    bad_pub_file.write_text("not-an-age-public-key\n", encoding="utf-8")

    out_dir = tmp_path / "age-out"

    # 1. Passing --key-file to `create --cipher age` MUST FAIL CLOSED (exit 2)
    res_keyfile = _run_bash(
        DEPLOY_PI / "backup-verify.sh",
        "--mode",
        "create",
        "--root",
        str(src_root),
        "--out-dir",
        str(out_dir),
        "--cipher",
        "age",
        "--key-file",
        str(priv_file),
    )
    assert res_keyfile.returncode == 2
    assert "NEVER hold the private age recovery key" in res_keyfile.stderr

    # 2. Passing a private AGE-SECRET-KEY- file to `--recipient-file` MUST FAIL CLOSED (exit 2)
    res_priv_recip = _run_bash(
        DEPLOY_PI / "backup-verify.sh",
        "--mode",
        "create",
        "--root",
        str(src_root),
        "--out-dir",
        str(out_dir),
        "--cipher",
        "age",
        "--recipient-file",
        str(priv_file),
    )
    assert res_priv_recip.returncode == 2
    assert "private age recovery key" in res_priv_recip.stderr

    # 3. Passing malformed recipient file without age1... MUST FAIL CLOSED (exit 2)
    res_bad_recip = _run_bash(
        DEPLOY_PI / "backup-verify.sh",
        "--mode",
        "create",
        "--root",
        str(src_root),
        "--out-dir",
        str(out_dir),
        "--cipher",
        "age",
        "--recipient-file",
        str(bad_pub_file),
    )
    assert res_bad_recip.returncode == 2
    assert "expected at least one public age1..." in res_bad_recip.stderr

    # 4. Static guard: age create uses `-e -R "$material_file"`, never `-e -i` or `$(head`
    bv_src = (DEPLOY_PI / "backup-verify.sh").read_text(encoding="utf-8")
    assert 'age -e -R "$material_file" -o "$dst" "$src"' in bv_src
    assert 'age -d -i "$keyfile" -o "$dst" "$src"' in bv_src
    assert "age -e -i" not in bv_src
    assert "$(head" not in bv_src

    # 5. Full round-trip using real `age` if present, or a strict CLI-asserting `age` stub!
    if shutil.which("age") and shutil.which("age-keygen"):
        real_id = tmp_path / "real.identity"
        gen = subprocess.run(
            ["age-keygen", "-o", str(real_id)], capture_output=True, text=True, check=False
        )
        assert gen.returncode == 0, gen.stderr
        pub_line = next(
            ln.split(": ", 1)[1].strip()
            for ln in real_id.read_text(encoding="utf-8").splitlines()
            if ln.startswith("# public key: ")
        )
        real_pub = tmp_path / "real.recipients"
        real_pub.write_text(pub_line + "\n", encoding="utf-8")
        age_env: dict[str, str] | None = None
        use_pub, use_priv = real_pub, real_id
    else:
        stub_bin = tmp_path / "stub-bin"
        stub_bin.mkdir()
        stub_age = stub_bin / "age"
        stub_age.write_text(
            "#!/usr/bin/env bash\n"
            "set -euo pipefail\n"
            'if [ "$1" = "-e" ] && [ "$2" = "-R" ] && [ "$4" = "-o" ]; then\n'
            '  grep -qE "^age1[0-9a-z]{20,}$" "$3"\n'
            '  cp "$6" "$5"\n'
            'elif [ "$1" = "-d" ] && [ "$2" = "-i" ] && [ "$4" = "-o" ]; then\n'
            '  cp "$6" "$5"\n'
            "else\n"
            '  echo "Unexpected age invocation: $*" >&2; exit 9\n'
            "fi\n",
            encoding="utf-8",
        )
        stub_age.chmod(0o755)
        age_env = {"PATH": f"{stub_bin}:{os.environ['PATH']}"}
        use_pub, use_priv = pub_file, priv_file

    age_create = _run_bash(
        DEPLOY_PI / "backup-verify.sh",
        "--mode",
        "create",
        "--root",
        str(src_root),
        "--out-dir",
        str(out_dir),
        "--cipher",
        "age",
        "--recipient-file",
        str(use_pub),
        "--name",
        "fixture-age-pub",
        env_extra=age_env,
    )
    assert age_create.returncode == 0, age_create.stdout + age_create.stderr
    meta = json.loads((out_dir / "fixture-age-pub.manifest.json").read_text(encoding="utf-8"))
    assert meta["public_key_only"] is True

    # verify with --recipient-file MUST fail closed (public key cannot decrypt)
    bad_verify = _run_bash(
        DEPLOY_PI / "backup-verify.sh",
        "--mode",
        "verify",
        "--archive",
        str(out_dir / "fixture-age-pub.tar.gz.enc"),
        "--recipient-file",
        str(use_pub),
        "--restore-dir",
        str(tmp_path / "age-bad-restore"),
        "--cipher",
        "age",
        env_extra=age_env,
    )
    assert bad_verify.returncode == 2

    # Off-host verify with private --key-file succeeds
    age_verify = _run_bash(
        DEPLOY_PI / "backup-verify.sh",
        "--mode",
        "verify",
        "--archive",
        str(out_dir / "fixture-age-pub.tar.gz.enc"),
        "--key-file",
        str(use_priv),
        "--restore-dir",
        str(tmp_path / "age-restore"),
        "--cipher",
        "age",
        env_extra=age_env,
    )
    assert age_verify.returncode == 0, age_verify.stdout + age_verify.stderr
    assert (tmp_path / "age-restore" / "opt" / "secure-home" / "config" / "sample.json").is_file()


# ---------------------------------------------------------------------------
# 6. Documentation & canonical root integrity
# ---------------------------------------------------------------------------


def test_pi_infrastructure_documentation_links_and_canonical_root() -> None:
    """Canonical deploy/pi/ root has no competing infra/ dir and all doc/OpenSpec links resolve."""
    assert not (REPO_ROOT / "infra").exists(), "competing top-level infra/ directory is forbidden"

    openspec_dir = REPO_ROOT / "openspec" / "changes" / "pi-reproducible-infrastructure"
    docs = (
        REPO_ROOT / "deploy" / "pi" / "README.md",
        REPO_ROOT / "deploy" / "README.md",
        REPO_ROOT / "docs" / "operations" / "INDEX.md",
        REPO_ROOT / "docs" / "operations" / "pi-deployment-baseline.md",
        REPO_ROOT / "docs" / "operations" / "pi-recovery-and-reproducibility.md",
        openspec_dir / "proposal.md",
        openspec_dir / "design.md",
        openspec_dir / "assurance.md",
        openspec_dir / "tasks.md",
        openspec_dir / "specs" / "pi-reproducible-infrastructure" / "spec.md",
    )
    link_re = re.compile(r"\]\(([^)#]+)(?:#([^)]*))?\)")

    def _heading_slugs(md_path: Path) -> set[str]:
        slugs: set[str] = set()
        for line in md_path.read_text(encoding="utf-8").splitlines():
            m = re.match(r"^#{1,6}\s+(.+?)\s*$", line)
            if not m:
                continue
            raw_h = m.group(1).lower()
            cleaned = re.sub(r"[^a-z0-9\s-]", "", raw_h)
            slug = cleaned.strip().replace(" ", "-")
            slugs.add(slug)
        return slugs

    slug_cache: dict[Path, set[str]] = {}
    missing: list[str] = []
    for doc in docs:
        text = doc.read_text(encoding="utf-8")
        for match in link_re.finditer(text):
            target = match.group(1)
            anchor = match.group(2)
            if target.startswith(("http://", "https://", "mailto:")):
                continue
            resolved = (doc.parent / target).resolve()
            if not resolved.exists():
                missing.append(f"{doc.relative_to(REPO_ROOT)} -> {target}")
                continue
            if anchor and resolved.is_file() and resolved.suffix == ".md":
                if resolved not in slug_cache:
                    slug_cache[resolved] = _heading_slugs(resolved)
                if anchor not in slug_cache[resolved]:
                    missing.append(f"{doc.relative_to(REPO_ROOT)} -> {target}#{anchor}")

    assert missing == [], f"broken documentation links or anchors: {missing}"


# ---------------------------------------------------------------------------
# 7. PR #181 Security & Policy Regressions (Symlink Ancestors & APT #clear)
# ---------------------------------------------------------------------------


def test_prepare_host_and_sibling_scripts_reject_symlinked_ancestors(tmp_path: Path) -> None:
    """Reject symlinked ancestors under --root with ZERO writes or reads outside --root."""
    # 1. Top-level symlinked ancestor: <root>/etc -> <outside>
    outside_etc = tmp_path / "outside-etc"
    outside_etc.mkdir()
    sentinel = outside_etc / "sentinel.txt"
    sentinel.write_text("do-not-touch\n", encoding="utf-8")

    root_etc = _seed_staging_root(tmp_path / "sym-etc-root", operator="piop")
    (root_etc / "etc").symlink_to(outside_etc)

    res_etc = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(root_etc),
        "--lan-subnet",
        "198.51.100.0/24",
    )
    assert res_etc.returncode == 1
    assert "symlinked ancestor" in res_etc.stderr
    assert sorted(p.name for p in outside_etc.rglob("*")) == ["sentinel.txt"]
    assert sentinel.read_text(encoding="utf-8") == "do-not-touch\n"
    assert not (root_etc / "var" / "lib" / "secure-home" / "rollback").exists()
    assert not (root_etc / "opt" / "secure-home" / "provenance.incomplete.json").exists()

    # 2. Nested symlinked ancestor: <root>/etc/apt -> <outside>
    outside_apt = tmp_path / "outside-apt"
    outside_apt.mkdir()
    root_apt = _seed_staging_root(tmp_path / "sym-apt-root", operator="piop")
    (root_apt / "etc").mkdir()
    (root_apt / "etc" / "apt").symlink_to(outside_apt)

    res_apt = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(root_apt),
        "--lan-subnet",
        "198.51.100.0/24",
    )
    assert res_apt.returncode == 1
    assert "symlinked ancestor" in res_apt.stderr
    assert list(outside_apt.rglob("*")) == []
    assert not (root_apt / "var" / "lib" / "secure-home" / "rollback").exists()
    assert not (root_apt / "etc" / "docker").exists()

    # 3. Symlinked <root>/var -> <outside> (blocks directories & rollback snapshots)
    outside_var = tmp_path / "outside-var"
    outside_var.mkdir()
    root_var = _seed_staging_root(tmp_path / "sym-var-root", operator="piop")
    (root_var / "var").symlink_to(outside_var)

    res_var = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(root_var),
        "--lan-subnet",
        "198.51.100.0/24",
    )
    assert res_var.returncode == 1
    assert "symlinked ancestor" in res_var.stderr
    assert list(outside_var.rglob("*")) == []

    # 4. Symlinked <root>/opt -> <outside> (blocks provenance & incomplete markers)
    outside_opt = tmp_path / "outside-opt"
    outside_opt.mkdir()
    root_opt = _seed_staging_root(tmp_path / "sym-opt-root", operator="piop")
    (root_opt / "opt").symlink_to(outside_opt)

    res_opt = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(root_opt),
        "--lan-subnet",
        "198.51.100.0/24",
    )
    assert res_opt.returncode == 1
    assert "symlinked ancestor" in res_opt.stderr
    assert list(outside_opt.rglob("*")) == []

    # 5. Generated restore-remote-access.sh refuses symlinked ancestor <root>/etc -> <outside>
    rb_root = _seed_staging_root(tmp_path / "rb-ancestor-root", operator="piop")
    (rb_root / "etc").mkdir()
    (rb_root / "etc" / "nftables.conf").write_text("# orig\n", encoding="utf-8")
    snap = subprocess.run(
        [
            "bash",
            "-c",
            f'source "{DEPLOY_PI / "prepare-host.sh"}" && '
            f'create_remote_access_rollback_snapshot "{rb_root}" 1 0',
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert snap.returncode == 0, snap.stderr
    rb_dir = Path(snap.stdout.strip())
    outside_rb_etc = tmp_path / "outside-rb-etc"
    outside_rb_etc.mkdir()
    shutil.rmtree(rb_root / "etc")
    (rb_root / "etc").symlink_to(outside_rb_etc)

    rb_exec = subprocess.run(
        ["bash", str(rb_dir / "restore-remote-access.sh")],
        capture_output=True,
        text=True,
        check=False,
    )
    assert rb_exec.returncode != 0
    assert "symlinked ancestor" in rb_exec.stderr
    assert list(outside_rb_etc.rglob("*")) == []

    # 6. check-drift.sh detects symlinked ancestor <root>/etc -> <outside> as DRIFTED
    drift_res = _run_bash(DEPLOY_PI / "check-drift.sh", "--root", str(root_etc), "--json")
    assert drift_res.returncode == 1
    drift_report = json.loads(drift_res.stdout)
    assert any(
        item["path"] == "/etc/docker/daemon.json"
        and item["status"] == "DRIFTED"
        and "symlinked ancestor" in item["detail"]
        for item in drift_report["items"]
    )

    # 7. verify-host-readiness.sh refuses symlinked path inside staging --root
    ready_res = _run_bash(DEPLOY_PI / "verify-host-readiness.sh", "--root", str(root_etc))
    assert ready_res.returncode == 1
    assert "Refusing symlinked path" in ready_res.stderr

    # 8. backup-verify.sh create refuses symlinked <root>/opt and <root>/opt/secure-home/config
    outside_bkp = tmp_path / "outside-bkp"
    outside_bkp.mkdir()
    (outside_bkp / "escaped.json").write_text('{"escaped":true}\n', encoding="utf-8")

    bkp_root_top = tmp_path / "bkp-sym-opt"
    bkp_root_top.mkdir()
    (bkp_root_top / "opt").symlink_to(outside_bkp)
    bkp_out_top = tmp_path / "bkp-out-top"
    bkp_res_top = _run_bash(
        DEPLOY_PI / "backup-verify.sh",
        "--mode",
        "create",
        "--root",
        str(bkp_root_top),
        "--out-dir",
        str(bkp_out_top),
        "--dry-run",
    )
    assert bkp_res_top.returncode == 1
    assert "symlinked ancestor" in bkp_res_top.stderr
    assert not bkp_out_top.exists()

    bkp_root_sub = tmp_path / "bkp-sym-sub"
    (bkp_root_sub / "opt" / "secure-home").mkdir(parents=True)
    (bkp_root_sub / "opt" / "secure-home" / "config").symlink_to(outside_bkp)
    bkp_out_sub = tmp_path / "bkp-out-sub"
    bkp_res_sub = _run_bash(
        DEPLOY_PI / "backup-verify.sh",
        "--mode",
        "create",
        "--root",
        str(bkp_root_sub),
        "--out-dir",
        str(bkp_out_sub),
        "--dry-run",
    )
    assert bkp_res_sub.returncode == 1
    assert "symlinked subdirectory" in bkp_res_sub.stderr
    assert not bkp_out_sub.exists()


def test_apt_unattended_clears_inherited_origins_empirically(tmp_path: Path) -> None:
    """apt-51secure-home-unattended must #clear inherited origins before security-only policy."""
    apt51_src = DEPLOY_PI / "apt-51secure-home-unattended"
    text = apt51_src.read_text(encoding="utf-8")

    clear_origins = re.search(
        r"^\s*#clear\s+Unattended-Upgrade::Origins-Pattern;\s*$", text, flags=re.M
    )
    clear_allowed = re.search(
        r"^\s*#clear\s+Unattended-Upgrade::Allowed-Origins;\s*$", text, flags=re.M
    )
    origins_block = re.search(r"^\s*Unattended-Upgrade::Origins-Pattern\s*\{", text, flags=re.M)
    assert clear_origins is not None, "missing #clear Unattended-Upgrade::Origins-Pattern;"
    assert clear_allowed is not None, "missing #clear Unattended-Upgrade::Allowed-Origins;"
    assert origins_block is not None, "missing Unattended-Upgrade::Origins-Pattern block"
    assert clear_origins.start() < origins_block.start()
    assert clear_allowed.start() < origins_block.start()

    apt_config_bin = shutil.which("apt-config")
    if apt_config_bin is None:
        pytest.skip("apt-config binary not installed on this host")

    etc_dir = tmp_path / "etc"
    parts_dir = etc_dir / "apt.conf.d"
    parts_dir.mkdir(parents=True)
    empty_main = tmp_path / "empty-apt.conf"
    empty_main.write_text("", encoding="utf-8")
    main_conf = tmp_path / "apt-main.conf"
    main_conf.write_text(
        f'Dir::Etc "{etc_dir}";\nDir::Etc::main "{empty_main}";\nDir::Etc::parts "{parts_dir}";\n',
        encoding="utf-8",
    )

    # Seed earlier 50unattended-upgrades fragment with non-security origins.
    (parts_dir / "50unattended-upgrades").write_text(
        "Unattended-Upgrade::Origins-Pattern {\n"
        '    "origin=Debian,codename=${distro_codename},label=Debian";\n'
        '    "origin=Debian,codename=${distro_codename}-updates";\n'
        "};\n"
        "Unattended-Upgrade::Allowed-Origins {\n"
        '    "${distro_id}:${distro_codename}";\n'
        '    "${distro_id}:${distro_codename}-updates";\n'
        "};\n",
        encoding="utf-8",
    )
    shutil.copy2(apt51_src, parts_dir / "51secure-home-unattended")

    dump = subprocess.run(
        [apt_config_bin, "dump", "Unattended-Upgrade"],
        env={**os.environ, "APT_CONFIG": str(main_conf)},
        capture_output=True,
        text=True,
        check=False,
    )
    assert dump.returncode == 0, dump.stderr

    lines = [ln.strip() for ln in dump.stdout.splitlines() if ln.strip()]
    origins_prefix = "Unattended-Upgrade::Origins-Pattern:: "
    allowed_prefix = "Unattended-Upgrade::Allowed-Origins:: "
    origins_entries = [
        ln.removeprefix(origins_prefix) for ln in lines if ln.startswith(origins_prefix)
    ]
    allowed_entries = [
        ln.removeprefix(allowed_prefix) for ln in lines if ln.startswith(allowed_prefix)
    ]

    assert origins_entries == [
        '"origin=Debian,codename=${distro_codename}-security,label=Debian-Security";'
    ], f"unexpected Origins-Pattern entries: {origins_entries}"
    assert allowed_entries == [], f"inherited Allowed-Origins were not cleared: {allowed_entries}"
    assert 'Unattended-Upgrade::Automatic-Reboot "false";' in lines
