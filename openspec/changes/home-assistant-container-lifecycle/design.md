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
3. Prove cleanly that **Stage A (standalone private Home Assistant Container +
   optional V1 local-first Voice PE Assist pipeline)** is independent of
   **Stage B (Secure Home control-plane read-only integration)** so private
   owner setup never forces premature relaxation of Proposed ADR-0025, Proposed
   ADR-0026, Proposed ADR-0027, or agent runner gates.
4. Close hard `home-agent-pi` pre-launch blockers (`memory` cgroup disabled,
   inactive `nftables`, volatile `journald`, absent `/etc/docker/daemon.json`)
   by reusing [`docs/operations/pi-deployment-baseline.md`](../../../docs/operations/pi-deployment-baseline.md)
   and [`docs/operations/pi-recovery-and-reproducibility.md`](../../../docs/operations/pi-recovery-and-reproducibility.md)
   while aligning with owner Track 4 choices: **Path 1B**, **two-phase
   onboarding** (Phase 1 non-loopback `8123/tcp` drop + operator SSH local
   port-forward; Phase 2 post-onboarding LAN/tailnet rules), **optional
   `profiles: [voice-local]`** local-first Wyoming Whisper/Piper speech
   companions (loopback `127.0.0.1:10300`/`10200` only, `/var/lib/home-assistant/wyoming/`
   excluded from backups, zero HA admin tokens, zero cloud speech by default,
   pinned `eth0` Local network URL, UniFi same-VLAN vs. IoT-VLAN guidance,
   Stage A Voice PE demonstration `"Okay Nabu, what time is it?"`, Speech-to-Phrase
   evaluated as an optional future loopback swap), **optional & deferred SSH
   hardening** (preserving existing SSH `authorized_keys`/`sshd`, `sudo`, and
   `tmux`), **1Password** vault (`solar-pi` model; zero Bitwarden in Stage A),
   external **UniFi** VLAN/DHCP controls, retained `bluez` & `avahi-daemon`,
   conditional `ModemManager`/`cups*` disabling (`--disable-modem-manager`),
   public-key-only `age -e -R <pub.txt>` backups, dedicated Tailscale server
   identity + restricted ACL roadmap before January 30, 2027, and zero coupling
   to OpenFGA, agent runners, workload identity, cloud speech, or Gridwise.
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
Phase 1 ONLY: Operator SSH tunnel (ssh -N -L 127.0.0.1:8123:127.0.0.1:8123 home-pi)
              -> lo 127.0.0.1:8123  [ALL non-lo 8123/tcp DROPPED while unclaimed]

Phase 2 ONLY (after owner account + 1Password MFA + first age -e -R backup):
  Household LAN (UniFi VLAN + LAN_SUBNET on eth0) ──┐
  Voice PE (ESP32-S3 microWakeWord; 5353/udp, 8123) ┼─► Host nftables input chain
  Private Tailscale (100.64.0.0/10, NO Funnel) ─────┘   (DOCKER-USER does NOT filter HA;
                                                         docker_user_guard guards br-*;
                                                         WAN & untrusted DROPPED)
                                                        ▼
  ┌──────────────────────────────────────────────────────────────────────┐
  │ Raspberry Pi 5 — Debian 13 ARM64, NVMe, cgroup memory=1              │
  │                                                                      │
  │  Stage A — Path 1B (Zero OpenFGA / Runners / Cloud Speech / Gridwise)│
  │   ├─ Home Assistant Container (pinned linux/arm64 @sha256:...,       │
  │   │    network_mode: host, no privileged, cap_drop: ALL + minimal    │
  │   │    s6-overlay cap_add, 2 CPU / 2048M / 256 PIDs, 60s stop grace, │
  │   │    built-in local Conversation; outbound 6053/tcp -> Voice PE)   │
  │   ├─ Optional `profiles: [voice-local]` (bridge `voice_local`,       │
  │   │    loopback publish ONLY, 0 HA tokens, 0 LAN ports):             │
  │   │    • wyoming-whisper (127.0.0.1:10300, 2 CPU / 1024M / 128 PIDs) │
  │   │    • wyoming-piper   (127.0.0.1:10200, 1 CPU /  512M /  64 PIDs) │
  │   │    • NVMe /var/lib/home-assistant/wyoming (excluded from backup) │
  │   ├─ NVMe /var/lib/home-assistant/config (NEVER in Git; NEVER        │
  │   │    mounted by Wyoming, Secure Home services, or B4 sandboxes)    │
  │   └─ Root 0700 /var/lib/home-assistant/backups ─► age -e -R <pub> ─► │
  │                                                   Off-host backups   │
  │                                                                      │
  │  Stage B ONLY (Gated on ADR-0025 + ADR-0026 + ADR-0027 + Auth)       │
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
- **Human Operator Authority vs. Coding-Agent Authoring Authority:** The human
  owner / delegated human operator (via local console or existing SSH + `tmux`
  + `sudo`) holds sole authority to run host prep, `docker compose up -d`,
  owner onboarding, upgrades, rollbacks, and restore drills on `home-agent-pi`.
  Coding agents (including `home-agent-pi-operations`, operating from dedicated
  engineering infrastructure rather than installed on the production Pi) own
  repository authoring, verification design, and only separately authorized
  restricted read-only diagnostics — never executing deployment assets on the
  production host.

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
  owner onboarding + optional V1 local-first Voice PE validation `"Okay Nabu,
  what time is it?"`) from Stage B (Secure Home read-only control-plane
  integration and governed read-only household voice requests such as `"Okay
  Nabu, is my garage closed?"`, gated behind ADR-0025, ADR-0026, ADR-0027, and
  explicit Stage B authorization).
- **Rationale:** Stage A holds zero Secure Home credentials, makes zero OpenFGA
  or control-plane calls, sends zero voice audio to external cloud providers,
  and executes zero agent runners — allowing safe private household operation
  without weakening Stage B security gates.
- **Alternatives considered:** Coupling Stage A launch to Stage B control-plane
  ADRs (stalls household device and local Voice PE setup unnecessarily and
  encourages unreviewed ad-hoc setup).

### D4: Kernel `memory` cgroup prerequisite and bounded Pi 5 resource envelope

- **Decision:** Require `cgroup_enable=memory cgroup_memory=1` + reboot +
  `MemoryLimit=true` verification before launching Home Assistant Container or
  optional `voice-local` speech services, with independent ceilings:
  `home-assistant` (`2.00` CPU / `2048M` / `512M` res / `256` PIDs / `60s`
  grace), `wyoming-whisper` (`2.00` CPU / `1024M` / `256M` res / `128` PIDs /
  `15s` grace), and `wyoming-piper` (`1.00` CPU / `512M` / `128M` res / `64`
  PIDs / `15s` grace) — totaling `4352M` (`4.25 GiB`) alongside Stage B
  `control-plane` (`512M`) and `household-openfga` (`256M`) and preserving
  `>= 2 GiB` Pi 5 OS headroom (`~3.65 GiB` unallocated) — plus `json-file`
  (`10m` × `5`, compressed), independent healthchecks, and `restart: unless-stopped`.
- **Rationale:** Empirically observed `home-agent-pi` lacks memory cgroups;
  without them Docker silently ignores container memory ceilings. `60s` stop
  grace prevents SQLite WAL corruption on shutdown.
- **Alternatives considered:** Launching without memory cgroups (unbounded OOM
  hazard to control plane); default 10s stop grace (corrupts SQLite WAL);
  `on-failure:5` restart (leaves household device control down after repeated
  transient LAN/boot races during unattended power recovery).

### D5: Two-phase `network_mode: host` firewall contract under host `nftables` `input` & UDM Pro Max perimeter

- **Decision:** Use `network_mode: host` by default (explicitly noting that
  Docker's `DOCKER-USER` `forward` chain does **not** filter Home Assistant
  traffic — host `nftables` `inet secure_home_host input` with `policy drop` is
  authoritative), managed declaratively via `deploy/pi/prepare-host.sh --stage stage-a --ha-firewall-phase phase1|phase2`
  with table-scoped `10-secure-home-table-scoped.conf` (never wiping Docker or
  Tailscale rules) and **UniFi Dream Machine Pro Max (UDM Pro Max)** as the
  authoritative household perimeter and VLAN segmentation appliance:
  - **Phase 1 (Temporary Unclaimed Onboarding Lock-Down):** Explicitly drop TCP
    `8123` on ALL non-loopback interfaces; verify effective live kernel
    `table inet secure_home_host` isolation via
    `verify-host-readiness.sh --stage stage-a --expected-ha-firewall-phase phase1 --require-onboarding-ready`
    (failing closed on `MISSING_LIVE_TABLE`, `LIVE_INSPECTION_UNAVAILABLE`,
    `LIVE_FIREWALL_PHASE_MISMATCH`, or `ONBOARDING_NOT_READY`) plus on-disk
    `check-drift.sh --stage stage-a` (strictly configuration-drift focused; zero
    live `nft` inspection) and a separate human external reachability check;
    owner onboards exclusively via
    `ssh -N -L 127.0.0.1:8123:127.0.0.1:8123 home-pi` (`http://127.0.0.1:8123`)
    saving credentials + TOTP MFA in **1Password**.
  - **Phase 2 (Post-Onboarding Steady State):** Enabled ONLY after owner
    account + MFA + **Backup #1** (with off-storage 1Password digest custody)
    are verified; verified live via
    `verify-host-readiness.sh --stage stage-a --expected-ha-firewall-phase phase2`
    plus on-disk `check-drift.sh --stage stage-a` and separate external
    reachability check; permits `:8123` on `$LAN_SUBNET` and
    `$TAILSCALE_CGNAT`, permits mDNS/SSDP strictly on `$LAN_IFACE`, and keeps
    WAN and Tailscale Funnel dropped. Pre-mutation live-table snapshots
    (`prior-secure-home-table.nft`), truthful `rollback-status.json` telemetry
    (`restored`, `outcome`, `nftables_verified`, `errors`, `exit_code`), and
    fail-closed damaged-provenance recovery (`--confirm-provenance-recovery`)
    preserve Stage A isolation and Docker/Tailscale tables across failures. If
    Voice PE sits on a separate UDM Pro Max IoT VLAN, outbound `6053/tcp` works
    natively while inbound `8123/tcp` uses manual UDM Pro Max inter-VLAN rules
    plus a narrow Phase-2-only static-IP host exception (`8123/tcp` ONLY —
    never expanding SSH `22/tcp`, `sudo`, `tmux`, Tailscale, or Wyoming
    `10200`/`10300`, and zero UniFi automation).
- **Rationale:** Eliminates the unclaimed-wizard LAN/tailnet takeover window
  while preserving native mDNS (`5353/udp`), SSDP (`1900/udp`), DHCP/ARP,
  HomeKit, and Matter/Thread IPv6 link-local discovery after onboarding.
  Loopback reachability to future `control-plane` grants zero authority under
  ADR-0002 / `trust-boundaries.md`; `household-openfga` stays on
  `internal: true` bridge with zero host ports.
- **Alternatives considered:** Exposing unclaimed `:8123` directly to household
  LAN/tailnet during onboarding (rejected — unnecessary unauthenticated initial
  admin takeover window); bridge networking (breaks multicast/IPv6 discovery).

### D6: Non-privileged capabilities, retained `bluez`/`avahi`, and conditional `ModemManager`

- **Decision:** Ban `privileged: true` and `/var/run/docker.sock`; enforce
  `no-new-privileges:true` + `cap_drop: [ALL]` + minimal empirically verified
  `s6-overlay` `cap_add`; retain host `bluez` and `avahi-daemon` (keeping
  container `/run/dbus:ro` opt-in, with ESPHome proxies as lowest-surface
  option); classify `ModemManager.service` (and `cups*`) disabling as
  **conditional** (only after confirming no operational dependency and strictly
  before attaching a future USB `/dev/serial/by-id/...` coordinator, matching
  PR #181's opt-in `--disable-modem-manager`); keep SSH hardening **optional
  and explicitly deferred** for Stage A.
- **Rationale:** Minimizes container-to-host escape surface while matching
  actual hardware dependencies and preserving existing operator SSH/`sudo`/
  `tmux` workflows.
- **Alternatives considered:** `privileged: true` (unacceptable host-escape
  surface); unconditional `ModemManager`/`bluetooth` masking or mandatory SSH
  mutation in Stage A (breaks hardware/operator expectations unnecessarily).

### D7: Public-key-only `age -e -R` backup with authenticity/rollback protection, Backup #2, schema-safe rollback, and honest unverified restore status

- **Decision:** Require consistent SQLite capture (`PRAGMA integrity_check;`
  fail-closed `= "ok"`) + on-host public-key-only `age -e -R <pub.txt>`
  encryption of `/var/lib/home-assistant/config` ONLY (strictly excluding
  re-downloadable `/var/lib/home-assistant/wyoming/` model weights; private key
  strictly off-Pi in **1Password** + offline recovery sheet), write
  `ha-config-${TS}.manifest.json` **after** encryption binding
  `archive_filename`, `archive_sha256`, `timestamp_utc`, `configured_image`,
  `image_id`, and `repo_digest`, record the trusted 5-tuple off-storage in
  **1Password** (defeating dual-replacement forgery and silent rollback/swap,
  with optional `ssh-keygen -Y sign`/`verify` in namespace `secure-home-backup`
  using a dedicated Pi Ed25519 signing key), freeze private `0600` workstation
  copies in a `0700` temp dir and verify against **1Password** digests before
  streaming `age -d` on restore, capture **Backup #2** immediately after Voice
  PE onboarding and `"Okay Nabu, what time is it?"` verification, prohibit
  digest-only downgrades without restoring the matching pre-upgrade snapshot,
  and explicitly label bare-metal restore **UNVERIFIED** until drill `HA-O4`
  passes.
- **Rationale:** Eliminates adjacent-`.sha256`-only storage trust, prevents
  plaintext exposure of `.storage/auth`/occupancy data, keeps backups lean by
  separating speech models, captures the live Voice PE & Assist pipeline
  immediately after Stage A verification, prevents one-way SQLite schema
  downgrade corruption, avoids putting private decryption keys on the Pi, and
  satisfies repository evidence honesty rules.
- **Alternatives considered:** Trusting adjacent `.sha256` sidecars on backup
  storage alone (vulnerable to dual-replacement forgery and silent rollback);
  unencrypted rsync/tar backups (leaks household credentials/occupancy data);
  storing model weights inside `/config` (bloats encrypted backups with
  hundreds of MiB of reproducible weights); image-only tag rollback (corrupts
  migrated SQLite recorder); Bitwarden-dependent Stage A backup/vault
  (unnecessary coupling; 1Password follows the `solar-pi` model).

### D8: Optional V1 local-first voice processing (`profiles: [voice-local]`) & Speech-to-Phrase evaluation

- **Decision:** Authorize an optional Compose profile `profiles: [voice-local]`
  inside `deploy/home-assistant/docker-compose.yml` running digest-pinned
  `linux/arm64` `rhasspy/wyoming-whisper` (`127.0.0.1:10300`) and
  `rhasspy/wyoming-piper` (`127.0.0.1:10200`) on a dedicated bridge network
  paired with Home Assistant's built-in local Conversation agent and existing
  Voice Preview Edition (on-device `microWakeWord`, pinned `eth0` Local network
  URL `http://<PI_STATIC_LAN_IP>:8123`, UniFi same-VLAN default or explicit
  IoT-VLAN rules, ESPHome Noise key in **1Password**, zero HA tokens in speech
  services, one-time outbound HTTPS model download into
  `/var/lib/home-assistant/wyoming/`, then 100% offline). Keep initial Stage A
  at two speech containers and defer `rhasspy/wyoming-speech-to-phrase` as an
  evaluated optional later loopback STT swap.
- **Rationale:** Delivers 100% local-first household voice (`"Okay Nabu, what
  time is it?"`) without cloud audio egress, without a new ADR, and without
  expanding initial Stage A container count or introducing Speech-to-Phrase
  entity-grammar sync coupling on Day 1.
- **Alternatives considered:** Cloud STT/TTS as default (rejected — violates
  ADR-0002 local-first operation); adding `rhasspy/wyoming-speech-to-phrase` as
  a fourth initial container (deferred — slots into the identical
  `127.0.0.1:10300` loopback boundary later if faster closed-vocabulary command
  STT is desired).

## Decision Tables

| Lifecycle action | Governance / host condition | Required outcome | Classification |
|---|---|---|---|
| Merge PR-1 (ADR-0028 + runbook + OpenSpec) | `deploy/` untouched, ADR-0028 is `Proposed` (`resolves: []`), all local gates pass | Permitted (`AUTHORIZED`) | change-attributable |
| Author `deploy/home-assistant/docker-compose.yml` | ADR-0028 still `Proposed` OR no Stage A authoring contract | Refused (`NOT_AUTHORIZED`) | change-attributable |
| Run `docker compose up -d` for Stage A | Invoked by a coding agent | Refused unconditionally (`deploy/AGENTS.md`) | change-attributable |
| Run `docker compose up -d` for Stage A | Authorized operator, but `MemoryLimit=false`, floating tag, or Phase 1 non-loopback `8123` drop missing | Refused fail-closed until `cmdline.txt` reboot, `@sha256:` pin, and Phase 1 `nftables` active | operational |
| Run `docker compose up -d` for Stage A | Authorized operator, `MemoryLimit=true`, Phase 1 `nftables` active, pinned `@sha256:`, zero USB sticks (even if `ModemManager` still active and SSH hardening deferred), Stage B gates open | Permitted — proceed to Phase 1 SSH-tunnel onboarding (Stage A independent of Stage B) | operational |
| Enable Phase 2 LAN/Tailscale `:8123` rules | Unclaimed HA (owner account, 1Password MFA, or first `age -e -R` backup incomplete) | Refused — stay in Phase 1 loopback lock-down until onboarding checklist completes | operational |
| Start `--profile voice-local` / validate Voice PE | Loopback `127.0.0.1:10300`/`10200` only, pinned `eth0` Local network URL, pinned `@sha256:`, zero HA tokens in speech services | Permitted — validate `"Okay Nabu, what time is it?"` locally with zero cloud speech | operational |
| Wire `ReadOnlyHomeAssistantClient` / create `svc_platform_ha_read` / enable governed `"Okay Nabu, is my garage closed?"` | Any of ADR-0025, ADR-0026, ADR-0027, or Stage B auth unsatisfied | Refused (`NOT_AUTHORIZED`) | change-attributable |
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
- **Operational failures:** Disabled kernel memory cgroups on the Pi, missing
  Phase 1 non-loopback `8123/tcp` drop before unclaimed HA launch, failed
  `nft -c -f` validation, active `ModemManager.service` when attaching a USB
  radio stick, non-`ok` SQLite `PRAGMA integrity_check;`, or an unverified
  hardware restore drill. Operational failures fail closed and are never masked
  as success.

## Shared vs Independent Logic

- **Shared with Track 3 (`deploy/pi/`, `pi-deployment-baseline.md`, `pi-recovery-and-reproducibility.md`):**
  Host-level `nftables` table (`inet secure_home_host` + `docker_user_guard`),
  `/etc/docker/daemon.json`, `99-secure-home.conf` journald caps,
  `prepare-host.sh` / `verify-host-readiness.sh` / `check-drift.sh` /
  `backup-verify.sh`, opt-in `--disable-modem-manager`, external UniFi static
  `eth0` DHCP reservation, and `provenance.json` checksum discipline (while SSH
  hardening remains optional/deferred and `bluez`/`avahi-daemon` are retained
  for Stage A).
- **Strictly independent from Secure Home Stage B:** Home Assistant's Compose
  project (`home-assistant-pi`, including optional `profiles: [voice-local]`),
  NVMe root (`/var/lib/home-assistant/config` and backup-excluded
  `/var/lib/home-assistant/wyoming/`), owner account/MFA + Voice PE ESPHome key
  in **1Password** (`solar-pi` model), and public-key-only `age -e -R` off-host
  backups remain independent of `services/control-plane`, `household-openfga`,
  `/run/secure-home/secrets/`, Bitwarden Secrets Manager (`bws`), agent
  runners/workload identity, cloud speech providers, and Gridwise.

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
- Protects household privacy and `.storage/auth` off-host via on-host
  public-key-only `age -e -R <pub.txt>` encryption with private key custody
  strictly off-Pi in **1Password**.

## Landing Seams

1. **PR-1 & V1 Voice Revision (`AUTHORIZED`):** Proposed `ADR-0028` (including
   V1 local-first voice processing, Speech-to-Phrase evaluation, and live
   ADR-0021 / `ADV-G54` acceptance alignment),
   `docs/operations/home-assistant-container-lifecycle.md`, and this OpenSpec
   change. Completely inert; zero runtime, `governance/`, `INDEX.md`, or
   `deploy/` governance mutations.
2. **PR-2 (`NOT_AUTHORIZED` — blocked on ADR-0028 acceptance via live
   `governance/state.json` + Stage A authoring contract):** Apply narrow
   `deploy/AGENTS.md`, `deploy/README.md`, and `deploy/compose/README.md`
   edits; author inert `deploy/home-assistant/` (`docker-compose.yml` covering
   core HA + optional loopback-only `profiles: [voice-local]` Whisper/Piper,
   `.env.example`, `README.md`) + static manifest check (`HA-O2`).
3. **Stage A Live Execution (`NOT_AUTHORIZED` — human operator authority only,
   via local console or existing SSH + `tmux`):** Standalone
   `prepare-host.sh --apply --memory-cgroup-only` + reboot →
   `prepare-host.sh --apply --stage stage-a --ha-firewall-phase phase1` +
   `verify-host-readiness.sh --stage stage-a --expected-ha-firewall-phase phase1 --require-onboarding-ready`
   + `check-drift.sh --stage stage-a` + separate external reachability check
   (zero Stage B provisioning, truthful `rollback-status.json`, fail-closed
   `--confirm-provenance-recovery`) + `docker compose --profile voice-local up -d`
   + private owner onboarding + **Backup #1** (post-encryption manifest +
   off-storage **1Password** 5-tuple, excluding `/var/lib/home-assistant/wyoming/`)
   + `--stage stage-a --ha-firewall-phase phase2` +
   `verify-host-readiness.sh --stage stage-a --expected-ha-firewall-phase phase2`
   + `check-drift.sh --stage stage-a` + separate external reachability check +
   pinned `eth0` Local network URL + Voice PE adoption &
   `"Okay Nabu, what time is it?"` demonstration + mandatory **Backup #2** +
   live restore drill (`HA-O4`).
4. **Stage B Control-Plane Integration (`NOT_AUTHORIZED` — blocked on ADR-0025 +
   ADR-0026 + ADR-0027 + Stage B authorization):** `svc_platform_ha_read`,
   `/run/secure-home/secrets/ha_read_token`, narrow `br-*` → `8123/tcp` rule,
   `ReadOnlyHomeAssistantClient` live wiring, and governed household voice
   requests such as `"Okay Nabu, is my garage closed?"`.

## Open Questions

- Exact minimal `cap_add` verification against the first selected `linux/arm64`
  `ghcr.io/home-assistant/home-assistant` SHA-256 digest during Stage A
  acceptance testing.
- Owner selection between ESPHome Bluetooth Proxies (default) and opt-in
  onboard Pi `hci0` BLE at Stage A launch.
- Exact off-host encrypted backup destination (VPS backup bucket vs. local
  encrypted NAS) and timing of the live restore drill (`HA-O4`).
