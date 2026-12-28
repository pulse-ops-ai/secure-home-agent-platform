# Assurance Plan: garage-state-normalization

## Purpose

Defines the invariants, state-space coverage, proof obligations, and
verification strategy proving that `garage-state-normalization` (Issue #31)
composes topology resolution and read-only Home Assistant state normalization
safely, deterministically, and without leaking substrate IDs or credentials.

---

## Risk Classification

**Risk:** `high`

### Rationale

This change sits directly on the safety-relevant *"Is my garage closed?"* read
path: a defect in topology-to-sensor mapping, dual-sensor reconciliation,
freshness handling, or deterministic answer formatting could falsely confirm a
garage door as closed when it is open, partially open, stale, disconnected,
contradictory, or ambiguous across multiple garage doors.

## Invariants

| ID | Invariant | Class |
|---|---|---|
| GS-INV-001 | `confirmedClosed` is `true` if and only if topology resolved uniquely to one garage door AND `state.outcome === 'known'` AND `state.value.position === 'closed'` AND `state.freshness.status === 'fresh'`. | security / behavior |
| GS-INV-002 | Zero duplicate normalizer, topology resolver, or Home Assistant WebSocket transport abstractions exist; `src/household-state/` accesses Home Assistant strictly through `src/home-assistant/index.ts` (never `protocol.ts`). | architecture |
| GS-INV-003 | Raw Home Assistant substrate entity IDs (`<domain>.<object_id>`) never appear in user-facing `GarageDoorStateOutcome`, `ResponseWarning`, `ProblemDetails`, `GarageDoorAmbiguousCandidate`, serialized provenance, or deterministic answer summaries. | data-integrity / trust |
| GS-INV-004 | Dual-sensor reconciliation preserves `opening`, `closing`, and `stopped_or_partial` only when every companion binary sensor confirms `on` (not-closed) and NEVER confirms `closed` on missing, contradictory, unavailable, unknown, or future-skewed companion sensors. | data-integrity / security |
| GS-INV-005 | Zero actuation commands (`call_service`, `fire_event`, `execute_script`) are built or transmitted anywhere across `src/household-state/` or the offline demonstration. | security / trust |
| GS-INV-006 | Default `HouseholdStateModule` and control-plane startup remain offline and bound to `UnconfiguredHouseholdStateBoundary` with zero new external npm dependencies or `tsconfig*.json` changes. | compatibility |

## State-Space Model

| Dimension | Values |
|---|---|
| Topology resolution | unique device (`canonical_id` / `name` / `alias`) / multi-garage `ambiguous` / `not_found` (`unknown_reference`, `area_mismatch`, `capability_mismatch`, raw substrate ID query) |
| Physical & non-physical state | `closed`, `open`, `opening`, `closing`, `stopped_or_partial` (`stopped` & partial `current_position: 45`), `unknown`, `unavailable` (device offline & adapter disconnected), `ambiguous` |
| Companion sensor state | agreeing / compatible `on` for transitional cover / contradicting (`on` vs `closed`, `off` vs partial/transitional) / missing (`null`) / unavailable / unknown / future-skewed |
| Freshness clock | within budget (`fresh`), exact boundary (`fresh`), beyond budget (`stale`), future-skewed beyond `maxFutureSkewSeconds` (`unknown` / `sensor_indeterminate`) |
| Sibling entity capabilities | `capability:garage_door` entities (included) vs non-garage-door entities like `capability:lighting` (excluded) |
| Module bootstrap mode | default `HouseholdStateModule` (`UnconfiguredHouseholdStateBoundary`) vs opt-in `HouseholdStateModule.forLiveAdapter(...)` (`TopologyBackedHouseholdStateBoundary`) |

## Decision Tables

See `design.md` § Decision Tables for the complete `Topology Resolution ×
Normalized State × Freshness × Deterministic Answer` matrix. Every undecidable,
conflicting, stale, or unavailable state maps to `confirmedClosed: false`.

## Cross-Requirement Interactions

- **Dual-Sensor Reconciliation + Orthogonal Freshness:** When a fresh `opening`
  cover pairs with a stale `on` contact sensor, conservative oldest-observation
  freshness still produces `freshness.status: "stale"` and emits a
  `freshness.stale` warning.
- **Topology Ambiguity + Provider-Neutral Isolation:** `TopologyAmbiguousResult`
  contains `substrate_entity_id` internally; projecting through
  `GarageDoorStateService` strips it so multi-garage disambiguation prompts
  surface only canonical IDs (`door:garage-left`, `door:garage-right`).
- **Disconnect/Reconnect + Historical Timestamps:** Dropping the adapter
  connection immediately returns `unavailable` with `confirmedClosed: false`
  even though prior `closed` timestamps remain in `last_known_observed_at`, and
  automatically recovers to fresh `known` `closed` after reconnect.

## Proof Obligations

| Invariant | Proof Class | Verification Target |
|---|---|---|
| GS-INV-001 (never confirm non-fresh-closed) | exhaustive deterministic unit + integration tests | `services/control-plane/src/household-state/garage-state.test.ts` |
| GS-INV-002 (no duplicate abstractions / protocol boundary) | architecture static scan + unit tests | `services/control-plane/src/architecture.test.ts` |
| GS-INV-003 (zero substrate ID leakage) | adversarial assertion across every serialized outcome + CLI output | `services/control-plane/src/household-state/garage-state.test.ts` |
| GS-INV-004 (dual-sensor safety & future skew) | deterministic boundary + synthetic HA integration tests | `services/control-plane/src/home-assistant/normalizer.test.ts`, `garage-state.test.ts` |
| GS-INV-005 (zero actuation frames) | wire-frame capture on `FakeHomeAssistantServer` + static scan | `garage-state.test.ts`, `garage-state-demo.ts`, `architecture.test.ts` |
| GS-INV-006 (default unconfigured boot & TS7 compatibility) | NestJS DI tests + workspace/import/scaffold/TS7 pytest gates | `garage-state.test.ts`, `app.test.ts`, repository validation suite |

## Property Tests

`not_applicable` — the 7-state garage-door domain, binary companion sensor
domain, topology resolution outcome enum, and freshness states form small finite
enumerations covered exhaustively by deterministic unit, hostile, and real
loopback WebSocket integration tests.

## Hostile Corpus

- Raw substrate entity ID submitted as user query (`"cover.main_garage_door"`).
- Non-garage-door device queried through garage-door service (`"front lock"`).
- Ambiguous alias across two garage doors (`"garage door"` in multi-garage
  topology).
- Missing companion contact sensor alongside `closed` cover.
- Contradictory cover `closed` vs contact `on`, and partial cover (`45`) vs
  contact `off`.
- Future-dated sensor timestamp (`+10 minutes` ahead of `now`).
- Abrupt WebSocket server drop during active session.
- Unsupported `resourceType` (`"lock"`) passed to `readEntityState`.

## Mutation Targets

Removing the `confirmedClosed` freshness check, dropping the `substrate_entity_id`
strip on ambiguous candidates, allowing `binary_sensor` `off` to reconcile with
`opening`/`stopped_or_partial`, or changing default `HouseholdStateModule` away
from `UnconfiguredHouseholdStateBoundary` must immediately fail Vitest suites.

## Traceability Plan

| Requirement | Landing | Task IDs | Proving Test |
|---|---|---|---|
| Topology-Backed Read-Only Garage-Door Resolution and Normalization | PR-1 | T1, T2, T4 | `garage-state.test.ts` |
| Dual-Sensor Transitional and Partial Confirmation With Fail-Closed Contradictions | PR-1 | T1, T4 | `normalizer.test.ts`, `garage-state.test.ts` |
| Deterministic Non-Hallucinating Agent Wording | PR-1 | T2, T4 | `garage-state.test.ts` |
| Opt-In Boundary Wiring Preserving Unconfigured Offline Bootstrap | PR-1 | T2, T4 | `garage-state.test.ts`, `app.test.ts`, `architecture.test.ts` |
| Self-Contained Executable Offline Demonstration | PR-1 | T3, T4, T5 | `garage-state.test.ts`, direct CLI execution |

## Landing Plan

- Single atomic PR (`PR-1`, branch `feat/garage-state-normalization`) building
  directly on approved PR #159 (`src/topology/`) and PR #160
  (`src/home-assistant/`).
- Authority posture: **inert at default boot** — `UnconfiguredHouseholdStateBoundary`
  remains the default control-plane provider until U10 / Issue #15.

## Review Plan

- Clean-`dist/` workspace build, Oxlint, TS7 typecheck, Vitest suites across
  `contracts`, `errors`, `logging`, and `control-plane`.
- Direct execution of built `dist/household-state/garage-state-demo.js` (human
  and `--json` modes).
- Repository gates: `deps:check`, `format:check`, `check:workspace`,
  `check:imports`, `validate-scaffold.sh`, `scan-secrets.sh`, TS7 pytest suite,
  and strict OpenSpec validation.

## Rollout and Rollback

`not_applicable` — offline integration library and opt-in NestJS dynamic module
not activated by default boot; rollback is reverting the branch commit.

## Assurance Completeness

- Unresolved state-model questions: none for Issue #31 scope.
- Requirements lacking proof: none.
- Scenarios intentionally deferred: live HA activation (U10 / Issue #15), HTTP
  route & authz/audit enforcement (Issue #35).
- Design assumptions requiring human confirmation: none; U10 and U11 remain open.
