# Design: garage-state-normalization

## Context

This design implements GitHub Issue #31 (*Garage-Door State Normalization &
Topology Integration + Executable Offline Demonstration*) inside
`services/control-plane/src/household-state/` by composing the approved
deterministic household topology module (`src/topology/`, Issue #30) and the
approved offline read-only Home Assistant client and normalizer
(`src/home-assistant/`, Issue #29).

## Goals

- Compose `HouseholdTopologyResolver` and `ReadOnlyHomeAssistantClient` with
  zero duplicate resolution, normalization, or WebSocket transport abstractions.
- Preserve strict architectural isolation: `src/household-state/` imports only
  from `../home-assistant/index.js` (never `../home-assistant/protocol.js`) and
  never constructs raw WebSockets or actuation frames.
- Prevent raw Home Assistant entity IDs (`cover.*`, `binary_sensor.*`) from
  leaking into canonical contracts, warnings, `ProblemDetails`, ambiguous
  candidate lists, internal serialized provenance, or deterministic agent
  summaries.
- Deliver a deterministic, non-hallucinating `formatDeterministicGarageDoorAnswer`
  helper and a self-contained offline executable demonstration covering all 12
  Issue #31 scenarios cleanly in under 2 seconds.
- Preserve default offline `UnconfiguredHouseholdStateBoundary` startup, zero
  new external dependencies, and the frozen TS7 compiler surface.

## Non-Goals

- Auto-wiring live Home Assistant connections at default control-plane boot
  (gated on U10 and Issue #15).
- Adding actuation capabilities or HTTP API routes (Issue #35).
- Creating new workspace packages or modifying `tsconfig*.json` / `tsc` scripts.

## Proposed Architecture

```text
services/control-plane/src/household-state/
  ├── household-state.port.ts        HouseholdStateBoundaryPort, status & outcome
  │                                  discriminated unions, UnconfiguredHouseholdStateBoundary
  ├── garage-door-state.service.ts   GarageDoorSubstrateReader seam, GarageDoorStateService,
  │                                  TopologyBackedHouseholdStateBoundary, canonical provenance,
  │                                  formatDeterministicGarageDoorAnswer
  ├── household-state.module.ts      Default HouseholdStateModule (unconfigured placeholder)
  │                                  + opt-in HouseholdStateModule.forLiveAdapter(...)
  ├── garage-state-demo.ts           Self-contained offline 12-scenario demo runner + CLI
  ├── household-state.test.ts        Unconfigured placeholder tests
  ├── garage-state.test.ts           Comprehensive integration, wording, DI, & CLI tests
  ├── index.ts                       Public household-state barrel exports
  └── README.md                      Module architecture & offline demo instructions
```

### Trust and Authority Boundaries

- **Read-Only Substrate Seam (`GarageDoorSubstrateReader`):** Narrow interface
  (`getHealth`, `getCachedState`, `readGarageDoorState`) directly satisfied by
  `ReadOnlyHomeAssistantClient` without exposing any WebSocket or protocol
  internals to `src/household-state/`.
- **Provider-Neutral Output Boundary:** `TopologyResolutionCandidate` carries
  `substrate_entity_id` internally for adapter use; `GarageDoorStateService`
  explicitly projects candidates into `GarageDoorAmbiguousCandidate` (dropping
  `substrate_entity_id`), sanitizes substrate-shaped raw queries in `not_found`
  details, and constructs `GarageDoorInternalProvenance` using canonical
  platform entity IDs (`entity:*`) only.
- **No `console.*` in Production Source:** `garage-state-demo.ts` uses
  `process.stdout.write` / `process.stderr.write` and guards CLI execution via
  `isDirectCliInvocation()` so importing `runGarageStateOfflineDemo` never
  triggers side effects or violates `architecture.test.ts`.

## Decisions

### D1: Single-source dual-sensor non-closed confirmation in `normalizer.ts`

- **Decision:** Add `sourceKind: 'cover' | 'binary_sensor'` to internal
  `SingleReadingClassification` in `src/home-assistant/normalizer.ts` so a
  `cover.*` reporting `opening`, `closing`, or `stopped_or_partial` paired with
  a companion `binary_sensor.*` (`device_class: "garage_door"`) reporting `on`
  (not-closed) reconciles to the exact non-closed cover position with
  conservative oldest-observation freshness.
- **Rationale:** Real dual-sensor garage doors (`SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY`)
  pair a multi-state opener cover with a 2-state reed/contact binary sensor that
  can only emit `off` (`closed`) or `on` (not-closed). Refining `normalizer.ts`
  directly avoids duplicating normalization logic in `household-state/`, while
  honoring `household-state@2.0.0` truth semantics: physical contradictions
  (`off` + transitional/partial, `on` + `closed`, or two disagreeing covers)
  fail closed as `ambiguous` (`conflicting_sources`, strictly physical
  `GarageDoorKnownPosition` candidates only), missing/unknown/future-skewed
  companion sensors fail closed as `unknown` (`sensor_indeterminate`), and
  offline companion sensors fail closed as `unavailable` (`device_offline`).

### D2: Capability-filtered secondary entity collection

- **Decision:** When a garage-door device resolves, collect
  `[resolved.entity, ...resolved.secondary_entities.filter(e => e.capability_class === 'capability:garage_door')]`.
- **Rationale:** Ensures every garage-door sensor bound to the device participates
  in multi-sensor safety reconciliation while preventing unrelated sibling
  entities (such as an opener courtesy light) from poisoning state readings.

### D3: Opt-in `HouseholdStateModule.forLiveAdapter(...)`

- **Decision:** Keep default `HouseholdStateModule` bound to
  `UnconfiguredHouseholdStateBoundary` and provide static
  `HouseholdStateModule.forLiveAdapter(options)` for explicit caller wiring.
- **Rationale:** Preserves U10 offline startup posture and all existing
  control-plane tests while enabling NestJS DI composition for vertical-slice
  integration and tests.

## Decision Tables

### Topology Resolution × Normalized State × Deterministic Answer

| Topology Outcome | Normalized State | Freshness | `confirmedClosed` | `answer.status` | Warning / Problem |
|---|---|---|---|---|---|
| `resolved` | `known` (`closed`) | `fresh` | `true` | `confirmed_closed` | none |
| `resolved` | `known` (`closed`) | `stale` | `false` | `stale_closed_unconfirmed` | `freshness.stale` / optional `state.stale` |
| `resolved` | `known` (`open` / `opening` / `closing` / `stopped_or_partial`) | `fresh` | `false` | `not_closed` | none |
| `resolved` | `known` (`open` / `opening` / `closing` / `stopped_or_partial`) | `stale` | `false` | `not_closed` | `freshness.stale` / optional `state.stale` |
| `resolved` | `unknown` | — | `false` | `unknown` | `state.unknown` |
| `resolved` | `unavailable` | — | `false` | `unavailable` | `state.unavailable` (names dependency) |
| `resolved` | `ambiguous` | — | `false` | `ambiguous` | `state.ambiguous` |
| `ambiguous` | — | — | `false` | `topology_ambiguous` | `state.ambiguous` / `validation.invalid_input` |
| `not_found` | — | — | `false` | `not_found` | `resource.not_found` |

## Deferred Behavior

- Live Home Assistant connection provisioning at control-plane boot -> gated on
  U10 and Issue #15.
- HTTP API route and authorization/audit enforcement on `GetGarageDoorState` ->
  Issue #35.
- Non-garage-door household resource domain normalizers -> subsequent vertical
  slices.
