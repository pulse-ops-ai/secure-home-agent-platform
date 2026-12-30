# schemas/

Current governance state is not authored here. Use [the canonical registry](../governance/state.json),
[its generated projection](../governance/STATE.md), or
`node scripts/query-governance-state.mjs --json` from the repository root.
Registry data grants no implementation or runtime authority.

The **canonical, published** contract definitions for the platform's core
objects — versioned, language-neutral, and the surface external consumers read.

> **Status: runner slice (11 schemas) and household read-only slice (13 schemas across 10 contracts) generated.**
> Directories `run/`, `action/`, and `automation/` remain documented placeholders
> for future slices.

> **These are generated artifacts, never handwritten.**
> [ADR-0012 §16](../docs/decisions/ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md)
> decides that contracts are **authored in Zod** in
> [`packages/contracts`](../packages/contracts/) and
> [`packages/events`](../packages/events/) and their draft-2020-12 JSON Schemas
> are **generated** into this directory and verified in CI against
> [`identity-ledger.json`](identity-ledger.json).
>
> Regenerate via `pnpm --filter @secure-home/contracts run generate` and
> `pnpm --filter @secure-home/events run generate`. Never hand-edit `.json`
> artifacts here; accepted entries in [`identity-ledger.json`](identity-ledger.json)
> are append-only.

## Layout

| Path | Object | Status | Governed by |
|---|---|---|---|
| [`execution-profile/`](execution-profile/) | what a run is permitted to do | `1.0.0.json` generated (L2/#51) | [ADR-0003](../docs/decisions/ADR-0003-use-framework-neutral-runner-profiles.md), [ADR-0007](../docs/decisions/ADR-0007-route-local-remote-and-cloud-execution-explicitly.md) |
| [`launch-assertion/`](launch-assertion/) | composed runner launch as data | `1.0.0.json` generated (L2/#51) | [ADR-0003](../docs/decisions/ADR-0003-use-framework-neutral-runner-profiles.md) |
| [`path-policy/`](path-policy/) | declarative write-boundary policy | `1.0.0.json`, `2.0.0.json` generated (L2/#51) | [ADR-0003](../docs/decisions/ADR-0003-use-framework-neutral-runner-profiles.md) |
| [`gate-registry/`](gate-registry/) | verification gate definitions | `1.0.0.json` generated (L2/#51) | [ADR-0003](../docs/decisions/ADR-0003-use-framework-neutral-runner-profiles.md) |
| [`verification-packs/`](verification-packs/) | named verification pack bindings | `1.0.0.json` generated (L2/#51) | [ADR-0003](../docs/decisions/ADR-0003-use-framework-neutral-runner-profiles.md) |
| [`run-record/`](run-record/) | runner invocation terminal record | `1.0.0.json` generated (L2/#51) | [ADR-0006](../docs/decisions/ADR-0006-separate-agent-implementation-profile-run-and-automation.md) |
| [`run-event/`](run-event/) | closed platform runner event stream | `1.0.0.json` generated (L2/#51) | [ADR-0006](../docs/decisions/ADR-0006-separate-agent-implementation-profile-run-and-automation.md) |
| [`evidence-bundle/`](evidence-bundle/) | run evidence bundle | `1.0.0.json`, `2.0.0.json` generated (L2/#51) | [ADR-0003](../docs/decisions/ADR-0003-use-framework-neutral-runner-profiles.md) |
| [`early-termination-record/`](early-termination-record/) | early terminal run record | `1.0.0.json` generated | [ADR-0006](../docs/decisions/ADR-0006-separate-agent-implementation-profile-run-and-automation.md) |
| [`household-resource/`](household-resource/) | canonical household resource ref & sensitivity | `1.0.0.json` generated (#28) | [ADR-0008](../docs/decisions/ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md), [ADR-0012](../docs/decisions/ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md) |
| [`household-principal/`](household-principal/) | caller principal, acting context & correlation | `1.0.0.json` generated (#28) | [ADR-0004](../docs/decisions/ADR-0004-treat-agents-as-clients.md), [ADR-0012](../docs/decisions/ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md) |
| [`household-state/`](household-state/) | read-only household state outcome & garage door | `1.0.0.json`, `2.0.0.json` generated (#28) | [ADR-0009](../docs/decisions/ADR-0009-define-degraded-mode-and-offline-authorization.md), [ADR-0012](../docs/decisions/ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md) |
| [`solar-generation-state/`](solar-generation-state/) | read-only solar photovoltaic generation state outcome | `1.0.0.json` generated | [ADR-0009](../docs/decisions/ADR-0009-define-degraded-mode-and-offline-authorization.md), [ADR-0012](../docs/decisions/ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md) |
| [`solar-generation-response/`](solar-generation-response/) | read-only solar generation single-resource response envelope | `1.0.0.json` generated | [ADR-0009](../docs/decisions/ADR-0009-define-degraded-mode-and-offline-authorization.md), [ADR-0012](../docs/decisions/ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md) |
| [`authorization-decision-request/`](authorization-decision-request/) | payload-free authorization decision request | `1.0.0.json` generated (#28) | [ADR-0008](../docs/decisions/ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md) |
| [`authorization-decision/`](authorization-decision/) | discriminated authorization decision | `1.0.0.json` generated (#28) | [ADR-0005](../docs/decisions/ADR-0005-separate-capability-authorization-and-safety.md), [ADR-0008](../docs/decisions/ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md), [ADR-0009](../docs/decisions/ADR-0009-define-degraded-mode-and-offline-authorization.md) |
| [`problem-details/`](problem-details/) | RFC 9457 ProblemDetails & degraded diagnostics | `1.0.0.json`, `2.0.0.json` generated (#28) | [ADR-0005](../docs/decisions/ADR-0005-separate-capability-authorization-and-safety.md), [ADR-0009](../docs/decisions/ADR-0009-define-degraded-mode-and-offline-authorization.md), [ADR-0012](../docs/decisions/ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md) |
| [`response-envelope/`](response-envelope/) | Resource, Collection & OperationAccepted envelopes | `1.0.0.json`, `2.0.0.json` generated (#28) | [ADR-0012](../docs/decisions/ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md) |
| [`household-audit-event/`](household-audit-event/) | household audit & outcome events | `1.0.0.json` generated (#28) | [ADR-0004](../docs/decisions/ADR-0004-treat-agents-as-clients.md), [ADR-0008](../docs/decisions/ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md), [ADR-0009](../docs/decisions/ADR-0009-define-degraded-mode-and-offline-authorization.md) |
| [`run/`](run/) | one invocation of one profile (placeholder) | placeholder | [ADR-0006](../docs/decisions/ADR-0006-separate-agent-implementation-profile-run-and-automation.md) |
| [`action/`](action/) | a requested household action (actuation slice) | placeholder | [ADR-0005](../docs/decisions/ADR-0005-separate-capability-authorization-and-safety.md) |
| [`automation/`](automation/) | a persisted standing arrangement | placeholder | [ADR-0006](../docs/decisions/ADR-0006-separate-agent-implementation-profile-run-and-automation.md) |

## What belongs here

- Generated JSON Schema for each platform object, with field documentation
  carried through from the authoring contract's `.meta()`.
- Example documents, valid and invalid, used as test fixtures.
- Versioning and migration notes.

## What does not belong here

- **Handwritten schema files.** A schema edited here rather than at its Zod
  source will be overwritten and is drift by definition.
- **The authoring source** — that is the TypeScript contracts package.
- **Validation code** — that belongs to the service that validates.
- **Actual profiles or automations** — [`../profiles/`](../profiles/),
  [`../services/control-plane/`](../services/control-plane/).
- **Provider or framework names in a structural position.** A provider name is an
  opaque **value**, never a key, a type, or a variant.

## Rules every schema here must satisfy

1. **Neutral.** Adding a fourth provider or a fourth framework must require
   **zero** changes to any schema. If it does not, the schema was not neutral.
2. **Default deny.** No field whose *absence* means "allow". An omitted grant is
   a denial.
3. **Versioned.** Every object carries a schema version, and every profile and
   automation carries its own version so runs and bindings can name one exactly.
4. **Explicit absence.** Where a field's absence is meaningful — most importantly
   an autonomous run's missing `actor` — the absence is a **declared value**,
   never an empty or omitted field
   ([ADR-0004](../docs/decisions/ADR-0004-treat-agents-as-clients.md)).
5. **Correlatable.** Every object carries the identifiers needed to join it to a
   request, a decision, and an audit record.
6. **No secrets.** Schemas reference credentials by name; documents never carry
   credential values.

## Governed by

[`../AGENTS.md`](../AGENTS.md) → [`../docs/decisions/INDEX.md`](../docs/decisions/INDEX.md).

## Validation

Future: schema self-validation, valid/invalid fixture tests, a cross-language
binding-consistency check, and a lint that fails when a provider or framework
name appears in a structural position.
