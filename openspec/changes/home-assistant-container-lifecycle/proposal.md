# Change Proposal: home-assistant-container-lifecycle

## Why

[ADR-0002](../../../docs/decisions/ADR-0002-adopt-hybrid-home-deployment-profile.md)
establishes the fixed Raspberry Pi 5 (`8 GiB` RAM, `256 GiB` NVMe, Debian 13
ARM64, Docker Compose) household host and states that Home Assistant Container
will run on it later as the local device/state substrate (B6 in
[`docs/architecture/trust-boundaries.md`](../../../docs/architecture/trust-boundaries.md)).

Empirical read-only auditing of `home-agent-pi` confirmed that the Pi 5 is
online on Debian 13.2 ARM64 with Docker Engine `29.7.1`, Compose `v5.3.1`,
`~7.3 GiB` free RAM, and `~212 GiB` free NVMe — alongside concrete pre-launch
host gaps: the kernel `memory` cgroup controller is currently disabled
(`/boot/firmware/cmdline.txt` lacks `cgroup_enable=memory cgroup_memory=1`),
`ModemManager.service` is active, `nftables` is inactive, `systemd-journald` is
volatile (`40-rpi-volatile-storage.conf`), and `/etc/docker/daemon.json` is
absent.

Meanwhile, repository governance documents contain an unresolved tension:
[`deploy/AGENTS.md`](../../../deploy/AGENTS.md) and
[`deploy/README.md`](../../../deploy/README.md) currently prohibit installing Home
Assistant or managing its configuration from this repository, while
[`deploy/compose/README.md`](../../../deploy/compose/README.md),
[`docs/operations/INDEX.md`](../../../docs/operations/INDEX.md), and
[`docs/operations/pi-bootstrap.md`](../../../docs/operations/pi-bootstrap.md)
historically bundled standalone Home Assistant installation behind
[U10](../../../docs/architecture/unresolved-decisions.md#u10) (Secure Home
control-plane credential strategy).

## Problem

- Today, there is no governed architecture decision or operational lifecycle
  runbook defining how Home Assistant Container should be hosted, hardened,
  resource-bounded, firewalled, backed up, upgraded, rolled back, or restored
  on `home-agent-pi` without reimaging the Pi to Home Assistant OS.
- Current `deploy/` governance does not distinguish between **inert,
  non-secret, digest-pinned container deployment descriptors** (which belong in
  version control once authorized) and **live household Home Assistant
  configuration, UI state, onboarding tokens, `.storage/` files, and SQLite
  recorder data** (which must never enter Git).
- Conflating **Stage A (standalone private Home Assistant Container)** with
  **Stage B (Secure Home control-plane read-only integration)** either blocks
  private household Home Assistant use unnecessarily on Proposed
  [ADR-0025](../../../docs/decisions/ADR-0025-select-home-assistant-credential-strategy.md),
  Proposed
  [ADR-0026](../../../docs/decisions/ADR-0026-choose-household-openfga-topology.md),
  and `#131` readiness — or invites unreviewed ad-hoc installation on the Pi
  without enforced memory cgroups, `nftables` scoping, non-privileged
  capabilities, or encrypted backups.

## Proposed Capability

Establish the governed architecture proposal, comprehensive operational
lifecycle runbook, and staged OpenSpec contract for **Home Assistant Container
Installation & Lifecycle** on `home-agent-pi`:

1. **Proposed [ADR-0028](../../../docs/decisions/ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md)**
   retaining Debian 13 + Docker Compose (explicitly rejecting Home Assistant
   OS), proposing the smallest legitimate amendment to `deploy/AGENTS.md` and
   `deploy/README.md` (without silently applying it), and formalizing the
   two-stage authorization boundary (Stage A standalone vs. Stage B Secure Home
   integration).
2. **Operational Lifecycle Runbook**
   ([`docs/operations/home-assistant-container-lifecycle.md`](../../../docs/operations/home-assistant-container-lifecycle.md))
   defining all lifecycle domains under the owner's Track 4 **Path 1B**
   direction: pinned `linux/arm64` SHA-256 digest workflow, disjoint NVMe
   layout, `TZ=America/Chicago` + NTP clock sync, kernel
   `cgroup_enable=memory cgroup_memory=1` prerequisite + resource and log
   ceilings, `restart: unless-stopped` + `stop_grace_period: 60s` + local
   healthcheck, **two-phase Stage A onboarding** (Phase 1 `nftables` `input`
   dropping all non-loopback `8123/tcp` + operator SSH local port-forward
   `ssh -N -L 127.0.0.1:8123:127.0.0.1:8123 home-pi` + **1Password** MFA, then
   Phase 2 post-onboarding LAN/tailnet + LAN-only mDNS/SSDP discovery rules
   aligned with external **UniFi** VLAN/DHCP controls), explicit `network_mode:
   host` (`DOCKER-USER` does not filter HA; host `nftables` `input` governs),
   minimal non-privileged capabilities, retained `bluez` & `avahi-daemon`,
   **conditional** `ModemManager` / `cups*` disabling (matching PR #181's
   opt-in `--disable-modem-manager`, required before attaching a USB
   `/dev/serial/by-id/...` radio coordinator), **optional & deferred SSH
   hardening** (preserving existing SSH auth, `authorized_keys`, `sudo`, and
   `tmux`), headless operation with console recovery & autologin disable during
   future host prep, **public-key-only `age -e -R <pub.txt>`** encrypted
   off-host backups with private key strictly in **1Password** off-Pi,
   dedicated Tailscale server identity + restricted ACL roadmap before
   January 30, 2027, unverified-until-drilled replacement hardware restore,
   schema-safe upgrade rollback, strict separation from Secure Home credentials
   and zero coupling to OpenFGA/runners/workload-identity/Gridwise/Bitwarden,
   a Path 1B operator execution/onboarding/rollback plan, and a 4-tier
   Authorization Matrix.
3. **Governed OpenSpec planning package** cleanly separating PR-1 (this
   proposal, ADR-0028, and runbook — authorized) from deferred PR-2 (narrow
   `deploy/` governance amendment + inert `deploy/home-assistant/` authoring —
   `NOT_AUTHORIZED`), Stage A live operator execution (`NOT_AUTHORIZED`), and
   Stage B Secure Home integration (`NOT_AUTHORIZED`).

## Scope

### In scope

- Authoring Proposed
  [`docs/decisions/ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md`](../../../docs/decisions/ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md)
  and indexing it as `Proposed` in
  [`docs/decisions/INDEX.md`](../../../docs/decisions/INDEX.md).
- Authoring
  [`docs/operations/home-assistant-container-lifecycle.md`](../../../docs/operations/home-assistant-container-lifecycle.md)
  and indexing it in
  [`docs/operations/INDEX.md`](../../../docs/operations/INDEX.md).
- Authoring this OpenSpec package under
  `openspec/changes/home-assistant-container-lifecycle/`.

### Out of scope

- Amending [`deploy/AGENTS.md`](../../../deploy/AGENTS.md),
  [`deploy/README.md`](../../../deploy/README.md), or
  [`deploy/compose/README.md`](../../../deploy/compose/README.md) (deferred to
  PR-2 after ADR-0028 acceptance and explicit Stage A authoring authorization).
- Creating `deploy/home-assistant/docker-compose.yml` or any Home Assistant
  asset inside `deploy/` (deferred to PR-2).
- Executing any command on `home-agent-pi` or launching any container (Stage A
  operator execution authorization — never performed by coding agents).
- Accepting ADR-0028, ADR-0025, ADR-0026, or ADR-0027, or resolving any open
  item in `U1–U11`.
- Wiring `services/control-plane`'s `ReadOnlyHomeAssistantClient` to a live
  Home Assistant instance or provisioning `svc_platform_ha_read` (Stage B —
  blocked on ADR-0025, ADR-0026, `#131`, and Stage B authorization).

## Affected Areas

- `docs/decisions/ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md`
- `docs/decisions/INDEX.md`
- `docs/operations/home-assistant-container-lifecycle.md`
- `docs/operations/INDEX.md`
- `openspec/changes/home-assistant-container-lifecycle/**`
- Future (deferred to PR-2 after ADR-0028 acceptance): `deploy/AGENTS.md`,
  `deploy/README.md`, `deploy/compose/README.md`, `deploy/home-assistant/**`

## Governance

Governing accepted ADRs from
[`docs/decisions/INDEX.md`](../../../docs/decisions/INDEX.md):

- **ADR-0001** — security-first layered boundaries; fail-closed governance.
- **ADR-0002** — hybrid-home deployment profile on Raspberry Pi 5 (Debian 13
  ARM64, NVMe, Docker Compose); Home Assistant as device/state substrate (B6),
  never authorization boundary; local-first autonomy across WAN/edge/VPS loss.
- **ADR-0004** — strict isolation of Home Assistant credentials; zero HA owner
  tokens in platform services or agent sandboxes.
- **ADR-0005** & **ADR-0008** — keep Home Assistant strictly outside policy
  decision points (`household-openfga`) and deterministic safety-policy
  evaluation.
- **ADR-0009** — observable degradation; protect co-located control path from
  unbounded memory/disk consumption.
- **ADR-0011** & [`deploy/AGENTS.md`](../../../deploy/AGENTS.md) — digest pinning,
  resource limits, no secrets, authoring-is-not-deploying rule.
- **ADR-0014** — canonical-home placement (ADR in `docs/decisions/`, human
  operational procedure in `docs/operations/`, recorded promotion
  determination).
- **ADR-0021**, **ADR-0023**, **ADR-0024** — governed ADR acceptance discipline;
  never reuse the permanently expired ADR-0024 bridge and never activate PR
  #131 as a side effect.

Unresolved decisions dependency declaration:

- **Depends on U1–U11:** `none` for this planning/proposal landing (PR-1) and
  `none` for Stage A standalone Home Assistant Container installation. Stage B
  Secure Home control-plane read-only integration remains blocked on open
  [U10](../../../docs/architecture/unresolved-decisions.md#u10) (Proposed
  ADR-0025) and [U8](../../../docs/architecture/unresolved-decisions.md#u8)
  (Proposed ADR-0026), and agent execution remains blocked on
  [U2](../../../docs/architecture/unresolved-decisions.md#u2),
  [U3](../../../docs/architecture/unresolved-decisions.md#u3), and
  [U4](../../../docs/architecture/unresolved-decisions.md#u4).

This change proposes **no ADR status change**. ADR-0028 enters strictly as
`Proposed`; amending or accepting an ADR requires a separate human-reviewed
transition.

## Trust / Security / Data Considerations

- **Deployment and host isolation:** Defines strict Pi 5 NVMe directory
  separation (`/var/lib/home-assistant/config` vs. `/var/lib/secure-home/` vs.
  `/run/secure-home/secrets/`), two-phase host `nftables` `input` scoping
  (Phase 1 dropping all non-loopback `8123/tcp` so unclaimed onboarding occurs
  strictly over operator SSH local port-forward; Phase 2 opening LAN/tailnet
  `:8123` + LAN-only discovery after MFA + first encrypted backup, complemented
  by external UniFi VLAN/DHCP controls), prohibition of `privileged: true` and
  WAN/Tailscale Funnel exposure, kernel `memory` cgroup enforcement, conditional
  `ModemManager` masking, and optional deferred SSH hardening.
- **Encryption and household privacy:** Requires public-key-only
  `age -e -R <pub.txt>` encryption on-host for Home Assistant config/recorder
  backups with private decryption keys stored strictly off-Pi in **1Password**.
- **Secrets and credentials:** Strictly zero secrets, real private IPs, MAC
  addresses, or tailnet domains in tracked files; strict separation between
  Stage A human owner credentials (**1Password**, `solar-pi` model; zero
  Bitwarden requirement) and future Stage B `svc_platform_ha_read` credentials.
- **Governance authority boundaries:** Preserves existing `deploy/AGENTS.md`
  and `deploy/README.md` restrictions untouched in PR-1 and formalizes the
  proposed diff for separate owner authorization.

## Existing Evidence

- Accepted [ADR-0002](../../../docs/decisions/ADR-0002-adopt-hybrid-home-deployment-profile.md)
  (Pi 5 Debian 13 ARM64 + Docker Compose profile).
- [`deploy/AGENTS.md`](../../../deploy/AGENTS.md),
  [`deploy/README.md`](../../../deploy/README.md),
  [`deploy/compose/README.md`](../../../deploy/compose/README.md).
- Proposed
  [ADR-0025](../../../docs/decisions/ADR-0025-select-home-assistant-credential-strategy.md),
  Proposed
  [ADR-0026](../../../docs/decisions/ADR-0026-choose-household-openfga-topology.md),
  Proposed
  [ADR-0027](../../../docs/decisions/ADR-0027-select-agent-run-workload-identity.md).
- Sibling Track 3 Pi host-hardening baseline (`docs/operations/pi-deployment-baseline.md`,
  `deploy/pi/`).
- Track 5 read-only audit of `home-agent-pi` (hardware, kernel `6.12.47+rpt-rpi-2712`,
  Docker `29.7.1`/Compose `v5.3.1`, missing `cgroup_enable=memory cgroup_memory=1`,
  active `ModemManager.service`, onboard BLE/mDNS, inactive `nftables`,
  volatile `journald`, absent `/etc/docker/daemon.json`).

## Dependencies

- **Already implemented:** Repository scaffold validation
  (`scripts/validate-scaffold.sh`), secret scanning (`scripts/scan-secrets.sh`),
  OpenSpec CLI validation, merged Track 3 Pi host-hardening baseline (PR #172:
  [`docs/operations/pi-deployment-baseline.md`](../../../docs/operations/pi-deployment-baseline.md)
  and [`deploy/pi/`](../../../deploy/pi/README.md)), and accepted
  ADR-0001–ADR-0019 / ADR-0021–ADR-0024.
- **Coordinating parallel tracks & external infrastructure:** Sibling PR #181
  (opt-in `--disable-modem-manager` host automation), external **UniFi**
  LAN VLAN/firewall & static `eth0` DHCP reservation, **1Password** operator
  vault (`solar-pi` model), and planned Tailscale dedicated server identity +
  restricted ACL migration before January 30, 2027 key expiry.
- **External / future gates:** Owner acceptance of ADR-0028 + Stage A authoring
  authorization (PR-2); operator execution authorization (Stage A live launch);
  ADR-0025 + ADR-0026 + `#131` readiness (Stage B control-plane integration).

## Success

A reviewer or household operator can:

1. Review Proposed ADR-0028 to decide on Debian 13 + Docker Compose hosting,
   the exact minimal `deploy/` governance amendment, and the Stage A / Stage B
   boundary without ambiguity.
2. Audit `docs/operations/home-assistant-container-lifecycle.md` as a complete,
   self-contained operator manual covering all 14 lifecycle controls, aligned
   100% with the Track 3 Pi host baseline and free of secrets or real network
   identifiers.
3. Verify mechanically that PR-1 respects every existing `deploy/` prohibition
   while clearly staging PR-2, Stage A execution, and Stage B integration as
   `NOT_AUTHORIZED`.

## Non-Goals

- Modifying `deploy/AGENTS.md` or `deploy/README.md` in PR-1.
- Creating `deploy/home-assistant/docker-compose.yml` or Home Assistant
  `configuration.yaml` in PR-1.
- Running any command on `home-agent-pi`.
- Creating Home Assistant service users, LLATs, or OpenFGA stores.

## Open Questions

1. **Empirical `s6-overlay` minimal `cap_add` verification:** Confirm the exact
   minimal non-privileged capability list against the first selected `linux/arm64`
   Home Assistant Container digest during Stage A operator acceptance testing
   (must remain strictly non-privileged and exclude `SYS_ADMIN`/`SYS_MODULE`/
   `SYS_PTRACE`).
2. **Owner container D-Bus choice at Stage A launch:** Host `bluez` and
   `avahi-daemon` are retained on `home-agent-pi`; confirm whether Home
   Assistant leaves `/run/dbus` unmounted (using ESPHome Bluetooth Proxies) or
   mounts `/run/dbus:ro` strictly read-only for onboard Pi `hci0` BLE.
3. **Authorized live restore drill target:** Confirm whether the mandatory
   Stage A recovery drill (`HA-O4`) runs on a spare NVMe/SD image or a clean
   staging config directory before declaring bare-metal restore verified.
