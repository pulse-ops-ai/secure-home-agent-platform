# Design: household-domain-contracts

## Context

This design implements the household read-only contract spine authorized by
GitHub Issue #28 and specified in `proposal.md` and
`specs/household-domain-contracts/spec.md`. It builds strictly within the
existing pnpm workspace layers (`scripts/workspace-model.mjs`), preserves all 11
frozen runner schema identities, and respects the frozen TS7 compiler command
inventory (`tests/evidence/ts7-compatibility-audit.json`).

## Goals

- Single authored schema source in Zod (`4.4.3`) emitting deterministic
  draft-2020-12 JSON Schemas compatible with OpenAPI 3.1 projection.
- Strict structural enforcement (`z.strictObject` everywhere, `unrepresentable:
  "throw"`, explicit discriminated unions) so invalid or collapsed states are
  unrepresentable.
- Zero framework, provider, database, or secret-slot leakage in Layers 1–3.
- Clean build/typecheck/lint/test execution from clean `dist/` while keeping all
  audited `tsc` commands byte-identical.

## Non-Goals

- Live Home Assistant, Keycloak, OpenFGA, PostgreSQL, or Docker integration.
- NestJS decorators/controllers/pipes, Fastify routes, or Ajv validators.
- Resolving any unresolved decision in `U1–U11`.
- Modifying `services/`, existing runner contracts, or governance test harnesses.

## Current Architecture

- Layer 1 (`packages/contracts`): runner slice (`execution-profile`,
  `launch-assertion`, `path-policy`, `verification`, `primitives`) + pure catalog
  `CONTRACT_ARTIFACTS` + build-only `generation.ts` / `ledger-history.ts`.
- Layer 2 (`packages/events`): runner events & evidence (`EVENT_ARTIFACTS`,
  `corpus-equality.test.ts`).
- Layer 2 (`packages/errors`, `packages/query-model`) and Layer 3
  (`packages/api-contracts`): empty placeholder shells (`export {}`) with
  `typecheck: "tsc --noEmit"` and `build: "tsc -p tsconfig.build.json"`.

## Proposed Architecture

```text
Layer 1: @secure-home/contracts (zod only)
  ├── existing runner slice (UNTOUCHED)
  └── household/
      ├── resource.ts        (HouseholdResourceKind, ResourceSensitivity, HouseholdResourceRef)
      ├── principal.ts       (PrincipalType, ActingContext, HouseholdPrincipal, CorrelationContext)
      ├── state.ts           (GarageDoorPosition, StateFreshness, GarageDoorStateOutcome)
      ├── authorization.ts   (DecidingControl, AuthorizationDecisionRequest, AuthorizationDecision)
      ├── degraded-mode.ts   (DegradedModeClass, OutageMode, DegradedRequesterClass)
      ├── problem-details.ts (ProblemCode, ProblemDetails, ResponseWarning)
      └── envelopes.ts       (ResourceResponse, CollectionResponse, OperationAcceptedResponse)
        │
        ├──► Layer 2: @secure-home/events (contracts, zod)
        │      ├── existing runner events (UNTOUCHED)
        │      └── household-audit-events.ts (HouseholdAuditEvent)
        │
        ├──► Layer 2: @secure-home/errors (contracts, zod)
        │      ├── taxonomy.ts, degraded.ts, warnings.ts, problem-details.ts
        │
        ├──► Layer 2: @secure-home/query-model (contracts, zod)
        │      ├── types.ts, projection.ts, query-ast.ts
        │
        └──► Layer 3: @secure-home/api-contracts (contracts, errors, events, query-model, zod)
               ├── operation.ts, catalog.ts, openapi-projection.ts
               └── operations/garage-door.ts (GetGarageDoorState, GarageDoorProjectionConfig)
```

## Decisions

### D1: Single-source JSON Schema generation stays confined to `contracts` and `events`

- **Decision:** Publish all 8 new household JSON Schema artifacts exclusively
  through `CONTRACT_ARTIFACTS` (`packages/contracts`) and `EVENT_ARTIFACTS`
  (`packages/events`), adding zero new `generate` scripts or `tsconfig*.json`
  files.
- **Rationale:** Preserves the exact frozen `generatorCommands` and
  `compilerConfigs` surfaces in `tests/evidence/ts7-compatibility-audit.json` and
  keeps `corpus-equality.test.ts` exhaustive over `schemas/`.
- **Alternatives considered:** Adding a third generator in `errors` or
  `api-contracts` — rejected because it breaks the audited generator inventory
  and splits schema authority.

### D2: Preserve exact audited `tsc` scripts via `pretypecheck` + `deps`

- **Decision:** Keep `"typecheck": "tsc --noEmit"` and `"build": "tsc -p
  tsconfig.build.json"` byte-identical in `packages/errors`,
  `packages/query-model`, and `packages/api-contracts`. Add `"deps"`,
  `"pretypecheck": "pnpm run deps"`, and prefix `"lint"` / `"test"` with
  `"pnpm run deps && ..."`.
- **Rationale:** `pnpm` 11.18.0 runs `pretypecheck` automatically before
  `typecheck` so clean-`dist/` typecheck succeeds while the audited `tsc` command
  body stays byte-identical for `tests/test_ts7_language_compatibility.py`.
- **Alternatives considered:** Editing `"typecheck"` to `"pnpm run deps && tsc
  --noEmit"` — rejected because it fails the frozen TS7 compiler command identity
  gate.

### D3: Strict discriminated unions for state outcomes, authorization decisions, and audit events

- **Decision:** Model `GarageDoorStateOutcome` (`known | unknown | unavailable |
  ambiguous`), `AuthorizationDecision` (`permit | deny | indeterminate`),
  `ActingContext` (`delegated | autonomous`), `PageCount` (`none | exact |
  estimated`), and `HouseholdAuditEvent` as strict `z.discriminatedUnion` types
  composed exclusively of `z.strictObject` members.
- **Rationale:** Makes illegal combinations (e.g., `known` with `position:
  "unknown"`, `indeterminate` without `unavailable_dependency`, `binding_failure`
  tagged as `denied`, or omitted `acting`) structurally unrepresentable in both
  TypeScript and generated JSON Schema.
- **Alternatives considered:** Flat optional-field objects with runtime
  `.superRefine()` checks — rejected because refinements do not project into JSON
  Schema, allowing structural drift.

### D4: Narrow C-EX-004 allowlist amendment for Layer 2–3 contract packages

- **Decision:** Add `packages/errors`, `packages/query-model`, and
  `packages/api-contracts` to the authorized consumer allowlist in
  `packages/contracts/src/conformance/inertness.test.ts` while keeping
  `services/control-plane` and `apps/web` excluded.
- **Rationale:** Those three packages are pure Layer 2–3 contract vocabularies
  explicitly authorized by Issue #28; runtime services remain inert until #29/#35.
- **Alternatives considered:** Duplicating core schemas inside `errors` or
  `api-contracts` — rejected because ADR-0012 §7 forbids duplicate contract
  definitions.

### D5: Storage-neutral query model and framework-neutral OpenAPI 3.1 projection

- **Decision:** `packages/query-model` emits only validated AST objects (zero SQL
  or ORM dependencies, respecting U11). `packages/api-contracts` projects
  OpenAPI 3.1.0 documents directly from Zod schemas using `z.toJSONSchema` with
  `target: 'draft-2020-12'`, `unrepresentable: 'throw'`, `io: 'output'`, and
  `reused: 'ref'` (zero NestJS, Fastify, or Ajv).
- **Rationale:** Proves single-source schema projection and runtime validation
  in Layer 3 without pulling framework or persistence dependencies inward.
- **Alternatives considered:** Coupling projection to `@nestjs/swagger` or Ajv —
  rejected by ADR-0012 §7/§15 and `scripts/check-workspace.mjs`.

## Decision Tables

### Degraded-mode posture resolution (`packages/errors`)

| Declared class | Requester | Effective posture | Outcome | Classification |
|---|---|---|---|---|
| `CONTINUE` | any | `CONTINUE` | Permitted (subject to credential validity) | operational |
| `BOUNDED` | any | `FAIL_CLOSED` | Refused (`degraded.bounded_fail_closed`, U1 fallback) | operational / fail-closed |
| `FAIL_CLOSED` | any | `FAIL_CLOSED` | Refused (`degraded.dependency_unavailable`) | operational / fail-closed |
| `undefined` (unclassified) | any | `FAIL_CLOSED` | Refused (`degraded.unclassified_fail_closed`) | operational / fail-closed |
| `EMERGENCY` | `predeclared_local_automation` | `EMERGENCY` | Permitted only under offline deterministic life-safety policy | operational |
| `EMERGENCY` | `interactive_human` or `agent` | `FAIL_CLOSED` | Refused (ADR-0009 §2: no API invokes emergency) | change-attributable / fail-closed |

## Interfaces and Contracts

Published JSON Schema artifacts (all version `1.0.0`, draft-2020-12, frozen by
`schemas/identity-ledger.json` once accepted):

1. `schemas/household-resource/1.0.0.json`
2. `schemas/household-principal/1.0.0.json`
3. `schemas/household-state/1.0.0.json`
4. `schemas/authorization-decision-request/1.0.0.json`
5. `schemas/authorization-decision/1.0.0.json`
6. `schemas/problem-details/1.0.0.json`
7. `schemas/response-envelope/1.0.0.json`
8. `schemas/household-audit-event/1.0.0.json`

All 11 existing runner schema artifacts remain untouched and byte-identical.

## Failure Classification Boundaries

- Schema parse rejections, invalid projection configs, invalid operation
  definitions, and catalog conflicts fail closed at parse/definition time as
  deterministic change-attributable or caller-input errors.
- Degraded outages, unavailable dependencies, and `unknown`/`unavailable`/
  `ambiguous` state observations remain explicit operational states and are never
  coerced into `permit` or `known`.

## Shared vs Independent Logic

- **Shared:** Core primitives and Zod schemas live once in `@secure-home/contracts`
  and are imported inward by `events`, `errors`, `query-model`, and
  `api-contracts`. `RunId` and `ProfileIdentity` are reused directly in household
  audit events.
- **Independent:** Conformance suites (`adapter-neutrality`, `contract-strictness`,
  `credential-shape`, `identity-ledger`, `corpus-equality`) independently verify
  the emitted JSON artifacts on disk against the repository invariants.

## Compatibility and Migration

- Additive only: zero breaking changes to existing runner exports or schemas.
- `identity-ledger.test.ts` verifies historically against `origin/main` that all
  11 prior runner entries remain unchanged and only new entries are appended.

## Security Implications

- Adds no runtime authority, network listeners, credentials, or device access.
- Enforces payload-free authorization requests, explicit `acting` attribution,
  distinct `binding_failure` outcomes, mandatory `deciding_control` on denials,
  mandatory `unavailable_dependency` on degraded refusals, and `BOUNDED ->
  FAIL_CLOSED` posture until U1 is resolved.
- Expands corpus neutrality guards to cover household/web provider and framework
  identifiers in addition to runner providers.

## Landing Seams

- **Single atomic PR (PR-1):** OpenSpec artifacts, Layer 1–3 household contract
  implementations, generated schemas + READMEs + append-only ledger entries, and
  all unit/property/hostile/conformance tests land together.
- **Remains inert:** No `services/` or `apps/` runtime consumes these packages in
  this PR; `GetGarageDoorState.mcp.eligible` is `false`.
- **Deferred:** Runtime NestJS wiring (#29, #35), persistence toolkit (U11),
  bounded offline authority (U1), MCP allowlist promotion, and device actuation.

## Open Questions

None.
