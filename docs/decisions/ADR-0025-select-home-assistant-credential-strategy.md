# ADR-0025: Select Home Assistant credential strategy

- **Status:** Proposed
- **Date:** 2026-12-28
- **Deciders:** @mikegtech (repository owner) — acceptance is a separate human act
- **Scope:** Home Assistant B6 credential identity, OS secret delivery, operator vault custody, mandatory protocol compensating controls, operational lifecycle (rotation, revocation, compromise recovery, offline rebuild), and strict boundary prohibitions across [`services/control-plane/`](../../services/control-plane/), [`services/runner-control/`](../../services/runner-control/), [`services/workers/`](../../services/workers/), [`apps/web/`](../../apps/web/), and [`deploy/`](../../deploy/) (Slice 1 read-only ingestion and future extraction-ready `action-gateway` actuation)
- **Decides:** [U10](../architecture/unresolved-decisions.md#u10) — Home Assistant credential strategy (GitHub issue #15). **U10 is not resolved while this ADR is `Proposed`.**
- **Governing ADRs:** [ADR-0001](ADR-0001-adopt-security-first-architecture.md), [ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md), [ADR-0004](ADR-0004-treat-agents-as-clients.md), [ADR-0005](ADR-0005-separate-capability-authorization-and-safety.md), [ADR-0008](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md), [ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md), [ADR-0012](ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md), [ADR-0014](ADR-0014-promote-durable-lessons-into-canonical-architecture-and-portable-knowledge.md), [ADR-0021](ADR-0021-establish-machine-readable-governance-state.md), [ADR-0024](ADR-0024-permit-one-atomic-pre-registry-governance-acceptance-bridge.md)
- **Supersedes:** none
- **Governance boundary:** Proposed only. Grants no implementation authority, provisions no credentials, authorizes no Home Assistant deployment, resolves no item in [`unresolved-decisions.md`](../architecture/unresolved-decisions.md), and does **not** reuse the permanently expired [ADR-0024](ADR-0024-permit-one-atomic-pre-registry-governance-acceptance-bridge.md) pre-registry bridge. Acceptance is a separate governed human transition.

---

## Context

### The question ([U10](../architecture/unresolved-decisions.md#u10))

[ADR-0004](ADR-0004-treat-agents-as-clients.md) prohibits Home Assistant long-lived owner tokens and concentrates Home Assistant credentials exclusively inside the single B6 action-mediation boundary (`services/control-plane`, extraction-ready `action-gateway` module per [ADR-0012 §5](ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md)). [ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md) and [ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md) additionally require local-first Raspberry Pi operation that boots, connects to Pi-local Home Assistant, and serves local household state across WAN, shared-edge, VPS, identity-provider, and cloud outages.

Two empirical repository constraints also bound the design:

1. **Network position is never authority** ([`docs/architecture/trust-boundaries.md`](../architecture/trust-boundaries.md)): because Home Assistant, `services/control-plane`, and household runner sandboxes co-locate on one Raspberry Pi, neither a shared Docker Compose network nor a Tailscale tailnet may authenticate B6 access.
2. **Environment variables and ambient host stores leak** ([`SPIKE-05`](../spikes/l6-copilot-cli/SPIKE-05-credential-isolation.md)): empirical testing confirmed that environment-variable values are readable from `/proc/<pid>/environ` by same-user processes during process lifetime and that host-level credential stores survive process teardown.

Before choosing a Home Assistant credential strategy, we must establish what Home Assistant Core's actual authorization and permission model enforces on current releases — specifically whether Home Assistant's built-in **`Read Only` (`system-read-only`)** group can serve as a supported, server-enforced read-only boundary for Slice 1 state and topology ingestion.

### Verified Home Assistant Core & Frontend RBAC investigation

Source code and documentation were inspected verbatim against **`home-assistant/core` @ `2026.12.3`** (released 2026-12-19), **`home-assistant/frontend` @ `20261125.7`** (released 2026-12-18), official Home Assistant user docs (`home-assistant.io/docs/authentication/`, `home-assistant.io/docs/configuration/user-configuration/`), and official developer permissions docs (`developers.home-assistant.io/docs/auth_permissions/`).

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

| WebSocket command | Core handler (`2026.12.3`) | `@require_admin`? | `system-users` | `system-read-only` | Verified behavior |
|---|---|---|---|---|---|
| `get_states` | `websocket_api/commands.py:452-491` (`handle_get_states`) | No | Allowed | Allowed | Checks `user.is_admin or user.permissions.access_all_entities(POLICY_READ)` / `check_entity(..., POLICY_READ)`. |
| `subscribe_events` (`event_type: "state_changed"`) | `websocket_api/commands.py:193-233` + `auth/permissions/events.py:30-50` | No (allowlisted) | Allowed | Allowed | Non-admin callers are limited to `SUBSCRIBE_ALLOWLIST` (which includes `EVENT_STATE_CHANGED` and registry-update events); arbitrary/wildcard subscriptions raise `Unauthorized` (`L206`). `state_changed` events pass `_forward_events_check_permissions` (`POLICY_READ`, `L174-179`). |
| `config/entity_registry/list_for_display` | `config/entity_registry.py:74-119` (`websocket_list_entities_for_display`) | No | Allowed | Allowed | Compact, short-key projection of enabled entity registry entries. Preferred minimal entity-registry read surface. |
| `config/entity_registry/list` | `config/entity_registry.py:43-68` (`websocket_list_entities`) | No (verified in `2026.12.3`) | Allowed | Allowed | Only mutating commands (`update` `L178`, `remove` `L321`, `update_settings` `L415`) carry `@require_admin`. `list_for_display` remains preferred by default; `list` is admissible without admin if disabled-entity metadata is needed for drift parity. |
| `config/device_registry/list` | `config/device_registry.py:74-101` (`websocket_list_devices`) | No | Allowed | Allowed | Only mutating commands (`update` `L150`, `remove` `L286`, `remove_config_entry` `L303`) carry `@require_admin`. |
| `config/area_registry/list` | `config/area_registry.py:23-37` (`websocket_list_areas`) | No | Allowed | Allowed | Only mutating commands (`create` `L53`, `delete` `L91`, `update` `L123`, `reorder` `L161`) carry `@require_admin`. |
| `call_service` | `websocket_api/commands.py:346-374` (`handle_call_service`) | No | **Allowed (full entity actuation)** | Entity services denied; unguarded non-entity services **allowed** | Neither group is a complete server-side read-only control without platform-side compensating enforcement. |

#### Finding 5 — Verified LLAT, revocation, and `local_only` mechanics (`2026.12.3`)

1. **Offline-verifiable JWTs:** An LLAT is a `RefreshToken` of type `TOKEN_TYPE_LONG_LIVED_ACCESS_TOKEN` verified locally by Home Assistant as an HS256 JWT against the per-token `jwt_key` (`homeassistant/auth/__init__.py:681-709`), requiring zero WAN, cloud, or Keycloak connectivity. The HA UI generates 10-year LLATs, whereas the underlying `auth/long_lived_access_token` WS command (`homeassistant/components/auth/__init__.py:637-666`) accepts an explicit integer `lifespan` in days. `system_generated` accounts cannot hold LLATs (`homeassistant/auth/__init__.py:511-514`).
2. **Immediate WebSocket teardown on revocation:** During WS authentication (`homeassistant/components/websocket_api/auth.py:120-121`), Home Assistant registers `conn.async_auth_revoked` via `hass.auth.async_register_revoke_token_callback(refresh_token.id, ...)`. Deleting the LLAT (`homeassistant/auth/__init__.py:559-565`) synchronously invokes `async_auth_revoked` (`homeassistant/components/websocket_api/connection.py:148-163`), **immediately cancelling and closing all active WebSocket connections using that token** and rejecting subsequent handshakes with `{"type": "auth_invalid", "message": "Invalid access token or password"}`.
3. **`local_only: true` enforcement:** `homeassistant/components/http/auth_util.py:15-43` (`async_user_not_allowed_do_auth`) blocks inactive accounts (`not user.is_active`), rejects Nabu Casa cloud connections (`is_cloud_connection`), and requires `is_local(ip_address(request.remote))`. This provides useful network-origin defense in depth (blocking remote abuse of a leaked token) while never substituting for authorization.

---

## Decision

Because Home Assistant Core's `system-read-only` group is **not assignable through a supported Home Assistant UI workflow**, is **silently promoted to `system-users` on any subsequent UI edit**, and **does not globally block non-entity `call_service` calls**, this ADR does **not** rely on unsupported `.storage/auth` surgery or fragile `system-read-only` assumptions as a primary security boundary.

Instead, we adopt the **smallest practical, verifiable compensating-control strategy** that honors [ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md), [ADR-0004](ADR-0004-treat-agents-as-clients.md), [ADR-0005](ADR-0005-separate-capability-authorization-and-safety.md), [ADR-0008](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md), [ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md), and [`SPIKE-05`](../spikes/l6-copilot-cli/SPIKE-05-credential-isolation.md).

### 1. Dedicated non-admin `local_only: true` service identities (read vs. future actuation)

1. **Zero HA owner or administrator tokens — ever.** No component in this repository, no deployment asset, no CI workflow, and no runtime container may ever hold a Home Assistant owner (`is_owner: true`) or administrator (`system-admin`, `is_admin: true`) credential.
2. **Slice 1 read-only identity (`svc_platform_ha_read`):**
   - Provisioned via the standard supported Home Assistant UI (**Settings → People → Users**) with:
     - `is_owner: false`
     - `is_admin: false` (`group_ids: ["system-users"]`, standard non-admin user)
     - `local_only: true` (**Local access only** enabled)
     - `is_active: true`
     - A unique, high-entropy random account password stored solely in Bitwarden Secrets Manager (never mounted on the Pi, never configured in `control-plane`).
   - Authenticates exclusively via a single dedicated Long-Lived Access Token (LLAT) minted for `svc_platform_ha_read`.
   - **Zero actuation credentials exist in Slice 1.**
   - **Explicit residual-privilege disclosure:** Because Home Assistant assigns `USER_POLICY = {CAT_ENTITIES: True}` to `system-users`, the Home Assistant server does **not** prevent a raw `svc_platform_ha_read` token from invoking `call_service`. Read-only confinement is therefore enforced by the mandatory compensating controls in §2 and strict runtime custody in §3 — never by claiming Home Assistant RBAC guarantees read-only isolation.
3. **Future actuation identity (`svc_platform_ha_actuate`) — reserved strictly for Issue #21:**
   - Future physical device actuation MUST use a **separate** dedicated non-admin `local_only: true` HA service user (`svc_platform_ha_actuate`) with its own separate LLAT and its own separate `0400` credential file (`CONTROL_PLANE_HA_ACTUATE_TOKEN_FILE` → `/run/secrets/ha_actuate_token`).
   - That credential is confined strictly to the extraction-ready **`action-gateway`** module inside [`services/control-plane/`](../../services/control-plane/) (designed per [ADR-0012 §5](ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md) for deployment extraction into a standalone `services/action-gateway` process without contract changes).
   - Every actuation dispatch through `svc_platform_ha_actuate` MUST pass both:
     - [ADR-0008 §3](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md) cryptographic **bound-approval verification** (`action_type`, `resource_id`, recomputed canonical `request_digest`, `context_digest`, `sub`/`actor`, `authz_decision_exp`, `policy_model_version`), auditing any mismatch distinctly as an alarming `binding_failure`; and
     - [ADR-0005](ADR-0005-separate-capability-authorization-and-safety.md) deterministic offline safety policy evaluated **after** authorization.
   - Separating `svc_platform_ha_read` from `svc_platform_ha_actuate` guarantees that emergency actuation revocation never blinds read-only household state visibility, and Slice 1 ingestion code never has filesystem or memory reach to actuation credentials.

### 2. Mandatory compensating controls for Slice 1 read-only ingestion

To compensate explicitly for Home Assistant `system-users` holding `USER_POLICY = {CAT_ENTITIES: True}`, the read-only Home Assistant integration under `services/control-plane/src/home-assistant/` MUST enforce all four controls below before any Slice 1 HA client may merge:

1. **Compile-time closed outbound WebSocket protocol union:**
   - The read-only WebSocket adapter defines a closed discriminated TypeScript union (`ReadOnlyHaOutboundFrame`) permitting **only** the following outbound message types:
     - `auth`
     - `ping`
     - `get_states`
     - `subscribe_events` with `event_type` literal-typed exclusively to `"state_changed"` (and, if explicitly required for registry cache invalidation, named `SUBSCRIBE_ALLOWLIST` registry-update literals such as `"entity_registry_updated"`, `"device_registry_updated"`, `"area_registry_updated"` — never `string` or wildcard `MATCH_ALL`)
     - `unsubscribe_events`
     - `config/entity_registry/list_for_display` (default minimal entity-registry read; `config/entity_registry/list` permitted only via an explicit typed command when full/disabled-entity metadata is required for offline topology drift verification)
     - `config/device_registry/list`
     - `config/area_registry/list`
   - `call_service`, `fire_event`, `execute_script`, `render_template`, `config/*/create|update|delete|remove`, and all HTTP REST `/api/services/*` write methods are **structurally unrepresentable** in the read-only client's TypeScript types.
2. **Runtime closed outbound frame guard and transport restriction:**
   - Immediately before serializing any frame onto the WebSocket transport, a runtime guard validates `frame.type` (and for `subscribe_events`, `frame.event_type`) against a frozen `ReadonlySet` of allowed read-only commands.
   - Any non-allowlisted outbound frame is refused before socket transmission, throws a typed `HomeAssistantProtocolViolationError`, and emits an alarming security audit event naming the rejected command type.
   - The Slice 1 adapter opens only the `/api/websocket` transport and exposes no HTTP REST client capable of `POST`/`PUT`/`DELETE` requests against `/api/services/*` or `/api/states/*`.
3. **Single-module confinement:**
   - Only `services/control-plane/src/home-assistant/` may read `CONTROL_PLANE_HA_READ_TOKEN_FILE`, construct `HomeAssistantCredentialBox`, or open a socket to Home Assistant.
   - Enforced mechanically by [`services/control-plane/src/architecture.test.ts`](../../services/control-plane/src/architecture.test.ts) and [`scripts/check-source-imports.mjs`](../../scripts/check-source-imports.mjs).
4. **Home Assistant instance hardening hygiene:**
   - Because HA `system-users` (and even `system-read-only`) can reach non-entity services lacking `@verify_domain_control`, the household Home Assistant deployment MUST NOT enable arbitrary command-execution integrations (`shell_command`, `command_line` services, unguarded `rest_command`) unless independently reviewed and justified.

### 3. Runtime secret delivery, opaque custody, and zero-WAN boot

1. **OS-protected `0400` credential file (never `process.env`):**
   - `services/control-plane` receives **only the filesystem path** via `CONTROL_PLANE_HA_READ_TOKEN_FILE`, pointing to `/run/secrets/ha_read_token` mounted read-only via Docker Compose `secrets:` (or systemd `LoadCredential=` on bare-metal/systemd deployments).
   - File permissions MUST be `0400`, owned by the unprivileged `control-plane` service UID/GID, stored outside the repository working tree and outside container image layers.
   - In production mode, startup MUST verify the file mode rejects group/world permissions (`(mode & 0o077) === 0`) and fail closed on missing, empty, or overly permissive files.
   - **Prohibition on environment-variable secrets:** `parseControlPlaneConfig()` ([`services/control-plane/src/config/config.schema.ts`](../../services/control-plane/src/config/config.schema.ts)) MUST reject any raw token environment variable (such as `CONTROL_PLANE_HA_READ_TOKEN`, `HA_TOKEN`, or `HASS_TOKEN`). Keeping secret bytes out of `process.env` and `argv` directly enforces [`SPIKE-05`](../spikes/l6-copilot-cli/SPIKE-05-credential-isolation.md) (`E3`), preventing leakage via `/proc/<pid>/environ`, `/proc/<pid>/cmdline`, `docker inspect`, or child-process environment inheritance.
2. **Opaque redacting `HomeAssistantCredentialBox`:**
   - Secret bytes are read exclusively inside `services/control-plane/src/home-assistant/` into an opaque `HomeAssistantCredentialBox` whose raw value lives in a private ECMAScript `#token` field (non-enumerable, never attached to configuration objects or DI tokens as a raw string).
   - `HomeAssistantCredentialBox` overrides `toString()`, `valueOf()`, `toJSON()`, and `[util.inspect.custom]()` to return `"[REDACTED:HomeAssistantCredential]"`.
   - It exposes only a narrow handshake helper (`buildAuthFrame` / scoped accessor) restricted to the WS authentication step, wipes `#token` on shutdown or reload, and never passes raw token bytes into Winston structured logging (`@secure-home/logging`), RFC 9457 Problem Details responses, `/health`, `/ready`, or audit records.
3. **Operator-side Bitwarden Secrets Manager (`bws`) vault of record — zero WAN boot dependency:**
   - **Bitwarden Secrets Manager (`bws`)** is the encrypted operator vault of record for HA service-account credentials, active LLAT values, and rotation metadata (HA user ID, token label, issue date, next rotation due date).
   - Only the human operator (from an online operator workstation over Tailscale SSH or local console) authenticates to Bitwarden Secrets Manager (`bws`) and atomically installs the `0400` secret file on the Pi (`install -o <uid> -g <gid> -m 0400` into a sibling temp file on the same filesystem, `fsync`, atomic `rename(2)`).
   - **`services/control-plane` and all Pi runtime containers NEVER hold `BWS_ACCESS_TOKEN`, NEVER import a Bitwarden SDK, and NEVER contact Bitwarden APIs at boot or runtime.** Pi reboots and Home Assistant reconnects therefore succeed **100% offline** when WAN, cloud, shared-edge, VPS, or Keycloak services are unreachable.

#### Credential-flow architecture

```mermaid
flowchart LR
    OP["Human operator workstation (online)"]
    BWS["Bitwarden Secrets Manager (bws vault of record)"]

    subgraph PI["Raspberry Pi 5 (100% offline runtime boot)"]
        FILE["Host secret file /run/secrets/ha_read_token (mode 0400, read-only mount)"]
        ACTFILE["Future Issue #21 /run/secrets/ha_actuate_token (mode 0400, absent in Slice 1)"]

        subgraph CP["services/control-plane (unprivileged UID)"]
            CFG["Config loader (CONTROL_PLANE_HA_READ_TOKEN_FILE path only; raw env tokens refused)"]
            BOX["Opaque HomeAssistantCredentialBox (private field, redacts logs/JSON/inspect)"]
            ROCLIENT["Closed Read-Only WS Client (src/home-assistant/: get_states, state_changed, registries only)"]
            ACTGW["Future action-gateway module (ADR-0008 bound approval + ADR-0005 safety policy)"]
        end

        HA["Home Assistant B6 (/api/websocket on local Pi network)"]
        RUN["B4 runner sandboxes and services/runner-control"]
    end

    WEB["apps/web (Next.js frontend)"]
    WORK["services/workers/* (Python and specialist workers)"]
    EXT["VPS database and OKF knowledge/"]

    OP -->|"store and fetch LLAT"| BWS
    OP -->|"atomic 0400 install over Tailscale SSH or local LAN"| FILE
    FILE -->|"read-only mount"| CFG
    CFG -->|"load path"| BOX
    BOX -->|"WS auth handshake only"| ROCLIENT
    ROCLIENT -->|"read-only WS allowlist (svc_platform_ha_read, local_only: true)"| HA

    ACTFILE -.->|"future Issue #21 only"| ACTGW
    ACTGW -.->|"verified bound approval (svc_platform_ha_actuate, local_only: true)"| HA

    RUN -.->|"BLOCKED: no secret mount, no HA token, must re-enter via B3"| HA
    WEB -.->|"BLOCKED: no HA token, no direct B6 path"| HA
    WORK -.->|"BLOCKED: no HA token, off household control path"| HA
    BWS -.->|"BLOCKED at runtime: zero BWS_ACCESS_TOKEN on Pi"| CP
    EXT -.->|"BLOCKED: no HA credential stored in VPS DB or OKF"| FILE
```

### 4. Strict prohibition on B4 runner/agent, `apps/web`, and `services/workers/*` access

No component outside the single B6 mediation boundary may mount, read, transmit, or cache any Home Assistant credential:

| Component / surface | Home Assistant secret access | Direct B6 connectivity | Governing enforcement |
|---|---|---|---|
| `services/control-plane/src/home-assistant/` (Slice 1) | Read-only `/run/secrets/ha_read_token` (`0400`) via `HomeAssistantCredentialBox` | `/api/websocket` only, closed read-only allowlist | Compile-time union + runtime outbound guard + `architecture.test.ts` |
| Future `action-gateway` (Issue #21, extraction-ready) | Separate `/run/secrets/ha_actuate_token` (`0400`) | `/api/websocket` actuation gated by ADR-0008 §3 + ADR-0005 | Bound-approval verifier + deterministic safety policy + separate HA identity |
| `services/runner-control/` (Pi & coding host) | **PROHIBITED** | **PROHIBITED** | [ADR-0004](ADR-0004-treat-agents-as-clients.md), [ADR-0020](ADR-0020-place-runner-control-by-workload-class.md), Compose/profile CI checks |
| B4 agent runner sandboxes (household & coding) | **PROHIBITED** | **PROHIBITED** — must re-enter as clients at B3 | `trust-boundaries.md` B4 default-deny egress + no ambient secrets + L9 containment |
| `apps/web/` (Next.js frontend) | **PROHIBITED** | **PROHIBITED** — calls governed B3 API only | Workspace import check + zero HA client dependencies |
| `services/workers/*` (incl. `python-inference`) | **PROHIBITED** | **PROHIBITED** | [ADR-0012 §5–§6](ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md) + workspace boundary tests |
| VPS Postgres/TimescaleDB, OKF `knowledge/`, Git, container images | **PROHIBITED** | N/A | `scripts/validate-scaffold.sh`, `scripts/scan-secrets.sh`, [ADR-0010](ADR-0010-use-okf-for-portable-knowledge-only.md), [ADR-0016](ADR-0016-hybrid-admission-assurance-for-prohibited-content.md) |

### 5. Operational credential lifecycle

#### 5.1 Rotation (zero-downtime overlap workflow)

Home Assistant's Profile UI defaults LLAT lifespans to 10 years, which is operationally unacceptable as a rotation cadence. This ADR mandates a **90-day recommended rotation cadence (180-day hard ceiling)**, plus immediate rotation on any suspected exposure or operator change. When operator automation uses the `auth/long_lived_access_token` WebSocket command (`homeassistant/components/auth/__init__.py:637-666`), it SHOULD request a bounded `lifespan` of **180 days** so an unrotated token hard-expires rather than persisting for a decade.

Standard zero-downtime overlap sequence:

1. **Mint replacement LLAT:** Sign into Home Assistant as `svc_platform_ha_read` (local LAN only) and create a new LLAT with a traceable label (`platform-ha-read-YYYY-MM`).
2. **Record in vault of record:** Save the new token and metadata (HA refresh-token ID, issue timestamp, due date) in Bitwarden Secrets Manager (`bws`), keeping the outgoing token ID recorded until step 5 completes.
3. **Atomic `0400` swap on Pi:** Operator writes the new token to a sibling temporary file on the same filesystem with mode `0400` and `control-plane` UID/GID, calls `fsync`, and atomically `rename(2)`s it over `/run/secrets/ha_read_token` (or updates the Docker Compose secret source and performs a controlled container recreate).
4. **Controlled reload & verification:** Restart or signal `services/control-plane` to reload `HomeAssistantCredentialBox` and reconnect. Confirm `auth_ok`, `/ready` reporting `home-assistant-auth` healthy, initial `get_states` hydration, and live `state_changed` event receipt.
5. **Revoke superseded LLAT:** Delete the outgoing LLAT in Home Assistant (`auth/delete_refresh_token` or **User profile → Security**). Verify `svc_platform_ha_read` shows only the newly active token.
6. **Audit record:** Record the rotation event (correlation ID, operator, HA service identity, token label, completion time — never raw token bytes).

#### 5.2 Revocation and observable `home-assistant-auth` degraded posture

Deleting an LLAT in Home Assistant triggers `AuthManager.async_remove_refresh_token` (`homeassistant/auth/__init__.py:559-565`) → `conn.async_auth_revoked` (`homeassistant/components/websocket_api/connection.py:148-163`), immediately dropping the active WebSocket connection; any reconnect attempt immediately receives `auth_invalid`.

Upon `auth_invalid` or auth-induced disconnect, `services/control-plane` MUST obey [ADR-0009 §6](ADR-0009-define-degraded-mode-and-offline-authorization.md) ("Degraded mode is observable; silent degradation is prohibited"):

1. **Explicit degraded surface:** Transition boundary health to degraded/not-ready explicitly naming **`home-assistant-auth`** in `/ready` (`HTTP 503`), structured logs, and audit events — never hiding an auth rejection behind generic transport errors.
2. **Fail-closed state reads:** `HouseholdStateBoundaryPort` MUST return explicit `unavailable` citing `home-assistant-auth` rather than fabricating device state or presenting stale cached snapshots as `fresh`.
3. **Bounded backoff (no tight reconnect storm):** Apply capped exponential backoff with jitter (e.g., 5 s → 15 s → 60 s → 300 s circuit-breaker ceiling) after `auth_invalid` so a revoked token never produces an infinite tight retry loop or triggers Home Assistant's HTTP IP-ban lockouts (`ip_ban_enabled`) against `control-plane`.
4. **No silent fallback:** Never fall back to another token, stored password, or unauthenticated endpoint.
5. **Verified recovery before clearing:** Clear `home-assistant-auth` degraded status only after a fresh `auth_ok` handshake **and** completed initial `get_states` + `subscribe_events` (`state_changed`) resynchronization ([`docs/architecture/degraded-mode.md`](../architecture/degraded-mode.md) Recovery rule 4).

#### 5.3 Compromise and recovery flow

```mermaid
flowchart TD
    DET["Detect suspected compromise or auth anomaly"]
    REV["Revoke LLAT in Home Assistant immediately (delete refresh token; deactivate user if password suspect)"]
    DROP["HA async_auth_revoked drops active WebSocket immediately; reconnects return auth_invalid"]
    DEG["control-plane enters explicit home-assistant-auth degraded and fail-closed state (503 /ready, bounded backoff, loud audit)"]
    CONTAIN["Contain root cause (audit Pi host, processes, HA logbook for svc_platform_ha_read context.user_id)"]
    MINT["Mint replacement LLAT on svc_platform_ha_read (or fresh service user if account compromised)"]
    VAULT["Update Bitwarden Secrets Manager (bws) vault of record"]
    SWAP["Atomic 0400 file swap on Pi (/run/secrets/ha_read_token via temp file + rename)"]
    RELOAD["Controlled reload of control-plane into opaque HomeAssistantCredentialBox"]
    VERIFY{"Verified auth_ok, get_states, and state_changed sync?"}
    CLEAR["Clear home-assistant-auth degraded indicator and resume healthy /ready"]
    HOLD["Remain fail-closed in home-assistant-auth degraded state; alert operator"]
    AUDIT["Complete post-incident audit review and confirm zero old tokens remain active in HA"]

    DET --> REV --> DROP --> DEG --> CONTAIN --> MINT --> VAULT --> SWAP --> RELOAD --> VERIFY
    VERIFY -->|"yes"| CLEAR --> AUDIT
    VERIFY -->|"no"| HOLD --> CONTAIN
```

#### 5.4 Compromise containment and blast-radius analysis

| Threat scenario | Realistic blast radius | Primary containment & forensics |
|---|---|---|
| **1. Host-file compromise** (`/run/secrets/ha_read_token` read by root or same-UID Pi process) | Attacker obtains `svc_platform_ha_read` LLAT. **Honest limit:** because HA `system-users` carries `USER_POLICY = {CAT_ENTITIES: True}`, an attacker on the local network can send raw `call_service` frames directly to HA, bypassing `control-plane`'s read-only allowlist. Attacker still has **zero** HA admin/owner authority (`@require_admin` endpoints blocked) and **zero** remote-IP reuse (`local_only: true`). | Pi root/host compromise is the inherent local-first ceiling already accepted in [`local-remote-routing.md`](../architecture/local-remote-routing.md) and [ADR-0020](ADR-0020-place-runner-control-by-workload-class.md). Revoking the LLAT kills active WS sessions immediately; HA's logbook and event contexts attribute every call to `svc_platform_ha_read`'s distinct `user_id` for forensics. Rebuild Pi if root compromised. |
| **2. Process memory scrape** (`control-plane` RCE / heap dump) | Exposes only the active `#token` inside `HomeAssistantCredentialBox` for Slice 1 read identity. Zero HA admin/owner credentials, zero `BWS_ACCESS_TOKEN`, zero actuation token (absent in Slice 1; extractable into standalone `action-gateway` later). | Immediate HA LLAT revocation terminates the session; `local_only: true` prevents remote replay from outside the LAN; distinct service user ID isolates audit trail without disrupting household human accounts. |
| **3. HA server echo / WS error / structured log leakage** | Without redaction, handshake errors or serialized config could print the bearer token into logs, Problem Details responses, or audit stores. | Prevented structurally by `HomeAssistantCredentialBox` (`#token`, custom `toString`/`toJSON`/`inspect`), `@secure-home/logging` key redaction, RFC 9457 error sanitization, and never logging outbound `auth` frames. If leaked externally, single-token revocation limits blast radius. |
| **4. B4 runner sandbox escape** (or `services/runner-control` / coding host compromise) | **Zero direct HA credential access.** B4 sandboxes and `services/runner-control` receive no `/run/secrets/ha_*` mount and no HA config; under [ADR-0020](ADR-0020-place-runner-control-by-workload-class.md), coding runs do not even execute on the Pi. Any household API call must cross B3 as an authenticated, authorized, safety-policy-checked client ([ADR-0004](ADR-0004-treat-agents-as-clients.md)). | Separate container filesystem, non-root UID, default-deny egress, and zero secret mount stop lateral credential theft. Only a full Pi kernel/container-daemon escape escalates to scenario 1. |
| **5. Backup / Git / image / VPS / OKF knowledge leak** | **Zero credential exposure by construction** if storage prohibitions hold: no HA token exists in Git, container layers, `.env`, VPS Postgres/TimescaleDB, or OKF `knowledge/`. | Mechanically guarded by `scripts/validate-scaffold.sh`, `scripts/scan-secrets.sh`, and [ADR-0016](ADR-0016-hybrid-admission-assurance-for-prohibited-content.md) prohibited-content admission assurance. Vault backups remain encrypted in Bitwarden Secrets Manager, separate from Pi/VPS data backups. |

#### 5.5 Backup, rebuild, and offline recovery

- **Forbidden custody locations:** Home Assistant credentials MUST NEVER be committed to Git, baked into Docker images, embedded in `.env` files, replicated to VPS PostgreSQL/TimescaleDB, or placed in OKF `knowledge/` modules ([ADR-0010](ADR-0010-use-okf-for-portable-knowledge-only.md), [ADR-0015](ADR-0015-adopt-okf-v0-2-as-source-representation-only.md), [ADR-0016](ADR-0016-hybrid-admission-assurance-for-prohibited-content.md)).
- **Online Pi rebuild:** After re-bootstrapping the Pi ([`docs/operations/pi-bootstrap.md`](../operations/pi-bootstrap.md) and future deployment runbook), the operator retrieves the current LLAT from Bitwarden Secrets Manager (`bws`) and atomically installs `/run/secrets/ha_read_token` (`0400`).
- **Offline Pi rebuild or emergency recovery (WAN down):** Because Bitwarden Secrets Manager is strictly an operator-side vault of record and never a Pi runtime dependency, an operator on the home LAN can sign directly into Pi-local Home Assistant, mint a fresh LLAT under `svc_platform_ha_read`, atomically install `/run/secrets/ha_read_token` (`0400`), and restart `control-plane` to restore household operation with zero WAN connectivity — then reconcile the new token and metadata into Bitwarden Secrets Manager once WAN returns.

### 6. Explicit migration path if Home Assistant Core adds supported fine-grained/read-only scopes

This ADR keeps the migration seam narrow. A future superseding or amending ADR SHOULD tighten the Home Assistant server-side credential scope when **all three** upstream conditions are verified on a released Home Assistant Core + Frontend pair:

1. Home Assistant exposes a **supported, UI-safe** read-only group assignment (remediating `dialog-user-detail.ts`'s silent promotion to `system-users`) **or** native **scoped / read-only Long-Lived Access Tokens**; and
2. Home Assistant enforces a **global server-side deny** on `call_service` (including non-entity domain services such as `shell_command.*`, `persistent_notification.*`, and third-party services) for read-only credentials; and
3. All required read-only WebSocket operations (`get_states`, `subscribe_events` for `state_changed`, entity/device/area registry lists) remain permitted without administrator rights.

Even after such an upstream upgrade, the platform's compile-time and runtime closed read-only protocol allowlist, `0400` file delivery, opaque `HomeAssistantCredentialBox`, Bitwarden operator custody, and separate `svc_platform_ha_actuate` identity remain permanent defense-in-depth controls.

---

## Consequences

### Positive

- **Zero owner/admin HA credentials anywhere in the platform**, directly fulfilling [ADR-0004](ADR-0004-treat-agents-as-clients.md) while supporting every required Slice 1 WebSocket read.
- **Honest security engineering:** Refuses to pretend HA's `system-read-only` group is UI-safe or globally enforced; names the verified `2026.12.3` / `20261125.7` limits explicitly and pairs them with mechanically testable compensating controls.
- **100% offline Pi boot and reconnect:** Eliminates WAN, cloud, Keycloak, and Bitwarden runtime dependencies from the household control path ([ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md), [ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md)).
- **Eliminates `process.env` and `/proc/<pid>/environ` exposure** ([`SPIKE-05`](../spikes/l6-copilot-cli/SPIKE-05-credential-isolation.md)) and prevents accidental structured-log or Problem Details leakage via `HomeAssistantCredentialBox`.
- **Clean blast-radius separation:** Read-only ingestion (`svc_platform_ha_read`) and future actuation (`svc_platform_ha_actuate`) have independent revocation lifecycles, distinct HA audit attribution, and clean extraction boundaries.

### Negative

- **Residual HA-side privilege on `svc_platform_ha_read`:** Because `system-users` holds `{CAT_ENTITIES: True}`, if an attacker achieves root or `control-plane` host compromise on the Pi and extracts `/run/secrets/ha_read_token`, Home Assistant itself will not block entity `call_service` calls from a local IP. This residual risk is accepted explicitly as part of the Pi host trust ceiling and mitigated by host hardening, `0400` permissions, `local_only: true`, distinct attribution, and immediate revocation.
- **Operator rotation discipline required:** Because HA UI LLATs default to 10-year validity and `bws` is intentionally excluded from runtime automation on the Pi, the 90-day rotation cadence depends on scheduled operator execution (or operator-side scripts requesting bounded 180-day lifespans) plus observability alerts for token age.
- **Two dedicated HA service accounts once Issue #21 lands:** Maintaining separate `svc_platform_ha_read` and `svc_platform_ha_actuate` accounts adds modest operator bookkeeping in exchange for clean blast-radius separation.

### Neutral

- Changes no accepted ADR, no existing Zod contract, and no bootstrap shell behavior while `Proposed`.
- Keeps `services/control-plane/src/household-state/` behind its existing `HouseholdStateBoundaryPort` seam until U10 is accepted and Slice 1 implementation is authorized.

---

## Alternatives considered

1. **Home Assistant owner or `system-admin` Long-Lived Access Token.**
   - *Rejected:* Directly violates [ADR-0004](ADR-0004-treat-agents-as-clients.md). Grants full configuration, user-management, and unrestricted event-bus access when verified `2026.12.3` source proves zero admin endpoints are needed for Slice 1 reads or future entity actuation.
2. **Assigning `system-read-only` via unsupported `.storage/auth` manual editing or internal `config/auth/create` WS API.**
   - *Rejected as a primary control on verified source evidence:* First, `home-assistant/frontend` @ `20261125.7` (`src/data/user.ts:14`, `dialog-add-user.ts:326`) provides no supported UI assignment, and `dialog-user-detail.ts:66,326-328` **silently overwrites `group_ids` back to `["system-users"]`** on any later UI save — creating a hidden privilege-escalation trap. Second, `home-assistant/core` @ `2026.12.3` (`core.py:2953-3070`, `commands.py:346-374`) performs no global non-read-only check on `call_service`, leaving non-entity services (`shell_command.*`, `persistent_notification.*`, `script.reload`, custom domain services) callable. Depending on it would manufacture false assurance.
3. **Keycloak / OIDC authentication at B6 (Home Assistant boundary).**
   - *Rejected:* Home Assistant Core has no native OIDC bearer-token validator on `/api/websocket`. Third-party custom OIDC auth providers widen the HA attack surface, bind local B6 device access to external L3 IdP availability and token expiry (violating [ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md) and [ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md)), and conflate B3 caller identity with B6 substrate authentication.
4. **Tokenless `trusted_networks` auth provider (`homeassistant/auth/providers/trusted_networks.py`).**
   - *Rejected on both technical and security grounds:* Technically, `trusted_networks` only simplifies the interactive login flow (`allow_bypass_login`) to mint ordinary OAuth/refresh tokens — it does not authenticate raw WebSocket or REST API calls without a bearer token. Architecturally, granting access by source IP/subnet directly violates [`docs/architecture/trust-boundaries.md`](../architecture/trust-boundaries.md) ("A Docker network is not authority. Co-location on the Pi is not authority.") on a single-host Pi.
5. **Per-session login flow exchanging a stored HA username/password at `control-plane` startup.**
   - *Rejected:* Storing the HA service user's password on the Pi places a higher-value credential (able to mint unlimited refresh tokens) onto the runtime host, relies on scraping/emulating HA's interactive login-flow API, and achieves zero narrower authorization scope than a single revocable LLAT.
6. **Runtime Bitwarden Secrets Manager (`bws`) fetch by `services/control-plane`.**
   - *Rejected:* Creates a hard WAN/cloud boot dependency on the Pi (violating [ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md) and [ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md)) and places a Bitwarden machine-account credential (`BWS_ACCESS_TOKEN`) onto the household runtime host.
7. **Environment-variable token delivery (`CONTROL_PLANE_HA_READ_TOKEN` in `process.env` / `.env`).**
   - *Rejected:* Directly contradicted by [`SPIKE-05`](../spikes/l6-copilot-cli/SPIKE-05-credential-isolation.md) (`E3`): environment variables are readable via `/proc/<pid>/environ`, visible in container inspect metadata, inherited by subprocesses, and prone to accidental config serialization leaks.
8. **Single shared HA service user for both read-only ingestion and future actuation.**
   - *Rejected:* Couples incident blast radius and availability. Emergency revocation of actuation authority would blind read-only household state visibility, and read-only ingestion code would needlessly share credentials with actuation paths.
9. **Separate HA users per capability class (locks, garage, climate, lights).**
   - *Rejected:* Because Home Assistant `system-users` grants identical `{CAT_ENTITIES: True}` permissions to every non-admin account, multiplying accounts yields zero server-side isolation today while multiplying operational rotation overhead. The two-identity split (`svc_platform_ha_read` vs. `svc_platform_ha_actuate`) aligns with the real architectural boundary (`control-plane` ingestion vs. extraction-ready `action-gateway`).

---

## Security implications

- **Clear separation of B3 vs. B6 trust boundaries:** Keycloak and OpenFGA ([ADR-0004](ADR-0004-treat-agents-as-clients.md), [ADR-0008](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md)) remain the sole caller-identity and relationship-authorization authorities at B3/B5; deterministic safety policy ([ADR-0005](ADR-0005-separate-capability-authorization-and-safety.md)) remains the sole operational envelope; Home Assistant remains strictly a B6 device substrate.
- **Defense in depth with explicit limits:** Compile-time protocol narrowing, runtime outbound frame validation, single-module confinement, `0400` file custody, opaque redacting memory custody, `local_only: true`, and zero admin rights protect against application bugs, log leakage, B4 runner escapes, and remote replay. They do **not** defend against a root compromise of the Raspberry Pi host itself, which is explicitly bounded by instant HA token revocation and distinct `svc_platform_ha_read` forensic attribution.
- **No silent privilege drift:** Rejecting `.storage/auth` / `system-read-only` reliance prevents an administrator's routine UI edit from silently widening permissions without anyone noticing.
- **No actuation before Issue #21 & ADR-0008 §3:** Slice 1 introduces zero actuation credentials and zero actuation protocol surface; future `svc_platform_ha_actuate` dispatch requires verified bound approvals and safety policy.

---

## Availability implications

- **100% offline local-first boot and operation:** Because the `0400` secret file lives locally on the Pi and Home Assistant validates HS256 LLAT JWTs locally without external calls, `services/control-plane` starts and reconnects cleanly across WAN, shared-edge, VPS, Keycloak, and Bitwarden outages.
- **Zero-downtime rotation:** Overlap issuance allows replacing `/run/secrets/ha_read_token` and confirming healthy reconnection before revoking the outgoing token.
- **Safe failure on revocation:** Immediate WS teardown transitions explicitly to `home-assistant-auth` degraded/fail-closed state with bounded backoff, preventing tight-loop retry storms and avoiding accidental Home Assistant IP bans against `control-plane`.
- **Offline Pi rebuild resilience:** Operators on the home LAN can restore connectivity during a WAN outage by minting a fresh local LLAT and reconciling Bitwarden Secrets Manager after WAN recovery.
- **Observability preserved during actuation incidents:** Splitting `svc_platform_ha_read` and `svc_platform_ha_actuate` allows revoking actuation without interrupting household telemetry and state visibility.

---

## Validation and follow-up obligations

None of the executable items below are implemented by this `Proposed` ADR. They become live obligations only after separate governed acceptance and task-contract authorization:

1. **Governed acceptance (prerequisite):** Accept ADR-0025 through the canonical governed acceptance workflow (never via the consumed, permanently expired [ADR-0024](ADR-0024-permit-one-atomic-pre-registry-governance-acceptance-bridge.md) bridge). Until accepted, [U10](../architecture/unresolved-decisions.md#u10) remains open and no HA client or credential may be implemented.
2. **Configuration and file-permission conformance tests (`services/control-plane`):** Prove `CONTROL_PLANE_HA_READ_TOKEN_FILE` loads from a `0400` file, rejects missing/empty files, rejects group/world-readable modes (`(mode & 0o077) !== 0`) in production, and **explicitly refuses** any raw token environment variable (`CONTROL_PLANE_HA_READ_TOKEN`, `HA_TOKEN`, `HASS_TOKEN`).
3. **Opaque redaction tests (`HomeAssistantCredentialBox`):** Assert token bytes never appear in `String(box)`, `JSON.stringify(box)`, `util.inspect(box)`, Winston structured log output, RFC 9457 Problem Details error bodies, `/health`, `/ready`, or audit records, and are cleared on shutdown/reload.
4. **Compile-time and runtime closed read-only protocol tests:** Add TypeScript negative type tests (`@ts-expect-error`) and runtime unit/integration tests proving `call_service`, `fire_event`, `execute_script`, `render_template`, non-allowlisted `subscribe_events` (including `MATCH_ALL`), and `config/*/create|update|delete|remove` cannot be constructed or transmitted by `services/control-plane/src/home-assistant/` and emit an alarming security audit record if attempted at runtime.
5. **Revocation and degraded-mode conformance tests:** Using a local mock WebSocket server (never a live Home Assistant instance in CI), prove `auth_invalid` and sudden revocation close transition `/ready` to explicit `home-assistant-auth` degraded (`HTTP 503`), `HouseholdStateBoundaryPort` returns `unavailable` naming `home-assistant-auth`, reconnect attempts obey capped exponential backoff, and degraded status clears only after verified `auth_ok` + initial state/event resync.
6. **Repository boundary and confinement checks:** Extend [`services/control-plane/src/architecture.test.ts`](../../services/control-plane/src/architecture.test.ts), [`scripts/check-source-imports.mjs`](../../scripts/check-source-imports.mjs), and future Compose/profile CI checks to fail if `services/runner-control`, B4 execution profiles, `apps/web`, `services/workers/*`, or any non-HA module imports the HA adapter/credential box, mounts `/run/secrets/ha_*`, or references `BWS_ACCESS_TOKEN`.
7. **Operator runbooks (`docs/operations/`):** Under the authorized Slice 1 / deployment task contract, publish operator runbooks covering initial `svc_platform_ha_read` UI setup, Bitwarden Secrets Manager (`bws`) custody and atomic `0400` Pi installation, 90-day zero-downtime overlap rotation, emergency revocation, and offline LAN rebuild recovery.
8. **Future Issue #21 (`action-gateway`) gate:** Require a separate `svc_platform_ha_actuate` identity (`CONTROL_PLANE_HA_ACTUATE_TOKEN_FILE` → `/run/secrets/ha_actuate_token`), [ADR-0008 §3](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md) bound-approval verification, and [ADR-0005](ADR-0005-separate-capability-authorization-and-safety.md) safety policy before any physical actuation code is merged.
9. **Promotion determination ([ADR-0014](ADR-0014-promote-durable-lessons-into-canonical-architecture-and-portable-knowledge.md)):** The Home Assistant credential strategy and verified HA Core RBAC findings are durable architectural truth whose single canonical home is this ADR. Human operational steps belong in `docs/operations/` once authorized. No `knowledge/` projection is authorized while this ADR is `Proposed`, and secret material is permanently prohibited from `knowledge/` ([ADR-0010](ADR-0010-use-okf-for-portable-knowledge-only.md), [ADR-0016](ADR-0016-hybrid-admission-assurance-for-prohibited-content.md)).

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

### Repository Architecture and Decisions

- [Unresolved Decisions — U10](../architecture/unresolved-decisions.md#u10)
- [Trust Boundaries](../architecture/trust-boundaries.md)
- [Identity and Authorization Flow](../architecture/identity-and-authorization-flow.md)
- [Degraded Mode](../architecture/degraded-mode.md)
- [Local, Remote, and Cloud Routing](../architecture/local-remote-routing.md)
- [Raspberry Pi Bootstrap Runbook](../operations/pi-bootstrap.md)
- [SPIKE-05 — Noninteractive credential injection/isolation](../spikes/l6-copilot-cli/SPIKE-05-credential-isolation.md)
- [`services/control-plane/README.md`](../../services/control-plane/README.md)
- [Decision Index](INDEX.md)
