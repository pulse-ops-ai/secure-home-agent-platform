# ADR-0028: Manage Home Assistant Container lifecycle on `home-agent-pi` under a two-stage governance boundary

- **Status:** Proposed
- **Date:** 2026-12-28
- **Deciders:** @mikegtech (repository owner) — acceptance is a separate human act
- **Scope:** Runtime packaging choice (Debian 13 + Docker Compose vs. Home Assistant OS), narrow governance distinction between version-controlled Home Assistant Container deployment descriptors and non-Git household runtime state, two-stage authorization boundary (Stage A standalone Home Assistant Container vs. Stage B Secure Home control-plane read-only integration), host/filesystem/network/privilege/radio isolation contracts, and backup/upgrade/recovery invariants across [`deploy/`](../../deploy/README.md) and [`docs/operations/`](../operations/INDEX.md)
- **Decides:** Home Assistant Container installation, hosting, and lifecycle governance on the Raspberry Pi 5 control-plane host
- **Closes:** no unresolved decision
- **Governing ADRs:** [ADR-0001](ADR-0001-adopt-security-first-architecture.md), [ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md), [ADR-0004](ADR-0004-treat-agents-as-clients.md), [ADR-0005](ADR-0005-separate-capability-authorization-and-safety.md), [ADR-0008](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md), [ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md), [ADR-0011](ADR-0011-keep-coding-agent-images-provider-specific.md), [ADR-0014](ADR-0014-promote-durable-lessons-into-canonical-architecture-and-portable-knowledge.md), [ADR-0021](ADR-0021-establish-machine-readable-governance-state.md), [ADR-0023](ADR-0023-separate-governance-decision-dates-from-git-commit-timestamps.md), [ADR-0024](ADR-0024-permit-one-atomic-pre-registry-governance-acceptance-bridge.md)
- **Coordinates cleanly with (does NOT depend on for Stage A and does NOT close):** Proposed [ADR-0025](ADR-0025-select-home-assistant-credential-strategy.md) ([U10](../architecture/unresolved-decisions.md#u10) / Issue #15 — Home Assistant credential strategy), Proposed [ADR-0026](ADR-0026-choose-household-openfga-topology.md) ([U8](../architecture/unresolved-decisions.md#u8) / Issue #13 — dedicated Pi OpenFGA runtime), Proposed [ADR-0027](ADR-0027-select-agent-run-workload-identity.md) ([U2](../architecture/unresolved-decisions.md#u2) / Issue #7 — agent run workload identity), Proposed [ADR-0020](ADR-0020-place-runner-control-by-workload-class.md) ([U4](../architecture/unresolved-decisions.md#u4) / Issue #9 — `runner-control` placement), and the Track 3 Pi host-hardening baseline (`docs/operations/pi-deployment-baseline.md` and `deploy/pi/`).
- **Supersedes:** none
- **Governance boundary:** Proposed only. Grants no implementation or deployment authority, modifies neither [`deploy/AGENTS.md`](../../deploy/AGENTS.md) nor [`deploy/README.md`](../../deploy/README.md), authors no Compose or Home Assistant configuration file inside [`deploy/`](../../deploy/README.md), executes zero commands on any live host, resolves no item in U1–U11, does **not** activate PR #131, and does **not** reuse the permanently expired [ADR-0024](ADR-0024-permit-one-atomic-pre-registry-governance-acceptance-bridge.md) pre-registry acceptance bridge. Acceptance is a separate governed human transition.

---

## Context

### 1. Fixed physical environment and empirical `home-agent-pi` baseline

[ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md) fixes the household control-plane hardware profile as a single Raspberry Pi 5 (`8 GiB` RAM, `256 GiB` NVMe, Debian 13 ARM64, Docker Compose) in the house, stating explicitly that *"Home Assistant Container will run here later"* as a device/state substrate (B6 in [`docs/architecture/trust-boundaries.md`](../architecture/trust-boundaries.md)) — never as an authorization boundary or policy engine.

Read-only empirical auditing of the reference host (`home-agent-pi`) established the concrete baseline facts and host gaps that any Home Assistant deployment strategy must handle deterministically (all host-specific private IPs, MAC addresses, and tailnet names remain strictly excluded from tracked files):

| Host property | Observed baseline on `home-agent-pi` | Implication for Home Assistant Container |
|---|---|---|
| **Hardware & arch** | Raspberry Pi 5 Model B Rev 1.1 (`aarch64`/`arm64`), 4 cores, `~8 GiB` RAM (`~7.3 GiB` free at idle), `238.5 GiB` NVMe (`ext4`, `noatime`, `~212 GiB` free) | Official Home Assistant Container image MUST be pinned to an immutable `linux/arm64` SHA-256 digest; resource ceilings MUST leave headroom for Debian 13 OS + page cache (`>= 2 GiB`), `control-plane`, `household-openfga`, and future household `runner-control`. |
| **OS & container runtime** | Debian 13.2 (`trixie`), Linux `6.12.47+rpt-rpi-2712`, Docker Engine `29.7.1`, Compose `v5.3.1`, timezone `America/Chicago` | Aligns 100% with the Track 3 Debian 13 Pi baseline (`docs/operations/pi-deployment-baseline.md`, `deploy/pi/`). |
| **Kernel memory cgroup gap** | Kernel `memory` cgroup controller is **disabled** (`/boot/firmware/cmdline.txt` lacks `cgroup_enable=memory cgroup_memory=1`) | **Hard pre-launch blocker:** without enabling `memory` cgroups and rebooting, Docker memory ceilings (`memory` / `mem_limit`) are silently ignored by the kernel, risking OOM starvation of the household control path. |
| **Host daemon & firewall gaps** | `ModemManager.service` active (zero USB radio sticks attached: `/dev/ttyUSB*` / `/dev/ttyACM*` empty); onboard Bluetooth 5.0 (`hci0`, `bluez`) and `avahi-daemon` (UDP `5353` mDNS) active; `nftables` inactive (`INPUT policy accept`); `systemd-journald` volatile (`40-rpi-volatile-storage.conf`); `/etc/docker/daemon.json` absent | Track 3 baseline (`pi-deployment-baseline.md`, `deploy/pi/`) remediates `nftables`, `daemon.json`, and persistent capped `journald` (`99-secure-home.conf`). Under the owner's Track 4 Path 1B direction: SSH hardening is **optional and explicitly deferred** (preserving existing SSH auth, `authorized_keys`, `sudo`, and `tmux`); host `bluez` and `avahi-daemon` are **retained**; `ModemManager.service` (and `cups*` printing) are disabled **conditionally** only after confirming no operational dependencies (and before plugging any USB radio stick, matching PR #181's opt-in `--disable-modem-manager`); and external **UniFi** VLAN/firewall controls + static `eth0` DHCP reservation complement host `nftables`. |

### 2. Existing repository governance boundaries and internal tension

Four repository documents currently govern Home Assistant deployment assets and operational runbooks, and inspecting them verbatim reveals an unresolved structural tension:

| Document | Current normative text | Structural consequence |
|---|---|---|
| [`deploy/AGENTS.md`](../../deploy/AGENTS.md) | *"You may write a deployment asset once the governing ADR is accepted. You may never run one."* and *"Do not: Install Home Assistant or write its configuration."* | Correctly blocks coding agents from running live deployments or committing household HA configs, **but** its unqualified prohibition also blocks authoring a reviewed, digest-pinned, resource-bounded Home Assistant Container Compose descriptor in `deploy/`. |
| [`deploy/README.md`](../../deploy/README.md) | *"What does not belong here: Home Assistant configuration. Home Assistant is not installed and its configuration is not managed from this repository."* | Conflates two distinct artifacts: (1) **infrastructure deployment descriptors** (image digest, resource caps, log bounds, restart/graceful-stop policy, non-secret `.env.example`), which *should* be version-controlled and reviewed in Git, vs. (2) **household runtime configuration and state** (`configuration.yaml`, `secrets.yaml`, `.storage/`, SQLite recorder), which must *never* enter Git. |
| [`deploy/compose/README.md`](../../deploy/compose/README.md) | *"What will belong here: A Compose definition for Home Assistant Container, once ADR-0002 is accepted and U10 is answered."* | Anticipated a version-controlled Compose descriptor, **but** coupled standalone Home Assistant Container installation to [U10](../architecture/unresolved-decisions.md#u10) (Secure Home control-plane credential strategy). |
| [`docs/operations/INDEX.md`](../operations/INDEX.md) & [`pi-bootstrap.md`](../operations/pi-bootstrap.md) | Lists *"Home Assistant installation and hardening"* as blocked on [U10](../architecture/unresolved-decisions.md#u10) credential strategy. | Forces the household owner to either delay standalone private Home Assistant setup until Secure Home control-plane integration (`ADR-0025`, `ADR-0026`, `#131`) completes, **or** install Home Assistant ad-hoc outside version control with unreviewed resource limits, logging, firewall rules, and backup procedures. |

Per root [`AGENTS.md`](../../AGENTS.md), a task prompt cannot authorize crossing an existing contract; when a governance boundary needs refinement, the correct output is a **Proposed ADR** — never a quiet edit to [`deploy/AGENTS.md`](../../deploy/AGENTS.md) or [`deploy/README.md`](../../deploy/README.md), and never an unauthorized file in [`deploy/`](../../deploy/README.md).

---

## Decision

### 1. Retain Debian 13 ARM64 + Docker Compose — explicitly reject reimaging with Home Assistant OS

`home-agent-pi` SHALL retain **Debian 13 (`trixie`) ARM64 + Docker Engine / Docker Compose** and run **Home Assistant Container** (`ghcr.io/home-assistant/home-assistant`, pinned strictly to an immutable `linux/arm64` SHA-256 manifest digest).

**Reimaging `home-agent-pi` with Home Assistant OS (HAOS) is explicitly rejected** for five architectural and security reasons:

1. **Preserves single-host Debian 13 + NVMe reproducibility ([ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md)):** The entire Pi host baseline (`docs/operations/pi-deployment-baseline.md`, `deploy/pi/`), including deterministic package verification, `ext4` `noatime` NVMe management, `fstrim.timer`, and `/opt/secure-home/provenance.json` checksum provenance, targets standard Debian 13 ARM64. Reimaging to HAOS destroys the standardized host OS.
2. **Preserves Secure Home control-plane and Household OpenFGA colocation:** [ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md) and Proposed [ADR-0026](ADR-0026-choose-household-openfga-topology.md) co-locate `services/control-plane` (L6/L7) and dedicated `household-openfga` on this same Raspberry Pi 5. HAOS is a closed Buildroot appliance designed to own the Docker daemon through Home Assistant Supervisor; running Secure Home control-plane containers beside HAOS either forces wrapping platform security services as HAOS add-ons (inverting trust and coupling control-plane availability to Supervisor) or running unsupported unmanaged containers on HAOS.
3. **Preserves host-level security controls that HAOS cannot cleanly express:** Debian 13 gives explicit, verifiable host control over default-deny `nftables` + `docker_user_guard` (`deploy/pi/nftables-home-pi.conf`), Linux `6.12` `noswap` `tmpfs` mounts (`/run/secure-home/secrets`), selective `systemd` service control (retaining `bluez`/`avahi-daemon` while disabling `ModemManager.service` and `cups*` only after confirming no operational dependencies, transitioning to headless `multi-user.target` with local console recovery preserved, and disabling automatic login during future authorized host prep), `unattended-upgrades`, hardened `/etc/docker/daemon.json` (`no-new-privileges`, `icc: false`, bounded `json-file` logs), kernel `cgroup` memory enforcement, and persistent capped `systemd-journald` — while keeping SSH hardening **optional and explicitly deferred** for Stage A so existing SSH auth, `authorized_keys`, `sudo`, and `tmux` workflows remain intact.
4. **Preserves strict Tailscale boundary isolation:** Under Debian 13, Tailscale runs at the host layer strictly for private operator/household reachability (never identity, never authorization, zero Tailscale Funnel) governed by host `nftables` and planned migration to a dedicated Tailscale server identity + restricted ACL policy before the **January 30, 2027** key expiry — avoiding HAOS add-on networking abstractions or accidental Funnel/cloud ingress exposure.
5. **Accepts the Container trade-off deliberately:** Home Assistant Container does not include Home Assistant Supervisor or the HAOS Add-on Store. That trade-off is acceptable and desirable here: any future companion daemon (e.g., Zigbee2MQTT, Matter Server, or ESPHome) is deployed explicitly as its own digest-pinned, resource-bounded Compose service or isolated LAN appliance under the same repository governance rather than via an opaque auto-updating add-on supervisor.

---

### 2. Smallest legitimate governance amendment (PROPOSED ONLY — NOT APPLIED BY THIS ADR)

To allow reviewed, version-controlled Home Assistant Container deployment descriptors in Git without weakening secret hygiene, household configuration privacy, or the coding-agent execution ban, this ADR proposes the **smallest legitimate amendment** to [`deploy/AGENTS.md`](../../deploy/AGENTS.md) and [`deploy/README.md`](../../deploy/README.md) (with a matching cross-reference update in [`deploy/compose/README.md`](../../deploy/compose/README.md)) — to be enacted **ONLY** in a separately authorized follow-up change **after** ADR-0028 is accepted.

#### Core artifact distinction

| Artifact class | Examples | Canonical home | Permitted in Git? |
|---|---|---|---|
| **Home Assistant Container deployment descriptor** | `deploy/home-assistant/docker-compose.yml` (pinned `linux/arm64` SHA-256 digest, CPU/memory/PID ceilings, `restart: unless-stopped`, `stop_grace_period: 60s`, bounded logging, non-privileged capability posture, local healthcheck), non-secret `.env.example`, `deploy/home-assistant/README.md` | [`deploy/home-assistant/`](../../deploy/README.md) (after ADR-0028 acceptance + Stage A authoring authorization) | **YES** (strictly non-secret, reviewed, digest-pinned, inert) |
| **Live household Home Assistant configuration & runtime state** | `configuration.yaml`, `automations.yaml`, `scripts.yaml`, `secrets.yaml`, `.storage/` (`auth`, `core.config_entries`, entity/device/area registries), `home-assistant_v2.db` SQLite recorder, onboarding tokens, owner credentials, integration API keys | Persistent Pi NVMe (`/var/lib/home-assistant/config`) + public-key-only `age` encrypted off-host backups (`age -e -R <pub.txt>`; private decryption key strictly off-Pi in **1Password**) | **NEVER** |

#### Exact proposed diff for [`deploy/AGENTS.md`](../../deploy/AGENTS.md) (NOT APPLIED YET)

```diff
 ## Do not

 - Write a Compose file, Dockerfile, or proxy configuration without an
   authorizing issue or task contract. The governing ADRs are accepted, but
   **acceptance is not authorization to deploy**, and host placement
   ([U4](../docs/architecture/unresolved-decisions.md#u4)) and Home Assistant
   credentials ([U10](../docs/architecture/unresolved-decisions.md#u10)) are still
   open.
-- Install Home Assistant or write its configuration.
+- Install or start Home Assistant on any host, or commit live household Home
+  Assistant configuration, UI state, onboarding credentials, `secrets.yaml`,
+  `.storage/` files, or recorder databases into Git. (Authoring an inert,
+  digest-pinned Home Assistant Container deployment descriptor under
+  `deploy/home-assistant/` is permitted only after ADR-0028 is accepted and a
+  scoped task contract authorizes it; running it remains strictly prohibited
+  for coding agents.)
 - Add a credential, an endpoint, or a tailnet address.
```

#### Exact proposed diff for [`deploy/README.md`](../../deploy/README.md) (NOT APPLIED YET)

```diff
 | [`compose/`](compose/) | Docker Compose definitions for the Pi control plane |
+| [`home-assistant/`](home-assistant/) | Inert, digest-pinned Home Assistant Container deployment descriptor (`docker-compose.yml`, non-secret `.env.example`, `README.md`) — runtime descriptor only, never household HA config or secrets (ADR-0028) |
 | [`traefik/`](traefik/) | Local ingress and internal routing configuration |
 ...
-- **Home Assistant configuration.** Home Assistant is not installed and its
-  configuration is not managed from this repository.
+- **Live household Home Assistant configuration and runtime state.**
+  `configuration.yaml`, `secrets.yaml`, `.storage/` auth/integration files,
+  onboarding tokens, owner credentials, and SQLite recorder data live
+  exclusively on persistent Pi NVMe (`/var/lib/home-assistant/config`) and
+  encrypted off-host backups — never in this repository. Only the inert,
+  non-secret container deployment descriptor (`deploy/home-assistant/`) may be
+  version-controlled here once ADR-0028 is accepted and authorized.
```

*(Non-normative alignment note: once ADR-0028 is accepted, [`deploy/compose/README.md`](../../deploy/compose/README.md) should likewise point to `deploy/home-assistant/` for standalone Stage A Home Assistant Container deployment so `deploy/compose/` stays focused on the Stage B Secure Home control-plane stack.)*

**Unchanged guardrail:** The core execution rule in [`deploy/AGENTS.md`](../../deploy/AGENTS.md) — *"Authoring is not deploying: You may write a deployment asset once the governing ADR is accepted. You may never run one"* — remains **100% intact and unweakened**. Live execution on `home-agent-pi` always requires a separate **operator execution authorization** (human owner or an explicitly authorized `home-agent-pi-operations` session).

---

### 3. Two-stage authorization boundary (Stage A vs. Stage B)

This ADR formally separates **Stage A (Standalone Home Assistant Container)** from **Stage B (Secure Home Control-Plane Read-Only Integration)** so the household owner can safely operate a hardened, private Home Assistant instance on `home-agent-pi` without prematurely weakening or bypassing any open control-plane security gate.

#### Stage A — Standalone Home Assistant Container installation & private owner onboarding (Track 4 Path 1B)

- **Scope:**
  1. Owner acceptance of ADR-0028 and authorization of the narrow `deploy/AGENTS.md` + `deploy/README.md` amendment and inert `deploy/home-assistant/` deployment descriptor (`docker-compose.yml`, `.env.example`, `README.md`) (**Path 1B**).
  2. Explicit **operator execution authorization** (human owner at local console/SSH or explicitly authorized `home-agent-pi-operations` session) to complete Stage A Pi host prerequisites (`cgroup_enable=memory cgroup_memory=1` + reboot, `/etc/docker/daemon.json`, persistent capped `journald`, `/var/lib/home-assistant/config`, retaining `bluez` & `avahi-daemon`, preserving existing SSH auth/`authorized_keys`/`sudo`/`tmux` with SSH hardening optional & explicitly deferred, disabling `ModemManager.service`/`cups*` only after confirming no operational dependencies, and external UniFi VLAN/static-DHCP alignment), enforce **Phase 1 onboarding lockdown** in host `nftables` `input` (dropping TCP `8123` on ALL non-loopback interfaces), pull the pinned `linux/arm64` digest, run `docker compose up -d`, complete private owner onboarding + TOTP MFA **exclusively over an authorized operator SSH local port-forward** (`ssh -N -L 127.0.0.1:8123:127.0.0.1:8123 home-pi` → `http://127.0.0.1:8123`, storing owner credentials and `age` private key in **1Password**), take the first verified public-key-only `age -e -R` encrypted off-host backup, and **only then** transition host `nftables` `input` to **Phase 2 post-onboarding household LAN/discovery rules**.
- **Explicit proof of independence from Stage B gates and external platform services:**

| Potential gate / coupling | Required for Stage A? | Proof of independence |
|---|---|---|
| **Proposed [ADR-0025](ADR-0025-select-home-assistant-credential-strategy.md) (`U10` / Issue #15) — live read-token creation & Bitwarden (`bws`)** | **NO** | Stage A creates **zero** Secure Home service accounts (`svc_platform_ha_read`), mints **zero** LLATs for `services/control-plane`, mounts **zero** files from `/run/secure-home/secrets/`, requires **zero** Bitwarden Secrets Manager setup (operator credentials live in **1Password** per the `solar-pi` model), and runs zero Secure Home client code against Home Assistant. Only the human owner's private UI account + MFA exist on Home Assistant. |
| **Proposed [ADR-0026](ADR-0026-choose-household-openfga-topology.md) (`U8` / Issue #13) — OpenFGA deployment** | **NO** | Standalone Home Assistant Container operates strictly as a private household device hub accessed by the human owner (Phase 1 via SSH loopback tunnel; Phase 2 via LAN/Tailscale per host `nftables` + UniFi policy). It makes zero OpenFGA calls and does not route through Secure Home L6/L7. |
| **PR #131 / [ADR-0021](ADR-0021-establish-machine-readable-governance-state.md) governance-registry activation** | **NO** (for Stage A runtime operation) | Standalone Home Assistant Container has zero runtime coupling to `governance/state.json`, governance projections, or control-plane policy enforcement. *(In-repo acceptance of ADR-0028 itself follows the repository's governed ADR transition rules without reusing expired [ADR-0024](ADR-0024-permit-one-atomic-pre-registry-governance-acceptance-bridge.md) and without activating PR #131 as a side effect.)* |
| **Agent runner execution & workload identity (Proposed [ADR-0027](ADR-0027-select-agent-run-workload-identity.md) / `U2`, `U3`, Proposed [ADR-0020](ADR-0020-place-runner-control-by-workload-class.md) / `U4`, L9)** | **NO** | Zero agent runner sandboxes, zero adapters, zero workload-identity issuers, and zero `runner-control` processes run or connect to Home Assistant during Stage A. |
| **Gridwise energy-intelligence integration** | **NO** | Standalone Home Assistant Container has zero runtime, credential, or network coupling to Gridwise ([ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md)). |

#### Stage B — Secure Home control-plane read-only integration with Home Assistant

- **Scope:** Connecting `services/control-plane`'s `ReadOnlyHomeAssistantClient` (landed offline in PR #160 / Issue #29) to Pi-local Home Assistant over `/api/websocket` using the closed 7-command read-only allowlist.
- **Strictly gated on ALL of the following:**
  1. Formal acceptance of Proposed [ADR-0025](ADR-0025-select-home-assistant-credential-strategy.md) ([U10](../architecture/unresolved-decisions.md#u10) / Issue #15) and operator-side creation of the dedicated non-admin `local_only: true` `svc_platform_ha_read` user + bounded LLAT delivered atomically into `noswap` `tmpfs` `/run/secure-home/secrets/ha_read_token` (`0400`, owned by `secure-home`).
  2. Formal acceptance of Proposed [ADR-0026](ADR-0026-choose-household-openfga-topology.md) ([U8](../architecture/unresolved-decisions.md#u8) / Issue #13), empirical `home-agent-pi` OpenFGA SQLite benchmarks, and authorized Household OpenFGA deployment.
  3. `#131` / ADR-0021 governance readiness and an explicit Stage B live-integration deployment authorization task contract.
  4. Narrow `nftables` `input` rule permitting **only** the `control-plane` bridge subnet (`control_plane_ingress`) → `8123/tcp` (still denying B4 runner sandboxes and external/WAN sources).

---

### 4. Container runtime, isolation, resource, network, privilege, and radio contract

Every future Home Assistant Container deployment descriptor under `deploy/home-assistant/` and every Stage A operational execution MUST enforce the following invariants (full operator procedures live in [`docs/operations/home-assistant-container-lifecycle.md`](../operations/home-assistant-container-lifecycle.md)):

1. **Immutable ARM64 image digest:** Official image `ghcr.io/home-assistant/home-assistant` pinned strictly to an immutable `linux/arm64` SHA-256 manifest digest (`@sha256:<64-hex>`). Floating tags (`:stable`, `:latest`, `:2026.x`) are prohibited in tracked descriptors.
2. **Strict NVMe filesystem & secret separation:**
   - Home Assistant persistent state lives exclusively under `/var/lib/home-assistant/config` (and root-owned `0700` backup staging `/var/lib/home-assistant/backups`).
   - Home Assistant NEVER mounts `/var/lib/secure-home/`, `/opt/secure-home/`, `/run/secure-home/secrets/`, or `/var/run/docker.sock`.
   - `services/control-plane`, `household-openfga`, `services/runner-control`, and B4 agent sandboxes NEVER mount `/var/lib/home-assistant/config`.
3. **Timezone & clock synchronization:** `TZ=America/Chicago` explicitly set on the container; host clock synchronized via `systemd-timesyncd` (`timedatectl status`).
4. **Enforced resource ceilings & bounded storage growth:**
   - **Hard host prerequisite:** Enable `cgroup_enable=memory cgroup_memory=1` in `/boot/firmware/cmdline.txt`, reboot, and verify `docker info --format '{{.MemoryLimit}}'` returns `true` before starting Home Assistant.
   - **Target limits (Raspberry Pi 5, `7.9 GiB` RAM, 4 cores):** `cpus: '2.00'`, `memory: 2048M` (`mem_limit`), `reservations.memory: 512M` (`mem_reservation`), `pids: 256` (`pids_limit`) — preserving `>= 2 GiB` OS/page-cache headroom alongside `control-plane` (`512M`) and `household-openfga` (`256M`).
   - **Bounded logs & recorder:** `/etc/docker/daemon.json` + per-service `logging:` (`json-file`, `max-size: 10m`, `max-file: 5`, `compress: true`), persistent capped `systemd-journald` (`99-secure-home.conf` overriding `40-rpi-volatile-storage.conf`), and HA `recorder:` purge retention (`purge_keep_days: 14`, `auto_purge: true`).
5. **Restart, graceful shutdown, and local health check:** `restart: unless-stopped` (for unattended household recovery after power restoration while honoring intentional operator `docker compose stop`), `stop_grace_period: 60s` (preventing `SIGKILL` SQLite WAL corruption during `EVENT_HOMEASSISTANT_FINAL_WRITE`), and a local `127.0.0.1:8123` HTTP healthcheck paired with restart-count observability.
6. **Two-phase `network_mode: host` firewall contract under host `nftables` (aligned across descriptor, ADR, and runbook):**
   - Adopt `network_mode: host` as the default for Home Assistant Container so local household mDNS (`5353/udp`), SSDP (`1900/udp`), DHCP/ARP discovery, HomeKit, Matter/Thread IPv6 link-local multicast, and local LAN device protocols function reliably without fragile bridge/reflector workarounds.
   - **Critical filtering boundary:** Because `network_mode: host` places Home Assistant directly in the host network namespace, Docker's `DOCKER-USER` `forward` chain does **NOT** filter Home Assistant traffic — the host **`nftables` `inet secure_home_host input`** chain (`policy drop`) is the authoritative packet filter for `8123/tcp`, `5353/udp`, `1900/udp`, and all inbound LAN/tailnet traffic, complemented externally by UniFi VLAN/firewall controls.
   - **Phase 1 (Temporary Unclaimed Onboarding Lock-Down):** While Home Assistant is unclaimed, host `nftables` `input` **explicitly drops TCP `8123` on ALL non-loopback interfaces** (zero household LAN and zero Tailscale exposure to `:8123`!) while allowing loopback (`iifname "lo" accept`). The owner onboards **exclusively** through an explicitly authorized operator SSH local port-forward (`ssh -N -L 127.0.0.1:8123:127.0.0.1:8123 home-pi` → `http://127.0.0.1:8123`), creates the strong unique owner account + TOTP MFA (stored in **1Password**), and captures the first verified `age -e -R` encrypted backup.
   - **Phase 2 (Post-Onboarding Household Network & Device Discovery Policy):** Applied **ONLY AFTER** owner account + TOTP MFA + first encrypted backup are confirmed: permits `8123/tcp` from `$LAN_SUBNET` on `$LAN_IFACE` and/or `$TAILSCALE_CGNAT` (`100.64.0.0/10`) on `$TAILSCALE_IFACE` per UniFi + host `nftables` policy, permits discovery UDP (`5353`, `1900`) strictly on `$LAN_IFACE` from `$LAN_SUBNET`, and keeps WAN, untrusted VLANs, and Tailscale Funnel unconditionally blocked.
   - Reaffirm [ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md) / [`trust-boundaries.md`](../architecture/trust-boundaries.md): `network_mode: host` loopback reachability to future `control-plane` (`127.0.0.1:3000`) conveys **zero** authority; `household-openfga` remains strictly isolated on an `internal: true` Docker bridge with zero host ports.
7. **Minimum necessary privileges (NEVER `privileged: true`):** Explicitly ban `privileged: true`; enforce `no-new-privileges:true` and `cap_drop: [ALL]` with only the minimal empirically verified `cap_add` set required by Home Assistant Container's `s6-overlay` init, excluding `SYS_ADMIN`, `SYS_MODULE`, `SYS_PTRACE`, `SYS_RAWIO`, and omitting `NET_RAW` / `NET_ADMIN` by default unless explicitly required by an opted-in integration.
8. **Bluetooth, Avahi, and conditional USB radio strategy:**
   - **Retain host `bluez` and `avahi-daemon`** on `home-agent-pi` per the owner's Track 4 direction. Keep container-side `/run/dbus:/run/dbus:ro` read-only and opt-in (preferring ESPHome Bluetooth Proxies if whole-house BLE without host D-Bus mounting is desired).
   - **Conditional `ModemManager.service` (and `cups*` printing) disabling:** Do **not** treat `ModemManager.service` masking as an unconditional Stage A prerequisite while zero USB radio sticks are attached (aligning with PR #181's opt-in `--disable-modem-manager`). Disable and mask `ModemManager.service` **after** confirming no cellular/modem operational dependency exists and **strictly before** attaching any future Zigbee/Z-Wave/Thread USB coordinator; map future coordinators solely via deterministic `/dev/serial/by-id/<USB_COORDINATOR_ID>` paths in Compose `devices:` (never `/dev/ttyUSB0`, never `/dev/ttyACM0`, never `privileged: true`).
9. **Public-key-only `age` backups, schema-safe rollback, and unverified-until-drilled rebuild:**
   - Always capture SQLite consistently (clean `docker compose stop` or `sqlite3 ... ".backup ..."` + fail-closed `PRAGMA integrity_check;` = `"ok"`), encrypt on-host using **public-key-only `age`** (`age -e -R <pub.txt>`, with the private decryption key strictly off the Pi NVMe in **1Password** + offline recovery sheet), and retain off-host copies.
   - Never downgrade the Home Assistant image digest across a SQLite recorder schema migration without restoring the matching pre-upgrade snapshot.
   - Treat bare-metal hardware restore as **unverified** until an authorized live recovery drill completes on clean/replacement media.

#### Host isolation and Stage A → Stage B boundary architecture

```mermaid
flowchart TB
    OP["Authorized operator workstation (Phase 1 SSH tunnel: ssh -N -L 127.0.0.1:8123:127.0.0.1:8123 home-pi; 1Password vault)"]
    LAN["Household LAN (UniFi VLAN + LAN_SUBNET on eth0)"]
    TS["Private Tailscale (100.64.0.0/10 on tailscale0; NO Funnel; dedicated server identity before 2027-01-30)"]
    WAN["Public Internet / WAN (BLOCKED)"]

    subgraph PI["Raspberry Pi 5 (Debian 13 ARM64, NVMe, cgroup memory enabled, nftables policy drop)"]
        NFT["Host nftables input chain (governs network_mode: host; DOCKER-USER does NOT filter HA)"]

        subgraph STAGEA["Stage A — Standalone Home Assistant Container (zero Secure Home / OpenFGA / Runner / Gridwise coupling)"]
            HA["Home Assistant Container (pinned linux/arm64 digest, network_mode: host, no privileged, 2 CPU / 2048M / 256 PIDs, 60s stop grace)"]
            HACONFIG["NVMe /var/lib/home-assistant/config (household YAML, .storage/, SQLite recorder — NEVER in Git)"]
            HABAK["Root 0700 /var/lib/home-assistant/backups (age -e -R public-key encrypted before off-host transfer)"]
        end

        subgraph STAGEB["Stage B ONLY — Gated on ADR-0025 + ADR-0026 + #131 + Auth"]
            CP["services/control-plane (bridge network, 127.0.0.1:3000, 1 CPU / 512M)"]
            FGA["household-openfga (internal: true bridge, ZERO host ports, 0.5 CPU / 256M)"]
            SECRETS["noswap tmpfs /run/secure-home/secrets (0400 ha_read_token, openfga keys)"]
            SHDATA["NVMe /var/lib/secure-home (openfga SQLite, audit-buffer)"]
        end
    end

    OFFHOST["Off-host encrypted backup storage (age private key in 1Password, NEVER on Pi)"]

    WAN -.->|"DROPPED by UniFi + nftables"| NFT
    OP -->|"Phase 1 onboarding ONLY: SSH 22/tcp -> lo 127.0.0.1:8123 (non-lo 8123 DROPPED)"| NFT
    LAN -->|"Phase 2 post-onboarding ONLY: 8123/tcp + LAN mDNS/SSDP"| NFT
    TS -->|"Phase 2 post-onboarding ONLY: 8123/tcp + 22/tcp SSH"| NFT
    NFT --> HA
    HA <-->|"bind mount /config"| HACONFIG
    HACONFIG -->|"consistent snapshot + age -e -R"| HABAK
    HABAK -->|"encrypted archive only"| OFFHOST

    CP -.->|"Stage B ONLY: narrow br-* to 8123/tcp (7-cmd read-only WS, svc_platform_ha_read)"| HA
    CP -.->|"Stage B ONLY: internal authz_internal"| FGA
    SECRETS -.->|"Stage B ONLY: 0400 read-only mount (NEVER mounted in HA)"| CP
    SHDATA -.->|"Stage B ONLY (NEVER mounted in HA)"| FGA
```

---

### 5. Authorization matrix

| Tier | Scope | Governing prerequisites | Permitted right now? |
|---|---|---|---|
| **(a) Permitted Today (this PR)** | Proposed `ADR-0028`, [`docs/operations/home-assistant-container-lifecycle.md`](../operations/home-assistant-container-lifecycle.md), index entries in [`docs/decisions/INDEX.md`](INDEX.md) and [`docs/operations/INDEX.md`](../operations/INDEX.md), and governed OpenSpec package [`openspec/changes/home-assistant-container-lifecycle/`](../../openspec/changes/home-assistant-container-lifecycle/proposal.md) | Track 4 task contract; zero changes to `deploy/AGENTS.md`, `deploy/README.md`, `deploy/`, or `home-agent-pi` | **YES** |
| **(b) Requires Next Authorization Step (Stage A Repo Authoring)** | Narrow amendment to [`deploy/AGENTS.md`](../../deploy/AGENTS.md), [`deploy/README.md`](../../deploy/README.md), and [`deploy/compose/README.md`](../../deploy/compose/README.md); authoring inert, digest-pinned `deploy/home-assistant/` (`docker-compose.yml`, non-secret `.env.example`, `README.md`) | Formal owner acceptance of `ADR-0028` + explicit Stage A authoring task contract | **NO** (blocked on ADR-0028 acceptance + authoring task contract) |
| **(c) Requires Operator Execution Authorization (Stage A Live Launch & Two-Phase Onboarding)** | Live host prep on `home-agent-pi` (`cgroup_enable=memory cgroup_memory=1` + reboot, `/etc/docker/daemon.json`, persistent capped `journald`, `/var/lib/home-assistant/config`, retaining `bluez`/`avahi-daemon`, SSH hardening optional & deferred, conditional `ModemManager`/`cups*` disable only after dependency check), Phase 1 onboarding lockdown (`nftables` drops non-loopback `8123/tcp`), `docker compose up -d`, private owner onboarding via `ssh -N -L 127.0.0.1:8123:127.0.0.1:8123 home-pi` + 1Password MFA, first `age -e -R` encrypted off-host backup, then Phase 2 post-onboarding `nftables` rules | Human owner execution or explicitly authorized `home-agent-pi-operations` session; **independent of ADR-0025, ADR-0026, `#131`, agent runners, workload identity, and Gridwise** | **NO** (coding agents may never run live deployments) |
| **(d) Requires Stage B Governance Gates (Secure Home Read-Only Integration)** | Creating `svc_platform_ha_read`, materializing `/run/secure-home/secrets/ha_read_token`, opening narrow `br-*` → `8123/tcp` `nftables` rule, wiring `ReadOnlyHomeAssistantClient` and `household-openfga` | Formal acceptance of Proposed [ADR-0025](ADR-0025-select-home-assistant-credential-strategy.md) (`U10` / `#15`), Proposed [ADR-0026](ADR-0026-choose-household-openfga-topology.md) (`U8` / `#13`) + Pi benchmarks, `#131` governance readiness, and explicit Stage B deployment authorization | **NO** (blocked on Stage B governance gates) |

---

## Consequences

**Positive.**

- Unblocks a clean, reviewed, security-hardened Stage A Home Assistant Container deployment path without compromising [U10](../architecture/unresolved-decisions.md#u10), [U8](../architecture/unresolved-decisions.md#u8), or `#131` governance boundaries.
- Eliminates the false dichotomy between "delay Home Assistant until the entire control plane launches" and "install Home Assistant ad-hoc outside version control."
- Preserves Debian 13 ARM64 + NVMe reproducibility, `nftables`, `noswap` `tmpfs` secrets, and control-plane colocation on the fixed Pi 5 hardware.
- Forces empirical resolution of the `home-agent-pi` memory-cgroup kernel gap before any Home Assistant container can contend with the Pi's RAM.
- Keeps household configuration, UI state, onboarding tokens, `.storage/auth`, and SQLite recorder permanently out of Git and strictly separated from `/var/lib/secure-home/` and `/run/secure-home/secrets/`.

**Negative.**

- Home Assistant Container provides no Supervisor or HAOS Add-on Store; future companion services (e.g., Zigbee2MQTT, Matter Server) require explicit Compose descriptors and digest pinning.
- Running Home Assistant with `network_mode: host` places the container in the host network namespace, making host `nftables` maintenance load-bearing for reachability and requiring careful `s6-overlay` capability verification during Stage A operator acceptance testing.
- Operators assume direct responsibility for controlled digest upgrades, encrypted off-host backups, and periodic restore drills rather than relying on HAOS built-in Supervisor snapshots.

**Neutral.**

- Changes zero accepted ADRs, resolves zero items in U1–U11, and introduces zero runtime dependencies in TypeScript or Python workspace packages.

---

## Alternatives considered

1. **Reimage `home-agent-pi` with Home Assistant OS (HAOS).**
   - *Rejected:* Destroys the Debian 13 ARM64 host baseline required by [ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md) and Track 3 (`deploy/pi/`), prevents clean host-level `nftables` / `noswap` `tmpfs` / `systemd` hardening and configuration provenance, and forces Secure Home control-plane + OpenFGA services into either unsupported sidecar containers or Supervisor-coupled add-ons.
2. **Install Home Assistant Supervised on Debian 13.**
   - *Rejected:* Home Assistant Supervised imposes strict, brittle host-daemon requirements (NetworkManager, OS-Agent, systemd-resolved, AppArmor, exact Debian version constraints), has been deprecated/unsupported for general Linux distributions by the Home Assistant project, and conflicts directly with our hardened minimal Debian 13 + `nftables` + masked-services baseline.
3. **Purchase and operate a dedicated second Raspberry Pi exclusively for Home Assistant.**
   - *Rejected:* Contradicts the fixed single-Pi household hardware baseline in [ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md) (`home-agent-pi` has `~7.3 GiB` free RAM and `~212 GiB` free NVMe — ample headroom for Home Assistant Container + `control-plane` + `household-openfga`), adds second-host patching/UPS/backup overhead, and moves B6 traffic across an extra LAN hop without improving authorization semantics.
4. **Run Home Assistant Container on an isolated Docker bridge network instead of `network_mode: host`.**
   - *Rejected as default:* Breaks multicast/broadcast discovery protocols (mDNS `5353/udp`, SSDP `1900/udp`, DHCP/ARP snooping, HomeKit, Matter/Thread IPv6 link-local multicast) required by common household devices unless fragile host mDNS reflectors or `macvlan` routing hacks are added. Documented explicitly in [`docs/operations/home-assistant-container-lifecycle.md`](../operations/home-assistant-container-lifecycle.md) as a narrower opt-in fallback for deployments with zero multicast/local-discovery devices.
5. **Commit Home Assistant `configuration.yaml` into this repository (GitOps for household config).**
   - *Rejected:* Mixes private household layout, device names, integration choices, and high-churn UI-managed YAML/.storage state into the platform engineering repository, increases accidental secret-leak risk (`secrets.yaml`, webhook URLs, entity identifiers), and violates [`deploy/README.md`](../../deploy/README.md)'s separation between platform deployment descriptors and household runtime state.
6. **Keep `deploy/AGENTS.md` unchanged and treat Home Assistant Container as completely out-of-repo.**
   - *Rejected:* Leaves image digest pinning, CPU/memory/PID ceilings, `stop_grace_period: 60s`, log caps, capability bans, and `nftables` alignment undocumented and unreviewed — creating drift between the Pi control-plane baseline and the heaviest co-located container on the Pi.

---

## Security implications

- **Unclaimed onboarding protected by Phase 1 loopback lock-down:** Unclaimed Home Assistant `:8123` is **never** exposed on household LAN or Tailscale. Host `nftables` `input` explicitly drops TCP `8123` on all non-loopback interfaces during Phase 1 so the owner completes initial account creation + TOTP MFA (stored in **1Password**) exclusively over an authorized operator SSH local port-forward (`ssh -N -L 127.0.0.1:8123:127.0.0.1:8123 home-pi` → `http://127.0.0.1:8123`) before Phase 2 LAN/Tailscale rules are enabled.
- **Host-network blast radius bounded by defense in depth:** `network_mode: host` means Docker's `DOCKER-USER` `forward` chain does **not** filter Home Assistant traffic, and allows Home Assistant to reach host loopback interfaces (`127.0.0.1`). This does **not** weaken platform trust boundaries because: (a) [`trust-boundaries.md`](../architecture/trust-boundaries.md) enforces cryptographic caller authentication + live OpenFGA authorization on every `control-plane` endpoint regardless of source IP; (b) `household-openfga` binds exclusively to an `internal: true` Docker bridge with zero host ports; and (c) host `nftables` `input` (`policy drop`) plus external UniFi VLAN/firewall policy restrict Phase 2 access to `:8123` strictly to `$LAN_SUBNET` and `$TAILSCALE_CGNAT` (zero WAN, zero Tailscale Funnel).
- **Non-privileged container posture:** Banning `privileged: true`, `/var/run/docker.sock`, wholesale `/dev` mounts, and dangerous Linux capabilities (`SYS_ADMIN`, `SYS_MODULE`, `SYS_PTRACE`, `SYS_RAWIO`) prevents a compromised Home Assistant integration from escaping directly to Pi host root.
- **Filesystem & secret isolation:** Strictly disjoint host paths (`/var/lib/home-assistant/config` vs. `/var/lib/secure-home/` vs. `/run/secure-home/secrets/`) guarantee Home Assistant never reads Secure Home's `ha_read_token`, OpenFGA preshared keys, `BWS_ACCESS_TOKEN`, or agent workload signing keys, while `control-plane` and B4 sandboxes never read Home Assistant's `.storage/auth` or `secrets.yaml`.
- **Home Assistant integration hygiene:** Consistent with Proposed [ADR-0025 §2.4](ADR-0025-select-home-assistant-credential-strategy.md), Stage A onboarding prohibits enabling arbitrary command-execution integrations (`shell_command`, `command_line` services, unguarded `rest_command`) without separate review, and enables HTTP IP banning (`ip_ban_enabled: true`) plus mandatory owner TOTP MFA.
- **Public-key-only `age` off-host backups with off-Pi key custody:** Encrypting backups on-host via `age -e -R <pub.txt>` (private key stored exclusively in **1Password** + offline recovery sheet, never on Pi NVMe) protects `.storage/auth`, device tokens, and household occupancy history if off-host backup storage or the Pi itself is compromised.

---

## Availability implications

- **100% local-first Stage A operation:** Home Assistant Container runs directly on `home-agent-pi` NVMe and household LAN with zero dependency on WAN, Tailscale coordination servers, VPS, shared edge, Keycloak, OpenFGA, or cloud services ([ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md), [ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md)).
- **Control-path protection against memory/log exhaustion:** Enabling `cgroup_enable=memory cgroup_memory=1` + enforcing `memory: 2048M` / `cpus: '2.00'` / `pids: 256` + capping Docker logs (`10m` × `5`), `journald` (`512M`), and SQLite recorder retention (`14` days) prevents a runaway Home Assistant integration from OOM-killing or disk-filling the co-located control plane.
- **SQLite crash & upgrade safety:** `stop_grace_period: 60s` protects `home-assistant_v2.db` WAL checkpointing during shutdown/reboot; consistent backups + mandatory pre-upgrade snapshots prevent irreversible corruption across one-way recorder schema migrations.
- **Recovery verification honesty:** Bare-metal restore to replacement Pi 5 + NVMe hardware is documented step-by-step in [`docs/operations/home-assistant-container-lifecycle.md`](../operations/home-assistant-container-lifecycle.md), and is explicitly classified as **UNVERIFIED** until an authorized live recovery drill completes on replacement/clean media.

---

## Validation and follow-up obligations

### Acceptance reconciliation checklist (in the accepting change ONLY — never before)

- **O1 — Governed acceptance transition:** Execute acceptance strictly through the governed [ADR-0021](ADR-0021-establish-machine-readable-governance-state.md) / [ADR-0023](ADR-0023-separate-governance-decision-dates-from-git-commit-timestamps.md) path once active. **Never** reuse the permanently expired [ADR-0024](ADR-0024-permit-one-atomic-pre-registry-governance-acceptance-bridge.md) bridge and do **not** activate PR #131 as a side effect.
- **O2 — Documentation index reconciliation (at acceptance):** Move ADR-0028 from *Under review* to *Implementation decisions* in [`docs/decisions/INDEX.md`](INDEX.md), add `### ADR-0028 acceptance record`, and update the *Which ADRs apply* mapping.

### Post-acceptance Stage A & Stage B verification obligations

| # | Obligation | Stage / Gate |
|---|---|---|
| **HA-O1** | Apply the exact narrow amendment to [`deploy/AGENTS.md`](../../deploy/AGENTS.md), [`deploy/README.md`](../../deploy/README.md), and [`deploy/compose/README.md`](../../deploy/compose/README.md) and author inert `deploy/home-assistant/` (`docker-compose.yml`, `.env.example`, `README.md`), passing `docker compose config`, `bash scripts/validate-scaffold.sh`, and `bash scripts/scan-secrets.sh`. | Stage A Repo Authoring (Tier b) |
| **HA-O2** | Add a static scaffold/manifest check ensuring `deploy/home-assistant/docker-compose.yml` pins an immutable `@sha256:` digest, declares CPU/memory/PID limits, sets `stop_grace_period`, forbids `privileged: true`, forbids mounting `/run/secure-home/secrets` or `/var/lib/secure-home`, and contains zero secrets or real private IPs. | Stage A Repo Authoring (Tier b) |
| **HA-O3** | On `home-agent-pi` (operator-executed only), verify `cgroup_enable=memory cgroup_memory=1` (`docker info --format '{{.MemoryLimit}}'` = `true`), Phase 1 `nftables` `input` lock-down dropping all non-loopback `8123/tcp`, operator SSH local-forward onboarding + 1Password MFA + first `age -e -R` encrypted backup, transition to Phase 2 `nftables` LAN/Tailscale rules with WAN/Funnel blocked, empirical `s6-overlay` minimal `cap_add` verification against the pinned ARM64 digest, `stop_grace_period: 60s` clean SQLite shutdown, and conditional `ModemManager.service` masking (only after confirming no modem dependency and strictly before attaching any USB radio coordinator). | Stage A Operator Execution (Tier c) |
| **HA-O4** | Execute and record an authorized **live backup decryption + replacement-hardware/clean-directory restore drill** (plus pre-upgrade rollback verification) to retire the "unverified restore" caveat in [`docs/operations/home-assistant-container-lifecycle.md`](../operations/home-assistant-container-lifecycle.md). | Stage A Post-Launch Drill (Tier c) |
| **HA-O5** | Keep Stage B control-plane integration (`svc_platform_ha_read`, `/run/secure-home/secrets/ha_read_token`, narrow `br-*` → `8123/tcp` `nftables` rule, `ReadOnlyHomeAssistantClient` wiring) strictly blocked until Proposed [ADR-0025](ADR-0025-select-home-assistant-credential-strategy.md), Proposed [ADR-0026](ADR-0026-choose-household-openfga-topology.md), `#131` readiness, and Stage B deployment authorization are satisfied. | Stage B Governance Gate (Tier d) |

- **Promotion determination ([ADR-0014](ADR-0014-promote-durable-lessons-into-canonical-architecture-and-portable-knowledge.md)):** The runtime packaging choice, narrow governance boundary, and Stage A / Stage B authorization separation belong canonically in this ADR (`docs/decisions/`). The human operational lifecycle procedures (host prep, onboarding, `nftables`, radio strategy, backup encryption, upgrade rollback, and hardware restore) belong canonically in [`docs/operations/home-assistant-container-lifecycle.md`](../operations/home-assistant-container-lifecycle.md). No `knowledge/` projection is authorized while ADR-0028 is `Proposed`, `knowledge/runbooks/` requires explicit per-module allowlisting ([ADR-0016](ADR-0016-hybrid-admission-assurance-for-prohibited-content.md) §7a), and credentials/live household configurations are permanently prohibited from `knowledge/` ([ADR-0010](ADR-0010-use-okf-for-portable-knowledge-only.md)).

---

## References

- [ADR-0001](ADR-0001-adopt-security-first-architecture.md) ·
  [ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md) ·
  [ADR-0004](ADR-0004-treat-agents-as-clients.md) ·
  [ADR-0005](ADR-0005-separate-capability-authorization-and-safety.md) ·
  [ADR-0008](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md) ·
  [ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md) ·
  [ADR-0010](ADR-0010-use-okf-for-portable-knowledge-only.md) ·
  [ADR-0011](ADR-0011-keep-coding-agent-images-provider-specific.md) ·
  [ADR-0014](ADR-0014-promote-durable-lessons-into-canonical-architecture-and-portable-knowledge.md) ·
  [ADR-0016](ADR-0016-hybrid-admission-assurance-for-prohibited-content.md) ·
  [ADR-0020](ADR-0020-place-runner-control-by-workload-class.md) ·
  [ADR-0021](ADR-0021-establish-machine-readable-governance-state.md) ·
  [ADR-0023](ADR-0023-separate-governance-decision-dates-from-git-commit-timestamps.md) ·
  [ADR-0024](ADR-0024-permit-one-atomic-pre-registry-governance-acceptance-bridge.md) ·
  [ADR-0025](ADR-0025-select-home-assistant-credential-strategy.md) ·
  [ADR-0026](ADR-0026-choose-household-openfga-topology.md) ·
  [ADR-0027](ADR-0027-select-agent-run-workload-identity.md)
- [`AGENTS.md`](../../AGENTS.md) ·
  [`deploy/AGENTS.md`](../../deploy/AGENTS.md) ·
  [`deploy/README.md`](../../deploy/README.md) ·
  [`deploy/compose/README.md`](../../deploy/compose/README.md)
- [`docs/architecture/trust-boundaries.md`](../architecture/trust-boundaries.md) ·
  [`docs/architecture/degraded-mode.md`](../architecture/degraded-mode.md) ·
  [`docs/architecture/unresolved-decisions.md`](../architecture/unresolved-decisions.md)
- [`docs/operations/home-assistant-container-lifecycle.md`](../operations/home-assistant-container-lifecycle.md) ·
  [`docs/operations/pi-bootstrap.md`](../operations/pi-bootstrap.md) ·
  [`docs/operations/INDEX.md`](../operations/INDEX.md)
- Track 3 Pi host-hardening baseline (merged PR #172): [`docs/operations/pi-deployment-baseline.md`](../operations/pi-deployment-baseline.md), [`deploy/pi/README.md`](../../deploy/pi/README.md), [`deploy/pi/nftables-home-pi.conf`](../../deploy/pi/nftables-home-pi.conf), [`deploy/pi/docker-daemon.json`](../../deploy/pi/docker-daemon.json), [`deploy/pi/journald-secure-home.conf`](../../deploy/pi/journald-secure-home.conf), [`deploy/pi/docker-compose.template.yml`](../../deploy/pi/docker-compose.template.yml)
- [`openspec/changes/home-assistant-container-lifecycle/proposal.md`](../../openspec/changes/home-assistant-container-lifecycle/proposal.md)
- [Decision Index](INDEX.md)
