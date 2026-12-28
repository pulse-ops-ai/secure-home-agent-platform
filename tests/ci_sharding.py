"""Deterministic duration-weighted pytest sharding plugin for unconditional CI verification.

Loaded explicitly with ``PYTHONPATH=tests uv run pytest -q -p ci_sharding``
when sharding CI runners. When invoked without ``--shard-id`` / ``--num-shards``,
pytest collects and runs the entire suite unchanged. When both flags are
supplied, every collected test item is deterministically assigned to exactly
one shard (1-indexed) using Longest-Processing-Time-first (LPT) bin packing
over the version-controlled duration weights in ``ci_shard_weights.py``.

Properties guaranteed by construction:
- Total disjoint cover: the union of shards ``1..N`` equals the exact full
  collected test list with zero missing and zero duplicate items.
- Strict determinism: assignment depends only on ``(-weight, nodeid)`` and
  ``(load, count, shard_index)``, independent of filesystem traversal order,
  OS, Python version, and ``PYTHONHASHSEED``.
- Module fixture locality: selected items retain canonical ``nodeid`` order
  within each shard so module-scoped fixtures are constructed at most once.
- Unknown/new test spread: unmeasured tests fall back to per-module or global
  positive default weights so bursts of newly added tests spread evenly across
  shards rather than clumping on a single runner.
- Fail closed: malformed shard flags, duplicate nodeids, empty shards, or
  invalid/non-positive weights abort collection with ``pytest.UsageError``.
"""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from typing import Protocol

import pytest

from ci_shard_weights import (
    DEFAULT_TEST_WEIGHT,
    MODULE_DEFAULT_WEIGHTS,
    NODE_WEIGHTS,
)

_SHARD_META_KEY = pytest.StashKey[tuple[int, int, int, int, float, float]]()
_MICROSECONDS_PER_SECOND = 1_000_000


class _HasNodeId(Protocol):
    @property
    def nodeid(self) -> str: ...


def _nodeid_of(item: str | _HasNodeId) -> str:
    return item if isinstance(item, str) else item.nodeid


def _validate_positive_weight(value: object, label: str) -> float:
    if isinstance(value, bool) or not isinstance(value, int | float):
        raise pytest.UsageError(
            f"invalid shard weight for {label}: expected positive number, got {value!r}"
        )
    weight = float(value)
    if not math.isfinite(weight) or weight <= 0.0:
        raise pytest.UsageError(
            f"invalid shard weight for {label}: must be finite and > 0, got {value!r}"
        )
    return weight


def validate_weight_tables(
    node_weights: Mapping[str, float],
    module_weights: Mapping[str, float],
    default_weight: float,
) -> None:
    """Validate weight mappings and default weight, failing closed on bad values."""
    _validate_positive_weight(default_weight, "default_weight")
    for nodeid, weight in node_weights.items():
        if not isinstance(nodeid, str) or not nodeid.strip():
            raise pytest.UsageError(f"invalid node weight key {nodeid!r}")
        _validate_positive_weight(weight, f"node {nodeid!r}")
    for module, weight in module_weights.items():
        if not isinstance(module, str) or not module.strip():
            raise pytest.UsageError(f"invalid module weight key {module!r}")
        _validate_positive_weight(weight, f"module {module!r}")


def resolve_item_weight(
    nodeid: str,
    *,
    node_weights: Mapping[str, float] = NODE_WEIGHTS,
    module_weights: Mapping[str, float] = MODULE_DEFAULT_WEIGHTS,
    default_weight: float = DEFAULT_TEST_WEIGHT,
) -> float:
    """Resolve the positive duration weight (seconds) for ``nodeid``."""
    if nodeid in node_weights:
        return _validate_positive_weight(node_weights[nodeid], f"node {nodeid!r}")
    module = nodeid.split("::", 1)[0]
    if module in module_weights:
        return _validate_positive_weight(module_weights[module], f"module {module!r}")
    return _validate_positive_weight(default_weight, "default_weight")


def order_unique_items[T: _HasNodeId](items: Sequence[T]) -> list[T]:
    """Fail closed on duplicate nodeids and return items sorted by nodeid.

    Sorting by ``nodeid`` makes shard assignment independent of filesystem
    traversal order and ``PYTHONHASHSEED``.
    """
    seen: set[str] = set()
    for item in items:
        if item.nodeid in seen:
            raise pytest.UsageError(
                f"duplicate collected nodeid {item.nodeid!r}; refusing ambiguous sharding"
            )
        seen.add(item.nodeid)
    return sorted(items, key=lambda item: item.nodeid)


def validate_shard_args(shard_id: int | None, num_shards: int | None) -> tuple[int, int] | None:
    """Validate paired 1-indexed sharding options, failing closed on bad input."""
    if shard_id is None and num_shards is None:
        return None
    if shard_id is None or num_shards is None:
        raise pytest.UsageError("--shard-id and --num-shards must be provided together")
    if num_shards < 1:
        raise pytest.UsageError(f"--num-shards must be >= 1, got {num_shards}")
    if shard_id < 1 or shard_id > num_shards:
        raise pytest.UsageError(
            f"--shard-id must be between 1 and --num-shards ({num_shards}), got {shard_id}"
        )
    return shard_id, num_shards


def assign_shards[T: str | _HasNodeId](
    items: Sequence[T],
    num_shards: int,
    *,
    node_weights: Mapping[str, float] = NODE_WEIGHTS,
    module_weights: Mapping[str, float] = MODULE_DEFAULT_WEIGHTS,
    default_weight: float = DEFAULT_TEST_WEIGHT,
) -> tuple[dict[str, int], list[float], list[int]]:
    """Assign each unique item to a 0-indexed shard via deterministic LPT bin packing.

    Items are ordered by ``(-weight_seconds, nodeid)`` and each item is assigned
    to the shard minimizing ``(current_load_us, assigned_count, shard_index)``.
    Using integer microseconds for accumulated shard loads avoids IEEE-754 sum
    drift on tied loads across platforms.
    """
    validate_shard_args(1, num_shards)
    validate_weight_tables(node_weights, module_weights, default_weight)

    seen: set[str] = set()
    weighted: list[tuple[float, str]] = []
    for item in items:
        nodeid = _nodeid_of(item)
        if nodeid in seen:
            raise pytest.UsageError(
                f"duplicate collected nodeid {nodeid!r}; refusing ambiguous sharding"
            )
        seen.add(nodeid)
        weight = resolve_item_weight(
            nodeid,
            node_weights=node_weights,
            module_weights=module_weights,
            default_weight=default_weight,
        )
        weighted.append((weight, nodeid))

    weighted.sort(key=lambda pair: (-pair[0], pair[1]))

    loads_us = [0] * num_shards
    counts = [0] * num_shards
    assignments: dict[str, int] = {}
    for weight, nodeid in weighted:
        target = min(range(num_shards), key=lambda idx: (loads_us[idx], counts[idx], idx))
        assignments[nodeid] = target
        loads_us[target] += max(1, round(weight * _MICROSECONDS_PER_SECOND))
        counts[target] += 1

    loads_sec = [load_us / _MICROSECONDS_PER_SECOND for load_us in loads_us]
    return assignments, loads_sec, counts


def partition_items[T: str | _HasNodeId](
    items: Sequence[T],
    shard_id: int,
    num_shards: int,
    *,
    node_weights: Mapping[str, float] = NODE_WEIGHTS,
    module_weights: Mapping[str, float] = MODULE_DEFAULT_WEIGHTS,
    default_weight: float = DEFAULT_TEST_WEIGHT,
) -> tuple[list[T], list[T]]:
    """Deterministically split ``items`` into ``(selected, deselected)`` for one shard.

    Uses duration-weighted LPT assignment (``assign_shards``) while preserving
    input order within each shard, pairwise disjointness across shards, and
    exact union equality over ``1..num_shards``.
    """
    validate_shard_args(shard_id, num_shards)
    assignments, _, _ = assign_shards(
        items,
        num_shards,
        node_weights=node_weights,
        module_weights=module_weights,
        default_weight=default_weight,
    )
    target = shard_id - 1
    selected: list[T] = []
    deselected: list[T] = []
    for item in items:
        if assignments[_nodeid_of(item)] == target:
            selected.append(item)
        else:
            deselected.append(item)
    return selected, deselected


def pytest_addoption(parser: pytest.Parser) -> None:
    group = parser.getgroup("ci-sharding", "deterministic test-suite sharding")
    group.addoption(
        "--shard-id",
        action="store",
        type=int,
        default=None,
        help="1-indexed shard number to execute (requires --num-shards).",
    )
    group.addoption(
        "--num-shards",
        action="store",
        type=int,
        default=None,
        help="Total number of deterministic shards (requires --shard-id).",
    )


def pytest_configure(config: pytest.Config) -> None:
    shard_id: int | None = config.getoption("--shard-id")
    num_shards: int | None = config.getoption("--num-shards")
    validated = validate_shard_args(shard_id, num_shards)
    if validated is not None:
        validate_weight_tables(NODE_WEIGHTS, MODULE_DEFAULT_WEIGHTS, DEFAULT_TEST_WEIGHT)


@pytest.hookimpl(trylast=True)
def pytest_collection_modifyitems(config: pytest.Config, items: list[pytest.Item]) -> None:
    shard_id: int | None = config.getoption("--shard-id")
    num_shards: int | None = config.getoption("--num-shards")
    validated = validate_shard_args(shard_id, num_shards)
    if validated is None:
        return
    sid, total_shards = validated
    ordered = order_unique_items(items)
    total_collected = len(ordered)
    assignments, loads_sec, _ = assign_shards(ordered, total_shards)
    target = sid - 1
    selected = [item for item in ordered if assignments[item.nodeid] == target]
    deselected = [item for item in ordered if assignments[item.nodeid] != target]
    if not selected:
        raise pytest.UsageError(
            f"shard {sid}/{total_shards} selected 0 of {total_collected} collected tests; "
            "refusing empty shard"
        )
    config.stash[_SHARD_META_KEY] = (
        sid,
        total_shards,
        len(selected),
        total_collected,
        loads_sec[target],
        sum(loads_sec),
    )
    if deselected:
        config.hook.pytest_deselected(items=deselected)
    items[:] = selected


def pytest_terminal_summary(
    terminalreporter: pytest.TerminalReporter,
    exitstatus: int,
    config: pytest.Config,
) -> None:
    del exitstatus
    meta = config.stash.get(_SHARD_META_KEY, None)
    if meta is None:
        return
    sid, total_shards, selected_count, total_collected, selected_weight, total_weight = meta
    terminalreporter.write_line(
        f"ci-shard: {sid}/{total_shards} — executed {selected_count} of "
        f"{total_collected} collected tests "
        f"(planned weight: {selected_weight:.1f}s of {total_weight:.1f}s)"
    )
