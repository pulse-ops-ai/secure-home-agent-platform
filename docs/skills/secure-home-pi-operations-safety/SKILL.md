---
name: secure-home-pi-operations-safety
description: Enforce read-only readiness, digest pinning, Pi 5 resource budgets, vault/host defaults, and no-live-mutation guardrails for deployment assets and operational runbooks
---

# Secure Home Raspberry Pi Operations Safety Guardrails

This is a **coding-agent** operational checklist projected by `agent-control`
for `home-agent-pi-operations`. It is distinct from human runbooks under
`docs/operations/`, OKF modules under `knowledge/`, and household runtime agents
under `agents/`. It authorizes no live host access, deployment, or mutation;
`AGENTS.md`, `deploy/AGENTS.md`, `docs/operations/INDEX.md`, and accepted ADRs
remain authoritative.

## 1. Authoring is never deploying

- Under an explicit task contract and accepted governing ADR, you may author or
  review repository files under `deploy/` (including `deploy/pi/` and
  `deploy/images/`) and `docs/operations/`.
- Never run `docker compose up`, `docker build` against a live host, `tailscale up`,
  `systemctl` mutations, firewall changes, or credential installs unless an
  explicit human operational contract authorizes that exact target and effect.
- Treat any read-only host inspection (such as `deploy/pi/verify-host-readiness.sh`)
  as strictly observational; never mutate files, packages, containers, or
  secrets on `home-agent-pi` while gathering baseline facts.

## 2. Respect the Raspberry Pi 5 baseline, host defaults, and local-first rule

- Target host: Raspberry Pi 5 (8 GB RAM, 4-core ARM64 `aarch64`, 256 GB NVMe,
  Debian 13 trixie, Docker Compose). No Kubernetes.
- **Operator credential vault:** **1Password** is the preferred operator
  credential vault (alongside existing Bitwarden `bws` compatibility). Pi
  runtime containers must boot 100% offline and never hold external vault
  tokens (such as `OP_SERVICE_ACCOUNT_TOKEN` or `BWS_ACCESS_TOKEN`), invoke
  external secret-manager SDKs/CLIs at runtime, or depend on WAN/VPS/shared-edge/
  Exxact/cloud reachability on the household control path (ADR-0002, ADR-0009).
- **Preserve existing host administration defaults:** Preserve existing SSH,
  `sudo`, and `tmux` configuration on `home-agent-pi` by default. SSH hardening
  is optional and explicitly deferred unless specifically authorized by the
  operator.
- **External network controls:** Treat existing UniFi network segmentation and
  firewall controls as documented external dependencies rather than Pi-managed
  configuration, and never treat network controls as identity or authorization.

## 3. Enforce container, network, and secret hygiene

- **Digest pinning:** Pin every container base and runtime image by immutable
  SHA-256 digest (`deploy/images/image-lock.yaml`, validated by
  `node scripts/check-images.mjs`). Moving tags are never valid pins.
- **One coding agent per derived image:** Never bundle multiple coding-agent
  CLIs in one runner image (ADR-0011). Keep landed image definitions inert until
  governed consumers exist.
- **Resource limits:** Declare explicit memory and CPU limits on every Compose
  service so no workload can starve the household control path on 8 GB RAM.
- **Network is never authority:** Never document or configure a Docker network,
  loopback port, UniFi rule, or Tailscale ACL as identity or authorization.
  Default services to internal-only with zero unnecessary host port publishing.
- **Zero real identifiers or secrets:** Never place real tokens, `.env` values,
  tailnet IPs/hostnames, Home Assistant device IDs, or household member names in
  runbooks, examples, or Compose files. Use obviously fake placeholders only.

## 4. Resolve live governance and decision gates before proposing runtime wiring

Before proposing or authoring live runtime wiring, check the current status
directly in `docs/decisions/INDEX.md`, `docs/architecture/unresolved-decisions.md`,
`AGENTS.md`, and canonical governance state once activated (never rely on
cached status assumptions):

- Verify every governing ADR is actually `Accepted` (never act on a `Proposed`
  ADR as operative).
- Verify no dependency remains open in `docs/architecture/unresolved-decisions.md`
  (such as workload identity, `runner-control` placement, OpenFGA topology, or
  Home Assistant credential strategy).
- If a task asks to wire live runtime components blocked on a non-accepted ADR
  or open unresolved decision, stop, name the authoritative blocking entry, and
  report clearly.

## 5. Runbook completeness and validation

Every human runbook under `docs/operations/` must state its audience, target
host assumptions, prerequisites, explicit commands, verification steps, where it
stops, and how to undo it, and must be indexed in `docs/operations/INDEX.md`.
Validate changes with:

```sh
bash scripts/validate-scaffold.sh
bash scripts/scan-secrets.sh
node scripts/check-images.mjs
```
