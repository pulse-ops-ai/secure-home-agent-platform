# Implementation Tasks: pi-reproducible-infrastructure

## Contract

Implementation is governed by:

- `proposal.md`
- `specs/pi-reproducible-infrastructure/spec.md`
- `design.md`
- `assurance.md`

---

## Implementation Authorization

This section RECORDS external authorization. It can never create it.

### External authority

| Field | Value |
|---|---|
| Source type | `user_task` |
| Source id / link | Assignment 10 Track 3 — Reproducible Pi Infrastructure (branch `feat/pi-reproducible-infrastructure` from PR #172 @ `297e9d4`) |
| Authorized scope | PR-1 only: inert host templates, SHA-256 baseline manifest, offline-testable operator scripts under `deploy/pi/`, offline disposable-fixture test suite (`tests/test_pi_infrastructure.py`), and operational runbooks under `docs/operations/` |
| Constraints | Use `deploy/pi/` (no `infra/`); zero live host mutation; zero secrets/real IPs/MACs/tailnets; no Home Assistant config; do not edit `deploy/AGENTS.md` or `docs/decisions/`; clearly separate offline fixture tests from unexecuted live hardware drills |
| Owner | Repository owner via Assignment 10 Track 3 orchestration |
| Recorded at | 2026-12-28 |

### Status

**`AUTHORIZED_WITH_EXPLICIT_DEFERRED_ITEMS`**

Explicitly deferred items (outside PR-1 authority):
- Live execution of `prepare-host.sh` and physical power-loss / replacement-NVMe
  recovery drill on `home-agent-pi` (deferred to owner-authorized live
  maintenance window).
- Live container launch and credential provisioning (deferred to Proposed
  ADR-0025, Proposed ADR-0026, and explicit deployment authorization).

---

## Landing Plan

| Landing | Ships | Authority posture | Completion condition |
|---|---|---|---|
| PR-1 | Managed `deploy/pi/` templates, `host-baseline.manifest.json`, 5 operator scripts, `tests/test_pi_infrastructure.py`, and `docs/operations/pi-recovery-and-reproducibility.md` | inert (offline verified only) | All PR-1 tasks, offline fixture proofs, OpenSpec strict validation, and repo gates green |

---

# PR-1 — Reproducible Pi Host Baseline & Offline Verification

## Completion Definition

PR-1 is complete only when all managed templates, manifest, operator scripts,
offline disposable-fixture tests, documentation updates, and repository checks
pass with zero live host mutations.

---

## 1. Host Templates, Manifest, and Operator Entry Points

- [x] **1.1 Add version-controlled host templates and SHA-256 manifest**
  <!-- agent-task: 1.1 paths=deploy/pi/** checks=validate-config risk=medium prerequisites=none -->

  **Implements**
  - Requirement: Declarative SHA-256 Host Baseline Manifest and Static Validation
  - Invariant(s): `INV-PI-01`, `INV-PI-02`, `INV-PI-09`

  **Proof required**
  - `EX-01`, `ADV-01`, `MUT-01`

- [x] **1.2 Implement offline static validator (`deploy/pi/validate-config.sh`)**
  <!-- agent-task: 1.2 paths=deploy/pi/validate-config.sh checks=validate-config risk=medium prerequisites=1.1 -->

  **Implements**
  - Requirement: Declarative SHA-256 Host Baseline Manifest and Static Validation
  - Invariant(s): `INV-PI-02`, `INV-PI-09`

  **Proof required**
  - `EX-01`, `ADV-01`

- [x] **1.3 Implement idempotent host preparer (`deploy/pi/prepare-host.sh`)**
  <!-- agent-task: 1.3 paths=deploy/pi/prepare-host.sh checks=pytest risk=medium prerequisites=1.1 -->

  **Implements**
  - Requirement: Safe Idempotent Host Preparation and Non-Secret Provenance
  - Invariant(s): `INV-PI-03`, `INV-PI-04`, `INV-PI-05`

  **Proof required**
  - `EX-02`, `ADV-02`, `ADV-03`

- [x] **1.4 Implement configuration drift detector (`deploy/pi/check-drift.sh`)**
  <!-- agent-task: 1.4 paths=deploy/pi/check-drift.sh checks=pytest risk=medium prerequisites=1.1,1.3 -->

  **Implements**
  - Requirement: Deterministic Configuration Drift Detection
  - Invariant(s): `INV-PI-06`

  **Proof required**
  - `EX-03`, `MUT-01`, `MUT-02`

- [x] **1.5 Upgrade host readiness verifier (`deploy/pi/verify-host-readiness.sh`)**
  <!-- agent-task: 1.5 paths=deploy/pi/verify-host-readiness.sh checks=pytest risk=medium prerequisites=1.1 -->

  **Implements**
  - Requirement: Accurate Readiness Verification for Raspberry Pi OS Empirical Gaps
  - Invariant(s): `INV-PI-07`

  **Proof required**
  - `EX-04`, `ADV-04`, `ADV-05`, `MUT-03`

- [x] **1.6 Implement encrypted backup & staging restore verifier (`deploy/pi/backup-verify.sh`)**
  <!-- agent-task: 1.6 paths=deploy/pi/backup-verify.sh checks=pytest risk=medium prerequisites=none -->

  **Implements**
  - Requirement: Verifiable Encrypted Backup and Staging Restore Without Secret Leakage
  - Invariant(s): `INV-PI-08`

  **Proof required**
  - `EX-05`, `ADV-06`

- [x] **1.7 Align operational runbooks and README documentation**
  <!-- agent-task: 1.7 paths=docs/operations/**,deploy/pi/README.md,deploy/README.md checks=validate-scaffold risk=low prerequisites=1.1,1.2,1.3,1.4,1.5,1.6 -->

  **Implements**
  - Requirement: Documentation alignment, IaC rationale, APT provenance, Tailscale WAN-down resilience, and replacement-NVMe rebuild checklist
  - Invariant(s): `INV-PI-09`

  **Proof required**
  - `EX-06`

---

## 2. Verification Net for PR-1

- [x] **2.1 Implement offline disposable-fixture test suite (`tests/test_pi_infrastructure.py`)**
  <!-- agent-task: 2.1 paths=tests/test_pi_infrastructure.py checks=pytest,ruff,mypy risk=medium prerequisites=1.2,1.3,1.4,1.5,1.6,1.7 -->

  **Proves**
  - `EX-01` through `EX-06`, `ADV-01` through `ADV-06`, `MUT-01` through `MUT-03`

---

## PR-1 Completion Gate

- [x] Every PR-1 implementation task is complete.
- [x] Every PR-1 current-scope scenario is proven via offline disposable fixtures.
- [x] OpenSpec strict validation (`openspec validate pi-reproducible-infrastructure --strict`) passes.
- [x] All deterministic repository gates pass (`validate-config.sh`, `ruff`, `mypy`, `pytest`, `format:check`, `check:workspace`, `check:imports`, `check:lint-policy`, `validate-scaffold.sh`, `scan-secrets.sh`).
- [x] Live hardware execution and physical recovery drills remain explicitly deferred and clearly distinguished from offline fixture verification.
