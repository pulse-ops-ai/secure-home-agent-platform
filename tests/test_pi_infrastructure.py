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
from collections.abc import Callable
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


def _create_stateful_nft_systemd_sim(
    sim_dir: Path,
    *,
    host_root: Path,
    initial_tables: list[str],
    nftables_active: bool = False,
    nftables_enabled: bool = False,
    rollback_timer_active: bool = False,
) -> dict[str, Path]:
    """Create a real stateful nft + Debian systemd simulator (implements Debian ExecStop flush).

    Models Debian's /usr/lib/systemd/system/nftables.service default
    `ExecStop=/usr/sbin/nft flush ruleset` and honors drop-ins under
    `<host_root>/etc/systemd/system/nftables.service.d/*.conf`.
    """
    sim_dir.mkdir(parents=True, exist_ok=True)
    tables_file = sim_dir / "nft_tables.json"
    defs_file = sim_dir / "nft_table_defs.json"
    units_file = sim_dir / "systemd_units.json"
    nft_log = sim_dir / "nft.log"
    sc_log = sim_dir / "systemctl.log"

    tables_file.write_text(json.dumps(initial_tables), encoding="utf-8")
    defs_file.write_text(
        json.dumps({t: f"table {t} {{\n}}" for t in initial_tables}),
        encoding="utf-8",
    )
    units_file.write_text(
        json.dumps(
            {
                "nftables.service": {"active": nftables_active, "enabled": nftables_enabled},
                "secure-home-remote-rollback.timer": {
                    "active": rollback_timer_active,
                    "enabled": False,
                },
            }
        ),
        encoding="utf-8",
    )
    nft_log.write_text("", encoding="utf-8")
    sc_log.write_text("", encoding="utf-8")

    stub_nft = sim_dir / "nft"
    stub_nft.write_text(
        f"""#!/usr/bin/env python3
import json, re, sys
from pathlib import Path

tables_path = Path({str(tables_file)!r})
defs_path = Path({str(defs_file)!r})
log_path = Path({str(nft_log)!r})
args = sys.argv[1:]
with log_path.open("a", encoding="utf-8") as fh:
    fh.write(" ".join(args) + "\\n")

tables = json.loads(tables_path.read_text(encoding="utf-8"))
raw_defs = json.loads(defs_path.read_text(encoding="utf-8")) if defs_path.is_file() else {{}}
defs = {{t: raw_defs.get(t, "table " + t + " {{\\n}}") for t in tables}}

def save() -> None:
    tables_path.write_text(json.dumps(tables), encoding="utf-8")
    defs_path.write_text(json.dumps(defs), encoding="utf-8")

def strip_comments_and_continuations(text: str) -> str:
    collapsed = re.sub(r"\\\\\\r?\\n", " ", text)
    out = []
    in_q = False
    esc = False
    in_comment = False
    for ch in collapsed:
        if in_comment:
            if ch == "\\n":
                in_comment = False
                out.append(ch)
            continue
        if in_q:
            out.append(ch)
            if esc:
                esc = False
            elif ch == "\\\\":
                esc = True
            elif ch == '"':
                in_q = False
            continue
        if ch == "#":
            in_comment = True
            continue
        if ch == '"':
            in_q = True
            out.append(ch)
            continue
        out.append(ch)
    return "".join(out)

def check_syntax(clean: str) -> str | None:
    depth = 0
    in_q = False
    esc = False
    outside_q = []
    for ch in clean:
        if in_q:
            if esc:
                esc = False
            elif ch == "\\\\":
                esc = True
            elif ch == '"':
                in_q = False
            continue
        if ch == '"':
            in_q = True
            continue
        outside_q.append(ch)
        if ch == "{{":
            depth += 1
        elif ch == "}}":
            depth -= 1
            if depth < 0:
                return "unmatched closing brace"
    if in_q:
        return "unterminated string literal"
    if depth != 0:
        return "unbalanced braces"
    out_text = "".join(outside_q)
    if "INVALID_NFT_SYNTAX" in out_text or "broken syntax" in out_text:
        return "syntax error token"
    return None

def expand_defines(clean: str) -> str:
    defines = {{}}
    kept_lines = []
    for ln in clean.splitlines():
        m = re.match(r"^\\s*define\\s+([A-Za-z_][A-Za-z0-9_]*)\\s*=\\s*(.+?)\\s*$", ln)
        if m:
            defines[m.group(1)] = m.group(2)
        else:
            kept_lines.append(ln)
    body = "\\n".join(kept_lines)
    for name in sorted(defines.keys(), key=len, reverse=True):
        body = re.sub(r"\\$" + re.escape(name) + r"\\b", lambda _m, v=defines[name]: v, body)
    return body

def apply_conf(conf: str) -> None:
    global tables, defs
    clean = strip_comments_and_continuations(conf)
    err = check_syntax(clean)
    if err:
        print(f"Error: {{err}}", file=sys.stderr)
        sys.exit(1)
    body = expand_defines(clean)
    n = len(body)
    idx = 0
    known_fams = {{"ip", "ip6", "inet", "arp", "bridge", "netdev"}}
    while idx < n:
        while idx < n and body[idx] in " \\t\\r\\n;":
            idx += 1
        if idx >= n:
            break
        rest = body[idx:]
        m_fr = re.match(r"^flush\\s+ruleset\\b", rest)
        if m_fr:
            tables = []
            defs = {{}}
            idx += m_fr.end()
            continue
        m_ft = re.match(r"^flush\\s+table\\s+([A-Za-z0-9_-]+)\\s+([A-Za-z0-9_-]+)", rest)
        if m_ft:
            k = f"{{m_ft.group(1)}} {{m_ft.group(2)}}"
            if k in tables:
                defs[k] = "table " + k + " {{\\n}}"
            idx += m_ft.end()
            continue
        m_dt = re.match(r"^delete\\s+table\\s+([A-Za-z0-9_-]+)\\s+([A-Za-z0-9_-]+)", rest)
        if m_dt:
            k = f"{{m_dt.group(1)}} {{m_dt.group(2)}}"
            tables = [t for t in tables if t != k]
            defs.pop(k, None)
            idx += m_dt.end()
            continue
        m_tb = re.match(r"^(?:add\\s+)?table\\s+([A-Za-z0-9_-]+)(?:\\s+([A-Za-z0-9_-]+))?", rest)
        if m_tb:
            t1, t2 = m_tb.group(1), m_tb.group(2)
            if t1 in known_fams and t2:
                k = f"{{t1}} {{t2}}"
            else:
                k = f"ip {{t1}}"
            pos = idx + m_tb.end()
            while pos < n and body[pos] in " \\t":
                pos += 1
            if pos < n and body[pos] == "{{":
                depth = 0
                in_q = False
                esc = False
                end_pos = pos
                while end_pos < n:
                    ch = body[end_pos]
                    if in_q:
                        if esc:
                            esc = False
                        elif ch == "\\\\":
                            esc = True
                        elif ch == '"':
                            in_q = False
                    else:
                        if ch == '"':
                            in_q = True
                        elif ch == "{{":
                            depth += 1
                        elif ch == "}}":
                            depth -= 1
                            if depth == 0:
                                end_pos += 1
                                break
                    end_pos += 1
                block_text = body[pos:end_pos]
                if k not in tables:
                    tables.append(k)
                defs[k] = f"table {{k}} {{block_text}}"
                idx = end_pos
                continue
            if k not in tables:
                tables.append(k)
            defs.setdefault(k, "table " + k + " {{\\n}}")
            idx = pos
            continue
        # Advance to next newline or semicolon outside quotes
        in_q = False
        esc = False
        while idx < n:
            ch = body[idx]
            if in_q:
                if esc:
                    esc = False
                elif ch == "\\\\":
                    esc = True
                elif ch == '"':
                    in_q = False
            elif ch == '"':
                in_q = True
            elif ch in ";\\n":
                idx += 1
                break
            idx += 1

if args == ["flush", "ruleset"]:
    tables = []
    defs = {{}}
    save()
    sys.exit(0)
if len(args) >= 4 and args[0] == "flush" and args[1] == "table":
    key = f"{{args[2]}} {{args[3]}}"
    if key in tables:
        defs[key] = "table " + key + " {{\\n}}"
        save()
        sys.exit(0)
    print("Error: No such file or directory", file=sys.stderr)
    sys.exit(1)
if len(args) >= 4 and args[0] == "delete" and args[1] == "table":
    key = f"{{args[2]}} {{args[3]}}"
    if key in tables:
        tables = [t for t in tables if t != key]
        defs.pop(key, None)
        save()
        sys.exit(0)
    print("Error: No such file or directory", file=sys.stderr)
    sys.exit(1)
if len(args) >= 4 and args[0] == "list" and args[1] == "table":
    key = f"{{args[2]}} {{args[3]}}"
    if key in tables:
        print(defs.get(key, "table " + key + " {{\\n}}"))
        sys.exit(0)
    print("Error: No such file or directory", file=sys.stderr)
    sys.exit(1)
if args == ["list", "tables"]:
    for t in tables:
        print("table " + t)
    sys.exit(0)
if args == ["list", "ruleset"]:
    for t in tables:
        print(defs.get(t, "table " + t + " {{\\n}}"))
    sys.exit(0)
if len(args) >= 3 and args[0] == "-c" and args[1] == "-f":
    conf = (
        sys.stdin.read()
        if args[2] == "-"
        else Path(args[2]).read_text(encoding="utf-8", errors="replace")
    )
    err = check_syntax(strip_comments_and_continuations(conf))
    if err:
        print(f"Error: {{err}} in simulated nft -c -f", file=sys.stderr)
        sys.exit(1)
    sys.exit(0)
if len(args) >= 2 and args[0] == "-f":
    conf = (
        sys.stdin.read()
        if args[1] == "-"
        else Path(args[1]).read_text(encoding="utf-8", errors="replace")
    )
    apply_conf(conf)
    save()
    sys.exit(0)
sys.exit(0)
""",
        encoding="utf-8",
    )
    stub_nft.chmod(0o755)

    stub_sc = sim_dir / "systemctl"
    stub_sc.write_text(
        f"""#!/usr/bin/env python3
import json, shlex, subprocess, sys
from pathlib import Path

units_path = Path({str(units_file)!r})
log_path = Path({str(sc_log)!r})
host_root = Path({str(host_root)!r})
nft_bin = {str(stub_nft)!r}
args = sys.argv[1:]
with log_path.open("a", encoding="utf-8") as fh:
    fh.write(" ".join(args) + "\\n")

units = json.loads(units_path.read_text(encoding="utf-8"))

def save() -> None:
    units_path.write_text(json.dumps(units), encoding="utf-8")

def effective_nftables_execstop() -> list[str]:
    # Exact Debian /usr/lib/systemd/system/nftables.service default:
    cmds = ["/usr/sbin/nft flush ruleset"]
    dropin_dir = host_root / "etc" / "systemd" / "system" / "nftables.service.d"
    if dropin_dir.is_dir():
        for conf in sorted(dropin_dir.glob("*.conf")):
            for raw in conf.read_text(encoding="utf-8").splitlines():
                line = raw.strip()
                if not line or line.startswith("#") or line.startswith(";"):
                    continue
                if line.startswith("ExecStop="):
                    val = line.split("=", 1)[1].strip()
                    if val == "":
                        cmds = []
                    else:
                        cmds.append(val)
    return cmds

def run_nftables_execstop() -> None:
    for cmd in effective_nftables_execstop():
        ignore_err = cmd.startswith("-")
        clean = cmd.lstrip("-").strip()
        parts = shlex.split(clean)
        if parts and Path(parts[0]).name == "nft":
            parts[0] = nft_bin
        res = subprocess.run(parts, check=False)
        if res.returncode != 0 and not ignore_err:
            sys.exit(res.returncode)

if not args:
    sys.exit(0)
verb = args[0]
unit = args[-1]

if verb == "is-active":
    active = units.get(unit, {{}}).get("active", False)
    if "--quiet" not in args:
        print("active" if active else "inactive")
    sys.exit(0 if active else 3)
if verb == "is-enabled":
    enabled = units.get(unit, {{}}).get("enabled", False)
    if "--quiet" not in args:
        print("enabled" if enabled else "disabled")
    sys.exit(0 if enabled else 1)
if verb == "stop":
    units.setdefault(unit, {{"active": False, "enabled": False}})["active"] = False
    save()
    if unit == "nftables.service":
        run_nftables_execstop()
    sys.exit(0)
if verb == "disable":
    units.setdefault(unit, {{"active": False, "enabled": False}})["enabled"] = False
    if "--now" in args:
        units[unit]["active"] = False
        save()
        if unit == "nftables.service":
            run_nftables_execstop()
    else:
        save()
    sys.exit(0)
if verb == "enable":
    units.setdefault(unit, {{"active": False, "enabled": False}})["enabled"] = True
    if "--now" in args:
        units[unit]["active"] = True
    save()
    sys.exit(0)
if verb in ("reset-failed", "daemon-reload"):
    sys.exit(0)
sys.exit(0)
""",
        encoding="utf-8",
    )
    stub_sc.chmod(0o755)

    return {
        "nft": stub_nft,
        "systemctl": stub_sc,
        "tables_file": tables_file,
        "units_file": units_file,
        "nft_log": nft_log,
        "sc_log": sc_log,
    }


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

    # Case D (Finding B — stateful Debian nft/systemctl simulator):
    #   1. Previously-inactive nftables.service rollback MUST NEVER call `systemctl stop`
    #      or `nft -f` (deleting only inet secure_home_host while preserving Docker & Tailscale).
    #   2. Previously-active stock Debian /etc/nftables.conf containing global `flush ruleset`
    #      MUST skip `nft -f` reload (recording skipped_global_flush_reload + warning) so
    #      Docker & Tailscale tables survive intact.
    #   3. Previously-active table-scoped /etc/nftables.conf (no `flush ruleset`) reloads cleanly
    #      while preserving Docker & Tailscale tables.
    docker_and_tailscale = ["ip filter", "ip nat", "ip6 filter", "inet tailscale"]
    prior_flush_conf = "#!/usr/sbin/nft -f\nflush ruleset\ntable inet filter {}\n"
    prior_scoped_conf = "#!/usr/sbin/nft -f\ntable inet prior_custom {}\n"

    for tag, prior_active, prior_conf, expect_nft_f, expect_live_action, expect_tables in (
        (
            "inactive",
            False,
            prior_flush_conf,
            False,
            "deleted_secure_home_table_only",
            docker_and_tailscale,
        ),
        (
            "active-global-flush",
            True,
            prior_flush_conf,
            False,
            "skipped_global_flush_reload",
            docker_and_tailscale,
        ),
        (
            "active-table-scoped",
            True,
            prior_scoped_conf,
            True,
            "reloaded_prior_active_ruleset",
            [*docker_and_tailscale, "inet prior_custom"],
        ),
    ):
        rb_root = tmp_path / f"nft-state-{tag}"
        (rb_root / "etc").mkdir(parents=True)
        (rb_root / "etc" / "nftables.conf").write_text(prior_conf, encoding="utf-8")

        sim = _create_stateful_nft_systemd_sim(
            tmp_path / f"nft-sim-{tag}",
            host_root=rb_root,
            initial_tables=list(docker_and_tailscale),
            nftables_active=prior_active,
            nftables_enabled=prior_active,
        )

        snap_cmd = (
            f'source "{DEPLOY_PI / "prepare-host.sh"}" && '
            f'create_remote_access_rollback_snapshot "{rb_root}" 1 0'
        )
        snap_res = subprocess.run(
            ["bash", "-c", snap_cmd],
            env={
                **os.environ,
                "SECURE_HOME_TEST_SNAPSHOT_NFT_STATE": "1",
                "SYSTEMCTL_BIN": str(sim["systemctl"]),
                "NFT_BIN": str(sim["nft"]),
            },
            capture_output=True,
            text=True,
            check=False,
        )
        assert snap_res.returncode == 0, snap_res.stderr
        rb_dir = Path(snap_res.stdout.strip())
        # Simulate apply mutating /etc/nftables.conf and loading inet secure_home_host
        (rb_root / "etc" / "nftables.conf").write_text("# mutated\n", encoding="utf-8")
        sim["tables_file"].write_text(
            json.dumps([*docker_and_tailscale, "inet secure_home_host"]), encoding="utf-8"
        )
        sim["nft_log"].write_text("", encoding="utf-8")
        sim["sc_log"].write_text("", encoding="utf-8")

        run_rb = subprocess.run(
            ["bash", str(rb_dir / "restore-remote-access.sh")],
            env={
                **os.environ,
                "SECURE_HOME_TEST_RUN_LIVE_NFT_RESTORE": "1",
                "SYSTEMCTL_BIN": str(sim["systemctl"]),
                "NFT_BIN": str(sim["nft"]),
            },
            capture_output=True,
            text=True,
            check=False,
        )
        assert run_rb.returncode == 0, run_rb.stderr
        assert (rb_root / "etc" / "nftables.conf").read_text(encoding="utf-8") == prior_conf
        nft_calls = sim["nft_log"].read_text(encoding="utf-8")
        sc_calls = sim["sc_log"].read_text(encoding="utf-8")
        assert "delete table inet secure_home_host" in nft_calls
        assert ("-f " in nft_calls) is expect_nft_f
        assert "stop nftables.service" not in sc_calls
        assert "disable --now nftables.service" not in sc_calls
        remaining_tables = json.loads(sim["tables_file"].read_text(encoding="utf-8"))
        assert remaining_tables == expect_tables, (
            f"{tag}: Docker/Tailscale tables corrupted during rollback: {remaining_tables}"
        )
        status_obj = json.loads((rb_dir / "rollback-status.json").read_text(encoding="utf-8"))
        assert status_obj["nftables_live_action"] == expect_live_action
        if not prior_active:
            assert "disable nftables.service" in sc_calls
        if expect_live_action == "skipped_global_flush_reload":
            assert "flush ruleset" in status_obj.get("nftables_warning", "")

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
    #    (using independent off-storage --expected-manifest copy)
    off_storage_manifest = tmp_path / f"off-storage-{cipher}.manifest.json"
    shutil.copyfile(manifest_file, off_storage_manifest)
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
        "--expected-manifest",
        str(off_storage_manifest),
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
        "--expected-manifest",
        str(off_storage_manifest),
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
    valid_sha = hashlib.sha256(valid_enc.read_bytes()).hexdigest()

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
            "--expected-sha256",
            valid_sha,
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
        "--expected-sha256",
        hashlib.sha256(unlisted_enc.read_bytes()).hexdigest(),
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
        "--expected-sha256",
        hashlib.sha256(unlisted_secret_enc.read_bytes()).hexdigest(),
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
        "--expected-sha256",
        hashlib.sha256(traversal_enc.read_bytes()).hexdigest(),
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
        "--expected-sha256",
        hashlib.sha256(symlink_enc.read_bytes()).hexdigest(),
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

    # Off-host verify with private --key-file and off-storage --expected-manifest succeeds
    off_storage_age_manifest = tmp_path / "off-storage-age.manifest.json"
    shutil.copyfile(out_dir / "fixture-age-pub.manifest.json", off_storage_age_manifest)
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
        "--expected-manifest",
        str(off_storage_age_manifest),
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


# ---------------------------------------------------------------------------
# 8. P0 Infrastructure Regressions (Findings A-E Stateful Fixtures)
# ---------------------------------------------------------------------------


def test_finding_a_memory_cgroup_only_isolation_and_fat32_vfat_safety(tmp_path: Path) -> None:
    """Finding A: --memory-cgroup-only touches ONLY cmdline.txt, needs no --lan-subnet,
    and survives FAT32/vfat chmod/copystat EPERM and ENOTSUP errors cleanly."""
    # 1. Live / --check --memory-cgroup-only MUST NOT require --lan-subnet!
    live_boot_check = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--check",
        "--root",
        "/",
        "--memory-cgroup-only",
    )
    assert "requires --lan-subnet" not in live_boot_check.stderr

    # 2. Incompatible host/firewall/SSH flags with --memory-cgroup-only fail closed (exit 2)
    for bad_flag in (
        ("--lan-subnet", "198.51.100.0/24"),
        ("--ha-firewall-phase", "phase1"),
        ("--stage", "stage-a"),
        ("--harden-ssh",),
        ("--disable-modem-manager",),
    ):
        bad_combo = _run_bash(
            DEPLOY_PI / "prepare-host.sh",
            "--check",
            "--root",
            str(tmp_path),
            "--memory-cgroup-only",
            *bad_flag,
        )
        assert bad_combo.returncode == 2, f"expected exit 2 for {bad_flag}"

    # 3. Standalone --memory-cgroup-only under FAT32/vfat EPERM & ENOTSUP simulation
    for err_name in ("EPERM", "ENOTSUP"):
        boot_root = tmp_path / f"fat32-{err_name.lower()}"
        boot_dir = boot_root / "boot" / "firmware"
        boot_dir.mkdir(parents=True)
        orig_cmdline = "console=serial0,115200 root=PARTUUID=00000000-02 rootfstype=ext4 rootwait\n"
        cmdline_file = boot_dir / "cmdline.txt"
        cmdline_file.write_text(orig_cmdline, encoding="utf-8")

        # Real stateful FAT32/vfat simulator injected via sitecustomize.py:
        # any os.chmod / os.utime / shutil.copystat under boot/firmware raises EPERM or ENOTSUP!
        vfat_hook_dir = tmp_path / f"vfat-hook-{err_name.lower()}"
        vfat_hook_dir.mkdir()
        (vfat_hook_dir / "sitecustomize.py").write_text(
            f"""import errno, os, shutil

_orig_chmod = os.chmod
_orig_utime = os.utime
_orig_copystat = shutil.copystat
_vfat_prefix = {str(boot_dir.resolve())!r}
_err_code = getattr(errno, {err_name!r})

def _is_vfat(path_arg) -> bool:
    try:
        return str(os.fspath(path_arg)).startswith(_vfat_prefix)
    except TypeError:
        return False

def _vfat_chmod(path, mode, *args, **kwargs):
    if _is_vfat(path):
        raise OSError(_err_code, "FAT32/vfat metadata mutation not permitted")
    return _orig_chmod(path, mode, *args, **kwargs)

def _vfat_utime(path, *args, **kwargs):
    if _is_vfat(path):
        raise OSError(_err_code, "FAT32/vfat utime not permitted")
    return _orig_utime(path, *args, **kwargs)

def _vfat_copystat(src, dst, *args, **kwargs):
    if _is_vfat(dst):
        raise OSError(_err_code, "FAT32/vfat copystat not permitted")
    return _orig_copystat(src, dst, *args, **kwargs)

os.chmod = _vfat_chmod
os.utime = _vfat_utime
shutil.copystat = _vfat_copystat
""",
            encoding="utf-8",
        )
        vfat_env = {"PYTHONPATH": str(vfat_hook_dir)}

        # Dry-run writes zero files
        dry = _run_bash(
            DEPLOY_PI / "prepare-host.sh",
            "--check",
            "--root",
            str(boot_root),
            "--memory-cgroup-only",
            env_extra=vfat_env,
        )
        assert dry.returncode == 0, dry.stdout + dry.stderr
        assert cmdline_file.read_text(encoding="utf-8") == orig_cmdline
        assert not (boot_dir / "cmdline.txt.bak").exists()

        # Apply succeeds despite FAT32 chmod/utime/copystat EPERM/ENOTSUP!
        applied = _run_bash(
            DEPLOY_PI / "prepare-host.sh",
            "--apply",
            "--root",
            str(boot_root),
            "--memory-cgroup-only",
            env_extra=vfat_env,
        )
        assert applied.returncode == 0, applied.stdout + applied.stderr
        assert "grep -qw memory /sys/fs/cgroup/cgroup.controllers" in applied.stdout
        assert (boot_dir / "cmdline.txt.bak").read_text(encoding="utf-8") == orig_cmdline
        updated = cmdline_file.read_text(encoding="utf-8")
        assert len([ln for ln in updated.splitlines() if ln.strip()]) == 1
        assert "cgroup_enable=memory" in updated
        assert "cgroup_memory=1" in updated

        # Zero firewall, Stage B, provenance, or other host files created!
        created_top = sorted(p.name for p in boot_root.iterdir())
        assert created_top == ["boot"], f"unexpected host dirs created: {created_top}"
        assert sorted(p.name for p in boot_dir.iterdir()) == ["cmdline.txt", "cmdline.txt.bak"]

        # Repeat --apply is idempotent (and --phase boot alias works identically)
        repeat = _run_bash(
            DEPLOY_PI / "prepare-host.sh",
            "--apply",
            "--root",
            str(boot_root),
            "--phase",
            "boot",
            env_extra=vfat_env,
        )
        assert repeat.returncode == 0, repeat.stdout + repeat.stderr
        assert "[UNCHANGED]" in repeat.stdout
        assert cmdline_file.read_text(encoding="utf-8") == updated

    # 4. Multi-line cmdline.txt fails closed
    ml_root = tmp_path / "multiline-boot"
    ml_dir = ml_root / "boot" / "firmware"
    ml_dir.mkdir(parents=True)
    (ml_dir / "cmdline.txt").write_text("line1\nline2\n", encoding="utf-8")
    ml_res = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(ml_root),
        "--memory-cgroup-only",
    )
    assert ml_res.returncode == 1
    assert "multi-line" in ml_res.stderr


def test_finding_a_post_disable_verification_failure_disarms_timer_and_rolls_back(
    tmp_path: Path,
) -> None:
    """Finding A: failed post-disable service check MUST disarm secure-home-remote-rollback.timer
    and immediately execute table-scoped rollback preserving Docker & Tailscale."""
    docker_and_tailscale = ["ip filter", "ip nat", "ip6 filter", "inet tailscale"]
    root = tmp_path / "post-disable-root"
    (root / "etc").mkdir(parents=True)
    orig_nft = "#!/usr/sbin/nft -f\n# prior ruleset\n"
    (root / "etc" / "nftables.conf").write_text(orig_nft, encoding="utf-8")

    sim = _create_stateful_nft_systemd_sim(
        tmp_path / "post-disable-sim",
        host_root=root,
        initial_tables=list(docker_and_tailscale),
        nftables_active=False,
        nftables_enabled=False,
        rollback_timer_active=True,
    )

    snap_res = subprocess.run(
        [
            "bash",
            "-c",
            f'source "{DEPLOY_PI / "prepare-host.sh"}" && '
            f'create_remote_access_rollback_snapshot "{root}" 1 0',
        ],
        env={
            **os.environ,
            "SECURE_HOME_TEST_SNAPSHOT_NFT_STATE": "1",
            "SYSTEMCTL_BIN": str(sim["systemctl"]),
            "NFT_BIN": str(sim["nft"]),
        },
        capture_output=True,
        text=True,
        check=False,
    )
    assert snap_res.returncode == 0, snap_res.stderr
    rb_dir = Path(snap_res.stdout.strip())
    rb_script = rb_dir / "restore-remote-access.sh"
    (root / "etc" / "nftables.conf").write_text("# newly applied firewall\n", encoding="utf-8")
    sim["tables_file"].write_text(
        json.dumps([*docker_and_tailscale, "inet secure_home_host"]), encoding="utf-8"
    )

    # Trigger post-disable verification failure handler with rollback_timer_armed=1
    fail_res = subprocess.run(
        [
            "bash",
            "-c",
            f'source "{DEPLOY_PI / "prepare-host.sh"}" && '
            f'handle_post_disable_verification_failure "{root}" 1 "{rb_dir}" "{rb_script}" 1',
        ],
        env={
            **os.environ,
            "SECURE_HOME_TEST_RUN_LIVE_NFT_RESTORE": "1",
            "SYSTEMCTL_BIN": str(sim["systemctl"]),
            "NFT_BIN": str(sim["nft"]),
        },
        capture_output=True,
        text=True,
        check=False,
    )
    assert fail_res.returncode == 0, fail_res.stderr

    # 1. Armed 120s rollback timer MUST be disarmed (no orphaned ticking bomb!)
    units_state = json.loads(sim["units_file"].read_text(encoding="utf-8"))
    assert units_state["secure-home-remote-rollback.timer"]["active"] is False
    sc_calls = sim["sc_log"].read_text(encoding="utf-8")
    assert "stop secure-home-remote-rollback.timer" in sc_calls
    assert "stop nftables.service" not in sc_calls

    # 2. Firewall rolled back cleanly via table-scoped delete while preserving Docker & Tailscale
    assert (root / "etc" / "nftables.conf").read_text(encoding="utf-8") == orig_nft
    assert json.loads(sim["tables_file"].read_text(encoding="utf-8")) == docker_and_tailscale

    # 3. Incomplete provenance marker accurately records FAILED_ROLLED_BACK
    inc = json.loads(
        (root / "opt" / "secure-home" / "provenance.incomplete.json").read_text(encoding="utf-8")
    )
    assert inc["status"] == "FAILED_ROLLED_BACK"
    assert inc["reason"] == "service_disable_verification_failed"
    assert inc["rollback_exit_code"] == 0

    # 4. Structural check: main() wires service_verify_failed -> post-disable failure handler
    prep_src = (DEPLOY_PI / "prepare-host.sh").read_text(encoding="utf-8")
    assert 'handle_post_disable_verification_failure "$target_root"' in prep_src


def test_finding_b_stateful_debian_execstop_dropin_and_undo_docs(tmp_path: Path) -> None:
    """Finding B: Debian nftables.service ExecStop wipes Docker/Tailscale WITHOUT drop-in,
    and preserves all 4 Docker/Tailscale tables WITH 10-secure-home-table-scoped.conf."""
    docker_and_tailscale = ["ip filter", "ip nat", "ip6 filter", "inet tailscale"]

    # 1. Control check: WITHOUT drop-in, Debian `systemctl stop nftables.service` flushes all!
    unprotected_root = tmp_path / "unprotected"
    unprotected_root.mkdir()
    sim_unprotected = _create_stateful_nft_systemd_sim(
        tmp_path / "sim-unprotected",
        host_root=unprotected_root,
        initial_tables=[*docker_and_tailscale, "inet secure_home_host"],
        nftables_active=True,
        nftables_enabled=True,
    )
    stop_unprotected = subprocess.run(
        [str(sim_unprotected["systemctl"]), "stop", "nftables.service"],
        capture_output=True,
        text=True,
        check=False,
    )
    assert stop_unprotected.returncode == 0
    assert json.loads(sim_unprotected["tables_file"].read_text(encoding="utf-8")) == []

    # 2. WITH prepare-host.sh --apply installing 10-secure-home-table-scoped.conf,
    #    even manual `systemctl stop nftables.service` deletes ONLY inet secure_home_host!
    protected_root = _seed_staging_root(tmp_path / "protected", operator="piop")
    apply_res = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(protected_root),
        "--lan-subnet",
        "198.51.100.0/24",
    )
    assert apply_res.returncode == 0, apply_res.stdout + apply_res.stderr
    dropin = (
        protected_root
        / "etc"
        / "systemd"
        / "system"
        / "nftables.service.d"
        / "10-secure-home-table-scoped.conf"
    )
    assert dropin.is_file()

    sim_protected = _create_stateful_nft_systemd_sim(
        tmp_path / "sim-protected",
        host_root=protected_root,
        initial_tables=[*docker_and_tailscale, "inet secure_home_host"],
        nftables_active=True,
        nftables_enabled=True,
    )
    stop_protected = subprocess.run(
        [str(sim_protected["systemctl"]), "stop", "nftables.service"],
        capture_output=True,
        text=True,
        check=False,
    )
    assert stop_protected.returncode == 0, stop_protected.stderr
    assert (
        json.loads(sim_protected["tables_file"].read_text(encoding="utf-8")) == docker_and_tailscale
    )

    # 3. verify-host-readiness.sh FAILS if 10-secure-home-table-scoped.conf is removed or tampered
    ready_root, ready_env = _build_compliant_readiness_fixture(tmp_path / "ready-dropin")
    ready_dropin = (
        ready_root
        / "etc"
        / "systemd"
        / "system"
        / "nftables.service.d"
        / "10-secure-home-table-scoped.conf"
    )
    orig_dropin = ready_dropin.read_bytes()
    ready_dropin.unlink()
    missing_res = _run_bash(
        DEPLOY_PI / "verify-host-readiness.sh",
        "--root",
        str(ready_root),
        "--fixture-env",
        str(ready_env),
    )
    assert missing_res.returncode == 1
    assert "10-secure-home-table-scoped.conf" in missing_res.stdout

    ready_dropin.write_text("[Service]\nExecStop=/usr/sbin/nft flush ruleset\n", encoding="utf-8")
    bad_dropin_res = _run_bash(
        DEPLOY_PI / "verify-host-readiness.sh",
        "--root",
        str(ready_root),
        "--fixture-env",
        str(ready_env),
    )
    assert bad_dropin_res.returncode == 1
    ready_dropin.write_bytes(orig_dropin)

    # 4. Runbook undo commands use table-scoped delete + disable WITHOUT --now
    baseline_doc = (REPO_ROOT / "docs" / "operations" / "pi-deployment-baseline.md").read_text(
        encoding="utf-8"
    )
    undo_section = baseline_doc.split("## 10. Undo / rollback", 1)[1].split("## 11.", 1)[0]
    assert "sudo nft delete table inet secure_home_host" in undo_section
    assert "sudo systemctl disable nftables.service" in undo_section
    assert "sudo systemctl disable --now nftables.service" not in undo_section


def test_finding_c_managed_ha_firewall_phases_preservation_and_drift(tmp_path: Path) -> None:
    """Finding C: Managed --ha-firewall-phase none|phase1|phase2 renders valid nft rules,
    preserves phase across repeat --apply, passes check-drift/readiness, and catches drift."""
    root, fixture_env = _build_compliant_readiness_fixture(tmp_path / "ha-phases")
    nft_conf = root / "etc" / "nftables.conf"
    prov_path = root / "opt" / "secure-home" / "provenance.json"

    # Check if kernel netfilter syntax validation is available via user+net namespace
    can_nft_check = False
    if shutil.which("unshare") and shutil.which("nft"):
        probe = subprocess.run(
            ["unshare", "-Urn", "nft", "-c", "-f", str(DEPLOY_PI / "nftables-home-pi.conf")],
            capture_output=True,
            text=True,
            check=False,
        )
        can_nft_check = probe.returncode == 0

    # Invalid phase fails closed (exit 2)
    bad_phase = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(root),
        "--ha-firewall-phase",
        "phase3",
    )
    assert bad_phase.returncode == 2

    # 1. Phase 1: Stage A onboarding lock-down (explicit non-loopback 8123/tcp drop)
    p1_apply = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(root),
        "--lan-subnet",
        "198.51.100.0/24",
        "--ha-firewall-phase",
        "phase1",
    )
    assert p1_apply.returncode == 0, p1_apply.stdout + p1_apply.stderr
    p1_text = nft_conf.read_text(encoding="utf-8")
    assert 'iifname != "lo" tcp dport 8123' in p1_text
    assert 'log prefix "secure-home-ha-onboarding-drop: " flags all' in p1_text
    assert "counter drop" in p1_text
    assert "udp dport { 5353, 1900 }" not in p1_text
    assert json.loads(prov_path.read_text(encoding="utf-8"))["ha_firewall_phase"] == "phase1"
    if can_nft_check:
        chk1 = subprocess.run(
            ["unshare", "-Urn", "nft", "-c", "-f", str(nft_conf)],
            capture_output=True,
            text=True,
            check=False,
        )
        assert chk1.returncode == 0, chk1.stderr

    # Repeat --apply WITHOUT --ha-firewall-phase MUST PRESERVE phase1 (zero erasure!)
    p1_repeat = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(root),
        "--lan-subnet",
        "198.51.100.0/24",
    )
    assert p1_repeat.returncode == 0, p1_repeat.stdout + p1_repeat.stderr
    assert "Preserving recorded ha_firewall_phase='phase1'" in p1_repeat.stdout
    assert "[UNCHANGED] file /etc/nftables.conf" in p1_repeat.stdout
    assert nft_conf.read_text(encoding="utf-8") == p1_text

    # check-drift & verify-host-readiness both PASS cleanly on phase1
    p1_drift = _run_bash(DEPLOY_PI / "check-drift.sh", "--root", str(root), "--json")
    assert p1_drift.returncode == 0, p1_drift.stdout + p1_drift.stderr
    p1_report = json.loads(p1_drift.stdout)
    assert p1_report["overall"] == "COMPLIANT"
    assert p1_report["ha_firewall_phase"] == "phase1"

    p1_env = tmp_path / "ha-phase1.env"
    p1_env.write_text(
        fixture_env.read_text(encoding="utf-8").replace(
            "policy drop; }",
            'policy drop; iifname != "lo" tcp dport 8123 counter packets 0 bytes 0 drop; }',
        ),
        encoding="utf-8",
    )
    p1_ready = _run_bash(
        DEPLOY_PI / "verify-host-readiness.sh",
        "--root",
        str(root),
        "--fixture-env",
        str(p1_env),
    )
    assert p1_ready.returncode == 0, p1_ready.stdout + p1_ready.stderr

    # 2. Phase 2: Post-onboarding steady-state HA UI/WS + LAN discovery rules
    p2_apply = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(root),
        "--lan-subnet",
        "198.51.100.0/24",
        "--ha-firewall-phase",
        "phase2",
    )
    assert p2_apply.returncode == 0, p2_apply.stdout + p2_apply.stderr
    p2_text = nft_conf.read_text(encoding="utf-8")
    assert "iifname $LAN_IFACE ip saddr $LAN_SUBNET tcp dport 8123" in p2_text
    assert "iifname $TAILSCALE_IFACE ip saddr $TAILSCALE_CGNAT tcp dport 8123" in p2_text
    assert "iifname $LAN_IFACE ip saddr $LAN_SUBNET udp dport { 5353, 1900 } counter accept" in (
        p2_text
    )
    assert "iifname $LAN_IFACE ip6 saddr fe80::/10 udp dport 5353 counter accept" in p2_text
    assert 'iifname != "lo" tcp dport 8123' not in p2_text
    assert json.loads(prov_path.read_text(encoding="utf-8"))["ha_firewall_phase"] == "phase2"
    if can_nft_check:
        chk2 = subprocess.run(
            ["unshare", "-Urn", "nft", "-c", "-f", str(nft_conf)],
            capture_output=True,
            text=True,
            check=False,
        )
        assert chk2.returncode == 0, chk2.stderr

    # Repeat --apply WITHOUT --ha-firewall-phase preserves phase2 (zero erasure!)
    p2_repeat = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(root),
        "--lan-subnet",
        "198.51.100.0/24",
    )
    assert p2_repeat.returncode == 0, p2_repeat.stdout + p2_repeat.stderr
    assert "Preserving recorded ha_firewall_phase='phase2'" in p2_repeat.stdout
    assert nft_conf.read_text(encoding="utf-8") == p2_text

    p2_drift = _run_bash(DEPLOY_PI / "check-drift.sh", "--root", str(root), "--json")
    assert p2_drift.returncode == 0, p2_drift.stdout + p2_drift.stderr
    assert json.loads(p2_drift.stdout)["ha_firewall_phase"] == "phase2"

    p2_env = tmp_path / "ha-phase2.env"
    p2_env.write_text(
        fixture_env.read_text(encoding="utf-8").replace(
            "policy drop; }",
            "policy drop; "
            'iifname "eth0" ip saddr 198.51.100.0/24 tcp dport 8123 ct state new counter accept; '
            'iifname "tailscale0" ip saddr 100.64.0.0/10 tcp dport 8123 '
            "ct state new counter accept; "
            'iifname "eth0" ip saddr 198.51.100.0/24 udp dport { 1900, 5353 } counter accept; '
            'iifname "eth0" ip6 saddr fe80::/10 udp dport 5353 counter accept; }',
        ),
        encoding="utf-8",
    )
    p2_ready = _run_bash(
        DEPLOY_PI / "verify-host-readiness.sh",
        "--root",
        str(root),
        "--fixture-env",
        str(p2_env),
    )
    assert p2_ready.returncode == 0, p2_ready.stdout + p2_ready.stderr

    # 3. Unauthorized manual mutation to /etc/nftables.conf MUST be caught as DRIFT_DETECTED!
    nft_conf.write_text(
        p2_text.replace("udp dport { 5353, 1900 }", "udp dport { 5353, 1900, 9999 }"),
        encoding="utf-8",
    )
    mut_drift = _run_bash(DEPLOY_PI / "check-drift.sh", "--root", str(root), "--json")
    assert mut_drift.returncode == 1
    assert json.loads(mut_drift.stdout)["overall"] == "DRIFT_DETECTED"

    # 4. Explicit transition back to --ha-firewall-phase none removes all active HA rules cleanly
    p0_apply = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(root),
        "--lan-subnet",
        "198.51.100.0/24",
        "--ha-firewall-phase",
        "none",
    )
    assert p0_apply.returncode == 0, p0_apply.stdout + p0_apply.stderr
    p0_active = "\n".join(
        ln
        for ln in nft_conf.read_text(encoding="utf-8").splitlines()
        if not ln.lstrip().startswith("#")
    )
    assert "8123" not in p0_active
    assert "5353" not in p0_active
    assert "1900" not in p0_active
    p0_drift = _run_bash(DEPLOY_PI / "check-drift.sh", "--root", str(root), "--json")
    assert p0_drift.returncode == 0, p0_drift.stdout + p0_drift.stderr


def test_finding_d_backup_independent_trust_anchors_forgery_and_rollback_refusal(
    tmp_path: Path,
) -> None:
    """Finding D: fail-closed unanchored verify, dual-replacement forgery refusal (age & openssl),
    rollback/swap attack refusal, outer<->inner parity check, and real ssh-keygen -Y signing."""
    assert shutil.which("ssh-keygen"), "ssh-keygen is required for OpenSSH signing verification"

    # Generate a dedicated Ed25519 backup-signing keypair strictly inside tmp_path
    sign_key = tmp_path / "backup_sign_ed25519"
    gen_sign = subprocess.run(
        [
            "ssh-keygen",
            "-q",
            "-t",
            "ed25519",
            "-N",
            "",
            "-C",
            "fixture-backup-signer",
            "-f",
            str(sign_key),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert gen_sign.returncode == 0, gen_sign.stderr
    sign_key.chmod(0o600)
    sign_pub = (tmp_path / "backup_sign_ed25519.pub").read_text(encoding="utf-8").strip()

    # Off-storage trust directory (simulates operator workstation / 1Password)
    off_storage = tmp_path / "off-storage"
    off_storage.mkdir()
    allowed_signers = off_storage / "allowed_signers"
    allowed_signers.write_text(f"pi-backup-signer {sign_pub}\n", encoding="utf-8")

    def _make_source_with_db(name: str, row_subject: str, row_rel: str) -> Path:
        src = tmp_path / f"src-{name}"
        cfg = src / "opt" / "secure-home" / "config"
        fga = src / "var" / "lib" / "secure-home" / "openfga"
        cfg.mkdir(parents=True)
        fga.mkdir(parents=True)
        (cfg / "state.json").write_text(json.dumps({"state": name}) + "\n", encoding="utf-8")
        conn = sqlite3.connect(str(fga / "openfga.db"))
        try:
            conn.execute("PRAGMA journal_mode=WAL;")
            conn.execute("CREATE TABLE tuples (id INTEGER PRIMARY KEY, subject TEXT, rel TEXT);")
            conn.execute("INSERT INTO tuples (subject, rel) VALUES (?, ?);", (row_subject, row_rel))
            conn.commit()
        finally:
            conn.close()
        return src

    # Prepare age tooling (real age if installed, else strict CLI-asserting age stub)
    if shutil.which("age") and shutil.which("age-keygen"):
        age_id = tmp_path / "age.identity"
        assert (
            subprocess.run(
                ["age-keygen", "-o", str(age_id)], capture_output=True, check=False
            ).returncode
            == 0
        )
        age_pub_str = next(
            ln.split(": ", 1)[1].strip()
            for ln in age_id.read_text(encoding="utf-8").splitlines()
            if ln.startswith("# public key: ")
        )
        age_pub = tmp_path / "age.recipients"
        age_pub.write_text(age_pub_str + "\n", encoding="utf-8")
        age_env: dict[str, str] | None = None
    else:
        stub_bin = tmp_path / "age-stub-bin"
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
            "  exit 9\n"
            "fi\n",
            encoding="utf-8",
        )
        stub_age.chmod(0o755)
        age_pub = tmp_path / "age.recipients"
        age_pub.write_text(f"{SYNTHETIC_AGE_PUBLIC_RECIPIENT}\n", encoding="utf-8")
        age_id = tmp_path / "age.identity"
        age_id.write_text(
            f"# public key: {SYNTHETIC_AGE_PUBLIC_RECIPIENT}\n{SYNTHETIC_AGE_PRIV_MARKER}\n",
            encoding="utf-8",
        )
        age_env = {"PATH": f"{stub_bin}:{os.environ['PATH']}"}

    # --sign-key MUST refuse an AGE-SECRET-KEY- file
    src_v1 = _make_source_with_db("v1-pre-revoke", "guest:temp", "viewer")
    bad_sign_key = _run_bash(
        DEPLOY_PI / "backup-verify.sh",
        "--mode",
        "create",
        "--root",
        str(src_v1),
        "--out-dir",
        str(tmp_path / "bad-sign-out"),
        "--cipher",
        "age",
        "--recipient-file",
        str(age_pub),
        "--sign-key",
        str(age_id),
        env_extra=age_env,
    )
    assert bad_sign_key.returncode == 2
    assert "private age recovery key" in bad_sign_key.stderr

    # 1. Create genuine signed age backup (v1) and copy trust anchors off-storage
    storage_age = tmp_path / "storage-age"
    c_age = _run_bash(
        DEPLOY_PI / "backup-verify.sh",
        "--mode",
        "create",
        "--root",
        str(src_v1),
        "--out-dir",
        str(storage_age),
        "--cipher",
        "age",
        "--recipient-file",
        str(age_pub),
        "--sign-key",
        str(sign_key),
        "--name",
        "ha-backup",
        env_extra=age_env,
    )
    assert c_age.returncode == 0, c_age.stdout + c_age.stderr
    age_enc = storage_age / "ha-backup.tar.gz.enc"
    age_manifest = storage_age / "ha-backup.manifest.json"
    age_sig = storage_age / "ha-backup.manifest.json.sig"
    assert age_sig.is_file()

    genuine_age_sha = hashlib.sha256(age_enc.read_bytes()).hexdigest()
    off_age_manifest = off_storage / "ha-backup.manifest.json"
    shutil.copyfile(age_manifest, off_age_manifest)

    # 2. DEFAULT FAIL-CLOSED: verify without independent trust anchor MUST exit 2!
    unanchored = _run_bash(
        DEPLOY_PI / "backup-verify.sh",
        "--mode",
        "verify",
        "--archive",
        str(age_enc),
        "--key-file",
        str(age_id),
        "--restore-dir",
        str(tmp_path / "restore-unanchored"),
        "--cipher",
        "age",
        env_extra=age_env,
    )
    assert unanchored.returncode == 2
    assert "Refusing unanchored verification" in unanchored.stderr

    # 3. Explicit --allow-adjacent-checksum-only succeeds WITH loud security warning
    adj_only = _run_bash(
        DEPLOY_PI / "backup-verify.sh",
        "--mode",
        "verify",
        "--archive",
        str(age_enc),
        "--key-file",
        str(age_id),
        "--restore-dir",
        str(tmp_path / "restore-adj-only"),
        "--allow-adjacent-checksum-only",
        "--cipher",
        "age",
        env_extra=age_env,
    )
    assert adj_only.returncode == 0, adj_only.stdout + adj_only.stderr
    assert "INSECURE BIT-ROT-ONLY MODE" in adj_only.stderr

    # 4. Valid independent verification passes under ALL 3 trust anchors combined!
    valid_all = _run_bash(
        DEPLOY_PI / "backup-verify.sh",
        "--mode",
        "verify",
        "--archive",
        str(age_enc),
        "--key-file",
        str(age_id),
        "--restore-dir",
        str(tmp_path / "restore-valid-all"),
        "--expected-sha256",
        genuine_age_sha,
        "--expected-manifest",
        str(off_age_manifest),
        "--allowed-signers",
        str(allowed_signers),
        "--signer-identity",
        "pi-backup-signer",
        "--signature",
        str(age_sig),
        "--cipher",
        "age",
        env_extra=age_env,
    )
    assert valid_all.returncode == 0, valid_all.stdout + valid_all.stderr
    assert "OpenSSH manifest signature verified" in valid_all.stdout
    assert "Outer manifest <-> decrypted inner backup-manifest.json parity verified" in (
        valid_all.stdout
    )

    # 5. DUAL-REPLACEMENT FORGERY (public-key-only age):
    #    Attacker creates a forged backup using ONLY the public age1... key and
    #    replaces ha-backup.tar.gz.enc, .sha256, and ha-backup.manifest.json!
    src_forged = _make_source_with_db("forged", "attacker:backdoor", "owner")
    forged_dir = tmp_path / "forged-age"
    c_forged = _run_bash(
        DEPLOY_PI / "backup-verify.sh",
        "--mode",
        "create",
        "--root",
        str(src_forged),
        "--out-dir",
        str(forged_dir),
        "--cipher",
        "age",
        "--recipient-file",
        str(age_pub),
        "--name",
        "ha-backup",
        env_extra=age_env,
    )
    assert c_forged.returncode == 0, c_forged.stdout + c_forged.stderr
    shutil.copyfile(forged_dir / "ha-backup.tar.gz.enc", age_enc)
    shutil.copyfile(
        forged_dir / "ha-backup.tar.gz.enc.sha256", storage_age / "ha-backup.tar.gz.enc.sha256"
    )
    shutil.copyfile(forged_dir / "ha-backup.manifest.json", age_manifest)
    # Note: attacker does NOT possess sign_key so age_sig stays old (or attacker tries own key)

    for label, extra_flags in (
        ("expected-sha256", ("--expected-sha256", genuine_age_sha)),
        ("expected-manifest", ("--expected-manifest", str(off_age_manifest))),
        (
            "allowed-signers",
            ("--allowed-signers", str(allowed_signers), "--signer-identity", "pi-backup-signer"),
        ),
    ):
        forged_v = _run_bash(
            DEPLOY_PI / "backup-verify.sh",
            "--mode",
            "verify",
            "--archive",
            str(age_enc),
            "--key-file",
            str(age_id),
            "--restore-dir",
            str(tmp_path / f"restore-forged-{label}"),
            "--cipher",
            "age",
            *extra_flags,
            env_extra=age_env,
        )
        assert forged_v.returncode == 1, f"forged age archive MUST be refused under {label}"
        assert not (tmp_path / f"restore-forged-{label}" / "var").exists()

    # 6. ROLLBACK / SWAP ATTACK (openssl, pre-revocation v1 substituted for post-revocation v2):
    pass_file = tmp_path / "rb.passphrase"
    pass_file.write_text(secrets.token_hex(24) + "\n", encoding="utf-8")
    pass_file.chmod(0o600)

    src_v2 = _make_source_with_db("v2-post-revoke", "owner:admin", "owner")
    storage_v1 = tmp_path / "storage-v1"
    storage_v2 = tmp_path / "storage-v2"

    for s_dir, o_dir, bname in (
        (src_v1, storage_v1, "pi-v1"),
        (src_v2, storage_v2, "pi-v2"),
    ):
        res_c = _run_bash(
            DEPLOY_PI / "backup-verify.sh",
            "--mode",
            "create",
            "--root",
            str(s_dir),
            "--out-dir",
            str(o_dir),
            "--cipher",
            "openssl",
            "--key-file",
            str(pass_file),
            "--sign-key",
            str(sign_key),
            "--name",
            bname,
        )
        assert res_c.returncode == 0, res_c.stdout + res_c.stderr

    v2_enc = storage_v2 / "pi-v2.tar.gz.enc"
    v2_sha = hashlib.sha256(v2_enc.read_bytes()).hexdigest()
    off_v2_manifest = off_storage / "pi-v2.manifest.json"
    shutil.copyfile(storage_v2 / "pi-v2.manifest.json", off_v2_manifest)

    # Attacker substitutes v1 archive + v1 sha256 + v1 signed manifest/sig in place of pi-v2!
    shutil.copyfile(storage_v1 / "pi-v1.tar.gz.enc", v2_enc)
    shutil.copyfile(storage_v1 / "pi-v1.tar.gz.enc.sha256", storage_v2 / "pi-v2.tar.gz.enc.sha256")
    shutil.copyfile(storage_v1 / "pi-v1.manifest.json", storage_v2 / "pi-v2.manifest.json")
    shutil.copyfile(storage_v1 / "pi-v1.manifest.json.sig", storage_v2 / "pi-v2.manifest.json.sig")

    for label, extra_flags, err_substr in (
        ("expected-sha256", ("--expected-sha256", v2_sha), "SHA-256 verification FAILED"),
        (
            "expected-manifest",
            ("--expected-manifest", str(off_v2_manifest)),
            "SHA-256 verification FAILED",
        ),
        (
            "signed-filename-binding",
            ("--allowed-signers", str(allowed_signers), "--signer-identity", "pi-backup-signer"),
            "archive_filename mismatch",
        ),
    ):
        rb_v = _run_bash(
            DEPLOY_PI / "backup-verify.sh",
            "--mode",
            "verify",
            "--archive",
            str(v2_enc),
            "--key-file",
            str(pass_file),
            "--restore-dir",
            str(tmp_path / f"restore-rollback-{label}"),
            "--cipher",
            "openssl",
            *extra_flags,
        )
        assert rb_v.returncode == 1, f"rollback MUST be refused under {label}"
        assert err_substr in rb_v.stderr

    # 7. Outer <-> inner manifest parity refusal (outer manifest mutated, archive_sha256 unchanged)
    tampered_outer = off_storage / "tampered-outer.manifest.json"
    v1_manifest_obj = json.loads((storage_v1 / "pi-v1.manifest.json").read_text(encoding="utf-8"))
    v1_manifest_obj["created_at_utc"] = "2099-01-01T00:00:00Z"
    tampered_outer.write_text(json.dumps(v1_manifest_obj, indent=2) + "\n", encoding="utf-8")
    parity_fail = _run_bash(
        DEPLOY_PI / "backup-verify.sh",
        "--mode",
        "verify",
        "--archive",
        str(storage_v1 / "pi-v1.tar.gz.enc"),
        "--key-file",
        str(pass_file),
        "--restore-dir",
        str(tmp_path / "restore-parity-fail"),
        "--expected-manifest",
        str(tampered_outer),
        "--cipher",
        "openssl",
    )
    assert parity_fail.returncode == 1
    assert "parity FAILED" in parity_fail.stderr


def test_finding_e_stage_a_scoping_iface_preflight_and_operator_access_preservation(
    tmp_path: Path,
) -> None:
    """Finding E: --stage stage-a omits all Stage B resources, enforces LAN_IFACE preflight,
    parameterizes LAN_IFACE/TAILSCALE_IFACE, and preserves SSH/sudo/tmux byte-for-byte."""
    root = _seed_staging_root(tmp_path / "stage-a-root", operator="piop")

    # Seed human operator SSH, sudoers, and tmux files to prove byte-for-byte preservation!
    (root / "etc" / "ssh" / "sshd_config.d").mkdir(parents=True)
    (root / "etc" / "sudoers.d").mkdir(parents=True)
    sshd_main = root / "etc" / "ssh" / "sshd_config"
    sshd_cloud = root / "etc" / "ssh" / "sshd_config.d" / "50-cloud-init.conf"
    sudoers_pi = root / "etc" / "sudoers.d" / "010_pi-nopasswd"
    tmux_conf = root / "home" / "piop" / ".tmux.conf"

    sshd_main.write_text("Include /etc/ssh/sshd_config.d/*.conf\nPort 22\n", encoding="utf-8")
    sshd_main.chmod(0o644)
    sshd_cloud.write_text("PasswordAuthentication yes\n", encoding="utf-8")
    sshd_cloud.chmod(0o644)
    sudoers_pi.write_text("piop ALL=(ALL) NOPASSWD: ALL\n", encoding="utf-8")
    sudoers_pi.chmod(0o440)
    tmux_conf.write_text("set -g mouse on\nset -g history-limit 10000\n", encoding="utf-8")
    tmux_conf.chmod(0o644)

    operator_paths = [
        "/etc/ssh/sshd_config",
        "/etc/ssh/sshd_config.d/50-cloud-init.conf",
        "/etc/sudoers.d/010_pi-nopasswd",
        "/home/piop/.tmux.conf",
    ]
    op_snap_before = _snapshot_tree(root, operator_paths)

    # Seed /sys/class/net with renamed wired NIC `end0` (NO `eth0`!)
    net_dir = root / "sys" / "class" / "net"
    (net_dir / "end0").mkdir(parents=True)
    (net_dir / "end0" / "operstate").write_text("up\n", encoding="utf-8")
    (net_dir / "wlan0").mkdir(parents=True)
    (net_dir / "wlan0" / "operstate").write_text("down\n", encoding="utf-8")

    # 1. Missing default LAN interface `eth0` MUST fail closed BEFORE writing any firewall config!
    missing_iface = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--stage",
        "stage-a",
        "--root",
        str(root),
        "--lan-subnet",
        "198.51.100.0/24",
    )
    assert missing_iface.returncode == 1
    assert "Network interface preflight FAILED" in missing_iface.stderr
    assert not (root / "etc" / "nftables.conf").exists()

    # Invalid interface name syntax fails closed (exit 2)
    bad_iface = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--stage",
        "stage-a",
        "--root",
        str(root),
        "--lan-subnet",
        "198.51.100.0/24",
        "--lan-iface",
        'eth0"; flush',
    )
    assert bad_iface.returncode == 2

    # 2. Boot-only memory cgroup prep preserves all operator files byte-for-byte
    boot_ok = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(root),
        "--memory-cgroup-only",
    )
    assert boot_ok.returncode == 0, boot_ok.stdout + boot_ok.stderr
    assert _snapshot_tree(root, operator_paths) == op_snap_before

    # 3. Stage A apply with --lan-iface end0 --tailscale-iface ts0 --ha-firewall-phase phase1
    stage_a = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--stage",
        "stage-a",
        "--root",
        str(root),
        "--lan-subnet",
        "198.51.100.0/24",
        "--lan-iface",
        "end0",
        "--tailscale-iface",
        "ts0",
        "--ha-firewall-phase",
        "phase1",
    )
    assert stage_a.returncode == 0, stage_a.stdout + stage_a.stderr

    # Stage B-only resources MUST NOT exist!
    for stage_b_path in (
        root / "var" / "lib" / "secure-home" / "openfga",
        root / "var" / "lib" / "secure-home" / "audit-buffer",
        root / "run" / "secure-home",
        root / "run" / "secure-home" / "secrets",
        root / "etc" / "tmpfiles.d" / "secure-home.conf",
        root / "etc" / "systemd" / "system" / r"run-secure\x2dhome-secrets.mount",
        root / "etc" / "ssh" / "sshd_config.d" / "00-secure-home-hardening.conf",
    ):
        assert not stage_b_path.exists(), (
            f"Stage B/deferred path must not exist in stage-a: {stage_b_path}"
        )

    # Interfaces parameterized cleanly in /etc/nftables.conf and provenance.json
    nft_rendered = (root / "etc" / "nftables.conf").read_text(encoding="utf-8")
    assert 'define LAN_IFACE       = "end0"' in nft_rendered
    assert 'define TAILSCALE_IFACE = "ts0"' in nft_rendered

    prov = json.loads(
        (root / "opt" / "secure-home" / "provenance.json").read_text(encoding="utf-8")
    )
    assert prov["stage"] == "stage-a"
    assert prov["ha_firewall_phase"] == "phase1"
    assert prov["lan_iface"] == "end0"
    assert prov["tailscale_iface"] == "ts0"

    # check-drift.sh reports COMPLIANT with Stage B items marked SKIPPED_STAGE_B
    drift_a = _run_bash(DEPLOY_PI / "check-drift.sh", "--root", str(root), "--json")
    assert drift_a.returncode == 0, drift_a.stdout + drift_a.stderr
    drift_obj = json.loads(drift_a.stdout)
    assert drift_obj["overall"] == "COMPLIANT"
    assert drift_obj["stage"] == "stage-a"
    assert drift_obj["counts"]["skipped_stage_b"] == 6
    assert drift_obj["counts"]["missing"] == 0

    # verify-host-readiness.sh PASSES for Stage A WITHOUT secure-home user or secrets tmpfs!
    (root / "etc" / "os-release").write_text(
        'ID=debian\nVERSION_ID="13"\nVERSION_CODENAME=trixie\n', encoding="utf-8"
    )
    (root / "sys" / "fs" / "cgroup").mkdir(parents=True, exist_ok=True)
    (root / "sys" / "fs" / "cgroup" / "cgroup.controllers").write_text(
        "cpuset cpu io memory pids\n", encoding="utf-8"
    )
    (root / "var" / "log" / "journal").mkdir(parents=True, exist_ok=True)
    (root / "etc" / "resolv.conf").write_text("nameserver 192.0.2.53\n", encoding="utf-8")
    stage_a_env = _write_fixture_env(
        tmp_path / "stage-a.env",
        {
            "UNAME_M": "aarch64",
            "UNAME_R": "6.12.47+rpt-rpi-2712",
            "DPKG_ARCH": "arm64",
            "NPROC": "4",
            "MEM_MIB": "8064",
            "DISK_FREE_GIB": "200",
            "DISK_USED_PCT": "12",
            "ROOT_MOUNT_OPTS": "rw,noatime",
            "ACTIVE_UNITS": (
                "systemd-timesyncd.service,docker.service,nftables.service,"
                "bluetooth.service,avahi-daemon.service"
            ),
            "NTP_SYNC": "yes",
            "DOCKER_VERSION": "Docker version 29.7.1",
            "COMPOSE_VERSION": "Docker Compose version v5.3.1",
            "NFT_PRESENT": "yes",
            "NFT_RULESET": (
                "table inet secure_home_host { "
                "chain input { type filter hook input priority filter; policy drop; "
                'iifname != "lo" tcp dport 8123 counter packets 0 bytes 0 drop; } '
                "chain docker_user_guard { type filter hook forward priority filter - 5; } }"
            ),
            "LISTENING_PORTS": "22",
            "UNATTENDED_UPGRADES_INSTALLED": "yes",
            "PRESENT_TOOLS": "sqlite3,jq,git",
        },
    )
    ready_a = _run_bash(
        DEPLOY_PI / "verify-host-readiness.sh",
        "--root",
        str(root),
        "--fixture-env",
        str(stage_a_env),
    )
    assert ready_a.returncode == 0, ready_a.stdout + ready_a.stderr
    assert "Stage A scope active" in ready_a.stdout
    assert "Wired interface end0 operstate is up" in ready_a.stdout

    # 4. Repeat --apply transitioning to phase2 WITHOUT re-passing --stage / --lan-iface
    #    PRESERVES stage-a + end0 + ts0 and STILL creates zero Stage B resources!
    p2_stage_a = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(root),
        "--lan-subnet",
        "198.51.100.0/24",
        "--ha-firewall-phase",
        "phase2",
    )
    assert p2_stage_a.returncode == 0, p2_stage_a.stdout + p2_stage_a.stderr
    assert not (root / "var" / "lib" / "secure-home" / "openfga").exists()
    assert not (root / "run" / "secure-home" / "secrets").exists()
    assert 'define LAN_IFACE       = "end0"' in (root / "etc" / "nftables.conf").read_text(
        encoding="utf-8"
    )

    # 5. Human operator SSH, sudoers, and tmux configs remain byte-for-byte + mode identical!
    assert _snapshot_tree(root, operator_paths) == op_snap_before


def test_review_regressions_b1_s1_s2_a1_a2_a3(tmp_path: Path) -> None:
    """Adversarial review regressions:
    - B1: multiline newline injection rejected in iface, operator-user, uid/gid, & backup args
    - S1: --allowed-signers prints created_at_utc + rollback [NOTE]; bad --sign-key logs stderr
    - S2: PY_FLUSH catches backslash continuation + include; was_active && !was_enabled disables
    - A1: verify-host-readiness validates provenance lan_iface and enforces --stage match
    - A2/A3: rollback restores prior provenance.json and documents drop-in retention
    """
    # --- B1: Multiline newline injection refusal (nftables / ssh / uid / backup-verify) ---
    b1_root = _seed_staging_root(tmp_path / "b1-root", operator="piop")
    for flag, payload in (
        ("--tailscale-iface", 'tailscale0"\nflush ruleset\ndefine _X = \\\n1\n# '),
        ("--lan-iface", 'eth0"\nflush ruleset\n# '),
        ("--uid", "65532\n99999"),
        ("--gid", "65532\n1"),
    ):
        inj = _run_bash(
            DEPLOY_PI / "prepare-host.sh",
            "--apply",
            "--root",
            str(b1_root),
            "--lan-subnet",
            "198.51.100.0/24",
            flag,
            payload,
        )
        assert inj.returncode == 2, f"B1: expected exit 2 for {flag}={payload!r}"
        assert not (b1_root / "etc" / "nftables.conf").exists()

    inj_user = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(b1_root),
        "--harden-ssh",
        "--confirm-ssh-pubkey-verified",
        "--operator-user",
        "piop\n../evil",
    )
    assert inj_user.returncode == 2
    assert not (b1_root / "etc" / "nftables.conf").exists()

    # --- S1: Loud --sign-key failure diagnostics & --allowed-signers authenticity [NOTE] ---
    s1_src = tmp_path / "s1-src"
    (s1_src / "opt" / "secure-home" / "config").mkdir(parents=True)
    (s1_src / "opt" / "secure-home" / "config" / "cfg.json").write_text(
        '{"ok":1}\n', encoding="utf-8"
    )
    pass_file = tmp_path / "s1.passphrase"
    pass_file.write_text(secrets.token_hex(24) + "\n", encoding="utf-8")
    pass_file.chmod(0o600)

    bad_key = tmp_path / "not-an-ssh-key.txt"
    bad_key.write_text("definitely-not-an-openssh-key\n", encoding="utf-8")
    bad_sign = _run_bash(
        DEPLOY_PI / "backup-verify.sh",
        "--mode",
        "create",
        "--root",
        str(s1_src),
        "--out-dir",
        str(tmp_path / "s1-bad-out"),
        "--cipher",
        "openssl",
        "--key-file",
        str(pass_file),
        "--sign-key",
        str(bad_key),
        "--name",
        "bad-sign",
    )
    assert bad_sign.returncode == 1
    assert "ssh-keygen -Y sign failed" in bad_sign.stderr
    assert len(bad_sign.stderr.strip()) > 20

    # Valid signed archive verified with --allowed-signers alone prints created_at_utc + [NOTE]
    sign_key = tmp_path / "s1_sign_ed25519"
    assert (
        subprocess.run(
            ["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", "s1-signer", "-f", str(sign_key)],
            capture_output=True,
            check=False,
        ).returncode
        == 0
    )
    sign_key.chmod(0o600)
    allowed_signers = tmp_path / "s1_allowed_signers"
    pub_str = (tmp_path / "s1_sign_ed25519.pub").read_text(encoding="utf-8").strip()
    allowed_signers.write_text(f"s1-signer {pub_str}\n", encoding="utf-8")

    s1_out = tmp_path / "s1-out"
    ok_create = _run_bash(
        DEPLOY_PI / "backup-verify.sh",
        "--mode",
        "create",
        "--root",
        str(s1_src),
        "--out-dir",
        str(s1_out),
        "--cipher",
        "openssl",
        "--key-file",
        str(pass_file),
        "--sign-key",
        str(sign_key),
        "--name",
        "s1-signed",
    )
    assert ok_create.returncode == 0, ok_create.stdout + ok_create.stderr

    # Multiline --signer-identity / --expected-sha256 rejected (exit 2)
    bad_id_v = _run_bash(
        DEPLOY_PI / "backup-verify.sh",
        "--mode",
        "verify",
        "--archive",
        str(s1_out / "s1-signed.tar.gz.enc"),
        "--key-file",
        str(pass_file),
        "--restore-dir",
        str(tmp_path / "s1-bad-id-restore"),
        "--allowed-signers",
        str(allowed_signers),
        "--signer-identity",
        "s1-signer\nevil",
        "--cipher",
        "openssl",
    )
    assert bad_id_v.returncode == 2

    sig_only_v = _run_bash(
        DEPLOY_PI / "backup-verify.sh",
        "--mode",
        "verify",
        "--archive",
        str(s1_out / "s1-signed.tar.gz.enc"),
        "--key-file",
        str(pass_file),
        "--restore-dir",
        str(tmp_path / "s1-restore"),
        "--allowed-signers",
        str(allowed_signers),
        "--signer-identity",
        "s1-signer",
        "--cipher",
        "openssl",
    )
    assert sig_only_v.returncode == 0, sig_only_v.stdout + sig_only_v.stderr
    assert "created_at_utc=" in sig_only_v.stdout
    assert "[NOTE]" in sig_only_v.stdout
    assert "origin authenticity" in sig_only_v.stdout
    assert "rollback resistance" in sig_only_v.stdout

    # --- S2: PY_FLUSH backslash continuation, include directive, and was_active && !was_enabled ---
    docker_and_tailscale = ["ip filter", "ip nat", "ip6 filter", "inet tailscale"]
    for tag, prior_conf, prior_enabled, expect_warn_substr in (
        (
            "backslash-continuation",
            "#!/usr/sbin/nft -f\nflush \\\nruleset\ntable inet filter {}\n",
            True,
            "flush ruleset",
        ),
        (
            "include-directive",
            '#!/usr/sbin/nft -f\ninclude "/etc/nftables.d/*.nft"\n',
            True,
            "include",
        ),
        (
            "inline-semicolon-include",
            '#!/usr/sbin/nft -f\ntable inet prior {}; include "/etc/nftables.d/*.nft"\n',
            False,
            "include",
        ),
        (
            "active-but-disabled",
            "#!/usr/sbin/nft -f\ntable inet prior_safe {}\n",
            False,
            "",
        ),
    ):
        s2_root = tmp_path / f"s2-{tag}"
        (s2_root / "etc").mkdir(parents=True)
        (s2_root / "etc" / "nftables.conf").write_text(prior_conf, encoding="utf-8")

        sim = _create_stateful_nft_systemd_sim(
            tmp_path / f"s2-sim-{tag}",
            host_root=s2_root,
            initial_tables=list(docker_and_tailscale),
            nftables_active=True,
            nftables_enabled=prior_enabled,
        )
        snap = subprocess.run(
            [
                "bash",
                "-c",
                f'source "{DEPLOY_PI / "prepare-host.sh"}" && '
                f'create_remote_access_rollback_snapshot "{s2_root}" 1 0',
            ],
            env={
                **os.environ,
                "SECURE_HOME_TEST_SNAPSHOT_NFT_STATE": "1",
                "SYSTEMCTL_BIN": str(sim["systemctl"]),
                "NFT_BIN": str(sim["nft"]),
            },
            capture_output=True,
            text=True,
            check=False,
        )
        assert snap.returncode == 0, snap.stderr
        rb_dir = Path(snap.stdout.strip())
        rb_script = rb_dir / "restore-remote-access.sh"
        # A3: rollback script explicitly documents keeping table-scoped drop-in in place
        assert "10-secure-home-table-scoped.conf" in rb_script.read_text(encoding="utf-8")

        (s2_root / "etc" / "nftables.conf").write_text("# mutated\n", encoding="utf-8")
        sim["tables_file"].write_text(
            json.dumps([*docker_and_tailscale, "inet secure_home_host"]), encoding="utf-8"
        )
        sim["nft_log"].write_text("", encoding="utf-8")
        sim["sc_log"].write_text("", encoding="utf-8")

        run_rb = subprocess.run(
            ["bash", str(rb_script)],
            env={
                **os.environ,
                "SECURE_HOME_TEST_RUN_LIVE_NFT_RESTORE": "1",
                "SYSTEMCTL_BIN": str(sim["systemctl"]),
                "NFT_BIN": str(sim["nft"]),
            },
            capture_output=True,
            text=True,
            check=False,
        )
        assert run_rb.returncode == 0, run_rb.stderr
        sc_calls = sim["sc_log"].read_text(encoding="utf-8")
        assert "stop nftables.service" not in sc_calls
        assert "disable --now nftables.service" not in sc_calls

        status_obj = json.loads((rb_dir / "rollback-status.json").read_text(encoding="utf-8"))
        tables_after = json.loads(sim["tables_file"].read_text(encoding="utf-8"))
        if expect_warn_substr:
            assert status_obj["nftables_live_action"] == "skipped_global_flush_reload"
            assert expect_warn_substr in status_obj.get("nftables_warning", "")
            assert "-f " not in sim["nft_log"].read_text(encoding="utf-8")
            assert tables_after == docker_and_tailscale
        else:
            assert status_obj["nftables_live_action"] == "reloaded_prior_active_ruleset"
            assert tables_after == [*docker_and_tailscale, "inet prior_safe"]

        if not prior_enabled:
            assert "disable nftables.service" in sc_calls
            units_after = json.loads(sim["units_file"].read_text(encoding="utf-8"))
            assert units_after["nftables.service"]["enabled"] is False

    # --- A1: verify-host-readiness.sh validates provenance lan_iface & enforces --stage match ---
    a1_root, a1_env = _build_compliant_readiness_fixture(tmp_path / "a1-ready")
    a1_prov = a1_root / "opt" / "secure-home" / "provenance.json"
    a1_orig_prov = a1_prov.read_bytes()

    # Mismatched --stage stage-a against a full-stage provenance MUST FAIL!
    stage_mismatch = _run_bash(
        DEPLOY_PI / "verify-host-readiness.sh",
        "--root",
        str(a1_root),
        "--fixture-env",
        str(a1_env),
        "--stage",
        "stage-a",
    )
    assert stage_mismatch.returncode == 1
    assert "STAGE_MISMATCH" in stage_mismatch.stdout

    # Traversal lan_iface in provenance.json MUST FAIL without traversing /sys/class/net!
    bad_prov_obj = json.loads(a1_orig_prov.decode("utf-8"))
    bad_prov_obj["lan_iface"] = "../../etc/passwd"
    a1_prov.write_text(json.dumps(bad_prov_obj, indent=2) + "\n", encoding="utf-8")
    bad_iface_ready = _run_bash(
        DEPLOY_PI / "verify-host-readiness.sh",
        "--root",
        str(a1_root),
        "--fixture-env",
        str(a1_env),
    )
    assert bad_iface_ready.returncode == 1
    assert "BAD_LAN_IFACE" in bad_iface_ready.stdout
    assert "Invalid lan_iface recorded" in bad_iface_ready.stdout
    a1_prov.write_bytes(a1_orig_prov)

    # --- A2: Rollback restores prior provenance.json so phase1->phase2 abort stays phase1 ---
    a2_root = _seed_staging_root(tmp_path / "a2-prov-rb", operator="piop")
    p1_ok = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--stage",
        "stage-a",
        "--root",
        str(a2_root),
        "--lan-subnet",
        "198.51.100.0/24",
        "--ha-firewall-phase",
        "phase1",
    )
    assert p1_ok.returncode == 0, p1_ok.stdout + p1_ok.stderr
    p1_prov_bytes = (a2_root / "opt" / "secure-home" / "provenance.json").read_bytes()
    p1_nft_bytes = (a2_root / "etc" / "nftables.conf").read_bytes()

    # Snapshot prior phase1 state, apply phase2 (mutating both nftables.conf and provenance.json),
    # then invoke post-disable verification failure rollback -> BOTH must revert to phase1!
    sim_a2 = _create_stateful_nft_systemd_sim(
        tmp_path / "a2-sim",
        host_root=a2_root,
        initial_tables=[*docker_and_tailscale, "inet secure_home_host"],
        nftables_active=True,
        nftables_enabled=True,
        rollback_timer_active=True,
    )
    snap_a2 = subprocess.run(
        [
            "bash",
            "-c",
            f'source "{DEPLOY_PI / "prepare-host.sh"}" && '
            f'create_remote_access_rollback_snapshot "{a2_root}" 1 0',
        ],
        env={
            **os.environ,
            "SECURE_HOME_TEST_SNAPSHOT_NFT_STATE": "1",
            "SYSTEMCTL_BIN": str(sim_a2["systemctl"]),
            "NFT_BIN": str(sim_a2["nft"]),
        },
        capture_output=True,
        text=True,
        check=False,
    )
    assert snap_a2.returncode == 0, snap_a2.stderr
    rb_a2_dir = Path(snap_a2.stdout.strip())

    # Simulate Phase 6 writing phase2 to both /etc/nftables.conf & /opt/secure-home/provenance.json
    p2_write = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--stage",
        "stage-a",
        "--root",
        str(a2_root),
        "--lan-subnet",
        "198.51.100.0/24",
        "--ha-firewall-phase",
        "phase2",
    )
    assert p2_write.returncode == 0, p2_write.stdout + p2_write.stderr
    assert (
        json.loads(
            (a2_root / "opt" / "secure-home" / "provenance.json").read_text(encoding="utf-8")
        )["ha_firewall_phase"]
        == "phase2"
    )

    # Now live post-disable verification fails -> rollback executes
    rb_a2 = subprocess.run(
        [
            "bash",
            "-c",
            f'source "{DEPLOY_PI / "prepare-host.sh"}" && '
            f'handle_post_disable_verification_failure "{a2_root}" 1 "{rb_a2_dir}" '
            f'"{rb_a2_dir / "restore-remote-access.sh"}" 1',
        ],
        env={
            **os.environ,
            "SECURE_HOME_TEST_RUN_LIVE_NFT_RESTORE": "1",
            "SYSTEMCTL_BIN": str(sim_a2["systemctl"]),
            "NFT_BIN": str(sim_a2["nft"]),
        },
        capture_output=True,
        text=True,
        check=False,
    )
    assert rb_a2.returncode == 0, rb_a2.stderr
    assert (a2_root / "etc" / "nftables.conf").read_bytes() == p1_nft_bytes
    assert (a2_root / "opt" / "secure-home" / "provenance.json").read_bytes() == p1_prov_bytes
    a2_status = json.loads((rb_a2_dir / "rollback-status.json").read_text(encoding="utf-8"))
    assert a2_status["provenance_action"] == "restored_original"
    assert a2_status["restored"] is True
    assert a2_status["nftables_verified"] is True

    # While provenance.incomplete.json exists, repeat --apply refuses (Finding 2 safety gate)
    blocked_a2 = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(a2_root),
        "--lan-subnet",
        "198.51.100.0/24",
    )
    assert blocked_a2.returncode == 2
    assert "INCOMPLETE_PROVENANCE" in blocked_a2.stderr

    # Once operator inspects rollback and clears provenance.incomplete.json, repeat --apply
    # without --ha-firewall-phase preserves phase1 (NOT stale phase2!)
    (a2_root / "opt" / "secure-home" / "provenance.incomplete.json").unlink()
    repeat_a2 = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(a2_root),
        "--lan-subnet",
        "198.51.100.0/24",
    )
    assert repeat_a2.returncode == 0, repeat_a2.stdout + repeat_a2.stderr
    assert "Preserving recorded ha_firewall_phase='phase1'" in repeat_a2.stdout
    assert (a2_root / "etc" / "nftables.conf").read_bytes() == p1_nft_bytes


# ---------------------------------------------------------------------------
# 9. Post-PR-#193 Corrective P0 Regressions (Findings 1, 2, 3 + Real Namespaces)
# ---------------------------------------------------------------------------


def _can_unshare_nft() -> bool:
    """Return True if real isolated Linux user+net namespace nftables works on this host."""
    if not (shutil.which("unshare") and shutil.which("nft")):
        return False
    probe = subprocess.run(
        ["unshare", "-Urn", "nft", "list", "tables"],
        capture_output=True,
        text=True,
        check=False,
    )
    return probe.returncode == 0


def _snapshot_entire_tree(root: Path) -> dict[str, tuple[str, str]]:
    """Snapshot every file & directory under root as {rel_path: (type+mode, sha256_or_dir)}."""
    snap: dict[str, tuple[str, str]] = {}
    for path in sorted(root.rglob("*")):
        rel = str(path.relative_to(root))
        st = path.lstat()
        mode = f"{st.st_mode & 0o7777:04o}"
        if path.is_dir():
            snap[rel] = (f"dir:{mode}", "")
        elif path.is_symlink():
            snap[rel] = (f"sym:{mode}", str(path.readlink()))
        else:
            snap[rel] = (f"file:{mode}", hashlib.sha256(path.read_bytes()).hexdigest())
    return snap


def _make_stage_a_live_readiness_host(tmp_path: Path, name: str, phase: str) -> tuple[Path, Path]:
    """Create a Stage A host root + fixture-env omitting NFT_RULESET so live `nft` runs."""
    r = _seed_staging_root(tmp_path / name, operator="piop")
    res = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--stage",
        "stage-a",
        "--root",
        str(r),
        "--lan-subnet",
        "198.51.100.0/24",
        "--ha-firewall-phase",
        phase,
        "--enable-memory-cgroup",
    )
    assert res.returncode == 0, res.stdout + res.stderr
    (r / "etc" / "os-release").write_text(
        'ID=debian\nVERSION_ID="13"\nVERSION_CODENAME=trixie\n', encoding="utf-8"
    )
    (r / "sys" / "fs" / "cgroup").mkdir(parents=True, exist_ok=True)
    (r / "sys" / "fs" / "cgroup" / "cgroup.controllers").write_text(
        "cpuset cpu io memory pids\n", encoding="utf-8"
    )
    (r / "var" / "log" / "journal").mkdir(parents=True, exist_ok=True)
    (r / "etc" / "resolv.conf").write_text("nameserver 192.0.2.53\n", encoding="utf-8")
    fenv = _write_fixture_env(
        tmp_path / f"{name}.env",
        {
            "UNAME_M": "aarch64",
            "UNAME_R": "6.12.47+rpt-rpi-2712",
            "DPKG_ARCH": "arm64",
            "NPROC": "4",
            "MEM_MIB": "8064",
            "DISK_FREE_GIB": "200",
            "DISK_USED_PCT": "12",
            "ROOT_MOUNT_OPTS": "rw,noatime",
            "ACTIVE_UNITS": "systemd-timesyncd.service,docker.service,nftables.service",
            "NTP_SYNC": "yes",
            "DOCKER_VERSION": "Docker version 29.7.1",
            "COMPOSE_VERSION": "Docker Compose version v5.3.1",
            "NFT_PRESENT": "yes",
            "LISTENING_PORTS": "22",
            "UNATTENDED_UPGRADES_INSTALLED": "yes",
            "PRESENT_TOOLS": "sqlite3,jq,git",
            "ETH0_STATE": "up",
            "WLAN0_STATE": "down",
        },
    )
    return r, fenv


def _run_finding3_live_readiness_matrix(
    p1_root: Path,
    p1_env: Path,
    p2_root: Path,
    p2_env: Path,
    run_with_loaded_nft: Callable[[Path | None, list[str], str], subprocess.CompletedProcess[str]],
) -> None:
    """Shared Finding 3 live readiness assertion matrix (runs in stateful & real-ns tests)."""
    p1_nft = p1_root / "etc" / "nftables.conf"
    p2_nft = p2_root / "etc" / "nftables.conf"

    # 1. Matching Phase 1 on disk + Phase 1 live -> PASS + onboarding ready!
    ok_p1 = run_with_loaded_nft(
        p1_nft,
        [
            "--root",
            str(p1_root),
            "--fixture-env",
            str(p1_env),
            "--stage",
            "stage-a",
            "--expected-ha-firewall-phase",
            "phase1",
            "--require-onboarding-ready",
        ],
        "f3-ok-p1",
    )
    assert ok_p1.returncode == 0, ok_p1.stdout + ok_p1.stderr
    assert "effective ha_firewall_phase=phase1" in ok_p1.stdout
    assert "Stage A onboarding isolation verified in live kernel" in ok_p1.stdout
    assert "separately confirm external LAN/Tailscale reachability" in ok_p1.stdout

    # 2. Matching Phase 2 on disk + Phase 2 live -> phase2 PASSES, onboarding-ready FAILS
    ok_p2 = run_with_loaded_nft(
        p2_nft,
        [
            "--root",
            str(p2_root),
            "--fixture-env",
            str(p2_env),
            "--stage",
            "stage-a",
            "--expected-ha-firewall-phase",
            "phase2",
        ],
        "f3-ok-p2",
    )
    assert ok_p2.returncode == 0, ok_p2.stdout + ok_p2.stderr
    assert "effective ha_firewall_phase=phase2" in ok_p2.stdout

    fail_p2_onboard = run_with_loaded_nft(
        p2_nft,
        [
            "--root",
            str(p2_root),
            "--fixture-env",
            str(p2_env),
            "--stage",
            "stage-a",
            "--require-onboarding-ready",
        ],
        "f3-fail-p2-onboard",
    )
    assert fail_p2_onboard.returncode == 1
    assert "ONBOARDING_NOT_READY" in fail_p2_onboard.stdout
    assert "LIVE_FIREWALL_PHASE_MISMATCH" in fail_p2_onboard.stdout

    # 3. EXACT Finding 3 repro: Phase 1 on disk + Phase 2 live -> MUST FAIL!
    mismatch_p1_p2 = run_with_loaded_nft(
        p2_nft,
        [
            "--root",
            str(p1_root),
            "--fixture-env",
            str(p1_env),
            "--stage",
            "stage-a",
            "--expected-ha-firewall-phase",
            "phase1",
            "--require-onboarding-ready",
        ],
        "f3-mismatch-p1-p2",
    )
    assert mismatch_p1_p2.returncode == 1
    assert "LIVE_FIREWALL_PHASE_MISMATCH" in mismatch_p1_p2.stdout
    assert "ONBOARDING_NOT_READY" in mismatch_p1_p2.stdout

    # 4. Reverse mismatch: Phase 2 on disk + Phase 1 live -> MUST FAIL!
    mismatch_p2_p1 = run_with_loaded_nft(
        p1_nft,
        [
            "--root",
            str(p2_root),
            "--fixture-env",
            str(p2_env),
            "--stage",
            "stage-a",
            "--expected-ha-firewall-phase",
            "phase2",
        ],
        "f3-mismatch-p2-p1",
    )
    assert mismatch_p2_p1.returncode == 1
    assert "LIVE_FIREWALL_PHASE_MISMATCH" in mismatch_p2_p1.stdout

    # 5. Provenance vs CLI --expected-ha-firewall-phase mismatch -> HA_FIREWALL_PHASE_MISMATCH
    cli_mismatch = run_with_loaded_nft(
        p1_nft,
        [
            "--root",
            str(p1_root),
            "--fixture-env",
            str(p1_env),
            "--stage",
            "stage-a",
            "--expected-ha-firewall-phase",
            "phase2",
        ],
        "f3-cli-mismatch",
    )
    assert cli_mismatch.returncode == 1
    assert "HA_FIREWALL_PHASE_MISMATCH" in cli_mismatch.stdout

    # 6. Missing live `table inet secure_home_host` -> MISSING_LIVE_TABLE
    missing_tbl = run_with_loaded_nft(
        None,
        [
            "--root",
            str(p1_root),
            "--fixture-env",
            str(p1_env),
            "--stage",
            "stage-a",
            "--require-onboarding-ready",
        ],
        "f3-missing-tbl",
    )
    assert missing_tbl.returncode == 1
    assert "MISSING_LIVE_TABLE" in missing_tbl.stdout
    assert "ONBOARDING_NOT_READY" in missing_tbl.stdout


def _run_b1_and_codex_p1_bypass_matrix(
    p1_root: Path,
    p1_env: Path,
    p2_root: Path,
    p2_env: Path,
    run_with_conf_text: Callable[[str, list[str], str], subprocess.CompletedProcess[str]],
) -> None:
    """Shared B1 + Codex P1 live firewall bypass matrix (runs in stateful & real-ns tests)."""
    p1_base = (p1_root / "etc" / "nftables.conf").read_text(encoding="utf-8")
    p2_base = (p2_root / "etc" / "nftables.conf").read_text(encoding="utf-8")
    p1_ready_args = [
        "--root",
        str(p1_root),
        "--fixture-env",
        str(p1_env),
        "--stage",
        "stage-a",
        "--expected-ha-firewall-phase",
        "phase1",
        "--require-onboarding-ready",
    ]
    p2_ready_args = [
        "--root",
        str(p2_root),
        "--fixture-env",
        str(p2_env),
        "--stage",
        "stage-a",
        "--expected-ha-firewall-phase",
        "phase2",
    ]

    # B1.1: `policy accept` spoofed by `log prefix "policy drop "` MUST FAIL
    spoofed_policy = p1_base.replace(
        "type filter hook input priority filter; policy drop;",
        'type filter hook input priority filter; policy accept;\n    log prefix "policy drop "',
        1,
    )
    res_spoof = run_with_conf_text(spoofed_policy, p1_ready_args, "b1-policy-spoof")
    assert res_spoof.returncode == 1
    assert "LIVE_FIREWALL_INVALID" in res_spoof.stdout
    assert "policy accept" in res_spoof.stdout

    # B1.2a: Blanket `iifname "eth0" counter accept` before Phase 1 drop MUST FAIL
    blanket_before_p1 = p1_base.replace(
        'iifname "lo" accept',
        'iifname "lo" accept\n    iifname "eth0" counter accept',
        1,
    )
    res_blanket = run_with_conf_text(blanket_before_p1, p1_ready_args, "b1-blanket-accept")
    assert res_blanket.returncode == 1
    assert "LIVE_FIREWALL_PHASE_MISMATCH" in res_blanket.stdout

    # B1.2b: Port ranges, sets, and `th dport 8123` before Phase 1 drop MUST FAIL
    for rtag, rule_line in (
        ("range", "tcp dport 8000-8200 counter accept"),
        ("set-range", "tcp dport { 80, 8000-8200 } counter accept"),
        ("th-dport", "th dport 8123 counter accept"),
    ):
        range_p1 = p1_base.replace(
            'iifname "lo" accept', f'iifname "lo" accept\n    {rule_line}', 1
        )
        res_range = run_with_conf_text(range_p1, p1_ready_args, f"b1-{rtag}")
        assert res_range.returncode == 1, f"{rtag} bypass MUST fail"
        assert "LIVE_FIREWALL_PHASE_MISMATCH" in res_range.stdout

    # B1.2c: `tcp dport 8123 jump allow_ha` before Phase 1 drop MUST FAIL
    jump_p1 = p1_base.replace(
        "table inet secure_home_host {",
        "table inet secure_home_host {\n  chain allow_ha {\n    accept\n  }\n",
        1,
    ).replace(
        'iifname "lo" accept',
        'iifname "lo" accept\n    tcp dport 8123 jump allow_ha',
        1,
    )
    res_jump = run_with_conf_text(jump_p1, p1_ready_args, "b1-jump-bypass")
    assert res_jump.returncode == 1
    assert "LIVE_FIREWALL_PHASE_MISMATCH" in res_jump.stdout

    # B1.2d: Phase 2 shadowed by earlier `tcp dport 8123 drop` MUST FAIL
    shadowed_p2 = p2_base.replace(
        'iifname "lo" accept',
        'iifname "lo" accept\n    tcp dport 8123 counter drop',
        1,
    )
    res_shadow = run_with_conf_text(shadowed_p2, p2_ready_args, "b1-p2-shadowed")
    assert res_shadow.returncode == 1
    assert "LIVE_FIREWALL_PHASE_MISMATCH" in res_shadow.stdout

    # B1.3: Phase 2 wrong subnet (`10.0.0.0/8`) and `0.0.0.0/0` MUST FAIL
    for stag, bad_subnet in (("wrong-subnet", "10.0.0.0/8"), ("any-subnet", "0.0.0.0/0")):
        bad_sub_p2 = p2_base.replace(
            "define LAN_SUBNET      = 198.51.100.0/24",
            f"define LAN_SUBNET      = {bad_subnet}",
            1,
        )
        res_sub = run_with_conf_text(bad_sub_p2, p2_ready_args, f"b1-p2-{stag}")
        assert res_sub.returncode == 1, f"{stag} ({bad_subnet}) MUST fail"
        assert "LIVE_FIREWALL_PHASE_MISMATCH" in res_sub.stdout

    # Codex P1 #1: Phase 2 containing `jump allow_all` + `chain allow_all { accept }` MUST FAIL
    p2_jump_all = p2_base.replace(
        "table inet secure_home_host {",
        "table inet secure_home_host {\n  chain allow_all {\n    accept\n  }\n",
        1,
    ).replace(
        'iifname "lo" accept',
        'iifname "lo" accept\n    jump allow_all',
        1,
    )
    res_p2_jump = run_with_conf_text(p2_jump_all, p2_ready_args, "codex-p1-p2-jump-allow-all")
    assert res_p2_jump.returncode == 1
    assert "LIVE_FIREWALL_PHASE_MISMATCH" in res_p2_jump.stdout

    # Codex P1 #2a: Narrowed Phase 1 drop (`ip daddr 192.0.2.1`) + trailing `counter accept` FAIL
    p1_narrow_daddr = p1_base.replace(
        'iifname != "lo" tcp dport 8123 counter drop',
        'iifname != "lo" ip daddr 192.0.2.1 tcp dport 8123 counter drop\n    counter accept',
        1,
    )
    res_narrow_daddr = run_with_conf_text(
        p1_narrow_daddr, p1_ready_args, "codex-p1-narrow-ip-daddr"
    )
    assert res_narrow_daddr.returncode == 1
    assert "LIVE_FIREWALL_PHASE_MISMATCH" in res_narrow_daddr.stdout
    assert "ONBOARDING_NOT_READY" in res_narrow_daddr.stdout

    # Codex P1 #2b: IPv4-only narrowed Phase 1 drop (`meta nfproto ipv4`) MUST FAIL
    p1_narrow_nfproto = p1_base.replace(
        'iifname != "lo" tcp dport 8123 counter drop',
        'iifname != "lo" meta nfproto ipv4 tcp dport 8123 counter drop',
        1,
    )
    res_narrow_nf = run_with_conf_text(p1_narrow_nfproto, p1_ready_args, "codex-p1-narrow-nfproto")
    assert res_narrow_nf.returncode == 1
    assert "LIVE_FIREWALL_PHASE_MISMATCH" in res_narrow_nf.stdout
    assert "ONBOARDING_NOT_READY" in res_narrow_nf.stdout

    # Codex P1 #2c: Legitimate universal Phase 1 drop followed by trailing `counter accept` FAIL
    p1_trailing_accept = p1_base.replace(
        'iifname != "lo" tcp dport 8123 counter drop',
        'iifname != "lo" tcp dport 8123 counter drop\n    counter accept',
        1,
    )
    res_trailing = run_with_conf_text(p1_trailing_accept, p1_ready_args, "codex-p1-trailing-accept")
    assert res_trailing.returncode == 1
    assert "LIVE_FIREWALL_PHASE_MISMATCH" in res_trailing.stdout
    assert "ONBOARDING_NOT_READY" in res_trailing.stdout


def test_post_pr193_finding1_rollback_stateful_and_failure_reporting(
    tmp_path: Path,
) -> None:
    """Finding 1 (unconditional stateful): atomic rollback restores prior inet secure_home_host
    and deletes previously-absent table while preserving Docker/Tailscale; any nft/sshd
    rollback or verification failure sets restored=false, records errors, and exits nonzero."""
    # --- 1a. Stateful: prior Phase 1 inet secure_home_host -> Phase 2 -> atomic restore ---
    root_1a = _seed_staging_root(tmp_path / "sim-prior-existed", operator="piop")
    p1_res = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--stage",
        "stage-a",
        "--root",
        str(root_1a),
        "--lan-subnet",
        "198.51.100.0/24",
        "--ha-firewall-phase",
        "phase1",
    )
    assert p1_res.returncode == 0, p1_res.stdout + p1_res.stderr
    p1_conf_path = tmp_path / "p1.nft"
    p1_conf_path.write_bytes((root_1a / "etc" / "nftables.conf").read_bytes())

    p2_root_render = _seed_staging_root(tmp_path / "sim-p2-render", operator="piop")
    p2_res = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--stage",
        "stage-a",
        "--root",
        str(p2_root_render),
        "--lan-subnet",
        "198.51.100.0/24",
        "--ha-firewall-phase",
        "phase2",
    )
    assert p2_res.returncode == 0, p2_res.stdout + p2_res.stderr
    p2_conf_path = tmp_path / "p2.nft"
    p2_conf_path.write_bytes((p2_root_render / "etc" / "nftables.conf").read_bytes())

    sim_1a = _create_stateful_nft_systemd_sim(
        tmp_path / "sim-1a",
        host_root=root_1a,
        initial_tables=["ip filter", "ip nat", "inet tailscale"],
        nftables_active=True,
        nftables_enabled=True,
    )
    assert (
        subprocess.run(
            [str(sim_1a["nft"]), "-f", str(p1_conf_path)], capture_output=True, check=False
        ).returncode
        == 0
    )
    snap_1a = subprocess.run(
        [
            "bash",
            "-c",
            f'source "{DEPLOY_PI / "prepare-host.sh"}" && '
            f'create_remote_access_rollback_snapshot "{root_1a}" 1 0',
        ],
        env={
            **os.environ,
            "SECURE_HOME_TEST_SNAPSHOT_NFT_STATE": "1",
            "SYSTEMCTL_BIN": str(sim_1a["systemctl"]),
            "NFT_BIN": str(sim_1a["nft"]),
        },
        capture_output=True,
        text=True,
        check=False,
    )
    assert snap_1a.returncode == 0, snap_1a.stderr
    rb_dir_1a = Path(snap_1a.stdout.strip())
    assert (rb_dir_1a / "prior-secure-home-table.existed").is_file()
    assert (rb_dir_1a / "prior-secure-home-table.nft").is_file()

    # Transition live simulator and disk to Phase 2
    (root_1a / "etc" / "nftables.conf").write_bytes(p2_conf_path.read_bytes())
    assert (
        subprocess.run(
            [str(sim_1a["nft"]), "-f", str(p2_conf_path)], capture_output=True, check=False
        ).returncode
        == 0
    )
    p2_live = subprocess.run(
        [str(sim_1a["nft"]), "list", "table", "inet", "secure_home_host"],
        capture_output=True,
        text=True,
        check=False,
    )
    assert "tcp dport 8123 ct state new" in p2_live.stdout

    # Run restore-remote-access.sh -> atomically restores Phase 1 & preserves Docker/Tailscale!
    run_1a = subprocess.run(
        ["bash", str(rb_dir_1a / "restore-remote-access.sh")],
        env={
            **os.environ,
            "SECURE_HOME_TEST_RUN_LIVE_NFT_RESTORE": "1",
            "SYSTEMCTL_BIN": str(sim_1a["systemctl"]),
            "NFT_BIN": str(sim_1a["nft"]),
        },
        capture_output=True,
        text=True,
        check=False,
    )
    assert run_1a.returncode == 0, run_1a.stdout + run_1a.stderr
    status_1a = json.loads((rb_dir_1a / "rollback-status.json").read_text(encoding="utf-8"))
    assert status_1a["restored"] is True
    assert status_1a["outcome"] == "restored"
    assert status_1a["nftables_live_action"] == "restored_prior_secure_home_table"
    assert status_1a["nftables_verified"] is True
    assert status_1a["errors"] == []
    assert status_1a["exit_code"] == 0
    assert json.loads(sim_1a["tables_file"].read_text(encoding="utf-8")) == [
        "ip filter",
        "ip nat",
        "inet tailscale",
        "inet secure_home_host",
    ]
    sh_1a_after = subprocess.run(
        [str(sim_1a["nft"]), "list", "table", "inet", "secure_home_host"],
        capture_output=True,
        text=True,
        check=False,
    ).stdout
    assert 'iifname != "lo" tcp dport 8123' in sh_1a_after
    assert "tcp dport 8123 ct state new" not in sh_1a_after
    assert (root_1a / "etc" / "nftables.conf").read_bytes() == p1_conf_path.read_bytes()

    # --- 1b. Stateful: previously absent inet secure_home_host -> Phase 1 -> restore ---
    root_1b = _seed_staging_root(tmp_path / "sim-prior-absent", operator="piop")
    sim_1b = _create_stateful_nft_systemd_sim(
        tmp_path / "sim-1b",
        host_root=root_1b,
        initial_tables=["ip filter", "ip nat", "inet tailscale"],
        nftables_active=False,
        nftables_enabled=False,
    )
    snap_1b = subprocess.run(
        [
            "bash",
            "-c",
            f'source "{DEPLOY_PI / "prepare-host.sh"}" && '
            f'create_remote_access_rollback_snapshot "{root_1b}" 1 0',
        ],
        env={
            **os.environ,
            "SECURE_HOME_TEST_SNAPSHOT_NFT_STATE": "1",
            "SYSTEMCTL_BIN": str(sim_1b["systemctl"]),
            "NFT_BIN": str(sim_1b["nft"]),
        },
        capture_output=True,
        text=True,
        check=False,
    )
    assert snap_1b.returncode == 0, snap_1b.stderr
    rb_dir_1b = Path(snap_1b.stdout.strip())
    assert (rb_dir_1b / "prior-secure-home-table.absent").is_file()
    (root_1b / "etc").mkdir(parents=True, exist_ok=True)
    (root_1b / "etc" / "nftables.conf").write_bytes(p1_conf_path.read_bytes())
    assert (
        subprocess.run(
            [str(sim_1b["nft"]), "-f", str(p1_conf_path)], capture_output=True, check=False
        ).returncode
        == 0
    )
    run_1b = subprocess.run(
        ["bash", str(rb_dir_1b / "restore-remote-access.sh")],
        env={
            **os.environ,
            "SECURE_HOME_TEST_RUN_LIVE_NFT_RESTORE": "1",
            "SYSTEMCTL_BIN": str(sim_1b["systemctl"]),
            "NFT_BIN": str(sim_1b["nft"]),
        },
        capture_output=True,
        text=True,
        check=False,
    )
    assert run_1b.returncode == 0, run_1b.stdout + run_1b.stderr
    status_1b = json.loads((rb_dir_1b / "rollback-status.json").read_text(encoding="utf-8"))
    assert status_1b["restored"] is True
    assert status_1b["outcome"] == "restored"
    assert status_1b["nftables_live_action"] == "deleted_secure_home_table_only"
    assert status_1b["nftables_verified"] is True
    assert status_1b["errors"] == []
    assert json.loads(sim_1b["tables_file"].read_text(encoding="utf-8")) == [
        "ip filter",
        "ip nat",
        "inet tailscale",
    ]

    # --- 1c-i. Stateful: corrupted prior-secure-home-table.nft fails closed! ---
    (rb_dir_1a / "prior-secure-home-table.nft").write_text(
        "table inet secure_home_host { broken syntax !!!\n", encoding="utf-8"
    )
    corrupt_run = subprocess.run(
        ["bash", str(rb_dir_1a / "restore-remote-access.sh")],
        env={
            **os.environ,
            "NFT_BIN": str(sim_1a["nft"]),
            "SYSTEMCTL_BIN": str(sim_1a["systemctl"]),
            "SECURE_HOME_TEST_RUN_LIVE_NFT_RESTORE": "1",
        },
        capture_output=True,
        text=True,
        check=False,
    )
    assert corrupt_run.returncode != 0
    st_corrupt = json.loads((rb_dir_1a / "rollback-status.json").read_text(encoding="utf-8"))
    assert st_corrupt["restored"] is False
    assert st_corrupt["outcome"] == "partial"
    assert st_corrupt["nftables_live_action"] == "failed_prior_secure_home_table_restore"
    assert st_corrupt["nftables_verified"] is False
    assert st_corrupt["exit_code"] != 0
    assert any("nft -c -f" in e for e in st_corrupt["errors"])

    # --- 1c-ii. Exact Repro 1: failing nft -f prior reload MUST NOT return restored=true ---
    r_fail_reload = tmp_path / "fail-reload-root"
    (r_fail_reload / "etc").mkdir(parents=True)
    (r_fail_reload / "etc" / "nftables.conf").write_text(
        "#!/usr/sbin/nft -f\ntable inet prior_broken { INVALID_NFT_SYNTAX }\n",
        encoding="utf-8",
    )
    sim_fail = _create_stateful_nft_systemd_sim(
        tmp_path / "sim-fail-reload",
        host_root=r_fail_reload,
        initial_tables=["ip filter", "inet tailscale"],
        nftables_active=True,
        nftables_enabled=True,
    )
    snap_fail = subprocess.run(
        [
            "bash",
            "-c",
            f'source "{DEPLOY_PI / "prepare-host.sh"}" && '
            f'create_remote_access_rollback_snapshot "{r_fail_reload}" 1 0',
        ],
        env={
            **os.environ,
            "SECURE_HOME_TEST_SNAPSHOT_NFT_STATE": "1",
            "SYSTEMCTL_BIN": str(sim_fail["systemctl"]),
            "NFT_BIN": str(sim_fail["nft"]),
        },
        capture_output=True,
        text=True,
        check=False,
    )
    assert snap_fail.returncode == 0, snap_fail.stderr
    rb_fail_dir = Path(snap_fail.stdout.strip())
    sim_fail["tables_file"].write_text(
        json.dumps(["ip filter", "inet tailscale", "inet secure_home_host"]), encoding="utf-8"
    )
    run_fail_reload = subprocess.run(
        ["bash", str(rb_fail_dir / "restore-remote-access.sh")],
        env={
            **os.environ,
            "SECURE_HOME_TEST_RUN_LIVE_NFT_RESTORE": "1",
            "SYSTEMCTL_BIN": str(sim_fail["systemctl"]),
            "NFT_BIN": str(sim_fail["nft"]),
        },
        capture_output=True,
        text=True,
        check=False,
    )
    assert run_fail_reload.returncode != 0
    st_fail_reload = json.loads((rb_fail_dir / "rollback-status.json").read_text(encoding="utf-8"))
    assert st_fail_reload["restored"] is False
    assert st_fail_reload["outcome"] == "partial"
    assert st_fail_reload["nftables_live_action"] == "failed_prior_active_ruleset_reload"
    assert st_fail_reload["nftables_verified"] is False
    assert st_fail_reload["exit_code"] != 0
    assert len(st_fail_reload["errors"]) >= 1

    # --- 1c-iii & iv. Failing `nft delete table` AND lying `nft delete` post-verify failure ---
    sc_stub_inactive = tmp_path / "sc-inactive"
    sc_stub_inactive.write_text(
        '#!/usr/bin/env bash\ncase "$1" in is-active|is-enabled) exit 3 ;; *) exit 0 ;; esac\n',
        encoding="utf-8",
    )
    sc_stub_inactive.chmod(0o755)
    for fail_mode in ("delete_fails", "delete_lies"):
        r_del = tmp_path / f"fail-{fail_mode}"
        (r_del / "etc").mkdir(parents=True)
        (r_del / "etc" / "nftables.conf").write_text("# empty\n", encoding="utf-8")
        stub_nft_del = tmp_path / f"nft-{fail_mode}"
        del_body = (
            'echo "Error: netlink EBUSY" >&2; exit 1' if fail_mode == "delete_fails" else "exit 0"
        )
        stub_nft_del.write_text(
            "#!/usr/bin/env bash\n"
            'if [ "$1" = "list" ] && [ "$2" = "tables" ]; then\n'
            '  echo "table ip filter"\n'
            '  echo "table inet secure_home_host"\n'
            "  exit 0\n"
            "fi\n"
            'if [ "$1" = "delete" ]; then\n'
            f"  {del_body}\n"
            "fi\n"
            "exit 1\n",
            encoding="utf-8",
        )
        stub_nft_del.chmod(0o755)

        rb_del_snap = subprocess.run(
            [
                "bash",
                "-c",
                f'source "{DEPLOY_PI / "prepare-host.sh"}" && '
                f'create_remote_access_rollback_snapshot "{r_del}" 1 0',
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        assert rb_del_snap.returncode == 0, rb_del_snap.stderr
        rb_del_dir = Path(rb_del_snap.stdout.strip())
        (rb_del_dir / "prior-secure-home-table.absent").write_text("", encoding="utf-8")

        res_del = subprocess.run(
            ["bash", str(rb_del_dir / "restore-remote-access.sh")],
            env={
                **os.environ,
                "SECURE_HOME_TEST_RUN_LIVE_NFT_RESTORE": "1",
                "NFT_BIN": str(stub_nft_del),
                "SYSTEMCTL_BIN": str(sc_stub_inactive),
            },
            capture_output=True,
            text=True,
            check=False,
        )
        assert res_del.returncode != 0, f"{fail_mode} MUST exit nonzero"
        st_del = json.loads((rb_del_dir / "rollback-status.json").read_text(encoding="utf-8"))
        assert st_del["restored"] is False
        assert st_del["nftables_live_action"] == "failed_delete_secure_home_table"
        assert st_del["nftables_verified"] is False
        assert st_del["exit_code"] != 0
        assert len(st_del["errors"]) >= 1

    # --- 1c-v. Un-reloadable flush ruleset declaring inet secure_home_host -> partial/false ---
    r_flush_sh = tmp_path / "flush-with-sh"
    (r_flush_sh / "etc").mkdir(parents=True)
    (r_flush_sh / "etc" / "nftables.conf").write_text(
        "#!/usr/sbin/nft -f\nflush ruleset\ntable inet secure_home_host {}\n",
        encoding="utf-8",
    )
    sim_flush_sh = _create_stateful_nft_systemd_sim(
        tmp_path / "sim-flush-sh",
        host_root=r_flush_sh,
        initial_tables=["ip filter", "inet tailscale"],
        nftables_active=True,
        nftables_enabled=True,
    )
    snap_fsh = subprocess.run(
        [
            "bash",
            "-c",
            f'source "{DEPLOY_PI / "prepare-host.sh"}" && '
            f'create_remote_access_rollback_snapshot "{r_flush_sh}" 1 0',
        ],
        env={
            **os.environ,
            "SECURE_HOME_TEST_SNAPSHOT_NFT_STATE": "1",
            "SYSTEMCTL_BIN": str(sim_flush_sh["systemctl"]),
            "NFT_BIN": str(sim_flush_sh["nft"]),
        },
        capture_output=True,
        text=True,
        check=False,
    )
    assert snap_fsh.returncode == 0, snap_fsh.stderr
    rb_fsh_dir = Path(snap_fsh.stdout.strip())
    sim_flush_sh["tables_file"].write_text(
        json.dumps(["ip filter", "inet tailscale", "inet secure_home_host"]), encoding="utf-8"
    )
    run_fsh = subprocess.run(
        ["bash", str(rb_fsh_dir / "restore-remote-access.sh")],
        env={
            **os.environ,
            "SECURE_HOME_TEST_RUN_LIVE_NFT_RESTORE": "1",
            "SYSTEMCTL_BIN": str(sim_flush_sh["systemctl"]),
            "NFT_BIN": str(sim_flush_sh["nft"]),
        },
        capture_output=True,
        text=True,
        check=False,
    )
    assert run_fsh.returncode != 0
    st_fsh = json.loads((rb_fsh_dir / "rollback-status.json").read_text(encoding="utf-8"))
    assert st_fsh["restored"] is False
    assert st_fsh["outcome"] == "partial"
    assert st_fsh["nftables_live_action"] == "skipped_global_flush_reload"
    assert st_fsh["nftables_verified"] is False
    assert json.loads(sim_flush_sh["tables_file"].read_text(encoding="utf-8")) == [
        "ip filter",
        "inet tailscale",
    ]

    # --- 1c-vi. Failed sshd -t on rollback sets restored=false and exits nonzero ---
    r_ssh = tmp_path / "fail-sshd-rb"
    (r_ssh / "etc" / "ssh" / "sshd_config.d").mkdir(parents=True)
    (r_ssh / "etc" / "ssh" / "sshd_config.d" / "00-secure-home-hardening.conf").write_text(
        "BadDirective nope\n", encoding="utf-8"
    )
    bad_sshd = tmp_path / "bad-sshd"
    bad_sshd.write_text(
        "#!/usr/bin/env bash\necho 'Bad configuration option: BadDirective' >&2\nexit 255\n",
        encoding="utf-8",
    )
    bad_sshd.chmod(0o755)
    sc_stub_active = tmp_path / "sc-active-enabled"
    sc_stub_active.write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
    sc_stub_active.chmod(0o755)
    snap_ssh = subprocess.run(
        [
            "bash",
            "-c",
            f'source "{DEPLOY_PI / "prepare-host.sh"}" && '
            f'create_remote_access_rollback_snapshot "{r_ssh}" 1 1',
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert snap_ssh.returncode == 0, snap_ssh.stderr
    rb_ssh_dir = Path(snap_ssh.stdout.strip())
    run_bad_ssh = subprocess.run(
        ["bash", str(rb_ssh_dir / "restore-remote-access.sh")],
        env={
            **os.environ,
            "SECURE_HOME_TEST_RUN_LIVE_SSH_RESTORE": "1",
            "SSHD_BIN": str(bad_sshd),
            "SYSTEMCTL_BIN": str(sc_stub_active),
        },
        capture_output=True,
        text=True,
        check=False,
    )
    assert run_bad_ssh.returncode != 0
    st_ssh = json.loads((rb_ssh_dir / "rollback-status.json").read_text(encoding="utf-8"))
    assert st_ssh["restored"] is False
    assert st_ssh["sshd_live_action"] == "failed_validation"
    assert any("sshd -t" in e for e in st_ssh["errors"])


def test_post_pr193_finding2_damaged_provenance_preserves_stage_a_isolation(
    tmp_path: Path,
) -> None:
    """Finding 2: Damaged/corrupt/invalid/incomplete provenance on a Stage A host MUST
    refuse (exit 2) with ZERO host mutation and ZERO Stage B resources; check-drift &
    verify-host-readiness reject invalid stage/phase; explicit --confirm-provenance-recovery
    recovers Stage A cleanly; supported legacy provenance is cleanly distinguished."""
    root = _seed_staging_root(tmp_path / "stage-a-damaged", operator="piop")
    net_dir = root / "sys" / "class" / "net"
    (net_dir / "end0").mkdir(parents=True)
    (net_dir / "end0" / "operstate").write_text("up\n", encoding="utf-8")
    (net_dir / "wlan0").mkdir(parents=True)
    (net_dir / "wlan0" / "operstate").write_text("down\n", encoding="utf-8")

    # Seed valid Stage A Phase 1 host
    init_res = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--stage",
        "stage-a",
        "--root",
        str(root),
        "--lan-subnet",
        "198.51.100.0/24",
        "--lan-iface",
        "end0",
        "--ha-firewall-phase",
        "phase1",
        "--enable-memory-cgroup",
    )
    assert init_res.returncode == 0, init_res.stdout + init_res.stderr

    # Seed minimal readiness files so verify-host-readiness can also be checked against damaged prov
    (root / "etc" / "os-release").write_text(
        'ID=debian\nVERSION_ID="13"\nVERSION_CODENAME=trixie\n', encoding="utf-8"
    )
    (root / "sys" / "fs" / "cgroup").mkdir(parents=True, exist_ok=True)
    (root / "sys" / "fs" / "cgroup" / "cgroup.controllers").write_text(
        "cpuset cpu io memory pids\n", encoding="utf-8"
    )
    (root / "var" / "log" / "journal").mkdir(parents=True, exist_ok=True)
    (root / "etc" / "resolv.conf").write_text("nameserver 192.0.2.53\n", encoding="utf-8")
    ready_env = _write_fixture_env(
        tmp_path / "stage-a-ready.env",
        {
            "UNAME_M": "aarch64",
            "UNAME_R": "6.12.47+rpt-rpi-2712",
            "DPKG_ARCH": "arm64",
            "NPROC": "4",
            "MEM_MIB": "8064",
            "DISK_FREE_GIB": "200",
            "DISK_USED_PCT": "12",
            "ROOT_MOUNT_OPTS": "rw,noatime",
            "ACTIVE_UNITS": "systemd-timesyncd.service,docker.service,nftables.service",
            "NTP_SYNC": "yes",
            "DOCKER_VERSION": "Docker version 29.7.1",
            "COMPOSE_VERSION": "Docker Compose version v5.3.1",
            "NFT_PRESENT": "yes",
            "NFT_RULESET": (
                "table inet secure_home_host { "
                "chain input { type filter hook input priority filter; policy drop; "
                'iifname != "lo" tcp dport 8123 counter packets 0 bytes 0 drop; } '
                "chain docker_user_guard { type filter hook forward priority filter - 5; } }"
            ),
            "LISTENING_PORTS": "22",
            "UNATTENDED_UPGRADES_INSTALLED": "yes",
            "PRESENT_TOOLS": "sqlite3,jq,git",
        },
    )

    prov_path = root / "opt" / "secure-home" / "provenance.json"
    inc_path = root / "opt" / "secure-home" / "provenance.incomplete.json"
    valid_prov_obj = json.loads(prov_path.read_text(encoding="utf-8"))
    valid_prov_bytes = prov_path.read_bytes()

    stage_b_paths = (
        root / "var" / "lib" / "secure-home" / "openfga",
        root / "var" / "lib" / "secure-home" / "audit-buffer",
        root / "run" / "secure-home",
        root / "run" / "secure-home" / "secrets",
        root / "etc" / "tmpfiles.d" / "secure-home.conf",
        root / "etc" / "systemd" / "system" / r"run-secure\x2dhome-secrets.mount",
    )

    damaged_cases: list[tuple[str, str | None, bool, str]] = [
        ("corrupt-truncated", "{corrupt-truncated", False, "DAMAGED_PROVENANCE"),
        ("empty-file", "", False, "DAMAGED_PROVENANCE"),
        ("non-object-array", "[]\n", False, "DAMAGED_PROVENANCE"),
        (
            "missing-core-fields",
            json.dumps({"schema_version": "1.0.0"}),
            False,
            "DAMAGED_PROVENANCE",
        ),
        (
            "invalid-stage-bogus",
            json.dumps({**valid_prov_obj, "stage": "bogus"}),
            False,
            "INVALID_STAGE",
        ),
        (
            "invalid-stage-null",
            json.dumps({**valid_prov_obj, "stage": None}),
            False,
            "INVALID_STAGE",
        ),
        (
            "invalid-stage-empty",
            json.dumps({**valid_prov_obj, "stage": ""}),
            False,
            "INVALID_STAGE",
        ),
        (
            "invalid-ha-phase-phase9",
            json.dumps({**valid_prov_obj, "ha_firewall_phase": "phase9"}),
            False,
            "INVALID_HA_FIREWALL_PHASE",
        ),
        (
            "invalid-ha-phase-null",
            json.dumps({**valid_prov_obj, "ha_firewall_phase": None}),
            False,
            "INVALID_HA_FIREWALL_PHASE",
        ),
        (
            "partial-schema-no-phase",
            json.dumps({k: v for k, v in valid_prov_obj.items() if k != "ha_firewall_phase"}),
            False,
            "DAMAGED_PROVENANCE",
        ),
        ("incomplete-with-valid-prov", None, True, "INCOMPLETE_PROVENANCE"),
        ("incomplete-without-prov", "__DELETE__", True, "INCOMPLETE_PROVENANCE"),
    ]

    for tag, prov_payload, create_inc, expected_code in damaged_cases:
        if prov_payload == "__DELETE__":
            prov_path.unlink(missing_ok=True)
        elif prov_payload is None:
            prov_path.write_bytes(valid_prov_bytes)
        else:
            prov_path.write_text(prov_payload, encoding="utf-8")

        if create_inc:
            inc_path.write_text('{"status":"FAILED_INCOMPLETE"}\n', encoding="utf-8")
        else:
            inc_path.unlink(missing_ok=True)

        snap_before = _snapshot_entire_tree(root)

        # 1. Repeat --apply without --stage / recovery MUST refuse (exit 2) with ZERO mutation!
        refused = _run_bash(
            DEPLOY_PI / "prepare-host.sh",
            "--apply",
            "--root",
            str(root),
            "--lan-subnet",
            "198.51.100.0/24",
            "--lan-iface",
            "end0",
        )
        assert refused.returncode == 2, (
            f"{tag}: expected exit 2, got {refused.returncode}: {refused.stdout}{refused.stderr}"
        )
        assert expected_code in refused.stderr, (
            f"{tag}: missing {expected_code} in {refused.stderr}"
        )
        assert "--confirm-provenance-recovery" in refused.stderr
        assert _snapshot_entire_tree(root) == snap_before, f"{tag}: host mutated on refusal!"
        for sbp in stage_b_paths:
            assert not sbp.exists(), f"{tag}: Stage B path leaked: {sbp}"

        # 2. --confirm-provenance-recovery without explicit --stage or --ha-firewall-phase refuses!
        bad_rec = _run_bash(
            DEPLOY_PI / "prepare-host.sh",
            "--apply",
            "--root",
            str(root),
            "--lan-subnet",
            "198.51.100.0/24",
            "--lan-iface",
            "end0",
            "--stage",
            "stage-a",
            "--confirm-provenance-recovery",
        )
        assert bad_rec.returncode == 2
        assert _snapshot_entire_tree(root) == snap_before

        # 3. check-drift.sh and verify-host-readiness.sh BOTH fail closed (exit 1)!
        drift_bad = _run_bash(DEPLOY_PI / "check-drift.sh", "--root", str(root), "--json")
        assert drift_bad.returncode == 1, f"{tag}: check-drift.sh MUST fail closed"
        assert json.loads(drift_bad.stdout)["overall"] == "DRIFT_DETECTED"

        ready_bad = _run_bash(
            DEPLOY_PI / "verify-host-readiness.sh",
            "--root",
            str(root),
            "--fixture-env",
            str(ready_env),
        )
        assert ready_bad.returncode == 1, f"{tag}: verify-host-readiness.sh MUST fail closed"

    # Explicit recovery with --confirm-provenance-recovery + --stage + --ha-firewall-phase
    # recovers Stage A cleanly from corrupt provenance + incomplete marker (zero Stage B leakage).
    prov_path.write_text("{corrupt-truncated", encoding="utf-8")
    inc_path.write_text('{"status":"FAILED_INCOMPLETE"}\n', encoding="utf-8")
    recovered = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(root),
        "--stage",
        "stage-a",
        "--ha-firewall-phase",
        "phase1",
        "--lan-iface",
        "end0",
        "--lan-subnet",
        "198.51.100.0/24",
        "--confirm-provenance-recovery",
    )
    assert recovered.returncode == 0, recovered.stdout + recovered.stderr
    assert not inc_path.exists(), (
        "provenance.incomplete.json must be cleared after confirmed recovery"
    )
    for sbp in stage_b_paths:
        assert not sbp.exists(), f"Stage B path must not exist after Stage A recovery: {sbp}"
    rec_prov = json.loads(prov_path.read_text(encoding="utf-8"))
    assert rec_prov["stage"] == "stage-a"
    assert rec_prov["ha_firewall_phase"] == "phase1"
    assert rec_prov["lan_iface"] == "end0"

    # Subsequent repeat --apply without --stage / --ha-firewall-phase retains full idempotency!
    repeat_ok = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(root),
        "--lan-subnet",
        "198.51.100.0/24",
    )
    assert repeat_ok.returncode == 0, repeat_ok.stdout + repeat_ok.stderr
    assert "Preserving recorded stage='stage-a'" in repeat_ok.stdout
    assert "Preserving recorded ha_firewall_phase='phase1'" in repeat_ok.stdout
    assert "[UNCHANGED] provenance /opt/secure-home/provenance.json" in repeat_ok.stdout
    for sbp in stage_b_paths:
        assert not sbp.exists()

    # Supported legacy pre-PR-#193 provenance.json (full host with Stage B entries, no stage/phase)
    legacy_root = _seed_staging_root(tmp_path / "legacy-full-root", operator="piop")
    leg_init = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(legacy_root),
        "--lan-subnet",
        "198.51.100.0/24",
        "--uid",
        "65532",
        "--gid",
        "65532",
    )
    assert leg_init.returncode == 0, leg_init.stdout + leg_init.stderr
    leg_prov_path = legacy_root / "opt" / "secure-home" / "provenance.json"
    leg_obj = json.loads(leg_prov_path.read_text(encoding="utf-8"))
    for new_key in ("stage", "ha_firewall_phase", "lan_iface", "tailscale_iface"):
        leg_obj.pop(new_key, None)
    for fentry in leg_obj["files"]:
        for fk in ("ha_firewall_phase", "lan_iface", "tailscale_iface"):
            fentry.pop(fk, None)
    leg_prov_path.write_text(json.dumps(leg_obj, indent=2) + "\n", encoding="utf-8")

    # Legacy full record passes check-drift and upgrades cleanly on repeat --apply
    leg_drift = _run_bash(DEPLOY_PI / "check-drift.sh", "--root", str(legacy_root), "--json")
    assert leg_drift.returncode == 0, leg_drift.stdout + leg_drift.stderr
    leg_upgrade = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(legacy_root),
        "--lan-subnet",
        "198.51.100.0/24",
        "--uid",
        "65532",
        "--gid",
        "65532",
    )
    assert leg_upgrade.returncode == 0, leg_upgrade.stdout + leg_upgrade.stderr
    assert "legacy pre-stage provenance.json" in leg_upgrade.stdout
    upgraded_obj = json.loads(leg_prov_path.read_text(encoding="utf-8"))
    assert upgraded_obj["stage"] == "full"
    assert upgraded_obj["ha_firewall_phase"] == "none"

    # Ambiguous legacy record (no stage/phase AND missing Stage B entries) refuses without --stage!
    ambig_obj = json.loads(leg_prov_path.read_text(encoding="utf-8"))
    for k in ("stage", "ha_firewall_phase", "lan_iface", "tailscale_iface"):
        ambig_obj.pop(k, None)
    ambig_obj["files"] = [
        f
        for f in ambig_obj["files"]
        if f["id"] not in ("tmpfiles-secure-home", "systemd-secrets-mount")
    ]
    leg_prov_path.write_text(json.dumps(ambig_obj, indent=2) + "\n", encoding="utf-8")
    ambig_refuse = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--root",
        str(legacy_root),
        "--lan-subnet",
        "198.51.100.0/24",
    )
    assert ambig_refuse.returncode == 2
    assert "AMBIGUOUS_LEGACY_PROVENANCE" in ambig_refuse.stderr


def test_post_pr193_finding3_live_firewall_readiness_stateful(tmp_path: Path) -> None:
    """Finding 3 (unconditional stateful): verify-host-readiness.sh inspects live
    `table inet secure_home_host` via stateful NFT_BIN, catches disk-vs-kernel phase
    mismatches, missing table, unavailable inspection, enforces --expected-ha-firewall-phase
    & --require-onboarding-ready, and keeps check-drift.sh strictly on-disk."""
    p1_root, p1_env = _make_stage_a_live_readiness_host(tmp_path, "f3-sim-p1", "phase1")
    p2_root, p2_env = _make_stage_a_live_readiness_host(tmp_path, "f3-sim-p2", "phase2")

    def _run_stateful(
        load_nft: Path | None, ready_args: list[str], tag: str
    ) -> subprocess.CompletedProcess[str]:
        sim = _create_stateful_nft_systemd_sim(
            tmp_path / f"sim-{tag}",
            host_root=p1_root,
            initial_tables=["ip filter", "ip nat", "inet tailscale"],
            nftables_active=True,
            nftables_enabled=True,
        )
        if load_nft is not None:
            load_res = subprocess.run(
                [str(sim["nft"]), "-f", str(load_nft)],
                capture_output=True,
                text=True,
                check=False,
            )
            assert load_res.returncode == 0, load_res.stderr
        return _run_bash(
            DEPLOY_PI / "verify-host-readiness.sh",
            *ready_args,
            env_extra={"NFT_BIN": str(sim["nft"])},
        )

    _run_finding3_live_readiness_matrix(p1_root, p1_env, p2_root, p2_env, _run_stateful)

    # 7. Unavailable live inspection (missing binary & EPERM stub) -> LIVE_INSPECTION_UNAVAILABLE
    no_nft = _run_bash(
        DEPLOY_PI / "verify-host-readiness.sh",
        "--root",
        str(p1_root),
        "--fixture-env",
        str(p1_env),
        "--stage",
        "stage-a",
        "--require-onboarding-ready",
        env_extra={"NFT_BIN": str(tmp_path / "no-such-nft")},
    )
    assert no_nft.returncode == 1
    assert "LIVE_INSPECTION_UNAVAILABLE" in no_nft.stdout
    assert "ONBOARDING_NOT_READY" in no_nft.stdout

    eperm_nft = tmp_path / "eperm-nft"
    eperm_nft.write_text(
        "#!/usr/bin/env bash\necho 'Operation not permitted (you must be root)' >&2\nexit 1\n",
        encoding="utf-8",
    )
    eperm_nft.chmod(0o755)
    eperm_res = _run_bash(
        DEPLOY_PI / "verify-host-readiness.sh",
        "--root",
        str(p1_root),
        "--fixture-env",
        str(p1_env),
        "--stage",
        "stage-a",
        "--require-onboarding-ready",
        env_extra={"NFT_BIN": str(eperm_nft)},
    )
    assert eperm_res.returncode == 1
    assert "LIVE_INSPECTION_UNAVAILABLE" in eperm_res.stdout
    assert "ONBOARDING_NOT_READY" in eperm_res.stdout

    # 8. check-drift.sh remains strictly on-disk configuration drift (zero live nft calls!)
    drift_only = _run_bash(
        DEPLOY_PI / "check-drift.sh",
        "--root",
        str(p1_root),
        "--stage",
        "stage-a",
        "--json",
        env_extra={"NFT_BIN": str(tmp_path / "no-such-nft")},
    )
    assert drift_only.returncode == 0, drift_only.stdout + drift_only.stderr
    assert json.loads(drift_only.stdout)["overall"] == "COMPLIANT"


def test_adversarial_review_b1_s1_s2_a1_a2_and_codex_p1_stateful(tmp_path: Path) -> None:
    """Adversarial review & Codex P1 regressions (unconditional stateful on every CI runner)."""
    p1_root, p1_env = _make_stage_a_live_readiness_host(tmp_path, "adv-sim-p1", "phase1")
    p2_root, p2_env = _make_stage_a_live_readiness_host(tmp_path, "adv-sim-p2", "phase2")
    p1_base = (p1_root / "etc" / "nftables.conf").read_text(encoding="utf-8")

    def _run_stateful_conf(
        live_conf_text: str, ready_args: list[str], tag: str
    ) -> subprocess.CompletedProcess[str]:
        conf_file = tmp_path / f"sim-live-{tag}.nft"
        conf_file.write_text(live_conf_text, encoding="utf-8")
        sim = _create_stateful_nft_systemd_sim(
            tmp_path / f"sim-adv-{tag}",
            host_root=p1_root,
            initial_tables=["ip filter", "ip nat", "inet tailscale"],
            nftables_active=True,
            nftables_enabled=True,
        )
        load_res = subprocess.run(
            [str(sim["nft"]), "-f", str(conf_file)],
            capture_output=True,
            text=True,
            check=False,
        )
        assert load_res.returncode == 0, f"{tag}: {load_res.stderr}"
        return _run_bash(
            DEPLOY_PI / "verify-host-readiness.sh",
            *ready_args,
            env_extra={"NFT_BIN": str(sim["nft"])},
        )

    # All B1 + Codex P1 live firewall bypasses run unconditionally!
    _run_b1_and_codex_p1_bypass_matrix(p1_root, p1_env, p2_root, p2_env, _run_stateful_conf)

    # --- S1.1: PY_FLUSH catches `comment "foo # bar"; }; }; flush ruleset` (preserves Docker!) ---
    s1_root = _seed_staging_root(tmp_path / "s1-sim-quoted-hash", operator="piop")
    (s1_root / "etc").mkdir(parents=True)
    tricky_flush = (
        "#!/usr/sbin/nft -f\n"
        "table inet prior { chain input { "
        'tcp dport 22 accept comment "foo # bar"; }; }; flush ruleset\n'
    )
    (s1_root / "etc" / "nftables.conf").write_text(tricky_flush, encoding="utf-8")
    sim_s1 = _create_stateful_nft_systemd_sim(
        tmp_path / "sim-s1-quoted-hash",
        host_root=s1_root,
        initial_tables=["ip filter", "ip nat", "inet tailscale"],
        nftables_active=True,
        nftables_enabled=True,
    )
    s1_snap = subprocess.run(
        [
            "bash",
            "-c",
            f'source "{DEPLOY_PI / "prepare-host.sh"}" && '
            f'create_remote_access_rollback_snapshot "{s1_root}" 1 0',
        ],
        env={
            **os.environ,
            "SECURE_HOME_TEST_SNAPSHOT_NFT_STATE": "1",
            "SYSTEMCTL_BIN": str(sim_s1["systemctl"]),
            "NFT_BIN": str(sim_s1["nft"]),
        },
        capture_output=True,
        text=True,
        check=False,
    )
    assert s1_snap.returncode == 0, s1_snap.stderr
    s1_rb_dir = Path(s1_snap.stdout.strip())
    assert (
        subprocess.run(
            [str(sim_s1["nft"]), "-f", str(p1_root / "etc" / "nftables.conf")],
            capture_output=True,
            check=False,
        ).returncode
        == 0
    )
    s1_run = subprocess.run(
        ["bash", str(s1_rb_dir / "restore-remote-access.sh")],
        env={
            **os.environ,
            "SECURE_HOME_TEST_RUN_LIVE_NFT_RESTORE": "1",
            "SYSTEMCTL_BIN": str(sim_s1["systemctl"]),
            "NFT_BIN": str(sim_s1["nft"]),
        },
        capture_output=True,
        text=True,
        check=False,
    )
    assert s1_run.returncode == 0, s1_run.stdout + s1_run.stderr
    s1_status = json.loads((s1_rb_dir / "rollback-status.json").read_text(encoding="utf-8"))
    assert s1_status["nftables_live_action"] == "skipped_global_flush_reload"
    assert s1_status["restored"] is True
    assert s1_status["nftables_verified"] is True
    assert json.loads(sim_s1["tables_file"].read_text(encoding="utf-8")) == [
        "ip filter",
        "ip nat",
        "inet tailscale",
    ]

    # --- S1.2: PY_SNAP_SAFE allows valid `comment "do not flush ruleset"` cleanly ---
    s1_snap_root = _seed_staging_root(tmp_path / "s1-sim-snap-comment", operator="piop")
    (s1_snap_root / "etc").mkdir(parents=True)
    p1_commented = p1_base.replace(
        'comment "SSH from local household LAN"',
        'comment "do not flush ruleset"',
        1,
    )
    p1_commented_file = tmp_path / "sim-p1-commented.nft"
    p1_commented_file.write_text(p1_commented, encoding="utf-8")
    (s1_snap_root / "etc" / "nftables.conf").write_text(p1_commented, encoding="utf-8")
    sim_snap = _create_stateful_nft_systemd_sim(
        tmp_path / "sim-s1-snap",
        host_root=s1_snap_root,
        initial_tables=["ip filter", "inet tailscale"],
        nftables_active=True,
        nftables_enabled=True,
    )
    assert (
        subprocess.run(
            [str(sim_snap["nft"]), "-f", str(p1_commented_file)],
            capture_output=True,
            check=False,
        ).returncode
        == 0
    )
    s1_snap_create = subprocess.run(
        [
            "bash",
            "-c",
            f'source "{DEPLOY_PI / "prepare-host.sh"}" && '
            f'create_remote_access_rollback_snapshot "{s1_snap_root}" 1 0',
        ],
        env={
            **os.environ,
            "SECURE_HOME_TEST_SNAPSHOT_NFT_STATE": "1",
            "SYSTEMCTL_BIN": str(sim_snap["systemctl"]),
            "NFT_BIN": str(sim_snap["nft"]),
        },
        capture_output=True,
        text=True,
        check=False,
    )
    assert s1_snap_create.returncode == 0, s1_snap_create.stderr
    s1_snap_dir = Path(s1_snap_create.stdout.strip())
    assert (
        subprocess.run(
            [str(sim_snap["nft"]), "-f", str(p2_root / "etc" / "nftables.conf")],
            capture_output=True,
            check=False,
        ).returncode
        == 0
    )
    s1_snap_run = subprocess.run(
        ["bash", str(s1_snap_dir / "restore-remote-access.sh")],
        env={
            **os.environ,
            "SECURE_HOME_TEST_RUN_LIVE_NFT_RESTORE": "1",
            "SYSTEMCTL_BIN": str(sim_snap["systemctl"]),
            "NFT_BIN": str(sim_snap["nft"]),
        },
        capture_output=True,
        text=True,
        check=False,
    )
    assert s1_snap_run.returncode == 0, s1_snap_run.stdout + s1_snap_run.stderr
    s1_snap_status = json.loads((s1_snap_dir / "rollback-status.json").read_text(encoding="utf-8"))
    assert s1_snap_status["restored"] is True
    assert s1_snap_status["nftables_live_action"] == "restored_prior_secure_home_table"
    assert s1_snap_status["nftables_verified"] is True

    # --- S1.3: Unreadable restored $NFT_PATH (mode 0000) still writes rollback-status.json ---
    if os.geteuid() != 0:
        unr_root = _seed_staging_root(tmp_path / "s1-unreadable-nft", operator="piop")
        (unr_root / "etc").mkdir(parents=True)
        (unr_root / "etc" / "nftables.conf").write_text(
            "#!/usr/sbin/nft -f\ntable inet prior_ok {}\n", encoding="utf-8"
        )
        sim_unr = _create_stateful_nft_systemd_sim(
            tmp_path / "sim-unr",
            host_root=unr_root,
            initial_tables=["ip filter"],
            nftables_active=True,
            nftables_enabled=True,
        )
        snap_unr = subprocess.run(
            [
                "bash",
                "-c",
                f'source "{DEPLOY_PI / "prepare-host.sh"}" && '
                f'create_remote_access_rollback_snapshot "{unr_root}" 1 0',
            ],
            env={
                **os.environ,
                "SECURE_HOME_TEST_SNAPSHOT_NFT_STATE": "1",
                "SYSTEMCTL_BIN": str(sim_unr["systemctl"]),
                "NFT_BIN": str(sim_unr["nft"]),
            },
            capture_output=True,
            text=True,
            check=False,
        )
        assert snap_unr.returncode == 0, snap_unr.stderr
        unr_rb_dir = Path(snap_unr.stdout.strip())
        (unr_rb_dir / "nftables.conf.mode").write_text("0000\n", encoding="utf-8")
        try:
            unr_res = subprocess.run(
                ["bash", str(unr_rb_dir / "restore-remote-access.sh")],
                env={
                    **os.environ,
                    "SECURE_HOME_TEST_RUN_LIVE_NFT_RESTORE": "1",
                    "SYSTEMCTL_BIN": str(sim_unr["systemctl"]),
                    "NFT_BIN": str(sim_unr["nft"]),
                },
                capture_output=True,
                text=True,
                check=False,
            )
            assert unr_res.returncode == 1
            unr_status_file = unr_rb_dir / "rollback-status.json"
            assert unr_status_file.is_file(), "rollback-status.json MUST be written on read error"
            unr_status = json.loads(unr_status_file.read_text(encoding="utf-8"))
            assert unr_status["restored"] is False
            assert unr_status["nftables_live_action"] == "failed_prior_active_ruleset_reload"
            assert unr_status["nftables_verified"] is False
            assert len(unr_status["errors"]) >= 1
        finally:
            if (unr_root / "etc" / "nftables.conf").exists():
                (unr_root / "etc" / "nftables.conf").chmod(0o640)

    # --- A2: PY_VERIFY_RELOAD handles `add table` and backslash line continuations ---
    a2_root = _seed_staging_root(tmp_path / "a2-sim-add-table", operator="piop")
    (a2_root / "etc").mkdir(parents=True)
    add_table_conf = "#!/usr/sbin/nft -f\nadd table \\\ninet prior_cont {}\n"
    (a2_root / "etc" / "nftables.conf").write_text(add_table_conf, encoding="utf-8")
    sim_a2 = _create_stateful_nft_systemd_sim(
        tmp_path / "sim-a2-add-table",
        host_root=a2_root,
        initial_tables=["ip filter"],
        nftables_active=True,
        nftables_enabled=True,
    )
    a2_snap = subprocess.run(
        [
            "bash",
            "-c",
            f'source "{DEPLOY_PI / "prepare-host.sh"}" && '
            f'create_remote_access_rollback_snapshot "{a2_root}" 1 0',
        ],
        env={
            **os.environ,
            "SECURE_HOME_TEST_SNAPSHOT_NFT_STATE": "1",
            "SYSTEMCTL_BIN": str(sim_a2["systemctl"]),
            "NFT_BIN": str(sim_a2["nft"]),
        },
        capture_output=True,
        text=True,
        check=False,
    )
    assert a2_snap.returncode == 0, a2_snap.stderr
    a2_rb_dir = Path(a2_snap.stdout.strip())
    assert (
        subprocess.run(
            [str(sim_a2["nft"]), "-f", str(p1_root / "etc" / "nftables.conf")],
            capture_output=True,
            check=False,
        ).returncode
        == 0
    )
    a2_run = subprocess.run(
        ["bash", str(a2_rb_dir / "restore-remote-access.sh")],
        env={
            **os.environ,
            "SECURE_HOME_TEST_RUN_LIVE_NFT_RESTORE": "1",
            "SYSTEMCTL_BIN": str(sim_a2["systemctl"]),
            "NFT_BIN": str(sim_a2["nft"]),
        },
        capture_output=True,
        text=True,
        check=False,
    )
    assert a2_run.returncode == 0, a2_run.stdout + a2_run.stderr
    a2_status = json.loads((a2_rb_dir / "rollback-status.json").read_text(encoding="utf-8"))
    assert a2_status["restored"] is True
    assert a2_status["nftables_live_action"] == "reloaded_prior_active_ruleset"
    assert a2_status["nftables_verified"] is True

    # --- S2 & A1: Provenance validation parity (check-drift & verify-host-readiness) ---
    prov_file = p1_root / "opt" / "secure-home" / "provenance.json"
    orig_prov_bytes = prov_file.read_bytes()
    orig_prov_obj = json.loads(orig_prov_bytes.decode("utf-8"))

    p1_fixture_env = tmp_path / "s2-p1-fixture.env"
    p1_fixture_env.write_text(
        p1_env.read_text(encoding="utf-8") + "NFT_RULESET=table inet secure_home_host { "
        "chain input { type filter hook input priority filter; policy drop; "
        'iifname != "lo" tcp dport 8123 counter drop; } '
        "chain docker_user_guard { type filter hook forward priority filter - 5; } }\n",
        encoding="utf-8",
    )

    # S2a: Identical lan_iface == tailscale_iface rejected by BOTH scripts
    same_iface_obj = {**orig_prov_obj, "lan_iface": "eth0", "tailscale_iface": "eth0"}
    prov_file.write_text(json.dumps(same_iface_obj, indent=2) + "\n", encoding="utf-8")
    d_same = _run_bash(DEPLOY_PI / "check-drift.sh", "--root", str(p1_root), "--json")
    assert d_same.returncode == 1
    assert "INVALID_PROVENANCE_INTERFACE" in d_same.stdout

    r_same = _run_bash(
        DEPLOY_PI / "verify-host-readiness.sh",
        "--root",
        str(p1_root),
        "--fixture-env",
        str(p1_fixture_env),
    )
    assert r_same.returncode == 1
    assert "INVALID_PROVENANCE_INTERFACE" in r_same.stdout

    # S2b: Conflicting top-level vs files[nftables-home-pi].ha_firewall_phase rejected by BOTH
    conflict_files = [
        ({**f, "ha_firewall_phase": "phase2"} if f.get("id") == "nftables-home-pi" else f)
        for f in orig_prov_obj["files"]
    ]
    conflict_obj = {**orig_prov_obj, "ha_firewall_phase": "phase1", "files": conflict_files}
    prov_file.write_text(json.dumps(conflict_obj, indent=2) + "\n", encoding="utf-8")
    d_conf = _run_bash(DEPLOY_PI / "check-drift.sh", "--root", str(p1_root), "--json")
    assert d_conf.returncode == 1
    assert "INVALID_HA_FIREWALL_PHASE" in d_conf.stdout

    r_conf = _run_bash(
        DEPLOY_PI / "verify-host-readiness.sh",
        "--root",
        str(p1_root),
        "--fixture-env",
        str(p1_fixture_env),
    )
    assert r_conf.returncode == 1
    assert "INVALID_HA_FIREWALL_PHASE" in r_conf.stdout

    # A1: Unreadable provenance.json reports unreadable (NOT "is missing")
    prov_file.write_bytes(orig_prov_bytes)
    if os.geteuid() != 0:
        prov_file.chmod(0o000)
        try:
            r_unr = _run_bash(
                DEPLOY_PI / "verify-host-readiness.sh",
                "--root",
                str(p1_root),
                "--fixture-env",
                str(p1_fixture_env),
            )
            assert r_unr.returncode == 1
            assert "exists but is unreadable" in r_unr.stdout
            assert "provenance.json is missing" not in r_unr.stdout
        finally:
            prov_file.chmod(0o644)


@pytest.mark.skipif(
    not _can_unshare_nft(),
    reason="Real unshare -Urn nft unavailable on host runner",
)
def test_post_pr193_finding1_rollback_real_namespace(tmp_path: Path) -> None:
    """Real Linux kernel netfilter (unshare -Urn nft) verification for Finding 1, S1, and A2."""
    nft_bin = shutil.which("nft")
    assert nft_bin is not None

    root_1a = _seed_staging_root(tmp_path / "ns-prior-existed", operator="piop")
    assert (
        _run_bash(
            DEPLOY_PI / "prepare-host.sh",
            "--apply",
            "--stage",
            "stage-a",
            "--root",
            str(root_1a),
            "--lan-subnet",
            "198.51.100.0/24",
            "--ha-firewall-phase",
            "phase1",
        ).returncode
        == 0
    )
    p1_conf_path = tmp_path / "ns-p1.nft"
    p1_conf_path.write_bytes((root_1a / "etc" / "nftables.conf").read_bytes())

    p2_root_render = _seed_staging_root(tmp_path / "ns-p2-render", operator="piop")
    assert (
        _run_bash(
            DEPLOY_PI / "prepare-host.sh",
            "--apply",
            "--stage",
            "stage-a",
            "--root",
            str(p2_root_render),
            "--lan-subnet",
            "198.51.100.0/24",
            "--ha-firewall-phase",
            "phase2",
        ).returncode
        == 0
    )
    p2_conf_path = tmp_path / "ns-p2.nft"
    p2_conf_path.write_bytes((p2_root_render / "etc" / "nftables.conf").read_bytes())

    sc_active = tmp_path / "ns-sc-active"
    sc_active.write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
    sc_active.chmod(0o755)
    sc_inactive = tmp_path / "ns-sc-inactive"
    sc_inactive.write_text(
        '#!/usr/bin/env bash\ncase "$1" in is-active|is-enabled) exit 3 ;; *) exit 0 ;; esac\n',
        encoding="utf-8",
    )
    sc_inactive.chmod(0o755)

    # 1. Atomic Phase 1 -> Phase 2 -> restore Phase 1 preserving Docker/Tailscale tables
    ns_driver_1a = tmp_path / "ns_driver_1a.sh"
    ns_driver_1a.write_text(
        f"""#!/usr/bin/env bash
set -euo pipefail
export NFT_BIN="{nft_bin}"
export SYSTEMCTL_BIN="{sc_active}"
export SECURE_HOME_TEST_SNAPSHOT_NFT_STATE=1
export SECURE_HOME_TEST_RUN_LIVE_NFT_RESTORE=1

"$NFT_BIN" -f - <<'NFT'
table ip filter {{
  chain FORWARD {{
    type filter hook forward priority filter; policy accept;
  }}
}}
table ip nat {{
  chain POSTROUTING {{
    type nat hook postrouting priority srcnat; policy accept;
  }}
}}
table inet tailscale {{
  chain input {{
    type filter hook input priority filter; policy accept;
  }}
}}
NFT
"$NFT_BIN" -f "{p1_conf_path}"

source "{DEPLOY_PI / "prepare-host.sh"}"
RB_DIR="$(create_remote_access_rollback_snapshot "{root_1a}" 1 0)"
printf '%s\\n' "$RB_DIR" > "{tmp_path / "ns_rb_1a.path"}"

cp "{p2_conf_path}" "{root_1a / "etc" / "nftables.conf"}"
"$NFT_BIN" -f "{p2_conf_path}"
"$NFT_BIN" list table inet secure_home_host | grep -q 'tcp dport 8123.*accept'

bash "$RB_DIR/restore-remote-access.sh"
"$NFT_BIN" list tables > "{tmp_path / "ns_tables_1a.after"}"
"$NFT_BIN" list table inet secure_home_host > "{tmp_path / "ns_sh_1a.after"}"
""",
        encoding="utf-8",
    )
    ns_driver_1a.chmod(0o755)
    run_1a = subprocess.run(
        ["unshare", "-Urn", "bash", str(ns_driver_1a)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert run_1a.returncode == 0, run_1a.stdout + run_1a.stderr
    rb_dir_1a = Path((tmp_path / "ns_rb_1a.path").read_text(encoding="utf-8").strip())
    st_1a = json.loads((rb_dir_1a / "rollback-status.json").read_text(encoding="utf-8"))
    assert st_1a["restored"] is True
    assert st_1a["nftables_live_action"] == "restored_prior_secure_home_table"
    assert st_1a["nftables_verified"] is True
    tables_1a = (tmp_path / "ns_tables_1a.after").read_text(encoding="utf-8")
    for expected_tbl in (
        "table ip filter",
        "table ip nat",
        "table inet tailscale",
        "table inet secure_home_host",
    ):
        assert expected_tbl in tables_1a
    sh_1a_after = (tmp_path / "ns_sh_1a.after").read_text(encoding="utf-8")
    assert 'iifname != "lo" tcp dport 8123' in sh_1a_after
    assert "tcp dport 8123 ct state new" not in sh_1a_after

    # 2. Previously absent table deleted cleanly while preserving Docker/Tailscale tables
    root_1b = _seed_staging_root(tmp_path / "ns-prior-absent", operator="piop")
    ns_driver_1b = tmp_path / "ns_driver_1b.sh"
    ns_driver_1b.write_text(
        f"""#!/usr/bin/env bash
set -euo pipefail
export NFT_BIN="{nft_bin}"
export SYSTEMCTL_BIN="{sc_inactive}"
export SECURE_HOME_TEST_SNAPSHOT_NFT_STATE=1
export SECURE_HOME_TEST_RUN_LIVE_NFT_RESTORE=1

"$NFT_BIN" -f - <<'NFT'
table ip filter {{
  chain FORWARD {{
    type filter hook forward priority filter; policy accept;
  }}
}}
table ip nat {{
  chain POSTROUTING {{
    type nat hook postrouting priority srcnat; policy accept;
  }}
}}
table inet tailscale {{
  chain input {{
    type filter hook input priority filter; policy accept;
  }}
}}
NFT

source "{DEPLOY_PI / "prepare-host.sh"}"
RB_DIR="$(create_remote_access_rollback_snapshot "{root_1b}" 1 0)"
printf '%s\\n' "$RB_DIR" > "{tmp_path / "ns_rb_1b.path"}"

mkdir -p "{root_1b / "etc"}"
cp "{p1_conf_path}" "{root_1b / "etc" / "nftables.conf"}"
"$NFT_BIN" -f "{p1_conf_path}"
bash "$RB_DIR/restore-remote-access.sh"
"$NFT_BIN" list tables > "{tmp_path / "ns_tables_1b.after"}"
""",
        encoding="utf-8",
    )
    ns_driver_1b.chmod(0o755)
    run_1b = subprocess.run(
        ["unshare", "-Urn", "bash", str(ns_driver_1b)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert run_1b.returncode == 0, run_1b.stdout + run_1b.stderr
    rb_dir_1b = Path((tmp_path / "ns_rb_1b.path").read_text(encoding="utf-8").strip())
    st_1b = json.loads((rb_dir_1b / "rollback-status.json").read_text(encoding="utf-8"))
    assert st_1b["restored"] is True
    assert st_1b["nftables_live_action"] == "deleted_secure_home_table_only"
    assert st_1b["nftables_verified"] is True
    tables_1b = (tmp_path / "ns_tables_1b.after").read_text(encoding="utf-8").splitlines()
    assert "table inet secure_home_host" not in tables_1b
    for keep_tbl in ("table ip filter", "table ip nat", "table inet tailscale"):
        assert keep_tbl in tables_1b

    # 3. Corrupted prior-secure-home-table.nft fails closed in real kernel nft -c -f
    (rb_dir_1a / "prior-secure-home-table.nft").write_text(
        "table inet secure_home_host { broken syntax !!!\n", encoding="utf-8"
    )
    corrupt_run = subprocess.run(
        ["unshare", "-Urn", "bash", str(rb_dir_1a / "restore-remote-access.sh")],
        env={
            **os.environ,
            "NFT_BIN": nft_bin,
            "SYSTEMCTL_BIN": str(sc_active),
            "SECURE_HOME_TEST_RUN_LIVE_NFT_RESTORE": "1",
        },
        capture_output=True,
        text=True,
        check=False,
    )
    assert corrupt_run.returncode != 0
    st_corrupt = json.loads((rb_dir_1a / "rollback-status.json").read_text(encoding="utf-8"))
    assert st_corrupt["restored"] is False
    assert st_corrupt["nftables_live_action"] == "failed_prior_secure_home_table_restore"
    assert st_corrupt["nftables_verified"] is False
    assert any("nft -c -f" in e for e in st_corrupt["errors"])

    # 4. S1 quoted `#` PY_FLUSH + valid `comment "do not flush ruleset"` PY_SNAP_SAFE + A2 add table
    s1_root = _seed_staging_root(tmp_path / "ns-s1-quoted-hash", operator="piop")
    (s1_root / "etc").mkdir(parents=True)
    (s1_root / "etc" / "nftables.conf").write_text(
        "#!/usr/sbin/nft -f\n"
        "table inet prior { chain input { "
        'tcp dport 22 accept comment "foo # bar"; }; }; flush ruleset\n',
        encoding="utf-8",
    )
    s1_driver = tmp_path / "ns_s1_driver.sh"
    s1_driver.write_text(
        f"""#!/usr/bin/env bash
set -euo pipefail
export NFT_BIN="{nft_bin}"
export SYSTEMCTL_BIN="{sc_active}"
export SECURE_HOME_TEST_SNAPSHOT_NFT_STATE=1
export SECURE_HOME_TEST_RUN_LIVE_NFT_RESTORE=1

"$NFT_BIN" -f - <<'NFT'
table ip filter {{
  chain FORWARD {{
    type filter hook forward priority filter; policy accept;
  }}
}}
table inet tailscale {{
  chain input {{
    type filter hook input priority filter; policy accept;
  }}
}}
NFT
source "{DEPLOY_PI / "prepare-host.sh"}"
RB_DIR="$(create_remote_access_rollback_snapshot "{s1_root}" 1 0)"
printf '%s\\n' "$RB_DIR" > "{tmp_path / "ns_s1_rb.path"}"
"$NFT_BIN" -f "{p1_conf_path}"
bash "$RB_DIR/restore-remote-access.sh"
"$NFT_BIN" list tables > "{tmp_path / "ns_s1_tables.after"}"
""",
        encoding="utf-8",
    )
    s1_driver.chmod(0o755)
    s1_run = subprocess.run(
        ["unshare", "-Urn", "bash", str(s1_driver)], capture_output=True, text=True, check=False
    )
    assert s1_run.returncode == 0, s1_run.stdout + s1_run.stderr
    s1_st = json.loads(
        (
            Path((tmp_path / "ns_s1_rb.path").read_text(encoding="utf-8").strip())
            / "rollback-status.json"
        ).read_text(encoding="utf-8")
    )
    assert s1_st["nftables_live_action"] == "skipped_global_flush_reload"
    assert s1_st["restored"] is True
    s1_tbls = (tmp_path / "ns_s1_tables.after").read_text(encoding="utf-8").splitlines()
    assert "table ip filter" in s1_tbls
    assert "table inet tailscale" in s1_tbls
    assert "table inet secure_home_host" not in s1_tbls

    # Valid comment "do not flush ruleset" + A2 add table backslash continuation in real kernel nft
    s1_snap_root = _seed_staging_root(tmp_path / "ns-s1-comment", operator="piop")
    (s1_snap_root / "etc").mkdir(parents=True)
    p1_commented = p1_conf_path.read_text(encoding="utf-8").replace(
        'comment "SSH from local household LAN"',
        'comment "do not flush ruleset"',
        1,
    )
    p1_c_file = tmp_path / "ns-p1-commented.nft"
    p1_c_file.write_text(p1_commented, encoding="utf-8")
    (s1_snap_root / "etc" / "nftables.conf").write_text(p1_commented, encoding="utf-8")
    a2_root = _seed_staging_root(tmp_path / "ns-a2-add-table", operator="piop")
    (a2_root / "etc").mkdir(parents=True)
    (a2_root / "etc" / "nftables.conf").write_text(
        "#!/usr/sbin/nft -f\nadd table \\\ninet prior_cont {}\n", encoding="utf-8"
    )
    combo_driver = tmp_path / "ns_combo_driver.sh"
    combo_driver.write_text(
        f"""#!/usr/bin/env bash
set -euo pipefail
export NFT_BIN="{nft_bin}"
export SYSTEMCTL_BIN="{sc_active}"
export SECURE_HOME_TEST_SNAPSHOT_NFT_STATE=1
export SECURE_HOME_TEST_RUN_LIVE_NFT_RESTORE=1
source "{DEPLOY_PI / "prepare-host.sh"}"

"$NFT_BIN" -f "{p1_c_file}"
RB_C="$(create_remote_access_rollback_snapshot "{s1_snap_root}" 1 0)"
"$NFT_BIN" -f "{p2_conf_path}"
bash "$RB_C/restore-remote-access.sh"
printf '%s\\n' "$RB_C" > "{tmp_path / "ns_rb_c.path"}"

"$NFT_BIN" delete table inet secure_home_host
RB_A2="$(create_remote_access_rollback_snapshot "{a2_root}" 1 0)"
"$NFT_BIN" -f "{p1_conf_path}"
bash "$RB_A2/restore-remote-access.sh"
printf '%s\\n' "$RB_A2" > "{tmp_path / "ns_rb_a2.path"}"
""",
        encoding="utf-8",
    )
    combo_driver.chmod(0o755)
    combo_run = subprocess.run(
        ["unshare", "-Urn", "bash", str(combo_driver)], capture_output=True, text=True, check=False
    )
    assert combo_run.returncode == 0, combo_run.stdout + combo_run.stderr
    st_c = json.loads(
        (
            Path((tmp_path / "ns_rb_c.path").read_text(encoding="utf-8").strip())
            / "rollback-status.json"
        ).read_text(encoding="utf-8")
    )
    assert st_c["restored"] is True
    assert st_c["nftables_live_action"] == "restored_prior_secure_home_table"
    st_a2 = json.loads(
        (
            Path((tmp_path / "ns_rb_a2.path").read_text(encoding="utf-8").strip())
            / "rollback-status.json"
        ).read_text(encoding="utf-8")
    )
    assert st_a2["restored"] is True
    assert st_a2["nftables_live_action"] == "reloaded_prior_active_ruleset"


@pytest.mark.skipif(
    not _can_unshare_nft(),
    reason="Real unshare -Urn nft unavailable on host runner",
)
def test_post_pr193_finding3_and_adversarial_live_firewall_real_namespace(
    tmp_path: Path,
) -> None:
    """Real Linux kernel netfilter (unshare -Urn nft) verification for Finding 3, B1, & Codex P1."""
    nft_bin = shutil.which("nft")
    assert nft_bin is not None

    p1_root, p1_env = _make_stage_a_live_readiness_host(tmp_path, "ns-f3-p1", "phase1")
    p2_root, p2_env = _make_stage_a_live_readiness_host(tmp_path, "ns-f3-p2", "phase2")

    def _run_ns_file(
        load_nft: Path | None, ready_args: list[str], _tag: str
    ) -> subprocess.CompletedProcess[str]:
        load_cmd = f'"{nft_bin}" -f "{load_nft}"' if load_nft is not None else ":"
        quoted_args = " ".join(f'"{a}"' for a in ready_args)
        script = (
            "set -euo pipefail\n"
            f'export NFT_BIN="{nft_bin}"\n'
            f"{load_cmd}\n"
            f'bash "{DEPLOY_PI / "verify-host-readiness.sh"}" {quoted_args}\n'
        )
        return subprocess.run(
            ["unshare", "-Urn", "bash", "-c", script],
            capture_output=True,
            text=True,
            check=False,
        )

    def _run_ns_conf(
        live_conf_text: str, ready_args: list[str], tag: str
    ) -> subprocess.CompletedProcess[str]:
        conf_file = tmp_path / f"ns-live-{tag}.nft"
        conf_file.write_text(live_conf_text, encoding="utf-8")
        return _run_ns_file(conf_file, ready_args, tag)

    _run_finding3_live_readiness_matrix(p1_root, p1_env, p2_root, p2_env, _run_ns_file)
    _run_b1_and_codex_p1_bypass_matrix(p1_root, p1_env, p2_root, p2_env, _run_ns_conf)


def test_prepare_host_exit_trap_temp_cleanup_and_exit_code_preservation(tmp_path: Path) -> None:
    """Track 1 regression: post-main() EXIT trap never hits unbound locals or leaks TMPDIR files."""
    isolated_tmp = tmp_path / "tmpdir"
    isolated_tmp.mkdir()
    tmp_env = {"TMPDIR": str(isolated_tmp)}

    def _assert_no_tmpdir_leaks(context: str) -> None:
        leftover = sorted(p.name for p in isolated_tmp.iterdir())
        assert leftover == [], f"{context}: leaked temp files in TMPDIR: {leftover}"

    # 1. Structural guard: script-global temp paths, rc-preserving cleanup, no early exit 0
    prep_src = (DEPLOY_PI / "prepare-host.sh").read_text(encoding="utf-8")
    assert 'PREPARE_HOST_CHANGED_TRACK_FILE=""' in prep_src
    assert 'PREPARE_HOST_PLAN_REMOTE_FILE=""' in prep_src
    assert "local git_commit changed_track_file" not in prep_src
    assert "local rc=$?" in prep_src
    assert 'return "$rc"' in prep_src
    assert (
        'log_info "Staging run complete (${mode}). '
        'Live systemd/sshd/nft/docker actions skipped by design."\n    exit 0' not in prep_src
    )
    assert (
        'log_info "Dry-run complete (--check). '
        'Zero files written and zero services modified."\n    exit 0' not in prep_src
    )

    # 2. Successful --apply (initial + idempotent repeat) & --check fall through closing `}`
    #    of main(), destroying all local variables BEFORE the top-level EXIT trap runs.
    root_ok = _seed_staging_root(tmp_path / "ok-stage-a", operator="piop")
    for label, mode_flag in (
        ("stage-a check", "--check"),
        ("stage-a apply #1", "--apply"),
        ("stage-a apply #2 (idempotent)", "--apply"),
    ):
        res = _run_bash(
            DEPLOY_PI / "prepare-host.sh",
            mode_flag,
            "--stage",
            "stage-a",
            "--root",
            str(root_ok),
            "--lan-subnet",
            "198.51.100.0/24",
            "--ha-firewall-phase",
            "phase1",
            env_extra=tmp_env,
        )
        assert res.returncode == 0, f"{label}: {res.stdout}{res.stderr}"
        assert "unbound variable" not in res.stderr, f"{label}: {res.stderr}"
        _assert_no_tmpdir_leaks(label)

    # 3. Genuine failure: damaged provenance (exit 2) preserves exit 2 & zero leaks
    prov_file = root_ok / "opt" / "secure-home" / "provenance.json"
    prov_file.write_text("{corrupt-json\n", encoding="utf-8")
    damaged_res = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--stage",
        "stage-a",
        "--root",
        str(root_ok),
        "--lan-subnet",
        "198.51.100.0/24",
        "--ha-firewall-phase",
        "phase1",
        env_extra=tmp_env,
    )
    assert damaged_res.returncode == 2, damaged_res.stdout + damaged_res.stderr
    assert "unbound variable" not in damaged_res.stderr
    _assert_no_tmpdir_leaks("damaged provenance exit 2")

    # 4. Genuine failure AFTER mktemp (symlink target in Python planner -> exit 1) cleans both files
    root_sym = _seed_staging_root(tmp_path / "sym-after-mktemp", operator="piop")
    (root_sym / "etc" / "docker").mkdir(parents=True)
    outside = tmp_path / "outside.json"
    outside.write_text("{}\n", encoding="utf-8")
    (root_sym / "etc" / "docker" / "daemon.json").symlink_to(outside)
    sym_res = _run_bash(
        DEPLOY_PI / "prepare-host.sh",
        "--apply",
        "--stage",
        "stage-a",
        "--root",
        str(root_sym),
        "--lan-subnet",
        "198.51.100.0/24",
        "--ha-firewall-phase",
        "phase1",
        env_extra=tmp_env,
    )
    assert sym_res.returncode == 1, sym_res.stdout + sym_res.stderr
    assert "Refusing to operate on symlink" in sym_res.stderr
    assert "unbound variable" not in sym_res.stderr
    _assert_no_tmpdir_leaks("symlink failure after mktemp exit 1")

    # 5. Injected abort / signal paths (ERR -> 99, SIGTERM -> 143, SIGINT -> 130):
    #    exact exit code preserved, persistent rollback succeeds, zero leaked TMPDIR files!
    for label, extra_flags, expected_rc in (
        ("injected ERR", {"SECURE_HOME_TEST_FAIL_AFTER_REMOTE": "1"}, 99),
        ("injected SIGTERM", {"SECURE_HOME_TEST_SIGNAL_AFTER_REMOTE": "TERM"}, 143),
        ("injected SIGINT", {"SECURE_HOME_TEST_SIGNAL_AFTER_REMOTE": "INT"}, 130),
    ):
        root_sig = _seed_staging_root(tmp_path / f"sig-{expected_rc}", operator="piop")
        (root_sig / "etc").mkdir(parents=True, exist_ok=True)
        orig_nft = "# prior nftables\ntable inet prior_only {}\n"
        (root_sig / "etc" / "nftables.conf").write_text(orig_nft, encoding="utf-8")
        sig_res = _run_bash(
            DEPLOY_PI / "prepare-host.sh",
            "--apply",
            "--stage",
            "stage-a",
            "--root",
            str(root_sig),
            "--lan-subnet",
            "198.51.100.0/24",
            "--ha-firewall-phase",
            "phase1",
            env_extra={**tmp_env, **extra_flags},
        )
        assert sig_res.returncode == expected_rc, (
            f"{label}: expected exit {expected_rc}, got {sig_res.returncode}: "
            f"{sig_res.stdout}{sig_res.stderr}"
        )
        assert "unbound variable" not in sig_res.stderr, f"{label}: {sig_res.stderr}"
        assert (root_sig / "etc" / "nftables.conf").read_text(encoding="utf-8") == orig_nft
        _assert_no_tmpdir_leaks(label)

    # 6. Post-disable verification failure path (exit 1) AND arbitrary return/exit codes
    #    (0, 1, 2, 130, 143) exercising top-level cleanup_temp_files EXIT trap after function return
    root_pd = _seed_staging_root(tmp_path / "post-disable-cleanup", operator="piop")
    pd_cmd = (
        f'source "{DEPLOY_PI / "prepare-host.sh"}"\n'
        "run_sim() {\n"
        '  PREPARE_HOST_CHANGED_TRACK_FILE=""\n'
        '  PREPARE_HOST_PLAN_REMOTE_FILE=""\n'
        "  trap cleanup_temp_files EXIT\n"
        '  PREPARE_HOST_CHANGED_TRACK_FILE="$(mktemp)"\n'
        '  PREPARE_HOST_PLAN_REMOTE_FILE="$(mktemp)"\n'
        f'  handle_post_disable_verification_failure "{root_pd}" 1 "" "" 0\n'
        "  exit 1\n"
        "}\n"
        "run_sim\n"
    )
    pd_res = subprocess.run(
        ["bash", "-c", pd_cmd],
        env={**os.environ, **tmp_env},
        capture_output=True,
        text=True,
        check=False,
    )
    assert pd_res.returncode == 1, pd_res.stdout + pd_res.stderr
    assert "unbound variable" not in pd_res.stderr
    assert (root_pd / "opt" / "secure-home" / "provenance.incomplete.json").is_file()
    _assert_no_tmpdir_leaks("post-disable verification failure exit 1")

    for rc in (0, 1, 2, 130, 143):
        # Verify BOTH returning off a function's closing `}` AND explicit `exit $rc`
        for how in ("return", "exit"):
            if how == "return" and rc != 0:
                end_stmt = f"return {rc};"
            elif how == "return":
                end_stmt = ""
            else:
                end_stmt = f"exit {rc};"
            body = (
                "run_fn() {\n"
                "  local dummy=1\n"
                '  PREPARE_HOST_CHANGED_TRACK_FILE="$(mktemp)"\n'
                '  PREPARE_HOST_PLAN_REMOTE_FILE="$(mktemp)"\n'
                f"  {end_stmt}\n"
                "}\n"
                "trap cleanup_temp_files EXIT\n"
                "run_fn\n"
            )
            rc_res = subprocess.run(
                ["bash", "-c", f'source "{DEPLOY_PI / "prepare-host.sh"}"\n{body}'],
                env={**os.environ, **tmp_env},
                capture_output=True,
                text=True,
                check=False,
            )
            assert rc_res.returncode == rc, (
                f"cleanup_temp_files ({how} {rc}): got {rc_res.returncode}: "
                f"{rc_res.stdout}{rc_res.stderr}"
            )
            assert "unbound variable" not in rc_res.stderr
            _assert_no_tmpdir_leaks(f"cleanup_temp_files ({how} {rc})")


def test_pi_recovery_ssh_preservation_snippet_fail_closed(tmp_path: Path) -> None:
    """Finding 2: execute the ACTUAL fenced SSH preservation snippet in pi-recovery runbook."""
    doc_path = REPO_ROOT / "docs" / "operations" / "pi-recovery-and-reproducibility.md"
    doc_text = doc_path.read_text(encoding="utf-8")
    fence_re = re.compile(r"^([ \t]*)```bash\s*\n(.*?)^\1```[ \t]*$", re.MULTILINE | re.DOTALL)
    snippets = [
        m.group(2)
        for m in fence_re.finditer(doc_text)
        if "rev-parse --is-inside-work-tree" in m.group(2) and "bundle verify" in m.group(2)
    ]
    assert len(snippets) == 1, f"expected 1 SSH preservation bash snippet in {doc_path}"
    snippet = snippets[0]

    syntax = subprocess.run(
        ["bash", "-n"],
        input=snippet,
        capture_output=True,
        text=True,
        check=False,
    )
    assert syntax.returncode == 0, f"bash -n failed: {syntax.stderr}"

    # Create a real local git repository + valid git bundle so Step 2 executes verbatim too.
    valid_repo = tmp_path / "local-valid-repo"
    valid_repo.mkdir()
    git_env = {
        **os.environ,
        "GIT_AUTHOR_NAME": "Fixture",
        "GIT_AUTHOR_EMAIL": "fixture@example.invalid",
        "GIT_COMMITTER_NAME": "Fixture",
        "GIT_COMMITTER_EMAIL": "fixture@example.invalid",
    }
    subprocess.run(["git", "init", "-q", str(valid_repo)], env=git_env, check=True)
    (valid_repo / "README.txt").write_text("fixture\n", encoding="utf-8")
    subprocess.run(["git", "-C", str(valid_repo), "add", "README.txt"], env=git_env, check=True)
    subprocess.run(
        ["git", "-C", str(valid_repo), "commit", "-q", "-m", "init"],
        env=git_env,
        check=True,
    )
    valid_bundle = tmp_path / "valid.bundle"
    subprocess.run(
        ["git", "-C", str(valid_repo), "bundle", "create", "-q", str(valid_bundle), "--all"],
        env=git_env,
        check=True,
    )

    # Seed real remote filesystem targets for the faithful OpenSSH `sh -c "$joined"` stub:
    # 1. Plain valid Git worktree + valid real linked Git worktree (`git worktree add`)
    remote_worktree = tmp_path / "remote-worktree"
    remote_worktree.mkdir()
    subprocess.run(["git", "init", "-q", str(remote_worktree)], env=git_env, check=True)

    remote_linked_wt = tmp_path / "remote-linked-worktree"
    subprocess.run(
        [
            "git",
            "-C",
            str(valid_repo),
            "worktree",
            "add",
            "-q",
            "-b",
            "wt-ok",
            str(remote_linked_wt),
        ],
        env=git_env,
        check=True,
    )

    # 2. Bare Git repository (`rev-parse --is-inside-work-tree` returns rc=0, stdout="false")
    remote_bare = tmp_path / "remote-bare.git"
    subprocess.run(["git", "init", "--bare", "-q", str(remote_bare)], env=git_env, check=True)

    # 3. Confirmed non-repo paths allowed to skip: plain dir ("not a git repository") and
    #    confirmed 0-byte uv cache .git marker ("invalid gitfile format", NON_GITDIR_FILE).
    #    A broken/dangling `gitdir:` file MUST NOT be skipped — tested as a negative case below!
    remote_plain_nonrepo = tmp_path / "plain-nonrepo"
    remote_plain_nonrepo.mkdir()
    remote_empty_gitfile = tmp_path / "uv-cache-empty-gitfile"
    remote_empty_gitfile.mkdir()
    (remote_empty_gitfile / ".git").write_text("", encoding="utf-8")
    remote_dangling_gitdir = tmp_path / "broken-linked-worktree-gitfile"
    remote_dangling_gitdir.mkdir()
    (remote_dangling_gitdir / ".git").write_text("gitdir: /nonexistent/invalid\n", encoding="utf-8")

    # 4. Hostile repo path with spaces, single quote, `$(...)`, and `;` (relative sentinel
    #    names without `/` so the directory name is a valid single POSIX path component!)
    inject_sentinel_1 = tmp_path / "injected-subshell"
    inject_sentinel_2 = tmp_path / "injected-semicolon"
    hostile_name = "my repo 'q' $(touch injected-subshell); touch injected-semicolon"
    remote_hostile = tmp_path / hostile_name
    remote_hostile.mkdir()
    subprocess.run(["git", "init", "-q", str(remote_hostile)], env=git_env, check=True)

    # Faithful stub `ssh` binary: verifies `-n` and `-o BatchMode=yes`, skips host, joins remote
    # command args with spaces like OpenSSH, and either simulates controlled error modes or runs
    # `sh -c "$joined"` verbatim.
    stub_bin = tmp_path / "stub-bin"
    stub_bin.mkdir()
    ssh_stub = stub_bin / "ssh"
    ssh_stub.write_text(
        "#!/usr/bin/env python3\n"
        "import json, os, subprocess, sys\n"
        "args = sys.argv[1:]\n"
        'assert "-n" in args, f"ssh missing -n: {args}"\n'
        'assert "-o" in args and "BatchMode=yes" in args, f"ssh missing BatchMode=yes: {args}"\n'
        "i = 0\n"
        "while i < len(args):\n"
        '    if args[i] == "-n":\n'
        "        i += 1\n"
        '    elif args[i] == "-o":\n'
        "        i += 2\n"
        "    else:\n"
        "        break\n"
        "host = args[i]\n"
        "joined = ' '.join(args[i + 1 :])\n"
        "mode_map = json.loads(os.environ.get('SSH_STUB_RESPONSES', '{}'))\n"
        "for needle, spec in mode_map.items():\n"
        "    if needle in joined:\n"
        "        if spec.get('stdout'):\n"
        "            sys.stdout.write(spec['stdout'])\n"
        "        if spec.get('stderr'):\n"
        "            sys.stderr.write(spec['stderr'])\n"
        "        sys.exit(int(spec['rc']))\n"
        "res = subprocess.run(['sh', '-c', joined], check=False)\n"
        "sys.exit(res.returncode)\n",
        encoding="utf-8",
    )
    ssh_stub.chmod(0o755)

    isolated_tmp = tmp_path / "preservation-tmpdir"
    isolated_tmp.mkdir()

    def _run_snippet(
        candidates: list[str],
        *,
        responses: dict[str, dict[str, object]] | None = None,
        bundle_path: Path = valid_bundle,
    ) -> subprocess.CompletedProcess[str]:
        cand_file = tmp_path / "candidates.txt"
        cand_file.write_text("\n".join(candidates) + "\n", encoding="utf-8")
        env = {
            **os.environ,
            "PATH": f"{stub_bin}:{os.environ['PATH']}",
            "TMPDIR": str(isolated_tmp),
            "REMOTE_HOST": "operator@198.51.100.10",
            "CANDIDATE_LIST": str(cand_file),
            "LOCAL_VALID_GIT_REPO": str(valid_repo),
            "CAPTURED_BUNDLE_PATH": str(bundle_path),
            "SSH_STUB_RESPONSES": json.dumps(responses or {}),
        }
        proc = subprocess.run(
            ["bash", "-c", snippet],
            cwd=tmp_path,
            env=env,
            capture_output=True,
            text=True,
            check=False,
        )
        leaked = sorted(p.name for p in isolated_tmp.iterdir())
        assert leaked == [], f"leaked temp files in TMPDIR: {leaked}"
        return proc

    # Cases 1-4 together: valid plain worktree, valid real linked worktree, bare repo,
    # confirmed non-repo dir + 0-byte uv cache marker, and hostile path
    res_ok = _run_snippet(
        [
            str(remote_worktree),
            str(remote_linked_wt),
            str(remote_bare),
            str(remote_plain_nonrepo),
            str(remote_empty_gitfile),
            str(remote_hostile),
        ]
    )
    assert res_ok.returncode == 0, res_ok.stdout + res_ok.stderr
    verified_lines = [ln for ln in res_ok.stdout.splitlines() if ln.startswith("verified repo: ")]
    assert verified_lines == [
        f"verified repo: {remote_worktree}",
        f"verified repo: {remote_linked_wt}",
        f"verified repo: {remote_hostile}",
    ]
    assert not inject_sentinel_1.exists(), "command injection via $() occurred!"
    assert not inject_sentinel_2.exists(), "command injection via ; occurred!"

    # Cases 5-8: fail-closed termination on transport, permission, ownership, missing git,
    # unexpected git error, and unexpected stdout (must abort BEFORE subsequent candidates!)
    fail_cases: tuple[tuple[str, str, dict[str, object], int], ...] = (
        (
            "ssh-transport-255",
            "/srv/fail-transport",
            {"rc": 255, "stdout": "", "stderr": "ssh: connect to host failed\n"},
            255,
        ),
        (
            "permission-denied-128",
            "/srv/fail-perm",
            {
                "rc": 128,
                "stdout": "",
                "stderr": "fatal: cannot open '/srv/fail-perm/.git': Permission denied\n",
            },
            128,
        ),
        (
            "combined-not-repo-and-perm-denied-128",
            "/srv/fail-perm-combined",
            {
                "rc": 128,
                "stdout": "",
                "stderr": "fatal: not a git repository: .git (Permission denied)\n",
            },
            128,
        ),
        (
            "dubious-ownership-128",
            "/srv/fail-owner",
            {
                "rc": 128,
                "stdout": "",
                "stderr": "fatal: detected dubious ownership in repository at '/srv/fail-owner'\n",
            },
            128,
        ),
        (
            "unexpected-git-error-128",
            "/srv/fail-bad-obj",
            {"rc": 128, "stdout": "", "stderr": "fatal: bad object HEAD\n"},
            128,
        ),
        (
            "missing-git-127",
            "/srv/fail-no-git",
            {"rc": 127, "stdout": "", "stderr": "sh: 1: git: not found\n"},
            127,
        ),
        (
            "unexpected-stdout-rc0",
            "/srv/fail-stdout",
            {"rc": 0, "stdout": "unexpected\n", "stderr": ""},
            1,
        ),
        (
            "unanchored-path-containing-not-a-git-repo-128",
            "/srv/not a git repository/bad",
            {
                "rc": 128,
                "stdout": "",
                "stderr": "fatal: bad object HEAD in '/srv/not a git repository/bad'\n",
            },
            128,
        ),
        (
            "io-error-alongside-not-a-git-repo-128",
            "/srv/fail-io-error",
            {
                "rc": 128,
                "stdout": "",
                "stderr": "fatal: not a git repository: .git (Input/output error)\n",
            },
            128,
        ),
    )
    for label, fail_path, spec, expected_rc in fail_cases:
        res_fail = _run_snippet(
            [fail_path, str(remote_worktree)],
            responses={fail_path: spec},
        )
        assert res_fail.returncode == expected_rc, (
            f"{label}: expected exit {expected_rc}, got {res_fail.returncode}: "
            f"{res_fail.stdout}{res_fail.stderr}"
        )
        assert f"verified repo: {remote_worktree}" not in res_fail.stdout, (
            f"{label}: loop continued after fatal error!"
        )

    # F2-S1 real-git unreadable .git dir (chmod 000 .git) & unreadable .git/HEAD (chmod 000):
    # Real `git rev-parse` exits 128 with `fatal: not a git repository`, which MUST now fail
    # closed via the remote `test -d .../.git` probe (UNREADABLE_OR_CORRUPT_GIT_DIR).
    if os.geteuid() != 0:
        unreadable_git_dir_repo = tmp_path / "unreadable-git-dir"
        unreadable_git_dir_repo.mkdir()
        subprocess.run(["git", "init", "-q", str(unreadable_git_dir_repo)], env=git_env, check=True)
        git_dir = unreadable_git_dir_repo / ".git"
        git_dir.chmod(0o000)
        try:
            res_ug = _run_snippet([str(unreadable_git_dir_repo), str(remote_worktree)])
            assert res_ug.returncode != 0, res_ug.stdout + res_ug.stderr
            assert "UNREADABLE_OR_CORRUPT_GIT_DIR" in res_ug.stderr
            assert f"verified repo: {remote_worktree}" not in res_ug.stdout
        finally:
            git_dir.chmod(0o755)

        unreadable_head_repo = tmp_path / "unreadable-git-head"
        unreadable_head_repo.mkdir()
        subprocess.run(["git", "init", "-q", str(unreadable_head_repo)], env=git_env, check=True)
        head_file = unreadable_head_repo / ".git" / "HEAD"
        head_file.chmod(0o000)
        try:
            res_uh = _run_snippet([str(unreadable_head_repo), str(remote_worktree)])
            assert res_uh.returncode != 0, res_uh.stdout + res_uh.stderr
            assert "UNREADABLE_OR_CORRUPT_GIT_DIR" in res_uh.stderr
            assert f"verified repo: {remote_worktree}" not in res_uh.stdout
        finally:
            head_file.chmod(0o644)

        # Defect 2: real linked Git worktrees whose admin dir or admin HEAD is chmod 000
        # MUST fail closed (never silently skipped as a non-repo gitfile!)
        wt_unreadable_dir = tmp_path / "wt-unreadable-admin-dir"
        subprocess.run(
            [
                "git",
                "-C",
                str(valid_repo),
                "worktree",
                "add",
                "-q",
                "-b",
                "wt-bad-dir",
                str(wt_unreadable_dir),
            ],
            env=git_env,
            check=True,
        )
        wt_admin_dir = Path(
            (wt_unreadable_dir / ".git").read_text(encoding="utf-8").split(":", 1)[1].strip()
        )
        wt_admin_dir.chmod(0o000)
        try:
            res_wtd = _run_snippet([str(wt_unreadable_dir), str(remote_worktree)])
            assert res_wtd.returncode != 0, res_wtd.stdout + res_wtd.stderr
            assert f"verified repo: {remote_worktree}" not in res_wtd.stdout
        finally:
            wt_admin_dir.chmod(0o755)

        wt_unreadable_head = tmp_path / "wt-unreadable-admin-head"
        subprocess.run(
            [
                "git",
                "-C",
                str(valid_repo),
                "worktree",
                "add",
                "-q",
                "-b",
                "wt-bad-head",
                str(wt_unreadable_head),
            ],
            env=git_env,
            check=True,
        )
        wt_head_file = (
            Path((wt_unreadable_head / ".git").read_text(encoding="utf-8").split(":", 1)[1].strip())
            / "HEAD"
        )
        wt_head_file.chmod(0o000)
        try:
            res_wth = _run_snippet([str(wt_unreadable_head), str(remote_worktree)])
            assert res_wth.returncode != 0, res_wth.stdout + res_wth.stderr
            assert f"verified repo: {remote_worktree}" not in res_wth.stdout
        finally:
            wt_head_file.chmod(0o644)

    # Defect 2: broken/dangling `gitdir:` file MUST fail closed (never skipped!)
    res_dangling = _run_snippet([str(remote_dangling_gitdir), str(remote_worktree)])
    assert res_dangling.returncode != 0, res_dangling.stdout + res_dangling.stderr
    assert f"verified repo: {remote_worktree}" not in res_dangling.stdout

    # Defect 2: symlink `.git` pointing to invalid/unreadable target MUST fail closed!
    sym_git_repo = tmp_path / "symlink-git-entry"
    sym_git_repo.mkdir()
    (sym_git_repo / ".git").symlink_to("/nonexistent/symlink-git-target")
    res_sym_git = _run_snippet([str(sym_git_repo), str(remote_worktree)])
    assert res_sym_git.returncode != 0, res_sym_git.stdout + res_sym_git.stderr
    assert "INACCESSIBLE_OR_AMBIGUOUS_GIT_ENTRY" in res_sym_git.stderr
    assert f"verified repo: {remote_worktree}" not in res_sym_git.stdout

    # Defect 2: probe/stderr mismatch (e.g. not-a-repo stderr paired with GITDIR_FILE or
    # NON_GITDIR_FILE probe) MUST fail closed!
    for label, probe_token, expected_err in (
        ("not-repo-vs-gitdir-file", "GITDIR_FILE", "INACCESSIBLE_OR_AMBIGUOUS_LINKED_WORKTREE"),
        ("not-repo-vs-non-gitdir-file", "NON_GITDIR_FILE", "INACCESSIBLE_OR_AMBIGUOUS_GIT_ENTRY"),
    ):
        res_mismatch = _run_snippet(
            [str(remote_plain_nonrepo), str(remote_worktree)],
            responses={
                f"p='{remote_plain_nonrepo}'/.git;": {
                    "rc": 0,
                    "stdout": f"{probe_token}\n",
                    "stderr": "",
                }
            },
        )
        assert res_mismatch.returncode != 0, f"{label}: {res_mismatch.stdout}{res_mismatch.stderr}"
        assert expected_err in res_mismatch.stderr
        assert f"verified repo: {remote_worktree}" not in res_mismatch.stdout

    # SSH transport failure (rc=255) specifically during the remote `.git` classification probe
    res_probe_255 = _run_snippet(
        [str(remote_plain_nonrepo), str(remote_worktree)],
        responses={
            f"p='{remote_plain_nonrepo}'/.git;": {
                "rc": 255,
                "stdout": "",
                "stderr": "ssh: connection reset by peer\n",
            }
        },
    )
    assert res_probe_255.returncode == 255, res_probe_255.stdout + res_probe_255.stderr
    assert "SSH_PROBE_FAILED" in res_probe_255.stderr
    assert f"verified repo: {remote_worktree}" not in res_probe_255.stdout

    # Corrupt bundle must also fail closed (never masked by || true)
    corrupt_bundle = tmp_path / "corrupt.bundle"
    corrupt_bundle.write_bytes(b"not a valid git bundle\n")
    res_corrupt = _run_snippet([str(remote_worktree)], bundle_path=corrupt_bundle)
    assert res_corrupt.returncode != 0
