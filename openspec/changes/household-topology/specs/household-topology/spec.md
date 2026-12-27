# Household Topology

## Purpose

Defines the canonical household topology configuration schema, mandatory
sensitivity floor enforcement, zero-credential/zero-live-state hygiene,
deterministic reference resolution with explicit ambiguity handling, and offline
substrate registry drift detection (GitHub issue #30).

---

## ADDED Requirements

### Requirement: Canonical Provider-Neutral Topology Schema and Hygiene

The control-plane topology module (`services/control-plane/src/topology/`) SHALL
validate static household topology configuration against strict Zod schemas for
`home`, `area`, `device`, and `entity` records using canonical
`PlatformResourceId` identifiers from `@secure-home/contracts`, while isolating
device-substrate identifiers strictly in mapping metadata and rejecting
credentials, live state, unknown fields, prototype keys, and broken references.

#### Scenario: Valid topology parses, freezes, and projects to HouseholdResourceRef

- **GIVEN** a valid single-garage household topology configuration containing
  canonical homes, areas, devices, entities, aliases, and explicit sensitivities
- **WHEN** `parseHouseholdTopology` or `parseHouseholdTopologyJson` is executed
- **THEN** it returns a deeply frozen `HouseholdTopology`
- **AND** `toHouseholdResourceRef` projects every home, area, device, and entity
  into a valid `@secure-home/contracts` `HouseholdResourceRef` containing zero
  substrate identifiers

#### Scenario: Credentials, live state, and prototype keys are rejected without echoing secrets

- **GIVEN** raw topology input containing credential field names, credential-bearing
  URLs or token shapes, live device state fields (`current_state`, `position`,
  `last_changed`, `battery_level`), or prototype keys (`__proto__`,
  `constructor`, `prototype`)
- **WHEN** `parseHouseholdTopology` or `parseHouseholdTopologyJson` is executed
- **THEN** it throws a `TopologyValidationError` with deterministic issue codes
- **AND** the thrown error message never echoes rejected credential values

#### Scenario: Referential integrity and uniqueness defects fail closed

- **GIVEN** topology input with duplicate canonical IDs, duplicate substrate
  bindings, raw Home Assistant entity IDs used as canonical IDs, dangling
  home/area/device references, inconsistent parent hierarchy, or invalid
  `primary_entity_id`
- **WHEN** `parseHouseholdTopology` is executed
- **THEN** it throws a `TopologyValidationError` naming every violated path and
  code

### Requirement: Mandatory Sensitivity Floor Enforcement

The topology validator SHALL enforce explicit minimum sensitivity floors for all
sensitive capability classes (`capability:garage_door`, `capability:lock`,
`capability:alarm`, `capability:camera`, `capability:presence`,
`capability:access_history`) and SHALL never silently downgrade sensitive
resources to `non-sensitive` or allow an entity to declare a lower sensitivity
than its enclosing device.

#### Scenario: Downgrading a sensitive capability class to non-sensitive is rejected

- **GIVEN** a device or entity with capability class `capability:camera`,
  `capability:presence`, `capability:access_history`, `capability:lock`,
  `capability:alarm`, or `capability:garage_door` declared with
  `sensitivity: "non-sensitive"`
- **WHEN** `parseHouseholdTopology` is executed
- **THEN** it throws `TopologyValidationError` with code
  `sensitivity_floor_violation`

#### Scenario: Entity sensitivity below enclosing device sensitivity is rejected

- **GIVEN** a `high-risk` device whose bound entity declares
  `sensitivity: "household-sensitive"`
- **WHEN** `parseHouseholdTopology` is executed
- **THEN** it throws `TopologyValidationError` with code
  `entity_sensitivity_below_device`

### Requirement: Deterministic Reference Resolution and Explicit Ambiguity Handling

The topology resolver SHALL resolve household references using exact normalized
lookup only (trim, collapse internal ASCII whitespace, lowercase) over canonical
IDs, configured names, and explicit aliases, backed by prototype-safe `Map`
indexes, with deterministic entity-selection precedence and explicit `ambiguous`
or `not_found` outcomes — never fuzzy matching or arbitrary tie-breaking.

#### Scenario: Single-garage household resolves "garage door" uniquely

- **GIVEN** `SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY`
- **WHEN** `resolveTopologyReference` is invoked with `"garage door"` (with any
  casing or surrounding/internal ASCII whitespace)
- **THEN** it returns `outcome: "resolved"` naming `door:garage-main`, primary
  entity `entity:garage-main-cover`, `substrate_entity_id: "cover.main_garage_door"`,
  and `secondary_entities` containing the contact sensor

#### Scenario: Multi-garage household reports explicit ambiguity for unqualified "garage door"

- **GIVEN** `MULTI_GARAGE_HOUSEHOLD_TOPOLOGY` with two garage doors sharing the
  `"garage door"` alias
- **WHEN** `resolveTopologyReference` is invoked with unqualified `"garage door"`
- **THEN** it returns `outcome: "ambiguous"` with `reason_code: "ambiguous_alias"`
  listing both `door:garage-left` and `door:garage-right` in deterministic order
- **AND** explicit disambiguation (`"left garage door"`, `"east garage door"`,
  canonical ID, or `area: "west bay"`) returns `outcome: "resolved"`

#### Scenario: Equal-priority primary entities without primary_entity_id return explicit ambiguity

- **GIVEN** a device without `primary_entity_id` that has two `role: "primary"`
  entities with equal `priority`
- **WHEN** `resolveTopologyReference` resolves that device
- **THEN** it returns `outcome: "ambiguous"` with
  `reason_code: "multiple_primary_entities"` listing both entity candidates

#### Scenario: Typos, raw substrate IDs, and prototype keys never fuzzy-match

- **GIVEN** a validated topology index
- **WHEN** `resolveTopologyReference` is invoked with typos (`"garag dor"`),
  raw substrate entity IDs (`"cover.main_garage_door"`), or prototype keys
  (`"__proto__"`, `"constructor"`, `"toString"`)
- **THEN** it returns `outcome: "not_found"` with `reason_code: "unknown_reference"`

### Requirement: Offline Substrate Registry Drift Detection

The topology drift detector SHALL compare a validated `HouseholdTopology`
against an immutable `SubstrateRegistrySnapshot` without mutating either input
and SHALL produce a deterministically ordered `TopologyDriftReport` classifying
missing entities, disabled/hidden entities, area/device re-bindings, missing
devices/areas, and unmapped sensitive-domain entities.

#### Scenario: Clean registry snapshot reports zero drift

- **GIVEN** `SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY` and `SINGLE_GARAGE_CLEAN_SNAPSHOT`
- **WHEN** `detectTopologyDrift` is executed
- **THEN** it returns `hasDrift: false`, `hasBreakingDrift: false`, and an empty
  `findings` array

#### Scenario: Drifted registry snapshot reports all drift classes in stable sorted order

- **GIVEN** `SINGLE_GARAGE_HOUSEHOLD_TOPOLOGY` and `SINGLE_GARAGE_DRIFTED_SNAPSHOT`
- **WHEN** `detectTopologyDrift` is executed regardless of snapshot element order
- **THEN** it reports every drift class (`missing_entity`,
  `disabled_or_hidden_entity`, `entity_area_changed`, `entity_device_changed`,
  `missing_device`, `device_area_changed`, `missing_area`,
  `unmapped_sensitive_entity`) sorted deterministically by severity, kind,
  canonical resource ID, and substrate ID
- **AND** ignores unmapped non-sensitive entities while flagging unmapped
  sensitive-domain entities (`cover`, `lock`, `alarm_control_panel`, `camera`,
  `person`, `device_tracker`)
