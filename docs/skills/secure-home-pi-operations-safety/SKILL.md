---
name: secure-home-pi-operations-safety
description: Enforce read-only readiness, digest pinning, Pi 5 resource budgets, and no-live-mutation guardrails for deployment assets and operational runbooks
---

# Secure Home Raspberry Pi Operations Safety Guardrails

This is a **coding-agent** operational checklist projected by `agent-control`
for `home-agent-pi-operations`. It is distinct from human runbooks under
`docs/operations/`, OKF modules under `knowledge/`, and household runtime agents
under `agents/`. It authorizes no live host access, deployment, or mutation;
`AGENTS.md`, `deploy/AGENTS.md`, `docs/operations/INDEX.md`, and accepted ADRs
remain authoritative.

## 1. Authoring is never deploying

- Under an explicit task contract and accepted ADR, you may author or review
  repository files under `deploy/` and `docs/operations/`.
- Never run `docker compose up`, `docker build` against a live host, `tailscale up`,
  `systemctl` mutations, firewall changes, or credential installs unless an
  explicit human operational contract authorizes that exact target and effect.
- Treat any read-only host inspection as strictly observational; never mutate
  files, packages, containers, or secrets on `home-agent-pi` while gathering
  baseline facts.

## 2. Respect the Raspberry Pi 5 target baseline and local-first rule

- Target host: Raspberry Pi 5 (8 GB RAM, 4-core ARM64 `aarch64`, 256 GB NVMe,
  Debian 13 trixie, Docker Compose). No Kubernetes.
- Household operation must survive WAN, shared-edge (`platform-edge`), VPS,
  Exxact workstation, and cloud-provider outages (ADR-0002, ADR-0009).
- Pi runtime containers must never hold `BWS_ACCESS_TOKEN`, call external secret
  managers at boot, or depend on remote databases completing writes on the
  household control path.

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
  loopback port, or Tailscale ACL as identity or authorization. Default all
  services to internal-only with zero unnecessary host port publishing.
- **Zero real identifiers or secrets:** Never place real tokens, `.env` values,
  tailnet IPs/hostnames, Home Assistant device IDs, or household member names in
  runbooks, examples, or Compose files. Use obviously fake placeholders only.

## 4. Check open decisions before proposing live runtime wiring

Confirm the work does not silently resolve any open item in
`docs/architecture/unresolved-decisions.md` (`U1-U11`, where only `U6` and `U7`
are closed):

- `U2` (runner workload identity)
- `U4` (`runner-control` host placement; ADR-0020 is `Proposed`)
- `U8` (household OpenFGA topology; ADR-0026 is `Proposed`)
- `U10` (Home Assistant credential strategy; ADR-0025 is `Proposed`)

If a task asks to wire live runtime components blocked on a `Proposed` ADR or
open decision, stop, name the blocking item, and report clearly.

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
