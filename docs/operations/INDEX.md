# docs/operations/ — Operational runbooks

Procedures for the people who run the household platform. Written for a human at
a terminal, not for a coding agent.

> **Status: nothing is deployed.** The runbooks here define preparing,
> hardening, and verifying the Pi host, reviewable deployment templates, and
> planning the Home Assistant Container lifecycle, and explicitly stop short of
> installing or launching Home Assistant, OpenFGA, or control-plane services
> (gated on Proposed ADR-0028, Proposed ADR-0025 / U10, and Proposed
> ADR-0026 / U8 acceptance plus explicit deployment authorization).

This index is validated by [`../../scripts/validate-scaffold.sh`](../../scripts/validate-scaffold.sh):
every document referenced here must exist, and every document in this folder must
be referenced here.

## Runbooks

| Runbook | Covers |
|---|---|
| [`pi-bootstrap.md`](pi-bootstrap.md) | Preparing the Raspberry Pi as the household control-plane host — prerequisites, repository checkout, toolchain verification, and the boundary where bootstrap stops |
| [`pi-deployment-baseline.md`](pi-deployment-baseline.md) | Deterministic Debian 13 ARM64 host-hardening baseline, `secure-home` layout, `nftables`/optional SSH/service hardening, operator-side 1Password (preferred) / `bws` → `tmpfs` `0400` secret boundary, bounded Docker/journald logging, provenance, RPO/RTO targets, and power-loss/reboot recovery drills (paired with inert templates in [`../../deploy/pi/`](../../deploy/pi/README.md)) |
| [`pi-recovery-and-reproducibility.md`](pi-recovery-and-reproducibility.md) | Reproducible Pi 5 infrastructure architecture, IaC tool evaluation, official APT repo/keyring provenance, kernel memory cgroup & `40-rpi-volatile-storage.conf` remediation, Tailscale WAN-down lifecycle, operator entry points (`validate-config.sh`, `prepare-host.sh`, `verify-host-readiness.sh`, `check-drift.sh`, `backup-verify.sh`), and replacement-NVMe / power-loss recovery checklist (offline fixture verified; live hardware drill pending authorization) |
| [`home-assistant-container-lifecycle.md`](home-assistant-container-lifecycle.md) | Path 1B operational strategy, Pi 5 host prerequisites (`cgroup` memory, conditional `ModemManager`, optional deferred SSH hardening), ARM64 digest pinning, two-phase SSH-tunnel onboarding & LAN/`nftables` isolation, retained `bluez`/`avahi` & USB radio posture, public-key-only `age -e -R` backups (1Password key custody), schema-safe rollback, operator execution/onboarding/rollback checklists, and Stage A / Stage B authorization matrix for Home Assistant Container (planning/reference runbook only — live execution gated on Proposed [ADR-0028](../decisions/ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md) and explicit operator authorization) |
| [`github-merge-queue.md`](github-merge-queue.md) | GitHub native merge queue enablement, verification, and rollback procedure for `refs/heads/main` — workflow/CodeQL Default Setup compatibility audit, measured 7-shard CI capacity estimate, PR `#131` safe operating procedure, and exact rollback to Ruleset `30743817` (paired with importable ruleset [`github-main-merge-queue-ruleset.json`](github-main-merge-queue-ruleset.json)) |

## Planned, not yet written

Each of these is blocked on a decision or an implementation that does not exist:

The foundational ADRs are accepted, so what remains is implementation,
acceptance of open architecture proposals, and explicit deployment
authorization. Acceptance is **not** authorization to deploy; each runbook below
still needs its own reviewed work.

| Runbook | Blocked on |
|---|---|
| Home Assistant Container live deployment & Stage B control-plane integration | Stage A live launch: Proposed [ADR-0028](../decisions/ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md) acceptance + narrow `deploy/` governance amendment + operator execution authorization (lifecycle runbook authored in [`home-assistant-container-lifecycle.md`](home-assistant-container-lifecycle.md)); Stage B control-plane read integration: [U10](../architecture/unresolved-decisions.md#u10) (Proposed [ADR-0025](../decisions/ADR-0025-select-home-assistant-credential-strategy.md)), [U8](../architecture/unresolved-decisions.md#u8) (Proposed [ADR-0026](../decisions/ADR-0026-choose-household-openfga-topology.md)), and `#131` readiness |
| Deploying the local control plane and Household OpenFGA | service implementations; [U3](../architecture/unresolved-decisions.md#u3), [U4](../architecture/unresolved-decisions.md#u4), [U8](../architecture/unresolved-decisions.md#u8) (Proposed [ADR-0026](../decisions/ADR-0026-choose-household-openfga-topology.md)), [U10](../architecture/unresolved-decisions.md#u10) |
| Runner image build and publication | base-image contract (now in scope under a task contract) |
| Tailnet ACL configuration | deployment work under a task contract |
| **Degraded-mode drill** | a deployed degraded-mode implementation to drill — severs connectivity and verifies [`degraded-mode.md`](../architecture/degraded-mode.md) (baseline host drill is in [`pi-deployment-baseline.md`](pi-deployment-baseline.md)) |
| Credential rotation | [U2](../architecture/unresolved-decisions.md#u2), [U10](../architecture/unresolved-decisions.md#u10) (Proposed [ADR-0025](../decisions/ADR-0025-select-home-assistant-credential-strategy.md)) |
| Live backup and restore execution | [U8](../architecture/unresolved-decisions.md#u8) (Proposed [ADR-0026](../decisions/ADR-0026-choose-household-openfga-topology.md)), [U11](../architecture/unresolved-decisions.md#u11) durable-state design (baseline RPO/RTO & rebuild flow are in [`pi-deployment-baseline.md`](pi-deployment-baseline.md)) |
| Incident response for a suspected agent compromise | runner substrate implementation |

## Rules for this folder

- **Runbooks are for humans.** Write the commands out. Do not assume the reader
  has repository context loaded.
- **Never include a real secret, token, device identifier, tailnet address, or
  household member name.** Use obviously-fake placeholders.
- Every runbook states its prerequisites, its verification steps, and how to
  undo it.
- A runbook that would deploy something must not be written before the ADR that
  authorizes it is accepted.
- Governed by [`../../AGENTS.md`](../../AGENTS.md) and [`../AGENTS.md`](../AGENTS.md).
