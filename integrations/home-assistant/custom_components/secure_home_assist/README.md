# `secure_home_assist` Home Assistant Custom Component

Home Assistant `2026.12.4` custom integration exposing a single read-only
`ConversationEntity` (`conversation.secure_home_assist`) that forwards
unmatched Assist turns to Secure Home's local Voice Assist HTTP Bridge.

## Files

| File | Responsibility |
|---|---|
| `manifest.json` | HA `2026.12.4` custom component metadata (`domain: secure_home_assist`, `dependencies: ["conversation"]`, `requirements: []`) |
| `const.py` | Domain constants, config keys, strict header/config allowlists, safe spoken fallback messages, and entity-ID / credential leak regexes (zero HA imports) |
| `core.py` | Pure Python 3.13 client core: bridge URL validation, `O_NOFOLLOW` + `fstat` mode-`0400` credential reader, honest provenance classification, satellite allowlist enforcement, exact `assist-bridge` JSON serialization, response safety validation, and no-redirect stdlib transport (zero HA imports) |
| `conversation.py` | HA `2026.12.4` `ConversationEntity` subclass (`SecureHomeConversationEntity`) with `supported_features = 0` (no `CONTROL`), `aiohttp` no-redirect bounded transport, and `ChatLog` / `ConversationResult` wiring |
| `config_flow.py` | Non-secret HA UI `ConfigFlow` storing only `bridge_url`, `token_file_path`, optional `allowed_satellite_ids`, `timeout_seconds`, and optional `expected_token_uid` / `expected_token_gid` (defaulting to current process POSIX UID/GID) |
| `strings.json` | Config flow UI labels and validation error messages |
| `translations/en.json` | Pre-compiled English translation mirror of `strings.json` required by Home Assistant custom components |
| `__init__.py` | `async_setup_entry` / `async_unload_entry` validating config fail-closed and forwarding to `Platform.CONVERSATION` |

## Non-negotiable invariants

1. **Zero `ConversationEntityFeature.CONTROL`:** Read-only conversation client
   only; never exposes HA tool calling or device control.
2. **Zero HA credentials or service calls:** Never accesses
   `svc_platform_ha_read` and never invokes `hass.services.async_call`.
3. **Zero raw secrets in HA storage:** Reads the host-staged mode-`0400` bridge
   caller credential file per request so rotation and revocation apply
   immediately.
4. **Honest provenance:** Shared voice satellites (`context.user_id is None`)
   and HA UI sessions (`context.user_id` present) never self-assert `user:*`
   identities over HTTP headers.

## Offline verification

```sh
UV_PYTHON=3.13 uv run --offline pytest tests/test_ha_conversation_integration.py -q
```

See [`../../README.md`](../../README.md) for the full integration architecture
and verification boundary table.
