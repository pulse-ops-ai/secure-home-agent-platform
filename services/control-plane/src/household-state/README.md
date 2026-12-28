# Household State Module (`src/household-state/`)

Read-only household-state boundary port, fail-closed bootstrap placeholder,
topology-backed garage-door state normalization integration, deterministic
non-hallucinating agent wording helper, and self-contained offline demonstration
(GitHub Issues #26 and #31).

> **Bootstrap posture:** Default `HouseholdStateModule` keeps
> `UnconfiguredHouseholdStateBoundary` active so control-plane startup stays
> completely offline with zero Home Assistant connections or credentials until
> [U10](../../../../docs/architecture/unresolved-decisions.md#u10) and Issue #15
> are authorized. `HouseholdStateModule.forLiveAdapter(...)` is strictly opt-in.

## Responsibilities

| File | Purpose |
|---|---|
| `household-state.port.ts` | `HouseholdStateBoundaryPort`, discriminated status & read-outcome types, and honest fail-closed `UnconfiguredHouseholdStateBoundary` bootstrap placeholder. |
| `garage-door-state.service.ts` | `GarageDoorStateService`, `TopologyBackedHouseholdStateBoundary`, narrow read-only `GarageDoorSubstrateReader` seam, canonical provenance tracking, and `formatDeterministicGarageDoorAnswer(...)`. |
| `household-state.module.ts` | Default `HouseholdStateModule` (unconfigured placeholder) plus opt-in `HouseholdStateModule.forLiveAdapter(...)` dynamic module. |
| `garage-state-demo.ts` | Self-contained offline executable demonstration booting loopback `FakeHomeAssistantServer` + `ReadOnlyHomeAssistantClient` across 12 garage-door normalization, freshness, fault, reconnect, and multi-garage disambiguation scenarios. |
| `household-state.test.ts` | Bootstrap placeholder unit tests. |
| `garage-state.test.ts` | End-to-end topology + synthetic HA integration, fail-closed wording, provenance isolation, NestJS DI wiring, and CLI demo tests. |

## Architecture and Safety Guarantees

1. **Zero duplicate abstractions:** Composes `HouseholdTopologyResolver`
   (`../topology/index.js`, Issue #30) and `ReadOnlyHomeAssistantClient`
   (`../home-assistant/index.js`, Issue #29) behind a narrow read-only
   `GarageDoorSubstrateReader` interface without importing raw Home Assistant
   WebSocket protocol internals (`src/home-assistant/protocol.ts`).
2. **Strict provider-neutral isolation:** Raw Home Assistant substrate entity
   IDs (`cover.*`, `binary_sensor.*`) are confined to the internal adapter
   lookup call and never leak into `GarageDoorStateOutcome`, `ResponseWarning`,
   `ProblemDetails`, ambiguous door candidate lists, source entity provenance,
   or deterministic agent summaries.
3. **Never hallucinate closure:** `formatDeterministicGarageDoorAnswer` sets
   `confirmedClosed: true` ONLY when `outcome === 'known'`,
   `value.position === 'closed'`, and `freshness.status === 'fresh'`. Stale
   closed readings, `open`/`opening`/`closing`/`stopped_or_partial`, `unknown`,
   `unavailable`, `ambiguous`, `topology_ambiguous`, and `not_found` all yield
   `confirmedClosed: false` with explicit non-confirmation text.
4. **Multi-sensor reconciliation safety (`v2.0.0`):** All
   `capability:garage_door` entities bound to a resolved garage-door device
   (primary cover + companion contact/reed sensors) are evaluated together.
   Physical contradictions yield `ambiguous` (`conflicting_sources`) with
   strictly physical `GarageDoorKnownPosition` candidates; missing, unknown, or
   receipt-time future-skewed companion sensors fail closed as `unknown`
   (`sensor_indeterminate`); offline companion sensors fail closed as
   `unavailable` (`device_offline`). Non-garage-door sibling entities (e.g., an
   opener courtesy light) are excluded from garage-door state reconciliation.

## Running the Offline Demonstration

After building `@secure-home/control-plane`:

```sh
pnpm --filter @secure-home/control-plane... run build
node services/control-plane/dist/household-state/garage-state-demo.js
```

Or via the package script (supports `--json` for machine-readable output):

```sh
pnpm --filter @secure-home/control-plane run demo:garage-state
node services/control-plane/dist/household-state/garage-state-demo.js --json
```

## Related

- [`services/control-plane/README.md`](../../README.md) — Control-plane service overview and verification commands
- [`services/control-plane/src/topology/README.md`](../topology/README.md) — Deterministic household topology module (Issue #30)
- [`services/control-plane/src/home-assistant/README.md`](../home-assistant/README.md) — Offline read-only Home Assistant client and normalizer (Issue #29)
- [`openspec/changes/garage-state-normalization/proposal.md`](../../../../openspec/changes/garage-state-normalization/proposal.md) — Governing OpenSpec change artifacts (Issue #31)
