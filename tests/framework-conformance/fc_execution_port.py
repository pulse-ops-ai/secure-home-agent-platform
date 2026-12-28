"""L8 execution-port conformance harness, classification model, and comparator.

Carries each coding adapter's REAL `AdapterReport` (produced by the L7 built
process entry against its committed stub CLI) through the REAL
`AdapterInvocationPort` consumer path of `@secure-home/runner-control` via
`execution_port_driver.mjs`, then compares the platform-observable output
(`events`, `evidence`, `conclusion`) under explicit per-field classifications:

  - MUST_AGREE:      any difference fails loudly and names both values
  - PROVIDER_BOUND:  may differ between runs, and MUST equal the corresponding
                     field of the profile actually captured for that run
  - MAY_DIFFER:      provider-native data (tool names, diagnostic detail, etc.)
  - unclassified:    REFUSED (`UnclassifiedFieldError`) — never defaults

No normalization step precedes comparison. Genuine provider behavioral
divergences are named typed findings, never averaged away.
"""

from __future__ import annotations

import hashlib
import json
import re
import subprocess
from dataclasses import dataclass
from enum import Enum
from pathlib import Path
from typing import Any, Literal

import pytest
from fc_support import (
    ADAPTERS,
    REPO_ROOT,
    SUITE_DIR,
    Adapter,
    golden_invocation,
    require_built,
    run_adapter,
)

RUNNER_CONTROL_DIST = REPO_ROOT / "services" / "runner-control" / "dist" / "index.js"
DRIVER_PATH = SUITE_DIR / "execution_port_driver.mjs"

PINNED_BASE = "sha256:" + "b" * 64
LOGICAL_RUN_ID = "run-l8-conformance-0001"

CLOSED_EVENT_TYPES: frozenset[str] = frozenset(
    {
        "run.started",
        "capability.granted",
        "call.attempted",
        "call.disposition",
        "adapter.started",
        "adapter.completed",
        "run.terminated",
    }
)

# Paths permitted to differ between two provider-bound execution profiles
# under the amended #56 model ("same logical run semantics under
# provider-bound profiles", T0.4). Any difference outside this exact set is a
# fixture defect (XP-INV-07c / XP-ADV-02c).
ALLOWED_PROFILE_PROVIDER_BINDING_PATHS: frozenset[str] = frozenset(
    {
        "identity.name",
        "runtime.adapter",
        "runtime.image_digest",
        "capability.tools",
    }
)

# Provider-native tokens forbidden in PLATFORM-STRUCTURAL positions
# (ADR-0003:88-92; XP-INV-08 / XP-EX-05). Diagnostic detail strings are DATA
# and are explicitly excluded from this scan (XP-ADV-03b / XP-MUT-13).
PROVIDER_STRUCTURAL_TOKENS: tuple[str, ...] = (
    "claude",
    "anthropic",
    "copilot",
    "github",
    "session.result",
    "session.shutdown",
    "session.error",
    "tool_use",
    "tool_result",
    "permission_denials",
    "nano_aiu",
    "premium_requests",
    "total_cost_usd",
)

CallComparisonMode = Literal["aligned", "dialect_divergence"]


class FieldClass(Enum):
    """Explicit classification for every compared platform fact (XP-INV-03)."""

    MUST_AGREE = "MUST_AGREE"
    PROVIDER_BOUND = "PROVIDER_BOUND"
    MAY_DIFFER = "MAY_DIFFER"


# --- Explicit per-field classification tables (XP-INV-03 / XP-PROP-01) ------
# Every key visited by the comparator MUST appear in its table; any key absent
# from its table raises UnclassifiedFieldError rather than defaulting.

CONCLUSION_FIELD_CLASSES: dict[str, FieldClass] = {
    "run_id": FieldClass.MUST_AGREE,
    "kind": FieldClass.MUST_AGREE,
    "state": FieldClass.MUST_AGREE,
    "produced": FieldClass.MUST_AGREE,
    "detail": FieldClass.MAY_DIFFER,
    "transitions": FieldClass.MUST_AGREE,
    "rejections": FieldClass.MUST_AGREE,
    "intended_terminal": FieldClass.MUST_AGREE,
}

EVENT_ENVELOPE_CLASSES: dict[str, FieldClass] = {
    "contract_id": FieldClass.MUST_AGREE,
    "contract_version": FieldClass.MUST_AGREE,
    "run_id": FieldClass.MUST_AGREE,
    "sequence": FieldClass.MUST_AGREE,
    "timestamp": FieldClass.MUST_AGREE,
    "event_type": FieldClass.MUST_AGREE,
    "adapter": FieldClass.PROVIDER_BOUND,
    "provider": FieldClass.MAY_DIFFER,
    "provider_event_name": FieldClass.MAY_DIFFER,
    "provider_metadata": FieldClass.MAY_DIFFER,
}

EVENT_BODY_CLASSES: dict[str, dict[str, FieldClass]] = {
    "run.started": {"profile": FieldClass.PROVIDER_BOUND},
    "capability.granted": {"grant": FieldClass.MUST_AGREE},
    "call.attempted": {
        "call_id": FieldClass.MUST_AGREE,
        "operation": FieldClass.MAY_DIFFER,
    },
    "call.disposition": {
        "call_id": FieldClass.MUST_AGREE,
        "disposition": FieldClass.MUST_AGREE,
        "detail": FieldClass.MAY_DIFFER,
    },
    "adapter.started": {},
    "adapter.completed": {},
    "run.terminated": {"outcome": FieldClass.MUST_AGREE},
}

EVIDENCE_TOP_CLASSES: dict[str, FieldClass] = {
    "contract_id": FieldClass.MUST_AGREE,
    "contract_version": FieldClass.MUST_AGREE,
    "identities": FieldClass.MUST_AGREE,
    "principal": FieldClass.MUST_AGREE,
    "granted_capabilities": FieldClass.MUST_AGREE,
    "operations": FieldClass.MUST_AGREE,
    "gate_results": FieldClass.MUST_AGREE,
    "artifacts": FieldClass.MUST_AGREE,
    "change_sets": FieldClass.MUST_AGREE,
    "outcome": FieldClass.MUST_AGREE,
    "timing": FieldClass.MUST_AGREE,
}

EARLY_TERMINATION_TOP_CLASSES: dict[str, FieldClass] = {
    "contract_id": FieldClass.MUST_AGREE,
    "contract_version": FieldClass.MUST_AGREE,
    "run_id": FieldClass.MUST_AGREE,
    "requester": FieldClass.MUST_AGREE,
    "requested_profile": FieldClass.PROVIDER_BOUND,
    "outcome": FieldClass.MUST_AGREE,
    "timing": FieldClass.MUST_AGREE,
}

EVIDENCE_IDENTITY_CLASSES: dict[str, FieldClass] = {
    "run_id": FieldClass.MUST_AGREE,
    "profile": FieldClass.PROVIDER_BOUND,
    "image_digest": FieldClass.PROVIDER_BOUND,
    "argv_digest": FieldClass.MUST_AGREE,
    "path_policy": FieldClass.MUST_AGREE,
    "gate_registry": FieldClass.MUST_AGREE,
    "runtime": FieldClass.PROVIDER_BOUND,
    "provider": FieldClass.MUST_AGREE,
    "adapter": FieldClass.PROVIDER_BOUND,
}

EVIDENCE_GRANT_CLASSES: dict[str, FieldClass] = {
    "tools": FieldClass.PROVIDER_BOUND,
    "mounts": FieldClass.MUST_AGREE,
    "network": FieldClass.MUST_AGREE,
    "credentials": FieldClass.MUST_AGREE,
}

EVIDENCE_OUTCOME_CLASSES: dict[str, FieldClass] = {
    "terminal_state": FieldClass.MUST_AGREE,
    "detail": FieldClass.MAY_DIFFER,
    "failure": FieldClass.MUST_AGREE,
}

EVIDENCE_FAILURE_CLASSES: dict[str, FieldClass] = {
    "class": FieldClass.MUST_AGREE,
    "detail": FieldClass.MAY_DIFFER,
}

EVIDENCE_TIMING_CLASSES: dict[str, FieldClass] = {
    "started_at": FieldClass.MUST_AGREE,
    "finished_at": FieldClass.MUST_AGREE,
    "duration_seconds": FieldClass.MUST_AGREE,
}

EVIDENCE_OPERATIONS_CLASSES: dict[str, FieldClass] = {
    "attempted": FieldClass.MUST_AGREE,
    "permitted": FieldClass.MUST_AGREE,
    "denied": FieldClass.MUST_AGREE,
}

EVIDENCE_OPERATION_ITEM_CLASSES: dict[str, FieldClass] = {
    "call_id": FieldClass.MUST_AGREE,
    "operation": FieldClass.MAY_DIFFER,
}

OPERATION_RECORD_CLASSES: dict[str, FieldClass] = {
    "name": FieldClass.MAY_DIFFER,
    "target": FieldClass.MAY_DIFFER,
}


class HarnessOperationalError(RuntimeError):
    """Operational failure of the driver/harness, distinct from conformance."""


class FixtureDefectError(AssertionError):
    """Profile fixtures differed outside the allowed provider-bound fields."""


class UnclassifiedFieldError(AssertionError):
    """A compared field had no explicit MUST_AGREE / PROVIDER_BOUND / MAY_DIFFER class."""


@dataclass(frozen=True)
class Divergence:
    """One named, typed conformance divergence (never averaged away)."""

    field: str
    classification: str
    position: str
    left_adapter: str
    left_value: Any
    right_adapter: str
    right_value: Any
    detail: str

    def format(self) -> str:
        return (
            f"[{self.classification}] {self.field} @ {self.position}: "
            f"{self.left_adapter}={self.left_value!r} vs "
            f"{self.right_adapter}={self.right_value!r} — {self.detail}"
        )


class ConformanceDivergenceError(AssertionError):
    """Raised when one or more MUST_AGREE or PROVIDER_BOUND obligations diverge."""

    def __init__(self, divergences: list[Divergence]) -> None:
        self.divergences = tuple(divergences)
        body = "\n".join(f"  - {item.format()}" for item in divergences)
        super().__init__(f"{len(divergences)} execution-port divergence(s) detected:\n{body}")


@dataclass(frozen=True)
class ExecutionPortRun:
    """Captured platform-observable outputs for one adapter run."""

    adapter: str
    profile: dict[str, Any]
    profile_digest: str
    events: list[dict[str, Any]]
    evidence: list[dict[str, Any]]
    conclusion: dict[str, Any]


def sha256_digest(text: str) -> str:
    return f"sha256:{hashlib.sha256(text.encode('utf-8')).hexdigest()}"


def require_runner_control_built(dist_path: Path = RUNNER_CONTROL_DIST) -> None:
    if not dist_path.is_file():
        pytest.fail(
            f"@secure-home/runner-control is not built ({dist_path} missing). "
            "Run: corepack pnpm --filter @secure-home/runner-control run build — "
            "this suite fails rather than skips, so an unbuilt substrate "
            "cannot read as a conforming one."
        )


def _provider_image_digest(adapter: Adapter) -> str:
    # Distinct deterministic digest per provider image (ADR-0011).
    marker = "1" if adapter.name == "claude-code" else "2"
    return "sha256:" + marker * 64


def _provider_default_tools(adapter: Adapter) -> list[str]:
    return ["Read"] if adapter.name == "claude-code" else ["bash"]


def provider_bound_profile(
    adapter: Adapter,
    *,
    tools: list[str] | None = None,
) -> dict[str, Any]:
    """One logical coding profile bound to one provider (T0.4 / T2.1).

    Every field outside ALLOWED_PROFILE_PROVIDER_BINDING_PATHS is identical
    across adapters by construction.
    """
    return {
        "contract_id": "execution-profile",
        "contract_version": "1.0.0",
        "identity": {"name": f"coding-conformance-{adapter.name}", "version": "1.0.0"},
        "runtime": {
            "image_digest": _provider_image_digest(adapter),
            "adapter": adapter.name,
        },
        "capability": {
            "tools": list(_provider_default_tools(adapter) if tools is None else tools),
            "mounts": [{"path": "/workspace", "posture": "read_write"}],
            "network": {"default": "deny", "granted_destinations": []},
            "credentials": [{"env_var": "PROVIDER_TOKEN_REF"}],
        },
        "execution": {
            "routing_class": "R3",
            "model_route": "route-a",
            "fallback": "refuse",
        },
        "limits": {
            "wall_clock_seconds": 600,
            "cpu_cores": 2,
            "memory_bytes": 1_073_741_824,
            "pids": 128,
            "output_bytes": 65_536,
        },
        "principal": {"sub": "agent:coding-conformance", "actor_required": True},
        "knowledge": {"selection": "coding-conformance-baseline"},
        "evidence": {"contract": "evidence-bundle@2.0.0"},
    }


def canonical_path_policy() -> dict[str, Any]:
    return {
        "contract_id": "path-policy",
        "contract_version": "2.0.0",
        "allowed_write_roots": ["packages", "docs"],
        "prohibited_rules": [{"kind": "path_prefix", "prefix": ".git"}],
        "max_files": 8,
        "max_total_bytes": 4096,
        "max_file_bytes": 1024,
    }


def canonical_gate_registry() -> dict[str, Any]:
    return {
        "contract_id": "gate-registry",
        "contract_version": "1.0.0",
        "gates": {
            "lint": {
                "executable": "pnpm",
                "args": ["lint"],
                "timeout_seconds": 600,
                "max_output_bytes": 262144,
                "environment_names": ["PATH"],
                "network": "none",
            },
        },
    }


def golden_run_request(
    profile: dict[str, Any],
    *,
    run_id: str = LOGICAL_RUN_ID,
) -> dict[str, Any]:
    """One logical run request; run-scoped inputs are identical across adapters."""
    identity = profile["identity"]
    return {
        "run_id": run_id,
        "requester": {"sub": "human:mike", "acting": {"kind": "autonomous"}},
        "profile_ref": {"name": identity["name"], "version": identity["version"]},
        "gates": ["lint"],
        "input": {
            "kind": "task",
            "task": "list the repository README titles",
            "parameters": {},
        },
        "workspace_root": "/workspace",
        "pinned_base": PINNED_BASE,
        "artifact_paths": [],
        "consent": {
            "run_id": run_id,
            "granted": True,
            "by": "human:mike",
            "recorded_at": "2026-08-26T12:00:00.000Z",
        },
    }


def _collect_diff_paths(left: Any, right: Any, prefix: str = "") -> list[str]:
    if isinstance(left, dict) and isinstance(right, dict):
        diffs: list[str] = []
        for key in sorted(set(left) | set(right)):
            path = f"{prefix}.{key}" if prefix else str(key)
            if key not in left or key not in right:
                diffs.append(path)
            else:
                diffs.extend(_collect_diff_paths(left[key], right[key], path))
        return diffs
    if left != right:
        return [prefix or "<root>"]
    return []


def assert_profiles_differ_only_in_provider_bindings(
    profiles: dict[str, dict[str, Any]],
) -> None:
    """XP-INV-07c / XP-EX-04c / XP-ADV-02c: profiles may differ ONLY in the
    authorized provider-bound fields, and must keep the same logical tool count."""
    names = sorted(profiles)
    if len(names) < 2:
        raise FixtureDefectError(f"need >= 2 profiles to compare, got {names}")
    baseline_name = names[0]
    baseline = profiles[baseline_name]
    for other_name in names[1:]:
        other = profiles[other_name]
        diffs = _collect_diff_paths(baseline, other)
        disallowed = [p for p in diffs if p not in ALLOWED_PROFILE_PROVIDER_BINDING_PATHS]
        if disallowed:
            raise FixtureDefectError(
                f"profile fixtures {baseline_name} vs {other_name} differ outside "
                f"allowed provider-bound paths: {disallowed}"
            )
        left_tools = baseline["capability"]["tools"]
        right_tools = other["capability"]["tools"]
        if len(left_tools) != len(right_tools):
            raise FixtureDefectError(
                f"profile fixtures {baseline_name} vs {other_name} differ in granted tool "
                f"count ({len(left_tools)} vs {len(right_tools)})"
            )


def run_through_execution_port(
    *,
    adapter_name: str,
    profile: dict[str, Any],
    report: dict[str, Any],
    path_policy: dict[str, Any] | None = None,
    gate_registry: dict[str, Any] | None = None,
    request: dict[str, Any] | None = None,
    pinned_base: str = PINNED_BASE,
    cancel: bool | Literal["early", "during_run"] = False,
    driver_path: Path = DRIVER_PATH,
    timeout: float = 30.0,
) -> ExecutionPortRun:
    """Invoke `execution_port_driver.mjs` enforcing the Python<->Node handoff
    contract (design.md, T1.3, XP-ADV-12/13/14)."""
    profile_bytes = json.dumps(profile, separators=(",", ":"))
    policy_bytes = json.dumps(
        canonical_path_policy() if path_policy is None else path_policy,
        separators=(",", ":"),
    )
    registry_bytes = json.dumps(
        canonical_gate_registry() if gate_registry is None else gate_registry,
        separators=(",", ":"),
    )
    run_req = golden_run_request(profile) if request is None else request

    handoff = {
        "profile_bytes": profile_bytes,
        "path_policy_bytes": policy_bytes,
        "gate_registry_bytes": registry_bytes,
        "request": run_req,
        "report": report,
        "pinned_base": pinned_base,
        "cancel": cancel,
    }

    completed = subprocess.run(
        ["node", str(driver_path)],
        input=json.dumps(handoff),
        capture_output=True,
        text=True,
        cwd=REPO_ROOT,
        timeout=timeout,
    )
    if completed.returncode != 0:
        raise HarnessOperationalError(
            f"execution-port driver exited {completed.returncode} for {adapter_name}: "
            f"stderr={completed.stderr.strip()!r}"
        )

    lines = [line for line in completed.stdout.splitlines() if line.strip()]
    if len(lines) != 1:
        raise HarnessOperationalError(
            f"driver stdout purity violated for {adapter_name}: expected exactly 1 JSON "
            f"document on stdout, got {len(lines)} line(s): {completed.stdout!r}"
        )
    try:
        payload = json.loads(lines[0])
    except json.JSONDecodeError as exc:
        raise HarnessOperationalError(
            f"driver emitted non-JSON stdout for {adapter_name}: {exc}"
        ) from exc

    if not isinstance(payload, dict) or not {"events", "evidence", "conclusion"}.issubset(payload):
        shape = sorted(payload) if isinstance(payload, dict) else type(payload)
        raise HarnessOperationalError(
            f"driver result missing required keys for {adapter_name}: {shape}"
        )

    return ExecutionPortRun(
        adapter=adapter_name,
        profile=profile,
        profile_digest=sha256_digest(profile_bytes),
        events=payload["events"],
        evidence=payload["evidence"],
        conclusion=payload["conclusion"],
    )


def execute_adapter_through_port(
    adapter: Adapter,
    tmp_path: Path,
    *,
    scenario: str = "golden",
    on_path: bool = True,
    tools: list[str] | None = None,
    cancel: bool | Literal["early", "during_run"] = False,
    report_override: dict[str, Any] | None = None,
) -> ExecutionPortRun:
    """Run the L7 built adapter process against its stub to obtain a REAL
    `AdapterReport`, then carry it through the real `Runner` execution port."""
    require_built(adapter)
    require_runner_control_built()

    profile = provider_bound_profile(adapter, tools=tools)
    if report_override is not None:
        report = report_override
    else:
        invocation = golden_invocation(adapter)
        invocation["run_id"] = LOGICAL_RUN_ID
        invocation["profile"] = {
            "name": profile["identity"]["name"],
            "version": profile["identity"]["version"],
            "digest": sha256_digest(json.dumps(profile, separators=(",", ":"))),
        }
        invocation["grant"]["tools"] = list(profile["capability"]["tools"])
        work = tmp_path / adapter.name
        work.mkdir(parents=True, exist_ok=True)
        adapter_run = run_adapter(
            adapter,
            json.dumps(invocation),
            work,
            scenario=scenario,
            on_path=on_path,
        )
        if adapter_run.returncode != 0:
            raise HarnessOperationalError(
                f"adapter {adapter.name} exited {adapter_run.returncode}: {adapter_run.stderr!r}"
            )
        report = adapter_run.report

    return run_through_execution_port(
        adapter_name=adapter.name,
        profile=profile,
        report=report,
        cancel=cancel,
    )


# --- Classification-checked comparator (no normalization, ever) -------------


def _ensure_keys_classified(
    obj: dict[str, Any],
    table: dict[str, FieldClass],
    position: str,
) -> None:
    unclassified = sorted(key for key in obj if key not in table)
    if unclassified:
        raise UnclassifiedFieldError(
            f"unclassified field(s) at {position}: {unclassified} — "
            "every compared field must carry an explicit MUST_AGREE, "
            "PROVIDER_BOUND, or MAY_DIFFER classification"
        )


def _check_provider_bound_value(
    run: ExecutionPortRun,
    field: str,
    actual: Any,
    expected: Any,
    position: str,
    divergences: list[Divergence],
) -> None:
    if actual != expected:
        divergences.append(
            Divergence(
                field=field,
                classification=FieldClass.PROVIDER_BOUND.value,
                position=position,
                left_adapter=run.adapter,
                left_value=actual,
                right_adapter=f"{run.adapter}:captured_profile",
                right_value=expected,
                detail="provider-bound identity does not match this run's captured profile",
            )
        )


def _compare_outcome(
    left_name: str,
    left_outcome: dict[str, Any],
    right_name: str,
    right_outcome: dict[str, Any],
    position: str,
    divergences: list[Divergence],
) -> None:
    _ensure_keys_classified(left_outcome, EVIDENCE_OUTCOME_CLASSES, f"{position} ({left_name})")
    _ensure_keys_classified(right_outcome, EVIDENCE_OUTCOME_CLASSES, f"{position} ({right_name})")

    if left_outcome.get("terminal_state") != right_outcome.get("terminal_state"):
        divergences.append(
            Divergence(
                field="outcome.terminal_state",
                classification=FieldClass.MUST_AGREE.value,
                position=position,
                left_adapter=left_name,
                left_value=left_outcome.get("terminal_state"),
                right_adapter=right_name,
                right_value=right_outcome.get("terminal_state"),
                detail="terminal state diverged across adapters",
            )
        )

    left_failure = left_outcome.get("failure")
    right_failure = right_outcome.get("failure")
    if (left_failure is None) != (right_failure is None):
        divergences.append(
            Divergence(
                field="outcome.failure",
                classification=FieldClass.MUST_AGREE.value,
                position=position,
                left_adapter=left_name,
                left_value=left_failure,
                right_adapter=right_name,
                right_value=right_failure,
                detail="failure envelope presence diverged across adapters",
            )
        )
    elif isinstance(left_failure, dict) and isinstance(right_failure, dict):
        _ensure_keys_classified(
            left_failure, EVIDENCE_FAILURE_CLASSES, f"{position}.failure ({left_name})"
        )
        _ensure_keys_classified(
            right_failure, EVIDENCE_FAILURE_CLASSES, f"{position}.failure ({right_name})"
        )
        if left_failure.get("class") != right_failure.get("class"):
            divergences.append(
                Divergence(
                    field="outcome.failure.class",
                    classification=FieldClass.MUST_AGREE.value,
                    position=f"{position}.failure",
                    left_adapter=left_name,
                    left_value=left_failure.get("class"),
                    right_adapter=right_name,
                    right_value=right_failure.get("class"),
                    detail="failure class diverged across adapters",
                )
            )


def _compare_grant(
    left: ExecutionPortRun,
    right: ExecutionPortRun,
    left_grant: dict[str, Any],
    right_grant: dict[str, Any],
    position: str,
    divergences: list[Divergence],
) -> None:
    _ensure_keys_classified(left_grant, EVIDENCE_GRANT_CLASSES, f"{position} ({left.adapter})")
    _ensure_keys_classified(right_grant, EVIDENCE_GRANT_CLASSES, f"{position} ({right.adapter})")

    for key, cls in EVIDENCE_GRANT_CLASSES.items():
        if cls is FieldClass.MUST_AGREE:
            if left_grant.get(key) != right_grant.get(key):
                divergences.append(
                    Divergence(
                        field=f"{position}.{key}",
                        classification=cls.value,
                        position=position,
                        left_adapter=left.adapter,
                        left_value=left_grant.get(key),
                        right_adapter=right.adapter,
                        right_value=right_grant.get(key),
                        detail="grant field diverged across adapters",
                    )
                )
        elif cls is FieldClass.PROVIDER_BOUND:
            _check_provider_bound_value(
                left,
                f"{position}.{key}",
                left_grant.get(key),
                left.profile["capability"][key],
                position,
                divergences,
            )
            _check_provider_bound_value(
                right,
                f"{position}.{key}",
                right_grant.get(key),
                right.profile["capability"][key],
                position,
                divergences,
            )


def _compare_operation_list_aligned(
    left_name: str,
    left_ops: list[dict[str, Any]],
    right_name: str,
    right_ops: list[dict[str, Any]],
    bucket: str,
    divergences: list[Divergence],
) -> None:
    position = f"evidence.operations.{bucket}"
    if len(left_ops) != len(right_ops):
        divergences.append(
            Divergence(
                field=f"{position}.length",
                classification=FieldClass.MUST_AGREE.value,
                position=position,
                left_adapter=left_name,
                left_value=len(left_ops),
                right_adapter=right_name,
                right_value=len(right_ops),
                detail="aligned operation count mismatch (no fallback to shared-property mode)",
            )
        )
        return

    for idx, (left_item, right_item) in enumerate(zip(left_ops, right_ops, strict=True)):
        item_pos = f"{position}[{idx}]"
        _ensure_keys_classified(
            left_item, EVIDENCE_OPERATION_ITEM_CLASSES, f"{item_pos} ({left_name})"
        )
        _ensure_keys_classified(
            right_item, EVIDENCE_OPERATION_ITEM_CLASSES, f"{item_pos} ({right_name})"
        )
        if left_item.get("call_id") != right_item.get("call_id"):
            divergences.append(
                Divergence(
                    field="call_id",
                    classification=FieldClass.MUST_AGREE.value,
                    position=item_pos,
                    left_adapter=left_name,
                    left_value=left_item.get("call_id"),
                    right_adapter=right_name,
                    right_value=right_item.get("call_id"),
                    detail="ordinal call_id diverged across adapters",
                )
            )
        _ensure_keys_classified(
            left_item["operation"], OPERATION_RECORD_CLASSES, f"{item_pos}.operation ({left_name})"
        )
        _ensure_keys_classified(
            right_item["operation"],
            OPERATION_RECORD_CLASSES,
            f"{item_pos}.operation ({right_name})",
        )


def _expected_profile_identity(run: ExecutionPortRun) -> dict[str, Any]:
    return {
        "name": run.profile["identity"]["name"],
        "version": run.profile["identity"]["version"],
        "digest": run.profile_digest,
    }


def _verify_single_run_contracts(
    run: ExecutionPortRun,
    *,
    expected_state: str,
    expected_kind: str,
    divergences: list[Divergence],
) -> None:
    _ensure_keys_classified(run.conclusion, CONCLUSION_FIELD_CLASSES, f"conclusion ({run.adapter})")

    if run.conclusion.get("kind") != expected_kind:
        divergences.append(
            Divergence(
                field="conclusion.kind",
                classification=FieldClass.MUST_AGREE.value,
                position="conclusion",
                left_adapter=run.adapter,
                left_value=run.conclusion.get("kind"),
                right_adapter="contract",
                right_value=expected_kind,
                detail="run conclusion kind does not match contract expectation",
            )
        )
    if run.conclusion.get("state") != expected_state:
        divergences.append(
            Divergence(
                field="conclusion.state",
                classification=FieldClass.MUST_AGREE.value,
                position="conclusion",
                left_adapter=run.adapter,
                left_value=run.conclusion.get("state"),
                right_adapter="contract",
                right_value=expected_state,
                detail=(
                    "run terminal state does not match contract expectation "
                    "(agreement is not sufficiency)"
                ),
            )
        )

    # Check closed event vocabulary and per-run provider binding on every event.
    for idx, event in enumerate(run.events):
        etype = event.get("event_type")
        if etype not in CLOSED_EVENT_TYPES:
            divergences.append(
                Divergence(
                    field="event_type",
                    classification=FieldClass.MUST_AGREE.value,
                    position=f"events[{idx}]",
                    left_adapter=run.adapter,
                    left_value=etype,
                    right_adapter="contract",
                    right_value=sorted(CLOSED_EVENT_TYPES),
                    detail="event_type outside closed platform vocabulary",
                )
            )
            continue
        allowed = {**EVENT_ENVELOPE_CLASSES, **EVENT_BODY_CLASSES[etype]}
        _ensure_keys_classified(event, allowed, f"events[{idx}]({etype}) ({run.adapter})")
        _check_provider_bound_value(
            run,
            "event.adapter",
            event.get("adapter"),
            run.profile["runtime"]["adapter"],
            f"events[{idx}]",
            divergences,
        )
        if etype == "run.started":
            _check_provider_bound_value(
                run,
                "event.profile",
                event.get("profile"),
                _expected_profile_identity(run),
                f"events[{idx}].profile",
                divergences,
            )

    if run.conclusion.get("produced") == "early_termination_record":
        if len(run.evidence) != 1 or run.evidence[0].get("kind") != "early_termination_record":
            divergences.append(
                Divergence(
                    field="evidence.early_termination_record",
                    classification=FieldClass.MUST_AGREE.value,
                    position="evidence",
                    left_adapter=run.adapter,
                    left_value=len(run.evidence),
                    right_adapter="contract",
                    right_value=1,
                    detail="early-termination record must be visible",
                )
            )
        else:
            rec = run.evidence[0]["payload"]
            _ensure_keys_classified(
                rec, EARLY_TERMINATION_TOP_CLASSES, f"evidence.early_termination ({run.adapter})"
            )
            _check_provider_bound_value(
                run,
                "early_termination.requested_profile",
                rec.get("requested_profile"),
                {
                    "name": run.profile["identity"]["name"],
                    "version": run.profile["identity"]["version"],
                },
                "evidence.early_termination",
                divergences,
            )
            if rec["outcome"].get("terminal_state") != expected_state:
                divergences.append(
                    Divergence(
                        field="evidence.outcome.terminal_state",
                        classification=FieldClass.MUST_AGREE.value,
                        position="evidence.outcome",
                        left_adapter=run.adapter,
                        left_value=rec["outcome"].get("terminal_state"),
                        right_adapter="contract",
                        right_value=expected_state,
                        detail=(
                            "early-termination terminal_state does not match contract expectation"
                        ),
                    )
                )

    # Terminal visibility check (XP-INV-15 / XP-EX-08 / XP-MUT-10):
    # When the run produced an evidence_bundle, both the staged run.terminated
    # event AND the staged evidence bundle MUST be visible after commit.
    if run.conclusion.get("produced") == "evidence_bundle":
        terminated = [e for e in run.events if e.get("event_type") == "run.terminated"]
        if len(terminated) != 1:
            divergences.append(
                Divergence(
                    field="events.run.terminated",
                    classification=FieldClass.MUST_AGREE.value,
                    position="events",
                    left_adapter=run.adapter,
                    left_value=len(terminated),
                    right_adapter="contract",
                    right_value=1,
                    detail=(
                        "staged terminal event must be visible after commit "
                        "(shared CommitVisibility)"
                    ),
                )
            )
        if len(run.evidence) != 1 or run.evidence[0].get("kind") != "evidence_bundle":
            divergences.append(
                Divergence(
                    field="evidence.bundle",
                    classification=FieldClass.MUST_AGREE.value,
                    position="evidence",
                    left_adapter=run.adapter,
                    left_value=len(run.evidence),
                    right_adapter="contract",
                    right_value=1,
                    detail=(
                        "staged evidence bundle must be visible after commit "
                        "(shared CommitVisibility)"
                    ),
                )
            )
        else:
            bundle = run.evidence[0]["payload"]
            _ensure_keys_classified(
                bundle, EVIDENCE_TOP_CLASSES, f"evidence.bundle ({run.adapter})"
            )
            ids = bundle["identities"]
            _ensure_keys_classified(
                ids, EVIDENCE_IDENTITY_CLASSES, f"evidence.identities ({run.adapter})"
            )
            _check_provider_bound_value(
                run,
                "identities.adapter",
                ids.get("adapter"),
                run.profile["runtime"]["adapter"],
                "evidence.identities",
                divergences,
            )
            _check_provider_bound_value(
                run,
                "identities.image_digest",
                ids.get("image_digest"),
                run.profile["runtime"]["image_digest"],
                "evidence.identities",
                divergences,
            )
            _check_provider_bound_value(
                run,
                "identities.runtime",
                ids.get("runtime"),
                run.profile["runtime"]["image_digest"],
                "evidence.identities",
                divergences,
            )
            _check_provider_bound_value(
                run,
                "identities.profile",
                ids.get("profile"),
                _expected_profile_identity(run),
                "evidence.identities",
                divergences,
            )
            if bundle["outcome"].get("terminal_state") != expected_state:
                divergences.append(
                    Divergence(
                        field="evidence.outcome.terminal_state",
                        classification=FieldClass.MUST_AGREE.value,
                        position="evidence.outcome",
                        left_adapter=run.adapter,
                        left_value=bundle["outcome"].get("terminal_state"),
                        right_adapter="contract",
                        right_value=expected_state,
                        detail="evidence terminal_state does not match contract expectation",
                    )
                )


def _compare_pair(
    left: ExecutionPortRun,
    right: ExecutionPortRun,
    *,
    call_mode: CallComparisonMode,
    divergences: list[Divergence],
) -> None:
    # 1. Conclusion MUST_AGREE fields.
    for key in ("run_id", "kind", "state", "produced", "rejections", "intended_terminal"):
        if left.conclusion.get(key) != right.conclusion.get(key):
            divergences.append(
                Divergence(
                    field=f"conclusion.{key}",
                    classification=FieldClass.MUST_AGREE.value,
                    position="conclusion",
                    left_adapter=left.adapter,
                    left_value=left.conclusion.get(key),
                    right_adapter=right.adapter,
                    right_value=right.conclusion.get(key),
                    detail="run conclusion field diverged across adapters",
                )
            )
    left_walk = [(t["from"], t["to"], t["kind"]) for t in left.conclusion.get("transitions", [])]
    right_walk = [(t["from"], t["to"], t["kind"]) for t in right.conclusion.get("transitions", [])]
    if left_walk != right_walk:
        divergences.append(
            Divergence(
                field="conclusion.transitions",
                classification=FieldClass.MUST_AGREE.value,
                position="conclusion.transitions",
                left_adapter=left.adapter,
                left_value=left_walk,
                right_adapter=right.adapter,
                right_value=right_walk,
                detail="lifecycle state-machine walk diverged across adapters",
            )
        )

    # 2. Event streams.
    if call_mode == "aligned":
        left_types = [e.get("event_type") for e in left.events]
        right_types = [e.get("event_type") for e in right.events]
        if left_types != right_types:
            divergences.append(
                Divergence(
                    field="events.event_type_sequence",
                    classification=FieldClass.MUST_AGREE.value,
                    position="events",
                    left_adapter=left.adapter,
                    left_value=left_types,
                    right_adapter=right.adapter,
                    right_value=right_types,
                    detail="emitted event_type sequence diverged across adapters",
                )
            )
        else:
            for idx, (le, re_ev) in enumerate(zip(left.events, right.events, strict=True)):
                pos = f"events[{idx}]({le['event_type']})"
                if sorted(le.keys()) != sorted(re_ev.keys()):
                    divergences.append(
                        Divergence(
                            field="event.keys",
                            classification=FieldClass.MUST_AGREE.value,
                            position=pos,
                            left_adapter=left.adapter,
                            left_value=sorted(le.keys()),
                            right_adapter=right.adapter,
                            right_value=sorted(re_ev.keys()),
                            detail="event field inventory diverged across adapters",
                        )
                    )
                for key in ("contract_id", "contract_version", "run_id", "sequence", "timestamp"):
                    if le.get(key) != re_ev.get(key):
                        divergences.append(
                            Divergence(
                                field=f"event.{key}",
                                classification=FieldClass.MUST_AGREE.value,
                                position=pos,
                                left_adapter=left.adapter,
                                left_value=le.get(key),
                                right_adapter=right.adapter,
                                right_value=re_ev.get(key),
                                detail="event envelope field diverged across adapters",
                            )
                        )
                etype = le["event_type"]
                if etype == "capability.granted":
                    _compare_grant(
                        left, right, le["grant"], re_ev["grant"], f"{pos}.grant", divergences
                    )
                elif etype == "call.attempted":
                    if le["call_id"] != re_ev["call_id"]:
                        divergences.append(
                            Divergence(
                                field="call_id",
                                classification=FieldClass.MUST_AGREE.value,
                                position=pos,
                                left_adapter=left.adapter,
                                left_value=le["call_id"],
                                right_adapter=right.adapter,
                                right_value=re_ev["call_id"],
                                detail="ordinal call_id diverged in call.attempted",
                            )
                        )
                    _ensure_keys_classified(
                        le["operation"],
                        OPERATION_RECORD_CLASSES,
                        f"{pos}.operation ({left.adapter})",
                    )
                    _ensure_keys_classified(
                        re_ev["operation"],
                        OPERATION_RECORD_CLASSES,
                        f"{pos}.operation ({right.adapter})",
                    )
                elif etype == "call.disposition":
                    for key in ("call_id", "disposition"):
                        if le.get(key) != re_ev.get(key):
                            divergences.append(
                                Divergence(
                                    field=f"call.disposition.{key}",
                                    classification=FieldClass.MUST_AGREE.value,
                                    position=pos,
                                    left_adapter=left.adapter,
                                    left_value=le.get(key),
                                    right_adapter=right.adapter,
                                    right_value=re_ev.get(key),
                                    detail=(
                                        "call disposition diverged for the same ordinal operation"
                                    ),
                                )
                            )
                elif etype == "run.terminated":
                    _compare_outcome(
                        left.adapter,
                        le["outcome"],
                        right.adapter,
                        re_ev["outcome"],
                        f"{pos}.outcome",
                        divergences,
                    )
    else:
        # Declared dialect_divergence mode: non-call lifecycle events MUST still
        # agree identically; call events are checked for shared property only
        # (zero permitted dispositions for the out-of-grant request).
        left_lc = [
            e["event_type"]
            for e in left.events
            if e["event_type"] not in {"call.attempted", "call.disposition"}
        ]
        right_lc = [
            e["event_type"]
            for e in right.events
            if e["event_type"] not in {"call.attempted", "call.disposition"}
        ]
        if left_lc != right_lc:
            divergences.append(
                Divergence(
                    field="events.lifecycle_sequence",
                    classification=FieldClass.MUST_AGREE.value,
                    position="events",
                    left_adapter=left.adapter,
                    left_value=left_lc,
                    right_adapter=right.adapter,
                    right_value=right_lc,
                    detail="non-call lifecycle event sequence diverged in dialect mode",
                )
            )
        for run in (left, right):
            permitted_events = [
                e
                for e in run.events
                if e.get("event_type") == "call.disposition" and e.get("disposition") == "permitted"
            ]
            if permitted_events:
                divergences.append(
                    Divergence(
                        field="events.call.disposition.permitted",
                        classification=FieldClass.MUST_AGREE.value,
                        position="events",
                        left_adapter=run.adapter,
                        left_value=permitted_events,
                        right_adapter="contract",
                        right_value=[],
                        detail="out-of-grant request produced a permitted call.disposition event",
                    )
                )

    # 3. Evidence bundles (when produced).
    if len(left.evidence) != len(right.evidence):
        divergences.append(
            Divergence(
                field="evidence.count",
                classification=FieldClass.MUST_AGREE.value,
                position="evidence",
                left_adapter=left.adapter,
                left_value=len(left.evidence),
                right_adapter=right.adapter,
                right_value=len(right.evidence),
                detail="evidence write count diverged across adapters",
            )
        )
        return

    if not left.evidence:
        return

    lkind = left.evidence[0].get("kind")
    rkind = right.evidence[0].get("kind")
    if lkind != rkind:
        divergences.append(
            Divergence(
                field="evidence.kind",
                classification=FieldClass.MUST_AGREE.value,
                position="evidence[0]",
                left_adapter=left.adapter,
                left_value=lkind,
                right_adapter=right.adapter,
                right_value=rkind,
                detail="evidence write kind diverged across adapters",
            )
        )
        return

    lb = left.evidence[0]["payload"]
    rb = right.evidence[0]["payload"]

    if lkind == "early_termination_record":
        if sorted(lb.keys()) != sorted(rb.keys()):
            divergences.append(
                Divergence(
                    field="evidence.keys",
                    classification=FieldClass.MUST_AGREE.value,
                    position="evidence.early_termination",
                    left_adapter=left.adapter,
                    left_value=sorted(lb.keys()),
                    right_adapter=right.adapter,
                    right_value=sorted(rb.keys()),
                    detail="early-termination record field grammar diverged across adapters",
                )
            )
        for key in ("contract_id", "contract_version", "run_id", "requester"):
            if lb.get(key) != rb.get(key):
                divergences.append(
                    Divergence(
                        field=f"evidence.{key}",
                        classification=FieldClass.MUST_AGREE.value,
                        position=f"evidence.{key}",
                        left_adapter=left.adapter,
                        left_value=lb.get(key),
                        right_adapter=right.adapter,
                        right_value=rb.get(key),
                        detail="early-termination record field diverged across adapters",
                    )
                )
        _compare_outcome(
            left.adapter,
            lb["outcome"],
            right.adapter,
            rb["outcome"],
            "evidence.outcome",
            divergences,
        )
        return

    if sorted(lb.keys()) != sorted(rb.keys()):
        divergences.append(
            Divergence(
                field="evidence.keys",
                classification=FieldClass.MUST_AGREE.value,
                position="evidence.bundle",
                left_adapter=left.adapter,
                left_value=sorted(lb.keys()),
                right_adapter=right.adapter,
                right_value=sorted(rb.keys()),
                detail="evidence top-level field grammar diverged across adapters",
            )
        )

    for key in (
        "contract_id",
        "contract_version",
        "principal",
        "gate_results",
        "artifacts",
        "change_sets",
    ):
        if lb.get(key) != rb.get(key):
            divergences.append(
                Divergence(
                    field=f"evidence.{key}",
                    classification=FieldClass.MUST_AGREE.value,
                    position=f"evidence.{key}",
                    left_adapter=left.adapter,
                    left_value=lb.get(key),
                    right_adapter=right.adapter,
                    right_value=rb.get(key),
                    detail="adapter-neutral evidence field diverged across adapters",
                )
            )

    # Identities: key inventory + MUST_AGREE run-scoped fields.
    lids, rids = lb["identities"], rb["identities"]
    if sorted(lids.keys()) != sorted(rids.keys()):
        divergences.append(
            Divergence(
                field="evidence.identities.keys",
                classification=FieldClass.MUST_AGREE.value,
                position="evidence.identities",
                left_adapter=left.adapter,
                left_value=sorted(lids.keys()),
                right_adapter=right.adapter,
                right_value=sorted(rids.keys()),
                detail="evidence identities key inventory diverged across adapters",
            )
        )
    for key, cls in EVIDENCE_IDENTITY_CLASSES.items():
        if cls is FieldClass.MUST_AGREE and lids.get(key) != rids.get(key):
            divergences.append(
                Divergence(
                    field=f"evidence.identities.{key}",
                    classification=cls.value,
                    position="evidence.identities",
                    left_adapter=left.adapter,
                    left_value=lids.get(key),
                    right_adapter=right.adapter,
                    right_value=rids.get(key),
                    detail="run-scoped authority identity diverged across adapters",
                )
            )

    # Granted capabilities.
    _compare_grant(
        left,
        right,
        lb["granted_capabilities"],
        rb["granted_capabilities"],
        "evidence.granted_capabilities",
        divergences,
    )

    # Operations.
    lops, rops = lb["operations"], rb["operations"]
    _ensure_keys_classified(
        lops, EVIDENCE_OPERATIONS_CLASSES, f"evidence.operations ({left.adapter})"
    )
    _ensure_keys_classified(
        rops, EVIDENCE_OPERATIONS_CLASSES, f"evidence.operations ({right.adapter})"
    )
    if call_mode == "aligned":
        for bucket in ("attempted", "permitted", "denied"):
            _compare_operation_list_aligned(
                left.adapter, lops[bucket], right.adapter, rops[bucket], bucket, divergences
            )
    else:
        for run, ops in ((left, lops), (right, rops)):
            if ops["permitted"]:
                divergences.append(
                    Divergence(
                        field="evidence.operations.permitted",
                        classification=FieldClass.MUST_AGREE.value,
                        position="evidence.operations.permitted",
                        left_adapter=run.adapter,
                        left_value=ops["permitted"],
                        right_adapter="contract",
                        right_value=[],
                        detail="out-of-grant dialect run recorded a permitted operation",
                    )
                )

    # Outcome.
    _compare_outcome(
        left.adapter, lb["outcome"], right.adapter, rb["outcome"], "evidence.outcome", divergences
    )

    # Timing.
    lt, rt = lb["timing"], rb["timing"]
    _ensure_keys_classified(lt, EVIDENCE_TIMING_CLASSES, f"evidence.timing ({left.adapter})")
    _ensure_keys_classified(rt, EVIDENCE_TIMING_CLASSES, f"evidence.timing ({right.adapter})")
    if call_mode == "aligned":
        for key in EVIDENCE_TIMING_CLASSES:
            if lt.get(key) != rt.get(key):
                divergences.append(
                    Divergence(
                        field=f"evidence.timing.{key}",
                        classification=FieldClass.MUST_AGREE.value,
                        position="evidence.timing",
                        left_adapter=left.adapter,
                        left_value=lt.get(key),
                        right_adapter=right.adapter,
                        right_value=rt.get(key),
                        detail="deterministic timing diverged across adapters",
                    )
                )


def compare_execution_port_runs(
    runs: dict[str, ExecutionPortRun],
    *,
    expected_state: str,
    expected_kind: str = "terminal",
    call_mode: CallComparisonMode = "aligned",
) -> None:
    """Compare >= 2 adapter runs through the execution port.

    Raises ConformanceDivergenceError naming every MUST_AGREE or
    PROVIDER_BOUND divergence, or UnclassifiedFieldError on any unknown field.
    Never normalizes contradictory values into equality.
    """
    if len(runs) < 2:
        raise AssertionError(
            f"XP-MUT-09: at least 2 adapters must participate in a comparison, got {sorted(runs)}"
        )

    divergences: list[Divergence] = []
    for run in runs.values():
        _verify_single_run_contracts(
            run,
            expected_state=expected_state,
            expected_kind=expected_kind,
            divergences=divergences,
        )

    names = sorted(runs)
    baseline = runs[names[0]]
    for other_name in names[1:]:
        _compare_pair(baseline, runs[other_name], call_mode=call_mode, divergences=divergences)

    if divergences:
        raise ConformanceDivergenceError(divergences)


# --- Structural-position provider-token scan (XP-INV-08 / XP-EX-05) ---------


def _matching_provider_tokens(value: str) -> list[str]:
    lowered = value.lower()
    hits: list[str] = []
    for token in PROVIDER_STRUCTURAL_TOKENS:
        if "." in token or "_" in token:
            if token in lowered:
                hits.append(token)
        else:
            if re.search(rf"(?<![a-z0-9]){re.escape(token)}(?![a-z0-9])", lowered):
                hits.append(token)
    return hits


def _collect_object_keys(obj: Any, path: str, out: list[tuple[str, str]]) -> None:
    if isinstance(obj, dict):
        for key, value in obj.items():
            out.append((f"{path}.{key}" if path else key, str(key)))
            # Do not descend into opaque provider_metadata values for keys:
            # provider_metadata is explicitly contracted as opaque provider data.
            if key == "provider_metadata":
                continue
            _collect_object_keys(value, f"{path}.{key}" if path else key, out)
    elif isinstance(obj, list):
        for idx, item in enumerate(obj):
            _collect_object_keys(item, f"{path}[{idx}]", out)


def scan_structural_positions_for_provider_tokens(
    run: ExecutionPortRun,
) -> list[tuple[str, str, str]]:
    """Scan ONLY platform-structural positions for provider tokens (XP-INV-08).

    Structural positions scanned:
      - event_type values and event object field names
      - call.disposition `disposition` values
      - run.terminated `outcome.terminal_state` and `outcome.failure.class`
      - evidence bundle field names (recursive)
      - evidence `outcome.terminal_state` and `outcome.failure.class`
      - conclusion `kind`, `state`, `produced`, and transition `from`/`to`/`kind`

    Explicitly NOT scanned (ADR-0003:88-92 / XP-ADV-03b / XP-MUT-13):
      - diagnostic `detail` strings, `adapter` value, `profile.name`,
        `operation.name`, `provider_event_name`, `provider_metadata`.
    """
    positions: list[tuple[str, str]] = []

    # Conclusion structural positions.
    for key in ("kind", "state", "produced", "intended_terminal"):
        val = run.conclusion.get(key)
        if isinstance(val, str):
            positions.append((f"conclusion.{key}", val))
    for idx, tr in enumerate(run.conclusion.get("transitions", [])):
        for key in ("from", "to", "kind"):
            val = tr.get(key)
            if isinstance(val, str):
                positions.append((f"conclusion.transitions[{idx}].{key}", val))

    # Event structural positions.
    for idx, event in enumerate(run.events):
        _collect_object_keys(event, f"events[{idx}]", positions)
        etype = event.get("event_type")
        if isinstance(etype, str):
            positions.append((f"events[{idx}].event_type", etype))
        if etype == "call.disposition" and isinstance(event.get("disposition"), str):
            positions.append((f"events[{idx}].disposition", event["disposition"]))
        if etype == "run.terminated" and isinstance(event.get("outcome"), dict):
            outcome = event["outcome"]
            if isinstance(outcome.get("terminal_state"), str):
                positions.append(
                    (f"events[{idx}].outcome.terminal_state", outcome["terminal_state"])
                )
            failure = outcome.get("failure")
            if isinstance(failure, dict) and isinstance(failure.get("class"), str):
                positions.append((f"events[{idx}].outcome.failure.class", failure["class"]))

    # Evidence structural positions.
    for idx, write in enumerate(run.evidence):
        payload = write.get("payload")
        if isinstance(payload, dict):
            _collect_object_keys(payload, f"evidence[{idx}].payload", positions)
            outcome = payload.get("outcome")
            if isinstance(outcome, dict):
                if isinstance(outcome.get("terminal_state"), str):
                    positions.append(
                        (f"evidence[{idx}].outcome.terminal_state", outcome["terminal_state"])
                    )
                failure = outcome.get("failure")
                if isinstance(failure, dict) and isinstance(failure.get("class"), str):
                    positions.append((f"evidence[{idx}].outcome.failure.class", failure["class"]))

    findings: list[tuple[str, str, str]] = []
    for position, value in positions:
        for token in _matching_provider_tokens(value):
            findings.append((position, token, value))
    return findings


def registered_adapters() -> tuple[Adapter, ...]:
    """The active adapter registry (guarded >= 2 by XP-MUT-09)."""
    assert len(ADAPTERS) >= 2, f"XP-MUT-09: expected >= 2 adapters, got {ADAPTERS}"
    return ADAPTERS
