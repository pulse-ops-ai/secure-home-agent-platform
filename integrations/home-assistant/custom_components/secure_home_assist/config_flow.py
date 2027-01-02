"""Config flow for Secure Home Assist.

Stores ONLY non-secret endpoint and file-path settings in Home Assistant's
config entry storage. Raw credentials are NEVER accepted or persisted here.
"""

from __future__ import annotations

from typing import Any

import voluptuous as vol
from homeassistant.config_entries import ConfigFlow, ConfigFlowResult

from .const import (
    CONF_ALLOWED_SATELLITE_IDS,
    CONF_BRIDGE_URL,
    CONF_EXPECTED_TOKEN_GID,
    CONF_EXPECTED_TOKEN_UID,
    CONF_TIMEOUT_SECONDS,
    CONF_TOKEN_FILE_PATH,
    DEFAULT_BRIDGE_URL,
    DEFAULT_TIMEOUT_SECONDS,
    DEFAULT_TOKEN_FILE_PATH,
    DOMAIN,
    FORBIDDEN_CONFIG_KEYS,
    INTEGRATION_NAME,
)
from .core import (
    BridgeClientConfig,
    InvalidBridgeUrlError,
    InvalidConfigError,
    parse_allowed_satellite_ids,
    validate_bridge_url,
    validate_posix_id,
    validate_timeout_seconds,
    validate_token_file_path,
)


def _build_user_schema(defaults: dict[str, Any] | None = None) -> vol.Schema:
    values = defaults or {}
    return vol.Schema(
        {
            vol.Required(
                CONF_BRIDGE_URL,
                default=values.get(CONF_BRIDGE_URL, DEFAULT_BRIDGE_URL),
            ): str,
            vol.Required(
                CONF_TOKEN_FILE_PATH,
                default=values.get(CONF_TOKEN_FILE_PATH, DEFAULT_TOKEN_FILE_PATH),
            ): str,
            vol.Optional(
                CONF_ALLOWED_SATELLITE_IDS,
                default=values.get(CONF_ALLOWED_SATELLITE_IDS, ""),
            ): str,
            vol.Optional(
                CONF_TIMEOUT_SECONDS,
                default=values.get(CONF_TIMEOUT_SECONDS, DEFAULT_TIMEOUT_SECONDS),
            ): vol.Coerce(float),
            vol.Optional(
                CONF_EXPECTED_TOKEN_UID,
                default=values.get(CONF_EXPECTED_TOKEN_UID, ""),
            ): str,
            vol.Optional(
                CONF_EXPECTED_TOKEN_GID,
                default=values.get(CONF_EXPECTED_TOKEN_GID, ""),
            ): str,
        }
    )


class SecureHomeAssistConfigFlow(ConfigFlow, domain=DOMAIN):
    """Handle configuration for the Secure Home Assist conversation integration."""

    VERSION = 1

    async def async_step_user(
        self,
        user_input: dict[str, Any] | None = None,
    ) -> ConfigFlowResult:
        """Validate non-secret bridge configuration and create the single config entry."""
        errors: dict[str, str] = {}

        if user_input is not None:
            normalized_url: str | None = None
            normalized_path: str | None = None
            normalized_sats: tuple[str, ...] = ()
            normalized_timeout: float = DEFAULT_TIMEOUT_SECONDS

            try:
                normalized_url = validate_bridge_url(str(user_input.get(CONF_BRIDGE_URL, "")))
            except InvalidBridgeUrlError:
                errors[CONF_BRIDGE_URL] = "invalid_bridge_url"

            try:
                normalized_path = validate_token_file_path(
                    str(user_input.get(CONF_TOKEN_FILE_PATH, ""))
                )
            except InvalidConfigError:
                errors[CONF_TOKEN_FILE_PATH] = "invalid_token_file_path"

            try:
                normalized_sats = parse_allowed_satellite_ids(
                    user_input.get(CONF_ALLOWED_SATELLITE_IDS, "")
                )
            except InvalidConfigError:
                errors[CONF_ALLOWED_SATELLITE_IDS] = "invalid_satellite_ids"

            try:
                normalized_timeout = validate_timeout_seconds(
                    user_input.get(CONF_TIMEOUT_SECONDS, DEFAULT_TIMEOUT_SECONDS)
                )
            except InvalidConfigError:
                errors[CONF_TIMEOUT_SECONDS] = "invalid_timeout"

            explicit_uid: int | None = None
            raw_uid = user_input.get(CONF_EXPECTED_TOKEN_UID)
            if raw_uid is not None and not (isinstance(raw_uid, str) and not raw_uid.strip()):
                try:
                    explicit_uid = validate_posix_id(
                        raw_uid,
                        field_name="expected_token_uid",
                        default=-1,
                    )
                except InvalidConfigError:
                    errors[CONF_EXPECTED_TOKEN_UID] = "invalid_expected_token_uid"

            explicit_gid: int | None = None
            raw_gid = user_input.get(CONF_EXPECTED_TOKEN_GID)
            if raw_gid is not None and not (isinstance(raw_gid, str) and not raw_gid.strip()):
                try:
                    explicit_gid = validate_posix_id(
                        raw_gid,
                        field_name="expected_token_gid",
                        default=-1,
                    )
                except InvalidConfigError:
                    errors[CONF_EXPECTED_TOKEN_GID] = "invalid_expected_token_gid"

            if any(str(key).lower() in FORBIDDEN_CONFIG_KEYS for key in user_input):
                errors["base"] = "secret_key_forbidden"

            if not errors and normalized_url is not None and normalized_path is not None:
                entry_data: dict[str, Any] = {
                    CONF_BRIDGE_URL: normalized_url,
                    CONF_TOKEN_FILE_PATH: normalized_path,
                    CONF_ALLOWED_SATELLITE_IDS: list(normalized_sats),
                    CONF_TIMEOUT_SECONDS: normalized_timeout,
                }
                if explicit_uid is not None:
                    entry_data[CONF_EXPECTED_TOKEN_UID] = explicit_uid
                if explicit_gid is not None:
                    entry_data[CONF_EXPECTED_TOKEN_GID] = explicit_gid
                BridgeClientConfig.from_mapping(entry_data)
                await self.async_set_unique_id(DOMAIN)
                self._abort_if_unique_id_configured()
                return self.async_create_entry(
                    title=INTEGRATION_NAME,
                    data=entry_data,
                )

        return self.async_show_form(
            step_id="user",
            data_schema=_build_user_schema(user_input),
            errors=errors,
        )
