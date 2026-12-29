"""Regression tests for explicit `base_sha` manual-dispatch handling in `checks.yml`.

Extracts the real shell steps from `.github/workflows/checks.yml` (using
`workflow_model.py`, with no duplicate re-implementation) and executes them
against disposable local Git repositories with a bare `origin` remote.
"""

from __future__ import annotations

import os
import re
import subprocess
import textwrap
from pathlib import Path

import pytest

from workflow_model import (
    governance_jobs,
    has_condition,
    job_sections,
    step_field,
    step_run,
    workflow_steps,
)

REPO_ROOT = Path(__file__).resolve().parent.parent
WORKFLOW = REPO_ROOT / ".github" / "workflows" / "checks.yml"


def _git(cwd: Path, *args: str, check: bool = True) -> subprocess.CompletedProcess[str]:
    env = {**os.environ, "GIT_NO_REPLACE_OBJECTS": "1"}
    return subprocess.run(
        ["git", "-C", str(cwd), *args],
        capture_output=True,
        text=True,
        check=check,
        env=env,
    )


def _step_by_name(text: str, job: str, name: str) -> str:
    matches = [s for s in workflow_steps(text, job) if step_field(s, "name") == name]
    assert len(matches) == 1, f"expected 1 step named {name!r} in {job!r}, found {len(matches)}"
    return matches[0]


def _extract_bash_script(step: str) -> str:
    run_block = step_run(step)
    lines = run_block.splitlines()
    assert lines and lines[0].strip() == "|", f"expected block scalar run:, got: {lines[:2]}"
    return textwrap.dedent("\n".join(lines[1:])) + "\n"


def _run_step(
    script: str,
    cwd: Path,
    tmp_path: Path,
    env_overrides: dict[str, str],
) -> tuple[subprocess.CompletedProcess[str], dict[str, str]]:
    out_file = tmp_path / "github_output.txt"
    out_file.write_text("", encoding="utf-8")
    env = {
        "PATH": os.environ["PATH"],
        "HOME": os.environ.get("HOME", str(tmp_path)),
        "GIT_NO_REPLACE_OBJECTS": "1",
        "GITHUB_OUTPUT": str(out_file),
        **env_overrides,
    }
    proc = subprocess.run(
        ["bash", "-c", script],
        cwd=str(cwd),
        env=env,
        capture_output=True,
        text=True,
    )
    outputs: dict[str, str] = {}
    for line in out_file.read_text(encoding="utf-8").splitlines():
        if "=" in line:
            key, value = line.split("=", 1)
            outputs[key] = value
    return proc, outputs


def _fixture_repo_with_origin(tmp_path: Path) -> dict[str, object]:
    """Create a bare `origin` and a full clone with main history, feature, and merge commits."""
    origin = tmp_path / "origin.git"
    _git(tmp_path, "init", "--bare", "-b", "main", str(origin))

    work = tmp_path / "work"
    _git(tmp_path, "clone", "-q", str(origin), str(work))
    _git(work, "config", "user.name", "Fixture")
    _git(work, "config", "user.email", "fixture@example.invalid")
    _git(work, "config", "commit.gpgsign", "false")

    (work / "README.md").write_text("# Fixture\n", encoding="utf-8")
    _git(work, "add", "README.md")
    _git(work, "commit", "-qm", "initial main commit")
    main_v0 = _git(work, "rev-parse", "HEAD").stdout.strip()
    _git(work, "push", "-q", "origin", "main")

    (work / "README.md").write_text("# Fixture\n\nSecond main commit.\n", encoding="utf-8")
    _git(work, "add", "README.md")
    _git(work, "commit", "-qm", "second main commit")
    main_v1 = _git(work, "rev-parse", "HEAD").stdout.strip()
    _git(work, "push", "-q", "origin", "main")

    (work / "README.md").write_text("# Fixture\n\nThird main commit.\n", encoding="utf-8")
    _git(work, "add", "README.md")
    _git(work, "commit", "-qm", "third main commit")
    main_v2 = _git(work, "rev-parse", "HEAD").stdout.strip()
    _git(work, "push", "-q", "origin", "main")

    # Feature branch rooted at live main_v2
    _git(work, "checkout", "-q", "-b", "feat/pr-check", main_v2)
    (work / "feature.txt").write_text("clean line\n", encoding="utf-8")
    _git(work, "add", "feature.txt")
    _git(work, "commit", "-qm", "feature change")
    feature_sha = _git(work, "rev-parse", "HEAD").stdout.strip()
    _git(work, "push", "-q", "origin", "feat/pr-check")

    # Simulated GitHub PR merge commit: merge(main_v2, feature_sha)
    _git(work, "checkout", "-q", "--detach", main_v2)
    _git(work, "merge", "-q", "--no-ff", "--no-edit", feature_sha)
    pr_merge_sha = _git(work, "rev-parse", "HEAD").stdout.strip()

    # Unrelated / non-ancestor branch off main_v1
    _git(work, "checkout", "-q", "-b", "other/diverged", main_v1)
    (work / "other.txt").write_text("diverged\n", encoding="utf-8")
    _git(work, "add", "other.txt")
    _git(work, "commit", "-qm", "diverged commit")
    diverged_sha = _git(work, "rev-parse", "HEAD").stdout.strip()

    # Trailing-whitespace commit off feature_sha
    _git(work, "checkout", "-q", "-b", "feat/bad-ws", feature_sha)
    (work / "bad-ws.txt").write_text("trailing space   \n", encoding="utf-8")
    _git(work, "add", "bad-ws.txt")
    _git(work, "commit", "-qm", "introduce trailing whitespace")
    bad_ws_sha = _git(work, "rev-parse", "HEAD").stdout.strip()

    _git(work, "checkout", "-q", "--detach", feature_sha)
    return {
        "origin": origin,
        "work": work,
        "main_v0": main_v0,
        "main_v1": main_v1,
        "main_v2": main_v2,
        "feature_sha": feature_sha,
        "pr_merge_sha": pr_merge_sha,
        "diverged_sha": diverged_sha,
        "bad_ws_sha": bad_ws_sha,
    }


# --- static workflow contract guards ----------------------------------------


def test_checks_workflow_declares_single_required_base_sha_dispatch_input() -> None:
    text = WORKFLOW.read_text(encoding="utf-8")
    header = text.split("\njobs:\n", 1)[0]

    # Exactly one required string input (`base_sha`), no target override input.
    dispatch_section = header.split("  workflow_dispatch:\n", 1)[1].split("\npermissions:\n", 1)[0]
    input_names = re.findall(r"^      ([A-Za-z0-9_-]+):\s*$", dispatch_section, re.M)
    assert input_names == ["base_sha"], f"unexpected workflow_dispatch inputs: {input_names}"
    assert "        required: true" in dispatch_section
    assert "        type: string" in dispatch_section

    # Unchanged read-only permissions (no API permission expansion).
    perm_section = header.split("\npermissions:\n", 1)[1].split("\n\n", 1)[0]
    assert perm_section.strip() == "contents: read", f"unexpected permissions: {perm_section!r}"

    # Zero extra jobs, zero serialization on ordinary PRs, unconditional governance preserved.
    all_jobs = job_sections(text)
    assert list(all_jobs.keys()) == [
        "governance",
        "classifier",
        "classifier-complete",
        "select",
        "typescript",
        "python",
    ]
    gov = governance_jobs(text)
    assert set(gov.keys()) == {"governance", "classifier"}
    for name, section in gov.items():
        assert not has_condition(section), f"{name} must not have a job-level if:"
        assert "\n    needs:" not in section, f"{name} must not serialize ordinary PRs"

    # Default checkout behavior preserved: zero arbitrary ref overrides across all 5 checkout jobs.
    for jname in ("governance", "classifier", "select", "typescript", "python"):
        checkouts = [s for s in workflow_steps(text, jname) if "actions/checkout@" in s]
        assert len(checkouts) == 1, f"{jname} should have 1 checkout step"
        assert step_field(checkouts[0], "ref") is None, f"{jname} must not override checkout ref"


def test_checks_workflow_passes_base_sha_as_env_data_and_orders_diff_check_early() -> None:
    text = WORKFLOW.read_text(encoding="utf-8")

    # Never interpolate inputs.base_sha inside any `run:` script.
    for jname in job_sections(text):
        for step in workflow_steps(text, jname):
            assert "inputs.base_sha" not in step_run(step), (
                f"inputs.base_sha interpolated inside run: in {jname}"
            )

    # All 3 context-resolver scripts stay identical across governance, classifier, and select.
    scripts = {
        jname: _extract_bash_script(
            _step_by_name(text, jname, "Resolve and verify checkout context")
        )
        for jname in ("governance", "classifier", "select")
    }
    assert scripts["governance"] == scripts["classifier"] == scripts["select"]

    # Diff check runs BEFORE scaffold/secrets/governance-state steps.
    gov_steps = workflow_steps(text, "governance")
    names = [step_field(s, "name") for s in gov_steps]
    idx_ctx = names.index("Resolve and verify checkout context")
    idx_diff = names.index("Diff whitespace and conflict-marker check")
    idx_scaffold = names.index("Scaffold structure, indexes, and taxonomy")
    assert idx_ctx < idx_diff < idx_scaffold

    # Review history, release history, and select all consume the validated context outputs.
    review_step = _step_by_name(text, "governance", "OpenSpec review history")
    release_step = _step_by_name(text, "governance", "Release history")
    compute_step = _step_by_name(text, "select", "Compute changed files and affected targets")
    assert "steps.context.outputs.base" in review_step
    assert "steps.context.outputs.base" in release_step
    assert "steps.context.outputs.base" in compute_step
    assert "steps.context.outputs.diff_head" in compute_step

    # Downstream typescript & python jobs both verify actual HEAD on workflow_dispatch.
    for jname in ("typescript", "python"):
        verify_step = _step_by_name(text, jname, "Verify checkout identity")
        assert "needs.select.outputs.base_sha" in verify_step
        assert "needs.select.outputs.target_sha" in verify_step
        assert "git rev-parse HEAD" in step_run(verify_step)


# --- executable behavioral regression tests ---------------------------------


def test_context_resolver_accepts_valid_dispatch_pr_and_push_events(tmp_path: Path) -> None:
    text = WORKFLOW.read_text(encoding="utf-8")
    ctx_script = _extract_bash_script(
        _step_by_name(text, "governance", "Resolve and verify checkout context")
    )
    diff_script = _extract_bash_script(
        _step_by_name(text, "governance", "Diff whitespace and conflict-marker check")
    )
    ts_verify_script = _extract_bash_script(
        _step_by_name(text, "typescript", "Verify checkout identity")
    )

    fx = _fixture_repo_with_origin(tmp_path)
    work = fx["work"]
    assert isinstance(work, Path)
    main_v1 = str(fx["main_v1"])
    main_v2 = str(fx["main_v2"])
    feature_sha = str(fx["feature_sha"])
    pr_merge_sha = str(fx["pr_merge_sha"])

    # 1. Valid workflow_dispatch on PR branch matching freshly observed live main
    _git(work, "checkout", "-q", "--detach", feature_sha)
    proc, outs = _run_step(
        ctx_script,
        work,
        tmp_path,
        {
            "EVENT_NAME": "workflow_dispatch",
            "GITHUB_REF": "refs/heads/feat/pr-check",
            "GITHUB_REF_TYPE": "branch",
            "GITHUB_SHA": feature_sha,
            "DISPATCH_BASE_SHA": main_v2,
            "JOB_LABEL": "governance",
        },
    )
    assert proc.returncode == 0, (proc.stdout, proc.stderr)
    assert outs == {"base": main_v2, "target": feature_sha, "diff_head": feature_sha}
    assert f"event_sha={feature_sha}" in proc.stdout
    assert f"actual_head={feature_sha}" in proc.stdout
    assert f"base={main_v2}" in proc.stdout

    diff_proc, _ = _run_step(
        diff_script,
        work,
        tmp_path,
        {
            "EVENT_NAME": "workflow_dispatch",
            "EVENT_BASE": outs["base"],
            "EVENT_TARGET": outs["target"],
        },
    )
    assert diff_proc.returncode == 0, (diff_proc.stdout, diff_proc.stderr)

    ts_proc, _ = _run_step(
        ts_verify_script,
        work,
        tmp_path,
        {
            "EVENT_NAME": "workflow_dispatch",
            "GITHUB_REF": "refs/heads/feat/pr-check",
            "GITHUB_SHA": feature_sha,
            "EVENT_BASE": outs["base"],
            "EVENT_TARGET": outs["target"],
        },
    )
    assert ts_proc.returncode == 0, (ts_proc.stdout, ts_proc.stderr)

    # 2. Valid workflow_dispatch on main itself (target == live main, base == prior ancestor)
    _git(work, "checkout", "-q", "--detach", main_v2)
    proc_m, outs_m = _run_step(
        ctx_script,
        work,
        tmp_path,
        {
            "EVENT_NAME": "workflow_dispatch",
            "GITHUB_REF": "refs/heads/main",
            "GITHUB_REF_TYPE": "branch",
            "GITHUB_SHA": main_v2,
            "DISPATCH_BASE_SHA": main_v1,
            "JOB_LABEL": "governance",
        },
    )
    assert proc_m.returncode == 0, (proc_m.stdout, proc_m.stderr)
    assert outs_m == {"base": main_v1, "target": main_v2, "diff_head": main_v2}

    # 3. Valid pull_request on simulated 2-parent merge commit (unchanged PR path)
    _git(work, "checkout", "-q", "--detach", pr_merge_sha)
    proc_pr, outs_pr = _run_step(
        ctx_script,
        work,
        tmp_path,
        {
            "EVENT_NAME": "pull_request",
            "GITHUB_REF": "refs/pull/131/merge",
            "GITHUB_REF_TYPE": "branch",
            "GITHUB_SHA": pr_merge_sha,
            "PR_BASE_SHA": main_v2,
            "PR_HEAD_SHA": feature_sha,
            "JOB_LABEL": "governance",
        },
    )
    assert proc_pr.returncode == 0, (proc_pr.stdout, proc_pr.stderr)
    assert outs_pr == {"base": main_v2, "target": pr_merge_sha, "diff_head": feature_sha}
    pr_diff, _ = _run_step(
        diff_script,
        work,
        tmp_path,
        {
            "EVENT_NAME": "pull_request",
            "EVENT_BASE": outs_pr["base"],
            "EVENT_TARGET": outs_pr["target"],
        },
    )
    assert pr_diff.returncode == 0, (pr_diff.stdout, pr_diff.stderr)

    # 4. Valid push on main (normal before SHA and zero-base initial/force-push sentinel)
    _git(work, "checkout", "-q", "--detach", main_v2)
    for before in (main_v1, "0" * 40):
        proc_p, outs_p = _run_step(
            ctx_script,
            work,
            tmp_path,
            {
                "EVENT_NAME": "push",
                "GITHUB_REF": "refs/heads/main",
                "GITHUB_REF_TYPE": "branch",
                "GITHUB_SHA": main_v2,
                "PUSH_BEFORE_SHA": before,
                "JOB_LABEL": "governance",
            },
        )
        assert proc_p.returncode == 0, (proc_p.stdout, proc_p.stderr)
        assert outs_p == {"base": before, "target": main_v2, "diff_head": main_v2}
        push_diff, _ = _run_step(
            diff_script,
            work,
            tmp_path,
            {
                "EVENT_NAME": "push",
                "EVENT_BASE": before,
                "EVENT_TARGET": main_v2,
            },
        )
        assert push_diff.returncode == 0, (push_diff.stdout, push_diff.stderr)


@pytest.mark.parametrize(
    ("case_name", "env_patch"),
    [
        ("tag ref_type", {"GITHUB_REF": "refs/tags/v1.0.0", "GITHUB_REF_TYPE": "tag"}),
        ("tag ref without ref_type", {"GITHUB_REF": "refs/tags/v1.0.0", "GITHUB_REF_TYPE": ""}),
        ("missing base_sha", {"DISPATCH_BASE_SHA": ""}),
        ("zero base_sha", {"DISPATCH_BASE_SHA": "0" * 40}),
        ("short malformed base_sha", {"DISPATCH_BASE_SHA": "9aad260b"}),
        ("uppercase malformed base_sha", {"DISPATCH_BASE_SHA": "A" * 40}),
        ("symbolic ref base_sha", {"DISPATCH_BASE_SHA": "HEAD~1"}),
        ("shell-metachar base_sha", {"DISPATCH_BASE_SHA": "$(id)"}),
        ("unavailable base_sha", {"DISPATCH_BASE_SHA": "a" * 40}),
    ],
)
def test_context_resolver_refuses_invalid_dispatch_inputs(
    tmp_path: Path, case_name: str, env_patch: dict[str, str]
) -> None:
    text = WORKFLOW.read_text(encoding="utf-8")
    ctx_script = _extract_bash_script(
        _step_by_name(text, "governance", "Resolve and verify checkout context")
    )
    fx = _fixture_repo_with_origin(tmp_path)
    work = fx["work"]
    assert isinstance(work, Path)
    base_env = {
        "EVENT_NAME": "workflow_dispatch",
        "GITHUB_REF": "refs/heads/feat/pr-check",
        "GITHUB_REF_TYPE": "branch",
        "GITHUB_SHA": str(fx["feature_sha"]),
        "DISPATCH_BASE_SHA": str(fx["main_v2"]),
        "JOB_LABEL": "governance",
        **env_patch,
    }
    proc, _ = _run_step(ctx_script, work, tmp_path, base_env)
    assert proc.returncode != 0, f"{case_name} unexpectedly passed: {proc.stdout}"


def test_context_resolver_refuses_whitespace_stale_non_ancestor_and_head_drift(
    tmp_path: Path,
) -> None:
    text = WORKFLOW.read_text(encoding="utf-8")
    ctx_script = _extract_bash_script(
        _step_by_name(text, "governance", "Resolve and verify checkout context")
    )
    diff_script = _extract_bash_script(
        _step_by_name(text, "governance", "Diff whitespace and conflict-marker check")
    )
    compute_script = _extract_bash_script(
        _step_by_name(text, "select", "Compute changed files and affected targets")
    )
    ts_verify_script = _extract_bash_script(
        _step_by_name(text, "typescript", "Verify checkout identity")
    )

    fx = _fixture_repo_with_origin(tmp_path)
    work = fx["work"]
    assert isinstance(work, Path)
    main_v0 = str(fx["main_v0"])
    main_v1 = str(fx["main_v1"])
    main_v2 = str(fx["main_v2"])
    feature_sha = str(fx["feature_sha"])
    diverged_sha = str(fx["diverged_sha"])
    bad_ws_sha = str(fx["bad_ws_sha"])

    base_env = {
        "EVENT_NAME": "workflow_dispatch",
        "GITHUB_REF": "refs/heads/feat/pr-check",
        "GITHUB_REF_TYPE": "branch",
        "GITHUB_SHA": feature_sha,
        "DISPATCH_BASE_SHA": main_v2,
        "JOB_LABEL": "governance",
    }

    # 1. Trailing newline or surrounding spaces in base_sha
    for bad_ws in (f"{main_v2}\n", f" {main_v2}", f"{main_v2} "):
        proc_bad, _ = _run_step(
            ctx_script, work, tmp_path, {**base_env, "DISPATCH_BASE_SHA": bad_ws}
        )
        assert proc_bad.returncode != 0 and "40-hex" in proc_bad.stdout

    # 2. Stale base_sha (main_v1 is an ancestor, but live origin/main is main_v2)
    proc_stale, _ = _run_step(
        ctx_script, work, tmp_path, {**base_env, "DISPATCH_BASE_SHA": main_v1}
    )
    assert proc_stale.returncode != 0 and "stale vs live main" in proc_stale.stdout

    # 3. Non-ancestor base_sha (diverged branch commit)
    proc_non_anc, _ = _run_step(
        ctx_script, work, tmp_path, {**base_env, "DISPATCH_BASE_SHA": diverged_sha}
    )
    assert proc_non_anc.returncode != 0 and "not an ancestor" in proc_non_anc.stdout

    # 4. Empty range (base_sha == dispatch SHA)
    proc_eq, _ = _run_step(
        ctx_script, work, tmp_path, {**base_env, "DISPATCH_BASE_SHA": feature_sha}
    )
    assert proc_eq.returncode != 0 and "empty range refused" in proc_eq.stdout

    # 5. Stale main dispatch (refs/heads/main at main_v1 with ancestor main_v0 vs live main_v2)
    _git(work, "checkout", "-q", "--detach", main_v1)
    proc_stale_main, _ = _run_step(
        ctx_script,
        work,
        tmp_path,
        {
            **base_env,
            "GITHUB_REF": "refs/heads/main",
            "GITHUB_SHA": main_v1,
            "DISPATCH_BASE_SHA": main_v0,
        },
    )
    assert proc_stale_main.returncode != 0 and "stale vs live main" in proc_stale_main.stdout

    # 6. Actual HEAD != dispatch event SHA (checked in resolver AND downstream jobs)
    _git(work, "checkout", "-q", "--detach", main_v2)
    proc_head_drift, _ = _run_step(ctx_script, work, tmp_path, base_env)
    assert proc_head_drift.returncode != 0 and "actual HEAD" in proc_head_drift.stdout

    ts_drift, _ = _run_step(
        ts_verify_script,
        work,
        tmp_path,
        {
            "EVENT_NAME": "workflow_dispatch",
            "GITHUB_REF": "refs/heads/feat/pr-check",
            "GITHUB_SHA": feature_sha,
            "EVENT_BASE": main_v2,
            "EVENT_TARGET": feature_sha,
        },
    )
    assert ts_drift.returncode != 0 and "actual HEAD" in ts_drift.stdout

    # 7. Select compute refuses unavailable base on workflow_dispatch (never falls back)
    _git(work, "checkout", "-q", "--detach", feature_sha)
    proc_sel_bad, _ = _run_step(
        compute_script,
        work,
        tmp_path,
        {
            "EVENT_NAME": "workflow_dispatch",
            "BASE_SHA": "a" * 40,
            "HEAD_SHA": feature_sha,
        },
    )
    assert proc_sel_bad.returncode != 0
    assert "unavailable for workflow_dispatch" in proc_sel_bad.stdout

    # 8. Diff check catches trailing whitespace on workflow_dispatch
    _git(work, "checkout", "-q", "--detach", bad_ws_sha)
    ws_proc, _ = _run_step(
        diff_script,
        work,
        tmp_path,
        {
            "EVENT_NAME": "workflow_dispatch",
            "EVENT_BASE": main_v2,
            "EVENT_TARGET": bad_ws_sha,
        },
    )
    assert ws_proc.returncode != 0

    # 9. Missing live origin/main fails closed
    _git(work, "checkout", "-q", "--detach", feature_sha)
    _git(work, "remote", "set-url", "origin", str(tmp_path / "does-not-exist.git"))
    proc_no_origin, _ = _run_step(ctx_script, work, tmp_path, base_env)
    assert proc_no_origin.returncode != 0 and "failed to query live origin" in proc_no_origin.stdout
