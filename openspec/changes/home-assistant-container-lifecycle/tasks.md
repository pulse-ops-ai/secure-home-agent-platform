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
| Source type | `user_task` / `task_contract` |
| Source id / link | Assignment 10 Track 4 — Home Assistant Container Installation & Lifecycle (controller delegation on branch `feat/home-assistant-container-lifecycle`) |
| Authorized scope | **PR-1 ONLY:** Proposed `ADR-0028` + `docs/decisions/INDEX.md` entry, `docs/operations/home-assistant-container-lifecycle.md` + `docs/operations/INDEX.md` entry, and governed OpenSpec package `openspec/changes/home-assistant-container-lifecycle/**` |
| Constraints | Do NOT modify `deploy/AGENTS.md` or `deploy/README.md`; do NOT create any file inside `deploy/`; do NOT change any ADR status to `Accepted` or resolve `U1–U11`; do NOT touch any live host or other worktree; do NOT push or open a PR; zero secrets, zero real private IPs, zero real MAC addresses, zero real tailnet names |
| Owner | @mikegtech (repository owner) via Assignment 10 Track 4 controller |
| Recorded at | 2026-12-28 / base `5fb9b9f` |

### Status

**`AUTHORIZED_WITH_EXPLICIT_DEFERRED_ITEMS`**

- **PR-1 (Proposed ADR-0028, Lifecycle Runbook, OpenSpec planning package):** **`AUTHORIZED`**
- **PR-2 (Narrow `deploy/AGENTS.md` + `deploy/README.md` + `deploy/compose/README.md` amendment and inert `deploy/home-assistant/` authoring):** **`NOT_AUTHORIZED`** — blocked on formal owner acceptance of `ADR-0028` and a separate Stage A authoring task contract.
- **Stage A Live Execution on `home-agent-pi` (Host prep, `cgroup` reboot, `nftables`, `docker compose up -d`, owner onboarding, backup/restore drill `HA-O4`):** **`NOT_AUTHORIZED`** — requires explicit human operator execution authorization (coding agents may never run live deployments).
- **Stage B Secure Home Control-Plane Read-Only Integration (`svc_platform_ha_read`, `/run/secure-home/secrets/ha_read_token`, `ReadOnlyHomeAssistantClient` wiring):** **`NOT_AUTHORIZED`** — blocked on Proposed ADR-0025 (`U10` / `#15`), Proposed ADR-0026 (`U8` / `#13`), `#131` governance readiness, and explicit Stage B deployment authorization.

---

## Landing Plan

| Landing | Ships | Authority posture | Completion condition |
|---|---|---|---|
| **PR-1** | Proposed `ADR-0028`, `docs/decisions/INDEX.md`, `docs/operations/home-assistant-container-lifecycle.md`, `docs/operations/INDEX.md`, and `openspec/changes/home-assistant-container-lifecycle/**` | **inert / planning only** (`ADR-0028` is `Proposed`; `deploy/` untouched) | All PR-1 tasks complete and all local validation gates (`format:check`, `openspec validate --strict`, `validate-scaffold.sh`, `scan-secrets.sh`, targeted pytest governance/docs suites) pass |
| **PR-2** *(deferred, `NOT_AUTHORIZED`)* | Narrow `deploy/AGENTS.md` + `deploy/README.md` + `deploy/compose/README.md` edits; inert `deploy/home-assistant/` (`docker-compose.yml`, `.env.example`, `README.md`) + static Compose check (`HA-O2`) | **inert deployment descriptor** (never executed by coding agents) | Blocked until `ADR-0028` is accepted and Stage A authoring contract is issued |
| **Stage A Operator Execution** *(deferred, `NOT_AUTHORIZED`)* | Live Pi 5 host prep (`cgroup_enable=memory cgroup_memory=1` + reboot, `daemon.json`, persistent `journald`, retained `bluez`/`avahi`, optional deferred SSH hardening, conditional `ModemManager`/`cups*` disable), Phase 1 `nftables` non-loopback `8123` drop, `docker compose up -d`, operator SSH local-forward onboarding + **1Password** MFA, public-key-only `age -e -R` off-host backup, Phase 2 LAN/Tailscale `nftables`, live restore drill (`HA-O4`) | **operator-executed Stage A runtime** (zero Secure Home / OpenFGA / Runner / Bitwarden / Gridwise coupling) | Blocked until explicit human operator execution authorization |
| **Stage B Integration** *(deferred, `NOT_AUTHORIZED`)* | `svc_platform_ha_read` provisioning, `/run/secure-home/secrets/ha_read_token`, narrow `br-*` → `8123/tcp` rule, `ReadOnlyHomeAssistantClient` & `household-openfga` launch | **governed control-plane integration** | Blocked until ADR-0025, ADR-0026, `#131`, and Stage B authorization complete |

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
  - Commands: `pnpm run format:check`,
    `OPENSPEC_TELEMETRY=0 pnpm exec openspec validate home-assistant-container-lifecycle --strict`,
    `bash scripts/validate-scaffold.sh`, `bash scripts/scan-secrets.sh`,
    `uv run pytest tests/test_documentation_authority.py tests/test_workspace_scaffold.py tests/test_governance_acceptance_audit.py`,
    and `uv run pytest tests/test_governance_state.py -k "consumer or pr131 or isolated_genesis"`.

---

## PR-1 Completion Gate

PR-1 may merge only when:

- [x] Tasks `1.1` through `1.4` are complete and verified.
- [x] `git diff --name-only` proves zero changes to `deploy/`, existing ADRs,
      or `docs/architecture/unresolved-decisions.md`.
- [x] All local validation gates pass with zero failures and zero secret
      findings.
- [ ] Controller review, post-Track-1 rebase, and human PR review complete.

---

# PR-2 — Narrow `deploy/` Governance Amendment & Inert `deploy/home-assistant/` Descriptor (`NOT_AUTHORIZED`)

> **BLOCKED / `NOT_AUTHORIZED`:** Do NOT start any task below until `ADR-0028`
> is formally accepted by the repository owner and a separate Stage A authoring
> task contract authorizes PR-2.

- [ ] **2.1 Apply narrow governance amendment to `deploy/AGENTS.md`, `deploy/README.md`, and `deploy/compose/README.md`**
  <!-- agent-task: 2.1 paths=deploy/AGENTS.md,deploy/README.md,deploy/compose/README.md checks=validate-scaffold,scan-secrets risk=high prerequisites=ADR-0028-accepted -->

  **Implements**

  - Requirement: Narrow Governance Distinction Between Deployment Descriptors and Household Runtime State (`HA-O1`)
  - Design decision(s): `D2`

- [ ] **2.2 Author inert `deploy/home-assistant/` (`docker-compose.yml`, `.env.example`, `README.md`) and static Compose verification (`HA-O2`)**
  <!-- agent-task: 2.2 paths=deploy/home-assistant/**,scripts/** checks=docker-compose-config,validate-scaffold,scan-secrets risk=high prerequisites=2.1 -->

  **Implements**

  - Requirement: Pinned ARM64 Image, Host Prerequisites, Bounded Resources, and Graceful Shutdown; LAN-Scoped Host Networking, Minimal Privileges, and Optional Radio Isolation; Strict Separation From Secure Home Service Credentials
  - Proof required: `EX-HAL-006` (`HA-O2`)

---

# Stage A Operator Execution & Stage B Integration (Out-of-Band / `NOT_AUTHORIZED`)

> **BLOCKED / `NOT_AUTHORIZED`:** Never executed by coding agents.

- [ ] **3.1 Operator Stage A host prep, `cgroup` reboot, `nftables`, `docker compose up -d`, and private owner onboarding (`HA-O3`)**
  <!-- agent-task: 3.1 paths=docs/operations/home-assistant-container-lifecycle.md checks=operator-preflight risk=high prerequisites=2.2,operator-execution-authorization -->

- [ ] **3.2 Operator Stage A live backup encryption + replacement-hardware restore drill (`HA-O4`)**
  <!-- agent-task: 3.2 paths=docs/operations/home-assistant-container-lifecycle.md checks=operator-restore-drill risk=high prerequisites=3.1 -->

- [ ] **4.1 Stage B Secure Home control-plane read-only integration (`HA-O5`)**
  <!-- agent-task: 4.1 paths=deploy/compose/**,services/control-plane/** checks=stage-b-gates risk=trust-critical prerequisites=3.1,ADR-0025-accepted,ADR-0026-accepted,PR131-ready,stage-b-authorization -->
