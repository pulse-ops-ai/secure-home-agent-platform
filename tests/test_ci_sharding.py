"""Tests for deterministic pytest sharding and its CI wiring in checks.yml.

Parallelizing the unconditional verification suite across CI runners is only
sound if every collected test runs in exactly one shard, no shard can silently
drop or skip tests, invalid shard parameters fail closed, and the workflow
requires every shard to succeed.
"""

from __future__ import annotations

import os
import re
import subprocess
import sys
from pathlib import Path

import pytest

from ci_sharding import order_unique_items, partition_items, validate_shard_args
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


def _collect_nodeids(*extra_args: str, env_extra: dict[str, str] | None = None) -> list[str]:
    pytest_bin = _pytest_bin()
    cmd = (
        [pytest_bin, "-p", "ci_sharding", "--collect-only", "-q", *extra_args]
        if pytest_bin != sys.executable
        else [
            sys.executable,
            "-m",
            "pytest",
            "-p",
            "ci_sharding",
            "--collect-only",
            "-q",
            *extra_args,
        ]
    )
    result = subprocess.run(
        cmd,
        cwd=REPO_ROOT,
        env=_pytest_env(env_extra),
        capture_output=True,
        text=True,
    )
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


def test_full_suite_collection_partitions_cleanly_for_ci_shard_count() -> None:
    """Verify the real full repository test collection partitions with zero loss."""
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


def test_sharding_is_deterministic_across_pythonhashseed() -> None:
    """Shard assignments must be identical regardless of PYTHONHASHSEED."""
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
    for seed in ("42", "999999"):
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


def test_cli_refuses_malformed_or_empty_shards() -> None:
    pytest_bin = _pytest_bin()
    for bad_args in (
        ["--shard-id=1"],
        ["--num-shards=3"],
        ["--shard-id=0", "--num-shards=3"],
        ["--shard-id=4", "--num-shards=3"],
        ["--shard-id=100", "--num-shards=100", "tests/test_affected_targets.py"],
    ):
        cmd = (
            [pytest_bin, "-p", "ci_sharding", "--collect-only", "-q", *bad_args]
            if pytest_bin != sys.executable
            else [
                sys.executable,
                "-m",
                "pytest",
                "-p",
                "ci_sharding",
                "--collect-only",
                "-q",
                *bad_args,
            ]
        )
        result = subprocess.run(
            cmd,
            cwd=REPO_ROOT,
            env=_pytest_env(),
            capture_output=True,
            text=True,
        )
        assert result.returncode != 0, f"expected refusal for {bad_args}, got rc=0: {result.stdout}"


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
