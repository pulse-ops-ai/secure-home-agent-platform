# Trust Boundaries

Current governance state is not authored here. Use [the canonical registry](../../governance/state.json),
[its generated projection](../../governance/STATE.md), or
`node scripts/query-governance-state.mjs --json` from the repository root.
Registry data grants no implementation or runtime authority.

Every boundary in this system, and the evidence required to cross it.

Inherits the upstream trust-zone model (Z0 public → Z4 internal trusted) and its
non-negotiable rule: **a zone crossing requires verifiable evidence, never a
network fact.** Governed by
[ADR-0001](../decisions/ADR-0001-adopt-security-first-architecture.md),
[ADR-0002](../decisions/ADR-0002-adopt-hybrid-home-deployment-profile.md), and
[ADR-0004](../decisions/ADR-0004-treat-agents-as-clients.md).

> **Status: not implemented.** These are the boundaries the design requires, not
> boundaries that currently exist.

## The rule that everything else follows from

> **A Docker network is not authority. A tailnet is not authority. Co-location on
> the Pi is not authority.**

This is stated first because it is the rule most likely to be violated here. On
this platform, the household runner sandbox, the control services, and Home
Assistant will all run as containers on **one Raspberry Pi**, on shared Docker
networks. Everything will be able to reach everything at the network level.

[ADR-0020](../decisions/ADR-0020-place-runner-control-by-workload-class.md)
places the *coding* runner class off the Pi and off the authoritative-database
host (on an owner-controlled workstation-class host initially, or on a future
empirically qualified local or remote/cloud coding substrate), and changes none
of this. A separate host or substrate is a different network position, and
network position was never the authority.

**Two subjects, and they must not be merged.** The coding **sandbox** reaches
only what its execution profile grants, and a coding-class profile grants **no
household-service egress at all** — ADR-0020 §9, checked mechanically by its
obligation F1. A tailnet-attached coding **host** is a different subject: it may
sit on the tailnet and be able to route to the Pi. That host-level reachability
carries no platform authority, and anything arriving from it crosses B3 as an
ordinary untrusted client — authenticated, authorized, and safety-policy
checked.

The household sandbox may re-enter through B3 as a normal client; that is the
household runner's `B4 → B3` crossing. The coding sandbox has no
household-service egress. Coding-host reachability — or compromise of that
host — is a separate threat at the B3 crossing: host reachability is not
household authority and is never a shortcut around authentication,
authorization, or safety policy.

**Placement removed authority, not reachability**, and it removed neither the
boundary nor the crossing. Saying "the sandbox can reach the house" overstates
the profile; saying "the host can't reach the Pi" understates the network.
Treating the split as though it had removed the need for a crossing is the
original defect under a new name.

Reachability is not permission. Every hop between these containers still
requires the evidence listed below. A service that accepts a request because it
"came from inside the compose network" is a defect, not an optimization —
including a service that trusts a header simply because the request arrived on
an internal interface.

The same applies to the tailnet. Tailscale gives authenticated *connectivity*
between the Pi, the VPS, the workstation, and operators. It never answers "who
is this caller?" for a platform request, and it never answers "may they?".

## Boundaries

```mermaid
flowchart TB
    B0["B0 · Public internet<br/><b>untrusted</b>"]
    B1["B1 · Shared platform edge<br/>L1–L5 · another repository"]
    B2["B2 · Tailnet<br/>private connectivity only"]
    B3["B3 · Pi control plane<br/>L6 / L7 · this repository"]
    B4["B4 · Agent runner sandbox<br/><b>untrusted</b><br/><i>two realizations: household on the Pi,<br/>coding off-Pi and off-B7</i>"]
    B5["B5 · Authorization control plane<br/>decision point"]
    B6["B6 · Home Assistant / device boundary<br/>physical effect"]
    B7["B7 · VPS data boundary<br/>durable, authoritative"]
    B8["B8 · Exxact inference boundary<br/>optional compute"]

    B0 -->|"verified token · edge routing"| B1
    B1 -->|"authenticated transport ≠ authority"| B2
    B2 -->|"verified token, re-verified locally"| B3
    B3 -->|"profile-granted sandbox"| B4
    B4 -->|"re-enters as a client: token + authorization"| B3
    B3 -->|"decision request · no payload"| B5
    B3 -->|"authorized + policy-approved action only"| B6
    B3 -->|"service credential + envelope"| B7
    B4 -->|"scoped inference credential"| B8
```

| # | Boundary | Inside | Crossing requires |
|---|---|---|---|
| **B0** | Public internet | nothing trusted | — |
| **B1** | Shared platform edge | shared L1–L5 | Network admission and edge routing; a token verified at L3. **Its L4 is audit-only today — a `deny` there does not stop the request.** |
| **B2** | Tailnet | Pi, VPS, workstation, operators | Tailscale device authentication. **Grants reachability only.** Never an identity or an authorization for a platform request. |
| **B3** | Pi control plane | L6/L7 services on the Pi | A token this control plane verifies **itself**. It does not trust the shared edge's assertion headers without validating origin provenance. |
| **B4** | Agent runner sandbox | one run's process tree | Only what the execution profile grants. **Treated as untrusted wherever it runs** — on the Pi for household runs, off the Pi and off the B7 database host for coding runs ([ADR-0020](../decisions/ADR-0020-place-runner-control-by-workload-class.md)). One boundary, two physical realizations: household sandboxes re-enter via B3 as a full client crossing, while coding sandboxes hold zero household-service egress (§9, F1). |
| **B5** | Authorization control plane | policy decision point + model store | A decision request containing principal, action, resource, and context. **No request body, no household payload, no device command ever crosses this boundary.** |
| **B6** | Home Assistant / device boundary | Home Assistant and every physical device | A command from the action-mediation service **only**, after authorization *and* deterministic safety policy have both permitted it, **and after the bound approval has been verified against the action actually being dispatched**. The sole holder of Home Assistant credentials. |
| **B7** | VPS data boundary | TimescaleDB/Postgres — authoritative | A service credential over the tailnet, carrying the internal identity envelope. **No agent runner has a database connection.** |
| **B8** | Exxact inference boundary | GPU workstation | A scoped credential from a profile that declares routing class R2. Optional: unavailability must not affect household operation. |

## The runner sandbox is the important one

B4 is the boundary most likely to be argued away, so it is stated explicitly.

The agent runner sandbox is **untrusted**. Its contents are, by design, partly
determined by a model whose behaviour cannot be fully predicted and which may be
influenced by content it reads.

Under [ADR-0020](../decisions/ADR-0020-place-runner-control-by-workload-class.md),
B4 has **two physical realizations, one per runner class**: the household
sandbox on the Pi, alongside the control plane, and the coding sandbox on a
coding-execution host or empirically qualified local/cloud coding substrate
that is never the Pi and never the authoritative-database host. The six
obligations below are properties of the boundary, not of a host, and every one
of them applies to both (with coding-class profiles additionally granting zero
household-service egress).

Therefore:

1. **Default deny outbound.** No network egress except what the profile grants.
2. **No ambient credentials.** No Home Assistant token, no database connection,
   no cloud key unless the profile grants it for the declared routing class.
3. **Re-entry is a full client crossing.** When a run calls the household API it
   authenticates, is authorized, and passes safety policy exactly like a browser
   would. There is no internal shortcut.
4. **Filesystem is explicit.** Only profile-declared mounts, with a declared
   read/write posture.
5. **Bounded resources.** CPU, memory, wall clock, and output size are limited.
   For a household run that keeps it from starving the household control path
   sharing the same Pi; for a coding run it bounds contention on its own host or
   execution substrate, which no longer shares a kernel, filesystem, or thermal
   envelope with the house. The limit is required in both cases — moving the
   workload changed which path it can starve, not whether it must be bounded.
6. **Everything is evidenced.** What the run touched is recorded.

See [`runner-model.md`](runner-model.md) and
[ADR-0003](../decisions/ADR-0003-use-framework-neutral-runner-profiles.md).

## Anti-patterns rejected here

| Anti-pattern | Why it is rejected |
|---|---|
| "It's on the compose network, so it's trusted." | Containers on a host share networks. This grants nothing — on the Pi or on a coding-execution host. |
| "It came over the tailnet, so the caller is known." | Tailnet authenticates a *device*, not a platform principal. |
| "The agent runs on our hardware, so it's internal." | The sandbox is untrusted by design ([ADR-0004](../decisions/ADR-0004-treat-agents-as-clients.md)). |
| "Coding runs moved off the Pi, so B4 is handled." | Placement removed household **authority** from coding execution, not host network reach and not the boundary. Coding sandboxes hold zero household-service egress, and any host-level tailnet traffic still crosses B3 ([ADR-0020 §9](../decisions/ADR-0020-place-runner-control-by-workload-class.md)). |
| "The edge already authorized it." | The shared edge answers a coarse question, and today does not enforce at all. |
| "Home Assistant can decide who may unlock the door." | Home Assistant is a device substrate, not a policy decision point ([ADR-0008](../decisions/ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md)). |
| "Give the runner a read-only DB connection; it's only reading." | A read-only connection still bypasses service-level authorization, tenant scoping, and audit. |
| "Trust `x-platform-edge-*` because it arrived on the internal interface." | Header trust requires validated origin provenance. Upstream states this explicitly. |
| "The envelope carries a decision id, so the action was authorized." | An unbound decision reference proves *some* authorization happened, not that *this* action was approved. See [ADR-0008 §3](../decisions/ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md). |
| "Local requests can skip authorization." | Network position under a friendlier name. |

## Evidence at each crossing

| Crossing | Evidence produced |
|---|---|
| B0 → B1 | Edge access record; verified token; coarse decision (**audit-only today**) |
| B1/B2 → B3 | Locally verified token; validated origin provenance |
| B3 → B5 | Authorization decision with a decision identifier that joins to the request |
| B3 → B6 | Action record: run, profile version, principal `sub` and `actor`, the **verified bound approval** (action type, resource, request digest, decision id and expiry), safety-policy verdict, device command, observed terminal state |
| B3 → B4 | Run record: profile version, image digest, granted capabilities |
| B4 → B3 | A normal client request record — indistinguishable in form from a browser request, and marked `principal_type=agent` |
| B3 → B7 | Envelope-carrying service call; durable write record |

Every **rejection** is evidenced too: which boundary rejected, why, and with
what correlation identifier. A silent denial is a defect.

## Open

- Whether the household authorization store shares a runtime with the shared
  edge store — see [`unresolved-decisions.md`](unresolved-decisions.md).
- The workload-identity mechanism that gives a runner a credential at B4→B3.
- How origin provenance at B3 is proven for requests arriving via B1.
- The Home Assistant credential strategy at B6.
