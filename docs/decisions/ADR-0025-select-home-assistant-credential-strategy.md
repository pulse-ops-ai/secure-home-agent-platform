# ADR-0025: Select Home Assistant credential strategy

- **Status:** Proposed
- **Date:** 2026-12-28
- **Deciders:** @mikegtech (repository owner) — acceptance is a separate human act
- **Scope:** Home Assistant B6 credential identity, OS secret delivery, operator vault custody, mandatory protocol compensating controls, process-level isolation boundary, operational lifecycle (rotation, revocation, compromise recovery, offline rebuild), and strict boundary prohibitions across [`services/control-plane/`](../../services/control-plane/), [`services/runner-control/`](../../services/runner-control/), [`services/workers/`](../../services/workers/), [`apps/web/`](../../apps/web/), and [`deploy/`](../../deploy/) (Slice 1 read-only ingestion and future extraction-ready `action-gateway` actuation)
- **Decides:** [U10](../architecture/unresolved-decisions.md#u10) — Home Assistant credential strategy (GitHub issue #15). **U10 is not resolved while this ADR is `Proposed`.**
- **Governing ADRs:** [ADR-0001](ADR-0001-adopt-security-first-architecture.md), [ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md), [ADR-0004](ADR-0004-treat-agents-as-clients.md), [ADR-0005](ADR-0005-separate-capability-authorization-and-safety.md), [ADR-0008](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md), [ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md), [ADR-0012](ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md), [ADR-0014](ADR-0014-promote-durable-lessons-into-canonical-architecture-and-portable-knowledge.md), [ADR-0021](ADR-0021-establish-machine-readable-governance-state.md), [ADR-0023](ADR-0023-separate-governance-decision-dates-from-git-commit-timestamps.md), [ADR-0024](ADR-0024-permit-one-atomic-pre-registry-governance-acceptance-bridge.md), [ADR-0028](ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md)
- **Supersedes:** none
- **Governance boundary:** Proposed only. Grants no implementation authority, provisions no credentials, authorizes no Stage B Home Assistant credential wiring or deployment, resolves no item in [`unresolved-decisions.md`](../architecture/unresolved-decisions.md), and does **not** reuse the permanently expired [ADR-0024](ADR-0024-permit-one-atomic-pre-registry-governance-acceptance-bridge.md) pre-registry bridge. Acceptance is a separate governed human transition recorded through the live [ADR-0021](ADR-0021-establish-machine-readable-governance-state.md) / [ADR-0023](ADR-0023-separate-governance-decision-dates-from-git-commit-timestamps.md) governance registry (`governance/state.json`).

---

## Context

### The question ([U10](../architecture/unresolved-decisions.md#u10))

[ADR-0004](ADR-0004-treat-agents-as-clients.md) prohibits Home Assistant long-lived owner tokens and concentrates Home Assistant credentials exclusively inside the single B6 action-mediation boundary (`services/control-plane`, extraction-ready `action-gateway` module per [ADR-0012 §5](ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md)). [ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md) and [ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md) additionally require local-first Raspberry Pi operation that boots, connects to Pi-local Home Assistant, and serves local household state across WAN, shared-edge, VPS, identity-provider, and cloud outages.

Two empirical repository constraints also bound the design:

1. **Network position is never authority** ([`docs/architecture/trust-boundaries.md`](../architecture/trust-boundaries.md)): because Home Assistant, `services/control-plane`, and household runner sandboxes co-locate on one Raspberry Pi, neither a shared Docker Compose network nor a Tailscale tailnet may authenticate B6 access.
2. **Environment variables and ambient host stores leak** ([`SPIKE-05`](../spikes/l6-copilot-cli/SPIKE-05-credential-isolation.md)): empirical testing established that same-user processes can read another process's environment via `/proc/<pid>/environ` during process lifetime (cataloged as `E3` in [ADR-0020](ADR-0020-place-runner-control-by-workload-class.md)) and that host-level credential stores survive process termination.

Before choosing a Home Assistant credential strategy, we must both (a) distinguish what is **already implemented and merged on `main`** from what remains a **future requirement**, and (b) establish with verbatim source evidence what Home Assistant Core's actual authorization and permission model enforces on current releases — specifically whether Home Assistant's built-in **`Read Only` (`system-read-only`)** group can serve as a supported, server-enforced read-only boundary for Slice 1 state and topology ingestion.

### Current repository baseline vs. future requirements (`main` @ `9ea114ca`)

Merged PR #160 (GitHub issue #29) landed an isolated, strictly offline read-only Home Assistant WebSocket client inside [`services/control-plane/src/home-assistant/`](../../services/control-plane/src/home-assistant/README.md). Subsequent merged slices landed the offline governed read-only household APIs ([`services/control-plane/src/garage-api/`](../../services/control-plane/src/garage-api/README.md) for `GET /v1/garage/doors/{doorId}/state` under Issues #35/#38/#39 and [`services/control-plane/src/energy-api/`](../../services/control-plane/src/energy-api/README.md) for `GET /v1/energy/solar/{meterId}/state`), the Stage B Pi host-hardening baseline in [`deploy/pi/`](../../deploy/pi/README.md) (including the Linux `6.12` `noswap` `tmpfs` mount unit [`deploy/pi/run-secure-home-secrets.mount`](../../deploy/pi/run-secure-home-secrets.mount) for `/run/secure-home/secrets` and [`deploy/pi/docker-compose.template.yml`](../../deploy/pi/docker-compose.template.yml)), and the Stage A standalone Home Assistant Container descriptor in [`deploy/home-assistant/`](../../deploy/home-assistant/README.md) pinning `2026.12.4` (`linux/arm64`) under [ADR-0028](ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md). This ADR explicitly distinguishes those already-landed offline and Stage A foundations from future Stage B live-credential wiring requirements that remain strictly gated on U10 acceptance and separate task-contract authorization:

| Control area | Already landed on `main` | Future Stage B requirement (blocked on U10 acceptance + Issue #15 / Issue #21) |
|---|---|---|
| **Read-only WebSocket client & protocol allowlist** | `ReadOnlyHomeAssistantClient` (`client.ts`), closed 7-command compile-time union `ReadOnlyHaOutboundMessage`, `READ_ONLY_HA_COMMAND_TYPES`, `ALLOWED_HA_EVENT_SUBSCRIPTIONS` (`['state_changed']`), runtime `assertReadOnlyOutboundMessage`, wire-level `assertReadOnlyOutboundFrame`, `serializeReadOnlyOutboundMessage`, and `ReadOnlyProtocolViolationError` (`protocol.ts`, PR #160 / Issue #29). | Preserve this exact 7-command allowlist unchanged when live integration is wired; emit security audit records on runtime protocol violations or auth failures. |
| **In-memory credential encapsulation** | `HomeAssistantCredentialBox` and `HomeAssistantTokenProvider` (`credential.ts`): private ES `#token` slot (`Object.freeze(this)`), returns `"[REDACTED]"` (`REDACTED_VALUE`) from `toString()`, `toJSON()`, and `[Symbol.toPrimitive]()`, returns `HomeAssistantCredentialBox([REDACTED])` from `[Symbol.for('nodejs.util.inspect.custom')]()`, plus `sanitizeHomeAssistantText` and URL userinfo/query/fragment rejection (`parseReadOnlyHomeAssistantConfig`). | Add live OS `0400` credential-file loader implementing `HomeAssistantTokenProvider` for `CONTROL_PLANE_HA_READ_TOKEN_FILE`, verify strict file permissions (`(mode & 0o077) === 0`) in production, reject raw token env vars in `parseControlPlaneConfig()`, and support controlled reload/box replacement on rotation. |
| **Governed read-only APIs & fail-closed default** | Governed read-only garage-door (`src/garage-api/`, Issues #35/#38/#39) and solar (`src/energy-api/`) API slices are landed offline; `UnconfiguredHouseholdStateBoundary` remains the default startup binding in `services/control-plane`; `src/home-assistant/` is **not** wired into live `ControlPlaneModule`, reads zero credential env vars, and opens zero sockets by default (`services/control-plane/src/architecture.test.ts`). | Wire `ReadOnlyHomeAssistantClient` behind `HouseholdStateBoundaryPort` only when live Stage B integration (Issue #15) is authorized; map client `auth_failed` state to explicit `home-assistant-auth` degraded `/ready` (`HTTP 503`) and `unavailable` state outcomes. |
| **Repository boundary & confinement tests** | `services/control-plane/src/architecture.test.ts` isolates `home-assistant/protocol` and `new WebSocket` to `src/home-assistant/`, forbids `call_service` / `fire_event` / `execute_script` in `src/home-assistant/` production source, and blocks `packages/` and `apps/` from depending on `@secure-home/control-plane`. | Extend CI/architecture checks to cover `services/runner-control`, `services/workers/*`, B4 execution profiles, and Stage B `deploy/compose/` manifests (no `/run/secrets/ha_*` mounts, no `src/home-assistant/` imports, no `OP_SERVICE_ACCOUNT_TOKEN` or `BWS_ACCESS_TOKEN`). |
| **Pi secret delivery, Stage A HA, & operator vault** | Stage A standalone Home Assistant Container (`deploy/home-assistant/`, pinning `2026.12.4`, zero Stage B credentials) and Pi host `noswap` `tmpfs` `/run/secure-home/secrets` baseline (`deploy/pi/run-secure-home-secrets.mount`, `deploy/pi/docker-compose.template.yml`, `docs/operations/pi-deployment-baseline.md`) are landed, adopting **1Password** (`op` CLI, `solar-pi` / Stage A model) as primary operator vault with Bitwarden (`bws`) optional. Zero live Stage B HA credentials exist. | Provision `svc_platform_ha_read` after U10 acceptance + Stage B authorization; materialize `/run/secure-home/secrets/ha_read_token` (`0400` in `noswap` `tmpfs`, mounted read-only at `/run/secrets/ha_read_token`) from **1Password** (primary), optional Bitwarden Secrets Manager (`bws`), or offline local LAN minting; publish Stage B 90-day rotation, revocation, and offline Pi rebuild runbooks in `docs/operations/`. |
| **Device actuation (`action-gateway`)** | None — zero actuation code or credentials exist in Slice 1. | Separate `svc_platform_ha_actuate` identity (`CONTROL_PLANE_HA_ACTUATE_TOKEN_FILE` → `/run/secrets/ha_actuate_token`) in extraction-ready `action-gateway` under Issue #21, gated by [ADR-0008 §3](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md) bound approvals and [ADR-0005](ADR-0005-separate-capability-authorization-and-safety.md) safety policy, with process-level extraction triggers (§4). |

### Verified Home Assistant Core & Frontend RBAC investigation

Source code and documentation were inspected verbatim against **`home-assistant/core` @ `2026.12.3`** (released 2026-12-19), **`home-assistant/frontend` @ `20261125.7`** (released 2026-12-18), official Home Assistant user docs (`home-assistant.io/docs/authentication/`, `home-assistant.io/docs/configuration/user-configuration/`), and official developer permissions docs (`developers.home-assistant.io/docs/auth_permissions/`). *(Stage A [`deploy/home-assistant/docker-compose.yml`](../../deploy/home-assistant/docker-compose.yml) pins patch release `2026.12.4`, which preserves the identical `system-users` / `system-read-only` authorization model documented below.)*

#### Finding 1 — Built-in groups and exact permission policies

Home Assistant Core defines three built-in system groups in `homeassistant/auth/const.py` (lines 9–11), `homeassistant/auth/auth_store.py` (lines 30–32, 399–410, 674–681), and `homeassistant/auth/permissions/system_policies.py` (lines 5–9):

| Group ID | Display name | `User.is_admin` | Exact policy (`system_policies.py`) | Effective authority |
|---|---|---|---|---|
| `system-admin` | `Administrators` | `True` | `ADMIN_POLICY = {CAT_ENTITIES: True}` | Full administrative control, user/config mutations, arbitrary event subscriptions, and full entity control |
| `system-users` | `Users` | `False` | `USER_POLICY = {CAT_ENTITIES: True}` | Blocked from `@require_admin` endpoints, **but still holds full `POLICY_READ`, `POLICY_CONTROL`, and `POLICY_EDIT` on every entity (including physical device actuation via `call_service`)** |
| `system-read-only` | `Read Only` | `False` | `READ_ONLY_POLICY = {CAT_ENTITIES: {SUBCAT_ALL: {POLICY_READ: True}}}` | Grants `POLICY_READ` on all entities and omits `POLICY_CONTROL`/`POLICY_EDIT`, used internally for HA's `"Home Assistant Content"` system user (`homeassistant/components/http/auth.py:112-114`) |

**Critical implication:** Ordinary non-admin `system-users` is **not** read-only. Because `USER_POLICY` evaluates to `{CAT_ENTITIES: True}`, a non-admin `system-users` account retains full entity actuation authority (`lock.unlock`, `cover.open_cover`, `alarm_control_panel.alarm_disarm`, `climate.set_temperature`, `light.turn_on`).

#### Finding 2 — `system-read-only` is not assignable via a supported HA UI workflow and is silently overwritten on edit

Inspection of `home-assistant/frontend` @ `20261125.7` establishes that Home Assistant's supported user-administration UI cannot assign `system-read-only` and actively destroys out-of-band assignments:

1. **`src/data/user.ts` (lines 10–14):** Defines `SYSTEM_GROUP_ID_READ_ONLY = "system-read-only"`, but explicitly excludes it from `export const GROUPS = [SYSTEM_GROUP_ID_USER, SYSTEM_GROUP_ID_ADMIN]`.
2. **`src/panels/config/users/dialog-add-user.ts` (lines 323–328):** The user creation dialog exposes only an **Administrator** switch (`_isAdmin`) and a **Local access only** switch (`_localOnly`), hardcoding `[this._isAdmin ? SYSTEM_GROUP_ID_ADMIN : SYSTEM_GROUP_ID_USER]`.
3. **Silent privilege-escalation hazard in `src/panels/config/users/dialog-user-detail.ts` (lines 66, 323–330):** When opening an existing user, the dialog reduces group membership to a single boolean (`this._isAdmin = params.entry.group_ids.includes(SYSTEM_GROUP_ID_ADMIN)`). On save, it unconditionally sends `group_ids: [this._isAdmin ? SYSTEM_GROUP_ID_ADMIN : SYSTEM_GROUP_ID_USER]`. Therefore, if an operator assigns `system-read-only` out-of-band — whether via unsupported `.storage/auth` file surgery or via the internal admin WebSocket commands `config/auth/create` / `config/auth/update` (`homeassistant/components/config/auth.py:84-125`, which validate `group_ids` against `self._groups` in `auth_store.py:98-102,165-172`) — **any later UI edit of that user (renaming, toggling `local_only`, or toggling `is_active`) silently promotes the account from `system-read-only` to `system-users` (full entity control).**
4. **Official user documentation (`home-assistant.io/docs/authentication/` and `user-configuration/`):** Documents only Administrators, standard non-admin Users, and Local Access Only; it documents neither a supported UI flow for `system-read-only` nor scoped/read-only Long-Lived Access Tokens (LLATs).

#### Finding 3 — `READ_ONLY_POLICY` is not a complete server-side actuation boundary in Home Assistant Core

Even if a user is placed into `system-read-only` out-of-band, Home Assistant Core `2026.12.3` does **not** enforce a global server-side block against `call_service`:

- **Enforced for entity services:** Services registered via `component.async_register_entity_service()` (such as `lock.*` in `homeassistant/components/lock/services.py` and `cover.*` in `homeassistant/components/cover/services.py`) resolve targets through `homeassistant/helpers/service.py:664-681`, which checks `entity_perms(entity_id, POLICY_CONTROL)` and raises `Unauthorized(permission=POLICY_CONTROL)` for `READ_ONLY_POLICY`. Likewise, `homeassistant.turn_on`/`turn_off`/`toggle` (`homeassistant/components/homeassistant/services.py:190-199`) and `script.turn_on`/`turn_off`/`toggle` (`homeassistant/components/script/services.py:36,47,66` via `async_extract_from_service`) enforce `POLICY_CONTROL`.
- **Not enforced globally on `call_service`:** Neither `handle_call_service` (`homeassistant/components/websocket_api/commands.py:346-374`) nor `ServiceRegistry.async_call` (`homeassistant/core.py:2953-3070`) checks `POLICY_CONTROL` or blocks `system-read-only` callers globally. As Home Assistant's developer permissions documentation (`developers.home-assistant.io/docs/auth_permissions/`) explicitly notes, permission checking is opt-in per service handler (`async_register_entity_service`, `async_register_admin_service`, or `@verify_domain_control`).
- **Verified bypass surface in `2026.12.3`:** Non-entity services registered directly with `hass.services.async_register(...)` without `async_register_admin_service` or `@verify_domain_control` execute even for `system-read-only` callers — verified directly for `shell_command.<name>` (`homeassistant/components/shell_command/services.py:174`), `persistent_notification.create`/`dismiss`/`dismiss_all` (`homeassistant/components/persistent_notification/services.py:71,90,97`), `script.reload` (`homeassistant/components/script/services.py:74`), and any custom or third-party domain service that omits `@verify_domain_control`.

#### Finding 4 — All required WebSocket reads work cleanly without administrator privileges

Verification across `home-assistant/core` @ `2026.12.3` confirms that **zero HA administrator or owner privileges are required** for Slice 1 state ingestion or offline topology drift detection (`services/control-plane/src/topology/drift.ts`):

| WebSocket command | Core handler (`2026.12.3`) | `@require_admin`? | `system-users` | `system-read-only` | Slice 1 client allowlist status & verified HA behavior |
|---|---|---|---|---|---|
| `get_states` | `websocket_api/commands.py:452-491` (`handle_get_states`) | No | Allowed | Allowed | **Allowlisted (command 3 of 7).** Checks `user.is_admin or user.permissions.access_all_entities(POLICY_READ)` / `check_entity(..., POLICY_READ)`. |
| `subscribe_events` (`event_type: "state_changed"`) | `websocket_api/commands.py:193-233` + `auth/permissions/events.py:30-50` | No (allowlisted) | Allowed | Allowed | **Allowlisted strictly for `"state_changed"` (command 4 of 7).** HA Core's `SUBSCRIBE_ALLOWLIST` also permits other non-admin events (such as registry-update events), but the Slice 1 client deliberately permits **only** `"state_changed"` (`ALLOWED_HA_EVENT_SUBSCRIPTIONS`). Arbitrary/wildcard subscriptions raise `Unauthorized` in HA (`L206`). |
| `config/entity_registry/list_for_display` | `config/entity_registry.py:74-119` (`websocket_list_entities_for_display`) | No | Allowed | Allowed | **Allowlisted (command 5 of 7).** Compact, short-key projection of enabled entity registry entries; sole entity-registry read command permitted in Slice 1. |
| `config/entity_registry/list` | `config/entity_registry.py:43-68` (`websocket_list_entities`) | No (verified in `2026.12.3`) | Allowed | Allowed | **NOT allowlisted in Slice 1.** Although `2026.12.3` places `@require_admin` only on mutating commands (`update` `L178`, `remove` `L321`, `update_settings` `L415`), the Slice 1 client intentionally excludes `config/entity_registry/list` to minimize registry exposure and preserve compatibility with stricter HA versions. |
| `config/device_registry/list` | `config/device_registry.py:74-101` (`websocket_list_devices`) | No | Allowed | Allowed | **Allowlisted (command 6 of 7).** Only mutating commands (`update` `L150`, `remove` `L286`, `remove_config_entry` `L303`) carry `@require_admin`. |
| `config/area_registry/list` | `config/area_registry.py:23-37` (`websocket_list_areas`) | No | Allowed | Allowed | **Allowlisted (command 7 of 7).** Only mutating commands (`create` `L53`, `delete` `L91`, `update` `L123`, `reorder` `L161`) carry `@require_admin`. |
| `call_service` | `websocket_api/commands.py:346-374` (`handle_call_service`) | No | **Allowed (full entity actuation)** | Entity services denied; unguarded non-entity services **allowed** | **FORBIDDEN in Slice 1.** Neither HA group provides a complete server-side read-only control without platform-side compensating enforcement. |

*(Commands 1 and 2 of the closed 7-command allowlist are `auth` and `ping`.)*

#### Finding 5 — Verified LLAT, revocation, and `local_only` mechanics (`2026.12.3`)

1. **Offline-verifiable JWTs:** An LLAT is a `RefreshToken` of type `TOKEN_TYPE_LONG_LIVED_ACCESS_TOKEN` verified locally by Home Assistant as an HS256 JWT against the per-token `jwt_key` (`homeassistant/auth/__init__.py:681-709`), requiring zero WAN, cloud, or Keycloak connectivity. The HA UI generates 10-year LLATs, whereas the underlying `auth/long_lived_access_token` WS command (`homeassistant/components/auth/__init__.py:637-666`) accepts an explicit integer `lifespan` in days. `system_generated` accounts cannot hold LLATs (`homeassistant/auth/__init__.py:511-514`).
2. **Immediate WebSocket teardown on revocation:** During WS authentication (`homeassistant/components/websocket_api/auth.py:120-121`), Home Assistant registers `conn.async_auth_revoked` via `hass.auth.async_register_revoke_token_callback(refresh_token.id, ...)`. Deleting the LLAT (`homeassistant/auth/__init__.py:559-565`) synchronously invokes `async_auth_revoked` (`homeassistant/components/websocket_api/connection.py:148-163`), **immediately cancelling and closing all active WebSocket connections using that token** and rejecting subsequent handshakes with `{"type": "auth_invalid", "message": "Invalid access token or password"}`.
3. **`local_only: true` enforcement:** `homeassistant/components/http/auth_util.py:15-43` (`async_user_not_allowed_do_auth`) blocks inactive accounts (`not user.is_active`), rejects Nabu Casa cloud connections (`is_cloud_connection`), and requires `is_local(ip_address(request.remote))`. This provides useful network-origin defense in depth (blocking remote abuse of a leaked token) while never substituting for authorization.

---

## Decision

Because Home Assistant Core's `system-read-only` group is **not assignable through a supported Home Assistant UI workflow**, is **silently promoted to `system-users` on any subsequent UI edit**, and **does not globally block non-entity `call_service` calls**, this ADR does **not** rely on unsupported `.storage/auth` surgery or fragile `system-read-only` assumptions as a primary security boundary.

Instead, we adopt the **smallest practical, verifiable compensating-control strategy** that honors [ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md), [ADR-0004](ADR-0004-treat-agents-as-clients.md), [ADR-0005](ADR-0005-separate-capability-authorization-and-safety.md), [ADR-0008](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md), [ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md), [ADR-0012 §5](ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md), and [`SPIKE-05`](../spikes/l6-copilot-cli/SPIKE-05-credential-isolation.md).

### 1. Dedicated non-admin `local_only: true` service identities (read vs. future actuation)

1. **Zero HA owner or administrator tokens — ever.** No component in this repository, no deployment asset, no CI workflow, and no runtime container may ever hold a Home Assistant owner (`is_owner: true`) or administrator (`system-admin`, `is_admin: true`) credential.
2. **Slice 1 read-only identity (`svc_platform_ha_read`):**
   - Provisioned via the standard supported Home Assistant UI (**Settings → People → Users**) with:
     - `is_owner: false`
     - `is_admin: false` (`group_ids: ["system-users"]`, standard non-admin user)
     - `local_only: true` (**Local access only** enabled)
     - `is_active: true`
     - A unique, high-entropy random account password stored solely in the operator credential vault (**1Password** primary, aligned with the `solar-pi` / Stage A model; optional Bitwarden Secrets Manager `bws` compatible) — never mounted on the Pi, never configured in `control-plane`.
   - Authenticates exclusively via a single dedicated Long-Lived Access Token (LLAT) minted for `svc_platform_ha_read`.
   - **Zero actuation credentials exist in Slice 1.**
3. **Explicit residual authority of a copied `svc_platform_ha_read` credential:**
   - **What a copied token grants outside `control-plane`:** Because Home Assistant Core assigns `USER_POLICY = {CAT_ENTITIES: True}` to `system-users`, a **copied** `svc_platform_ha_read` LLAT is **NOT read-only at the Home Assistant server**. Any attacker who exfiltrates a copy of the token (from `/run/secrets/ha_read_token`, process memory, or an accidental leak) and connects from a local-network IP (`is_local(request.remote)`) can connect directly to Home Assistant's `/api/websocket` or `/api/services/*` and invoke `call_service` across all Home Assistant entities — including physical device actuation (`lock.unlock`, `cover.open_cover`, `alarm_control_panel.alarm_disarm`, `climate.set_temperature`) and any unguarded non-entity services — **until the token is revoked in Home Assistant**, even though `control-plane`'s own `ReadOnlyHomeAssistantClient` structurally cannot emit actuation frames.
   - **What remains bounded even for a copied token:** zero HA owner/admin authority (`@require_admin` configuration, user management, and arbitrary event-bus subscriptions remain denied), remote-IP rejection (`local_only: true`), distinct Home Assistant logbook/event attribution (`context.user_id` of `svc_platform_ha_read`), and immediate active WebSocket termination on revocation (`async_auth_revoked`).
   - Read-only behavior during normal operation is therefore guaranteed by the mandatory protocol and confinement controls in §2, while protection against token exfiltration depends on OS/memory custody (§3) and process-level isolation boundaries (§4) — never by pretending Home Assistant RBAC enforces read-only isolation.
4. **Future actuation identity (`svc_platform_ha_actuate`) — reserved strictly for Issue #21:**
   - Future physical device actuation MUST use a **separate** dedicated non-admin `local_only: true` HA service user (`svc_platform_ha_actuate`) with its own separate LLAT and its own separate `0400` credential file (`CONTROL_PLANE_HA_ACTUATE_TOKEN_FILE` → `/run/secrets/ha_actuate_token`).
   - That credential is confined strictly to the extraction-ready **`action-gateway`** boundary (designed per [ADR-0012 §5](ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md) for deployment extraction into a standalone `services/action-gateway` process without contract changes — see §4 for mandatory extraction triggers).
   - Every actuation dispatch through `svc_platform_ha_actuate` MUST pass both:
     - [ADR-0008 §3](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md) cryptographic **bound-approval verification** (`action_type`, `resource_id`, recomputed canonical `request_digest`, `context_digest`, `sub`/`actor`, `authz_decision_exp`, `policy_model_version`), auditing any mismatch distinctly as an alarming `binding_failure`; and
     - [ADR-0005](ADR-0005-separate-capability-authorization-and-safety.md) deterministic offline safety policy evaluated **after** authorization.
   - Separating `svc_platform_ha_read` from `svc_platform_ha_actuate` guarantees that emergency actuation revocation never blinds read-only household state visibility, and Slice 1 ingestion code never has filesystem or memory reach to actuation credentials.

### 2. Mandatory compensating controls & preservation of the narrow 7-command allowlist

To compensate explicitly for Home Assistant `system-users` holding `USER_POLICY = {CAT_ENTITIES: True}`, the read-only Home Assistant integration under [`services/control-plane/src/home-assistant/`](../../services/control-plane/src/home-assistant/README.md) MUST preserve and enforce all four controls below. Controls 1–3 are already implemented offline in PR #160 (Issue #29) and MUST remain intact without widening when live integration is later authorized:

1. **Preserve the exact closed 7-command outbound allowlist (DO NOT WIDEN):**
   - `ReadOnlyHomeAssistantClient` MUST retain the exact narrow 7-command discriminated union (`ReadOnlyHaOutboundMessage` / `READ_ONLY_HA_COMMAND_TYPES` in [`services/control-plane/src/home-assistant/protocol.ts`](../../services/control-plane/src/home-assistant/protocol.ts)):
     1. `auth`
     2. `ping`
     3. `get_states`
     4. `subscribe_events` — strictly narrowed to `event_type: "state_changed"` only (`ALLOWED_HA_EVENT_SUBSCRIPTIONS = ['state_changed']`)
     5. `config/entity_registry/list_for_display`
     6. `config/device_registry/list`
     7. `config/area_registry/list`
   - **Explicit non-widening invariant:** Do **NOT** widen this 7-command allowlist for Slice 1 — specifically, do **NOT** add `config/entity_registry/list`, registry-update event subscriptions (`entity_registry_updated`, `device_registry_updated`, `area_registry_updated`), or `unsubscribe_events` to the initial read client merely because Finding 4 documents that Home Assistant Core `2026.12.3` allows them for non-admin accounts. Every command added expands the protocol surface and coupling to HA internals; any future addition requires a separate scoped change and independent security review.
   - `call_service`, `fire_event`, `execute_script`, `render_template`, `config/*/create|update|delete|remove`, arbitrary event subscriptions, and all HTTP REST `/api/services/*` write methods remain **structurally unrepresentable** in `ReadOnlyHaOutboundMessage`.
2. **Runtime & wire-level outbound frame guard and transport restriction:**
   - Every outbound message passes `assertReadOnlyOutboundMessage`, `serializeReadOnlyOutboundMessage`, and wire-level `assertReadOnlyOutboundFrame` immediately before `socket.send(...)` (implemented in PR #160).
   - Any non-allowlisted outbound frame or extra property throws `ReadOnlyProtocolViolationError` before any byte reaches the socket; when wired into live `control-plane` bootstrap (future Issue #15), runtime protocol violations MUST additionally emit an alarming security audit event naming only the sanitized `attemptedType` and violation `code` (never raw payloads or credentials).
   - The Slice 1 adapter opens only the `/api/websocket` transport (built-in Node 24 WebSocket; URLs with userinfo, query strings, or fragments rejected by `parseReadOnlyHomeAssistantConfig`) and exposes zero HTTP REST client capable of `POST`/`PUT`/`DELETE` requests against `/api/services/*` or `/api/states/*`.
3. **Single-module confinement:**
   - Only `services/control-plane/src/home-assistant/` may load the live credential file, construct `HomeAssistantCredentialBox`, or open a WebSocket connection to Home Assistant.
   - Enforced mechanically today for `src/home-assistant/` internals, `packages/`, and `apps/` by [`services/control-plane/src/architecture.test.ts`](../../services/control-plane/src/architecture.test.ts), and required to be extended across `services/runner-control/`, `services/workers/*`, [`scripts/check-source-imports.mjs`](../../scripts/check-source-imports.mjs), and future `deploy/` manifests before live activation.
4. **Home Assistant instance hardening hygiene:**
   - Because HA `system-users` (and even `system-read-only`) can reach non-entity services lacking `@verify_domain_control`, the household Home Assistant deployment MUST NOT enable arbitrary command-execution integrations (`shell_command`, `command_line` services, unguarded `rest_command`) unless independently reviewed and justified.

### 3. Runtime secret delivery, opaque custody, and zero-WAN runtime operation

1. **OS-protected `0400` credential file in `noswap` `tmpfs` (never `process.env`) — future live requirement:**
   - When live Stage B wiring is authorized, `services/control-plane` receives **only the filesystem path** via `CONTROL_PLANE_HA_READ_TOKEN_FILE`, pointing to `/run/secrets/ha_read_token` mounted read-only via Docker Compose `secrets:` from the host `noswap` `tmpfs` mount `/run/secure-home/secrets/ha_read_token` ([`deploy/pi/run-secure-home-secrets.mount`](../../deploy/pi/run-secure-home-secrets.mount), or systemd `LoadCredential=` on bare-metal/systemd deployments).
   - File permissions MUST be `0400`, owned by the unprivileged `secure-home` service UID/GID, stored outside the repository working tree, outside container image layers, and off swap-backed NVMe storage.
   - In production mode, startup MUST verify the file mode rejects group/world permissions (`(mode & 0o077) === 0`) and fail closed on missing, empty, or overly permissive files.
   - **Prohibition on environment-variable secrets:** `parseControlPlaneConfig()` ([`services/control-plane/src/config/config.schema.ts`](../../services/control-plane/src/config/config.schema.ts)) MUST reject any raw token environment variable (such as `CONTROL_PLANE_HA_READ_TOKEN`, `HA_TOKEN`, or `HASS_TOKEN`). Keeping secret bytes out of `process.env` and `argv` directly enforces [`SPIKE-05`](../spikes/l6-copilot-cli/SPIKE-05-credential-isolation.md)'s `/proc/<pid>/environ` same-user observability finding (cataloged as `E3` in [ADR-0020](ADR-0020-place-runner-control-by-workload-class.md)), preventing leakage via `/proc/<pid>/environ`, `/proc/<pid>/cmdline`, `docker inspect`, or child-process environment inheritance.
2. **Opaque redacting `HomeAssistantCredentialBox` (implemented offline in PR #160; live file-backed provider is future work):**
   - `HomeAssistantCredentialBox` ([`services/control-plane/src/home-assistant/credential.ts`](../../services/control-plane/src/home-assistant/credential.ts)) stores the validated token in an immutable private ES `#token` slot (`Object.freeze(this)`), returning `"[REDACTED]"` (`REDACTED_VALUE`) from `toString()`, `toJSON()`, and `[Symbol.toPrimitive]()`, and `HomeAssistantCredentialBox([REDACTED])` from `[Symbol.for('nodejs.util.inspect.custom')]()`. Raw string credentials are rejected at compile time and runtime by `parseReadOnlyHomeAssistantConfig` and `wrapTokenProvider`.
   - For future live file loading, a file-backed `HomeAssistantTokenProvider` inside `services/control-plane/src/home-assistant/` MUST read `/run/secrets/ha_read_token` strictly on startup or controlled rotation reload, wrap the bytes inside a fresh `HomeAssistantCredentialBox`, avoid attaching raw token strings to configuration objects, NestJS DI tokens, Winston structured logs (`@secure-home/logging`), RFC 9457 Problem Details responses, `/health`, `/ready`, or audit records, and drop references to superseded boxes on reload/shutdown.
3. **Operator-side 1Password primary vault (with optional Bitwarden `bws` and offline local LAN minting) — zero WAN boot dependency (future operational requirement):**
   - **1Password (`op` CLI, aligned with the `solar-pi` / Stage A operating model and [`docs/operations/pi-deployment-baseline.md`](../operations/pi-deployment-baseline.md) §5)** is the **adopted primary encrypted operator vault of record** for HA service-account credentials, active LLAT values, and rotation metadata (HA user ID, token label, issue date, next rotation due date).
   - **Bitwarden Secrets Manager (`bws`)** remains a **supported optional machine-secret custody option** alongside **offline local LAN LLAT minting** — `bws` is explicitly **not** a mandatory Stage A or Stage B prerequisite.
   - Only the human operator (from an online operator workstation over Tailscale SSH or local LAN console) authenticates to **1Password** (or optional `bws`) and streams raw secret bytes into an atomic `0400` file on the Pi inside `noswap` `tmpfs` `/run/secure-home/secrets/ha_read_token` (temp file on the same `tmpfs`, `chown`/`chmod 0400`, `sync`, atomic `rename(2)`, zero stdout output — see [`docs/operations/pi-deployment-baseline.md`](../operations/pi-deployment-baseline.md) §5.1).
   - **`services/control-plane` and all Pi runtime containers NEVER hold `OP_SERVICE_ACCOUNT_TOKEN` or `BWS_ACCESS_TOKEN`, NEVER import a 1Password or Bitwarden SDK, and NEVER contact any external vault API at boot or runtime.** While `ha_read_token` is staged in `/run/secure-home/secrets/ha_read_token`, container restarts and Home Assistant reconnects therefore succeed **100% offline** when WAN, cloud, shared-edge, VPS, or Keycloak services are unreachable; complete Pi host cold boots / power loss deliberately clear RAM-backed `noswap` `tmpfs` and fail closed until an operator restages the credential (detailed below).

#### Runtime, container-restart, and host-reboot semantics for `noswap` `tmpfs` credentials

Because `/run/secure-home/secrets` is an intentionally volatile RAM-backed `noswap` `tmpfs` mount (`deploy/pi/run-secure-home-secrets.mount`) and Pi storage intentionally holds zero ambient vault tokens (`OP_SERVICE_ACCOUNT_TOKEN` / `BWS_ACCESS_TOKEN`), runtime behavior MUST be understood cleanly across all three operational regimes:

| Operational regime | `/run/secure-home/secrets/ha_read_token` state | `services/control-plane` behavior | Operator action & governance boundary |
|---|---|---|---|
| **1. Offline operation with staged credentials** *(Pi powered on; WAN, cloud, VPS, Keycloak, or operator vault unreachable)* | Persists in RAM-backed `noswap` `tmpfs` (`0400`) | **100% offline operation and HA WebSocket reconnection** with zero WAN or external vault dependency | None required |
| **2. Container restart / recreate** *(Pi host remains powered on)* | Persists on host `noswap` `tmpfs` mount across container lifecycle | Automatically reloads `/run/secrets/ha_read_token` (`0400`) into a fresh `HomeAssistantCredentialBox` and reconnects cleanly | None required (except normal container recreate after atomic `rename(2)` during rotation) |
| **3. Unattended host cold boot / complete Pi power loss** | **Mounts empty by design** (volatile RAM-backed `noswap` `tmpfs`; zero plaintext token on NVMe or swap, zero ambient vault tokens on Pi) | **Fails closed cleanly:** reports explicit `home-assistant-auth` degraded status on `/ready` (`HTTP 503`) and returns explicit `unavailable` household state via `HouseholdStateBoundaryPort` (zero silent fallback, zero fabricated state, zero retry storm) | **Intended operator recovery sequence:** human operator atomically restages `/run/secure-home/secrets/ha_read_token` (`0400` in `/run/secure-home/secrets`) from **1Password** (`op read --no-newline`, primary), optional `bws`, or — if WAN is also down — an offline local LAN LLAT mint on `svc_platform_ha_read`, then starts/reloads `services/control-plane` and verifies `/ready` clears `home-assistant-auth` after `auth_ok` + `get_states` + `state_changed` resynchronization. **Unattended post-power-loss credential auto-recovery without an operator** (for example, evaluating hardware-sealed / TPM-backed key custody rather than ambient vault credentials on NVMe) is explicitly out of scope here and **requires a separate future ADR**. |

#### Credential-flow architecture

```mermaid
flowchart LR
    OP["Human operator workstation (online)"]
    VAULT["Operator Vault: 1Password primary (op CLI) or optional Bitwarden (bws)"]

    subgraph PI["Raspberry Pi 5 (100% offline runtime — zero vault SDK or token on Pi)"]
        FILE["Host noswap tmpfs /run/secure-home/secrets/ha_read_token -> /run/secrets/ha_read_token (mode 0400, read-only mount)"]
        ACTFILE["Future Issue #21 /run/secrets/ha_actuate_token (mode 0400, absent in Slice 1)"]

        subgraph CP["services/control-plane (unprivileged UID; extraction-ready B6 seam)"]
            CFG["Future live config loader (CONTROL_PLANE_HA_READ_TOKEN_FILE path only; raw env tokens refused)"]
            BOX["Opaque HomeAssistantCredentialBox (private #token slot, redacts logs/JSON/inspect)"]
            ROCLIENT["ReadOnlyHomeAssistantClient (closed 7-command allowlist: auth, ping, get_states, state_changed, 3 registries)"]
            ACTGW["Future action-gateway (ADR-0008 bound approval + ADR-0005 safety policy; extractable to dedicated process)"]
        end

        HA["Home Assistant B6 (/api/websocket on local Pi network)"]
        RUN["B4 runner sandboxes and services/runner-control"]
    end

    WEB["apps/web (Next.js frontend)"]
    WORK["services/workers/* (Python and specialist workers)"]
    EXT["VPS database and OKF knowledge/"]

    OP -->|"store and fetch LLAT"| VAULT
    OP -->|"atomic 0400 install over Tailscale SSH or local LAN"| FILE
    FILE -->|"read-only mount"| CFG
    CFG -->|"load path"| BOX
    BOX -->|"WS auth handshake only"| ROCLIENT
    ROCLIENT -->|"7-command read-only allowlist (svc_platform_ha_read, local_only: true)"| HA

    ACTFILE -.->|"future Issue #21 only"| ACTGW
    ACTGW -.->|"verified bound approval (svc_platform_ha_actuate, local_only: true)"| HA

    RUN -.->|"BLOCKED: no secret mount, no HA token, must re-enter via B3"| HA
    WEB -.->|"BLOCKED: no HA token, no direct B6 path"| HA
    WORK -.->|"BLOCKED: no HA token, off household control path"| HA
    VAULT -.->|"BLOCKED at runtime: zero OP_SERVICE_ACCOUNT_TOKEN or BWS_ACCESS_TOKEN on Pi"| CP
    EXT -.->|"BLOCKED: no HA credential stored in VPS DB or OKF"| FILE
```

### 4. Process-level credential isolation analysis ([ADR-0004](ADR-0004-treat-agents-as-clients.md) & [ADR-0012 §5](ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md))

Because a **copied** `svc_platform_ha_read` LLAT carries full HA entity-control authority (§1.3), [ADR-0004](ADR-0004-treat-agents-as-clients.md)'s requirement that the Home Assistant credential holder have *"the narrowest possible surface"* forces an explicit decision on **process-level isolation** — not merely TypeScript module boundaries. TypeScript's `#token` private field prevents accidental logging and serialization leaks, **not** an arbitrary memory-read or remote-code-execution exploit inside the same Node.js process.

We evaluate the two smallest practical process topologies compatible with the Raspberry Pi 5 (8 GB RAM) and [ADR-0012 §5](ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md):

| Dimension | Option P1 — Single-process `services/control-plane` (Slice 1 baseline) | Option P2 — Dedicated minimal B6 credential-holding process/container (`ha-read-bridge` / standalone `action-gateway`) |
|---|---|---|
| **Process / UID ownership of `/run/secrets/ha_*`** | `services/control-plane` (unprivileged UID) mounts `/run/secrets/ha_read_token` (`0400`) and shares one Node.js address space between HTTP/Fastify ingress parsing and `src/home-assistant/`. | A minimal dedicated container/process under its **own distinct Linux UID** holds the `0400` secret file exclusively; `services/control-plane` has **zero** filesystem mount and **zero** memory access to the HA token. |
| **Attack surface co-resident with `#token`** | Fastify HTTP parser, NestJS DI/routing, Zod contract parsing, topology resolver, authorization port, and `ReadOnlyHomeAssistantClient`. | Only the tiny read-only WS client (`~1,000` LoC in `src/home-assistant/`) — or for Issue #21, only the `action-gateway` bound-approval verifier + HA WS dispatcher. |
| **Effect of an HTTP-layer RCE / memory read in `control-plane`** | Attacker can read `#token` from heap memory and obtain raw `system-users` entity-control authority directly against HA until revoked. | Attacker **cannot** read the HA token from memory or disk; attacker can only invoke the narrow read-only internal IPC contract (no `call_service` endpoint exists on the bridge, and future `action-gateway` still requires a valid L6-signed [ADR-0008 §3](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md) bound approval). |
| **Pi 5 resource & operational cost** | **0 extra RAM**, 0 extra container, 0 internal IPC protocol to authenticate and monitor. | **~45–90 MB RSS** per additional minimal Node 24 container on the 8 GB Pi 5, plus an authenticated internal Unix-domain-socket / loopback contract (`trust-boundaries.md`: IPC socket reachability alone is not authority), health probe, and extra container lifecycle. |
| **Alignment with ADR-0012 §5** | Matches ADR-0012 §5's initial modular monolith inside `services/control-plane` with extraction-ready module seams. | Exercises ADR-0012 §5's planned deployment extraction along the existing `HouseholdStateBoundaryPort` / `action-gateway` seam without rewriting domain contracts. |

**Selected posture and mandatory extraction triggers:**

1. **Slice 1 initial posture — Option P1 (single-process `services/control-plane`, extraction-ready):** For the initial read-only household state milestone (no actuation, narrow Zod-validated read routes, local Path B first, strict `HouseholdStateBoundaryPort` seam), keeping `src/home-assistant/` inside unprivileged `services/control-plane` is the smallest practical starting topology consistent with [ADR-0012 §5](ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md). It avoids introducing a premature internal IPC protocol while `services/control-plane`'s HTTP surface remains minimal and strictly validated, and preserves the clean port boundary needed to extract without rewriting contracts.
2. **Mandatory triggers for Option P2 (extracting the HA credential holder into its own dedicated OS process/container):** Process-level extraction MUST be evaluated and enacted **before crossing any of the following security thresholds**:
   - **Trigger 1 — Physical actuation (Issue #21 / `svc_platform_ha_actuate`):** Before provisioning any actuation credential, extract `action-gateway` into a dedicated process/container under its own Linux UID holding `/run/secrets/ha_actuate_token` exclusively, verifying L6-signed [ADR-0008 §3](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md) bound approvals across the process boundary so a compromise of `control-plane`'s HTTP/orchestration layer cannot steal the actuation LLAT or bypass bound-approval verification.
   - **Trigger 2 — Public/remote Path A ingress exposure:** Before exposing complex multi-route or untrusted-internet-facing ingress to `services/control-plane` while `svc_platform_ha_read` still holds HA `system-users` entity-control authority, extract the read-only adapter into a minimal dedicated `ha-read-bridge` process/container under a distinct UID so HTTP parsing never shares address space with the HA token.
   - **Trigger 3 — Attack-surface growth in `services/control-plane`:** Before adding higher-risk parsers (untrusted webhooks, third-party protocol handlers, or complex media/payload processing) into `services/control-plane`.
3. **No change to external contracts or HA identities:** Moving from Option P1 to Option P2 is a deployment-boundary tightening along `HouseholdStateBoundaryPort` and `action-gateway`; neither the 7-command allowlist, the `0400` file contract, nor operator vault custody (**1Password** primary / optional `bws`) changes.

### 5. Strict prohibition on B4 runner/agent, `apps/web`, and `services/workers/*` access

No component outside the single B6 mediation boundary may mount, read, transmit, or cache any Home Assistant credential:

| Component / surface | Home Assistant secret access | Direct B6 connectivity | Governing enforcement |
|---|---|---|---|
| `services/control-plane/src/home-assistant/` (Slice 1; extractable to `ha-read-bridge` per §4) | Future live read-only `/run/secrets/ha_read_token` (`0400`) via `HomeAssistantCredentialBox` | `/api/websocket` only, closed 7-command read-only allowlist | Compile-time `ReadOnlyHaOutboundMessage` + runtime/wire guards + `architecture.test.ts` (PR #160) |
| Future `action-gateway` (Issue #21, dedicated extraction per §4) | Separate `/run/secrets/ha_actuate_token` (`0400`) | `/api/websocket` actuation gated by ADR-0008 §3 + ADR-0005 | Bound-approval verifier + deterministic safety policy + separate HA identity + distinct OS UID |
| `services/runner-control/` (Pi & coding host) | **PROHIBITED** | **PROHIBITED** | [ADR-0004](ADR-0004-treat-agents-as-clients.md), [ADR-0020](ADR-0020-place-runner-control-by-workload-class.md), future Compose/profile CI checks |
| B4 agent runner sandboxes (household & coding) | **PROHIBITED** | **PROHIBITED** — must re-enter as clients at B3 | `trust-boundaries.md` B4 default-deny egress + no ambient secrets + L9 containment |
| `apps/web/` (Next.js frontend) | **PROHIBITED** | **PROHIBITED** — calls governed B3 API only | `architecture.test.ts` (PR #160) + workspace import check + zero HA client dependencies |
| `services/workers/*` (incl. `python-inference`) | **PROHIBITED** | **PROHIBITED** | [ADR-0012 §5–§6](ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md) + workspace boundary tests |
| VPS Postgres/TimescaleDB, OKF `knowledge/`, Git, container images | **PROHIBITED** | N/A | `scripts/validate-scaffold.sh`, `scripts/scan-secrets.sh`, [ADR-0010](ADR-0010-use-okf-for-portable-knowledge-only.md), [ADR-0016](ADR-0016-hybrid-admission-assurance-for-prohibited-content.md) |

### 6. Operational credential lifecycle

#### 6.1 Rotation (zero-downtime overlap workflow)

Home Assistant's Profile UI defaults LLAT lifespans to 10 years, which is operationally unacceptable as a rotation cadence. This ADR mandates a **90-day recommended rotation cadence (180-day hard ceiling)**, plus immediate rotation on any suspected exposure or operator change. When operator automation uses the `auth/long_lived_access_token` WebSocket command (`homeassistant/components/auth/__init__.py:637-666`), it SHOULD request a bounded `lifespan` of **180 days** so an unrotated token hard-expires rather than persisting for a decade.

Standard zero-downtime overlap sequence:

1. **Mint replacement LLAT:** Sign into Home Assistant as `svc_platform_ha_read` (local LAN only) and create a new LLAT with a traceable label (`platform-ha-read-YYYY-MM`).
2. **Record in vault of record:** Save the new token and metadata (HA refresh-token ID, issue timestamp, due date) in the operator credential vault (**1Password** primary; optional Bitwarden Secrets Manager `bws`), keeping the outgoing token ID recorded until step 5 completes.
3. **Atomic `0400` swap on Pi:** Operator writes the new token to a sibling temporary file on the same `noswap` `tmpfs` (`/run/secure-home/secrets`) with mode `0400` and the `secure-home` service UID/GID, calls `sync`, and atomically `rename(2)`s it over `/run/secure-home/secrets/ha_read_token`, then performs a controlled container recreate/restart so the single-file Compose bind mount picks up the new inode.
4. **Controlled reload & verification:** Restart or signal the credential-holding service so a fresh `HomeAssistantCredentialBox` is loaded and the WS session reconnects. Confirm `auth_ok`, `/ready` reporting `home-assistant-auth` healthy, initial `get_states` hydration, and live `state_changed` event receipt.
5. **Revoke superseded LLAT:** Delete the outgoing LLAT in Home Assistant (`auth/delete_refresh_token` or **User profile → Security**). Verify `svc_platform_ha_read` shows only the newly active token.
6. **Audit record:** Record the rotation event (correlation ID, operator, HA service identity, token label, completion time — never raw token bytes).

#### 6.2 Revocation and observable `home-assistant-auth` degraded posture

Deleting an LLAT in Home Assistant triggers `AuthManager.async_remove_refresh_token` (`homeassistant/auth/__init__.py:559-565`) → `conn.async_auth_revoked` (`homeassistant/components/websocket_api/connection.py:148-163`), immediately dropping the active WebSocket connection; any reconnect attempt immediately receives `auth_invalid`.

In merged PR #160, `ReadOnlyHomeAssistantClient` already transitions to terminal `auth_failed` on `auth_invalid` and halts automatic reconnect loops (preventing tight retry storms and avoiding HA HTTP IP-ban lockouts under `ip_ban_enabled`). When wired into live `services/control-plane` bootstrap (future Issue #15), `control-plane` MUST additionally obey [ADR-0009 §6](ADR-0009-define-degraded-mode-and-offline-authorization.md) ("Degraded mode is observable; silent degradation is prohibited"):

1. **Explicit degraded surface:** Map `ReadOnlyHomeAssistantClient`'s `auth_failed` state into boundary health explicitly naming **`home-assistant-auth`** in `/ready` (`HTTP 503`), structured logs, and audit events — never hiding an auth rejection behind generic transport errors.
2. **Fail-closed state reads:** `HouseholdStateBoundaryPort` MUST return explicit `unavailable` citing `home-assistant-auth` rather than fabricating device state or presenting stale cached snapshots as `fresh`.
3. **No reconnect storm on `auth_invalid`:** Preserve PR #160's fail-closed halt on `auth_invalid` (no infinite tight reconnect loop; any automated re-check after credential-file rotation uses explicit controlled reload/restart or a strictly capped circuit-breaker interval such as ≥ 300 s so Home Assistant's HTTP IP ban is never tripped).
4. **No silent fallback:** Never fall back to another token, stored password, or unauthenticated endpoint.
5. **Verified recovery before clearing:** Clear `home-assistant-auth` degraded status only after a fresh `auth_ok` handshake **and** completed initial `get_states` + `subscribe_events` (`state_changed`) resynchronization ([`docs/architecture/degraded-mode.md`](../architecture/degraded-mode.md) Recovery rule 4).

#### 6.3 Compromise and recovery flow

```mermaid
flowchart TD
    DET["Detect suspected compromise or auth anomaly"]
    REV["Revoke LLAT in Home Assistant immediately (delete refresh token; deactivate user if password suspect)"]
    DROP["HA async_auth_revoked drops active WebSocket immediately; reconnects return auth_invalid"]
    DEG["control-plane transitions to auth_failed and explicit home-assistant-auth degraded state (503 /ready, no retry storm, loud audit)"]
    CONTAIN["Contain root cause (audit Pi host, processes, HA logbook for svc_platform_ha_read context.user_id)"]
    MINT["Mint replacement LLAT on svc_platform_ha_read (or fresh service user if account compromised)"]
    VAULT["Update operator vault of record (1Password primary; optional bws)"]
    SWAP["Atomic 0400 file swap on Pi (/run/secure-home/secrets/ha_read_token via noswap tmpfs temp + rename)"]
    RELOAD["Controlled reload of credential-holding service into fresh HomeAssistantCredentialBox"]
    VERIFY{"Verified auth_ok, get_states, and state_changed sync?"}
    CLEAR["Clear home-assistant-auth degraded indicator and resume healthy /ready"]
    HOLD["Remain fail-closed in home-assistant-auth degraded state; alert operator"]
    AUDIT["Complete post-incident audit review and confirm zero old tokens remain active in HA"]

    DET --> REV --> DROP --> DEG --> CONTAIN --> MINT --> VAULT --> SWAP --> RELOAD --> VERIFY
    VERIFY -->|"yes"| CLEAR --> AUDIT
    VERIFY -->|"no"| HOLD --> CONTAIN
```

#### 6.4 Compromise containment and blast-radius analysis

| Threat scenario | Realistic blast radius | Primary containment & forensics |
|---|---|---|
| **1. Host-file compromise** (`/run/secrets/ha_read_token` read by root or same-UID Pi process) | Attacker obtains a copy of `svc_platform_ha_read`'s LLAT. **Explicit residual risk (§1.3):** because HA `system-users` carries `USER_POLICY = {CAT_ENTITIES: True}`, an attacker on a local IP can send raw `call_service` frames directly to HA, exercising full entity actuation until revoked. Attacker still has **zero** HA admin/owner authority (`@require_admin` endpoints blocked) and **zero** remote-IP reuse (`local_only: true`). | Pi root/host compromise is the inherent local-first ceiling already accepted in [`local-remote-routing.md`](../architecture/local-remote-routing.md) and [ADR-0020](ADR-0020-place-runner-control-by-workload-class.md). Revoking the LLAT kills active WS sessions immediately (`async_auth_revoked`); HA's logbook and event contexts attribute every call to `svc_platform_ha_read`'s distinct `user_id` for forensics. Rebuild Pi if root compromised. |
| **2. Process memory scrape** (`control-plane` RCE / heap dump) | **Under Slice 1 Option P1:** exposes `#token` inside `HomeAssistantCredentialBox`, granting the same local `system-users` entity-control capability as a copied token until revoked. Zero HA admin/owner credentials, zero `OP_SERVICE_ACCOUNT_TOKEN` / `BWS_ACCESS_TOKEN`, and zero actuation token (absent in Slice 1). **Under Option P2 (§4):** HTTP/API compromise in `control-plane` obtains **zero** HA token because the credential lives in a separate UID/process. | Immediate HA LLAT revocation terminates the session; `local_only: true` blocks remote replay; distinct service user ID isolates audit trail without disrupting household humans. Extracting per §4 Triggers 1–3 eliminates HTTP-to-token memory co-residency. |
| **3. HA server echo / WS error / structured log leakage** | Without redaction, handshake errors or serialized config could print the bearer token into logs, Problem Details responses, or audit stores. | Already mitigated offline in PR #160 by `HomeAssistantCredentialBox` (`#token`, `REDACTED_VALUE` redaction), `sanitizeHomeAssistantText`, `@secure-home/logging` key redaction, and never logging outbound `auth` frames; reinforced by RFC 9457 error sanitization. If leaked externally, single-token revocation limits blast radius. |
| **4. B4 runner sandbox escape** (or `services/runner-control` / coding host compromise) | **Zero direct HA credential access.** B4 sandboxes and `services/runner-control` receive no `/run/secrets/ha_*` mount and no HA config; under [ADR-0020](ADR-0020-place-runner-control-by-workload-class.md), coding runs do not even execute on the Pi. Any household API call must cross B3 as an authenticated, authorized, safety-policy-checked client ([ADR-0004](ADR-0004-treat-agents-as-clients.md)). | Separate container filesystem, non-root UID, default-deny egress, and zero secret mount stop lateral credential theft. Only a full Pi kernel/container-daemon escape escalates to scenario 1. |
| **5. Backup / Git / image / VPS / OKF knowledge leak** | **Zero credential exposure by construction** if storage prohibitions hold: no HA token exists in Git, container layers, `.env`, VPS Postgres/TimescaleDB, or OKF `knowledge/`. | Mechanically guarded by `scripts/validate-scaffold.sh`, `scripts/scan-secrets.sh`, and [ADR-0016](ADR-0016-hybrid-admission-assurance-for-prohibited-content.md) prohibited-content admission assurance. Vault records remain encrypted in **1Password** (or optional Bitwarden Secrets Manager), separate from Pi/VPS data backups. |

#### 6.5 Backup, rebuild, and offline recovery

- **Forbidden custody locations:** Home Assistant credentials MUST NEVER be committed to Git, baked into Docker images, embedded in `.env` files, replicated to VPS PostgreSQL/TimescaleDB, or placed in OKF `knowledge/` modules ([ADR-0010](ADR-0010-use-okf-for-portable-knowledge-only.md), [ADR-0015](ADR-0015-adopt-okf-v0-2-as-source-representation-only.md), [ADR-0016](ADR-0016-hybrid-admission-assurance-for-prohibited-content.md)).
- **Online Pi rebuild:** After re-bootstrapping the Pi ([`docs/operations/pi-bootstrap.md`](../operations/pi-bootstrap.md) and [`docs/operations/pi-deployment-baseline.md`](../operations/pi-deployment-baseline.md)), the operator retrieves the current LLAT from **1Password** (`op read --no-newline`, primary) or optional Bitwarden Secrets Manager (`bws`) and atomically installs `/run/secure-home/secrets/ha_read_token` (`0400` in `noswap` `tmpfs`).
- **Offline Pi rebuild or emergency recovery (WAN down):** Because neither **1Password** nor optional `bws` is ever a Pi runtime dependency, an operator on the home LAN can sign directly into Pi-local Home Assistant, mint a fresh LLAT under `svc_platform_ha_read`, atomically install `/run/secure-home/secrets/ha_read_token` (`0400` in `noswap` `tmpfs`), and restart/recreate the credential-holding service to restore household operation with zero WAN connectivity — then reconcile the new token and metadata into **1Password** (or optional `bws`) once WAN returns.

### 7. Explicit migration path if Home Assistant Core adds supported fine-grained/read-only scopes

This ADR keeps the migration seam narrow. A future superseding or amending ADR SHOULD tighten the Home Assistant server-side credential scope when **all three** upstream conditions are verified on a released Home Assistant Core + Frontend pair:

1. Home Assistant exposes a **supported, UI-safe** read-only group assignment (remediating `dialog-user-detail.ts`'s silent promotion to `system-users`) **or** native **scoped / read-only Long-Lived Access Tokens**; and
2. Home Assistant enforces a **global server-side deny** on `call_service` (including non-entity domain services such as `shell_command.*`, `persistent_notification.*`, and third-party services) for read-only credentials; and
3. All required read-only WebSocket operations in the closed 7-command allowlist (`get_states`, `subscribe_events` for `state_changed`, `config/entity_registry/list_for_display`, `config/device_registry/list`, `config/area_registry/list`) remain permitted without administrator rights.

Even after such an upstream upgrade, the platform's closed 7-command compile-time and runtime protocol allowlist, `0400` `noswap` `tmpfs` file delivery, opaque `HomeAssistantCredentialBox`, process-extraction posture (§4), operator vault custody (**1Password** primary; optional `bws`), and separate `svc_platform_ha_actuate` identity remain permanent defense-in-depth controls.

---

## Consequences

### Positive

- **Zero owner/admin HA credentials anywhere in the platform**, directly fulfilling [ADR-0004](ADR-0004-treat-agents-as-clients.md) while supporting every required Slice 1 WebSocket read.
- **Honest security engineering:** Refuses to pretend HA's `system-read-only` group is UI-safe or globally enforced, states explicitly what a copied `svc_platform_ha_read` token can do in Home Assistant, and pairs that disclosure with concrete process-extraction triggers (§4) and mechanically verified compensating controls.
- **Preserves the exact narrow 7-command surface landed in PR #160:** Avoids creeping command expansion and aligns seamlessly with `ReadOnlyHomeAssistantClient`, `ReadOnlyHaOutboundMessage`, `ReadOnlyProtocolViolationError`, and `HomeAssistantCredentialBox`.
- **100% offline runtime, container restart, and reconnect:** Eliminates WAN, cloud, Keycloak, 1Password, and Bitwarden runtime dependencies from the household control path while credentials remain staged in `noswap` `tmpfs` (with explicit fail-closed operator restaging after complete Pi host cold boot / power loss per §3; [ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md), [ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md)).
- **Eliminates `process.env` and `/proc/<pid>/environ` exposure** ([`SPIKE-05`](../spikes/l6-copilot-cli/SPIKE-05-credential-isolation.md)) and prevents accidental structured-log or Problem Details leakage via `HomeAssistantCredentialBox`.
- **Clean blast-radius separation:** Read-only ingestion (`svc_platform_ha_read`) and future actuation (`svc_platform_ha_actuate`) have independent revocation lifecycles, distinct HA audit attribution, and clean process-extraction seams.

### Negative

- **Residual HA-side privilege on a copied `svc_platform_ha_read` token:** Because `system-users` holds `{CAT_ENTITIES: True}`, if an attacker compromises the Pi host or (under Slice 1 Option P1) reads `control-plane` heap memory and copies the token, Home Assistant itself will not block entity `call_service` calls from a local IP until revoked. This residual risk is accepted explicitly for Slice 1 and bounded by §4's mandatory Option P2 process-extraction triggers before actuation or public ingress.
- **Operator rotation discipline required:** Because HA UI LLATs default to 10-year validity and external vaults (`op` / `bws`) are intentionally excluded from runtime automation on the Pi, the 90-day rotation cadence depends on scheduled operator execution (or operator-side scripts requesting bounded 180-day lifespans) plus observability alerts for token age.
- **Manual operator restaging after complete Pi power loss / host cold boot:** Because `/run/secure-home/secrets/ha_read_token` lives in volatile RAM-backed `noswap` `tmpfs` and Pi storage intentionally holds zero ambient vault tokens, an unattended host power loss leaves `control-plane` cleanly fail-closed (`home-assistant-auth` degraded `/ready` `503`) until the human operator restages the credential (online from 1Password / optional `bws`, or offline over local LAN); unattended post-power-loss auto-recovery is deferred to a future ADR (§3).
- **Two dedicated HA service accounts once Issue #21 lands (and dedicated process extraction under §4 Triggers 1–3):** Maintaining separate `svc_platform_ha_read` and `svc_platform_ha_actuate` accounts — and later operating a dedicated credential-holding container on the Pi 5 — adds modest operational overhead in exchange for clean blast-radius isolation.

### Neutral

- Changes no accepted ADR, no existing Zod contract, and no default bootstrap shell behavior (`UnconfiguredHouseholdStateBoundary` stays active) while `Proposed`.
- Builds directly on the offline `services/control-plane/src/home-assistant/` module merged in PR #160 without widening its 7-command allowlist.

---

## Alternatives considered

1. **Home Assistant owner or `system-admin` Long-Lived Access Token.**
   - *Rejected:* Directly violates [ADR-0004](ADR-0004-treat-agents-as-clients.md). Grants full configuration, user-management, and unrestricted event-bus access when verified `2026.12.3` source proves zero admin endpoints are needed for Slice 1 reads or future entity actuation.
2. **Assigning `system-read-only` via unsupported `.storage/auth` manual editing or internal `config/auth/create` WS API.**
   - *Rejected as a primary control on verified source evidence:* First, `home-assistant/frontend` @ `20261125.7` (`src/data/user.ts:14`, `dialog-add-user.ts:326`) provides no supported UI assignment, and `dialog-user-detail.ts:66,326-328` **silently overwrites `group_ids` back to `["system-users"]`** on any later UI save — creating a hidden privilege-escalation trap. Second, `home-assistant/core` @ `2026.12.3` (`core.py:2953-3070`, `commands.py:346-374`) performs no global non-read-only check on `call_service`, leaving non-entity services (`shell_command.*`, `persistent_notification.*`, `script.reload`, custom domain services) callable. Depending on it would manufacture false assurance.
3. **Always deploying a separate credential-holding sidecar process from day one of Slice 1 (mandatory Option P2 immediately).**
   - *Deferred to explicit triggers (§4):* While Option P2 eliminates HTTP-to-token memory co-residency, introducing a second Pi container and authenticated internal IPC protocol before Slice 1 even exposes remote Path A ingress or physical actuation adds operational and memory overhead prematurely. Keeping `HouseholdStateBoundaryPort` extraction-ready and requiring Option P2 before Issue #21 actuation, public Path A ingress, or complex parser expansion captures the security boundary when the risk justifies it.
4. **Keycloak / OIDC authentication at B6 (Home Assistant boundary).**
   - *Rejected:* Home Assistant Core has no native OIDC bearer-token validator on `/api/websocket`. Third-party custom OIDC auth providers widen the HA attack surface, bind local B6 device access to external L3 IdP availability and token expiry (violating [ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md) and [ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md)), and conflate B3 caller identity with B6 substrate authentication.
5. **Tokenless `trusted_networks` auth provider (`homeassistant/auth/providers/trusted_networks.py`).**
   - *Rejected on both technical and security grounds:* Technically, `trusted_networks` only simplifies the interactive login flow (`allow_bypass_login`) to mint ordinary OAuth/refresh tokens — it does not authenticate raw WebSocket or REST API calls without a bearer token. Architecturally, granting access by source IP/subnet directly violates [`docs/architecture/trust-boundaries.md`](../architecture/trust-boundaries.md) ("A Docker network is not authority. Co-location on the Pi is not authority.") on a single-host Pi.
6. **Per-session login flow exchanging a stored HA username/password at `control-plane` startup.**
   - *Rejected:* Storing the HA service user's password on the Pi places a higher-value credential (able to mint unlimited refresh tokens) onto the runtime host, relies on scraping/emulating HA's interactive login-flow API, and achieves zero narrower authorization scope than a single revocable LLAT.
7. **Runtime external-vault (`op` / `bws`) fetch by `services/control-plane`.**
   - *Rejected:* Creates a hard WAN/cloud boot dependency on the Pi (violating [ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md) and [ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md)) and places a vault service-account credential (`OP_SERVICE_ACCOUNT_TOKEN` or `BWS_ACCESS_TOKEN`) onto the household runtime host.
8. **Environment-variable token delivery (`CONTROL_PLANE_HA_READ_TOKEN` in `process.env` / `.env`).**
   - *Rejected:* Directly contradicted by [`SPIKE-05`](../spikes/l6-copilot-cli/SPIKE-05-credential-isolation.md)'s `/proc/<pid>/environ` same-user observability finding (cataloged as `E3` in [ADR-0020](ADR-0020-place-runner-control-by-workload-class.md)): environment variables are readable via `/proc/<pid>/environ`, visible in container inspect metadata, inherited by subprocesses, and prone to accidental config serialization leaks.
9. **Single shared HA service user for both read-only ingestion and future actuation.**
   - *Rejected:* Couples incident blast radius and availability. Emergency revocation of actuation authority would blind read-only household state visibility, and read-only ingestion code would needlessly share credentials with actuation paths.
10. **Separate HA users per capability class (locks, garage, climate, lights).**
    - *Rejected:* Because Home Assistant `system-users` grants identical `{CAT_ENTITIES: True}` permissions to every non-admin account, multiplying accounts yields zero server-side isolation today while multiplying operational rotation overhead. The two-identity split (`svc_platform_ha_read` vs. `svc_platform_ha_actuate`) aligns with the real architectural boundary (`control-plane` ingestion vs. extraction-ready `action-gateway`).

---

## Security implications

- **Clear separation of B3 vs. B6 trust boundaries:** Keycloak and OpenFGA ([ADR-0004](ADR-0004-treat-agents-as-clients.md), [ADR-0008](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md)) remain the sole caller-identity and relationship-authorization authorities at B3/B5; deterministic safety policy ([ADR-0005](ADR-0005-separate-capability-authorization-and-safety.md)) remains the sole operational envelope; Home Assistant remains strictly a B6 device substrate.
- **Explicit residual authority of a copied credential:** Because HA `system-users` grants `{CAT_ENTITIES: True}`, any exfiltrated copy of `svc_platform_ha_read`'s LLAT retains HA-side `call_service` entity-control authority from a local IP until revoked. The 7-command protocol allowlist prevents `control-plane` from misbehaving; OS `0400` permissions, opaque memory custody, `local_only: true`, zero admin rights, and §4's process-extraction triggers bound exfiltration risk; instant HA revocation (`async_auth_revoked`) and distinct `svc_platform_ha_read` attribution bound recovery and forensics.
- **No silent privilege drift:** Rejecting `.storage/auth` / `system-read-only` reliance prevents an administrator's routine UI edit from silently widening permissions without anyone noticing.
- **No actuation before Issue #21 & ADR-0008 §3:** Slice 1 introduces zero actuation credentials and preserves the narrow 7-command read-only surface merged in PR #160; future `svc_platform_ha_actuate` dispatch requires verified bound approvals, deterministic safety policy, and §4 process-level extraction.

---

## Availability implications

- **100% offline local-first operation and container restarts (with explicit fail-closed cold-boot posture):** While the `0400` secret file is staged locally on the Pi (`noswap` `tmpfs` `/run/secure-home/secrets/ha_read_token`) and Home Assistant validates HS256 LLAT JWTs locally without external calls, `services/control-plane` operates and restarts cleanly across WAN, shared-edge, VPS, Keycloak, 1Password, and Bitwarden outages. After a complete Pi power loss or host cold boot, RAM-backed `noswap` `tmpfs` mounts empty by design and `services/control-plane` fails closed loudly (`home-assistant-auth` degraded `/ready` `HTTP 503` and `unavailable` household state) until the operator restages `/run/secure-home/secrets/ha_read_token` (online from 1Password / optional `bws`, or offline over local LAN); unattended post-power-loss auto-recovery requires a separate future ADR (§3).
- **Zero-downtime rotation:** Overlap issuance allows replacing `/run/secure-home/secrets/ha_read_token` and confirming healthy reconnection after container recreate/reload before revoking the outgoing token.
- **Safe failure on revocation:** Immediate WS teardown triggers PR #160's `auth_failed` fail-closed state (no tight retry loop), surfaced explicitly as `home-assistant-auth` degraded `/ready` (`HTTP 503`), avoiding accidental Home Assistant IP bans against `control-plane`.
- **Offline Pi rebuild resilience:** Operators on the home LAN can restore connectivity during a WAN outage by minting a fresh local LLAT and reconciling **1Password** (or optional `bws`) after WAN recovery.
- **Observability preserved during actuation incidents:** Splitting `svc_platform_ha_read` and `svc_platform_ha_actuate` allows revoking actuation without interrupting household telemetry and state visibility.

---

## Validation and follow-up obligations

None of the future obligations below are implemented by this `Proposed` ADR. Items already implemented offline on `main` (PR #160, governed read-only APIs, Stage A `deploy/home-assistant/`, and `deploy/pi/` `noswap` `tmpfs` baseline) are noted explicitly so reviewers can verify what exists versus what remains gated on U10 acceptance and Stage B task-contract authorization:

### Acceptance reconciliation checklist (in the accepting change ONLY — never before)

- **O1 — Governed acceptance transition:** Execute acceptance strictly through the live [ADR-0021](ADR-0021-establish-machine-readable-governance-state.md) / [ADR-0023](ADR-0023-separate-governance-decision-dates-from-git-commit-timestamps.md) governance registry (`governance/state.json`), computing `reviewedIdentity` and `transitionDigest` against live `main` and verifying with `node scripts/check-governance-state.mjs --json` and `node scripts/check-governance-history.mjs`. **Never** reuse the permanently expired [ADR-0024](ADR-0024-permit-one-atomic-pre-registry-governance-acceptance-bridge.md) pre-registry acceptance bridge. Until accepted, [U10](../architecture/unresolved-decisions.md#u10) remains open, `UnconfiguredHouseholdStateBoundary` remains default, and no live Stage B HA wiring or credential may be provisioned.
- **O2 — Canonical registry transition, projection regeneration, and structural index reconciliation (at acceptance):** Transition `ADR-0025` (`Proposed` → `Accepted`) with the verified owner acceptance envelope in [`governance/state.json`](../../governance/state.json) (resolving [U10](../architecture/unresolved-decisions.md#u10) automatically through the registry's `resolves: ["U10"]` declaration); regenerate all deterministic governance projections (`governance/STATE.md`, the generated `decision-lifecycle` region in [`docs/decisions/INDEX.md`](INDEX.md), and the generated `question-summary` + `resolution-banners` regions in [`docs/architecture/unresolved-decisions.md`](../architecture/unresolved-decisions.md)) via `node scripts/render-governance-state.mjs --write` (verifying `node scripts/render-governance-state.mjs --check` exits `0`, never hand-editing generated regions); and apply structural navigation updates only in [`docs/decisions/INDEX.md`](INDEX.md) (move `[ADR-0025]` from *Under review* to *Implementation decisions* and strip the `Proposed` qualifier from any *Which ADRs apply* row) **without** adding a `### ADR-0025 acceptance record` heading and **without** modifying any immutable pre-registry historical acceptance record section ([ADR-0021](ADR-0021-establish-machine-readable-governance-state.md) / `ADV-G54`).

### Post-acceptance implementation and verification obligations

1. **Preserve PR #160 offline protocol & redaction guarantees (already merged; regression-guarded):** Keep the closed 7-command `ReadOnlyHaOutboundMessage` union, runtime/wire guards (`assertReadOnlyOutboundMessage`, `assertReadOnlyOutboundFrame`, `ReadOnlyProtocolViolationError`), `HomeAssistantCredentialBox` redaction, and `services/control-plane/src/architecture.test.ts` invariants intact — **without widening the 7-command allowlist** in Slice 1.
2. **Future live file-loader & config conformance tests (`services/control-plane`, Issue #15):** Prove a file-backed `HomeAssistantTokenProvider` loads `CONTROL_PLANE_HA_READ_TOKEN_FILE` from a `0400` file into a fresh `HomeAssistantCredentialBox`, rejects missing/empty files, rejects group/world-readable modes (`(mode & 0o077) !== 0`) in production, and **explicitly refuses** any raw token environment variable (`CONTROL_PLANE_HA_READ_TOKEN`, `HA_TOKEN`, `HASS_TOKEN`) in `parseControlPlaneConfig()`.
3. **Future live redaction, audit, and degraded-mode conformance tests (Issue #15):** Using a local synthetic WebSocket fixture (`fake-server.ts`, never a live Home Assistant instance in CI), prove token bytes never appear in Winston logs, RFC 9457 Problem Details error bodies, `/health`, `/ready`, or audit records; prove runtime `ReadOnlyProtocolViolationError` attempts emit an alarming security audit event; and prove `auth_invalid` / sudden revocation close map `auth_failed` to explicit `home-assistant-auth` degraded `/ready` (`HTTP 503`), `HouseholdStateBoundaryPort` `unavailable` citing `home-assistant-auth`, zero tight reconnect loops, and recovery clearing only after verified `auth_ok` + initial state/event resync.
4. **Extend repository boundary & confinement checks (Issue #15):** Extend [`services/control-plane/src/architecture.test.ts`](../../services/control-plane/src/architecture.test.ts), [`scripts/check-source-imports.mjs`](../../scripts/check-source-imports.mjs), and future Stage B `deploy/compose/` CI checks beyond `packages/` and `apps/` to fail if `services/runner-control`, B4 execution profiles, `services/workers/*`, or non-HA modules import `src/home-assistant/`, mount `/run/secrets/ha_*`, or reference `OP_SERVICE_ACCOUNT_TOKEN` / `BWS_ACCESS_TOKEN`.
5. **Operator runbooks (`docs/operations/`, Issue #15):** Under the authorized Stage B task contract, align and finalize operator runbooks (building on [`docs/operations/pi-deployment-baseline.md`](../operations/pi-deployment-baseline.md) §5) covering initial `svc_platform_ha_read` UI setup, **1Password** primary custody (with optional Bitwarden `bws` and offline local LAN minting) and atomic `0400` `noswap` `tmpfs` Pi installation (`/run/secure-home/secrets/ha_read_token`), 90-day zero-downtime overlap rotation, emergency revocation, and offline LAN rebuild recovery.
6. **Future Issue #21 (`action-gateway`) & §4 Option P2 process-extraction gate:** Require a separate `svc_platform_ha_actuate` identity (`CONTROL_PLANE_HA_ACTUATE_TOKEN_FILE` → `/run/secrets/ha_actuate_token`), [ADR-0008 §3](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md) bound-approval verification, [ADR-0005](ADR-0005-separate-capability-authorization-and-safety.md) safety policy, and §4 Option P2 process-level extraction before any physical actuation code is merged or any §4 extraction trigger is crossed.
7. **Promotion determination ([ADR-0014](ADR-0014-promote-durable-lessons-into-canonical-architecture-and-portable-knowledge.md)):** The Home Assistant credential strategy, verified HA Core RBAC findings, residual copied-token risk, and §4 process-isolation criteria are durable architectural truth whose single canonical home is this ADR. Human operational steps belong in `docs/operations/` once authorized. No `knowledge/` projection is authorized while this ADR is `Proposed`, and secret material is permanently prohibited from `knowledge/` ([ADR-0010](ADR-0010-use-okf-for-portable-knowledge-only.md), [ADR-0016](ADR-0016-hybrid-admission-assurance-for-prohibited-content.md)).

---

## Links

### Authoritative Home Assistant Core, Frontend, and Documentation Sources

- `home-assistant/core` @ `2026.12.3` — [`homeassistant/auth/const.py`](https://github.com/home-assistant/core/blob/2026.12.3/homeassistant/auth/const.py) (system group ID constants `GROUP_ID_ADMIN`, `GROUP_ID_USER`, `GROUP_ID_READ_ONLY`)
- `home-assistant/core` @ `2026.12.3` — [`homeassistant/auth/permissions/system_policies.py`](https://github.com/home-assistant/core/blob/2026.12.3/homeassistant/auth/permissions/system_policies.py) (`ADMIN_POLICY`, `USER_POLICY = {CAT_ENTITIES: True}`, `READ_ONLY_POLICY`)
- `home-assistant/core` @ `2026.12.3` — [`homeassistant/auth/auth_store.py`](https://github.com/home-assistant/core/blob/2026.12.3/homeassistant/auth/auth_store.py) (`_system_read_only_group`, `async_create_user`, `async_update_user`)
- `home-assistant/core` @ `2026.12.3` — [`homeassistant/auth/__init__.py`](https://github.com/home-assistant/core/blob/2026.12.3/homeassistant/auth/__init__.py) (`async_remove_refresh_token` revoke callbacks, HS256 offline `async_validate_access_token`, `system_generated` LLAT restriction)
- `home-assistant/core` @ `2026.12.3` — [`homeassistant/components/auth/__init__.py`](https://github.com/home-assistant/core/blob/2026.12.3/homeassistant/components/auth/__init__.py) (`auth/long_lived_access_token`, `auth/delete_refresh_token`)
- `home-assistant/core` @ `2026.12.3` — [`homeassistant/components/config/auth.py`](https://github.com/home-assistant/core/blob/2026.12.3/homeassistant/components/config/auth.py) (`config/auth/create`, `config/auth/update`)
- `home-assistant/core` @ `2026.12.3` — [`homeassistant/components/websocket_api/commands.py`](https://github.com/home-assistant/core/blob/2026.12.3/homeassistant/components/websocket_api/commands.py) (`handle_get_states`, `handle_subscribe_events`, `handle_call_service`), [`homeassistant/auth/permissions/events.py`](https://github.com/home-assistant/core/blob/2026.12.3/homeassistant/auth/permissions/events.py) (`SUBSCRIBE_ALLOWLIST`), [`homeassistant/components/websocket_api/auth.py`](https://github.com/home-assistant/core/blob/2026.12.3/homeassistant/components/websocket_api/auth.py) and [`connection.py`](https://github.com/home-assistant/core/blob/2026.12.3/homeassistant/components/websocket_api/connection.py) (`async_auth_revoked`)
- `home-assistant/core` @ `2026.12.3` — [`homeassistant/components/config/entity_registry.py`](https://github.com/home-assistant/core/blob/2026.12.3/homeassistant/components/config/entity_registry.py), [`device_registry.py`](https://github.com/home-assistant/core/blob/2026.12.3/homeassistant/components/config/device_registry.py), [`area_registry.py`](https://github.com/home-assistant/core/blob/2026.12.3/homeassistant/components/config/area_registry.py) (non-admin read commands vs. `@require_admin` mutations)
- `home-assistant/core` @ `2026.12.3` — [`homeassistant/core.py`](https://github.com/home-assistant/core/blob/2026.12.3/homeassistant/core.py) (`ServiceRegistry.async_call`), [`homeassistant/helpers/service.py`](https://github.com/home-assistant/core/blob/2026.12.3/homeassistant/helpers/service.py) (`POLICY_CONTROL`, `verify_domain_control`), [`homeassistant/components/shell_command/services.py`](https://github.com/home-assistant/core/blob/2026.12.3/homeassistant/components/shell_command/services.py), [`homeassistant/components/persistent_notification/services.py`](https://github.com/home-assistant/core/blob/2026.12.3/homeassistant/components/persistent_notification/services.py), [`homeassistant/components/script/services.py`](https://github.com/home-assistant/core/blob/2026.12.3/homeassistant/components/script/services.py)
- `home-assistant/core` @ `2026.12.3` — [`homeassistant/components/http/auth_util.py`](https://github.com/home-assistant/core/blob/2026.12.3/homeassistant/components/http/auth_util.py) (`local_only` enforcement) and [`homeassistant/auth/providers/trusted_networks.py`](https://github.com/home-assistant/core/blob/2026.12.3/homeassistant/auth/providers/trusted_networks.py)
- `home-assistant/frontend` @ `20261125.7` — [`src/data/user.ts`](https://github.com/home-assistant/frontend/blob/20261125.7/src/data/user.ts), [`src/panels/config/users/dialog-add-user.ts`](https://github.com/home-assistant/frontend/blob/20261125.7/src/panels/config/users/dialog-add-user.ts), [`src/panels/config/users/dialog-user-detail.ts`](https://github.com/home-assistant/frontend/blob/20261125.7/src/panels/config/users/dialog-user-detail.ts) (`GROUPS` omission and silent overwrite to `system-users`)
- Official Home Assistant Documentation — [Authentication](https://www.home-assistant.io/docs/authentication/), [People and user configuration](https://www.home-assistant.io/docs/configuration/user-configuration/), [Authentication providers](https://www.home-assistant.io/docs/authentication/providers/), and [Developer Permissions](https://developers.home-assistant.io/docs/auth_permissions/)

### Repository Architecture, Implementation Baseline, and Decisions

- [Unresolved Decisions — U10](../architecture/unresolved-decisions.md#u10)
- [Trust Boundaries](../architecture/trust-boundaries.md)
- [Identity and Authorization Flow](../architecture/identity-and-authorization-flow.md)
- [Degraded Mode](../architecture/degraded-mode.md)
- [Local, Remote, and Cloud Routing](../architecture/local-remote-routing.md)
- [Raspberry Pi Bootstrap Runbook](../operations/pi-bootstrap.md)
- [Raspberry Pi Deployment, Secrets, Logging, and Recovery Baseline](../operations/pi-deployment-baseline.md)
- [`deploy/pi/run-secure-home-secrets.mount`](../../deploy/pi/run-secure-home-secrets.mount) · [`deploy/pi/docker-compose.template.yml`](../../deploy/pi/docker-compose.template.yml) · [`deploy/home-assistant/docker-compose.yml`](../../deploy/home-assistant/docker-compose.yml)
- [SPIKE-05 — Noninteractive credential injection/isolation](../spikes/l6-copilot-cli/SPIKE-05-credential-isolation.md)
- [`services/control-plane/README.md`](../../services/control-plane/README.md)
- [`services/control-plane/src/home-assistant/README.md`](../../services/control-plane/src/home-assistant/README.md) (PR #160 offline read-only baseline)
- [`services/control-plane/src/garage-api/README.md`](../../services/control-plane/src/garage-api/README.md) · [`services/control-plane/src/energy-api/README.md`](../../services/control-plane/src/energy-api/README.md)
- [Decision Index](INDEX.md)
