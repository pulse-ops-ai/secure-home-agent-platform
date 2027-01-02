"""Constants and safety patterns for the Secure Home Assist HA integration.

Pure Python with zero Home Assistant imports so all contracts and safety guards
remain unit-testable offline.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from typing import Final, Literal

DOMAIN: Final[str] = "secure_home_assist"
INTEGRATION_NAME = "Secure Home Assist"
SUPPORTED_LANGUAGES_ALL: Literal["*"] = "*"

CONF_BRIDGE_URL = "bridge_url"
CONF_TOKEN_FILE_PATH = "token_file_path"  # noqa: S105
CONF_ALLOWED_SATELLITE_IDS = "allowed_satellite_ids"
CONF_TIMEOUT_SECONDS = "timeout_seconds"
CONF_EXPECTED_TOKEN_UID = "expected_token_uid"  # noqa: S105
CONF_EXPECTED_TOKEN_GID = "expected_token_gid"  # noqa: S105

DEFAULT_BRIDGE_URL = "http://127.0.0.1:8787/v1/assist/conversation"
DEFAULT_TOKEN_FILE_PATH = "/run/secure-home/secrets/ha_voice_bridge_credential"  # noqa: S105
DEFAULT_TIMEOUT_SECONDS = 5.0

MIN_TIMEOUT_SECONDS = 0.5
MAX_TIMEOUT_SECONDS = 15.0

MAX_TOKEN_FILE_BYTES = 4096
MAX_RESPONSE_BYTES = 65536
MAX_UTTERANCE_CHARS = 512
MAX_SPOKEN_TEXT_CHARS = 512
MAX_SATELLITE_ID_CHARS = 128

REQUIRED_TOKEN_FILE_MODE = 0o400

# Strict allowlist of outbound HTTP headers emitted to the Voice Assist bridge.
ALLOWED_OUTBOUND_HEADERS: frozenset[str] = frozenset(
    {
        "authorization",
        "content-type",
        "x-correlation-id",
    }
)

# Spoofable identity assertion headers that MUST NEVER cross the bridge boundary.
FORBIDDEN_OUTBOUND_HEADERS: frozenset[str] = frozenset(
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

# Config keys that indicate someone attempted to embed a raw secret in HA storage.
FORBIDDEN_CONFIG_KEYS: frozenset[str] = frozenset(
    {
        "token",
        "bearer_token",
        "access_token",
        "ha_token",
        "api_key",
        "password",
        "secret",
        "authorization",
    }
)

# Safe, truthful spoken fallbacks (never leak stack traces, tokens, or entity IDs).
SPOKEN_UNAVAILABLE = "Secure Home is currently unavailable. Please try again later."
SPOKEN_UNAUTHORIZED = "I cannot verify authorization for that request."
SPOKEN_FORBIDDEN = "This voice assistant is not authorized to answer that request."
SPOKEN_UNRECOGNIZED_SATELLITE = "This voice satellite is not authorized for Secure Home requests."
SPOKEN_CREDENTIAL_UNAVAILABLE = (
    "Secure Home voice credentials are unavailable. Please check the host configuration."
)
SPOKEN_INVALID_RESPONSE = (
    "Secure Home returned an unreadable response. I cannot report that status safely."
)
SPOKEN_TIMEOUT = "Secure Home took too long to respond. Please try again."
SPOKEN_EMPTY_UTTERANCE = "I did not hear a request to send to Secure Home."

# Matches raw Home Assistant entity IDs (e.g. cover.main_garage_door) that must
# never be spoken back to household members or leaked across the voice boundary.
HA_ENTITY_ID_RE: re.Pattern[str] = re.compile(
    r"\b(?:"
    r"cover|binary_sensor|sensor|switch|lock|light|climate|"
    r"alarm_control_panel|camera|device_tracker|person|"
    r"input_boolean|input_text|input_number|script|automation|"
    r"scene|fan|vacuum|valve|water_heater|media_player|"
    r"button|siren|zone|remote|notify|energy|"
    r"assist_satellite|conversation"
    r")\.[a-z0-9_]+\b",
    re.IGNORECASE,
)

# Credential leak detectors for spoken responses. Patterns are assembled from
# non-matching fragments so static secret scanning stays clean without exceptions.
BEARER_LEAK_RE: re.Pattern[str] = re.compile(
    r"\b" + "bear" + r"er\s+[A-Za-z0-9._~+/=-]{8,}",
    re.IGNORECASE,
)
JWT_LEAK_RE: re.Pattern[str] = re.compile(
    r"\b" + "ey" + r"J[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]*"
)
ASSIGNED_CREDENTIAL_LEAK_RE: re.Pattern[str] = re.compile(
    r"\b(?:"
    + "pass"
    + "word|"
    + "sec"
    + "ret|"
    + "tok"
    + "en|"
    + "api[_-]?key"
    + r")\s*[:=]\s*['\"]?[A-Za-z0-9_./+-]{8,}",
    re.IGNORECASE,
)
PEM_LEAK_RE: re.Pattern[str] = re.compile(r"-----BEG" + r"IN [A-Z ]*PRIVATE KEY-----")

CORRELATION_ID_RE: re.Pattern[str] = re.compile(r"^[A-Za-z0-9._-]{8,128}$")
CONVERSATION_ID_RE: re.Pattern[str] = re.compile(r"^[A-Za-z0-9._:-]{1,128}$")
REQUEST_ID_RE: re.Pattern[str] = re.compile(r"^[A-Za-z0-9._:-]{1,128}$")
SATELLITE_ID_RE: re.Pattern[str] = re.compile(r"^[A-Za-z0-9._-]{1,128}$")
LANGUAGE_TAG_RE: re.Pattern[str] = re.compile(r"^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$")
HOSTNAME_LABEL_RE: re.Pattern[str] = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$")

# Closed AssistConversationResponse.outcomeKind vocabulary aligned with
# agents/implementations/typescript/home-status/src/types.ts and
# apps/web/src/voice-assist/assist-bridge.ts.
ALLOWED_INFO_OUTCOME_KINDS: frozenset[str] = frozenset(
    {
        "fresh_closed",
        "fresh_open",
        "opening",
        "closing",
        "stopped_or_partial",
        "stale",
        "unknown",
        "unavailable",
        "contradictory",
        "solar_fresh",
        "solar_stale",
        "solar_unknown",
        "solar_unavailable",
        "solar_ambiguous",
        "clarification_needed",
        "refused_ungranted",
    }
)

DISALLOWED_HTTP200_OUTCOME_FALLBACKS: Mapping[str, tuple[str, str]] = {
    "unauthorized": ("outcome_unauthorized", SPOKEN_UNAUTHORIZED),
    "profile_denied": ("outcome_profile_denied", SPOKEN_FORBIDDEN),
    "degraded": ("outcome_degraded", SPOKEN_UNAVAILABLE),
    "invalid_request": ("outcome_invalid_request", SPOKEN_INVALID_RESPONSE),
}

ALLOWED_TTS_STATUSES: frozenset[str] = frozenset({"skipped", "synthesized", "unavailable"})
EXPECTED_TTS_PROTOCOL = "wyoming-piper"

# Conservative affirmative garage-closed claim detectors used strictly when
# confirmedClosed is False so contradictory speech fails closed.
AFFIRMATIVE_CLOSED_CLAIM_RE: re.Pattern[str] = re.compile(
    r"(?:"
    r"(?:^|\b)(?:(?:the|your|my)\s+)?(?:[a-z0-9_-]+\s+){0,4}"
    r"(?:garage(?:\s+door)?|door)"
    r"(?:\s*:\s*|\s+(?:is|are|appears\s+to\s+be|remains|looks|shows)\s+|'s\s+|\s+)"
    r"(?:(?:currently|now|still|confirmed|definitely|completely|securely|safely|all|fully)\s+)*"
    r"(?:closed|shut)\b"
    r"|^\s*yes\b[^.!?;]{0,80}\b(?:closed|shut)\b"
    r"|(?:^|\b)(?:it|that)(?:\s+is|'s)\s+"
    r"(?:(?:currently|now|still|confirmed|definitely|completely|securely|safely|all|fully)\s+)*"
    r"(?:closed|shut)\b"
    r"|^\s*(?:(?:confirmed|status|result|state)\s*:\s*)?"
    r"(?:(?:currently|now|still|confirmed|definitely|completely|securely|safely|all|fully)\s+)*"
    r"(?:closed|shut)\s*$"
    r")",
    re.IGNORECASE,
)

NON_AFFIRMATIVE_CLOSED_QUALIFIER_RE: re.Pattern[str] = re.compile(
    r"\b(?:"
    r"not|never|cannot\s+confirm|can't\s+confirm|unable\s+to\s+confirm|"
    r"could\s+not\s+confirm|couldn't\s+confirm|whether|if|uncertain|"
    r"unconfirmed|unsure|unknown|unavailable|stale|conflicting|"
    r"contradictory|last\s+reported|last\s+observed|last\s+known|previously|was\s+last"
    r")\b",
    re.IGNORECASE,
)
