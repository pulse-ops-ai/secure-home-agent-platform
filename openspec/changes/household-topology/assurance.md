# Assurance Plan: household-topology

## Purpose

Defines the critical invariants, hostile inputs, proof obligations, and
verification plan proving that `household-topology` (GitHub issue #30) meets all
functional, security, and repository conformance requirements.

---

## Risk Classification

**Risk:** `medium`

### Rationale

Household topology governs how natural references map to physical devices,
enforces sensitivity floors feeding downstream authorization/safety policy, and
isolates Home Assistant identifiers from canonical platform identities. Errors
here could cause mis-targeted device lookups or weakened sensitivity
classification, though this change introduces no live network integration,
credentials, persistence, or device actuation.

## Critical Invariants

| ID | Invariant | Class |
|---|---|---|
| HT-INV-001 | Sensitive capability classes (`garage_door`, `lock`, `alarm`, `camera`, `presence`, `access_history`) can never be declared `non-sensitive`, and no entity can declare a sensitivity lower than its enclosing device. | security |
| HT-INV-002 | Static topology input rejects credentials, token-bearing URLs/values, live-state fields, unknown keys, and prototype-pollution keys (`__proto__`, `constructor`, `prototype`) without echoing secret values. | security |
| HT-INV-003 | Canonical `PlatformResourceId`s are globally unique, referentially consistent across home/area/device/entity hierarchy, and never accept raw Home Assistant entity IDs or leak substrate IDs into `HouseholdResourceRef`. | architecture / trust |
| HT-INV-004 | Resolution uses exact normalized lookup on `Map`-backed indexes only — zero fuzzy matching, zero prototype-key collisions, and explicit `ambiguous` listing every tied candidate rather than arbitrary selection. | behavior / safety |
| HT-INV-005 | Registry drift detection is pure, read-only, deterministic regardless of snapshot input ordering, and classifies all 8 drift classes including unmapped sensitive-domain entities. | behavior |
| HT-INV-006 | Workspace layering, Syncpack, Prettier, Oxlint, TS7 frozen config/command identity, secret scan, and existing control-plane tests remain 100% green with zero new external npm dependencies. | compatibility / governance |

## Proof Obligations

| Invariant | Proof Class | Verification Target |
|---|---|---|
| HT-INV-001 | exhaustive capability-floor + device/entity downgrade tests | `services/control-plane/src/topology/topology.test.ts` |
| HT-INV-002 | hostile credential, URL, live-state, unknown-key, and prototype-key fixtures | `services/control-plane/src/topology/topology.test.ts` |
| HT-INV-003 | referential integrity, duplicate binding, and `HouseholdResourceRef.parse` projection tests | `services/control-plane/src/topology/topology.test.ts` |
| HT-INV-004 | single-garage, multi-garage ambiguity, entity precedence, equal-priority tie, typo/non-fuzzy, and `Object.prototype` query tests | `services/control-plane/src/topology/resolver.test.ts` |
| HT-INV-005 | clean snapshot, full 8-class drifted snapshot, warning-only snapshot, permutation invariance, and strict snapshot schema tests | `services/control-plane/src/topology/drift.test.ts` |
| HT-INV-006 | repository conformance, TS7, workspace, import, scaffold, and secret-scan gates | Full local validation command list |

## Hostile Corpus

- Credential field names (`api_key`, `ha_token`, `client_secret`, `user_password`, `auth_credential`, `authorization`, `session_cookie`, `private_key`) constructed without literal secret assignments.
- Credential-bearing URLs (`https://user:pass@host`), query token URLs, Bearer headers, and JWT-shaped strings inside topology labels/aliases.
- Live-state/telemetry keys (`current_state`, `live_state`, `state`, `last_changed`, `last_updated`, `observed_at`, `position`, `battery_level`, `attributes`, `freshness`).
- Prototype-pollution payloads via `JSON.parse` (`{"__proto__": ...}`) and plain objects (`constructor`, `prototype`), plus resolver queries for `__proto__`, `constructor`, `prototype`, `toString`, `valueOf`, `hasOwnProperty`.
- Typos and near-miss strings (`"garag dor"`, `"garage doors"`, `"garage"`, `"door:garage-mai"`).
- Raw substrate entity IDs used as canonical platform IDs or passed to the household reference resolver.

## Property Tests

`not_applicable` — deterministic permutation invariance for drift finding ordering and exhaustive parameterized cases over all sensitive capability classes, hostile key classes, and precedence branches provide direct coverage without nondeterministic fuzzing.

## Rollout and Rollback

`not_applicable` — self-contained offline module inside `services/control-plane/src/topology/` with no deployment or runtime state mutation; rollback is reverting the branch commit.

## Knowledge Promotion Determination (ADR-0014)

`not_promoted` — this module implements Issue #30 and accepted ADR-0008 §5 / ADR-0012 directly without establishing a new cross-cutting platform invariant requiring a new knowledge bundle.
