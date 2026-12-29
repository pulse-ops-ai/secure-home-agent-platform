"""Tests for deterministic duration-weighted pytest sharding and CI wiring in checks.yml.

Parallelizing the unconditional verification suite across CI runners is only
sound if every collected test runs in exactly one shard, no shard can silently
drop or skip tests, invalid shard parameters or weight definitions fail closed,
duration-weighted LPT bin packing eliminates critical-path skew, bursts of newly
added unmeasured tests spread evenly across shards, and the workflow requires
every shard to succeed.
"""

from __future__ import annotations

import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest

from ci_shard_weights import DEFAULT_TEST_WEIGHT, MODULE_DEFAULT_WEIGHTS, NODE_WEIGHTS
from ci_sharding import (
    assign_shards,
    order_unique_items,
    partition_items,
    resolve_item_weight,
    validate_shard_args,
    validate_weight_tables,
)
from workflow_model import governance_jobs, has_condition, job_sections

REPO_ROOT = Path(__file__).resolve().parent.parent
WORKFLOW = REPO_ROOT / ".github" / "workflows" / "checks.yml"


def _pytest_env(extra: dict[str, str] | None = None) -> dict[str, str]:
    env = dict(os.environ)
    existing = env.get("PYTHONPATH", "")
    tests_dir = str(REPO_ROOT / "tests")
    env["PYTHONPATH"] = f"{tests_dir}{os.pathsep}{existing}" if existing else tests_dir
    if extra:
        env.update(extra)
    return env


def _pytest_bin() -> str:
    candidate = Path(sys.executable).with_name("pytest")
    return str(candidate) if candidate.is_file() else sys.executable


def _run_pytest(
    *extra_args: str, env_extra: dict[str, str] | None = None
) -> subprocess.CompletedProcess[str]:
    pytest_bin = _pytest_bin()
    cmd = (
        [pytest_bin, "-p", "no:cacheprovider", "-p", "ci_sharding", *extra_args]
        if pytest_bin != sys.executable
        else [
            sys.executable,
            "-m",
            "pytest",
            "-p",
            "no:cacheprovider",
            "-p",
            "ci_sharding",
            *extra_args,
        ]
    )
    return subprocess.run(
        cmd,
        cwd=REPO_ROOT,
        env=_pytest_env(env_extra),
        capture_output=True,
        text=True,
    )


def _collect_nodeids(*extra_args: str, env_extra: dict[str, str] | None = None) -> list[str]:
    result = _run_pytest("--collect-only", "-q", *extra_args, env_extra=env_extra)
    assert result.returncode == 0, result.stdout + result.stderr
    return [line.strip() for line in result.stdout.splitlines() if "::" in line]


@pytest.mark.parametrize("num_shards", [1, 2, 5, 7])
def test_partition_items_is_a_total_disjoint_cover(num_shards: int) -> None:
    universe = [f"tests/test_example.py::test_case_{index}" for index in range(137)]
    seen: list[str] = []
    seen_sets: list[set[str]] = []

    for shard_id in range(1, num_shards + 1):
        selected, deselected = partition_items(universe, shard_id, num_shards)
        assert len(selected) + len(deselected) == len(universe)
        assert set(selected).isdisjoint(deselected)
        assert selected, f"shard {shard_id}/{num_shards} was empty"
        seen.extend(selected)
        seen_sets.append(set(selected))

    assert len(seen) == len(universe)
    assert set(seen) == set(universe)
    for left in range(num_shards):
        for right in range(left + 1, num_shards):
            assert seen_sets[left].isdisjoint(seen_sets[right])


def test_lpt_packs_heavy_items_and_breaks_ties_deterministically() -> None:
    """LPT assigns heaviest items first, breaks ties deterministically, and keeps shard order."""
    items = [
        "tests/a.py::fast_1",
        "tests/a.py::fast_2",
        "tests/a.py::heavy_1",
        "tests/b.py::heavy_2",
        "tests/b.py::med_1",
        "tests/b.py::med_2",
        "tests/c.py::tied_a",
        "tests/c.py::tied_b",
    ]
    weights = {
        "tests/a.py::heavy_1": 10.0,
        "tests/b.py::heavy_2": 10.0,
        "tests/b.py::med_1": 6.0,
        "tests/b.py::med_2": 4.0,
        "tests/a.py::fast_1": 2.0,
        "tests/a.py::fast_2": 2.0,
        "tests/c.py::tied_a": 1.0,
        "tests/c.py::tied_b": 1.0,
    }
    assignments, loads, counts = assign_shards(
        items, 3, node_weights=weights, module_weights={}, default_weight=1.0
    )
    # Heavy items go to separate shards: shard 0 (10.0), shard 1 (10.0); med_1 (6.0) -> shard 2;
    # med_2 (4.0) -> shard 2 (now 10.0); fast_1 (2.0) -> shard 0 (count 1 vs shard 2 count 2);
    # fast_2 (2.0) -> shard 1 (count 1); tied_a (1.0) -> shard 2; tied_b (1.0) -> shard 2.
    assert assignments["tests/a.py::heavy_1"] == 0
    assert assignments["tests/b.py::heavy_2"] == 1
    assert assignments["tests/b.py::med_1"] == 2
    assert assignments["tests/b.py::med_2"] == 2
    assert loads == [12.0, 12.0, 12.0]
    assert sum(counts) == len(items)

    # Shuffled input order produces identical shard assignments.
    reversed_assignments, reversed_loads, reversed_counts = assign_shards(
        list(reversed(items)), 3, node_weights=weights, module_weights={}, default_weight=1.0
    )
    assert reversed_assignments == assignments
    assert reversed_loads == loads
    assert reversed_counts == counts

    # Within each shard, partition_items keeps canonical input order for module fixture locality.
    for shard_id in range(1, 4):
        selected, _ = partition_items(
            items,
            shard_id,
            3,
            node_weights=weights,
            module_weights={},
            default_weight=1.0,
        )
        assert selected == [node for node in items if assignments[node] == shard_id - 1]


def test_real_pytest_collection_sharding_preserves_exact_equivalence() -> None:
    """Real pytest invocations across all shards equal unsharded collection."""
    targets = ["tests/test_affected_targets.py", "tests/test_ci_sharding.py"]
    full = _collect_nodeids(*targets)
    assert len(full) >= 15

    num_shards = 3
    combined: list[str] = []
    for shard_id in range(1, num_shards + 1):
        shard_nodes = _collect_nodeids(
            f"--shard-id={shard_id}", f"--num-shards={num_shards}", *targets
        )
        assert shard_nodes
        combined.extend(shard_nodes)

    assert len(combined) == len(full)
    assert set(combined) == set(full)


def test_full_suite_collection_partitions_cleanly_and_balances_load() -> None:
    """Real full repository collection partitions with zero loss and near-uniform LPT load."""
    full = _collect_nodeids()
    assert len(full) >= 2000

    num_shards = 7
    seen: set[str] = set()
    total_selected = 0
    for shard_id in range(1, num_shards + 1):
        selected, deselected = partition_items(full, shard_id, num_shards)
        assert len(selected) + len(deselected) == len(full)
        assert selected
        assert seen.isdisjoint(selected)
        seen.update(selected)
        total_selected += len(selected)

    assert total_selected == len(full)
    assert seen == set(full)

    # Quantitative load-balance proof across the real repository suite.
    assignments, loads, counts = assign_shards(full, num_shards)
    assert len(assignments) == len(full)
    assert min(counts) >= 250
    skew = max(loads) / min(loads)
    assert skew <= 1.05, f"expected LPT shard load skew <= 1.05, got {skew:.4f} ({loads})"

    # Guard against stale weight tables drifting away from the real suite.
    matched = sum(1 for nodeid in NODE_WEIGHTS if nodeid in seen)
    assert matched / len(NODE_WEIGHTS) >= 0.90, (
        f"only {matched}/{len(NODE_WEIGHTS)} NODE_WEIGHTS matched collected tests"
    )

    # Compare LPT max shard load against unweighted round-robin over the same weights.
    rr_loads = [0.0] * num_shards
    for index, nodeid in enumerate(sorted(full)):
        rr_loads[index % num_shards] += resolve_item_weight(nodeid)
    assert max(loads) < max(rr_loads), (
        f"LPT max load ({max(loads):.1f}s) should improve on round-robin ({max(rr_loads):.1f}s)"
    )


def test_unknown_burst_of_40_tests_spreads_evenly_across_all_shards() -> None:
    """A newly added 40-test file must spread evenly across all 7 shards, never clumping."""
    full = _collect_nodeids()
    num_shards = 7

    # 1. Brand-new unmeasured module (uses DEFAULT_TEST_WEIGHT).
    brand_new = [f"tests/test_future_governance_slice.py::test_case_{idx:02d}" for idx in range(40)]
    assignments, _, _ = assign_shards([*full, *brand_new], num_shards)
    per_shard = [sum(1 for node in brand_new if assignments[node] == s) for s in range(num_shards)]
    assert sum(per_shard) == 40
    assert min(per_shard) >= 4 and max(per_shard) <= 7, (
        f"brand-new 40-test module clumped across shards: {per_shard}"
    )

    # 2. Brand-new tests appended to an existing heavy module (uses MODULE_DEFAULT_WEIGHTS).
    heavy_new = [
        f"tests/test_governance_post_activation_evolution.py::test_future_case_{idx:02d}"
        for idx in range(40)
    ]
    heavy_assignments, _, _ = assign_shards([*full, *heavy_new], num_shards)
    heavy_spread = [
        sum(1 for node in heavy_new if heavy_assignments[node] == s) for s in range(num_shards)
    ]
    assert sum(heavy_spread) == 40
    assert min(heavy_spread) >= 4 and max(heavy_spread) <= 7, (
        f"new heavy-module tests clumped across shards: {heavy_spread}"
    )

    # 3. Standalone unmeasured suite spreads within +/- 1 test per shard.
    solo_assignments, _, _ = assign_shards(brand_new, num_shards)
    solo_spread = [
        sum(1 for node in brand_new if solo_assignments[node] == s) for s in range(num_shards)
    ]
    assert max(solo_spread) - min(solo_spread) <= 1, solo_spread


def test_order_unique_items_sorts_and_refuses_duplicate_nodeids() -> None:
    class _FakeItem:
        def __init__(self, nodeid: str) -> None:
            self.nodeid = nodeid

    ordered = order_unique_items(
        [_FakeItem("tests/b.py::z"), _FakeItem("tests/a.py::b"), _FakeItem("tests/a.py::a")]
    )
    assert [item.nodeid for item in ordered] == [
        "tests/a.py::a",
        "tests/a.py::b",
        "tests/b.py::z",
    ]
    with pytest.raises(pytest.UsageError, match="duplicate collected nodeid"):
        order_unique_items([_FakeItem("tests/a.py::dup"), _FakeItem("tests/a.py::dup")])
    with pytest.raises(pytest.UsageError, match="duplicate collected nodeid"):
        assign_shards(["tests/a.py::dup", "tests/a.py::dup"], 2)


def test_sharding_is_deterministic_across_pythonhashseed() -> None:
    """Shard assignments must be identical regardless of PYTHONHASHSEED and repeat runs."""
    targets = ["tests/test_affected_targets.py", "tests/test_ci_sharding.py"]
    num_shards = 3
    baseline = [
        _collect_nodeids(
            f"--shard-id={shard_id}",
            f"--num-shards={num_shards}",
            *targets,
            env_extra={"PYTHONHASHSEED": "1"},
        )
        for shard_id in range(1, num_shards + 1)
    ]
    for seed in ("1", "42", "999999"):
        observed = [
            _collect_nodeids(
                f"--shard-id={shard_id}",
                f"--num-shards={num_shards}",
                *targets,
                env_extra={"PYTHONHASHSEED": seed},
            )
            for shard_id in range(1, num_shards + 1)
        ]
        assert observed == baseline, f"shard partition drifted under PYTHONHASHSEED={seed}"


@pytest.mark.parametrize(
    ("shard_id", "num_shards"),
    [
        (1, None),
        (None, 4),
        (0, 4),
        (5, 4),
        (-1, 4),
        (1, 0),
        (1, -2),
    ],
)
def test_invalid_shard_arguments_fail_closed(shard_id: int | None, num_shards: int | None) -> None:
    with pytest.raises(pytest.UsageError):
        validate_shard_args(shard_id, num_shards)


@pytest.mark.parametrize(
    "bad_weight",
    [
        -1.0,
        -0.001,
        0.0,
        float("nan"),
        float("inf"),
        float("-inf"),
        True,
        False,
        "1.5",
        None,
    ],
)
def test_invalid_weights_fail_closed(bad_weight: Any) -> None:
    with pytest.raises(pytest.UsageError, match="invalid shard weight"):
        validate_weight_tables({"tests/a.py::t": bad_weight}, {}, 1.0)
    with pytest.raises(pytest.UsageError, match="invalid shard weight"):
        validate_weight_tables({}, {"tests/a.py": bad_weight}, 1.0)
    with pytest.raises(pytest.UsageError, match="invalid shard weight"):
        validate_weight_tables({}, {}, bad_weight)
    with pytest.raises(pytest.UsageError, match="invalid shard weight"):
        assign_shards(
            ["tests/a.py::t1", "tests/a.py::t2"],
            2,
            node_weights={"tests/a.py::t1": bad_weight},
            module_weights={},
            default_weight=1.0,
        )


def test_empty_weight_keys_fail_closed_and_shipped_weights_validate() -> None:
    validate_weight_tables(NODE_WEIGHTS, MODULE_DEFAULT_WEIGHTS, DEFAULT_TEST_WEIGHT)
    with pytest.raises(pytest.UsageError, match="invalid node weight key"):
        validate_weight_tables({"": 1.0}, {}, 1.0)
    with pytest.raises(pytest.UsageError, match="invalid module weight key"):
        validate_weight_tables({}, {"   ": 1.0}, 1.0)


def test_cli_refuses_malformed_or_empty_shards() -> None:
    for bad_args in (
        ["--shard-id=1"],
        ["--num-shards=3"],
        ["--shard-id=0", "--num-shards=3"],
        ["--shard-id=4", "--num-shards=3"],
        ["--shard-id=100", "--num-shards=100", "tests/test_affected_targets.py"],
    ):
        result = _run_pytest("--collect-only", "-q", *bad_args)
        assert result.returncode != 0, f"expected refusal for {bad_args}, got rc=0: {result.stdout}"


def test_real_pytest_terminal_summary_reports_planned_weight() -> None:
    result = _run_pytest(
        "-q",
        "--shard-id=1",
        "--num-shards=2",
        "tests/test_affected_targets.py",
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert re.search(
        r"ci-shard: 1/2 — executed \d+ of \d+ collected tests "
        r"\(planned weight: \d+\.\d+s of \d+\.\d+s\)",
        result.stdout,
    ), result.stdout


def test_checks_workflow_shards_are_contiguous_unconditional_and_aggregated() -> None:
    """Guard the CI matrix: contiguous 1..N shards, fail-fast false, strict gate."""
    text = WORKFLOW.read_text()
    gov_jobs = governance_jobs(text)
    classifier = gov_jobs["classifier"]
    assert not has_condition(classifier)
    assert "fail-fast: false" in classifier

    matrix_match = re.search(r"^\s+shard:\s*\[([^\]]+)\]\s*$", classifier, re.MULTILINE)
    assert matrix_match is not None, "classifier job must declare an explicit shard matrix"
    shards = [int(item.strip()) for item in matrix_match.group(1).split(",")]
    num_shards = len(shards)
    assert num_shards >= 2
    assert shards == list(range(1, num_shards + 1)), (
        f"shard matrix must be contiguous 1..{num_shards}, got {shards}"
    )

    assert (
        f"PYTHONPATH=tests uv run pytest -q -p ci_sharding --shard-id=${{{{ matrix.shard }}}} "
        f"--num-shards={num_shards}" in classifier
    ), "classifier must invoke pytest with matching --shard-id and --num-shards"
    assert "--durations=25" in classifier, (
        "classifier shards should emit slowest-test durations for ongoing skew visibility"
    )

    all_jobs = job_sections(text)
    assert "classifier-complete" in all_jobs, (
        "checks.yml must aggregate all classifier matrix shards into one completeness gate"
    )
    gate = all_jobs["classifier-complete"]
    assert re.search(r"^\s+name:\s*affected-target calculation\s*$", gate, re.MULTILINE), (
        "classifier-complete must preserve the canonical 'affected-target calculation' check name"
    )
    assert "needs: classifier" in gate
    assert "if: always()" in gate
    assert "RESULT: ${{ needs.classifier.result }}" in gate
    assert 'if [ "$RESULT" != "success" ]; then' in gate
