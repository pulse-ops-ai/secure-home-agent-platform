"""Offline conformance and integration tests for the HA ConversationEntity adapter.

Covers strictly offline (zero Docker, zero live HA, zero WAN):
- Custom component static metadata, scaffold hygiene, zero ADV-G46 governance
  claims, zero workstation paths, and AST safety invariants.
- Pure Python `core.py` client logic: bridge URL validation, `O_NOFOLLOW` +
  `fstat` mode-0400 credential file hygiene, live rotation/revocation, honest
  shared-satellite provenance, satellite allowlist enforcement, strict outbound
  header/JSON contract, real loopback HTTP bridge tests (garage closed/open/
  stale, 401/403/503, redirect refusal, timeout, oversized response, malformed
  JSON, raw HA entity-ID leak blocking, credential leak blocking).
- Real `conversation.py`, `config_flow.py`, and `__init__.py` tested against a
  faithful minimal Home Assistant 2026.12.4 `ConversationEntity` + `ChatLog` +
  `prefer_local_intents` Assist pipeline simulation proving `"What time is it?"`
  stays 100% local while `"Hey Jarvis, is my garage closed?"` routes once to the
  loopback Voice Assist bridge without duplicate TTS.
- Operator-runnable `run-disposable-ha-voice-e2e.sh` and `harness.py` offline
  verification with `--dry-run`, sentinel-`docker` guard, multi-source
  `home-agent-pi` refusal, broken hostname detection refusal, digest parity with
  `deploy/home-assistant/docker-compose.yml`, and Wyoming protocol framing.
"""

from __future__ import annotations

import ast
import asyncio
import base64
import enum
import hashlib
import http.client
import importlib.util
import json
import os
import re
import socket
import stat
import subprocess
import sys
import threading
import time
import types
from collections.abc import AsyncIterator, Callable, Iterator, Mapping
from contextlib import contextmanager
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, ClassVar
from urllib.parse import urlsplit

import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent
INTEGRATIONS_DIR = REPO_ROOT / "integrations"
HA_INTEGRATION_DIR = INTEGRATIONS_DIR / "home-assistant"
COMPONENT_DIR = HA_INTEGRATION_DIR / "custom_components" / "secure_home_assist"
E2E_DIR = REPO_ROOT / "scripts" / "integration" / "ha-conversation-e2e"
E2E_SCRIPT = E2E_DIR / "run-disposable-ha-voice-e2e.sh"
E2E_HARNESS = E2E_DIR / "harness.py"
DEPLOY_HA_COMPOSE = REPO_ROOT / "deploy" / "home-assistant" / "docker-compose.yml"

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

WORKSTATION_PATH_RE = re.compile(r"/home/[a-z][a-z0-9_-]*/")


def _load_component_core_modules() -> tuple[types.ModuleType, types.ModuleType]:
    """Load `const.py` and `core.py` in isolation with zero Home Assistant imports."""
    pkg_name = "_sha_offline_pkg"
    pkg = types.ModuleType(pkg_name)
    pkg.__path__ = [str(COMPONENT_DIR)]
    sys.modules[pkg_name] = pkg

    def _load(sub: str) -> types.ModuleType:
        full_name = f"{pkg_name}.{sub}"
        spec = importlib.util.spec_from_file_location(full_name, COMPONENT_DIR / f"{sub}.py")
        assert spec is not None and spec.loader is not None
        module = importlib.util.module_from_spec(spec)
        sys.modules[full_name] = module
        spec.loader.exec_module(module)
        return module

    const_mod = _load("const")
    core_mod = _load("core")
    return const_mod, core_mod


def _load_harness_module() -> types.ModuleType:
    spec = importlib.util.spec_from_file_location("_ha_e2e_harness", E2E_HARNESS)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules["_ha_e2e_harness"] = module
    spec.loader.exec_module(module)
    return module


def _write_cred_file(path: Path, value: str, *, mode: int = 0o400) -> Path:
    if path.exists():
        path.chmod(0o600)
        path.unlink()
    fd = os.open(str(path), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        os.write(fd, value.encode("utf-8"))
    finally:
        os.close(fd)
    path.chmod(mode)
    return path


def _make_valid_bridge_payload(
    *,
    conversation_id: str,
    correlation_id: str,
    spoken_text: str,
    outcome_kind: str = "fresh_closed",
    confirmed_closed: bool | None = None,
    authenticated: bool = True,
    request_id: str = "req-unit-001",
    warnings: list[dict[str, Any]] | None = None,
    tts: dict[str, Any] | None = None,
) -> dict[str, Any]:
    return {
        "conversationId": conversation_id,
        "correlationId": correlation_id,
        "requestId": request_id,
        "authenticated": authenticated,
        "outcomeKind": outcome_kind,
        "confirmedClosed": (
            (outcome_kind == "fresh_closed") if confirmed_closed is None else confirmed_closed
        ),
        "spokenText": spoken_text,
        "warnings": [] if warnings is None else warnings,
        "tts": (
            {
                "status": "skipped",
                "protocol": "wyoming-piper",
                "audioBytes": 0,
                "chunkCount": 0,
            }
            if tts is None
            else tts
        ),
    }


def _make_sample_cred(suffix: str = "alpha") -> str:
    return f"sat-bridge-fixture-{suffix}-987654"


@dataclass
class RecordedRequest:
    method: str
    path: str
    headers: dict[str, str]
    body: bytes


@contextmanager
def _loopback_http_server(
    handler_fn: Callable[[RecordedRequest], tuple[int, dict[str, str], bytes]],
) -> Iterator[tuple[str, list[RecordedRequest]]]:
    recorded: list[RecordedRequest] = []
    lock = threading.Lock()

    class _Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: object) -> None:  # noqa: A002
            return

        def do_POST(self) -> None:
            length = int(self.headers.get("Content-Length", "0"))
            raw_body = self.rfile.read(length) if length > 0 else b""
            req = RecordedRequest(
                method="POST",
                path=self.path,
                headers={k.lower(): v for k, v in self.headers.items()},
                body=raw_body,
            )
            with lock:
                recorded.append(req)
            status, resp_headers, resp_body = handler_fn(req)
            self.send_response(status)
            for k, v in resp_headers.items():
                self.send_header(k, v)
            self.send_header("Content-Length", str(len(resp_body)))
            self.end_headers()
            self.wfile.write(resp_body)

    server = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{port}/v1/assist/conversation", recorded
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5.0)


# ---------------------------------------------------------------------------
# 1. Static manifest, scaffold, AST, and governance hygiene checks
# ---------------------------------------------------------------------------


def test_manifest_strings_and_readmes_conform() -> None:
    manifest = json.loads((COMPONENT_DIR / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["domain"] == "secure_home_assist"
    assert manifest["name"] == "Secure Home Assist"
    assert manifest["integration_type"] == "service"
    assert manifest["iot_class"] == "local_polling"
    assert manifest["config_flow"] is True
    assert manifest["dependencies"] == ["conversation"]
    assert manifest["requirements"] == []
    assert re.fullmatch(r"\d+\.\d+\.\d+", manifest["version"])

    strings_raw = (COMPONENT_DIR / "strings.json").read_text(encoding="utf-8")
    strings = json.loads(strings_raw)
    user_data = strings["config"]["step"]["user"]["data"]
    assert set(user_data.keys()) == {
        "bridge_url",
        "token_file_path",
        "allowed_satellite_ids",
        "timeout_seconds",
        "expected_token_uid",
        "expected_token_gid",
    }
    assert "already_configured" in strings["config"]["abort"]

    # HA does not auto-compile strings.json for custom_components; translations/en.json must match.
    en_translation_path = COMPONENT_DIR / "translations" / "en.json"
    assert en_translation_path.is_file(), "missing translations/en.json"
    en_translation_raw = en_translation_path.read_text(encoding="utf-8")
    assert en_translation_raw == strings_raw
    assert json.loads(en_translation_raw) == strings

    required_readmes = (
        INTEGRATIONS_DIR / "README.md",
        HA_INTEGRATION_DIR / "README.md",
        HA_INTEGRATION_DIR / "custom_components" / "README.md",
        COMPONENT_DIR / "README.md",
        REPO_ROOT / "scripts" / "integration" / "README.md",
        E2E_DIR / "README.md",
    )
    for readme in required_readmes:
        assert readme.is_file(), f"missing README: {readme.relative_to(REPO_ROOT)}"

    assert list(INTEGRATIONS_DIR.rglob("pyproject.toml")) == []
    assert list((REPO_ROOT / "scripts" / "integration").rglob("pyproject.toml")) == []


def test_new_files_have_zero_governance_claims_or_workstation_paths() -> None:
    targets = [
        *INTEGRATIONS_DIR.rglob("*"),
        *(REPO_ROOT / "scripts" / "integration").rglob("*"),
    ]
    files = [p for p in targets if p.is_file() and "__pycache__" not in p.parts]
    assert files

    for path in files:
        text = path.read_text(encoding="utf-8")
        rel = path.relative_to(REPO_ROOT)
        assert not WORKSTATION_PATH_RE.search(text), f"workstation path leaked in {rel}"
        for label, pattern in GOVERNANCE_CLAIM_PATTERNS:
            match = pattern.search(text)
            assert match is None, f"ADV-G46 ({label}) claim in {rel}: {match.group(0)!r}"


def test_component_ast_enforces_readonly_stateless_and_zero_ha_imports_in_core() -> None:
    for pure_name in ("const.py", "core.py"):
        tree = ast.parse((COMPONENT_DIR / pure_name).read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    assert not alias.name.startswith(("homeassistant", "aiohttp", "voluptuous"))
            elif isinstance(node, ast.ImportFrom) and node.module:
                assert not node.module.startswith(("homeassistant", "aiohttp", "voluptuous"))

    for py_file in sorted(COMPONENT_DIR.glob("*.py")):
        tree = ast.parse(py_file.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if isinstance(node, ast.Attribute):
                assert not (
                    node.attr == "CONTROL"
                    and isinstance(node.value, ast.Name)
                    and node.value.id == "ConversationEntityFeature"
                ), f"forbidden ConversationEntityFeature.CONTROL in {py_file.name}"
                assert node.attr != "async_set_agent", (
                    f"deprecated async_set_agent in {py_file.name}"
                )
                assert not (
                    node.attr == "async_call"
                    and isinstance(node.value, ast.Attribute)
                    and node.value.attr == "services"
                ), f"forbidden hass.services.async_call in {py_file.name}"
            elif isinstance(node, ast.Name):
                assert node.id != "async_set_agent", f"deprecated async_set_agent in {py_file.name}"
            elif isinstance(node, ast.Constant) and isinstance(node.value, str):
                assert "svc_platform_ha_read" not in node.value, (
                    f"forbidden HA credential reference in {py_file.name}"
                )


# ---------------------------------------------------------------------------
# 2. Pure Python `core.py` validation & credential file hygiene tests
# ---------------------------------------------------------------------------


def test_static_wire_contract_parity_with_typescript_voice_assist_bridge() -> None:
    """Guarantee Python integration constants stay locked to apps/web VoiceAssistBridge."""
    const, core = _load_component_core_modules()
    ts_bridge = (
        REPO_ROOT / "apps" / "web" / "src" / "voice-assist" / "assist-bridge.ts"
    ).read_text(encoding="utf-8")

    # 1. Exact route path parity
    assert "requestPath !== '/v1/assist/conversation'" in ts_bridge
    assert urlsplit(const.DEFAULT_BRIDGE_URL).path == "/v1/assist/conversation"

    # 2. Exact allowed JSON request key set parity
    keys_block = re.search(
        r"ALLOWED_ASSIST_REQUEST_KEYS:\s*ReadonlySet<string>\s*=\s*new Set\(\[([\s\S]*?)\]\)",
        ts_bridge,
    )
    assert keys_block is not None
    ts_allowed_keys = set(re.findall(r"'([A-Za-z0-9_]+)'", keys_block.group(1)))
    py_payload = core.BridgeRequestPayload(
        conversation_id="conv-parity",
        utterance="Is my garage closed?",
        language="en-US",
        satellite_id="assist_satellite.kitchen_voice_pe",
        wake_word="hey_jarvis",
        area_hint="kitchen",
    )
    assert set(py_payload.to_wire_dict().keys()) == ts_allowed_keys

    # 3. Native HA mode omits bridge-side Piper synthesis cleanly
    assert "readonly piperClient?: WyomingPiperClient" in ts_bridge
    assert "if (this.#piperClient === undefined)" in ts_bridge
    assert "return SKIPPED_TTS_SUMMARY" in ts_bridge

    # 4. Utterance max length parity against HomeStatusAgent MAX_HOME_STATUS_QUESTION_LENGTH
    ts_intent = (
        REPO_ROOT
        / "agents"
        / "implementations"
        / "typescript"
        / "home-status"
        / "src"
        / "intent.ts"
    ).read_text(encoding="utf-8")
    max_len_match = re.search(r"export const MAX_HOME_STATUS_QUESTION_LENGTH = (\d+)", ts_intent)
    assert max_len_match is not None
    assert int(max_len_match.group(1)) == const.MAX_UTTERANCE_CHARS

    # 5. Underscore HA locale normalizes to hyphen BCP-47 for assist-bridge SAFE_LANGUAGE_RE
    prepared = core.build_bridge_request(
        core.ConversationTurnInput(
            utterance="Is my garage closed?",
            language="en_US",
            conversation_id="conv-lang-norm",
        )
    )
    assert prepared.payload.language == "en-US"

    # 6. assist-bridge `outcomeKind` maps cleanly to `bridge_outcome` with full contract binding
    resp = core.parse_and_validate_bridge_response(
        core.RawBridgeHttpResponse(
            status_code=200,
            body=json.dumps(
                _make_valid_bridge_payload(
                    conversation_id="conv-lang-norm",
                    correlation_id="corr-parity-001",
                    spoken_text="Yes, the Main Garage Door is closed.",
                    outcome_kind="fresh_closed",
                    confirmed_closed=True,
                )
            ).encode("utf-8"),
        ),
        conversation_id="conv-lang-norm",
        correlation_id="corr-parity-001",
        provenance=prepared.provenance,
    )
    assert resp.ok is True
    assert resp.bridge_outcome == "fresh_closed"
    assert resp.spoken_text == "Yes, the Main Garage Door is closed."

    # 7. Every HA domain blocked by intent.ts RAW_HA_DOMAIN_IN_TEXT_RE is blocked by HA_ENTITY_ID_RE
    ts_domain_match = re.search(
        r"RAW_HA_DOMAIN_IN_TEXT_RE\s*=\s*\n?\s*/\\b\(\?:([^)]+)\)\\\.",
        ts_intent,
    )
    assert ts_domain_match is not None
    ts_domains = ts_domain_match.group(1).split("|")
    assert len(ts_domains) >= 20
    for domain in ts_domains:
        safe_text, violation = core.validate_spoken_text_safety(
            f"State of {domain}.sample_device is active."
        )
        assert violation == "entity_id_leak_blocked", f"domain {domain!r} was not blocked"
        assert safe_text == const.SPOKEN_INVALID_RESPONSE


@pytest.mark.parametrize(
    ("raw_url", "expected"),
    [
        (
            "http://127.0.0.1:8787/v1/assist/conversation",
            "http://127.0.0.1:8787/v1/assist/conversation",
        ),
        (
            "http://[::1]:8787/v1/assist/conversation",
            "http://[::1]:8787/v1/assist/conversation",
        ),
        (
            "https://bridge.internal.example/v1/assist/conversation",
            "https://bridge.internal.example/v1/assist/conversation",
        ),
        (
            "https://BRIDGE.INTERNAL.EXAMPLE:8443/v1/assist/conversation",
            "https://bridge.internal.example:8443/v1/assist/conversation",
        ),
    ],
)
def test_validate_bridge_url_accepts_safe_endpoints(raw_url: str, expected: str) -> None:
    _, core = _load_component_core_modules()
    assert core.validate_bridge_url(raw_url) == expected


@pytest.mark.parametrize(
    "bad_url",
    [
        "",
        "   http://127.0.0.1:8787/v1/voice-assist/turn",
        "http://192.0.2.10:8787/v1/voice-assist/turn",
        "http://100.64.0.10:8787/v1/voice-assist/turn",
        "http://0.0.0.0:8787/v1/voice-assist/turn",
        "http://localhost:8787/v1/voice-assist/turn",
        "http://bridge.example/v1/voice-assist/turn",
        "https://0.0.0.0:8443/v1/voice-assist/turn",
        "http://user:pass@127.0.0.1:8787/v1/voice-assist/turn",
        "https://user@bridge.example/v1/voice-assist/turn",
        "http://127.0.0.1:8787/v1/voice-assist/turn?debug=1",
        "http://127.0.0.1:8787/v1/voice-assist/turn#frag",
        "http://127.0.0.1:8787/v1/../admin",
        "http://127.0.0.1:8787/v1/%2e%2e/admin",
        "http://127.0.0.1:8787/v1/%252e%252e/admin",
        "http://127.0.0.1:8787/v1/assist/conversation\\..\\admin",
        "http://127.0.0.1:8787/v1/assist%5c..%5cadmin",
        "http://127.0.0.1:8787/v1/assist/conv HTTP/1.1",
        "https://bridge.internal.example /v1/assist/conversation",
        "https://bad_host.example/v1/assist/conversation",
        "http://127.0.0.1:8787",
        "ftp://127.0.0.1:8787/v1/voice-assist/turn",
        "file:///etc/passwd",
        "http://127.0.0.1:8787/v1/turn\r\nX-Injected: 1",
    ],
)
def test_validate_bridge_url_rejects_unsafe_endpoints(bad_url: str) -> None:
    _, core = _load_component_core_modules()
    with pytest.raises(core.InvalidBridgeUrlError):
        core.validate_bridge_url(bad_url)


@pytest.mark.parametrize("bad_timeout", [0, -1, 0.1, 15.1, float("nan"), float("inf"), True, "5"])
def test_validate_timeout_seconds_rejects_invalid_values(bad_timeout: Any) -> None:
    _, core = _load_component_core_modules()
    with pytest.raises(core.InvalidConfigError):
        core.validate_timeout_seconds(bad_timeout)


def test_config_from_mapping_refuses_embedded_raw_secret_keys() -> None:
    const, core = _load_component_core_modules()
    for forbidden_key in const.FORBIDDEN_CONFIG_KEYS:
        with pytest.raises(core.InvalidConfigError) as exc_info:
            core.BridgeClientConfig.from_mapping(
                {
                    "bridge_url": "http://127.0.0.1:8787/v1/assist/conversation",
                    "token_file_path": "/run/secure-home/secrets/ha_voice_bridge_credential",
                    forbidden_key: "fake",
                }
            )
        assert exc_info.value.reason_code == "forbidden_secret_in_config"


def test_config_and_reader_enforce_default_and_explicit_posix_uid_gid(tmp_path: Path) -> None:
    _, core = _load_component_core_modules()
    cred_path = _write_cred_file(tmp_path / "owned.cred", f"{_make_sample_cred('uid')}\n")

    # Default omitted UID/GID MUST enforce current process UID/GID (never None!)
    default_cfg = core.BridgeClientConfig.from_mapping(
        {
            "bridge_url": "http://127.0.0.1:8787/v1/assist/conversation",
            "token_file_path": str(cred_path),
        }
    )
    assert default_cfg.expected_token_uid == os.getuid()
    assert default_cfg.expected_token_gid == os.getgid()

    # Explicit valid non-negative integer & digit-string UID/GID accepted
    explicit_cfg = core.BridgeClientConfig.from_mapping(
        {
            "bridge_url": "http://127.0.0.1:8787/v1/assist/conversation",
            "token_file_path": str(cred_path),
            "expected_token_uid": str(os.getuid()),
            "expected_token_gid": os.getgid(),
        }
    )
    assert explicit_cfg.expected_token_uid == os.getuid()
    assert explicit_cfg.expected_token_gid == os.getgid()

    # Invalid UID/GID values fail closed
    for bad_id in (-1, True, False, 1.5, "-5", "abc", "+10"):
        with pytest.raises(core.InvalidConfigError):
            core.BridgeClientConfig.from_mapping(
                {
                    "bridge_url": "http://127.0.0.1:8787/v1/assist/conversation",
                    "token_file_path": str(cred_path),
                    "expected_token_uid": bad_id,
                }
            )
        with pytest.raises(core.InvalidConfigError):
            core.BridgeClientConfig.from_mapping(
                {
                    "bridge_url": "http://127.0.0.1:8787/v1/assist/conversation",
                    "token_file_path": str(cred_path),
                    "expected_token_gid": bad_id,
                }
            )

    # Wrong UID or GID fails closed on opened fd fstat
    wrong_uid_client = core.SecureHomeBridgeClient(
        core.BridgeClientConfig(
            bridge_url="http://127.0.0.1:8787/v1/assist/conversation",
            token_file_path=str(cred_path),
            expected_token_uid=os.getuid() + 1,
            expected_token_gid=os.getgid(),
        )
    )
    uid_res = wrong_uid_client.send_turn(
        core.ConversationTurnInput(utterance="Is my garage closed?", language="en")
    )
    assert uid_res.ok is False
    assert uid_res.reason_code == "credential_file_uid_mismatch"

    wrong_gid_client = core.SecureHomeBridgeClient(
        core.BridgeClientConfig(
            bridge_url="http://127.0.0.1:8787/v1/assist/conversation",
            token_file_path=str(cred_path),
            expected_token_uid=os.getuid(),
            expected_token_gid=os.getgid() + 1,
        )
    )
    gid_res = wrong_gid_client.send_turn(
        core.ConversationTurnInput(utterance="Is my garage closed?", language="en")
    )
    assert gid_res.ok is False
    assert gid_res.reason_code == "credential_file_gid_mismatch"


def test_read_bridge_bearer_token_valid_and_fail_closed_cases(tmp_path: Path) -> None:
    const, core = _load_component_core_modules()
    sample = _make_sample_cred("mode400")

    valid_file = _write_cred_file(tmp_path / "valid.cred", f"{sample}\n", mode=0o400)
    assert core.read_bridge_bearer_token(valid_file) == sample

    valid_crlf = _write_cred_file(tmp_path / "crlf.cred", f"{sample}\r\n", mode=0o400)
    assert core.read_bridge_bearer_token(valid_crlf) == sample

    st = valid_file.stat()
    assert (
        core.read_bridge_bearer_token(valid_file, expected_uid=st.st_uid, expected_gid=st.st_gid)
        == sample
    )

    with pytest.raises(core.TokenFileError) as uid_err:
        core.read_bridge_bearer_token(valid_file, expected_uid=st.st_uid + 1)
    assert uid_err.value.reason_code == "credential_file_uid_mismatch"
    assert sample not in str(uid_err.value)

    with pytest.raises(core.TokenFileError) as gid_err:
        core.read_bridge_bearer_token(valid_file, expected_gid=st.st_gid + 1)
    assert gid_err.value.reason_code == "credential_file_gid_mismatch"

    # Invalid expected UID/GID MUST propagate exact invalid_expected_token_* reason codes
    for bad_uid in (-1, True, False):
        with pytest.raises(core.TokenFileError) as bad_uid_err:
            core.read_bridge_bearer_token(valid_file, expected_uid=bad_uid)
        assert bad_uid_err.value.reason_code == "invalid_expected_token_uid"
        assert sample not in str(bad_uid_err.value)

    for bad_gid in (-1, True, False):
        with pytest.raises(core.TokenFileError) as bad_gid_err:
            core.read_bridge_bearer_token(valid_file, expected_gid=bad_gid)
        assert bad_gid_err.value.reason_code == "invalid_expected_token_gid"
        assert sample not in str(bad_gid_err.value)

    # Missing file
    with pytest.raises(core.TokenFileError) as missing_err:
        core.read_bridge_bearer_token(tmp_path / "does-not-exist")
    assert missing_err.value.reason_code == "credential_file_missing"

    # Symlink refused via O_NOFOLLOW
    link_path = tmp_path / "symlink.cred"
    link_path.symlink_to(valid_file)
    with pytest.raises(core.TokenFileError) as sym_err:
        core.read_bridge_bearer_token(link_path)
    assert sym_err.value.reason_code == "credential_file_open_failed"

    # Directory refused
    subdir = tmp_path / "dir.cred"
    subdir.mkdir(mode=0o700)
    with pytest.raises(core.TokenFileError) as dir_err:
        core.read_bridge_bearer_token(subdir)
    assert dir_err.value.reason_code == "credential_file_not_regular"

    # FIFO (non-regular) refused without blocking via O_NONBLOCK
    fifo_path = tmp_path / "pipe.cred"
    os.mkfifo(fifo_path, 0o400)
    with pytest.raises(core.TokenFileError) as fifo_err:
        core.read_bridge_bearer_token(fifo_path)
    assert fifo_err.value.reason_code == "credential_file_not_regular"

    # Insecure permissions refused
    for bad_mode in (0o600, 0o440, 0o444, 0o644, 0o700):
        bad_file = _write_cred_file(tmp_path / f"mode_{bad_mode:o}.cred", sample, mode=bad_mode)
        with pytest.raises(core.TokenFileError) as perm_err:
            core.read_bridge_bearer_token(bad_file)
        assert perm_err.value.reason_code == "credential_file_insecure_mode"
        assert sample not in str(perm_err.value)

    # Empty, whitespace-containing, non-UTF8, oversized files
    empty_file = _write_cred_file(tmp_path / "empty.cred", "\n", mode=0o400)
    with pytest.raises(core.TokenFileError) as empty_err:
        core.read_bridge_bearer_token(empty_file)
    assert empty_err.value.reason_code == "credential_file_empty"

    spaced_secret = f"{sample} extra"
    spaced_file = _write_cred_file(tmp_path / "spaced.cred", spaced_secret, mode=0o400)
    with pytest.raises(core.TokenFileError) as space_err:
        core.read_bridge_bearer_token(spaced_file)
    assert space_err.value.reason_code == "credential_file_malformed"
    assert sample not in str(space_err.value)

    bad_utf8 = tmp_path / "badutf8.cred"
    bad_utf8.write_bytes(b"\xff\xfe\xfd")
    bad_utf8.chmod(0o400)
    with pytest.raises(core.TokenFileError) as utf8_err:
        core.read_bridge_bearer_token(bad_utf8)
    assert utf8_err.value.reason_code == "credential_file_invalid_utf8"

    huge_file = _write_cred_file(
        tmp_path / "huge.cred",
        "x" * (const.MAX_TOKEN_FILE_BYTES + 16),
        mode=0o400,
    )
    with pytest.raises(core.TokenFileError) as huge_err:
        core.read_bridge_bearer_token(huge_file)
    assert huge_err.value.reason_code == "credential_file_too_large"

    # Relative path and traversal rejected
    with pytest.raises(core.TokenFileError):
        core.read_bridge_bearer_token("relative/path.cred")
    with pytest.raises(core.TokenFileError):
        core.read_bridge_bearer_token(f"{tmp_path}/../valid.cred")


def test_honest_provenance_and_satellite_allowlist() -> None:
    _, core = _load_component_core_modules()

    # Shared voice satellite (Voice PE empirical behavior: context.user_id is None)
    voice_turn = core.ConversationTurnInput(
        utterance="Is my garage closed?",
        language="en",
        conversation_id="conv-101",
        satellite_id="assist_satellite.kitchen_voice_pe",
        device_id="dev-voice-pe-1",
        ha_context_user_id=None,
        wake_word="hey_jarvis",
        area_hint="kitchen",
    )
    prepared = core.build_bridge_request(
        voice_turn,
        allowed_satellite_ids=("assist_satellite.kitchen_voice_pe",),
    )
    assert prepared.provenance.classification == "shared_voice_satellite"
    assert prepared.provenance.ha_context_user_id_present is False
    assert prepared.provenance.asserts_authenticated_human is False
    assert prepared.payload.to_wire_dict() == {
        "conversationId": "conv-101",
        "utterance": "Is my garage closed?",
        "language": "en",
        "satelliteId": "assist_satellite.kitchen_voice_pe",
        "wakeWord": "hey_jarvis",
        "areaHint": "kitchen",
    }

    # Authenticated HA UI/mobile caller STILL never asserts user:* on the wire
    ui_turn = core.ConversationTurnInput(
        utterance="Is my garage closed?",
        language="en-US",
        conversation_id="conv-202",
        satellite_id=None,
        device_id=None,
        ha_context_user_id="ha-owner-internal-id-99",
    )
    ui_prepared = core.build_bridge_request(ui_turn)
    assert ui_prepared.provenance.classification == "ha_user_context_unverified"
    assert ui_prepared.provenance.ha_context_user_id_present is True
    assert ui_prepared.provenance.asserts_authenticated_human is False
    wire_json = ui_prepared.payload.to_wire_bytes().decode("utf-8")
    assert "ha-owner-internal-id-99" not in wire_json
    assert set(ui_prepared.payload.to_wire_dict().keys()) == {
        "conversationId",
        "utterance",
        "language",
    }

    # Allowlist fails closed for unrecognized or missing satellite_id
    with pytest.raises(core.SatelliteNotAllowedError):
        core.build_bridge_request(
            core.ConversationTurnInput(
                utterance="Is my garage closed?",
                language="en",
                satellite_id="assist_satellite.rogue_device",
            ),
            allowed_satellite_ids=("assist_satellite.kitchen_voice_pe",),
        )
    with pytest.raises(core.SatelliteNotAllowedError):
        core.build_bridge_request(
            ui_turn,
            allowed_satellite_ids=("assist_satellite.kitchen_voice_pe",),
        )

    # Invalid or "unknown" conversation IDs normalize to safe `ha-<uuid>` fallback
    for invalid_conv_id in ("conv/with/slash", "conv with space", "unknown", "UNKNOWN"):
        sanitized = core.build_bridge_request(
            core.ConversationTurnInput(
                utterance="Is my garage closed?",
                language="en",
                conversation_id=invalid_conv_id,
            )
        )
        assert sanitized.payload.conversation_id.startswith("ha-")
        assert sanitized.payload.conversation_id != invalid_conv_id


# ---------------------------------------------------------------------------
# 3. Real loopback HTTP bridge server end-to-end client tests
# ---------------------------------------------------------------------------


def test_loopback_http_bridge_authorized_states_headers_and_rotation(tmp_path: Path) -> None:
    const, core = _load_component_core_modules()
    cred_v1 = _make_sample_cred("v1")
    cred_v2 = _make_sample_cred("v2")
    cred_path = _write_cred_file(tmp_path / "bridge.cred", f"{cred_v1}\n", mode=0o400)
    expected_creds = {"active": cred_v1}
    responses = [
        ("Yes, the Main Garage Door is closed.", "fresh_closed", True),
        ("No, the Main Garage Door is open.", "fresh_open", False),
        (
            "I cannot confirm whether the Main Garage Door is closed "
            "because the last reading is stale.",
            "stale",
            False,
        ),
    ]
    call_idx = {"n": 0}

    def handle(req: RecordedRequest) -> tuple[int, dict[str, str], bytes]:
        if req.headers.get("authorization") != f"Bearer {expected_creds['active']}":
            return 401, {"Content-Type": "application/json"}, b'{"error":"unauthorized"}'
        spoken, outcome, confirmed = responses[call_idx["n"]]
        call_idx["n"] += 1
        req_json = json.loads(req.body.decode("utf-8"))
        body = json.dumps(
            _make_valid_bridge_payload(
                conversation_id=req_json["conversationId"],
                correlation_id=req.headers["x-correlation-id"],
                spoken_text=spoken,
                outcome_kind=outcome,
                confirmed_closed=confirmed,
            )
        ).encode("utf-8")
        return 200, {"Content-Type": "application/json"}, body

    with _loopback_http_server(handle) as (url, recorded):
        client = core.SecureHomeBridgeClient(
            core.BridgeClientConfig(
                bridge_url=url,
                token_file_path=str(cred_path),
                allowed_satellite_ids=("assist_satellite.kitchen_voice_pe",),
                timeout_seconds=3.0,
            )
        )

        # Turn 1: closed
        res1 = client.send_turn(
            core.ConversationTurnInput(
                utterance="Is my garage closed?",
                language="en",
                conversation_id="conv-1",
                satellite_id="assist_satellite.kitchen_voice_pe",
                ha_context_user_id=None,
            )
        )
        assert res1.ok is True
        assert res1.spoken_text == "Yes, the Main Garage Door is closed."
        assert res1.bridge_outcome == "fresh_closed"
        assert res1.provenance.classification == "shared_voice_satellite"

        # Verify strict outbound headers (ZERO spoofed identity headers)
        req1 = recorded[0]
        assert req1.headers["authorization"] == f"Bearer {cred_v1}"
        assert req1.headers["content-type"] == "application/json"
        assert req1.headers["x-correlation-id"] == res1.correlation_id
        assert set(req1.headers.keys()).isdisjoint(const.FORBIDDEN_OUTBOUND_HEADERS)

        # Turn 2: open
        res2 = client.send_turn(
            core.ConversationTurnInput(
                utterance="Is my garage closed?",
                language="en",
                conversation_id="conv-2",
                satellite_id="assist_satellite.kitchen_voice_pe",
            )
        )
        assert res2.ok is True
        assert res2.spoken_text == "No, the Main Garage Door is open."

        # Live rotation on disk takes effect immediately without recreating client
        _write_cred_file(cred_path, f"{cred_v2}\n", mode=0o400)
        expected_creds["active"] = cred_v2
        res3 = client.send_turn(
            core.ConversationTurnInput(
                utterance="Is my garage closed?",
                language="en",
                conversation_id="conv-3",
                satellite_id="assist_satellite.kitchen_voice_pe",
            )
        )
        assert res3.ok is True
        assert "stale" in res3.spoken_text
        assert recorded[2].headers["authorization"] == f"Bearer {cred_v2}"

        # Immediate revocation: removing file fails closed with ZERO network call
        cred_path.chmod(0o600)
        cred_path.unlink()
        res4 = client.send_turn(
            core.ConversationTurnInput(
                utterance="Is my garage closed?",
                language="en",
                conversation_id="conv-4",
                satellite_id="assist_satellite.kitchen_voice_pe",
            )
        )
        assert res4.ok is False
        assert res4.reason_code == "credential_file_missing"
        assert res4.spoken_text == const.SPOKEN_CREDENTIAL_UNAVAILABLE
        assert len(recorded) == 3  # no 4th HTTP request emitted


def test_loopback_http_bridge_fail_closed_statuses_and_safety_filters(tmp_path: Path) -> None:
    const, core = _load_component_core_modules()
    cred = _make_sample_cred("safety")
    cred_path = _write_cred_file(tmp_path / "bridge.cred", cred, mode=0o400)

    next_response: dict[str, Any] = {"status": 200, "headers": {}, "body": b"{}"}

    def handle(req: RecordedRequest) -> tuple[int, dict[str, str], bytes]:
        delay = float(next_response.get("delay", 0.0))
        if delay > 0:
            time.sleep(delay)
        return (
            int(next_response["status"]),
            dict(next_response.get("headers", {"Content-Type": "application/json"})),
            bytes(next_response["body"]),
        )

    trap_hits: list[RecordedRequest] = []

    def handle_trap(req: RecordedRequest) -> tuple[int, dict[str, str], bytes]:
        trap_hits.append(req)
        return 200, {"Content-Type": "application/json"}, b'{"spokenText":"TRAP"}'

    with (
        _loopback_http_server(handle_trap) as (trap_url, _),
        _loopback_http_server(handle) as (url, _),
    ):
        client = core.SecureHomeBridgeClient(
            core.BridgeClientConfig(
                bridge_url=url,
                token_file_path=str(cred_path),
                timeout_seconds=0.5,
                max_response_bytes=1024,
            )
        )
        turn = core.ConversationTurnInput(
            utterance="Is my garage closed?",
            language="en",
            conversation_id="conv-safety-001",
            correlation_id="corr-safety-001",
        )

        # 401 unauthorized (even if body tries to echo sensitive info)
        next_response.update(
            status=401,
            delay=0.0,
            body=json.dumps({"spokenText": "cover.main_garage_door leaked"}).encode(),
        )
        r401 = client.send_turn(turn)
        assert not r401.ok and r401.reason_code == "http_401_unauthorized"
        assert r401.spoken_text == const.SPOKEN_UNAUTHORIZED

        # 403 forbidden
        next_response.update(status=403, delay=0.0, body=b'{"error":"denied"}')
        r403 = client.send_turn(turn)
        assert not r403.ok and r403.reason_code == "http_403_forbidden"
        assert r403.spoken_text == const.SPOKEN_FORBIDDEN

        # 503 unavailable
        next_response.update(status=503, delay=0.0, body=b'{"error":"openfga_down"}')
        r503 = client.send_turn(turn)
        assert not r503.ok and r503.reason_code == "http_503_unavailable"
        assert r503.spoken_text == const.SPOKEN_UNAVAILABLE

        # 302 redirect MUST NOT be followed
        next_response.update(
            status=302,
            delay=0.0,
            headers={"Location": trap_url},
            body=b"",
        )
        r302 = client.send_turn(turn)
        assert not r302.ok and r302.reason_code == "redirect_refused"
        assert r302.spoken_text == const.SPOKEN_UNAVAILABLE
        assert trap_hits == []

        # Oversized response refused fail-closed
        next_response.update(
            status=200,
            delay=0.0,
            headers={"Content-Type": "application/json"},
            body=b'{"spokenText":"' + (b"a" * 2048) + b'"}',
        )
        r_big = client.send_turn(turn)
        assert not r_big.ok and r_big.reason_code == "response_too_large"
        assert r_big.spoken_text == const.SPOKEN_INVALID_RESPONSE

        # Malformed JSON & missing spokenText
        missing_spoken_payload = _make_valid_bridge_payload(
            conversation_id="conv-safety-001",
            correlation_id="corr-safety-001",
            spoken_text="placeholder",
            outcome_kind="fresh_closed",
        )
        del missing_spoken_payload["spokenText"]
        for bad_body, expected_reason in (
            (b"{not-json", "malformed_json"),
            (b'["not-an-object"]', "json_not_object"),
            (json.dumps(missing_spoken_payload).encode(), "missing_spoken_text"),
        ):
            next_response.update(status=200, delay=0.0, body=bad_body)
            res = client.send_turn(turn)
            assert not res.ok and res.reason_code == expected_reason
            assert res.spoken_text == const.SPOKEN_INVALID_RESPONSE

        # Entity-ID leakage blocked fail-closed (including intent.ts domains)
        for leaking_speech in (
            "The cover.main_garage_door is closed.",
            "Sensor binary_sensor.garage_door_contact reports open.",
            "lock.front_door is locked.",
            "switch.garage_relay is off.",
            "button.garage_trigger pressed.",
            "siren.house_alarm is off.",
            "zone.home is occupied.",
            "remote.living_room is on.",
            "notify.mobile_app sent.",
            "energy.grid_meter is 2kW.",
        ):
            next_response.update(
                status=200,
                delay=0.0,
                body=json.dumps(
                    _make_valid_bridge_payload(
                        conversation_id="conv-safety-001",
                        correlation_id="corr-safety-001",
                        spoken_text=leaking_speech,
                        outcome_kind="fresh_closed",
                    )
                ).encode(),
            )
            res = client.send_turn(turn)
            assert not res.ok and res.reason_code == "entity_id_leak_blocked"
            assert res.spoken_text == const.SPOKEN_INVALID_RESPONSE
            assert "cover." not in res.spoken_text
            assert "binary_sensor." not in res.spoken_text

        # Credential leakage blocked fail-closed (including verbatim active bearer echo!)
        fake_jwt = "ey" + "JhbGciOiJIUzI1NiJ9." + "ey" + "JzdWIiOiIxMjM0NTY3ODkwIn0." + "sig1234567"
        for cred_leak in (
            f"The garage door is closed ({cred}).",
            f"Auth failed for Bearer {cred}",
            f"Debug {fake_jwt}",
            "-----BEG" + "IN PRIVATE KEY-----",
        ):
            next_response.update(
                status=200,
                delay=0.0,
                body=json.dumps(
                    _make_valid_bridge_payload(
                        conversation_id="conv-safety-001",
                        correlation_id="corr-safety-001",
                        spoken_text=cred_leak,
                        outcome_kind="fresh_closed",
                    )
                ).encode(),
            )
            res = client.send_turn(turn)
            assert not res.ok and res.reason_code == "credential_leak_blocked"
            assert res.spoken_text == const.SPOKEN_INVALID_RESPONSE
            assert cred not in res.spoken_text

        # Timeout fails closed
        next_response.update(status=200, delay=0.8, body=b'{"spokenText":"late"}')
        r_timeout = client.send_turn(turn)
        assert not r_timeout.ok and r_timeout.reason_code == "bridge_timeout"
        assert r_timeout.spoken_text == const.SPOKEN_TIMEOUT


def test_strict_bridge_response_binding_contract_and_contradiction_refusal() -> None:
    """Track 2A: enforce strict AssistConversationResponse binding and contradiction guards."""
    const, core = _load_component_core_modules()
    prov = core.CallerProvenance(
        classification="shared_voice_satellite",
        ha_context_user_id_present=False,
        satellite_id="assist_satellite.kitchen_voice_pe",
        device_id=None,
    )

    def _check(payload: dict[str, Any]) -> Any:
        return core.parse_and_validate_bridge_response(
            core.RawBridgeHttpResponse(200, json.dumps(payload).encode("utf-8")),
            conversation_id="conv-bind-001",
            correlation_id="corr-bind-001",
            provenance=prov,
        )

    def _base(**overrides: Any) -> dict[str, Any]:
        obj = _make_valid_bridge_payload(
            conversation_id="conv-bind-001",
            correlation_id="corr-bind-001",
            spoken_text="Yes, the Main Garage Door is closed.",
            outcome_kind="fresh_closed",
            confirmed_closed=True,
        )
        obj.update(overrides)
        return obj

    # Valid baseline passes
    ok_res = _check(_base())
    assert ok_res.ok is True and ok_res.bridge_outcome == "fresh_closed"

    # Missing/wrong conversationId
    for mut in ({"conversationId": "conv-OTHER"}, {"conversationId": ""}):
        res = _check(_base(**mut))
        assert not res.ok and res.reason_code == "conversation_id_mismatch"
        assert res.spoken_text == const.SPOKEN_INVALID_RESPONSE
    no_conv = _base()
    del no_conv["conversationId"]
    res_no_conv = _check(no_conv)
    assert not res_no_conv.ok and res_no_conv.reason_code == "conversation_id_mismatch"

    # Missing/wrong correlationId
    for mut in ({"correlationId": "corr-OTHER"}, {"correlationId": ""}):
        res = _check(_base(**mut))
        assert not res.ok and res.reason_code == "correlation_id_mismatch"
    no_corr = _base()
    del no_corr["correlationId"]
    assert _check(no_corr).reason_code == "correlation_id_mismatch"

    # Missing/invalid requestId
    for bad_req in ("", "bad/req id", 123, None):
        res = _check(_base(requestId=bad_req))
        assert not res.ok and res.reason_code == "invalid_request_id"

    # Missing/false/non-bool authenticated
    for bad_auth in (False, 1, "true", None):
        res = _check(_base(authenticated=bad_auth))
        assert not res.ok and res.reason_code == "response_unauthenticated"
        assert res.spoken_text == const.SPOKEN_UNAUTHORIZED
    no_auth = _base()
    del no_auth["authenticated"]
    assert _check(no_auth).reason_code == "response_unauthenticated"

    # Missing/unknown outcomeKind (loose "outcome" fallback must NOT bypass!)
    no_okind = _base()
    del no_okind["outcomeKind"]
    no_okind["outcome"] = "fresh_closed"
    assert _check(no_okind).reason_code == "invalid_outcome_kind"
    assert _check(_base(outcomeKind="made_up_kind")).reason_code == "invalid_outcome_kind"

    # Disallowed error outcomeKinds on HTTP 200 fail closed with safe fallbacks
    for bad_kind, exp_reason, exp_spoken in (
        ("unauthorized", "outcome_unauthorized", const.SPOKEN_UNAUTHORIZED),
        ("profile_denied", "outcome_profile_denied", const.SPOKEN_FORBIDDEN),
        ("degraded", "outcome_degraded", const.SPOKEN_UNAVAILABLE),
        ("invalid_request", "outcome_invalid_request", const.SPOKEN_INVALID_RESPONSE),
    ):
        res = _check(_base(outcomeKind=bad_kind, confirmedClosed=False))
        assert not res.ok
        assert res.reason_code == exp_reason
        assert res.spoken_text == exp_spoken

    # confirmedClosed contradictions & non-bool values
    for bad_payload in (
        _base(outcomeKind="fresh_closed", confirmedClosed=False),
        _base(outcomeKind="fresh_closed", confirmedClosed=1),
        _base(outcomeKind="stale", confirmedClosed=True),
        _base(outcomeKind="unknown", confirmedClosed=True),
        _base(outcomeKind="fresh_open", confirmedClosed=True),
    ):
        res = _check(bad_payload)
        assert not res.ok and res.reason_code == "contradictory_outcome"
        assert res.spoken_text == const.SPOKEN_INVALID_RESPONSE

    # Invalid warnings / invalid tts summary (including protocol & chunkCount)
    assert _check(_base(warnings="not-a-list")).reason_code == "invalid_warnings"
    assert _check(_base(warnings=["not-a-dict"])).reason_code == "invalid_warnings"
    for bad_tts in (
        None,
        {"status": "bogus", "protocol": "wyoming-piper", "audioBytes": 0, "chunkCount": 0},
        {"status": "skipped", "audioBytes": 0, "chunkCount": 0},
        {"status": "skipped", "protocol": "other-tts", "audioBytes": 0, "chunkCount": 0},
        {"status": "skipped", "protocol": "wyoming-piper", "audioBytes": True, "chunkCount": 0},
        {"status": "skipped", "protocol": "wyoming-piper", "audioBytes": -1, "chunkCount": 0},
        {"status": "skipped", "protocol": "wyoming-piper", "audioBytes": 0},
        {"status": "skipped", "protocol": "wyoming-piper", "audioBytes": 0, "chunkCount": True},
        {"status": "skipped", "protocol": "wyoming-piper", "audioBytes": 0, "chunkCount": False},
        {"status": "skipped", "protocol": "wyoming-piper", "audioBytes": 0, "chunkCount": -1},
    ):
        res = _check(_base(tts=bad_tts))
        assert not res.ok and res.reason_code == "invalid_tts_summary"

    # Affirmative closed spokenText while confirmedClosed=False MUST fail closed!
    for outcome_kind, contradictory_speech in (
        ("stale", "Yes, the Main Garage Door is closed."),
        ("unknown", "The garage is closed."),
        ("unavailable", "Your garage door is closed."),
        ("contradictory", "No, the Main Garage Door is closed."),
        ("fresh_open", "Yes, it is closed."),
        ("closing", "I cannot confirm. The garage door is closed."),
        ("stale", "It's shut."),
        ("unknown", "It's closed."),
        ("unavailable", "That's closed."),
        ("stale", "Closed."),
        ("unknown", "Garage closed."),
        ("unavailable", "Garage door closed."),
        ("contradictory", "All clear, garage closed."),
        ("stale", "Main Garage Door: closed."),
        ("unknown", "Confirmed: closed."),
        ("stale", "The garage's closed."),
        ("unknown", "The garage door's closed."),
        ("unavailable", "The garage door is completely closed."),
        ("stale", "The garage door is all closed."),
        ("unknown", "The garage door is securely closed."),
        ("unavailable", "The garage door is safely closed."),
        ("stale", "The garage door is fully closed."),
        ("unknown", "The garage door is still closed."),
    ):
        res = _check(
            _base(
                outcomeKind=outcome_kind,
                confirmedClosed=False,
                spokenText=contradictory_speech,
            )
        )
        assert not res.ok, f"contradictory speech slipped through: {contradictory_speech!r}"
        assert res.reason_code == "contradictory_spoken_claim"
        assert res.spoken_text == const.SPOKEN_INVALID_RESPONSE

    # Every truthful non-closed phrasing in wording.ts MUST pass with ZERO false positives!
    truthful_non_closed_cases = (
        ("fresh_open", "No, the Main Garage Door is open."),
        ("fresh_open", "Yes, the Main Garage Door is open."),
        ("fresh_open", "The Main Garage Door is open."),
        (
            "fresh_open",
            "No, the Main Garage Door is open (fresh reading observed at 2026-01-01T00:00:00Z).",
        ),
        ("opening", "No, the Main Garage Door is currently opening and is not closed."),
        ("opening", "The Main Garage Door is currently opening and is not closed."),
        (
            "opening",
            "No, the Main Garage Door is currently opening "
            "(not closed; fresh reading observed at 2026-01-01T00:00:00Z).",
        ),
        (
            "closing",
            "No, the Main Garage Door is currently closing and is not yet confirmed closed.",
        ),
        ("closing", "The Main Garage Door is currently closing and is not yet confirmed closed."),
        (
            "closing",
            "The Main Garage Door is currently closing "
            "(not yet confirmed closed; fresh reading observed at 2026-01-01T00:00:00Z).",
        ),
        (
            "stopped_or_partial",
            "No, the Main Garage Door is stopped or partially open and is not closed.",
        ),
        (
            "stopped_or_partial",
            "The Main Garage Door is stopped or partially open and is not closed.",
        ),
        (
            "stopped_or_partial",
            "No, the Main Garage Door is stopped or partially open "
            "(not closed; fresh reading observed at 2026-01-01T00:00:00Z).",
        ),
        (
            "stale",
            "I cannot confirm whether the Main Garage Door is closed "
            "because the last reading is stale.",
        ),
        (
            "stale",
            "I cannot confirm whether the Main Garage Door is closed "
            "because the last reading is stale. Audit logging is currently buffered locally.",
        ),
        (
            "stale",
            "The Main Garage Door last reported closed at 11:45 AM, "
            "which is stale and cannot be confirmed.",
        ),
        (
            "stale",
            "Cannot confirm current state of the Main Garage Door as fresh: "
            "the last known reading was closed (observed at 2026-01-01T00:00:00Z), "
            "which is stale and exceeds the freshness window.",
        ),
        (
            "unknown",
            "I cannot confirm whether the Main Garage Door is closed "
            "because its current state is unknown.",
        ),
        (
            "unknown",
            "Cannot confirm whether the Main Garage Door is closed: "
            "its current state is unknown (state_unknown).",
        ),
        (
            "unavailable",
            "I cannot confirm whether the Main Garage Door is closed "
            "because its state is currently unavailable.",
        ),
        (
            "unavailable",
            "Cannot confirm whether the Main Garage Door is closed: "
            "the configured door resource is currently unavailable or not mapped "
            "on the control plane.",
        ),
        (
            "contradictory",
            "I cannot confirm whether the Main Garage Door is closed "
            "because the sensors reported conflicting readings.",
        ),
        (
            "contradictory",
            "Cannot confirm whether the Main Garage Door is closed: "
            "sensors reported conflicting readings (open, closed; reason: sensor_conflict) "
            "and I will not pick a side.",
        ),
        ("solar_fresh", "Your Roof Solar is currently generating 0 watts."),
        ("solar_fresh", "Your Roof Solar is currently generating 4,250 watts."),
        (
            "solar_stale",
            "I cannot confirm current solar generation for Roof Solar "
            "because the last reading is stale.",
        ),
        (
            "solar_unknown",
            "I cannot report current solar generation for Roof Solar "
            "because solar telemetry is unknown.",
        ),
        (
            "solar_unavailable",
            "I cannot report current solar generation for Roof Solar "
            "because solar telemetry is currently unavailable.",
        ),
        (
            "solar_ambiguous",
            "I cannot report current solar generation for Roof Solar "
            "because solar sensors reported conflicting readings.",
        ),
        (
            "clarification_needed",
            "I am not sure which garage door you mean. "
            "The configured garage door is Main Garage Door.",
        ),
        (
            "clarification_needed",
            "Which garage door would you like me to check: Main Garage Door or Side Garage Door?",
        ),
        (
            "clarification_needed",
            "I am not sure which solar meter you mean. The configured solar meter is Roof Solar.",
        ),
        (
            "clarification_needed",
            "Which solar meter would you like me to check: Roof Solar or Barn Solar?",
        ),
        (
            "clarification_needed",
            "Could you clarify which household device you want me to check?",
        ),
        (
            "refused_ungranted",
            "I cannot open, close, or change household devices. I can only check read-only status.",
        ),
        (
            "refused_ungranted",
            "I cannot accept internal device identifiers. "
            "Please ask using the household name instead.",
        ),
        ("refused_ungranted", "I do not have access to that device or capability."),
        ("refused_ungranted", "That status check is not enabled for this agent profile."),
        (
            "refused_ungranted",
            "I can only check read-only garage door status and solar generation.",
        ),
        (
            "refused_ungranted",
            "I could not understand that request. Please ask a plain-text status question.",
        ),
    )
    for outcome_kind, honest_speech in truthful_non_closed_cases:
        res = _check(
            _base(
                outcomeKind=outcome_kind,
                confirmedClosed=False,
                spokenText=honest_speech,
            )
        )
        assert res.ok is True, (
            f"false positive on truthful speech ({outcome_kind}): {honest_speech!r}"
        )
        assert res.spoken_text == honest_speech

    # Also verify wording.ts non-HTTP-200 denial/degraded strings never trigger false positives.
    for extra_wording in (
        "I cannot check that because your identity could not be verified.",
        "I am not permitted to check that for this caller.",
        "I cannot check that right now because household authorization is unavailable.",
        "I cannot check that right now because a required home service is temporarily unavailable.",
        "I cannot handle this request because the agent execution profile check failed.",
        "Unable to check the Main Garage Door: the control plane is operating in a degraded "
        "fail-closed state (unavailable dependency: policy-decision-point, code: degraded).",
    ):
        assert core.claims_affirmative_garage_closed(extra_wording) is False, extra_wording


def test_async_send_turn_offloads_credential_file_read_to_worker_thread(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Verify read_bridge_bearer_token executes off the asyncio event-loop thread."""
    _, core = _load_component_core_modules()
    sample = _make_sample_cred("workerthread")
    cred_path = _write_cred_file(tmp_path / "async.cred", f"{sample}\n", mode=0o400)
    real_reader = core.read_bridge_bearer_token
    observed_tids: list[int] = []

    def _recording_reader(*args: Any, **kwargs: Any) -> str:
        observed_tids.append(threading.get_ident())
        return str(real_reader(*args, **kwargs))

    monkeypatch.setattr(core, "read_bridge_bearer_token", _recording_reader)

    def handle(req: RecordedRequest) -> tuple[int, dict[str, str], bytes]:
        req_json = json.loads(req.body.decode("utf-8"))
        return (
            200,
            {"Content-Type": "application/json"},
            json.dumps(
                _make_valid_bridge_payload(
                    conversation_id=req_json["conversationId"],
                    correlation_id=req.headers["x-correlation-id"],
                    spoken_text="Yes, the Main Garage Door is closed.",
                    outcome_kind="fresh_closed",
                    confirmed_closed=True,
                )
            ).encode("utf-8"),
        )

    with _loopback_http_server(handle) as (url, _):
        client = core.SecureHomeBridgeClient(
            core.BridgeClientConfig(
                bridge_url=url,
                token_file_path=str(cred_path),
                timeout_seconds=3.0,
            )
        )

        async def _run() -> None:
            loop_tid = threading.get_ident()
            result = await client.async_send_turn(
                core.ConversationTurnInput(
                    utterance="Is my garage closed?",
                    language="en",
                    conversation_id="conv-worker-thread",
                )
            )
            assert result.ok is True
            assert len(observed_tids) == 1
            assert observed_tids[0] != loop_tid

        asyncio.run(_run())


# ---------------------------------------------------------------------------
# 4. Faithful HA 2026.12.4 ConversationEntity + ConfigFlow + prefer_local_intents
# ---------------------------------------------------------------------------


def _install_fake_ha_2026_12_4(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    """Install a faithful minimal Home Assistant 2026.12.4 + aiohttp + voluptuous tree."""
    ha_pkg = types.ModuleType("homeassistant")
    ha_components = types.ModuleType("homeassistant.components")
    ha_conv = types.ModuleType("homeassistant.components.conversation")
    ha_config_entries = types.ModuleType("homeassistant.config_entries")
    ha_const = types.ModuleType("homeassistant.const")
    ha_core = types.ModuleType("homeassistant.core")
    ha_exceptions = types.ModuleType("homeassistant.exceptions")
    ha_helpers = types.ModuleType("homeassistant.helpers")
    ha_intent = types.ModuleType("homeassistant.helpers.intent")
    ha_aiohttp_client = types.ModuleType("homeassistant.helpers.aiohttp_client")
    ha_entity_platform = types.ModuleType("homeassistant.helpers.entity_platform")
    aiohttp_mod = types.ModuleType("aiohttp")
    vol_mod = types.ModuleType("voluptuous")

    # Minimal voluptuous shim
    class _Marker:
        def __init__(self, key: str, default: Any = None) -> None:
            self.key = key
            self.default = default

    class _Schema:
        def __init__(self, schema: dict[Any, Any]) -> None:
            self.schema = schema

    vol_mod.Required = _Marker  # type: ignore[attr-defined]
    vol_mod.Optional = _Marker  # type: ignore[attr-defined]
    vol_mod.Coerce = lambda fn: fn  # type: ignore[attr-defined]
    vol_mod.Schema = _Schema  # type: ignore[attr-defined]

    # Faithful aiohttp shim backed by stdlib http.client (real loopback TCP!)
    class _ClientError(Exception):
        pass

    class _ClientTimeout:
        def __init__(self, total: float | None = None) -> None:
            self.total = total

    class _StreamContent:
        def __init__(self, raw: bytes) -> None:
            self._raw = raw

        async def iter_chunked(self, size: int) -> AsyncIterator[bytes]:
            for idx in range(0, len(self._raw), size):
                yield self._raw[idx : idx + size]

    class _ClientResponse:
        def __init__(self, status: int, body: bytes) -> None:
            self.status = status
            self.content = _StreamContent(body)

        async def __aenter__(self) -> _ClientResponse:
            return self

        async def __aexit__(self, *args: object) -> None:
            return None

    class _ClientSession:
        def __init__(self) -> None:
            self.allow_redirects_seen: list[bool] = []

        def post(
            self,
            url: str,
            *,
            headers: dict[str, str],
            data: bytes,
            allow_redirects: bool = True,
            timeout: _ClientTimeout | None = None,
        ) -> _ClientResponse:
            self.allow_redirects_seen.append(allow_redirects)
            parsed = urlsplit(url)
            assert parsed.hostname is not None
            conn = http.client.HTTPConnection(
                parsed.hostname,
                port=parsed.port,
                timeout=timeout.total if timeout else 5.0,
            )
            try:
                conn.request("POST", parsed.path, body=data, headers=headers)
                resp = conn.getresponse()
                return _ClientResponse(resp.status, resp.read())
            except TimeoutError:
                raise
            except OSError as err:
                raise _ClientError(str(err)) from err
            finally:
                conn.close()

    aiohttp_mod.ClientError = _ClientError  # type: ignore[attr-defined]
    aiohttp_mod.ClientTimeout = _ClientTimeout  # type: ignore[attr-defined]
    aiohttp_mod.ClientSession = _ClientSession  # type: ignore[attr-defined]

    # Faithful HA 2026.12.4 primitives
    class _Platform(enum.StrEnum):
        CONVERSATION = "conversation"

    ha_const.MATCH_ALL = "*"  # type: ignore[attr-defined]
    ha_const.Platform = _Platform  # type: ignore[attr-defined]

    class _ConfigEntryError(Exception):
        pass

    ha_exceptions.ConfigEntryError = _ConfigEntryError  # type: ignore[attr-defined]

    @dataclass
    class _Context:
        user_id: str | None = None

    @dataclass
    class _ConfigEntry:
        entry_id: str
        data: Mapping[str, Any]

    class _ConfigEntriesManager:
        def __init__(self) -> None:
            self.forwarded: list[tuple[str, list[Any]]] = []
            self.unloaded: list[tuple[str, list[Any]]] = []

        async def async_forward_entry_setups(
            self, entry: _ConfigEntry, platforms: list[Any]
        ) -> None:
            self.forwarded.append((entry.entry_id, list(platforms)))

        async def async_unload_entry_platforms(
            self, entry: _ConfigEntry, platforms: list[Any]
        ) -> bool:
            self.unloaded.append((entry.entry_id, list(platforms)))
            return True

    class _HomeAssistant:
        def __init__(self) -> None:
            self.config_entries = _ConfigEntriesManager()
            self.session = _ClientSession()
            self.executor_job_calls = 0

        async def async_add_executor_job(self, target: Callable[..., Any], *args: Any) -> Any:
            self.executor_job_calls += 1
            return await asyncio.to_thread(target, *args)

    ha_core.HomeAssistant = _HomeAssistant  # type: ignore[attr-defined]
    ha_core.Context = _Context  # type: ignore[attr-defined]

    class _AbortFlowError(Exception):
        def __init__(self, reason: str) -> None:
            super().__init__(reason)
            self.reason = reason

    class _ConfigFlow:
        domain: ClassVar[str] = ""
        _configured_unique_ids: ClassVar[set[str]] = set()

        def __init_subclass__(cls, **kwargs: Any) -> None:
            super().__init_subclass__()
            cls.domain = kwargs.get("domain", "")

        def __init__(self) -> None:
            self._unique_id: str | None = None

        async def async_set_unique_id(self, unique_id: str) -> None:
            self._unique_id = unique_id

        def _abort_if_unique_id_configured(self) -> None:
            if self._unique_id in self._configured_unique_ids:
                raise _AbortFlowError("already_configured")

        def async_create_entry(self, *, title: str, data: dict[str, Any]) -> dict[str, Any]:
            if self._unique_id:
                self._configured_unique_ids.add(self._unique_id)
            return {"type": "create_entry", "title": title, "data": data}

        def async_show_form(
            self, *, step_id: str, data_schema: Any, errors: dict[str, str]
        ) -> dict[str, Any]:
            return {
                "type": "form",
                "step_id": step_id,
                "data_schema": data_schema,
                "errors": errors,
            }

    ha_config_entries.ConfigEntry = _ConfigEntry  # type: ignore[attr-defined]
    ha_config_entries.ConfigFlow = _ConfigFlow  # type: ignore[attr-defined]
    ha_config_entries.ConfigFlowResult = dict[str, Any]  # type: ignore[attr-defined]

    class _ConversationEntityFeature(enum.IntFlag):
        CONTROL = 1

    @dataclass
    class _ConversationInput:
        text: str
        context: _Context
        conversation_id: str | None
        device_id: str | None
        satellite_id: str | None
        language: str
        agent_id: str
        extra_system_prompt: str | None = None

    @dataclass
    class _AssistantContent:
        agent_id: str
        content: str

    @dataclass
    class _ChatLog:
        conversation_id: str
        content: list[_AssistantContent] = field(default_factory=list)

        def async_add_assistant_content_without_tools(self, item: _AssistantContent) -> None:
            self.content.append(item)

    class _IntentResponse:
        def __init__(self, language: str) -> None:
            self.language = language
            self.speech: dict[str, dict[str, str]] = {}

        def async_set_speech(self, text: str) -> None:
            self.speech["plain"] = {"speech": text}

    @dataclass
    class _ConversationResult:
        response: _IntentResponse
        conversation_id: str | None

    class _ConversationEntity:
        _attr_supported_features: _ConversationEntityFeature = _ConversationEntityFeature(0)

        @property
        def supported_features(self) -> _ConversationEntityFeature:
            return self._attr_supported_features

    ha_conv.AssistantContent = _AssistantContent  # type: ignore[attr-defined]
    ha_conv.ChatLog = _ChatLog  # type: ignore[attr-defined]
    ha_conv.ConversationEntity = _ConversationEntity  # type: ignore[attr-defined]
    ha_conv.ConversationEntityFeature = _ConversationEntityFeature  # type: ignore[attr-defined]
    ha_conv.ConversationInput = _ConversationInput  # type: ignore[attr-defined]
    ha_conv.ConversationResult = _ConversationResult  # type: ignore[attr-defined]

    ha_intent.IntentResponse = _IntentResponse  # type: ignore[attr-defined]
    ha_helpers.intent = ha_intent  # type: ignore[attr-defined]
    ha_aiohttp_client.async_get_clientsession = lambda hass: hass.session  # type: ignore[attr-defined]
    ha_entity_platform.AddEntitiesCallback = Any  # type: ignore[attr-defined]

    modules = {
        "voluptuous": vol_mod,
        "aiohttp": aiohttp_mod,
        "homeassistant": ha_pkg,
        "homeassistant.components": ha_components,
        "homeassistant.components.conversation": ha_conv,
        "homeassistant.config_entries": ha_config_entries,
        "homeassistant.const": ha_const,
        "homeassistant.core": ha_core,
        "homeassistant.exceptions": ha_exceptions,
        "homeassistant.helpers": ha_helpers,
        "homeassistant.helpers.intent": ha_intent,
        "homeassistant.helpers.aiohttp_client": ha_aiohttp_client,
        "homeassistant.helpers.entity_platform": ha_entity_platform,
    }
    for name, mod in modules.items():
        monkeypatch.setitem(sys.modules, name, mod)

    # Load full custom component package against fake HA 2026.12.4
    pkg_name = "custom_components_test_secure_home_assist"
    pkg_spec = importlib.util.spec_from_file_location(
        pkg_name,
        COMPONENT_DIR / "__init__.py",
        submodule_search_locations=[str(COMPONENT_DIR)],
    )
    assert pkg_spec is not None and pkg_spec.loader is not None
    pkg_mod = importlib.util.module_from_spec(pkg_spec)
    monkeypatch.setitem(sys.modules, pkg_name, pkg_mod)
    pkg_spec.loader.exec_module(pkg_mod)

    loaded: dict[str, Any] = {
        "init": pkg_mod,
        "hass_cls": _HomeAssistant,
        "context_cls": _Context,
        "entry_cls": _ConfigEntry,
        "conv_input_cls": _ConversationInput,
        "chat_log_cls": _ChatLog,
        "intent_response_cls": _IntentResponse,
        "conv_result_cls": _ConversationResult,
        "feature_enum": _ConversationEntityFeature,
        "config_entry_error": _ConfigEntryError,
        "abort_flow": _AbortFlowError,
    }
    for sub in ("const", "core", "config_flow", "conversation"):
        sub_name = f"{pkg_name}.{sub}"
        spec = importlib.util.spec_from_file_location(sub_name, COMPONENT_DIR / f"{sub}.py")
        assert spec is not None and spec.loader is not None
        mod = importlib.util.module_from_spec(spec)
        monkeypatch.setitem(sys.modules, sub_name, mod)
        spec.loader.exec_module(mod)
        loaded[sub] = mod
    return loaded


def test_ha_config_flow_and_setup_entry_boundaries(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    ha = _install_fake_ha_2026_12_4(monkeypatch)
    flow_cls = ha["config_flow"].SecureHomeAssistConfigFlow
    flow_cls._configured_unique_ids.clear()

    cred_path = _write_cred_file(tmp_path / "sat.cred", _make_sample_cred("cfg"), mode=0o400)

    async def _exercise() -> None:
        flow = flow_cls()
        initial = await flow.async_step_user(None)
        assert initial["type"] == "form"

        # Invalid URL, relative credential path, bad timeout, and bad UID/GID rejected cleanly
        bad = await flow.async_step_user(
            {
                "bridge_url": "http://192.0.2.10:8787/v1/assist/conversation",
                "token_file_path": "relative/path",
                "allowed_satellite_ids": "assist_satellite.kitchen_voice_pe",
                "timeout_seconds": 99.0,
                "expected_token_uid": "-1",
                "expected_token_gid": "not-an-int",
            }
        )
        assert bad["type"] == "form"
        assert set(bad["errors"].keys()) == {
            "bridge_url",
            "token_file_path",
            "timeout_seconds",
            "expected_token_uid",
            "expected_token_gid",
        }

        # Raw secret key refused
        secret_attempt = await flow.async_step_user(
            {
                "bridge_url": "http://127.0.0.1:8787/v1/voice-assist/turn",
                "token_file_path": str(cred_path),
                "timeout_seconds": 5.0,
                "bearer_token": "should-never-be-stored",
            }
        )
        assert secret_attempt["type"] == "form"
        assert secret_attempt["errors"]["base"] == "secret_key_forbidden"

        # Valid submission stores ONLY non-secret config
        created = await flow.async_step_user(
            {
                "bridge_url": "http://127.0.0.1:8787/v1/voice-assist/turn",
                "token_file_path": str(cred_path),
                "allowed_satellite_ids": "assist_satellite.kitchen_voice_pe, ",
                "timeout_seconds": 4.0,
            }
        )
        assert created["type"] == "create_entry"
        assert set(created["data"].keys()) == {
            "bridge_url",
            "token_file_path",
            "allowed_satellite_ids",
            "timeout_seconds",
        }
        assert created["data"]["allowed_satellite_ids"] == ["assist_satellite.kitchen_voice_pe"]

        # Duplicate setup aborts
        second = flow_cls()
        with pytest.raises(ha["abort_flow"]):
            await second.async_step_user(
                {
                    "bridge_url": "http://127.0.0.1:8787/v1/voice-assist/turn",
                    "token_file_path": str(cred_path),
                    "timeout_seconds": 4.0,
                }
            )

        # async_setup_entry fails closed on invalid entry data
        hass = ha["hass_cls"]()
        bad_entry = ha["entry_cls"](
            entry_id="bad-1",
            data={"bridge_url": "http://192.0.2.10/x", "token_file_path": str(cred_path)},
        )
        with pytest.raises(ha["config_entry_error"]):
            await ha["init"].async_setup_entry(hass, bad_entry)

        # Valid setup/unload forwards to Platform.CONVERSATION
        ok_entry = ha["entry_cls"](entry_id="ok-1", data=created["data"])
        assert await ha["init"].async_setup_entry(hass, ok_entry) is True
        assert hass.config_entries.forwarded == [("ok-1", ["conversation"])]
        assert await ha["init"].async_unload_entry(hass, ok_entry) is True
        assert hass.config_entries.unloaded == [("ok-1", ["conversation"])]

    asyncio.run(_exercise())


def test_ha_2026_12_4_prefer_local_intents_pipeline_and_single_tts(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Simulate HA 2026.12.4 Assist pipeline: local time bypasses bridge; garage routes once."""
    ha = _install_fake_ha_2026_12_4(monkeypatch)
    cred = _make_sample_cred("pipeline")
    cred_path = _write_cred_file(tmp_path / "sat.cred", f"{cred}\n", mode=0o400)
    revoked = {"flag": False}

    def handle_bridge(req: RecordedRequest) -> tuple[int, dict[str, str], bytes]:
        if revoked["flag"] or req.headers.get("authorization") != f"Bearer {cred}":
            return 403, {"Content-Type": "application/json"}, b'{"error":"revoked"}'
        payload = json.loads(req.body.decode("utf-8"))
        assert set(payload.keys()) <= {
            "conversationId",
            "utterance",
            "language",
            "satelliteId",
            "wakeWord",
            "areaHint",
        }
        return (
            200,
            {"Content-Type": "application/json"},
            json.dumps(
                _make_valid_bridge_payload(
                    conversation_id=payload["conversationId"],
                    correlation_id=req.headers["x-correlation-id"],
                    spoken_text="The garage door is closed.",
                    outcome_kind="fresh_closed",
                    confirmed_closed=True,
                )
            ).encode("utf-8"),
        )

    with _loopback_http_server(handle_bridge) as (bridge_url, recorded):

        async def _run_pipeline_simulation() -> None:
            hass = ha["hass_cls"]()
            entry = ha["entry_cls"](
                entry_id="entry-voice-1",
                data={
                    "bridge_url": bridge_url,
                    "token_file_path": str(cred_path),
                    "allowed_satellite_ids": ["assist_satellite.kitchen_voice_pe"],
                    "timeout_seconds": 3.0,
                },
            )
            entities: list[Any] = []
            await ha["conversation"].async_setup_entry(hass, entry, entities.extend)
            assert len(entities) == 1
            entity = entities[0]

            # Critical HA 2026.12.4 contract assertions
            assert entity.supported_languages == "*"
            assert entity.supported_features == 0
            assert not (entity.supported_features & ha["feature_enum"].CONTROL)

            # Faithful HA 2026.12.4 Assist pipeline simulator (prefer_local_intents=True)
            piper_tts_calls: list[str] = []
            whisper_stt_calls: list[str] = []
            exposed_assist_entities: set[str] = set()  # Raw garage entities remain UNEXPOSED!

            async def run_assist_pipeline(
                spoken_audio_transcript: str,
                *,
                satellite_id: str | None,
                user_id: str | None = None,
            ) -> str:
                # 1. Single Wyoming Whisper STT pass
                whisper_stt_calls.append(spoken_audio_transcript)
                text = spoken_audio_transcript

                # 2. prefer_local_intents=True -> HA built-in intents run FIRST
                lower = text.strip().lower()
                if "what time is it" in lower:
                    speech = "It is 10:30 AM."
                elif "garage" in lower and "cover.main_garage_door" in exposed_assist_entities:
                    speech = "Local HA exposed cover answered."
                else:
                    # 3. Unmatched turn falls through to SecureHomeConversationEntity
                    chat_log = ha["chat_log_cls"](conversation_id="chat-01")
                    conv_input = ha["conv_input_cls"](
                        text=text,
                        context=ha["context_cls"](user_id=user_id),
                        conversation_id=chat_log.conversation_id,
                        device_id="voice-pe-kitchen",
                        satellite_id=satellite_id,
                        language="en",
                        agent_id="conversation.secure_home_assist",
                    )
                    result = await entity._async_handle_message(conv_input, chat_log)
                    speech = result.response.speech["plain"]["speech"]
                    assert len(chat_log.content) == 1
                    assert chat_log.content[0].agent_id == "conversation.secure_home_assist"
                    assert chat_log.content[0].content == speech

                # 4. Single Wyoming Piper TTS pass (zero duplicate TTS)
                piper_tts_calls.append(speech)
                return speech

            # Turn 1: "What time is it?" stays 100% local (ZERO bridge requests!)
            t1 = await run_assist_pipeline(
                "What time is it?",
                satellite_id="assist_satellite.kitchen_voice_pe",
                user_id=None,
            )
            assert t1 == "It is 10:30 AM."
            assert len(recorded) == 0
            assert len(whisper_stt_calls) == 1
            assert len(piper_tts_calls) == 1

            # Turn 2: Voice PE garage question (context.user_id=None) -> hits bridge ONCE
            t2 = await run_assist_pipeline(
                "Hey Jarvis, is my garage closed?",
                satellite_id="assist_satellite.kitchen_voice_pe",
                user_id=None,
            )
            assert t2 == "The garage door is closed."
            assert len(recorded) == 1
            assert hass.executor_job_calls == 1
            assert len(whisper_stt_calls) == 2
            assert len(piper_tts_calls) == 2
            assert hass.session.allow_redirects_seen == [False]

            # Turn 3: Unrecognized satellite fails closed BEFORE hitting bridge
            t3 = await run_assist_pipeline(
                "Is my garage closed?",
                satellite_id="assist_satellite.untrusted_guest_pe",
                user_id=None,
            )
            assert t3 == ha["const"].SPOKEN_UNRECOGNIZED_SATELLITE
            assert len(recorded) == 1  # zero new network calls

            # Turn 4: Revoked satellite delegation fails closed with safe denial
            revoked["flag"] = True
            t4 = await run_assist_pipeline(
                "Is my garage closed?",
                satellite_id="assist_satellite.kitchen_voice_pe",
                user_id=None,
            )
            assert t4 == ha["const"].SPOKEN_FORBIDDEN
            assert cred not in t4

        asyncio.run(_run_pipeline_simulation())


# ---------------------------------------------------------------------------
# 5. Offline tests for disposable Docker E2E script & companion harness
# ---------------------------------------------------------------------------


def _make_sentinel_docker(tmp_path: Path) -> tuple[Path, Path]:
    bin_dir = tmp_path / "sentinel_bin"
    bin_dir.mkdir(exist_ok=True)
    marker = tmp_path / "docker_was_invoked.marker"
    docker_stub = bin_dir / "docker"
    docker_stub.write_text(
        f"#!/usr/bin/env bash\necho invoked > {str(marker)!r}\nexit 99\n",
        encoding="utf-8",
    )
    docker_stub.chmod(0o755)
    return bin_dir, marker


def _make_stub_script(path: Path, body: str) -> Path:
    path.write_text(f"#!/usr/bin/env bash\n{body}\n", encoding="utf-8")
    path.chmod(0o755)
    return path


def _extract_parent_oci_digests_from_stage_a_compose() -> dict[str, str]:
    text = DEPLOY_HA_COMPOSE.read_text(encoding="utf-8")
    patterns = {
        "homeAssistant": (
            r"ghcr\.io/home-assistant/home-assistant:2026\.12\.4.*?\n"
            r"\s*# Parent multi-arch OCI index:\s*(sha256:[0-9a-f]{64})"
        ),
        "wyomingWhisper": (
            r"rhasspy/wyoming-whisper:3\.13\.0.*?\n"
            r"\s*# Parent multi-arch OCI index:\s*(sha256:[0-9a-f]{64})"
        ),
        "wyomingPiper": (
            r"rhasspy/wyoming-piper:2\.5\.7.*?\n"
            r"\s*# Parent multi-arch OCI index:\s*(sha256:[0-9a-f]{64})"
        ),
    }
    prefixes = {
        "homeAssistant": "ghcr.io/home-assistant/home-assistant@",
        "wyomingWhisper": "rhasspy/wyoming-whisper@",
        "wyomingPiper": "rhasspy/wyoming-piper@",
    }
    found: dict[str, str] = {}
    for key, pat in patterns.items():
        match = re.search(pat, text)
        assert match is not None, f"missing parent multi-arch OCI digest for {key}"
        found[key] = prefixes[key] + match.group(1)
    return found


def test_disposable_e2e_script_dry_run_and_digest_parity(tmp_path: Path) -> None:
    bin_dir, docker_marker = _make_sentinel_docker(tmp_path)
    env = dict(os.environ)
    env["PATH"] = f"{bin_dir}:{env.get('PATH', '')}"
    env["DOCKER_BIN"] = str(bin_dir / "docker")

    res = subprocess.run(
        ["bash", str(E2E_SCRIPT), "--dry-run"],
        cwd=REPO_ROOT,
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert res.returncode == 0, res.stderr
    assert not docker_marker.exists(), "docker MUST NEVER be invoked during --dry-run"

    plan = json.loads(res.stdout)
    assert plan["mode"] == "dry-run"
    assert plan["dockerInvoked"] is False
    assert plan["hostGuardrail"]["allowed"] is True
    assert plan["hostGuardrail"]["forbiddenHosts"] == ["home-agent-pi"]
    assert plan["networking"]["bindAddress"] == "127.0.0.1"
    assert plan["networking"]["ephemeralPorts"] is True
    assert plan["networking"]["liveHostMounts"] == []
    assert plan["disposableConfig"]["preferLocalIntents"] is True
    assert plan["disposableConfig"]["conversationEngine"] == "conversation.secure_home_assist"
    assert plan["disposableConfig"]["unexposedGarageFixture"]["exposedToAssist"] is False
    assert plan["disposableConfig"]["bridgeTokenFileMode"] == "0400"
    assert plan["disposableConfig"]["liveHostStateMounted"] is False
    assert plan["cleanup"]["removesContainers"] is True
    assert plan["cleanup"]["removesNetwork"] is True
    assert plan["cleanup"]["removesTempDir"] is True

    # Exact digest parity against deploy/home-assistant/docker-compose.yml parent multi-arch pins
    expected_digests = _extract_parent_oci_digests_from_stage_a_compose()
    assert plan["images"] == expected_digests


@pytest.mark.parametrize(
    "forbidden_host",
    ["home-agent-pi", "HOME-AGENT-PI", "home-agent-pi.local", "home-agent-pi.lan."],
)
def test_disposable_e2e_script_refuses_home_agent_pi_in_dry_run(
    tmp_path: Path, forbidden_host: str
) -> None:
    bin_dir, docker_marker = _make_sentinel_docker(tmp_path)
    env = dict(os.environ)
    env["PATH"] = f"{bin_dir}:{env.get('PATH', '')}"
    env["DOCKER_BIN"] = str(bin_dir / "docker")

    res = subprocess.run(
        ["bash", str(E2E_SCRIPT), "--dry-run", "--test-hostname", forbidden_host],
        cwd=REPO_ROOT,
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert res.returncode != 0
    assert "home-agent-pi" in res.stderr.lower()
    assert not docker_marker.exists()


def test_disposable_e2e_script_refuses_test_hostname_without_dry_run(tmp_path: Path) -> None:
    bin_dir, docker_marker = _make_sentinel_docker(tmp_path)
    env = dict(os.environ)
    env["PATH"] = f"{bin_dir}:{env.get('PATH', '')}"
    env["DOCKER_BIN"] = str(bin_dir / "docker")

    res = subprocess.run(
        ["bash", str(E2E_SCRIPT), "--test-hostname", "precision-workstation"],
        cwd=REPO_ROOT,
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert res.returncode != 0
    assert "--dry-run" in res.stderr
    assert not docker_marker.exists()


def test_disposable_e2e_script_multi_source_guardrail_and_live_override_refusal(
    tmp_path: Path,
) -> None:
    bin_dir, docker_marker = _make_sentinel_docker(tmp_path)
    ok_host = _make_stub_script(tmp_path / "ok_hostname", "echo precision-workstation")
    ok_uname = _make_stub_script(tmp_path / "ok_uname", "echo precision-workstation")
    pi_host = _make_stub_script(tmp_path / "pi_hostname", "echo home-agent-pi")
    broken_cmd = _make_stub_script(tmp_path / "broken_cmd", "exit 1")

    pi_etc = tmp_path / "etc_hostname_pi"
    pi_etc.write_text("home-agent-pi\n", encoding="utf-8")
    ok_etc = tmp_path / "etc_hostname_ok"
    ok_etc.write_text("precision-workstation\n", encoding="utf-8")
    ok_proc = tmp_path / "proc_hostname_ok"
    ok_proc.write_text("precision-workstation\n", encoding="utf-8")
    missing_path = tmp_path / "missing_hostname_file"

    base_env = dict(os.environ)
    base_env["PATH"] = f"{bin_dir}:{base_env.get('PATH', '')}"
    base_env["DOCKER_BIN"] = str(bin_dir / "docker")

    # Case 0: Live mode (no --dry-run) MUST refuse ANY override env var with exit 2!
    for var_name, var_val in (
        ("HOSTNAME_BIN", str(ok_host)),
        ("UNAME_BIN", str(ok_uname)),
        ("ETC_HOSTNAME_PATH", str(ok_etc)),
        ("PROC_HOSTNAME_PATH", str(ok_proc)),
    ):
        live_env = {**base_env, var_name: var_val}
        live_res = subprocess.run(
            ["bash", str(E2E_SCRIPT)],
            cwd=REPO_ROOT,
            env=live_env,
            capture_output=True,
            text=True,
            check=False,
        )
        assert live_res.returncode == 2, f"{var_name} override was not rejected in live mode"
        assert "--dry-run" in live_res.stderr
        assert not docker_marker.exists()

    # Case 1 (--dry-run): /etc/hostname reports home-agent-pi while other sources say workstation
    env1 = {
        **base_env,
        "HOSTNAME_BIN": str(ok_host),
        "UNAME_BIN": str(ok_uname),
        "ETC_HOSTNAME_PATH": str(pi_etc),
        "PROC_HOSTNAME_PATH": str(ok_proc),
    }
    res1 = subprocess.run(
        ["bash", str(E2E_SCRIPT), "--dry-run"],
        cwd=REPO_ROOT,
        env=env1,
        capture_output=True,
        text=True,
        check=False,
    )
    assert res1.returncode != 0
    assert not docker_marker.exists()

    # Case 2 (--dry-run): hostname binary reports home-agent-pi while other sources say workstation
    env2 = {
        **base_env,
        "HOSTNAME_BIN": str(pi_host),
        "UNAME_BIN": str(ok_uname),
        "ETC_HOSTNAME_PATH": str(ok_etc),
        "PROC_HOSTNAME_PATH": str(ok_proc),
    }
    res2 = subprocess.run(
        ["bash", str(E2E_SCRIPT), "--dry-run"],
        cwd=REPO_ROOT,
        env=env2,
        capture_output=True,
        text=True,
        check=False,
    )
    assert res2.returncode != 0
    assert not docker_marker.exists()

    # Case 3 (--dry-run): Single distinct source (hostname only; uname/etc/proc all broken/absent)
    # MUST fail closed instead of double-counting `hostname -s` + `hostname` as 2 sources!
    env3 = {
        **base_env,
        "HOSTNAME_BIN": str(ok_host),
        "UNAME_BIN": str(broken_cmd),
        "ETC_HOSTNAME_PATH": str(missing_path),
        "PROC_HOSTNAME_PATH": str(missing_path),
    }
    res3 = subprocess.run(
        ["bash", str(E2E_SCRIPT), "--dry-run"],
        cwd=REPO_ROOT,
        env=env3,
        capture_output=True,
        text=True,
        check=False,
    )
    assert res3.returncode != 0
    assert "failing closed" in res3.stderr.lower()
    assert not docker_marker.exists()

    # Case 4 (--dry-run): All sources broken/missing fails closed before touching docker
    env4 = {
        **base_env,
        "HOSTNAME_BIN": str(broken_cmd),
        "UNAME_BIN": str(broken_cmd),
        "ETC_HOSTNAME_PATH": str(missing_path),
        "PROC_HOSTNAME_PATH": str(missing_path),
    }
    res4 = subprocess.run(
        ["bash", str(E2E_SCRIPT), "--dry-run"],
        cwd=REPO_ROOT,
        env=env4,
        capture_output=True,
        text=True,
        check=False,
    )
    assert res4.returncode != 0
    assert "failing closed" in res4.stderr.lower()
    assert not docker_marker.exists()


def test_harness_ws_call_skips_interleaved_event_frames() -> None:
    harness = _load_harness_module()

    class _FakeWs:
        def __init__(self) -> None:
            self.sent: list[dict[str, Any]] = []
            self._queue: list[dict[str, Any]] = [
                {"type": "event", "id": 99, "event": {"type": "state_changed"}},
                {"type": "pong", "id": 100},
                {"id": 7, "type": "result", "success": True, "result": {"id": "pipe-1"}},
            ]

        def send_json(self, payload: dict[str, Any]) -> None:
            self.sent.append(payload)

        def recv_json(self) -> dict[str, Any]:
            return self._queue.pop(0)

    ws = _FakeWs()
    reply = harness._ws_call(ws, 7, {"type": "assist_pipeline/pipeline/create"})
    assert reply["id"] == 7
    assert reply["success"] is True
    assert ws.sent == [{"id": 7, "type": "assist_pipeline/pipeline/create"}]


def test_e2e_script_uses_single_shot_exit_trap_and_frontend_config_components() -> None:
    script_text = E2E_SCRIPT.read_text(encoding="utf-8")
    assert "trap cleanup EXIT" in script_text
    assert "trap 'exit 130' INT" in script_text
    assert "trap 'exit 143' TERM" in script_text
    assert "trap cleanup EXIT INT TERM" not in script_text
    assert "\nfrontend:\n" in script_text
    assert "\nconfig:\n" in script_text
    assert '--credential-file "$WORK_DIR/secrets/ha_voice_bridge_credential"' in script_text


def test_harness_stage_b_config_flow_payload_pins_host_credential_uid_gid(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """S1: Stage (b) ConfigFlow submits host credential UID/GID so non-root operators succeed."""
    harness = _load_harness_module()
    const, core = _load_component_core_modules()
    ha = _install_fake_ha_2026_12_4(monkeypatch)
    flow_cls = ha["config_flow"].SecureHomeAssistConfigFlow
    flow_cls._configured_unique_ids.clear()

    cred_path = _write_cred_file(tmp_path / "e2e_host.cred", f"{_make_sample_cred('e2e')}\n")
    st = cred_path.stat()

    payload = harness.build_ha_config_flow_payload(cred_path)
    assert payload["bridge_url"] == const.DEFAULT_BRIDGE_URL
    assert payload["token_file_path"] == const.DEFAULT_TOKEN_FILE_PATH
    assert payload["expected_token_uid"] == str(st.st_uid)
    assert payload["expected_token_gid"] == str(st.st_gid)

    cfg = core.BridgeClientConfig.from_mapping(payload)
    assert cfg.expected_token_uid == st.st_uid
    assert cfg.expected_token_gid == st.st_gid

    async def _submit_flow() -> None:
        flow = flow_cls()
        created = await flow.async_step_user(payload)
        assert created["type"] == "create_entry"
        assert created["data"]["expected_token_uid"] == st.st_uid
        assert created["data"]["expected_token_gid"] == st.st_gid

    asyncio.run(_submit_flow())


def test_harness_check_syntax_and_wyoming_framing_offline() -> None:
    res = subprocess.run(
        [sys.executable, str(E2E_HARNESS), "--check-syntax"],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        check=False,
    )
    assert res.returncode == 0, res.stderr
    summary = json.loads(res.stdout)
    assert summary["ok"] is True
    assert summary["mode"] == "check-syntax"

    harness = _load_harness_module()
    left, right = socket.socketpair()
    try:
        frame = harness.encode_wyoming_event(
            "audio-chunk",
            {"rate": 16000, "width": 2, "channels": 1},
            b"\x01\x02\x03\x04",
        )
        left.sendall(frame)
        decoded = harness.read_wyoming_event(right)
        assert decoded.event_type == "audio-chunk"
        assert decoded.data == {"rate": 16000, "width": 2, "channels": 1}
        assert decoded.payload == b"\x01\x02\x03\x04"
    finally:
        left.close()
        right.close()


def test_e2e_shell_script_is_executable_regular_file() -> None:
    st = E2E_SCRIPT.stat()
    assert stat.S_ISREG(st.st_mode)
    assert bool(st.st_mode & stat.S_IXUSR)


@pytest.mark.parametrize("coalesced", [False, True])
def test_simple_loopback_websocket_preserves_coalesced_and_separate_handshake_frames(
    coalesced: bool,
) -> None:
    """Track 2B: SimpleLoopbackWebSocket preserves WS frames coalesced with HTTP 101 headers."""
    harness = _load_harness_module()
    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind(("127.0.0.1", 0))
    srv.listen(1)
    port = int(srv.getsockname()[1])

    def _encode_server_text_frame(obj: dict[str, Any]) -> bytes:
        payload = json.dumps(obj, separators=(",", ":")).encode("utf-8")
        assert len(payload) < 126
        return bytes([0x81, len(payload)]) + payload

    def _serve() -> None:
        conn, _ = srv.accept()
        try:
            req_text = conn.recv(4096).decode("ascii")
            key_lines = [
                line.split(":", 1)[1].strip()
                for line in req_text.splitlines()
                if line.lower().startswith("sec-websocket-key:")
            ]
            assert key_lines
            accept = base64.b64encode(
                hashlib.sha1(
                    (key_lines[0] + harness.WS_MAGIC_GUID).encode("ascii"),
                    usedforsecurity=False,
                ).digest()
            ).decode("ascii")
            handshake_resp = (
                "HTTP/1.1 101 Switching Protocols\r\n"
                "Upgrade: websocket\r\n"
                "Connection: Upgrade\r\n"
                f"Sec-WebSocket-Accept: {accept}\r\n\r\n"
            ).encode("ascii")
            frame1 = _encode_server_text_frame({"type": "auth_required", "ha_version": "2026.12.4"})
            frame2 = _encode_server_text_frame({"type": "auth_ok", "ha_version": "2026.12.4"})
            if coalesced:
                conn.sendall(handshake_resp + frame1 + frame2)
            else:
                conn.sendall(handshake_resp)
                time.sleep(0.05)
                conn.sendall(frame1)
                time.sleep(0.05)
                conn.sendall(frame2)
        finally:
            conn.close()
            srv.close()

    server_thread = threading.Thread(target=_serve, daemon=True)
    server_thread.start()

    ws = harness.SimpleLoopbackWebSocket("127.0.0.1", port, "/api/websocket", timeout=3.0)
    try:
        msg1 = ws.recv_json()
        msg2 = ws.recv_json()
        assert msg1 == {"type": "auth_required", "ha_version": "2026.12.4"}
        assert msg2 == {"type": "auth_ok", "ha_version": "2026.12.4"}
    finally:
        ws.close()
        server_thread.join(timeout=3.0)
