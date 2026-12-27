"""Deterministic pytest sharding plugin for unconditional CI verification.

Loaded explicitly with ``PYTHONPATH=tests uv run pytest -q -p ci_sharding``
when sharding CI runners. When invoked without ``--shard-id`` / ``--num-shards``,
pytest collects and runs the entire suite unchanged. When both flags are
supplied, every collected test item is deterministically assigned to exactly
one shard (1-indexed, round-robin) so parallel CI runners execute the exact
disjoint union of the full suite with zero silent deselection and zero extra
third-party dependencies.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Protocol

import pytest

_SHARD_META_KEY = pytest.StashKey[tuple[int, int, int, int]]()


class _HasNodeId(Protocol):
    @property
    def nodeid(self) -> str: ...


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


def partition_items[T](
    items: Sequence[T], shard_id: int, num_shards: int
) -> tuple[list[T], list[T]]:
    """Deterministically split ``items`` into ``(selected, deselected)`` for one shard.

    Uses 1-indexed round-robin assignment ``index % num_shards == shard_id - 1``:
    total, order-preserving within each shard, pairwise disjoint across shards,
    and whose union over ``1..num_shards`` equals ``list(items)``.
    """
    validate_shard_args(shard_id, num_shards)
    target = shard_id - 1
    selected: list[T] = []
    deselected: list[T] = []
    for index, item in enumerate(items):
        if index % num_shards == target:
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
    validate_shard_args(shard_id, num_shards)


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
    selected, deselected = partition_items(ordered, sid, total_shards)
    if not selected:
        raise pytest.UsageError(
            f"shard {sid}/{total_shards} selected 0 of {total_collected} collected tests; "
            "refusing empty shard"
        )
    config.stash[_SHARD_META_KEY] = (sid, total_shards, len(selected), total_collected)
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
    sid, total_shards, selected_count, total_collected = meta
    terminalreporter.write_line(
        f"ci-shard: {sid}/{total_shards} — executed {selected_count} of "
        f"{total_collected} collected tests"
    )
