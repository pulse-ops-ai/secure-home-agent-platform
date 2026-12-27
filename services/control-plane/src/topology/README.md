# Household Topology Module (`src/topology/`)

Canonical, provider-neutral household topology validation, deterministic reference
resolution, mandatory sensitivity floor enforcement, and offline substrate
registry drift detection (GitHub issue #30).

## Responsibilities

| File | Purpose |
|---|---|
| `schema.ts` | Strict Zod topology schema (`parseHouseholdTopology`, `parseHouseholdTopologyJson`), zero-credential and zero-live-state hygiene, prototype-key rejection, referential integrity, mandatory sensitivity floors, and `toHouseholdResourceRef()` projection into `@secure-home/contracts`. |
| `resolver.ts` | Prototype-safe `Map`-backed `createTopologyIndex`, `resolveTopologyReference`, `HouseholdTopologyResolver`, deterministic entity precedence, explicit ambiguity reporting, and RFC 9457 failure projection via `@secure-home/errors`. |
| `drift.ts` | Offline `detectTopologyDrift()` comparing a validated topology against an adapter-supplied `SubstrateRegistrySnapshot` without mutating configuration. |
| `fixtures.ts` | Synthetic offline single-garage and multi-garage household topologies and clean/drifted substrate registry snapshots. |

## Security and Determinism Invariants

1. **Provider-neutral canonical identity (ADR-0008 §5):** Home Assistant entity
   identifiers (`cover.main_garage_door`) remain confined to entity mapping
   metadata (`substrate_entity_id`) and never leak into `HouseholdResourceRef`
   or canonical `PlatformResourceId`s.
2. **Explicit sensitivity floors:** Sensitive capability classes
   (`capability:garage_door`, `capability:lock`, `capability:alarm`,
   `capability:camera`, `capability:presence`, `capability:access_history`) must
   be declared explicitly as at least `household-sensitive` (with `high-risk`
   supported). Entities cannot declare lower sensitivity than their enclosing
   device. Sensitivity is never inferred by a model.
3. **Zero credentials and zero live state:** Static topology configuration
   strictly rejects unknown properties, prototype keys (`__proto__`,
   `constructor`, `prototype`), credential/secret field names or token-bearing
   values, and live device telemetry/state fields.
4. **Zero fuzzy matching:** Resolution performs exact normalized lookup only
   (trim, collapse internal ASCII whitespace, lowercase) over canonical IDs,
   configured names, and explicit aliases. Ties return `outcome: "ambiguous"`
   naming every conflicting canonical candidate; typos return
   `outcome: "not_found"`.
5. **Operator-reviewed drift detection:** Registry drift detection is pure and
   read-only. Missing entities, re-bound devices, disabled primary entities,
   moved areas, and unmapped sensitive-domain entities are surfaced in a sorted
   report rather than silently remapped.

## Usage Example

```ts
import {
  detectTopologyDrift,
  HouseholdTopologyResolver,
  SINGLE_GARAGE_CLEAN_SNAPSHOT,
  SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY,
} from './index.js'

const resolver = new HouseholdTopologyResolver(SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY)
const resolved = resolver.resolve('garage door')
const drift = detectTopologyDrift(SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY, SINGLE_GARAGE_CLEAN_SNAPSHOT)
```

## Related

- [`services/control-plane/README.md`](../../README.md) — Control-plane service overview
- [`openspec/changes/household-topology/`](../../../../openspec/changes/household-topology/proposal.md) — Change proposal, specification, design, and assurance plan
- [`packages/contracts/src/household/resource.ts`](../../../../packages/contracts/src/household/resource.ts) — Canonical `HouseholdResourceRef` contract
