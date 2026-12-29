"""Measured per-test and per-module duration weights for CI pytest sharding.

Used by ``tests/ci_sharding.py`` to drive deterministic Longest-Processing-Time-first
(LPT) bin packing across the unconditional CI governance test shards.

Weights represent empirical marginal test execution duration in seconds (``call`` +
function-scoped setup, excluding one-time session/module fixture setup spikes) measured
across the full suite via ``pytest --durations=0 --durations-min=0.0``.

Lookup precedence in ``ci_sharding.resolve_item_weight``:
1. Exact test nodeid in ``NODE_WEIGHTS`` (all tests >= 1.00s, covering >90% of runtime).
2. Per-module fallback in ``MODULE_DEFAULT_WEIGHTS`` (mean of remaining tests in that
   module, or module median when all tests in the module exceed the override threshold).
3. Global ``DEFAULT_TEST_WEIGHT`` for tests in newly added modules so bursts of new
   unmeasured tests spread evenly across all shards.
"""

from __future__ import annotations

from typing import Final

DEFAULT_TEST_WEIGHT: Final[float] = 1.0

MODULE_DEFAULT_WEIGHTS: Final[dict[str, float]] = {
    "tests/framework-conformance/test_cancellation.py": 0.08,
    "tests/framework-conformance/test_cannot_widen.py": 0.08,
    "tests/framework-conformance/test_execution_port_conformance.py": 0.30,
    "tests/framework-conformance/test_failure_paths.py": 0.06,
    "tests/framework-conformance/test_identical_contract.py": 0.14,
    "tests/framework-conformance/test_spi_tether.py": 0.02,
    "tests/framework-conformance/test_unlaunchability.py": 0.02,
    "tests/framework-conformance/test_wire_contract.py": 0.08,
    "tests/test_affected_targets.py": 0.06,
    "tests/test_ci_sharding.py": 0.10,
    "tests/test_documentation_authority.py": 0.02,
    "tests/test_engine_retirement.py": 0.36,
    "tests/test_governance_acceptance_audit.py": 0.29,
    "tests/test_governance_post_activation_evolution.py": 0.15,
    "tests/test_governance_state.py": 0.39,
    "tests/test_image_impact.py": 0.22,
    "tests/test_image_lineage.py": 0.05,
    "tests/test_knowledge_catalog.py": 0.06,
    "tests/test_knowledge_content.py": 0.08,
    "tests/test_openspec_boundary_review_pins.py": 0.17,
    "tests/test_openspec_candidate_workspace.py": 0.20,
    "tests/test_openspec_cli_conformance.py": 0.56,
    "tests/test_openspec_review_gate.py": 0.24,
    "tests/test_openspec_review_history.py": 0.06,
    "tests/test_openspec_scope2_sequence.py": 0.02,
    "tests/test_pi_infrastructure.py": 0.43,
    "tests/test_pr_merge_plan.py": 0.39,
    "tests/test_release_history.py": 0.11,
    "tests/test_secret_scanner.py": 0.03,
    "tests/test_set_releases.py": 0.07,
    "tests/test_source_imports.py": 0.35,
    "tests/test_toolchain_boundaries.py": 0.05,
    "tests/test_toolchain_maintenance_boundary.py": 0.04,
    "tests/test_ts7_compiler_authority.py": 0.03,
    "tests/test_ts7_emit_conformance.py": 0.18,
    "tests/test_ts7_emit_differential.py": 0.04,
    "tests/test_ts7_emit_lifecycle.py": 0.32,
    "tests/test_ts7_language_compatibility.py": 0.09,
    "tests/test_workspace_scaffold.py": 0.02,
}

NODE_WEIGHTS: Final[dict[str, float]] = {
    (
        "tests/framework-conformance/test_execution_port_conformance.py::test_hostile"
        "_forged_and_oversize_transcripts_preserve_authority_and_hygiene"
    ): 1.53,
    (
        "tests/framework-conformance/test_execution_port_conformance.py::test_substra"
        "te_cancellation_classifies_cancelled_identically_across_both_adapters"
    ): 1.04,
    "tests/test_ci_sharding.py::test_cli_refuses_malformed_or_empty_shards": 1.01,
    "tests/test_ci_sharding.py::test_sharding_is_deterministic_across_pythonhashseed": 1.92,
    "tests/test_engine_retirement.py::test_a_file_that_does_not_parse_fails_closed": 1.93,
    (
        "tests/test_engine_retirement.py::test_a_load_of_the_retired_package_is_caugh"
        "t[default import, the form that was already refused-import config from '@sec"
        "ure-home/eslint-config/library'\\nexport default config\\n-loads the retired p"
        'ackage "@secure-home/eslint-config"]'
    ): 1.85,
    (
        "tests/test_engine_retirement.py::test_a_load_of_the_retired_package_is_caugh"
        "t[dynamic import-export const load = async () => import('eslint')\\n-loads th"
        'e retired package "eslint"]'
    ): 1.80,
    (
        "tests/test_engine_retirement.py::test_a_load_of_the_retired_package_is_caugh"
        "t[named import from the retired family-import { x } from '@typescript-eslint"
        "/utils'\\nexport const a = x\\n-loads the retired package \"@typescript-eslint/"
        'utils"]'
    ): 1.47,
    (
        "tests/test_engine_retirement.py::test_a_load_of_the_retired_package_is_caugh"
        "t[re-export, which is an edge in the other direction-export { Linter } from "
        "'eslint'\\n-loads the retired package \"eslint\"]"
    ): 1.64,
    (
        "tests/test_engine_retirement.py::test_a_load_of_the_retired_package_is_caugh"
        "t[require call-const e = require('eslint')\\nexport default e\\n-loads the ret"
        'ired package "eslint"]'
    ): 1.40,
    (
        "tests/test_engine_retirement.py::test_a_load_of_the_retired_package_is_caugh"
        "t[side-effect import of a retired subpath-import '@secure-home/eslint-config"
        "/library'\\nexport const a = 1\\n-loads the retired package \"@secure-home/esli"
        'nt-config"]'
    ): 1.76,
    (
        "tests/test_engine_retirement.py::test_a_load_of_the_retired_package_is_caugh"
        "t[side-effect import of the engine-import 'eslint'\\nexport const a = 1\\n-loa"
        'ds the retired package "eslint"]'
    ): 1.59,
    (
        "tests/test_engine_retirement.py::test_a_load_of_the_retired_package_is_caugh"
        "t[type-only import, which still names the package-import type { Linter } fro"
        "m 'eslint'\\nexport type L = Linter\\n-loads the retired package \"eslint\"]"
    ): 1.62,
    (
        "tests/test_engine_retirement.py::test_a_side_effect_import_is_invisible_to_a"
        "_from_keyed_scan"
    ): 1.54,
    (
        "tests/test_engine_retirement.py::test_each_gate_refuses_only_its_own_questio"
        "n[literal retired import in a build config-packages/contracts/vitest.config."
        "ts-import 'eslint'\\nexport const a = 1\\n-False-True]"
    ): 2.70,
    (
        "tests/test_engine_retirement.py::test_each_gate_refuses_only_its_own_questio"
        "n[literal retired import in a test file-packages/contracts/src/probe.test.ts"
        "-import 'eslint'\\nexport const a = 1\\n-False-True]"
    ): 2.40,
    (
        "tests/test_engine_retirement.py::test_each_gate_refuses_only_its_own_questio"
        "n[literal retired import in production-packages/contracts/src/probe.ts-impor"
        "t 'eslint'\\nexport const a = 1\\n-False-True]"
    ): 2.58,
    (
        "tests/test_engine_retirement.py::test_each_gate_refuses_only_its_own_questio"
        "n[non-literal in a build config-packages/contracts/vitest.config.ts-export c"
        "onst load = (n: string) => import(n)\\n-False-False]"
    ): 2.99,
    (
        "tests/test_engine_retirement.py::test_each_gate_refuses_only_its_own_questio"
        "n[non-literal in a test file-packages/contracts/src/probe.test.ts-export con"
        "st load = (n: string) => import(n)\\n-False-False]"
    ): 2.39,
    (
        "tests/test_engine_retirement.py::test_each_gate_refuses_only_its_own_questio"
        "n[non-literal in production-packages/contracts/src/probe.ts-export const loa"
        "d = (n: string) => import(n)\\n-True-False]"
    ): 2.86,
    "tests/test_engine_retirement.py::test_the_committed_tree_has_no_residue[imports]": 1.38,
    (
        "tests/test_governance_post_activation_evolution.py::test_b4_adv_g22_blocks_w"
        "hitespace_inline_retained_and_archived_markers"
    ): 32.83,
    (
        "tests/test_governance_post_activation_evolution.py::test_b5_adv_g24_blocks_c"
        "ase_table_gate_node_comma_and_code_bypasses[docs/operations/b5-active.md-# D"
        "oc\\n\\nADR-0025 was Active.\\n]"
    ): 6.66,
    (
        "tests/test_governance_post_activation_evolution.py::test_b5_adv_g24_blocks_c"
        "ase_table_gate_node_comma_and_code_bypasses[docs/operations/b5-adr-table.md-"
        "# Doc\\n\\n| ADR | Status |\\n| --- | --- |\\n| ADR-0025 | Accepted |\\n]"
    ): 6.58,
    (
        "tests/test_governance_post_activation_evolution.py::test_b5_adv_g24_blocks_c"
        "ase_table_gate_node_comma_and_code_bypasses[docs/operations/b5-case-lower.md"
        "-# Doc\\n\\nADR-0025 is accepted.\\n]"
    ): 6.77,
    (
        "tests/test_governance_post_activation_evolution.py::test_b5_adv_g24_blocks_c"
        "ase_table_gate_node_comma_and_code_bypasses[docs/operations/b5-case-upper.md"
        "-# Doc\\n\\nADR-0025 is ACCEPTED.\\n]"
    ): 6.53,
    (
        "tests/test_governance_post_activation_evolution.py::test_b5_adv_g24_blocks_c"
        "ase_table_gate_node_comma_and_code_bypasses[docs/operations/b5-comma-after.m"
        "d-# Doc\\n\\nAfter deployment, ADR-0025 is Accepted.\\n]"
    ): 6.62,
    (
        "tests/test_governance_post_activation_evolution.py::test_b5_adv_g24_blocks_c"
        "ase_table_gate_node_comma_and_code_bypasses[docs/operations/b5-comma-when.md"
        "-# Doc\\n\\nWhen ready, U10 is resolved.\\n]"
    ): 6.85,
    (
        "tests/test_governance_post_activation_evolution.py::test_b5_adv_g24_blocks_c"
        "ase_table_gate_node_comma_and_code_bypasses[docs/operations/b5-gate.md-# Doc"
        "\\n\\nGATE-U4 is satisfied.\\n]"
    ): 6.87,
    (
        "tests/test_governance_post_activation_evolution.py::test_b5_adv_g24_blocks_c"
        "ase_table_gate_node_comma_and_code_bypasses[docs/operations/b5-id-state-tabl"
        "e.md-# Doc\\n\\n| ID | State |\\n| --- | --- |\\n| U10 | Resolved |\\n]"
    ): 6.68,
    (
        "tests/test_governance_post_activation_evolution.py::test_b5_adv_g24_blocks_c"
        "ase_table_gate_node_comma_and_code_bypasses[docs/operations/b5-node-complete"
        ".md-# Doc\\n\\nL8 is Complete.\\n]"
    ): 6.73,
    (
        "tests/test_governance_post_activation_evolution.py::test_b5_adv_g24_blocks_c"
        "ase_table_gate_node_comma_and_code_bypasses[docs/operations/b5-node-ready.md"
        "-# Doc\\n\\nL9 is Ready.\\n]"
    ): 6.56,
    (
        "tests/test_governance_post_activation_evolution.py::test_b5_adv_g24_blocks_c"
        "ase_table_gate_node_comma_and_code_bypasses[docs/operations/b5-u-title.md-# "
        "Doc\\n\\nU10 is Resolved.\\n]"
    ): 6.48,
    (
        "tests/test_governance_post_activation_evolution.py::test_b5_adv_g24_blocks_c"
        "ase_table_gate_node_comma_and_code_bypasses[docs/operations/b5-u-was.md-# Do"
        "c\\n\\nU10 was Closed.\\n]"
    ): 6.88,
    (
        "tests/test_governance_post_activation_evolution.py::test_b5_adv_g24_blocks_c"
        "ase_table_gate_node_comma_and_code_bypasses[docs/operations/b5-underscore.md"
        "-# Doc\\n\\nADR-0025 has been __Accepted__.\\n]"
    ): 6.59,
    (
        "tests/test_governance_post_activation_evolution.py::test_b5_adv_g24_blocks_c"
        "ase_table_gate_node_comma_and_code_bypasses[services/control-plane/src/sneak"
        "y.ts-// ADR-0014 is Accepted. U10 is resolved.\\nexport const ok = true\\n]"
    ): 6.80,
    (
        "tests/test_governance_post_activation_evolution.py::test_generalized_extract"
        "_proposals_source_extracts_all_proposed_adrs_and_fails_closed"
    ): 22.55,
    (
        "tests/test_governance_post_activation_evolution.py::test_negative_control_ac"
        "cepted_adr_byte_mutation_fails_closed[docs/decisions/ADR-0001-adopt-security"
        "-first-architecture.md]"
    ): 6.79,
    (
        "tests/test_governance_post_activation_evolution.py::test_negative_control_ac"
        "cepted_adr_byte_mutation_fails_closed[docs/decisions/ADR-0021-establish-mach"
        "ine-readable-governance-state.md]"
    ): 6.58,
    (
        "tests/test_governance_post_activation_evolution.py::test_negative_control_ac"
        "cepted_adr_byte_mutation_fails_closed[docs/decisions/ADR-0024-permit-one-ato"
        "mic-pre-registry-governance-acceptance-bridge.md]"
    ): 6.60,
    (
        "tests/test_governance_post_activation_evolution.py::test_negative_control_co"
        "pied_governed_lifecycle_assertion_fails_closed[README.md-\\nADR-0001 through "
        "ADR-0024 are Accepted.\\n]"
    ): 6.63,
    (
        "tests/test_governance_post_activation_evolution.py::test_negative_control_co"
        "pied_governed_lifecycle_assertion_fails_closed[README.md-\\nADR-0025 is Accep"
        "ted.\\n]"
    ): 6.70,
    (
        "tests/test_governance_post_activation_evolution.py::test_negative_control_co"
        "pied_governed_lifecycle_assertion_fails_closed[README.md-\\nU10 is resolved.\\"
        "n]"
    ): 6.82,
    (
        "tests/test_governance_post_activation_evolution.py::test_negative_control_co"
        "pied_governed_lifecycle_assertion_fails_closed[README.md-\\n| Question | Stat"
        "us |\\n| --- | --- |\\n| U10 | Resolved |\\n]"
    ): 6.81,
    (
        "tests/test_governance_post_activation_evolution.py::test_negative_control_co"
        "pied_governed_lifecycle_assertion_fails_closed[deploy/pi/new-template.conf-#"
        " U8 has been resolved.\\nMODE=readonly\\n]"
    ): 6.74,
    (
        "tests/test_governance_post_activation_evolution.py::test_negative_control_co"
        "pied_governed_lifecycle_assertion_fails_closed[docs/agents/new-role/README.m"
        "d-# New Role\\n\\nU10 is resolved for household deployments.\\n]"
    ): 6.73,
    (
        "tests/test_governance_post_activation_evolution.py::test_negative_control_co"
        "pied_governed_lifecycle_assertion_fails_closed[docs/operations/new-runbook.m"
        "d-# New Runbook\\n\\nADR-0025 is Accepted and drives this runbook.\\n]"
    ): 6.84,
    (
        "tests/test_governance_post_activation_evolution.py::test_negative_control_co"
        "pied_governed_lifecycle_assertion_fails_closed[docs/skills/new-skill/SKILL.m"
        "d-# New Skill\\n\\nADR-0001 through ADR-0024 remain all Accepted.\\n]"
    ): 6.67,
    (
        "tests/test_governance_post_activation_evolution.py::test_negative_control_de"
        "cision_index_historical_acceptance_tamper_fails_closed"
    ): 27.46,
    (
        "tests/test_governance_post_activation_evolution.py::test_negative_control_ge"
        "nerated_projection_mutation_and_markers_fail_closed"
    ): 22.56,
    (
        "tests/test_governance_post_activation_evolution.py::test_negative_control_un"
        "inventoried_tier1_surface_still_fails_adv_g46"
    ): 7.11,
    (
        "tests/test_governance_post_activation_evolution.py::test_negative_control_un"
        "linked_proposed_adr_header_fails_closed"
    ): 7.09,
    (
        "tests/test_governance_post_activation_evolution.py::test_post_activation_ben"
        "ign_pointer_update_and_archived_openspec_pass"
    ): 9.19,
    (
        "tests/test_governance_post_activation_evolution.py::test_post_activation_rou"
        "tine_product_evolution_passes[1-household-service-implementation-files0]"
    ): 9.31,
    (
        "tests/test_governance_post_activation_evolution.py::test_post_activation_rou"
        "tine_product_evolution_passes[2-new-engineering-agent-role-files1]"
    ): 9.43,
    (
        "tests/test_governance_post_activation_evolution.py::test_post_activation_rou"
        "tine_product_evolution_passes[3-portable-skill-files2]"
    ): 9.34,
    (
        "tests/test_governance_post_activation_evolution.py::test_post_activation_rou"
        "tine_product_evolution_passes[4-device-integration-files3]"
    ): 9.23,
    (
        "tests/test_governance_post_activation_evolution.py::test_post_activation_rou"
        "tine_product_evolution_passes[5-operational-runbook-files4]"
    ): 9.33,
    (
        "tests/test_governance_post_activation_evolution.py::test_post_activation_rou"
        "tine_product_evolution_passes[6-infrastructure-template-files5]"
    ): 9.50,
    (
        "tests/test_governance_post_activation_evolution.py::test_post_activation_rou"
        "tine_product_evolution_passes[7-normal-test-additions-files6]"
    ): 9.48,
    (
        "tests/test_governance_state.py::test_a_completed_landing_is_not_described_as"
        "_awaiting_start_authorization"
    ): 1.01,
    "tests/test_governance_state.py::test_a_target_only_proposed_decision_is_legal": 9.32,
    (
        "tests/test_governance_state.py::test_adv_g04h_accepted_bytes_and_the_recorde"
        "d_digest_cannot_move_together"
    ): 1.09,
    (
        "tests/test_governance_state.py::test_adv_g08_target_only_terminal_decisions_"
        "are_refused[recomputed-digest-Superseded]"
    ): 1.16,
    (
        "tests/test_governance_state.py::test_adv_g08_target_only_terminal_decisions_"
        "are_refused[zero-digest-Superseded]"
    ): 1.15,
    (
        "tests/test_governance_state.py::test_adv_g15_a_policy_cannot_be_changed_during_completion"
    ): 1.84,
    "tests/test_governance_state.py::test_adv_g29_terminal_delivery_evidence_is_immutable": 3.59,
    (
        "tests/test_governance_state.py::test_adv_g31_source_failures_are_observed_at"
        "_the_explicit_revision[conflicting-status]"
    ): 1.99,
    (
        "tests/test_governance_state.py::test_adv_g31_source_failures_are_observed_at"
        "_the_explicit_revision[duplicate-relationship]"
    ): 1.94,
    (
        "tests/test_governance_state.py::test_adv_g31_source_failures_are_observed_at"
        "_the_explicit_revision[missing-source]"
    ): 1.86,
    (
        "tests/test_governance_state.py::test_adv_g31_source_failures_are_observed_at"
        "_the_explicit_revision[unparseable-relationship]"
    ): 1.92,
    "tests/test_governance_state.py::test_adv_g34_a_record_cannot_be_deleted_or_renumbered": 1.66,
    (
        "tests/test_governance_state.py::test_adv_g41_a_registry_appearing_without_ge"
        "nesis_evidence_is_refused"
    ): 2.46,
    (
        "tests/test_governance_state.py::test_adv_g41_and_g59_a_replacement_activatio"
        "n_is_not_a_second_genesis"
    ): 7.01,
    (
        "tests/test_governance_state.py::test_adv_g42_g43_g44_g46_g47_g76_g98_frozen_"
        "input_mutations_are_refused[classification]"
    ): 2.52,
    (
        "tests/test_governance_state.py::test_adv_g42_g43_g44_g46_g47_g76_g98_frozen_"
        "input_mutations_are_refused[digest]"
    ): 1.04,
    (
        "tests/test_governance_state.py::test_adv_g42_g43_g44_g46_g47_g76_g98_frozen_"
        "input_mutations_are_refused[inventory]"
    ): 2.36,
    (
        "tests/test_governance_state.py::test_adv_g42_g43_g44_g46_g47_g76_g98_frozen_"
        "input_mutations_are_refused[program]"
    ): 2.46,
    (
        "tests/test_governance_state.py::test_adv_g42_g43_g44_g46_g47_g76_g98_frozen_"
        "input_mutations_are_refused[reason]"
    ): 2.56,
    (
        "tests/test_governance_state.py::test_adv_g42_g43_g44_g46_g47_g76_g98_frozen_"
        "input_mutations_are_refused[row]"
    ): 2.43,
    (
        "tests/test_governance_state.py::test_adv_g42_g43_g44_g46_g47_g76_g98_frozen_"
        "input_mutations_are_refused[source]"
    ): 1.17,
    (
        "tests/test_governance_state.py::test_adv_g42_g43_g44_g46_g47_g76_g98_frozen_"
        "input_mutations_are_refused[waiver]"
    ): 1.14,
    (
        "tests/test_governance_state.py::test_adv_g51_g52_g57_g62_g65_g76_g86_g87_g88"
        "_genesis_hostile_bindings[closed-row-alias-ADV-G02]"
    ): 2.94,
    (
        "tests/test_governance_state.py::test_adv_g51_g52_g57_g62_g65_g76_g86_g87_g88"
        "_genesis_hostile_bindings[duplicate-member-ADV-G65]"
    ): 2.88,
    (
        "tests/test_governance_state.py::test_adv_g51_g52_g57_g62_g65_g76_g86_g87_g88"
        "_genesis_hostile_bindings[duplicate-waiver-ADV-G86]"
    ): 2.89,
    (
        "tests/test_governance_state.py::test_adv_g51_g52_g57_g62_g65_g76_g86_g87_g88"
        "_genesis_hostile_bindings[evidence-mismatch-ADV-G87]"
    ): 2.74,
    (
        "tests/test_governance_state.py::test_adv_g51_g52_g57_g62_g65_g76_g86_g87_g88"
        "_genesis_hostile_bindings[extra-member-ADV-G51]"
    ): 2.82,
    (
        "tests/test_governance_state.py::test_adv_g51_g52_g57_g62_g65_g76_g86_g87_g88"
        "_genesis_hostile_bindings[extra-row-ADV-G87]"
    ): 2.76,
    (
        "tests/test_governance_state.py::test_adv_g51_g52_g57_g62_g65_g76_g86_g87_g88"
        "_genesis_hostile_bindings[extra-waiver-ADV-G86]"
    ): 2.95,
    (
        "tests/test_governance_state.py::test_adv_g51_g52_g57_g62_g65_g76_g86_g87_g88"
        "_genesis_hostile_bindings[freeze-label-ADV-G76]"
    ): 2.85,
    (
        "tests/test_governance_state.py::test_adv_g51_g52_g57_g62_g65_g76_g86_g87_g88"
        "_genesis_hostile_bindings[freeze-missing-member-ADV-G76]"
    ): 2.89,
    (
        "tests/test_governance_state.py::test_adv_g51_g52_g57_g62_g65_g76_g86_g87_g88"
        "_genesis_hostile_bindings[freshness-skipped-ADV-G74]"
    ): 2.97,
    (
        "tests/test_governance_state.py::test_adv_g51_g52_g57_g62_g65_g76_g86_g87_g88"
        "_genesis_hostile_bindings[general-source-ADV-G87]"
    ): 2.95,
    (
        "tests/test_governance_state.py::test_adv_g51_g52_g57_g62_g65_g76_g86_g87_g88"
        "_genesis_hostile_bindings[manifest-as-attestation-ADV-G02]"
    ): 3.02,
    (
        "tests/test_governance_state.py::test_adv_g51_g52_g57_g62_g65_g76_g86_g87_g88"
        "_genesis_hostile_bindings[misbound-landing-ADV-G86]"
    ): 2.92,
    (
        "tests/test_governance_state.py::test_adv_g51_g52_g57_g62_g65_g76_g86_g87_g88"
        "_genesis_hostile_bindings[missing-member-ADV-G51]"
    ): 2.95,
    (
        "tests/test_governance_state.py::test_adv_g51_g52_g57_g62_g65_g76_g86_g87_g88"
        "_genesis_hostile_bindings[missing-row-ADV-G87]"
    ): 2.85,
    (
        "tests/test_governance_state.py::test_adv_g51_g52_g57_g62_g65_g76_g86_g87_g88"
        "_genesis_hostile_bindings[missing-waiver-ADV-G86]"
    ): 2.93,
    (
        "tests/test_governance_state.py::test_adv_g51_g52_g57_g62_g65_g76_g86_g87_g88"
        "_genesis_hostile_bindings[ordinary-digest-ADV-G88]"
    ): 2.96,
    (
        "tests/test_governance_state.py::test_adv_g51_g52_g57_g62_g65_g76_g86_g87_g88"
        "_genesis_hostile_bindings[per-landing-attestation-ADV-G02]"
    ): 2.92,
    (
        "tests/test_governance_state.py::test_adv_g51_g52_g57_g62_g65_g76_g86_g87_g88"
        "_genesis_hostile_bindings[prior-lifecycle-ADV-G02]"
    ): 2.95,
    (
        "tests/test_governance_state.py::test_adv_g51_g52_g57_g62_g65_g76_g86_g87_g88"
        "_genesis_hostile_bindings[reassociated-digest-ADV-G65]"
    ): 2.87,
    (
        "tests/test_governance_state.py::test_adv_g51_g52_g57_g62_g65_g76_g86_g87_g88"
        "_genesis_hostile_bindings[relationship-count-ADV-G20]"
    ): 2.90,
    (
        "tests/test_governance_state.py::test_adv_g51_g52_g57_g62_g65_g76_g86_g87_g88"
        "_genesis_hostile_bindings[seed-digest-ADV-G62]"
    ): 2.84,
    (
        "tests/test_governance_state.py::test_adv_g51_g52_g57_g62_g65_g76_g86_g87_g88"
        "_genesis_hostile_bindings[source-mismatch-ADV-G87]"
    ): 2.99,
    (
        "tests/test_governance_state.py::test_adv_g51_g52_g57_g62_g65_g76_g86_g87_g88"
        "_genesis_hostile_bindings[spike-disposition-ADV-G86]"
    ): 3.00,
    (
        "tests/test_governance_state.py::test_adv_g51_g52_g57_g62_g65_g76_g86_g87_g88"
        "_genesis_hostile_bindings[type-alias-ADV-G88]"
    ): 2.88,
    (
        "tests/test_governance_state.py::test_adv_g51_g52_g57_g62_g65_g76_g86_g87_g88"
        "_genesis_hostile_bindings[wildcard-waiver-ADV-G86]"
    ): 2.94,
    (
        "tests/test_governance_state.py::test_adv_g51_g52_g57_g62_g65_g76_g86_g87_g88"
        "_genesis_hostile_bindings[wrong-profile-ADV-G86]"
    ): 2.97,
    (
        "tests/test_governance_state.py::test_adv_g51_g52_g57_g62_g65_g76_g86_g87_g88"
        "_genesis_hostile_bindings[wrong-witness-ADV-G86]"
    ): 2.94,
    (
        "tests/test_governance_state.py::test_adv_g58_an_unbound_registry_less_base_c"
        "annot_claim_the_exception"
    ): 11.45,
    (
        "tests/test_governance_state.py::test_adv_g58_the_exception_requires_the_comp"
        "lete_binding[stale-freshness-overrides0]"
    ): 8.76,
    (
        "tests/test_governance_state.py::test_adv_g58_the_exception_requires_the_comp"
        "lete_binding[wrong-base-overrides1]"
    ): 6.86,
    (
        "tests/test_governance_state.py::test_adv_g69_to_g74_unchanged_candidate_cann"
        "ot_hide_base_drift[False-archive-evidence-ADV-G72]"
    ): 2.30,
    (
        "tests/test_governance_state.py::test_adv_g69_to_g74_unchanged_candidate_cann"
        "ot_hide_base_drift[False-binary-consumer-ADV-G71]"
    ): 2.33,
    (
        "tests/test_governance_state.py::test_adv_g69_to_g74_unchanged_candidate_cann"
        "ot_hide_base_drift[False-lifecycle-ADV-G69]"
    ): 2.34,
    (
        "tests/test_governance_state.py::test_adv_g69_to_g74_unchanged_candidate_cann"
        "ot_hide_base_drift[False-new-adr-ADV-G70]"
    ): 2.37,
    (
        "tests/test_governance_state.py::test_adv_g69_to_g74_unchanged_candidate_cann"
        "ot_hide_base_drift[False-relationship-ADV-G69]"
    ): 2.41,
    (
        "tests/test_governance_state.py::test_adv_g69_to_g74_unchanged_candidate_cann"
        "ot_hide_base_drift[False-source-artifact-ADV-G73]"
    ): 2.27,
    (
        "tests/test_governance_state.py::test_adv_g69_to_g74_unchanged_candidate_cann"
        "ot_hide_base_drift[False-yaml-consumer-ADV-G71]"
    ): 2.30,
    (
        "tests/test_governance_state.py::test_adv_g69_to_g74_unchanged_candidate_cann"
        "ot_hide_base_drift[True-archive-evidence-ADV-G72]"
    ): 2.43,
    (
        "tests/test_governance_state.py::test_adv_g69_to_g74_unchanged_candidate_cann"
        "ot_hide_base_drift[True-binary-consumer-ADV-G71]"
    ): 2.35,
    (
        "tests/test_governance_state.py::test_adv_g69_to_g74_unchanged_candidate_cann"
        "ot_hide_base_drift[True-lifecycle-ADV-G69]"
    ): 2.35,
    (
        "tests/test_governance_state.py::test_adv_g69_to_g74_unchanged_candidate_cann"
        "ot_hide_base_drift[True-new-adr-ADV-G70]"
    ): 2.36,
    (
        "tests/test_governance_state.py::test_adv_g69_to_g74_unchanged_candidate_cann"
        "ot_hide_base_drift[True-relationship-ADV-G69]"
    ): 2.37,
    (
        "tests/test_governance_state.py::test_adv_g69_to_g74_unchanged_candidate_cann"
        "ot_hide_base_drift[True-source-artifact-ADV-G73]"
    ): 2.46,
    (
        "tests/test_governance_state.py::test_adv_g69_to_g74_unchanged_candidate_cann"
        "ot_hide_base_drift[True-yaml-consumer-ADV-G71]"
    ): 2.34,
    (
        "tests/test_governance_state.py::test_adv_g75_an_illegal_withdrawal_source_li"
        "fecycle_is_refused"
    ): 1.97,
    (
        "tests/test_governance_state.py::test_adv_g83_mut_g16_fully_rehashed_genesis_"
        "cannot_replace_ordinary_transitions"
    ): 12.57,
    (
        "tests/test_governance_state.py::test_adv_g83_ordinary_completion_cannot_borr"
        "ow_retained_historical_profile"
    ): 3.37,
    (
        "tests/test_governance_state.py::test_adv_g86_content_historical_witness_is_n"
        "ot_waived[nonaccepting]"
    ): 4.04,
    (
        "tests/test_governance_state.py::test_adv_g86_content_historical_witness_is_n"
        "ot_waived[partial]"
    ): 4.41,
    (
        "tests/test_governance_state.py::test_adv_g86_content_historical_witness_is_n"
        "ot_waived[wrong-reviewed-bytes]"
    ): 4.09,
    (
        "tests/test_governance_state.py::test_adv_g86_historical_waivers_do_not_waive"
        "_existing_archive_members[changed]"
    ): 2.72,
    (
        "tests/test_governance_state.py::test_adv_g86_historical_waivers_do_not_waive"
        "_existing_archive_members[deleted]"
    ): 2.58,
    (
        "tests/test_governance_state.py::test_adv_g86_historical_waivers_do_not_waive"
        "_existing_archive_members[executable]"
    ): 2.66,
    (
        "tests/test_governance_state.py::test_adv_g86_historical_waivers_do_not_waive"
        "_existing_archive_members[extra]"
    ): 2.69,
    (
        "tests/test_governance_state.py::test_adv_g86_historical_waivers_do_not_waive"
        "_existing_archive_members[symlink]"
    ): 1.66,
    (
        "tests/test_governance_state.py::test_adv_g87_source_manifest_must_be_availab"
        "le_strict_and_canonical[noncanonical]"
    ): 2.69,
    (
        "tests/test_governance_state.py::test_adv_g89_historical_genesis_records_are_"
        "pairwise_immutable[completion-envelope]"
    ): 4.55,
    (
        "tests/test_governance_state.py::test_adv_g89_historical_genesis_records_are_"
        "pairwise_immutable[general-envelope]"
    ): 4.74,
    (
        "tests/test_governance_state.py::test_adv_g89_historical_genesis_records_are_"
        "pairwise_immutable[historical-source]"
    ): 4.78,
    (
        "tests/test_governance_state.py::test_adv_g89_historical_genesis_records_are_"
        "pairwise_immutable[member-set]"
    ): 4.62,
    (
        "tests/test_governance_state.py::test_adv_g89_historical_genesis_records_are_"
        "pairwise_immutable[terminal-variant]"
    ): 4.63,
    (
        "tests/test_governance_state.py::test_adv_g89_mut_g16_rehashed_genesis_envelo"
        "pe_remains_immutable"
    ): 11.36,
    (
        "tests/test_governance_state.py::test_adv_g90_real_candidate_is_unattested_an"
        "d_not_canonical_authority"
    ): 2.28,
    (
        "tests/test_governance_state.py::test_canonical_fixture_inventory_has_explici"
        "t_complete_coverage[delivery]"
    ): 1.63,
    (
        "tests/test_governance_state.py::test_canonical_fixture_missing_consumers_sti"
        "ll_refuses_adv_g46"
    ): 1.44,
    (
        "tests/test_governance_state.py::test_d76_closed_handoff_refuses_malformed_ev"
        "idence[activationIdentity-value3-ADV-G02]"
    ): 2.72,
    (
        "tests/test_governance_state.py::test_d76_closed_handoff_refuses_malformed_ev"
        "idence[canonicalRegistryPath-tests/fixtures/governance/candidate/state.json-"
        "ADV-G49]"
    ): 2.87,
    (
        "tests/test_governance_state.py::test_d76_closed_handoff_refuses_malformed_ev"
        "idence[commentBodySha256-000000000000000000000000000000000000000000000000000"
        "000000000000-ADV-G49]"
    ): 2.90,
    (
        "tests/test_governance_state.py::test_d76_closed_handoff_refuses_malformed_ev"
        "idence[commentBodySha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
        "AAAAAAAAAAAAA-ADV-G49]"
    ): 2.74,
    (
        "tests/test_governance_state.py::test_d76_closed_handoff_refuses_malformed_ev"
        "idence[commentBodySha256-None-ADV-G49]"
    ): 2.86,
    (
        "tests/test_governance_state.py::test_d76_closed_handoff_refuses_malformed_ev"
        "idence[commentId--1-ADV-G49]"
    ): 2.93,
    (
        "tests/test_governance_state.py::test_d76_closed_handoff_refuses_malformed_ev"
        "idence[commentId-0-ADV-G49]"
    ): 2.80,
    (
        "tests/test_governance_state.py::test_d76_closed_handoff_refuses_malformed_ev"
        "idence[commentId-1-ADV-G49]"
    ): 2.90,
    (
        "tests/test_governance_state.py::test_d76_closed_handoff_refuses_malformed_ev"
        "idence[commentId-1.5-ADV-G49]"
    ): 2.87,
    (
        "tests/test_governance_state.py::test_d76_closed_handoff_refuses_malformed_ev"
        "idence[commentId-9007199254740992-ADV-G49]"
    ): 2.88,
    (
        "tests/test_governance_state.py::test_d76_closed_handoff_refuses_malformed_ev"
        "idence[commentId-True-ADV-G49]"
    ): 2.84,
    (
        "tests/test_governance_state.py::test_d76_closed_handoff_refuses_malformed_ev"
        "idence[contract-github-issue-conditional-handoff-v2-ADV-G49]"
    ): 2.92,
    (
        "tests/test_governance_state.py::test_d76_closed_handoff_refuses_malformed_ev"
        "idence[extra-True-ADV-G02]"
    ): 2.87,
    (
        "tests/test_governance_state.py::test_d76_closed_handoff_refuses_malformed_ev"
        "idence[index-None-ADV-G49]"
    ): 2.91,
    (
        "tests/test_governance_state.py::test_d76_closed_handoff_refuses_malformed_ev"
        "idence[index.extra-True-ADV-G02]"
    ): 2.94,
    (
        "tests/test_governance_state.py::test_d76_closed_handoff_refuses_malformed_ev"
        "idence[index.number-19-ADV-G49]"
    ): 2.93,
    (
        "tests/test_governance_state.py::test_d76_closed_handoff_refuses_malformed_ev"
        "idence[index.number-20-ADV-G49]"
    ): 2.89,
    (
        "tests/test_governance_state.py::test_d76_closed_handoff_refuses_malformed_ev"
        "idence[index.repository-fixture/another-repository-ADV-G49]"
    ): 2.75,
    (
        "tests/test_governance_state.py::test_d76_closed_handoff_refuses_malformed_ev"
        "idence[index.type-github-pull-request-ADV-G49]"
    ): 2.87,
    (
        "tests/test_governance_state.py::test_d76_closed_handoff_refuses_malformed_ev"
        "idence[missing-commentId-None-ADV-G49]"
    ): 2.96,
    (
        "tests/test_governance_state.py::test_d76_closed_handoff_refuses_malformed_ev"
        "idence[missing-handoff-None-ADV-G49]"
    ): 2.91,
    (
        "tests/test_governance_state.py::test_d76_closed_handoff_refuses_malformed_ev"
        "idence[null-handoff-None-ADV-G49]"
    ): 2.87,
    (
        "tests/test_governance_state.py::test_d76_closed_handoff_refuses_malformed_ev"
        "idence[sibling.repository-fixture/another-repository-ADV-G49]"
    ): 2.93,
    (
        "tests/test_governance_state.py::test_d76_closed_handoff_refuses_malformed_ev"
        "idence[sibling.type-github-issue-ADV-G49]"
    ): 2.88,
    "tests/test_governance_state.py::test_d76_digest_omission_mutant_is_detected": 5.33,
    (
        "tests/test_governance_state.py::test_d76_each_handoff_member_is_immutable_ev"
        "en_when_rehashed[canonicalRegistryPath-governance/other.json]"
    ): 7.27,
    (
        "tests/test_governance_state.py::test_d76_each_handoff_member_is_immutable_ev"
        "en_when_rehashed[commentBodySha256-11111111111111111111111111111111111111111"
        "11111111111111111111111]"
    ): 11.40,
    (
        "tests/test_governance_state.py::test_d76_each_handoff_member_is_immutable_ev"
        "en_when_rehashed[commentId-2]"
    ): 11.71,
    (
        "tests/test_governance_state.py::test_d76_each_handoff_member_is_immutable_ev"
        "en_when_rehashed[contract-github-issue-conditional-handoff-v2]"
    ): 7.32,
    (
        "tests/test_governance_state.py::test_d76_each_handoff_member_is_immutable_ev"
        "en_when_rehashed[index.number-20]"
    ): 7.28,
    (
        "tests/test_governance_state.py::test_d76_each_handoff_member_is_immutable_ev"
        "en_when_rehashed[index.repository-fixture/another-repository]"
    ): 7.44,
    (
        "tests/test_governance_state.py::test_d76_each_handoff_member_is_immutable_ev"
        "en_when_rehashed[index.type-github-pull-request]"
    ): 7.13,
    (
        "tests/test_governance_state.py::test_d76_handoff_cannot_be_supplied_outside_"
        "genesis[externalReferences]"
    ): 2.92,
    (
        "tests/test_governance_state.py::test_d76_handoff_cannot_be_supplied_outside_"
        "genesis[pr-metadata]"
    ): 2.86,
    "tests/test_governance_state.py::test_d76_handoff_positive_is_evidence_not_a_primitive": 5.44,
    (
        "tests/test_governance_state.py::test_ex_g16_g17_g19_g23_g24_g30_real_seed_wi"
        "th_test_envelopes"
    ): 9.53,
    "tests/test_governance_state.py::test_ex_g25_withdrawal_succession_is_proved_pairwise": 1.95,
    "tests/test_governance_state.py::test_ex_g27_a_legal_completion_transition_passes": 1.69,
    (
        "tests/test_governance_state.py::test_ex_g28_equivalent_different_commit_is_n"
        "ot_commit_only_freshness"
    ): 4.53,
    (
        "tests/test_governance_state.py::test_ex_g30_content_backed_historical_delive"
        "ry_retains_complete_accepting_witness"
    ): 11.94,
    (
        "tests/test_governance_state.py::test_ex_g31_genesis_terminal_records_survive"
        "_pairwise_continuation"
    ): 18.55,
    (
        "tests/test_governance_state.py::test_ex_g31_later_ordinary_completion_keeps_"
        "exact_genesis_set"
    ): 9.99,
    (
        "tests/test_governance_state.py::test_ex_g31_terminal_genesis_survives_multil"
        "evel_ordinary_replacement"
    ): 9.80,
    (
        "tests/test_governance_state.py::test_first_freshness_cannot_replace_current_"
        "candidate_with_base_bytes"
    ): 4.34,
    "tests/test_governance_state.py::test_frozen_loader_promoted_lifecycle[False]": 5.48,
    "tests/test_governance_state.py::test_frozen_loader_promoted_lifecycle[True]": 6.39,
    (
        "tests/test_governance_state.py::test_frozen_loader_refuses_ambiguous_or_chan"
        "ged_layout[consumers-mismatch]"
    ): 2.88,
    (
        "tests/test_governance_state.py::test_frozen_loader_refuses_ambiguous_or_chan"
        "ged_layout[freeze-mismatch]"
    ): 3.18,
    (
        "tests/test_governance_state.py::test_frozen_loader_refuses_ambiguous_or_chan"
        "ged_layout[manifest-mismatch]"
    ): 3.10,
    (
        "tests/test_governance_state.py::test_frozen_loader_refuses_ambiguous_or_chan"
        "ged_layout[missing-base]"
    ): 2.91,
    (
        "tests/test_governance_state.py::test_frozen_loader_refuses_ambiguous_or_chan"
        "ged_layout[missing-completion]"
    ): 2.93,
    (
        "tests/test_governance_state.py::test_frozen_loader_refuses_ambiguous_or_chan"
        "ged_layout[state-delta]"
    ): 3.18,
    (
        "tests/test_governance_state.py::test_frozen_loader_refuses_ambiguous_or_chan"
        "ged_layout[unrecoverable-base]"
    ): 3.17,
    (
        "tests/test_governance_state.py::test_genesis_recovery_uses_only_exact_attest"
        "ed_base[altered-member-ADV-G76]"
    ): 5.65,
    (
        "tests/test_governance_state.py::test_genesis_recovery_uses_only_exact_attest"
        "ed_base[attested-seed-ADV-G76]"
    ): 1.63,
    (
        "tests/test_governance_state.py::test_genesis_recovery_uses_only_exact_attest"
        "ed_base[duplicate-key-ADV-G76]"
    ): 1.52,
    (
        "tests/test_governance_state.py::test_genesis_recovery_uses_only_exact_attest"
        "ed_base[executable-member-ADV-G76]"
    ): 1.62,
    (
        "tests/test_governance_state.py::test_genesis_recovery_uses_only_exact_attest"
        "ed_base[gitlink-member-ADV-G76]"
    ): 1.53,
    (
        "tests/test_governance_state.py::test_genesis_recovery_uses_only_exact_attest"
        "ed_base[malformed-base-ADV-G76]"
    ): 1.50,
    (
        "tests/test_governance_state.py::test_genesis_recovery_uses_only_exact_attest"
        "ed_base[missing-base-ADV-G76]"
    ): 1.37,
    (
        "tests/test_governance_state.py::test_genesis_recovery_uses_only_exact_attest"
        "ed_base[missing-member-ADV-G76]"
    ): 1.47,
    (
        "tests/test_governance_state.py::test_genesis_recovery_uses_only_exact_attest"
        "ed_base[no-checkout-fallback-ADV-G76]"
    ): 1.89,
    (
        "tests/test_governance_state.py::test_genesis_recovery_uses_only_exact_attest"
        "ed_base[noncanonical-member-ADV-G76]"
    ): 1.46,
    (
        "tests/test_governance_state.py::test_genesis_recovery_uses_only_exact_attest"
        "ed_base[source-not-base-ADV-G76]"
    ): 1.42,
    (
        "tests/test_governance_state.py::test_genesis_recovery_uses_only_exact_attest"
        "ed_base[symlink-member-ADV-G76]"
    ): 1.51,
    (
        "tests/test_governance_state.py::test_genesis_recovery_uses_only_exact_attest"
        "ed_base[unresolvable-base-ADV-G76]"
    ): 1.40,
    (
        "tests/test_governance_state.py::test_genesis_recovery_uses_only_exact_attest"
        "ed_base[wrong-freeze-ADV-G76]"
    ): 5.66,
    (
        "tests/test_governance_state.py::test_genesis_recovery_uses_only_exact_attest"
        "ed_base[wrong-freshness-ADV-G74]"
    ): 5.83,
    (
        "tests/test_governance_state.py::test_genesis_recovery_uses_only_exact_attest"
        "ed_base[wrong-relationship-ADV-G20]"
    ): 5.82,
    (
        "tests/test_governance_state.py::test_genesis_recovery_uses_only_exact_attest"
        "ed_base[wrong-seed-ADV-G62]"
    ): 5.74,
    (
        "tests/test_governance_state.py::test_genesis_recovery_uses_only_exact_attest"
        "ed_base[wrong-source-ADV-G87]"
    ): 5.53,
    (
        "tests/test_governance_state.py::test_genesis_task_7_2_projection_and_query_u"
        "se_the_full_validated_seed"
    ): 15.51,
    (
        "tests/test_governance_state.py::test_isolated_genesis_decouples_product_evol"
        "ution_while_preserving_adv_g46"
    ): 5.37,
    (
        "tests/test_governance_state.py::test_isolated_genesis_uses_frozen_planning_a"
        "fter_pointer_migration[all-five-migrated]"
    ): 7.32,
    (
        "tests/test_governance_state.py::test_isolated_genesis_uses_frozen_planning_a"
        "fter_pointer_migration[design-migrated]"
    ): 8.58,
    (
        "tests/test_governance_state.py::test_mut_g10_relationship_equivalence_is_not_a_row_count"
    ): 5.61,
    (
        "tests/test_governance_state.py::test_mut_g14_each_independent_freshness_sour"
        "ce_class_is_load_bearing"
    ): 4.46,
    (
        "tests/test_governance_state.py::test_mut_g14_matching_source_commit_is_not_c"
        "omplete_freshness"
    ): 4.09,
    (
        "tests/test_governance_state.py::test_mut_g14_non_markdown_consumer_extractio"
        "n_is_load_bearing"
    ): 4.43,
    (
        "tests/test_governance_state.py::test_mut_g16_every_historical_preimage_field"
        "_is_load_bearing[authorityAnchor]"
    ): 8.99,
    (
        "tests/test_governance_state.py::test_mut_g16_every_historical_preimage_field"
        "_is_load_bearing[completionPolicy]"
    ): 8.83,
    (
        "tests/test_governance_state.py::test_mut_g16_every_historical_preimage_field"
        "_is_load_bearing[historicalPackageDisposition]"
    ): 9.04,
    (
        "tests/test_governance_state.py::test_mut_g16_every_historical_preimage_field"
        "_is_load_bearing[landingId]"
    ): 9.08,
    (
        "tests/test_governance_state.py::test_mut_g16_every_historical_preimage_field"
        "_is_load_bearing[observedLifecycle]"
    ): 9.44,
    (
        "tests/test_governance_state.py::test_mut_g16_every_historical_preimage_field"
        "_is_load_bearing[policyEvidenceIdentities]"
    ): 9.22,
    (
        "tests/test_governance_state.py::test_mut_g16_every_historical_preimage_field"
        "_is_load_bearing[schemaVersion]"
    ): 9.25,
    (
        "tests/test_governance_state.py::test_mut_g16_every_historical_preimage_field"
        "_is_load_bearing[scopedDeliveredIdentity]"
    ): 8.81,
    (
        "tests/test_governance_state.py::test_mut_g16_every_historical_preimage_field"
        "_is_load_bearing[sourceSnapshotIdentity]"
    ): 8.83,
    (
        "tests/test_governance_state.py::test_mut_g16_historical_profile_keeps_existi"
        "ng_members_and_nonvacuity[False]"
    ): 5.12,
    (
        "tests/test_governance_state.py::test_mut_g16_historical_profile_keeps_existi"
        "ng_members_and_nonvacuity[True]"
    ): 10.24,
    (
        "tests/test_governance_state.py::test_mut_g16_historical_row_evidence_must_mi"
        "rror_the_record"
    ): 5.60,
    (
        "tests/test_governance_state.py::test_mut_g16_raw_typed_records_do_not_satisf"
        "y_prerequisites_without_envelopes"
    ): 3.28,
    (
        "tests/test_governance_state.py::test_mut_g16_rehashed_historical_disposition"
        "_guards_are_load_bearing[disposition-bundle]"
    ): 9.04,
    (
        "tests/test_governance_state.py::test_mut_g16_rehashed_historical_disposition"
        "_guards_are_load_bearing[disposition-source]"
    ): 9.21,
    (
        "tests/test_governance_state.py::test_mut_g16_rehashed_historical_disposition"
        "_guards_are_load_bearing[profile]"
    ): 8.87,
    (
        "tests/test_governance_state.py::test_mut_g16_rehashed_historical_disposition"
        "_guards_are_load_bearing[waiver]"
    ): 9.04,
    (
        "tests/test_governance_state.py::test_mut_g16_rehashed_outer_member_binding_i"
        "s_load_bearing[False]"
    ): 5.25,
    (
        "tests/test_governance_state.py::test_mut_g16_rehashed_outer_member_binding_i"
        "s_load_bearing[True]"
    ): 5.33,
    (
        "tests/test_governance_state.py::test_p2_1_malformed_acceptance_at_does_not_h"
        "ide_wrong_accepted_bytes"
    ): 1.95,
    (
        "tests/test_governance_state.py::test_p2_1_malformed_attestation_at_does_not_"
        "hide_a_bad_authority"
    ): 2.83,
    (
        "tests/test_governance_state.py::test_p2_1_malformed_attestation_at_does_not_"
        "hide_a_wrong_outcome"
    ): 2.57,
    (
        "tests/test_governance_state.py::test_p2_2_the_manifest_and_findings_identiti"
        "es_are_locally_verified"
    ): 1.91,
    (
        "tests/test_governance_state.py::test_p2_2_the_merged_evidence_identity_must_"
        "cover_the_whole_evidence_root"
    ): 1.51,
    (
        "tests/test_governance_state.py::test_positive_genesis_promoted_layout_is_loa"
        "d_bearing[changed-consumers]"
    ): 3.14,
    (
        "tests/test_governance_state.py::test_positive_genesis_promoted_layout_is_loa"
        "d_bearing[missing-consumers]"
    ): 2.95,
    (
        "tests/test_governance_state.py::test_positive_genesis_promoted_layout_is_loa"
        "d_bearing[surviving-all]"
    ): 3.30,
    (
        "tests/test_governance_state.py::test_positive_genesis_promoted_layout_is_loa"
        "d_bearing[surviving-one]"
    ): 3.16,
    (
        "tests/test_governance_state.py::test_post_genesis_discovery_never_inherits_a"
        "_directory_exemption[governance/unregistered.md]"
    ): 7.09,
    (
        "tests/test_governance_state.py::test_post_genesis_discovery_never_inherits_a"
        "_directory_exemption[openspec/changes/unregistered/design.md]"
    ): 7.05,
    (
        "tests/test_governance_state.py::test_post_genesis_discovery_never_inherits_a"
        "_directory_exemption[scripts/unregistered.mjs]"
    ): 7.16,
    (
        "tests/test_governance_state.py::test_post_genesis_discovery_never_inherits_a"
        "_directory_exemption[unregistered.bin]"
    ): 7.24,
    (
        "tests/test_governance_state.py::test_post_genesis_discovery_never_inherits_a"
        "_directory_exemption[unregistered.md]"
    ): 7.03,
    (
        "tests/test_governance_state.py::test_post_genesis_discovery_never_inherits_a"
        "_directory_exemption[unregistered.yaml]"
    ): 6.89,
    (
        "tests/test_governance_state.py::test_post_genesis_extension_cannot_use_the_g"
        "enesis_exception"
    ): 8.08,
    (
        "tests/test_governance_state.py::test_post_genesis_frozen_classifications_can"
        "not_be_downgraded[generated-region]"
    ): 7.42,
    (
        "tests/test_governance_state.py::test_post_genesis_frozen_classifications_can"
        "not_be_downgraded[historical-record]"
    ): 7.45,
    (
        "tests/test_governance_state.py::test_post_genesis_frozen_classifications_can"
        "not_be_downgraded[not-a-governance-consumer]"
    ): 7.50,
    (
        "tests/test_governance_state.py::test_post_genesis_frozen_classifications_can"
        "not_be_downgraded[retained-semantic-prose]"
    ): 7.54,
    (
        "tests/test_governance_state.py::test_post_genesis_frozen_classifications_can"
        "not_be_downgraded[stable-pointer]"
    ): 7.56,
    (
        "tests/test_governance_state.py::test_post_genesis_new_proposal_preserves_gen"
        "esis_and_evolves_consumers"
    ): 15.46,
    (
        "tests/test_governance_state.py::test_post_genesis_predecessor_rows_survive_e"
        "very_revision[frozen-delete]"
    ): 12.67,
    (
        "tests/test_governance_state.py::test_post_genesis_predecessor_rows_survive_e"
        "very_revision[new-classification-change]"
    ): 12.50,
    (
        "tests/test_governance_state.py::test_post_genesis_predecessor_rows_survive_e"
        "very_revision[new-row-delete]"
    ): 12.14,
    (
        "tests/test_governance_state.py::test_post_genesis_projection_order_under_act"
        "ivation_enforcement"
    ): 118.50,
    (
        "tests/test_governance_state.py::test_post_genesis_proposal_inventory_is_clos"
        "ed[duplicate-row]"
    ): 7.34,
    (
        "tests/test_governance_state.py::test_post_genesis_proposal_inventory_is_clos"
        "ed[historical-record]"
    ): 7.60,
    (
        "tests/test_governance_state.py::test_post_genesis_proposal_inventory_is_clos"
        "ed[invented-historical-identity]"
    ): 7.46,
    (
        "tests/test_governance_state.py::test_post_genesis_proposal_inventory_is_clos"
        "ed[missing-row]"
    ): 7.48,
    (
        "tests/test_governance_state.py::test_post_genesis_proposal_inventory_is_clos"
        "ed[not-a-governance-consumer]"
    ): 7.45,
    (
        "tests/test_governance_state.py::test_post_genesis_proposal_inventory_is_closed[orphan-row]"
    ): 7.31,
    (
        "tests/test_governance_state.py::test_post_genesis_proposal_inventory_is_clos"
        "ed[stable-pointer]"
    ): 7.31,
    (
        "tests/test_governance_state.py::test_post_genesis_proposal_inventory_is_clos"
        "ed[uncovered-class]"
    ): 7.44,
    (
        "tests/test_governance_state.py::test_post_genesis_proposal_inventory_is_clos"
        "ed[unknown-field]"
    ): 7.05,
    (
        "tests/test_governance_state.py::test_post_genesis_proposal_row_survives_term"
        "inal_transition[Accepted]"
    ): 23.79,
    (
        "tests/test_governance_state.py::test_post_genesis_proposal_row_survives_term"
        "inal_transition[Rejected]"
    ): 23.35,
    (
        "tests/test_governance_state.py::test_post_genesis_repository_setup_recovers_"
        "only_frozen_evidence"
    ): 11.38,
    (
        "tests/test_governance_state.py::test_pr131_stopped_old_failure_and_exact_inv"
        "entory_transition"
    ): 207.68,
    (
        "tests/test_governance_state.py::test_pr131_stopped_post_enforcement_controls"
        "[attested-controls-1]"
    ): 240.10,
    (
        "tests/test_governance_state.py::test_pr131_stopped_post_enforcement_controls"
        "[attested-controls-2]"
    ): 233.21,
    (
        "tests/test_governance_state.py::test_pr131_stopped_post_enforcement_controls"
        "[standalone-controls]"
    ): 168.95,
    "tests/test_governance_state.py::test_pr2_completion_boundary_has_no_canonical_registry": 1.02,
    (
        "tests/test_governance_state.py::test_pr3_consumer_scope_complete_discovery_u"
        "ses_production_inventory_validator"
    ): 1.38,
    (
        "tests/test_governance_state.py::test_pr3_retained_knowledge_cannot_hide_muta"
        "ble_current_copy[ADR-0020 is Accepted.-knowledge/platform/governance/decisio"
        "ns.md]"
    ): 1.57,
    (
        "tests/test_governance_state.py::test_pr3_retained_knowledge_cannot_hide_muta"
        "ble_current_copy[ADR-0020 is Accepted.-knowledge/platform/governance/precede"
        "nce.md]"
    ): 1.73,
    (
        "tests/test_governance_state.py::test_pr3_retained_knowledge_cannot_hide_muta"
        "ble_current_copy[ADR-0020 is Accepted.-knowledge/platform/worker-conventions"
        "/placement.md]"
    ): 1.71,
    (
        "tests/test_governance_state.py::test_pr3_retained_knowledge_cannot_hide_muta"
        "ble_current_copy[GATE-U4 is satisfied; runner/L9 is Ready.-knowledge/platfor"
        "m/governance/decisions.md]"
    ): 1.69,
    (
        "tests/test_governance_state.py::test_pr3_retained_knowledge_cannot_hide_muta"
        "ble_current_copy[GATE-U4 is satisfied; runner/L9 is Ready.-knowledge/platfor"
        "m/governance/precedence.md]"
    ): 1.80,
    (
        "tests/test_governance_state.py::test_pr3_retained_knowledge_cannot_hide_muta"
        "ble_current_copy[GATE-U4 is satisfied; runner/L9 is Ready.-knowledge/platfor"
        "m/worker-conventions/placement.md]"
    ): 1.03,
    (
        "tests/test_governance_state.py::test_pr3_retained_knowledge_cannot_hide_muta"
        "ble_current_copy[U4 is resolved.-knowledge/platform/governance/precedence.md"
        "]"
    ): 1.63,
    (
        "tests/test_governance_state.py::test_pr3_retained_knowledge_cannot_hide_muta"
        "ble_current_copy[U4 is resolved.-knowledge/platform/worker-conventions/place"
        "ment.md]"
    ): 1.72,
    (
        "tests/test_governance_state.py::test_pr3_retained_knowledge_freshness_binds_"
        "candidate_source_witness"
    ): 4.21,
    (
        "tests/test_governance_state.py::test_pr3_retained_knowledge_model_set_mutant"
        "s_cannot_narrow_frozen_selector[add-knowledge/unreviewed.md]"
    ): 6.32,
    (
        "tests/test_governance_state.py::test_pr3_retained_knowledge_model_set_mutant"
        "s_cannot_narrow_frozen_selector[duplicate-knowledge/platform/governance/deci"
        "sions.md]"
    ): 6.57,
    (
        "tests/test_governance_state.py::test_pr3_retained_knowledge_model_set_mutant"
        "s_cannot_narrow_frozen_selector[remove-knowledge/platform/governance/decisio"
        "ns.md]"
    ): 4.86,
    (
        "tests/test_governance_state.py::test_pr3_retained_knowledge_model_set_mutant"
        "s_cannot_narrow_frozen_selector[remove-knowledge/platform/governance/precede"
        "nce.md]"
    ): 4.46,
    (
        "tests/test_governance_state.py::test_pr3_retained_knowledge_model_set_mutant"
        "s_cannot_narrow_frozen_selector[remove-knowledge/platform/worker-conventions"
        "/placement.md]"
    ): 7.97,
    (
        "tests/test_governance_state.py::test_pr3_retained_knowledge_post_freeze_drif"
        "t_refuses_same_fact_classes[False-knowledge/platform/governance/decisions.md"
        "]"
    ): 9.35,
    (
        "tests/test_governance_state.py::test_pr3_retained_knowledge_post_freeze_drif"
        "t_refuses_same_fact_classes[False-knowledge/platform/governance/precedence.m"
        "d]"
    ): 9.33,
    (
        "tests/test_governance_state.py::test_pr3_retained_knowledge_post_freeze_drif"
        "t_refuses_same_fact_classes[False-knowledge/platform/worker-conventions/plac"
        "ement.md]"
    ): 9.14,
    (
        "tests/test_governance_state.py::test_pr3_retained_knowledge_post_freeze_drif"
        "t_refuses_same_fact_classes[True-knowledge/platform/governance/decisions.md]"
    ): 9.29,
    (
        "tests/test_governance_state.py::test_pr3_retained_knowledge_post_freeze_drif"
        "t_refuses_same_fact_classes[True-knowledge/platform/governance/precedence.md"
        "]"
    ): 5.63,
    (
        "tests/test_governance_state.py::test_pr3_retained_knowledge_post_freeze_drif"
        "t_refuses_same_fact_classes[True-knowledge/platform/worker-conventions/place"
        "ment.md]"
    ): 5.36,
    (
        "tests/test_governance_state.py::test_preparation_cli_requires_explicit_complete_binding"
    ): 7.15,
    (
        "tests/test_governance_state.py::test_preparation_hostile_inputs_refuse_witho"
        "ut_writes[adr-bytes]"
    ): 6.33,
    (
        "tests/test_governance_state.py::test_preparation_hostile_inputs_refuse_witho"
        "ut_writes[adr-enumeration]"
    ): 6.17,
    (
        "tests/test_governance_state.py::test_preparation_hostile_inputs_refuse_witho"
        "ut_writes[archive-bytes]"
    ): 6.33,
    (
        "tests/test_governance_state.py::test_preparation_hostile_inputs_refuse_witho"
        "ut_writes[inventory-bytes]"
    ): 6.10,
    (
        "tests/test_governance_state.py::test_preparation_hostile_inputs_refuse_witho"
        "ut_writes[manifest-bytes]"
    ): 3.96,
    (
        "tests/test_governance_state.py::test_preparation_hostile_inputs_refuse_witho"
        "ut_writes[missing-base]"
    ): 1.38,
    (
        "tests/test_governance_state.py::test_preparation_hostile_inputs_refuse_witho"
        "ut_writes[missing-member]"
    ): 6.48,
    (
        "tests/test_governance_state.py::test_preparation_hostile_inputs_refuse_witho"
        "ut_writes[prior-registry]"
    ): 2.64,
    (
        "tests/test_governance_state.py::test_preparation_hostile_inputs_refuse_witho"
        "ut_writes[same-bundle-other-base]"
    ): 6.12,
    (
        "tests/test_governance_state.py::test_preparation_hostile_inputs_refuse_witho"
        "ut_writes[state-bytes]"
    ): 6.61,
    (
        "tests/test_governance_state.py::test_preparation_hostile_inputs_refuse_witho"
        "ut_writes[surviving-source]"
    ): 6.14,
    (
        "tests/test_governance_state.py::test_preparation_hostile_inputs_refuse_witho"
        "ut_writes[test-envelope]"
    ): 4.02,
    (
        "tests/test_governance_state.py::test_preparation_hostile_inputs_refuse_witho"
        "ut_writes[unknown-base]"
    ): 1.40,
    (
        "tests/test_governance_state.py::test_preparation_hostile_inputs_refuse_witho"
        "ut_writes[unknown-field]"
    ): 2.49,
    (
        "tests/test_governance_state.py::test_preparation_hostile_inputs_refuse_witho"
        "ut_writes[unregistered-marker]"
    ): 4.24,
    (
        "tests/test_governance_state.py::test_preparation_hostile_inputs_refuse_witho"
        "ut_writes[wrong-bundle]"
    ): 2.53,
    (
        "tests/test_governance_state.py::test_preparation_hostile_inputs_refuse_witho"
        "ut_writes[wrong-freshness]"
    ): 6.23,
    (
        "tests/test_governance_state.py::test_preparation_independent_binding_mutants"
        "_are_killed[freshness]"
    ): 6.28,
    (
        "tests/test_governance_state.py::test_preparation_independent_binding_mutants"
        "_are_killed[promoted-bytes]"
    ): 3.92,
    (
        "tests/test_governance_state.py::test_preparation_inputs_are_bound_copies_not"
        "_mutable_rereads"
    ): 2.56,
    (
        "tests/test_governance_state.py::test_preparation_io_failure_restores_all_tar"
        "gets[cleanup-False]"
    ): 9.03,
    (
        "tests/test_governance_state.py::test_preparation_io_failure_restores_all_tar"
        "gets[cleanup-True]"
    ): 8.67,
    (
        "tests/test_governance_state.py::test_preparation_io_failure_restores_all_tar"
        "gets[publish-second-False]"
    ): 8.78,
    (
        "tests/test_governance_state.py::test_preparation_io_failure_restores_all_tar"
        "gets[publish-second-True]"
    ): 8.81,
    (
        "tests/test_governance_state.py::test_preparation_io_failure_restores_all_tar"
        "gets[publish-third-False]"
    ): 8.59,
    (
        "tests/test_governance_state.py::test_preparation_io_failure_restores_all_tar"
        "gets[publish-third-True]"
    ): 5.20,
    (
        "tests/test_governance_state.py::test_preparation_io_failure_restores_all_tar"
        "gets[read-only-False]"
    ): 5.05,
    (
        "tests/test_governance_state.py::test_preparation_io_failure_restores_all_tar"
        "gets[read-only-True]"
    ): 8.52,
    (
        "tests/test_governance_state.py::test_preparation_io_failure_restores_all_tar"
        "gets[stage-False]"
    ): 8.99,
    (
        "tests/test_governance_state.py::test_preparation_io_failure_restores_all_tar"
        "gets[stage-True]"
    ): 8.83,
    (
        "tests/test_governance_state.py::test_preparation_missing_historical_observat"
        "ion_fails_closed"
    ): 2.39,
    (
        "tests/test_governance_state.py::test_preparation_normal_raw_diagnostics_iden"
        "tical_to_pre_correction"
    ): 32.11,
    (
        "tests/test_governance_state.py::test_preparation_parity_with_equivalent_norm"
        "al_test_attested_state"
    ): 12.02,
    (
        "tests/test_governance_state.py::test_preparation_recomputes_each_freshness_c"
        "lass[consumer-ADV-G71]"
    ): 2.45,
    (
        "tests/test_governance_state.py::test_preparation_recomputes_each_freshness_c"
        "lass[evidence-ADV-G73]"
    ): 4.23,
    (
        "tests/test_governance_state.py::test_preparation_recomputes_each_freshness_c"
        "lass[primitive-ADV-G69]"
    ): 4.35,
    (
        "tests/test_governance_state.py::test_preparation_recomputes_each_freshness_c"
        "lass[relationship-ADV-G69]"
    ): 4.28,
    (
        "tests/test_governance_state.py::test_preparation_shallow_history_cannot_prov"
        "e_no_prior_registry"
    ): 2.16,
    (
        "tests/test_governance_state.py::test_preparation_snapshot_application_fence[after-staging]"
    ): 4.22,
    (
        "tests/test_governance_state.py::test_preparation_snapshot_application_fence[archive-bytes]"
    ): 2.78,
    (
        "tests/test_governance_state.py::test_preparation_snapshot_application_fence["
        "directory-mode]"
    ): 2.51,
    (
        "tests/test_governance_state.py::test_preparation_snapshot_application_fence[ignored-extra]"
    ): 4.30,
    (
        "tests/test_governance_state.py::test_preparation_snapshot_application_fence["
        "missing-member]"
    ): 4.34,
    "tests/test_governance_state.py::test_preparation_snapshot_application_fence[mode]": 4.57,
    "tests/test_governance_state.py::test_preparation_snapshot_application_fence[new-adr]": 4.26,
    (
        "tests/test_governance_state.py::test_preparation_snapshot_application_fence["
        "promoted-inventory]"
    ): 4.38,
    (
        "tests/test_governance_state.py::test_preparation_snapshot_application_fence["
        "promoted-manifest]"
    ): 2.74,
    (
        "tests/test_governance_state.py::test_preparation_snapshot_application_fence["
        "promoted-state]"
    ): 2.42,
    (
        "tests/test_governance_state.py::test_preparation_snapshot_application_fence["
        "resurrected-candidate]"
    ): 4.37,
    (
        "tests/test_governance_state.py::test_preparation_snapshot_application_fence[staged-bytes]"
    ): 4.28,
    (
        "tests/test_governance_state.py::test_preparation_snapshot_application_fence[staged-extra]"
    ): 4.25,
    (
        "tests/test_governance_state.py::test_preparation_snapshot_application_fence[staged-mode]"
    ): 4.29,
    (
        "tests/test_governance_state.py::test_preparation_snapshot_application_fence[target-bytes]"
    ): 4.13,
    (
        "tests/test_governance_state.py::test_preparation_snapshot_application_fence[target-layout]"
    ): 2.83,
    (
        "tests/test_governance_state.py::test_preparation_structural_proof_refuses_re"
        "hashed_malformed_base[source-manifest.json]"
    ): 2.54,
    (
        "tests/test_governance_state.py::test_preparation_structural_proof_refuses_re"
        "hashed_malformed_base[state.json]"
    ): 2.94,
    (
        "tests/test_governance_state.py::test_promoted_layout_executes_genesis_tests_"
        "without_candidate_enoent[False]"
    ): 93.89,
    (
        "tests/test_governance_state.py::test_promoted_layout_executes_genesis_tests_"
        "without_candidate_enoent[True]"
    ): 79.26,
    "tests/test_governance_state.py::test_prop_g05_no_query_output_ever_contains_authorized": 1.68,
    (
        "tests/test_governance_state.py::test_prop_g09_genesis_source_waiver_and_memb"
        "er_permutations_are_canonical"
    ): 2.87,
    (
        "tests/test_governance_state.py::test_second_freshness_after_promotion_is_the"
        "_identical_complete_receipt"
    ): 9.10,
    (
        "tests/test_governance_state.py::test_spike_policy_requires_bound_evidence_an"
        "d_no_retrospective_openspec"
    ): 1.08,
    (
        "tests/test_governance_state.py::test_task_7_2_invalid_seed_never_yields_read"
        "iness[accepted-lifecycle]"
    ): 3.82,
    (
        "tests/test_governance_state.py::test_task_7_2_invalid_seed_never_yields_read"
        "iness[bare-node]"
    ): 3.37,
    (
        "tests/test_governance_state.py::test_task_7_2_invalid_seed_never_yields_read"
        "iness[impossible-prerequisite]"
    ): 6.07,
    (
        "tests/test_governance_state.py::test_task_7_2_invalid_seed_never_yields_read"
        "iness[stored-resolution]"
    ): 5.79,
    (
        "tests/test_governance_state.py::test_task_7_2_invalid_seed_never_yields_read"
        "iness[undeclared-relationship]"
    ): 5.80,
    "tests/test_governance_state.py::test_temporal_adv_g105_rehashed_date_history[Accepted]": 1.67,
    "tests/test_governance_state.py::test_temporal_adv_g105_rehashed_date_history[Rejected]": 1.57,
    (
        "tests/test_governance_state.py::test_temporal_adv_g105_rehashed_date_history[Superseded]"
    ): 1.69,
    (
        "tests/test_governance_state.py::test_temporal_archive_stage_cannot_be_reboun"
        "d_to_common_source"
    ): 3.61,
    (
        "tests/test_governance_state.py::test_temporal_consumed_bridge_is_immutable_h"
        "istorical_evidence[bridge-evidence.json]"
    ): 1.69,
    (
        "tests/test_governance_state.py::test_temporal_consumed_bridge_is_immutable_h"
        "istorical_evidence[bridge-verification.md]"
    ): 1.59,
    (
        "tests/test_governance_state.py::test_temporal_extraction_replays_exact_prepa"
        "ration_without_rebinding"
    ): 3.27,
    (
        "tests/test_governance_state.py::test_temporal_frozen_planning_bytes_and_rule"
        "_values_both_bind"
    ): 4.36,
    (
        "tests/test_governance_state.py::test_temporal_mut_g21_independent_manifest_kills[coverage]"
    ): 8.60,
    (
        "tests/test_governance_state.py::test_temporal_mut_g21_independent_manifest_k"
        "ills[disposition]"
    ): 8.81,
    (
        "tests/test_governance_state.py::test_temporal_mut_g21_independent_manifest_k"
        "ills[gitCommitterAt]"
    ): 5.67,
    (
        "tests/test_governance_state.py::test_temporal_mut_g21_independent_manifest_k"
        "ills[recordedAt]"
    ): 5.40,
    (
        "tests/test_governance_state.py::test_temporal_mut_g21_independent_manifest_kills[sources]"
    ): 5.11,
    (
        "tests/test_governance_state.py::test_temporal_ordinary_non_self_reference_an"
        "d_no_genesis_replay[Accepted]"
    ): 1.23,
    (
        "tests/test_governance_state.py::test_temporal_ordinary_non_self_reference_an"
        "d_no_genesis_replay[Rejected]"
    ): 1.22,
    (
        "tests/test_governance_state.py::test_temporal_preparation_planning_bindings_"
        "refuse_rehashed_drift[dropped-preparation]"
    ): 3.69,
    (
        "tests/test_governance_state.py::test_temporal_preparation_planning_bindings_"
        "refuse_rehashed_drift[hash]"
    ): 3.86,
    (
        "tests/test_governance_state.py::test_temporal_preparation_planning_bindings_"
        "refuse_rehashed_drift[missing]"
    ): 2.30,
    (
        "tests/test_governance_state.py::test_temporal_preparation_planning_bindings_"
        "refuse_rehashed_drift[mixed-revision]"
    ): 2.12,
    "tests/test_governance_state.py::test_temporal_projection_and_query_dates": 7.17,
    "tests/test_governance_state.py::test_temporal_real_source_and_archive_split": 2.51,
    (
        "tests/test_governance_state.py::test_temporal_rehashed_manifest_refuses[auth"
        "or-as-committer]"
    ): 3.58,
    "tests/test_governance_state.py::test_temporal_rehashed_manifest_refuses[author]": 2.44,
    "tests/test_governance_state.py::test_temporal_rehashed_manifest_refuses[committer]": 2.19,
    "tests/test_governance_state.py::test_temporal_rehashed_manifest_refuses[date]": 2.19,
    "tests/test_governance_state.py::test_temporal_rehashed_manifest_refuses[decided-bytes]": 3.69,
    (
        "tests/test_governance_state.py::test_temporal_rehashed_manifest_refuses[deli"
        "very-transition]"
    ): 3.57,
    "tests/test_governance_state.py::test_temporal_rehashed_manifest_refuses[duplicate-row]": 3.71,
    (
        "tests/test_governance_state.py::test_temporal_rehashed_manifest_refuses[duplicate-source]"
    ): 3.45,
    (
        "tests/test_governance_state.py::test_temporal_rehashed_manifest_refuses[exte"
        "rnal-transition]"
    ): 2.57,
    "tests/test_governance_state.py::test_temporal_rehashed_manifest_refuses[extra]": 2.22,
    (
        "tests/test_governance_state.py::test_temporal_rehashed_manifest_refuses[false-comparison]"
    ): 2.14,
    "tests/test_governance_state.py::test_temporal_rehashed_manifest_refuses[legacy-date]": 3.80,
    (
        "tests/test_governance_state.py::test_temporal_rehashed_manifest_refuses[legacy-differs]"
    ): 3.76,
    "tests/test_governance_state.py::test_temporal_rehashed_manifest_refuses[legacy-kind]": 3.72,
    (
        "tests/test_governance_state.py::test_temporal_rehashed_manifest_refuses[legacy-recorded]"
    ): 3.54,
    "tests/test_governance_state.py::test_temporal_rehashed_manifest_refuses[message]": 2.63,
    "tests/test_governance_state.py::test_temporal_rehashed_manifest_refuses[missing-row]": 2.25,
    (
        "tests/test_governance_state.py::test_temporal_rehashed_manifest_refuses[missing-source]"
    ): 2.15,
    (
        "tests/test_governance_state.py::test_temporal_rehashed_manifest_refuses[miss"
        "ing-transition]"
    ): 3.56,
    (
        "tests/test_governance_state.py::test_temporal_rehashed_manifest_refuses[no-disposition]"
    ): 3.73,
    "tests/test_governance_state.py::test_temporal_rehashed_manifest_refuses[predecessor]": 3.64,
    "tests/test_governance_state.py::test_temporal_rehashed_manifest_refuses[selector]": 3.63,
    "tests/test_governance_state.py::test_temporal_rehashed_manifest_refuses[source-hash]": 2.64,
    "tests/test_governance_state.py::test_temporal_rehashed_manifest_refuses[unknown-adr]": 2.23,
    (
        "tests/test_governance_state.py::test_temporal_rehashed_manifest_refuses[wron"
        "g-comparison-date]"
    ): 2.15,
    (
        "tests/test_governance_state.py::test_temporal_rehashed_manifest_refuses[wron"
        "g-source-revision]"
    ): 3.81,
    (
        "tests/test_governance_state.py::test_the_bound_activation_revision_is_the_on"
        "e_genesis_exception"
    ): 8.37,
    (
        "tests/test_governance_state.py::test_valid_completion_binds_scope_and_separa"
        "tes_historical_authorization"
    ): 1.23,
    (
        "tests/test_openspec_cli_conformance.py::test_the_parser_itself_reports_the_serialized_dag"
    ): 1.02,
    (
        "tests/test_openspec_cli_conformance.py::test_the_parser_reports_apply_blocke"
        "d_until_the_review_exists"
    ): 1.45,
    (
        "tests/test_pi_infrastructure.py::test_backup_verify_offline_disposable_fixtu"
        "re_round_trip_and_tamper_refusal[gpg]"
    ): 1.64,
    (
        "tests/test_pi_infrastructure.py::test_backup_verify_rejects_path_traversal_u"
        "nlisted_members_and_unsafe_restore_dirs"
    ): 1.09,
    (
        "tests/test_pi_infrastructure.py::test_verify_host_readiness_offline_fixtures"
        "_cover_empirical_gaps"
    ): 3.15,
    "tests/test_source_imports.py::test_a_comment_between_tokens_does_not_hide_an_import": 2.64,
    "tests/test_source_imports.py::test_a_commented_out_import_is_not_an_import": 2.10,
    "tests/test_source_imports.py::test_a_gate_that_stopped_importing_the_seam_is_refused": 3.85,
    "tests/test_source_imports.py::test_an_import_inside_a_literal_is_text_not_an_import": 1.64,
    "tests/test_source_imports.py::test_every_import_form_creates_an_edge": 2.22,
    (
        "tests/test_source_imports.py::test_the_gate_parses_through_the_seam_and_the_"
        "normal_compiler_cannot_replace_it"
    ): 1.61,
    "tests/test_source_imports.py::test_typescript_only_import_forms_are_edges": 1.27,
    (
        "tests/test_ts7_compiler_authority.py::test_no_source_file_loads_an_unstable_typescript_api"
    ): 1.02,
    "tests/test_ts7_emit_differential.py::test_an_edited_baseline_is_detected": 8.78,
    (
        "tests/test_ts7_emit_lifecycle.py::test_future_compiler_cannot_bypass_predece"
        "ssor_maintenance[packages/tsconfig/base.json]"
    ): 3.49,
    (
        "tests/test_ts7_emit_lifecycle.py::test_future_compiler_cannot_bypass_predece"
        "ssor_maintenance[scripts/check-toolchain-boundaries.mjs]"
    ): 5.11,
    (
        "tests/test_ts7_emit_lifecycle.py::test_historical_cutover_differential_repla"
        "ys_with_unchanged_evidence"
    ): 11.74,
    (
        "tests/test_ts7_emit_lifecycle.py::test_ordinary_emitted_source_can_change_wi"
        "thout_rewriting_history"
    ): 1.80,
    (
        "tests/test_ts7_language_compatibility.py::test_r1_legitimate_new_conforming_"
        "package_is_admitted"
    ): 1.22,
}
