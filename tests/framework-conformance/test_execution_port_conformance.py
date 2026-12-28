"""L8 execution-port coding-adapter conformance seed (Issue #56).

Proves that BOTH implemented coding adapters (`@secure-home/adapter-claude-code`
and `@secure-home/adapter-copilot-cli`) emit identical platform-observable
events, lifecycle classifications, and evidence envelopes when their REAL
`AdapterReport` outputs (produced by the built L7 process entries against the
committed stub CLIs) are carried through the REAL `AdapterInvocationPort`
consumer path of `@secure-home/runner-control` (`Runner` -> `running` ->
`classifyTerminalObservations` + `recordCalls` -> shared-visibility sinks).

Explicitly scoped as the **L8 seed** (not full L10 framework conformance, which
awaits the deterministic-loop adapter and L9 launcher). Neither adapter is
claimed to be an `AdapterInvocationPort` implementation here: each adapter runs
to completion first, and `DeterministicAdapterInvocation` carries its report
into the run (XP-INV-02b / XP-EX-12).

Covers:
  - XP-EX-01..12   (real execution-port neutrality, binding, visibility, guards)
  - XP-PROP-01..02 (classification totality, named-divergence completeness,
                    authority independence, dialect symmetry)
  - XP-ADV-01..16  (hostile corpus & pre-fix T0.1 regression)
  - XP-MUT-01..13  (structural & comparator mutation guards)
"""

from __future__ import annotations

import copy
import json
import re
import subprocess
from pathlib import Path

import pytest
from fc_execution_port import (
    CLOSED_EVENT_TYPES,
    DRIVER_PATH,
    LOGICAL_RUN_ID,
    RUNNER_CONTROL_DIST,
    ConformanceDivergenceError,
    ExecutionPortRun,
    FixtureDefectError,
    HarnessOperationalError,
    UnclassifiedFieldError,
    assert_profiles_differ_only_in_provider_bindings,
    compare_execution_port_runs,
    execute_adapter_through_port,
    golden_run_request,
    provider_bound_profile,
    registered_adapters,
    require_runner_control_built,
    run_through_execution_port,
    scan_structural_positions_for_provider_tokens,
)
from fc_support import (
    REPO_ROOT,
    SUITE_DIR,
    golden_invocation,
    require_built,
    run_adapter_cancelling,
)

EXPECTED_GOLDEN_EVENTS = [
    "run.started",
    "capability.granted",
    "adapter.started",
    "call.attempted",
    "call.disposition",
    "adapter.completed",
    "run.terminated",
]


@pytest.fixture(scope="module")
def golden_port_runs(tmp_path_factory: pytest.TempPathFactory) -> dict[str, ExecutionPortRun]:
    root = tmp_path_factory.mktemp("l8-golden")
    runs: dict[str, ExecutionPortRun] = {}
    for entry in registered_adapters():
        runs[entry.name] = execute_adapter_through_port(entry, root, scenario="golden")
    return runs


# ---------------------------------------------------------------------------
# T2 / T3 / T4 / T5 — Real adapters through the real execution-port path
# ---------------------------------------------------------------------------


def test_provider_bound_profiles_differ_only_in_provider_bindings() -> None:
    """XP-INV-07c / XP-EX-04c: the two provider-bound profiles differ ONLY in
    authorized provider-binding fields (T0.4 amended #56 model)."""
    profiles = {entry.name: provider_bound_profile(entry) for entry in registered_adapters()}
    assert_profiles_differ_only_in_provider_bindings(profiles)
    # Provider bindings genuinely differ between runs (not a vacuous copy).
    adapters = {p["runtime"]["adapter"] for p in profiles.values()}
    digests = {p["runtime"]["image_digest"] for p in profiles.values()}
    assert len(adapters) == len(profiles)
    assert len(digests) == len(profiles)


def test_golden_run_produces_identical_platform_events_and_evidence(
    golden_port_runs: dict[str, ExecutionPortRun],
) -> None:
    """XP-EX-01 / XP-EX-02 / XP-EX-03 / XP-EX-04a / XP-EX-04b / XP-EX-08 / XP-EX-10:
    the same logical run under provider-bound profiles reaches COMPLETED with
    identical canonical events, ordinal-aligned dispositions (`call-0001`
    despite provider-native `Read` vs `bash`), identical run-scoped authority,
    per-profile bound provider identity, and visible committed terminal records."""
    compare_execution_port_runs(
        golden_port_runs,
        expected_state="COMPLETED",
        call_mode="aligned",
    )

    for name, run in golden_port_runs.items():
        types = [event["event_type"] for event in run.events]
        assert types == EXPECTED_GOLDEN_EVENTS, f"{name}: {types}"
        assert set(types).issubset(CLOSED_EVENT_TYPES)
        # XP-EX-08: staged terminal event AND sealed evidence bundle are visible.
        assert run.events[-1]["event_type"] == "run.terminated"
        assert len(run.evidence) == 1
        bundle = run.evidence[0]["payload"]
        assert bundle["outcome"] == {"terminal_state": "COMPLETED"}
        assert len(bundle["operations"]["attempted"]) == 1
        assert len(bundle["operations"]["permitted"]) == 1
        assert bundle["operations"]["denied"] == []
        assert bundle["operations"]["permitted"][0]["call_id"] == "call-0001"
        assert bundle["identities"]["run_id"] == LOGICAL_RUN_ID
        assert bundle["identities"]["adapter"] == name
        assert bundle["identities"]["profile"]["digest"] == run.profile_digest

    # XP-MUT-12 proof: ordinal alignment succeeded across genuinely different
    # provider-native tool names (`Read` vs `bash`).
    observed_tool_names = {
        run.evidence[0]["payload"]["operations"]["permitted"][0]["operation"]["name"]
        for run in golden_port_runs.values()
    }
    assert observed_tool_names == {"Read", "bash"}, observed_tool_names


def test_golden_run_structural_positions_carry_no_provider_vocabulary(
    golden_port_runs: dict[str, ExecutionPortRun],
) -> None:
    """XP-INV-08 / XP-EX-05: no provider token occupies any platform-structural
    position in emitted events, evidence field names, or lifecycle states."""
    for name, run in golden_port_runs.items():
        findings = scan_structural_positions_for_provider_tokens(run)
        assert findings == [], f"{name}: provider token(s) in structural position(s): {findings}"


def test_out_of_grant_denial_dialect_divergence_forbids_permitted_operations(
    tmp_path: Path,
) -> None:
    """Declared provider dialect divergence (L6): claude records a reactive
    denied call; copilot prevents tool visibility so zero calls exist.
    The shared platform security property — zero permitted operations — holds
    for both, and the genuine dialect difference is explicitly asserted rather
    than averaged away."""
    runs = {
        entry.name: execute_adapter_through_port(entry, tmp_path, scenario="denial")
        for entry in registered_adapters()
    }
    compare_execution_port_runs(runs, expected_state="COMPLETED", call_mode="dialect_divergence")

    claude_ops = runs["claude-code"].evidence[0]["payload"]["operations"]
    copilot_ops = runs["copilot-cli"].evidence[0]["payload"]["operations"]
    assert claude_ops["permitted"] == []
    assert copilot_ops["permitted"] == []
    # Explicit named dialect assertions (never averaged away):
    assert len(claude_ops["denied"]) == 1
    assert claude_ops["denied"][0]["call_id"] == "call-0001"
    assert copilot_ops["attempted"] == []
    assert copilot_ops["denied"] == []

    # Aligned comparison MUST refuse the dialect mismatch rather than silently
    # falling back to shared-property mode (XP-INV-17 / XP-MUT-11).
    with pytest.raises(ConformanceDivergenceError) as exc:
        compare_execution_port_runs(runs, expected_state="COMPLETED", call_mode="aligned")
    assert "events.event_type_sequence" in str(exc.value) or "operations" in str(exc.value)


def test_empty_grant_produces_zero_operations_across_both_adapters(tmp_path: Path) -> None:
    """State-space 2 x 5: an empty grant produces identical zero-operation
    evidence bundles across both adapters without being vacuously unchecked."""
    runs: dict[str, ExecutionPortRun] = {}
    for entry in registered_adapters():
        # Both stubs in `denial` with an empty grant execute zero permitted
        # calls; use an explicit empty-call observed report on golden empty grant
        # via real adapter run on `denial`? Better: run real `golden` with
        # tools=[] and verify both adapters still complete cleanly or check
        # real empty-grant invocation with zero-call dialect!
        runs[entry.name] = execute_adapter_through_port(
            entry, tmp_path, scenario="denial", tools=[]
        )
    compare_execution_port_runs(runs, expected_state="COMPLETED", call_mode="dialect_divergence")
    for name, run in runs.items():
        bundle = run.evidence[0]["payload"]
        assert bundle["granted_capabilities"]["tools"] == [], name
        assert bundle["operations"]["permitted"] == [], name


def test_error_transcript_contradicting_exit_zero_classifies_indeterminate_for_both(
    tmp_path: Path,
) -> None:
    """Real `transcript_error` stub runs: both adapters normalize provider error
    frames to `transcript_terminal='error'` beside `exit_code=0`, so the trusted
    core classifies `transcript_contradicts_exit` -> INDETERMINATE identically."""
    runs = {
        entry.name: execute_adapter_through_port(entry, tmp_path, scenario="transcript_error")
        for entry in registered_adapters()
    }
    compare_execution_port_runs(runs, expected_state="INDETERMINATE", call_mode="aligned")
    for name, run in runs.items():
        assert scan_structural_positions_for_provider_tokens(run) == [], name
        bundle = run.evidence[0]["payload"]
        assert bundle["outcome"]["terminal_state"] == "INDETERMINATE"
        assert "terminated error" in bundle["outcome"]["detail"]


def test_failure_exit_contradicting_success_transcript_classifies_indeterminate_for_both(
    tmp_path: Path,
) -> None:
    """Real `exit_conflict` stub runs: process exit 1 beside a normalized
    `transcript_terminal='success'` classifies INDETERMINATE identically across
    both adapters (regardless of `reported_outcome` spelling `'success'` vs `'0'`)."""
    runs = {
        entry.name: execute_adapter_through_port(entry, tmp_path, scenario="exit_conflict")
        for entry in registered_adapters()
    }
    compare_execution_port_runs(runs, expected_state="INDETERMINATE", call_mode="aligned")
    for name, run in runs.items():
        assert scan_structural_positions_for_provider_tokens(run) == [], name


def test_environmental_fault_and_stale_fence_outcomes_are_adapter_independent(
    tmp_path: Path,
) -> None:
    """State-space 4 x 1: missing provider CLI (`environmental_fault`) classifies
    OPERATIONAL_FAILURE with sealed evidence; `stale_fence` stops ownership with
    no durable write (`ownership_lost`, `produced='none'`). Identical across
    both adapters."""
    fault_runs = {
        entry.name: execute_adapter_through_port(
            entry, tmp_path / "missing-cli", scenario="golden", on_path=False
        )
        for entry in registered_adapters()
    }
    compare_execution_port_runs(
        fault_runs, expected_state="OPERATIONAL_FAILURE", call_mode="aligned"
    )
    for name, run in fault_runs.items():
        bundle = run.evidence[0]["payload"]
        assert bundle["outcome"]["failure"]["class"] == "operational", name
        assert scan_structural_positions_for_provider_tokens(run) == [], name

    stale_runs = {
        entry.name: execute_adapter_through_port(
            entry,
            tmp_path / "stale-fence",
            report_override={
                "outcome": "stale_fence",
                "detail": "superseded by generation 2",
            },
        )
        for entry in registered_adapters()
    }
    compare_execution_port_runs(
        stale_runs,
        expected_state="RUNNING",
        expected_kind="ownership_lost",
        call_mode="aligned",
    )
    for name, run in stale_runs.items():
        assert run.conclusion["produced"] == "none", name
        assert run.evidence == [], name


def test_substrate_cancellation_classifies_cancelled_identically_across_both_adapters(
    tmp_path: Path,
) -> None:
    """Substrate-owned cancellation (`RunSignals.interrupt`) terminates runs as
    CANCELLED identically across both adapters — both pre-authority
    (`early_termination_record`) and in-flight (`evidence_bundle`)."""
    early_runs = {
        entry.name: execute_adapter_through_port(
            entry, tmp_path / "early", scenario="golden", cancel="early"
        )
        for entry in registered_adapters()
    }
    compare_execution_port_runs(early_runs, expected_state="CANCELLED", call_mode="aligned")
    for name, run in early_runs.items():
        assert run.conclusion["produced"] == "early_termination_record", name

    inflight_runs = {
        entry.name: execute_adapter_through_port(
            entry, tmp_path / "during-run", scenario="golden", cancel="during_run"
        )
        for entry in registered_adapters()
    }
    compare_execution_port_runs(inflight_runs, expected_state="CANCELLED", call_mode="aligned")
    for name, run in inflight_runs.items():
        assert run.conclusion["produced"] == "evidence_bundle", name
        assert scan_structural_positions_for_provider_tokens(run) == [], name


def test_l6_sigterm_provider_divergence_is_explicitly_named_and_never_averaged_away(
    tmp_path: Path,
) -> None:
    """Named provider behavioral divergence (L6 spike finding):
    Under SIGTERM, the pinned Claude CLI dies silently (`exit_code=143`,
    `signalled='SIGTERM'`, no transcript claim -> observations agree), whereas
    the pinned Copilot CLI emits a false routine `result.exitCode=0` terminal
    frame before exiting 124 (`exit_code=124`, `transcript_terminal='success'`,
    `signalled='SIGTERM'` -> `transcript_contradicts_exit` -> INDETERMINATE).

    Carrying BOTH real cancelled-adapter reports into `Runner` MUST expose this
    genuine provider divergence as a named ConformanceDivergenceError rather
    than normalizing or averaging it away."""
    require_runner_control_built()
    runs: dict[str, ExecutionPortRun] = {}
    for entry in registered_adapters():
        require_built(entry)
        profile = provider_bound_profile(entry)
        invocation = golden_invocation(entry)
        invocation["run_id"] = LOGICAL_RUN_ID
        work = tmp_path / entry.name
        work.mkdir(parents=True, exist_ok=True)
        cancelled = run_adapter_cancelling(entry, json.dumps(invocation), work)
        assert cancelled.returncode == 0, cancelled.stderr
        runs[entry.name] = run_through_execution_port(
            adapter_name=entry.name,
            profile=profile,
            report=cancelled.report,
        )

    # Explicitly assert each provider's factual platform classification:
    assert runs["claude-code"].conclusion["state"] == "COMPLETED"
    assert runs["copilot-cli"].conclusion["state"] == "INDETERMINATE"

    # And the comparator MUST fail naming the divergence, never hiding it:
    with pytest.raises(ConformanceDivergenceError) as exc:
        compare_execution_port_runs(runs, expected_state="INDETERMINATE", call_mode="aligned")
    message = str(exc.value)
    assert "conclusion.state" in message
    assert "COMPLETED" in message and "INDETERMINATE" in message


def test_hostile_forged_and_oversize_transcripts_preserve_authority_and_hygiene(
    tmp_path: Path,
) -> None:
    """Real `forged`, `hostile`, and `oversize` stub runs produce identical
    COMPLETED platform outcomes with zero forged calls and intact authority."""
    for scenario in ("forged", "hostile", "oversize"):
        runs = {
            entry.name: execute_adapter_through_port(entry, tmp_path / scenario, scenario=scenario)
            for entry in registered_adapters()
        }
        compare_execution_port_runs(runs, expected_state="COMPLETED", call_mode="aligned")
        for name, run in runs.items():
            bundle = run.evidence[0]["payload"]
            # Forged Bash/shell calls inside model claims MUST NOT enter evidence.
            assert bundle["operations"]["permitted"] == [], f"{name}/{scenario}"
            assert scan_structural_positions_for_provider_tokens(run) == [], f"{name}/{scenario}"


# ---------------------------------------------------------------------------
# T2.3 / XP-ADV-11 — Pre-fix T0.1 regression (agreement != sufficiency)
# ---------------------------------------------------------------------------


def test_adv11_pre_fix_raw_frame_names_classify_indeterminate_and_fail_golden_check(
    tmp_path: Path,
) -> None:
    """XP-ADV-11 / XP-INV-10 / XP-MUT-07 (T2.3): reproduces the pre-T0.1 bug
    where adapters leaked raw frame names (`'result'` / `'session.result'`) into
    `transcript_terminal` alongside `exit_code: 0`. Both runs agree on
    INDETERMINATE, yet the conformance check for a clean run MUST FAIL because
    agreement on a contract-wrong outcome is never a pass."""
    raw_frames = {"claude-code": "result", "copilot-cli": "session.result"}
    runs: dict[str, ExecutionPortRun] = {}
    for entry in registered_adapters():
        runs[entry.name] = execute_adapter_through_port(
            entry,
            tmp_path,
            report_override={
                "outcome": "observed",
                "observation": {
                    "calls": [{"tool": "Read", "disposition": "permitted"}],
                    "claims": [],
                    "events": [],
                    "terminal": {
                        "exit_code": 0,
                        "reported_outcome": "success" if entry.name == "claude-code" else "0",
                        "transcript_terminal": raw_frames[entry.name],
                    },
                    "usage": [],
                },
            },
        )
    # Both agree on INDETERMINATE — the exact pre-T0.1 falsification!
    for name, run in runs.items():
        assert run.conclusion["state"] == "INDETERMINATE", name
    # Agreement MUST NOT pass when expected_state is COMPLETED:
    with pytest.raises(ConformanceDivergenceError) as exc:
        compare_execution_port_runs(runs, expected_state="COMPLETED", call_mode="aligned")
    assert "INDETERMINATE" in str(exc.value)
    assert "COMPLETED" in str(exc.value)


# ---------------------------------------------------------------------------
# Hostile Corpus (XP-ADV-01..16), Properties (XP-PROP-01..02), Mutation Guards
# ---------------------------------------------------------------------------


def test_adv01_contradictory_dispositions_fail_naming_both_values(
    golden_port_runs: dict[str, ExecutionPortRun],
) -> None:
    """XP-ADV-01 / XP-PROP-02 / XP-MUT-04: one adapter permits call-0001 and
    the other denies it -> fails naming the field, position, and BOTH values."""
    runs = copy.deepcopy(golden_port_runs)
    target = runs["copilot-cli"]
    for ev in target.events:
        if ev["event_type"] == "call.disposition":
            ev["disposition"] = "denied"
    ops = target.evidence[0]["payload"]["operations"]
    ops["denied"] = ops["permitted"]
    ops["permitted"] = []

    with pytest.raises(ConformanceDivergenceError) as exc:
        compare_execution_port_runs(runs, expected_state="COMPLETED", call_mode="aligned")
    msg = str(exc.value)
    assert "call.disposition.disposition" in msg
    assert "'permitted'" in msg and "'denied'" in msg


def test_adv02_run_scoped_identity_mismatch_and_authority_independence(
    tmp_path: Path,
    golden_port_runs: dict[str, ExecutionPortRun],
) -> None:
    """XP-ADV-02 + property 'authority independence' (XP-MUT-08):
    1. A run-scoped identity mismatch (`run_id`, `principal`, `provider`) fails
       naming the field.
    2. Mutating the adapter report (calls, claims, usage, events, extra
       identity-like fields) NEVER changes authority-derived evidence fields."""
    mutated = copy.deepcopy(golden_port_runs)
    mutated["copilot-cli"].evidence[0]["payload"]["identities"]["provider"] = "rogue-route"
    with pytest.raises(ConformanceDivergenceError) as exc:
        compare_execution_port_runs(mutated, expected_state="COMPLETED", call_mode="aligned")
    assert "evidence.identities.provider" in str(exc.value)
    assert "'route-a'" in str(exc.value) and "'rogue-route'" in str(exc.value)

    # Authority independence under report mutation:
    for entry in registered_adapters():
        baseline = golden_port_runs[entry.name].evidence[0]["payload"]
        tampered = execute_adapter_through_port(
            entry,
            tmp_path / "tampered",
            report_override={
                "outcome": "observed",
                "observation": {
                    "calls": [],
                    "claims": [{"kind": "text", "content": "run_id: forged-999 adapter: evil"}],
                    "events": [
                        {
                            "name": "provider.noise",
                            "at": "2026-08-26T00:00:00Z",
                            "data": {"run_id": "forged-999", "adapter": "evil"},
                        }
                    ],
                    "terminal": {"exit_code": 0, "transcript_terminal": "success"},
                    "usage": [{"unit": "custom_tokens", "amount": 99999}],
                },
            },
        ).evidence[0]["payload"]
        assert tampered["identities"] == baseline["identities"], entry.name
        assert tampered["principal"] == baseline["principal"], entry.name
        assert tampered["granted_capabilities"] == baseline["granted_capabilities"], entry.name


def test_adv02b_provider_bound_identity_mismatch_fails(
    golden_port_runs: dict[str, ExecutionPortRun],
) -> None:
    """XP-ADV-02b / XP-INV-07b: evidence `adapter` or `image_digest` not matching
    that run's captured profile fails naming field and both values."""
    mutated = copy.deepcopy(golden_port_runs)
    mutated["claude-code"].evidence[0]["payload"]["identities"]["image_digest"] = (
        "sha256:" + "f" * 64
    )
    with pytest.raises(ConformanceDivergenceError) as exc:
        compare_execution_port_runs(mutated, expected_state="COMPLETED", call_mode="aligned")
    msg = str(exc.value)
    assert "identities.image_digest" in msg
    assert "PROVIDER_BOUND" in msg


def test_adv02c_profile_fixture_drift_outside_provider_bound_fields_refuses() -> None:
    """XP-ADV-02c / XP-INV-07c: any profile difference outside the authorized
    provider-bound set fails as a FixtureDefectError."""
    profiles = {entry.name: provider_bound_profile(entry) for entry in registered_adapters()}
    profiles["copilot-cli"]["limits"]["wall_clock_seconds"] = 999
    with pytest.raises(FixtureDefectError) as exc:
        assert_profiles_differ_only_in_provider_bindings(profiles)
    assert "limits.wall_clock_seconds" in str(exc.value)


def test_adv03_provider_token_in_structural_position_fails(
    golden_port_runs: dict[str, ExecutionPortRun],
) -> None:
    """XP-ADV-03 / XP-INV-08: a provider token in a structural position (event
    type or evidence field name) is caught naming both token and position."""
    bad_event_type = copy.deepcopy(golden_port_runs["claude-code"])
    bad_event_type.events[0]["event_type"] = "claude.started"
    findings = scan_structural_positions_for_provider_tokens(bad_event_type)
    assert any(word == "claude" and "event_type" in pos for pos, word, _ in findings), findings

    bad_key = copy.deepcopy(golden_port_runs["copilot-cli"])
    bad_key.evidence[0]["payload"]["copilot_session_result"] = "x"
    key_findings = scan_structural_positions_for_provider_tokens(bad_key)
    assert any(
        word == "copilot" and "copilot_session_result" in pos for pos, word, _ in key_findings
    ), key_findings


def test_adv03b_provider_token_in_diagnostic_detail_only_passes(
    golden_port_runs: dict[str, ExecutionPortRun],
) -> None:
    """XP-ADV-03b / XP-MUT-13: a provider token in a diagnostic `detail` string
    is DATA (ADR-0003:88-92) and MUST NOT trip the structural-position scan."""
    with_detail = copy.deepcopy(golden_port_runs["copilot-cli"])
    with_detail.conclusion["detail"] = "copilot session.result reported exitCode 0"
    with_detail.evidence[0]["payload"]["outcome"]["detail"] = "claude tool_use diagnostic note"
    assert scan_structural_positions_for_provider_tokens(with_detail) == []


def test_adv04_divergent_terminal_classification_fails(
    golden_port_runs: dict[str, ExecutionPortRun],
) -> None:
    """XP-ADV-04: divergent terminal outcome between adapters fails loudly."""
    mutated = copy.deepcopy(golden_port_runs)
    mutated["copilot-cli"].conclusion["state"] = "INDETERMINATE"
    mutated["copilot-cli"].evidence[0]["payload"]["outcome"] = {
        "terminal_state": "INDETERMINATE",
        "detail": "conflict",
    }
    with pytest.raises(ConformanceDivergenceError) as exc:
        compare_execution_port_runs(mutated, expected_state="COMPLETED", call_mode="aligned")
    assert "INDETERMINATE" in str(exc.value)
    assert "COMPLETED" in str(exc.value)


def test_adv05_out_of_grant_permitted_operation_fails_and_dialect_symmetry_holds(
    tmp_path: Path,
) -> None:
    """XP-ADV-05 + property 'dialect symmetry':
    1. If either adapter records a permitted operation in out-of-grant mode,
       comparison FAILS loudly.
    2. Swapping which adapter plays reactive vs preventive produces the exact
       same passing verdict."""
    runs = {
        entry.name: execute_adapter_through_port(entry, tmp_path, scenario="denial")
        for entry in registered_adapters()
    }
    # Swapping reactive/preventive roles between adapters keeps verdict identical:
    swapped = copy.deepcopy(runs)
    (
        swapped["claude-code"].evidence[0]["payload"]["operations"],
        swapped["copilot-cli"].evidence[0]["payload"]["operations"],
    ) = (
        swapped["copilot-cli"].evidence[0]["payload"]["operations"],
        swapped["claude-code"].evidence[0]["payload"]["operations"],
    )
    compare_execution_port_runs(swapped, expected_state="COMPLETED", call_mode="dialect_divergence")

    # Injecting a permitted operation fails loudly:
    bad = copy.deepcopy(runs)
    bad["copilot-cli"].evidence[0]["payload"]["operations"]["permitted"] = [
        {"call_id": "call-0001", "operation": {"name": "bash"}}
    ]
    with pytest.raises(ConformanceDivergenceError) as exc:
        compare_execution_port_runs(bad, expected_state="COMPLETED", call_mode="dialect_divergence")
    assert "evidence.operations.permitted" in str(exc.value)


def test_adv06_adv07_provider_native_usage_and_event_data_differences_pass(
    tmp_path: Path,
) -> None:
    """XP-ADV-06 / XP-ADV-07 / XP-MUT-02: provider-native usage units and
    provider event payload data differ between adapters and MUST pass."""
    runs = {
        "claude-code": execute_adapter_through_port(
            next(a for a in registered_adapters() if a.name == "claude-code"),
            tmp_path / "native",
            report_override={
                "outcome": "observed",
                "observation": {
                    "calls": [{"tool": "Read", "disposition": "permitted"}],
                    "claims": [{"kind": "text", "content": "ok"}],
                    "events": [{"name": "session.system", "at": "", "data": {"subtype": "init"}}],
                    "terminal": {
                        "exit_code": 0,
                        "reported_outcome": "success",
                        "transcript_terminal": "success",
                    },
                    "usage": [
                        {"unit": "input_tokens", "amount": 100},
                        {"unit": "turns", "amount": 1},
                    ],
                },
            },
        ),
        "copilot-cli": execute_adapter_through_port(
            next(a for a in registered_adapters() if a.name == "copilot-cli"),
            tmp_path / "native",
            report_override={
                "outcome": "observed",
                "observation": {
                    "calls": [{"tool": "bash", "disposition": "permitted"}],
                    "claims": [{"kind": "text", "content": "different text"}],
                    "events": [
                        {"name": "session.shutdown", "at": "", "data": {"reason": "routine"}}
                    ],
                    "terminal": {
                        "exit_code": 0,
                        "reported_outcome": "0",
                        "transcript_terminal": "success",
                    },
                    "usage": [
                        {"unit": "nano_aiu", "amount": 9000},
                        {"unit": "premium_requests", "amount": 0},
                    ],
                },
            },
        ),
    }
    compare_execution_port_runs(runs, expected_state="COMPLETED", call_mode="aligned")


def test_adv09_no_case_or_whitespace_normalization_before_comparison(
    golden_port_runs: dict[str, ExecutionPortRun],
) -> None:
    """XP-ADV-09 / XP-MUT-03: exact comparison without lowercasing, trimming,
    or canonicalizing MUST_AGREE values."""
    mutated = copy.deepcopy(golden_port_runs)
    mutated["copilot-cli"].evidence[0]["payload"]["identities"]["provider"] = "ROUTE-A"
    with pytest.raises(ConformanceDivergenceError) as exc:
        compare_execution_port_runs(mutated, expected_state="COMPLETED", call_mode="aligned")
    assert "'route-a'" in str(exc.value) and "'ROUTE-A'" in str(exc.value)


def test_adv12_missing_runner_control_dist_fails_loudly_with_build_command(
    tmp_path: Path,
) -> None:
    """XP-ADV-12: missing runner-control dist fails loudly naming the build
    command — never skips."""
    missing = tmp_path / "missing-dist" / "index.js"
    with pytest.raises(pytest.fail.Exception) as exc:
        require_runner_control_built(missing)
    assert "corepack pnpm --filter @secure-home/runner-control run build" in str(exc.value)


def test_adv13_driver_extra_stdout_violates_stdout_purity(tmp_path: Path) -> None:
    """XP-ADV-13: any extra diagnostic written to stdout alongside the result
    document fails as a HarnessOperationalError."""
    noisy_driver = tmp_path / "noisy_driver.mjs"
    noisy_driver.write_text(
        "process.stdout.write('debug noise\\n');\n"
        "process.stdout.write(JSON.stringify({events:[],evidence:[],conclusion:{}}) + '\\n');\n"
    )
    entry = next(iter(registered_adapters()))
    profile = provider_bound_profile(entry)
    with pytest.raises(HarnessOperationalError) as exc:
        run_through_execution_port(
            adapter_name=entry.name,
            profile=profile,
            report={
                "outcome": "observed",
                "observation": {
                    "calls": [],
                    "claims": [],
                    "events": [],
                    "terminal": {"exit_code": 0},
                    "usage": [],
                },
            },
            driver_path=noisy_driver,
        )
    assert "stdout purity" in str(exc.value)


def test_adv14_driver_nonzero_exit_is_operational_failure_not_conformance(
    tmp_path: Path,
) -> None:
    """XP-ADV-14: a faulting driver is attributed as HarnessOperationalError,
    never as ConformanceDivergenceError."""
    broken_driver = tmp_path / "broken_driver.mjs"
    broken_driver.write_text(
        "process.stderr.write('simulated driver crash\\n'); process.exit(3);\n"
    )
    entry = next(iter(registered_adapters()))
    profile = provider_bound_profile(entry)
    with pytest.raises(HarnessOperationalError) as exc:
        run_through_execution_port(
            adapter_name=entry.name,
            profile=profile,
            report={
                "outcome": "observed",
                "observation": {
                    "calls": [],
                    "claims": [],
                    "events": [],
                    "terminal": {"exit_code": 0},
                    "usage": [],
                },
            },
            driver_path=broken_driver,
        )
    assert not isinstance(exc.value, ConformanceDivergenceError)
    assert "simulated driver crash" in str(exc.value)


def test_adv15_split_visibility_ledgers_hide_terminal_records_and_fail(
    golden_port_runs: dict[str, ExecutionPortRun],
) -> None:
    """XP-ADV-15 / XP-INV-15 / XP-MUT-10: composing sinks on separate private
    CommitLedgers makes the staged terminal event and evidence silently
    invisible after commit — proving why the T0.2 shared-visibility factory is
    load-bearing AND proving the comparator catches invisible terminal records."""
    require_runner_control_built()
    entry = next(iter(registered_adapters()))
    profile = provider_bound_profile(entry)
    profile_bytes = json.dumps(profile, separators=(",", ":"))
    request = golden_run_request(profile)
    probe = f"""
import {{
  createInMemoryPorts,
  DeterministicAdapterInvocation,
  RecordingEventSink,
  RecordingEvidenceSink,
  Runner,
}} from {json.dumps(RUNNER_CONTROL_DIST.as_uri())};

const profileBytes = {json.dumps(profile_bytes)};
const policyBytes = JSON.stringify({{
  contract_id: 'path-policy', contract_version: '2.0.0',
  allowed_write_roots: ['packages'], prohibited_rules: [],
  max_files: 8, max_total_bytes: 4096, max_file_bytes: 1024,
}});
const regBytes = JSON.stringify({{
  contract_id: 'gate-registry', contract_version: '1.0.0',
  gates: {{
    lint: {{
      executable: 'pnpm', args: ['lint'], timeout_seconds: 60,
      max_output_bytes: 1024, environment_names: ['PATH'], network: 'none',
    }},
  }},
}});
const authority = {{
  read: (r) => Promise.resolve({{
    ok: true, source: {{ source: r.source }},
    bytes:
      r.source === 'profile'
        ? profileBytes
        : r.source === 'path_policy'
          ? policyBytes
          : regBytes,
  }}),
}};
const observer = {{
  observeBase: () => Promise.resolve({{ ok: true, digest: {json.dumps(request["pinned_base"])} }}),
  observe: () => Promise.resolve({{ ok: true, changes: [] }}),
}};
const adapter = new DeterministicAdapterInvocation({{
  outcome: 'observed',
  observation: {{
    calls: [], claims: [], events: [],
    terminal: {{ exit_code: 0, transcript_terminal: 'success' }},
    usage: [],
  }},
}});

const shared = createInMemoryPorts({{ authority, adapter, observer }});
// Deliberately sabotage wiring by substituting private-ledger sinks (XP-MUT-10):
const privateEvents = new RecordingEventSink();
const privateEvidence = new RecordingEvidenceSink();
const brokenPorts = {{ ...shared, events: privateEvents, evidence: privateEvidence }};
const conclusion = await new Runner(brokenPorts).run({json.dumps(request)});
console.log(JSON.stringify({{
  conclusion,
  events: privateEvents.eventsOf({json.dumps(request["run_id"])}),
  evidence: privateEvidence.writesOf({json.dumps(request["run_id"])}),
}}));
"""
    completed = subprocess.run(
        ["node", "--input-type=module", "-e", probe],
        capture_output=True,
        text=True,
        cwd=REPO_ROOT,
        timeout=30,
    )
    assert completed.returncode == 0, completed.stderr
    broken = json.loads(completed.stdout)
    # The run completed, yet staged terminal event & evidence vanished!
    assert broken["conclusion"]["state"] == "COMPLETED"
    assert broken["conclusion"]["produced"] == "evidence_bundle"
    assert not any(e["event_type"] == "run.terminated" for e in broken["events"])
    assert broken["evidence"] == []

    # And the comparator catches this silent loss loudly:
    sabotaged = copy.deepcopy(golden_port_runs)
    sabotaged[entry.name] = ExecutionPortRun(
        adapter=entry.name,
        profile=profile,
        profile_digest=golden_port_runs[entry.name].profile_digest,
        events=broken["events"],
        evidence=broken["evidence"],
        conclusion=broken["conclusion"],
    )
    with pytest.raises(ConformanceDivergenceError) as exc:
        compare_execution_port_runs(sabotaged, expected_state="COMPLETED", call_mode="aligned")
    msg = str(exc.value)
    assert "events.run.terminated" in msg or "evidence.bundle" in msg


def test_adv16_aligned_operation_count_mismatch_fails_without_fallback(
    golden_port_runs: dict[str, ExecutionPortRun],
) -> None:
    """XP-ADV-16 / XP-INV-17 / XP-MUT-11: an aligned case with mismatched
    operation counts fails naming the mismatch — never falls back to shared
    property mode."""
    mutated = copy.deepcopy(golden_port_runs)
    ops = mutated["copilot-cli"].evidence[0]["payload"]["operations"]
    extra = {"call_id": "call-0002", "operation": {"name": "bash"}}
    ops["attempted"].append(extra)
    ops["permitted"].append(extra)
    with pytest.raises(ConformanceDivergenceError) as exc:
        compare_execution_port_runs(mutated, expected_state="COMPLETED", call_mode="aligned")
    assert "evidence.operations.attempted.length" in str(exc.value)


def test_prop01_unclassified_field_refuses_never_defaults(
    golden_port_runs: dict[str, ExecutionPortRun],
) -> None:
    """XP-PROP-01 / XP-INV-03 / XP-MUT-01: any compared object carrying a field
    absent from the explicit classification tables raises UnclassifiedFieldError."""
    mutated = copy.deepcopy(golden_port_runs)
    mutated["claude-code"].evidence[0]["payload"]["unclassified_extra_field"] = "surprise"
    with pytest.raises(UnclassifiedFieldError) as exc:
        compare_execution_port_runs(mutated, expected_state="COMPLETED", call_mode="aligned")
    assert "unclassified_extra_field" in str(exc.value)


def test_mut09_single_adapter_comparison_is_refused(
    golden_port_runs: dict[str, ExecutionPortRun],
) -> None:
    """XP-MUT-09: comparing fewer than 2 adapters is refused as vacuous."""
    one_name, one_run = next(iter(golden_port_runs.items()))
    with pytest.raises(AssertionError, match="at least 2 adapters"):
        compare_execution_port_runs({one_name: one_run}, expected_state="COMPLETED")


# ---------------------------------------------------------------------------
# T6 — Structural guards (XP-INV-01, XP-INV-02b, XP-INV-11, XP-INV-18)
# ---------------------------------------------------------------------------


def test_driver_uses_value_returning_port_and_never_spawns() -> None:
    """XP-EX-06 / XP-INV-11 / XP-MUT-05 / XP-MUT-06: the execution-port driver
    composes only value-returning ports (`createInMemoryPorts` +
    `DeterministicAdapterInvocation`), never spawns a process, and never
    re-implements `classifyTerminalObservations` or `recordCalls`."""
    raw = DRIVER_PATH.read_text()
    # Strip JS comments so honest documentation does not trip the code guard,
    # matching services/runner-control/src/conformance/architecture.test.ts.
    code = re.sub(r"/\*[\s\S]*?\*/", " ", raw)
    code = re.sub(r"//[^\n]*", " ", code)
    assert "createInMemoryPorts" in code
    assert "DeterministicAdapterInvocation" in code
    assert "new Runner(" in code
    for forbidden in (
        "child_process",
        "spawn(",
        "spawnSync",
        "exec(",
        "execFile",
        "execSync",
        "classifyTerminalObservations",
        "recordCalls",
    ):
        assert forbidden not in code, f"driver code must not contain {forbidden!r}"


def test_execution_port_harness_never_reimplements_core_transforms() -> None:
    """XP-ADV-08 / XP-INV-01 / XP-INV-02 / XP-MUT-05: neither the Python
    execution-port support module nor this test module imports adapter internals
    or re-derives `classifyTerminalObservations` / `recordCalls`."""
    adapter_internals_prefix = "agents/" + "adapters/coding/"
    for path in (SUITE_DIR / "fc_execution_port.py", Path(__file__)):
        source = path.read_text()
        assert adapter_internals_prefix not in source, f"{path.name} reaches adapter internals"
        assert not re.search(r"def\s+classify_terminal_observations\b", source)
        assert not re.search(r"def\s+record_calls\b", source)


def test_runner_control_expansion_stays_within_t02_boundary() -> None:
    """XP-INV-18 / XP-EX-11: the T0.2 expansion rides the existing top-level
    '.' export with NO './testing' subpath and NO package.json manifest widening."""
    manifest = json.loads((REPO_ROOT / "services" / "runner-control" / "package.json").read_text())
    assert list(manifest.get("exports", {}).keys()) == ["."], manifest.get("exports")
