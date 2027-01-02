# docs/operations/ — Operational runbooks

Current governance state is not authored here. Use [the canonical registry](../../governance/state.json),
[its generated projection](../../governance/STATE.md), or
`node scripts/query-governance-state.mjs --json` from the repository root.
Registry data grants no implementation or runtime authority.

Procedures for the people who run the household platform. Written for a human at
a terminal, not for a coding agent.

> **Status: Stage A standalone Home Assistant Container is operating on
> `home-agent-pi`; no Stage B platform service is deployed.** The runbooks here
> define preparing, hardening, and verifying the Pi host, reviewable deployment
> templates, and the Home Assistant Container lifecycle (with the inert Stage A
> descriptor authored in
> [`../../deploy/home-assistant/`](../../deploy/home-assistant/README.md),
> governed by
> [ADR-0028](../decisions/ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md);
> consult canonical governance for lifecycle). Stage A physical deployment on
> `home-agent-pi` (`2026-12-31` – `2027-01-01`, Home Assistant Container
> `2026.12.4` + local Wyoming Whisper `3.13.0` / Piper `2.5.7` / built-in
> Conversation + Voice PE) was performed by the human owner and retrospectively
> confirmed by `@mikegtech` on `2027-01-01` strictly for those completed Stage A
> operator activities (granting zero additional live infrastructure authority).
> Guaranteed WAN-outage availability and offline cold-start qualification remain
> **UNVERIFIED and owner-deferred** (local speech processing, existing offline
> capabilities, and fail-closed safety/authorization remain preserved
> unchanged), `HA-O4` clean-media restore drill and recurring NAS backup
> automation remain deferred until the UniFi NAS arrives, coding agents never
> execute live deployments, and Stage B OpenFGA / control-plane launch remains
> gated on Proposed ADR-0025 / U10, Proposed ADR-0026 / U8, Proposed ADR-0027 /
> U2, and explicit Stage B deployment authorization.

This index is validated by [`../../scripts/validate-scaffold.sh`](../../scripts/validate-scaffold.sh):
every document referenced here must exist, and every document in this folder must
be referenced here.

## Runbooks

| Runbook | Covers |
|---|---|
| [`pi-bootstrap.md`](pi-bootstrap.md) | Preparing the Raspberry Pi as the household control-plane host — prerequisites, repository checkout, toolchain verification, and the boundary where bootstrap stops |
| [`pi-deployment-baseline.md`](pi-deployment-baseline.md) | Deterministic Debian 13 ARM64 host-hardening baseline, `secure-home` layout, `nftables`/optional SSH/service hardening, operator-side 1Password (preferred) / `bws` → `tmpfs` `0400` secret boundary, bounded Docker/journald logging, provenance, RPO/RTO targets, and power-loss/reboot recovery drills (paired with inert templates in [`../../deploy/pi/`](../../deploy/pi/README.md)) |
| [`pi-recovery-and-reproducibility.md`](pi-recovery-and-reproducibility.md) | Reproducible Pi 5 infrastructure architecture, IaC tool evaluation, official APT repo/keyring provenance, kernel memory cgroup & `40-rpi-volatile-storage.conf` remediation, Tailscale WAN-down lifecycle, operator entry points (`validate-config.sh`, `prepare-host.sh`, `verify-host-readiness.sh`, `check-drift.sh`, `backup-verify.sh`), and replacement-NVMe / power-loss recovery checklist (offline fixture verified; live hardware drill pending authorization) |
| [`home-assistant-container-lifecycle.md`](home-assistant-container-lifecycle.md) | Path 1B operational strategy, Pi 5 host prerequisites (`cgroup` memory, conditional `ModemManager`, optional deferred SSH hardening), ARM64 digest pinning, two-phase SSH-tunnel onboarding & LAN/`nftables` isolation, retained `bluez`/`avahi` & USB radio posture, public-key-only `age -e -R` backups (1Password key custody + secondary digital custody + printed offline recovery sheet), schema-safe rollback, operator execution/onboarding/rollback checklists, and Stage A / Stage B authorization matrix for Home Assistant Container (paired with the inert Stage A descriptor in [`../../deploy/home-assistant/`](../../deploy/home-assistant/README.md), governed by [ADR-0028](../decisions/ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md) — consult canonical governance for lifecycle; Stage A standalone deployment on `home-agent-pi` completed by human owner and retrospectively confirmed `2027-01-01` strictly for those completed Stage A activities; WAN-outage/offline cold-start UNVERIFIED and owner-deferred; `HA-O4` restore drill deferred until UniFi NAS arrives; coding agents never execute live deployments) |

## Planned, not yet written

Each of these is blocked on a decision or an implementation that does not exist:

The foundational ADRs are accepted, so what remains is implementation,
acceptance of open architecture proposals, and explicit deployment
authorization. Acceptance is **not** authorization to deploy; each runbook below
still needs its own reviewed work.

| Runbook | Blocked on |
|---|---|
| Home Assistant Container Stage B control-plane integration *(Stage A standalone deployment complete)* | Stage A standalone deployment on `home-agent-pi` completed by human owner under [ADR-0028](../decisions/ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md) (consult canonical governance for lifecycle; retrospectively confirmed `2027-01-01` strictly for those completed Stage A activities; WAN-outage/offline cold-start UNVERIFIED and owner-deferred; `HA-O4` restore drill and NAS backup automation deferred until UniFi NAS arrival); Stage B control-plane read integration: [U10](../architecture/unresolved-decisions.md#u10) (Proposed [ADR-0025](../decisions/ADR-0025-select-home-assistant-credential-strategy.md)), [U8](../architecture/unresolved-decisions.md#u8) (Proposed [ADR-0026](../decisions/ADR-0026-choose-household-openfga-topology.md)), [U2](../architecture/unresolved-decisions.md#u2) (Proposed [ADR-0027](../decisions/ADR-0027-select-agent-run-workload-identity.md)), and explicit Stage B authorization |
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
