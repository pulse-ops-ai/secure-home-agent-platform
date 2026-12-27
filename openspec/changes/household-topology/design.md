# Design: household-topology

## Context

This design implements GitHub issue #30 (Household Topology — canonical homes,
areas, devices, entities, capabilities, sensitivity, aliases, deterministic
resolution, and registry drift detection) inside `@secure-home/control-plane`
under accepted ADRs 0001, 0003, 0005, 0008, 0012, and 0022.

## Goals

- Provide a strict, provider-neutral canonical household topology schema built
  directly on `@secure-home/contracts` primitives (`PlatformResourceId`,
  `ResourceSensitivity`, `HouseholdResourceRef`).
- Reject credentials, live device state, prototype-pollution keys, sensitivity
  downgrades, and referential integrity violations deterministically at parse
  time.
- Resolve human-readable aliases, names, and canonical IDs deterministically
  using exact normalized lookup and `Map`-backed indexes with explicit ambiguity
  reporting.
- Detect Home Assistant / device-substrate registry drift purely offline against
  immutable snapshots without mutating topology configuration.
- Preserve existing workspace package/tsconfig freeze (`tests/test_ts7_language_compatibility.py`)
  and existing control-plane startup and tests untouched.

## Non-Goals

- Creating a new workspace package or adding new `tsconfig*.json` files.
- Implementing live Home Assistant WebSocket/REST clients or credentials (`U10`).
- Persisting topology or drift history to a database (`U11`).
- Fuzzy, edit-distance, phonetic, or LLM-based entity matching.
- Modifying default control-plane HTTP startup (`app.module.ts`, `bootstrap.ts`).

## Proposed Architecture

```text
services/control-plane/src/topology/
  ├── schema.ts        Zod schemas, raw security walker, sensitivity floors,
  │                    referential integrity, deep freeze, HouseholdResourceRef projection
  ├── resolver.ts      Map-backed HouseholdTopologyIndex, exact normalized lookup,
  │                    deterministic entity precedence, explicit ambiguity, RFC 9457 projection
  ├── drift.ts         Offline SubstrateRegistrySnapshot parser & detectTopologyDrift()
  ├── fixtures.ts      Synthetic single-garage, multi-garage, and clean/drifted snapshots
  ├── index.ts         Bounded barrel exports
  ├── README.md        Module documentation
  ├── topology.test.ts Schema, hygiene, sensitivity, referential integrity, projection tests
  ├── resolver.test.ts Resolution, ambiguity, precedence, zero-fuzzy, prototype-safety tests
  └── drift.test.ts    Clean, drifted, warning-only, ordering determinism, immutability tests
```

## Decisions

### D1: Co-locate topology inside `services/control-plane/src/topology/`

- **Decision:** Implement household topology as a dedicated module inside
  `services/control-plane/src/topology/` rather than creating a new package
  under `packages/`.
- **Rationale:** Satisfies `packages/README.md` ("keep it in that consumer until
  a second one exists") and preserves the frozen `tsconfig*.json` and `tsc`
  script inventory verified by `tests/test_ts7_language_compatibility.py`.
- **Alternatives considered:** Adding `packages/household-topology` (rejected:
  only one consumer exists and it would break the frozen TS7 config inventory).

### D2: Consume `@secure-home/contracts` and `@secure-home/errors` inward

- **Decision:** Add `"@secure-home/contracts": "workspace:*"` (layer 1) and
  `"@secure-home/errors": "workspace:*"` (layer 2) to
  `services/control-plane/package.json`, update `scripts.deps` to build them in
  topological order, and narrowly admit `services/control-plane` in C-EX-004
  (`packages/contracts/src/conformance/inertness.test.ts`).
- **Rationale:** Reuses single-source canonical contracts (`PlatformResourceId`,
  `ResourceSensitivity`, `HouseholdResourceRef`) and RFC 9457 `ProblemDetails`
  builders without adding any external npm dependency.

### D3: Pre-Zod raw security inspection + post-Zod graph validation

- **Decision:** Run a cycle-safe recursive raw-object walker (`inspectRawValue`)
  before Zod parsing to detect prototype keys (`__proto__`, `constructor`,
  `prototype`), credential fields/values, and live-state fields with dedicated
  error codes and zero secret echoing; then validate strict Zod shapes; then
  validate referential integrity, uniqueness, and mandatory sensitivity floors.
- **Rationale:** Generic `unrecognized_keys` errors alone cannot distinguish
  accidental typos from forbidden credential/live-state smuggling or prototype
  pollution, nor guarantee credential values are never echoed.

### D4: Prototype-safe `Map` indexes and exact normalized resolution

- **Decision:** Index homes, areas, devices, and entities exclusively in `Map`
  instances keyed by `trim + collapse ASCII whitespace + lowercase`, with
  explicit precedence (entity match -> device match -> `primary_entity_id` ->
  unique lowest `priority` primary entity -> explicit `ambiguous` on ties).
- **Rationale:** Immune to `Object.prototype` lookup collisions and CodeQL
  `js/prototype-polluting-assignment`, with zero silent guesswork on typos or
  multi-door ambiguity.

### D5: Pure offline drift evaluation with HA area-inheritance semantics

- **Decision:** Accept immutable `SubstrateRegistrySnapshot` inputs and report
  8 classified drift kinds sorted by `(severity, kind, resource.id, substrate_id)`,
  respecting Home Assistant's entity-over-device area inheritance so entities
  with `area_id: null` inheriting a matching device area do not emit false
  positives.
- **Rationale:** Works completely offline without coupling to Track 1's Home
  Assistant client while remaining ready to consume adapter-supplied snapshots.

## Decision Tables

### Entity Selection Precedence on Device Match

| `device.primary_entity_id` | Matching `role: "primary"` entities | Lowest `priority` count | Outcome |
|---|---|---|---|
| Set | valid bound primary entity | n/a | `resolved` (explicit `primary_entity_id`) |
| Omitted | 1 primary entity | 1 | `resolved` (unique primary entity) |
| Omitted | 2+ primary entities | 1 strictly lowest | `resolved` (lowest priority primary entity) |
| Omitted | 2+ primary entities | 2+ tied at lowest | `ambiguous` (`multiple_primary_entities`) |
| Omitted | 0 primary entities, 2+ others | 2+ tied at lowest | `ambiguous` (`multiple_primary_entities`) |

### Drift Severity Classification

| Drift Kind | Severity | Breaking |
|---|---|---|
| `missing_entity` | `critical` | `true` |
| `missing_device` | `critical` | `true` |
| `entity_device_changed` | `critical` | `true` |
| `disabled_or_hidden_entity` (primary disabled) | `critical` | `true` |
| `disabled_or_hidden_entity` (hidden or non-primary) | `warning` | `false` |
| `entity_area_changed` | `warning` | `false` |
| `device_area_changed` | `warning` | `false` |
| `missing_area` | `warning` | `false` |
| `unmapped_sensitive_entity` (active) | `warning` | `false` |
| `unmapped_sensitive_entity` (disabled/hidden) | `info` | `false` |

## Deferred Behavior

- Live Home Assistant registry snapshot fetching -> separate HA read-only
  client track / `U10`.
- Persistent storage of topology revisions and drift audits -> blocked on `U11`.
- Wiring topology resolution into `GET /v1/garage/doors/:id/state` -> Issue #35.
