# Home Assistant Container Lifecycle

## Purpose

Defines the normative governance, hosting, host-prerequisite, container
isolation, networking, privilege, radio, backup/restore, upgrade-rollback, and
two-stage authorization requirements for managing Home Assistant Container on
`home-agent-pi` (Proposed ADR-0028).

---

## ADDED Requirements

### Requirement: Debian 13 Docker Compose Hosting and Non-HAOS Boundary

The platform SHALL host Home Assistant on `home-agent-pi` exclusively as the
official **Home Assistant Container** (`ghcr.io/home-assistant/home-assistant`,
`linux/arm64`) managed via Docker Compose on Debian 13 (`trixie`) ARM64, and
SHALL NOT require reimaging `home-agent-pi` with Home Assistant OS (HAOS) or
installing Home Assistant Supervised.

#### Scenario: Standard Debian 13 + Docker Compose hosting preserves control-plane baseline

- **GIVEN** the target Raspberry Pi 5 running Debian 13 ARM64 with NVMe storage and Docker Engine / Compose
- **WHEN** Home Assistant Container lifecycle governance is planned and reviewed under Proposed ADR-0028
- **THEN** the host retains Debian 13 ARM64, Track 3 `nftables`/`noswap` `tmpfs`/`systemd`/`daemon.json` hardening, and co-location compatibility for future `services/control-plane` and `household-openfga`
- **AND** Home Assistant OS reimaging and Home Assistant Supervised are explicitly rejected with documented rationale

#### Scenario: Proposal to reimage `home-agent-pi` to Home Assistant OS is refused

- **GIVEN** a deployment plan attempting to replace Debian 13 on `home-agent-pi` with Home Assistant OS
- **WHEN** evaluated against ADR-0002 and ADR-0028 hosting requirements
- **THEN** the plan is refused as non-compliant with the single-host Debian 13 control-plane baseline and host-level security controls

### Requirement: Narrow Governance Distinction Between Deployment Descriptors and Household Runtime State

Repository governance SHALL distinguish between (1) inert, non-secret,
digest-pinned Home Assistant Container deployment descriptors (proposed for
`deploy/home-assistant/` only after ADR-0028 acceptance and explicit Stage A
authoring authorization) and (2) live household Home Assistant configuration,
UI state, onboarding credentials, `secrets.yaml`, `.storage/` files, and SQLite
recorder databases, which SHALL remain exclusively on Pi NVMe
(`/var/lib/home-assistant/config`) and encrypted off-host backups and SHALL
NEVER be committed to Git. While ADR-0028 remains `Proposed`, existing
restrictions in `deploy/AGENTS.md` and `deploy/README.md` SHALL remain
unmodified and zero Home Assistant deployment files SHALL be created inside
`deploy/`.

#### Scenario: Pre-acceptance planning PR respects existing `deploy/` prohibitions verbatim

- **GIVEN** ADR-0028 in status `Proposed`
- **WHEN** the planning and lifecycle documentation PR is validated
- **THEN** `deploy/AGENTS.md` and `deploy/README.md` remain byte-identical to their pre-PR state
- **AND** zero Home Assistant Compose or configuration files exist under `deploy/`
- **AND** the exact proposed narrow governance diff is documented inside ADR-0028 for separate owner review

#### Scenario: Live household Home Assistant configuration or `.storage/` file enters Git

- **GIVEN** a candidate commit containing Home Assistant `configuration.yaml`, `secrets.yaml`, `.storage/auth`, or `home-assistant_v2.db`
- **WHEN** governance review and scaffold/secret checks inspect the candidate
- **THEN** the commit is rejected as a governance violation (and binary/secret violation where applicable)
- **AND** coding-agent execution of live deployment commands remains unconditionally prohibited

### Requirement: Two-Stage Authorization Boundary Separating Stage A From Stage B

The lifecycle governance model SHALL enforce a strict two-stage authorization
boundary separating **Stage A (Standalone Home Assistant Container installation,
private owner onboarding, and optional V1 local-first Voice PE Assist pipeline
under Path 1B)** from **Stage B (Secure Home control-plane read-only
integration)**, documenting an explicit four-tier Authorization Matrix and
proving that Stage A does NOT depend on Proposed ADR-0025 live read-token
creation or Bitwarden Secrets Manager, Proposed ADR-0026 OpenFGA deployment,
agent runner execution or workload identity (`ADR-0020`/`ADR-0027`), cloud
speech providers, Gridwise, or SSH hardening (which remains optional and
explicitly deferred for Stage A).

#### Scenario: Stage A standalone authorization remains independent of Stage B gates

- **GIVEN** owner acceptance of ADR-0028 through the live ADR-0021/ADR-0023 governance registry, Stage A authoring authorization for `deploy/home-assistant/` (Path 1B), and explicit operator execution authorization on `home-agent-pi`
- **WHEN** Stage A readiness prerequisites are evaluated while ADR-0025 (`U10` / Bitwarden), ADR-0026 (`U8` / OpenFGA), agent runners / workload identity (`U2`/`U3`/`U4`), cloud speech providers, Gridwise, and optional SSH hardening remain inactive or deferred
- **THEN** Stage A standalone Home Assistant Container deployment, private owner onboarding, and optional local-first Voice PE validation (`"Okay Nabu, what time is it?"`) have zero unsatisfied technical dependencies on Stage B gates
- **AND** zero Secure Home service users, LLATs, `/run/secure-home/secrets/` files, OpenFGA tuples, or Gridwise couplings are created during Stage A
- **AND** existing SSH auth, `authorized_keys`, `sudo`, and `tmux` configuration on `home-agent-pi` are preserved intact

#### Scenario: Stage B control-plane integration attempted without Stage B governance gates is refused

- **GIVEN** an operational Stage A Home Assistant Container while any of Proposed ADR-0025 (`U10`), Proposed ADR-0026 (`U8`), Proposed ADR-0027 (`U2` for governed agent runs), or Stage B deployment authorization remains unsatisfied
- **WHEN** an attempt is made to provision `svc_platform_ha_read`, materialize `/run/secure-home/secrets/ha_read_token`, wire `ReadOnlyHomeAssistantClient`, or enable Stage B governed read-only household voice requests such as `"Okay Nabu, is my garage closed?"`
- **THEN** the action is classified `NOT_AUTHORIZED` and refused fail-closed

### Requirement: Pinned ARM64 Image, Host Prerequisites, Bounded Resources, and Graceful Shutdown

Any Home Assistant Container specification SHALL pin
`ghcr.io/home-assistant/home-assistant` strictly to an immutable `linux/arm64`
SHA-256 manifest digest, require verified kernel `memory` cgroup support
(`cgroup_enable=memory cgroup_memory=1` in `/boot/firmware/cmdline.txt` plus
reboot) prior to launch, enforce bounded CPU/memory/PID limits and bounded log
growth alongside `TZ=America/Chicago` and NTP clock synchronization, and
configure `restart: unless-stopped`, `stop_grace_period: 60s`, and a local
credential-free health check.

#### Scenario: Compliant container specification meets all Pi 5 resource and stability invariants

- **GIVEN** a Home Assistant Container deployment specification aligned with ADR-0028 and the lifecycle runbook
- **WHEN** the specification and host pre-flight checks are verified
- **THEN** the image uses `@sha256:<64-hex>` for `linux/arm64` (never floating tags), sets `TZ=America/Chicago`, sets `cpus: '2.00'`, `memory: 2048M`, `reservations.memory: 512M`, `pids: 256`, `json-file` log caps (`10m` × `5`, compressed), `restart: unless-stopped`, `stop_grace_period: 60s`, and a local `127.0.0.1:8123` healthcheck
- **AND** pre-flight verification requires `docker info --format '{{.MemoryLimit}}'` to report `true` before container startup

#### Scenario: Floating image tag or disabled kernel memory cgroups blocks launch

- **GIVEN** a deployment attempt referencing `:stable` or `:latest`, or a Pi host where `docker info --format '{{.MemoryLimit}}'` is `false`
- **WHEN** pre-flight verification runs
- **THEN** the attempt fails closed as a prerequisite failure
- **AND** container launch is blocked until an immutable `linux/arm64` digest is pinned and kernel memory cgroups are active after reboot

### Requirement: Two-Phase Host Networking, Minimal Privileges, Retained Host Daemons, and Conditional Radio Isolation

The Home Assistant Container operational posture SHALL document the
`network_mode: host` versus bridge networking trade-off (explicitly stating
that Docker's `DOCKER-USER` `forward` chain does NOT filter `network_mode: host`
traffic and that the host `nftables` `inet secure_home_host input` chain
governs `8123/tcp`, `5353/udp`, and `1900/udp`), SHALL enforce a **Two-Phase
Network Policy** during Stage A — **Phase 1** explicitly dropping TCP `8123` on
ALL non-loopback interfaces so unclaimed first-owner onboarding occurs
exclusively via an explicitly authorized operator SSH local port-forward
(`ssh -N -L 127.0.0.1:8123:127.0.0.1:8123 home-pi` → `http://127.0.0.1:8123`,
with owner credentials + TOTP MFA saved in **1Password**), and **Phase 2**
opening LAN/Tailscale `:8123` (aligned with external UniFi VLAN/DHCP controls)
and LAN-only discovery UDP (`5353`, `1900`) ONLY AFTER owner account + MFA +
first encrypted backup are confirmed, with zero WAN port-forwarding and zero
Tailscale Funnel — SHALL prohibit `privileged: true` and `/var/run/docker.sock`,
minimize Linux capabilities via `cap_drop: [ALL]` + `no-new-privileges:true`,
retain host `bluez` and `avahi-daemon` (with container `/run/dbus:ro` opt-in),
and classify `ModemManager.service` (and `cups*`) disabling as **conditional**
(after confirming no operational dependencies, matching PR #181's opt-in
`--disable-modem-manager`, and strictly required before attaching any future
USB `/dev/serial/by-id/...` radio coordinator).

#### Scenario: Phase 1 onboarding locks down unclaimed `:8123` to operator SSH loopback tunnel before Phase 2 opens LAN discovery

- **GIVEN** an unclaimed Home Assistant Container starting in `network_mode: host` under Phase 1 host `nftables` `input` rules
- **WHEN** the operator initiates first-owner onboarding
- **THEN** host `nftables` `input` explicitly drops TCP `8123` on ALL non-loopback interfaces (`eth0`, `tailscale0`, `wlan0`, WAN) verified live in kernel `table inet secure_home_host` via `verify-host-readiness.sh --stage stage-a --expected-ha-firewall-phase phase1 --require-onboarding-ready` (failing closed on `MISSING_LIVE_TABLE`, `LIVE_INSPECTION_UNAVAILABLE`, `LIVE_FIREWALL_PHASE_MISMATCH`, or `ONBOARDING_NOT_READY`) alongside on-disk `check-drift.sh --stage stage-a` and a separate external workstation reachability check so unclaimed `:8123` is unreachable from both household LAN and Tailscale
- **AND** the owner completes account creation and TOTP MFA exclusively via `ssh -N -L 127.0.0.1:8123:127.0.0.1:8123 home-pi` (`http://127.0.0.1:8123`), storing credentials and MFA in **1Password**, and captures the first `age -e -R` backup BEFORE enabling Phase 2 LAN/Tailscale `:8123` and LAN-only mDNS/SSDP rules (verified live via `verify-host-readiness.sh --stage stage-a --expected-ha-firewall-phase phase2`, on-disk `check-drift.sh --stage stage-a`, and a separate external reachability check)
- **AND** `privileged: true`, `/var/run/docker.sock`, and dangerous capabilities (`SYS_ADMIN`, `SYS_MODULE`, `SYS_PTRACE`, `SYS_RAWIO`) are absent, host `bluez` and `avahi-daemon` are retained, and `ModemManager.service` is disabled conditionally only after confirming no modem dependency (and strictly before attaching a USB radio stick)

#### Scenario: Exposing unclaimed `:8123` to LAN/tailnet, privileged mode, volatile `/dev/ttyUSB0` mapping, or WAN/Funnel exposure is rejected

- **GIVEN** a Stage A onboarding procedure exposing unclaimed `:8123` on `$LAN_IFACE` or `$TAILSCALE_IFACE`, or a container configuration requesting `privileged: true`, mapping `/dev/ttyUSB0` or `/dev:/dev`, mounting `/run/dbus` read-write, or enabling Tailscale Funnel / WAN forwarding to `:8123`
- **WHEN** reviewed against the lifecycle specification
- **THEN** the configuration is rejected as a security boundary violation

### Requirement: Public-Key-Only `age` Off-Host Backup, Authenticity/Rollback Protection, Schema-Safe Rollback, and Verified-Status Hardware Restore

The operational lifecycle SHALL mandate consistent SQLite capture with
fail-closed `PRAGMA integrity_check;` (`= "ok"`) before archiving,
**public-key-only `age`** encryption on-host (`age -e -R <pub.txt>`) with
private decryption key custody strictly off `home-agent-pi` in **1Password** +
offline recovery sheet, post-encryption manifest creation binding
`timestamp_utc`, `archive_filename`, `archive_sha256`, `configured_image`,
`image_id`, and `repo_digest`, off-storage recording of the trusted 5-tuple
(`timestamp_utc`, `archive_filename`, `archive_sha256`, `manifest_sha256`,
`repo_digest`) in **1Password** (defeating both dual-replacement forgery on
backup storage and silent rollback/swap, with optional zero-dependency
`ssh-keygen -Y sign`/`verify` in namespace `secure-home-backup` using a
dedicated Pi Ed25519 backup-signing key that cannot decrypt `age` backups and
off-storage `allowed_signers` in **1Password**), workstation `0700`/`0600`
freeze-and-verify against **1Password** digests before streaming `age -d` on
restore, capture of both **Backup #1** (post-Phase-1 onboarding) and **Backup
#2** (immediately after Voice PE onboarding and `"Okay Nabu, what time is it?"`
validation), schema-safe upgrade rollback requiring pre-upgrade snapshot
restoration alongside previous digest reversion, and an explicit bare-metal
hardware restore procedure marked **UNVERIFIED** until an authorized live
recovery drill succeeds.

#### Scenario: Upgrade failure rolls back safely without SQLite schema corruption

- **GIVEN** a controlled Home Assistant digest upgrade preceded by a cold `age -e -R` snapshot, fail-closed `PRAGMA integrity_check;` (`= "ok"`), post-encryption manifest binding `archive_filename`/`archive_sha256`/`repo_digest`, and off-storage 1Password digest custody
- **WHEN** the upgraded release fails health verification or breaks integrations after running SQLite recorder migrations
- **THEN** the rollback procedure stops the container gracefully (`stop_grace_period: 60s`), preserves the failed config directory for forensics, freezes private `0600` workstation copies and verifies against the **1Password** digests (plus optional `ssh-keygen -Y verify`) before decrypting, enforces `[ "$INTEGRITY" = "ok" ]`, and reverts to the exact pre-upgrade `linux/arm64` digest

#### Scenario: Dual-replacement forgery, rollback/swap, image-only downgrade, or plaintext off-host backup is refused

- **GIVEN** an attacker replacing both an encrypted archive and its adjacent `.sha256`/manifest on backup storage, substituting an older genuine archive for a newer one, attempting to ship unencrypted `/var/lib/home-assistant/config` archives off-host, storing the `age` private decryption key on `home-agent-pi`, or downgrading the HA image digest across recorder schema migrations without restoring the pre-upgrade snapshot
- **WHEN** evaluated against the lifecycle contract and workstation freeze-and-verify restore procedure
- **THEN** the forgery, rollback/swap, or unsafe procedure is rejected fail-closed before decryption or container launch
- **AND** bare-metal hardware restore status remains explicitly labeled `UNVERIFIED` until drill evidence (`HA-O4`) is recorded

### Requirement: Optional Local-First Voice Processing (`profiles: [voice-local]`) for Home Assistant Voice Preview Edition

ADR-0028 and the Stage A operational lifecycle SHALL specify **V1 — local-first
voice processing** via an optional Compose profile (`profiles: [voice-local]`)
inside `deploy/home-assistant/docker-compose.yml` pairing Home Assistant's
built-in local Conversation agent with **Wyoming Whisper** STT
(`rhasspy/wyoming-whisper`) and **Wyoming Piper** TTS (`rhasspy/wyoming-piper`)
for the household's existing **Home Assistant Voice Preview Edition**
(on-device `microWakeWord`), enforcing loopback-only Wyoming listeners
(`127.0.0.1:10300`, `127.0.0.1:10200` — zero LAN exposure), persistent model
storage under `/var/lib/home-assistant/wyoming/` strictly separate from
`/var/lib/home-assistant/config` (excluded from `age -e -R` encrypted config
backups), independent container resource limits and healthchecks preserving
`>= 2 GiB` Pi 5 OS headroom, immutable `linux/arm64` SHA-256 digests,
non-privileged `cap_drop: [ALL]` + `no-new-privileges:true`, zero Home
Assistant administrator or API tokens for speech services, zero cloud speech
processing by default (explicit one-time outbound HTTPS model download on first
startup, then 100% offline), pinned `eth0` Local network URL
(`http://<PI_STATIC_LAN_IP>:8123`), explicit UniFi same-VLAN vs. IoT-VLAN
guidance, an evaluation of **`rhasspy/wyoming-speech-to-phrase`** as an
optional future loopback STT swap without expanding initial Stage A beyond two
speech containers, the Stage A physical acceptance milestone **`"Okay Nabu,
what time is it?"`**, and Stage B deferral of governed read-only household
requests such as **`"Okay Nabu, is my garage closed?"`**.

#### Scenario: Stage A local-first Voice PE pipeline validates `"Okay Nabu, what time is it?"` with zero cloud speech

- **GIVEN** an authorized Stage A deployment running `deploy/home-assistant/docker-compose.yml` with `--profile voice-local`, pinned `linux/arm64` digests, loopback-only Wyoming bindings (`127.0.0.1:10300`, `127.0.0.1:10200`), separate `/var/lib/home-assistant/wyoming/` storage, pinned `eth0` Local network URL (`http://<PI_STATIC_LAN_IP>:8123`), and an adopted Voice PE unit (ESPHome Noise key stored in 1Password)
- **WHEN** the operator speaks `"Okay Nabu, what time is it?"` after one-time model caching completes
- **THEN** Voice PE triggers on-device `microWakeWord`, Home Assistant processes STT via `127.0.0.1:10300` Whisper, resolves the built-in local Conversation intent, synthesizes TTS via `127.0.0.1:10200` Piper, and Voice PE plays the reply from `http://<PI_STATIC_LAN_IP>:8123` with zero cloud speech and zero Stage B control-plane dependency
- **AND** Cold Method A / Method B `age -e -R` config backups archive `/var/lib/home-assistant/config` only (excluding `/var/lib/home-assistant/wyoming/`), and a mandatory **Backup #2** is captured immediately after `"Okay Nabu, what time is it?"` passes with its trusted 5-tuple custodied off-storage in **1Password**
- **AND** **UniFi Dream Machine Pro Max** remains the authoritative network perimeter while any separate IoT-VLAN Voice PE setup uses minimum UDM Pro Max inter-VLAN rules (`6053/tcp` outbound, `8123/tcp` inbound ONLY) plus a narrow Phase-2-only static-IP host exception (never expanding SSH `22/tcp`, `sudo`, `tmux`, Tailscale, or Wyoming `10200`/`10300`)
- **AND** Speech-to-Phrase (`rhasspy/wyoming-speech-to-phrase`) is documented as an evaluated optional future loopback STT swap without adding an extra initial container

#### Scenario: LAN-exposed Wyoming ports, HA tokens in speech containers, or floating speech image tags are rejected

- **GIVEN** a `voice-local` descriptor or live configuration binding port `10300` or `10200` on `0.0.0.0`, omitting immutable `linux/arm64` `@sha256:` digests, mounting `/var/lib/home-assistant/config` or `/run/secure-home/secrets` into Wyoming containers, supplying a Home Assistant API token to Whisper/Piper, or leaving the multi-homed Local network URL unpinned to `eth0`
- **WHEN** reviewed or checked by static PR-2 verification (`HA-O2`) or Stage A pre-flight (`HA-O3`)
- **THEN** the configuration fails closed and is rejected as a security or reliability boundary violation

### Requirement: Strict Separation From Secure Home Service Credentials and Zero-Secret Tracking

The Home Assistant Container NVMe root (`/var/lib/home-assistant/config`) and
private human owner credentials (stored in **1Password** per the `solar-pi`
model, with zero Bitwarden requirement in Stage A) SHALL remain strictly
isolated from Secure Home control-plane storage (`/var/lib/secure-home/`),
ephemeral `noswap` `tmpfs` secrets (`/run/secure-home/secrets/`), OpenFGA keys,
Gridwise, and future Stage B `svc_platform_ha_read` service tokens, and tracked
repository files SHALL contain zero secrets, real private LAN IPs, real MAC
addresses, or real tailnet domains.

#### Scenario: Disjoint filesystem mounts enforce mutual isolation between Home Assistant and Secure Home

- **GIVEN** the canonical Pi 5 filesystem layout across Stage A and Stage B
- **WHEN** Home Assistant Container and future Secure Home control-plane containers are inspected
- **THEN** Home Assistant mounts only `/var/lib/home-assistant/config` (and optional opt-in `/run/dbus:ro`), optional `voice-local` Wyoming containers mount only `/var/lib/home-assistant/wyoming/` (holding zero HA tokens and never mounting `/var/lib/home-assistant/config`), and none of them EVER mount `/run/secure-home/secrets/`, `/var/lib/secure-home/`, or `/opt/secure-home/`
- **AND** `services/control-plane`, `household-openfga`, `services/runner-control`, and B4 agent sandboxes NEVER mount `/var/lib/home-assistant/config` or `/var/lib/home-assistant/wyoming/` and NEVER receive the human HA owner credential or Voice PE ESPHome encryption key

#### Scenario: Tracked documentation and templates pass secret and identifier hygiene checks

- **GIVEN** all files added or modified by this change
- **WHEN** `bash scripts/validate-scaffold.sh` and `bash scripts/scan-secrets.sh` execute
- **THEN** zero secret-shaped filenames, zero secret-shaped values, zero real RFC 1918 LAN IPs, zero real MAC addresses, and zero real tailnet domain names exist in tracked files

---

## Failure Semantics

| Condition | Required outcome | Classification |
|---|---|---|
| Editing `deploy/AGENTS.md`, `deploy/README.md`, or creating `deploy/home-assistant/` while ADR-0028 is `Proposed` | Refuse / fail review | change-attributable |
| Secret, real private IP, real MAC, or real tailnet name in tracked docs | Fail `scan-secrets.sh` or review | change-attributable |
| Broken index link or missing ADR required section | Fail `validate-scaffold.sh` | change-attributable |
| Kernel `memory` cgroup disabled (`MemoryLimit=false`) on `home-agent-pi` | Block Stage A container start until `cmdline.txt` updated + rebooted | operational / fail-closed |
| SQLite `PRAGMA integrity_check;` returns non-`ok` during backup or restore | Abort backup/restore and preserve failed state for operator recovery | operational / fail-closed |
| Wyoming STT/TTS port bound to `0.0.0.0` or HA token/config mounted into speech container | Fail PR-2 static check (`HA-O2`) and Stage A pre-flight (`HA-O3`) | change-attributable / operational |
| Bare-metal hardware restore before live drill (`HA-O4`) | Explicitly classify restore readiness as `UNVERIFIED` (never claim verified) | operational / fail-closed |

## Compatibility

- All existing ADRs (`ADR-0001`–`ADR-0027`),
  [`governance/state.json`](../../../../../governance/state.json),
  [`governance/STATE.md`](../../../../../governance/STATE.md),
  [`governance/consumers.json`](../../../../../governance/consumers.json),
  [`docs/decisions/INDEX.md`](../../../../../docs/decisions/INDEX.md),
  [`docs/architecture/unresolved-decisions.md`](../../../../../docs/architecture/unresolved-decisions.md),
  [`deploy/AGENTS.md`](../../../../../deploy/AGENTS.md), and
  [`deploy/README.md`](../../../../../deploy/README.md) remain completely unchanged by
  PR-1 and this revision.
- Reuses and aligns directly with [`docs/operations/pi-deployment-baseline.md`](../../../../../docs/operations/pi-deployment-baseline.md),
  [`docs/operations/pi-recovery-and-reproducibility.md`](../../../../../docs/operations/pi-recovery-and-reproducibility.md),
  and merged [`deploy/pi/`](../../../../../deploy/pi/README.md) (`--memory-cgroup-only`,
  `--stage stage-a`, `--ha-firewall-phase phase1|phase2`,
  `10-secure-home-table-scoped.conf`, truthful table-scoped `rollback-status.json`
  rollback reporting, fail-closed damaged-provenance recovery via
  `--confirm-provenance-recovery`, live kernel firewall readiness via
  `verify-host-readiness.sh --stage stage-a --expected-ha-firewall-phase <phase1|phase2>`
  + `--require-onboarding-ready`, on-disk-only `check-drift.sh --stage stage-a`,
  and `backup-verify.sh` independent trust anchors) without modifying any
  `deploy/` files while ADR-0028 remains `Proposed`.

## Deferred Behavior

- **PR-2 (blocked on ADR-0028 acceptance via live ADR-0021/ADR-0023 registry +
  explicit Stage A authoring task contract — Path 1B):** Narrow governance
  amendment to `deploy/AGENTS.md`, `deploy/README.md`, and
  `deploy/compose/README.md`, plus authoring of inert `deploy/home-assistant/`
  (`docker-compose.yml` including core `home-assistant` and optional
  `profiles: [voice-local]` loopback-only `wyoming-whisper` + `wyoming-piper`,
  non-secret `.env.example`, `README.md`) and static Compose security
  verification (`HA-O2`).
- **Stage A Live Execution (blocked on human operator execution authorization —
  never coding-agent executed):** Standalone boot prep
  (`prepare-host.sh --apply --memory-cgroup-only` + reboot), Stage A host prep
  & Phase 1 (`prepare-host.sh --apply --stage stage-a --ha-firewall-phase phase1`
  + `verify-host-readiness.sh --stage stage-a --expected-ha-firewall-phase phase1 --require-onboarding-ready`
  + `check-drift.sh --stage stage-a` + separate external reachability probe,
  zero Stage B provisioning), `docker compose --profile voice-local up -d`,
  operator SSH local-forward onboarding + **1Password** MFA, **Backup #1**
  (`age -e -R` excluding `/var/lib/home-assistant/wyoming/`, off-storage
  **1Password** 5-tuple), Phase 2 transition
  (`--stage stage-a --ha-firewall-phase phase2` +
  `verify-host-readiness.sh --stage stage-a --expected-ha-firewall-phase phase2`
  + `check-drift.sh --stage stage-a` + separate external reachability check),
  pinned `eth0` Local network URL, Voice PE adoption +
  **`"Okay Nabu, what time is it?"`** validation, mandatory **Backup #2**, and
  live restore drill (`HA-O4`).
- **Stage B Control-Plane Integration (blocked on Proposed ADR-0025 + Proposed
  ADR-0026 + Proposed ADR-0027 + Stage B authorization):** Provisioning
  `svc_platform_ha_read`, `/run/secure-home/secrets/ha_read_token`, narrow
  `br-*` → `8123/tcp` `nftables` rule, live `ReadOnlyHomeAssistantClient`
  wiring, and governed read-only household voice requests such as
  **`"Okay Nabu, is my garage closed?"`**.
