# ADR-0020: Place runner-control by workload class — household control on the Pi, coding execution off it

- **Status:** Proposed
- **Date:** 2026-08-24
- **Deciders:** @mikegtech (repository owner) — acceptance is a separate human act
- **Decides:** [U4](../architecture/unresolved-decisions.md#u4) — `runner-control` placement (issue #9). **U4 is not resolved while this ADR is `Proposed`.**
- **Gates:** `runner/L9` (#57), whose prerequisites in [`governance/STATE.md`](../../governance/STATE.md) are `runner/GATE-U4` (satisfied only by canonical acceptance of this ADR) and `runner/L8` (#56). Acceptance of this ADR alone authorizes no launcher, network default-deny, resource-ceiling, or isolation implementation.
- **Depends on:** [ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md) for the two ingress paths and the availability contract; [ADR-0004](ADR-0004-treat-agents-as-clients.md) for the sandbox's trust status; [ADR-0007](ADR-0007-route-local-remote-and-cloud-execution-explicitly.md) for routing classes; [ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md) for degraded posture; [ADR-0011](ADR-0011-keep-coding-agent-images-provider-specific.md) for image lineage; [ADR-0013](ADR-0013-define-the-runner-adapter-spi.md) for the adapter SPI and the L6 evidence it records; [ADR-0017](ADR-0017-classify-asynchronous-effects-at-runner-boundaries.md) for the asynchronous port contract this decision migrates across
- **Changes no accepted ADR.** It selects a deployment topology inside the space ADR-0002 and ADR-0007 already define.
- **Changes no contract.** No schema, no profile field, no port signature. §13 names the contract question this decision *surfaces* and deliberately does not answer.

---

## Context

### The question

[Issue #9](https://github.com/pulse-ops-ai/secure-home-agent-platform/issues/9)
asks where `runner-control` should live — initially and as a target — for
household workloads, coding-agent workloads, and private-heavy workloads.

The question has been open since the scaffold. It is now the last gate in front
of L9 (#57), the one landing that flips this platform from *deciding* to
*enforcing*. L9 must know which host physically owns a cgroup, a network
namespace, a mount, and a credential before it can prove any of them.

### "Placement" is nine questions, not one

The single phrase "where does `runner-control` run" hides nine separable
concerns. This ADR separates them before deciding, because the answer is not the
same for all nine.

| # | Concern | What it is |
|---|---|---|
| 1 | **Orchestration / control responsibility** | deciding a run's lifecycle, acquiring authority, scheduling gates, finalizing — landed as L4 in [`services/runner-control/`](../../services/runner-control/) |
| 2 | **Execution session substrate** | the host kernel or qualified isolated sandbox substrate that actually holds the process tree, isolation/cgroup boundary, namespaces, and mounts |
| 3 | **Coding-agent sandbox placement** | which host or empirically qualified coding execution substrate runs `secure-home-runner-claude` / `-copilot` / `-codex` or an externally qualified coding sandbox |
| 4 | **Household runner placement** | which host runs a household deterministic or small-model run |
| 5 | **Evidence / event persistence** | where the journal and evidence bundle become durable ([U11](../architecture/unresolved-decisions.md#u11), open) |
| 6 | **Credential custody** | which host can read which secret, for how long, and what survives termination |
| 7 | **Image storage / pull** | which host holds and pulls digest-pinned images |
| 8 | **Policy / authorization decision points** | OpenFGA and deterministic safety policy — already placed by [ADR-0005](ADR-0005-separate-capability-authorization-and-safety.md)/[ADR-0008](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md) and untouched here |
| 9 | **Durable remote data** | the authoritative database at boundary B7 |

**They do not have to colocate, and two of them should not.** Concern 2 and
concern 9 sharing a host does **not** merge boundaries B4 and B7 — the canonical
model is explicit that co-location conveys nothing, and it already places B3 and
B4 on the same Pi on purpose
([`trust-boundaries.md`](../architecture/trust-boundaries.md)). A trust boundary
is a logical control, not a machine.

What co-location does is **couple blast radii**. The two boundaries remain
distinct and are still enforced; but a host compromise — or the root-equivalent
container-runtime authority a launcher must hold — reaches everything on that
host at once, whichever boundaries happen to live there. That is the argument
this ADR uses. It is narrower than "the boundaries merge", and it is the one that
survives contact with the canonical model.

### What is landed, and what is not

L4 orchestration is real and deliberately has no launcher. What exists is a port
boundary — `ExecutionPort.runGate()` and `AdapterInvocationPort.invoke()` in
[`services/runner-control/src/ports/`](../../services/runner-control/src/ports/index.ts)
— implemented against deterministic in-memory mechanisms. L5 image lineage is
inert; L7 adapters are unlaunchable. **Nothing in this repository starts, limits,
or kills a process.**

That is what makes this decision tractable: the seam a workload class would move
across already exists, is already asynchronous, and is already governed by
ADR-0017.

### Evidence that constrains the answer

The L6 Copilot spike (#54) and ADR-0013 §Evidence establish five facts. They are
not background; each one eliminates a placement option or forces an obligation.

| # | Finding | Consequence for placement |
|---|---|---|
| **E1** | The tested OS-store credential **remained reusable after provider process termination** | Host login/credential-store state is **not** a per-run containment boundary. Containing a credential to one run requires a boundary destroyed with the run — a container filesystem and user, not a host account. Note the limit of what this establishes: it is about **where a copy can still be read**, not about whether the credential is still *valid* at the provider. |
| **E2** | `COPILOT_HOME` **did not contain all provider state**; cache was written to `~/.cache/copilot` outside it | Redirecting one provider home directory is neither teardown nor isolation. Cache growth is unbounded **on the host filesystem**, which makes storage pressure a placement question. |
| **E3** | Same-user process environment is observable on the host | Per-run credential injection by environment variable is safe only across a process/user/container boundary — never "same host, same user, different env". |
| **E4** | Provider permission controls are incomplete; read-only shell behaviour was demonstrably not a capability boundary | L9 cannot delegate filesystem/network/process enforcement to provider CLI flags. Enforcement must be substrate-owned — enforced directly by the execution substrate rather than by provider flags or remote requests. |
| **E5** | A provider reported `exitCode = 0` and routine shutdown **while the outer process exited 124** under external termination | Lifecycle truth is substrate-owned. Only the execution substrate that can observe and kill the process tree can state a terminal fact. |

E1–E3 say the blast radius of a coding run is *the host or substrate it runs on*,
not the logical container boundary a provider claims. E4–E5 say enforcement and
termination are properties of the execution substrate that holds the process tree.
Together they make "where it runs" a security question rather than a capacity
question — which is why the analysis below does not stop at whether the Pi is
fast enough.

---

## Decision

### 1. Placement is decided per workload class, not per repository

Two runner classes already exist in
[`runner-model.md`](../architecture/runner-model.md) with different tool
surfaces, network posture, routing classes, and device access. This ADR gives
them different placement, because they have different availability requirements
and different adversarial profiles.

| | **Household runner class** | **Coding runner class** |
|---|---|---|
| Availability requirement | **household-critical** — must survive WAN, shared-edge, and VPS loss | **not** household-critical; may be unavailable |
| Adversarial profile | runs reviewed household implementations under R0/R1 | runs a model-driven coding agent that reads untrusted content, installs packages, and executes arbitrary build steps |
| Device reach | via the mediation service only, after authorization and safety policy | **none, ever** |
| Model inference | R0 (no model) / R1 (Pi-local), occasionally R2 | typically R3 (cloud) |

To prevent operational roles from being conflated with runtime placement, this
decision explicitly distinguishes **three separate classes**:

1. **Household runtime agents:** Pi-local, governed by execution profiles,
   authorization, deterministic safety policy, isolation, resource limits, and
   runtime qualification; permanently independent of engineering hosts, WAN
   availability, and cloud providers.
2. **Repository coding agents:** Persistent general-purpose coding agents belong
   on dedicated engineering infrastructure, isolated from household services
   (`home-agent-pi`) and the authoritative database (`B7`).
3. **Operational engineering roles (e.g., `home-agent-pi-operations`):**
   Describe ownership and expertise for the target Pi and operate from
   engineering infrastructure (preserving long-lived sessions such as `tmux` or
   Claude Remote Control on an engineering host). Their existence does **not**
   require or imply installing a coding-agent CLI on the production Pi, ambient
   administrative SSH access, interactive owner credentials, Docker socket
   access, unrestricted logs, household secrets, or GitHub write credentials.
   Future Pi diagnostics use only explicitly authorized, restricted, read-only
   observation interfaces, while human administration through existing SSH and
   `tmux` remains supported. This decision introduces no resident Pi coding
   agent, custom broker, or remote management platform.

### 2. Initial placement

**Household workloads: the Raspberry Pi. Both the orchestration and the
execution substrate.**

This is not a preference. It is forced:

- R0 means "Pi, no model" and R1 means "Pi, small model"
  ([`local-remote-routing.md`](../architecture/local-remote-routing.md)).
  **R0 and R1 household inference is already Pi-local, and no
  household-critical operation may depend on R2 or R3** — which is what
  ADR-0007 actually guarantees. The household column in §1 permits R2
  occasionally, and R2 is Exxact-hosted rather than Pi-local, so the blanket
  claim that household inference is "already on the Pi" would be false for
  that case. Placing household orchestration elsewhere would put a WAN hop in
  front of the classes whose defining property is that they need no WAN.
- [ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md) and
  [`degraded-mode.md`](../architecture/degraded-mode.md) classify household
  operations that must `CONTINUE` during WAN loss. A remote orchestrator makes
  every one of them WAN-dependent.
- ADR-0002 Path B exists to survive exactly the outages a remote placement would
  introduce.

**Coding workloads: a dedicated non-household host or empirically qualified
coding execution substrate, which is never the Pi and never the host holding the
authoritative database.**

Initially that host is an **owner-controlled workstation-class host off the Pi
and off the B7 authoritative-database host** (such as the developer workstation
or the Exxact GPU workstation described in
[`system-context.md`](../architecture/system-context.md)). Coding orchestration
and coding execution live off the Pi and off the B7 host, with enforcement owned
at the coding execution substrate itself — whether operated as a co-located
coding deployment of `services/runner-control` or as an externally qualified
coding harness and sandbox substrate (§5–§6).

For future external coding-execution evolution, Appetura `agent-control` is the
preferred reusable engineering harness and Docker SBX is the preferred sandbox
candidate (in local or cloud execution modes). **Neither Appetura
`agent-control` nor Docker SBX is qualified, selected as an active runtime, or
deployed by this decision.** Qualifying any concrete coding harness or sandbox
substrate requires empirical proof against `O1`–`O9` and `E1`–`E5` under L9
(#57) (and applicable [U2](../architecture/unresolved-decisions.md#u2)
credential-validity decisions) before activation.

Why an owner-controlled workstation host and not a VPS or cloud substrate,
initially:

- **The VPS holds boundary B7**, the authoritative durable data. Running the
  coding substrate there would not *merge* B4 and B7 — co-location grants
  nothing, and B7 would still require its service credential and envelope. It
  would **couple their blast radii**: the launcher's root-equivalent
  container-runtime authority, and any host compromise reached through it, would
  land on the machine holding the authoritative household record. A second,
  dedicated non-B7 VPS instance or a future empirically qualified cloud coding
  sandbox substrate avoids that coupling — at the cost of rented or external
  infrastructure, a distinct remote credential custody surface, and separate
  qualification against `O1`–`O9` and `E1`–`E5`. Both are allowed target variants
  (§3), not the initial step.
- **Coding-run availability is explicitly not critical.** The workstation "may be
  off" and that is acceptable; a coding run that cannot start is a deferred
  developer task, not a household failure.
- **On the initial owner-controlled workstation host, no repository or credential
  material reaches a rented host.** The workspace and the provider credential
  stay on a machine the owner already controls. This is *not* a claim that all
  data stays local: coding runs are typically R3, and R3 model traffic leaves
  the tailnet for a third-party provider exactly as the execution profile
  authorizes
  ([ADR-0007](ADR-0007-route-local-remote-and-cloud-execution-explicitly.md)).
  Any future empirically qualified remote or cloud coding substrate introduces a
  distinct remote-custody surface that must be explicitly evaluated under
  §VPS and remote-host analysis, `O4`/`O5`, and
  [U2](../architecture/unresolved-decisions.md#u2) before qualification.

Why not the Pi, even though it is simpler: §6 and §7 below.

### 3. Target placement

The target is the same shape with the coding substrate chosen operationally
rather than fixed to one machine:

- **Household: the Pi. Permanently. This is the part that does not move.**
- **Coding: any operationally selectable local or future empirically qualified
  remote/cloud substrate in the `coding-execution` role** — an owner-controlled
  workstation-class host (such as the developer workstation or Exxact
  workstation), a dedicated non-B7 Linux/VPS host, or a future empirically
  qualified external coding harness and local or cloud sandbox substrate (such
  as Appetura `agent-control` paired with Docker SBX, once empirically proven
  against `O1`–`O9` and `E1`–`E5`) — subject to four invariants that hold for
  every candidate:

  1. it is **not** the Pi;
  2. it is **not** the host holding the authoritative database (B7);
  3. it holds **no** Home Assistant credential, **no** device authority, and
     **no** database connection — coding-class profiles grant zero
     household-service egress (§9, F1), and any host-level tailnet reachability
     grants zero authority and crosses B3 as an untrusted client;
  4. household operation has **no dependency** on its availability.

Moving coding execution between qualified local or remote/cloud substrates is
therefore an operational and qualification change rather than an architecture
change, provided all four invariants and all binding `O1`–`O9` and `E1`–`E5`
obligations hold (and for any remote or cloud substrate, remote custody is
explicitly evaluated before qualification). **No external harness or sandbox
substrate is qualified or deployed by this ADR.**

### 4. What may never move

These are the invariants a future placement or substrate change must preserve.
They are the reason §3 is a role rather than a hostname.

- Household orchestration and household execution stay on the Pi.
- No household-critical operation acquires a WAN, shared-edge, VPS, workstation,
  coding-infrastructure, or external cloud-provider dependency.
- `runner-control` — and any coding execution harness or sandbox substrate —
  never obtains a Home Assistant credential. That boundary belongs to the
  action-gateway
  ([`trust-boundaries.md`](../architecture/trust-boundaries.md) B6) and is
  untouched here. [U10](../architecture/unresolved-decisions.md#u10) remains open
  and this ADR does not approach it.
- No coding runner or coding sandbox receives a Home Assistant credential,
  household device authority, authoritative database connection, or
  household-service egress, on any host or substrate.
- Provider credentials never become ambient host credentials (E1, E3).
- Tailnet membership grants reachability and never authority. A coding host on
  the tailnet is *not* thereby an insider.
- Operational engineering roles targeting the Pi (such as
  `home-agent-pi-operations`) operate from engineering infrastructure and never
  require or imply installing a coding-agent CLI, ambient administrative SSH
  access, Docker socket access, household secrets, or GitHub write credentials
  on the production Pi; future Pi diagnostics use only explicitly authorized,
  restricted, read-only observation interfaces, while human administration over
  existing SSH and `tmux` remains supported.

### 5. Control plane versus execution substrate

Enforcement must live **at the execution substrate itself**. That is a decision,
and the alternative (Pi-local `runner-control` orchestrating a remote execution
substrate) was seriously considered and rejected in §Alternatives (C2).

The reason is the enforcement-capability rule stated in issue #9 and #57: *the
enforcement point must be physically capable of enforcing the thing it claims.*
Remote requests alone cannot establish effective isolation, cancellation,
teardown, or credential destruction.

- **For household workloads**, orchestration and the execution substrate are
  **permanently co-located on the Pi** (`home-agent-pi`). Pi-local
  `runner-control` never delegates household cgroup enforcement, cancellation,
  or teardown across a network partition.
- **For coding workloads**, enforcement is **never remotely performed by
  Pi-local `runner-control`**. Isolation, resource ceilings, cancellation,
  teardown, and credential-copy destruction must be **owned and enforced at the
  coding execution substrate itself**, satisfied by **either**:
  1. a dedicated coding deployment of `services/runner-control` co-located with
     its local execution substrate on the coding host, **or**
  2. an externally qualified coding harness and sandbox substrate (for example,
     Appetura `agent-control` paired with a future empirically qualified local
     or cloud sandbox provider such as Docker SBX) whose own execution substrate
     (local container/VM runtime or isolated cloud sandbox runtime/hypervisor)
     enforces containment, ceilings, cancellation, teardown, and credential
     destruction directly and reports substrate-observed terminal truth
     (`O1`–`O9`, `E1`–`E5`).

A `runner-control` on the Pi cannot enforce a cgroup on a workstation or cloud
sandbox. It can only ask. Asking means something at the coding execution
substrate accepts the request and performs enforcement — which is substrate-owned
coding execution wearing different words, plus a distributed protocol this ADR
is not authorized to invent.

The same rule bites hardest on teardown. ADR-0017 classifies cleanup/teardown as
**best-effort, idempotent at the resource**. L9 (#57) requires *effective*
teardown: process tree dead → sandbox/container gone → mounts gone → credential
inaccessible → terminal evidence recorded. A Pi-local controller sending remote
commands across a network partition can satisfy "best-effort" and cannot satisfy
"effective". Co-location on the Pi for household runs and substrate-owned
enforcement at the coding execution substrate for coding runs are what make the
L9 obligation physically satisfiable.

### 6. Workload-class execution paths: household deployment and coding execution substrate

Placement separates two execution paths with distinct roles and enforcement
boundaries:

- **Household execution path (mandatory):** the Pi-local deployment of
  `services/runner-control`, co-located with its Pi-local execution substrate,
  running [`profiles/household/`](../../profiles/household/).
- **Coding execution path (off the Pi and off B7; two permitted realizations):**
  either **(a)** a dedicated coding deployment of `services/runner-control`
  co-located with its substrate on the coding host (adding no protocol, contract
  field, or new repository service), **or (b)** an externally qualified coding
  harness and local or cloud sandbox substrate that satisfies the identical
  containment, teardown, credential-isolation, and evidence obligations
  (`O1`–`O9`, `E1`–`E5`). Appetura `agent-control` is the preferred reusable
  engineering harness and Docker SBX is the preferred sandbox candidate;
  **neither is qualified or deployed by this decision.**

| | Household deployment (Pi) | Coding execution path (off-Pi, off-B7) |
|---|---|---|
| Host / substrate | the Pi (permanently) | coding-execution host (workstation-class initially) or future empirically qualified local/cloud sandbox substrate |
| Runs profiles / policy from | [`profiles/household/`](../../profiles/household/) | [`profiles/coding/`](../../profiles/coding/) (or equivalent empirically qualified coding harness policy with zero household-service egress) |
| Control & enforcement | Pi-local `runner-control` co-located with local substrate | substrate-owned enforcement (co-located coding `runner-control` deployment or externally qualified harness + local/cloud sandbox substrate) |
| Provider credentials | none | injected per run inside the sandbox; local/substrate copies destroyed with the run |
| Home Assistant credential | **none** | **none** |
| Household-service egress | via B3 only, as an untrusted client | **none, ever** (§9, F1) |
| Database connection | none — evidence leaves via the household path | **none** |

This is the smallest design consistent with the accepted architecture. It adds
no protocol, no contract field, and no new mandatory repository service, while
leaving room to adopt an empirically qualified external coding harness and
sandbox substrate without amending this ADR.

### 7. The migration boundary

The seam that makes a workload class movable without touching a domain contract
is **the port boundary already landed at L4**:

```text
ExecutionPort.runGate(request)          -> Promise<GateReport>
AdapterInvocationPort.invoke(request)   -> Promise<AdapterReport>
```

Both are asynchronous by construction and already classified under ADR-0017.
Everything above them — lifecycle, authority acquisition, fencing, finalization,
evidence — is expressed in terms of those promises and of the domain contracts in
[`packages/contracts`](../../packages/contracts/), never in terms of a host.

**This is a named seam, not an escape hatch.** Its limits are explicit:

- It permits *different substrate-backed implementations for different workload
  classes* (a Pi-local household substrate on the Pi; a dedicated coding
  deployment or an externally qualified coding harness and sandbox substrate off
  the Pi). It does **not** permit Pi-local `runner-control` to pretend to
  enforce a remote host's cgroups, namespaces, or teardown across a network
  partition (§5).
- Moving coding execution means placing or qualifying an execution substrate
  that enforces containment, ceilings, cancellation, teardown, and credential
  destruction at the substrate boundary — never pointing Pi-local
  `runner-control` at a remote substrate and treating remote requests as
  effective enforcement.
- A move or external substrate qualification that violates any §4 invariant or
  lacks empirical proof against `O1`–`O9` and `E1`–`E5` is not a permitted
  migration; it is rejected or requires a new ADR.

### 8. Credential implications

| Credential | Who may hold it | Where | For how long | Revoked by | What can read it | After termination |
|---|---|---|---|---|---|---|
| **Home Assistant read** | action-gateway only | Pi | service lifetime | rotating at HA | the gateway process | unchanged — never in a runner |
| **Future HA actuation** | action-gateway only ([U10](../architecture/unresolved-decisions.md#u10), open) | Pi | — | — | the gateway process | **this ADR preserves the boundary and decides nothing about the strategy** |
| **Claude / Copilot / Codex provider** | the coding run, per run | coding host or qualified coding sandbox substrate, inside the sandbox | **validity: [U2](../architecture/unresolved-decisions.md#u2), open** — not decided here | **at the provider / issuer**. Sandbox teardown does **not** revoke it | that run's process tree only, if containment holds | **no readable copy on the coding host or sandbox substrate** — an L9 containment obligation (O4/O5), which is *not* the same as the credential being invalid. E1/E2 prove the default behaviour violates containment |
| **VPS database** | services that write durable data | Pi services | service lifetime | rotating at the VPS | those processes | unchanged — no runner has a DB connection (B7) |
| **Internal service identity** | each service | its own host | per [U2](../architecture/unresolved-decisions.md#u2) (open) | — | — | workload-identity mechanism still undecided |

The load-bearing row is the provider credential, and it needs two properties
kept apart. Conflating them is the mistake this section exists to prevent.

| Property | Who decides it | What it means |
|---|---|---|
| **Issuance, scope, expiry, revocation** | **[U2](../architecture/unresolved-decisions.md#u2), still open** | the credential is minted for one run, scoped to it, and **ceases to be valid** when the run ends |
| **Injection, containment, destruction** | **L9, the substrate** | the credential reaches the run, nothing outside it can read it, and no readable copy — file, cache, keyring entry, environment — survives on the host |

**Container teardown delivers the second property only.** It can prove *"the
terminated run can no longer read this credential from this host."* It cannot
prove *"this credential is invalid everywhere."* A credential that leaked before
teardown, or that the provider still honours, is unaffected by destroying the
container that held it.

[ADR-0013](ADR-0013-define-the-runner-adapter-spi.md) is explicit on this and is
not overridden here: it **does not make credentials ephemeral**, the per-run
environment-token path is **untested**, U2 decides the semantics, and L9 must
prove containment. This ADR decides *where* containment is enforced. It decides
nothing about ephemerality.

E1 showed a host credential store surviving process death; E2 showed provider
state escaping a redirected home. So no host-level login, no shared cache
directory, and no `--home`-style redirection is accepted as a containment
boundary. Placing coding execution on a host or sandbox substrate that is *not*
the Pi and *not* the B7 database host means that when containment is imperfectly
met — and E1/E2 say the default is imperfect — any readable residue lands off
the household control plane, on a substrate with no Home Assistant credential,
no device authority, and no database connection.

### 9. Network implications

- **Coding-class profiles do not grant household-service egress.** What a coding
  sandbox reaches is strictly profile-declared coding egress (such as the R3
  model provider and source control) — **zero household-service egress**,
  mechanically checked by **F1**. Separately, a coding **host** sitting on the
  tailnet may have host-level network reachability to B3; that host reachability
  is **not** a coding-sandbox permission, grants **no platform authority**, and
  remains subject to B3's authentication, authorization, and deterministic
  safety policy. Placement removes authority, not host network presence — see
  *What a coding-host compromise actually reaches*. An earlier draft of this
  bullet said the household API was reachable "if a profile grants it", which
  contradicted F1 and is corrected here.
- The Pi's household deployment needs no new reachability.
- **Tailnet membership is not authority.** A coding host that can route to the Pi
  still presents a token, is authorized, and passes safety policy exactly as a
  browser would. This is the anti-pattern
  [`trust-boundaries.md`](../architecture/trust-boundaries.md) names first, and
  putting coding execution on the tailnet is precisely the situation in which it
  would be violated for convenience.
- Per-run network default-deny with profile-declared egress is an L9 obligation
  and is unchanged by placement — it must be enforced at the execution substrate
  holding the sandbox network boundary.

### 10. Resource and blast-radius implications

The Pi analysis is in §Pi contention below. The decision it produces: **a coding
workload never shares a kernel with the household control path.**

### 11. Degraded-mode implications

| Outage | Household runs | Coding runs |
|---|---|---|
| WAN down | unaffected — R0/R1 are Pi-local | R3 inference unavailable; runs fail or use declared fallback |
| Shared edge down | unaffected (Path B) | unaffected if the coding host is reachable on the tailnet |
| VPS down | degraded: no durable writes ([U11](../architecture/unresolved-decisions.md#u11)) | same |
| Coding host or external coding substrate unavailable | **no effect** | no coding runs — accepted |
| Pi down | household operation is lost — inherent and already accepted | the coding execution host/substrate remains available; whether new runs can be **dispatched**, or an in-flight run's **evidence completed**, without the Pi depends on the dispatch path and the eventual [U11](../architecture/unresolved-decisions.md#u11) evidence-transport design (F6) — this ADR decides neither |
| Tailnet unavailable | household local path unaffected (LAN) | coding host unreachable over the tailnet for dispatch |

The point of the split, stated no more strongly than the analysis supports:
**host-local resource, kernel, thermal, and container-runtime failures are
separated by workload class.** Shared network and persistence dependencies
remain and are analysed separately — the VPS row above degrades both classes,
and *What a coding-host compromise actually reaches* keeps enough network reach
to attack household **availability**. This is the same distinction Consequences
draws: placement separates host-local failure, not network presence.

---

## Pi contention and blast radius

The Pi is household infrastructure, not an expendable build runner. The question
issue #9 requires answering explicitly:

> If a coding-agent workload is malicious, buggy, or simply huge, what can it do
> to the household-critical path before L9 controls stop it?

Analysed per resource, assuming the coding workload runs on the Pi:

| Vector | What a coding run does | Household consequence before L9 |
|---|---|---|
| **CPU saturation** | a build, a test suite, a large model-driven edit loop | the control path competes for the same cores; ingress, policy evaluation, and action mediation all slow. Latency on a lock or alarm command is a safety-relevant property, not a comfort one |
| **RAM pressure** | node/npm, language servers, large context assembly | the Pi has 8 GB shared with Home Assistant, ingress, policy, and the gateway. The OOM killer does not know which process is household-critical |
| **PID exhaustion** | a runaway fork loop or a hung process tree | new processes cannot start anywhere on the host, including the control path |
| **Storage pressure** | **E2 directly**: provider cache written outside the redirected home, growing unbounded | a full filesystem stops Home Assistant's recorder, the journal, and every local write |
| **Filesystem churn** | package installs, build outputs | SD/NVMe wear and I/O contention with the household database and logs |
| **Image build/pull** | pulling a digest-pinned coding image | sustained I/O and network during the pull, on the household host |
| **Network saturation** | model streaming, package downloads | competes with Home Assistant device traffic and local ingress |
| **Thermal throttling** | sustained load on a passively- or lightly-cooled SBC | *the entire host* slows, including everything household-critical. This vector has no per-container mitigation |
| **Provider cache growth** | **E2** | as storage pressure, and persists across runs |
| **Credential/cache leakage** | **E1, E3** | reusable credential material and observable environment on the household control host |
| **Container daemon authority** | launching containers requires container-runtime authority | **the most serious.** See below |
| **Upgrades/restarts** | updating a coding image or the coding execution substrate | restarts and daemon reloads on the household host |
| **Runaway session / hung tree** | **E5**: provider reports success while the outer process is killed | a process the household host must reap, with the provider's own report unreliable about whether it died |

### The container-runtime authority argument

This is the strongest single argument and it is not about capacity.

To launch a container, L9's launcher needs container-runtime authority on its
host. Conventional Docker socket access is **root-equivalent** on that host: a
process that can create a container can mount the host filesystem into it.

If coding `runner-control` or a coding launcher is on the Pi and holds that
authority, then a compromise of `runner-control` — or of anything that can reach
its launch path — is root on the household control plane, beside the
action-gateway that holds the Home Assistant credential.

Thermal throttling and the daemon-authority argument share a property that makes
them decisive: **neither is fixable by a cgroup.** Every other row above can, in
principle, be bounded by L9 limits on a shared host. These two cannot. A CPU
ceiling does not stop a passively-cooled SBC from heating, and a memory limit
does not reduce the authority the launcher itself must hold.

That is why the answer is not "the Pi is fast enough, so co-locate". Capacity is
the weakest reason to separate. Coupling an adversarial-by-design workload to the
household host through a shared kernel, a shared thermal envelope, and a
root-equivalent daemon is the reason.

---

## VPS and remote-host analysis

| Property | Assessment |
|---|---|
| Isolation from household CPU/RAM/thermal | **strong** — a different kernel and a different machine |
| Remote credential custody | provider credentials leave the house. Acceptable for coding credentials, which are already used against a cloud provider; **unacceptable** for anything household |
| WAN dependence | a VPS coding host makes coding runs WAN-dependent. Acceptable **only** because coding is not household-critical |
| Latency | irrelevant for coding runs; would be disqualifying for R0/R1 household runs |
| Availability | better than a workstation that may be off; worse than the Pi for anything local |
| Compromised-host blast radius | source code, provider credentials, and (where tailnet-attached) whatever the tailnet lets the host reach — availability attacks included. **Authority is bounded by B3**: any call from that host crosses B3 as an ordinary untrusted client and gains nothing from network position. Host reachability itself is not removed by placement (coding sandboxes themselves hold zero household-service egress per §9 and F1) |
| Access back into the tailnet | the real risk. Mitigated by Tailscale ACLs (reachability) **and** by the B3 rule that reachability is never authority. ACLs are defence in depth, never the boundary |
| Temptation to grant household reach | the failure mode to guard. §4 forbids it |
| Durable logging/evidence | attractive — but see below |
| Upgrade independence | **strong** — patching the coding host never restarts household services |

**A VPS or remote/cloud coding placement must not create a mandatory remote
dependency for household functionality, and this decision creates none:**
household orchestration and execution are entirely Pi-local, and the coding
substrate's absence is a no-op for the house.

**Cloud coding sandboxes carry the same remote-custody analysis.** Any future
empirically qualified cloud coding sandbox substrate (such as cloud-mode Docker
SBX paired with Appetura `agent-control`) introduces a distinct remote
repository and credential custody surface, WAN dependence for coding runs, and
provider-boundary containment obligations that must be explicitly evaluated
under this analysis, `O4`/`O5`, and
[U2](../architecture/unresolved-decisions.md#u2) before qualification. Neither
Appetura `agent-control` nor Docker SBX is qualified by this ADR.

**The evidence-colocation temptation is rejected.** It is tempting to put coding
execution on the VPS that already holds the durable database, because evidence
would then be written locally.

State the reason precisely, because the obvious phrasing is wrong. It does **not**
merge B4 with B7: co-location conveys no authority, and a sandbox on that host
would still need B7's service credential and envelope to reach the database — the
canonical model already co-locates B3 and B4 on the Pi for exactly this reason.

The real objection is **blast-radius coupling**. A coding host must hold
root-equivalent container-runtime authority to launch anything. Putting that
authority on the machine that holds the authoritative household record means one
host compromise reaches both the coding substrate and the durable data, in one
step, without crossing B7's logical control at all — it goes underneath it. That
is why §2 requires the coding host not to be the database host, and why the
initial choice is an owner-controlled workstation-class host rather than the
existing VPS.

---

## Candidate placements and the decision matrix

### Candidates evaluated

| | Candidate |
|---|---|
| **A** | Pi-local `runner-control` for **all** workloads |
| **B** | Remote/VPS `runner-control` for **all** workloads |
| **C1** | **Split by workload class: Pi-local household control co-located with its substrate; off-Pi, off-B7 coding execution with substrate-owned enforcement (co-located coding `runner-control` deployment or externally qualified coding harness/sandbox)** — *selected* |
| **C2** | Split: one Pi-local `runner-control` orchestrating a remote execution substrate |
| **C3** | Split: Pi-local coordinator plus remote workers over a new distributed protocol |

### Weighting

Weights are not equal, and the reason is the platform's stated purpose: this is a
**household** system that also happens to run coding agents. Availability and
safety independence of the house dominate; coding convenience does not.

| Weight | Dimensions | Why |
|---|---|---|
| **×3 — decisive** | household availability; household safety independence; credential isolation; blast radius | A failure here is a house that does not work or a compromise that reaches devices. Nothing else can compensate. |
| **×2 — important** | coding workload isolation; cache/state isolation; resource contention; WAN dependency; L9 implementability | Directly determined by placement, and expensive to change later. |
| **×1 — real but recoverable** | operational complexity; upgrade independence; observability/evidence; execution latency; migration cost | Genuine costs, but a wrong answer here is an annoyance, not a hazard. |

Scores are −2 (severely bad) to +2 (strongly good).

| Dimension | W | A: all-Pi | B: all-remote | **C1: split, substrate-enforced** | C2: split, remote substrate | C3: coordinator/workers |
|---|---:|---:|---:|---:|---:|---:|
| Household availability | 3 | +2 | **−2** | **+2** | +2 | +2 |
| Household safety independence | 3 | −1 | **−2** | **+2** | +1 | +1 |
| Credential isolation | 3 | −2 | +1 | **+2** | +1 | +1 |
| Blast radius | 3 | **−2** | 0 | **+2** | 0 | −1 |
| Coding workload isolation | 2 | −2 | +2 | **+2** | +2 | +2 |
| Cache/state isolation | 2 | −2 | +1 | **+2** | +1 | +1 |
| Resource contention | 2 | −2 | +2 | **+2** | +2 | +2 |
| WAN dependency | 2 | +2 | −2 | **+1** | +1 | +1 |
| L9 implementability | 2 | +1 | +1 | **+2** | **−2** | −2 |
| Operational complexity | 1 | +2 | +1 | **−1** | −1 | −2 |
| Upgrade independence | 1 | −2 | +1 | **+2** | +1 | +1 |
| Observability / evidence | 1 | +1 | +1 | **0** | 0 | 0 |
| Execution latency | 1 | +2 | −1 | **+1** | +1 | +1 |
| Migration cost | 1 | +2 | −1 | **+1** | 0 | −2 |
| **Weighted total** | | **−10** | **0** | **+45** | **+21** | **+15** |

The gap is not marginal, and it is not produced by the ×1 rows. C1 wins on every
×3 dimension simultaneously, which is the only combination that satisfies both
"the house keeps working" and "the coding agent is treated as adversarial".

### Why the losing candidates lose

**A — all on the Pi.** Fails on blast radius and credential isolation, both ×3.
E1/E2/E3 mean a coding run's credential and cache residue lands on the household
control host. The container-runtime authority argument means the launcher itself
becomes a root-equivalent capability sitting beside the Home Assistant credential
holder. Thermal coupling has no per-container mitigation. Its genuine advantages —
simplicity, latency, no WAN — are ×1 and ×2 dimensions that cannot repay a ×3
loss. *This is the option the repository was drifting toward by default, and the
one the L6 evidence most directly refutes.*

**B — all remote.** Disqualified by ADR-0002 and ADR-0009 before the matrix is
consulted: it makes household operation depend on the WAN and on a rented host.
ADR-0007's R0 and R1 classes are defined as Pi-local inference; a remote
orchestrator for them is incoherent with an accepted ADR. Scored for
completeness, not because it was ever admissible.

**C2 — Pi-local control, remote substrate.** The near miss, and the one worth
being explicit about. It is attractive because it preserves "one logical
`runner-control`". It fails on L9 implementability (×2, scored −2) for the reason
in §5: a Pi-local controller cannot enforce a cgroup, a namespace, or a mount on
a host or substrate it does not run on, and ADR-0017's best-effort teardown
class cannot deliver L9's *effective* teardown across a network partition. To
fix that, enforcement must live at the coding execution substrate itself (either
a co-located coding `runner-control` deployment or an externally qualified
coding harness and sandbox substrate) — at which point C2 has become C1, or it
has become C3 with a new distributed protocol.

**C3 — coordinator plus workers.** Requires inventing a distributed control
protocol: worker registration, health, fencing across hosts, split-brain
resolution, and remote teardown confirmation. Issue #9 and this repository's
governance both forbid inventing a distributed protocol silently, and ADR-0018's
fencing and finalization identity semantics would have to be re-proved across a
network boundary. It may become correct at a larger scale; it is not the smallest
design consistent with the accepted architecture today.

---

## Trust boundaries per candidate

### Candidate A — all workloads on the Pi (rejected)

```mermaid
flowchart TB
    subgraph PIA["Raspberry Pi — one kernel, one thermal envelope, one container daemon"]
        RCA["runner-control<br/>household + coding"]
        SBXH["household sandbox"]
        SBXC["coding sandbox<br/><b>untrusted, adversarial</b>"]
        ACTA["action-gateway<br/><b>holds the HA credential</b>"]
        HAA["Home Assistant"]
        DAEM["container runtime<br/><b>root-equivalent</b>"]
    end
    RCA --> DAEM --> SBXH & SBXC
    ACTA --> HAA
    SBXC -.->|"shared kernel · shared FS · shared thermal"| ACTA
    SBXC -.->|"E1/E2 residue on the household host"| RCA
    classDef bad fill:#ffe9e9,stroke:#b23,stroke-width:2px
    class SBXC,DAEM bad
```

The dotted edges are not permitted paths — they are **coupling that exists
whether or not anyone intends it**: one kernel, one filesystem, one thermal
envelope, one root-equivalent daemon.

### Candidate C1 — split by workload class, substrate-enforced (selected)

```mermaid
flowchart TB
    subgraph PI["Raspberry Pi — household control plane (permanent)"]
        RCH["runner-control<br/><i>household deployment</i>"]
        SBXH["household sandbox · B4<br/>R0/R1 · no provider credential"]
        ING["Pi ingress · B3"]
        ACT["action-gateway<br/>sole HA credential holder · B6"]
        HA["Home Assistant → devices"]
    end
    subgraph COD["Coding-execution substrate — never the Pi, never the DB host<br/><i>workstation-class host initially; local or future qualified remote/cloud substrate</i>"]
        RCC["coding harness / control<br/><i>coding runner-control deployment or<br/>externally qualified harness</i>"]
        DAEMC["substrate runtime / isolation boundary<br/><i>enforces O1–O9 and E1–E5 at this substrate</i>"]
        SBXC["coding sandbox · B4<br/><b>untrusted</b> · no household-service egress<br/>per-run credential only"]
    end
    subgraph VPSB["VPS — B7 durable data"]
        DB["authoritative database"]
    end
    CLOUD["Cloud model provider · R3"]

    RCH --> SBXH
    RCC --> DAEMC --> SBXC
    SBXC -->|"R3 egress · source control (profile-declared only)"| CLOUD
    COD -.->|"host-level tailnet reach · no authority · crosses B3"| ING
    ING --> ACT --> HA
    SBXC -->|"<b>no path</b>"| DB
    linkStyle 7 stroke:#b23,stroke-dasharray:5 4

    classDef untrusted fill:#ffe9e9,stroke:#b23,stroke-width:2px
    classDef safe fill:#e8f4ff,stroke:#26c,stroke-width:2px
    class SBXC untrusted
    class ING,ACT,HA,RCH safe
```

Coding container/sandbox launch authority now exists **only on a host or
qualified coding execution substrate holding no household credential, no device
authority, and no authoritative data**. **Coding-sandbox permissions and
coding-host network reachability are distinct and must not be conflated:** a
coding **sandbox** holds **zero household-service egress** (§9, enforced by
profile and checked mechanically by F1) — it has no permitted path to `ING`.
Separately, a coding **host** sitting on the tailnet may retain host-level
network reachability (`COD -.-> ING`); that host reachability confers zero
platform authority, and any traffic or future explicitly authorized client call
from that host crosses B3 as an ordinary untrusted client — authenticated,
authorized, and safety-policy-checked. Host network reach is not removed by this
diagram and is not claimed to be: the boundary that holds at the house is B3,
not the machine boundary.

---

## Routing-class interaction

Routing class and host placement are **different axes**, and conflating them is
the error this section exists to prevent.

[ADR-0007](ADR-0007-route-local-remote-and-cloud-execution-explicitly.md) classes
declare **where model inference happens**, not which host holds the container.

| Question | Answer |
|---|---|
| Can an R3 cloud-model invocation run from a Pi-local container? | **Yes.** R3 constrains the model endpoint and the declared data categories, not the container host. It is permitted by the contract — and this ADR places it elsewhere for security reasons, not contractual ones. |
| Can an R3 invocation run from a coding-host container? | **Yes**, and that is the selected topology. |
| Can an R0/R1 run be placed off the Pi? | **No.** R0 is "Pi, no model" and R1 is "Pi, small model" by definition. Those classes already bind inference to the Pi. |
| Does routing class currently authorize host placement? | **No.** No accepted ADR and no schema field expresses execution-host placement. |
| What authority decides placement today, then? | **Deployment / operational routing.** Which execution path or deployment (household `runner-control` on the Pi versus the configured coding execution substrate) receives a run request determines where it runs. That is an operational fact, not a declared, reviewable profile property. |
| Would this require a new placement field or contract? | **Possibly — and this ADR does not create one.** See below. |

**The gap this decision surfaces.** Under C1, placement is implied by
operational dispatch (which execution path — Pi-local household `runner-control`
versus the configured coding execution substrate — receives the run) rather than
declared in the reviewed artifact. That is adequate while household and coding
paths remain operationally disjoint with disjoint profile directories, and it is
a weaker guarantee than this platform applies elsewhere: [ADR-0006](ADR-0006-separate-agent-implementation-profile-run-and-automation.md)
makes the profile the reviewable grant of authority, and placement is now a
security-relevant property that the profile does not state.

**This ADR deliberately does not add a placement field.** Doing so would change
the execution-profile schema to accommodate a preferred topology, which issue #9
forbids and which would be a contract change made for convenience. It is recorded
as follow-up obligation F3 and as a candidate new unresolved decision in
§What remains unresolved.

---

## Security questions answered

| Question | Answer |
|---|---|
| Why can a coding-agent compromise not become **device** authority? | It runs on a different kernel/substrate holding no Home Assistant credential and no database connection. **Coding-sandbox permissions** grant **zero household-service egress** (§9, enforced by profile and checked mechanically by F1). Separately, **coding-host network reachability** over the tailnet grants zero authority — if a compromised host (or any future explicitly authorized client on it) reaches the house at the network level, every call still crosses B3 as an ordinary untrusted client that must authenticate, be authorized, and pass safety policy, the same crossing a browser makes. **This is a bound on authority, not on consequence** — the honest chain is stated immediately below. |
| Why can a coding workload not starve local household services? | It does not share CPU, RAM, PIDs, filesystem, thermal envelope, or page cache with them. Bounding it is still required — but it is no longer the household's only protection. |
| Why can coding provider credentials not leak into another provider run? | Because containment is per-sandbox/container and destroyed with the run — **an obligation, not a landed mechanism**, and E1/E2 prove the default violates it. This bounds *reading a copy from the execution substrate/host*. Whether the credential remains **valid** after the run is U2's question, still open; sandbox teardown is not revocation. |
| Why can a provider cache not become a cross-run authority channel? | Same answer, same caveat: teardown must destroy it. E2 is the direct evidence that a redirected home directory does not. |
| Why does WAN loss not disable household-critical behaviour? | Household orchestration, execution, and R0/R1 inference are all Pi-local. Nothing household-critical crosses the WAN. |
| Why can remote coding execution not gain Home Assistant access by being on the tailnet? | Tailnet authenticates a *device*, never a platform principal. B6 is crossed only by the action-gateway, after authorization and safety policy, with a bound approval. |
| Who has container-runtime / sandbox-launch authority? | On the Pi, the household `runner-control` deployment only, limited to household images. On the coding side, either the co-located coding `runner-control` deployment or an externally qualified coding harness and sandbox substrate — for that coding substrate only, which holds no household credential, no device authority, and no database connection; any host-level tailnet reach remains bounded by B3, never by placement. |
| Is a Docker socket exposed to `runner-control`? | **Not decided here, and deliberately.** L9 chooses the mechanism. This ADR imposes the constraint it must satisfy: a compromise of `runner-control` must not be root-equivalent on the household host. That constraint is much harder to meet on the Pi, which is part of why coding execution is not there. On the coding side, any concrete mechanism (including a co-located coding deployment or an externally qualified harness/sandbox such as Appetura `agent-control` + Docker SBX) must be empirically qualified against O1–O9 and E1–E5 under L9 before activation. |
| What if `runner-control` (or the coding execution harness) itself is compromised? | **Household deployment:** it can launch household images and emit false run facts; it still cannot actuate a device, because it holds no HA credential and every action crosses B6 through the gateway. **Coding deployment or external coding harness/substrate:** compromise of the coding substrate and its provider credentials. It is **not** "no household consequence" — see the chain below. |
| Blast radius of a compromised Pi? | Total loss of household control, and the action-gateway's HA credential. This is inherent to a local-first posture, is already accepted in [`local-remote-routing.md`](../architecture/local-remote-routing.md), and this decision **reduces** it by removing coding workloads from that host. |
| Blast radius of a compromised VPS/coding host or cloud coding substrate? | Source code, provider credentials, and (where tailnet-attached) tailnet reachability — including the ability to attack household **availability** by flooding what it can route to, and to attempt B3 crossings. It gains no HA credential, no direct device authority, and no database connection. If the coding host were also the database host, one host compromise would additionally reach the authoritative household record — which is why §2 forbids that. |

### What a coding-host compromise actually reaches

The claim "no household consequence" was in an earlier draft of this ADR and is
wrong. This decision removes household **authority** from the coding host; it
does not remove a tailnet-attached coding host from the network, and it cannot
remove consequences that do not require authority. The accurate chain:

```text
coding deployment or external coding harness/substrate compromised
  -> coding-substrate / host compromise: source, provider credentials, sandbox-launch authority
  -> tailnet/network reach REMAINS POSSIBLE (when tailnet-attached)
     (reachability is not authority — but it is still reachability,
      and it is enough to attack AVAILABILITY)
  -> any household API crossing STILL requires B3:
     authentication, authorization, and deterministic safety policy
  -> a scoped B3 agent identity may eventually exist on that host
     (U2 is open; when it is decided, a compromised host may hold
      whatever credential U2 grants a run — scoped and expiring,
      never a household or device credential)
  -> NO Home Assistant credential
  -> NO direct device authority
  -> NO database connection
  -> NO privileged bypass of B3
```

What the topology can safely promise is the last four lines. It cannot promise
silence.

**Nothing in this table asserts that an L9 mechanism exists.** Every row that
depends on enforcement is listed below as an obligation.

---

## L9 obligations created by this decision

These are what #57 inherits. Each names the execution substrate that must
enforce it, because "the enforcement point must be physically capable of
enforcing the thing it claims".

| # | Obligation | Enforced on |
|---|---|---|
| **O1** | CPU, memory, PID, wall-clock, and output ceilings | **Pi** (household `runner-control`, locally) and **coding execution substrate** (co-located coding `runner-control` OR externally qualified harness + local/cloud sandbox runtime/hypervisor — never remotely enforced by Pi-local `runner-control`) |
| **O2** | Per-run network default-deny with profile-declared egress only; verification gates stay network-none regardless; zero household-service egress for coding runs | **both** execution substrates (Pi and coding substrate) |
| **O3** | Effective teardown: process tree dead → sandbox/container gone → mounts gone → credential **inaccessible from the execution substrate/host** → terminal evidence recorded | **Pi**, locally for household runs; **owned and enforced at the coding execution substrate itself** for coding runs (co-located coding `runner-control` OR externally qualified local/cloud sandbox runtime/hypervisor — never remotely enforced by Pi-local `runner-control`) |
| **O4** | Per-run credential **containment**: no readable copy of the credential — file, cache, keyring entry, environment — survives on the coding host or sandbox substrate after termination, refuting E1. **Scoped deliberately.** L9 proves the terminated run can no longer read it *there*; it does **not** prove the credential is invalid elsewhere. Issuance, scope, expiry, and revocation are [U2](../architecture/unresolved-decisions.md#u2) and remain open | **coding execution substrate** (containment) · **U2** (validity) |
| **O5** | Provider cache destroyed with the run, including state written outside any redirected home — explicitly refuting E2 | **coding execution substrate** |
| **O6** | Terminal state determined by the execution substrate's own observation, never by the provider's self-report — explicitly refuting E5 | **both** execution substrates |
| **O7** | Container-runtime / sandbox-launch authority held such that a `runner-control` compromise is not root-equivalent on the household host, and coding launch authority never resides on the Pi or B7 database host | **Pi**, strictly; **coding execution substrate**, strictly off-Pi and off-B7 (best-effort privilege minimization within the coding substrate) |
| **O8** | Pi-contention evidence: household control-path latency measured **while a household run executes**, since coding runs are no longer on the Pi | **Pi** |
| **O9** | Filesystem and mount enforcement independent of provider flags — refuting E4 | **both** execution substrates |

**O8 is a scope change #57 should notice.** Its original framing assumed coding
workloads contending on the Pi. Under this decision, Pi-contention evidence is
about *household* runs, and coding-contention evidence belongs to the coding
execution substrate.

**Qualification boundary for external coding substrates.** Neither Appetura
`agent-control` nor Docker SBX (local or cloud) is qualified or deployed by this
ADR. Before any external coding harness or sandbox substrate may be activated
for coding workloads, it must produce empirical verification evidence satisfying
every coding-applicable obligation in O1–O9 and refuting E1–E5.

---

## Consequences

**Good.**

- The household and coding failure domains stop intersecting **for resource,
  kernel, thermal, and host-authority failures**. They remain connected by the
  network where the coding host sits on the tailnet, deliberately: a
  tailnet-attached coding host keeps tailnet reachability to B3, and anything
  that crosses into the household plane from it crosses B3 like any other client
  — authentication, authorization, deterministic safety policy. A coding *run*
  is not authorized to make that crossing at all: coding-class profiles grant no
  household-service egress (§9, enforced by F1).
- Root-equivalent container/sandbox-launch authority moves off the household
  control plane.
- E1/E2 residue — readable credential copies and escaped cache — lands off the
  household control plane, on a coding host or sandbox substrate holding no Home
  Assistant credential, no device authority, and no database connection, so the
  L9 containment obligations are defence in depth rather than the only barrier.
- The coding host or external coding substrate can be patched, restarted,
  upgraded, and replaced without touching the house.
- L9 becomes implementable: every obligation is assigned to an execution
  substrate physically capable of enforcing it.

**Costs, stated plainly.**

- **Two workload-class execution paths to operate and govern.** Where a second
  coding `runner-control` deployment is operated, two deployments must be
  configured and kept version-aligned (F2 addresses version skew); where an
  externally qualified coding harness and sandbox substrate is used instead,
  that substrate must be empirically qualified against O1–O9 and E1–E5 and
  operated within the same contract boundaries.
- A separate coding host or empirically qualified remote/cloud sandbox substrate
  must exist, be maintained, and be trusted to hold provider credentials (with
  remote custody explicitly evaluated for any cloud substrate).
- Coding runs acquire a dependency on that coding host or substrate's
  availability. Accepted, because coding is not household-critical.
- Placement is implied by operational dispatch rather than declared in a
  reviewed profile — a real weakening of the "profile is the authority"
  property, recorded as F3.
- Evidence from the coding execution substrate must reach durable storage over
  the network, which interacts with
  [U11](../architecture/unresolved-decisions.md#u11).

**Rejected conveniences.** Colocating coding execution with the durable database;
giving the coding host household reach "just for evidence"; treating tailnet
membership as authority; relying on provider CLI flags for isolation; and
treating remote requests from Pi-local `runner-control` as effective substrate
enforcement.

---

## Alternatives considered

Detailed in §"Why the losing candidates lose" above: **A** (all on the Pi),
**B** (all remote), **C2** (Pi-local control, remote substrate), and **C3**
(coordinator plus workers). Each was scored, and each rejection names the specific
dimension and evidence that defeated it rather than a preference.

The one an engineer would most reasonably have chosen instead is **C2**, and it is
rejected on a single concrete ground: a Pi-local controller cannot enforce a
cgroup or isolation boundary on a host it does not run on, and best-effort
remote teardown across a network partition does not satisfy L9's
effective-teardown requirement. Effective enforcement must live at the execution
substrate itself.

---

## Security implications

The decision moves the untrusted, adversarial-by-design workload off the host that
holds the household credential boundary and the local enforcement point. It does
not make that workload safe — L9 does that — but it means an incomplete L9 fails
onto a host or coding substrate whose compromise yields no device authority and
no authoritative record.

**It does not make a coding-host compromise consequence-free.** Network reach
remains for a tailnet-attached coding host, availability attacks remain
possible, and once [U2](../architecture/unresolved-decisions.md#u2) is decided
such a host may hold a scoped, expiring run identity for B3. What placement
removes is *authority*, not *presence*.

It introduces new exposures. A separate coding host or qualified remote/cloud
sandbox substrate holds provider credentials (and any cloud substrate introduces
a distinct remote-custody surface evaluated under §VPS and remote-host analysis
and [U2](../architecture/unresolved-decisions.md#u2) before qualification). And
where a coding host sits on the tailnet, a future change might be tempted to
grant it household authority — §4 forbids that, and F1 requires the prohibition
to be mechanically checkable rather than a documented intention.

It removes no exposure that does not depend on authority. A compromised
tailnet-attached coding host still has network reach and can still attack
availability; that is bounded by B3 and by ordinary network controls, never by
where the workload was placed.

---

## Availability implications

Household availability strictly improves: a class of workload that could saturate,
overheat, or fill the Pi is removed from it. No household-critical operation gains
any new dependency — the coding host or substrate's absence is a no-op for the
house.

Coding availability strictly decreases: coding runs now depend on a separate
coding host or qualified external coding substrate. This is the trade this ADR
deliberately accepts, and it is consistent with U4's own framing that
coding-agent runs are not household-critical.

---

## What remains unresolved

- Canonical resolution status for [U4](../architecture/unresolved-decisions.md#u4)
  and readiness of `runner/GATE-U4` / `runner/L9` are governed by
  [`governance/state.json`](../../governance/state.json) and projected in
  [`governance/STATE.md`](../../governance/STATE.md).
- [U10](../architecture/unresolved-decisions.md#u10) — the Home Assistant
  credential strategy. Untouched; this ADR only preserves the boundary that
  `runner-control` and any coding execution substrate never obtain one.
- [U11](../architecture/unresolved-decisions.md#u11) — durable persistence. This
  decision adds the question of how evidence from the coding execution substrate
  reaches it.
- [U2](../architecture/unresolved-decisions.md#u2) — the workload-identity
  mechanism, which decides how a run on either workload class's execution path
  authenticates at B3 and governs provider-credential validity.
- [U1](../architecture/unresolved-decisions.md#u1) — bounded offline authority.
  Unaffected.

**Newly surfaced by this decision, and not tracked yet:** whether execution-host
placement should become an explicitly declared, reviewable property rather than an
operational consequence of which execution path receives a request. This ADR does
not create a tracked item for it, because expanding the tracked set is a
governance act for the repository owner. It is recommended as a new tracked entry
and carried as follow-up obligation **F3** below — undecided, and not to be
answered by a schema change made under this ADR.

---

## Evidence reviewed

- Issues [#9](https://github.com/pulse-ops-ai/secure-home-agent-platform/issues/9),
  [#19](https://github.com/pulse-ops-ai/secure-home-agent-platform/issues/19),
  [#56](https://github.com/pulse-ops-ai/secure-home-agent-platform/issues/56),
  [#57](https://github.com/pulse-ops-ai/secure-home-agent-platform/issues/57).
- ADR-0002, ADR-0003, ADR-0004, ADR-0005, ADR-0006, ADR-0007, ADR-0009, ADR-0011,
  ADR-0013, ADR-0017, ADR-0018.
- [`runner-model.md`](../architecture/runner-model.md),
  [`system-context.md`](../architecture/system-context.md),
  [`trust-boundaries.md`](../architecture/trust-boundaries.md),
  [`local-remote-routing.md`](../architecture/local-remote-routing.md),
  [`degraded-mode.md`](../architecture/degraded-mode.md),
  [`unresolved-decisions.md`](../architecture/unresolved-decisions.md).
- **L4** — the landed port boundary in
  [`services/runner-control/src/ports/`](../../services/runner-control/src/ports/index.ts):
  `ExecutionPort`, `AdapterInvocationPort`, and the ADR-0017 effect classes.
- **L5** — [`deploy/images/`](../../deploy/images/) and its digest lock: the
  images this decision places, still inert.
- **L6** — the Copilot capability/credential spike, recorded as findings E1–E5 in
  [ADR-0013](ADR-0013-define-the-runner-adapter-spi.md).
- **L7** — the coding adapters, proven for translation fidelity and deliberately
  unlaunchable.
- [`deploy/AGENTS.md`](../../deploy/AGENTS.md) — the resource-limit and
  no-household-dependency rules this decision must satisfy.

---

## Acceptance criteria

This ADR may be accepted when a reviewer agrees that:

1. Household orchestration and execution are placed on the Pi, and no
   household-critical operation acquires a WAN, VPS, workstation,
   coding-infrastructure, or cloud dependency.
2. Coding execution is placed on a host or empirically qualified substrate that
   is neither the Pi nor the authoritative-database host, holds no Home
   Assistant credential, no device authority, and no database connection, and
   coding-class profiles grant zero household-service egress.
3. The enforcement-at-the-substrate rule (§5) — mandatory Pi-local co-location
   for household orchestration and execution, and substrate-owned enforcement
   (never remotely enforced by Pi-local `runner-control`) for coding execution —
   is accepted as the reason C2 was rejected, or is refuted, together with the
   explicit rule that no external harness or sandbox substrate (including
   Appetura `agent-control` or Docker SBX) is qualified or deployed by this
   decision.
4. The migration boundary (§7) is a real seam with stated limits, not an
   open-ended "we can move it later".
5. The nine L9 obligations (O1–O9) are the right ones, each assigned to an
   execution substrate physically capable of enforcing it.
6. The matrix weighting (§Weighting) and verified weighted totals reflect the
   platform's actual priorities.
7. No accepted ADR is contradicted and no contract is changed.

---

## Validation and follow-up obligations

| # | Obligation | Owner |
|---|---|---|
| **F1** | A mechanical check that no coding-class profile or deployment asset grants household reach, a Home Assistant credential, or a database connection — the §4 and §9 invariants must be checkable, not merely documented | L9 (#57) |
| **F2** | Where multiple `runner-control` deployments are operated, a stated rule for version skew between them (including which contract versions must match and what happens when they do not); where an externally qualified coding harness/sandbox substrate is used, its empirical qualification record against O1–O9, E1–E5, and the applicable contract boundaries | L9 (#57) |
| **F3** | Decide whether execution-host placement becomes a declared, reviewable profile property. **Do not implement a schema change under this ADR.** | new ADR or a tracked unresolved decision |
| **F4** | #57's Pi-contention evidence re-scoped per O8: household runs on the Pi, coding contention on the coding host or substrate | L9 (#57) |
| **F5** | The accepting change — and only the accepting change — executes the canonical [ADR-0021](ADR-0021-establish-machine-readable-governance-state.md) transition in [`governance/state.json`](../../governance/state.json) (recording `ADR-0020` as `Accepted` with human acceptance evidence, matching header metadata, `contentDigest`, `reviewedIdentity`, and `transitionDigest`), regenerates all deterministic projections via `node scripts/render-governance-state.mjs --write` (updating [`governance/STATE.md`](../../governance/STATE.md), the generated `decision-lifecycle` region of [`INDEX.md`](INDEX.md), and the generated `question-summary` / `resolution-banners` regions of [`unresolved-decisions.md`](../architecture/unresolved-decisions.md)), updates structural navigation in [`INDEX.md`](INDEX.md) (moving `ADR-0020` into *Implementation decisions*, removing it from *Under review*, and updating its *Which ADRs apply* guidance row without creating a hand-authored `### ADR-0020 acceptance record` or altering any immutable pre-registry acceptance record witness), and reconciles the three post-acceptance semantic architecture documents — [`runner-model.md`](../architecture/runner-model.md) ("Runs on" row and `## Open`), [`system-context.md`](../architecture/system-context.md) (workload-class topology), and [`trust-boundaries.md`](../architecture/trust-boundaries.md) (two physical realizations of B4 and separation of coding-sandbox permissions from coding-host network reachability). **After acceptance, not before.** | the accepting change |
| **F6** | Evidence transport from the coding execution substrate to durable storage, resolved together with [U11](../architecture/unresolved-decisions.md#u11) | U11's ADR |

---

## References

- [ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md) ·
  [ADR-0004](ADR-0004-treat-agents-as-clients.md) ·
  [ADR-0007](ADR-0007-route-local-remote-and-cloud-execution-explicitly.md) ·
  [ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md) ·
  [ADR-0011](ADR-0011-keep-coding-agent-images-provider-specific.md) ·
  [ADR-0013](ADR-0013-define-the-runner-adapter-spi.md) ·
  [ADR-0017](ADR-0017-classify-asynchronous-effects-at-runner-boundaries.md)
- [`docs/architecture/unresolved-decisions.md#u4`](../architecture/unresolved-decisions.md#u4)
- Issue #9 (this decision) · #19 (program) · #57 (L9, gated on this)
