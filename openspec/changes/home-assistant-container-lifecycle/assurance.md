# Assurance Plan: home-assistant-container-lifecycle

## Purpose

Defines the invariants, state space, decision tables, cross-requirement
interactions, proof obligations, hostile cases, mutation targets, and staged
landing plan proving that `home-assistant-container-lifecycle` safely governs
Home Assistant Container on `home-agent-pi` without weakening any existing
repository security or governance boundary.

---

## Risk Classification

**Risk:** `high`

### Rationale

Although PR-1 is documentation-only and completely inert (touching zero
`deploy/` governance files, zero runtime code, and zero live hosts), the
lifecycle contract it defines directly governs:

- physical-host security boundaries on `home-agent-pi` (`network_mode: host`,
  `nftables`, Linux capabilities, `cgroup` memory enforcement, USB/BLE device
  access);
- separation between Stage A household owner credentials and future Stage B
  Secure Home credentials (`/run/secure-home/secrets/`, `svc_platform_ha_read`);
- household privacy and confidentiality of encrypted off-host backups
  (`.storage/auth`, device tokens, occupancy history);
- data integrity across SQLite WAL shutdowns and one-way recorder schema
  migrations; and
- repository governance boundaries (`deploy/AGENTS.md`, `deploy/README.md`,
  ADR-0021 / ADR-0023 / ADR-0024 acceptance discipline).

## Critical Invariants

| ID | Invariant | Class |
|---|---|---|
| HAL-INV-001 | In PR-1, `deploy/AGENTS.md`, `deploy/README.md`, `deploy/compose/README.md`, all existing ADRs, and `docs/architecture/unresolved-decisions.md` remain byte-identical, and zero files are added under `deploy/`. | governance / compatibility |
| HAL-INV-002 | `ADR-0028` enters strictly with status `Proposed` (`- **Decides:**` + `- **Closes:** no unresolved decision`, verified via `parseGenesisAdrHeader` returning `lifecycle: "Proposed"`, `resolves: []`), resolves zero items in `U1–U11`, does not activate PR #131, and does not reuse the permanently expired ADR-0024 bridge. | governance |
| HAL-INV-003 | Stage A standalone Home Assistant Container installation (Path 1B) has zero technical dependency on Proposed ADR-0025 live read-token creation or Bitwarden, Proposed ADR-0026 OpenFGA deployment, `#131` governance activation, agent runner execution / workload identity, Gridwise, or optional deferred SSH hardening; Stage B remains strictly gated on all Stage B prerequisites. | security / governance |
| HAL-INV-004 | Home Assistant Container runs exclusively on Debian 13 ARM64 + Docker Compose from an immutable `ghcr.io/home-assistant/home-assistant@sha256:...` (`linux/arm64`) digest (never HAOS, never floating tags). | compatibility / behavior |
| HAL-INV-005 | Kernel `memory` cgroups (`cgroup_enable=memory cgroup_memory=1`, `MemoryLimit=true`), bounded CPU/memory/PID limits (`2.00` CPU / `2048M` / `256` PIDs), bounded container/journald/recorder storage, and `stop_grace_period: 60s` are mandatory prerequisites protecting co-located control-plane availability and SQLite integrity. | availability / data-integrity |
| HAL-INV-006 | `privileged: true`, `/var/run/docker.sock`, WAN exposure, Tailscale Funnel, exposing unclaimed `:8123` on LAN/Tailscale during Phase 1, and volatile `/dev/ttyUSB0` / `/dev/ttyACM0` mappings are unconditionally prohibited; `network_mode: host` traffic is filtered by host `nftables` `input` (NOT `DOCKER-USER`) with Phase 1 dropping all non-loopback `8123/tcp` (onboarding exclusively via `ssh -N -L 127.0.0.1:8123:127.0.0.1:8123 home-pi`) and Phase 2 scoping `:8123` to `$LAN_SUBNET`/`$TAILSCALE_CGNAT` and discovery UDP (`5353`, `1900`) strictly to `$LAN_IFACE`. | security / trust |
| HAL-INV-007 | Home Assistant storage (`/var/lib/home-assistant/config`) and owner credentials (**1Password**, `solar-pi` model) remain strictly disjoint from Secure Home storage (`/var/lib/secure-home/`), `noswap` `tmpfs` secrets (`/run/secure-home/secrets/`), and Git; neither side mounts the other's directories. | security / trust |
| HAL-INV-008 | Every off-host HA backup is captured consistently with fail-closed `PRAGMA integrity_check;` (`= "ok"`), fail-closed container/image `repo_digest` provenance, basename `sha256sum`, and public-key-only `age -e -R <pub.txt>` encryption with private key strictly off-Pi in **1Password**; every upgrade rollback restores the matching pre-upgrade snapshot + digest together; bare-metal restore stays labeled `UNVERIFIED` until drill `HA-O4` passes. | data-integrity / security |
| HAL-INV-009 | Tracked repository files contain zero secrets, zero real private LAN IPs, zero real MAC addresses, zero real tailnet domain names, and pass all scaffold, secret-scan, formatting, OpenSpec strict, and governance checks. | security / governance |

## State-Space Model

| Dimension | Values |
|---|---|
| ADR-0028 lifecycle state | `Proposed` (PR-1) / `Accepted` (future governed transition) |
| Authorization tier | `(a)` PR-1 planning / `(b)` PR-2 `deploy/` authoring / `(c)` Stage A operator launch / `(d)` Stage B integration |
| Stage B gates (`ADR-0025`, `ADR-0026`, `#131`) | All closed (`Proposed`/unready) / Partially ready / All accepted + authorized |
| Pi kernel `memory` cgroup state | Disabled (`MemoryLimit=false`, current `home-agent-pi`) / Enabled after reboot (`MemoryLimit=true`) |
| Network mode & phase | `network_mode: host` + Phase 1 non-loopback `8123` drop (SSH tunnel onboarding) / Phase 2 LAN/Tailscale `nftables` `input` + UniFi VLAN / Bridge fallback / Disallowed unclaimed LAN/tailnet `:8123`, WAN, or Tailscale Funnel |
| Radio & host daemon posture | Retained `bluez` & `avahi-daemon` + optional ESPHome BLE proxies or `/run/dbus:ro` / Conditional `ModemManager` masking (`--disable-modem-manager` before USB `/dev/serial/by-id/...` stick) / Disallowed `privileged: true` or `/dev/ttyUSB0` |
| Upgrade & rollback state | Clean upgrade / Failed upgrade with matching pre-upgrade snapshot + digest / Unsafe image-only downgrade (refused) |
| Hardware restore status | `UNVERIFIED` (current) / Verified by recorded live drill `HA-O4` |

## Decision Tables

| Observable state | Proof available | Required outcome | Classification |
|---|---|---|---|
| PR-1 diff touches only `docs/decisions/`, `docs/operations/`, `openspec/changes/home-assistant-container-lifecycle/` | `git status`, `validate-scaffold.sh`, `scan-secrets.sh`, `openspec validate --strict`, pytest governance checks | PR-1 eligible for review & merge | change-attributable |
| PR-1 diff modifies `deploy/AGENTS.md`, `deploy/README.md`, or adds `deploy/home-assistant/*` | `git diff --name-only` | Reject immediately (violates `HAL-INV-001`) | change-attributable |
| Stage A operator pre-flight sees `MemoryLimit=false` or Phase 1 non-loopback `8123` drop missing | `docker info`, `/proc/cgroups`, `nft list chain inet secure_home_host input` | Block Stage A container start until remediated (`ModemManager` active is non-blocking while zero USB sticks are attached) | operational |
| Stage A operator pre-flight passes while `ADR-0025`/`ADR-0026`/`#131`/Gridwise remain pending and SSH hardening is deferred | Operator execution authorization + Phase 1 pre-flight checks | Stage A standalone HA launch permitted into Phase 1 SSH-tunnel onboarding (zero Secure Home credentials) | operational |
| Stage B wiring attempted before `ADR-0025` + `ADR-0026` + `#131` + Stage B authorization | Governance status in `docs/decisions/INDEX.md` | Refused fail-closed (`NOT_AUTHORIZED`) | change-attributable |
| Upgrade fails after SQLite migration and operator proposes reverting digest only | Pre-upgrade `manifest.json` + backup archive | Refused — must restore matching pre-upgrade snapshot + digest together | operational |

## Cross-Requirement Interactions

| Interaction | Risk | Required proof |
|---|---|---|
| `network_mode: host` × co-located Stage B `control-plane` (`127.0.0.1:3000`) & `household-openfga` | A compromised HA container can reach host `127.0.0.1` loopback ports. | ADR-0002 / `trust-boundaries.md` cryptographic auth + OpenFGA enforcement on every B3 route, plus `household-openfga` bound solely to `authz_internal` (`internal: true`, zero host ports) — documented in ADR-0028 and runbook §7.1. |
| `stop_grace_period: 60s` × `restart: unless-stopped` × cold SQLite backup | `restart: always` or short `10s` stop grace could kill or prematurely restart HA mid-backup and corrupt `home-assistant_v2.db`. | `restart: unless-stopped` honors `docker compose stop`, `stop_grace_period: 60s` completes WAL flush, and `PRAGMA integrity_check;` verifies DB before archiving (runbook §§5, 10.2). |
| Track 3 `40-rpi-volatile-storage.conf` × retained `bluez` / `avahi-daemon` × conditional `ModemManager` | Volatile journald loses crash forensics; masking `bluez`/`avahi` conflicts with Track 4 choices; active `ModemManager` breaks future USB sticks. | Runbook §4.3 verifies `99-secure-home.conf` overrides `40-rpi-volatile-storage.conf`; §9.1 retains host `bluez` & `avahi-daemon` while keeping container `/run/dbus:ro` opt-in; §9.2 masks `ModemManager` conditionally before USB radio attachment (matching PR #181 `--disable-modem-manager`). |
| `network_mode: host` × Phase 1 unclaimed onboarding vs. Phase 2 LAN discovery | Opening `:8123` to LAN/Tailscale before onboarding exposes an unauthenticated admin-creation wizard; `DOCKER-USER` forward rules do not filter `network_mode: host`. | Runbook §§6, 7.2, 14.2–14.3 enforce Phase 1 `iifname != "lo" tcp dport 8123 counter drop` in host `nftables` `input` + SSH local-forward onboarding (`127.0.0.1:8123`) before enabling Phase 2 LAN/tailnet rules. |

## Proof Obligations

| ID | Proves | Proof class | Evidence |
|---|---|---|---|
| EX-HAL-001 | `HAL-INV-001`, `HAL-INV-002` — `deploy/` untouched, ADR-0028 `Proposed`, no accepted ADR mutated | deterministic inspection + governance test | `git diff --name-only`, `uv run pytest tests/test_governance_acceptance_audit.py`, `uv run pytest tests/test_governance_state.py -k "consumer or pr131 or isolated_genesis"` |
| EX-HAL-002 | `HAL-INV-009` — structural index integrity, ADR required sections, U1–U11 range currency, zero tracked secrets/binaries | schema/contract & deterministic script | `bash scripts/validate-scaffold.sh`, `bash scripts/scan-secrets.sh`, `pnpm run format:check` |
| EX-HAL-003 | OpenSpec strict schema compliance for `home-assistant-container-lifecycle` | schema/contract validation | `OPENSPEC_TELEMETRY=0 pnpm exec openspec validate home-assistant-container-lifecycle --strict` |
| EX-HAL-004 | Documentation authority & workspace scaffold invariants remain green | deterministic test suite | `uv run pytest tests/test_documentation_authority.py tests/test_workspace_scaffold.py` |
| EX-HAL-005 | `HAL-INV-003`–`HAL-INV-008` — complete coverage of all 14 lifecycle requirements, exact proposed `deploy/` diffs, and honest `UNVERIFIED` restore status | repository-aware semantic review | Human/controller review of ADR-0028, `docs/operations/home-assistant-container-lifecycle.md`, and OpenSpec artifacts |
| EX-HAL-006 | `HAL-INV-004`, `HAL-INV-006`, `HAL-INV-007` — static Compose digest/resource/privilege/mount guard (deferred to PR-2) | deterministic static test | Future PR-2 static Compose check (`HA-O2`) |
| EX-HAL-007 | `HAL-INV-005`, `HAL-INV-006`, `HAL-INV-008` — live Pi `MemoryLimit=true`, `nftables`, minimal `cap_add`, clean `60s` stop, encrypted backup & hardware restore drill (deferred to Stage A execution) | manual operator evidence | Future Stage A operator acceptance & drill `HA-O3` / `HA-O4` |

## Property Tests

`not_applicable` — PR-1 consists strictly of architectural decision, operational
runbook, and OpenSpec planning artifacts (zero executable runtime code or
combinatorial parser). All structural, secret-scanning, formatting, and
governance-state invariants are checked deterministically across the entire
repository corpus.

## Hostile Corpus

| ID | Case | Expected behavior |
|---|---|---|
| ADV-HAL-001 | Real RFC 1918 LAN IP, MAC address, tailnet `.ts.net` hostname, or `token: <secret>` string pasted into ADR-0028 or runbook | Caught by `scripts/scan-secrets.sh` and strict identifier audit (PR-1 must contain only RFC 5737 / RFC 6598 / RFC 8375 placeholders) |
| ADV-HAL-002 | Broken relative `.md` link in `docs/decisions/INDEX.md` or `docs/operations/INDEX.md` (e.g., linking to unmerged `pi-deployment-baseline.md`) | Fails `scripts/validate-scaffold.sh` forward index integrity check |
| ADV-HAL-003 | Missing required ADR section (`## Security implications`, `## Availability implications`, etc.) or a stale truncated unresolved-decision range | Fails `scripts/validate-scaffold.sh` ADR completeness or U-range check |
| ADV-HAL-004 | Marking ADR-0028 as `Accepted` or reusing expired ADR-0024 bridge in PR-1 | Fails governance review and `test_governance_acceptance_audit.py` / `test_governance_state.py` |
| ADV-HAL-005 | Silencing or modifying `deploy/AGENTS.md` / `deploy/README.md` or adding `deploy/home-assistant/docker-compose.yml` in PR-1 | Fails `HAL-INV-001` scope audit |
| ADV-HAL-006 | *(Deferred PR-2)* `deploy/home-assistant/docker-compose.yml` using `:stable` tag, `privileged: true`, or mounting `/run/secure-home/secrets` | Rejected by PR-2 static Compose guard (`HA-O2`) |
| ADV-HAL-007 | *(Deferred Stage A)* Starting unclaimed HA Container while `MemoryLimit=false` or without Phase 1 non-loopback `8123/tcp` drop (or attaching a USB radio stick while `ModemManager.service` is active) | Blocked by Stage A operator pre-flight checklist (`HA-O3`) |
| ADV-HAL-008 | *(Deferred Stage A)* Rolling back HA digest after SQLite migration without restoring pre-upgrade snapshot | Explicitly prohibited in runbook §12.2–§12.3; fails rollback checklist |

## Mutation Targets

| ID | Guard | Killing test |
|---|---|---|
| MUT-HAL-001 | Removing ADR-0028 from `docs/decisions/INDEX.md` or runbook from `docs/operations/INDEX.md` | `bash scripts/validate-scaffold.sh` (reverse index check fails) |
| MUT-HAL-002 | Dropping any mandatory ADR heading from ADR-0028 | `bash scripts/validate-scaffold.sh` (ADR completeness check fails) |
| MUT-HAL-003 | Introducing an assignment-shaped secret string into ADR-0028 or runbook | `bash scripts/scan-secrets.sh` (returns exit 1) |
| MUT-HAL-004 | Omitting a scenario or `SHALL` requirement in `spec.md` | `OPENSPEC_TELEMETRY=0 pnpm exec openspec validate home-assistant-container-lifecycle --strict` |
| MUT-HAL-005 | *(Deferred PR-2)* Removing digest pin or memory limit from `deploy/home-assistant/docker-compose.yml` | Future PR-2 static Compose verification (`HA-O2`) |

## Traceability Plan

| Requirement / Scenario | Landing | Task | Proof | Deferred to |
|---|---|---|---|---|
| Debian 13 Docker Compose Hosting and Non-HAOS Boundary | PR-1 | 1.1, 1.2 | EX-HAL-002, EX-HAL-005 | — |
| Narrow Governance Distinction (proposed diff documented; `deploy/` untouched) | PR-1 | 1.1, 1.3 | EX-HAL-001, EX-HAL-005 | PR-2 (Task 2.1 — applying diff after ADR-0028 acceptance) |
| Two-Stage Authorization Boundary (Stage A independent; Stage B gated) | PR-1 | 1.1, 1.2 | EX-HAL-001, EX-HAL-005 | Stage A / Stage B execution (Tasks 3.1, 4.1) |
| Pinned ARM64 Image, `cgroup` Prerequisite, Bounded Resources, `60s` Grace | PR-1 (spec/runbook) | 1.1, 1.2 | EX-HAL-002, EX-HAL-005 | PR-2 (Task 2.2) & Stage A live verification (Task 3.1) |
| LAN-Scoped Host Networking, Minimal Privileges, Optional Radio Isolation | PR-1 (spec/runbook) | 1.1, 1.2 | EX-HAL-002, EX-HAL-005 | PR-2 (Task 2.2) & Stage A live verification (Task 3.1) |
| Encrypted Off-Host Backup, Schema-Safe Rollback, `UNVERIFIED` Hardware Restore | PR-1 (runbook) | 1.2 | EX-HAL-002, EX-HAL-005 | Stage A live drill `HA-O4` (Task 3.2) |
| Strict Separation From Secure Home Credentials & Zero-Secret Tracking | PR-1 | 1.1, 1.2, 1.4 | EX-HAL-002, EX-HAL-004, EX-HAL-005 | PR-2 (Task 2.2) & Stage B (Task 4.1) |

## Landing Plan

- **Serial sequence:** PR-1 (this PR — inert planning/ADR-0028/runbook) → owner
  ADR-0028 acceptance → PR-2 (narrow `deploy/` amendment + inert
  `deploy/home-assistant/` authoring) → out-of-band Stage A operator execution
  → Stage B control-plane integration (gated on ADR-0025 + ADR-0026 + `#131`).
- **PR-1 atomic seam:** ADR-0028, `docs/decisions/INDEX.md`,
  `docs/operations/home-assistant-container-lifecycle.md`,
  `docs/operations/INDEX.md`, and `openspec/changes/home-assistant-container-lifecycle/**`
  land together with all deterministic local gates passing.
- **Authority posture:** PR-1 changes **zero** repository authority — ADR-0028
  is `Proposed` and `deploy/` governance is untouched.

## Review Plan

- **Deterministic verification:** `pnpm run format:check`, `openspec validate
  home-assistant-container-lifecycle --strict`, `bash scripts/validate-scaffold.sh`,
  `bash scripts/scan-secrets.sh`, and targeted pytest governance/docs suites.
- **Repository-aware semantic review:** Controller and owner review of ADR-0028
  proposed diff precision, Stage A / Stage B independence proof, Track 3
  (`deploy/pi/`) alignment, and absence of any real private network identifiers
  or premature `deploy/` edits.

## Rollout and Rollback

- **PR-1:** Inert documentation landing; rollback is a standard `git revert`.
- **Future Stage A / Stage B:** Controlled strictly by the 4-tier Authorization
  Matrix in ADR-0028 §5 and runbook §15, with concrete Stage A rollback
  (snapshot + pre-upgrade digest) in runbook §§12.3 & 14.4 and clean Stage A
  undo in runbook §16.

## Assurance Completeness

- **Unresolved state-model questions:** None blocking PR-1. Empirical minimal
  `cap_add` verification for the selected `linux/arm64` `s6-overlay` digest and
  owner BLE proxy vs. onboard `hci0` choice are explicitly assigned to Stage A
  operator acceptance (`HA-O3`).
- **Requirements lacking live proof today:** Live Pi memory-cgroup activation,
  `nftables` packet verification, `s6-overlay` minimal capabilities, and
  bare-metal replacement-hardware restore (`HA-O4`) are intentionally deferred
  out of PR-1 and explicitly labeled `UNVERIFIED` / `NOT_AUTHORIZED`.
- **Design assumptions requiring human confirmation:** Owner acceptance of
  ADR-0028 (retaining Debian 13 + Docker Compose, approving the narrow
  `deploy/AGENTS.md` and `deploy/README.md` diff, and confirming Stage A /
  Stage B separation).
