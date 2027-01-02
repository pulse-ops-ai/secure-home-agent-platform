# ADR-0026: Choose a dedicated local-first Pi OpenFGA runtime and store for household authorization

- **Status:** Proposed
- **Date:** 2026-12-28
- **Deciders:** @mikegtech (repository owner) — acceptance is a separate human act
- **Decides:** [U8](../architecture/unresolved-decisions.md#u8) — whether shared and household OpenFGA share a runtime and store (issue #13). **U8 is not resolved while this ADR is `Proposed`.**
- **Gates:** deploying a live household OpenFGA runtime and store in [`deploy/compose/`](../../deploy/compose/README.md) and wiring a live OpenFGA client adapter in [`services/control-plane/`](../../services/control-plane/README.md). Offline household `.fga` model authoring (`1.0.0`), contract-aligned `HouseholdAuthorizationPort`, and deterministic offline `OpenFgaReferenceAuthorizationAdapter` (issue #33) are already delivered on `main` without any live OpenFGA dependency.
- **Depends on:** [ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md) (hybrid-home profile and local-first availability), [ADR-0004](ADR-0004-treat-agents-as-clients.md) (agents as clients and explicit `sub`/`actor` delegation), [ADR-0005](ADR-0005-separate-capability-authorization-and-safety.md) (three-control separation), [ADR-0008](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md) (OpenFGA role, payload-free B5 crossing, bound approvals, household model independence), [ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md) (degraded-mode classes and five distinct outage modes), [ADR-0012](ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md) (TypeScript/NestJS stack and single-process control-plane module boundaries), [ADR-0021](ADR-0021-establish-machine-readable-governance-state.md), [ADR-0023](ADR-0023-separate-governance-decision-dates-from-git-commit-timestamps.md), [ADR-0028](ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md) (Stage A Home Assistant Container resource budget and Stage A/B boundary)
- **Does NOT close:** [U1](../architecture/unresolved-decisions.md#u1) (bounded offline authority when the policy decision point itself is unreachable — `BOUNDED` remains `FAIL CLOSED`), [U9](../architecture/unresolved-decisions.md#u9) (policy-decision caching semantics, issue #14), [U2](../architecture/unresolved-decisions.md#u2), [U3](../architecture/unresolved-decisions.md#u3), [U10](../architecture/unresolved-decisions.md#u10), or [U11](../architecture/unresolved-decisions.md#u11).
- **Changes no accepted ADR and no contract.** Proposes a runtime and store deployment topology as the working direction inside the space ADR-0002, ADR-0008, and ADR-0009 already define; nothing here is accepted or deployed.

---

## Context

### The question

Issue #13 and [U8](../architecture/unresolved-decisions.md#u8) ask whether the
household OpenFGA authorization store shares a runtime (or store) with the
workspace's shared platform edge (`platform-edge`), or runs as a dedicated
runtime — and where that runtime physically lives.

[ADR-0008](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md)
decided OpenFGA's **role** (relationship policy decision point, never a proxy,
separate from deterministic safety policy) and explicitly deferred deployment
topology to U8. That deferral now gates live household authorization deployment
and informs how issue #33 (`Authorization: Define the household model structure
and authorization port`) structures its adapter seam, model rollout metadata,
and test obligations.

### Fixed environment and resource constraints

The physical deployment profile is fixed by
[ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md) and
[`docs/operations/pi-bootstrap.md`](../operations/pi-bootstrap.md):

| Host / component | Hardware & role | Availability & durability posture |
|---|---|---|
| **Raspberry Pi 5** | 8 GB RAM, 4-core ARM64, 256 GB NVMe, Debian 13, Docker Compose | In-home household control plane (L6/L7 for Path A and Path B, Home Assistant Container, household `runner-control`). **Must survive WAN, shared-edge, VPS, and workstation outages.** |
| **VPS** | Remote host over Tailscale | Runs `platform-edge` (shared L1–L5 for remote Path A only) and PostgreSQL/TimescaleDB — the authoritative durable store for telemetry, audit history, and run evidence. |
| **Keycloak** | External identity provider | L3 identity for `user`, `service`, and `agent` principals. Existing tokens verify offline against published keys until TTL expiry; new token issuance requires connectivity. |
| **Exxact GPU workstation** | Optional tailnet compute (R2) | May be powered off; no household-critical dependency permitted. |

### Evidence from upstream and landed repository code

Four concrete facts constrain the choice:

1. **Shared-edge OpenFGA is coarse and audit-only.** Reviewed at
   `platform-edge` @ `b70894a8` ([ADR-0008](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md)):
   - Its model contains only `type user` and `type api_surface { read, write }`.
   - Every subject is encoded as `user:<realm>__<sub>` with a heuristic on
     `preferred_username`; there is no `agent` type and no delegation relation.
   - L4 currently runs **audit-only** — a `deny` does not block requests.
   - `platform-edge` is an external pinned repository; household authorization
     modelling is owned by this repository.
2. **ADR-0009 distinguishes five separate outage modes.**
   [`docs/architecture/degraded-mode.md`](../architecture/degraded-mode.md)
   separates `wan_down`, `shared_edge_down`, `authz_unreachable`,
   `idp_unreachable`, and `vps_down`. Placing the household policy decision
   point (PDP) on the VPS collapses `wan_down` and `vps_down` into
   `authz_unreachable` on every local Path B request — causing interactive
   humans and agents to fail closed on sensitive reads (cameras, presence,
   access history), dangerous-direction actions (unlock, open garage, disarm),
   safe-direction `BOUNDED` actions (lock, close garage, arm), and access
   revocations whenever the WAN or VPS is unreachable.
3. **ADR-0009 §5 states a central PDP alone cannot satisfy local-first.**
   An architecture where every household action requires a live call to a remote
   authorization service fails the local-first requirement of ADR-0002. Choosing
   a VPS-only OpenFGA runtime does not eliminate local authorization state on
   the Pi; it forces building a separate local replica, lease, or cache layer
   under U1 with replication/staleness revocation windows.
4. **Landed contracts, offline Issue #33 authorization boundary, and Stage B Pi host baseline already establish the vendor-neutral seam.**
   - [`packages/contracts/src/household/authorization.ts`](../../packages/contracts/src/household/authorization.ts),
     [`principal.ts`](../../packages/contracts/src/household/principal.ts), and
     [`resource.ts`](../../packages/contracts/src/household/resource.ts) define
     strict payload-free `AuthorizationDecisionRequest` and discriminated
     `AuthorizationDecision` (`permit | deny | indeterminate`) contracts carrying
     canonical `policy_model_version` and `decision_id`.
   - [`packages/contracts/src/conformance/helpers.ts`](../../packages/contracts/src/conformance/helpers.ts)
     forbids vendor names (`openfga`, `keycloak`, `homeassistant`) in structural
     schema positions, keeping domain contracts provider-neutral.
   - [`services/control-plane/src/topology/README.md`](../../services/control-plane/src/topology/README.md)
     (issue #30) provides canonical `home`, `area`, `device`, `entity`, and
     `capability_class` identities with mandatory sensitivity floors.
   - Issue #33 is **already delivered offline on `main`**:
     [`services/control-plane/src/authorization/household-model.fga`](../../services/control-plane/src/authorization/household-model.fga)
     (`schema 1.1`, `policy_model_version: "1.0.0"`),
     [`household-authorization.port.ts`](../../services/control-plane/src/authorization/household-authorization.port.ts)
     (`HouseholdAuthorizationPort` and default fail-closed
     `FailClosedHouseholdAuthorizationPort`),
     [`reference-adapter.ts`](../../services/control-plane/src/authorization/reference-adapter.ts)
     (`OpenFgaReferenceAuthorizationAdapter`), and offline vertical-slice
     qualification in [`services/control-plane/src/garage-api/`](../../services/control-plane/src/garage-api/README.md)
     run deterministically without any live OpenFGA runtime.
   - [`deploy/pi/`](../../deploy/pi/README.md) (`docker-compose.template.yml`,
     `run-secure-home-secrets.mount`, `backup-verify.sh`) and
     [`deploy/home-assistant/`](../../deploy/home-assistant/README.md) ([ADR-0028](ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md))
     already establish the Stage B Pi 5 host baseline (`0.50` CPU / `256M` RAM
     target cap, `internal: true` `authz_internal` bridge, `noswap` `tmpfs`
     secret staging, and Stage A + Stage B combined RAM headroom), while
     [`services/control-plane/src/architecture.test.ts`](../../services/control-plane/src/architecture.test.ts)
     continues to forbid any `openfga` npm package dependency until `U8`
     acceptance and a dedicated live-adapter task contract authorize one.

### Decision drivers

1. **Household-resource isolation (non-negotiable):** Coarse shared-edge route
   authorization must never mix with or substitute for fine-grained household
   device/area/delegation authorization.
2. **Blast-radius containment:** A `platform-edge` incident, credential leak,
   traffic spike, or upgrade must not affect household authorization, and an
   untrusted agent sandbox (B4) must have zero access to the authorization
   runtime.
3. **Local-first Path B availability:** In-home authorization must survive WAN,
   shared-edge, and VPS outages without forcing premature stale-cache or
   read-replica compromises.
4. **Zero WAN replication lag for local revocations:** Revoking a guest or
   compromised agent on the local path must commit directly to the operational
   household store without WAN round-trip or asynchronous VPS-to-Pi replication
   delay (while recognizing that end-to-end revocation latency remains non-zero
   across local commit, already in-flight requests, and caller token/session
   boundaries).
5. **Pi 5 resource discipline:** Must fit comfortably within the Pi 5's 8 GB RAM
   and 256 GB NVMe budget alongside Home Assistant Container, `control-plane`,
   and household `runner-control` without adding a second heavy database engine.
6. **Durability and rebuildability:** Must respect ADR-0002's posture that the
   Pi is consumer hardware on a single NVMe — model and tuple state must be
   deterministically rebuildable from Git and encrypted off-Pi backups on the
   VPS.
7. **Deterministic rollout and audit correlation:** Every authorization decision
   must correlate cleanly across `(correlation_id, decision_id,
   policy_model_version, store_id, authorization_model_id)`.

---

## Decision

**Proposed working direction:** Adopt **Option C** — a dedicated, local-first
OpenFGA runtime running on the Raspberry Pi 5 inside Docker Compose, backed by
embedded SQLite in a strictly dedicated household store, paired with
asynchronous encrypted off-Pi backup exports to the VPS.

While this ADR remains `Proposed`, Option C is the recommended **working
direction** only: it is **not** an accepted architectural commitment and
authorizes no runtime deployment. It is proposed as the smallest practical
topology that satisfies household-resource isolation, ADR-0002 local-first
operation, ADR-0004 agent delegation, ADR-0008 audit correlation, ADR-0009
outage fidelity, and Pi 5 8 GB RAM constraints.

### 1. Dedicated runtime and store on the Pi — complete separation from `platform-edge`

- Under this proposed working direction, the household platform would run its
  **own** OpenFGA instance on the Raspberry Pi 5 from a digest-pinned
  multi-architecture (`linux/arm64`) `openfga/openfga` container image in
  [`deploy/compose/`](../../deploy/compose/README.md).
- That instance would own a **strictly dedicated household store** (`store_id`)
  containing only the household authorization model and household relationship
  tuples.
- The VPS `platform-edge` OpenFGA runtime and its `api_surface` store remain
  exclusively owned by `platform-edge` for remote Path A coarse edge checks.
  `services/control-plane` **never** queries the shared-edge OpenFGA runtime or
  store, and a shared-edge decision is never treated as household authorization.
- Both Path A (remote, after crossing shared edge and Pi ingress) and Path B
  (local, entering Pi ingress directly) would evaluate fine-grained household
  authorization against the **exact same** Pi-local household OpenFGA runtime
  and store — satisfying ADR-0002's path-equivalence requirement by
  construction.

### 2. Storage engine on Pi 5: embedded SQLite, not local PostgreSQL

- Under this working direction, the Pi household OpenFGA container would use
  OpenFGA's embedded SQLite datastore (`OPENFGA_DATASTORE_ENGINE=sqlite`) on a
  dedicated local NVMe volume, running `openfga migrate` explicitly during
  bootstrap and image upgrades.
- **Explicit maturity and tuning requirement (`SQLite (beta)`):** OpenFGA
  documents its SQLite datastore engine as **`SQLite (beta)`**. Deployed
  Compose configuration MUST set explicit SQLite WAL and busy-timeout URI
  parameters (for example,
  `file:/home/nonroot/openfga.db?_journal_mode=WAL&_busy_timeout=5000`) and
  explicit connection-pool bounds (`OPENFGA_DATASTORE_MAX_OPEN_CONNS`) to
  prevent SQLite lock contention under concurrent checks and rare tuple writes,
  and MUST verify stability under Pi 5 restart and concurrency tests before
  production reliance (obligation O3).
- **Estimates pending measurement on target ARM64 hardware (`O3` benchmark package):** All RAM, CPU, NVMe,
  tuple-volume, and check-latency figures in this ADR are **engineering
  estimates pending empirical benchmark measurement on disposable/staging ARM64
  or target `home-agent-pi` (Raspberry Pi 5) hardware** — they are initial sizing
  targets, not measured guarantees. A self-contained, reproducible, disposable
  ARM64 OpenFGA SQLite benchmark package matching `O3` verbatim (loading the
  canonical `services/control-plane/src/authorization/household-model.fga`
  `1.0.0` model against digest-pinned `openfga/openfga:v1.23.1` `linux/arm64`
  with `--cpus=0.5`, `--memory=256m`, WAL/`busy_timeout=5000`,
  `OPENFGA_DATASTORE_MAX_OPEN_CONNS=4`, and `OPENFGA_PLAYGROUND_ENABLED=false`)
  lives in [`scripts/benchmarks/openfga-sqlite/`](../../scripts/benchmarks/openfga-sqlite/README.md).
- **Why SQLite instead of local PostgreSQL on the Pi:**
  - **Estimated memory and process budget:** The OpenFGA Go binary with
    embedded SQLite is estimated at roughly **30–60 MiB RSS idle** (estimated
    ~80–150 MiB under burst) in a single container with initial proposed Compose
    caps of **256 MiB memory** and **0.5 CPU** (subject to calibration after
    empirical Pi 5 measurement). Running a local PostgreSQL server on the Pi
    would add an estimated ~150–400 MiB RAM, a second container lifecycle,
    tuning/vacuum/major-upgrade overhead, and would invite treating the Pi as a
    general database host contrary to ADR-0002.
  - **Estimated single-household graph scale:** A single household relationship
    graph (members, guests, services, agents, homes, areas, devices, capability
    classes, delegations) is estimated at roughly **100 to 2,000 tuples**
    (estimated < 5 MiB of raw data, < 50 MiB total NVMe footprint including WAL
    and migration tables on a 256 GB drive). Embedded SQLite on Pi 5 NVMe is
    estimated to serve live `Check` evaluations in low single-digit
    milliseconds — pending empirical p50/p99 benchmark verification on
    `home-agent-pi`.
  - **Replaceable seam:** The datastore engine is internal to the OpenFGA
    container behind its API and behind `AuthorizationPort`. A future
    multi-home deployment could swap the datastore backend without changing
    `@secure-home/contracts`, `AuthorizationPort`, or the `.fga` model.

### 3. Reconciling Pi-local storage with ADR-0002's durability rule

ADR-0002 states that the VPS PostgreSQL/TimescaleDB instance is the only
authoritative durable store for telemetry, audit history, and run evidence,
because the Pi is consumer hardware on household power with a single NVMe. This
proposed working direction preserves that rule rather than contradicting it by
distinguishing the **live operational serving store** from **durable off-Pi
custody**:

| State class | Authoritative source of truth | Runtime location | Recovery on Pi NVMe loss |
|---|---|---|---|
| **Household authorization model (`.fga`)** | **Git** (this repository, reviewed & SemVer-versioned) | Loaded as immutable model in Pi OpenFGA | Re-apply reviewed `.fga` file and record pinned `authorization_model_id` |
| **Structural topology tuples** (`home` → `area` → `device` → `entity`, `capability_class`) | **Canonical household topology config** ([`services/control-plane/src/topology/`](../../services/control-plane/src/topology/README.md), issue #30) | Synchronized into Pi OpenFGA | Deterministically re-derived from topology config |
| **Mutable principal, delegation, and guest tuples** | **Pi operational store (direct local write/revocation — zero WAN replication lag) + public-key-only `age -e -R` encrypted off-Pi backup (private key and off-storage digest custody in 1Password) + append-only tuple-change audit log on VPS** | Served locally from Pi SQLite | Restore latest verified encrypted off-Pi snapshot (decrypted off-host or with operator 1Password custody), prune expired guest tuples, complete operator review/re-application of any unshipped offline revocations, and verify model pin before marking `/ready` |

- **Zero WAN replication lag vs. non-zero end-to-end revocation latency:**
  Local tuple revocations (removing a guest or compromised agent delegation)
  commit directly to the Pi's operational OpenFGA store with **zero WAN
  replication lag** — there is no asynchronous VPS-to-Pi replication queue or
  WAN round trip delaying local revocation. This is explicitly **not** zero
  end-to-end revocation latency; end-to-end revocation remains bounded and
  non-zero across three distinct layers:
  1. **Local SQLite write/WAL commit:** the time required for OpenFGA to commit
     the tuple deletion to local WAL-mode SQLite on NVMe before subsequent
     `Check` evaluations observe it;
  2. **Already in-flight requests:** any request that already passed B5 `Check`
     milliseconds earlier (and holds an unexpired bound approval) completes or
     expires according to its own `authz_decision_exp`;
  3. **Caller access-token expiry and session teardown (L3 vs. L4 boundary):**
     deleting a relationship tuple stops new B5 `Check` approvals after commit,
     which is distinct from external Keycloak access-token expiry (token TTL)
     and active L6/L7 session or stream teardown (e.g., long-lived camera
     streams or WebSockets require explicit session teardown or periodic
     re-authorization).
- Asynchronous encrypted backups (periodic + post-mutation `fga store export`
  or paginated API tuple snapshot, encrypted on-host via public-key-only
  `age -e -R <pub.txt>` using [`deploy/pi/backup-verify.sh`](../../deploy/pi/backup-verify.sh)
  with the private decryption key and off-storage manifest/digest custody held
  in **1Password**, never on the Pi NVMe) and append-only tuple-change audit
  events are shipped off-Pi without blocking the local request path.
  *(Automated NAS backup shipping/automation remains separately deferred; it is
  not a prerequisite for accepting `U8` or this topology.)*
- **Bounded offline-revocation RPO edge case:** If a guest or compromised agent
  is revoked locally during `wan_down` or `vps_down` and the Pi NVMe suffers
  unrecoverable hardware failure before the queued encrypted backup export
  reaches the VPS, the latest VPS snapshot will predate that offline
  revocation. Disaster-recovery rebuild MUST therefore remain fail-closed and
  require explicit operator review and re-application of any offline
  revocations before marking `/ready` (obligation O6).
- If the Pi NVMe is replaced, the store rebuilds deterministically from Git +
  canonical topology + the encrypted VPS snapshot, failing closed until
  integrity, offline-revocation review, and model-pin checks pass.

### 4. Exact relationship to ADR-0009, U1, and U9

- **Decouples `wan_down` and `vps_down` from `authz_unreachable`:** Because
  the household OpenFGA runtime lives on the Pi, losing the WAN, shared edge,
  or VPS does **not** make the household PDP unreachable. In-home interactive
  humans and agents presenting locally verified, unexpired tokens continue to
  receive live authorization decisions on Path B (subject to local audit
  buffering for sensitive actions and Keycloak token TTL).
- **Does NOT close [U1](../architecture/unresolved-decisions.md#u1):**
  `authz_unreachable` remains a distinct outage mode (e.g., Pi OpenFGA
  container crashed, restarting, unhealthy, or corrupted SQLite file), and
  `idp_unreachable` still limits new token issuance after token TTL expiry.
  When the Pi OpenFGA runtime itself is unreachable, ADR-0009 applies without
  exception: **`BOUNDED` still behaves as `FAIL CLOSED`**, dangerous-direction
  actions and sensitive reads fail closed, and every refusal names
  `unavailable_dependency: "policy-decision-point"`.
- **Does NOT close [U9](../architecture/unresolved-decisions.md#u9) (issue #14):**
  No cross-request authorization decision caching is authorized by this ADR.
  Pi-local OpenFGA evaluation over internal loopback/Compose removes WAN round-
  trip latency as an excuse for premature caching. Any future caching policy
  still requires U9's own ADR with explicit per-sensitivity-class TTLs.

### 5. Declarative model rollout, version pinning, and audit correlation

- **Git-versioned declarative models:** The household authorization model lives
  in Git as a versioned `.fga` file (schema 1.1) mapped to a canonical SemVer
  `policy_model_version` (e.g. `1.0.0`). Ad-hoc live edits are prohibited;
  `OPENFGA_PLAYGROUND_ENABLED=false` is mandatory in deployed Compose
  configuration.
- **Explicit store and model pinning:** Loading an immutable `.fga` model into
  the household store produces an immutable OpenFGA ULID
  `authorization_model_id`. `services/control-plane` MUST pass both the pinned
  `store_id` and the pinned `authorization_model_id` on every OpenFGA `Check`
  request (never relying on OpenFGA's implicit "latest model" lookup) and
  maintain a 1:1 verified mapping between canonical `policy_model_version` and
  `authorization_model_id`.
- **Fail closed on version drift:** At startup and on rollout, if the configured
  `store_id` or `authorization_model_id` does not match the expected
  `policy_model_version` digest/manifest, the adapter refuses evaluation and
  returns `indeterminate` (`reason_code: "policy_model_incompatible"`,
  `unavailable_dependency: "policy-decision-point"`).
- **Vendor-neutral contract vs adapter audit correlation:**
  - `@secure-home/contracts` (`AuthorizationDecision`, bound approvals) carries
    only vendor-neutral `policy_model_version` and `decision_id` — preserving
    [`packages/contracts/src/conformance/helpers.ts`](../../packages/contracts/src/conformance/helpers.ts).
  - The B5 audit record emitted by the OpenFGA adapter joins `correlation_id`,
    `request_id`, `decision_id`, `policy_model_version`, `store_id`, and
    `authorization_model_id`, making every historical decision forensically
    reproducible against the exact Git `.fga` revision.

### 6. Target runtime and store topology diagram

```mermaid
flowchart TB
    subgraph Z0["Z0 - Public Internet"]
        REMOTE["`Remote Household Client
(Path A)`"]
    end

    subgraph VPS["VPS - Remote Host"]
        subgraph EDGE["platform-edge (another repo, L1-L5)"]
            SEGW["`Shared Edge Gateway + Audit Sidecar
(L4 audit-only today)`"]
            SEFGA["`Shared-Edge OpenFGA Runtime
Store: api_surface (coarse)
NO household tuples`"]
        end
        TSDB["`PostgreSQL / TimescaleDB
Authoritative telemetry, audit, runs`"]
        BKUP["`Encrypted Off-Pi Backup Store
Async OpenFGA exports + tuple audit`"]
    end

    subgraph PI["Raspberry Pi 5 - 8 GB RAM / 256 GB NVMe / Docker Compose"]
        LOCAL["`In-Home Client / HA Voice
(Path B - survives WAN & VPS loss)`"]
        ING["`Local Ingress (Traefik L2)
Path A & Path B converge`"]
        CP["`services/control-plane (L6/L7)
AuthorizationPort + Policy Engine + Action Gateway`"]
        HFGA["`Dedicated Household OpenFGA Container
linux/arm64 digest-pinned | SQLite (beta) on NVMe
Store: household-only | Playground DISABLED
Est. initial cap: 256 MiB RAM, 0.5 CPU (unmeasured)`"]
        HA["`Home Assistant Container
Device/state substrate only`"]
        SBX["`Agent Runner Sandbox (B4)
Untrusted - NO OpenFGA network or creds`"]
    end

    REMOTE -->|"Path A"| SEGW
    SEGW -->|"Coarse check (no payload)"| SEFGA
    SEGW -->|"Tailnet transport != authority"| ING
    LOCAL -->|"Path B (LAN / tailnet)"| ING
    ING --> CP
    CP -->|"`B5: Authenticated payload-free Check
Pinned store_id + authorization_model_id`"| HFGA
    CP -->|"Authorized + safety-approved + bound"| HA
    SBX -->|"Re-enters as full client"| ING
    SBX -.->|"NO DIRECT ACCESS"| HFGA
    SEFGA -.->|"NO SHARED RUNTIME OR STORE"| HFGA
    CP -.->|"Durable telemetry & audit (buffered if VPS down)"| TSDB
    HFGA -.->|"Async encrypted snapshot export (non-blocking)"| BKUP
```

### 7. Declarative model rollout, audit correlation, and rebuild diagram

```mermaid
flowchart LR
    GIT["`Git Repo: Household .fga Model
Canonical policy_model_version (e.g. 1.0.0)`"]
    CI["`Offline Validation (Issue #33)
Model lint + policy-scenarios
Deterministic in-memory suite`"]
    MIG["`Operator Rollout on Pi 5
openfga migrate (SQLite)
Write immutable .fga model`"]
    PIN["`Pinned Runtime Manifest
store_id + authorization_model_id
↔ policy_model_version`"]
    CHK["`control-plane AuthorizationPort
Explicit store_id + authorization_model_id
Payload-free Check (no cache until U9)`"]
    AUD["`B5 Audit & Bound Approval
correlation_id + decision_id
policy_model_version + store/model IDs`"]
    EXP["`Async Encrypted Backup to VPS
Periodic + post-mutation tuple export`"]
    REC["`Disaster Recovery Rebuild
Git .fga + Topology (#30) + Verified Encrypted VPS Tuples
(expired guests pruned, offline revocations reviewed,
fail-closed until verified)`"]

    GIT --> CI --> MIG --> PIN --> CHK --> AUD
    PIN --> EXP --> REC
    GIT --> REC
    REC --> MIG
```

---

## Alternatives considered

### Candidate summary

| Option | Runtime | Store | Storage engine | Decision |
|---|---|---|---|---|
| **Option A** | Shared VPS `platform-edge` OpenFGA | Shared `api_surface` store | VPS PostgreSQL | **Rejected** |
| **Option B** | Shared VPS `platform-edge` OpenFGA | Separate household store | VPS PostgreSQL | **Rejected** |
| **Option C** | **Dedicated Pi 5 OpenFGA** | **Dedicated household store** | **Embedded SQLite on Pi NVMe + encrypted async VPS backup** | **Proposed working direction** |
| **Option C-PG** | Dedicated Pi 5 OpenFGA | Dedicated household store | Local PostgreSQL container on Pi | **Rejected sub-variant** |
| **Option D** | VPS-authoritative OpenFGA + Pi read replica | Dedicated household store + replica | VPS PostgreSQL + Pi replica store | **Rejected** |

### Concrete resource, operational, and ADR-0009 comparison

> **Note:** All RAM, CPU, NVMe, tuple-count, and check-latency figures below
> are **engineering estimates pending empirical benchmark measurement on target
> `home-agent-pi` (Raspberry Pi 5) hardware**.

| Dimension | Option A: Shared VPS runtime + shared store | Option B: Shared VPS runtime + separate store | **Option C: Dedicated Pi 5 OpenFGA (SQLite + async VPS backup)** | Option C-PG: Dedicated Pi 5 OpenFGA (local Postgres) | Option D: VPS primary + Pi read replica |
|---|---|---|---|---|---|
| **Household-resource isolation (ADR-0008 §5)** | **Fails** — mixes `api_surface` route tuples with household devices/delegations | Passes — OpenFGA isolates stores logically | **Passes** — physical runtime, store, credentials, and lifecycle isolated | Passes | Passes |
| **Blast radius from `platform-edge`** | **Severe** — shared tuples, model, runtime, credentials, and host | High — shared runtime process, pool, upgrades, and VPS host | **Isolated** — zero runtime, credential, or upgrade coupling | Isolated | Medium — VPS primary outage blocks writes/revocations |
| **Path B latency (local household request, estimated)** | WAN round trip (est. ~20–100+ ms) | WAN round trip (est. ~20–100+ ms) | **Local loopback/Compose (est. ~1–5 ms, pending Pi 5 benchmark)** | Local Compose (est. ~2–8 ms) | Local read (est. ~2–8 ms), WAN write |
| **ADR-0009 `wan_down` impact (`interactive_human` / `agent` sensitive reads & actions)** | **All FAIL CLOSED** (WAN down = authz unreachable) | **All FAIL CLOSED** (WAN down = authz unreachable) | **Live authz continues** for valid unexpired tokens; local revocations commit directly with zero WAN replication lag | Live authz continues | Stale replica reads (revocation window = U1 risk); local revocations **blocked** |
| **ADR-0009 `vps_down` impact** | **All FAIL CLOSED** | **All FAIL CLOSED** | **Live authz continues**; audit/backups buffer locally per ADR-0009 | Live authz continues | Stale replica reads; writes/revocations blocked |
| **Revocation latency (guest / compromised agent)** | WAN-dependent; impossible during WAN outage | WAN-dependent; impossible during WAN outage | **Zero WAN replication lag** (commits locally even during WAN outage; non-zero end-to-end latency from local SQLite commit, in-flight requests, and token/session boundaries) | Zero WAN replication lag (non-zero local commit, in-flight, and token/session latency) | Replication lag = revocation window on physical access |
| **Estimated Pi 5 RAM footprint (out of 8 GB)** | 0 MiB | 0 MiB | **Est. ~30–60 MiB idle / 256 MiB initial cap (< 3.2%, pending benchmark)** | Est. ~200–450 MiB idle / 768 MiB cap (~9.6%) | Est. ~60–150 MiB + custom sync daemon |
| **Estimated Pi 5 NVMe footprint (out of 256 GB)** | 0 MiB | 0 MiB | **Est. < 50 MiB** (SQLite + WAL for est. ~100–2,000 tuples) | Est. ~300 MiB–1 GiB (PG data + WAL) | Est. ~50–200 MiB + sync journal |
| **Pi 5 additional containers** | 0 | 0 | **1** (`openfga/openfga` ARM64) | 2 (OpenFGA + PostgreSQL) | 2+ (OpenFGA + custom replicator) |
| **Backup / rebuild posture** | Handled by VPS DB | Handled by VPS DB | **Git model + topology (#30) + encrypted async VPS export** | Git + topology + PG dump to VPS | VPS DB authoritative; complex replica resync |
| **Operational complexity** | Low (but insecure) | Low initially, **high later** (forces U1 local replica/leases) | **Low-moderate** (one stateless-style Go container + SQLite file + backup job) | Moderate-high (second Postgres to operate on Pi) | **High** (custom replication protocol not native to OpenFGA) |

### Exact ADR-0009 outage impact of Option B vs Option C

Because Option B is the most plausible alternative, its exact consequence under
[`docs/architecture/degraded-mode.md`](../architecture/degraded-mode.md) must be
explicit rather than hand-waved:

| Household operation (in-home Path B, valid unexpired token) | Option B (`wan_down` OR `vps_down`) | **Option C (`wan_down` OR `vps_down`)** | **Option C (`authz_unreachable` — Pi OpenFGA down)** |
|---|---|---|---|
| Non-sensitive local read (temperature) / lights | `CONTINUE` | Live authz (`CONTINUE` if authz down) | `CONTINUE` |
| Predeclared local automation (safe direction) | `CONTINUE` | Live authz (`CONTINUE` if authz down) | `CONTINUE` |
| Life-safety (`EMERGENCY`: smoke/CO, leak shutoff, egress) | `EMERGENCY` (ungated) | `EMERGENCY` (ungated) | `EMERGENCY` (ungated) |
| Interactive human / agent: close garage, lock door, arm alarm, bounded thermostat | **Refused** (`BOUNDED` → `FAIL CLOSED`) | **Live authz succeeds** (sensitive audit buffered) | **Refused** (`BOUNDED` → `FAIL CLOSED` until U1) |
| Interactive human / agent: open garage, unlock door, disarm alarm | **Refused** (`FAIL CLOSED`) | **Live authz succeeds** (sensitive audit buffered) | **Refused** (`FAIL CLOSED`) |
| Interactive human / agent: sensitive reads (camera, presence, access history) | **Refused** (`FAIL CLOSED`) | **Live authz succeeds** (audited) | **Refused** (`FAIL CLOSED`) |
| Access grant or local revocation (guest / compromised agent) | **Refused** (`FAIL CLOSED`) | **Live write succeeds** (zero WAN replication lag; backup queued; non-zero local commit/in-flight/session latency) | **Refused** (`FAIL CLOSED`) |

Under Option B, every WAN or VPS interruption immediately disables local
cameras, presence reads, interactive lock/garage control, and local guest/agent
revocation — even for a household owner physically inside the house with a
valid token. Option C preserves live local authorization across both `wan_down`
and `vps_down` while keeping `authz_unreachable` strictly fail-closed.

### Weighted decision matrix

Weights match [ADR-0020](ADR-0020-place-runner-control-by-workload-class.md):
household security, isolation, and local availability dominate (×3); Pi
resource discipline and revocation fidelity are high-impact (×2); routine
operational convenience is real but recoverable (×1). Scores range from `−2`
(severely bad) to `+2` (strongly good).

| Dimension | W | Option A (shared VPS + store) | Option B (VPS runtime + sep. store) | **Option C (Pi OpenFGA + SQLite)** | Option C-PG (Pi OpenFGA + PG) | Option D (VPS + Pi replica) |
|---|---:|---:|---:|---:|---:|---:|
| Household-resource isolation | 3 | −2 | +1 | **+2** | +2 | +2 |
| Blast-radius separation from `platform-edge` | 3 | −2 | −1 | **+2** | +2 | +1 |
| Local Path B availability (`wan_down` / `vps_down`) | 3 | −2 | −2 | **+2** | +2 | +1 |
| ADR-0009 outage fidelity (no forced stale authority) | 3 | −2 | −2 | **+2** | +2 | −1 |
| Revocation fidelity on local path (no WAN replication lag) | 2 | −2 | −1 | **+2** | +2 | −2 |
| Pi 5 RAM / NVMe resource discipline | 2 | +2 | +2 | **+1** | −1 | 0 |
| Model rollout & audit correlation | 2 | −2 | +1 | **+2** | +2 | 0 |
| Backup & disaster-recovery durability | 1 | +2 | +2 | **+1** | +1 | +2 |
| Operational simplicity (total lifecycle) | 1 | +1 | +1 | **+1** | −1 | −2 |
| **Weighted total** | | **−25** | **−5** | **+36** | **+30** | **+5** |

### Why each rejected option loses

- **Option A (shared VPS runtime + shared store):** Disqualified immediately by
  ADR-0008 §5 and ADR-0004. Mixing coarse audit-only `api_surface` tuples with
  fine-grained household device/delegation tuples creates unacceptable blast
  radius, violates the external `platform-edge` repository boundary, and leaves
  every local Path B request WAN-dependent.
- **Option B (separate household store in VPS OpenFGA runtime):** Gives logical
  store isolation and zero Pi RAM cost, but fails on every ×3 availability and
  blast-radius criterion. It couples household authorization availability to
  both the WAN and `platform-edge`'s VPS OpenFGA process, breaks local camera/
  presence reads and interactive lock/garage control on every ISP outage, makes
  local revocation impossible during WAN loss, and contradicts ADR-0009 §5 by
  forcing U1 to introduce stale local authority later.
- **Option C-PG (dedicated Pi OpenFGA with local PostgreSQL):** Achieves the
  same security and availability wins as Option C, but pays an unnecessary
  estimated ~150–400 MiB RAM and database-administration tax on an 8 GB Pi 5
  for a graph of a few hundred tuples — and risks encouraging other Pi services
  to drift into using a local PostgreSQL instance contrary to ADR-0002.
- **Option D (VPS-authoritative household store + Pi read replica):** OpenFGA
  does not ship a native lightweight Postgres-to-Pi asynchronous tuple
  replication protocol. Building custom sync invents a distributed protocol
  (rejected on the same grounds as ADR-0020's C3), reintroduces replication lag
  as a physical-access revocation window, and still blocks local revocations
  during a WAN outage.

### Pi 5 (8 GB RAM / 256 GB NVMe) estimated resource budget check

Under Option C (combined with [ADR-0020](ADR-0020-place-runner-control-by-workload-class.md)'s
workload-class placement keeping coding runners off the Pi and
[ADR-0028](ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md)'s
Stage A Home Assistant + optional `voice-local` budget), the Pi 5 Compose
footprint leaves substantial headroom. **OpenFGA RSS, latency, and NVMe figures
below remain engineering estimates pending empirical measurement via
[`scripts/benchmarks/openfga-sqlite/`](../../scripts/benchmarks/openfga-sqlite/README.md)
(obligation O3):**

| Pi 5 workload | Estimated RSS | Target Compose cap | Notes |
|---|---:|---:|---|
| Debian 13 OS + Docker + Tailscale + Traefik L2 | est. ~500 MiB | host / est. ~256 MiB | Baseline host and local ingress |
| Home Assistant Container (`deploy/home-assistant/`, Stage A) | est. ~500–900 MiB | 2048 MiB (`2.00` CPU) | Device/state substrate ([ADR-0028](ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md)) |
| Optional local voice companions (`wyoming-whisper` + `wyoming-piper`) | est. ~550–1100 MiB burst | 1024 MiB + 512 MiB | Stage A `profiles: [voice-local]` ([ADR-0028](ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md)) |
| `services/control-plane` (NestJS/Fastify, Stage B) | est. ~150–300 MiB | 512 MiB (`1.00` CPU) | API, authorization client, policy engine, action gateway ([`deploy/pi/docker-compose.template.yml`](../../deploy/pi/docker-compose.template.yml)) |
| **Household OpenFGA (SQLite, Stage B)** | **est. ~30–60 MiB** | **256 MiB / 0.50 CPU (initial target)** | **Est. < 3.2% of 7.9 GiB usable RAM; est. < 50 MiB of 256 GB NVMe (to be verified via O3 benchmark)** |
| **Combined Stage A + Stage B container caps** | **—** | **4352 MiB (`4.25 GiB`)** | **Mechanically verified in `tests/test_home_assistant_deploy.py` to preserve `~3.65 GiB` (`>= 2 GiB` mandatory minimum) Pi 5 OS/page-cache headroom** |

---

## Consequences

### Positive

- **Zero shared-edge coupling:** `platform-edge` incidents, upgrades, or coarse
  model changes can never affect household authorization.
- **True local-first household authorization:** Path B in-home requests keep
  working with live relationship authorization during WAN, shared-edge, and VPS
  outages (while tokens remain unexpired).
- **Zero WAN replication lag on local revocations:** Revoking a guest or
  compromised agent commits directly to the local Pi store even while the WAN
  is down, eliminating VPS-to-Pi replication lag (while end-to-end revocation
  still accounts for local SQLite commit, already in-flight requests, and L3
  token/session teardown boundaries).
- **Minimal estimated Pi 5 footprint:** One digest-pinned `linux/arm64` Go
  container with embedded SQLite (estimated ~30–60 MiB idle, initial 256 MiB
  target cap pending `home-agent-pi` measurement), avoiding a second PostgreSQL
  instance on the Pi.
- **Path equivalence by construction:** Path A and Path B evaluate against the
  same Pi-local household store and pinned model version.
- **Clean audit & model governance:** Git-versioned `.fga` files, pinned
  `(store_id, authorization_model_id)`, and vendor-neutral `policy_model_version`
  correlation.
- **Removes WAN latency pressure on U9:** Local Pi-to-Pi checks (estimated
  single-digit milliseconds, pending `home-agent-pi` benchmark) eliminate WAN
  round-trip latency as an operational excuse to add unsafe authorization
  decision caches before U9 is properly analyzed.

### Negative

- **One additional container on Pi Compose + `SQLite (beta)` operational maturity:**
  Adds a digest-pinned OpenFGA container, SQLite migration step
  (`openfga migrate`), explicit WAL/busy-timeout URI parameters,
  `OPENFGA_DATASTORE_MAX_OPEN_CONNS` tuning, health probe, and resource cap to
  manage on the Pi. Because OpenFGA documents SQLite as `SQLite (beta)`,
  post-acceptance rollout must explicitly validate concurrency, restart, and
  crash-recovery behavior before production reliance.
- **Operational backup discipline required:** Because the Pi NVMe is single-host
  consumer hardware, encrypted asynchronous tuple exports to the VPS and
  periodic rebuild drills become mandatory operational hygiene.
- **Two OpenFGA runtimes across the broader workspace:** The workspace operates
  `platform-edge`'s VPS OpenFGA and the household Pi OpenFGA independently,
  requiring separate image-update tracking (an accepted trade-off for
  blast-radius isolation).
- **Multi-node horizontal scaling not supported out of the box:** SQLite is
  single-writer on one Pi. Scaling to multi-home or HA multi-node household
  clusters later would require migrating the OpenFGA datastore engine behind the
  existing API seam.

### Neutral

- **Vendor replaceability preserved:** `services/control-plane` talks only to
  `AuthorizationPort` over `@secure-home/contracts` (`policy_model_version`,
  `decision_id`). OpenFGA stays confined to the adapter layer.
- **U1 and U9 remain intentionally open:** This ADR settles *where* household
  OpenFGA runs and how its store is isolated; it does not pre-decide offline
  bounded authority for `authz_unreachable` (U1) or caching TTLs (U9).

---

## Security implications

All nine security and blast-radius invariants below are mandatory obligations
of the proposed working direction (enforced if accepted):

| # | Invariant | Enforcement mechanism |
|---|---|---|
| **S1** | **No shared runtime or store with `platform-edge`** | Separate Pi container, separate `store_id`, separate credentials. Coarse edge `api_surface` decisions are never accepted as household authorization. |
| **S2** | **Co-location on the Pi is never trust (B5 boundary)** | Even inside Pi Docker Compose, OpenFGA binds to an internal control-plane-only network with **zero published host ports**, requires authenticated client access held exclusively by `services/control-plane`, and disables its interactive playground (`OPENFGA_PLAYGROUND_ENABLED=false`). |
| **S3** | **Zero access from agent runner sandboxes (B4)** | Agent sandboxes (`services/runner-control` containers) have no network route to the OpenFGA internal network and hold no OpenFGA credentials; they re-enter only through Pi ingress (B3) as governed clients. |
| **S4** | **Payload-free B5 crossing (ADR-0008 §2)** | Only strict `AuthorizationDecisionRequest` fields (`contract_id`, `contract_version`, `principal` (`sub`, `principal_type`, `acting`), `action`, `resource`, `correlation`, optional `context_digest`, `requested_at`) cross `AuthorizationPort`. Request bodies, household state payloads, and device commands are rejected by strict Zod schema validation before reaching the adapter. |
| **S5** | **First-class `agent` type and dual `sub`/`actor` evaluation (ADR-0004)** | The household `.fga` model models `user`, `service`, and `agent` distinctly, requires both valid agent-to-actor delegation AND actor permission on the resource, and distinguishes explicit `autonomous` runs from delegated runs. |
| **S6** | **Immutable models and explicit pin verification** | Models originate only from reviewed Git `.fga` artifacts. Every `Check` specifies both `store_id` and `authorization_model_id`; any mismatch against the expected `policy_model_version` fails closed (`policy_model_incompatible`). |
| **S7** | **Fail closed on `unknown` / unreachable (ADR-0008 §7, ADR-0009)** | Any transport error, timeout, 5xx, malformed response, or SQLite lock error returns `verdict: "indeterminate"` with `unavailable_dependency: "policy-decision-point"` — never `permit`. |
| **S8** | **Privacy protection of the relationship graph in backups** | Household relationship tuples reveal occupancy structure, guest windows, and device inventory. Off-Pi exports MUST be encrypted on-host via public-key-only `age -e -R` (private key and off-storage manifest/digest custody held in **1Password**, never on the Pi NVMe), stored outside Git, and pruned of expired guest tuples during rebuild. |
| **S9** | **No decision caching until U9** | No cross-request decision cache is implemented under this ADR; every request queries live local state so subsequent `Check` calls observe committed local tuple revocations with zero cache TTL or WAN replication lag (distinct from in-flight request completion and caller token/session teardown). |

---

## Availability implications

### Behaviour across all five ADR-0009 outage modes

| Outage mode | Pi Household OpenFGA state | Practical household effect under Option C |
|---|---|---|
| **`wan_down`** | **Reachable & healthy** | Local Path B live authorization continues for unexpired tokens (including sensitive reads, interactive lock/garage actions with buffered local audit, and direct local tuple revocations with zero WAN replication lag). Degrades only once external Keycloak token TTL expires (`idp_unreachable`). |
| **`shared_edge_down`** | **Reachable & healthy** | Remote Path A fails visibly; Path B local operation and local authorization are completely unaffected. |
| **`vps_down`** | **Reachable & healthy** | Live local authorization continues. Durable audit buffers locally (sensitive actions proceed only if local audit buffering succeeds per ADR-0009); encrypted tuple backup exports queue until VPS returns. |
| **`authz_unreachable`** (Pi OpenFGA container down, timed out, or SQLite corrupt) | **Unreachable** | **Strict ADR-0009 posture unchanged:** `CONTINUE` (non-sensitive reads, lights, predeclared safe-direction automations) and `EMERGENCY` proceed; every `FAIL CLOSED` and `BOUNDED` cell refuses, emits an audit record, and names `unavailable_dependency: "policy-decision-point"`. |
| **`idp_unreachable`** (Keycloak unreachable) | **Reachable & healthy** | Existing locally verified tokens continue authorizing against Pi OpenFGA until token TTL expiry; new logins and refreshes fail visibly. |

### Residual availability risk

- **Pi single-host failure:** If the Pi itself loses power or its NVMe fails,
  the household control plane and local OpenFGA go down together. This single
  point of failure is already inherent to the local-first profile and accepted
  by [ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md) and
  [`docs/architecture/local-remote-routing.md`](../architecture/local-remote-routing.md).
  Fast deterministic recovery is provided by the Git model + topology +
  encrypted VPS backup rebuild procedure.
- **SQLite write contention / disk fullness:** Because tuple writes are rare
  (human-initiated membership, guest, or delegation changes and topology syncs),
  WAL-mode single-writer SQLite avoids read/write blocking; Compose health
  checks and disk-space monitoring ensure a full disk or locked SQLite file
  surfaces loudly as `authz_unreachable` rather than degrading silently.

---

## Implementation readiness — Issue #33

[ADR-0008](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md)
unblocked **the household authorization model's structure (types, relations,
delegation)**. Issue #33 (`Authorization: Define the household model structure
and authorization port`) cleanly separated offline deliverables (now **already
delivered on `main`**) from live runtime work that stays **strictly gated on
ADR-0026 (`U8`) acceptance**.

### Delivered offline in Issue #33 (already on `main` — zero deployed OpenFGA store, zero `openfga` npm dependency)

1. **Shared-edge gap analysis artifact (ADR-0008 obligation #4):**
   Document the concrete schema and enforcement gap between `platform-edge` @
   `b70894a8` (`user` + `api_surface { read, write }`, audit-only) and household
   authorization requirements.
2. **Declarative versioned household `.fga` model (`schema 1.1`, `policy_model_version: "1.0.0"`):**
   - Distinct principal types: `user`, `service`, `agent` (never collapsing
     agents into `user:`).
   - Canonical resource hierarchy aligned with
     [`packages/contracts/src/household/resource.ts`](../../packages/contracts/src/household/resource.ts)
     and [`services/control-plane/src/topology/README.md`](../../services/control-plane/src/topology/README.md)
     (`home`, `area`, `device`, `entity`, `capability_class`).
   - Inheritance from `home` → `area` → `device` → `entity`, plus capability-
     class scoping and explicit sensitivity tiers (`non-sensitive`,
     `household-sensitive`, `high-risk`).
   - Explicit delegation relation linking `agent` to delegating `user`
     (`acting: { kind: "delegated", sub }`), requiring **both** valid agent
     delegation AND actor permission on the target resource so an agent never
     gains authority its actor lacks.
   - Explicit autonomous evaluation (`acting: { kind: "autonomous" }`), denying
     autonomous agent runs on sensitive and high-risk resources.
   - Conditional time-bounded guest grants evaluated deterministically against
     `AuthorizationDecisionRequest.requested_at`.
3. **Contract-aligned TypeScript `HouseholdAuthorizationPort` in `services/control-plane/src/authorization/`:**
   - Delivered in
     [`household-authorization.port.ts`](../../services/control-plane/src/authorization/household-authorization.port.ts)
     alongside the issue #26 bootstrap port
     ([`authorization.port.ts`](../../services/control-plane/src/authorization/authorization.port.ts)),
     consuming `@secure-home/contracts`'s strict Zod contracts
     (`AuthorizationDecisionRequest` and `AuthorizationDecision` in
     [`packages/contracts/src/household/authorization.ts`](../../packages/contracts/src/household/authorization.ts)).
   - Validates inputs via `validateHouseholdAuthorizationRequest()` /
     `AuthorizationDecisionRequest.parse()` at the port boundary so any request
     body, household payload, device command, credential field, or prototype key
     is rejected structurally before evaluation (ADR-0008 §2).
   - Keeps `FailClosedHouseholdAuthorizationPort` (and bootstrap
     `FailClosedAuthorizationPort`) as the default fail-closed binding when no
     PDP adapter is configured, preserving
     [`services/control-plane/src/architecture.test.ts`](../../services/control-plane/src/architecture.test.ts)
     (zero `openfga` npm SDK dependency added in issue #33).
   - Emits mandatory B5 audit records carrying `correlation_id`, `decision_id`,
     `sub`, `principal_type`, `acting`, `deciding_control`, `reason_code`, and
     `policy_model_version` via `createHouseholdAuditSinkAuthorizationRecorder()`
     and `@secure-home/events` (`HouseholdAuditEventFactory`), propagating audit
     failures rather than returning an unaudited permit.
4. **Deterministic in-memory reference/mock `AuthorizationPort` adapter:**
   - Pure TypeScript offline evaluator implementing the exact household model
     semantics (area/home inheritance, dual agent+actor delegation check,
     autonomous sensitivity denial, guest expiry against `requested_at`,
     configurable `indeterminate` / unreachable fault injection) so downstream
     read/policy slices (e.g., issue #31) and scenario tests execute
     deterministically without Docker or a live OpenFGA container.
5. **Offline conformance and policy-scenario suite (`tests/policy-scenarios/` + control-plane unit tests):**
   - Agent without delegation → `deny` (`delegation_missing` / `delegation_denied`).
   - Agent with delegation whose actor lacks permission → `deny` (`actor_unauthorized`).
   - Agent with delegation + authorized actor → `permit` carrying `decision_id`
     and `policy_model_version`.
   - Autonomous agent on sensitive / high-risk action → `deny` (`autonomous_not_permitted`).
   - Area/home inheritance and guest-expiry boundary tests (`requested_at < expires_at`
     permits; `requested_at >= expires_at` denies).
   - Payload-free enforcement test: passing `body`, `payload`, or `command` into
     `AuthorizationDecisionRequest` is rejected before evaluation.
   - Fail-closed `unknown` / `indeterminate` tests: simulated PDP timeout/error
     returns `verdict: "indeterminate"`, `isPermit() === false`, names
     `unavailable_dependency: "policy-decision-point"`, and audits.

### Strictly gated (NOT authorized by Issue #33)

| Gated work | Blocked on |
|---|---|
| Adding Household OpenFGA container, SQLite volume, resource caps, and `OPENFGA_PLAYGROUND_ENABLED=false` to [`deploy/compose/`](../../deploy/compose/README.md) | Formal acceptance of **ADR-0026** (closes U8 / #13) + dedicated deployment task contract |
| Adding an OpenFGA client dependency and live `OpenFgaAuthorizationAdapter` to `services/control-plane/` (and authorized update to `services/control-plane/src/architecture.test.ts`) | Formal acceptance of **ADR-0026** (closes U8 / #13) + dedicated adapter task contract |
| Provisioning a live household store, running `openfga migrate`, pinning `(store_id, authorization_model_id)`, and configuring encrypted VPS backup export | Formal acceptance of **ADR-0026** + deployment/operations runbook |
| Any authorization decision cache or per-sensitivity TTL | **[U9](../architecture/unresolved-decisions.md#u9)** (issue #14) |
| Any `BOUNDED` offline fallback when Pi OpenFGA itself is `authz_unreachable` | **[U1](../architecture/unresolved-decisions.md#u1)** (`BOUNDED` remains `FAIL CLOSED`) |
| Live runner workload credentials and L6 signed bound-approval envelope issuance | **[U2](../architecture/unresolved-decisions.md#u2)**, **[U3](../architecture/unresolved-decisions.md#u3)**, and [`schemas/action/`](../../schemas/action/README.md) canonical digest contract |

---

## What remains unresolved

- **[U8](../architecture/unresolved-decisions.md#u8) itself, until this ADR is
  accepted.** A `Proposed` ADR resolves nothing and authorizes no deployment.
- **[U1](../architecture/unresolved-decisions.md#u1):** Bounded local authority
  for `authz_unreachable` (and extended IdP outages); `BOUNDED` continues to
  behave as `FAIL CLOSED`.
- **[U9](../architecture/unresolved-decisions.md#u9) (issue #14):** Whether any
  non-sensitive authorization decision may be cached, for how long, and how
  revocation invalidates it.
- **[U2](../architecture/unresolved-decisions.md#u2), [U3](../architecture/unresolved-decisions.md#u3),
  [U10](../architecture/unresolved-decisions.md#u10), and [U11](../architecture/unresolved-decisions.md#u11):**
  Untouched by this ADR.

---

## Acceptance criteria

This ADR may move from `Proposed` to `Accepted` when a human reviewer confirms:

1. Complete runtime, store, credential, and lifecycle isolation from
   `platform-edge`'s VPS OpenFGA instance is accepted as mandatory (Option A and
   Option B rejected).
2. A dedicated Pi 5 OpenFGA container using embedded SQLite (`SQLite (beta)`,
   initial estimated target caps `256 MiB` RAM and `0.5` CPU subject to
   empirical measurement, `OPENFGA_PLAYGROUND_ENABLED=false`, internal-only
   network, authenticated B5 client access) is accepted as the smallest
   practical topology on the 8 GB Pi 5 (Option C-PG and Option D rejected).
3. The durability split — Git `.fga` model + canonical topology (#30) +
   encrypted asynchronous VPS tuple backup + deterministic fail-closed rebuild —
   is accepted as consistent with ADR-0002, including the bounded
   offline-revocation RPO review obligation and the distinction between zero
   WAN replication lag and non-zero end-to-end revocation latency.
4. The exact ADR-0009 interaction is accepted: `wan_down` and `vps_down` no
   longer trigger `authz_unreachable`, while `authz_unreachable` remains
   strictly fail-closed and U1/U9 stay open.
5. Model pinning (`store_id` + `authorization_model_id` ↔ `policy_model_version`)
   and vendor-neutral contract boundaries are accepted.
6. The Issue #33 offline vs gated boundary is clear and contradicts no accepted
   ADR or repository contract.
7. Empirical ARM64 / Pi 5 benchmark measurements (idle/burst RSS, NVMe usage,
   p50/p95/p99 `Check` latency, and WAL concurrency/restart behavior — executed
   via the reproducible disposable benchmark harness in
   [`scripts/benchmarks/openfga-sqlite/`](../../scripts/benchmarks/openfga-sqlite/README.md))
   are accepted as a required pre-production verification item (obligation O3)
   rather than treating the ADR's sizing estimates as measured facts.

---

## Validation and follow-up obligations

| # | Obligation | Owner |
|---|---|---|
| **O1** | Preserve the delivered offline Issue #33 household `.fga` model (`1.0.0`), contract-aligned `HouseholdAuthorizationPort`, deterministic `OpenFgaReferenceAuthorizationAdapter`, and policy-scenario suite without adding an `openfga` runtime dependency prior to authorized Stage B adapter work. | Issue #33 (delivered offline; regression-guarded) |
| **O2** | **Canonical acceptance transition, projection regeneration, and structural index reconciliation (in the accepting change ONLY — never before):** (1) transition `ADR-0026` (`Proposed` → `Accepted`) with the verified owner acceptance envelope in [`governance/state.json`](../../governance/state.json) per the live [ADR-0021](ADR-0021-establish-machine-readable-governance-state.md) / [ADR-0023](ADR-0023-separate-governance-decision-dates-from-git-commit-timestamps.md) governance registry (computing `reviewedIdentity` and `transitionDigest` against live `main`, verifying via `node scripts/check-governance-state.mjs --json` and `node scripts/check-governance-history.mjs`, and never reusing the permanently expired [ADR-0024](ADR-0024-permit-one-atomic-pre-registry-governance-acceptance-bridge.md) pre-registry bridge); (2) regenerate all deterministic governance projections (`governance/STATE.md`, the generated `decision-lifecycle` region in [`docs/decisions/INDEX.md`](INDEX.md), and the generated `question-summary` + `resolution-banners` regions in [`docs/architecture/unresolved-decisions.md`](../architecture/unresolved-decisions.md)) strictly via `node scripts/render-governance-state.mjs --write` (verifying `--check` exits `0`, never hand-editing generated regions); (3) apply structural navigation updates only in [`docs/decisions/INDEX.md`](INDEX.md) (move `[ADR-0026]` from *Under review* to *Implementation decisions* and strip any `Proposed` qualifier in *Which ADRs apply*) **without** adding a `### ADR-0026 acceptance record` heading and **without** modifying any immutable pre-registry historical acceptance record section (`ADV-G54`); and (4) update non-generated architectural rationale prose in [`system-context.md`](../architecture/system-context.md), [`trust-boundaries.md`](../architecture/trust-boundaries.md), [`identity-and-authorization-flow.md`](../architecture/identity-and-authorization-flow.md), and [`degraded-mode.md`](../architecture/degraded-mode.md) without reintroducing copied governance status tables or lifecycle assertions (`ADV-G24`), keeping [`AGENTS.md`](../../AGENTS.md) and [`docs/AGENTS.md`](../AGENTS.md) as stable pointers to canonical governance. | The accepting change |
| **O3** | Define the digest-pinned `linux/arm64` Household OpenFGA Compose service in [`deploy/compose/`](../../deploy/compose/README.md) (building on [`deploy/pi/docker-compose.template.yml`](../../deploy/pi/docker-compose.template.yml)) with `OPENFGA_DATASTORE_ENGINE=sqlite` (`SQLite (beta)`), explicit WAL and busy-timeout URI parameters (`?_journal_mode=WAL&_busy_timeout=5000`), explicit `OPENFGA_DATASTORE_MAX_OPEN_CONNS` tuning, `OPENFGA_PLAYGROUND_ENABLED=false`, internal-only networking, B5 client auth, zero B4 runner reachability, and initial estimated CPU/memory limits (`0.5` CPU / `256 MiB` RAM); **before production reliance, execute the reproducible disposable ARM64 benchmark package in [`scripts/benchmarks/openfga-sqlite/`](../../scripts/benchmarks/openfga-sqlite/README.md) on disposable/staging ARM64 hardware (or explicitly operator-authorized target hardware, never unannounced on production `home-agent-pi`) to record empirical idle/burst RSS, NVMe WAL/SHM footprint, p50/p95/p99 `Check` latency, concurrent `Check` + tuple revocation latency, and clean restart persistence against the canonical `household-model.fga` (`1.0.0`), adjusting Compose caps if measured values require it.** | Post-acceptance deployment task contract |
| **O4** | Implement the live `OpenFgaAuthorizationAdapter` behind `HouseholdAuthorizationPort` with pinned `(store_id, authorization_model_id)` verification, strict `AuthorizationDecisionRequest` validation, `policy_model_version` mapping, `indeterminate` fail-closed handling, and B5 audit correlation. | Post-acceptance live-adapter task contract |
| **O5** | Add a mechanical repository/Compose check asserting: no published host port on Household OpenFGA, `OPENFGA_PLAYGROUND_ENABLED=false`, explicit resource limits, zero network attachment to B4 runner sandboxes, and zero reference to `platform-edge`'s OpenFGA endpoint/store in `services/control-plane/`. | Post-acceptance deployment task contract |
| **O6** | Author the public-key-only `age -e -R` encrypted off-Pi backup export procedure (building on [`deploy/pi/backup-verify.sh`](../../deploy/pi/backup-verify.sh), with private `age` decryption key and off-storage manifest/digest custody in **1Password**, never on the Pi NVMe) and Pi NVMe disaster-recovery rebuild runbook in [`docs/operations/`](../operations/INDEX.md), including a verified drill confirming expired guest tuples are pruned, the offline-revocation RPO operator-review checklist is completed to re-apply any unshipped `wan_down`/`vps_down` revocations, and the service stays fail-closed until model-pin verification succeeds. *(Automated NAS backup shipping remains separately deferred and does not block `U8` acceptance.)* | Post-acceptance operations task contract |
| **O7** | Execute a Pi WAN-disconnect and OpenFGA-stop drill verifying both decoupled `wan_down` live local authz and strict `authz_unreachable` fail-closed refusal naming `policy-decision-point`. | Post-acceptance operations drill (with ADR-0009 obligation #6) |
| **O8** | Resolve [U9](../architecture/unresolved-decisions.md#u9) (issue #14) before adding any authorization decision caching, and resolve [U1](../architecture/unresolved-decisions.md#u1) before implementing any `BOUNDED` offline authority fallback. | Separate future ADRs |

---

## References

- [ADR-0001](ADR-0001-adopt-security-first-architecture.md) ·
  [ADR-0002](ADR-0002-adopt-hybrid-home-deployment-profile.md) ·
  [ADR-0004](ADR-0004-treat-agents-as-clients.md) ·
  [ADR-0005](ADR-0005-separate-capability-authorization-and-safety.md) ·
  [ADR-0008](ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md) ·
  [ADR-0009](ADR-0009-define-degraded-mode-and-offline-authorization.md) ·
  [ADR-0012](ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md) ·
  [ADR-0020](ADR-0020-place-runner-control-by-workload-class.md) ·
  [ADR-0021](ADR-0021-establish-machine-readable-governance-state.md) ·
  [ADR-0023](ADR-0023-separate-governance-decision-dates-from-git-commit-timestamps.md) ·
  [ADR-0024](ADR-0024-permit-one-atomic-pre-registry-governance-acceptance-bridge.md) ·
  [ADR-0028](ADR-0028-manage-home-assistant-container-lifecycle-on-home-agent-pi.md)
- [`docs/architecture/unresolved-decisions.md#u8`](../architecture/unresolved-decisions.md#u8) ·
  [`docs/architecture/system-context.md`](../architecture/system-context.md) ·
  [`docs/architecture/trust-boundaries.md`](../architecture/trust-boundaries.md) ·
  [`docs/architecture/identity-and-authorization-flow.md`](../architecture/identity-and-authorization-flow.md) ·
  [`docs/architecture/local-remote-routing.md`](../architecture/local-remote-routing.md) ·
  [`docs/architecture/degraded-mode.md`](../architecture/degraded-mode.md)
- [`docs/operations/pi-bootstrap.md`](../operations/pi-bootstrap.md) ·
  [`docs/operations/pi-deployment-baseline.md`](../operations/pi-deployment-baseline.md) ·
  [`deploy/AGENTS.md`](../../deploy/AGENTS.md) ·
  [`deploy/compose/README.md`](../../deploy/compose/README.md) ·
  [`deploy/pi/docker-compose.template.yml`](../../deploy/pi/docker-compose.template.yml) ·
  [`deploy/pi/backup-verify.sh`](../../deploy/pi/backup-verify.sh) ·
  [`scripts/benchmarks/openfga-sqlite/README.md`](../../scripts/benchmarks/openfga-sqlite/README.md)
- [`packages/contracts/src/household/authorization.ts`](../../packages/contracts/src/household/authorization.ts) ·
  [`packages/contracts/src/household/principal.ts`](../../packages/contracts/src/household/principal.ts) ·
  [`packages/contracts/src/household/resource.ts`](../../packages/contracts/src/household/resource.ts) ·
  [`packages/contracts/src/household/degraded-mode.ts`](../../packages/contracts/src/household/degraded-mode.ts) ·
  [`packages/contracts/src/conformance/helpers.ts`](../../packages/contracts/src/conformance/helpers.ts)
- [`services/control-plane/src/authorization/household-model.fga`](../../services/control-plane/src/authorization/household-model.fga) ·
  [`services/control-plane/src/authorization/household-authorization.port.ts`](../../services/control-plane/src/authorization/household-authorization.port.ts) ·
  [`services/control-plane/src/authorization/reference-adapter.ts`](../../services/control-plane/src/authorization/reference-adapter.ts) ·
  [`services/control-plane/src/authorization/authorization.port.ts`](../../services/control-plane/src/authorization/authorization.port.ts) ·
  [`services/control-plane/src/topology/README.md`](../../services/control-plane/src/topology/README.md) ·
  [`services/control-plane/src/architecture.test.ts`](../../services/control-plane/src/architecture.test.ts) ·
  [`tests/policy-scenarios/README.md`](../../tests/policy-scenarios/README.md)
- Upstream pinned reference: `platform-edge` @ `b70894a8` (`infra/profiles/self-hosted-vps/openfga/model.fga`, `authz-audit-sidecar/app.py`)
- Issues: #13 (U8 — this decision) · #14 (U9 — caching, remains open) · #33 (household authorization model structure and port)
