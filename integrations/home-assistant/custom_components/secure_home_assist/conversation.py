"""Home Assistant 2026.12.4 ConversationEntity adapter for Secure Home Assist.

Strict architectural boundaries:
- Read-only conversation client adapter (`supported_features = 0`; NEVER sets
  `ConversationEntityFeature.CONTROL`).
- Stateless: holds zero persistence, zero authorization logic, zero Home
  Assistant service calls, and zero Home Assistant credentials.
- Preserves Home Assistant's local Wyoming Whisper STT, built-in local intents
  (`prefer_local_intents: true`), and single-pass Wyoming Piper TTS.
"""

from __future__ import annotations

import logging
from collections.abc import Mapping
from typing import Any, Literal

import aiohttp
from homeassistant.components.conversation import (
    AssistantContent,
    ChatLog,
    ConversationEntity,
    ConversationEntityFeature,
    ConversationInput,
    ConversationResult,
)
from homeassistant.config_entries import ConfigEntry
from homeassistant.const import MATCH_ALL
from homeassistant.core import HomeAssistant
from homeassistant.helpers import intent
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .const import (
    INTEGRATION_NAME,
    SPOKEN_TIMEOUT,
    SPOKEN_UNAVAILABLE,
)
from .core import (
    AsyncBridgeTransport,
    BridgeClientConfig,
    BridgeTransportError,
    ConversationTurnInput,
    RawBridgeHttpResponse,
    SecureHomeBridgeClient,
)

_LOGGER = logging.getLogger(__name__)


class AiohttpBridgeTransport(AsyncBridgeTransport):
    """Home Assistant aiohttp transport with strict timeout, no redirects, and bounded reads."""

    def __init__(self, session: aiohttp.ClientSession) -> None:
        self._session = session

    async def post(
        self,
        url: str,
        *,
        headers: Mapping[str, str],
        body: bytes,
        timeout_seconds: float,
        max_response_bytes: int,
    ) -> RawBridgeHttpResponse:
        timeout = aiohttp.ClientTimeout(total=timeout_seconds)
        try:
            async with self._session.post(
                url,
                headers=dict(headers),
                data=body,
                allow_redirects=False,
                timeout=timeout,
            ) as response:
                chunks: list[bytes] = []
                total = 0
                limit = max_response_bytes + 1
                async for chunk in response.content.iter_chunked(8192):
                    chunks.append(chunk)
                    total += len(chunk)
                    if total >= limit:
                        break
                raw_body = b"".join(chunks)[:limit]
                return RawBridgeHttpResponse(status_code=response.status, body=raw_body)
        except TimeoutError as err:
            raise BridgeTransportError(
                "Voice Assist bridge request timed out",
                reason_code="bridge_timeout",
                spoken_fallback=SPOKEN_TIMEOUT,
            ) from err
        except aiohttp.ClientError as err:
            raise BridgeTransportError(
                f"Voice Assist bridge client error: {type(err).__name__}",
                reason_code="bridge_connection_error",
                spoken_fallback=SPOKEN_UNAVAILABLE,
            ) from err


async def async_setup_entry(
    hass: HomeAssistant,
    config_entry: ConfigEntry,
    async_add_entities: AddEntitiesCallback,
) -> None:
    """Set up the Secure Home Assist ConversationEntity from a config entry."""
    config = BridgeClientConfig.from_mapping(config_entry.data)
    transport = AiohttpBridgeTransport(async_get_clientsession(hass))
    client = SecureHomeBridgeClient(
        config,
        async_transport=transport,
        executor=hass.async_add_executor_job,
    )
    async_add_entities([SecureHomeConversationEntity(config_entry, client)])


class SecureHomeConversationEntity(ConversationEntity):
    """Thin, stateless Home Assistant ConversationEntity backed by Secure Home."""

    _attr_has_entity_name = False
    _attr_name = INTEGRATION_NAME
    # Strictly read-only client adapter: NEVER enable ConversationEntityFeature.CONTROL.
    _attr_supported_features = ConversationEntityFeature(0)

    def __init__(
        self,
        config_entry: ConfigEntry,
        client: SecureHomeBridgeClient,
    ) -> None:
        self._config_entry = config_entry
        self._client = client
        self._attr_unique_id = config_entry.entry_id

    @property
    def supported_languages(self) -> list[str] | Literal["*"]:
        """Return supported language match token; language handling is governed by the bridge."""
        return MATCH_ALL

    async def _async_handle_message(
        self,
        user_input: ConversationInput,
        chat_log: ChatLog,
    ) -> ConversationResult:
        """Forward an Assist turn to Secure Home's Voice Assist bridge and return safe speech."""
        ha_user_id: str | None = (
            user_input.context.user_id if user_input.context is not None else None
        )
        turn_input = ConversationTurnInput(
            utterance=user_input.text,
            language=user_input.language,
            conversation_id=chat_log.conversation_id or user_input.conversation_id,
            satellite_id=user_input.satellite_id,
            device_id=user_input.device_id,
            ha_context_user_id=ha_user_id,
        )

        result = await self._client.async_send_turn(turn_input)

        log_payload: dict[str, Any] = {
            "correlation_id": result.correlation_id,
            "provenance": result.provenance.classification,
            "ha_context_user_id_present": result.provenance.ha_context_user_id_present,
            "satellite_id": result.provenance.satellite_id,
            "ok": result.ok,
            "reason_code": result.reason_code,
            "status_code": result.status_code,
        }
        if result.ok:
            _LOGGER.debug("Secure Home Assist turn completed: %s", log_payload)
        else:
            _LOGGER.warning("Secure Home Assist turn failed closed: %s", log_payload)

        chat_log.async_add_assistant_content_without_tools(
            AssistantContent(
                agent_id=user_input.agent_id,
                content=result.spoken_text,
            )
        )

        intent_response = intent.IntentResponse(language=user_input.language)
        intent_response.async_set_speech(result.spoken_text)
        return ConversationResult(
            response=intent_response,
            conversation_id=chat_log.conversation_id or result.conversation_id,
        )
