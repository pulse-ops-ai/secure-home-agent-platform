#!/usr/bin/env python3
"""Companion verification driver for the disposable HA 2026.12.4 + Wyoming E2E harness.

Pure Python 3.13 standard library only:
- Wyoming TCP protocol framing helpers (`describe`, `synthesize`, `transcribe`)
- Loopback Voice Assist HTTP bridge fixture server implementing the exact
  `apps/web/src/voice-assist/assist-bridge.ts` JSON contract
- Disposable Home Assistant 2026.12.4 onboarding, config flow, `prefer_local_intents`
  Assist pipeline setup, and 5-stage verification runner
- Offline `--check-syntax` mode for zero-network, zero-Docker self-verification
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import hmac
import http.client
import json
import os
import secrets
import socket
import struct
import sys
import time
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import urlencode

EXPECTED_PAYLOAD_KEYS: frozenset[str] = frozenset(
    {
        "conversationId",
        "utterance",
        "language",
        "satelliteId",
        "wakeWord",
        "areaHint",
    }
)
REQUIRED_PAYLOAD_KEYS: frozenset[str] = frozenset({"conversationId", "utterance", "language"})
FORBIDDEN_IDENTITY_HEADERS: frozenset[str] = frozenset(
    {
        "x-user-id",
        "x-actor-sub",
        "x-actor-id",
        "x-forwarded-user",
        "x-remote-user",
        "x-auth-user",
        "x-platform-edge-user",
        "x-platform-edge-sub",
        "x-principal-id",
        "x-home-assistant-user",
    }
)
WYOMING_VERSION = "1.5.4"
WS_MAGIC_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
MAX_WS_HANDSHAKE_BYTES = 16384


# ---------------------------------------------------------------------------
# Wyoming TCP protocol helpers (pure Python stdlib, unit-testable offline)
# ---------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class WyomingEvent:
    """Single decoded Wyoming protocol frame."""

    event_type: str
    data: dict[str, Any]
    payload: bytes = b""


def encode_wyoming_event(
    event_type: str,
    data: dict[str, Any] | None = None,
    payload: bytes = b"",
) -> bytes:
    """Encode a Wyoming event into newline-delimited JSON header + data + payload."""
    data_bytes = json.dumps(data, separators=(",", ":")).encode("utf-8") if data else b""
    header: dict[str, Any] = {"type": event_type, "version": WYOMING_VERSION}
    if data_bytes:
        header["data_length"] = len(data_bytes)
    if payload:
        header["payload_length"] = len(payload)
    header_line = json.dumps(header, separators=(",", ":")).encode("utf-8") + b"\n"
    return header_line + data_bytes + payload


def _read_exact(sock: socket.socket, count: int) -> bytes:
    buf = bytearray()
    while len(buf) < count:
        chunk = sock.recv(count - len(buf))
        if not chunk:
            raise EOFError(f"Unexpected EOF after {len(buf)} of {count} bytes")
        buf.extend(chunk)
    return bytes(buf)


def _read_line(sock: socket.socket, max_bytes: int = 65536) -> bytes:
    buf = bytearray()
    while len(buf) < max_bytes:
        ch = sock.recv(1)
        if not ch:
            if not buf:
                raise EOFError("Unexpected EOF reading Wyoming header line")
            break
        if ch == b"\n":
            return bytes(buf)
        buf.extend(ch)
    raise ValueError("Wyoming header line exceeded maximum length")


def read_wyoming_event(sock: socket.socket) -> WyomingEvent:
    """Read a single Wyoming event frame from a connected TCP socket."""
    raw_header = _read_line(sock)
    header: Any = json.loads(raw_header.decode("utf-8"))
    if not isinstance(header, dict) or not isinstance(header.get("type"), str):
        raise ValueError("Malformed Wyoming header frame")

    merged_data: dict[str, Any] = {}
    inline_data = header.get("data")
    if isinstance(inline_data, dict):
        merged_data.update(inline_data)

    data_length = int(header.get("data_length") or 0)
    if data_length > 0:
        extra_raw = _read_exact(sock, data_length)
        extra_parsed: Any = json.loads(extra_raw.decode("utf-8"))
        if isinstance(extra_parsed, dict):
            merged_data.update(extra_parsed)

    payload_length = int(header.get("payload_length") or 0)
    payload = _read_exact(sock, payload_length) if payload_length > 0 else b""
    return WyomingEvent(event_type=header["type"], data=merged_data, payload=payload)


def wyoming_describe(host: str, port: int, timeout: float = 10.0) -> WyomingEvent:
    """Send Wyoming `describe` and wait for `info` response."""
    with socket.create_connection((host, port), timeout=timeout) as sock:
        sock.settimeout(timeout)
        sock.sendall(encode_wyoming_event("describe"))
        event = read_wyoming_event(sock)
        if event.event_type != "info":
            raise RuntimeError(f"Expected Wyoming 'info' event, got {event.event_type!r}")
        return event


def wyoming_synthesize(
    host: str,
    port: int,
    text: str,
    timeout: float = 30.0,
) -> tuple[int, int, int, bytes]:
    """Synthesize spoken PCM audio via Wyoming Piper."""
    with socket.create_connection((host, port), timeout=timeout) as sock:
        sock.settimeout(timeout)
        sock.sendall(encode_wyoming_event("synthesize", {"text": text}))
        rate = 22050
        width = 2
        channels = 1
        pcm = bytearray()
        while True:
            event = read_wyoming_event(sock)
            if event.event_type == "audio-start":
                rate = int(event.data.get("rate", rate))
                width = int(event.data.get("width", width))
                channels = int(event.data.get("channels", channels))
            elif event.event_type == "audio-chunk":
                pcm.extend(event.payload)
            elif event.event_type == "audio-stop":
                break
        if not pcm:
            raise RuntimeError("Wyoming Piper returned zero audio bytes")
        return rate, width, channels, bytes(pcm)


def wyoming_transcribe(
    host: str,
    port: int,
    *,
    rate: int,
    width: int,
    channels: int,
    pcm_bytes: bytes,
    language: str = "en",
    timeout: float = 45.0,
) -> str:
    """Transcribe PCM audio via Wyoming Whisper."""
    with socket.create_connection((host, port), timeout=timeout) as sock:
        sock.settimeout(timeout)
        sock.sendall(encode_wyoming_event("transcribe", {"language": language}))
        audio_meta = {"rate": rate, "width": width, "channels": channels}
        sock.sendall(encode_wyoming_event("audio-start", audio_meta))
        chunk_size = 4096
        for offset in range(0, len(pcm_bytes), chunk_size):
            chunk = pcm_bytes[offset : offset + chunk_size]
            sock.sendall(encode_wyoming_event("audio-chunk", audio_meta, chunk))
        sock.sendall(encode_wyoming_event("audio-stop"))
        while True:
            event = read_wyoming_event(sock)
            if event.event_type == "transcript":
                text = event.data.get("text")
                if not isinstance(text, str):
                    raise RuntimeError("Wyoming Whisper transcript event lacked text")
                return text.strip()


# ---------------------------------------------------------------------------
# Loopback Voice Assist HTTP Bridge fixture server (runs inside disposable HA netns)
# ---------------------------------------------------------------------------


def _read_control_state(state_file: Path) -> dict[str, Any]:
    if not state_file.is_file():
        return {"revoked": False, "requests": []}
    raw: Any = json.loads(state_file.read_text(encoding="utf-8"))
    if not isinstance(raw, dict):
        return {"revoked": False, "requests": []}
    return raw


def _write_control_state(state_file: Path, data: dict[str, Any]) -> None:
    tmp_path = state_file.with_suffix(".tmp")
    tmp_path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    tmp_path.replace(state_file)


def run_bridge_fixture_server(
    *,
    host: str,
    port: int,
    credential_file: Path,
    state_file: Path,
) -> None:
    """Serve a strict loopback Voice Assist HTTP bridge fixture for disposable E2E runs."""
    expected_credential = credential_file.read_text(encoding="utf-8").strip()
    if not state_file.exists():
        _write_control_state(state_file, {"revoked": False, "requests": []})

    class BridgeHandler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: object) -> None:  # noqa: A002
            return

        def _send_json(self, status: int, body: dict[str, Any]) -> None:
            encoded = json.dumps(body, separators=(",", ":")).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(encoded)))
            self.end_headers()
            self.wfile.write(encoded)

        def do_POST(self) -> None:
            if self.path != "/v1/assist/conversation":
                self._send_json(404, {"error": "not_found"})
                return

            state = _read_control_state(state_file)
            lowered_headers = {k.lower(): v for k, v in self.headers.items()}
            spoofed = sorted(key for key in lowered_headers if key in FORBIDDEN_IDENTITY_HEADERS)

            content_len = int(lowered_headers.get("content-length", "0"))
            raw_body = self.rfile.read(min(content_len, 65536))
            try:
                parsed: Any = json.loads(raw_body.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                self._send_json(400, {"error": "invalid_json"})
                return

            if not isinstance(parsed, dict):
                self._send_json(400, {"error": "invalid_body"})
                return

            keys = frozenset(parsed.keys())
            unknown_keys = sorted(keys - EXPECTED_PAYLOAD_KEYS)
            missing_keys = sorted(REQUIRED_PAYLOAD_KEYS - keys)

            auth_header = lowered_headers.get("authorization", "")
            prefix = "Bearer "
            presented = auth_header[len(prefix) :] if auth_header.startswith(prefix) else ""
            authorized = (
                bool(expected_credential)
                and not bool(state.get("revoked", False))
                and hmac.compare_digest(presented, expected_credential)
            )

            record = {
                "path": self.path,
                "correlationId": lowered_headers.get("x-correlation-id", ""),
                "spoofedHeaders": spoofed,
                "unknownKeys": unknown_keys,
                "missingKeys": missing_keys,
                "utterance": parsed.get("utterance"),
                "language": parsed.get("language"),
                "satelliteId": parsed.get("satelliteId"),
                "authorized": authorized,
            }
            requests_log = state.setdefault("requests", [])
            if isinstance(requests_log, list):
                requests_log.append(record)
            _write_control_state(state_file, state)

            if spoofed or unknown_keys or missing_keys:
                self._send_json(400, {"error": "contract_violation"})
                return

            if not authorized:
                status_code = 403 if bool(state.get("revoked", False)) else 401
                self._send_json(status_code, {"error": "unauthorized"})
                return

            utterance_text = str(parsed.get("utterance", "")).lower()
            if "garage" in utterance_text:
                spoken = "Yes, the Disposable Garage Door is closed."
                outcome = "fresh_closed"
                confirmed_closed = True
            else:
                spoken = "I can only check read-only garage door status and solar generation."
                outcome = "refused_ungranted"
                confirmed_closed = False

            corr_id = (
                lowered_headers.get("x-correlation-id", "") or f"corr-e2e-{secrets.token_hex(4)}"
            )
            self._send_json(
                200,
                {
                    "conversationId": str(parsed.get("conversationId", "")),
                    "correlationId": corr_id,
                    "requestId": f"req-e2e-{secrets.token_hex(4)}",
                    "authenticated": True,
                    "outcomeKind": outcome,
                    "confirmedClosed": confirmed_closed,
                    "spokenText": spoken,
                    "warnings": [],
                    "tts": {
                        "status": "skipped",
                        "protocol": "wyoming-piper",
                        "audioBytes": 0,
                        "chunkCount": 0,
                    },
                },
            )

    server = ThreadingHTTPServer((host, port), BridgeHandler)
    try:
        server.serve_forever()
    finally:
        server.server_close()


# ---------------------------------------------------------------------------
# Minimal RFC 6455 loopback WebSocket client for HA 2026.12.4 Assist API
# ---------------------------------------------------------------------------


class SimpleLoopbackWebSocket:
    """Minimal stdlib RFC 6455 client for loopback Home Assistant `/api/websocket`."""

    def __init__(self, host: str, port: int, path: str, timeout: float = 15.0) -> None:
        self._sock = socket.create_connection((host, port), timeout=timeout)
        self._sock.settimeout(timeout)
        self._read_buf = bytearray()
        ws_key = base64.b64encode(os.urandom(16)).decode("ascii")
        handshake = (
            f"GET {path} HTTP/1.1\r\n"
            f"Host: {host}:{port}\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {ws_key}\r\n"
            "Sec-WebSocket-Version: 13\r\n\r\n"
        )
        self._sock.sendall(handshake.encode("ascii"))
        response = bytearray()
        while b"\r\n\r\n" not in response:
            if len(response) >= MAX_WS_HANDSHAKE_BYTES:
                self._sock.close()
                raise RuntimeError("WebSocket handshake headers exceeded maximum size")
            chunk = self._sock.recv(min(1024, MAX_WS_HANDSHAKE_BYTES - len(response)))
            if not chunk:
                self._sock.close()
                raise RuntimeError("WebSocket handshake closed unexpectedly")
            response.extend(chunk)
        sep_idx = response.index(b"\r\n\r\n")
        header_text = response[:sep_idx].decode("ascii", errors="replace")
        remainder = response[sep_idx + 4 :]
        if remainder:
            self._read_buf.extend(remainder)
        if " 101 " not in header_text.splitlines()[0]:
            self._sock.close()
            raise RuntimeError(f"WebSocket handshake failed: {header_text.splitlines()[0]}")
        expected_accept = base64.b64encode(
            hashlib.sha1((ws_key + WS_MAGIC_GUID).encode("ascii"), usedforsecurity=False).digest()
        ).decode("ascii")
        if expected_accept not in header_text:
            self._sock.close()
            raise RuntimeError("WebSocket handshake Sec-WebSocket-Accept mismatch")

    def close(self) -> None:
        self._sock.close()

    def _read_exact(self, count: int) -> bytes:
        while len(self._read_buf) < count:
            chunk = self._sock.recv(max(4096, count - len(self._read_buf)))
            if not chunk:
                raise EOFError(f"Unexpected EOF after {len(self._read_buf)} of {count} bytes")
            self._read_buf.extend(chunk)
        out = bytes(self._read_buf[:count])
        del self._read_buf[:count]
        return out

    def send_json(self, payload: dict[str, Any]) -> None:
        data = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        mask = os.urandom(4)
        length = len(data)
        frame = bytearray([0x81])
        if length < 126:
            frame.append(0x80 | length)
        elif length < 65536:
            frame.append(0x80 | 126)
            frame.extend(struct.pack("!H", length))
        else:
            frame.append(0x80 | 127)
            frame.extend(struct.pack("!Q", length))
        frame.extend(mask)
        frame.extend(bytes(b ^ mask[idx % 4] for idx, b in enumerate(data)))
        self._sock.sendall(bytes(frame))

    def recv_json(self) -> dict[str, Any]:
        while True:
            head = self._read_exact(2)
            opcode = head[0] & 0x0F
            masked = bool(head[1] & 0x80)
            length = head[1] & 0x7F
            if length == 126:
                length = struct.unpack("!H", self._read_exact(2))[0]
            elif length == 127:
                length = struct.unpack("!Q", self._read_exact(8))[0]
            mask = self._read_exact(4) if masked else b""
            payload = self._read_exact(length)
            if masked:
                payload = bytes(b ^ mask[idx % 4] for idx, b in enumerate(payload))
            if opcode == 0x9:  # ping -> pong
                self._sock.sendall(bytes([0x8A, 0x80]) + b"\x00\x00\x00\x00")
                continue
            if opcode == 0x8:
                raise EOFError("WebSocket closed by server")
            if opcode == 0x1:
                parsed: Any = json.loads(payload.decode("utf-8"))
                if isinstance(parsed, dict):
                    return parsed
                raise RuntimeError("Unexpected non-object WebSocket message")


# ---------------------------------------------------------------------------
# Home Assistant HTTP + E2E verification stages
# ---------------------------------------------------------------------------


def _ha_http_request(
    host: str,
    port: int,
    method: str,
    path: str,
    *,
    headers: dict[str, str] | None = None,
    body: bytes | None = None,
    timeout: float = 15.0,
) -> tuple[int, bytes]:
    conn = http.client.HTTPConnection(host, port, timeout=timeout)
    try:
        conn.request(method, path, body=body, headers=headers or {})
        resp = conn.getresponse()
        return resp.status, resp.read(262144)
    finally:
        conn.close()


def _wait_for_http_ready(host: str, port: int, path: str, timeout_seconds: float) -> None:
    deadline = time.monotonic() + timeout_seconds
    last_err = "not started"
    while time.monotonic() < deadline:
        try:
            status, _ = _ha_http_request(host, port, "GET", path, timeout=3.0)
            if status == 200:
                return
            last_err = f"HTTP {status}"
        except OSError as err:
            last_err = str(err)
        time.sleep(1.0)
    raise TimeoutError(f"Timed out waiting for http://{host}:{port}{path} ({last_err})")


def _wait_for_wyoming_ready(host: str, port: int, timeout_seconds: float) -> WyomingEvent:
    deadline = time.monotonic() + timeout_seconds
    last_err = "not started"
    while time.monotonic() < deadline:
        try:
            return wyoming_describe(host, port, timeout=5.0)
        except (OSError, ValueError, RuntimeError) as err:
            last_err = str(err)
            time.sleep(1.0)
    raise TimeoutError(f"Timed out waiting for Wyoming service at {host}:{port} ({last_err})")


def _onboard_disposable_ha(ha_host: str, ha_port: int) -> str:
    """Complete disposable HA onboarding and return a disposable access credential."""
    client_id = f"http://{ha_host}:{ha_port}/"
    disposable_pass = secrets.token_urlsafe(18)

    status, body = _ha_http_request(
        ha_host,
        ha_port,
        "POST",
        "/api/onboarding/users",
        headers={"Content-Type": "application/json"},
        body=json.dumps(
            {
                "client_id": client_id,
                "name": "Disposable E2E Operator",
                "username": "e2e_operator",
                "password": disposable_pass,
                "language": "en",
            }
        ).encode("utf-8"),
    )
    if status != 200:
        raise RuntimeError(f"HA onboarding user creation failed: HTTP {status}")
    auth_code = json.loads(body.decode("utf-8"))["auth_code"]

    form_body = urlencode(
        {
            "grant_type": "authorization_code",
            "code": auth_code,
            "client_id": client_id,
        }
    ).encode("utf-8")
    status, token_body = _ha_http_request(
        ha_host,
        ha_port,
        "POST",
        "/auth/token",
        headers={"Content-Type": "application/x-www-form-urlencoded"},
        body=form_body,
    )
    if status != 200:
        raise RuntimeError(f"HA onboarding auth exchange failed: HTTP {status}")
    ha_access_cred = str(json.loads(token_body.decode("utf-8"))["access_token"])

    auth_headers = {
        "Authorization": f"Bearer {ha_access_cred}",
        "Content-Type": "application/json",
    }
    for step_path, payload in (
        ("/api/onboarding/core_config", {}),
        ("/api/onboarding/analytics", {}),
        (
            "/api/onboarding/integration",
            {"client_id": client_id, "redirect_uri": client_id},
        ),
    ):
        step_status, step_body = _ha_http_request(
            ha_host,
            ha_port,
            "POST",
            step_path,
            headers=auth_headers,
            body=json.dumps(payload).encode("utf-8"),
        )
        if step_status not in (200, 201):
            snippet = step_body[:256].decode("utf-8", errors="replace")
            raise RuntimeError(
                f"HA onboarding step {step_path} failed: HTTP {step_status} ({snippet!r})"
            )
    return ha_access_cred


def _ws_call(
    ws: SimpleLoopbackWebSocket,
    msg_id: int,
    payload: dict[str, Any],
    *,
    max_skipped_frames: int = 256,
) -> dict[str, Any]:
    """Send a Home Assistant WebSocket command and wait for the matching `id` response."""
    ws.send_json({"id": msg_id, **payload})
    for _ in range(max_skipped_frames):
        msg = ws.recv_json()
        if msg.get("id") == msg_id:
            return msg
    raise RuntimeError(
        f"Did not receive HA WebSocket response for id={msg_id} "
        f"after {max_skipped_frames} interleaved frames"
    )


def _run_ws_assist_intent(
    ws: SimpleLoopbackWebSocket,
    msg_id: int,
    pipeline_id: str,
    utterance: str,
) -> str:
    ws.send_json(
        {
            "id": msg_id,
            "type": "assist_pipeline/run",
            "start_stage": "intent",
            "end_stage": "intent",
            "input": {"text": utterance},
            "pipeline": pipeline_id,
        }
    )
    spoken = ""
    while True:
        event_msg = ws.recv_json()
        if event_msg.get("id") != msg_id:
            continue
        if event_msg.get("type") == "result" and not event_msg.get("success", False):
            raise RuntimeError(f"assist_pipeline/run failed: {event_msg}")
        if event_msg.get("type") == "event":
            event = event_msg.get("event", {})
            etype = event.get("type")
            if etype == "intent-end":
                speech = (
                    event.get("data", {})
                    .get("intent_output", {})
                    .get("response", {})
                    .get("speech", {})
                    .get("plain", {})
                    .get("speech", "")
                )
                spoken = str(speech)
            elif etype == "run-end":
                return spoken
            elif etype == "error":
                raise RuntimeError(f"assist_pipeline error event: {event}")


def build_ha_config_flow_payload(credential_file: Path) -> dict[str, Any]:
    """Build Stage (b) ConfigFlow payload pinned to host credential UID/GID.

    When a non-root workstation operator launches disposable HA (which runs as
    UID 0:0 inside the container), passing the bind-mounted credential file's
    POSIX UID/GID aligns 2D ownership verification and exercises ConfigFlow
    UID/GID configuration live.
    """
    st = credential_file.stat()
    return {
        "bridge_url": "http://127.0.0.1:8787/v1/assist/conversation",
        "token_file_path": "/run/secure-home/secrets/ha_voice_bridge_credential",
        "allowed_satellite_ids": "",
        "timeout_seconds": 5.0,
        "expected_token_uid": str(st.st_uid),
        "expected_token_gid": str(st.st_gid),
    }


def run_e2e_verification(args: argparse.Namespace) -> dict[str, Any]:
    """Execute stages (a)-(e) against disposable local containers."""
    report: dict[str, Any] = {"ok": False, "stages": {}}

    # Stage (a): Real Wyoming Whisper + Piper describe + TTS->STT round-trip
    whisper_info = _wait_for_wyoming_ready("127.0.0.1", args.whisper_port, timeout_seconds=240.0)
    piper_info = _wait_for_wyoming_ready("127.0.0.1", args.piper_port, timeout_seconds=240.0)
    rate, width, channels, pcm_bytes = wyoming_synthesize(
        "127.0.0.1", args.piper_port, "is my garage closed"
    )
    transcript = wyoming_transcribe(
        "127.0.0.1",
        args.whisper_port,
        rate=rate,
        width=width,
        channels=channels,
        pcm_bytes=pcm_bytes,
    )
    if "garage" not in transcript.lower():
        raise RuntimeError(f"Wyoming Piper->Whisper round-trip mismatch: {transcript!r}")
    report["stages"]["a_wyoming_roundtrip"] = {
        "passed": True,
        "whisperServices": len(whisper_info.data.get("asr", [])),
        "piperServices": len(piper_info.data.get("tts", [])),
        "pcmBytes": len(pcm_bytes),
        "transcript": transcript,
    }

    # Stage (b): HA 2026.12.4 readiness, onboarding, config flow, entity registration
    _wait_for_http_ready("127.0.0.1", args.ha_port, "/manifest.json", timeout_seconds=180.0)
    ha_access_cred = _onboard_disposable_ha("127.0.0.1", args.ha_port)
    ha_headers = {
        "Authorization": f"Bearer {ha_access_cred}",
        "Content-Type": "application/json",
    }

    status, flow_raw = _ha_http_request(
        "127.0.0.1",
        args.ha_port,
        "POST",
        "/api/config/config_entries/flow",
        headers=ha_headers,
        body=json.dumps({"handler": "secure_home_assist"}).encode("utf-8"),
    )
    if status != 200:
        raise RuntimeError(f"Failed to start secure_home_assist config flow: HTTP {status}")
    flow_id = json.loads(flow_raw.decode("utf-8"))["flow_id"]

    config_flow_payload = build_ha_config_flow_payload(Path(args.credential_file))
    status, finish_raw = _ha_http_request(
        "127.0.0.1",
        args.ha_port,
        "POST",
        f"/api/config/config_entries/flow/{flow_id}",
        headers=ha_headers,
        body=json.dumps(config_flow_payload).encode("utf-8"),
    )
    if status != 200 or json.loads(finish_raw.decode("utf-8")).get("type") != "create_entry":
        raise RuntimeError(f"Config flow completion failed: HTTP {status} {finish_raw!r}")

    status, entity_raw = _ha_http_request(
        "127.0.0.1",
        args.ha_port,
        "GET",
        "/api/states/conversation.secure_home_assist",
        headers=ha_headers,
    )
    if status != 200:
        raise RuntimeError(f"conversation.secure_home_assist not registered: HTTP {status}")
    report["stages"]["b_ha_component_loaded"] = {
        "passed": True,
        "entityId": json.loads(entity_raw.decode("utf-8")).get("entity_id"),
    }

    # Connect HA WebSocket to create prefer_local_intents pipeline & execute turns
    ws = SimpleLoopbackWebSocket("127.0.0.1", args.ha_port, "/api/websocket")
    try:
        greeting = ws.recv_json()
        if greeting.get("type") != "auth_required":
            raise RuntimeError(f"Unexpected HA WS greeting: {greeting}")
        ws.send_json({"type": "auth", "access_token": ha_access_cred})
        auth_ok = ws.recv_json()
        if auth_ok.get("type") != "auth_ok":
            raise RuntimeError(f"HA WS auth failed: {auth_ok}")

        create_res = _ws_call(
            ws,
            1,
            {
                "type": "assist_pipeline/pipeline/create",
                "name": "Secure Home Disposable E2E",
                "language": "en",
                "conversation_engine": "conversation.secure_home_assist",
                "conversation_language": "en",
                "prefer_local_intents": True,
                "stt_engine": None,
                "stt_language": None,
                "tts_engine": None,
                "tts_language": None,
                "tts_voice": None,
                "wake_word_entity": None,
                "wake_word_id": None,
            },
        )
        if not create_res.get("success"):
            raise RuntimeError(f"Failed to create Assist pipeline: {create_res}")
        pipeline_id = str(create_res["result"]["id"])

        # Ensure synthetic garage cover remains explicitly unexposed to HA Assist.
        expose_res = _ws_call(
            ws,
            2,
            {
                "type": "homeassistant/expose_entity",
                "assistants": ["conversation"],
                "entity_ids": ["cover.disposable_garage_door"],
                "should_expose": False,
            },
        )
        if not expose_res.get("success"):
            raise RuntimeError(f"Failed to unexpose disposable garage entity: {expose_res}")

        bridge_state_file = Path(args.bridge_state_file)

        # Stage (c): HA intent stage for "What time is it?" stays 100% local (0 bridge requests)
        time_speech = _run_ws_assist_intent(ws, 3, pipeline_id, "What time is it?")
        state_after_time = _read_control_state(bridge_state_file)
        if len(state_after_time.get("requests", [])) != 0:
            raise RuntimeError(f"'What time is it?' unexpectedly hit bridge: {state_after_time}")
        report["stages"]["c_local_intent_preserved"] = {
            "passed": True,
            "spokenText": time_speech,
            "bridgeRequestCount": 0,
        }

        # Stage (d): HA intent stage (`start_stage="intent"`, `end_stage="intent"`) for
        # "Is my garage closed?" routes once through SecureHomeConversationEntity to
        # VoiceAssistBridge with tts.status == "skipped" (Stage (a) verifies live Wyoming TCP).
        garage_speech = _run_ws_assist_intent(ws, 4, pipeline_id, "Is my garage closed?")
        state_after_garage = _read_control_state(bridge_state_file)
        reqs = state_after_garage.get("requests", [])
        if len(reqs) != 1 or "garage" not in garage_speech.lower():
            raise RuntimeError(
                f"Expected 1 bridge request and garage speech, got {len(reqs)} / {garage_speech!r}"
            )
        first_req = reqs[0]
        if (
            first_req.get("spoofedHeaders")
            or first_req.get("unknownKeys")
            or first_req.get("missingKeys")
        ):
            raise RuntimeError(f"Bridge contract violation recorded: {first_req}")
        report["stages"]["d_ha_intent_stage_garage_routed_tts_skipped"] = {
            "passed": True,
            "stageBoundary": "intent_only_stage_a_verifies_wyoming_tcp",
            "spokenText": garage_speech,
            "bridgeRequestCount": len(reqs),
            "bridgeTtsStatus": "skipped",
        }

        # Stage (e): Revoke satellite authorization -> fail closed safely
        state_after_garage["revoked"] = True
        _write_control_state(bridge_state_file, state_after_garage)
        revoked_speech = _run_ws_assist_intent(ws, 5, pipeline_id, "Is my garage closed?")
        if "not authorized" not in revoked_speech.lower():
            raise RuntimeError(f"Revoked turn did not fail closed as expected: {revoked_speech!r}")
        report["stages"]["e_revoked_fails_closed"] = {
            "passed": True,
            "spokenText": revoked_speech,
        }
    finally:
        ws.close()

    report["ok"] = True
    return report


def _run_offline_syntax_self_check() -> int:
    """Offline zero-network, zero-Docker self-check of framing and contract constants."""
    encoded = encode_wyoming_event("describe")
    if not encoded.endswith(b"\n") or b'"type":"describe"' not in encoded:
        raise RuntimeError("Wyoming describe encoding self-check failed")
    synth = encode_wyoming_event("audio-chunk", {"rate": 16000}, b"\x00\x01")
    if b'"payload_length":2' not in synth or not synth.endswith(b"\x00\x01"):
        raise RuntimeError("Wyoming payload encoding self-check failed")
    summary = {
        "ok": True,
        "mode": "check-syntax",
        "wyomingVersion": WYOMING_VERSION,
        "expectedPayloadKeys": sorted(EXPECTED_PAYLOAD_KEYS),
    }
    print(json.dumps(summary, indent=2))
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Disposable Home Assistant 2026.12.4 + Wyoming Voice E2E companion driver."
    )
    parser.add_argument(
        "--check-syntax",
        action="store_true",
        help="Run offline zero-Docker framing and self-check and exit.",
    )
    parser.add_argument(
        "--serve-bridge",
        action="store_true",
        help="Run the loopback Voice Assist HTTP bridge fixture server.",
    )
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8787)
    parser.add_argument("--credential-file", default="")
    parser.add_argument("--bridge-state-file", default="")
    parser.add_argument("--ha-port", type=int, default=0)
    parser.add_argument("--whisper-port", type=int, default=0)
    parser.add_argument("--piper-port", type=int, default=0)

    args = parser.parse_args(argv)
    if args.check_syntax:
        return _run_offline_syntax_self_check()

    if args.serve_bridge:
        run_bridge_fixture_server(
            host=args.host,
            port=args.port,
            credential_file=Path(args.credential_file),
            state_file=Path(args.bridge_state_file),
        )
        return 0

    if not (
        args.ha_port
        and args.whisper_port
        and args.piper_port
        and args.credential_file
        and args.bridge_state_file
    ):
        parser.error(
            "Verification mode requires --ha-port, --whisper-port, --piper-port, "
            "--credential-file, and --bridge-state-file (or pass --check-syntax)."
        )

    result = run_e2e_verification(args)
    print(json.dumps(result, indent=2))
    return 0 if result.get("ok") else 1


if __name__ == "__main__":
    sys.exit(main())
