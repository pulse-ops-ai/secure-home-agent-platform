# Implementation Tasks: home-assistant-container-lifecycle

## Contract

Implementation is governed by:

- `proposal.md`
- `specs/home-assistant-container-lifecycle/spec.md`
- `design.md`
- `assurance.md`

These artifacts define the accepted change contract.

Task completion does not redefine the specification, architecture, or assurance
model.

---

## Implementation Authorization

This section RECORDS external authorization. It can never create it.

OpenSpec artifacts are planning documents. The implementation authority is a
GitHub issue, an explicit user task, or another repository-approved task
contract — never this file, and never the assurance artifact.

### External authority

| Field | Value |
|---|---|
| Source type | `user_task` / `task_contract` + explicit retrospective human owner confirmation (`2027-01-01`) |
| Source id / link | Track 1 Stage A Operational Closeout (branch `docs/stage-a-operational-closeout` on `main` `9ea114cabd978235b36c3ca06e90ff3055a59082`; following completed PR-1 planning revision on `366d7b71` and PR-2 inert Stage A repo authoring on `410b2a4c`) |
| Authorized scope | **Documentation-only Stage A operational closeout + retrospective owner confirmation record:** Record owner `@mikegtech`'s explicit `2027-01-01` retrospective confirmation applying **exclusively** to the completed Stage A physical deployment and operator activities performed on `home-agent-pi` (`2026-12-31` – `2027-01-01`, granting **zero** additional live infrastructure authority, without backdating or manufacturing historical evidence); close Task `3.1` / `HA-O3`; record the exact breaker-based outage observation and **UNVERIFIED / owner-deferred** WAN-outage and offline cold-start disposition (preserving local speech processing, existing offline capabilities, and fail-closed authorization/safety unchanged); keep Task `3.2` / `HA-O4` and NAS backup automation deferred until UniFi NAS arrival; keep Task `4.1` / `HA-O5` (Stage B) `NOT_AUTHORIZED`; and reconcile stale repository status prose |
| Constraints | Do NOT edit any accepted ADR (`docs/decisions/ADR-*`), `governance/state.json`, `governance/STATE.md`, or `governance/consumers.json`; do NOT touch `deploy/pi/*`, `deploy/home-assistant/docker-compose.yml`, or `deploy/home-assistant/.env.example`; keep `deploy/home-assistant/` strictly 3 files; zero live Pi/SSH/Docker/UniFi operations; zero private household identifiers (no real RFC 1918 IPs, MACs, SSIDs, `.ts.net` names, real `age1` keys, or 1Password item IDs) |
| Owner | @mikegtech (repository owner) |
| Recorded at | `2027-01-01` (retrospective owner confirmation of completed Stage A operator activities) / `main` `9ea114cabd978235b36c3ca06e90ff3055a59082` |

### Status

**`STAGE_A_OPERATIONAL_CLOSEOUT_COMPLETE_WITH_DEFERRED_ITEMS`**

- **PR-1 & V1 Voice Revision (ADR-0028, Lifecycle Runbook, Pi Recovery Runbook Reconciliation, OpenSpec planning package):** **`COMPLETED`**
- **PR-2 (Narrow `deploy/AGENTS.md` + `deploy/README.md` + `deploy/compose/README.md` amendment, `docs/operations/` alignment, inert `deploy/home-assistant/` authoring including `profiles: [voice-local]`, & `HA-O2` static regression guard):** **`COMPLETED`** (inert authoring only; zero coding-agent live host execution).
- **Stage A Operator Execution on `home-agent-pi` (Task `3.1` / `HA-O3`):** **`COMPLETE_RETROSPECTIVELY_CONFIRMED_BY_OWNER`** — Owner `@mikegtech` explicitly confirmed on `2027-01-01` that the completed Stage A physical deployment and operator activities on `home-agent-pi` (`2026-12-31` – `2027-01-01`) were owner-authorized and personally performed by the owner (applying **exclusively** to those completed Stage A activities and granting **zero** additional live infrastructure authority; coding agents remain permanently prohibited from live deployments). Guaranteed WAN-outage availability and offline cold-start qualification are explicitly recorded as **UNVERIFIED and owner-deferred** from the immediate milestone (no additional outage testing scheduled; local speech processing, existing offline capabilities, and all fail-closed authorization and safety behavior remain preserved unchanged).
- **Stage A Deferred Post-Launch Items (Task `3.2` / `HA-O4` clean-media/replacement-hardware restore drill, automated recurring encrypted backups, UniFi NAS integration, and native NAS remote backup replication):** **`DEFERRED_UNTIL_UNIFI_NAS`** (`NOT_AUTHORIZED` for coding-agent execution).
- **Stage B Secure Home Control-Plane Read-Only Integration (Task `4.1` / `HA-O5` — `svc_platform_ha_read`, `/run/secure-home/secrets/ha_read_token`, `ReadOnlyHomeAssistantClient` wiring, and governed household voice requests such as `"Okay Nabu, is my garage closed?"`):** **`NOT_AUTHORIZED`** — blocked on Proposed ADR-0025 (`U10` / `#15`), Proposed ADR-0026 (`U8` / `#13`), Proposed ADR-0027 (`U2` / `#7` for governed agent runs), and explicit Stage B deployment authorization.

---

## Landing Plan

| Landing | Ships | Authority posture | Completion condition |
|---|---|---|---|
| **PR-1 & V1 Voice Revision** *(completed)* | `ADR-0028` (V1 `profiles: [voice-local]`, Speech-to-Phrase evaluation, UDM Pro Max IoT-VLAN compatibility, Finding D backup authenticity/rollback + Backup #2, live `ADR-0021`/`ADV-G54` `O1`/`O2`), `docs/operations/home-assistant-container-lifecycle.md`, `docs/operations/pi-recovery-and-reproducibility.md`, and `openspec/changes/home-assistant-container-lifecycle/**` | **inert / planning only** | **Completed & merged** (`ADR-0028` lifecycle recorded in `governance/state.json`) |
| **PR-2** *(completed)* | Narrow `deploy/AGENTS.md` + `deploy/README.md` + `deploy/compose/README.md` edits; inert `deploy/home-assistant/` (`docker-compose.yml` with core HA + optional loopback-only `profiles: [voice-local]` Whisper/Piper, `.env.example`, `README.md`) + static Compose check (`HA-O2`) | **inert deployment descriptor** (never executed by coding agents) | **Completed & merged** (`HA-O1` and `HA-O2` satisfied; coding agents remain prohibited from live execution) |
| **Stage A Operator Execution — Task `3.1` / `HA-O3`** *(completed; owner-confirmed `2027-01-01`)* | Live Pi 5 standalone `--memory-cgroup-only` + reboot, `--stage stage-a --ha-firewall-phase phase1` + `verify-host-readiness.sh` + `check-drift.sh` + external probe, `docker compose --profile voice-local up -d` (`home-assistant:2026.12.4`, `wyoming-whisper:3.13.0`, `wyoming-piper:2.5.7`), operator SSH local-forward onboarding + **1Password** MFA + UI-managed HTTP IP banning, **Backup #1**, Phase 2 firewall transition, pinned `eth0` Local network URL, physical Voice PE adoption & local voice interaction (built-in Conversation + local Whisper/Piper), **Backup #2**, printed offline recovery sheet, secondary digital recovery-key custody, Tailscale key-expiration remediation, Pi `gh` logout, and Bluetooth housekeeping | **human-operator-executed Stage A runtime** — retrospectively confirmed by `@mikegtech` on `2027-01-01` strictly for these completed Stage A activities (zero additional live infrastructure authority; zero Secure Home / OpenFGA / Runner / Bitwarden `bws` / Cloud Speech / Gridwise coupling) | **Task `3.1` / `HA-O3` CLOSED.** Guaranteed WAN-outage availability & offline cold-start qualification explicitly recorded **UNVERIFIED and owner-deferred** (no additional outage testing scheduled; local speech, existing offline capabilities, and fail-closed safety/authorization preserved unchanged) |
| **Stage A Post-Launch Drill & NAS Automation — Task `3.2` / `HA-O4`** *(deferred)* | Clean-media / replacement-hardware restore drill (`HA-O4`), automated recurring encrypted backups, UniFi NAS integration, and native NAS remote backup replication | **human-operator-only** (`NOT_AUTHORIZED` for coding agents) | Explicitly deferred until UniFi NAS arrives |
| **Stage B Integration — Task `4.1` / `HA-O5`** *(deferred, `NOT_AUTHORIZED`)* | `svc_platform_ha_read` provisioning, `/run/secure-home/secrets/ha_read_token`, narrow `br-*` → `8123/tcp` rule, `ReadOnlyHomeAssistantClient` & `household-openfga` launch, governed household voice requests (`"Okay Nabu, is my garage closed?"`) | **governed control-plane integration** | Blocked until ADR-0025, ADR-0026, ADR-0027, and Stage B authorization complete |

---

# PR-1 — Proposed ADR-0028, Lifecycle Strategy Runbook, and OpenSpec Package

## Completion Definition

PR-1 is complete only when:

- every PR-1 authoring and verification task is complete;
- `deploy/AGENTS.md`, `deploy/README.md`, `deploy/`, existing ADRs, and
  `docs/architecture/unresolved-decisions.md` remain completely untouched;
- zero secrets, real private IPs, real MAC addresses, or real tailnet domain
  names exist in tracked files;
- all required local validation gates pass cleanly on the frozen branch head.

---

## 1. Architecture Proposal, Operational Runbook, and OpenSpec Artifacts

- [x] **1.1 Author Proposed ADR-0028 and register in `docs/decisions/INDEX.md`**
  <!-- agent-task: 1.1 paths=docs/decisions/ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md,docs/decisions/INDEX.md checks=validate-scaffold,scan-secrets,governance-pytest risk=high prerequisites=none -->

  **Implements**

  - Requirement: Debian 13 Docker Compose Hosting and Non-HAOS Boundary; Narrow Governance Distinction; Two-Stage Authorization Boundary
  - Invariant(s): `HAL-INV-001`, `HAL-INV-002`, `HAL-INV-003`, `HAL-INV-004`, `HAL-INV-009`
  - Design decision(s): `D1`, `D2`, `D3`

  **Change**

  Author Proposed `ADR-0028` retaining Debian 13 + Docker Compose (rejecting
  HAOS), specifying the exact proposed narrow diff for `deploy/AGENTS.md` and
  `deploy/README.md` without applying it, proving Stage A independence from
  Stage B gates, and registering ADR-0028 as `Proposed` in
  `docs/decisions/INDEX.md` (table, callout, and *Which ADRs apply* mapping).

  **Proof required**

  - `EX-HAL-001`, `EX-HAL-002`, `EX-HAL-005`

- [x] **1.2 Author `docs/operations/home-assistant-container-lifecycle.md` and register in `docs/operations/INDEX.md`**
  <!-- agent-task: 1.2 paths=docs/operations/home-assistant-container-lifecycle.md,docs/operations/INDEX.md checks=validate-scaffold,scan-secrets risk=high prerequisites=1.1 -->

  **Implements**

  - Requirement: Pinned ARM64 Image, Host Prerequisites, Bounded Resources, and Graceful Shutdown; Two-Phase Host Networking, Minimal Privileges, Retained Host Daemons, and Conditional Radio Isolation; Public-Key-Only `age` Off-Host Backup, Schema-Safe Rollback, and Verified-Status Hardware Restore; Strict Separation From Secure Home Service Credentials
  - Invariant(s): `HAL-INV-003` through `HAL-INV-009`
  - Design decision(s): `D4`, `D5`, `D6`, `D7`

  **Change**

  Author the complete Path 1B operational strategy, two-phase SSH-tunnel
  onboarding & `nftables` `input` policy, operator execution/onboarding/rollback
  checklists, and lifecycle runbook aligned with Track 3
  (`docs/operations/pi-deployment-baseline.md`, `deploy/pi/`), PR #181's opt-in
  `--disable-modem-manager`, external UniFi controls, 1Password (`solar-pi`
  model), retained `bluez`/`avahi`, optional deferred SSH hardening, and
  public-key-only `age -e -R` backups using strictly RFC 5737 / RFC 6598 /
  RFC 8375 placeholders, and index it cleanly in `docs/operations/INDEX.md`.

  **Proof required**

  - `EX-HAL-002`, `EX-HAL-005`

- [x] **1.3 Author governed OpenSpec change `openspec/changes/home-assistant-container-lifecycle/`**
  <!-- agent-task: 1.3 paths=openspec/changes/home-assistant-container-lifecycle/** checks=openspec-strict,validate-scaffold,scan-secrets risk=medium prerequisites=1.1,1.2 -->

  **Implements**

  - Requirement: All added requirements in `specs/home-assistant-container-lifecycle/spec.md`
  - Invariant(s): `HAL-INV-001` through `HAL-INV-009`

  **Change**

  Author `proposal.md`, `specs/home-assistant-container-lifecycle/spec.md`,
  `design.md`, `assurance.md`, and `tasks.md` under `governed-spec-driven-v1`.

  **Proof required**

  - `EX-HAL-003`

- [x] **1.4 Execute PR-1 deterministic verification suite**
  <!-- agent-task: 1.4 paths=docs/**,openspec/changes/home-assistant-container-lifecycle/** checks=format,openspec-strict,validate-scaffold,scan-secrets,pytest-governance risk=high prerequisites=1.1,1.2,1.3 -->

  **Proves**

  - `EX-HAL-001`, `EX-HAL-002`, `EX-HAL-003`, `EX-HAL-004`
  - Commands: `node scripts/render-governance-state.mjs --check`,
    `node scripts/check-governance-state.mjs --json`,
    `node scripts/check-governance-history.mjs --base <main> --target HEAD --json`,
    `pnpm run format:check`,
    `bash scripts/validate-scaffold.sh`, `bash scripts/scan-secrets.sh`,
    `git diff --check`, and targeted pytest suites
    (`tests/test_documentation_authority.py`, `tests/test_workspace_scaffold.py`,
    `tests/test_pi_infrastructure.py`, `tests/test_governance_post_activation_evolution.py`,
    `tests/test_openspec_review_gate.py`, `tests/test_openspec_cli_conformance.py`).

- [x] **1.5 Pre-acceptance V1 local-first Voice PE & live `ADR-0021` governance revision**
  <!-- agent-task: 1.5 paths=docs/decisions/ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md,docs/operations/home-assistant-container-lifecycle.md,openspec/changes/home-assistant-container-lifecycle/** checks=governance-state,governance-history,validate-scaffold,scan-secrets,format,pytest risk=high prerequisites=1.4 -->

  **Implements**

  - Requirement: Optional Local-First Voice Processing (`profiles: [voice-local]`) for Home Assistant Voice Preview Edition; live `ADR-0021`/`ADR-0023` `O1`/`O2` (`ADV-G54`) reconciliation; exact Stage A authoring specification in PR-2 reusing `pi-deployment-baseline.md` & `pi-recovery-and-reproducibility.md`
  - Invariant(s): `HAL-INV-001` through `HAL-INV-010`
  - Design decision(s): `D1`–`D8`

  **Change**

  Revise Proposed `ADR-0028` (keeping `- **Status:** Proposed`),
  `docs/operations/home-assistant-container-lifecycle.md`, and OpenSpec
  planning docs to add V1 `profiles: [voice-local]` (Wyoming Whisper + Piper +
  built-in Conversation, loopback-only `127.0.0.1:10300`/`10200`, separate
  `/var/lib/home-assistant/wyoming/` model cache excluded from backups,
  independent resource caps & healthchecks preserving `>= 2 GiB` Pi 5 OS
  headroom, zero HA tokens, zero cloud speech by default, pinned `eth0` Local
  network URL, UniFi same-VLAN vs. IoT-VLAN guidance), evaluate
  `rhasspy/wyoming-speech-to-phrase`, anchor Stage A `"Okay Nabu, what time is
  it?"` and Stage B `"Okay Nabu, is my garage closed?"`, fix `O2` (`ADV-G54`),
  align §2 diff context lines with current `main`, and remove obsolete
  pre-activation `#131` phrasing without touching `deploy/`, `governance/`, or
  `docs/decisions/INDEX.md`.

  **Proof required**

  - `EX-HAL-001`, `EX-HAL-002`, `EX-HAL-003`, `EX-HAL-004`, `EX-HAL-005`

---

## PR-1 Completion Gate

PR-1 / V1 revision may merge only when:

- [x] Tasks `1.1` through `1.5` are complete and verified.
- [x] `git diff --name-only` proves zero changes to `deploy/`, `governance/`,
      `docs/decisions/INDEX.md`, existing ADRs, or
      `docs/architecture/unresolved-decisions.md`.
- [x] All local validation gates pass with zero failures and zero secret
      findings.
- [x] Controller review and owner acceptance preparation complete.

---

# PR-2 — Stage A Repo Authoring Assignment: Narrow `deploy/` Governance Amendment & Inert `deploy/home-assistant/` Descriptor (`COMPLETED` — Inert Authoring Only)

> **INERT AUTHORING ONLY (PR-2 COMPLETED):** Authorized for repository authoring
> after `ADR-0028` acceptance on `main`
> `410b2a4c9bbc7c3f8d4b6791fc07691fae89ec50`. Coding agents remain permanently
> prohibited from running `docker compose up`, pulling/starting containers, or
> touching `home-agent-pi`. Subsequent human-operator Stage A execution
> (Task `3.1` / `HA-O3`) was completed by owner `@mikegtech` and retrospectively
> confirmed on `2027-01-01` strictly for those completed Stage A activities
> (granting zero additional live infrastructure authority); Task `3.2` (`HA-O4`)
> remains deferred until the UniFi NAS arrives, and Stage B integration
> (Task `4.1` / `HA-O5`) remains strictly `NOT_AUTHORIZED`.
>
> **Reused Pi readiness baseline (mandatory context for PR-2 authoring):**
> Build directly on [`docs/operations/pi-deployment-baseline.md`](../../../docs/operations/pi-deployment-baseline.md),
> [`docs/operations/pi-recovery-and-reproducibility.md`](../../../docs/operations/pi-recovery-and-reproducibility.md),
> and [`deploy/pi/`](../../../deploy/pi/README.md) — specifically Raspberry Pi 5
> Debian 13 ARM64, standalone `--memory-cgroup-only` boot prep + reboot,
> `--stage stage-a` (zero Stage B provisioning), managed `--ha-firewall-phase phase1|phase2`
> with `10-secure-home-table-scoped.conf`, truthful table-scoped `rollback-status.json`
> telemetry, fail-closed damaged-provenance protection (`--confirm-provenance-recovery`),
> live kernel readiness (`verify-host-readiness.sh --stage stage-a --expected-ha-firewall-phase <phase1|phase2>`
> + `--require-onboarding-ready`) plus on-disk-only `check-drift.sh --stage stage-a`,
> `99-secure-home.conf` overriding
> `40-rpi-volatile-storage.conf`, `/etc/docker/daemon.json`, retained `bluez` &
> `avahi-daemon`, optional deferred SSH hardening (preserving existing SSH
> `authorized_keys`/`sshd`, `sudo`, and `tmux`), **UniFi Dream Machine Pro Max**
> perimeter VLAN & static DHCP controls, and public-key-only `age -e -R` backup
> with post-encryption manifest + off-storage **1Password** 5-tuple custody +
> optional `ssh-keygen -Y sign`/`verify` + mandatory **Backup #2** post-Voice-PE.

- [x] **2.1 Apply narrow governance amendment to `deploy/AGENTS.md`, `deploy/README.md`, and `deploy/compose/README.md` (`HA-O1`)**
  <!-- agent-task: 2.1 paths=deploy/AGENTS.md,deploy/README.md,deploy/compose/README.md checks=validate-scaffold,scan-secrets,governance-state risk=high prerequisites=ADR-0028-accepted -->

  **Implements**

  - Requirement: Narrow Governance Distinction Between Deployment Descriptors and Household Runtime State (`HA-O1`)
  - Design decision(s): `D2`
  - Change: Apply exact `ADR-0028` §2 narrow diffs separating inert deployment
    descriptors (`deploy/home-assistant/`, including optional `profiles:
    [voice-local]`) from non-Git `/var/lib/home-assistant/config` and
    `/var/lib/home-assistant/wyoming/`, keeping all `stable-pointer` `ADV-G24`
    constraints intact.

- [x] **2.2 Author inert, reproducible `deploy/home-assistant/` descriptor (`docker-compose.yml`, `.env.example`, `README.md`) covering core HA + optional `profiles: [voice-local]` (`HA-O1`, `HA-O2`)**
  <!-- agent-task: 2.2 paths=deploy/home-assistant/** checks=docker-compose-config,validate-scaffold,scan-secrets,governance-state risk=high prerequisites=2.1 -->

  **Implements**

  - Requirement: Pinned ARM64 Image, Host Prerequisites, Bounded Resources, and Graceful Shutdown; Two-Phase Host Networking, Minimal Privileges, Retained Host Daemons, and Conditional Radio Isolation; Optional Local-First Voice Processing (`profiles: [voice-local]`); Public-Key-Only `age` Off-Host Backup & Recovery Separation; Strict Separation From Secure Home Service Credentials
  - Design decision(s): `D1`, `D4`, `D5`, `D6`, `D7`, `D8`
  - Deliverables inside `deploy/home-assistant/` (**strictly zero Tier-1 `ADV-G46` governance-claim strings**, zero secrets, zero real private IPs/MACs/tailnets):
    1. `docker-compose.yml`:
       - Core `home-assistant`: pinned `ghcr.io/home-assistant/home-assistant@sha256:...` (`linux/arm64`), `network_mode: host`, `privileged: false`, `no-new-privileges:true`, `cap_drop: [ALL]` + minimal `s6-overlay` `cap_add`, `TZ=America/Chicago`, `/var/lib/home-assistant/config:/config`, `cpus: '2.00'`, `memory: 2048M`, `reservations.memory: 512M`, `pids: 256`, `restart: unless-stopped`, `stop_grace_period: 60s`, local `127.0.0.1:8123/manifest.json` healthcheck, `json-file` (`10m` × `5`, compressed).
       - Optional `profiles: [voice-local]` on dedicated bridge `voice_local`:
         - `wyoming-whisper`: pinned `rhasspy/wyoming-whisper@sha256:...` (`linux/arm64`), `127.0.0.1:10300:10300` ONLY, `privileged: false`, `no-new-privileges:true`, `cap_drop: [ALL]`, `/var/lib/home-assistant/wyoming/whisper:/data`, `2.00` CPU / `1024M` / `256M` res / `128` PIDs, `stop_grace_period: 15s`, independent TCP healthcheck, `json-file` logs, zero HA tokens.
         - `wyoming-piper`: pinned `rhasspy/wyoming-piper@sha256:...` (`linux/arm64`), `127.0.0.1:10200:10200` ONLY, `privileged: false`, `no-new-privileges:true`, `cap_drop: [ALL]`, `/var/lib/home-assistant/wyoming/piper:/data`, `1.00` CPU / `512M` / `128M` res / `64` PIDs, `stop_grace_period: 15s`, independent TCP healthcheck, `json-file` logs, zero HA tokens.
    2. `.env.example`: Non-secret placeholder digest/model variables (`HA_IMAGE_DIGEST`, `WYOMING_WHISPER_IMAGE_DIGEST`, `WYOMING_PIPER_IMAGE_DIGEST`, `WYOMING_WHISPER_MODEL=tiny-int8`, `WYOMING_PIPER_VOICE=en_US-lessac-medium`).
    3. `README.md`: Reproducible deployment, backup (`age -e -R` excluding `/var/lib/home-assistant/wyoming/`), recovery (reusing `pi-deployment-baseline.md` & `pi-recovery-and-reproducibility.md`), Phase 1/Phase 2 onboarding (`eth0` Local network URL pin, UniFi same-VLAN vs. IoT-VLAN), Voice PE **`"Okay Nabu, what time is it?"`** validation, resource rationale preserving `>= 2 GiB` Pi 5 OS headroom, failure modes, and offline `docker compose config` verification.

- [x] **2.3 Add deterministic static Compose & security-boundary verification (`HA-O2`)**
  <!-- agent-task: 2.3 paths=scripts/**,tests/** checks=pytest,validate-scaffold,scan-secrets,governance-state risk=high prerequisites=2.2 -->

  **Implements**

  - Proof required: `EX-HAL-006` (`HA-O2`)
  - Verifies statically (offline, zero container launch): valid `docker compose config` (default + `--profile voice-local`), immutable `@sha256:` `linux/arm64` pins on every service, independent CPU/memory/PID ceilings preserving `>= 2 GiB` headroom, `stop_grace_period` & healthchecks on every service, `privileged: false`, `no-new-privileges:true`, `cap_drop: [ALL]`, loopback-only Wyoming ports (`127.0.0.1:10300`, `127.0.0.1:10200`), disjoint `/var/lib/home-assistant/wyoming/` vs. `/var/lib/home-assistant/config`, zero `/run/secure-home/secrets` / `/var/lib/secure-home` / `/var/run/docker.sock` mounts, zero HA tokens in Wyoming env/mounts, and zero `ADV-G46` Tier-1 governance claims in `deploy/home-assistant/**`.

---

# Stage A Operator Execution (Task 3.1 Complete / Task 3.2 Deferred) & Stage B Integration (`NOT_AUTHORIZED`)

> **HUMAN OPERATOR ONLY — NEVER CODING-AGENT EXECUTED:** Task `3.1` (`HA-O3`)
> was performed personally by owner `@mikegtech` on `home-agent-pi`
> (`2026-12-31` – `2027-01-01`) and retrospectively confirmed as
> owner-authorized on `2027-01-01` **exclusively** for those completed Stage A
> activities (granting **zero** additional live infrastructure authority).
> Task `3.2` (`HA-O4`) remains deferred until the UniFi NAS arrives, and
> Task `4.1` (Stage B / `HA-O5`) remains strictly `NOT_AUTHORIZED`.

- [x] **3.1 Human operator Stage A standalone `--memory-cgroup-only` + reboot, `--stage stage-a --ha-firewall-phase phase1` + `verify-host-readiness.sh --stage stage-a --expected-ha-firewall-phase phase1 --require-onboarding-ready` + `check-drift.sh --stage stage-a` + separate external probe (zero Stage B provisioning), `docker compose --profile voice-local up -d`, private owner onboarding, Backup #1 (off-storage 1Password 5-tuple), `--stage stage-a --ha-firewall-phase phase2` + `verify-host-readiness.sh --stage stage-a --expected-ha-firewall-phase phase2` + `check-drift.sh --stage stage-a` + separate external check, pinned `eth0` Local network URL, Voice PE adoption, physical `"Okay Nabu, what time is it?"` validation, and mandatory Backup #2 (`HA-O3`)**
  <!-- agent-task: 3.1 paths=docs/operations/home-assistant-container-lifecycle.md checks=operator-preflight risk=high prerequisites=2.3,operator-execution-authorization -->

  **Stage A Operator Execution Record (`2026-12-31` – `2027-01-01`, physical deployment on `home-agent-pi` from durable `main` `67fa8748`; retrospectively confirmed as owner-authorized by `@mikegtech` on `2027-01-01` exclusively for these completed Stage A activities, granting zero additional live infrastructure authority; Task `3.1` / `HA-O3` CLOSED):**

  - [x] **Standalone boot prep (`--memory-cgroup-only`) + reboot:** Applied on `home-agent-pi` and verified `memory` cgroup active and Docker `MemoryLimit=true`.
  - [x] **Stage A Phase 1 host prep & onboarding isolation:** Applied `--stage stage-a --ha-firewall-phase phase1`; verified `verify-host-readiness.sh` and `check-drift.sh` exit `0`, external workstation probe confirmed `:8123` blocked, and zero Stage B artifacts were provisioned.
  - [x] **Container launch (`--profile voice-local`) & empirical `HA-O3` checks:** Launched pinned `linux/arm64` digests (`home-assistant:2026.12.4`, `wyoming-whisper:3.13.0`, `wyoming-piper:2.5.7`) and empirically verified minimal `s6-overlay` `cap_add`, clean `60s` SQLite shutdown, `0750` `/data` compatibility, native Wyoming healthchecks, and loopback-only `127.0.0.1:10300`/`10200` listeners.
  - [x] **Private loopback onboarding & UI-managed HTTP IP banning:** Completed via SSH local port-forward; stored owner credentials and TOTP secret (seed / OTP URI) in **1Password**; configured UI-managed HTTP IP-ban threshold (`5`) and verified persistence in `.storage/http` (`data.stable.ip_ban_enabled == true`, `data.stable.login_attempts_threshold == 5`, `data.pending == null`, `data.yaml_migration_done == true`, zero `http:` YAML block).
  - [x] **Encrypted Backup #1:** Captured via `age -e -R` excluding `/var/lib/home-assistant/wyoming/`, Ed25519-signed manifest, off-storage **1Password** 5-tuple recorded, and workstation freeze-and-verify + spot decrypt confirmed `PRAGMA integrity_check;` = `ok`.
  - [x] **Stage A Phase 2 firewall transition:** Applied `--stage stage-a --ha-firewall-phase phase2`; verified `verify-host-readiness.sh` and `check-drift.sh` exit `0` plus external LAN/Tailscale `:8123` reachability.
  - [x] **Local-first Voice PE Assist pipeline & local speech demonstration:** Pinned wired `eth0` Local network URL, adopted physical Voice PE (ESPHome Noise PSK stored in **1Password**), configured local Wyoming Whisper (`127.0.0.1:10300`), built-in Conversation integration, and local Wyoming Piper (`127.0.0.1:10200`) Assist pipeline, and completed successful local voice interaction (zero cloud speech, zero Stage B coupling).
  - [x] **Encrypted Backup #2:** Captured post-Voice-PE snapshot and verified on operator workstation against the **1Password** ledger and Ed25519 manifest signature.
  - [x] **Printed offline emergency recovery sheet:** Printed and stored the physical offline emergency recovery sheet for the `age` private key.
  - [x] **Secondary digital recovery-key custody & post-deployment operator hardening:** Established secondary digital recovery-key custody in Bitwarden (alongside primary **1Password** vault), completed Tailscale key-expiration remediation on `home-agent-pi`, logged out GitHub CLI (`gh`) on the production Pi, completed onboard Bluetooth integration housekeeping (unused integration disabled), and removed temporary workstation 1Password session.

  **WAN Outage Observation & Owner Disposition (`2027-01-01`):**

  - **Empirical breaker-based outage observation:** During the owner's breaker-based outage test, household voice functionality was unavailable. Normal operation resumed automatically when internet service was restored, without configuration changes. This was **not** a controlled WAN-only test.
  - **Explicit disposition — `UNVERIFIED` and owner-deferred:** Guaranteed WAN-outage availability and offline cold-start qualification are removed from the immediate Stage A product milestone and recorded explicitly as **UNVERIFIED and owner-deferred** (never represented as successfully tested; no additional outage testing is scheduled).
  - **Preserved architecture & ADR scope determination:** Local speech processing, existing offline capabilities, and all fail-closed authorization and safety behavior are **preserved unchanged**. Every normative obligation of `ADR-0028` `HA-O3` is satisfied without requiring a WAN-disconnect test; therefore Task `3.1` / `HA-O3` closes cleanly with no superseding or amending ADR required (`ADR-0002` and `ADR-0009` long-term local-first architecture and fail-closed degraded-mode invariants remain intact; only a permanent repeal of that long-term offline architecture would require a superseding ADR).

- [ ] **3.2 Human operator Stage A live backup freeze-and-verify (off-storage 1Password 5-tuple + optional `ssh-keygen -Y verify`, excluding `/var/lib/home-assistant/wyoming/`) + replacement-hardware restore drill (`HA-O4`)**
  <!-- agent-task: 3.2 paths=docs/operations/home-assistant-container-lifecycle.md checks=operator-restore-drill risk=high prerequisites=3.1 -->

  - **Owner deferral (UniFi NAS pending):** Explicitly deferred until the **UniFi NAS** arrives: the `HA-O4` clean-media / replacement-hardware restore drill, automated recurring encrypted backups, UniFi NAS integration and local backup destination configuration, and native NAS-managed remote backup replication to AWS S3 or UniFi Cloud Storage (no custom cloud-storage adapters).

- [ ] **4.1 Stage B Secure Home control-plane read-only integration & governed `"Okay Nabu, is my garage closed?"` household voice request (`HA-O5`)**
  <!-- agent-task: 4.1 paths=deploy/compose/**,services/control-plane/** checks=stage-b-gates risk=trust-critical prerequisites=3.1,ADR-0025-accepted,ADR-0026-accepted,ADR-0027-accepted,stage-b-authorization -->
