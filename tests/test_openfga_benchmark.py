"""Deterministic offline regression suite for the disposable ARM64 OpenFGA SQLite benchmark.

Exercises ``scripts/benchmarks/openfga-sqlite/{benchmark.mjs,run-arm64-sqlite-benchmark.sh}``
strictly offline with zero Docker daemon calls and zero network access:

1. Static syntax and security invariants (`bash -n`, `node --check`, immutable
   non-zero `@sha256:` `linux/arm64` digest, exact ADR-0026 `O3` SQLite WAL +
   `busy_timeout` + `OPENFGA_DATASTORE_MAX_OPEN_CONNS` +
   `OPENFGA_PLAYGROUND_ENABLED=false` + `--cpus=0.5` + `--memory=256m`,
   production-host `home-agent-pi` fail-closed guardrail, zero production volume
   mounts, zero private RFC 1918/Tailnet identifiers, zero `ADV-G46` governance
   claim strings).
2. End-to-end execution of `benchmark.mjs` (`benchmark` + simulated restart +
   `verify-restart`) against a disposable loopback mock OpenFGA HTTP server that
   validates the real `schema 1.1` JSON model converted from the canonical
   `services/control-plane/src/authorization/household-model.fga` (`1.0.0`) and
   evaluates real tuple-graph relations, `not_expired` timestamp conditions,
   concurrent `Check` + tuple revocation, and restart persistence.
3. Negative controls verifying fail-closed threshold breaches (RSS > 256 MiB,
   SQLite footprint > 50 MiB, non-loopback target refusal, and correctness
   violation refusal).
"""

from __future__ import annotations

import contextlib
import json
import os
import re
import shutil
import subprocess
import threading
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlparse

REPO_ROOT = Path(__file__).resolve().parent.parent
BENCH_DIR = REPO_ROOT / "scripts" / "benchmarks" / "openfga-sqlite"
BENCH_SCRIPT = BENCH_DIR / "run-arm64-sqlite-benchmark.sh"
BENCH_DRIVER = BENCH_DIR / "benchmark.mjs"
BENCH_README = BENCH_DIR / "README.md"
CANONICAL_MODEL_PATH = (
    REPO_ROOT / "services" / "control-plane" / "src" / "authorization" / "household-model.fga"
)

PINNED_DIGEST_RE = re.compile(r'^OPENFGA_ARM64_DIGEST="sha256:([0-9a-f]{64})"$', re.MULTILINE)
ZERO_DIGEST_HEX = "0" * 64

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

RFC1918_RE = re.compile(
    r"\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}"
    r"|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}"
    r"|192\.168\.\d{1,3}\.\d{1,3})\b"
)
TAILNET_DOMAIN_RE = re.compile(r"\b[a-z0-9-]+\.ts\.net\b", re.IGNORECASE)
PERSONAL_HOME_RE = re.compile(r"/home/[a-zA-Z0-9._-]+/")


def _node_bin() -> str:
    """Resolve Node.js >= 22 from PATH (supporting built-in global fetch)."""
    found = shutil.which("node")
    assert found is not None, "node CLI (>= 22) is required in PATH"
    version_res = subprocess.run(
        [found, "-p", "process.versions.node"], capture_output=True, text=True
    )
    assert version_res.returncode == 0, f"failed to query node version: {version_res.stderr}"
    major = int(version_res.stdout.strip().split(".", 1)[0])
    assert major >= 22, f"Node.js >= 22 required, found v{version_res.stdout.strip()}"
    return found


def _parse_iso_utc(raw: str) -> datetime:
    return datetime.fromisoformat(raw.replace("Z", "+00:00"))


class _MockOpenFgaState:
    """Thread-safe OpenFGA schema 1.1 in-memory evaluator for loopback benchmark tests."""

    def __init__(self, expected_auth_key: str, *, force_wrong_verdict: bool = False) -> None:
        self.expected_auth_key = expected_auth_key
        self.force_wrong_verdict = force_wrong_verdict
        self.lock = threading.Lock()
        self.stores: dict[str, dict[str, Any]] = {}
        self.models: dict[str, dict[str, dict[str, Any]]] = {}
        self.tuples: dict[str, list[dict[str, Any]]] = {}
        self.check_count = 0

    def _eval_condition(
        self,
        model: dict[str, Any],
        tuple_cond: dict[str, Any] | None,
        req_context: dict[str, Any],
    ) -> bool:
        if not tuple_cond:
            return True
        cond_name = str(tuple_cond.get("name", ""))
        cond_def = (model.get("conditions") or {}).get(cond_name)
        if not isinstance(cond_def, dict):
            return False
        if cond_name == "not_expired":
            merged = dict(req_context)
            merged.update(tuple_cond.get("context") or {})
            req_at = merged.get("requested_at")
            exp_at = merged.get("expires_at")
            if not isinstance(req_at, str) or not isinstance(exp_at, str):
                return False
            return _parse_iso_utc(req_at) < _parse_iso_utc(exp_at)
        return False

    def _direct_tuples(
        self,
        store_id: str,
        relation: str,
        obj: str,
    ) -> list[dict[str, Any]]:
        return [
            t
            for t in self.tuples.get(store_id, [])
            if t["object"] == obj and t["relation"] == relation
        ]

    def _eval_node(
        self,
        store_id: str,
        model: dict[str, Any],
        type_map: dict[str, dict[str, Any]],
        user: str,
        relation: str,
        obj: str,
        node: dict[str, Any],
        req_context: dict[str, Any],
        visited: set[tuple[str, str, str]],
    ) -> bool:
        if "this" in node:
            for t in self._direct_tuples(store_id, relation, obj):
                if t["user"] == user and self._eval_condition(
                    model, t.get("condition"), req_context
                ):
                    return True
            return False
        if "computedUserset" in node:
            target_rel = str(node["computedUserset"]["relation"])
            return self._check_relation(
                store_id, model, type_map, user, target_rel, obj, req_context, visited
            )
        if "tupleToUserset" in node:
            ttu = node["tupleToUserset"]
            tupleset_rel = str(ttu["tupleset"]["relation"])
            computed_rel = str(ttu["computedUserset"]["relation"])
            for t in self._direct_tuples(store_id, tupleset_rel, obj):
                if not self._eval_condition(model, t.get("condition"), req_context):
                    continue
                if self._check_relation(
                    store_id,
                    model,
                    type_map,
                    user,
                    computed_rel,
                    str(t["user"]),
                    req_context,
                    visited,
                ):
                    return True
            return False
        if "union" in node:
            return any(
                self._eval_node(
                    store_id, model, type_map, user, relation, obj, child, req_context, visited
                )
                for child in node["union"]["child"]
            )
        if "intersection" in node:
            return all(
                self._eval_node(
                    store_id, model, type_map, user, relation, obj, child, req_context, visited
                )
                for child in node["intersection"]["child"]
            )
        if "difference" in node:
            diff = node["difference"]
            return self._eval_node(
                store_id, model, type_map, user, relation, obj, diff["base"], req_context, visited
            ) and not self._eval_node(
                store_id,
                model,
                type_map,
                user,
                relation,
                obj,
                diff["subtract"],
                req_context,
                visited,
            )
        return False

    def _check_relation(
        self,
        store_id: str,
        model: dict[str, Any],
        type_map: dict[str, dict[str, Any]],
        user: str,
        relation: str,
        obj: str,
        req_context: dict[str, Any],
        visited: set[tuple[str, str, str]],
    ) -> bool:
        key = (user, relation, obj)
        if key in visited:
            return False
        visited.add(key)
        try:
            obj_type = obj.split(":", 1)[0]
            td = type_map.get(obj_type)
            if not td:
                return False
            rel_node = (td.get("relations") or {}).get(relation)
            if not isinstance(rel_node, dict):
                return False
            return self._eval_node(
                store_id, model, type_map, user, relation, obj, rel_node, req_context, visited
            )
        finally:
            visited.discard(key)

    def check(
        self,
        store_id: str,
        model_id: str,
        tuple_key: dict[str, str],
        req_context: dict[str, Any],
    ) -> bool:
        with self.lock:
            self.check_count += 1
            if self.force_wrong_verdict:
                return True
            model = self.models[store_id][model_id]
            type_map = {td["type"]: td for td in model["type_definitions"]}
            return self._check_relation(
                store_id,
                model,
                type_map,
                tuple_key["user"],
                tuple_key["relation"],
                tuple_key["object"],
                req_context,
                set(),
            )


@contextlib.contextmanager
def _run_mock_openfga_server(state: _MockOpenFgaState) -> Any:
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

        def _send_json(self, status: int, body: dict[str, Any]) -> None:
            raw = json.dumps(body).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def _check_auth(self) -> bool:
            header = self.headers.get("Authorization", "")
            if header != f"Bearer {state.expected_auth_key}":
                self._send_json(401, {"code": "unauthenticated", "message": "invalid key"})
                return False
            return True

        def do_GET(self) -> None:
            path = urlparse(self.path).path
            if path == "/healthz":
                self._send_json(200, {"status": "SERVING"})
                return
            if not self._check_auth():
                return
            m = re.fullmatch(r"/stores/([^/]+)/authorization-models/([^/]+)", path)
            if m:
                store_id = unquote(m.group(1))
                model_id = unquote(m.group(2))
                with state.lock:
                    model = state.models.get(store_id, {}).get(model_id)
                if model is None:
                    self._send_json(404, {"code": "not_found"})
                    return
                self._send_json(200, {"authorization_model": {"id": model_id, **model}})
                return
            self._send_json(404, {"code": "not_found"})

        def do_POST(self) -> None:
            if not self._check_auth():
                return
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length)
            payload = json.loads(raw.decode("utf-8")) if raw else {}
            path = urlparse(self.path).path

            if path == "/stores":
                store_id = f"01BENCHSTORE{len(state.stores) + 1:04d}"
                with state.lock:
                    state.stores[store_id] = {"id": store_id, "name": payload.get("name", "")}
                    state.models[store_id] = {}
                    state.tuples[store_id] = []
                self._send_json(201, state.stores[store_id])
                return

            m_model = re.fullmatch(r"/stores/([^/]+)/authorization-models", path)
            if m_model:
                store_id = unquote(m_model.group(1))
                assert payload.get("schema_version") == "1.1"
                types = {td["type"] for td in payload.get("type_definitions", [])}
                assert {
                    "user",
                    "service",
                    "capability_class",
                    "agent",
                    "home",
                    "area",
                    "device",
                    "entity",
                } <= types
                assert "not_expired" in (payload.get("conditions") or {})
                model_id = f"01BENCHMODEL{len(state.models[store_id]) + 1:04d}"
                with state.lock:
                    state.models[store_id][model_id] = payload
                self._send_json(201, {"authorization_model_id": model_id})
                return

            m_write = re.fullmatch(r"/stores/([^/]+)/write", path)
            if m_write:
                store_id = unquote(m_write.group(1))
                with state.lock:
                    assert payload.get("authorization_model_id") in state.models[store_id]
                    writes = (payload.get("writes") or {}).get("tuple_keys") or []
                    deletes = (payload.get("deletes") or {}).get("tuple_keys") or []
                    for w in writes:
                        state.tuples[store_id].append(w)
                    for d in deletes:
                        state.tuples[store_id] = [
                            t
                            for t in state.tuples[store_id]
                            if not (
                                t["user"] == d["user"]
                                and t["relation"] == d["relation"]
                                and t["object"] == d["object"]
                            )
                        ]
                self._send_json(200, {})
                return

            m_check = re.fullmatch(r"/stores/([^/]+)/check", path)
            if m_check:
                store_id = unquote(m_check.group(1))
                model_id = str(payload.get("authorization_model_id", ""))
                if not model_id or model_id not in state.models.get(store_id, {}):
                    self._send_json(400, {"code": "invalid_model_id"})
                    return
                allowed = state.check(
                    store_id,
                    model_id,
                    payload["tuple_key"],
                    payload.get("context") or {},
                )
                self._send_json(200, {"allowed": allowed, "resolution": ""})
                return

            self._send_json(404, {"code": "not_found"})

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        port = server.server_address[1]
        yield f"http://127.0.0.1:{port}"
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)


# ==============================================================================
# 1. Static script syntax, digest pin, O3 tuning, and safety guardrails
# ==============================================================================


def test_shell_and_node_syntax_checks_pass() -> None:
    bash_res = subprocess.run(["bash", "-n", str(BENCH_SCRIPT)], capture_output=True, text=True)
    assert bash_res.returncode == 0, bash_res.stderr

    node_res = subprocess.run(
        [_node_bin(), "--check", str(BENCH_DRIVER)], capture_output=True, text=True
    )
    assert node_res.returncode == 0, node_res.stderr


def test_benchmark_runner_pins_immutable_arm64_digest_and_exact_o3_tuning() -> None:
    text = BENCH_SCRIPT.read_text(encoding="utf-8")

    match = PINNED_DIGEST_RE.search(text)
    assert match is not None, "runner script must pin OPENFGA_ARM64_DIGEST with @sha256:<64-hex>"
    assert match.group(1) != ZERO_DIGEST_HEX, "digest must not be an all-zero placeholder"

    for required in (
        "--platform linux/arm64",
        'CONTAINER_USER="$(id -u):$(id -g)"',
        '--user "${CONTAINER_USER}"',
        'OPENFGA_DATASTORE_ENGINE="sqlite"',
        "_journal_mode=WAL&_busy_timeout=5000",
        'OPENFGA_DATASTORE_MAX_OPEN_CONNS="4"',
        'OPENFGA_PLAYGROUND_ENABLED="false"',
        'CONTAINER_CPUS="0.5"',
        'CONTAINER_MEMORY="256m"',
        "--memory-swap=",
        "--read-only",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges:true",
        "127.0.0.1:${HOST_PORT}:8080",
        "household-model.fga",
        '"kb": 1000 / (1024 * 1024)',
        "docker inspect --format '{{.State.Running}}'",
        "BENCH_EXIT=",
    ):
        assert required in text, f"runner script missing required O3 setting: {required}"

    # Both real docker run invocations (migrate and run) and dry-run must pass --user
    assert text.count('--user "${CONTAINER_USER}"') >= 4, (
        "runner script must pass --user in both dry-run previews and both docker run calls"
    )

    # Zero production mounts or 0.0.0.0 port exposure in executable lines
    exec_lines = "\n".join(line for line in text.splitlines() if not line.lstrip().startswith("#"))
    assert "/var/lib/secure-home" not in exec_lines
    assert "/run/secure-home" not in exec_lines
    assert '-p "0.0.0.0:' not in exec_lines


def _make_stub(directory: Path, name: str, body: str) -> Path:
    stub = directory / name
    stub.write_text(f"#!/usr/bin/env bash\n{body}\n", encoding="utf-8")
    stub.chmod(0o755)
    return stub


def test_runner_refuses_production_pi_hostname_and_supports_offline_dry_run(
    tmp_path: Path,
) -> None:
    sentinel_file = tmp_path / "docker_invoked"
    stub_dir = tmp_path / "stubs"
    stub_dir.mkdir()
    _make_stub(
        stub_dir,
        "docker",
        f'printf "called %s\\n" "$*" > "{sentinel_file}"\nexit 99',
    )
    stub_env = {**os.environ, "PATH": f"{stub_dir}:{os.environ.get('PATH', '')}"}

    # 1. --test-hostname WITHOUT --dry-run MUST exit 2 and NEVER invoke docker
    bypass_attempt = subprocess.run(
        ["bash", str(BENCH_SCRIPT), "--test-hostname", "safe-host"],
        env=stub_env,
        capture_output=True,
        text=True,
    )
    assert bypass_attempt.returncode == 2
    assert "--test-hostname is only permitted together with --dry-run" in bypass_attempt.stderr
    assert not sentinel_file.exists(), "docker must never be invoked on --test-hostname rejection"

    # 2. --test-hostname home-agent-pi --dry-run exits 2, refused by guardrail
    refused = subprocess.run(
        ["bash", str(BENCH_SCRIPT), "--dry-run", "--test-hostname", "home-agent-pi"],
        env=stub_env,
        capture_output=True,
        text=True,
    )
    assert refused.returncode == 2
    assert "REFUSED" in refused.stderr
    assert not sentinel_file.exists()

    # 3. --test-hostname staging-arm64 --dry-run exits 0, prints dry-run preview
    dry = subprocess.run(
        ["bash", str(BENCH_SCRIPT), "--dry-run", "--test-hostname", "staging-arm64"],
        env=stub_env,
        capture_output=True,
        text=True,
    )
    assert dry.returncode == 0, dry.stderr
    assert "openfga/openfga@sha256:" in dry.stdout
    assert "OPENFGA_PLAYGROUND_ENABLED=false" in dry.stdout
    assert "--cpus=0.5 --memory=256m" in dry.stdout
    assert dry.stdout.count("--user ") == 2
    assert not sentinel_file.exists()

    # Missing value after flag exits 2 cleanly instead of unbound variable crash
    missing_val = subprocess.run(
        ["bash", str(BENCH_SCRIPT), "--iterations"],
        env=stub_env,
        capture_output=True,
        text=True,
    )
    assert missing_val.returncode == 2
    assert "requires a value" in missing_val.stderr
    assert not sentinel_file.exists()


def test_runner_fails_closed_on_missing_or_production_real_hostname(tmp_path: Path) -> None:
    # 4. Failing/empty hostname + uname detection WITHOUT --dry-run -> exit 2, never calls docker
    fail_stubs = tmp_path / "fail_host_stubs"
    fail_stubs.mkdir()
    sentinel_fail = tmp_path / "docker_called_fail_host"
    _make_stub(fail_stubs, "hostname", "exit 1")
    _make_stub(fail_stubs, "uname", "exit 1")
    _make_stub(
        fail_stubs,
        "docker",
        f'printf "called %s\\n" "$*" > "{sentinel_fail}"\nexit 99',
    )
    fail_env = {**os.environ, "PATH": f"{fail_stubs}:{os.environ.get('PATH', '')}"}
    fail_env.pop("ALLOW_PRODUCTION_PI_BENCHMARK", None)

    missing_host = subprocess.run(
        ["bash", str(BENCH_SCRIPT)],
        env=fail_env,
        capture_output=True,
        text=True,
    )
    assert missing_host.returncode == 2
    assert "unable to determine host identity reliably" in missing_host.stderr
    assert not sentinel_fail.exists(), "docker must never run when host identity cannot be probed"

    # 5. Simulated real hostname returning home-agent-pi or home-agent-pi.local WITHOUT --dry-run
    for simulated_host in ("home-agent-pi", "home-agent-pi.local"):
        prod_stubs = tmp_path / f"prod_stubs_{simulated_host}"
        prod_stubs.mkdir()
        sentinel_prod = tmp_path / f"docker_called_{simulated_host}"
        _make_stub(prod_stubs, "hostname", f'echo "{simulated_host}"')
        _make_stub(
            prod_stubs,
            "docker",
            f'printf "called %s\\n" "$*" > "{sentinel_prod}"\nexit 99',
        )
        prod_env = {**os.environ, "PATH": f"{prod_stubs}:{os.environ.get('PATH', '')}"}
        prod_env.pop("ALLOW_PRODUCTION_PI_BENCHMARK", None)

        blocked = subprocess.run(
            ["bash", str(BENCH_SCRIPT)],
            env=prod_env,
            capture_output=True,
            text=True,
        )
        assert blocked.returncode == 2, f"expected exit 2 for {simulated_host}: {blocked.stderr}"
        assert "REFUSED" in blocked.stderr
        assert simulated_host in blocked.stderr
        assert not sentinel_prod.exists(), f"docker must never run on {simulated_host}"


def test_benchmark_package_has_no_private_identifiers_or_adv_g46_claims() -> None:
    for path in (
        BENCH_SCRIPT,
        BENCH_DRIVER,
        BENCH_README,
        BENCH_DIR.parent / "README.md",
        Path(__file__),
    ):
        text = path.read_text(encoding="utf-8")
        assert not PERSONAL_HOME_RE.search(text), (
            f"hardcoded personal home path found in {path.relative_to(REPO_ROOT)}"
        )
        if path == Path(__file__):
            continue
        assert not RFC1918_RE.search(text), f"RFC 1918 IP found in {path.relative_to(REPO_ROOT)}"
        assert not TAILNET_DOMAIN_RE.search(text), (
            f"tailnet domain found in {path.relative_to(REPO_ROOT)}"
        )
        for label, pattern in GOVERNANCE_CLAIM_PATTERNS:
            m = pattern.search(text)
            assert m is None, (
                f"ADV-G46 {label} claim found in {path.relative_to(REPO_ROOT)}: {m.group(0)!r}"
            )


def test_dsl_parser_omits_empty_direct_types_and_supports_parenthesized_expressions() -> None:
    probe = r"""
import { readFileSync } from 'node:fs';
import {
  parseFgaDslToOpenFgaJson,
  DEFAULT_MODEL_PATH,
} from './scripts/benchmarks/openfga-sqlite/benchmark.mjs';

const canonical = parseFgaDslToOpenFgaJson(readFileSync(DEFAULT_MODEL_PATH, 'utf8'));
const deviceType = canonical.type_definitions.find((td) => td.type === 'device');
const computedMeta = deviceType.metadata.relations.can_read_sensitive;
if ('directly_related_user_types' in computedMeta) {
  throw new Error('computed-only relation must omit directly_related_user_types');
}
const directMeta = deviceType.metadata.relations.sensitive_reader;
const directTypes = directMeta.directly_related_user_types;
if (!Array.isArray(directTypes) || directTypes.length === 0) {
  throw new Error('direct relation must keep non-empty directly_related_user_types');
}

const synthetic = parseFgaDslToOpenFgaJson(`
model
  schema 1.1
type user
type service
type capability_class
type agent
type home
type area
type device
  relations
    define owner: [user]
    define member: [user]
    define blocked: [user]
    define effective: (owner or member) but not blocked
type entity
condition not_expired(requested_at: timestamp, expires_at: timestamp) {
  requested_at < expires_at
}
`);
const synthDevice = synthetic.type_definitions.find((td) => td.type === 'device');
const eff = synthDevice.relations.effective;
if (!eff.difference || !eff.difference.base.union || !eff.difference.subtract.computedUserset) {
  throw new Error('parenthesized rewrite parsed incorrectly: ' + JSON.stringify(eff));
}
console.log('OK');
"""
    res = subprocess.run(
        [_node_bin(), "--input-type=module", "-e", probe],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
    )
    assert res.returncode == 0, res.stderr
    assert res.stdout.strip() == "OK"


# ==============================================================================
# 2. End-to-end offline execution against loopback mock OpenFGA server
# ==============================================================================


def test_end_to_end_benchmark_and_restart_verification_against_loopback_mock(
    tmp_path: Path,
) -> None:
    ephemeral_key = os.urandom(16).hex()
    key_file = tmp_path / "bench_key"
    key_file.write_text(ephemeral_key, encoding="utf-8")
    state_file = tmp_path / "phase1-state.json"
    json_out = tmp_path / "report.json"
    md_out = tmp_path / "summary.md"

    state = _MockOpenFgaState(ephemeral_key)
    with _run_mock_openfga_server(state) as base_url:
        phase1 = subprocess.run(
            [
                _node_bin(),
                str(BENCH_DRIVER),
                "--phase",
                "benchmark",
                "--base-url",
                base_url,
                "--auth-key-file",
                str(key_file),
                "--model-path",
                str(CANONICAL_MODEL_PATH),
                "--iterations",
                "12",
                "--warmup",
                "2",
                "--extra-tuples",
                "40",
                "--concurrency",
                "4",
                "--state-out",
                str(state_file),
            ],
            capture_output=True,
            text=True,
        )
        assert phase1.returncode == 0, phase1.stderr
        assert state_file.is_file()

        # Simulate clean container restart by running phase 2 against the same persisted state
        phase2 = subprocess.run(
            [
                _node_bin(),
                str(BENCH_DRIVER),
                "--phase",
                "verify-restart",
                "--base-url",
                base_url,
                "--auth-key-file",
                str(key_file),
                "--model-path",
                str(CANONICAL_MODEL_PATH),
                "--state-in",
                str(state_file),
                "--pinned-image",
                "openfga/openfga@sha256:004f35e86e257bea8c7afee761ad35287b561eb1dc3bc3337cf22f0962ba1387",
                "--host-arch",
                "aarch64",
                "--migrate-ms",
                "245.5",
                "--cold-start-ms",
                "612.4",
                "--restart-ms",
                "389.1",
                "--idle-rss-mib",
                "42.5",
                "--burst-rss-mib",
                "96.2",
                "--sqlite-db-bytes",
                "524288",
                "--sqlite-wal-bytes",
                "131072",
                "--sqlite-shm-bytes",
                "32768",
                "--json-out",
                str(json_out),
                "--markdown-out",
                str(md_out),
            ],
            capture_output=True,
            text=True,
        )
        assert phase2.returncode == 0, phase2.stderr

    report = json.loads(json_out.read_text(encoding="utf-8"))
    markdown = md_out.read_text(encoding="utf-8")

    # Ensure ephemeral auth key never leaked into JSON or Markdown output
    assert ephemeral_key not in json_out.read_text(encoding="utf-8")
    assert ephemeral_key not in markdown

    assert report["thresholds"]["overall_passed"] is True
    assert report["benchmark"]["model_schema_version"] == "1.1"
    assert report["benchmark"]["model_type_count"] == 8
    assert report["benchmark"]["tuple_count"] == 28 + 40
    assert set(report["benchmark"]["scenarios"].keys()) == {
        "delegated_permit",
        "unauthorized_deny",
        "autonomous_deny",
        "guest_expiry_active_permit",
        "guest_expiry_expired_deny",
    }
    for scenario in report["benchmark"]["scenarios"].values():
        assert scenario["correctness_ok"] is True
        assert scenario["count"] == 12
        assert scenario["p50_ms"] <= scenario["p95_ms"] <= scenario["p99_ms"]

    rev = report["benchmark"]["concurrent_revocation"]
    assert rev["post_revocation_allowed"] is False
    assert rev["concurrent_check_errors"] == 0
    assert rev["revocation_write_ms"] >= 0

    assert report["restart_persistence"]["verified"] is True
    assert report["restart_persistence"]["model_persisted"] is True
    assert report["restart_persistence"]["revocation_persisted"] is True
    assert report["resources"]["idle_rss_mib"] == 42.5
    assert report["resources"]["burst_rss_mib"] == 96.2
    assert report["resources"]["sqlite_total_mib"] < 1.0

    assert "# ARM64 OpenFGA SQLite Benchmark Summary" in markdown
    assert "**PASS**" in markdown
    assert "`delegated_permit`" in markdown
    assert "`guest_expiry_expired_deny`" in markdown


# ==============================================================================
# 3. Fail-closed negative controls (thresholds, non-loopback, wrong verdict)
# ==============================================================================


def test_benchmark_fails_closed_when_rss_or_sqlite_exceeds_target_caps(tmp_path: Path) -> None:
    ephemeral_key = os.urandom(16).hex()
    key_file = tmp_path / "bench_key"
    key_file.write_text(ephemeral_key, encoding="utf-8")
    json_out = tmp_path / "rss-fail.json"

    state = _MockOpenFgaState(ephemeral_key)
    with _run_mock_openfga_server(state) as base_url:
        rss_fail = subprocess.run(
            [
                _node_bin(),
                str(BENCH_DRIVER),
                "--phase",
                "full",
                "--base-url",
                base_url,
                "--auth-key-file",
                str(key_file),
                "--iterations",
                "3",
                "--warmup",
                "1",
                "--extra-tuples",
                "5",
                "--concurrency",
                "2",
                "--burst-rss-mib",
                "300.5",
                "--json-out",
                str(json_out),
            ],
            capture_output=True,
            text=True,
        )
        assert rss_fail.returncode == 1
        report = json.loads(json_out.read_text(encoding="utf-8"))
        assert report["thresholds"]["overall_passed"] is False
        burst_check = next(
            c for c in report["thresholds"]["checks"] if c["name"] == "burst_rss_mib"
        )
        assert burst_check["passed"] is False

        # Zero RSS (e.g. cgroup memory accounting disabled) MUST fail closed
        zero_rss_json = tmp_path / "zero-rss-fail.json"
        zero_rss_md = tmp_path / "zero-rss-fail.md"
        zero_rss_fail = subprocess.run(
            [
                _node_bin(),
                str(BENCH_DRIVER),
                "--phase",
                "full",
                "--base-url",
                base_url,
                "--auth-key-file",
                str(key_file),
                "--iterations",
                "3",
                "--warmup",
                "1",
                "--extra-tuples",
                "5",
                "--concurrency",
                "2",
                "--idle-rss-mib",
                "0.0",
                "--burst-rss-mib",
                "0.0",
                "--json-out",
                str(zero_rss_json),
                "--markdown-out",
                str(zero_rss_md),
            ],
            capture_output=True,
            text=True,
        )
        assert zero_rss_fail.returncode == 1
        zero_report = json.loads(zero_rss_json.read_text(encoding="utf-8"))
        assert zero_report["thresholds"]["overall_passed"] is False
        for check_name in ("idle_rss_mib", "burst_rss_mib"):
            chk = next(c for c in zero_report["thresholds"]["checks"] if c["name"] == check_name)
            assert chk["passed"] is False
            assert chk["note"] == "RSS_UNMEASURED_OR_ZERO"
        assert "RSS_UNMEASURED_OR_ZERO" in zero_rss_md.read_text(encoding="utf-8")

        # Zero SQLite DB bytes MUST fail closed
        zero_db_json = tmp_path / "zero-db-fail.json"
        zero_db_fail = subprocess.run(
            [
                _node_bin(),
                str(BENCH_DRIVER),
                "--phase",
                "full",
                "--base-url",
                base_url,
                "--auth-key-file",
                str(key_file),
                "--iterations",
                "3",
                "--warmup",
                "1",
                "--extra-tuples",
                "5",
                "--concurrency",
                "2",
                "--sqlite-db-bytes",
                "0",
                "--json-out",
                str(zero_db_json),
            ],
            capture_output=True,
            text=True,
        )
        assert zero_db_fail.returncode == 1
        zero_db_report = json.loads(zero_db_json.read_text(encoding="utf-8"))
        assert zero_db_report["thresholds"]["overall_passed"] is False
        db_chk = next(
            c for c in zero_db_report["thresholds"]["checks"] if c["name"] == "sqlite_db_bytes"
        )
        assert db_chk["passed"] is False
        assert db_chk["note"] == "SQLITE_DB_UNMEASURED_OR_ZERO"

        # SQLite footprint breach (> 50 MiB)
        sqlite_fail = subprocess.run(
            [
                _node_bin(),
                str(BENCH_DRIVER),
                "--phase",
                "full",
                "--base-url",
                base_url,
                "--auth-key-file",
                str(key_file),
                "--iterations",
                "3",
                "--warmup",
                "1",
                "--extra-tuples",
                "5",
                "--concurrency",
                "2",
                "--sqlite-db-bytes",
                str(60 * 1024 * 1024),
            ],
            capture_output=True,
            text=True,
        )
        assert sqlite_fail.returncode == 1


def test_benchmark_rejects_invalid_cli_numeric_flags() -> None:
    for bad_args in (
        ["--iterations", "abc"],
        ["--iterations", "0"],
        ["--concurrency", "-2"],
        ["--p99-threshold-ms", "0"],
        ["--memory-cap-mib", "NaN"],
        ["--idle-rss-mib", "not-a-number"],
    ):
        res = subprocess.run(
            [_node_bin(), str(BENCH_DRIVER), *bad_args],
            capture_output=True,
            text=True,
        )
        assert res.returncode == 1, f"expected nonzero exit for {bad_args}"
        assert "benchmark error:" in res.stderr


def test_benchmark_refuses_non_loopback_url_and_wrong_verdicts(tmp_path: Path) -> None:
    # Non-loopback host refused before any HTTP call
    non_loopback = subprocess.run(
        [
            _node_bin(),
            str(BENCH_DRIVER),
            "--phase",
            "full",
            "--base-url",
            "http://198.51.100.10:8080",
        ],
        capture_output=True,
        text=True,
    )
    assert non_loopback.returncode == 1
    assert "Refusing non-loopback target host" in non_loopback.stderr

    # Broken PDP returning wrong verdict fails closed loudly
    ephemeral_key = os.urandom(16).hex()
    key_file = tmp_path / "bench_key"
    key_file.write_text(ephemeral_key, encoding="utf-8")
    broken_state = _MockOpenFgaState(ephemeral_key, force_wrong_verdict=True)
    with _run_mock_openfga_server(broken_state) as base_url:
        wrong = subprocess.run(
            [
                _node_bin(),
                str(BENCH_DRIVER),
                "--phase",
                "full",
                "--base-url",
                base_url,
                "--auth-key-file",
                str(key_file),
                "--iterations",
                "2",
                "--warmup",
                "0",
                "--extra-tuples",
                "0",
                "--concurrency",
                "2",
            ],
            capture_output=True,
            text=True,
        )
        assert wrong.returncode == 1
        assert "Correctness mismatch" in wrong.stderr
