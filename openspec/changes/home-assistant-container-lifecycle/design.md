# Design: home-assistant-container-lifecycle

## Context

This design implements the planning architecture for
[`proposal.md`](proposal.md) and
[`specs/home-assistant-container-lifecycle/spec.md`](specs/home-assistant-container-lifecycle/spec.md),
captured canonically in Proposed
[`docs/decisions/ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md`](../../../docs/decisions/ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md)
and operationally in
[`docs/operations/home-assistant-container-lifecycle.md`](../../../docs/operations/home-assistant-container-lifecycle.md).

It resolves the structural tension between running a hardened, reproducible
Home Assistant Container on `home-agent-pi` (Debian 13 ARM64 + NVMe + Docker
Compose) and preserving every existing repository safety boundary until the
repository owner explicitly accepts ADR-0028 and authorizes follow-up work.

## Goals

1. Keep `home-agent-pi` on Debian 13 ARM64 + Docker Compose, aligned 100% with
   ADR-0002 and the sibling Track 3 Pi host baseline (`deploy/pi/`).
2. Propose the smallest legitimate `deploy/` governance amendment distinguishing
   inert version-controlled container descriptors from non-Git household state
   — without modifying `deploy/AGENTS.md` or `deploy/README.md` prematurely.
3. Prove cleanly that **Stage A (standalone private Home Assistant Container)**
   is independent of **Stage B (Secure Home control-plane read-only
   integration)** so private owner setup never forces premature relaxation of
   Proposed ADR-0025 (`U10`), Proposed ADR-0026 (`U8`), `#131`, or agent runner
   gates.
4. Close every empirically observed `home-agent-pi` pre-launch gap (`memory`
   cgroup disabled, `ModemManager.service` active, inactive `nftables`,
   volatile `journald`, absent `/etc/docker/daemon.json`) through concrete,
   idempotent operator procedures.
5. Guarantee zero secrets, zero real private IPs, zero real MAC addresses, and
   zero real tailnet names in any tracked artifact.

## Non-Goals

- Editing `deploy/AGENTS.md`, `deploy/README.md`, or `deploy/compose/README.md`
  in PR-1.
- Creating `deploy/home-assistant/docker-compose.yml` or Home Assistant
  `configuration.yaml` in PR-1.
- Executing any command on `home-agent-pi` or starting containers.
- Changing any ADR status or resolving any item in `U1–U11`.

## Current Architecture

Before this change:

- `home-agent-pi` is an observed Raspberry Pi 5 (`aarch64`, Debian 13.2,
  Docker `29.7.1`, Compose `v5.3.1`, `7.9 GiB` RAM, `238.5 GiB` NVMe) with no
  Home Assistant installed, `memory` cgroup disabled, `ModemManager.service`
  active, and `nftables` inactive.
- `deploy/AGENTS.md` and `deploy/README.md` categorically forbid installing
  Home Assistant or managing its configuration from this repository, while
  `deploy/compose/README.md` anticipated a Home Assistant Compose definition
  behind `U10`.
- `services/control-plane/src/home-assistant/` contains the offline-only
  `ReadOnlyHomeAssistantClient` (PR #160 / Issue #29), not wired into default
  bootstrap and holding zero live credentials.
- No ADR or operational lifecycle runbook governs Home Assistant Container
  hosting, resource caps, LAN discovery firewalling, Bluetooth/USB radio
  isolation, encrypted off-host backup, schema-safe rollback, or hardware
  restore.

## Proposed Architecture

```text
Household LAN (LAN_SUBNET on eth0) ──┐
                                     ▼
Private Tailscale (100.64.0.0/10) ──► Host nftables (inet secure_home_host, policy drop)
                                     │  [WAN & Tailscale Funnel DROPPED]
                                     ▼
  ┌──────────────────────────────────────────────────────────────────────┐
  │ Raspberry Pi 5 — Debian 13 ARM64, NVMe, cgroup memory=1              │
  │                                                                      │
  │  Stage A (Independent of ADR-0025 / ADR-0026 / #131 / Runners)       │
  │   ├─ Home Assistant Container (pinned linux/arm64 @sha256:...,       │
  │   │    network_mode: host, no privileged, cap_drop: ALL + minimal    │
  │   │    s6-overlay cap_add, 2 CPU / 2048M / 256 PIDs, 60s stop grace) │
  │   ├─ NVMe /var/lib/home-assistant/config (NEVER in Git; NEVER        │
  │   │    mounted by Secure Home services or B4 sandboxes)              │
  │   └─ Root 0700 /var/lib/home-assistant/backups ─► age/gpg encrypt ─► │
  │                                                   Off-host backups   │
  │                                                                      │
  │  Stage B ONLY (Blocked on ADR-0025 + ADR-0026 + #131 + Auth)         │
  │   ├─ services/control-plane (bridge, 127.0.0.1:3000, 1 CPU / 512M)   │
  │   │    └─ narrow br-* → 8123/tcp (7-cmd read-only WS,                │
  │   │       svc_platform_ha_read from /run/secure-home/secrets/0400)   │
  │   └─ household-openfga (authz_internal internal:true, 0 host ports)  │
  └──────────────────────────────────────────────────────────────────────┘
```

### Component ownership and authority

- **Repository (`docs/decisions/ADR-0028...`, `docs/operations/home-assistant-container-lifecycle.md`, future `deploy/home-assistant/`):**
  Owns immutable architectural invariants, human lifecycle procedures, and
  (after Tier b authorization) the non-secret, digest-pinned container
  deployment descriptor. Never holds household YAML, `.storage/`, secrets, or
  real LAN/tailnet identifiers.
- **Pi NVMe (`/var/lib/home-assistant/config`):** Owns live household Home
  Assistant configuration, `.storage/` auth & config entries, and SQLite
  recorder (`home-assistant_v2.db`). Strictly isolated from `/var/lib/secure-home/`
  and `/run/secure-home/secrets/`.
- **Human Operator / Authorized Operations Session:** Sole authority permitted
  to run host prep, `docker compose up -d`, owner onboarding, upgrades,
  rollbacks, and restore drills on `home-agent-pi`. Coding agents never execute
  deployment assets.

## Decisions

### D1: Retain Debian 13 ARM64 + Docker Compose; reject Home Assistant OS

- **Decision:** Run official `ghcr.io/home-assistant/home-assistant` (`linux/arm64`
  digest-pinned) via Docker Compose on Debian 13 ARM64.
- **Rationale:** Preserves ADR-0002's single-host Pi 5 profile, Track 3
  `nftables`/`noswap` `tmpfs`/`systemd`/`daemon.json` hardening, provenance
  tracking, and co-location with future `control-plane` and `household-openfga`.
- **Alternatives considered:** Home Assistant OS (destroys Debian 13 baseline
  and host security controls), Home Assistant Supervised (deprecated/brittle
  host daemon coupling), dedicated second Pi (contradicts ADR-0002 fixed
  single-Pi baseline).

### D2: Narrow `deploy/` governance distinction (proposed only in PR-1)

- **Decision:** Document exact proposed diffs to `deploy/AGENTS.md` and
  `deploy/README.md` inside ADR-0028 separating inert deployment descriptors
  (`deploy/home-assistant/`) from non-Git household HA config/state, without
  applying them in PR-1.
- **Rationale:** Respects root `AGENTS.md` instruction precedence ("a task
  prompt cannot authorize crossing an architectural contract; propose an ADR
  and stop") while giving the owner an exact, minimal, reviewable diff.
- **Alternatives considered:** Silently editing `deploy/AGENTS.md` in PR-1
  (prohibited governance bypass); keeping HA completely undocumented out-of-repo
  (causes resource/firewall/backup drift).

### D3: Strict two-stage authorization boundary (Stage A vs. Stage B)

- **Decision:** Separate Stage A (standalone Home Assistant Container + private
  owner onboarding) from Stage B (Secure Home read-only control-plane
  integration behind ADR-0025, ADR-0026, and `#131`).
- **Rationale:** Stage A holds zero Secure Home credentials, makes zero OpenFGA
  or control-plane calls, and executes zero agent runners — allowing safe
  private household operation without weakening Stage B security gates.
- **Alternatives considered:** Coupling Stage A launch to U10/U8/#131 (stalls
  household device setup unnecessarily and encourages unreviewed ad-hoc setup).

### D4: Kernel `memory` cgroup prerequisite and bounded Pi 5 resource envelope

- **Decision:** Require `cgroup_enable=memory cgroup_memory=1` + reboot +
  `MemoryLimit=true` verification before launching Home Assistant Container,
  with limits `cpus: '2.00'`, `memory: 2048M` (`reservations.memory: 512M`),
  `pids: 256`, `json-file` (`10m` × `5`, compressed), `stop_grace_period: 60s`,
  and `restart: unless-stopped`.
- **Rationale:** Empirically observed `home-agent-pi` lacks memory cgroups;
  without them Docker silently ignores container memory ceilings. `60s` stop
  grace prevents SQLite WAL corruption on shutdown.
- **Alternatives considered:** Launching without memory cgroups (unbounded OOM
  hazard to control plane); default 10s stop grace (corrupts SQLite WAL);
  `on-failure:5` restart (leaves household device control down after repeated
  transient LAN/boot races during unattended power recovery).

### D5: `network_mode: host` under LAN-scoped `nftables` (with documented bridge trade-off)

- **Decision:** Use `network_mode: host` by default, constrained by Track 3 +
  Stage A `nftables` `inet secure_home_host input` (`policy drop`), permitting
  `:8123` only from `$LAN_SUBNET` and `$TAILSCALE_CGNAT` and mDNS/SSDP only on
  `$LAN_IFACE`, with zero WAN forwarding and zero Tailscale Funnel.
- **Rationale:** Required for reliable mDNS (`5353/udp`), SSDP (`1900/udp`),
  DHCP/ARP, HomeKit, and Matter/Thread IPv6 link-local discovery. Loopback
  reachability to future `control-plane` grants zero authority under ADR-0002 /
  `trust-boundaries.md`; `household-openfga` stays on `internal: true` bridge
  with zero host ports.
- **Alternatives considered:** Bridge networking (breaks multicast/IPv6 local
  discovery unless fragile reflectors/`macvlan` routing hacks are added).

### D6: Non-privileged capability minimization and opt-in radio isolation

- **Decision:** Ban `privileged: true` and `/var/run/docker.sock`; enforce
  `no-new-privileges:true` + `cap_drop: [ALL]` + minimal empirically verified
  `s6-overlay` `cap_add`; default to ESPHome Bluetooth Proxies (keeping
  `bluetooth.service` masked and omitting `/run/dbus:ro`); mask
  `ModemManager.service` permanently and map future USB coordinators strictly
  via `/dev/serial/by-id/...`.
- **Rationale:** Minimizes container-to-host escape surface and avoids
  `ModemManager` AT-probe lockouts and `/dev/ttyUSB0` enumeration drift.
- **Alternatives considered:** `privileged: true` (unacceptable host-escape
  surface); unconditional `/run/dbus` mount (unneeded host D-Bus exposure).

### D7: Asymmetric on-host backup encryption, schema-safe rollback, and honest unverified restore status

- **Decision:** Require consistent SQLite capture + on-host `age`/GPG
  public-key encryption (private key strictly off-Pi), prohibit digest-only
  downgrades without restoring the matching pre-upgrade snapshot, and explicitly
  label bare-metal restore **UNVERIFIED** until drill `HA-O4` passes.
- **Rationale:** Prevents plaintext exposure of `.storage/auth`/occupancy data,
  prevents one-way SQLite schema downgrade corruption, and satisfies repository
  evidence honesty rules.
- **Alternatives considered:** Unencrypted rsync/tar backups (leaks household
  credentials/occupancy data); image-only tag rollback (corrupts migrated
  SQLite recorder).

## Decision Tables

| Lifecycle action | Governance / host condition | Required outcome | Classification |
|---|---|---|---|
| Merge PR-1 (ADR-0028 + runbook + OpenSpec) | `deploy/` untouched, ADR-0028 is `Proposed`, all local gates pass | Permitted (`AUTHORIZED`) | change-attributable |
| Author `deploy/home-assistant/docker-compose.yml` | ADR-0028 still `Proposed` OR no Stage A authoring contract | Refused (`NOT_AUTHORIZED`) | change-attributable |
| Run `docker compose up -d` for Stage A | Invoked by a coding agent | Refused unconditionally (`deploy/AGENTS.md`) | change-attributable |
| Run `docker compose up -d` for Stage A | Authorized operator, but `MemoryLimit=false` or floating tag | Refused fail-closed until `cmdline.txt` reboot + `@sha256:` pin | operational |
| Run `docker compose up -d` for Stage A | Authorized operator, `MemoryLimit=true`, `ModemManager` masked, `nftables` active, pinned `@sha256:`, Stage B gates open | Permitted (Stage A independent of Stage B) | operational |
| Wire `ReadOnlyHomeAssistantClient` / create `svc_platform_ha_read` | Any of ADR-0025, ADR-0026, `#131`, or Stage B auth unsatisfied | Refused (`NOT_AUTHORIZED`) | change-attributable |
| Roll back failed HA upgrade | Operator attempts image digest downgrade without snapshot restore | Refused — must restore matching pre-upgrade snapshot + digest together | operational |

## Interfaces and Contracts

- **Frozen in PR-1:** Proposed ADR-0028 structure, 4-tier Authorization Matrix,
  Stage A / Stage B boundary, NVMe path contract (`/var/lib/home-assistant/config`
  vs. `/var/lib/secure-home/` vs. `/run/secure-home/secrets/`), and Track 3
  alignment (`inet secure_home_host`, `/etc/docker/daemon.json`,
  `99-secure-home.conf`).
- **Deferred to PR-2 (after ADR-0028 acceptance):** Concrete
  `deploy/home-assistant/docker-compose.yml`, `.env.example`, and `README.md`
  files, plus static Compose verification checks.

## Failure Classification Boundaries

- **Change-attributable failures:** Prematurely editing `deploy/AGENTS.md` or
  `deploy/README.md`, adding files under `deploy/`, committing secrets/real IPs,
  breaking `INDEX.md` links, missing required ADR sections, or failing OpenSpec
  strict validation.
- **Operational failures:** Disabled kernel memory cgroups on the Pi, failed
  `nft -c -f` validation, active `ModemManager.service`, non-`ok` SQLite
  `PRAGMA integrity_check;`, or an unverified hardware restore drill. Operational
  failures fail closed and are never masked as success.

## Shared vs Independent Logic

- **Shared with Track 3 (`deploy/pi/`):** Host-level `nftables` table
  (`inet secure_home_host`), `/etc/docker/daemon.json`, `99-secure-home.conf`
  journald caps, `ModemManager.service` / `bluetooth.service` masking,
  pubkey-only `sshd`, static `eth0` DHCP reservation, and `provenance.json`
  checksum discipline.
- **Strictly independent from Secure Home Stage B:** Home Assistant's Compose
  project (`home-assistant-pi`), NVMe root (`/var/lib/home-assistant/`), owner
  account/MFA, and `age`/GPG off-host backup encryption remain independent of
  `services/control-plane`, `household-openfga`, `/run/secure-home/secrets/`,
  and Bitwarden Secrets Manager (`bws`).

## Compatibility and Migration

- **PR-1 backward compatibility:** Zero breaking changes to any existing
  package, test, script, accepted ADR, or `deploy/` governance file.
- **Rebase compatibility with Track 1 (`#172` and `#171`):** `docs/operations/INDEX.md`
  links only files present on this branch so `validate-scaffold.sh` passes both
  pre-rebase and post-rebase onto `#172` (`pi-deployment-baseline.md`).
- **Future Stage A → Stage B migration:** Strictly additive — Stage B adds
  `svc_platform_ha_read` in HA, materializes `/run/secure-home/secrets/ha_read_token`,
  enables the narrow `br-*` → `8123/tcp` `nftables` rule, and starts the
  separate Secure Home control-plane stack without re-creating or re-onboarding
  Home Assistant.

## Security Implications

- Preserves zero-secret Git hygiene and `deploy/AGENTS.md` non-execution rules.
- Bounds `network_mode: host` risk through default-deny `nftables`, zero WAN /
  zero Tailscale Funnel, non-privileged capabilities, and ADR-0002's rule that
  loopback reachability conveys zero authority.
- Keeps Home Assistant isolated from `/run/secure-home/secrets/`,
  `/var/lib/secure-home/`, and `/var/run/docker.sock`.
- Protects household privacy and `.storage/auth` off-host via on-host `age`/GPG
  public-key encryption with off-Pi private key custody.

## Landing Seams

1. **PR-1 (This PR — `AUTHORIZED`):** Proposed `ADR-0028`,
   `docs/operations/home-assistant-container-lifecycle.md`, index updates
   (`docs/decisions/INDEX.md`, `docs/operations/INDEX.md`), and this OpenSpec
   change. Completely inert; zero runtime or `deploy/` governance mutations.
2. **PR-2 (`NOT_AUTHORIZED` — blocked on ADR-0028 acceptance + Stage A authoring
   contract):** Apply narrow `deploy/AGENTS.md`, `deploy/README.md`, and
   `deploy/compose/README.md` edits; author inert `deploy/home-assistant/`
   (`docker-compose.yml`, `.env.example`, `README.md`) + static manifest check.
3. **Stage A Live Execution (`NOT_AUTHORIZED` — human operator / authorized
   `home-agent-pi-operations` session only):** Host prep + `cgroup` reboot +
   Stage A `nftables` + `docker compose up -d` + private owner onboarding +
   first encrypted backup + live restore drill (`HA-O4`).
4. **Stage B Control-Plane Integration (`NOT_AUTHORIZED` — blocked on ADR-0025 +
   ADR-0026 + `#131` + Stage B authorization):** `svc_platform_ha_read`,
   `/run/secure-home/secrets/ha_read_token`, narrow `br-*` → `8123/tcp` rule,
   and `ReadOnlyHomeAssistantClient` live wiring.

## Open Questions

- Exact minimal `cap_add` verification against the first selected `linux/arm64`
  `ghcr.io/home-assistant/home-assistant` SHA-256 digest during Stage A
  acceptance testing.
- Owner selection between ESPHome Bluetooth Proxies (default) and opt-in
  onboard Pi `hci0` BLE at Stage A launch.
- Exact off-host encrypted backup destination (VPS backup bucket vs. local
  encrypted NAS) and timing of the live restore drill (`HA-O4`).
