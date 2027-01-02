# deploy/compose/

Current governance state is not authored here. Use [the canonical registry](../../governance/state.json),
[its generated projection](../../governance/STATE.md), or
`node scripts/query-governance-state.mjs --json` from the repository root.
Registry data grants no implementation or runtime authority.

Docker Compose definitions for the Stage B Pi control-plane stack. Standalone
Stage A Home Assistant Container deployment descriptors live separately in
[`../home-assistant/`](../home-assistant/) (governed by
[ADR-0028](../../docs/decisions/ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md);
consult canonical governance for lifecycle).

> **Status: no Stage B Compose file exists.** Nothing in the Stage B Pi
> control-plane stack is defined or running here (standalone Stage A Home
> Assistant Container is operated separately on `home-agent-pi` by the human
> owner from the inert descriptor in [`../home-assistant/`](../home-assistant/)).

## What will belong here

- Compose files for the Stage B control-plane services in
  [`../../services/`](../../services/) and dedicated Household OpenFGA, once
  [ADR-0002](../../docs/decisions/ADR-0002-adopt-hybrid-home-deployment-profile.md),
  [U8](../../docs/architecture/unresolved-decisions.md#u8), and the credential
  question [U10](../../docs/architecture/unresolved-decisions.md#u10) permit the
  scope; consult canonical governance for lifecycle and resolution.
- Network topology documentation: which service reaches which, and why.
- Resource limits per service.
- Obviously-fake example environment files.

## What does not belong here

- **Secrets.** No `.env` with real values, no tokens, no keys.
- **Anything for the shared platform edge.** That is `platform-edge`.
- **Kubernetes manifests.**
- **Service code** — [`../../services/`](../../services/).
- **Standalone Stage A Home Assistant Container descriptors** —
  [`../home-assistant/`](../home-assistant/) (kept separate so this directory
  stays focused on the Stage B Pi control-plane stack).
- **Image definitions** — [`../images/`](../images/).

## Boundary rules

1. **Network topology is reachability, not trust.** Every service verifies the
   internal identity envelope regardless of which network it is on. Do not
   describe a Compose network as a security control.
2. **The runner sandbox is isolated** from control-plane services by network
   policy — and is still treated as untrusted even so.
3. **Publish nothing beyond its intended interface.** Default to internal-only;
   the local ingress is the entry point.
4. **Resource limits are required.** The Pi has 8 GB shared between the household
   control path and runners. An unbounded container is a hazard to household
   operation.
5. **Local operation must survive** the loss of the WAN, the shared edge, the
   VPS, and the Exxact workstation. A dependency that breaks this is wrong.
6. **Restart policy must not mask failure.** A crash-looping service must be
   visible, since silent degradation is prohibited
   ([ADR-0009](../../docs/decisions/ADR-0009-define-degraded-mode-and-offline-authorization.md)).

## Governed by

[`../README.md`](../README.md) → [`../AGENTS.md`](../AGENTS.md) ·
[ADR-0002](../../docs/decisions/ADR-0002-adopt-hybrid-home-deployment-profile.md)

## Validation

Future: `docker compose config` linting, a check that no secret is present, a
check that no unintended port is published, and a check that every service
declares limits.
