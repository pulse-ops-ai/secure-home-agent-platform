# Change Proposal: garage-state-normalization

## Why

GitHub Issue #31 (*Garage-Door State Normalization & Topology Integration +
Executable Offline Demonstration*) completes the offline integration layer for
the first household vertical slice (*"Is my garage closed?"*) by composing the
deterministic household topology resolver (`services/control-plane/src/topology/`,
Issue #30) with the strictly read-only Home Assistant client and canonical
garage-door normalizer (`services/control-plane/src/home-assistant/`, Issue #29)
inside `services/control-plane/src/household-state/`, accompanied by a
self-contained offline executable demonstration proving all states, freshness
transitions, sensor fault modes, reconnect recovery, and multi-garage
disambiguation end-to-end.

## Problem

- `HouseholdTopologyResolver` (#30) and `ReadOnlyHomeAssistantClient` /
  `normalizeGarageDoorState` (#29) exist as verified standalone modules, but no
  governed household-state service in `services/control-plane/src/household-state/`
  composes them into a canonical read-only garage-door query workflow.
- Multi-sensor reconciliation in `normalizeGarageDoorState` requires compatible
  confirmation semantics for dual-sensor garage doors (`cover.*` reporting
  transitional/partial states `opening`, `closing`, or `stopped_or_partial`
  alongside a companion 2-state `binary_sensor.*` reed switch reporting `on` /
  not-closed) while continuing to fail closed on any contradiction (`off` /
  `closed`, missing sensor, `unknown`, `unavailable`, or cover-vs-cover
  disagreement).
- There is no deterministic, non-hallucinating agent wording helper translating
  normalized `GarageDoorStateOutcome` and topology resolution outcomes into safe
  answers for *"Is my garage closed?"* without ever conflating stale, partial,
  unknown, unavailable, or ambiguous results with a confirmed closed state.
- There is no opt-in `TopologyBackedHouseholdStateBoundary` /
  `HouseholdStateModule.forLiveAdapter(...)` implementation or runnable offline
  demonstration proving all Issue #31 scenarios end-to-end without live Home
  Assistant connectivity or real credentials.

## Proposed Capability

1. **Topology-Backed Garage-Door State Service (`garage-door-state.service.ts`):**
   Compose `HouseholdTopologyResolver` and a narrow read-only
   `GarageDoorSubstrateReader` seam (directly satisfied by
   `ReadOnlyHomeAssistantClient`) to resolve household references strictly
   against `capability:garage_door`, normalize bound garage-door entities into
   validated `HouseholdStateContract` / `GarageDoorStateOutcome` payloads,
   attach `@secure-home/errors` warnings and RFC 9457 `ProblemDetails`, preserve
   canonical entity provenance without leaking raw Home Assistant entity IDs,
   and produce deterministic non-hallucinating wording via
   `formatDeterministicGarageDoorAnswer`.
2. **Compatible Dual-Sensor Non-Closed Confirmation (`normalizer.ts`):**
   Refine multi-sensor reconciliation in `normalizeGarageDoorState` so a cover
   reporting `opening`, `closing`, or `stopped_or_partial` (`stopped`/`partial`
   or mid-travel `current_position`) paired with a companion `binary_sensor`
   (`device_class: "garage_door"`) reporting `on` (not-closed) reconciles to
   the exact non-closed cover position with microsecond-accurate conservative
   oldest-observation freshness, while honoring `household-state@2.0.0`
   fail-closed semantics (`ambiguous`/`conflicting_sources` for strictly
   physical conflicts, `unknown`/`sensor_indeterminate` for missing/unknown/
   receipt-skewed companions, and `unavailable`/`device_offline` for offline
   companions).
3. **Opt-In `TopologyBackedHouseholdStateBoundary` & `HouseholdStateModule.forLiveAdapter(...)`:**
   Implement `HouseholdStateBoundaryPort` while keeping
   `UnconfiguredHouseholdStateBoundary` as the default control-plane bootstrap
   provider until U10 and Issue #15 are resolved.
4. **Executable Offline Demonstration (`garage-state-demo.ts`):**
   Provide a zero-network-external, zero-real-credential executable CLI and
   importable runner exercising all 12 required garage-door scenarios against a
   loopback `FakeHomeAssistantServer` and verifying zero actuation commands,
   zero substrate ID leakage, and zero credential leakage.

## Scope

### In scope

- `services/control-plane/src/household-state/` (`garage-door-state.service.ts`,
  `garage-state-demo.ts`, `household-state.port.ts`, `household-state.module.ts`,
  `index.ts`, `garage-state.test.ts`, `README.md`).
- Surgical dual-sensor non-closed confirmation refinement and tests in
  `services/control-plane/src/home-assistant/normalizer.ts` and
  `normalizer.test.ts`.
- Minor boundary-mode union widening in
  `services/control-plane/src/health/health.types.ts`, public re-exports in
  `services/control-plane/src/index.ts`, non-`tsc` demo script in
  `services/control-plane/package.json`, and documentation updates in
  `services/control-plane/README.md`.
- Architectural isolation test coverage in
  `services/control-plane/src/architecture.test.ts`.

### Out of scope

- Live Home Assistant server connection, live credentials, or changing default
  offline control-plane bootstrap (`UnconfiguredHouseholdStateBoundary` remains
  default until U10 and Issue #15).
- Device actuation, service calls, or HTTP route exposure (Issue #35).
- Adding external npm dependencies, new workspace packages, or modifying any
  `tsconfig*.json` or `tsc` scripts.
- Resolving any open decision in `U1–U11`.

## Affected Areas

- `services/control-plane/src/household-state/**`
- `services/control-plane/src/home-assistant/normalizer.ts` and `normalizer.test.ts`
- `services/control-plane/src/health/health.types.ts`
- `services/control-plane/src/index.ts`
- `services/control-plane/src/architecture.test.ts`
- `services/control-plane/package.json`
- `services/control-plane/README.md`

## Governance

Governing accepted ADRs from [`docs/decisions/INDEX.md`](../../docs/decisions/INDEX.md):

- **ADR-0001** — security-first fail-closed boundaries.
- **ADR-0004** — Home Assistant clients and credentials confined strictly to the
  governed control-plane integration boundary.
- **ADR-0005** — strict separation between read-only state observation and any
  future authorization/safety-governed actuation path.
- **ADR-0008** — provider-neutral canonical household identity and deterministic
  resolution without model inference or fuzzy matching.
- **ADR-0009** — explicit `unavailable`, `unknown`, `ambiguous`, and orthogonal
  `stale` semantics naming unavailable dependencies without silent degradation.
- **ADR-0012** — single Zod contract authority (`@secure-home/contracts`),
  shared RFC 9457 error helpers (`@secure-home/errors`), strict inward layering,
  and zero redundant packages.
- **ADR-0022** — repository-owned Oxlint policy enforcement.

Unresolved decisions dependency declaration:

- This change depends on **none** of the open items in
  `docs/architecture/unresolved-decisions.md` (`U1–U11`; U6 and U7 are resolved,
  the rest remain open). In particular, **U10** (Home Assistant credential
  strategy) and **U11** (persistence) remain open: default control-plane startup
  retains `UnconfiguredHouseholdStateBoundary`, reads no ambient Home Assistant
  environment variables, and opens zero network connections.
- This change proposes **no ADR status change** and edits no accepted ADR.
