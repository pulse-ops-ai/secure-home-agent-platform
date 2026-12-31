# deploy/

Current governance state is not authored here. Use [the canonical registry](../governance/state.json),
[its generated projection](../governance/STATE.md), or
`node scripts/query-governance-state.mjs --json` from the repository root.
Registry data grants no implementation or runtime authority.

Deployment **assets** — the declarative definitions of how the platform would
run on the Pi.

> **Status: image definitions (L5, issue #53), Pi host-baseline templates
> (issue #40), and the inert Stage A Home Assistant Container deployment
> descriptor ([`home-assistant/`](home-assistant/), governed by
> [ADR-0028](../docs/decisions/ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md);
> consult canonical governance for lifecycle) are landed and inert; nothing is
> deployed.**
> [`images/`](images/) carries the four validated image definitions and their
> lineage lock — built and verified only through the governed CI path,
> referenced by no profile, launched by nothing. [`pi/`](pi/) carries reviewable
> Raspberry Pi 5 host-hardening templates, a declarative SHA-256 baseline
> manifest, idempotent host-preparation / config-validation / drift-detection /
> backup-verification / readiness scripts (verified against offline disposable
> fixtures; live Pi execution and hardware recovery drills pending
> authorization), and an inert Compose template — **NOT YET AUTHORIZED FOR LIVE
> LAUNCH** pending Proposed
> [ADR-0025](../docs/decisions/ADR-0025-select-home-assistant-credential-strategy.md)
> (`U10`) and Proposed
> [ADR-0026](../docs/decisions/ADR-0026-choose-household-openfga-topology.md)
> (`U8`) acceptance plus explicit deployment authorization.
> [`home-assistant/`](home-assistant/) carries the inert, digest-pinned Stage A
> Home Assistant Container descriptor (`docker-compose.yml` with core Home
> Assistant and optional loopback-only `profiles: [voice-local]` Wyoming STT/TTS
> companions, non-secret `.env.example`, `README.md`) — runtime descriptor only,
> with live household config and voice model weights permanently excluded from
> Git and live execution on `home-agent-pi` gated on explicit human operator
> execution authorization. Every other directory is a documented placeholder: no
> live Compose deployment, no proxy configuration, no tailnet policy, and no
> execution runtime is selected.

> **Writing a deployment asset is not deploying it.** Authoring a file here is in
> scope once the governing ADR is accepted. **Running it is not**, and is never
> authorized by a coding-agent task.

## Layout

| Path | Contains |
|---|---|
| [`images/`](images/) | Runner image definitions, the gates-toolchain image, and `image-lock.yaml` — the validated lineage/pinning record |
| [`pi/`](pi/) | Reviewable Pi 5 (`linux/arm64`) host-hardening templates (`docker-daemon.json`, `journald`, `nftables`, `sshd`, `apt`, `tmpfiles`, `noswap` `tmpfs` mount), declarative SHA-256 manifest (`host-baseline.manifest.json`), inert control-plane/OpenFGA Compose template, and operator scripts (`validate-config.sh`, `prepare-host.sh`, `verify-host-readiness.sh`, `check-drift.sh`, `backup-verify.sh`; offline fixture verified, not authorized for live launch) |
| [`runtime/`](runtime/) | The boundary for **future** execution-runtime integration — taxonomy only; no runtime is selected (consult [`../governance/STATE.md`](../governance/STATE.md) for `U4` and `runner/L9` status) |
| [`compose/`](compose/) | Future authorized Docker Compose definitions for the Stage B Pi control plane |
| [`home-assistant/`](home-assistant/) | Inert, digest-pinned Stage A Home Assistant Container deployment descriptor (`docker-compose.yml` including optional loopback-only `profiles: [voice-local]` Wyoming STT/TTS companions, non-secret `.env.example`, `README.md`) — runtime descriptor only, never household HA config, voice model weights, or secrets (governed by [ADR-0028](../docs/decisions/ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md); consult canonical governance for lifecycle) |
| [`traefik/`](traefik/) | Local ingress and internal routing configuration |
| [`tailscale/`](tailscale/) | Tailnet connectivity and ACL documentation |

## What belongs here

- Dockerfiles and image build definitions.
- Compose files and their documented service topology.
- Reverse-proxy and routing configuration.
- Tailnet policy documentation.
- Documented, obviously-fake example environment files.

## What does not belong here

- **Secrets of any kind.** No `.env` with real values, no tokens, no keys, no
  certificates, no realistic-looking fakes. Placeholders must be unmistakably
  fake.
- **Application or service code** — [`../services/`](../services/).
- **Anything for the shared platform edge.** L1–L5 for the remote path is
  `platform-edge`, a separate repository. Do not mirror it here.
- **Kubernetes.** Out of scope. The target is Docker Compose on one Pi.
- **Live household Home Assistant configuration, runtime state, and voice model
  weights.** `configuration.yaml`, `secrets.yaml`, `.storage/` auth/integration
  files, onboarding tokens, owner credentials, SQLite recorder data
  (`/var/lib/home-assistant/config`), and cached Wyoming speech models
  (`/var/lib/home-assistant/wyoming/`) live exclusively on persistent Pi NVMe
  (with encrypted off-host backups for `/var/lib/home-assistant/config`) — never
  in this repository. Only the inert, non-secret container deployment descriptor
  ([`home-assistant/`](home-assistant/)) may be version-controlled here
  (governed by
  [ADR-0028](../docs/decisions/ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md);
  consult canonical governance for lifecycle).

## Ownership and boundary rules

1. **A Docker network is not authority.** Compose topology conveys reachability
   only. Every service still verifies the internal identity envelope
   ([`../docs/architecture/trust-boundaries.md`](../docs/architecture/trust-boundaries.md)).
2. **The runner sandbox is untrusted**, even on the same host and the same
   network.
3. **One coding agent per derived image.** A multi-provider image is prohibited
   ([ADR-0011](../docs/decisions/ADR-0011-keep-coding-agent-images-provider-specific.md)).
4. **Images are digest-pinned** wherever they are referenced.
5. **Local household operation must not depend on the WAN, the shared edge, the
   VPS, or the Exxact workstation.** A Compose topology that breaks this is wrong
   regardless of how convenient it is.
6. **Tailscale is connectivity, never identity or authorization.** ACLs restrict
   reachability; they do not grant permission.
7. **Resource limits are part of the deployment.** The Pi carries the household
   control path alongside runners.

## Governed by

[`../AGENTS.md`](../AGENTS.md) → [`AGENTS.md`](AGENTS.md) · ADRs
[0002](../docs/decisions/ADR-0002-adopt-hybrid-home-deployment-profile.md),
[0011](../docs/decisions/ADR-0011-keep-coding-agent-images-provider-specific.md),
[0028](../docs/decisions/ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md)

## Validation

Future: Compose file linting, a build-time check that a derived image contains
exactly one coding agent, a check that no secret is present, and a check that no
service is published beyond its intended interface.
