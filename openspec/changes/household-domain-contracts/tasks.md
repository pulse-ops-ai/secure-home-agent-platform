# Implementation Tasks: household-domain-contracts

## Contract

Implementation is governed by:

- `proposal.md`
- `specs/**`
- `design.md`
- `assurance.md`

These artifacts define the accepted change contract.

Task completion does not redefine the specification, architecture, or assurance
model.

---

## Implementation Authorization

This section RECORDS external authorization. It can never create it.

OpenSpec artifacts are planning documents. The implementation authority is a
GitHub issue, an explicit user task, or another repository-approved task
contract — never this file, and never the assurance artifact.

### External authority

| Field | Value |
|---|---|
| Source type | `github_issue` |
| Source id / link | `pulse-ops-ai/secure-home-agent-platform#28` (Workstream D task assignment) |
| Authorized scope | PR-1: Household read-only contract slice across `packages/contracts`, `packages/events`, `packages/errors`, `packages/query-model`, `packages/api-contracts`, and generated `schemas/` artifacts + append-only `schemas/identity-ledger.json` + narrow C-EX-004 allowlist update for `errors`, `query-model`, and `api-contracts`. |
| Constraints | No NestJS/Fastify/Ajv/ORM/SQL/live integrations/actuation/credentials/MCP exposure; preserve 11 frozen runner schema identities; keep audited TS7 `tsc` commands and `tsconfig*.json` byte-identical; do not modify `services/`, `tests/test_governance_state.py`, `scripts/governance/**`, or resolve any item in `U1–U11`. |
| Owner | `@mikegtech` (issue author) / Workstream D coordinator |
| Recorded at | `2026-12-27` on `feat/household-domain-contracts` (base `4e050d314fce1b1aeef79acbd65869525f1bcf80`) |

### Status

**`AUTHORIZED_WITH_EXPLICIT_DEFERRED_ITEMS`**

Explicitly deferred items (outside PR-1):

- Runtime NestJS controllers, pipes, decorators, and live HTTP routing -> deferred to #29 and #35 (`services/control-plane`).
- Persistence schema/repository/SQL compilation -> deferred to ADR closing U11.
- Bounded offline local authority mechanism -> deferred to ADR closing U1 (`BOUNDED` remains `FAIL_CLOSED`).
- MCP tool exposure -> deferred to MCP governance & runtime authorization enforcement.
- Device actuation and action canonicalization schemas -> deferred to actuation vertical slice.

---

## Landing Plan

| Landing | Ships | Authority posture | Completion condition |
|---|---|---|---|
| PR-1 | Layer 1–3 household read-only contract slice, generated JSON Schemas, append-only ledger entries, and full conformance/unit verification net | inert (contracts only; zero runtime services modified) | All PR-1 tasks, conformance suites, workspace/TS7/scaffold/secret/OpenSpec gates green, and independent review completed |

---

# PR-1 — Household Read-Only Domain Contracts

## Completion Definition

PR-1 is complete only when:

- every PR-1 implementation task is complete;
- every current-scope PR-1 scenario is proven;
- every required invariant (`INV-HH-001`..`INV-HH-010`) has its assigned proof;
- the declared atomic seam is complete;
- required property/hostile/mutation coverage is green;
- all 11 existing runner identities in `schemas/identity-ledger.json` remain byte-identical;
- all local validation gates pass and draft PR is published cleanly.

---

## 1. Layer 1 — `@secure-home/contracts` Household Slice

- [x] **1.1 Household resource & principal attribution contracts**
  <!-- agent-task: 1.1 paths=packages/contracts/src/household/resource.ts,packages/contracts/src/household/principal.ts checks=contracts-unit risk=high prerequisites=none -->

  **Implements**

  - Requirement: `Provider-Neutral Household Resource and Principal Attribution`
  - Invariant(s): `INV-HH-002`, `INV-HH-009`
  - Design decision(s): `D1`, `D3`

  **Change**

  Author strict Zod schemas with `.meta()` for `HouseholdResourceKind`,
  `ResourceSensitivity`, `PlatformResourceId`, `HouseholdResourceRef`,
  `HouseholdResourceContract`, `PrincipalType`, `ActingContext`,
  `HouseholdPrincipal`, `CorrelationContext`, and `HouseholdPrincipalContract`.

  **Proof required**

  - `EX-HH-002`, `ADV-002`, `ADV-HH-002`

- [x] **1.2 Garage-door state & canonical household state outcome union**
  <!-- agent-task: 1.2 paths=packages/contracts/src/household/state.ts checks=contracts-unit risk=high prerequisites=1.1 -->

  **Implements**

  - Requirement: `Canonical Household State and Garage-Door Vocabulary`
  - Invariant(s): `INV-HH-001`, `INV-HH-009`
  - Design decision(s): `D1`, `D3`

  **Change**

  Author `GarageDoorKnownPosition`, `GarageDoorPosition`, `StateFreshnessStatus`,
  `StateFreshness`, `createHouseholdStateOutcomeSchema`, `GarageDoorStateOutcome`,
  and `HouseholdStateContract`.

  **Proof required**

  - `EX-HH-001`, `ADV-001`, `ADV-HH-002`

- [x] **1.3 Payload-free authorization request & discriminated decision**
  <!-- agent-task: 1.3 paths=packages/contracts/src/household/authorization.ts checks=contracts-unit risk=high prerequisites=1.1 -->

  **Implements**

  - Requirement: `Payload-Free Authorization Request and Discriminated Decision`
  - Invariant(s): `INV-HH-003`, `INV-HH-004`, `INV-HH-009`
  - Design decision(s): `D1`, `D3`

  **Change**

  Author `DecidingControl`, `AuthorizationVerdict`, `AuthorizationReasonCode`,
  `ActionCapability`, `BoundActionDigest`, `AuthorizationDecisionRequest`, and
  discriminated `AuthorizationDecision`.

  **Proof required**

  - `EX-HH-002`, `ADV-003`, `ADV-004`, `ADV-HH-002`

- [x] **1.4 Degraded-mode classification, RFC 9457 ProblemDetails & response envelopes**
  <!-- agent-task: 1.4 paths=packages/contracts/src/household/degraded-mode.ts,packages/contracts/src/household/problem-details.ts,packages/contracts/src/household/envelopes.ts,packages/contracts/src/schema/contract-artifacts.ts,packages/contracts/src/conformance/** checks=contracts-conformance risk=high prerequisites=1.2,1.3 -->

  **Implements**

  - Requirement: `RFC 9457 Error Taxonomy and Degraded-Mode Fail-Closed Posture`, `Generated Schema Corpus Integrity and Runner Identity Immutability`
  - Invariant(s): `INV-HH-005`, `INV-HH-006`, `INV-HH-009`
  - Design decision(s): `D1`, `D3`, `D4`

  **Change**

  Author degraded-mode, `ProblemDetails`, `ResponseWarning`, `ResourceResponse`,
  `CollectionResponse`, `OperationAcceptedResponse`, and `ResponseEnvelopeContract`;
  register the 7 new contract artifacts in `CONTRACT_ARTIFACTS`; update C-EX-004
  allowlist narrowly in `inertness.test.ts`; strengthen provider/framework neutrality
  list in `helpers.ts`; add comprehensive household contract tests.

  **Proof required**

  - `EX-HH-001`, `EX-HH-002`, `PROP-HH-003`, `ADV-HH-002`, `MUT-001`, `MUT-002`, `MUT-003`

---

## 2. Layer 2 — `@secure-home/events` Household Audit Events

- [x] **2.1 Household audit & outcome event contracts**
  <!-- agent-task: 2.1 paths=packages/events/src/household-audit-events.ts,packages/events/src/event-artifacts.ts,packages/events/src/index.ts,packages/events/src/household-audit-events.test.ts checks=events-conformance risk=high prerequisites=1.4 -->

  **Implements**

  - Requirement: `Household Audit Events and Distinct Binding Failure Outcome`
  - Invariant(s): `INV-HH-002`, `INV-HH-005`, `INV-HH-006`, `INV-HH-009`
  - Design decision(s): `D1`, `D3`

  **Change**

  Author closed dotted `HouseholdAuditEvent` union covering authn, authz decision,
  distinct `binding_failure`, state read, and degraded refusal; reuse `RunId`,
  `ProfileIdentity`, `HouseholdPrincipal`, `HouseholdResourceRef`, and
  `DecidingControl`; register in `EVENT_ARTIFACTS`; add tests.

  **Proof required**

  - `EX-HH-003`, `ADV-005`, `ADV-HH-002`

---

## 3. Layer 2 — `@secure-home/errors`

- [x] **3.1 RFC 9457 taxonomy, builders, warnings & degraded-mode helpers**
  <!-- agent-task: 3.1 paths=packages/errors/** checks=errors-unit risk=high prerequisites=1.4 -->

  **Implements**

  - Requirement: `RFC 9457 Error Taxonomy and Degraded-Mode Fail-Closed Posture`
  - Invariant(s): `INV-HH-005`, `INV-HH-006`, `INV-HH-010`
  - Design decision(s): `D2`, `D4`

  **Change**

  Add inward dependencies (`@secure-home/contracts`, `zod`) and `deps`/`pretypecheck`
  scripts preserving `typecheck` and `build` verbatim; implement `PROBLEM_TAXONOMY`,
  `createProblemDetails` and typed builders, warning helpers, and
  `resolveEffectiveDegradedPosture`/`classifyDegradedOperation` (`BOUNDED` -> `FAIL_CLOSED`);
  add tests.

  **Proof required**

  - `EX-HH-004`, `PROP-HH-002`, `ADV-006`, `MUT-004`, `MUT-005`

---

## 4. Layer 2 — `@secure-home/query-model`

- [x] **4.1 Projection configuration & fail-closed Query AST validator**
  <!-- agent-task: 4.1 paths=packages/query-model/** checks=query-model-unit risk=high prerequisites=1.4 -->

  **Implements**

  - Requirement: `Fail-Closed Projection Configuration and Query AST Validation`
  - Invariant(s): `INV-HH-007`, `INV-HH-010`
  - Design decision(s): `D2`, `D4`, `D5`

  **Change**

  Add inward dependencies (`@secure-home/contracts`, `zod`) and `deps`/`pretypecheck`
  scripts preserving `typecheck` and `build` verbatim; implement
  `defineProjectionConfig`, `validateQueryAst`, `parseQueryAst`,
  `createQueryInputSchema`, and `describeProjectionMetadata` with zero SQL/ORM
  constructs; add tests.

  **Proof required**

  - `EX-HH-005`, `ADV-007`, `MUT-005`

---

## 5. Layer 3 — `@secure-home/api-contracts`

- [x] **5.1 Operation builder, catalog validator, GetGarageDoorState & OpenAPI 3.1 projection**
  <!-- agent-task: 5.1 paths=packages/api-contracts/** checks=api-contracts-unit risk=high prerequisites=2.1,3.1,4.1 -->

  **Implements**

  - Requirement: `Framework-Neutral Operation Contracts and OpenAPI 3.1 Projection`
  - Invariant(s): `INV-HH-008`, `INV-HH-010`
  - Design decision(s): `D2`, `D4`, `D5`

  **Change**

  Add inward dependencies (`contracts`, `errors`, `events`, `query-model`, `zod`)
  and `deps`/`pretypecheck` scripts preserving `typecheck` and `build` verbatim;
  implement `defineOperation`, `defineOperationCatalog`, `GetGarageDoorState`,
  `GarageDoorProjectionConfig`, `HOUSEHOLD_OPERATION_CATALOG`, and
  `projectOpenApiDocument` + `validateProjectedOpenApiDocument`; add tests.

  **Proof required**

  - `EX-HH-006`, `PROP-HH-001`, `PROP-HH-003`, `ADV-008`, `ADV-009`, `MUT-005`

---

## 6. Generated Corpus, Documentation & End-to-End Verification

- [x] **6.1 Generate schemas, append ledger entries, update READMEs & run all gates**
  <!-- agent-task: 6.1 paths=schemas/**,packages/*/README.md,pnpm-lock.yaml checks=full-validation risk=high prerequisites=1.4,2.1,3.1,4.1,5.1 -->

  **Implements**

  - Requirement: `Generated Schema Corpus Integrity and Runner Identity Immutability`
  - Invariant(s): `INV-HH-009`, `INV-HH-010`
  - Design decision(s): `D1`, `D2`

  **Change**

  Run `contracts` and `events` generators; add `README.md` for all 8 new
  `schemas/<contract-id>/` directories; append ONLY the 8 new `1.0.0` digests to
  `schemas/identity-ledger.json`; update `schemas/README.md` and the 5 package
  `README.md` files; update `pnpm-lock.yaml` via `pnpm install`; run full
  validation, clean-`dist/` `pretypecheck`, scaffold/secret/OpenSpec/Python suites,
  and independent audit pass.

  **Proof required**

  - `PROP-HH-001`, `ADV-HH-002`, `MUT-HH-001`

---

## PR-1 Completion Gate

PR-1 may merge only when:

- [x] Every PR-1 implementation task is complete.
- [x] Every PR-1 current-scope scenario is proven.
- [x] Every PR-1 invariant (`INV-HH-001`..`INV-HH-010`) has its required proof.
- [x] Required property, hostile/adversarial, and mutation proofs pass.
- [x] All 11 prior runner identities in `schemas/identity-ledger.json` are untouched.
- [x] All workspace, import, Syncpack, Prettier, Oxlint, TS7, scaffold, secret, OpenSpec, and targeted Python gates pass.
- [ ] Independent review completed on the frozen final head.
