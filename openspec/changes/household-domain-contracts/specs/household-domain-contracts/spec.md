# Household Domain Contracts

## Purpose

Defines the normative contract behavior for the household read-only vertical
slice across `@secure-home/contracts`, `@secure-home/events`,
`@secure-home/errors`, `@secure-home/query-model`, `@secure-home/api-contracts`,
and the generated JSON Schema corpus under `schemas/`.

---

## ADDED Requirements

### Requirement: Canonical Household State and Garage-Door Vocabulary

The system SHALL provide a versioned Zod contract for garage-door physical
positions (`open | closed | opening | closing | stopped_or_partial | unavailable | unknown`)
and a canonical household state outcome discriminated union keeping `known`,
`unknown`, `unavailable`, and `ambiguous` strictly distinct, with orthogonal
freshness metadata (`fresh | stale`, `observed_at`, `received_at`, optional
`max_age_seconds`) attached only to `known` observations.

#### Scenario: Known garage-door observation with orthogonal freshness

- **GIVEN** a garage-door observation with `outcome: "known"`, `position: "closed"`,
  and `freshness.status: "stale"` with UTC `observed_at` and `received_at`
- **WHEN** the observation is parsed against `GarageDoorStateOutcome`
- **THEN** parsing succeeds and preserves both `position: "closed"` and
  `freshness.status: "stale"` without collapsing stale state into `unknown` or
  `unavailable`

#### Scenario: Unavailable or unknown position rejected inside known outcome

- **GIVEN** an observation claiming `outcome: "known"` with `position: "unknown"`
  or `position: "unavailable"`
- **WHEN** the observation is parsed against `GarageDoorStateOutcome`
- **THEN** parsing fails because non-established states are representable only in
  their dedicated `unknown` or `unavailable` union branches

#### Scenario: Unavailable state requires naming the unavailable dependency

- **GIVEN** an observation with `outcome: "unavailable"` that omits
  `unavailable_dependency`
- **WHEN** the observation is parsed against `GarageDoorStateOutcome`
- **THEN** parsing fails closed

#### Scenario: Ambiguous state requires conflicting candidates

- **GIVEN** an observation with `outcome: "ambiguous"` carrying fewer than two
  `candidate_positions`
- **WHEN** the observation is parsed against `GarageDoorStateOutcome`
- **THEN** parsing fails closed

### Requirement: Provider-Neutral Household Resource and Principal Attribution

The system SHALL model household resources (`home | area | device | entity | capability_class`)
with explicit sensitivity classification (`non-sensitive | household-sensitive | high-risk`)
and provider-neutral platform identifiers, and SHALL model caller principals
(`user | service | agent`) with an explicit discriminated `acting` union
(`{ kind: "delegated", sub }` or `{ kind: "autonomous" }`) and correlation
context (`request_id`, `correlation_id`, optional `causation_id`).

#### Scenario: Delegated agent principal preserves both sub and actor

- **GIVEN** a principal with `principal_type: "agent"`, `sub: "agent:garage-reader-1"`,
  and `acting: { kind: "delegated", sub: "user:owner-1" }`
- **WHEN** parsed against `HouseholdPrincipal`
- **THEN** parsing succeeds and preserves both the agent subject and the delegated
  actor subject

#### Scenario: Autonomous execution requires an explicit marker

- **GIVEN** a principal object that omits `acting` or supplies an empty `acting`
  value
- **WHEN** parsed against `HouseholdPrincipal`
- **THEN** parsing fails because actor absence MUST be declared explicitly as
  `{ kind: "autonomous" }`

### Requirement: Payload-Free Authorization Request and Discriminated Decision

The system SHALL define a strict, payload-free `AuthorizationDecisionRequest`
that rejects any request body, payload, or device command fields, and a
discriminated `AuthorizationDecision` (`permit | deny | indeterminate`) naming
`deciding_control` (`sandbox_capability | authentication | authorization | safety_policy`),
`reason_code`, `policy_model_version`, `decision_id`, `expires_at`, required
`unavailable_dependency` on `indeterminate`, and optional `bound_action` digest
on `permit`.

#### Scenario: Request carrying payload or command is rejected

- **GIVEN** an `AuthorizationDecisionRequest` payload containing an extra `body`,
  `payload`, or `command` property
- **WHEN** parsed against `AuthorizationDecisionRequest`
- **THEN** parsing fails closed via strict object enforcement

#### Scenario: Indeterminate decision requires an unavailable dependency

- **GIVEN** an `AuthorizationDecision` with `verdict: "indeterminate"` and no
  `unavailable_dependency`
- **WHEN** parsed against `AuthorizationDecision`
- **THEN** parsing fails closed and never coerces `indeterminate` to `permit`

### Requirement: Household Audit Events and Distinct Binding Failure Outcome

The system SHALL define a closed, dotted, versioned household audit event
vocabulary in `@secure-home/events` covering authentication, authorization
decisions, household state reads, `binding_failure`, and degraded-mode refusals,
carrying mandatory attribution (`event_id`, `occurred_at`, `request_id`,
`correlation_id`, optional `causation_id`, `boundary`, `principal`, optional
agent provenance reusing `RunId` and `ProfileIdentity`, `outcome`,
`deciding_control`, `reason_code`, and `unavailable_dependency` where required)
with zero secret or payload slots.

#### Scenario: Binding failure is strictly distinct from ordinary denial

- **GIVEN** a `household.authz.binding_failure` event
- **WHEN** parsed against `HouseholdAuditEvent`
- **THEN** its `outcome` is exclusively `"binding_failure"`, its `mismatch_kind`
  is explicitly classified, and it cannot be represented with `outcome: "denied"`

#### Scenario: Degraded refusal event names the unavailable dependency

- **GIVEN** a `household.degraded.refused` event omitting `unavailable_dependency`
- **WHEN** parsed against `HouseholdAuditEvent`
- **THEN** parsing fails closed

### Requirement: RFC 9457 Error Taxonomy and Degraded-Mode Fail-Closed Posture

The system SHALL provide RFC 9457 `ProblemDetails` schemas and builders in
`@secure-home/errors` with stable `urn:secure-home:problem:...` URIs,
non-overlapping error codes distinguishing `unknown`, `unavailable`, `ambiguous`,
`stale`, `denied`, `binding_failure`, and `dependency_unavailable`, warning
helpers (`freshness.stale`, `state.unavailable`), and degraded-mode resolution
where `BOUNDED` resolves to `FAIL_CLOSED` until U1 is closed by an ADR and
unclassified capabilities fail closed.

#### Scenario: Bounded degraded mode resolves to fail closed

- **GIVEN** an operation declared as `BOUNDED` during an authorization outage
- **WHEN** resolved via `classifyDegradedOperation`
- **THEN** `effectivePosture` is `"FAIL_CLOSED"`, `permitted` is `false`,
  `u1BoundedFallbackApplied` is `true`, and the unavailable dependency is named

#### Scenario: Denial problem without deciding control is refused

- **GIVEN** a call to `createProblemDetails` for `authorization.denied` without
  a valid `deciding_control`
- **WHEN** constructing the problem details object
- **THEN** construction throws an error rather than emitting a reasonless denial

### Requirement: Fail-Closed Projection Configuration and Query AST Validation

The system SHALL provide framework- and storage-neutral `defineProjectionConfig`
and `validateQueryAst` in `@secure-home/query-model` that enforce declared
selectable fields, per-field filter operators, sortable fields, mandatory unique
tie-breaker in `defaultSort`, bounded include depth/items/cost, `maxPageSize`,
and `countMode` defaulting to `"none"`, rejecting any undeclared field, operator,
sort, or include with zero SQL or ORM constructs.

#### Scenario: Undeclared field or disallowed operator is rejected

- **GIVEN** a projection configuration and a query requesting an undeclared field,
  disallowed filter operator, non-sortable field, or include exceeding cost/depth
- **WHEN** validated via `validateQueryAst`
- **THEN** validation returns `{ ok: false }` naming each violation and never
  silently drops or passes through undeclared elements

#### Scenario: Projection config without unique defaultSort tie-breaker is rejected

- **GIVEN** a projection config whose `defaultSort` does not end in a field
  marked `uniqueTieBreaker: true`
- **WHEN** passed to `defineProjectionConfig`
- **THEN** definition throws a `ProjectionConfigError`

### Requirement: Framework-Neutral Operation Contracts and OpenAPI 3.1 Projection

The system SHALL provide `defineOperation`, `defineOperationCatalog`, the
read-only `GetGarageDoorState` operation contract, and deterministic OpenAPI 3.1
schema projection in `@secure-home/api-contracts` without NestJS, Fastify, or
Ajv dependencies, enforcing unique `operationId`, no request body on `GET`/`HEAD`,
exact path-parameter alignment with zero optional path parameters, refusal of
`EMERGENCY` on API operations, explicit MCP eligibility metadata, and
single-source Zod schema projection.

#### Scenario: Optional path parameter or GET request body fails contract validation

- **GIVEN** an operation definition with `method: "GET"` and a `body` schema, or
  a `params` schema containing an optional field or mismatched route placeholder
- **WHEN** passed to `defineOperation`
- **THEN** definition throws an `OperationContractError`

#### Scenario: Single-source OpenAPI 3.1 projection for GetGarageDoorState

- **GIVEN** `HOUSEHOLD_OPERATION_CATALOG` containing `GetGarageDoorState`
- **WHEN** projected via `projectOpenApiDocument`
- **THEN** the resulting OpenAPI 3.1.0 document is deterministic, contains no
  `requestBody` on `GET`, marks `doorId` required, projects schemas directly from
  the authored Zod definitions, validates all schema examples against their Zod
  schemas, and keeps `mcpAllowlist` empty while `GetGarageDoorState.mcp.eligible`
  is `false`

### Requirement: Generated Schema Corpus Integrity and Runner Identity Immutability

The system SHALL generate draft-2020-12 JSON Schemas into `schemas/` strictly
from `@secure-home/contracts` and `@secure-home/events`, ensure strict object
generation (`additionalProperties: false`), zero credential-value slots, zero
provider/framework names in structural positions, exact corpus equality
(`generated == committed == identity-ledger`), and byte-identical preservation of
all 11 previously accepted runner schema identities.

#### Scenario: Append-only ledger preserves all 11 runner identities

- **GIVEN** the updated `schemas/` directory and `schemas/identity-ledger.json`
- **WHEN** the contract and event conformance suites run
- **THEN** all 11 existing runner identities retain their exact historical
  digests, every new household schema matches its generated bytes and appended
  ledger digest, and every new schema directory has a `README.md`

---

## Failure Semantics

| Condition | Required outcome | Classification |
|---|---|---|
| Extra field on strict contract or payload on authz request | Zod parse rejection | change-attributable / caller input error |
| Missing `deciding_control` or `unavailable_dependency` where required | Rejection / fail closed | change-attributable |
| `BOUNDED` or unclassified capability during outage | Resolved to `FAIL_CLOSED` naming dependency | operational / fail-closed |
| Undeclared field/operator/sort/include in query AST | Rejected with structured field errors | caller input error / fail-closed |
| Optional path param, GET body, duplicate `operationId`, or unrepresentable Zod schema | Refused at contract/catalog definition time | change-attributable |
| Drift between Zod source, `schemas/`, and `identity-ledger.json` | Conformance test failure | change-attributable |

## Compatibility

- All 11 existing runner schema files under `schemas/` and their 11 entries in
  `schemas/identity-ledger.json` MUST remain byte-identical.
- All existing exports of `@secure-home/contracts` and `@secure-home/events` MUST
  remain source- and type-compatible.
- All audited `tsc` command bodies and `tsconfig*.json` files in
  `tests/evidence/ts7-compatibility-audit.json` MUST remain unchanged.

## Deferred Behavior

- NestJS controllers, pipes, decorators, and live HTTP routing for
  `GetGarageDoorState` — deferred to #29 and #35 (`services/control-plane`).
- Persistence toolkit, database tables, migrations, and query-AST-to-SQL
  compilation — deferred pending ADR closing U11.
- Bounded offline authorization mechanism — deferred pending ADR closing U1.
- MCP tool generation and allowlist promotion — deferred to MCP runtime issue.
- Physical device actuation and action canonicalization schemas — deferred to
  actuation vertical slice issues.
