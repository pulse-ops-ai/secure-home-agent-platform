"""Regression tests for GitHub Native Merge Queue (`merge_group`) compatibility.

Verifies:
1. `.github/workflows/checks.yml` triggers on `merge_group: types: [checks_requested]`,
   uses collision-free non-cancelling concurrency for `merge_group`, preserves
   all 5 GitHub Actions required check names, keeps SHA-pinned actions and
   least-privilege permissions, avoids untrusted `${{ }}` shell interpolation,
   and propagates matrix shard failures through the aggregate gate.
2. `scripts/resolve-ci-refs.mjs` resolves single and stacked `merge_group`
   commits accurately in real Git repositories (including fetching a missing
   `base_sha` from `origin`), feeds exact baselines to `affected-targets.mjs`,
   `check-openspec-review-history.mjs`, and `check-release-history.mjs`, fails
   closed on missing/invalid/unreachable/vacuous `merge_group` refs, and
   preserves `pull_request`, `push`, and `workflow_dispatch` semantics.
3. Security-boundary `repository_dispatch` workflows never acquire `merge_group`.
4. The importable replacement ruleset JSON and operator runbook match the
   verified repository contract (including CodeQL Default Setup via native
   `code_scanning` ruleset protection instead of deadlocking on `57789`).
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from pathlib import Path
from typing import Any

import pytest

from workflow_model import governance_jobs, has_condition, job_sections, step_run, workflow_steps

REPO_ROOT = Path(__file__).resolve().parents[1]
CHECKS_WORKFLOW = REPO_ROOT / ".github" / "workflows" / "checks.yml"
REVIEW_BOUNDARY = REPO_ROOT / ".github" / "workflows" / "review-boundary.yml"
MAINTENANCE_BOUNDARY = REPO_ROOT / ".github" / "workflows" / "toolchain-maintenance-boundary.yml"
RESOLVE_REFS = REPO_ROOT / "scripts" / "resolve-ci-refs.mjs"
AFFECTED_SCRIPT = REPO_ROOT / "scripts" / "affected-targets.mjs"
RELEASE_HISTORY = REPO_ROOT / "scripts" / "check-release-history.mjs"
REVIEW_HISTORY = REPO_ROOT / "scripts" / "check-openspec-review-history.mjs"
RULESET_JSON = REPO_ROOT / "docs" / "operations" / "github-main-merge-queue-ruleset.json"
RUNBOOK_MD = REPO_ROOT / "docs" / "operations" / "github-merge-queue.md"
OPS_INDEX = REPO_ROOT / "docs" / "operations" / "INDEX.md"

EXPECTED_ACTIONS_CHECKS = {
    "repository governance",
    "affected-target calculation",
    "select affected targets",
    "typescript targets",
    "python inference target",
}


def _git_env(home: Path) -> dict[str, str]:
    return {
        "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
        "HOME": str(home),
        "GIT_CONFIG_NOSYSTEM": "1",
        "GIT_CONFIG_GLOBAL": os.devnull,
        "GIT_AUTHOR_NAME": "Merge Queue Test",
        "GIT_AUTHOR_EMAIL": "mq-test@example.invalid",
        "GIT_COMMITTER_NAME": "Merge Queue Test",
        "GIT_COMMITTER_EMAIL": "mq-test@example.invalid",
    }


def _git(repo: Path, *args: str) -> str:
    return subprocess.run(
        ["git", *args],
        cwd=repo,
        check=True,
        capture_output=True,
        text=True,
        env=_git_env(repo),
    ).stdout.strip()


def _write(repo: Path, rel: str, content: str) -> None:
    target = repo / rel
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(content, encoding="utf-8")


def _commit(repo: Path, message: str) -> str:
    _git(repo, "add", "-A")
    _git(repo, "commit", "-q", "--allow-empty", "-m", message)
    return _git(repo, "rev-parse", "HEAD")


def _run_resolver(
    repo: Path,
    *args: str,
    env_extra: dict[str, str] | None = None,
) -> subprocess.CompletedProcess[str]:
    env = _git_env(repo)
    if env_extra:
        env.update(env_extra)
    return subprocess.run(
        ["node", str(RESOLVE_REFS), "--root", str(repo), *args],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        check=False,
        env=env,
    )


def _registry(releases: list[dict[str, Any]]) -> str:
    return json.dumps({"version": 1, "releases": releases}, indent=2) + "\n"


def _release_record(
    family: str = "architecture-default",
    version: str = "1.0.0",
    digest: str = "sha256:" + "a" * 64,
    state: str = "Released",
) -> dict[str, Any]:
    return {
        "familyId": family,
        "version": version,
        "manifestPath": f"knowledge/releases/{family}@{version}.manifest",
        "releaseDigest": digest,
        "releaseReview": {
            "policy": "knowledge-set-release-review-v1",
            "by": "human:test-owner",
            "at": "2026-08-22T15:48:52Z",
            "releaseDigest": digest,
        },
        "state": state,
    }


def _build_stacked_merge_queue_repo(tmp_path: Path) -> tuple[Path, str, str, str]:
    """Create a real Git repo modelling main -> mq-1 (entry #1) -> mq-2 (entry #2).

    - main: initial state carrying release A and review round 1
    - mq-1: entry #1 modifies apps/web/src/index.ts and deprecates release A
    - mq-2: entry #2 (stacked on mq-1) modifies python worker and appends review round 2
    """
    repo = tmp_path / "stacked-mq"
    (repo / "knowledge").mkdir(parents=True)
    _git(repo, "init", "-q", "-b", "main")
    shutil.copy(REPO_ROOT / "knowledge" / "catalog.json", repo / "knowledge" / "catalog.json")
    _write(repo, "knowledge/set-releases.json", _registry([_release_record(state="Released")]))
    _write(repo, "apps/web/src/index.ts", "export const v = 1\n")
    _write(
        repo,
        "services/workers/python-inference/src/secure_home_python_inference/__init__.py",
        '"""v1"""\n',
    )
    _write(repo, "openspec/changes/demo/proposal.md", "# Demo\n")
    _write(repo, "openspec/changes/demo/preimplementation-review.md", "# Review epoch 1\n")
    main_sha = _commit(repo, "main base")

    # Entry #1: synthetic merge-group commit on top of main.
    _git(repo, "checkout", "-q", "-b", "gh-readonly-queue/main/pr-1-entry1")
    _write(repo, "apps/web/src/index.ts", "export const v = 2\n")
    _write(repo, "knowledge/set-releases.json", _registry([_release_record(state="Deprecated")]))
    mq1_sha = _commit(repo, "merge group entry 1 (main + PR #1)")

    # Entry #2: stacked on top of mq-1 (parent is mq-1, NOT main).
    _git(repo, "checkout", "-q", "-b", "gh-readonly-queue/main/pr-2-entry2")
    _write(
        repo,
        "services/workers/python-inference/src/secure_home_python_inference/__init__.py",
        '"""v2"""\n',
    )
    # Valid admission transition for review round 1 (archived from preimplementation-review.md,
    # while starting epoch 2 in preimplementation-review.md so git diff -M sees status A).
    _write(repo, "openspec/changes/demo/reviews/001-abc123def456.md", "# Review epoch 1\n")
    _write(repo, "openspec/changes/demo/preimplementation-review.md", "# Review epoch 2 draft\n")
    mq2_sha = _commit(repo, "merge group entry 2 (mq-1 + PR #2)")

    return repo, main_sha, mq1_sha, mq2_sha


# ── 1. Workflow structure, triggers, concurrency, and security ───────────────


def test_checks_workflow_enables_merge_group_and_preserves_triggers() -> None:
    text = CHECKS_WORKFLOW.read_text(encoding="utf-8")
    on_block = text.split("\non:\n", 1)[1].split("\npermissions:\n", 1)[0]

    assert "  pull_request:" in on_block
    assert "  merge_group:\n    types: [checks_requested]" in on_block
    assert "  push:\n    branches: [main]" in on_block
    assert "  workflow_dispatch:" in on_block


def test_checks_workflow_concurrency_isolates_and_never_cancels_merge_group() -> None:
    text = CHECKS_WORKFLOW.read_text(encoding="utf-8")
    concurrency_block = text.split("\nconcurrency:\n", 1)[1].split("\nenv:\n", 1)[0]

    assert "github.event.merge_group.head_sha" in concurrency_block
    assert "github.event.pull_request.number" in concurrency_block
    assert "github.run_id" in concurrency_block
    assert "cancel-in-progress: ${{ github.event_name == 'pull_request' }}" in concurrency_block


def test_checks_workflow_preserves_required_check_names_and_unconditional_gates() -> None:
    text = CHECKS_WORKFLOW.read_text(encoding="utf-8")
    sections = job_sections(text)

    names: set[str] = set()
    for job_id, section in sections.items():
        match = re.search(r"^    name:\s*(.+?)\s*$", section, re.MULTILINE)
        assert match is not None, f"job {job_id} missing name"
        names.add(match.group(1))
        # No required job may be gated on `github.event_name == 'pull_request'`.
        for line in section.splitlines():
            if line.startswith("    if:"):
                assert "pull_request" not in line, f"job {job_id} skips merge_group: {line}"

    assert names >= EXPECTED_ACTIONS_CHECKS, (
        f"missing required check names: {sorted(EXPECTED_ACTIONS_CHECKS - names)}"
    )

    gov = governance_jobs(text)
    assert set(gov) == {"governance", "classifier"}
    for job_id, section in gov.items():
        assert not has_condition(section), f"governance job {job_id} must stay unconditional"

    # Aggregate completeness gate fails if any shard fails/skips/cancels.
    gate = sections["classifier-complete"]
    assert "needs: classifier" in gate
    assert "if: always()" in gate
    assert 'if [ "$RESULT" != "success" ]; then' in gate


def test_checks_workflow_uses_sha_pinned_actions_least_privilege_and_safe_env_passing() -> None:
    text = CHECKS_WORKFLOW.read_text(encoding="utf-8")

    # Least-privilege top-level permissions: read-only contents, no write.
    perms = text.split("\npermissions:\n", 1)[1].split("\n# ", 1)[0]
    assert "contents: read" in perms
    assert "write" not in perms

    # Every third-party action is pinned to a full 40-hex commit SHA.
    uses_lines = re.findall(r"^\s*-?\s*uses:\s*([^\s#]+)", text, re.MULTILINE)
    assert uses_lines, "expected third-party action references"
    for ref in uses_lines:
        assert re.match(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+@[0-9a-f]{40}$", ref), (
            f"action is not pinned to a 40-hex commit SHA: {ref}"
        )

    # Event-dependent steps in governance and select must not interpolate
    # `${{ github.event... }}` directly into shell commands.
    for job in ("governance", "select"):
        for step in workflow_steps(text, job):
            run = step_run(step)
            assert "${{ github.event" not in run, (
                f"untrusted event interpolation in {job} run block:\n{run}"
            )
            assert "${{ github.sha" not in run, (
                f"github.sha interpolated in {job} run block:\n{run}"
            )


def test_security_boundary_workflows_never_add_merge_group() -> None:
    for workflow_path in (REVIEW_BOUNDARY, MAINTENANCE_BOUNDARY):
        text = workflow_path.read_text(encoding="utf-8")
        on_block = text.split("\non:\n", 1)[1].split("\npermissions:\n", 1)[0]
        assert "repository_dispatch:" in on_block
        assert "merge_group" not in on_block, (
            f"{workflow_path.name} is a default-branch repository_dispatch trust boundary "
            "and must never trigger on merge_group"
        )


# ── 2. Real Git single & stacked merge_group resolution and gate wiring ──────


def test_single_queued_merge_group_entry_selects_targets_and_checks_history(
    tmp_path: Path,
) -> None:
    repo, main_sha, mq1_sha, _ = _build_stacked_merge_queue_repo(tmp_path)
    _git(repo, "checkout", "-q", mq1_sha)

    gh_out = tmp_path / "gh_output.txt"
    res = _run_resolver(
        repo,
        "--mode",
        "select",
        "--json",
        "--github-output",
        str(gh_out),
        env_extra={
            "EVENT_NAME": "merge_group",
            "MERGE_GROUP_BASE_SHA": main_sha,
            "MERGE_GROUP_HEAD_SHA": mq1_sha,
            "COMMIT_SHA": mq1_sha,
        },
    )
    assert res.returncode == 0, res.stderr
    payload = json.loads(res.stdout)
    assert payload == {
        "eventName": "merge_group",
        "base": main_sha,
        "head": mq1_sha,
        "fallbackAll": False,
    }
    output_lines = dict(line.split("=", 1) for line in gh_out.read_text().splitlines())
    assert output_lines == {"base": main_sha, "head": mq1_sha, "fallback_all": "false"}

    # Diff main..mq1 sees apps/web and knowledge/set-releases.json, NOT python-inference.
    changed = _git(repo, "diff", "--name-only", main_sha, mq1_sha)
    affected_run = subprocess.run(
        ["node", str(AFFECTED_SCRIPT), "--stdin"],
        cwd=REPO_ROOT,
        input=changed,
        capture_output=True,
        text=True,
        check=True,
    )
    affected = json.loads(affected_run.stdout)
    assert affected["typescript"] == ["@secure-home/web"]
    assert affected["python"] is False

    # Downstream two-revision governance gates pass cleanly with base=main_sha.
    rel_run = subprocess.run(
        ["node", str(RELEASE_HISTORY), "--root", str(repo)],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        check=False,
        env={**_git_env(repo), "RELEASE_HISTORY_BASE": main_sha},
    )
    assert rel_run.returncode == 0, rel_run.stdout + rel_run.stderr

    rev_run = subprocess.run(
        ["node", str(REVIEW_HISTORY), "--root", str(repo)],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        check=False,
        env={**_git_env(repo), "REVIEW_HISTORY_BASE": main_sha},
    )
    assert rev_run.returncode == 0, rev_run.stdout + rev_run.stderr


def test_stacked_merge_group_entry_uses_preceding_queue_commit_not_main(
    tmp_path: Path,
) -> None:
    repo, main_sha, mq1_sha, mq2_sha = _build_stacked_merge_queue_repo(tmp_path)
    _git(repo, "checkout", "-q", mq2_sha)

    res = _run_resolver(
        repo,
        "--mode",
        "select",
        "--json",
        env_extra={
            "EVENT_NAME": "merge_group",
            "MERGE_GROUP_BASE_SHA": mq1_sha,
            "MERGE_GROUP_HEAD_SHA": mq2_sha,
            "COMMIT_SHA": mq2_sha,
        },
    )
    assert res.returncode == 0, res.stderr
    payload = json.loads(res.stdout)
    assert payload["base"] == mq1_sha
    assert payload["base"] != main_sha
    assert payload["head"] == mq2_sha
    assert payload["fallbackAll"] is False

    # Diff mq1..mq2 selects ONLY Python + review round, NOT entry #1's apps/web edit.
    changed = _git(repo, "diff", "--name-only", mq1_sha, mq2_sha)
    affected_run = subprocess.run(
        ["node", str(AFFECTED_SCRIPT), "--stdin"],
        cwd=REPO_ROOT,
        input=changed,
        capture_output=True,
        text=True,
        check=True,
    )
    affected = json.loads(affected_run.stdout)
    assert affected["typescript"] == []
    assert affected["python"] is True

    # Review history & release history gates pass over mq1..mq2.
    rev_run = subprocess.run(
        ["node", str(REVIEW_HISTORY), "--root", str(repo)],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        check=False,
        env={**_git_env(repo), "REVIEW_HISTORY_BASE": mq1_sha},
    )
    assert rev_run.returncode == 0, rev_run.stdout + rev_run.stderr
    assert "1 added" in rev_run.stdout

    # Now mutate entry #2 illegally (reverse Deprecated -> Released relative to mq-1)
    # and prove RELEASE_HISTORY_BASE=mq1_sha catches the violation!
    _write(repo, "knowledge/set-releases.json", _registry([_release_record(state="Released")]))
    _commit(repo, "illegal reverse transition in entry 2")
    bad_rel = subprocess.run(
        ["node", str(RELEASE_HISTORY), "--root", str(repo)],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        check=False,
        env={**_git_env(repo), "RELEASE_HISTORY_BASE": mq1_sha},
    )
    assert bad_rel.returncode == 1
    assert "not a governed transition" in bad_rel.stderr


def test_merge_group_fetches_missing_base_sha_from_remote(tmp_path: Path) -> None:
    """When base_sha is missing in a shallow clone, --fetch retrieves it from origin."""
    origin = tmp_path / "origin.git"
    origin.mkdir()
    _git(origin, "init", "--bare", "-q", "-b", "main")

    seed = tmp_path / "seed"
    seed.mkdir()
    _git(seed, "init", "-q", "-b", "main")
    _git(seed, "remote", "add", "origin", str(origin))
    _write(seed, "README.md", "v1\n")
    base_sha = _commit(seed, "base")
    _write(seed, "README.md", "v2\n")
    head_sha = _commit(seed, "mq commit")
    _git(seed, "push", "-q", "origin", "main")
    # Also allow fetching by SHA via a ref (standard for GitHub server-side objects).
    _git(seed, "push", "-q", "origin", f"{base_sha}:refs/heads/mq-base")

    shallow = tmp_path / "shallow"
    subprocess.run(
        ["git", "clone", "-q", "--depth=1", f"file://{origin}", str(shallow)],
        check=True,
        capture_output=True,
        text=True,
        env=_git_env(tmp_path),
    )
    # Confirm base_sha is genuinely absent in the depth-1 clone before --fetch.
    probe = subprocess.run(
        ["git", "cat-file", "-e", f"{base_sha}^{{commit}}"],
        cwd=shallow,
        capture_output=True,
        check=False,
        env=_git_env(shallow),
    )
    assert probe.returncode != 0, "fixture must start without base_sha locally"

    # Without --fetch: fails closed!
    no_fetch = _run_resolver(
        shallow,
        "--mode",
        "select",
        env_extra={
            "EVENT_NAME": "merge_group",
            "MERGE_GROUP_BASE_SHA": base_sha,
            "MERGE_GROUP_HEAD_SHA": head_sha,
            "COMMIT_SHA": head_sha,
        },
    )
    assert no_fetch.returncode == 1
    assert "not reachable" in no_fetch.stderr

    # With --fetch: fetches base_sha from origin and succeeds!
    with_fetch = _run_resolver(
        shallow,
        "--mode",
        "select",
        "--fetch",
        "--json",
        env_extra={
            "EVENT_NAME": "merge_group",
            "MERGE_GROUP_BASE_SHA": base_sha,
            "MERGE_GROUP_HEAD_SHA": head_sha,
            "COMMIT_SHA": head_sha,
        },
    )
    assert with_fetch.returncode == 0, with_fetch.stderr
    assert json.loads(with_fetch.stdout)["base"] == base_sha


@pytest.mark.parametrize("mode", ["history", "select"])
@pytest.mark.parametrize(
    ("label", "overrides", "expected_error"),
    [
        ("missing base_sha", {"MERGE_GROUP_BASE_SHA": ""}, "valid non-zero merge_group.base_sha"),
        (
            "all-zero base_sha",
            {"MERGE_GROUP_BASE_SHA": "0" * 40},
            "valid non-zero merge_group.base_sha",
        ),
        (
            "malformed base_sha",
            {"MERGE_GROUP_BASE_SHA": "HEAD~1"},
            "valid non-zero merge_group.base_sha",
        ),
        (
            "unreachable base_sha",
            {"MERGE_GROUP_BASE_SHA": "deadbeef" * 5},
            "not reachable",
        ),
        (
            "missing head_sha",
            {"MERGE_GROUP_HEAD_SHA": "", "COMMIT_SHA": ""},
            "valid non-zero merge_group.head_sha",
        ),
        (
            "mismatched head_sha vs github.sha",
            {"COMMIT_SHA": "1" * 40},
            "disagrees with github.sha",
        ),
    ],
)
def test_merge_group_fails_closed_on_invalid_or_unreachable_refs(
    tmp_path: Path,
    mode: str,
    label: str,
    overrides: dict[str, str],
    expected_error: str,
) -> None:
    repo, main_sha, mq1_sha, _ = _build_stacked_merge_queue_repo(tmp_path)
    env = {
        "EVENT_NAME": "merge_group",
        "MERGE_GROUP_BASE_SHA": main_sha,
        "MERGE_GROUP_HEAD_SHA": mq1_sha,
        "COMMIT_SHA": mq1_sha,
    }
    env.update(overrides)

    res = _run_resolver(repo, "--mode", mode, "--fetch", env_extra=env)
    assert res.returncode == 1, f"{label} ({mode}) unexpectedly passed: {res.stdout}"
    assert expected_error in res.stderr, res.stderr


def test_merge_group_refuses_identical_base_and_head(tmp_path: Path) -> None:
    repo, _, mq1_sha, _ = _build_stacked_merge_queue_repo(tmp_path)
    for mode in ("history", "select"):
        res = _run_resolver(
            repo,
            "--mode",
            mode,
            env_extra={
                "EVENT_NAME": "merge_group",
                "MERGE_GROUP_BASE_SHA": mq1_sha,
                "MERGE_GROUP_HEAD_SHA": mq1_sha,
                "COMMIT_SHA": mq1_sha,
            },
        )
        assert res.returncode == 1
        assert "identical" in res.stderr


# ── 3. Preserved pull_request, push, and workflow_dispatch semantics ─────────


def test_pull_request_push_and_workflow_dispatch_semantics_are_preserved(
    tmp_path: Path,
) -> None:
    repo, main_sha, mq1_sha, _ = _build_stacked_merge_queue_repo(tmp_path)

    # pull_request: exact PR base & head.
    pr = _run_resolver(
        repo,
        "--mode",
        "select",
        "--json",
        env_extra={
            "EVENT_NAME": "pull_request",
            "PR_BASE_SHA": main_sha,
            "PR_HEAD_SHA": mq1_sha,
            "COMMIT_SHA": mq1_sha,
        },
    )
    assert pr.returncode == 0, pr.stderr
    assert json.loads(pr.stdout) == {
        "eventName": "pull_request",
        "base": main_sha,
        "head": mq1_sha,
        "fallbackAll": False,
    }

    # push (normal): before -> sha.
    push_ok = _run_resolver(
        repo,
        "--mode",
        "history",
        "--json",
        env_extra={
            "EVENT_NAME": "push",
            "PUSH_BEFORE": main_sha,
            "COMMIT_SHA": mq1_sha,
        },
    )
    assert push_ok.returncode == 0, push_ok.stderr
    assert json.loads(push_ok.stdout)["base"] == main_sha

    # push (first push / all-zeros sentinel): empty base in history, fallback_all in select.
    push_zero_hist = _run_resolver(
        repo,
        "--mode",
        "history",
        "--json",
        env_extra={
            "EVENT_NAME": "push",
            "PUSH_BEFORE": "0" * 40,
            "COMMIT_SHA": mq1_sha,
        },
    )
    assert push_zero_hist.returncode == 0
    assert json.loads(push_zero_hist.stdout)["base"] == ""

    push_zero_sel = _run_resolver(
        repo,
        "--mode",
        "select",
        "--json",
        env_extra={
            "EVENT_NAME": "push",
            "PUSH_BEFORE": "0" * 40,
            "COMMIT_SHA": mq1_sha,
        },
    )
    assert push_zero_sel.returncode == 0
    assert json.loads(push_zero_sel.stdout)["fallbackAll"] is True

    # workflow_dispatch: empty base in history, fallback_all in select.
    dispatch_sel = _run_resolver(
        repo,
        "--mode",
        "select",
        "--json",
        env_extra={"EVENT_NAME": "workflow_dispatch", "COMMIT_SHA": mq1_sha},
    )
    assert dispatch_sel.returncode == 0
    assert json.loads(dispatch_sel.stdout)["fallbackAll"] is True


def test_changing_resolve_ci_refs_fans_out_to_all_targets() -> None:
    """Any edit to the CI ref resolver must validate every TypeScript and Python target."""
    res = subprocess.run(
        ["node", str(AFFECTED_SCRIPT), "scripts/resolve-ci-refs.mjs"],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        check=True,
    )
    affected = json.loads(res.stdout)
    assert len(affected["typescript"]) >= 14
    assert affected["python"] is True


# ── 4. Importable ruleset JSON and operator runbook contract ─────────────────


def test_importable_merge_queue_ruleset_json_matches_repository_contract() -> None:
    ruleset: dict[str, Any] = json.loads(RULESET_JSON.read_text(encoding="utf-8"))

    # Clean importable schema (no read-only API response metadata).
    assert set(ruleset.keys()) == {
        "name",
        "target",
        "enforcement",
        "bypass_actors",
        "conditions",
        "rules",
    }
    assert ruleset["target"] == "branch"
    assert ruleset["enforcement"] == "active"
    assert ruleset["bypass_actors"] == []
    assert ruleset["conditions"] == {"ref_name": {"exclude": [], "include": ["refs/heads/main"]}}

    rules_by_type = {rule["type"]: rule for rule in ruleset["rules"]}
    assert set(rules_by_type) == {
        "deletion",
        "non_fast_forward",
        "pull_request",
        "merge_queue",
        "required_status_checks",
        "code_scanning",
    }

    pr_params = rules_by_type["pull_request"]["parameters"]
    assert pr_params["allowed_merge_methods"] == ["merge"]
    assert pr_params["required_review_thread_resolution"] is True
    assert pr_params["require_extra_approval_for_unattributed_changes"] is True
    assert pr_params["required_approving_review_count"] == 0

    mq_params = rules_by_type["merge_queue"]["parameters"]
    assert mq_params["merge_method"] == "MERGE"
    assert mq_params["grouping_strategy"] == "ALLGREEN"
    assert 45 <= mq_params["check_response_timeout_minutes"] <= 90
    assert 1 <= mq_params["max_entries_to_build"] <= 5
    assert 1 <= mq_params["min_entries_to_merge"] <= mq_params["max_entries_to_merge"]

    rsc_params = rules_by_type["required_status_checks"]["parameters"]
    assert rsc_params["do_not_enforce_on_create"] is False
    checks = {
        (entry["context"], entry["integration_id"])
        for entry in rsc_params["required_status_checks"]
    }
    assert checks == {(name, 15368) for name in EXPECTED_ACTIONS_CHECKS}
    # CodeQL (57789) must NOT be in required_status_checks because github-advanced-security
    # does not emit it on merge_group commits; it is enforced via `code_scanning` instead.
    assert all(entry["integration_id"] != 57789 for entry in rsc_params["required_status_checks"])

    cs_tools = rules_by_type["code_scanning"]["parameters"]["code_scanning_tools"]
    assert len(cs_tools) == 1
    assert cs_tools[0]["tool"] == "CodeQL"
    assert cs_tools[0]["alerts_threshold"] in {"errors", "errors_and_warnings", "all"}
    assert cs_tools[0]["security_alerts_threshold"] in {
        "critical",
        "high_or_higher",
        "medium_or_higher",
        "all",
    }


def test_operator_runbook_is_indexed_and_covers_codeql_pr131_and_rollback() -> None:
    assert RUNBOOK_MD.is_file()
    assert "(github-merge-queue.md)" in OPS_INDEX.read_text(encoding="utf-8")

    text = RUNBOOK_MD.read_text(encoding="utf-8")
    for required_topic in (
        "30743817",
        "57789",
        "code_scanning",
        "Default Setup",
        "Dependabot",
        "ALLGREEN",
        "#131",
        "activationBaseCommit",
        "MAN-G02",
        "Task 8.8",
        "Rollback Procedure",
        "github-main-merge-queue-ruleset.json",
    ):
        assert required_topic in text, f"runbook missing required topic: {required_topic!r}"

    # B1 regression guard: PUT /rulesets/<id> replaces the full ruleset payload,
    # so the runbook must never prescribe a partial `-X PUT ... -f enforcement=`
    # command and must use read-modify-write pipelines preserving all fields.
    assert not re.search(
        r"gh\s+api\s+-X\s+PUT\s+\S*/rulesets/\S+[\s\\]*-f\s+enforcement=",
        text,
    ), "runbook must not recommend partial PUT -f enforcement= against /rulesets/"
    assert "bypass_actors, conditions, rules" in text
    assert "max_entries_to_build: 0" not in text
