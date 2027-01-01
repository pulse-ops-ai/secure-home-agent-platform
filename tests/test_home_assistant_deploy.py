"""Deterministic offline verification for Stage A Home Assistant deployment assets.

IMPORTANT BOUNDARY:
Every test in this module operates strictly offline against static files under
``deploy/home-assistant/`` and mutated temporary copies in ``tmp_path``, using
only ``docker compose config --format json`` (zero container launches, zero
image pulls, zero host mutations, zero network calls).

Satisfies ADR-0028 obligation ``HA-O2`` (Task 2.3):
- Core-only default rendering and ``--profile voice-local`` / ``--profile '*'``
  rendering (including locking in the Codex P2 interpolation fix).
- Immutable ``linux/arm64`` SHA-256 digest pinning and ``.env.example`` parity.
- Independent CPU/memory/PID ceilings preserving ``>= 2 GiB`` Pi 5 headroom.
- Security, privilege, lifecycle, native healthcheck, and bounded logging rules.
- Network and loopback-only Wyoming port isolation (never ``0.0.0.0``, ``[::]``,
  or Piper ``5000/tcp``).
- Disjoint NVMe storage, ``--download-dir /data``, and credential isolation.
- Negative controls against mutated Compose copies in ``tmp_path``.
- Zero ``ADV-G46`` Tier-1 governance-claim strings and zero private RFC 1918
  household IPs/secrets across ``deploy/home-assistant/**``.
"""

from __future__ import annotations

import argparse
import contextlib
import fcntl
import io
import json
import os
import pty
import re
import select
import shutil
import subprocess
import sys
import termios
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent
DEPLOY_HA_DIR = REPO_ROOT / "deploy" / "home-assistant"
COMPOSE_FILE = DEPLOY_HA_DIR / "docker-compose.yml"
ENV_EXAMPLE_FILE = DEPLOY_HA_DIR / ".env.example"
HA_README_FILE = DEPLOY_HA_DIR / "README.md"
PI_TEMPLATE_COMPOSE = REPO_ROOT / "deploy" / "pi" / "docker-compose.template.yml"
LIFECYCLE_RUNBOOK = REPO_ROOT / "docs" / "operations" / "home-assistant-container-lifecycle.md"

MIB = 1024 * 1024
PI5_USABLE_RAM_MIB = int(7.9 * 1024)  # 8089 MiB on Raspberry Pi 5 8 GiB
MIN_OS_HEADROOM_MIB = 2048  # >= 2 GiB mandatory OS / page-cache floor

PINNED_IMAGE_RE = re.compile(r"^[^@\s]+@sha256:([0-9a-f]{64})$")
DIGEST_VALUE_RE = re.compile(r"^sha256:([0-9a-f]{64})$")
ZERO_DIGEST_HEX = "0" * 64

EXPECTED_CORE_SERVICES = {"home-assistant"}
EXPECTED_VOICE_SERVICES = {"wyoming-whisper", "wyoming-piper"}
EXPECTED_ALL_SERVICES = EXPECTED_CORE_SERVICES | EXPECTED_VOICE_SERVICES

EXPECTED_HA_CAPS = {"CHOWN", "DAC_OVERRIDE", "FOWNER", "SETGID", "SETUID"}
FORBIDDEN_CAPABILITIES = {
    "SYS_ADMIN",
    "SYS_MODULE",
    "SYS_PTRACE",
    "SYS_RAWIO",
    "SYS_BOOT",
    "DAC_READ_SEARCH",
    "NET_ADMIN",
    "NET_RAW",
}

FORBIDDEN_MOUNT_PREFIXES = (
    "/var/lib/secure-home",
    "/opt/secure-home",
    "/run/secure-home/secrets",
    "/var/run/docker.sock",
    "/run/dbus",
)

EXPECTED_RESOURCES: dict[str, dict[str, float | int]] = {
    "home-assistant": {
        "cpus": 2.0,
        "memory_mib": 2048,
        "reservation_mib": 512,
        "pids": 256,
        "grace_seconds": 60,
    },
    "wyoming-whisper": {
        "cpus": 2.0,
        "memory_mib": 1024,
        "reservation_mib": 256,
        "pids": 128,
        "grace_seconds": 15,
    },
    "wyoming-piper": {
        "cpus": 1.0,
        "memory_mib": 512,
        "reservation_mib": 128,
        "pids": 64,
        "grace_seconds": 15,
    },
}

EXPECTED_WYOMING_PORTS: dict[str, int] = {
    "wyoming-whisper": 10300,
    "wyoming-piper": 10200,
}

EXPECTED_ENV_KEYS = (
    "TZ",
    "HA_IMAGE_DIGEST",
    "WYOMING_WHISPER_IMAGE_DIGEST",
    "WYOMING_PIPER_IMAGE_DIGEST",
    "HA_CONFIG_DIR",
    "HA_WYOMING_DIR",
    "WYOMING_WHISPER_MODEL",
    "WYOMING_WHISPER_LANGUAGE",
    "WYOMING_WHISPER_COMPUTE_TYPE",
    "WYOMING_WHISPER_BEAM_SIZE",
    "WYOMING_WHISPER_OFFLINE",
    "WYOMING_PIPER_VOICE",
)

EXPECTED_WHISPER_ENV_KEYS = frozenset({"HF_HUB_OFFLINE", "WYO_WHISPER_LOCAL_FILES_ONLY"})
VALID_WHISPER_OFFLINE_VALUES = frozenset({"0", "1"})

# Exact mirrors of the three CLAIMS detectors in scripts/governance/model/consumers.mjs
# so deploy/home-assistant/** can never silently drift into an uninventoried Tier-1
# ADV-G46 governance consumer.
GOVERNANCE_CLAIM_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    (
        "decision-lifecycle",
        re.compile(
            r"(?:ADR-\d{4}[\s\S]{0,160}\b(?:Accepted|Proposed|Superseded|Rejected)\b"
            r"|(?:accepted|proposed) (?:ADR|set|decision))",
            re.IGNORECASE,
        ),
    ),
    (
        "question-resolution",
        re.compile(
            r"(?:\bU(?:[1-9]|1[01])\b[\s\S]{0,120}\b(?:open|closed|resolved|unresolved)"
            r"|(?:open|closed|resolved|unresolved)[\s\S]{0,80}\bU(?:[1-9]|1[01])\b)",
            re.IGNORECASE,
        ),
    ),
    (
        "program-state",
        re.compile(
            r"(?:GATE-U[46]|\bL(?:[2-9]|10)\b[\s\S]{0,100}"
            r"\b(?:Complete|Planned|InProgress|landed|blocked|next|waits|ready|prerequisite))",
            re.IGNORECASE,
        ),
    ),
)

# RFC 1918 private LAN addresses must never appear in deploy/home-assistant/**
# (use placeholders or RFC 5737 TEST-NET-2 198.51.100.0/24).
RFC1918_RE = re.compile(
    r"\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}"
    r"|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}"
    r"|192\.168\.\d{1,3}\.\d{1,3})\b"
)
MAC_ADDR_RE = re.compile(r"\b(?:[0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}\b")
TAILNET_DOMAIN_RE = re.compile(r"\b[a-z0-9-]+\.ts\.net\b", re.IGNORECASE)
SECRET_ASSIGNMENT_RE = re.compile(
    r"(?:password|secret|token|api[_-]?key|bearer)\s*[:=]\s*['\"]?[A-Za-z0-9_./+-]{12,}",
    re.IGNORECASE,
)


def _clean_compose_env(extra: dict[str, str] | None = None) -> dict[str, str]:
    """Build a deterministic minimal environment with zero ambient HA/WYOMING/TZ leakage."""
    env: dict[str, str] = {}
    for key in ("PATH", "HOME", "USER", "DOCKER_CONFIG", "XDG_RUNTIME_DIR"):
        if key in os.environ:
            env[key] = os.environ[key]
    if extra:
        env.update(extra)
    return env


def _run_compose_config(
    compose_path: Path,
    *,
    profiles: tuple[str, ...] = (),
    env_file: Path | None = None,
    extra_env: dict[str, str] | None = None,
) -> subprocess.CompletedProcess[str]:
    assert shutil.which("docker") is not None, "docker CLI is required for Compose validation"
    cmd = ["docker", "compose", "-f", str(compose_path)]
    if env_file is not None:
        cmd.extend(["--env-file", str(env_file)])
    for profile in profiles:
        cmd.extend(["--profile", profile])
    cmd.extend(["config", "--format", "json"])
    return subprocess.run(
        cmd,
        cwd=compose_path.parent,
        env=_clean_compose_env(extra_env),
        capture_output=True,
        text=True,
        check=False,
    )


def _parse_bytes(value: Any) -> int | None:
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, str) and value.isdigit():
        return int(value)
    return None


def _parse_duration_seconds(value: Any) -> int | None:
    if not isinstance(value, str):
        return None
    match = re.fullmatch(r"(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?", value)
    if match is None or not any(match.groups()):
        return None
    hours = int(match.group(1) or 0)
    minutes = int(match.group(2) or 0)
    seconds = int(match.group(3) or 0)
    return hours * 3600 + minutes * 60 + seconds


def _parse_env_file(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        assert "=" in line, f"invalid line in {path.name}: {line!r}"
        key, value = line.split("=", 1)
        values[key.strip()] = value.strip()
    return values


def _is_forbidden_mount(source: str) -> bool:
    normalized = source.rstrip("/")
    return any(
        normalized == prefix or normalized.startswith(prefix + "/")
        for prefix in FORBIDDEN_MOUNT_PREFIXES
    )


def _check_service_common(
    name: str,
    svc: dict[str, Any],
    errors: list[str],
) -> None:
    if svc.get("platform") != "linux/arm64":
        errors.append(f"{name}: platform must be 'linux/arm64', got {svc.get('platform')!r}")

    image = svc.get("image")
    if not isinstance(image, str):
        errors.append(f"{name}: image missing")
    else:
        match = PINNED_IMAGE_RE.fullmatch(image)
        if match is None:
            errors.append(f"{name}: image must pin an immutable @sha256 digest, got {image!r}")
        elif match.group(1) == ZERO_DIGEST_HEX:
            errors.append(f"{name}: image digest must not be an all-zero placeholder")

    if svc.get("privileged") is True:
        errors.append(f"{name}: privileged: true is strictly prohibited")

    sec_opt = svc.get("security_opt") or []
    if set(sec_opt) != {"no-new-privileges:true"}:
        errors.append(
            f"{name}: security_opt must be strictly ['no-new-privileges:true'], got {sec_opt!r}"
        )

    cap_drop = svc.get("cap_drop") or []
    if "ALL" not in cap_drop:
        errors.append(f"{name}: missing cap_drop 'ALL'")

    if svc.get("devices"):
        errors.append(
            f"{name}: devices must be empty by default in Stage A, got {svc['devices']!r}"
        )
    if svc.get("device_cgroup_rules"):
        errors.append(
            f"{name}: device_cgroup_rules are prohibited in Stage A, "
            f"got {svc['device_cgroup_rules']!r}"
        )

    for ns_field in ("pid", "ipc", "uts", "cgroup", "userns_mode"):
        if svc.get(ns_field):
            errors.append(
                f"{name}: host/shared namespace override {ns_field!r} is prohibited, "
                f"got {svc[ns_field]!r}"
            )

    if svc.get("restart") != "unless-stopped":
        errors.append(f"{name}: restart must be 'unless-stopped', got {svc.get('restart')!r}")

    if svc.get("secrets"):
        errors.append(f"{name}: Compose secrets are prohibited in Stage A")

    expected = EXPECTED_RESOURCES[name]
    grace_s = _parse_duration_seconds(svc.get("stop_grace_period"))
    if grace_s != expected["grace_seconds"]:
        errors.append(
            f"{name}: stop_grace_period must be {expected['grace_seconds']}s, "
            f"got {svc.get('stop_grace_period')!r}"
        )

    resources = ((svc.get("deploy") or {}).get("resources")) or {}
    limits = resources.get("limits") or {}
    reservations = resources.get("reservations") or {}

    cpus = limits.get("cpus")
    if cpus is None or float(cpus) != float(expected["cpus"]):
        errors.append(f"{name}: cpus limit must be {expected['cpus']}, got {cpus!r}")

    mem_bytes = _parse_bytes(limits.get("memory"))
    if mem_bytes != int(expected["memory_mib"]) * MIB:
        errors.append(
            f"{name}: memory limit must be {expected['memory_mib']}M, got {limits.get('memory')!r}"
        )

    res_bytes = _parse_bytes(reservations.get("memory"))
    if res_bytes != int(expected["reservation_mib"]) * MIB:
        errors.append(
            f"{name}: memory reservation must be {expected['reservation_mib']}M, "
            f"got {reservations.get('memory')!r}"
        )

    pids = limits.get("pids")
    if pids != int(expected["pids"]):
        errors.append(f"{name}: pids limit must be {expected['pids']}, got {pids!r}")

    logging = svc.get("logging") or {}
    log_opts = logging.get("options") or {}
    if logging.get("driver") != "json-file":
        errors.append(f"{name}: logging driver must be 'json-file'")
    for required_opt in ("max-size", "max-file", "compress"):
        if not log_opts.get(required_opt):
            errors.append(f"{name}: logging.options missing {required_opt!r}")

    hc = svc.get("healthcheck") or {}
    if hc.get("disable") is True:
        errors.append(f"{name}: healthcheck must not be disabled")
    test_cmd = hc.get("test")
    if not isinstance(test_cmd, list) or len(test_cmd) < 2:
        errors.append(f"{name}: missing non-empty healthcheck.test")

    for vol in svc.get("volumes") or []:
        source = str(vol.get("source", ""))
        if _is_forbidden_mount(source):
            errors.append(f"{name}: forbidden host mount {source!r}")


def _check_home_assistant_service(svc: dict[str, Any], errors: list[str]) -> None:
    if svc.get("profiles"):
        errors.append("home-assistant: core service must not require a Compose profile")
    if svc.get("network_mode") != "host":
        errors.append(
            f"home-assistant: network_mode must be 'host', got {svc.get('network_mode')!r}"
        )
    if svc.get("ports"):
        errors.append("home-assistant: must not declare published ports under network_mode: host")
    if svc.get("networks"):
        errors.append("home-assistant: must not attach to bridge networks under network_mode: host")

    cap_add = set(svc.get("cap_add") or [])
    forbidden = sorted(cap_add & FORBIDDEN_CAPABILITIES)
    if forbidden:
        errors.append(f"home-assistant: forbidden capabilities in cap_add: {forbidden}")
    if cap_add != EXPECTED_HA_CAPS:
        errors.append(
            f"home-assistant: cap_add must be {sorted(EXPECTED_HA_CAPS)}, got {sorted(cap_add)}"
        )

    env = svc.get("environment") or {}
    if set(env.keys()) != {"TZ"}:
        errors.append(f"home-assistant: environment must contain only TZ, got {sorted(env.keys())}")

    volumes = svc.get("volumes") or []
    for vol in volumes:
        if vol.get("type") != "bind":
            errors.append(
                f"home-assistant: volume mount type must be 'bind', got {vol.get('type')!r}"
            )
    sources = [str(v.get("source", "")) for v in volumes]
    targets = [str(v.get("target", "")) for v in volumes]
    if sources != ["/var/lib/home-assistant/config"] or targets != ["/config"]:
        errors.append(
            "home-assistant: must bind-mount strictly /var/lib/home-assistant/config -> /config, "
            f"got {list(zip(sources, targets, strict=False))}"
        )
    for source in sources:
        if source.startswith("/var/lib/home-assistant/wyoming"):
            errors.append("home-assistant: must never mount /var/lib/home-assistant/wyoming")

    hc_test = " ".join(str(part) for part in (svc.get("healthcheck") or {}).get("test") or [])
    if "127.0.0.1:8123/manifest.json" not in hc_test:
        errors.append("home-assistant: healthcheck must probe 127.0.0.1:8123/manifest.json")


def _check_wyoming_service(name: str, svc: dict[str, Any], errors: list[str]) -> None:
    if svc.get("profiles") != ["voice-local"]:
        errors.append(f"{name}: profiles must be ['voice-local'], got {svc.get('profiles')!r}")
    if svc.get("network_mode"):
        errors.append(
            f"{name}: network_mode override is prohibited on Wyoming services, "
            f"got {svc['network_mode']!r}"
        )

    networks = svc.get("networks") or {}
    if set(networks.keys()) != {"voice_local"}:
        errors.append(
            f"{name}: must attach strictly to 'voice_local' bridge, got {sorted(networks.keys())}"
        )

    cap_add = svc.get("cap_add") or []
    if cap_add:
        errors.append(f"{name}: must declare zero cap_add, got {cap_add!r}")

    expected_port = EXPECTED_WYOMING_PORTS[name]
    ports = svc.get("ports") or []
    if len(ports) != 1:
        errors.append(
            f"{name}: must publish strictly one loopback port ({expected_port}), got {ports!r}"
        )
    else:
        port = ports[0]
        host_ip = port.get("host_ip")
        target = port.get("target")
        published = str(port.get("published", ""))
        protocol = str(port.get("protocol", "tcp"))
        if (
            host_ip != "127.0.0.1"
            or target != expected_port
            or published != str(expected_port)
            or protocol != "tcp"
        ):
            errors.append(
                f"{name}: port must be strictly 127.0.0.1:{expected_port}->{expected_port}/tcp, "
                f"got {port!r}"
            )
    for port in ports:
        if port.get("target") == 5000 or str(port.get("published", "")) == "5000":
            errors.append(f"{name}: Piper web UI port 5000/tcp must NEVER be published")

    subpath = "whisper" if name == "wyoming-whisper" else "piper"
    expected_src = f"/var/lib/home-assistant/wyoming/{subpath}"
    volumes = svc.get("volumes") or []
    for vol in volumes:
        if vol.get("type") != "bind":
            errors.append(f"{name}: volume mount type must be 'bind', got {vol.get('type')!r}")
    sources = [str(v.get("source", "")) for v in volumes]
    targets = [str(v.get("target", "")) for v in volumes]
    if sources != [expected_src] or targets != ["/data"]:
        errors.append(
            f"{name}: must bind-mount strictly {expected_src} -> /data, "
            f"got {list(zip(sources, targets, strict=False))}"
        )
    for source in sources:
        if source.startswith("/var/lib/home-assistant/config"):
            errors.append(f"{name}: must NEVER mount /var/lib/home-assistant/config")

    command = [str(part) for part in (svc.get("command") or [])]
    has_download_dir = any(
        command[i] == "--download-dir" and i + 1 < len(command) and command[i + 1] == "/data"
        for i in range(len(command))
    )
    if not has_download_dir:
        errors.append(f"{name}: command must pass '--download-dir /data', got {command!r}")
    if "--web-server" in command:
        errors.append(f"{name}: '--web-server' must remain disabled")

    env = svc.get("environment") or {}
    if name == "wyoming-piper":
        if env:
            errors.append(
                f"{name}: environment must be empty on wyoming-piper, got {sorted(env.keys())}"
            )
    else:
        if set(env.keys()) != EXPECTED_WHISPER_ENV_KEYS:
            errors.append(
                f"{name}: environment must be strictly {sorted(EXPECTED_WHISPER_ENV_KEYS)}, "
                f"got {sorted(env.keys())}"
            )
        else:
            hf_offline = env.get("HF_HUB_OFFLINE")
            local_only = env.get("WYO_WHISPER_LOCAL_FILES_ONLY")
            for env_key, env_val in (
                ("HF_HUB_OFFLINE", hf_offline),
                ("WYO_WHISPER_LOCAL_FILES_ONLY", local_only),
            ):
                if env_val not in VALID_WHISPER_OFFLINE_VALUES:
                    errors.append(f"{name}: {env_key} must be strictly '0' or '1', got {env_val!r}")
            if hf_offline != local_only:
                errors.append(
                    f"{name}: HF_HUB_OFFLINE ({hf_offline!r}) and "
                    f"WYO_WHISPER_LOCAL_FILES_ONLY ({local_only!r}) must match"
                )

    hc_test = " ".join(str(part) for part in (svc.get("healthcheck") or {}).get("test") or [])
    expected_mod = (
        "wyoming_faster_whisper.health_check"
        if name == "wyoming-whisper"
        else "wyoming_piper.health_check"
    )
    expected_uri = f"tcp://127.0.0.1:{expected_port}"
    if expected_mod not in hc_test or expected_uri not in hc_test:
        errors.append(
            f"{name}: healthcheck must invoke {expected_mod} against {expected_uri}, "
            f"got {hc_test!r}"
        )


def validate_home_assistant_compose(
    compose_path: Path,
    *,
    extra_env: dict[str, str] | None = None,
) -> list[str]:
    """Validate a Stage A Home Assistant Compose file offline via Docker Compose CLI."""
    errors: list[str] = []

    raw_yaml = compose_path.read_text(encoding="utf-8")
    if re.search(r"^secrets\s*:", raw_yaml, re.MULTILINE):
        errors.append("top-level Compose secrets block is prohibited in Stage A")

    explicit_priv_false = len(re.findall(r"^\s+privileged:\s*false\s*$", raw_yaml, re.MULTILINE))
    if explicit_priv_false != len(EXPECTED_ALL_SERVICES):
        errors.append(
            "every service must explicitly declare 'privileged: false' "
            f"(expected {len(EXPECTED_ALL_SERVICES)}, found {explicit_priv_false})"
        )

    core_proc = _run_compose_config(compose_path, extra_env=extra_env)
    if core_proc.returncode != 0:
        errors.append(
            f"core-only docker compose config failed (exit {core_proc.returncode}): "
            f"{core_proc.stderr.strip()}"
        )
        return errors

    core_cfg = json.loads(core_proc.stdout)
    core_services = set((core_cfg.get("services") or {}).keys())
    if core_services != EXPECTED_CORE_SERVICES:
        errors.append(
            f"core-only config must render strictly {sorted(EXPECTED_CORE_SERVICES)}, "
            f"got {sorted(core_services)}"
        )

    voice_proc = _run_compose_config(compose_path, profiles=("voice-local",), extra_env=extra_env)
    if voice_proc.returncode != 0:
        errors.append(
            f"voice-local docker compose config failed (exit {voice_proc.returncode}): "
            f"{voice_proc.stderr.strip()}"
        )
        return errors

    voice_cfg = json.loads(voice_proc.stdout)
    if voice_cfg.get("secrets"):
        errors.append("top-level Compose secrets block is prohibited in Stage A")

    networks = voice_cfg.get("networks") or {}
    if set(networks.keys()) != {"voice_local"} or networks["voice_local"].get("driver") != "bridge":
        errors.append(f"networks must define strictly bridge 'voice_local', got {networks!r}")

    services: dict[str, dict[str, Any]] = voice_cfg.get("services") or {}
    if set(services.keys()) != EXPECTED_ALL_SERVICES:
        errors.append(
            f"voice-local config must render {sorted(EXPECTED_ALL_SERVICES)}, "
            f"got {sorted(services.keys())}"
        )
        return errors

    for name in sorted(EXPECTED_ALL_SERVICES):
        svc = services[name]
        _check_service_common(name, svc, errors)
        if name == "home-assistant":
            _check_home_assistant_service(svc, errors)
        else:
            _check_wyoming_service(name, svc, errors)

    return errors


# ==============================================================================
# 1. Core-only, voice-local, and wildcard rendering
# ==============================================================================


def test_core_only_default_rendering_succeeds_without_env() -> None:
    """Locks in Codex P2 fix (PRRT_kwDOTsVWG87K-u6o): empty env core-only render passes."""
    proc = _run_compose_config(COMPOSE_FILE)
    assert proc.returncode == 0, proc.stderr
    cfg = json.loads(proc.stdout)
    assert cfg.get("name") == "secure-home-ha-stage-a"
    assert set(cfg["services"].keys()) == {"home-assistant"}
    assert "wyoming-whisper" not in cfg["services"]
    assert "wyoming-piper" not in cfg["services"]


@pytest.mark.parametrize("profile", ["voice-local", "*"])
def test_profile_rendering_with_env_example_includes_all_three_services(profile: str) -> None:
    proc = _run_compose_config(
        COMPOSE_FILE,
        profiles=(profile,),
        env_file=ENV_EXAMPLE_FILE,
    )
    assert proc.returncode == 0, proc.stderr
    cfg = json.loads(proc.stdout)
    assert set(cfg["services"].keys()) == EXPECTED_ALL_SERVICES


# ==============================================================================
# 2. Full Stage A security, isolation, digest, and lifecycle validation
# ==============================================================================


def test_shipped_compose_passes_all_ha_o2_invariants() -> None:
    errors = validate_home_assistant_compose(COMPOSE_FILE)
    assert errors == [], "HA-O2 static validation failed:\n  " + "\n  ".join(errors)

    offline_errors = validate_home_assistant_compose(
        COMPOSE_FILE,
        extra_env={"WYOMING_WHISPER_OFFLINE": "1"},
    )
    assert offline_errors == [], (
        "HA-O2 static validation failed with WYOMING_WHISPER_OFFLINE=1:\n  "
        + "\n  ".join(offline_errors)
    )


def test_whisper_offline_env_renders_default_zero_and_explicit_one_while_piper_stays_empty() -> (
    None
):
    """Track 3: default WYOMING_WHISPER_OFFLINE=0 and explicit =1 both render cleanly."""
    # 1. Empty ambient env defaults wyoming-whisper offline flags to "0"/"0"
    default_proc = _run_compose_config(COMPOSE_FILE, profiles=("voice-local",))
    assert default_proc.returncode == 0, default_proc.stderr
    default_cfg = json.loads(default_proc.stdout)
    assert default_cfg["services"]["wyoming-whisper"]["environment"] == {
        "HF_HUB_OFFLINE": "0",
        "WYO_WHISPER_LOCAL_FILES_ONLY": "0",
    }
    assert not default_cfg["services"]["wyoming-piper"].get("environment")

    # 2. Explicit .env.example renders identical "0"/"0"
    env_example_proc = _run_compose_config(
        COMPOSE_FILE,
        profiles=("voice-local",),
        env_file=ENV_EXAMPLE_FILE,
    )
    assert env_example_proc.returncode == 0, env_example_proc.stderr
    env_example_cfg = json.loads(env_example_proc.stdout)
    assert env_example_cfg["services"]["wyoming-whisper"]["environment"] == {
        "HF_HUB_OFFLINE": "0",
        "WYO_WHISPER_LOCAL_FILES_ONLY": "0",
    }
    assert not env_example_cfg["services"]["wyoming-piper"].get("environment")

    # 3. Explicit WYOMING_WHISPER_OFFLINE=1 sets BOTH vars to "1" while piper stays empty
    offline_proc = _run_compose_config(
        COMPOSE_FILE,
        profiles=("voice-local",),
        extra_env={"WYOMING_WHISPER_OFFLINE": "1"},
    )
    assert offline_proc.returncode == 0, offline_proc.stderr
    offline_cfg = json.loads(offline_proc.stdout)
    assert offline_cfg["services"]["wyoming-whisper"]["environment"] == {
        "HF_HUB_OFFLINE": "1",
        "WYO_WHISPER_LOCAL_FILES_ONLY": "1",
    }
    assert not offline_cfg["services"]["wyoming-piper"].get("environment")

    # 4. Invalid WYOMING_WHISPER_OFFLINE values fail strict validation
    for bad_val in ("true", "maybe"):
        bad_errors = validate_home_assistant_compose(
            COMPOSE_FILE,
            extra_env={"WYOMING_WHISPER_OFFLINE": bad_val},
        )
        assert any("must be strictly '0' or '1'" in e for e in bad_errors), bad_errors


def test_env_example_digests_and_keys_match_compose_defaults_verbatim() -> None:
    env_values = _parse_env_file(ENV_EXAMPLE_FILE)
    missing_keys = [k for k in EXPECTED_ENV_KEYS if k not in env_values]
    assert missing_keys == [], f".env.example missing keys: {missing_keys}"

    for digest_key in (
        "HA_IMAGE_DIGEST",
        "WYOMING_WHISPER_IMAGE_DIGEST",
        "WYOMING_PIPER_IMAGE_DIGEST",
    ):
        digest_val = env_values[digest_key]
        match = DIGEST_VALUE_RE.fullmatch(digest_val)
        assert match is not None, f"{digest_key} must be sha256:<64-hex>, got {digest_val!r}"
        assert match.group(1) != ZERO_DIGEST_HEX

    default_cfg = json.loads(_run_compose_config(COMPOSE_FILE, profiles=("voice-local",)).stdout)
    env_cfg = json.loads(
        _run_compose_config(
            COMPOSE_FILE,
            profiles=("voice-local",),
            env_file=ENV_EXAMPLE_FILE,
        ).stdout
    )
    for service_name, env_key in (
        ("home-assistant", "HA_IMAGE_DIGEST"),
        ("wyoming-whisper", "WYOMING_WHISPER_IMAGE_DIGEST"),
        ("wyoming-piper", "WYOMING_PIPER_IMAGE_DIGEST"),
    ):
        default_image = default_cfg["services"][service_name]["image"]
        env_image = env_cfg["services"][service_name]["image"]
        assert default_image == env_image, (
            f"{service_name}: docker-compose.yml default ({default_image}) "
            f"differs from .env.example ({env_image})"
        )
        assert default_image.endswith("@" + env_values[env_key])


# ==============================================================================
# 3. Pi 5 7.9 GiB worst-case memory headroom math (Stage A + Stage B)
# ==============================================================================


def test_pi5_combined_stage_a_and_stage_b_memory_headroom() -> None:
    ha_cfg = json.loads(_run_compose_config(COMPOSE_FILE, profiles=("voice-local",)).stdout)
    stage_a_mib = sum(
        int(_parse_bytes(svc["deploy"]["resources"]["limits"]["memory"]) or 0) // MIB
        for svc in ha_cfg["services"].values()
    )
    assert stage_a_mib == 2048 + 1024 + 512

    pi_proc = _run_compose_config(PI_TEMPLATE_COMPOSE)
    assert pi_proc.returncode == 0, pi_proc.stderr
    pi_cfg = json.loads(pi_proc.stdout)
    stage_b_mib = sum(
        int(_parse_bytes(svc["deploy"]["resources"]["limits"]["memory"]) or 0) // MIB
        for svc in pi_cfg["services"].values()
    )
    assert stage_b_mib == 512 + 256

    combined_mib = stage_a_mib + stage_b_mib
    assert combined_mib == 4352
    headroom_mib = PI5_USABLE_RAM_MIB - combined_mib
    assert headroom_mib >= MIN_OS_HEADROOM_MIB, (
        f"Pi 5 OS/page-cache headroom {headroom_mib} MiB < {MIN_OS_HEADROOM_MIB} MiB"
    )


# ==============================================================================
# 4. Negative controls (mutated copies in tmp_path)
# ==============================================================================


def _write_mutated_compose(tmp_path: Path, transform_fn: Callable[[str], str]) -> Path:
    original = COMPOSE_FILE.read_text(encoding="utf-8")
    mutated = transform_fn(original)
    assert mutated != original, "mutation test setup error: transform produced identical YAML"
    target = tmp_path / "docker-compose.yml"
    target.write_text(mutated, encoding="utf-8")
    return target


def test_rejects_floating_tag(tmp_path: Path) -> None:
    mutated = _write_mutated_compose(
        tmp_path,
        lambda s: re.sub(
            r"ghcr\.io/home-assistant/home-assistant@\$\{[^}]+\}",
            "ghcr.io/home-assistant/home-assistant:stable",
            s,
        ),
    )
    errors = validate_home_assistant_compose(mutated)
    assert any("immutable @sha256 digest" in e for e in errors), errors


def test_rejects_all_zero_placeholder_digest(tmp_path: Path) -> None:
    mutated = _write_mutated_compose(
        tmp_path,
        lambda s: s.replace(
            "sha256:f69e2ed497d2b2254c7646ee985d04c1761a290b6224b03d41bdd62f48490276",
            f"sha256:{ZERO_DIGEST_HEX}",
        ),
    )
    errors = validate_home_assistant_compose(mutated)
    assert any("all-zero placeholder" in e for e in errors), errors


def test_rejects_non_loopback_wyoming_port_and_piper_web_ui_port(tmp_path: Path) -> None:
    mutated_lan = _write_mutated_compose(
        tmp_path,
        lambda s: s.replace("'127.0.0.1:10300:10300'", "'0.0.0.0:10300:10300'"),
    )
    errors_lan = validate_home_assistant_compose(mutated_lan)
    assert any("127.0.0.1:10300->10300" in e for e in errors_lan), errors_lan

    sub = tmp_path / "piper_webui"
    sub.mkdir()
    mutated_webui = _write_mutated_compose(
        sub,
        lambda s: s.replace(
            "- '127.0.0.1:10200:10200'",
            "- '127.0.0.1:10200:10200'\n      - '127.0.0.1:5000:5000'",
        ),
    )
    errors_webui = validate_home_assistant_compose(mutated_webui)
    assert any("5000/tcp" in e for e in errors_webui), errors_webui


def test_rejects_wyoming_network_mode_missing_download_dir_and_disallowed_env(
    tmp_path: Path,
) -> None:
    whisper_net = "    networks:\n      - voice_local\n    ports:\n      - '127.0.0.1:10300:10300'"
    piper_net = (
        "    networks:\n      - voice_local\n    ports:\n"
        "      # Publish ONLY the Wyoming protocol port on loopback."
    )
    whisper_env_block = (
        "    environment:\n"
        "      HF_HUB_OFFLINE: '${WYOMING_WHISPER_OFFLINE:-0}'\n"
        "      WYO_WHISPER_LOCAL_FILES_ONLY: '${WYOMING_WHISPER_OFFLINE:-0}'"
    )

    for idx, mode in enumerate(("host", "service:home-assistant")):
        net_dir = tmp_path / f"net_mode_{idx}"
        net_dir.mkdir()

        def _set_net_mode(text: str, target_mode: str = mode) -> str:
            return text.replace(whisper_net, f"    network_mode: {target_mode}")

        mutated_net = _write_mutated_compose(net_dir, _set_net_mode)
        errors_net = validate_home_assistant_compose(mutated_net)
        assert any("network_mode override is prohibited" in e for e in errors_net), errors_net

    dl_dir = tmp_path / "no_download_dir"
    dl_dir.mkdir()
    mutated_dl = _write_mutated_compose(
        dl_dir,
        lambda s: s.replace("      - '--download-dir'\n      - '/data'\n", "", 1),
    )
    errors_dl = validate_home_assistant_compose(mutated_dl)
    assert any("--download-dir /data" in e for e in errors_dl), errors_dl

    # Reject any unauthorized env vars on wyoming-whisper (tokens/auth headers/extra keys)
    for idx, env_line in enumerate(
        (
            "HF_TOKEN: dummy-placeholder",
            "WYO_WHISPER_HASS_TOKEN: dummy-placeholder",
            "WYO_WHISPER_HASS_TOKEN_FILE: /tmp/dummy",
            "AUTHORIZATION: dummy-header",
        )
    ):
        env_dir = tmp_path / f"whisper_bad_env_{idx}"
        env_dir.mkdir()

        def _inject_whisper_env(text: str, line: str = env_line) -> str:
            return text.replace(whisper_env_block, f"{whisper_env_block}\n      {line}", 1)

        mutated_env = _write_mutated_compose(env_dir, _inject_whisper_env)
        errors_env = validate_home_assistant_compose(mutated_env)
        assert any("wyoming-whisper: environment must be strictly" in e for e in errors_env), (
            errors_env
        )

    # Reject mismatched HF_HUB_OFFLINE vs WYO_WHISPER_LOCAL_FILES_ONLY
    mismatch_dir = tmp_path / "whisper_mismatch"
    mismatch_dir.mkdir()
    mutated_mismatch = _write_mutated_compose(
        mismatch_dir,
        lambda s: s.replace(
            whisper_env_block,
            "    environment:\n      HF_HUB_OFFLINE: '1'\n      WYO_WHISPER_LOCAL_FILES_ONLY: '0'",
            1,
        ),
    )
    errors_mismatch = validate_home_assistant_compose(mutated_mismatch)
    assert any("must match" in e for e in errors_mismatch), errors_mismatch

    # Reject invalid literal values ('maybe', 'true') on wyoming-whisper
    for idx, bad_val in enumerate(("maybe", "true")):
        bad_dir = tmp_path / f"whisper_bad_val_{idx}"
        bad_dir.mkdir()

        def _set_bad_val(text: str, val: str = bad_val) -> str:
            return text.replace(
                whisper_env_block,
                f"    environment:\n      HF_HUB_OFFLINE: '{val}'\n"
                f"      WYO_WHISPER_LOCAL_FILES_ONLY: '{val}'",
                1,
            )

        mutated_bad = _write_mutated_compose(bad_dir, _set_bad_val)
        errors_bad = validate_home_assistant_compose(mutated_bad)
        assert any("must be strictly '0' or '1'" in e for e in errors_bad), errors_bad

    # Reject missing either required offline variable on wyoming-whisper
    for idx, kept_line in enumerate(
        (
            "HF_HUB_OFFLINE: '${WYOMING_WHISPER_OFFLINE:-0}'",
            "WYO_WHISPER_LOCAL_FILES_ONLY: '${WYOMING_WHISPER_OFFLINE:-0}'",
        )
    ):
        miss_dir = tmp_path / f"whisper_missing_var_{idx}"
        miss_dir.mkdir()

        def _drop_one_var(text: str, line: str = kept_line) -> str:
            return text.replace(whisper_env_block, f"    environment:\n      {line}", 1)

        mutated_miss = _write_mutated_compose(miss_dir, _drop_one_var)
        errors_miss = validate_home_assistant_compose(mutated_miss)
        assert any("wyoming-whisper: environment must be strictly" in e for e in errors_miss), (
            errors_miss
        )

    # Reject ANY environment variable on wyoming-piper (even offline flags or auth vars)
    for idx, env_line in enumerate(
        (
            "HF_HUB_OFFLINE: '1'",
            "AUTHORIZATION: dummy-header",
            "WYO_PIPER_HASS_TOKEN: dummy-placeholder",
        )
    ):
        piper_dir = tmp_path / f"piper_env_{idx}"
        piper_dir.mkdir()

        def _inject_piper_env(text: str, line: str = env_line) -> str:
            return text.replace(piper_net, f"    environment:\n      {line}\n{piper_net}", 1)

        mutated_piper = _write_mutated_compose(piper_dir, _inject_piper_env)
        errors_piper = validate_home_assistant_compose(mutated_piper)
        assert any("environment must be empty on wyoming-piper" in e for e in errors_piper), (
            errors_piper
        )


def test_rejects_privileged_true_and_omitted_privileged_false(tmp_path: Path) -> None:
    mutated_true = _write_mutated_compose(
        tmp_path,
        lambda s: s.replace("privileged: false", "privileged: true", 1),
    )
    errors_true = validate_home_assistant_compose(mutated_true)
    assert any("privileged: true" in e for e in errors_true), errors_true

    sub = tmp_path / "omitted_priv"
    sub.mkdir()
    mutated_omitted = _write_mutated_compose(
        sub,
        lambda s: s.replace("    privileged: false\n", "", 1),
    )
    errors_omitted = validate_home_assistant_compose(mutated_omitted)
    assert any("explicitly declare 'privileged: false'" in e for e in errors_omitted), (
        errors_omitted
    )


@pytest.mark.parametrize(
    "weak_opt",
    [
        "seccomp=unconfined",
        "apparmor=unconfined",
    ],
)
def test_rejects_weakened_security_opt(tmp_path: Path, weak_opt: str) -> None:
    mutated = _write_mutated_compose(
        tmp_path,
        lambda s: s.replace(
            "      - no-new-privileges:true",
            f"      - no-new-privileges:true\n      - {weak_opt}",
            1,
        ),
    )
    errors = validate_home_assistant_compose(mutated)
    assert any("security_opt must be strictly" in e for e in errors), errors


def test_rejects_devices_and_device_cgroup_rules(tmp_path: Path) -> None:
    dev_dir = tmp_path / "devices"
    dev_dir.mkdir()
    mutated_dev = _write_mutated_compose(
        dev_dir,
        lambda s: s.replace(
            "    environment:\n      TZ: '${TZ:-America/Chicago}'",
            "    devices:\n      - '/dev/ttyUSB0:/dev/ttyUSB0'\n"
            "    environment:\n      TZ: '${TZ:-America/Chicago}'",
            1,
        ),
    )
    errors_dev = validate_home_assistant_compose(mutated_dev)
    assert any("devices must be empty" in e for e in errors_dev), errors_dev

    rule_dir = tmp_path / "cgroup_rules"
    rule_dir.mkdir()
    mutated_rule = _write_mutated_compose(
        rule_dir,
        lambda s: s.replace(
            "    environment:\n      TZ: '${TZ:-America/Chicago}'",
            "    device_cgroup_rules:\n      - 'c 189:* rmw'\n"
            "    environment:\n      TZ: '${TZ:-America/Chicago}'",
            1,
        ),
    )
    errors_rule = validate_home_assistant_compose(mutated_rule)
    assert any("device_cgroup_rules are prohibited" in e for e in errors_rule), errors_rule


@pytest.mark.parametrize("ns_field", ["pid", "ipc", "uts", "cgroup", "userns_mode"])
def test_rejects_host_namespace_overrides(tmp_path: Path, ns_field: str) -> None:
    mutated = _write_mutated_compose(
        tmp_path,
        lambda s: s.replace(
            "    environment:\n      TZ: '${TZ:-America/Chicago}'",
            f"    {ns_field}: host\n    environment:\n      TZ: '${{TZ:-America/Chicago}}'",
            1,
        ),
    )
    errors = validate_home_assistant_compose(mutated)
    assert any(f"namespace override {ns_field!r} is prohibited" in e for e in errors), errors


def test_rejects_disabled_healthcheck(tmp_path: Path) -> None:
    mutated = _write_mutated_compose(
        tmp_path,
        lambda s: s.replace(
            "    healthcheck:\n      test:",
            "    healthcheck:\n      disable: true\n      test:",
            1,
        ),
    )
    errors = validate_home_assistant_compose(mutated)
    assert any("healthcheck must not be disabled" in e for e in errors), errors


def test_rejects_non_tcp_wyoming_port_protocol(tmp_path: Path) -> None:
    mutated = _write_mutated_compose(
        tmp_path,
        lambda s: s.replace("'127.0.0.1:10300:10300'", "'127.0.0.1:10300:10300/udp'"),
    )
    errors = validate_home_assistant_compose(mutated)
    assert any("127.0.0.1:10300->10300/tcp" in e for e in errors), errors


def test_rejects_non_bind_volume_types(tmp_path: Path) -> None:
    ha_dir = tmp_path / "ha_tmpfs"
    ha_dir.mkdir()
    mutated_ha = _write_mutated_compose(
        ha_dir,
        lambda s: s.replace(
            "    volumes:\n"
            "      - type: bind\n"
            "        source: '${HA_CONFIG_DIR:-/var/lib/home-assistant/config}'\n"
            "        target: /config\n"
            "        read_only: false",
            "    volumes:\n      - type: tmpfs\n        target: /config",
            1,
        ),
    )
    errors_ha = validate_home_assistant_compose(mutated_ha)
    assert any("home-assistant: volume mount type must be 'bind'" in e for e in errors_ha), (
        errors_ha
    )

    wyoming_dir = tmp_path / "wyoming_named_vol"
    wyoming_dir.mkdir()
    mutated_wyoming = _write_mutated_compose(
        wyoming_dir,
        lambda s: (
            s.replace(
                "    volumes:\n"
                "      - type: bind\n"
                "        source: '${HA_WYOMING_DIR:-/var/lib/home-assistant/wyoming}/whisper'\n"
                "        target: /data\n"
                "        read_only: false",
                "    volumes:\n"
                "      - type: volume\n"
                "        source: whisper_vol\n"
                "        target: /data",
                1,
            )
            + "\nvolumes:\n  whisper_vol: {}\n"
        ),
    )
    errors_wyoming = validate_home_assistant_compose(mutated_wyoming)
    assert any("wyoming-whisper: volume mount type must be 'bind'" in e for e in errors_wyoming), (
        errors_wyoming
    )


def test_rejects_forbidden_capability_and_wyoming_cap_add(tmp_path: Path) -> None:
    mutated_ha = _write_mutated_compose(
        tmp_path,
        lambda s: s.replace("      - SETUID", "      - SETUID\n      - SYS_ADMIN", 1),
    )
    errors_ha = validate_home_assistant_compose(mutated_ha)
    assert any("SYS_ADMIN" in e for e in errors_ha), errors_ha

    sub = tmp_path / "wyoming_cap"
    sub.mkdir()
    whisper_vol = (
        "    volumes:\n"
        "      - type: bind\n"
        "        source: '${HA_WYOMING_DIR:-/var/lib/home-assistant/wyoming}/whisper'"
    )
    mutated_wyoming = _write_mutated_compose(
        sub,
        lambda s: s.replace(
            whisper_vol,
            f"    cap_add:\n      - NET_RAW\n{whisper_vol}",
        ),
    )
    errors_wyoming = validate_home_assistant_compose(mutated_wyoming)
    assert any("zero cap_add" in e for e in errors_wyoming), errors_wyoming


@pytest.mark.parametrize(
    "forbidden_source",
    [
        "/run/secure-home/secrets",
        "/var/run/docker.sock",
    ],
)
def test_rejects_forbidden_host_mounts(tmp_path: Path, forbidden_source: str) -> None:
    mutated = _write_mutated_compose(
        tmp_path,
        lambda s: s.replace(
            "        target: /config\n        read_only: false",
            f"        target: /config\n        read_only: false\n"
            f"      - type: bind\n        source: {forbidden_source}\n        target: /forbidden",
        ),
    )
    errors = validate_home_assistant_compose(mutated)
    assert any("forbidden host mount" in e for e in errors), errors


def test_rejects_wyoming_mounting_home_assistant_config(tmp_path: Path) -> None:
    mutated = _write_mutated_compose(
        tmp_path,
        lambda s: s.replace(
            "source: '${HA_WYOMING_DIR:-/var/lib/home-assistant/wyoming}/whisper'",
            "source: '/var/lib/home-assistant/config'",
        ),
    )
    errors = validate_home_assistant_compose(mutated)
    assert any("/var/lib/home-assistant/config" in e for e in errors), errors


def test_rejects_missing_memory_limit_and_missing_stop_grace_period(tmp_path: Path) -> None:
    mutated_mem = _write_mutated_compose(
        tmp_path,
        lambda s: s.replace("          memory: 2048M\n", "", 1),
    )
    errors_mem = validate_home_assistant_compose(mutated_mem)
    assert any("memory limit" in e for e in errors_mem), errors_mem

    sub = tmp_path / "no_grace"
    sub.mkdir()
    mutated_grace = _write_mutated_compose(
        sub,
        lambda s: s.replace("    stop_grace_period: 60s\n", "", 1),
    )
    errors_grace = validate_home_assistant_compose(mutated_grace)
    assert any("stop_grace_period" in e for e in errors_grace), errors_grace


def test_rejects_required_var_interpolation_breaking_core_only_startup(tmp_path: Path) -> None:
    """Reproduces Codex P2 PRRT_kwDOTsVWG87K-u6o: `${VAR:?err}` breaks core-only startup."""
    whisper_default = (
        "${WYOMING_WHISPER_IMAGE_DIGEST:-"
        "sha256:cc2de7bc4e63d71761c549acc122401f7f72f525514f5986345008f749a98930}"
    )
    mutated = _write_mutated_compose(
        tmp_path,
        lambda s: s.replace(
            whisper_default,
            "${WYOMING_WHISPER_IMAGE_DIGEST:?Set pinned linux/arm64 SHA-256 digest}",
        ),
    )
    errors = validate_home_assistant_compose(mutated)
    assert any("core-only docker compose config failed" in e for e in errors), errors


def test_rejects_compose_secrets_block(tmp_path: Path) -> None:
    dummy_file = tmp_path / "dummy.txt"
    dummy_file.write_text("placeholder\n", encoding="utf-8")

    # Case 1: unused top-level `secrets:` block (pruned by Compose config JSON, caught on source)
    mutated_top = _write_mutated_compose(
        tmp_path,
        lambda s: s + f"\nsecrets:\n  dummy_item:\n    file: '{dummy_file}'\n",
    )
    errors_top = validate_home_assistant_compose(mutated_top)
    assert any("top-level Compose secrets block is prohibited" in e for e in errors_top), errors_top

    # Case 2: service-attached secret (present in rendered Compose JSON too)
    svc_dir = tmp_path / "svc_secret"
    svc_dir.mkdir()
    mutated_svc = _write_mutated_compose(
        svc_dir,
        lambda s: (
            s.replace(
                "    environment:\n      TZ: '${TZ:-America/Chicago}'",
                "    environment:\n      TZ: '${TZ:-America/Chicago}'\n"
                "    secrets:\n      - dummy_item",
                1,
            )
            + f"\nsecrets:\n  dummy_item:\n    file: '{dummy_file}'\n"
        ),
    )
    errors_svc = validate_home_assistant_compose(mutated_svc)
    assert any("Compose secrets are prohibited" in e for e in errors_svc), errors_svc


# ==============================================================================
# 5. Hygiene, governance compliance, and runbook parity
# ==============================================================================


def test_deploy_home_assistant_has_zero_adv_g46_claims_and_zero_household_identifiers() -> None:
    tracked_files = sorted(p for p in DEPLOY_HA_DIR.rglob("*") if p.is_file())
    assert {p.name for p in tracked_files} == {"docker-compose.yml", ".env.example", "README.md"}

    for path in tracked_files:
        text = path.read_text(encoding="utf-8")
        rel = path.relative_to(REPO_ROOT)

        for claim_name, pattern in GOVERNANCE_CLAIM_PATTERNS:
            match = pattern.search(text)
            assert match is None, (
                f"{rel} triggers Tier-1 ADV-G46 claim {claim_name!r}: {match.group(0)!r}"
            )

        assert RFC1918_RE.search(text) is None, f"{rel} contains an RFC 1918 private IP"
        assert MAC_ADDR_RE.search(text) is None, f"{rel} contains a MAC address"
        assert TAILNET_DOMAIN_RE.search(text) is None, f"{rel} contains a .ts.net domain"
        assert SECRET_ASSIGNMENT_RE.search(text) is None, (
            f"{rel} contains a secret-shaped assignment"
        )


def _extract_whisper_cache_check_snippet(md_path: Path) -> str:
    """Extract and dedent the documented Whisper offline cache-readiness bash snippet."""
    text = md_path.read_text(encoding="utf-8")
    fence_re = re.compile(r"^([ \t]*)```bash\s*\n(.*?)^\1```[ \t]*$", re.MULTILINE | re.DOTALL)
    matches: list[str] = []
    for match in fence_re.finditer(text):
        indent = match.group(1)
        body = (
            "\n".join(
                ln[len(indent) :] if ln.startswith(indent) else ln
                for ln in match.group(2).splitlines()
            )
            + "\n"
        )
        if "resolve_hf_snapshot()" in body and "models--rhasspy--faster-whisper-tiny-int8" in body:
            matches.append(body)
    assert len(matches) == 1, f"expected 1 Whisper cache-check bash snippet in {md_path}"
    return matches[0]


def _seed_valid_hf_whisper_cache(
    cache_root: Path,
    *,
    vocab_name: str = "vocabulary.txt",
    model_rev: str = "1111111111111111111111111111111111111111",
    tok_rev: str = "2222222222222222222222222222222222222222",
) -> tuple[Path, Path]:
    """Create a realistic Hugging Face symlinked cache tree (refs/snapshots/blobs)."""
    model_repo = cache_root / "models--rhasspy--faster-whisper-tiny-int8"
    tok_repo = cache_root / "hub" / "models--openai--whisper-tiny"

    for repo, rev, file_payloads in (
        (
            model_repo,
            model_rev,
            {
                "config.json": b'{"model":"tiny-int8"}\n',
                "model.bin": b"FAKE_WEIGHTS_BYTES",
                vocab_name: b'["hello"]\n' if vocab_name.endswith(".json") else b"hello\n",
            },
        ),
        (
            tok_repo,
            tok_rev,
            {
                "tokenizer.json": b'{"version":"1.0"}\n',
            },
        ),
    ):
        (repo / "refs").mkdir(parents=True, exist_ok=True)
        (repo / "refs" / "main").write_text(f"{rev}\n", encoding="utf-8")
        blobs_dir = repo / "blobs"
        blobs_dir.mkdir(parents=True, exist_ok=True)
        snap_dir = repo / "snapshots" / rev
        snap_dir.mkdir(parents=True, exist_ok=True)
        for idx, (fname, payload) in enumerate(file_payloads.items(), 1):
            blob = blobs_dir / f"blob{idx:02d}"
            blob.write_bytes(payload)
            (snap_dir / fname).symlink_to(Path("..") / ".." / "blobs" / blob.name)

    return model_repo, tok_repo


def test_whisper_offline_cache_layout_verification_command(tmp_path: Path) -> None:
    """Execute the ACTUAL documented Whisper cache-readiness snippet from README & runbook."""
    readme_snippet = _extract_whisper_cache_check_snippet(HA_README_FILE)
    runbook_snippet = _extract_whisper_cache_check_snippet(LIFECYCLE_RUNBOOK)
    assert readme_snippet == runbook_snippet, (
        "Whisper cache-readiness snippet drifted between deploy/home-assistant/README.md "
        "and docs/operations/home-assistant-container-lifecycle.md"
    )

    syntax = subprocess.run(
        ["bash", "-n"],
        input=readme_snippet,
        capture_output=True,
        text=True,
        check=False,
    )
    assert syntax.returncode == 0, f"bash -n failed: {syntax.stderr}"

    def _run_check(cache_dir: Path) -> subprocess.CompletedProcess[str]:
        env = dict(os.environ)
        env["WHISPER_DIR"] = str(cache_dir)
        return subprocess.run(
            ["bash", "-c", readme_snippet],
            env=env,
            capture_output=True,
            text=True,
            check=False,
        )

    # 1. Valid HF symlinked cache (vocabulary.txt and vocabulary.json variants) -> exit 0
    for vocab_name in ("vocabulary.txt", "vocabulary.json"):
        ok_root = tmp_path / f"valid-{vocab_name}"
        _seed_valid_hf_whisper_cache(ok_root, vocab_name=vocab_name)
        res_ok = _run_check(ok_root)
        assert res_ok.returncode == 0, res_ok.stdout + res_ok.stderr
        assert "OK: Whisper model and tokenizer caches verified" in res_ok.stdout

    # 2. Empty cache root & unreadable WHISPER_DIR (000) -> fail closed
    empty_root = tmp_path / "empty-root"
    empty_root.mkdir()
    assert _run_check(empty_root).returncode != 0

    if os.geteuid() != 0:
        unreadable_root = tmp_path / "unreadable-whisper-dir"
        _seed_valid_hf_whisper_cache(unreadable_root)
        unreadable_root.chmod(0o000)
        try:
            res_unr = _run_check(unreadable_root)
            assert res_unr.returncode != 0
            assert "UNREADABLE_WHISPER_DIR" in res_unr.stderr
        finally:
            unreadable_root.chmod(0o755)

    # 3. Incomplete downloads: blobs/*.incomplete (model, tokenizer, AND symlinked blobs/) + 0-byte
    for side in ("model", "tokenizer"):
        inc_root = tmp_path / f"incomplete-{side}"
        m_repo, t_repo = _seed_valid_hf_whisper_cache(inc_root)
        target_repo = m_repo if side == "model" else t_repo
        (target_repo / "blobs" / "deadbeef.incomplete").write_bytes(b"partial")
        res_inc = _run_check(inc_root)
        assert res_inc.returncode != 0, f"expected failure for {side} incomplete blob"
        assert "INCOMPLETE_DOWNLOAD_BLOB" in res_inc.stderr

    sym_blobs_root = tmp_path / "symlinked-blobs-incomplete"
    sym_m_repo, _ = _seed_valid_hf_whisper_cache(sym_blobs_root)
    external_blobs = tmp_path / "external-blobs-store"
    shutil.move(str(sym_m_repo / "blobs"), str(external_blobs))
    (sym_m_repo / "blobs").symlink_to(external_blobs)
    (external_blobs / "partial.incomplete").write_bytes(b"partial")
    res_sym_blobs = _run_check(sym_blobs_root)
    assert res_sym_blobs.returncode != 0
    assert "INCOMPLETE_DOWNLOAD_BLOB" in res_sym_blobs.stderr

    # 3b. Defect 3: unlistable blobs/ (chmod 111 with +x so symlinks still resolve!) and
    #     failing `find` stub MUST fail closed with BLOBS_SCAN_FAILED (no silent errexit drop!)
    if os.geteuid() != 0:
        unlistable_root = tmp_path / "unlistable-blobs"
        ul_m_repo, _ = _seed_valid_hf_whisper_cache(unlistable_root)
        blobs_dir = ul_m_repo / "blobs"
        (blobs_dir / "hidden.incomplete").write_bytes(b"partial")
        blobs_dir.chmod(0o111)
        try:
            res_ul = _run_check(unlistable_root)
            assert res_ul.returncode != 0, res_ul.stdout + res_ul.stderr
            assert "BLOBS_SCAN_FAILED" in res_ul.stderr
        finally:
            blobs_dir.chmod(0o755)

    find_fail_root = tmp_path / "find-fail-stub"
    _seed_valid_hf_whisper_cache(find_fail_root)
    stub_find_bin = tmp_path / "stub-find-bin"
    stub_find_bin.mkdir()
    stub_find = stub_find_bin / "find"
    stub_find.write_text(
        '#!/usr/bin/env bash\necho "find: simulated permission error" >&2\nexit 1\n',
        encoding="utf-8",
    )
    stub_find.chmod(0o755)
    find_fail_env = dict(os.environ)
    find_fail_env["WHISPER_DIR"] = str(find_fail_root)
    find_fail_env["PATH"] = f"{stub_find_bin}:{find_fail_env['PATH']}"
    res_find_fail = subprocess.run(
        ["bash", "-c", readme_snippet],
        env=find_fail_env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert res_find_fail.returncode != 0, res_find_fail.stdout + res_find_fail.stderr
    assert "BLOBS_SCAN_FAILED" in res_find_fail.stderr

    for label, rel_target in (
        (
            "zero-byte-model-bin",
            "models--rhasspy--faster-whisper-tiny-int8/snapshots/rev/model.bin",
        ),
        (
            "zero-byte-tokenizer",
            "hub/models--openai--whisper-tiny/snapshots/rev/tokenizer.json",
        ),
    ):
        z_root = tmp_path / label
        _seed_valid_hf_whisper_cache(z_root, model_rev="rev", tok_rev="rev")
        resolved_blob = (z_root / rel_target).resolve()
        resolved_blob.write_bytes(b"")
        res_zero = _run_check(z_root)
        assert res_zero.returncode != 0, f"expected failure for {label}"
        assert "MISSING_OR_EMPTY_FILE" in res_zero.stderr

    # 4. Empty refs/, missing refs/main, empty refs/main, multiline, embedded CR, glob chars,
    #    path traversal, and refs/main pointing to nonexistent snapshots/<rev>
    ref_cases: tuple[tuple[str, Callable[[Path], Any]], ...] = (
        ("empty-refs-dir", lambda m: (m / "refs" / "main").unlink()),
        ("empty-refs-main", lambda m: (m / "refs" / "main").write_text("", encoding="utf-8")),
        (
            "multiline-refs-main-no-trailing-nl",
            lambda m: (m / "refs" / "main").write_text("rev1\nrev2", encoding="utf-8"),
        ),
        (
            "embedded-cr-refs-main",
            lambda m: (m / "refs" / "main").write_bytes(b"a\rb\n"),
        ),
        (
            "glob-star-refs-main",
            lambda m: (m / "refs" / "main").write_text("rev*\n", encoding="utf-8"),
        ),
        (
            "glob-qmark-refs-main",
            lambda m: (m / "refs" / "main").write_text("rev?\n", encoding="utf-8"),
        ),
        (
            "glob-bracket-refs-main",
            lambda m: (m / "refs" / "main").write_text("rev[a]\n", encoding="utf-8"),
        ),
        (
            "path-traversal-refs-main",
            lambda m: (m / "refs" / "main").write_text("../escape\n", encoding="utf-8"),
        ),
        (
            "missing-snapshot-target",
            lambda m: (m / "refs" / "main").write_text("nonexistentrev\n", encoding="utf-8"),
        ),
    )
    for case_name, mutator in ref_cases:
        ref_root = tmp_path / case_name
        m_repo, _ = _seed_valid_hf_whisper_cache(ref_root)
        mutator(m_repo)
        res_ref = _run_check(ref_root)
        assert res_ref.returncode != 0, f"expected failure for {case_name}"

    # 5. Missing weights, missing config.json, missing vocabulary.*, missing tokenizer.json
    for missing_case, rel_unlink in (
        ("missing-model-bin", "models--rhasspy--faster-whisper-tiny-int8/snapshots/rev/model.bin"),
        ("missing-config", "models--rhasspy--faster-whisper-tiny-int8/snapshots/rev/config.json"),
        (
            "missing-vocab",
            "models--rhasspy--faster-whisper-tiny-int8/snapshots/rev/vocabulary.txt",
        ),
        ("missing-tokenizer", "hub/models--openai--whisper-tiny/snapshots/rev/tokenizer.json"),
    ):
        miss_root = tmp_path / missing_case
        _seed_valid_hf_whisper_cache(miss_root, model_rev="rev", tok_rev="rev")
        (miss_root / rel_unlink).unlink()
        res_miss = _run_check(miss_root)
        assert res_miss.returncode != 0, f"expected failure for {missing_case}"

    # 6. Dangling symlinks on model.bin, config.json, vocabulary.txt, and tokenizer.json
    for dangle_case, rel_link in (
        ("dangling-model-bin", "models--rhasspy--faster-whisper-tiny-int8/snapshots/rev/model.bin"),
        ("dangling-config", "models--rhasspy--faster-whisper-tiny-int8/snapshots/rev/config.json"),
        (
            "dangling-vocab",
            "models--rhasspy--faster-whisper-tiny-int8/snapshots/rev/vocabulary.txt",
        ),
        ("dangling-tokenizer", "hub/models--openai--whisper-tiny/snapshots/rev/tokenizer.json"),
    ):
        d_root = tmp_path / dangle_case
        _seed_valid_hf_whisper_cache(d_root, model_rev="rev", tok_rev="rev")
        blob_target = (d_root / rel_link).resolve()
        blob_target.unlink()
        assert (d_root / rel_link).is_symlink()
        res_d = _run_check(d_root)
        assert res_d.returncode != 0, f"expected failure for {dangle_case}"


def _extract_fenced_bash_snippet(
    md_path: Path, predicate: Callable[[str], bool], label: str
) -> str:
    """Extract and dedent exactly one fenced ```bash block matching predicate."""
    text = md_path.read_text(encoding="utf-8")
    fence_re = re.compile(r"^([ \t]*)```bash\s*\n(.*?)^\1```[ \t]*$", re.MULTILINE | re.DOTALL)
    matches: list[str] = []
    for match in fence_re.finditer(text):
        indent = match.group(1)
        body = (
            "\n".join(
                ln[len(indent) :] if ln.startswith(indent) else ln
                for ln in match.group(2).splitlines()
            )
            + "\n"
        )
        if predicate(body):
            matches.append(body)
    assert len(matches) == 1, f"expected 1 {label} bash snippet in {md_path}, got {len(matches)}"
    return matches[0]


def test_ha_password_recovery_snippet_and_pinned_parser_behavior(tmp_path: Path) -> None:
    """Defect 1: verify interactive in-container HA password reset snippet + 2026.12.4 parser."""
    # 1. Extract verbatim snippets from BOTH README and lifecycle runbook; enforce parity + hygiene
    readme_snippet = _extract_fenced_bash_snippet(
        HA_README_FILE,
        lambda b: "from homeassistant.scripts import auth" in b and "change_password" in b,
        "HA password recovery",
    )
    runbook_snippet = _extract_fenced_bash_snippet(
        LIFECYCLE_RUNBOOK,
        lambda b: "from homeassistant.scripts import auth" in b and "change_password" in b,
        "HA password recovery",
    )
    assert readme_snippet == runbook_snippet, (
        "HA password-recovery snippet drifted between deploy/home-assistant/README.md "
        "and docs/operations/home-assistant-container-lifecycle.md"
    )
    syntax = subprocess.run(
        ["bash", "-n"],
        input=readme_snippet,
        capture_output=True,
        text=True,
        check=False,
    )
    assert syntax.returncode == 0, f"bash -n failed: {syntax.stderr}"

    # Ensure neither doc recommends broken `--script auth ... --` or plaintext password in argv
    for doc_path in (HA_README_FILE, LIFECYCLE_RUNBOOK):
        doc_text = doc_path.read_text(encoding="utf-8")
        assert "--script auth -c /config change_password --" not in doc_text
        assert "--script auth -c /config validate --" not in doc_text
    assert "--script" not in readme_snippet
    assert "HA_NEW_PASS" not in readme_snippet
    assert "NEW_PASSWORD" not in readme_snippet

    # 2. Reproduce pinned HA 2026.12.4 outer parser (`--script`, nargs=argparse.REMAINDER) proving
    #    why passing `--` after `--script auth` fails with exit 2 and leaks the password to stderr!
    outer = argparse.ArgumentParser(prog="hass")
    outer.add_argument("--script", nargs=argparse.REMAINDER)
    outer_err = io.StringIO()
    with (
        contextlib.redirect_stderr(outer_err),
        pytest.raises(SystemExit) as exc_info,
    ):
        outer.parse_args(
            [
                "--script",
                "auth",
                "-c",
                "/config",
                "change_password",
                "--",
                "owner",
                "SynthPass123!",
            ]
        )
    assert exc_info.value.code == 2
    assert "SynthPass123!" in outer_err.getvalue()

    # 3. Synthetic `homeassistant.scripts.auth` package reproducing 2026.12.4 auth.py behavior
    fake_pkg_root = tmp_path / "fake_ha_pkg"
    scripts_dir = fake_pkg_root / "homeassistant" / "scripts"
    scripts_dir.mkdir(parents=True)
    (fake_pkg_root / "homeassistant" / "__init__.py").write_text("", encoding="utf-8")
    (scripts_dir / "__init__.py").write_text("", encoding="utf-8")
    (scripts_dir / "auth.py").write_text(
        "import argparse, json, os, sys\n"
        "from pathlib import Path\n"
        "\n"
        "def run(args):\n"
        "    mode = os.environ.get('FAKE_HA_AUTH_MODE', 'normal')\n"
        "    if mode == 'force_sys_exit_leak':\n"
        "        sys.stderr.write(f'error: unrecognized arguments: {args[-1]}\\n')\n"
        "        raise SystemExit(2)\n"
        "    parser = argparse.ArgumentParser(prog='hass --script auth')\n"
        "    parser.add_argument('-c', '--config', required=True)\n"
        "    sub = parser.add_subparsers(dest='func', required=True)\n"
        "    cp = sub.add_parser('change_password')\n"
        "    cp.add_argument('username')\n"
        "    cp.add_argument('password')\n"
        "    vp = sub.add_parser('validate')\n"
        "    vp.add_argument('username')\n"
        "    vp.add_argument('password')\n"
        "    ns = parser.parse_args(args)\n"
        "    store_path = Path(os.environ['FAKE_HA_USERS_FILE'])\n"
        "    users = json.loads(store_path.read_text(encoding='utf-8'))\n"
        "    if ns.func == 'change_password':\n"
        "        if ns.username not in users:\n"
        "            print('User not found')\n"
        "            return\n"
        "        users[ns.username] = ns.password\n"
        "        store_path.write_text(json.dumps(users), encoding='utf-8')\n"
        "        print('Password changed')\n"
        "        return\n"
        "    if ns.func == 'validate':\n"
        "        if mode == 'validate_fail' or users.get(ns.username) != ns.password:\n"
        "            print('Auth invalid')\n"
        "            return\n"
        "        print('Auth valid')\n"
        "        return\n",
        encoding="utf-8",
    )

    # 4. Stub `sudo` logging every invocation argv and dispatching docker exec / compose restart
    stub_bin = tmp_path / "stub-sudo-bin"
    stub_bin.mkdir()
    sudo_stub = stub_bin / "sudo"
    sudo_stub.write_text(
        f"#!{sys.executable}\n"
        "import json, os, subprocess, sys\n"
        "from pathlib import Path\n"
        "argv = sys.argv[1:]\n"
        "with Path(os.environ['STUB_SUDO_LOG']).open('a', encoding='utf-8') as fh:\n"
        "    fh.write(json.dumps(argv) + '\\n')\n"
        "if (\n"
        "    len(argv) >= 7\n"
        "    and argv[:6] == ['docker', 'exec', '-it', 'home-assistant', 'python3', '-c']\n"
        "):\n"
        "    env = dict(os.environ)\n"
        "    env['PYTHONPATH'] = os.environ['FAKE_HA_PKG_ROOT']\n"
        "    res = subprocess.run([sys.executable, '-c', argv[6]], env=env, check=False)\n"
        "    sys.exit(res.returncode)\n"
        "if argv == [\n"
        "    'docker', 'compose', '-f',\n"
        "    '/opt/secure-home/home-assistant/docker-compose.yml',\n"
        "    'restart', 'home-assistant',\n"
        "]:\n"
        "    Path(os.environ['STUB_RESTART_LOG']).write_text('restarted\\n', encoding='utf-8')\n"
        "    sys.exit(0)\n"
        "sys.stderr.write(f'Unexpected sudo argv: {argv!r}\\n')\n"
        "sys.exit(99)\n",
        encoding="utf-8",
    )
    sudo_stub.chmod(0o755)

    def _run_pty_case(
        case_name: str,
        username: str,
        password: str,
        confirm: str,
        *,
        auth_mode: str = "normal",
    ) -> tuple[int, str, dict[str, str], list[list[str]], bool]:
        case_dir = tmp_path / f"case-{case_name}"
        case_dir.mkdir()
        users_file = case_dir / "users.json"
        users_file.write_text(json.dumps({"owner": "InitialSynth0!"}), encoding="utf-8")
        sudo_log = case_dir / "sudo.jsonl"
        restart_log = case_dir / "restart.txt"

        master_fd, slave_fd = pty.openpty()
        env = {
            **os.environ,
            "PATH": f"{stub_bin}:{os.environ['PATH']}",
            "FAKE_HA_PKG_ROOT": str(fake_pkg_root),
            "FAKE_HA_USERS_FILE": str(users_file),
            "FAKE_HA_AUTH_MODE": auth_mode,
            "STUB_SUDO_LOG": str(sudo_log),
            "STUB_RESTART_LOG": str(restart_log),
        }

        def _setup_ctty() -> None:
            os.setsid()
            fcntl.ioctl(slave_fd, termios.TIOCSCTTY, 0)

        proc = subprocess.Popen(
            ["bash", "-c", readme_snippet],
            stdin=slave_fd,
            stdout=slave_fd,
            stderr=slave_fd,
            env=env,
            preexec_fn=_setup_ctty,
            close_fds=True,
        )
        os.close(slave_fd)

        prompts: list[tuple[str, str]] = [
            ("Username:", username),
            ("New password:", password),
            ("Confirm new password:", confirm),
        ]
        prompt_idx = 0
        chunks: list[bytes] = []
        try:
            while True:
                ready, _, _ = select.select([master_fd], [], [], 10.0)
                if not ready:
                    proc.kill()
                    raise AssertionError(
                        f"{case_name}: PTY timed out; output so far: {b''.join(chunks)!r}"
                    )
                try:
                    data = os.read(master_fd, 4096)
                except OSError:
                    break
                if not data:
                    break
                chunks.append(data)
                so_far = b"".join(chunks).decode("utf-8", errors="replace")
                while prompt_idx < len(prompts) and prompts[prompt_idx][0] in so_far:
                    os.write(master_fd, (prompts[prompt_idx][1] + "\n").encode("utf-8"))
                    prompt_idx += 1
        finally:
            os.close(master_fd)
        rc = proc.wait(timeout=10.0)
        output = b"".join(chunks).decode("utf-8", errors="replace")
        final_users = json.loads(users_file.read_text(encoding="utf-8"))
        sudo_calls = [
            json.loads(ln)
            for ln in (
                sudo_log.read_text(encoding="utf-8").splitlines() if sudo_log.is_file() else []
            )
            if ln.strip()
        ]
        return rc, output, final_users, sudo_calls, restart_log.is_file()

    # 5a. Normal synthetic password + leading-dash synthetic passwords (`-SynthDash99!`, `--help`)
    for tag, pw in (
        ("normal", "SynthPass123!"),
        ("leading-dash", "-SynthDash99!"),
        ("double-dash-help", "--help"),
    ):
        rc, out, users, sudo_calls, restarted = _run_pty_case(tag, "owner", pw, pw)
        assert rc == 0, f"{tag}: rc={rc}, output={out!r}"
        assert "OK: Password changed and validated" in out
        assert users["owner"] == pw
        assert restarted is True
        assert pw not in out, f"{tag}: password leaked in PTY output!"
        assert all(pw not in " ".join(call) for call in sudo_calls), (
            f"{tag}: password leaked in sudo argv!"
        )

    # 5b. Unknown user (`User not found` with exit 0 from auth.run) -> fails closed, no restart
    rc_u, out_u, users_u, sudo_u, rest_u = _run_pty_case(
        "unknown-user", "ghost", "SynthGhost99!", "SynthGhost99!"
    )
    assert rc_u != 0
    assert rest_u is False
    assert users_u["owner"] == "InitialSynth0!"
    assert "SynthGhost99!" not in out_u
    assert all("SynthGhost99!" not in " ".join(c) for c in sudo_u)

    # 5c. Validation failure (`Auth invalid` with exit 0 from auth.run) -> fails closed, no restart
    rc_v, out_v, _, _, rest_v = _run_pty_case(
        "validate-fail", "owner", "SynthValFail9!", "SynthValFail9!", auth_mode="validate_fail"
    )
    assert rc_v != 0
    assert rest_v is False
    assert "SynthValFail9!" not in out_v

    # 5d. Mismatched confirmation -> fails closed, store untouched, no restart, zero leak
    rc_m, out_m, users_m, _, rest_m = _run_pty_case(
        "mismatch", "owner", "SynthFirst99!", "SynthSecond99!"
    )
    assert rc_m != 0
    assert rest_m is False
    assert users_m["owner"] == "InitialSynth0!"
    assert "SynthFirst99!" not in out_m
    assert "SynthSecond99!" not in out_m

    # 5e. Empty username and empty password -> fail closed, no restart
    rc_eu, _, _, _, rest_eu = _run_pty_case("empty-user", "", "SynthNonEmpty9!", "SynthNonEmpty9!")
    assert rc_eu != 0 and rest_eu is False
    rc_ep, _, _, _, rest_ep = _run_pty_case("empty-pass", "owner", "", "")
    assert rc_ep != 0 and rest_ep is False

    # 5f. Forced SystemExit(2) inside auth.run leaking pw to stderr -> fails closed, redacted!
    rc_l, out_l, _, _, rest_l = _run_pty_case(
        "sysexit-redacted",
        "owner",
        "SynthLeakTrap9!",
        "SynthLeakTrap9!",
        auth_mode="force_sys_exit_leak",
    )
    assert rc_l != 0
    assert rest_l is False
    assert "SynthLeakTrap9!" not in out_l, f"password leaked on SystemExit(2): {out_l!r}"
    assert "[REDACTED]" in out_l


def test_stage_a_compose_descriptor_parity_snippet(tmp_path: Path) -> None:
    """Defect 4: extract & execute verbatim Stage A Compose parity snippet from README & runbook."""
    readme_snippet = _extract_fenced_bash_snippet(
        HA_README_FILE,
        lambda b: "COMPOSE_SHA256_MISMATCH" in b and "sudo sha256sum" in b,
        "Stage A Compose parity",
    )
    runbook_snippet = _extract_fenced_bash_snippet(
        LIFECYCLE_RUNBOOK,
        lambda b: "COMPOSE_SHA256_MISMATCH" in b and "sudo sha256sum" in b,
        "Stage A Compose parity",
    )
    assert readme_snippet == runbook_snippet, (
        "Stage A Compose parity snippet drifted between deploy/home-assistant/README.md "
        "and docs/operations/home-assistant-container-lifecycle.md"
    )
    syntax = subprocess.run(
        ["bash", "-n"],
        input=readme_snippet,
        capture_output=True,
        text=True,
        check=False,
    )
    assert syntax.returncode == 0, f"bash -n failed: {syntax.stderr}"

    stub_bin = tmp_path / "stub-sudo-parity"
    stub_bin.mkdir()
    sudo_stub = stub_bin / "sudo"
    sudo_stub.write_text(
        f"#!{sys.executable}\n"
        "import json, os, shutil, subprocess, sys\n"
        "from pathlib import Path\n"
        "argv = sys.argv[1:]\n"
        "with Path(os.environ['STUB_SUDO_LOG']).open('a', encoding='utf-8') as fh:\n"
        "    fh.write(json.dumps(argv) + '\\n')\n"
        "if argv and argv[0] == 'install':\n"
        "    if os.environ.get('STUB_SKIP_INSTALL') == '1':\n"
        "        sys.exit(0)\n"
        "    shutil.copyfile(argv[-2], argv[-1])\n"
        "    sys.exit(0)\n"
        "if argv and argv[0] == 'sha256sum':\n"
        "    if os.environ.get('STUB_FAIL_SHA256') == '1':\n"
        "        sys.stderr.write('sha256sum: permission denied\\n')\n"
        "        sys.exit(1)\n"
        "    res = subprocess.run(['sha256sum', *argv[1:]], check=False)\n"
        "    sys.exit(res.returncode)\n"
        "sys.stderr.write(f'Unexpected sudo argv: {argv!r}\\n')\n"
        "sys.exit(99)\n",
        encoding="utf-8",
    )
    sudo_stub.chmod(0o755)

    def _run_parity(
        case_name: str,
        *,
        skip_install: bool = False,
        fail_sha256: bool = False,
    ) -> tuple[subprocess.CompletedProcess[str], list[list[str]], Path]:
        cdir = tmp_path / f"parity-{case_name}"
        cdir.mkdir()
        src = cdir / "src-compose.yml"
        dst = cdir / "dst-compose.yml"
        src.write_text("name: new-descriptor\n", encoding="utf-8")
        dst.write_text("name: stale-descriptor\n", encoding="utf-8")
        sudo_log = cdir / "sudo.jsonl"
        env = {
            **os.environ,
            "PATH": f"{stub_bin}:{os.environ['PATH']}",
            "SRC_COMPOSE": str(src),
            "DST_COMPOSE": str(dst),
            "STUB_SUDO_LOG": str(sudo_log),
            "STUB_SKIP_INSTALL": "1" if skip_install else "0",
            "STUB_FAIL_SHA256": "1" if fail_sha256 else "0",
        }
        proc = subprocess.run(
            ["bash", "-c", readme_snippet],
            env=env,
            capture_output=True,
            text=True,
            check=False,
        )
        calls = [
            json.loads(ln)
            for ln in (
                sudo_log.read_text(encoding="utf-8").splitlines() if sudo_log.is_file() else []
            )
            if ln.strip()
        ]
        return proc, calls, dst

    # 1. Matching descriptors -> exit 0 and confirms `sudo sha256sum "$DST_COMPOSE"` ran
    res_ok, calls_ok, dst_ok = _run_parity("match")
    assert res_ok.returncode == 0, res_ok.stdout + res_ok.stderr
    assert "OK: docker-compose.yml sha256 verified" in res_ok.stdout
    assert ["sha256sum", str(dst_ok)] in calls_ok

    # 2. Mismatched descriptors -> exits nonzero with COMPOSE_SHA256_MISMATCH
    res_mis, _, _ = _run_parity("mismatch", skip_install=True)
    assert res_mis.returncode == 1
    assert "COMPOSE_SHA256_MISMATCH" in res_mis.stderr

    # 3. `sudo sha256sum` failure -> exits nonzero
    res_err, _, _ = _run_parity("sha256-fail", fail_sha256=True)
    assert res_err.returncode != 0


def test_lifecycle_runbook_reference_compose_has_no_breaking_required_var_interpolation() -> None:
    """Ensures the PR #192 Codex P2 finding and Track 3 offline env vars stay synced in runbook."""
    text = LIFECYCLE_RUNBOOK.read_text(encoding="utf-8")
    assert "${HA_IMAGE_DIGEST:?" not in text
    assert "${WYOMING_WHISPER_IMAGE_DIGEST:?" not in text
    assert "${WYOMING_PIPER_IMAGE_DIGEST:?" not in text
    assert "wyoming_faster_whisper.health_check" in text
    assert "wyoming_piper.health_check" in text
    assert "'--download-dir'" in text
    assert "HF_HUB_OFFLINE: '${WYOMING_WHISPER_OFFLINE:-0}'" in text
    assert "WYO_WHISPER_LOCAL_FILES_ONLY: '${WYOMING_WHISPER_OFFLINE:-0}'" in text
