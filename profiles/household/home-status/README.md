# profiles/household/home-status/

Versioned, read-only execution profile for the offline deterministic
**home-status** household agent (`@secure-home/agent-home-status`, GitHub
Issue #37).

> **Offline Conformance Profile — Not Live Sandbox Qualification:**
> `v1.0.0.json` validates strictly against `ExecutionProfile` v1.0.0
> (`@secure-home/contracts`) and governs offline deterministic conformance and
> in-process loopback integration tests. Its `runtime.image_digest`
> (`sha256:0000000000000000000000000000000000000000000000000000000000000037`)
> is an **offline conformance placeholder**, NOT a live sandbox container image.
> Live sandboxed execution remains open and gated on **L9 / #57** (container
> runtime / sandbox launcher), **U2 / #7** (credential custody), and **U4 / #9**
> (runtime topology / isolation). None of `U1-U11` are resolved here.

## Profile inventory

| File | Identity | Version | Routing class | Capability grant |
| --- | --- | --- | --- | --- |
| [`v1.0.0.json`](v1.0.0.json) | `household-home-status` | `1.0.0` | `R0` (local deterministic, zero model egress) | `garage.getDoorState` (`household.garage.read`) ONLY (immutable baseline) |
| [`v1.1.0.json`](v1.1.0.json) | `household-home-status` | `1.1.0` | `R0` (local deterministic, zero model egress) | `garage.getDoorState` (`household.garage.read`) + `energy.getSolarGeneration` (`household.energy.solar.read`) |

## Why each grant is present

- **`identity`**: `household-home-status@1.0.0` — explicit immutable version
  pinning (ADR-0006); future widening requires a new reviewed version, never
  mutating `v1.0.0.json`.
- **`execution`**: `routing_class: "R0"`, `model_route: "none"`,
  `fallback: "refuse"` — deterministic local execution with zero LLM/model
  egress and no implicit escalation to `R1`/`R2`/`R3` (ADR-0007).
- **`capability.tools`**: `["garage.getDoorState"]` — grants strictly the single
  approved read-only operation declared by `@secure-home/agent-sdk`
  (`household.garage.read`, `sideEffect: "read-only"`, `mcp.eligible: false`).
- **`principal`**: `{ "sub": "agent:home-status", "actor_required": true }` —
  explicit agent principal identity distinct from `runtime.adapter`
  (`offline-deterministic-home-status`) and requiring a delegating human actor
  on every run (ADR-0004).
- **`knowledge`**: `{ "selection": "home-status-default" }` — named knowledge
  set reference only. Structurally incapable of granting any tool, mount,
  network destination, credential, or authorization (ADR-0010).
- **`limits`**: tight Pi-safe deterministic ceilings (`15s` wall clock, `0.5`
  CPU cores, `64 MiB` memory, `16` PIDs, `64 KiB` output).
- **`evidence`**: `"evidence-bundle@2.0.0"` — binds runs to the canonical
  v2.0.0 evidence contract.

## What this profile deliberately omits

- **Zero actuation capabilities** — no garage open/close/toggle, no battery export/discharge/reserve/mode controls, no lock
  unlock/lock, no alarm arm/disarm, no Home Assistant service calls.
- **Zero excluded household or energy reads** — no cameras, locks, alarms, presence
  tracking, access/audit history, household load (`home_w`), circuit history, or personal utility data.
- **Zero filesystem mounts or writes** (`mounts: []`).
- **Zero external network egress** (`network.default: "deny"`,
  `granted_destinations: []`).
- **Zero embedded or static credentials** (`credentials: []`).

## Governed by

[`../README.md`](../README.md) → [`../../AGENTS.md`](../../AGENTS.md) · ADRs
[0003](../../../docs/decisions/ADR-0003-use-framework-neutral-runner-profiles.md),
[0004](../../../docs/decisions/ADR-0004-treat-agents-as-clients.md),
[0005](../../../docs/decisions/ADR-0005-separate-capability-authorization-and-safety.md),
[0006](../../../docs/decisions/ADR-0006-separate-agent-implementation-profile-run-and-automation.md),
[0007](../../../docs/decisions/ADR-0007-route-local-remote-and-cloud-execution-explicitly.md),
[0010](../../../docs/decisions/ADR-0010-use-okf-for-portable-knowledge-only.md)

## Validation

```sh
pnpm --filter @secure-home/agent-home-status run test
bash scripts/validate-scaffold.sh
```
