"""Pure Python 3.13 client core for the Secure Home Assist HA integration.

Design invariants:
- ZERO Home Assistant imports; 100% mypy-strict and offline pytest testable.
- Stateless & read-only client adapter to Secure Home's Voice Assist HTTP Bridge.
- Honest shared-satellite identity model: NEVER equates satellite_id, device_id,
  wake word, LAN presence, or HA context.user_id with an authenticated household
  member (`user:homeowner`).
- Outbound wire headers are strictly limited to `Authorization: Bearer ...`,
  `Content-Type: application/json`, and `X-Correlation-Id`.
- Outbound wire JSON matches `apps/web/src/voice-assist/assist-bridge.ts`:
  `{ conversationId, utterance, language, satelliteId?, wakeWord?, areaHint? }`.
- Fails closed on insecure bridge URLs, missing/symlink/non-0400/oversized
  credential files, unrecognized satellites, redirects, timeouts, HTTP errors,
  malformed/oversized JSON, raw HA entity-ID leakage, or credential leakage.
"""

from __future__ import annotations

import asyncio
import functools
import http.client
import ipaddress
import json
import math
import os
import re
import socket
import ssl
import stat
import uuid
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal, Protocol
from urllib.parse import unquote, urlsplit

from .const import (
    AFFIRMATIVE_CLOSED_CLAIM_RE,
    ALLOWED_INFO_OUTCOME_KINDS,
    ALLOWED_OUTBOUND_HEADERS,
    ALLOWED_TTS_STATUSES,
    ASSIGNED_CREDENTIAL_LEAK_RE,
    BEARER_LEAK_RE,
    CONF_ALLOWED_SATELLITE_IDS,
    CONF_BRIDGE_URL,
    CONF_EXPECTED_TOKEN_GID,
    CONF_EXPECTED_TOKEN_UID,
    CONF_TIMEOUT_SECONDS,
    CONF_TOKEN_FILE_PATH,
    CONVERSATION_ID_RE,
    CORRELATION_ID_RE,
    DEFAULT_TIMEOUT_SECONDS,
    DISALLOWED_HTTP200_OUTCOME_FALLBACKS,
    EXPECTED_TTS_PROTOCOL,
    FORBIDDEN_CONFIG_KEYS,
    FORBIDDEN_OUTBOUND_HEADERS,
    HA_ENTITY_ID_RE,
    HOSTNAME_LABEL_RE,
    JWT_LEAK_RE,
    LANGUAGE_TAG_RE,
    MAX_RESPONSE_BYTES,
    MAX_SATELLITE_ID_CHARS,
    MAX_SPOKEN_TEXT_CHARS,
    MAX_TIMEOUT_SECONDS,
    MAX_TOKEN_FILE_BYTES,
    MAX_UTTERANCE_CHARS,
    MIN_TIMEOUT_SECONDS,
    NON_AFFIRMATIVE_CLOSED_QUALIFIER_RE,
    PEM_LEAK_RE,
    REQUEST_ID_RE,
    REQUIRED_TOKEN_FILE_MODE,
    SATELLITE_ID_RE,
    SPOKEN_CREDENTIAL_UNAVAILABLE,
    SPOKEN_EMPTY_UTTERANCE,
    SPOKEN_FORBIDDEN,
    SPOKEN_INVALID_RESPONSE,
    SPOKEN_TIMEOUT,
    SPOKEN_UNAUTHORIZED,
    SPOKEN_UNAVAILABLE,
    SPOKEN_UNRECOGNIZED_SATELLITE,
)

ProvenanceKind = Literal["shared_voice_satellite", "ha_user_context_unverified"]


class SecureHomeAssistError(Exception):
    """Base error carrying a safe reason code and non-leaking spoken fallback."""

    def __init__(
        self,
        message: str,
        *,
        reason_code: str,
        spoken_fallback: str = SPOKEN_UNAVAILABLE,
    ) -> None:
        super().__init__(message)
        self.reason_code = reason_code
        self.spoken_fallback = spoken_fallback


class InvalidBridgeUrlError(SecureHomeAssistError):
    """Raised when the configured Voice Assist bridge URL fails validation."""

    def __init__(self, message: str, *, reason_code: str = "invalid_bridge_url") -> None:
        super().__init__(message, reason_code=reason_code, spoken_fallback=SPOKEN_UNAVAILABLE)


class InvalidConfigError(SecureHomeAssistError):
    """Raised when integration configuration is malformed or embeds secrets."""

    def __init__(self, message: str, *, reason_code: str = "invalid_config") -> None:
        super().__init__(message, reason_code=reason_code, spoken_fallback=SPOKEN_UNAVAILABLE)


class TokenFileError(SecureHomeAssistError):
    """Raised when the host-staged 0400 bridge credential file fails validation."""

    def __init__(self, message: str, *, reason_code: str = "credential_file_error") -> None:
        super().__init__(
            message,
            reason_code=reason_code,
            spoken_fallback=SPOKEN_CREDENTIAL_UNAVAILABLE,
        )


class SatelliteNotAllowedError(SecureHomeAssistError):
    """Raised when a turn comes from an unrecognized or missing satellite ID."""

    def __init__(self, message: str, *, reason_code: str = "satellite_not_allowed") -> None:
        super().__init__(
            message,
            reason_code=reason_code,
            spoken_fallback=SPOKEN_UNRECOGNIZED_SATELLITE,
        )


class BridgeTransportError(SecureHomeAssistError):
    """Raised on bridge connection, timeout, TLS, or redirect failures."""

    def __init__(
        self,
        message: str,
        *,
        reason_code: str = "bridge_transport_error",
        spoken_fallback: str = SPOKEN_UNAVAILABLE,
    ) -> None:
        super().__init__(message, reason_code=reason_code, spoken_fallback=spoken_fallback)


class BridgeResponseError(SecureHomeAssistError):
    """Raised on malformed, oversized, or safety-violating bridge responses."""

    def __init__(
        self,
        message: str,
        *,
        reason_code: str = "bridge_response_error",
        spoken_fallback: str = SPOKEN_INVALID_RESPONSE,
    ) -> None:
        super().__init__(message, reason_code=reason_code, spoken_fallback=spoken_fallback)


def _contains_control_chars(value: str) -> bool:
    return any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in value)


def _is_valid_dns_hostname(hostname: str) -> bool:
    if not hostname or len(hostname) > 253 or hostname.startswith(".") or hostname.endswith("."):
        return False
    labels = hostname.split(".")
    return all(bool(HOSTNAME_LABEL_RE.fullmatch(label)) for label in labels)


def _has_unsafe_path_components(path: str) -> bool:
    candidate = path
    for _ in range(3):
        if "\\" in candidate or _contains_control_chars(candidate):
            return True
        if any(ch.isspace() for ch in candidate):
            return True
        if any(segment in {".", ".."} for segment in candidate.split("/")):
            return True
        decoded = unquote(candidate)
        if decoded == candidate:
            break
        candidate = decoded
    return (
        "\\" in candidate
        or _contains_control_chars(candidate)
        or any(ch.isspace() for ch in candidate)
        or any(segment in {".", ".."} for segment in candidate.split("/"))
    )


def validate_bridge_url(raw_url: str) -> str:
    """Validate and normalize the Voice Assist bridge URL.

    Allows ONLY:
    - Plaintext ``http://`` strictly to numeric loopback (``127.0.0.1`` / ``127.0.0.0/8`` / ``::1``)
    - TLS ``https://`` to a valid non-unspecified host/IP

    Rejects embedded credentials, query strings, fragments, whitespace,
    backslashes, raw or percent-encoded dot-segments (``..`` / ``.``),
    control characters, invalid hostnames, non-loopback plaintext HTTP,
    and unspecified hosts.
    """
    if not isinstance(raw_url, str) or not raw_url:
        raise InvalidBridgeUrlError("Bridge URL must be a non-empty string")
    if _contains_control_chars(raw_url) or any(ch.isspace() for ch in raw_url) or "\\" in raw_url:
        raise InvalidBridgeUrlError(
            "Bridge URL must not contain whitespace, backslashes, or control chars"
        )

    parsed = urlsplit(raw_url)
    scheme = parsed.scheme.lower()
    if scheme not in {"http", "https"}:
        raise InvalidBridgeUrlError(
            f"Unsupported bridge URL scheme: {scheme!r}",
            reason_code="invalid_bridge_url_scheme",
        )

    if parsed.username is not None or parsed.password is not None:
        raise InvalidBridgeUrlError(
            "Bridge URL must not embed credentials",
            reason_code="bridge_url_userinfo_forbidden",
        )

    if parsed.query or parsed.fragment:
        raise InvalidBridgeUrlError(
            "Bridge URL must not include query parameters or fragments",
            reason_code="bridge_url_query_or_fragment_forbidden",
        )

    hostname = parsed.hostname
    if not hostname:
        raise InvalidBridgeUrlError("Bridge URL must include a host")

    try:
        port = parsed.port
    except ValueError as err:
        raise InvalidBridgeUrlError("Bridge URL has an invalid port") from err
    if port is not None and not (1 <= port <= 65535):
        raise InvalidBridgeUrlError("Bridge URL port out of range")

    path = parsed.path
    if not path or not path.startswith("/"):
        raise InvalidBridgeUrlError("Bridge URL must include an absolute route path")
    if _has_unsafe_path_components(path):
        raise InvalidBridgeUrlError(
            "Bridge URL path contains forbidden traversal, backslash, or encoded unsafe characters",
            reason_code="bridge_url_unsafe_path",
        )

    ip_obj: ipaddress.IPv4Address | ipaddress.IPv6Address | None
    try:
        ip_obj = ipaddress.ip_address(hostname)
    except ValueError:
        ip_obj = None

    if ip_obj is None and not _is_valid_dns_hostname(hostname):
        raise InvalidBridgeUrlError(
            "Bridge URL host is not a valid IP address or DNS hostname",
            reason_code="bridge_url_invalid_host",
        )

    if ip_obj is not None and ip_obj.is_unspecified:
        raise InvalidBridgeUrlError(
            "Bridge URL host must not be an unspecified address",
            reason_code="bridge_url_unspecified_host",
        )

    if scheme == "http" and (ip_obj is None or not ip_obj.is_loopback):
        raise InvalidBridgeUrlError(
            "Plaintext http:// bridge URLs are restricted to literal loopback IPs "
            "(127.0.0.1 or [::1]); use https:// for non-loopback endpoints",
            reason_code="bridge_url_non_loopback_http",
        )

    if ip_obj is not None and ip_obj.version == 6:
        host_rendered = f"[{ip_obj.compressed}]"
    else:
        host_rendered = hostname.lower()

    port_suffix = f":{port}" if port is not None else ""
    return f"{scheme}://{host_rendered}{port_suffix}{path}"


def validate_token_file_path(raw_path: str | Path) -> str:
    """Validate that a bridge credential file path is absolute and traversal-free."""
    if isinstance(raw_path, Path):
        text = str(raw_path)
    elif isinstance(raw_path, str):
        text = raw_path
    else:
        raise InvalidConfigError("Credential file path must be a string or Path")

    if not text or text != text.strip() or "\x00" in text or _contains_control_chars(text):
        raise InvalidConfigError("Credential file path must be a clean non-empty path")

    path = Path(text)
    if not path.is_absolute():
        raise InvalidConfigError("Credential file path must be absolute")
    if ".." in path.parts:
        raise InvalidConfigError("Credential file path must not contain parent traversal ('..')")
    return str(path)


def validate_timeout_seconds(raw_timeout: float | int) -> float:
    """Validate bridge timeout bounds, rejecting booleans and non-finite floats."""
    if isinstance(raw_timeout, bool) or not isinstance(raw_timeout, (int, float)):
        raise InvalidConfigError("Timeout must be a finite number")
    timeout = float(raw_timeout)
    if not math.isfinite(timeout):
        raise InvalidConfigError("Timeout must be finite")
    if timeout < MIN_TIMEOUT_SECONDS or timeout > MAX_TIMEOUT_SECONDS:
        raise InvalidConfigError(
            f"Timeout must be between {MIN_TIMEOUT_SECONDS} and {MAX_TIMEOUT_SECONDS} seconds"
        )
    return timeout


def _default_posix_uid() -> int:
    return os.getuid()


def _default_posix_gid() -> int:
    return os.getgid()


def validate_posix_id(
    raw_value: object,
    *,
    field_name: str,
    default: int,
) -> int:
    """Validate an optional non-negative POSIX UID/GID, defaulting to process ownership."""
    if raw_value is None:
        return default
    if isinstance(raw_value, bool):
        raise InvalidConfigError(
            f"{field_name} must be a non-negative integer",
            reason_code=f"invalid_{field_name}",
        )
    if isinstance(raw_value, int):
        if raw_value < 0:
            raise InvalidConfigError(
                f"{field_name} must be a non-negative integer",
                reason_code=f"invalid_{field_name}",
            )
        return raw_value
    if isinstance(raw_value, str):
        trimmed = raw_value.strip()
        if not trimmed:
            return default
        if trimmed.isascii() and trimmed.isdigit():
            return int(trimmed)
    raise InvalidConfigError(
        f"{field_name} must be a non-negative integer",
        reason_code=f"invalid_{field_name}",
    )


def parse_allowed_satellite_ids(raw: str | Sequence[str] | None) -> tuple[str, ...]:
    """Parse and validate an optional allowlist of HA Assist satellite entity IDs."""
    if raw is None:
        return ()

    items: list[str]
    if isinstance(raw, str):
        if not raw.strip():
            return ()
        items = [part.strip() for part in raw.split(",")]
    elif isinstance(raw, Sequence):
        items = []
        for entry in raw:
            if not isinstance(entry, str):
                raise InvalidConfigError("Every allowed satellite ID must be a string")
            items.append(entry.strip())
    else:
        raise InvalidConfigError("allowed_satellite_ids must be a string or sequence of strings")

    seen: set[str] = set()
    validated: list[str] = []
    for item in items:
        if not item:
            continue
        if len(item) > MAX_SATELLITE_ID_CHARS or not SATELLITE_ID_RE.fullmatch(item):
            raise InvalidConfigError(
                f"Invalid satellite ID in allowlist: {item!r}",
                reason_code="invalid_satellite_id",
            )
        if item not in seen:
            seen.add(item)
            validated.append(item)
    return tuple(validated)


def read_bridge_bearer_token(
    path: str | Path,
    *,
    expected_uid: int | None = None,
    expected_gid: int | None = None,
    max_bytes: int = MAX_TOKEN_FILE_BYTES,
) -> str:
    """Safely read a host-staged mode-0400 bridge caller bearer credential.

    Security invariants:
    - Validates path shape before opening.
    - Opens with ``O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK`` to defeat
      symlink swaps and FIFO blocking.
    - Inspects the open descriptor via ``os.fstat(fd)`` (zero TOCTOU):
      must be a regular file with exact mode ``0400`` and exact expected POSIX
      owner UID/GID (defaulting to the current process ``os.getuid()`` /
      ``os.getgid()``, aligned with ``FileHomeAssistantTokenProvider``).
    - Enforces bounded read (``max_bytes``) and strict UTF-8 decoding.
    - Strips at most one trailing newline; rejects whitespace or control chars.
    - NEVER includes credential material in any raised exception message.
    """
    try:
        validated_path = validate_token_file_path(path)
    except InvalidConfigError as err:
        raise TokenFileError(str(err), reason_code="credential_path_invalid") from err

    try:
        resolved_uid = validate_posix_id(
            expected_uid,
            field_name="expected_token_uid",
            default=_default_posix_uid(),
        )
        resolved_gid = validate_posix_id(
            expected_gid,
            field_name="expected_token_gid",
            default=_default_posix_gid(),
        )
    except InvalidConfigError as err:
        raise TokenFileError(str(err), reason_code=err.reason_code) from err

    if max_bytes <= 0 or max_bytes > MAX_TOKEN_FILE_BYTES:
        raise TokenFileError("Invalid credential file read bound", reason_code="invalid_bound")

    flags = os.O_RDONLY
    for flag_name in ("O_NOFOLLOW", "O_CLOEXEC", "O_NONBLOCK"):
        flags |= getattr(os, flag_name, 0)

    try:
        fd = os.open(validated_path, flags)
    except FileNotFoundError as err:
        raise TokenFileError(
            "Bridge credential file does not exist",
            reason_code="credential_file_missing",
        ) from err
    except OSError as err:
        raise TokenFileError(
            f"Bridge credential file cannot be opened safely (errno={err.errno})",
            reason_code="credential_file_open_failed",
        ) from err

    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode):
            raise TokenFileError(
                "Bridge credential path must be a regular file",
                reason_code="credential_file_not_regular",
            )

        mode = stat.S_IMODE(st.st_mode)
        if mode != REQUIRED_TOKEN_FILE_MODE:
            raise TokenFileError(
                f"Bridge credential file permissions must be exact 0400 (got {mode:04o})",
                reason_code="credential_file_insecure_mode",
            )

        if st.st_uid != resolved_uid:
            raise TokenFileError(
                "Bridge credential file owner UID mismatch",
                reason_code="credential_file_uid_mismatch",
            )

        if st.st_gid != resolved_gid:
            raise TokenFileError(
                "Bridge credential file group GID mismatch",
                reason_code="credential_file_gid_mismatch",
            )

        if st.st_size > max_bytes:
            raise TokenFileError(
                "Bridge credential file exceeds maximum allowed size",
                reason_code="credential_file_too_large",
            )

        chunks: list[bytes] = []
        total = 0
        while True:
            remaining = (max_bytes + 1) - total
            if remaining <= 0:
                break
            chunk = os.read(fd, remaining)
            if not chunk:
                break
            chunks.append(chunk)
            total += len(chunk)
            if total > max_bytes:
                raise TokenFileError(
                    "Bridge credential file exceeded maximum bounded read size",
                    reason_code="credential_file_too_large",
                )
    finally:
        os.close(fd)

    raw_bytes = b"".join(chunks)
    try:
        text = raw_bytes.decode("utf-8", errors="strict")
    except UnicodeDecodeError as err:
        raise TokenFileError(
            "Bridge credential file is not valid UTF-8",
            reason_code="credential_file_invalid_utf8",
        ) from err

    if text.endswith("\r\n"):
        text = text[:-2]
    elif text.endswith("\n"):
        text = text[:-1]

    if not text:
        raise TokenFileError(
            "Bridge credential file is empty",
            reason_code="credential_file_empty",
        )

    if any(ch.isspace() or ord(ch) < 0x20 or ord(ch) == 0x7F for ch in text):
        raise TokenFileError(
            "Bridge credential file contains unexpected whitespace or control characters",
            reason_code="credential_file_malformed",
        )

    return text


@dataclass(frozen=True, slots=True)
class BridgeClientConfig:
    """Validated non-secret configuration for the Voice Assist bridge client."""

    bridge_url: str
    token_file_path: str
    allowed_satellite_ids: tuple[str, ...] = ()
    timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS
    expected_token_uid: int = field(default_factory=_default_posix_uid)
    expected_token_gid: int = field(default_factory=_default_posix_gid)
    max_response_bytes: int = MAX_RESPONSE_BYTES

    def __post_init__(self) -> None:
        normalized_url = validate_bridge_url(self.bridge_url)
        normalized_path = validate_token_file_path(self.token_file_path)
        normalized_sats = parse_allowed_satellite_ids(self.allowed_satellite_ids)
        normalized_timeout = validate_timeout_seconds(self.timeout_seconds)
        normalized_uid = validate_posix_id(
            self.expected_token_uid,
            field_name="expected_token_uid",
            default=_default_posix_uid(),
        )
        normalized_gid = validate_posix_id(
            self.expected_token_gid,
            field_name="expected_token_gid",
            default=_default_posix_gid(),
        )
        if self.max_response_bytes <= 0 or self.max_response_bytes > MAX_RESPONSE_BYTES:
            raise InvalidConfigError("max_response_bytes out of safe bounds")

        object.__setattr__(self, "bridge_url", normalized_url)
        object.__setattr__(self, "token_file_path", normalized_path)
        object.__setattr__(self, "allowed_satellite_ids", normalized_sats)
        object.__setattr__(self, "timeout_seconds", normalized_timeout)
        object.__setattr__(self, "expected_token_uid", normalized_uid)
        object.__setattr__(self, "expected_token_gid", normalized_gid)

    @classmethod
    def from_mapping(cls, data: Mapping[str, Any]) -> BridgeClientConfig:
        """Construct validated config from a Home Assistant ConfigEntry mapping."""
        for key in data:
            if str(key).lower() in FORBIDDEN_CONFIG_KEYS:
                raise InvalidConfigError(
                    f"Raw secret key {key!r} is forbidden in integration configuration",
                    reason_code="forbidden_secret_in_config",
                )

        raw_url = data.get(CONF_BRIDGE_URL)
        raw_path = data.get(CONF_TOKEN_FILE_PATH)
        if not isinstance(raw_url, str) or not isinstance(raw_path, str):
            raise InvalidConfigError("Configuration requires bridge_url and token_file_path")

        raw_sats = data.get(CONF_ALLOWED_SATELLITE_IDS)
        raw_timeout = data.get(CONF_TIMEOUT_SECONDS, DEFAULT_TIMEOUT_SECONDS)
        resolved_uid = validate_posix_id(
            data.get(CONF_EXPECTED_TOKEN_UID),
            field_name="expected_token_uid",
            default=_default_posix_uid(),
        )
        resolved_gid = validate_posix_id(
            data.get(CONF_EXPECTED_TOKEN_GID),
            field_name="expected_token_gid",
            default=_default_posix_gid(),
        )

        return cls(
            bridge_url=raw_url,
            token_file_path=raw_path,
            allowed_satellite_ids=parse_allowed_satellite_ids(raw_sats),
            timeout_seconds=validate_timeout_seconds(raw_timeout),
            expected_token_uid=resolved_uid,
            expected_token_gid=resolved_gid,
        )


@dataclass(frozen=True, slots=True)
class CallerProvenance:
    """Honest local audit classification of an Assist turn.

    Neither classification asserts an authenticated human identity (`user:*`).
    The raw HA `context.user_id` string is intentionally NOT stored here.
    """

    classification: ProvenanceKind
    ha_context_user_id_present: bool
    satellite_id: str | None
    device_id: str | None
    asserts_authenticated_human: Literal[False] = False


@dataclass(frozen=True, slots=True)
class ConversationTurnInput:
    """Inputs extracted from Home Assistant's ConversationInput and ChatLog."""

    utterance: str
    language: str
    conversation_id: str | None = None
    satellite_id: str | None = None
    device_id: str | None = None
    ha_context_user_id: str | None = None
    wake_word: str | None = None
    area_hint: str | None = None
    correlation_id: str | None = None


@dataclass(frozen=True, slots=True)
class BridgeRequestPayload:
    """Exact JSON contract expected by `apps/web/src/voice-assist/assist-bridge.ts`."""

    conversation_id: str
    utterance: str
    language: str
    satellite_id: str | None = None
    wake_word: str | None = None
    area_hint: str | None = None

    def to_wire_dict(self) -> dict[str, str]:
        """Serialize strictly to the allowed Voice Assist bridge JSON fields."""
        payload: dict[str, str] = {
            "conversationId": self.conversation_id,
            "utterance": self.utterance,
            "language": self.language,
        }
        if self.satellite_id is not None:
            payload["satelliteId"] = self.satellite_id
        if self.wake_word is not None:
            payload["wakeWord"] = self.wake_word
        if self.area_hint is not None:
            payload["areaHint"] = self.area_hint
        return payload

    def to_wire_bytes(self) -> bytes:
        """Encode canonical UTF-8 JSON bytes."""
        return json.dumps(self.to_wire_dict(), separators=(",", ":")).encode("utf-8")


@dataclass(frozen=True, slots=True)
class PreparedBridgeRequest:
    """Validated request payload, provenance metadata, and correlation ID."""

    payload: BridgeRequestPayload
    provenance: CallerProvenance
    correlation_id: str


@dataclass(frozen=True, slots=True)
class RawBridgeHttpResponse:
    """Low-level HTTP status and bounded response bytes returned by a transport."""

    status_code: int
    body: bytes


@dataclass(frozen=True, slots=True)
class BridgeTurnResult:
    """Validated, leak-checked result returned to Home Assistant ConversationEntity."""

    ok: bool
    spoken_text: str
    conversation_id: str
    correlation_id: str
    reason_code: str
    provenance: CallerProvenance
    status_code: int | None = None
    bridge_outcome: str | None = None


def classify_caller_provenance(turn: ConversationTurnInput) -> CallerProvenance:
    """Classify caller provenance without ever asserting a human principal."""
    user_id_present = bool(turn.ha_context_user_id and turn.ha_context_user_id.strip())
    classification: ProvenanceKind = (
        "ha_user_context_unverified" if user_id_present else "shared_voice_satellite"
    )
    satellite_clean = _clean_optional_short_text(turn.satellite_id, MAX_SATELLITE_ID_CHARS)
    device_clean = _clean_optional_short_text(turn.device_id, MAX_SATELLITE_ID_CHARS)
    return CallerProvenance(
        classification=classification,
        ha_context_user_id_present=user_id_present,
        satellite_id=satellite_clean,
        device_id=device_clean,
        asserts_authenticated_human=False,
    )


def _clean_optional_short_text(value: str | None, max_len: int) -> str | None:
    if value is None:
        return None
    cleaned = value.strip()
    if not cleaned:
        return None
    if len(cleaned) > max_len or _contains_control_chars(cleaned):
        return None
    return cleaned


def _normalize_conversation_id(raw: str | None) -> str:
    candidate = raw.strip() if isinstance(raw, str) else ""
    if candidate and candidate.lower() != "unknown" and CONVERSATION_ID_RE.fullmatch(candidate):
        return candidate
    return f"ha-{uuid.uuid4().hex}"


def build_bridge_request(
    turn: ConversationTurnInput,
    *,
    allowed_satellite_ids: tuple[str, ...] = (),
) -> PreparedBridgeRequest:
    """Validate an Assist turn, enforce satellite allowlist, and build the bridge payload."""
    provenance = classify_caller_provenance(turn)

    if allowed_satellite_ids:
        sat_id = provenance.satellite_id
        if sat_id is None or sat_id not in allowed_satellite_ids:
            raise SatelliteNotAllowedError(
                "Voice turn rejected because satellite_id is missing or not in allowlist"
            )

    utterance = turn.utterance.strip() if isinstance(turn.utterance, str) else ""
    if not utterance:
        raise SecureHomeAssistError(
            "Utterance must be non-empty",
            reason_code="empty_utterance",
            spoken_fallback=SPOKEN_EMPTY_UTTERANCE,
        )
    if len(utterance) > MAX_UTTERANCE_CHARS or _contains_control_chars(utterance):
        raise SecureHomeAssistError(
            "Utterance exceeds safe bounds or contains control characters",
            reason_code="invalid_utterance",
            spoken_fallback=SPOKEN_INVALID_RESPONSE,
        )

    language = turn.language.strip().replace("_", "-") if isinstance(turn.language, str) else ""
    if not language or not LANGUAGE_TAG_RE.fullmatch(language):
        language = "en"

    conversation_id = _normalize_conversation_id(turn.conversation_id)

    raw_corr = turn.correlation_id.strip() if isinstance(turn.correlation_id, str) else ""
    if raw_corr:
        if not CORRELATION_ID_RE.fullmatch(raw_corr):
            raise SecureHomeAssistError(
                "Invalid correlation ID format",
                reason_code="invalid_correlation_id",
                spoken_fallback=SPOKEN_UNAVAILABLE,
            )
        correlation_id = raw_corr
    else:
        correlation_id = str(uuid.uuid4())

    payload = BridgeRequestPayload(
        conversation_id=conversation_id,
        utterance=utterance,
        language=language,
        satellite_id=provenance.satellite_id,
        wake_word=_clean_optional_short_text(turn.wake_word, 64),
        area_hint=_clean_optional_short_text(turn.area_hint, 128),
    )
    return PreparedBridgeRequest(
        payload=payload,
        provenance=provenance,
        correlation_id=correlation_id,
    )


def build_outbound_headers(bearer_value: str, correlation_id: str) -> dict[str, str]:
    """Assemble the strictly bounded outbound HTTP headers for the bridge call."""
    if not bearer_value or any(
        ch.isspace() or ord(ch) < 0x20 or ord(ch) == 0x7F for ch in bearer_value
    ):
        raise TokenFileError(
            "Bridge bearer value is empty or contains invalid characters",
            reason_code="credential_malformed",
        )
    if not CORRELATION_ID_RE.fullmatch(correlation_id):
        raise SecureHomeAssistError(
            "Correlation ID failed format validation",
            reason_code="invalid_correlation_id",
        )

    headers = {
        "Authorization": f"Bearer {bearer_value}",
        "Content-Type": "application/json",
        "X-Correlation-Id": correlation_id,
    }
    lowered = frozenset(name.lower() for name in headers)
    if lowered != ALLOWED_OUTBOUND_HEADERS or not lowered.isdisjoint(FORBIDDEN_OUTBOUND_HEADERS):
        raise SecureHomeAssistError(
            "Outbound header set violated strict allowlist",
            reason_code="header_policy_violation",
        )
    return headers


def validate_spoken_text_safety(
    raw_text: object,
    *,
    forbidden_secrets: Sequence[str] = (),
) -> tuple[str, str | None]:
    """Validate and sanitize spoken text returned by the Voice Assist bridge.

    Returns ``(safe_text, violation_reason_or_none)``.
    Blocks raw Home Assistant entity IDs, verbatim active credentials, and
    credential-shaped strings fail-closed.
    """
    if not isinstance(raw_text, str):
        return (SPOKEN_INVALID_RESPONSE, "spoken_text_not_string")

    if _contains_control_chars(raw_text):
        return (SPOKEN_INVALID_RESPONSE, "spoken_text_control_chars")

    normalized = " ".join(raw_text.split())
    if not normalized:
        return (SPOKEN_INVALID_RESPONSE, "spoken_text_empty")

    if len(normalized) > MAX_SPOKEN_TEXT_CHARS:
        return (SPOKEN_INVALID_RESPONSE, "spoken_text_too_long")

    for secret in forbidden_secrets:
        if secret and (secret in raw_text or secret in normalized):
            return (SPOKEN_INVALID_RESPONSE, "credential_leak_blocked")

    if HA_ENTITY_ID_RE.search(normalized):
        return (SPOKEN_INVALID_RESPONSE, "entity_id_leak_blocked")

    if (
        BEARER_LEAK_RE.search(normalized)
        or JWT_LEAK_RE.search(normalized)
        or ASSIGNED_CREDENTIAL_LEAK_RE.search(normalized)
        or PEM_LEAK_RE.search(normalized)
    ):
        return (SPOKEN_INVALID_RESPONSE, "credential_leak_blocked")

    return (normalized, None)


def claims_affirmative_garage_closed(spoken_text: str) -> bool:
    """Detect affirmative garage/door-closed claims when ``confirmedClosed`` is False."""
    for sentence in re.split(r"[.!?;]+", spoken_text):
        clause = sentence.strip()
        if not clause:
            continue
        for match in AFFIRMATIVE_CLOSED_CLAIM_RE.finditer(clause):
            prefix = clause[: match.end()]
            if not NON_AFFIRMATIVE_CLOSED_QUALIFIER_RE.search(prefix):
                return True
    return False


def parse_and_validate_bridge_response(
    response: RawBridgeHttpResponse,
    *,
    conversation_id: str,
    correlation_id: str,
    provenance: CallerProvenance,
    max_bytes: int = MAX_RESPONSE_BYTES,
    forbidden_secrets: Sequence[str] = (),
) -> BridgeTurnResult:
    """Validate HTTP status, request/response binding, contract schema, and spoken safety."""
    status = response.status_code

    if 300 <= status < 400:
        return BridgeTurnResult(
            ok=False,
            spoken_text=SPOKEN_UNAVAILABLE,
            conversation_id=conversation_id,
            correlation_id=correlation_id,
            reason_code="redirect_refused",
            provenance=provenance,
            status_code=status,
        )

    if status == 401:
        return BridgeTurnResult(
            ok=False,
            spoken_text=SPOKEN_UNAUTHORIZED,
            conversation_id=conversation_id,
            correlation_id=correlation_id,
            reason_code="http_401_unauthorized",
            provenance=provenance,
            status_code=status,
        )

    if status == 403:
        return BridgeTurnResult(
            ok=False,
            spoken_text=SPOKEN_FORBIDDEN,
            conversation_id=conversation_id,
            correlation_id=correlation_id,
            reason_code="http_403_forbidden",
            provenance=provenance,
            status_code=status,
        )

    if status >= 500:
        return BridgeTurnResult(
            ok=False,
            spoken_text=SPOKEN_UNAVAILABLE,
            conversation_id=conversation_id,
            correlation_id=correlation_id,
            reason_code=f"http_{status}_unavailable",
            provenance=provenance,
            status_code=status,
        )

    if status != 200:
        return BridgeTurnResult(
            ok=False,
            spoken_text=SPOKEN_INVALID_RESPONSE,
            conversation_id=conversation_id,
            correlation_id=correlation_id,
            reason_code=f"http_{status}_rejected",
            provenance=provenance,
            status_code=status,
        )

    if len(response.body) > max_bytes:
        return BridgeTurnResult(
            ok=False,
            spoken_text=SPOKEN_INVALID_RESPONSE,
            conversation_id=conversation_id,
            correlation_id=correlation_id,
            reason_code="response_too_large",
            provenance=provenance,
            status_code=status,
        )

    try:
        decoded_text = response.body.decode("utf-8", errors="strict")
        parsed: Any = json.loads(decoded_text)
    except (UnicodeDecodeError, json.JSONDecodeError):
        return BridgeTurnResult(
            ok=False,
            spoken_text=SPOKEN_INVALID_RESPONSE,
            conversation_id=conversation_id,
            correlation_id=correlation_id,
            reason_code="malformed_json",
            provenance=provenance,
            status_code=status,
        )

    if not isinstance(parsed, dict):
        return BridgeTurnResult(
            ok=False,
            spoken_text=SPOKEN_INVALID_RESPONSE,
            conversation_id=conversation_id,
            correlation_id=correlation_id,
            reason_code="json_not_object",
            provenance=provenance,
            status_code=status,
        )

    # 1. Require strict boolean authenticated === True.
    if parsed.get("authenticated") is not True:
        return BridgeTurnResult(
            ok=False,
            spoken_text=SPOKEN_UNAUTHORIZED,
            conversation_id=conversation_id,
            correlation_id=correlation_id,
            reason_code="response_unauthenticated",
            provenance=provenance,
            status_code=status,
        )

    # 2. Enforce exact request/response binding on conversationId and correlationId.
    returned_conv = parsed.get("conversationId")
    if not isinstance(returned_conv, str) or returned_conv != conversation_id:
        return BridgeTurnResult(
            ok=False,
            spoken_text=SPOKEN_INVALID_RESPONSE,
            conversation_id=conversation_id,
            correlation_id=correlation_id,
            reason_code="conversation_id_mismatch",
            provenance=provenance,
            status_code=status,
        )

    returned_corr = parsed.get("correlationId")
    if not isinstance(returned_corr, str) or returned_corr != correlation_id:
        return BridgeTurnResult(
            ok=False,
            spoken_text=SPOKEN_INVALID_RESPONSE,
            conversation_id=conversation_id,
            correlation_id=correlation_id,
            reason_code="correlation_id_mismatch",
            provenance=provenance,
            status_code=status,
        )

    # 3. Require valid non-empty requestId.
    returned_req_id = parsed.get("requestId")
    if not isinstance(returned_req_id, str) or not REQUEST_ID_RE.fullmatch(returned_req_id):
        return BridgeTurnResult(
            ok=False,
            spoken_text=SPOKEN_INVALID_RESPONSE,
            conversation_id=conversation_id,
            correlation_id=correlation_id,
            reason_code="invalid_request_id",
            provenance=provenance,
            status_code=status,
        )

    # 4. Validate closed outcomeKind vocabulary (no loose "outcome" fallback).
    raw_outcome = parsed.get("outcomeKind")
    if not isinstance(raw_outcome, str):
        return BridgeTurnResult(
            ok=False,
            spoken_text=SPOKEN_INVALID_RESPONSE,
            conversation_id=conversation_id,
            correlation_id=correlation_id,
            reason_code="invalid_outcome_kind",
            provenance=provenance,
            status_code=status,
        )
    if raw_outcome in DISALLOWED_HTTP200_OUTCOME_FALLBACKS:
        fail_reason, fail_spoken = DISALLOWED_HTTP200_OUTCOME_FALLBACKS[raw_outcome]
        return BridgeTurnResult(
            ok=False,
            spoken_text=fail_spoken,
            conversation_id=conversation_id,
            correlation_id=correlation_id,
            reason_code=fail_reason,
            provenance=provenance,
            status_code=status,
            bridge_outcome=raw_outcome,
        )
    if raw_outcome not in ALLOWED_INFO_OUTCOME_KINDS:
        return BridgeTurnResult(
            ok=False,
            spoken_text=SPOKEN_INVALID_RESPONSE,
            conversation_id=conversation_id,
            correlation_id=correlation_id,
            reason_code="invalid_outcome_kind",
            provenance=provenance,
            status_code=status,
        )

    # 5. Enforce exact boolean confirmedClosed invariant against outcomeKind.
    confirmed_closed = parsed.get("confirmedClosed")
    if type(confirmed_closed) is not bool:
        return BridgeTurnResult(
            ok=False,
            spoken_text=SPOKEN_INVALID_RESPONSE,
            conversation_id=conversation_id,
            correlation_id=correlation_id,
            reason_code="contradictory_outcome",
            provenance=provenance,
            status_code=status,
            bridge_outcome=raw_outcome,
        )
    if (raw_outcome == "fresh_closed" and confirmed_closed is not True) or (
        raw_outcome != "fresh_closed" and confirmed_closed is not False
    ):
        return BridgeTurnResult(
            ok=False,
            spoken_text=SPOKEN_INVALID_RESPONSE,
            conversation_id=conversation_id,
            correlation_id=correlation_id,
            reason_code="contradictory_outcome",
            provenance=provenance,
            status_code=status,
            bridge_outcome=raw_outcome,
        )

    # 6. Validate optional warnings list and mandatory tts summary object.
    if "warnings" in parsed:
        raw_warnings = parsed["warnings"]
        if not isinstance(raw_warnings, list) or not all(
            isinstance(item, dict) for item in raw_warnings
        ):
            return BridgeTurnResult(
                ok=False,
                spoken_text=SPOKEN_INVALID_RESPONSE,
                conversation_id=conversation_id,
                correlation_id=correlation_id,
                reason_code="invalid_warnings",
                provenance=provenance,
                status_code=status,
                bridge_outcome=raw_outcome,
            )

    raw_tts = parsed.get("tts")
    if not isinstance(raw_tts, dict):
        return BridgeTurnResult(
            ok=False,
            spoken_text=SPOKEN_INVALID_RESPONSE,
            conversation_id=conversation_id,
            correlation_id=correlation_id,
            reason_code="invalid_tts_summary",
            provenance=provenance,
            status_code=status,
            bridge_outcome=raw_outcome,
        )
    tts_status = raw_tts.get("status")
    tts_protocol = raw_tts.get("protocol")
    tts_audio_bytes = raw_tts.get("audioBytes")
    tts_chunk_count = raw_tts.get("chunkCount")
    if (
        not isinstance(tts_status, str)
        or tts_status not in ALLOWED_TTS_STATUSES
        or tts_protocol != EXPECTED_TTS_PROTOCOL
        or type(tts_audio_bytes) is not int
        or tts_audio_bytes < 0
        or type(tts_chunk_count) is not int
        or tts_chunk_count < 0
    ):
        return BridgeTurnResult(
            ok=False,
            spoken_text=SPOKEN_INVALID_RESPONSE,
            conversation_id=conversation_id,
            correlation_id=correlation_id,
            reason_code="invalid_tts_summary",
            provenance=provenance,
            status_code=status,
            bridge_outcome=raw_outcome,
        )

    # 7. Validate spokenText safety and refuse affirmative closed claims when confirmedClosed=False.
    raw_spoken = parsed.get("spokenText")
    if not isinstance(raw_spoken, str):
        return BridgeTurnResult(
            ok=False,
            spoken_text=SPOKEN_INVALID_RESPONSE,
            conversation_id=conversation_id,
            correlation_id=correlation_id,
            reason_code="missing_spoken_text",
            provenance=provenance,
            status_code=status,
            bridge_outcome=raw_outcome,
        )

    safe_speech, violation = validate_spoken_text_safety(
        raw_spoken,
        forbidden_secrets=forbidden_secrets,
    )
    if violation is not None:
        return BridgeTurnResult(
            ok=False,
            spoken_text=safe_speech,
            conversation_id=conversation_id,
            correlation_id=correlation_id,
            reason_code=violation,
            provenance=provenance,
            status_code=status,
            bridge_outcome=raw_outcome,
        )

    if confirmed_closed is False and claims_affirmative_garage_closed(safe_speech):
        return BridgeTurnResult(
            ok=False,
            spoken_text=SPOKEN_INVALID_RESPONSE,
            conversation_id=conversation_id,
            correlation_id=correlation_id,
            reason_code="contradictory_spoken_claim",
            provenance=provenance,
            status_code=status,
            bridge_outcome=raw_outcome,
        )

    return BridgeTurnResult(
        ok=True,
        spoken_text=safe_speech,
        conversation_id=returned_conv,
        correlation_id=returned_corr,
        reason_code="ok",
        provenance=provenance,
        status_code=status,
        bridge_outcome=raw_outcome,
    )


class SyncBridgeTransport(Protocol):
    """Synchronous HTTP POST transport interface for the Voice Assist bridge."""

    def post(
        self,
        url: str,
        *,
        headers: Mapping[str, str],
        body: bytes,
        timeout_seconds: float,
        max_response_bytes: int,
    ) -> RawBridgeHttpResponse: ...


class AsyncBridgeTransport(Protocol):
    """Asynchronous HTTP POST transport interface for the Voice Assist bridge."""

    async def post(
        self,
        url: str,
        *,
        headers: Mapping[str, str],
        body: bytes,
        timeout_seconds: float,
        max_response_bytes: int,
    ) -> RawBridgeHttpResponse: ...


class StdlibBridgeTransport:
    """Zero-dependency stdlib ``http.client`` transport (never follows redirects)."""

    def __init__(self, *, ssl_context: ssl.SSLContext | None = None) -> None:
        self._ssl_context = ssl_context

    def post(
        self,
        url: str,
        *,
        headers: Mapping[str, str],
        body: bytes,
        timeout_seconds: float,
        max_response_bytes: int,
    ) -> RawBridgeHttpResponse:
        normalized = validate_bridge_url(url)
        parsed = urlsplit(normalized)
        host = parsed.hostname
        if not host:
            raise InvalidBridgeUrlError("Bridge URL missing host")

        conn: http.client.HTTPConnection
        if parsed.scheme == "https":
            ctx = self._ssl_context or ssl.create_default_context()
            conn = http.client.HTTPSConnection(
                host,
                port=parsed.port,
                timeout=timeout_seconds,
                context=ctx,
            )
        else:
            conn = http.client.HTTPConnection(
                host,
                port=parsed.port,
                timeout=timeout_seconds,
            )

        try:
            conn.request("POST", parsed.path, body=body, headers=dict(headers))
            resp = conn.getresponse()
            raw_body = resp.read(max_response_bytes + 1)
            return RawBridgeHttpResponse(status_code=resp.status, body=raw_body)
        except TimeoutError as err:
            raise BridgeTransportError(
                "Voice Assist bridge request timed out",
                reason_code="bridge_timeout",
                spoken_fallback=SPOKEN_TIMEOUT,
            ) from err
        except (http.client.HTTPException, OSError, socket.gaierror) as err:
            raise BridgeTransportError(
                f"Voice Assist bridge transport failed: {type(err).__name__}",
                reason_code="bridge_connection_error",
                spoken_fallback=SPOKEN_UNAVAILABLE,
            ) from err
        finally:
            conn.close()


class AsyncStdlibBridgeTransport:
    """Async adapter wrapping ``StdlibBridgeTransport`` via ``asyncio.to_thread``."""

    def __init__(self, sync_transport: SyncBridgeTransport | None = None) -> None:
        self._sync = sync_transport or StdlibBridgeTransport()

    async def post(
        self,
        url: str,
        *,
        headers: Mapping[str, str],
        body: bytes,
        timeout_seconds: float,
        max_response_bytes: int,
    ) -> RawBridgeHttpResponse:
        return await asyncio.to_thread(
            self._sync.post,
            url,
            headers=headers,
            body=body,
            timeout_seconds=timeout_seconds,
            max_response_bytes=max_response_bytes,
        )


ExecutorRunner = Callable[[Callable[[], str]], Awaitable[str]]


class SecureHomeBridgeClient:
    """Stateless, fail-closed client for Secure Home's Voice Assist HTTP bridge."""

    def __init__(
        self,
        config: BridgeClientConfig,
        *,
        sync_transport: SyncBridgeTransport | None = None,
        async_transport: AsyncBridgeTransport | None = None,
        executor: ExecutorRunner | None = None,
    ) -> None:
        self._config = config
        self._sync_transport = sync_transport or StdlibBridgeTransport()
        self._async_transport = async_transport or AsyncStdlibBridgeTransport(self._sync_transport)
        self._executor: ExecutorRunner = executor or asyncio.to_thread

    @property
    def config(self) -> BridgeClientConfig:
        """Return immutable validated client configuration."""
        return self._config

    def _read_credential_sync(self) -> str:
        return read_bridge_bearer_token(
            self._config.token_file_path,
            expected_uid=self._config.expected_token_uid,
            expected_gid=self._config.expected_token_gid,
        )

    def send_turn(self, turn: ConversationTurnInput) -> BridgeTurnResult:
        """Synchronously send a conversation turn and fail closed on any error."""
        fallback_provenance = classify_caller_provenance(turn)
        fallback_conv = _normalize_conversation_id(turn.conversation_id)
        fallback_corr = (
            turn.correlation_id.strip()
            if isinstance(turn.correlation_id, str)
            and CORRELATION_ID_RE.fullmatch(turn.correlation_id.strip())
            else str(uuid.uuid4())
        )

        try:
            prepared = build_bridge_request(
                turn,
                allowed_satellite_ids=self._config.allowed_satellite_ids,
            )
            bearer_value = self._read_credential_sync()
            headers = build_outbound_headers(bearer_value, prepared.correlation_id)
            raw_response = self._sync_transport.post(
                self._config.bridge_url,
                headers=headers,
                body=prepared.payload.to_wire_bytes(),
                timeout_seconds=self._config.timeout_seconds,
                max_response_bytes=self._config.max_response_bytes,
            )
            return parse_and_validate_bridge_response(
                raw_response,
                conversation_id=prepared.payload.conversation_id,
                correlation_id=prepared.correlation_id,
                provenance=prepared.provenance,
                max_bytes=self._config.max_response_bytes,
                forbidden_secrets=(bearer_value,),
            )
        except SecureHomeAssistError as err:
            return BridgeTurnResult(
                ok=False,
                spoken_text=err.spoken_fallback,
                conversation_id=fallback_conv,
                correlation_id=fallback_corr,
                reason_code=err.reason_code,
                provenance=fallback_provenance,
            )

    async def async_send_turn(self, turn: ConversationTurnInput) -> BridgeTurnResult:
        """Asynchronously send a conversation turn without blocking the event loop."""
        fallback_provenance = classify_caller_provenance(turn)
        fallback_conv = _normalize_conversation_id(turn.conversation_id)
        fallback_corr = (
            turn.correlation_id.strip()
            if isinstance(turn.correlation_id, str)
            and CORRELATION_ID_RE.fullmatch(turn.correlation_id.strip())
            else str(uuid.uuid4())
        )

        try:
            prepared = build_bridge_request(
                turn,
                allowed_satellite_ids=self._config.allowed_satellite_ids,
            )
            bearer_value = await self._executor(
                functools.partial(
                    read_bridge_bearer_token,
                    self._config.token_file_path,
                    expected_uid=self._config.expected_token_uid,
                    expected_gid=self._config.expected_token_gid,
                )
            )
            headers = build_outbound_headers(bearer_value, prepared.correlation_id)
            raw_response = await self._async_transport.post(
                self._config.bridge_url,
                headers=headers,
                body=prepared.payload.to_wire_bytes(),
                timeout_seconds=self._config.timeout_seconds,
                max_response_bytes=self._config.max_response_bytes,
            )
            return parse_and_validate_bridge_response(
                raw_response,
                conversation_id=prepared.payload.conversation_id,
                correlation_id=prepared.correlation_id,
                provenance=prepared.provenance,
                max_bytes=self._config.max_response_bytes,
                forbidden_secrets=(bearer_value,),
            )
        except SecureHomeAssistError as err:
            return BridgeTurnResult(
                ok=False,
                spoken_text=err.spoken_fallback,
                conversation_id=fallback_conv,
                correlation_id=fallback_corr,
                reason_code=err.reason_code,
                provenance=fallback_provenance,
            )
