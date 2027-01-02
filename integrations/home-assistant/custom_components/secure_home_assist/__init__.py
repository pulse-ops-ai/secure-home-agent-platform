"""Home Assistant custom component entry point for Secure Home Assist."""

from __future__ import annotations

from homeassistant.config_entries import ConfigEntry
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ConfigEntryError

from .core import BridgeClientConfig, SecureHomeAssistError

PLATFORMS: list[Platform] = [Platform.CONVERSATION]


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Validate configuration and forward setup to the conversation platform."""
    try:
        BridgeClientConfig.from_mapping(entry.data)
    except SecureHomeAssistError as err:
        raise ConfigEntryError(f"Invalid Secure Home Assist configuration: {err}") from err

    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Unload the conversation platform for this config entry."""
    return bool(await hass.config_entries.async_unload_entry_platforms(entry, PLATFORMS))
