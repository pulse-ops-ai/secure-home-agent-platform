# System Context

Who and what participates, where each part physically lives, and what depends on
what. Governed by
[ADR-0002](../decisions/ADR-0002-adopt-hybrid-home-deployment-profile.md).

> **Status: none of this is deployed.** This describes the target topology. See
> [`INDEX.md`](INDEX.md).

## Diagram

```mermaid
flowchart TB
    subgraph Z0["Z0 · Public internet"]
        BROWSER["Browser / mobile<br/>(remote household member)"]
        CLOUDLLM["Cloud model provider<br/><i>routing class R3 · optional</i>"]
    end

    subgraph EDGE["Shared platform edge · L1–L5 · another repository"]
        SEDGE["platform-edge<br/>gateway + coarse authorization<br/><i>audit-only today</i>"]
    end

    subgraph IDP["Identity · external"]
        KC["Keycloak<br/>users · services · agents"]
    end

    subgraph TAILNET["Tailnet · private connectivity, never authority"]
        subgraph PI["Raspberry Pi 5 · Debian 13 ARM64 · household control plane"]
            IN["Local ingress<br/>Traefik · L2"]
            BFF["L6 · orchestrator / BFF<br/><i>envelope issuer — service TBD</i>"]
            API["pi-api · L7<br/>household read + command surface"]
            POL["policy-engine · L7<br/>deterministic safety policy"]
            ACT["action-gateway · L7<br/>sole Home Assistant credential holder"]
            AUTO["automation-service · L7<br/>persisted automations"]
            RCH["runner-control · household deployment<br/>runner substrate"]
            SBXH["Household runner sandbox<br/><i>untrusted · re-enters as a client</i>"]
            HA["Home Assistant Container<br/>device/state substrate"]
        end

        subgraph COD["Coding-execution substrate · never the Pi, never the DB host<br/><i>workstation-class host initially; local or qualified remote/cloud substrate · ADR-0020</i>"]
            RCC["coding harness / control<br/><i>coding runner-control deployment or<br/>qualified external harness</i>"]
            SBXC["Coding runner sandbox<br/><i>untrusted · no household-service egress</i>"]
        end

        subgraph VPS["VPS"]
            TS["PostgreSQL / TimescaleDB<br/>durable telemetry · audit · runs"]
            FGA["OpenFGA<br/>policy decision point<br/><i>topology unresolved</i>"]
        end

        EXX["Exxact GPU workstation<br/><i>routing class R2 · may be off</i>"]
        OPS["Operator devices"]
    end

    subgraph HOME["Household devices"]
        VOICE["Home Assistant Voice"]
        DEV["Lights · HVAC · locks · garage<br/>alarm · smoke/CO · leak sensors"]
    end

    GW["Gridwise<br/>energy intelligence · upstream product"]

    BROWSER -->|"remote path A"| SEDGE
    SEDGE -->|tailnet transport| IN
    OPS -->|tailnet| IN
    VOICE -->|"local path B"| IN

    IN --> BFF
    BFF --> API
    API --> POL
    POL --> ACT
    ACT --> HA
    HA --> DEV
    DEV -.->|state| HA

    BFF -.->|"authorize (no payload)"| FGA
    SEDGE -.->|"coarse authorize"| FGA
    BROWSER -.->|authenticate| KC
    BFF -.->|verify tokens| KC

    AUTO --> RCH
    RCH --> SBXH
    SBXH -->|"re-enters as a client"| IN
    SBXH -.->|"R2 inference"| EXX
    SBXH -.->|"R3 inference · only if profile permits"| CLOUDLLM

    RCC --> SBXC
    SBXC -->|"R3 inference · source control — all a coding profile grants"| CLOUDLLM
    COD -.->|"host-level tailnet reach · no authority · crosses B3"| IN

    API -.->|telemetry · audit · runs| TS
    API -.->|"energy semantics + signals"| GW

    classDef untrusted fill:#ffe9e9,stroke:#b23,stroke-width:2px
    classDef local fill:#e8f4ff,stroke:#26c,stroke-width:1px
    classDef external fill:#f2f2f2,stroke:#888,stroke-dasharray:4 3
    class SBXH,SBXC untrusted
    class IN,BFF,API,POL,ACT,AUTO,RCH,RCC,HA local
    class SEDGE,KC,CLOUDLLM,GW,EXX external
```

## Participants

### People

| Actor | Reaches the system via | Notes |
|---|---|---|
| **Household member (at home)** | local path — LAN or tailnet → Pi ingress | Must work with the WAN down |
| **Household member (remote)** | shared platform edge → tailnet → Pi | Depends on WAN and shared edge |
| **Household guest** | same as member, narrower authorization scope | Scope is time-bounded |
| **Operator / administrator** | tailnet to the Pi | Tailnet is a network path, not an authorization |

### Interfaces

| Interface | Path | Availability |
|---|---|---|
| **Browser / web application** | Next.js app, Keycloak authentication, BFF over the tailnet | Local path when in-home; remote path otherwise |
| **Home Assistant Voice** | in-home, local path only | Must work offline |

### Compute and control

| Component | Location | Role |
|---|---|---|
| **Raspberry Pi 5** (8 GB, 256 GB NVMe, Debian 13 ARM64, Docker Compose) | in the house | Household control plane. Owns L6 and L7, and the **household** `runner-control` deployment and its execution substrate. Permanently — this is the part that does not move. |
| **Home Assistant Container** | on the Pi (**not yet installed**) | Device and state substrate. **Not** an authorization boundary and **not** a policy engine. |
| **Shared platform edge** (`platform-edge`) | remote | Shared L1–L5 for the **remote path only**. Its L4 is audit-only today. |
| **Keycloak** | external, operated elsewhere | L3 identity for users, services, and agents. Consumed, not run here. |
| **OpenFGA** | topology unresolved | Policy decision point for relationship questions. **Never a request proxy.** |
| **PostgreSQL / TimescaleDB** | VPS | The only authoritative datastore. **No authoritative database is local to the Pi.** |
| **Coding-execution substrate** | off the Pi and off the database host (workstation-class tailnet host initially; operationally selectable local or future empirically qualified remote/cloud substrate) | Runs the **coding** execution path with substrate-owned enforcement — either a co-located coding `runner-control` deployment or an empirically qualified external coding harness and sandbox substrate ([ADR-0020](../decisions/ADR-0020-place-runner-control-by-workload-class.md)). Holds no Home Assistant credential, no device authority, and no database connection; coding sandboxes hold zero household-service egress. **May be unavailable** — coding runs are not household-critical. |
| **Exxact GPU workstation** | on the tailnet | Optional heavy private inference (R2). **May be powered off.** May serve as an initial owner-controlled coding-execution host alongside a developer workstation; the R2 inference and coding-execution roles are separate and may live on different machines. |
| **Cloud model provider** | public internet | Optional (R3). Only when a profile explicitly permits it. |
| **Tailscale tailnet** | spans Pi, VPS, workstation, operators | Private connectivity. **Never identity, never authorization.** |
| **Gridwise** | existing product | Upstream energy intelligence. This repository consumes it and does not reimplement it. |

### Devices

Lights, HVAC and thermostats, door locks, garage doors, alarm system,
smoke/CO detectors, leak sensors, cameras. Reachable **only** through Home
Assistant, and Home Assistant is reachable **only** through the action-mediation
service ([ADR-0004](../decisions/ADR-0004-treat-agents-as-clients.md)).

## Dependency posture

What household operation **must not** depend on:

- the WAN,
- the shared platform edge,
- the Exxact workstation,
- the coding-execution host or external coding substrate,
- any cloud model provider,
- durable writes to the VPS completing.

What it **does** depend on:

- the Pi being up,
- Home Assistant being up,
- local deterministic policy evaluation,
- a local authorization answer for anything sensitive — **the unresolved
  problem**, see
  [`unresolved-decisions.md`](unresolved-decisions.md) and
  [ADR-0009](../decisions/ADR-0009-define-degraded-mode-and-offline-authorization.md).

## The Gridwise relationship

Gridwise already provides energy intelligence: tariff modelling, consumption
analysis, and cost signals. This repository is **not** an energy product and
does not reimplement any of it.

- Gridwise is an **upstream source**, consumed through its own interface.
- Gridwise **semantics** — what a tariff structure means, what a metric
  represents — are knowledge-bundle content
  ([ADR-0010](../decisions/ADR-0010-use-okf-for-portable-knowledge-only.md),
  [`knowledge/household/energy-semantics/`](../../knowledge/household/energy-semantics/)).
- Gridwise **signals** may inform a household decision (for example, pre-cooling
  ahead of a peak window). They never bypass authorization or safety policy: a
  price signal is an input, not an authority.

## What this repository owns

**Owns:** L6 and L7 for both paths, the runner substrate — household
`runner-control` permanently on the Pi, and the off-Pi, off-B7 coding execution
contract and substrate boundary
([ADR-0020](../decisions/ADR-0020-place-runner-control-by-workload-class.md),
realized via a co-located coding deployment or an empirically qualified external
coding harness and sandbox substrate) — execution profiles, household
authorization modelling, deterministic safety policy, action mediation,
automations, audit and verification, knowledge bundles, deployment assets.

**Consumes:** Keycloak (identity), the shared platform edge (remote L1–L5),
OpenFGA (decision point), TimescaleDB (durable data), Gridwise (energy
intelligence), Home Assistant (device substrate), Tailscale (connectivity).

**Does not own:** anything in `platform-edge` or
`security-first-platform-architecture`. Those are pinned references; changes go
there, not here.
