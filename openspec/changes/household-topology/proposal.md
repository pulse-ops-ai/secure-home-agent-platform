# Change Proposal: household-topology

## Why

Roadmap #4's first read-only vertical slice (*"is my garage closed?"*) and
GitHub Issue #30 require a canonical, provider-neutral household topology layer
inside `@secure-home/control-plane` so human-readable references (such as
`"garage door"` or `"left garage door"`) resolve deterministically to canonical
platform resources and isolated substrate entity mappings, with explicit
ambiguity handling, mandatory sensitivity floors, and offline registry drift
detection.

Today, `@secure-home/contracts` provides canonical `HouseholdResourceRef`,
`PlatformResourceId`, and `ResourceSensitivity` schemas (Issue #28), while
`services/control-plane` has no topology configuration schema, deterministic
alias/entity resolver, or Home Assistant registry drift detector. Without this
module, downstream read-only state handlers (#35) would either leak raw Home
Assistant entity identifiers across control-plane boundaries or rely on ad-hoc
string matching.

## Problem

- **What happens today:** `services/control-plane` has no canonical topology
  model mapping homes, areas, devices, entities, capability classes, explicit
  sensitivities, and aliases to isolated device-substrate identifiers.
- **What should be possible instead:** Operators can validate static household
  topology configuration with zero credentials and zero live state, enforce
  mandatory sensitivity floors on sensitive capability classes, resolve
  references deterministically with explicit `ambiguous` and `not_found`
  outcomes (zero fuzzy guessing), project records directly into
  `HouseholdResourceRef`, and run offline drift detection against adapter-fed
  registry snapshots.
- **Who is affected:** Downstream control-plane read-only state handlers (#35),
  authorization/policy evaluation, and operators maintaining Home Assistant
  entity mappings.
- **Consequence of leaving unchanged:** Raw Home Assistant entity IDs leak into
  control-plane APIs and policy inputs, multi-door households risk silent
  arbitrary selection, and registry renames break silently.

## Proposed Capability

A self-contained household topology module under
`services/control-plane/src/topology/` providing:

1. Strict Zod topology validation (`schema.ts`) enforcing referential integrity,
   uniqueness, prototype-key rejection, zero credentials/live state, mandatory
   sensitivity floors, and `toHouseholdResourceRef()` projection.
2. Prototype-safe `Map`-backed deterministic reference resolution (`resolver.ts`)
   with exact normalized lookup, deterministic entity-selection precedence,
   explicit ambiguity reporting, and RFC 9457 failure projection via
   `@secure-home/errors`.
3. Offline substrate registry drift detection (`drift.ts`) classifying missing,
   disabled/hidden, moved, re-bound, and unmapped sensitive entities in a sorted
   report without mutating configuration.
4. Offline synthetic single-garage and multi-garage fixtures (`fixtures.ts`) and
   comprehensive Vitest unit tests.

## Scope

### In scope

- Self-contained `services/control-plane/src/topology/` module (`schema.ts`,
  `resolver.ts`, `drift.ts`, `fixtures.ts`, `index.ts`, `README.md`, tests) and
  side-effect-free re-exports from `services/control-plane/src/index.ts`.
- Inward workspace dependencies `@secure-home/contracts` (layer 1) and
  `@secure-home/errors` (layer 2) added to `services/control-plane/package.json`
  with topological `deps` build order and updated `pnpm-lock.yaml` (zero new
  external npm dependencies).
- Narrow C-EX-004 allowlist admission of `services/control-plane` in
  `packages/contracts/src/conformance/inertness.test.ts` citing Issue #30.
- Documentation updates in `services/control-plane/README.md` and
  `openspec/changes/household-topology/`.

### Out of scope

- Creating a new workspace package or adding/modifying `tsconfig*.json` files
  (frozen by `tests/test_ts7_language_compatibility.py` and `packages/README.md`
  single-consumer rule).
- Live Home Assistant network clients, credentials, or state fetching (owned by
  separate track / blocked on U10).
- Persistence schemas, migrations, or repositories (blocked on U11).
- Altering default control-plane startup (`app.module.ts`, `bootstrap.ts`,
  `main.ts`) or existing 37 control-plane tests.
- Fuzzy, phonetic, edit-distance, or LLM/model-based entity resolution.

## Affected Areas

- `services/control-plane/package.json` and `pnpm-lock.yaml`
- `services/control-plane/src/topology/**`
- `services/control-plane/src/index.ts`
- `services/control-plane/README.md`
- `packages/contracts/src/conformance/inertness.test.ts`
- `openspec/changes/household-topology/**`

## Governance

Governing accepted ADRs from `docs/decisions/INDEX.md`:

- **ADR-0001** — security-first architecture and fail-closed boundaries.
- **ADR-0003** — provider-neutral contracts and canonical identity isolation.
- **ADR-0005** — separation of capability, authorization, and deterministic
  policy; no probabilistic model in deterministic resolution or policy paths.
- **ADR-0008** — provider-neutral household resource types (`home`, `area`,
  `device`, `entity`, `capability_class`) and explicit sensitivity
  classification (§5).
- **ADR-0012** — Zod schema validation (§7), RFC 9457 error projection (§14),
  inward-only package layering (§15), workspace catalog/lockfile rules (§19).
- **ADR-0022** — repository-owned Oxlint policy compliance.

Unresolved decisions dependency declaration:

- This change depends on **none** of the open items in
  `docs/architecture/unresolved-decisions.md` (tracked set `U1–U11`; `U6` and
  `U7` are resolved, the rest remain open). Drift detection consumes pure
  adapter-supplied snapshots offline without selecting any Home Assistant
  credential strategy (`U10`) or persistence toolkit (`U11`).
- This change proposes **no ADR status change** and edits no accepted ADR.
