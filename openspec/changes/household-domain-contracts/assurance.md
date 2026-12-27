# Assurance Plan: household-domain-contracts

## Purpose

Establishes the invariants, state space, proof obligations, hostile fixtures,
mutation targets, and traceability proving the household read-only contract slice
is safe for downstream control-plane work (#29, #35) to build on.

---

## Risk Classification

**Risk:** `high`

### Rationale

- Defines public cross-package contracts across Layers 1–3 consumed by future
  authorization enforcement, safety policy, audit, and API surfaces.
- Governs trust-critical semantic distinctions (`known`/`stale` vs `unknown` vs
  `unavailable` vs `ambiguous`, `delegated` vs `autonomous`, `deny` vs
  `binding_failure`, `BOUNDED` -> `FAIL_CLOSED`, payload-free PDP requests).
- Publishes versioned JSON Schemas into `schemas/` alongside the 11 frozen runner
  identities in `schemas/identity-ledger.json`.
- Remains runtime-inert in this PR (no service listener, credential, or device
  actuation), bounding operational blast radius.

## Critical Invariants

| ID | Invariant | Class |
|---|---|---|
| INV-HH-001 | `known` (with `fresh`/`stale`), `unknown`, `unavailable`, and `ambiguous` household state outcomes never collapse into one another | behavior / data |
| INV-HH-002 | Principal actor absence is always explicitly declared (`{ kind: "autonomous" }`), never omitted or empty | trust |
| INV-HH-003 | `AuthorizationDecisionRequest` is strictly payload-free and rejects `body`, `payload`, `command`, or any undeclared property | trust |
| INV-HH-004 | `AuthorizationDecision` `indeterminate` requires `unavailable_dependency` and never coerces to `permit` | trust |
| INV-HH-005 | `binding_failure` is strictly distinct from ordinary `deny` in both error taxonomy and audit events | trust |
| INV-HH-006 | Every denial problem names `deciding_control`; every degraded refusal names `unavailable_dependency`; `BOUNDED` and unclassified capabilities resolve to `FAIL_CLOSED` | trust / behavior |
| INV-HH-007 | Query AST validation rejects any undeclared field, operator, sort, include, or exceeded bound; `defaultSort` always ends in a unique tie-breaker; zero SQL/ORM constructs | trust / behavior |
| INV-HH-008 | Operation definitions reject `GET`/`HEAD` bodies, optional path parameters, route-placeholder mismatches, `EMERGENCY` API operations, duplicate `operationId`, and unrepresentable Zod constructs | compatibility / trust |
| INV-HH-009 | All published schemas are strict (`additionalProperties: false`), credential-slot-free, provider/framework-neutral, deterministic, and exact-equal to `identity-ledger.json` while preserving all 11 runner identities byte-for-byte | compatibility / trust |
| INV-HH-010 | All audited TS7 compiler commands, generator commands, and tsconfig surfaces remain unchanged | compatibility / governance |

## State-Space Model

| Dimension | Values |
|---|---|
| State observation outcome | `known (fresh)` / `known (stale)` / `unknown` / `unavailable` / `ambiguous` |
| Principal type × acting | `(user, service, agent)` × `(delegated{sub}, autonomous, missing)` |
| Authorization verdict | `permit` / `deny` / `indeterminate` |
| Degraded class × requester | `(CONTINUE, BOUNDED, FAIL_CLOSED, EMERGENCY, unclassified)` × `(predeclared_local_automation, interactive_human, agent)` |
| Query AST elements | declared vs undeclared fields, operators, sorts, includes, bounds, cursors |
| Operation definition | valid GET/POST vs GET+body, optional path param, placeholder mismatch, duplicate ID, unrepresentable schema |

## Decision Tables

| Observable state | Proof available | Required outcome | Classification |
|---|---|---|---|
| Known observation older than budget | `observed_at`, `received_at`, `max_age_seconds` | `outcome: "known"`, `freshness.status: "stale"` + optional `freshness.stale` warning | operational |
| Source unreachable during read | `unavailable_dependency` named | `outcome: "unavailable"`, never `known` or `unknown` | operational |
| Sensor state unestablished | no trustworthy reading | `outcome: "unknown"`, never `closed` or `open` | operational |
| Conflicting sensors | >= 2 candidate positions | `outcome: "ambiguous"` | operational |
| Authz PDP unreachable on `BOUNDED` op | `outage_mode`, `unavailable_dependency` | `FAIL_CLOSED` (`degraded.bounded_fail_closed`), audited | operational / fail-closed |
| Action/resource mismatch against bound approval | mismatch kind + decision id | `binding_failure` outcome & `authorization.binding_failure` problem, distinct from `deny` | trust / intrusion signal |

## Cross-Requirement Interactions

| Interaction | Risk | Required proof |
|---|---|---|
| Shared Zod `.meta()` registration × frozen 11 runner schemas | Mutating a shared primitive (`Digest`, `SemVer`, `ProfileIdentity`) could alter existing runner JSON Schema bytes | `identity-ledger.test.ts` historical diff + `generation-determinism.test.ts` |
| `contracts` strictness/slot/neutrality × new household schemas | New error/reason enums or field names could accidentally introduce forbidden provider or secret-slot tokens | `adapter-neutrality.test.ts`, `credential-shape.test.ts`, `contract-strictness.test.ts` |
| Workspace inward deps in `errors`/`query-model`/`api-contracts` × frozen TS7 compiler command inventory | Changing `typecheck` body breaks `test_ts7_language_compatibility.py`; omitting `pretypecheck` breaks clean-`dist/` typecheck | Clean-`dist/` `pnpm --filter @secure-home/errors run typecheck` + `pytest tests/test_ts7_language_compatibility.py` |
| `api-contracts` OpenAPI projection × `contracts` Zod schemas | Drift between runtime validation and OpenAPI schema | `api-contracts.test.ts` single-source projection & example self-validation tests |

## Proof Obligations

| ID | Proves | Proof class | Evidence |
|---|---|---|---|
| EX-HH-001 | INV-HH-001 / state outcomes & freshness | deterministic example | `packages/contracts/src/household/household.test.ts` |
| EX-HH-002 | INV-HH-002, INV-HH-003, INV-HH-004 / principal & authz | deterministic example | `packages/contracts/src/household/household.test.ts` |
| EX-HH-003 | INV-HH-005 / audit events & binding failure | deterministic example | `packages/events/src/household-audit-events.test.ts` |
| EX-HH-004 | INV-HH-006 / RFC 9457 taxonomy & degraded posture | deterministic example | `packages/errors/src/errors.test.ts` |
| EX-HH-005 | INV-HH-007 / projection config & query AST | deterministic example | `packages/query-model/src/query-model.test.ts` |
| EX-HH-006 | INV-HH-008 / operations, catalog, OpenAPI 3.1 | deterministic example | `packages/api-contracts/src/api-contracts.test.ts` |
| PROP-HH-001 | INV-HH-009 / deterministic generation & OpenAPI projection | property | `packages/contracts/src/conformance/generation-determinism.test.ts`, `packages/events/src/conformance.test.ts`, `packages/api-contracts/src/api-contracts.test.ts` |
| PROP-HH-002 | INV-HH-006 / non-overlapping error codes & URN bijection | property | `packages/errors/src/errors.test.ts` |
| ADV-HH-001 | INV-HH-001..008 / hostile inputs & illegal state collapse | hostile/adversarial fixture | All 5 package test suites |
| ADV-HH-002 | INV-HH-009 / neutrality, strictness, credential slots, ledger, corpus equality | schema/contract validation | `packages/contracts/src/conformance/*.test.ts`, `packages/events/src/corpus-equality.test.ts` |
| MUT-HH-001 | INV-HH-009, INV-HH-010 / ledger tamper & TS7 command drift | mutation | Existing `identity-ledger.test.ts` & `tests/test_ts7_language_compatibility.py` |

## Property Tests

| ID | Property |
|---|---|
| PROP-HH-001 | Double generation of all contract/event JSON Schemas and OpenAPI 3.1 projections is byte-identical |
| PROP-HH-002 | Every `ProblemCode` maps bijectively to a unique `urn:secure-home:problem:...` URI and disjoint category |
| PROP-HH-003 | Every schema example declared in `.meta().examples` validates against its own Zod schema |

## Hostile Corpus

| ID | Case | Expected behavior |
|---|---|---|
| ADV-001 | `outcome: "known"` with `position: "unknown"` or `"unavailable"` | Rejected |
| ADV-002 | `HouseholdPrincipal` with omitted or empty `acting` | Rejected |
| ADV-003 | `AuthorizationDecisionRequest` containing `body`, `payload`, or `command` | Rejected |
| ADV-004 | `AuthorizationDecision` `indeterminate` without `unavailable_dependency` | Rejected |
| ADV-005 | `household.authz.binding_failure` with `outcome: "denied"` | Rejected |
| ADV-006 | `createProblemDetails` for denial without `deciding_control` or degraded refusal without `unavailable_dependency` | Throws |
| ADV-007 | Query AST with SQL-shaped field name, disallowed operator, non-sortable sort, or include exceeding cost/depth/maxItems | Rejected with structured errors |
| ADV-008 | `defineOperation` with `GET`+`body`, optional path param, missing path placeholder, `EMERGENCY` class, or `z.date()` | Throws `OperationContractError` |
| ADV-009 | `defineOperationCatalog` with duplicate `operationId` or colliding normalized path | Throws `OperationCatalogError` |

## Mutation Targets

| ID | Guard | Killing test |
|---|---|---|
| MUT-001 | `z.strictObject` replaced by `z.object` | `contract-strictness.test.ts` |
| MUT-002 | Provider or credential-slot token introduced in schema | `adapter-neutrality.test.ts`, `credential-shape.test.ts` |
| MUT-003 | Existing runner schema digest altered | `identity-ledger.test.ts` |
| MUT-004 | `BOUNDED` allowed to resolve to `CONTINUE` | `packages/errors/src/errors.test.ts` |
| MUT-005 | Audited `tsc` command modified in `package.json` | `tests/test_ts7_language_compatibility.py` |

## Traceability Plan

| Requirement / Scenario | Landing | Task | Proof | Deferred to |
|---|---|---|---|---|
| Canonical Household State & Garage-Door Vocabulary | PR-1 | 1.1 | EX-HH-001, ADV-001 | — |
| Provider-Neutral Resource & Principal Attribution | PR-1 | 1.2 | EX-HH-002, ADV-002 | — |
| Payload-Free Authz Request & Discriminated Decision | PR-1 | 1.3 | EX-HH-002, ADV-003, ADV-004 | — |
| Core Envelopes, ProblemDetails & Degraded-Mode Schemas | PR-1 | 1.4 | EX-HH-001, EX-HH-004 | — |
| Household Audit Events & Distinct Binding Failure | PR-1 | 2.1 | EX-HH-003, ADV-005 | — |
| RFC 9457 Taxonomy & Degraded-Mode Fail-Closed Helpers | PR-1 | 3.1 | EX-HH-004, PROP-HH-002, ADV-006 | — |
| Projection Config & Fail-Closed Query AST | PR-1 | 4.1 | EX-HH-005, ADV-007 | — |
| Operation Contracts, Catalog, GetGarageDoorState & OpenAPI 3.1 | PR-1 | 5.1 | EX-HH-006, PROP-HH-001, ADV-008, ADV-009 | — |
| Generated Schemas, Ledger, READMEs & Full Validation | PR-1 | 6.1 | ADV-HH-002, MUT-HH-001 | — |
| NestJS runtime controller/pipes/decorators for GetGarageDoorState | Deferred | — | — | #29 / #35 |
| Persistence toolkit & query-AST compilation | Deferred | — | — | ADR closing U11 |
| Bounded offline local authority mechanism | Deferred | — | — | ADR closing U1 |

## Landing Plan

- Single atomic PR (`feat/household-domain-contracts` -> draft PR against `main`).
- All 5 contract-layer packages, generated schemas, append-only ledger entries,
  package/schema READMEs, and verification suites land together as one coherent
  seam.
- Remains runtime-inert: zero changes to `services/` or `apps/`, MCP exposure
  disabled (`eligible: false`), `BOUNDED` resolves to `FAIL_CLOSED`.

## Review Plan

- Automated conformance & repository gates (workspace layering, source imports,
  Syncpack, Prettier, Oxlint, TS7 typecheck/build/compatibility, Vitest, scaffold
  validator, secret scanner, OpenSpec strict validator, targeted Python suites).
- Independent audit pass verifying strictObject, credential-slot neutrality,
  provider neutrality, frozen 11 runner identities, zero `U1–U11` leakage, and
  zero TS7 command/config drift.

## Rollout and Rollback

`not_applicable` for runtime rollout — this PR ships inert Layer 1–3 contract
packages and generated JSON Schemas with no deployed runtime authority. Rollback
is reverting the PR before downstream consumers (#29, #35) merge.

## Assurance Completeness

- Unresolved state-model questions: none for this read-only contract slice.
- Requirements lacking proof: none.
- Deferred scenarios: explicitly named in Traceability Plan above.
- Design assumptions requiring human confirmation: none beyond Issue #28 and
  accepted ADRs 0003, 0004, 0005, 0008, 0009, and 0012.
