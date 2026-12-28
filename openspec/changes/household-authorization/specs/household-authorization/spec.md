# Household Authorization

## Purpose

Defines the versioned offline OpenFGA `schema 1.1` household relationship model,
self-contained DSL syntax and invariant validation, contract-aligned
payload-free `HouseholdAuthorizationPort`, deterministic offline reference tuple
evaluator, fail-closed `indeterminate` handling, and typed audit integration
seam (GitHub issue #33).

---

## ADDED Requirements

### Requirement: Canonical Versioned OpenFGA Schema 1.1 Household Model and Offline Validator

The control-plane authorization module (`services/control-plane/src/authorization/`)
SHALL maintain a canonical, versioned (`1.0.0`) OpenFGA `schema 1.1` model file
(`household-model.fga`) verified offline by a zero-dependency DSL parser and
invariant checker (`fga-model-validator.ts`) without requiring any external
`openfga` npm package or live OpenFGA server.

#### Scenario: Canonical household-model.fga parses cleanly and satisfies household invariants

- **GIVEN** `services/control-plane/src/authorization/household-model.fga`
- **WHEN** `readHouseholdModelFgaFile`, `parseFgaModelDsl`, and
  `validateHouseholdModelInvariants` execute
- **THEN** the file matches `HOUSEHOLD_MODEL_DSL` byte-for-byte
- **AND** declares `schema 1.1`, distinct `user`, `service`, and `agent`
  principal types, `home`, `area`, `device`, `entity`, and `capability_class`
  resource types, explicit `agent#delegated_to` and `agent#can_act_for`
  relations, operation-scoped `capability_class#can_invoke_read` /
  `can_invoke_actuate_safe` / `can_invoke_actuate_dangerous` /
  `can_invoke_capability`, `not_expired` condition with
  `requested_at < expires_at`, and separated read/actuation relations
- **AND** contains zero coarse shared-edge route types and zero public wildcards

#### Scenario: Mutated or invalid OpenFGA DSL fails validation

- **GIVEN** an OpenFGA DSL containing an unsupported schema version, undeclared
  target type or condition, non-direct TTU tupleset, coarse `api_surface` type,
  public wildcard grant, or a privilege leak from `autonomous_reader` or
  `guest` into `can_read_sensitive`
- **WHEN** `parseFgaModelDsl` and `validateHouseholdModelInvariants` execute
- **THEN** validation throws `FgaModelValidationError` naming the violated rule

### Requirement: Payload-Free Contract-Aligned HouseholdAuthorizationPort

`HouseholdAuthorizationPort` SHALL strictly validate incoming requests against
`@secure-home/contracts`'s `AuthorizationDecisionRequest`, structurally reject
any request body, household payload, device command, credential field, unknown
field, or prototype key (`__proto__`, `constructor`, `prototype`) BEFORE
reaching any authorization evaluator, and return strictly validated
`AuthorizationDecision` outcomes (`permit` | `deny` | fail-closed
`indeterminate`).

#### Scenario: Payload, command, credential, and prototype-key injection fails before evaluation

- **GIVEN** an `AuthorizationDecisionRequest` augmented with `body`, `payload`,
  `command`, `deviceCommand`, nested `state`, a credential field, `__proto__`,
  `constructor`, or an unknown extra property
- **WHEN** `authorize()` is called on `OpenFgaReferenceAuthorizationAdapter` or
  `FailClosedHouseholdAuthorizationPort`
- **THEN** it rejects with `HouseholdAuthorizationValidationError`
- **AND** the underlying authorization evaluator is invoked zero times
- **AND** rejected credential values are never echoed in error messages

### Requirement: Household Hierarchy, Explicit Agent Delegation, Sensitivity Tiers, and Guest Expiry

The deterministic offline reference adapter (`OpenFgaReferenceAuthorizationAdapter`)
SHALL evaluate relationship tuples directly against the parsed
`household-model.fga` AST with zero decision caching, enforcing household
hierarchy inheritance, 3-step explicit agent delegation, unconditional
autonomous-agent sensitive denial, sensitivity separation, and strict
`requested_at < expires_at` guest expiry.

#### Scenario: Homeowner inherits permission across home -> area -> device -> entity

- **GIVEN** `user:homeowner` is `owner` on `home:primary` with `area:garage` ->
  `door:garage-main` -> `entity:garage-main-cover`
- **WHEN** `user:homeowner` requests `household.garage.read` on
  `door:garage-main` or `entity:garage-main-cover`
- **THEN** `authorize()` returns `verdict: "permit"` with
  `policy_model_version: "1.0.0"`, `deciding_control: "authorization"`,
  `reason_code: "relationship_permitted"`, and a unique `decision_id`

#### Scenario: Explicit agent delegation requires delegation, capability scope, and actor authority

- **GIVEN** an `agent` principal with `acting.kind === "delegated"`
- **WHEN** `agent:home-status` acts for `user:homeowner` on `door:garage-main`
  with valid `delegated_to` and operation-scoped `can_invoke_read` tuples
- **THEN** `authorize()` returns `verdict: "permit"`
- **WHEN** delegation is absent (`agent:rogue`), expired
  (`agent:expired-delegate`), capability class is missing, or the actor is
  unauthorized (`user:neighbor` or `user:guest-expired`)
- **THEN** `authorize()` returns `verdict: "deny"` with explicit reason code
  (`delegation_missing`, `delegation_denied`, `capability_missing`, or
  `actor_unauthorized`)

#### Scenario: Autonomous agents are denied household-sensitive and high-risk operations

- **GIVEN** `agent:home-status` with `acting: { kind: "autonomous" }`
- **WHEN** requesting `household.garage.read` on `door:garage-main` or
  `household.camera.read` on `camera:front-porch`
- **THEN** `authorize()` returns `verdict: "deny"` with
  `reason_code: "autonomous_not_permitted"`
- **WHEN** requesting `household.sensor.read` on explicitly granted
  `non-sensitive` `sensor:garage-temp`
- **THEN** `authorize()` returns `verdict: "permit"`

#### Scenario: Guest expiry boundary is strictly half-open (requested_at < expires_at)

- **GIVEN** `user:guest-active` granted time-bounded access expiring at
  `2026-08-06T18:00:00Z`
- **WHEN** `requested_at` is `2026-08-06T17:59:59Z`
- **THEN** `authorize()` returns `verdict: "permit"`
- **WHEN** `requested_at` is `2026-08-06T18:00:00Z` or `2026-08-06T18:00:01Z`
- **THEN** `authorize()` returns `verdict: "deny"`

### Requirement: Fail-Closed Indeterminate Posture, Zero Caching, and Correlated Audit Propagation

Default `AuthorizationModule` binding SHALL remain strictly fail-closed,
indeterminate PDP outages and model mismatches SHALL return `verdict:
"indeterminate"` naming `unavailable_dependency: "policy-decision-point"` with
`isHouseholdAuthorizationPermit` returning `false`, zero decisions SHALL be
cached across calls, and every decision SHALL emit a correlated audit entry
before returning while propagating any audit sink failure.

#### Scenario: PDP unavailable and model mismatch fail closed without serving cached permits

- **GIVEN** an adapter that previously rendered `verdict: "permit"` for
  `user:homeowner`
- **WHEN** availability transitions to `"unavailable"` or `"model_mismatch"` or
  the homeowner tuple is removed
- **THEN** the immediately following `authorize()` call returns
  `verdict: "indeterminate"` (with `unavailable_dependency:
  "policy-decision-point"`) or `verdict: "deny"` respectively
- **AND** `isHouseholdAuthorizationPermit` evaluates to `false`

#### Scenario: Every authorization decision emits a correlated typed household.authz.decided audit record, buffers during outage, and propagates overflow/sink errors

- **GIVEN** an `AuthorizationAuditRecorder` backed by `InMemoryHouseholdAuditSink`
  or `BufferedHouseholdAuditSink` (`createHouseholdAuditSinkAuthorizationRecorder`
  or `createTraceAuthorizationAuditRecorder`)
- **WHEN** `permit`, `deny`, or `indeterminate` decisions are rendered
- **THEN** each decision emits a schema-validated `@secure-home/events`
  `household.authz.decided` record carrying `decision_id`, `request_id`,
  `correlation_id`, causal `causation_id`, `principal` (with delegated/autonomous
  `acting`), optional `agent_provenance`, `resource`, `action`,
  `policy_model_version`, `deciding_control`, `reason_code`, and
  `unavailable_dependency` (when indeterminate)
- **AND** during primary audit sink outage, `BufferedHouseholdAuditSink` buffers
  events locally with an explicit `audit.buffered` warning and replays in strict
  FIFO order on recovery with zero duplicates
- **AND** if the audit sink rejects or local buffer overflows with
  `AuditBufferOverflowError`, `authorize()` fails closed by propagating that
  error rather than silently returning a decision
