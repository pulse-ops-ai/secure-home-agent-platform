"""PR-1 conformance tests for the offline governance-state checker.

The tests intentionally invoke the shipped Node entry point for every
current-state refusal. Python only prepares isolated temporary fixture trees
and checks the reported contract; it does not reimplement the model.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import zlib
from collections import Counter
from collections.abc import Callable
from pathlib import Path
from typing import Any, cast

import pytest

REPOSITORY_ROOT = Path(__file__).resolve().parents[1]
CHECKER = REPOSITORY_ROOT / "scripts/check-governance-state.mjs"
FIXTURE_ROOT = REPOSITORY_ROOT / "tests/fixtures/governance/current"


@pytest.fixture(scope="module", autouse=True)
def historical_objects() -> None:
    subprocess.run(
        [
            "node",
            str(REPOSITORY_ROOT / "tests/fixtures/governance/genesis/objects.mjs"),
            str(REPOSITORY_ROOT),
        ],
        check=True,
        capture_output=True,
        text=True,
    )


def copy_fixture(tmp_path: Path) -> Path:
    root = tmp_path / "fixture"
    shutil.copytree(FIXTURE_ROOT, root)
    return root


def canonicalize(root: Path, path: str = "state.json") -> str:
    result = subprocess.run(
        [
            "node",
            str(CHECKER),
            "--root",
            str(root),
            "--state",
            path,
            "--canonical",
        ],
        cwd=REPOSITORY_ROOT,
        check=True,
        capture_output=True,
        text=True,
    )
    return result.stdout


def write_state(root: Path, state: dict[str, Any], path: str = "state.json") -> None:
    target = root / path
    target.write_text(json.dumps(state, indent=2) + "\n", encoding="utf-8")
    target.write_text(canonicalize(root, path), encoding="utf-8")


def load_state(root: Path, path: str = "state.json") -> dict[str, Any]:
    return cast(dict[str, Any], json.loads((root / path).read_text(encoding="utf-8")))


def run_checker(
    root: Path, path: str = "state.json", *, raw: str | None = None
) -> tuple[subprocess.CompletedProcess[str], dict[str, Any]]:
    target = root / path
    if raw is not None:
        target.write_text(raw, encoding="utf-8")
    result = subprocess.run(
        [
            "node",
            str(CHECKER),
            "--root",
            str(root),
            "--state",
            path,
            "--json",
        ],
        cwd=REPOSITORY_ROOT,
        capture_output=True,
        text=True,
    )
    return result, json.loads(result.stdout)


def assert_refused(
    root: Path, *codes: str, path: str = "state.json", raw: str | None = None
) -> dict[str, Any]:
    result, payload = run_checker(root, path, raw=raw)
    assert result.returncode != 0, result.stderr
    reported = {problem["code"] for problem in payload["problems"]}
    assert set(codes) <= reported, (payload, result.stderr)
    return payload


def assert_valid(root: Path, path: str = "state.json") -> dict[str, Any]:
    result, payload = run_checker(root, path)
    assert result.returncode == 0, (payload, result.stderr)
    assert payload["ok"] is True
    return payload


def add_landing(
    state: dict[str, Any],
    *,
    landing_id: str,
    requires: list[str],
    kind: str = "implementation-landing",
) -> dict[str, Any]:
    landing = {
        "id": landing_id,
        "kind": kind,
        "requires": requires,
        "authorityAnchor": {
            "type": "github-issue",
            "repository": "pulse-ops-ai/secure-home-agent-platform",
            "number": 56,
        },
        "replaces": None,
        "replacement": None,
        "delivery": {
            "lifecycle": "Planned",
            "completionPolicy": (
                "reviewed-spike-evidence-v1" if kind == "spike-landing" else "reviewed-delivery-v1"
            ),
            "completion": None,
            "withdrawal": None,
        },
    }
    state["landings"].append(landing)
    return landing


def bind_acceptance_digest(
    root: Path, state: dict[str, Any], index: int, path: str = "state.json"
) -> dict[str, Any]:
    digest_script = """
import fs from 'node:fs'
import { acceptanceDigest } from './scripts/governance/model/index.mjs'
const state = JSON.parse(fs.readFileSync(0, 'utf8'))
const index = Number(process.env.ADR_INDEX)
state.adrs[index].acceptance.transitionDigest = acceptanceDigest(state, state.adrs[index])
process.stdout.write(JSON.stringify(state))
"""
    updated = subprocess.run(
        ["node", "--input-type=module", "-e", digest_script],
        cwd=REPOSITORY_ROOT,
        input=json.dumps(state),
        capture_output=True,
        text=True,
        check=True,
        env={**os.environ, "ADR_INDEX": str(index)},
    )
    updated_state = cast(dict[str, Any], json.loads(updated.stdout))
    write_state(root, updated_state, path)
    return updated_state


def accepted_state(root: Path, question_ids: list[str]) -> dict[str, Any]:
    """Build a valid accepted fixture using the model's exported digest.

    The production checker still performs the validation. This helper only
    obtains the non-self-referential digest needed to make a positive fixture.
    """

    state = load_state(root)
    adr = state["adrs"][0]
    document = root / adr["path"]
    relationship_header = (
        "- **Closes:** "
        + ", ".join(
            f"[{question_id}](unresolved.md#{question_id.lower()})" for question_id in question_ids
        )
        if question_ids
        else "- **Closes:** no unresolved decision"
    )
    document.write_text(
        document.read_text(encoding="utf-8").replace("Proposed", "Accepted", 1)
        + "\n- **Accepted:** 2026-08-30\n- **Decider:** @owner\n"
        + f"\n{relationship_header}\n",
        encoding="utf-8",
    )
    adr["lifecycle"] = "Accepted"
    adr["resolves"] = question_ids
    adr["acceptance"] = {
        "transitionDigest": "0" * 64,
        "contentDigest": hashlib.sha256(document.read_bytes()).hexdigest(),
        "reviewedIdentity": {
            "class": "external-git-commit",
            "value": "1" * 40,
        },
        "actor": "@owner",
        "decisionDate": "2026-08-30",
        "outcome": "accepted",
        "authority": {
            "type": "github-issue",
            "repository": "pulse-ops-ai/secure-home-agent-platform",
            "number": 106,
        },
    }
    write_state(root, state)

    return bind_acceptance_digest(root, state, 0)


def replacement_state(root: Path) -> dict[str, Any]:
    state = load_state(root)
    old = state["landings"][0]
    replacement = {
        "id": "runner/L8-v2",
        "kind": old["kind"],
        "requires": [],
        "authorityAnchor": old["authorityAnchor"],
        "replaces": old["id"],
        "replacement": {
            "digest": "0" * 64,
            "attestation": {
                "digest": "0" * 64,
                "actor": "@owner",
                "at": "2026-08-30T12:00:00Z",
                "outcome": "replaced",
                "authority": {
                    "type": "github-issue",
                    "repository": "pulse-ops-ai/secure-home-agent-platform",
                    "number": 106,
                },
            },
        },
        "delivery": {
            "lifecycle": "Planned",
            "completionPolicy": "reviewed-delivery-v1",
            "completion": None,
            "withdrawal": None,
        },
    }
    state["landings"].append(replacement)
    write_state(root, state)
    return state


def bind_replacement_digest(root: Path, state: dict[str, Any]) -> dict[str, Any]:
    digest_script = """
import fs from 'node:fs'
import { replacementDigest } from './scripts/governance/model/index.mjs'
const state = JSON.parse(fs.readFileSync(0, 'utf8'))
const oldNode = state.landings.find((node) => node.id === 'runner/L8')
const newNode = state.landings.find((node) => node.id === 'runner/L8-v2')
const digest = replacementDigest(oldNode, newNode)
newNode.replacement.digest = digest
newNode.replacement.attestation.digest = digest
process.stdout.write(JSON.stringify(state))
"""
    updated = subprocess.run(
        ["node", "--input-type=module", "-e", digest_script],
        cwd=REPOSITORY_ROOT,
        input=json.dumps(state),
        capture_output=True,
        text=True,
        check=True,
    )
    updated_state = cast(dict[str, Any], json.loads(updated.stdout))
    write_state(root, updated_state)
    return updated_state


def bind_all_replacement_digests(root: Path, state: dict[str, Any]) -> dict[str, Any]:
    digest_script = """
import fs from 'node:fs'
import { replacementDigest } from './scripts/governance/model/index.mjs'
const state = JSON.parse(fs.readFileSync(0, 'utf8'))
const nodes = [...state.gates, ...state.landings]
for (const node of nodes) {
  if (node.replaces === null) continue
  const oldNode = nodes.find((candidate) => candidate.id === node.replaces)
  const digest = replacementDigest(oldNode, node)
  node.replacement.digest = digest
  node.replacement.attestation.digest = digest
}
process.stdout.write(JSON.stringify(state))
"""
    updated = subprocess.run(
        ["node", "--input-type=module", "-e", digest_script],
        cwd=REPOSITORY_ROOT,
        input=json.dumps(state),
        capture_output=True,
        text=True,
        check=True,
    )
    updated_state = cast(dict[str, Any], json.loads(updated.stdout))
    write_state(root, updated_state)
    return updated_state


def bind_completion_digest(
    root: Path, state: dict[str, Any], path: str = "state.json"
) -> dict[str, Any]:
    digest_script = """
import fs from 'node:fs'
import { completionDigest } from './scripts/governance/model/index.mjs'
const state = JSON.parse(fs.readFileSync(0, 'utf8'))
const landing = state.landings[0]
const completion = landing.delivery.completion
const digest = completionDigest(landing, completion)
completion.digest = digest
completion.attestation.digest = digest
process.stdout.write(JSON.stringify(state))
"""
    updated = subprocess.run(
        ["node", "--input-type=module", "-e", digest_script],
        cwd=REPOSITORY_ROOT,
        input=json.dumps(state),
        capture_output=True,
        text=True,
        check=True,
    )
    updated_state = cast(dict[str, Any], json.loads(updated.stdout))
    write_state(root, updated_state, path)
    return updated_state


def bind_withdrawal_digest(
    root: Path, state: dict[str, Any], path: str = "state.json"
) -> dict[str, Any]:
    digest_script = """
import fs from 'node:fs'
import { withdrawalDigest } from './scripts/governance/model/index.mjs'
const state = JSON.parse(fs.readFileSync(0, 'utf8'))
const landing = state.landings[0]
const withdrawal = landing.delivery.withdrawal
const digest = withdrawalDigest(landing, withdrawal)
withdrawal.digest = digest
withdrawal.attestation.digest = digest
process.stdout.write(JSON.stringify(state))
"""
    updated = subprocess.run(
        ["node", "--input-type=module", "-e", digest_script],
        cwd=REPOSITORY_ROOT,
        input=json.dumps(state),
        capture_output=True,
        text=True,
        check=True,
    )
    updated_state = cast(dict[str, Any], json.loads(updated.stdout))
    write_state(root, updated_state, path)
    return updated_state


# ── a real archived OpenSpec package, in a real Git repository ───────────────
#
# `reviewed-delivery-v1` binds a whole child change and two provenance
# identities, and the model answers with repository OBSERVATIONS: root presence,
# scoped trees, exact member bytes, and reachability from current history. None
# of that can be faked with a JSON literal, so the fixture is a real repository
# with a real active-to-archive move.
#
# The move is byte-identical on purpose — that is what makes the review-time
# digests still equal the archived member digests, and it is what the content
# form rests on.

CHANGE_ID = "demo-change"
ARCHIVE_DATE = "2026-09-10"
ACTIVE_ROOT = f"openspec/changes/{CHANGE_ID}"
ARCHIVE_ROOT = f"openspec/changes/archive/{ARCHIVE_DATE}-{CHANGE_ID}"
REVIEW_FILE = "preimplementation-review.md"

#: The planning projection, plus members deliberately OUTSIDE it. The archive
#: legitimately carries more than the review read.
PLANNING_MEMBERS = [
    ".openspec.yaml",
    "proposal.md",
    "specs/alpha/spec.md",
    "specs/beta/spec.md",
    "design.md",
    "assurance.md",
    "tasks.md",
]
NON_PLANNING_MEMBERS = ["README.md", "reviews/1-aaaaaaaaaaaa.md"]

GIT_ENV = {
    "GIT_CONFIG_NOSYSTEM": "1",
    "GIT_CONFIG_GLOBAL": os.devnull,
    "GIT_AUTHOR_NAME": "t",
    "GIT_AUTHOR_EMAIL": "t@e",
    "GIT_COMMITTER_NAME": "t",
    "GIT_COMMITTER_EMAIL": "t@e",
}


def git(root: Path, *args: str) -> str:
    return subprocess.run(
        ["git", *args],
        cwd=root,
        check=True,
        capture_output=True,
        text=True,
        env={**GIT_ENV, "PATH": os.environ.get("PATH", "/usr/bin:/bin"), "HOME": str(root)},
    ).stdout.strip()


def review_block(artifacts: list[dict[str, str]], **overrides: Any) -> str:
    record: dict[str, Any] = {
        "contract": "preimplementation-review-v2",
        "schema": "governed-spec-driven-v2",
        "rubric": "governed-preimplementation-review-v1",
        "reviewed_commit": "a" * 40,
        "reviewed_base_commit": "b" * 40,
        "review_epoch": 1,
        "scope_id": "demo-scope",
        "reviewed_at": "2026-09-01T10:00:00Z",
        "reviewer": "An Independent Reviewer",
        "verdict": "ARCHITECTURE_ACCEPTED",
        "unresolved_p1_count": 0,
        "unassigned_p2_p3_count": 0,
        "invariant_set_changed": False,
        "authority_allocation_complete": True,
        "reviewed_artifacts": artifacts,
    }
    record.update(overrides)
    return (
        "# Review\n\n<!-- openspec-review-gate\n" + json.dumps(record, indent=2) + "\n-->\n\nbody\n"
    )


def observed_members(archive: Path) -> list[dict[str, str]]:
    """Digests read off disk, never asserted."""
    return sorted(
        (
            {
                "path": str(p.relative_to(archive)),
                "contentSha256": hashlib.sha256(p.read_bytes()).hexdigest(),
            }
            for p in archive.rglob("*")
            if p.is_file()
        ),
        key=lambda m: m["path"].encode("utf-8"),
    )


def build_archived_repository(
    root: Path,
    *,
    review_overrides: dict[str, Any] | None = None,
    manifest_paths: list[str] | None = None,
    corrupt_review_digest: bool = False,
) -> dict[str, Any]:
    """Active package committed, then moved to the archive."""
    git(root, "init", "-q", "-b", "main")
    git(root, "add", "-A")
    git(root, "commit", "-q", "--allow-empty", "-m", "fixture base")

    active = root / ACTIVE_ROOT
    for relative in [*PLANNING_MEMBERS, *NON_PLANNING_MEMBERS]:
        target = active / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(f"# {relative}\n\ncontent for {relative}\n", encoding="utf-8")

    declared = manifest_paths if manifest_paths is not None else PLANNING_MEMBERS
    artifacts = [
        {
            "path": relative,
            "sha256": (
                "0" * 64
                if corrupt_review_digest
                else hashlib.sha256((active / relative).read_bytes()).hexdigest()
            ),
        }
        for relative in declared
    ]
    (active / REVIEW_FILE).write_text(
        review_block(artifacts, **(review_overrides or {})), encoding="utf-8"
    )

    git(root, "add", "-A")
    git(root, "commit", "-qm", "reviewed active package")
    reviewed_commit = git(root, "rev-parse", "HEAD")

    (root / ARCHIVE_ROOT).parent.mkdir(parents=True, exist_ok=True)
    git(root, "mv", ACTIVE_ROOT, ARCHIVE_ROOT)
    git(root, "commit", "-qm", "archive the delivered change")

    return {
        "reviewedCommit": reviewed_commit,
        "archivedCommit": git(root, "rev-parse", "HEAD"),
        "members": observed_members(root / ARCHIVE_ROOT),
    }


def compute_bundle_digest(archived: dict[str, Any]) -> str:
    """Computed by the shipped model, not reimplemented here."""
    script = """
import { bundleSha256 } from './scripts/governance/model/archived-openspec.mjs'
let raw = ''
for await (const chunk of process.stdin) raw += chunk
process.stdout.write(bundleSha256(JSON.parse(raw)))
"""
    return subprocess.run(
        ["node", "--input-type=module", "-e", script],
        cwd=REPOSITORY_ROOT,
        input=json.dumps(archived),
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()


def archived_openspec(
    built: dict[str, Any], *, reviewed_form: str = "content", **overrides: Any
) -> dict[str, Any]:
    """The closed `archivedOpenSpec` object."""
    if reviewed_form == "content":
        digest = next(m["contentSha256"] for m in built["members"] if m["path"] == REVIEW_FILE)
        reviewed_identity = {
            "class": "content-sha256",
            "value": digest,
            "scope": [f"{ARCHIVE_ROOT}/{REVIEW_FILE}"],
        }
    else:
        reviewed_identity = {
            "class": "local-git-commit",
            "value": built["reviewedCommit"],
            "scope": [ACTIVE_ROOT],
        }

    archived = {
        "schemaVersion": 1,
        "contract": "archived-openspec-change-v1",
        "changeId": CHANGE_ID,
        "activeRoot": ACTIVE_ROOT,
        "archiveRoot": ARCHIVE_ROOT,
        "members": built["members"],
        "bundleSha256": "0" * 64,
        "reviewedIdentity": reviewed_identity,
        "archivedPackageIdentity": {
            "class": "local-git-commit",
            "value": built["archivedCommit"],
            "scope": [ARCHIVE_ROOT],
        },
    }
    archived.update(overrides)
    archived["bundleSha256"] = compute_bundle_digest(archived)
    return archived


def complete_state(
    root: Path,
    *,
    reviewed_form: str = "content",
    archived_overrides: dict[str, Any] | None = None,
    built: dict[str, Any] | None = None,
    path: str = "state.json",
    **build_kwargs: Any,
) -> dict[str, Any]:
    built = built if built is not None else build_archived_repository(root, **build_kwargs)
    state = load_state(root, path)
    landing = state["landings"][0]
    artifact_path = state["adrs"][0]["path"]
    artifact_digest = hashlib.sha256((root / artifact_path).read_bytes()).hexdigest()
    landing["delivery"]["lifecycle"] = "Complete"
    landing["delivery"]["completion"] = {
        "from": "Planned",
        "to": "Complete",
        "digest": "0" * 64,
        "evidence": {
            "policy": "reviewed-delivery-v1",
            "deliveredIdentity": {
                "class": "content-sha256",
                "value": artifact_digest,
                "scope": [artifact_path],
            },
            "archivedOpenSpec": archived_openspec(
                built, reviewed_form=reviewed_form, **(archived_overrides or {})
            ),
        },
        "attestation": {
            "digest": "0" * 64,
            "actor": "@owner",
            "at": "2026-08-30T12:00:00Z",
            "outcome": "completed",
            "authority": {
                "type": "github-issue",
                "repository": "pulse-ops-ai/secure-home-agent-platform",
                "number": 106,
            },
        },
    }
    write_state(root, state, path)
    return bind_completion_digest(root, state, path)


def withdrawn_state(root: Path, path: str = "state.json") -> dict[str, Any]:
    state = load_state(root, path)
    landing = state["landings"][0]
    artifact_path = state["adrs"][0]["path"]
    artifact_digest = hashlib.sha256((root / artifact_path).read_bytes()).hexdigest()
    landing["delivery"]["lifecycle"] = "Withdrawn"
    landing["delivery"]["withdrawal"] = {
        "from": "Planned",
        "to": "Withdrawn",
        "digest": "0" * 64,
        "evidence": {
            "type": "withdrawal",
            "decisionIdentity": {
                "class": "content-sha256",
                "value": artifact_digest,
                "scope": [artifact_path],
            },
        },
        "attestation": {
            "digest": "0" * 64,
            "actor": "@owner",
            "at": "2026-08-30T12:00:00Z",
            "outcome": "withdrawn",
            "authority": {
                "type": "github-issue",
                "repository": "pulse-ops-ai/secure-home-agent-platform",
                "number": 106,
            },
        },
    }
    write_state(root, state, path)
    return bind_withdrawal_digest(root, state, path)


# The spike evidence root is a REAL local commit.
#
# `mergedEvidenceIdentity` must be a `local-git-commit` covering the complete
# evidence-root scope, so the fixture commits the evidence root and reads the
# commit back rather than asserting a literal. A JSON hash would prove nothing,
# which is the whole point of the requirement.

SPIKE_ROOT = "docs/spikes/runner-spike"
SPIKE_MANIFEST = f"{SPIKE_ROOT}/MANIFEST.sha256"
SPIKE_FINDINGS = f"{SPIKE_ROOT}/findings.md"
SPIKE_NOTES = f"{SPIKE_ROOT}/notes/observations.md"


def build_spike_repository(root: Path) -> dict[str, Any]:
    """Commit the evidence root; report the merged commit and its real scope."""
    git(root, "init", "-q", "-b", "main")
    git(root, "add", "-A")
    git(root, "commit", "-qm", "fixture base")

    documents = {SPIKE_FINDINGS: "# Spike findings\n", SPIKE_NOTES: "observations\n"}
    for relative, text in documents.items():
        target = root / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8")
    (root / SPIKE_MANIFEST).write_text(
        "".join(
            f"{hashlib.sha256((root / r).read_bytes()).hexdigest()}  {r}\n"
            for r in sorted(documents)
        ),
        encoding="utf-8",
    )

    git(root, "add", "-A")
    git(root, "commit", "-qm", "merge spike evidence")
    return {
        "mergedCommit": git(root, "rev-parse", "HEAD"),
        # Every file actually under the evidence root, read off disk.
        "scope": sorted(
            str(path.relative_to(root)) for path in (root / SPIKE_ROOT).rglob("*") if path.is_file()
        ),
    }


def digest_of(root: Path, relative: str) -> str:
    return hashlib.sha256((root / relative).read_bytes()).hexdigest()


def spike_evidence(root: Path, built: dict[str, Any], **overrides: Any) -> dict[str, Any]:
    """The exact `reviewed-spike-evidence-v1` branch of the merged contract."""
    evidence: dict[str, Any] = {
        "policy": "reviewed-spike-evidence-v1",
        "openSpecApplicability": "not-applicable",
        "mergedEvidencePullRequest": {
            "type": "github-pull-request",
            "repository": "pulse-ops-ai/secure-home-agent-platform",
            "number": 73,
        },
        "mergedEvidenceIdentity": {
            "class": "local-git-commit",
            "value": built["mergedCommit"],
            "scope": built["scope"],
        },
        "evidenceRoot": SPIKE_ROOT,
        "evidenceManifestIdentity": {
            "class": "content-sha256",
            "value": digest_of(root, SPIKE_MANIFEST),
            "scope": [SPIKE_MANIFEST],
        },
        "findingsIdentity": {
            "class": "content-sha256",
            "value": digest_of(root, SPIKE_FINDINGS),
            "scope": [SPIKE_FINDINGS],
        },
    }
    evidence.update(overrides)
    return evidence


def spike_state(
    root: Path,
    *,
    built: dict[str, Any] | None = None,
    evidence: dict[str, Any] | None = None,
    **overrides: Any,
) -> dict[str, Any]:
    built = built if built is not None else build_spike_repository(root)
    state = load_state(root)
    landing = state["landings"][0]
    landing["kind"] = "spike-landing"
    landing["authorityAnchor"] = {
        "type": "github-issue",
        "repository": "pulse-ops-ai/secure-home-agent-platform",
        "number": 54,
    }
    landing["delivery"]["completionPolicy"] = "reviewed-spike-evidence-v1"
    landing["delivery"]["lifecycle"] = "Complete"
    landing["delivery"]["completion"] = {
        "from": "Planned",
        "to": "Complete",
        "digest": "0" * 64,
        "evidence": (
            evidence if evidence is not None else spike_evidence(root, built, **overrides)
        ),
        "attestation": {
            "digest": "0" * 64,
            "actor": "@owner",
            "at": "2026-08-30T12:00:00Z",
            "outcome": "completed",
            "authority": {
                "type": "github-issue",
                "repository": "pulse-ops-ai/secure-home-agent-platform",
                "number": 54,
            },
        },
    }
    write_state(root, state)
    return bind_completion_digest(root, state)


def completion_digest_of(landing: dict[str, Any]) -> str:
    """The shipped preimage, asked directly — no reimplementation here."""
    script = """
import { completionDigest } from './scripts/governance/model/index.mjs'
let raw = ''
for await (const chunk of process.stdin) raw += chunk
const landing = JSON.parse(raw)
process.stdout.write(completionDigest(landing, landing.delivery.completion))
"""
    return subprocess.run(
        ["node", "--input-type=module", "-e", script],
        cwd=REPOSITORY_ROOT,
        input=json.dumps(landing),
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()


def test_valid_fixture_derives_separate_readiness_axes(tmp_path: Path) -> None:
    root = copy_fixture(tmp_path)
    payload = assert_valid(root)
    assert assert_valid(root)["derived"] == payload["derived"]
    assert payload["derived"]["questions"]["U4"]["resolved"] is False
    assert payload["derived"]["gates"]["runner/GATE-U4"]["satisfied"] is False
    readiness = payload["derived"]["readiness"]["runner/L8"]
    assert readiness["state"] == "Ready"
    assert readiness["authorizationAssessment"] == "AUTHORIZATION_REQUIRES_EXTERNAL_VERIFICATION"


def test_missing_registry_is_not_an_empty_registry(tmp_path: Path) -> None:
    root = tmp_path / "empty"
    root.mkdir()
    assert_refused(root, "ADV-G23")


def test_duplicate_json_key_is_rejected_before_object_construction(tmp_path: Path) -> None:
    root = copy_fixture(tmp_path)
    assert_refused(
        root,
        "ADV-G01",
        raw='{"schemaVersion":1,"schemaVersion":1}',
    )


def test_unknown_field_and_noncanonical_bytes_are_rejected(tmp_path: Path) -> None:
    root = copy_fixture(tmp_path)
    state = load_state(root)
    state["questions"][0]["resolved"] = False
    write_state(root, state)
    assert_refused(root, "ADV-G02")

    root = copy_fixture(tmp_path / "noncanonical")
    assert_refused(root, "ADV-G03", raw=(root / "state.json").read_text() + "\n")


def test_unknown_collection_is_rejected_and_no_derived_answer_is_emitted(
    tmp_path: Path,
) -> None:
    root = copy_fixture(tmp_path)
    state = load_state(root)
    state["gates"][0]["unclassifiedCollection"] = []
    write_state(root, state)
    payload = assert_refused(root, "ADV-G02", "ADV-G39")
    assert "derived" not in payload


def test_invalid_calendar_and_typed_anchor_shapes_are_refused(tmp_path: Path) -> None:
    root = copy_fixture(tmp_path)
    state = load_state(root)
    state["adrs"][0]["proposedOn"] = "2026-02-30"
    write_state(root, state)
    assert_refused(root, "ADV-G02")

    root = copy_fixture(tmp_path / "anchor")
    state = load_state(root)
    del state["gates"][0]["authorityAnchor"]["repository"]
    write_state(root, state)
    assert_refused(root, "ADV-G12")


def test_v1_runner_node_identity_range_is_closed(tmp_path: Path) -> None:
    root = copy_fixture(tmp_path)
    state = load_state(root)
    state["landings"][0]["id"] = "runner/L1"
    write_state(root, state)
    assert_refused(root, "ADV-G12")

    root = copy_fixture(tmp_path / "gate")
    state = load_state(root)
    state["gates"][0]["id"] = "runner/GATE-U9"
    write_state(root, state)
    assert_refused(root, "ADV-G12")


def test_truncated_state_never_reads_as_empty(tmp_path: Path) -> None:
    root = copy_fixture(tmp_path)
    raw = (root / "state.json").read_text(encoding="utf-8")
    assert_refused(root, "ADV-G01", "ADV-G23", raw=raw[: len(raw) // 2])


def test_duplicate_members_dangling_and_bare_references_are_refused(tmp_path: Path) -> None:
    root = copy_fixture(tmp_path)
    state = load_state(root)
    state["gates"][0]["sources"].append(state["gates"][0]["sources"][0])
    write_state(root, state)
    assert_refused(root, "ADV-G38")

    root = copy_fixture(tmp_path / "dangling")
    state = load_state(root)
    state["landings"][0]["requires"] = ["runner/L99"]
    write_state(root, state)
    assert_refused(root, "ADV-G12")

    root = copy_fixture(tmp_path / "bare")
    state = load_state(root)
    state["landings"][0]["requires"] = ["L8"]
    write_state(root, state)
    assert_refused(root, "ADV-G12")


def test_sequence_and_completion_envelope_collections_reject_duplicates(
    tmp_path: Path,
) -> None:
    root = copy_fixture(tmp_path)
    state = load_state(root)
    state["gates"][0]["reviewedOrderingIntent"] = ["first", "first"]
    write_state(root, state)
    assert_refused(root, "ADV-G38")

    root = copy_fixture(tmp_path / "envelope")
    state = load_state(root)
    state["attestations"]["genesisCompletion"] = {
        "envelopeDigest": "0" * 64,
        "members": [
            {"landingId": "runner/L8", "digest": "1" * 64},
            {"landingId": "runner/L8", "digest": "2" * 64},
        ],
        "actor": "@owner",
        "at": "2026-08-30T12:00:00Z",
        "outcome": "attested",
        "authority": {
            "type": "github-issue",
            "repository": "pulse-ops-ai/secure-home-agent-platform",
            "number": 106,
        },
    }
    write_state(root, state)
    assert_refused(root, "ADV-G65")


def test_prerequisite_cycle_is_refused(tmp_path: Path) -> None:
    root = copy_fixture(tmp_path)
    state = load_state(root)
    add_landing(state, landing_id="runner/L9", requires=["runner/L10"])
    add_landing(state, landing_id="runner/L10", requires=["runner/L9"])
    write_state(root, state)
    assert_refused(root, "ADV-G10")


def test_proposed_resolver_and_unevaluable_predicate_do_not_satisfy_gate(
    tmp_path: Path,
) -> None:
    root = copy_fixture(tmp_path)
    state = load_state(root)
    state["adrs"][0]["resolves"] = ["U4"]
    document = root / state["adrs"][0]["path"]
    document.write_text(
        document.read_text(encoding="utf-8") + "\n- **Decides:** [U4](unresolved.md#u4)\n",
        encoding="utf-8",
    )
    write_state(root, state)
    payload = assert_valid(root)
    assert payload["derived"]["questions"]["U4"]["resolved"] is False

    root = copy_fixture(tmp_path / "predicate")
    state = load_state(root)
    state["gates"][0]["predicate"]["name"] = "always-true"
    write_state(root, state)
    assert_refused(root, "ADV-G09")


def test_relationship_header_must_mirror_registry(tmp_path: Path) -> None:
    root = copy_fixture(tmp_path)
    accepted_state(root, ["U4"])
    state = load_state(root)
    state["adrs"][0]["resolves"] = []
    write_state(root, state)
    assert_refused(root, "ADV-G14")


def test_two_current_accepted_resolvers_are_refused(tmp_path: Path) -> None:
    root = copy_fixture(tmp_path)
    state = accepted_state(root, ["U4"])
    second_document = root / "docs/decisions/ADR-0002.md"
    second_document.parent.mkdir(parents=True, exist_ok=True)
    second_document.write_text(
        "# ADR-0002: Second fixture\n\n- **Status:** Accepted\n"
        "- **Accepted:** 2026-08-30\n- **Decider:** @owner\n"
        "- **Closes:** [U4](../unresolved.md#u4)\n",
        encoding="utf-8",
    )
    second = {
        "id": "ADR-0002",
        "path": "docs/decisions/ADR-0002.md",
        "title": "Second fixture decision",
        "lifecycle": "Accepted",
        "proposedOn": "2026-08-30",
        "resolves": ["U4"],
        "supersedes": [],
        "acceptance": {
            "transitionDigest": "0" * 64,
            "contentDigest": hashlib.sha256(second_document.read_bytes()).hexdigest(),
            "reviewedIdentity": {
                "class": "external-git-commit",
                "value": "2" * 40,
            },
            "actor": "@owner",
            "outcome": "accepted",
            "decisionDate": "2026-08-30",
            "authority": {
                "type": "github-issue",
                "repository": "pulse-ops-ai/secure-home-agent-platform",
                "number": 106,
            },
        },
    }
    state["adrs"].append(second)
    state = bind_acceptance_digest(root, state, 0)
    state = bind_acceptance_digest(root, state, 1)
    # The resolver uniqueness refusal is independent of transition evidence.
    assert_refused(root, "ADV-G06")


def test_accepted_bytes_and_header_mirror_are_bound(tmp_path: Path) -> None:
    root = copy_fixture(tmp_path)
    accepted_state(root, ["U4"])
    document = root / load_state(root)["adrs"][0]["path"]
    document.write_text("# Fixture decision\n\n- **Status:** Accepted\nchanged\n", encoding="utf-8")
    assert_refused(root, "ADV-G04")

    root = copy_fixture(tmp_path / "header")
    state = accepted_state(root, ["U4"])
    document = root / state["adrs"][0]["path"]
    document.write_text(
        document.read_text(encoding="utf-8").replace("Accepted", "Proposed", 1),
        encoding="utf-8",
    )
    assert_refused(root, "ADV-G14")

    root = copy_fixture(tmp_path / "body-status")
    state = load_state(root)
    document = root / state["adrs"][0]["path"]
    document.write_text(
        "# Fixture decision\n\n---\n\n- **Status:** Proposed\n",
        encoding="utf-8",
    )
    assert_refused(root, "ADV-G14")


def test_convenience_resolution_fields_and_unknown_policy_are_refused(
    tmp_path: Path,
) -> None:
    root = copy_fixture(tmp_path)
    state = load_state(root)
    state["gates"][0]["satisfied"] = True
    state["landings"][0]["blockedOn"] = []
    write_state(root, state)
    assert_refused(root, "ADV-G02")

    root = copy_fixture(tmp_path / "policy")
    state = load_state(root)
    state["landings"][0]["delivery"]["completionPolicy"] = "legacy"
    write_state(root, state)
    assert_refused(root, "ADV-G15", "ADV-G30")


def test_completion_requires_policy_specific_scoped_evidence(tmp_path: Path) -> None:
    root = copy_fixture(tmp_path)
    state = load_state(root)
    state["landings"][0]["delivery"]["lifecycle"] = "Complete"
    state["landings"][0]["delivery"]["completion"] = {
        "from": "Planned",
        "to": "Complete",
        "digest": "0" * 64,
        "evidence": {
            "policy": "reviewed-delivery-v1",
            "deliveredIdentity": {
                "class": "external-git-commit",
                "value": "3" * 40,
            },
        },
        "attestation": {
            "digest": "0" * 64,
            "actor": "@owner",
            "at": "2026-08-30T12:00:00Z",
            "outcome": "completed",
            "authority": {
                "type": "github-issue",
                "repository": "pulse-ops-ai/secure-home-agent-platform",
                "number": 106,
            },
        },
    }
    write_state(root, state)
    assert_refused(root, "ADV-G26")


def test_valid_completion_binds_scope_and_separates_historical_authorization(
    tmp_path: Path,
) -> None:
    root = copy_fixture(tmp_path)
    state = complete_state(root)
    payload = assert_valid(root)
    assert payload["derived"]["readiness"]["runner/L8"]["state"] == "Ready"
    assert payload["derived"]["readiness"]["runner/L8"]["authorizationAssessment"] is None

    before = payload["digests"]
    state["landings"][0]["delivery"]["completion"]["attestation"]["actor"] = "@reviewer"
    write_state(root, state)
    after = assert_valid(root)["digests"]
    assert after == before

    root = copy_fixture(tmp_path / "evidence-binding")
    state = complete_state(root)
    # The discriminator is refused on its own terms; the evidence branch
    # short-circuits before the digest check, which is why only the shape
    # refusal is asserted here. The digest binding has its own case below.
    state["landings"][0]["delivery"]["completion"]["evidence"]["policy"] = "reviewed-delivery"
    write_state(root, state)
    assert_refused(root, "ADV-G30")

    root = copy_fixture(tmp_path / "digest-binding")
    state = complete_state(root)
    # A well-formed digest that is simply not the computed one, so nothing but
    # the preimage binding can refuse it.
    state["landings"][0]["delivery"]["completion"]["digest"] = "9" * 64
    write_state(root, state)
    assert_refused(root, "ADV-G19")

    root = copy_fixture(tmp_path / "opaque-delivery")
    state = complete_state(root)
    state["landings"][0]["delivery"]["completion"]["evidence"]["deliveredIdentity"] = {
        "class": "external-git-commit",
        "value": "7" * 40,
        "scope": [state["adrs"][0]["path"]],
    }
    write_state(root, state)
    assert_refused(root, "ADV-G33")


def test_acceptance_provenance_change_does_not_change_transition_identity(
    tmp_path: Path,
) -> None:
    root = copy_fixture(tmp_path)
    state = accepted_state(root, ["U4"])
    before = assert_valid(root)["digests"]
    state["adrs"][0]["acceptance"]["reviewedIdentity"]["value"] = "2" * 40
    write_state(root, state)
    after = assert_valid(root)["digests"]
    assert after == before


def test_spike_policy_requires_bound_evidence_and_no_retrospective_openspec(
    tmp_path: Path,
) -> None:
    root = copy_fixture(tmp_path)
    spike_state(root)
    assert_valid(root)

    # An arbitrary issue and merged PR, with none of the bound evidence.
    root = copy_fixture(tmp_path / "missing-evidence")
    built = build_spike_repository(root)
    spike_state(
        root,
        built=built,
        evidence={
            "policy": "reviewed-spike-evidence-v1",
            "openSpecApplicability": "not-applicable",
            "mergedEvidencePullRequest": {
                "type": "github-pull-request",
                "repository": "pulse-ops-ai/secure-home-agent-platform",
                "number": 73,
            },
        },
    )
    assert_refused(root, "ADV-G27")

    # A manufactured archive cannot stand in for the explicit applicability
    # fact; it is both a foreign field and its own named adversary.
    root = copy_fixture(tmp_path / "retrospective")
    built = build_spike_repository(root)
    spike_state(
        root,
        built=built,
        archivedOpenSpec={
            "path": SPIKE_FINDINGS,
            "contentDigest": digest_of(root, SPIKE_FINDINGS),
        },
    )
    assert_refused(root, "ADV-G28", "ADV-G02")


def test_withdrawal_is_typed_and_never_satisfies_prerequisites(tmp_path: Path) -> None:
    root = copy_fixture(tmp_path)
    state = load_state(root)
    state["landings"][0]["delivery"]["lifecycle"] = "Withdrawn"
    state["landings"][0]["delivery"]["withdrawal"] = {
        "from": "Planned",
        "to": "Withdrawn",
        "digest": "0" * 64,
        "evidence": {"type": "withdrawal"},
        "attestation": {
            "digest": "0" * 64,
            "actor": "@owner",
            "at": "2026-08-30T12:00:00Z",
            "outcome": "withdrawn",
            "authority": {
                "type": "github-issue",
                "repository": "pulse-ops-ai/secure-home-agent-platform",
                "number": 106,
            },
        },
    }
    write_state(root, state)
    assert_refused(root, "ADV-G67")

    root = copy_fixture(tmp_path / "withdrawn-valid")
    state = load_state(root)
    state["landings"][0]["delivery"]["lifecycle"] = "Withdrawn"
    state["landings"][0]["delivery"]["withdrawal"] = {
        "from": "Planned",
        "to": "Withdrawn",
        "digest": "0" * 64,
        "evidence": {
            "type": "withdrawal",
            "decisionIdentity": {
                "class": "content-sha256",
                "value": "4" * 64,
            },
        },
        "attestation": {
            "digest": "0" * 64,
            "actor": "@owner",
            "at": "2026-08-30T12:00:00Z",
            "outcome": "withdrawn",
            "authority": {
                "type": "github-issue",
                "repository": "pulse-ops-ai/secure-home-agent-platform",
                "number": 106,
            },
        },
    }
    write_state(root, state)
    # The zero digest is intentionally wrong; this exercises the preimage check.
    assert_refused(root, "ADV-G67")

    root = copy_fixture(tmp_path / "withdrawn-bound")
    withdrawn_state(root)
    payload = assert_valid(root)
    assert payload["derived"]["readiness"]["runner/L8"]["authorizationAssessment"] is None

    state = load_state(root)
    add_landing(state, landing_id="runner/L9", requires=["runner/L8"])
    write_state(root, state)
    payload = assert_valid(root)
    assert payload["derived"]["readiness"]["runner/L9"]["unsatisfied"] == ["runner/L8"]


def test_malformed_terminal_envelopes_fail_closed_without_crashing(
    tmp_path: Path,
) -> None:
    root = copy_fixture(tmp_path)
    state = load_state(root)
    state["landings"][0]["delivery"]["lifecycle"] = "Complete"
    state["landings"][0]["delivery"]["completion"] = {
        "from": "Planned",
        "to": "Complete",
        "digest": "0" * 64,
        "evidence": None,
        "attestation": None,
    }
    write_state(root, state)
    assert_refused(root, "ADV-G26")

    root = copy_fixture(tmp_path / "withdrawal")
    state = load_state(root)
    state["landings"][0]["delivery"]["lifecycle"] = "Withdrawn"
    state["landings"][0]["delivery"]["withdrawal"] = {
        "from": "Planned",
        "to": "Withdrawn",
        "digest": "0" * 64,
        "evidence": None,
        "attestation": None,
    }
    write_state(root, state)
    assert_refused(root, "ADV-G67")


def test_missing_local_commit_does_not_prove_completion(tmp_path: Path) -> None:
    root = copy_fixture(tmp_path)
    state = load_state(root)
    state["landings"][0]["delivery"]["lifecycle"] = "Complete"
    state["landings"][0]["delivery"]["completion"] = {
        "from": "Planned",
        "to": "Complete",
        "digest": "0" * 64,
        "evidence": {
            "policy": "reviewed-delivery-v1",
            "deliveredIdentity": {
                "class": "local-git-commit",
                "value": "5" * 40,
                "scope": [state["adrs"][0]["path"]],
            },
            "archivedOpenSpec": {
                "path": state["adrs"][0]["path"],
                "contentDigest": hashlib.sha256(
                    (root / state["adrs"][0]["path"]).read_bytes()
                ).hexdigest(),
            },
        },
        "attestation": {
            "digest": "0" * 64,
            "actor": "@owner",
            "at": "2026-08-30T12:00:00Z",
            "outcome": "completed",
            "authority": {
                "type": "github-issue",
                "repository": "pulse-ops-ai/secure-home-agent-platform",
                "number": 106,
            },
        },
    }
    write_state(root, state)
    assert_refused(root, "ADV-G33")


def test_malformed_top_level_collections_fail_without_derived_state(tmp_path: Path) -> None:
    root = copy_fixture(tmp_path)
    state = load_state(root)
    state["landings"] = {}
    write_state(root, state)
    payload = assert_refused(root, "ADV-G02")
    assert "derived" not in payload


def test_target_state_replacement_requires_digest_and_complete_closure(
    tmp_path: Path,
) -> None:
    root = copy_fixture(tmp_path)
    state = replacement_state(root)
    assert_refused(root, "ADV-G66")

    root = copy_fixture(tmp_path / "valid")
    state = replacement_state(root)
    state = bind_replacement_digest(root, state)
    assert_valid(root)

    root = copy_fixture(tmp_path / "dependent")
    state = replacement_state(root)
    add_landing(state, landing_id="runner/L9", requires=["runner/L8"])
    write_state(root, state)
    assert_refused(root, "ADV-G66")


def test_gate_replacement_digest_binds_source_references(tmp_path: Path) -> None:
    root = copy_fixture(tmp_path)
    state = load_state(root)
    old = state["gates"][0]
    replacement = json.loads(json.dumps(old))
    replacement["id"] = "runner/GATE-U4-v2"
    replacement["sources"] = ["adr.md#changed"]
    replacement["replaces"] = old["id"]
    replacement["replacement"] = {
        "digest": "0" * 64,
        "attestation": {
            "digest": "0" * 64,
            "actor": "@owner",
            "at": "2026-08-30T12:00:00Z",
            "outcome": "replaced",
            "authority": {
                "type": "github-issue",
                "repository": "pulse-ops-ai/secure-home-agent-platform",
                "number": 106,
            },
        },
    }
    state["gates"].append(replacement)
    write_state(root, state)
    assert_refused(root, "ADV-G66")


def test_transitive_replacement_closure_repoints_every_dependent(tmp_path: Path) -> None:
    root = copy_fixture(tmp_path)
    state = load_state(root)
    add_landing(state, landing_id="runner/L9", requires=["runner/L8"])
    add_landing(state, landing_id="runner/L10", requires=["runner/L9"])
    old_l8, old_l9, old_l10 = state["landings"]
    for old, replacement_id, requirements in [
        (old_l8, "runner/L8-v2", []),
        (old_l9, "runner/L9-v2", ["runner/L8-v2"]),
        (old_l10, "runner/L10-v2", ["runner/L9-v2"]),
    ]:
        replacement = json.loads(json.dumps(old))
        replacement["id"] = replacement_id
        replacement["requires"] = requirements
        replacement["replaces"] = old["id"]
        replacement["replacement"] = {
            "digest": "0" * 64,
            "attestation": {
                "digest": "0" * 64,
                "actor": "@owner",
                "at": "2026-08-30T12:00:00Z",
                "outcome": "replaced",
                "authority": {
                    "type": "github-issue",
                    "repository": "pulse-ops-ai/secure-home-agent-platform",
                    "number": 106,
                },
            },
        }
        state["landings"].append(replacement)
    state = bind_all_replacement_digests(root, state)
    payload = assert_valid(root)
    assert payload["derived"]["currentNodeIds"] == [
        "runner/GATE-U4",
        "runner/L10-v2",
        "runner/L8-v2",
        "runner/L9-v2",
    ]


def test_historical_references_and_three_node_chain_are_queryable(
    tmp_path: Path,
) -> None:
    root = copy_fixture(tmp_path)
    state = replacement_state(root)
    state = bind_replacement_digest(root, state)
    old = state["landings"][0]
    second = state["landings"][-1]
    third = {
        "id": "runner/L8-v3",
        "kind": "implementation-landing",
        "requires": [],
        "authorityAnchor": old["authorityAnchor"],
        "replaces": "runner/L8-v2",
        "replacement": {
            "digest": "0" * 64,
            "attestation": {
                "digest": "0" * 64,
                "actor": "@owner",
                "at": "2026-08-30T12:00:00Z",
                "outcome": "replaced",
                "authority": {
                    "type": "github-issue",
                    "repository": "pulse-ops-ai/secure-home-agent-platform",
                    "number": 106,
                },
            },
        },
        "delivery": {
            "lifecycle": "Planned",
            "completionPolicy": "reviewed-delivery-v1",
            "completion": None,
            "withdrawal": None,
        },
    }
    state["landings"].append(third)
    write_state(root, state)

    digest_script = """
import fs from 'node:fs'
import { replacementDigest } from './scripts/governance/model/index.mjs'
const state = JSON.parse(fs.readFileSync(0, 'utf8'))
const oldNode = state.landings.find((node) => node.id === 'runner/L8-v2')
const newNode = state.landings.find((node) => node.id === 'runner/L8-v3')
const digest = replacementDigest(oldNode, newNode)
newNode.replacement.digest = digest
newNode.replacement.attestation.digest = digest
process.stdout.write(JSON.stringify(state))
"""
    updated = subprocess.run(
        ["node", "--input-type=module", "-e", digest_script],
        cwd=REPOSITORY_ROOT,
        input=json.dumps(state),
        capture_output=True,
        text=True,
        check=True,
    )
    state = json.loads(updated.stdout)
    write_state(root, state)
    payload = assert_valid(root)
    assert payload["derived"]["currentNodeIds"] == ["runner/GATE-U4", "runner/L8-v3"]
    assert second["replaces"] == "runner/L8"
    assert state["landings"][0]["requires"] == []


def test_set_reordering_is_canonical_and_digest_sensitive_to_real_changes(
    tmp_path: Path,
) -> None:
    root = copy_fixture(tmp_path)
    state = load_state(root)
    state["gates"][0]["sources"] = [
        "adr.md#z",
        "adr.md#a",
    ]
    write_state(root, state)
    first = canonicalize(root)
    payload = assert_valid(root)

    state["gates"][0]["sources"].reverse()
    (root / "state.json").write_text(json.dumps(state, indent=2) + "\n", encoding="utf-8")
    second = canonicalize(root)
    assert first == second

    state["gates"][0]["sources"] = ["adr.md#changed"]
    write_state(root, state)
    changed = assert_valid(root)
    assert changed["digests"]["primitiveDigest"] != payload["digests"]["primitiveDigest"]


def test_attestation_envelope_is_excluded_from_primitive_digest(tmp_path: Path) -> None:
    root = copy_fixture(tmp_path)
    state = accepted_state(root, ["U4"])
    before = assert_valid(root)["digests"]
    state["adrs"][0]["acceptance"]["actor"] = "@different-owner"
    write_state(root, state)
    # Digest invariance is not permission to mutate governed evidence.
    assert_refused(root, "ADV-G99")
    result = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            "import {primitiveDigest, relationshipDigest} "
            "from './scripts/governance/model/index.mjs';"
            "import fs from 'node:fs'; const s=JSON.parse(fs.readFileSync(0,'utf8'));"
            "console.log(JSON.stringify({primitiveDigest:primitiveDigest(s),relationshipDigest:relationshipDigest(s)}))",
        ],
        cwd=REPOSITORY_ROOT,
        input=json.dumps(state),
        capture_output=True,
        text=True,
        check=True,
    )
    after = json.loads(result.stdout)
    assert after == before


def test_evidence_identity_scope_set_reordering_is_canonical(tmp_path: Path) -> None:
    root = copy_fixture(tmp_path)
    state = complete_state(root)
    before_canonical = canonicalize(root)
    before = assert_valid(root)
    evidence = state["landings"][0]["delivery"]["completion"]["evidence"]
    evidence["archivedOpenSpec"]["reviewedIdentity"]["scope"].reverse()
    (root / "state.json").write_text(json.dumps(state, indent=2) + "\n", encoding="utf-8")
    assert canonicalize(root) == before_canonical
    (root / "state.json").write_text(before_canonical, encoding="utf-8")
    after = assert_valid(root)
    assert after["digests"] == before["digests"]


def test_current_checker_owns_no_semantic_rule(tmp_path: Path) -> None:
    del tmp_path
    source = CHECKER.read_text(encoding="utf-8")
    assert "exactly-one-current-accepted-resolver" not in source
    assert "AUTHORIZATION_REQUIRES_EXTERNAL_VERIFICATION" not in source


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("title", "changed semantic input"),
        ("proposedOn", "2026-08-31"),
    ],
)
def test_primitive_preimage_changes_when_a_real_field_changes(
    tmp_path: Path, field: str, value: str
) -> None:
    root = copy_fixture(tmp_path)
    before = assert_valid(root)["digests"]["primitiveDigest"]
    state = load_state(root)
    state["adrs"][0][field] = value
    write_state(root, state)
    after = assert_valid(root)["digests"]["primitiveDigest"]
    assert after != before


# ── the archived OpenSpec identity: both reviewed forms ─────────────────────
#
# Every case below drives the shipped checker over a real Git repository. The
# model's answers come from repository observations — root presence, scoped
# trees, exact bytes, reachability — so none of this can be satisfied by a JSON
# literal that merely looks right.


def unreachable_commit(root: Path) -> str:
    """A real commit that exists and is reachable from nothing.

    Exactly the state `git fetch origin refs/pull/<n>/head` leaves behind: the
    object is in the store, no ref keeps it alive, and it can be pruned.
    """
    git(root, "checkout", "-q", "-b", "side")
    (root / "stray.txt").write_text("stray\n", encoding="utf-8")
    git(root, "add", "-A")
    git(root, "commit", "-qm", "unreachable work")
    stray = git(root, "rev-parse", "HEAD")
    git(root, "checkout", "-q", "main")
    git(root, "branch", "-qD", "side")
    return stray


def unreachable_commit_carrying_active_package(root: Path, built: dict[str, Any]) -> str:
    """An unreachable commit that would otherwise satisfy every stage rule.

    The point of the durability guard is that this commit is indistinguishable
    from a valid reviewed snapshot except for reachability: the active root is
    present, the archive root is absent, and the scoped tree matches the
    declared members exactly. Anything less and the mutation below would be
    refused by some other rule, proving nothing.
    """
    head = git(root, "rev-parse", "HEAD")
    reviewed = built["reviewedCommit"]
    git(root, "checkout", "-q", "-b", "side", reviewed)
    stray = git(root, "rev-parse", "HEAD")
    git(root, "checkout", "-q", "main")
    git(root, "branch", "-qD", "side")
    assert stray == reviewed, "the side branch must name the reviewed snapshot"
    # Rewrite main so the reviewed snapshot is no longer an ancestor, while the
    # archive it produced stays exactly as it is.
    git(root, "checkout", "-q", "--orphan", "detached")
    git(root, "add", "-A")
    git(root, "commit", "-qm", "re-rooted history without the reviewed snapshot")
    git(root, "branch", "-qM", "main")
    void = git(root, "rev-parse", "HEAD")
    assert void != head
    return stray


def test_a_content_backed_reviewed_identity_over_the_full_projection_is_accepted(
    tmp_path: Path,
) -> None:
    """The delivery shape a squash produces: the reviewed commit need not
    survive, and the accepted review record carries the whole-package claim."""
    root = copy_fixture(tmp_path)
    complete_state(root)
    payload = assert_valid(root)
    assert payload["derived"]["readiness"]["runner/L8"]["state"] == "Ready"


def test_a_commit_backed_reviewed_identity_reachable_from_head_is_accepted(
    tmp_path: Path,
) -> None:
    root = copy_fixture(tmp_path)
    complete_state(root, reviewed_form="commit")
    assert_valid(root)


def test_a_reviewed_commit_present_but_unreachable_is_refused(tmp_path: Path) -> None:
    """Object presence is not durability, and the checker must NOT silently
    downgrade the recorded form to the content one: the form is authored
    evidence, not a repair the checker performs."""
    root = copy_fixture(tmp_path)
    built = build_archived_repository(root)
    stray = unreachable_commit(root)

    complete_state(
        root,
        built=built,
        archived_overrides={
            "reviewedIdentity": {
                "class": "local-git-commit",
                "value": stray,
                "scope": [ACTIVE_ROOT],
            }
        },
    )
    payload = assert_refused(root, "ADV-G81")
    assert any("not reachable" in p["message"] for p in payload["problems"]), payload


def test_an_unreachable_archived_package_identity_is_refused(tmp_path: Path) -> None:
    root = copy_fixture(tmp_path)
    built = build_archived_repository(root)
    stray = unreachable_commit(root)

    complete_state(
        root,
        built=built,
        archived_overrides={
            "archivedPackageIdentity": {
                "class": "local-git-commit",
                "value": stray,
                "scope": [ARCHIVE_ROOT],
            }
        },
    )
    payload = assert_refused(root, "ADV-G81")
    assert any("not reachable" in p["message"] for p in payload["problems"]), payload


def test_an_external_git_commit_cannot_be_a_reviewed_identity(tmp_path: Path) -> None:
    root = copy_fixture(tmp_path)
    built = build_archived_repository(root)
    complete_state(
        root,
        built=built,
        archived_overrides={
            "reviewedIdentity": {
                "class": "external-git-commit",
                "value": "c" * 40,
                "scope": [ACTIVE_ROOT],
            }
        },
    )
    assert_refused(root, "ADV-G81")


@pytest.mark.parametrize(
    ("label", "overrides"),
    [
        ("closure-verdict", {"verdict": "FOCUSED_CLOSURE_REQUIRED"}),
        ("rejection-verdict", {"verdict": "ARCHITECTURE_REJECTED"}),
        ("unresolved-p1", {"unresolved_p1_count": 1}),
        ("unassigned-p2-p3", {"unassigned_p2_p3_count": 2}),
        ("authority-incomplete", {"authority_allocation_complete": False}),
        ("invariant-set-changed", {"invariant_set_changed": True}),
        ("old-contract-version", {"contract": "preimplementation-review-v1"}),
        ("wrong-schema", {"schema": "governed-spec-driven-v1"}),
        ("wrong-rubric", {"rubric": "something-else-v1"}),
        ("placeholder-reviewer", {"reviewer": "REPLACE_WITH_INDEPENDENT_REVIEWER"}),
        ("impossible-instant", {"reviewed_at": "2026-02-30T00:00:00Z"}),
        ("malformed-reviewed-commit", {"reviewed_commit": "not-a-commit"}),
        ("epoch-below-one", {"review_epoch": 0}),
    ],
)
def test_a_review_record_that_is_not_a_complete_acceptance_is_refused(
    tmp_path: Path, label: str, overrides: dict[str, Any]
) -> None:
    """Every declared digest still matches in each of these.

    Digest agreement proves the bytes are the ones the record names; it never
    converts a record that was not an acceptance into one.
    """
    root = copy_fixture(tmp_path / label)
    complete_state(root, review_overrides=overrides)
    payload = assert_refused(root, "ADV-G81")
    assert any(
        "not a complete accepting" in problem["message"] for problem in payload["problems"]
    ), (label, payload)


@pytest.mark.parametrize(
    ("label", "declared"),
    [
        ("single-member", [".openspec.yaml"]),
        ("missing-delta-spec", [p for p in PLANNING_MEMBERS if p != "specs/beta/spec.md"]),
        ("missing-tasks", [p for p in PLANNING_MEMBERS if p != "tasks.md"]),
        ("non-planning-member", [*PLANNING_MEMBERS, "README.md"]),
    ],
)
def test_an_incomplete_planning_manifest_is_refused(
    tmp_path: Path, label: str, declared: list[str]
) -> None:
    """Equality against the planning projection, not containment.

    Every digest these declare is correct. A subset rule would accept a record
    that read one file and call it a review of the package.
    """
    root = copy_fixture(tmp_path / label)
    complete_state(root, manifest_paths=declared)
    payload = assert_refused(root, "ADV-G81")
    assert any(
        "complete planning projection" in problem["message"] for problem in payload["problems"]
    ), (label, payload)


def test_archive_members_outside_the_planning_projection_are_accepted(tmp_path: Path) -> None:
    """The control for the rule above.

    The fixture archive carries a README and a historical review round the
    review never read. Requiring the manifest to name them would have failed the
    first real package.
    """
    root = copy_fixture(tmp_path)
    built = build_archived_repository(root)
    member_paths = {member["path"] for member in built["members"]}
    assert {"README.md", "reviews/1-aaaaaaaaaaaa.md", REVIEW_FILE} <= member_paths
    assert set(PLANNING_MEMBERS) < member_paths, "the projection must be a proper subset here"

    complete_state(root, built=built)
    assert_valid(root)


def test_a_reviewed_artifact_digest_mismatch_is_refused(tmp_path: Path) -> None:
    root = copy_fixture(tmp_path)
    complete_state(root, corrupt_review_digest=True)
    assert_refused(root, "ADV-G81")


def test_an_arbitrary_member_is_not_a_whole_package_reviewed_identity(tmp_path: Path) -> None:
    """A `content-sha256` over `proposal.md` is a valid digest of one file and
    carries no whole-package claim; the review record is what carries it."""
    root = copy_fixture(tmp_path)
    built = build_archived_repository(root)
    digest = next(m["contentSha256"] for m in built["members"] if m["path"] == "proposal.md")
    complete_state(
        root,
        built=built,
        archived_overrides={
            "reviewedIdentity": {
                "class": "content-sha256",
                "value": digest,
                "scope": [f"{ARCHIVE_ROOT}/proposal.md"],
            }
        },
    )
    assert_refused(root, "ADV-G81")


def test_a_correct_bundle_without_a_review_witness_is_refused(tmp_path: Path) -> None:
    """`bundleSha256` is computed at completion over the delivered package. It
    proves what was delivered, never that those bytes were reviewed."""
    root = copy_fixture(tmp_path)
    built = build_archived_repository(root)
    (root / ARCHIVE_ROOT / REVIEW_FILE).write_text(
        "# Review\n\nno gate block at all\n", encoding="utf-8"
    )
    git(root, "add", "-A")
    git(root, "commit", "-qm", "strip the review witness")

    complete_state(
        root,
        built={
            **built,
            "members": observed_members(root / ARCHIVE_ROOT),
            "archivedCommit": git(root, "rev-parse", "HEAD"),
        },
    )
    assert_refused(root, "ADV-G81")


def test_an_empty_member_set_is_refused(tmp_path: Path) -> None:
    """Non-vacuity. An empty membership is an unanswered question, not a package
    with nothing in it."""
    root = copy_fixture(tmp_path)
    built = build_archived_repository(root)
    complete_state(root, built=built, archived_overrides={"members": []})
    assert_refused(root, "ADV-G79")


def test_a_commit_stage_rule_against_a_content_identity_is_a_class_error() -> None:
    """Refused as a class error, not passed vacuously and not skipped silently.

    A rule that quietly stops applying and a rule that vacuously passes look
    identical from outside the checker; this makes them different.
    """
    script = """
import { assertStageRuleApplicable } from './scripts/governance/model/archived-openspec.mjs'
const content = { class: 'content-sha256', value: 'x', scope: ['a'] }
const commit = { class: 'local-git-commit', value: 'y', scope: ['a'] }
let refused = null
try {
  assertStageRuleApplicable(content, 'active-root presence')
} catch (error) {
  refused = error.code
}
const allowed = assertStageRuleApplicable(commit, 'active-root presence')
process.stdout.write(JSON.stringify({ refused, allowed }))
"""
    out = subprocess.run(
        ["node", "--input-type=module", "-e", script],
        cwd=REPOSITORY_ROOT,
        capture_output=True,
        text=True,
        check=True,
    ).stdout
    assert json.loads(out) == {"refused": "IDENTITY_CLASS_ERROR", "allowed": True}


@pytest.mark.parametrize(
    ("label", "body"),
    [
        ("all-unchecked", "- [ ] 1.1 one\n- [ ] 1.2 two\n"),
        ("all-checked", "- [x] 1.1 one\n- [x] 1.2 two\n"),
        ("partially-checked", "- [x] 1.1 one\n- [ ] 1.2 two\n"),
    ],
)
def test_planning_checkboxes_do_not_affect_completion(
    tmp_path: Path, label: str, body: str
) -> None:
    """Reviewed planning is immutable evidence; `delivery.lifecycle` plus its
    completion evidence is the mutable authority. The checkbox population is
    inside `bundleSha256` and is never read to derive completion."""
    root = copy_fixture(tmp_path / label)
    built = build_archived_repository(root)
    archive = root / ARCHIVE_ROOT

    (archive / "tasks.md").write_text(body, encoding="utf-8")
    # The bytes changed, so the member digest and the review-time digest are
    # re-derived. What must NOT change is the completion verdict.
    artifacts = [
        {"path": p, "sha256": hashlib.sha256((archive / p).read_bytes()).hexdigest()}
        for p in PLANNING_MEMBERS
    ]
    (archive / REVIEW_FILE).write_text(review_block(artifacts), encoding="utf-8")
    git(root, "add", "-A")
    git(root, "commit", "-qm", f"tasks.md: {label}")

    complete_state(
        root,
        built={
            **built,
            "members": observed_members(archive),
            "archivedCommit": git(root, "rev-parse", "HEAD"),
        },
    )
    payload = assert_valid(root)
    assert payload["derived"]["readiness"]["runner/L8"]["state"] == "Ready", label


# ── the shared review contract is shared in BEHAVIOUR, not in name ──────────


def test_the_governance_model_has_no_copy_of_the_review_contract() -> None:
    """A component that is imported while its rules are ALSO restated elsewhere
    passes every structural check and still leaves two authorities."""
    governance = REPOSITORY_ROOT / "scripts/governance"
    owned = {
        "preimplementation-review-v2",
        "governed-preimplementation-review-v1",
        "ARCHITECTURE_ACCEPTED",
        "unresolved_p1_count",
        "authority_allocation_complete",
        "invariant_set_changed",
    }
    offenders: list[str] = []
    for source in governance.rglob("*.mjs"):
        text = source.read_text(encoding="utf-8")
        for constant in owned:
            # A comment may name it; a string literal would be a second copy.
            if f'"{constant}"' in text or f"'{constant}'" in text:
                offenders.append(f"{source.relative_to(REPOSITORY_ROOT)}: {constant}")
    assert offenders == [], offenders


def test_one_acceptance_rule_change_moves_both_consumers(tmp_path: Path) -> None:
    """F12. The load-bearing proof that the owner is SHARED.

    One acceptance rule is weakened inside the shared component and BOTH REAL
    consumers must change their answer: the OpenSpec review gate CLI, and the
    governance checker reading a content-backed reviewed identity. A component
    that only one consumer actually reads is the same defect wearing a better
    name, and it passes every structural check.

    The rule chosen is the unresolved-P1 count, because it is owned ONLY by the
    shared component — the gate's prose checks have no equivalent, so a flip
    cannot come from anywhere else.
    """
    import test_openspec_review_gate as gate_tests

    # Consumer A: the review gate CLI, over a real planning repository.
    gate_repo = gate_tests._planning_repo(tmp_path / "gate")
    gate_tests._accept(gate_repo, gate_overrides={"unresolved_p1_count": 1})

    def ask_gate() -> tuple[int, str]:
        result = gate_tests._gate(gate_repo, "verify")
        return result.returncode, result.stdout + result.stderr

    # Consumer B: the governance checker, over a content-backed reviewed identity.
    state_root = copy_fixture(tmp_path / "governance")
    complete_state(state_root, review_overrides={"unresolved_p1_count": 1})

    def ask_governance() -> int:
        return run_checker(state_root)[0].returncode

    before_gate, before_gate_output = ask_gate()
    before_governance = ask_governance()

    contract = REPOSITORY_ROOT / "scripts/openspec-review-contract.mjs"
    original = contract.read_text(encoding="utf-8")
    anchor = "  if (gate.unresolved_p1_count !== 0) {"
    assert original.count(anchor) == 1
    mutated = original.replace(anchor, "  if (false) {", 1)
    assert mutated != original, "the mutation did not change the subject bytes"
    try:
        contract.write_text(mutated, encoding="utf-8")
        after_gate, _ = ask_gate()
        after_governance = ask_governance()
    finally:
        contract.write_text(original, encoding="utf-8")
        assert contract.read_text(encoding="utf-8") == original

    assert before_gate != 0 and "UNRESOLVED_P1" in before_gate_output, before_gate_output
    assert before_governance != 0
    assert after_gate == 0, (
        "the review gate did not respond to the shared rule, so it is not reading the owner"
    )
    assert after_governance == 0, (
        "the governance checker did not respond to the shared rule, so it is not reading the owner"
    )


# ── the real delivered archive, as the conformance example ──────────────────


def test_the_real_archived_typescript_change_satisfies_the_content_form() -> None:
    """The first change this repository actually delivered under this contract.

    A rule that only its own fixtures satisfy has not been tested against
    reality. This reads the shipped archive and the shipped review record
    through the SHARED contract, with no fixture in sight — the counts are
    derived, never hard-coded, because they belong to that package and not to
    the schema.
    """
    archives = sorted((REPOSITORY_ROOT / "openspec/changes/archive").glob("*-typescript-7-*"))
    assert len(archives) == 1, archives
    archive = archives[0]

    members = observed_members(archive)
    projection_script = """
import {
  deltaSpecPaths,
  extractReviewBlock,
  planningProjection,
  validateReviewRecordShapeAndAcceptance,
} from './scripts/openspec-review-contract.mjs'
import fs from 'node:fs'
let raw = ''
for await (const chunk of process.stdin) raw += chunk
const paths = JSON.parse(raw)
const record = validateReviewRecordShapeAndAcceptance(
  extractReviewBlock(fs.readFileSync(process.env.REVIEW, 'utf8')),
)
process.stdout.write(
  JSON.stringify({
    projection: planningProjection(deltaSpecPaths(paths)),
    declared: record.reviewed_artifacts,
    verdict: record.verdict,
  }),
)
"""
    out = subprocess.run(
        ["node", "--input-type=module", "-e", projection_script],
        cwd=REPOSITORY_ROOT,
        input=json.dumps([m["path"] for m in members]),
        capture_output=True,
        text=True,
        check=True,
        env={**os.environ, "REVIEW": str(archive / REVIEW_FILE)},
    ).stdout
    result = json.loads(out)

    assert result["verdict"] == "ARCHITECTURE_ACCEPTED"
    assert sorted(a["path"] for a in result["declared"]) == sorted(result["projection"])
    assert len(result["projection"]) < len(members), (
        "the planning projection must be a PROPER subset of the archive members, or the "
        "non-planning members this rule tolerates are not present to tolerate"
    )

    by_path = {m["path"]: m["contentSha256"] for m in members}
    mismatched = [
        artifact["path"]
        for artifact in result["declared"]
        if by_path.get(artifact["path"]) != artifact["sha256"]
    ]
    assert mismatched == [], mismatched


# ── the new rules are load-bearing ──────────────────────────────────────────


def run_mutated_checker(
    tmp_path: Path, root: Path, source: Path, old: str, new: str
) -> tuple[subprocess.CompletedProcess[str], dict[str, Any]]:
    """Mutate a shipped module, run the real checker, and restore it.

    The mutation asserts its own effect on the subject bytes first: a mutation
    that changed nothing re-runs the unmutated checker under a different name.
    """
    original = source.read_text(encoding="utf-8")
    assert original.count(old) == 1, f"mutation anchor is not unique in {source.name}"
    mutated = original.replace(old, new, 1)
    assert mutated != original, "the mutation did not change the subject bytes"
    try:
        source.write_text(mutated, encoding="utf-8")
        return run_checker(root)
    finally:
        source.write_text(original, encoding="utf-8")
        assert source.read_text(encoding="utf-8") == original


def test_replacing_projection_equality_with_containment_reopens_the_hole(
    tmp_path: Path,
) -> None:
    """MUTATION. Completeness is what refuses a one-file review manifest."""
    root = copy_fixture(tmp_path)
    complete_state(root, manifest_paths=[".openspec.yaml"])
    assert_refused(root, "ADV-G81")

    result, _payload = run_mutated_checker(
        tmp_path,
        root,
        REPOSITORY_ROOT / "scripts/governance/model/archived-openspec.mjs",
        "  if (JSON.stringify(declared) !== JSON.stringify(wanted)) {",
        "  if (!declared.every((p) => wanted.includes(p))) {",
    )
    assert result.returncode == 0, (
        "containment did not reopen the hole, so equality is not what closes it"
    )


def test_weakening_durability_to_object_presence_reopens_the_hole(tmp_path: Path) -> None:
    """MUTATION. Reachability, not presence, is what refuses a fetched PR ref.

    The mutation must make the hostile case ACCEPT. A mutation that merely
    changes which refusal fires proves nothing: the guard could be redundant.
    """
    root = copy_fixture(tmp_path)
    built = build_archived_repository(root)
    stray = unreachable_commit_carrying_active_package(root, built)
    complete_state(
        root,
        built=built,
        archived_overrides={
            "reviewedIdentity": {
                "class": "local-git-commit",
                "value": stray,
                "scope": [ACTIVE_ROOT],
            }
        },
    )
    payload = assert_refused(root, "ADV-G81")
    assert any("not reachable" in p["message"] for p in payload["problems"]), payload

    result, _payload = run_mutated_checker(
        tmp_path,
        root,
        REPOSITORY_ROOT / "scripts/governance/git-tree/index.mjs",
        "      const result = run(repoRoot, ['merge-base', '--is-ancestor', oid, head])",
        "      return PRESENT\n      const result = run(repoRoot, "
        "['merge-base', '--is-ancestor', oid, head])",
    )
    assert result.returncode == 0, (
        "presence-only durability did not ACCEPT the fetched-but-unreachable case, so "
        "reachability is not the guard that refuses it"
    )


# ── independent-review closure regressions (F01-F16) ────────────────────────
#
# Each reproduces a finding against the pre-fix implementation and pins the
# refusal the production fix now produces. They drive the shipped checker over
# real Git repositories and a real checkout; none asserts from source alone.


def substitute_review_bytes(root: Path, **overrides: Any) -> str:
    """Replace the CHECKED-OUT review artifact with a different accepting one."""
    archive = root / ARCHIVE_ROOT
    artifacts = [
        {"path": p, "sha256": hashlib.sha256((archive / p).read_bytes()).hexdigest()}
        for p in PLANNING_MEMBERS
    ]
    substituted = review_block(artifacts, **({"reviewer": "Someone Else", **overrides}))
    (archive / REVIEW_FILE).write_text(substituted, encoding="utf-8")
    return hashlib.sha256(substituted.encode("utf-8")).hexdigest()


def test_f01_worktree_review_substitution_is_refused(tmp_path: Path) -> None:
    """F01. The content identity and the member bytes must be the SAME bytes.

    Pre-fix this returned ok:true: the member manifest and every Git-tree
    observation proved artifact A while the identity was the digest of whatever
    the read returned — B — and the accepting record validated was the one the
    archive does not contain.
    """
    root = copy_fixture(tmp_path)
    built = build_archived_repository(root)
    state = complete_state(root, built=built)

    digest_b = substitute_review_bytes(root)
    archived = state["landings"][0]["delivery"]["completion"]["evidence"]["archivedOpenSpec"]
    declared = next(m for m in archived["members"] if m["path"] == REVIEW_FILE)
    assert declared["contentSha256"] != digest_b, "the substitution changed no bytes"
    archived["reviewedIdentity"]["value"] = digest_b
    bind_completion_digest(root, state)

    assert_refused(root, "ADV-G85")


def test_f01_the_identity_must_equal_the_declared_member_digest(tmp_path: Path) -> None:
    """F01, at the seam.

    The whole-package comparison above refuses the substitution first, so the
    specific chain link — identity == declared member digest — is driven
    directly against the semantic owner with observations that AGREE with the
    manifest and a read that does not.
    """
    root = copy_fixture(tmp_path)
    built = build_archived_repository(root)
    state = complete_state(root, built=built)
    archived = state["landings"][0]["delivery"]["completion"]["evidence"]["archivedOpenSpec"]

    script = """
import fs from 'node:fs'
import { validateArchivedOpenSpec } from './scripts/governance/model/archived-openspec.mjs'
let raw = ''
for await (const chunk of process.stdin) raw += chunk
const archived = JSON.parse(raw)
const problems = []
validateArchivedOpenSpec(archived, '$', problems, {
  // Observations AGREE with the manifest; only the read disagrees.
  observe: {
    commitExists: () => 'PRESENT',
    isReachable: () => 'PRESENT',
    pathExistsAt: (_o, p) => (p === archived.archiveRoot ? 'PRESENT' : 'ABSENT'),
    treeAt: () => ({ status: 'PRESENT', entries: toEntries(archived.members) }),
    currentTree: () => ({ status: 'PRESENT', entries: toEntries(archived.members) }),
    currentPathExists: () => 'ABSENT',
  },
  checkout: {
    tree: () => toEntries(archived.members),
    pathExists: () => false,
  },
  readBytes: () => Buffer.from(process.env.SUBSTITUTE, 'utf8'),
})
function toEntries(members) {
  return new Map(members.map((m) => [m.path, { mode: '100644', sha256: m.contentSha256 }]))
}
process.stdout.write(JSON.stringify(problems))
"""
    substitute = review_block(
        [
            {
                "path": p,
                "sha256": hashlib.sha256((root / ARCHIVE_ROOT / p).read_bytes()).hexdigest(),
            }
            for p in PLANNING_MEMBERS
        ],
        reviewer="Someone Else Entirely",
    )
    substitute_digest = hashlib.sha256(substitute.encode("utf-8")).hexdigest()
    assert substitute_digest != next(
        m["contentSha256"] for m in archived["members"] if m["path"] == REVIEW_FILE
    ), "the substitute must not be the archived bytes, or the case proves nothing"
    archived["reviewedIdentity"]["value"] = substitute_digest
    out = subprocess.run(
        ["node", "--input-type=module", "-e", script],
        cwd=REPOSITORY_ROOT,
        input=json.dumps(archived),
        capture_output=True,
        text=True,
        check=True,
        env={**os.environ, "SUBSTITUTE": substitute},
    ).stdout
    problems = json.loads(out)
    assert any("are not the declared" in p["message"] for p in problems), problems


@pytest.mark.parametrize("label", ["dirty", "deleted", "extra"])
def test_f02_the_current_checkout_is_proved_not_just_head(tmp_path: Path, label: str) -> None:
    """F02. `ls-tree` answers what a COMMIT contains.

    Pre-fix all three returned ok:true, because the "current" observation was
    HEAD. A checker that cannot see its own working tree is checking a different
    repository from the one it is running in.
    """
    root = copy_fixture(tmp_path / label)
    complete_state(root)
    archive = root / ARCHIVE_ROOT
    if label == "dirty":
        (archive / "design.md").write_text("# tampered\n", encoding="utf-8")
    elif label == "deleted":
        (archive / "design.md").unlink()
    else:
        (archive / "sneaked.md").write_text("# extra\n", encoding="utf-8")

    assert_refused(root, "ADV-G85")


def test_f03_a_symlinked_ancestor_cannot_escape_the_repository(tmp_path: Path) -> None:
    """F03. Lexical containment is not containment.

    The archive is moved outside the repository and an ancestor replaced with a
    symlink; pre-fix the bytes were read as though they were inside, because
    only the FINAL entry was checked for a symlink.
    """
    root = copy_fixture(tmp_path)
    built = build_archived_repository(root)
    complete_state(root, built=built)

    outside = tmp_path / "outside"
    outside.mkdir()
    parent = (root / ARCHIVE_ROOT).parent
    moved = outside / parent.name
    parent.rename(moved)
    parent.symlink_to(moved)

    payload = assert_refused(root, "ADV-G84")
    assert any("symlink" in p["message"] for p in payload["problems"]), payload


def test_f03_a_symlinked_final_member_is_refused(tmp_path: Path) -> None:
    root = copy_fixture(tmp_path)
    built = build_archived_repository(root)
    complete_state(root, built=built)
    target = root / ARCHIVE_ROOT / "design.md"
    target.unlink()
    target.symlink_to(tmp_path / "elsewhere.md")
    (tmp_path / "elsewhere.md").write_text("# elsewhere\n", encoding="utf-8")

    assert_refused(root, "ADV-G84")


def test_f04_an_unanswerable_observation_never_satisfies_absence(tmp_path: Path) -> None:
    """F04. Absence and failure are different answers.

    Pre-fix every nonzero Git exit became `undefined`, so a corrupt store — or
    any unexpected failure — was reported as "this path is absent", which is
    exactly what several stage rules REQUIRE.
    """
    root = copy_fixture(tmp_path)
    complete_state(root)
    objects = root / ".git" / "objects"
    moved = root / ".git" / "objects-moved"
    objects.rename(moved)
    try:
        payload = assert_refused(root, "ADV-G81")
        assert any("could not be observed" in p["message"] for p in payload["problems"]), payload
    finally:
        moved.rename(objects)


def test_f04_the_observer_reports_three_distinct_answers() -> None:
    """The adapter's own contract, driven rather than read."""
    script = """
import { createGitTreeObserver } from './scripts/governance/git-tree/index.mjs'
const good = createGitTreeObserver(process.cwd())
const broken = createGitTreeObserver('/')
process.stdout.write(
  JSON.stringify({
    present: good.currentPathExists('package.json'),
    absent: good.currentPathExists('definitely-not-here-xyz'),
    error: broken.currentPathExists('package.json'),
    errorTree: broken.currentTree('package.json').status,
  }),
)
"""
    out = subprocess.run(
        ["node", "--input-type=module", "-e", script],
        cwd=REPOSITORY_ROOT,
        capture_output=True,
        text=True,
        check=True,
    ).stdout
    assert json.loads(out) == {
        "present": "PRESENT",
        "absent": "ABSENT",
        "error": "OBSERVATION_ERROR",
        "errorTree": "OBSERVATION_ERROR",
    }


@pytest.mark.parametrize(
    ("label", "lifecycle", "field"),
    [
        ("complete-with-withdrawal", "Complete", "withdrawal"),
        ("withdrawn-with-completion", "Withdrawn", "completion"),
    ],
)
def test_f05_mutually_exclusive_terminal_envelopes_are_refused(
    tmp_path: Path, label: str, lifecycle: str, field: str
) -> None:
    """F05. An early return that records nothing is indistinguishable from
    acceptance.

    Pre-fix a `Complete` landing carrying both envelopes produced no problem at
    all and went on to satisfy a prerequisite.
    """
    root = copy_fixture(tmp_path / label)
    state = complete_state(root) if lifecycle == "Complete" else withdrawn_state(root)
    state["landings"][0]["delivery"][field] = {}
    write_state(root, state)

    payload = assert_refused(root, "ADV-G67")
    assert any("mutually exclusive" in p["message"] for p in payload["problems"]), payload
    assert payload["ok"] is False


def test_f06_an_identity_whose_scope_does_not_resolve_is_refused(tmp_path: Path) -> None:
    """F06. Object existence proves only that some commit exists."""
    root = copy_fixture(tmp_path)
    built = build_archived_repository(root)
    state = complete_state(root, built=built)
    state["landings"][0]["delivery"]["completion"]["evidence"]["deliveredIdentity"] = {
        "class": "local-git-commit",
        "value": built["archivedCommit"],
        "scope": ["does/not/exist.md"],
    }
    bind_completion_digest(root, state)

    payload = assert_refused(root, "ADV-G33")
    assert any("does not exist at the bound commit" in p["message"] for p in payload["problems"])


@pytest.mark.parametrize(
    ("label", "scope"),
    [
        ("traversal", ["../escape"]),
        ("absolute", ["/etc/passwd"]),
        ("duplicate", ["a.md", "a.md"]),
        ("non-string", [123]),
    ],
)
def test_f07_nested_scopes_use_the_shared_canonical_path_set_rule(
    tmp_path: Path, label: str, scope: list[Any]
) -> None:
    """F07. One owner for canonical path sets.

    The nested archive identities checked only "non-empty array", so traversal,
    absolute paths, duplicates and non-strings reached the observation layer
    through that door while every other scope refused them.
    """
    root = copy_fixture(tmp_path / label)
    built = build_archived_repository(root)
    complete_state(
        root,
        built=built,
        archived_overrides={
            "archivedPackageIdentity": {
                "class": "local-git-commit",
                "value": built["archivedCommit"],
                "scope": scope,
            }
        },
    )
    assert_refused(root, "ADV-G84")


def test_f07_canonical_ordering_is_owned_by_the_shared_path_set_rule() -> None:
    """Ordering is proved at the seam: the canonical writer sorts a scope on
    its way into the registry, so an unsorted one cannot be expressed through a
    state file — but the rule the archive identity shares must still have it."""
    script = """
import { canonicalPathSetProblems } from './scripts/governance/model/paths.mjs'
process.stdout.write(
  JSON.stringify({
    unsorted: canonicalPathSetProblems(['b.md', 'a.md']),
    sorted: canonicalPathSetProblems(['a.md', 'b.md']),
    duplicate: canonicalPathSetProblems(['a.md', 'a.md']),
    traversal: canonicalPathSetProblems(['../x']),
  }),
)
"""
    out = json.loads(
        subprocess.run(
            ["node", "--input-type=module", "-e", script],
            cwd=REPOSITORY_ROOT,
            capture_output=True,
            text=True,
            check=True,
        ).stdout
    )
    assert out["sorted"] == []
    assert out["unsorted"] and "canonical path order" in out["unsorted"][0]
    assert out["duplicate"] and "duplicate" in out["duplicate"][0]
    assert out["traversal"], out


@pytest.mark.parametrize(
    ("label", "mutate"),
    [
        ("retired-type-discriminator", {"type": "reviewed-delivery-v1"}),
        ("cross-branch-field", {"evidenceRoot": "docs/spikes/x/"}),
        ("unknown-field", {"somethingElse": True}),
    ],
)
def test_f08_evidence_branches_are_closed_per_policy(
    tmp_path: Path, label: str, mutate: dict[str, Any]
) -> None:
    """F08. A broad union let a delivery carry spike fields, and accepted a
    legacy discriminator alias as a compatibility path."""
    root = copy_fixture(tmp_path / label)
    state = complete_state(root)
    state["landings"][0]["delivery"]["completion"]["evidence"].update(mutate)
    write_state(root, state)

    result, payload = run_checker(root)
    assert result.returncode != 0, (label, payload)


def test_f09_the_bundle_identity_is_order_insensitive() -> None:
    """F09. `archivedOpenSpec.members[]` is an entity set keyed by path.

    Pre-fix, reversing the members changed the bundle digest — turning a
    presentational difference into a different delivery.
    """
    script = """
import { bundleSha256 } from './scripts/governance/model/archived-openspec.mjs'
let raw = ''
for await (const chunk of process.stdin) raw += chunk
const archived = JSON.parse(raw)
const forward = bundleSha256(archived)
const reverse = bundleSha256({ ...archived, members: [...archived.members].reverse() })
process.stdout.write(JSON.stringify({ forward, reverse }))
"""
    archived = {
        "schemaVersion": 1,
        "contract": "archived-openspec-change-v1",
        "changeId": "demo-change",
        "activeRoot": "openspec/changes/demo-change",
        "archiveRoot": "openspec/changes/archive/2026-09-10-demo-change",
        "members": [
            {"path": "a.md", "contentSha256": "1" * 64},
            {"path": "b.md", "contentSha256": "2" * 64},
        ],
    }
    out = json.loads(
        subprocess.run(
            ["node", "--input-type=module", "-e", script],
            cwd=REPOSITORY_ROOT,
            input=json.dumps(archived),
            capture_output=True,
            text=True,
            check=True,
        ).stdout
    )
    assert out["forward"] == out["reverse"], out


def test_f09_duplicate_member_paths_are_refused(tmp_path: Path) -> None:
    root = copy_fixture(tmp_path)
    built = build_archived_repository(root)
    duplicated = [*built["members"], built["members"][0]]
    duplicated.sort(key=lambda m: m["path"].encode("utf-8"))
    complete_state(root, built=built, archived_overrides={"members": duplicated})
    assert_refused(root, "ADV-G79")


#: An INDEPENDENT golden vector: the expected digest is computed here by a
#: literal canonical serialization, never by the production preimage function.
#: A bundle rule that silently dropped a field would agree with itself forever.
GOLDEN_BUNDLE_INPUT: dict[str, Any] = {
    "schemaVersion": 1,
    "contract": "archived-openspec-change-v1",
    "changeId": "golden-change",
    "activeRoot": "openspec/changes/golden-change",
    "archiveRoot": "openspec/changes/archive/2026-01-02-golden-change",
    "members": [
        {"path": "a.md", "contentSha256": "a" * 64},
        {"path": "b.md", "contentSha256": "b" * 64},
    ],
}
#: Written out BY HAND in the repository's canonical form, never produced by
#: `bundlePreimage`. A preimage function compared only with itself agrees
#: forever, including about a field it silently stopped including.
GOLDEN_BUNDLE_PREIMAGE = """{
  "schemaVersion": 1,
  "activeRoot": "openspec/changes/golden-change",
  "archiveRoot": "openspec/changes/archive/2026-01-02-golden-change",
  "changeId": "golden-change",
  "contract": "archived-openspec-change-v1",
  "members": [
    {
      "contentSha256": "AAAA",
      "path": "a.md"
    },
    {
      "contentSha256": "BBBB",
      "path": "b.md"
    }
  ]
}
""".replace("AAAA", "a" * 64).replace("BBBB", "b" * 64)


def production_bundle_digest(archived: dict[str, Any]) -> str:
    script = """
import { bundleSha256 } from './scripts/governance/model/archived-openspec.mjs'
let raw = ''
for await (const chunk of process.stdin) raw += chunk
process.stdout.write(bundleSha256(JSON.parse(raw)))
"""
    return subprocess.run(
        ["node", "--input-type=module", "-e", script],
        cwd=REPOSITORY_ROOT,
        input=json.dumps(archived),
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()


def test_f12_the_bundle_matches_an_independently_derived_golden_vector() -> None:
    expected = hashlib.sha256(GOLDEN_BUNDLE_PREIMAGE.encode("utf-8")).hexdigest()
    assert production_bundle_digest(GOLDEN_BUNDLE_INPUT) == expected


@pytest.mark.parametrize(
    "field",
    ["schemaVersion", "contract", "changeId", "activeRoot", "archiveRoot"],
)
def test_f12_removing_any_identity_bearing_bundle_field_fails_the_golden_vector(
    tmp_path: Path, field: str
) -> None:
    """F12. Removing `activeRoot` from the preimage left every focused test
    green, because nothing compared the digest to anything but itself."""
    expected = hashlib.sha256(GOLDEN_BUNDLE_PREIMAGE.encode("utf-8")).hexdigest()
    source = REPOSITORY_ROOT / "scripts/governance/model/archived-openspec.mjs"
    original = source.read_text(encoding="utf-8")
    anchor = {
        "schemaVersion": "    schemaVersion: 1,\n",
        "contract": "    contract: ARCHIVED_CONTRACT,\n",
        "changeId": "    changeId: archived.changeId,\n",
        "activeRoot": "    activeRoot: archived.activeRoot,\n",
        "archiveRoot": "    archiveRoot: archived.archiveRoot,\n",
    }[field]
    assert original.count(anchor) == 1, field
    mutated = original.replace(anchor, "", 1)
    assert mutated != original, "the mutation did not change the subject bytes"
    try:
        source.write_text(mutated, encoding="utf-8")
        assert production_bundle_digest(GOLDEN_BUNDLE_INPUT) != expected, field
    finally:
        source.write_text(original, encoding="utf-8")
        assert source.read_text(encoding="utf-8") == original


@pytest.mark.parametrize("index", [0, 1])
def test_f12_changing_any_member_changes_the_bundle(index: int) -> None:
    base = production_bundle_digest(GOLDEN_BUNDLE_INPUT)
    for key, replacement in (("path", "z.md"), ("contentSha256", "c" * 64)):
        members = [
            dict(member) for member in cast(list[dict[str, str]], GOLDEN_BUNDLE_INPUT["members"])
        ]
        members[index][key] = replacement
        assert production_bundle_digest({**GOLDEN_BUNDLE_INPUT, "members": members}) != base


def test_f10_a_bom_prefixed_registry_is_refused(tmp_path: Path) -> None:
    """F10. The canonical form is a BYTE contract.

    `TextDecoder` strips a leading U+FEFF, so the decoded text was canonical
    while the bytes were not.
    """
    root = copy_fixture(tmp_path)
    complete_state(root)
    target = root / "state.json"
    target.write_bytes(b"\xef\xbb\xbf" + target.read_bytes())

    assert_refused(root, "ADV-G03")


def test_f11_a_package_without_a_delta_spec_is_refused(tmp_path: Path) -> None:
    """F11. Two different questions, deliberately not merged: the review
    planning projection covers every `specs/**/*.md`; the minimum package
    requires at least one `specs/**/spec.md`."""
    root = copy_fixture(tmp_path)
    built = build_archived_repository(root)
    archive = root / ARCHIVE_ROOT
    for stale in list(archive.glob("specs/*/spec.md")):
        stale.rename(stale.with_name("notes.md"))
    planning = [
        p if not p.endswith("/spec.md") else p[: -len("spec.md")] + "notes.md"
        for p in PLANNING_MEMBERS
    ]
    artifacts = [
        {"path": p, "sha256": hashlib.sha256((archive / p).read_bytes()).hexdigest()}
        for p in planning
    ]
    (archive / REVIEW_FILE).write_text(review_block(artifacts), encoding="utf-8")
    git(root, "add", "-A")
    git(root, "commit", "-qm", "specs carry notes.md only")

    complete_state(
        root,
        built={
            **built,
            "members": observed_members(archive),
            "archivedCommit": git(root, "rev-parse", "HEAD"),
        },
    )
    payload = assert_refused(root, "ADV-G78")
    assert any("specs/**/spec.md" in p["message"] for p in payload["problems"]), payload


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("proposedOn", ["2026-08-30"]),
        ("id", 1234),
        ("path", {"x": 1}),
        ("title", ["t"]),
        ("lifecycle", ["Proposed"]),
        ("resolves", "U4"),
        ("supersedes", {"a": 1}),
    ],
)
def test_f14_wrong_json_types_become_refusals_not_crashes(
    tmp_path: Path, field: str, value: Any
) -> None:
    """F14. A RegExp coerces its argument, so `DATE.test(["2026-08-30"])` was
    TRUE and the next line threw a TypeError out of the checker.

    A crash is not a verdict: it exits nonzero with no problem list, which is
    indistinguishable from a tooling failure.
    """
    root = copy_fixture(tmp_path / field)
    state = load_state(root)
    state["adrs"][0][field] = value
    (root / "state.json").write_text(json.dumps(state, indent=2) + "\n", encoding="utf-8")

    result, payload = run_checker(root)
    assert result.returncode != 0
    assert "TypeError" not in result.stderr, result.stderr
    assert payload["problems"], payload


def test_f15_an_unparseable_relationship_claim_is_not_no_relationship(tmp_path: Path) -> None:
    """F15. Parse failure must not collapse to the same value as "no
    relationship".

    A plain `Closes: U4` line is not the structural form, so it parsed to
    nothing — and nothing is exactly what an empty registry relation looks like.
    """
    root = copy_fixture(tmp_path)
    accepted_state(root, [])
    document = root / load_state(root)["adrs"][0]["path"]
    document.write_text(
        document.read_text(encoding="utf-8").rstrip("\n") + "\n\nCloses: U4\n", encoding="utf-8"
    )
    state = load_state(root)
    state["adrs"][0]["acceptance"]["contentDigest"] = hashlib.sha256(
        document.read_bytes()
    ).hexdigest()
    write_state(root, bind_acceptance_digest(root, state, 0))

    payload = assert_refused(root, "ADV-G14")
    assert any("cannot read structurally" in p["message"] for p in payload["problems"]), payload


def test_f15_the_structural_relationship_form_still_passes(tmp_path: Path) -> None:
    """The control. Tightening the parser must not refuse the form the
    repository actually authors."""
    root = copy_fixture(tmp_path)
    accepted_state(root, ["U4"])
    assert_valid(root)


def test_f16_a_resolved_question_names_its_acceptance_date(tmp_path: Path) -> None:
    """F16. The contract's resolution scenario requires the resolver AND its
    acceptance date."""
    root = copy_fixture(tmp_path)
    accepted_state(root, ["U4"])
    payload = assert_valid(root)
    question = payload["derived"]["questions"]["U4"]
    assert question["resolved"] is True
    assert question["resolver"] == "ADR-0001"
    assert question["resolvedOn"] == "2026-08-30", question
    assert "resolvedAt" not in question


def test_f13_the_extraction_preserved_the_review_gate_answer(tmp_path: Path) -> None:
    """F13. The extraction was required to preserve the gate's answers.

    A Windows-style drive path is the case that exposed a change. On POSIX
    `path.isAbsolute('C:/outside')` is FALSE, so pre-extraction such a path fell
    through the artifact-path check and surfaced later as ARTIFACT_SET_DRIFT.
    Adding a drive-letter test during the extraction turned that into
    INVALID_ARTIFACT_PATH — stricter, and still a behaviour change the refactor
    had no authority to make.

    Both implementations are run over the SAME fixture, so this compares
    answers rather than asserting one from source.
    """
    import test_openspec_review_gate as gate_tests

    pre_source = subprocess.run(
        [
            "git",
            "show",
            "fc1b9f4eef748f7cd0f6af7818bec94d3045f46e:scripts/openspec-review-gate.mjs",
        ],
        cwd=REPOSITORY_ROOT,
        capture_output=True,
        text=True,
        check=True,
    ).stdout

    def answer(repo: Path, script: Path) -> str:
        result = subprocess.run(
            [
                "node",
                str(script),
                "verify",
                "--change",
                "demo",
                "--base",
                gate_tests.BASE,
                "--base-sha",
                subprocess.run(
                    ["git", "rev-parse", f"{gate_tests.BASE}^{{commit}}"],
                    cwd=repo,
                    capture_output=True,
                    text=True,
                    check=True,
                ).stdout.strip(),
            ],
            cwd=repo,
            capture_output=True,
            text=True,
            check=False,
        )
        assert result.returncode != 0, result.stdout
        # The refusal CODE, the way the gate's own tests read it.
        match = re.search(r"REVIEW_GATE_REFUSED \[([A-Z_0-9]+)\]", result.stderr)
        assert match is not None, result.stderr + result.stdout
        return match.group(1)

    for name, script_path in (
        ("pre", None),
        ("post", REPOSITORY_ROOT / "scripts/openspec-review-gate.mjs"),
    ):
        repo = gate_tests._planning_repo(tmp_path / name)
        manifest = gate_tests._manifest(repo)
        gate_tests._accept(
            repo,
            gate_overrides={
                "reviewed_artifacts": [
                    *manifest["reviewed_artifacts"],
                    {"path": "C:/outside", "sha256": "0" * 64},
                ]
            },
        )
        if script_path is None:
            script_path = tmp_path / "pre-gate.mjs"
            script_path.write_text(pre_source, encoding="utf-8")
        globals().setdefault("_f13_answers", {})[name] = answer(repo, script_path)

    answers = globals()["_f13_answers"]
    assert answers["pre"] == answers["post"], (
        f"the extraction changed the gate's answer: pre={answers['pre']} post={answers['post']}"
    )
    assert answers["pre"] == "ARTIFACT_SET_DRIFT", answers


# ── F16b: a noncanonical registry is told what canonical would have been ────


def run_checker_human(root: Path) -> subprocess.CompletedProcess[str]:
    """The human-mode CLI, which is where the original finding was observed."""
    return subprocess.run(
        [
            "node",
            str(REPOSITORY_ROOT / "scripts/check-governance-state.mjs"),
            "--root",
            str(root),
            "--state",
            "state.json",
        ],
        cwd=REPOSITORY_ROOT,
        capture_output=True,
        text=True,
        check=False,
    )


def write_noncanonical(root: Path) -> str:
    """Re-encode the SAME logical state with different whitespace.

    Logically identical, byte-different: the one case the contract names, and
    the one where "not canonical" is useless without saying what canonical is.
    Returns the canonical form the checker must report.
    """
    target = root / "state.json"
    canonical = target.read_text(encoding="utf-8")
    logical = json.loads(canonical)
    target.write_text(json.dumps(logical, indent=4) + "\n", encoding="utf-8")
    assert target.read_text(encoding="utf-8") != canonical, "the re-encoding changed no bytes"
    return canonical


def test_f16b_json_mode_reports_the_expected_canonical_form(tmp_path: Path) -> None:
    """F16b. The model already produced `canonical`; the CLI dropped it.

    Pre-fix the JSON payload carried only `ok` and `problems`, so a refusal said
    the bytes were wrong without ever saying what right looked like.
    """
    root = copy_fixture(tmp_path)
    complete_state(root)
    canonical = write_noncanonical(root)

    result, payload = run_checker(root)
    assert result.returncode != 0
    assert any(problem["code"] == "ADV-G03" for problem in payload["problems"]), payload
    assert payload["canonical"] == canonical, "the reported canonical form is not the exact bytes"


def test_f16b_human_mode_reports_the_expected_canonical_form(tmp_path: Path) -> None:
    root = copy_fixture(tmp_path)
    complete_state(root)
    canonical = write_noncanonical(root)

    result = run_checker_human(root)
    assert result.returncode != 0
    assert "ADV-G03" in result.stderr, result.stderr
    assert "Expected canonical state:" in result.stderr, result.stderr
    emitted = result.stderr.split("Expected canonical state:\n", 1)[1]
    assert emitted.rstrip("\n") == canonical.rstrip("\n"), "human mode emitted different bytes"


def test_f16b_a_canonical_registry_still_succeeds(tmp_path: Path) -> None:
    """The positive control. A checker that refused everything would satisfy
    the requirement above and be useless."""
    root = copy_fixture(tmp_path)
    complete_state(root)

    assert_valid(root)
    human = run_checker_human(root)
    assert human.returncode == 0, human.stderr
    assert "Expected canonical state:" not in human.stderr + human.stdout


def test_f16b_unparseable_input_does_not_pretend_a_canonical_form_exists(
    tmp_path: Path,
) -> None:
    """The negative control.

    When parsing fails there is no logical state to serialize, so reporting a
    canonical form would mean inventing one. Absence here is the correct answer,
    not an omission.
    """
    root = copy_fixture(tmp_path)
    complete_state(root)
    (root / "state.json").write_text("{ this is not json", encoding="utf-8")

    result, payload = run_checker(root)
    assert result.returncode != 0
    assert payload["problems"], payload
    assert "canonical" not in payload, payload

    human = run_checker_human(root)
    assert human.returncode != 0
    assert "Expected canonical state:" not in human.stderr, human.stderr


def test_f16b_the_reported_canonical_form_comes_from_the_model(tmp_path: Path) -> None:
    """MUTATION. The CLI must pass the model's serialization through, not hold a
    second opinion about canonical form.

    Changing the model's serializer must change what the checker reports. If it
    did not, the CLI would be canonicalizing on its own and the two could
    disagree about exactly the thing being reported.
    """
    root = copy_fixture(tmp_path)
    complete_state(root)
    write_noncanonical(root)
    before = run_checker(root)[1]["canonical"]

    source = REPOSITORY_ROOT / "scripts/governance/model/canonical.mjs"
    original = source.read_text(encoding="utf-8")
    anchor = "  return renderCanonical(canonicalizeValue(value), '') + '\\n'"
    assert original.count(anchor) == 1, "the serializer anchor moved"
    mutated = original.replace(
        anchor, "  return renderCanonical(canonicalizeValue(value), '') + '\\n\\n'", 1
    )
    assert mutated != original, "the mutation did not change the subject bytes"
    try:
        source.write_text(mutated, encoding="utf-8")
        after = run_checker(root)[1]["canonical"]
    finally:
        source.write_text(original, encoding="utf-8")
        assert source.read_text(encoding="utf-8") == original

    assert after != before, (
        "the checker did not follow the model's serializer, so it is reporting a canonical form "
        "of its own"
    )


# ---------------------------------------------------------------------------
# P2-1. A malformed `at` used to short-circuit every independent rule after it.
#
# The three validators guarded the timestamp as
# `typeof value.at !== 'string' || !validTimestamp(...)` and then returned.
# Both halves were defects: the type test short-circuited, so a non-string
# recorded NO problem at all, and the return abandoned fields a clock value
# says nothing about. Pre-fix, every case below exited 0 with an empty problem
# list. A malformed timestamp is one failure; it may not buy silence for the
# rest of the record.
# ---------------------------------------------------------------------------

MALFORMED_INSTANTS: list[Any] = [12345, None, ["2026-08-31T09:00:00Z"], {"at": "2026-08-31"}, True]


def test_p2_1_malformed_acceptance_at_does_not_hide_wrong_accepted_bytes(
    tmp_path: Path,
) -> None:
    for index, malformed in enumerate(MALFORMED_INSTANTS):
        root = copy_fixture(tmp_path / f"acceptance-{index}")
        state = accepted_state(root, ["U4"])
        state["adrs"][0]["acceptance"]["decisionDate"] = malformed
        state["adrs"][0]["acceptance"]["contentDigest"] = "b" * 64
        write_state(root, state)
        # ADV-G02 for the timestamp AND ADV-G04 for the accepted document bytes.
        assert_refused(root, "ADV-G02", "ADV-G04")


def test_p2_1_a_well_typed_but_invalid_acceptance_at_also_reports_both(
    tmp_path: Path,
) -> None:
    """Not merely the type test: a string that is not an instant behaves the same."""
    root = copy_fixture(tmp_path)
    state = accepted_state(root, ["U4"])
    state["adrs"][0]["acceptance"]["decisionDate"] = "2026-13-45T99:99:99Z"
    state["adrs"][0]["acceptance"]["contentDigest"] = "b" * 64
    write_state(root, state)
    payload = assert_refused(root, "ADV-G02", "ADV-G04")
    assert any(
        problem["path"].endswith(".acceptance.decisionDate")
        and "calendar date" in problem["message"]
        for problem in payload["problems"]
    ), payload


def test_p2_1_malformed_attestation_at_does_not_hide_a_wrong_outcome(
    tmp_path: Path,
) -> None:
    for index, malformed in enumerate(MALFORMED_INSTANTS):
        root = copy_fixture(tmp_path / f"outcome-{index}")
        state = complete_state(root)
        attestation = state["landings"][0]["delivery"]["completion"]["attestation"]
        attestation["at"] = malformed
        attestation["outcome"] = "not-completed"
        write_state(root, state)
        assert_refused(root, "ADV-G02", "ADV-G19")


def test_p2_1_malformed_attestation_at_does_not_hide_a_bad_authority(
    tmp_path: Path,
) -> None:
    for index, malformed in enumerate(MALFORMED_INSTANTS):
        root = copy_fixture(tmp_path / f"authority-{index}")
        state = complete_state(root)
        attestation = state["landings"][0]["delivery"]["completion"]["attestation"]
        attestation["at"] = malformed
        attestation["authority"] = {"type": "not-a-typed-anchor"}
        write_state(root, state)
        assert_refused(root, "ADV-G02", "ADV-G12")


def genesis_completion(**overrides: Any) -> dict[str, Any]:
    envelope: dict[str, Any] = {
        "envelopeDigest": "c" * 64,
        "members": [],
        "actor": "@owner",
        "at": "2026-08-30T12:00:00Z",
        "outcome": "attested",
        "authority": {
            "type": "github-issue",
            "repository": "pulse-ops-ai/secure-home-agent-platform",
            "number": 106,
        },
    }
    envelope.update(overrides)
    return envelope


def test_p2_1_malformed_genesis_at_does_not_hide_a_wrong_envelope_digest(
    tmp_path: Path,
) -> None:
    for index, malformed in enumerate(MALFORMED_INSTANTS):
        root = copy_fixture(tmp_path / f"envelope-{index}")
        state = load_state(root)
        # `envelopeDigest` is well-formed but is not the recomputed preimage, so
        # only the preimage comparison can refuse it.
        state["attestations"]["genesisCompletion"] = genesis_completion(at=malformed)
        write_state(root, state)
        payload = assert_refused(root, "ADV-G02", "ADV-G19")
        assert any(
            problem["path"].endswith(".envelopeDigest") for problem in payload["problems"]
        ), payload


def test_p2_1_malformed_genesis_at_does_not_hide_a_bad_authority_or_outcome(
    tmp_path: Path,
) -> None:
    for index, malformed in enumerate(MALFORMED_INSTANTS):
        root = copy_fixture(tmp_path / f"genesis-authority-{index}")
        state = load_state(root)
        state["attestations"]["genesisCompletion"] = genesis_completion(
            at=malformed,
            outcome="not-attested",
            authority={"type": "not-a-typed-anchor"},
        )
        write_state(root, state)
        payload = assert_refused(root, "ADV-G02", "ADV-G12", "ADV-G19")
        assert any(
            problem["path"].endswith(".outcome") and "attested" in problem["message"]
            for problem in payload["problems"]
        ), payload


def test_p2_1_valid_timestamps_remain_positive_controls(tmp_path: Path) -> None:
    """The repair records a refusal; it does not invent one."""
    root = copy_fixture(tmp_path / "acceptance")
    accepted_state(root, ["U4"])
    assert_valid(root)

    root = copy_fixture(tmp_path / "attestation")
    complete_state(root)
    assert_valid(root)

    root = copy_fixture(tmp_path / "genesis")
    state = load_state(root)
    state["attestations"]["genesisCompletion"] = genesis_completion()
    write_state(root, state)
    payload = assert_refused(root, "ADV-G19")
    # Exactly the envelope-digest refusal the fixture's placeholder earns, and
    # nothing about the well-formed timestamp.
    assert not any(problem["path"].endswith(".at") for problem in payload["problems"]), payload


# ---------------------------------------------------------------------------
# P2-2. The implementation's evidence vocabulary had drifted from the merged
# planning contract.
#
# The checker discriminated on `evidence.type`, carried a
# `policyEvidenceIdentities` set that the contract never defines, and built the
# spike branch out of `noOpenSpec`, `manifest`, `findings`, `mergedPullRequest`
# and `mergedCommit`. The accepted contract discriminates on `evidence.policy`
# and names the spike members `openSpecApplicability`,
# `mergedEvidencePullRequest`, `mergedEvidenceIdentity`, `evidenceRoot`,
# `evidenceManifestIdentity` and `findingsIdentity`. It refuses aliases, so
# nothing below is a compatibility path.
# ---------------------------------------------------------------------------


def spike_with(
    root: Path, mutate: dict[str, Any] | None = None, *, remove: tuple[str, ...] = ()
) -> dict[str, Any]:
    built = build_spike_repository(root)
    evidence = spike_evidence(root, built)
    for field in remove:
        del evidence[field]
    evidence.update(mutate or {})
    return spike_state(root, built=built, evidence=evidence)


def test_p2_2_the_exact_reviewed_delivery_branch_is_accepted(tmp_path: Path) -> None:
    root = copy_fixture(tmp_path)
    state = complete_state(root)
    assert_valid(root)
    assert set(state["landings"][0]["delivery"]["completion"]["evidence"]) == {
        "policy",
        "deliveredIdentity",
        "archivedOpenSpec",
    }


@pytest.mark.parametrize(
    ("label", "mutate", "code"),
    [
        # The retired discriminator, under its retired name.
        ("type-discriminator", {"type": "reviewed-delivery-v1"}, "ADV-G02"),
        ("policy-evidence-identities", {"policyEvidenceIdentities": []}, "ADV-G02"),
        ("spike-field-applicability", {"openSpecApplicability": "not-applicable"}, "ADV-G02"),
        ("spike-field-evidence-root", {"evidenceRoot": "docs/spikes/x"}, "ADV-G02"),
        ("spike-field-merged-identity", {"mergedEvidenceIdentity": {}}, "ADV-G02"),
        ("unknown-field", {"somethingElse": True}, "ADV-G02"),
        # The discriminator is a mirror of the landing's selected policy.
        ("cross-policy-discriminator", {"policy": "reviewed-spike-evidence-v1"}, "ADV-G30"),
        ("absent-discriminator", {"policy": None}, "ADV-G30"),
    ],
)
def test_p2_2_the_reviewed_delivery_branch_is_closed(
    tmp_path: Path, label: str, mutate: dict[str, Any], code: str
) -> None:
    root = copy_fixture(tmp_path / label)
    state = complete_state(root)
    state["landings"][0]["delivery"]["completion"]["evidence"].update(mutate)
    write_state(root, state)
    assert_refused(root, code)


def test_p2_2_a_reviewed_delivery_branch_without_its_discriminator_is_refused(
    tmp_path: Path,
) -> None:
    root = copy_fixture(tmp_path)
    state = complete_state(root)
    del state["landings"][0]["delivery"]["completion"]["evidence"]["policy"]
    write_state(root, state)
    assert_refused(root, "ADV-G30")


def test_p2_2_the_exact_spike_branch_is_accepted(tmp_path: Path) -> None:
    root = copy_fixture(tmp_path)
    state = spike_state(root)
    assert_valid(root)
    assert set(state["landings"][0]["delivery"]["completion"]["evidence"]) == {
        "policy",
        "openSpecApplicability",
        "mergedEvidencePullRequest",
        "mergedEvidenceIdentity",
        "evidenceRoot",
        "evidenceManifestIdentity",
        "findingsIdentity",
    }


def test_p2_2_the_retired_spike_implementation_branch_is_refused(tmp_path: Path) -> None:
    """Every name the implementation used before the merged contract."""
    root = copy_fixture(tmp_path)
    built = build_spike_repository(root)
    spike_state(
        root,
        built=built,
        evidence={
            "type": "reviewed-spike-evidence-v1",
            "deliveredIdentity": {
                "class": "external-git-commit",
                "value": "8" * 40,
                "scope": [SPIKE_FINDINGS],
            },
            "policyEvidenceIdentities": [],
            "noOpenSpec": True,
            "evidenceRoot": SPIKE_ROOT,
            "manifest": {"path": SPIKE_MANIFEST, "contentDigest": digest_of(root, SPIKE_MANIFEST)},
            "findings": {"path": SPIKE_FINDINGS, "contentDigest": digest_of(root, SPIKE_FINDINGS)},
            "mergedPullRequest": {
                "type": "github-pull-request",
                "repository": "pulse-ops-ai/secure-home-agent-platform",
                "number": 73,
            },
            "mergedCommit": {
                "class": "local-git-commit",
                "value": built["mergedCommit"],
                "scope": built["scope"],
            },
        },
    )
    payload = assert_refused(root, "ADV-G02", "ADV-G30")
    refused = {problem["path"].rsplit(".", 1)[-1] for problem in payload["problems"]}
    for retired in [
        "type",
        "deliveredIdentity",
        "policyEvidenceIdentities",
        "noOpenSpec",
        "manifest",
        "findings",
        "mergedPullRequest",
        "mergedCommit",
    ]:
        assert retired in refused, (retired, payload)


@pytest.mark.parametrize(
    ("label", "applicability"),
    [
        ("old-boolean-fact", True),
        ("boolean-false", False),
        ("null", None),
        ("alias", "notApplicable"),
        ("other-string", "applicable"),
        ("empty-string", ""),
    ],
)
def test_p2_2_open_spec_applicability_has_exactly_one_value(
    tmp_path: Path, label: str, applicability: Any
) -> None:
    root = copy_fixture(tmp_path / label)
    spike_with(root, {"openSpecApplicability": applicability})
    assert_refused(root, "ADV-G27")


def test_p2_2_the_retired_no_open_spec_boolean_does_not_state_the_fact(
    tmp_path: Path,
) -> None:
    """`noOpenSpec: true` is a foreign field AND leaves the fact unstated."""
    root = copy_fixture(tmp_path)
    spike_with(root, {"noOpenSpec": True}, remove=("openSpecApplicability",))
    assert_refused(root, "ADV-G02", "ADV-G27")


@pytest.mark.parametrize(
    "missing",
    [
        "openSpecApplicability",
        "mergedEvidencePullRequest",
        "mergedEvidenceIdentity",
        "evidenceRoot",
        "evidenceManifestIdentity",
        "findingsIdentity",
    ],
)
def test_p2_2_every_spike_member_is_required(tmp_path: Path, missing: str) -> None:
    root = copy_fixture(tmp_path / missing)
    spike_with(root, remove=(missing,))
    assert_refused(root, "ADV-G27")


@pytest.mark.parametrize(
    ("label", "mutate"),
    [
        (
            "delivered-identity",
            {"deliveredIdentity": {"class": "content-sha256", "value": "0" * 64}},
        ),
        ("archived-openspec", {"archivedOpenSpec": {"schemaVersion": 1}}),
        ("unknown-field", {"somethingElse": True}),
    ],
)
def test_p2_2_the_spike_branch_refuses_foreign_fields(
    tmp_path: Path, label: str, mutate: dict[str, Any]
) -> None:
    root = copy_fixture(tmp_path / label)
    spike_with(root, mutate)
    assert_refused(root, "ADV-G02")


def test_p2_2_a_manufactured_archive_keeps_its_own_named_refusal(tmp_path: Path) -> None:
    root = copy_fixture(tmp_path)
    spike_with(root, {"archivedOpenSpec": {"schemaVersion": 1}})
    assert_refused(root, "ADV-G28")


def test_p2_2_the_spike_discriminator_mirrors_the_landing_policy(tmp_path: Path) -> None:
    root = copy_fixture(tmp_path / "cross-policy")
    spike_with(root, {"policy": "reviewed-delivery-v1"})
    assert_refused(root, "ADV-G30")

    root = copy_fixture(tmp_path / "absent")
    spike_with(root, remove=("policy",))
    assert_refused(root, "ADV-G30")


def test_p2_2_the_merged_evidence_identity_must_cover_the_whole_evidence_root(
    tmp_path: Path,
) -> None:
    """A convenient single file inside the root is not the evidence root.

    `mergedEvidencePullRequest` is supporting external provenance and proves
    nothing offline, so the local merged commit carries the whole burden. The
    declared scope is compared against the complete enumeration of the root at
    that commit, in both directions.
    """
    # Control: the complete scope is accepted, and it really is more than one
    # file — otherwise "complete" would be trivially satisfied.
    root = copy_fixture(tmp_path / "complete")
    state = spike_state(root)
    assert_valid(root)
    complete_scope = state["landings"][0]["delivery"]["completion"]["evidence"][
        "mergedEvidenceIdentity"
    ]["scope"]
    assert len(complete_scope) >= 3, complete_scope

    # One evidence file left out of the scope.
    root = copy_fixture(tmp_path / "partial")
    built = build_spike_repository(root)
    evidence = spike_evidence(root, built)
    evidence["mergedEvidenceIdentity"]["scope"] = [SPIKE_FINDINGS, SPIKE_MANIFEST]
    evidence["mergedEvidenceIdentity"]["scope"].sort()
    spike_state(root, built=built, evidence=evidence)
    payload = assert_refused(root, "ADV-G27")
    assert any(
        SPIKE_NOTES in problem["message"] and "not covered" in problem["message"]
        for problem in payload["problems"]
    ), payload

    # A scope entry outside the declared evidence root.
    root = copy_fixture(tmp_path / "outside")
    built = build_spike_repository(root)
    evidence = spike_evidence(root, built)
    evidence["mergedEvidenceIdentity"]["scope"] = sorted([*built["scope"], "adr.md"])
    spike_state(root, built=built, evidence=evidence)
    payload = assert_refused(root, "ADV-G27")
    assert any("outside the declared evidence root" in p["message"] for p in payload["problems"])

    # A scope entry that does not exist at the bound commit.
    root = copy_fixture(tmp_path / "nonexistent")
    built = build_spike_repository(root)
    evidence = spike_evidence(root, built)
    evidence["mergedEvidenceIdentity"]["scope"] = sorted(
        [*built["scope"], f"{SPIKE_ROOT}/never-committed.md"]
    )
    spike_state(root, built=built, evidence=evidence)
    assert_refused(root, "ADV-G33")


@pytest.mark.parametrize(
    ("label", "identity", "code"),
    [
        ("opaque-external", {"class": "external-git-commit", "value": "9" * 40}, "ADV-G33"),
        ("content-digest", {"class": "content-sha256", "value": "0" * 64}, "ADV-G33"),
        ("absent-local-object", {"class": "local-git-commit", "value": "5" * 40}, "ADV-G33"),
    ],
)
def test_p2_2_the_merged_evidence_identity_must_be_locally_verifiable(
    tmp_path: Path, label: str, identity: dict[str, Any], code: str
) -> None:
    root = copy_fixture(tmp_path / label)
    built = build_spike_repository(root)
    evidence = spike_evidence(root, built)
    evidence["mergedEvidenceIdentity"] = {**identity, "scope": built["scope"]}
    spike_state(root, built=built, evidence=evidence)
    assert_refused(root, code)


def test_p2_2_the_manifest_and_findings_identities_are_locally_verified(
    tmp_path: Path,
) -> None:
    # Wrong manifest bytes.
    root = copy_fixture(tmp_path / "manifest-bytes")
    spike_with(root, {})
    state = load_state(root)
    evidence = state["landings"][0]["delivery"]["completion"]["evidence"]
    evidence["evidenceManifestIdentity"]["value"] = "0" * 64
    write_state(root, state)
    assert_refused(root, "ADV-G04")

    # Wrong findings bytes: the digest of a real file, but not THAT file.
    root = copy_fixture(tmp_path / "findings-bytes")
    spike_with(root, {})
    state = load_state(root)
    evidence = state["landings"][0]["delivery"]["completion"]["evidence"]
    evidence["findingsIdentity"]["value"] = digest_of(root, SPIKE_MANIFEST)
    write_state(root, state)
    assert_refused(root, "ADV-G04")

    # The manifest path is fixed by the contract.
    root = copy_fixture(tmp_path / "manifest-path")
    built = build_spike_repository(root)
    evidence = spike_evidence(root, built)
    evidence["evidenceManifestIdentity"] = {
        "class": "content-sha256",
        "value": digest_of(root, SPIKE_NOTES),
        "scope": [SPIKE_NOTES],
    }
    spike_state(root, built=built, evidence=evidence)
    assert_refused(root, "ADV-G27")

    # Findings outside the declared evidence root.
    root = copy_fixture(tmp_path / "findings-path")
    built = build_spike_repository(root)
    evidence = spike_evidence(root, built)
    evidence["findingsIdentity"] = {
        "class": "content-sha256",
        "value": digest_of(root, "adr.md"),
        "scope": ["adr.md"],
    }
    spike_state(root, built=built, evidence=evidence)
    payload = assert_refused(root, "ADV-G27")
    assert any("outside the declared evidence root" in p["message"] for p in payload["problems"])

    # A commit identity cannot stand in for verified bytes.
    root = copy_fixture(tmp_path / "findings-class")
    built = build_spike_repository(root)
    evidence = spike_evidence(root, built)
    evidence["findingsIdentity"] = {
        "class": "local-git-commit",
        "value": built["mergedCommit"],
        "scope": [SPIKE_FINDINGS],
    }
    spike_state(root, built=built, evidence=evidence)
    assert_refused(root, "ADV-G27")


SPIKE_DIGEST_MUTATIONS: list[tuple[str, dict[str, Any]]] = [
    ("policy", {"policy": "reviewed-delivery-v1"}),
    ("openSpecApplicability", {"openSpecApplicability": "applicable"}),
    (
        "mergedEvidencePullRequest",
        {
            "mergedEvidencePullRequest": {
                "type": "github-pull-request",
                "repository": "pulse-ops-ai/secure-home-agent-platform",
                "number": 74,
            }
        },
    ),
    (
        "mergedEvidenceIdentity",
        {"mergedEvidenceIdentity": {"class": "local-git-commit", "value": "4" * 40, "scope": []}},
    ),
    ("evidenceRoot", {"evidenceRoot": "docs/spikes/other-spike"}),
    (
        "evidenceManifestIdentity",
        {
            "evidenceManifestIdentity": {
                "class": "content-sha256",
                "value": "1" * 64,
                "scope": [SPIKE_MANIFEST],
            }
        },
    ),
    (
        "findingsIdentity",
        {
            "findingsIdentity": {
                "class": "content-sha256",
                "value": "2" * 64,
                "scope": [SPIKE_FINDINGS],
            }
        },
    ),
]


@pytest.mark.parametrize(("field", "mutate"), SPIKE_DIGEST_MUTATIONS)
def test_p2_2_the_completion_digest_binds_every_spike_evidence_field(
    tmp_path: Path, field: str, mutate: dict[str, Any]
) -> None:
    """The generic completion preimage already binds the whole branch.

    Asked of the shipped `completionDigest`, so a field that stopped
    participating would show up here rather than in a second, spike-specific
    digest algorithm this change deliberately does not introduce.
    """
    root = copy_fixture(tmp_path / field)
    state = spike_state(root)
    landing = state["landings"][0]
    before = completion_digest_of(landing)
    assert before == landing["delivery"]["completion"]["digest"]

    landing["delivery"]["completion"]["evidence"].update(mutate)
    assert completion_digest_of(landing) != before, field


def test_p2_2_the_completion_digest_binds_the_reviewed_delivery_branch(
    tmp_path: Path,
) -> None:
    root = copy_fixture(tmp_path)
    state = complete_state(root)
    landing = state["landings"][0]
    before = completion_digest_of(landing)
    assert before == landing["delivery"]["completion"]["digest"]

    for mutate in (
        {"policy": "reviewed-spike-evidence-v1"},
        {"deliveredIdentity": {"class": "content-sha256", "value": "3" * 64, "scope": ["adr.md"]}},
    ):
        candidate = json.loads(json.dumps(landing))
        candidate["delivery"]["completion"]["evidence"].update(mutate)
        assert completion_digest_of(candidate) != before, mutate

    candidate = json.loads(json.dumps(landing))
    candidate["delivery"]["completion"]["evidence"]["archivedOpenSpec"]["bundleSha256"] = "4" * 64
    assert completion_digest_of(candidate) != before


# ===========================================================================
# PR-2 · Task 4 — two-revision history validation
#
# Every case below runs the real `check-governance-history.mjs` against a real
# Git repository. A history rule proven against a Python reimplementation would
# prove that the reimplementation works.
# ===========================================================================

HISTORY_CHECKER = REPOSITORY_ROOT / "scripts/check-governance-history.mjs"
RENDERER = REPOSITORY_ROOT / "scripts/render-governance-state.mjs"
QUERY = REPOSITORY_ROOT / "scripts/query-governance-state.mjs"

#: Canonical registry path in isolated current/history fixtures. The PR-2
#: absence obligation is phase-scoped by
#: `test_pr2_completion_boundary_has_no_canonical_registry`, not imposed on a
#: live checkout after legitimate PR-3 promotion.
REGISTRY_PATH = "governance/state.json"


def fixture_consumer_row(
    path: str, fact_classes: list[str], disposition: str, regions: tuple[str, ...] = ()
) -> dict[str, Any]:
    """Explicit TEST expectations, never rows inferred from production discovery."""
    return {
        "path": path,
        "factClasses": fact_classes,
        "disposition": disposition,
        "generatedRegions": list(regions),
        "historicalIdentity": None,
        "migrationLanding": None,
        "retainedReason": (
            None if regions else "Isolated TEST fixture source; no live repository authority."
        ),
    }


def install_fixture_governance_surfaces(root: Path) -> None:
    """Companions for the minimal canonical fixture, not a genesis ceremony.

    Rows describe these exact synthetic source bytes. A caller introducing a
    decision or its Closes: U4 fixture mirror declares that companion explicitly.
    These minimal, genesis-free subjects are not post-genesis inventory proofs;
    the separate real-seed corpus exercises immutable predecessor rows.
    No manifest, attestation, candidate copy or production migration is invented.
    Empty registered regions deliberately remain stale until explicit rendering.
    """
    assert root.resolve() != REPOSITORY_ROOT.resolve()
    assert (root / REGISTRY_PATH).is_file()
    assert not (root / "governance/consumers.json").exists()
    git(root, "init", "-q", "-b", "main")
    rows = [
        fixture_consumer_row("README.md", [], "not-a-governance-consumer"),
        fixture_consumer_row("adr.md", ["decision-lifecycle"], "retained-semantic-prose"),
        fixture_consumer_row(
            "docs/architecture/unresolved-decisions.md",
            ["question-resolution"],
            "generated-region",
            ("question-summary", "resolution-banners"),
        ),
        fixture_consumer_row(
            "docs/decisions/INDEX.md",
            ["decision-lifecycle"],
            "generated-region",
            ("decision-lifecycle",),
        ),
        fixture_consumer_row("unresolved.md", ["question-resolution"], "retained-semantic-prose"),
    ]
    write_state(root, {"schemaVersion": 1, "rows": rows}, "governance/consumers.json")
    (root / "docs/decisions").mkdir(parents=True)
    (root / "docs/architecture").mkdir(parents=True)
    (root / "docs/decisions/INDEX.md").write_text(
        "# Decisions\n\nprose above\n\n"
        + BEGIN.format("decision-lifecycle")
        + "\n"
        + END.format("decision-lifecycle")
        + "\n\nprose below\n",
        encoding="utf-8",
    )
    (root / "docs/architecture/unresolved-decisions.md").write_text(
        "# Unresolved\n\n"
        + BEGIN.format("question-summary")
        + "\n"
        + END.format("question-summary")
        + "\n\nmiddle prose\n\n"
        + BEGIN.format("resolution-banners")
        + "\n"
        + END.format("resolution-banners")
        + "\n",
        encoding="utf-8",
    )


def add_fixture_consumer(root: Path, row: dict[str, Any], *, replace: bool = False) -> None:
    """An explicit caller-owned fixture surface; never normalize discoveries."""
    inventory = load_state(root, "governance/consumers.json")
    existing_paths = {existing["path"] for existing in inventory["rows"]}
    assert (row["path"] in existing_paths) == replace
    inventory["rows"] = [item for item in inventory["rows"] if item["path"] != row["path"]]
    inventory["rows"].append(row)
    inventory["rows"].sort(key=lambda item: item["path"])
    write_state(root, inventory, "governance/consumers.json")


def render_fixture_registry(root: Path) -> None:
    rendered = run_renderer(root, "write")
    assert rendered.returncode == 0, rendered.stdout + rendered.stderr


def history_repository(tmp_path: Path, name: str = "history") -> Path:
    """A real repository whose registry can be advanced commit by commit."""
    root = tmp_path / name
    shutil.copytree(FIXTURE_ROOT, root)
    (root / "governance").mkdir()
    (root / REGISTRY_PATH).write_text(
        (root / "state.json").read_text(encoding="utf-8"), encoding="utf-8"
    )
    (root / "state.json").unlink()
    install_fixture_governance_surfaces(root)
    render_fixture_registry(root)
    git(root, "add", "-A")
    git(root, "commit", "-qm", "genesis-free base")
    return root


def registry(root: Path) -> dict[str, Any]:
    return load_state(root, REGISTRY_PATH)


def commit_registry(
    root: Path, state: dict[str, Any], message: str, *, render: bool = False
) -> str:
    write_state(root, state, REGISTRY_PATH)
    if render:
        # Only callers claiming current validity opt in. Hostile schema/current
        # and deliberately stale-projection fixtures are never auto-repaired.
        render_fixture_registry(root)
    git(root, "add", "-A")
    # `--allow-empty` on purpose: a revision that changes nothing about the
    # registry is a legal comparison window, and the checker must pass it.
    git(root, "commit", "-q", "--allow-empty", "-m", message)
    return git(root, "rev-parse", "HEAD")


def run_history(
    root: Path,
    *,
    base: str | None,
    target: str | None = None,
    state: str = REGISTRY_PATH,
    checker: Path = HISTORY_CHECKER,
) -> tuple[subprocess.CompletedProcess[str], dict[str, Any]]:
    command = ["node", str(checker), "--root", str(root), "--state", state, "--json"]
    if base is not None:
        command += ["--base", base]
    if target is not None:
        command += ["--target", target]
    result = subprocess.run(command, cwd=REPOSITORY_ROOT, capture_output=True, text=True)
    return result, json.loads(result.stdout)


def assert_history_refused(
    root: Path, *codes: str, base: str | None, target: str | None = None
) -> dict[str, Any]:
    result, payload = run_history(root, base=base, target=target)
    assert result.returncode != 0, (payload, result.stderr)
    reported = {problem["code"] for problem in payload["problems"]}
    assert set(codes) <= reported, (payload, result.stderr)
    return payload


def assert_history_clean(root: Path, *, base: str, target: str | None = None) -> dict[str, Any]:
    result, payload = run_history(root, base=base, target=target)
    assert result.returncode == 0, (payload, result.stderr)
    assert payload["ok"] is True
    return payload


def two_revisions(tmp_path: Path, mutate: Any, *, name: str = "history") -> tuple[Path, str, str]:
    """Commit the fixture registry, apply `mutate`, commit again."""
    root = history_repository(tmp_path, name)
    base = commit_registry(root, registry(root), "base registry")
    state = registry(root)
    mutate(root, state)
    target = commit_registry(root, state, "target registry")
    return root, base, target


@pytest.mark.parametrize("kind", ["history", "delivery", "projection"])
def test_canonical_fixture_inventory_has_explicit_complete_coverage(
    tmp_path: Path, kind: str
) -> None:
    if kind == "history":
        root = history_repository(tmp_path)
    elif kind == "delivery":
        root, _built = delivery_history_repository(tmp_path, "delivery")
    else:
        root = projection_root(tmp_path)
    render_fixture_registry(root)
    expected_claims = {
        "adr.md": ["decision-lifecycle"],
        "unresolved.md": ["question-resolution"],
        "docs/decisions/INDEX.md": ["decision-lifecycle"],
        "docs/architecture/unresolved-decisions.md": ["question-resolution"],
    }
    expected_paths = {"README.md", *expected_claims}
    if kind == "delivery":
        expected_paths.update(
            f"{ARCHIVE_ROOT}/{name}"
            for name in [*PLANNING_MEMBERS, *NON_PLANNING_MEMBERS, REVIEW_FILE]
        )
    inventory = load_state(root, "governance/consumers.json")
    assert inventory["schemaVersion"] == 1
    rows = {row["path"]: row for row in inventory["rows"]}
    assert len(rows) == len(inventory["rows"]) == len(expected_paths)
    assert set(rows) == expected_paths
    assert rows["docs/decisions/INDEX.md"]["generatedRegions"] == ["decision-lifecycle"]
    assert rows["docs/architecture/unresolved-decisions.md"]["generatedRegions"] == [
        "question-summary",
        "resolution-banners",
    ]
    script = """
import {readCheckoutSnapshot} from './scripts/governance/genesis/observations.mjs'
import {discoverConsumers} from './scripts/governance/model/consumers.mjs'
console.log(JSON.stringify(discoverConsumers(readCheckoutSnapshot(process.argv[1]))))
"""
    observed = subprocess.run(
        ["node", "--input-type=module", "-e", script, str(root)],
        cwd=REPOSITORY_ROOT,
        capture_output=True,
        text=True,
        check=True,
    )
    owned = {"governance/state.json", "governance/consumers.json", "governance/STATE.md"}
    assert {
        row["path"]: row["factClasses"]
        for row in json.loads(observed.stdout)
        if row["path"] not in owned
    } == expected_claims
    assert {path: row["factClasses"] for path, row in rows.items()} == {
        path: expected_claims.get(path, []) for path in expected_paths
    }
    assert registry(root)["attestations"] == {"genesis": {}}
    assert not (root / "governance/genesis-source-manifest.json").exists()
    assert_valid(root, REGISTRY_PATH)
    assert run_renderer(root, "check").returncode == 0
    base = commit_registry(root, registry(root), "TEST structurally complete predecessor")
    target = commit_registry(root, registry(root), "TEST unchanged target")
    assert assert_history_clean(root, base=base, target=target)["comparison"] == "pairwise"


def test_canonical_fixture_missing_consumers_still_refuses_adv_g46(
    tmp_path: Path, pr131_stopped_subject: tuple[Path, dict[str, Any]]
) -> None:
    # The preserved task-8.5 entry point makes the artifact mandatory even on
    # main before activation. No test-only bypass or synthesized manifest.
    implementation, _evidence = pr131_stopped_subject
    root = history_repository(tmp_path)
    (root / "governance/consumers.json").unlink()
    result, payload = pr131_current(root, implementation)
    assert result.returncode != 0
    assert {problem["code"] for problem in payload["problems"]} == {"ADV-G46"}
    assert payload["problems"][0]["path"] == "governance/consumers.json"


def test_pr2_completion_boundary_has_no_canonical_registry(tmp_path: Path) -> None:
    """Prove the real frozen candidate's PR-2 boundary, even after promotion.

    Canonical authority first appears in PR-3. Reconstruct the pre-activation
    fixture through the shared lifecycle loader; do not require a promoted
    subject checkout to remain forever at its earlier PR-2 phase.
    """
    root = isolated_genesis(tmp_path, "pr2-completion-boundary")
    tracked = git(root, "ls-files", "governance").splitlines()
    assert tracked == [], tracked
    assert not (root / "governance").exists()
    frozen, layout = frozen_candidate(root)
    assert layout == "pre-promotion"
    assert frozen == frozen_candidate()[0]
    assert set(frozen) == set(PROMOTION_MEMBERS)
    for name, promoted in PROMOTION_MEMBERS.items():
        assert (root / "tests/fixtures/governance/candidate" / name).read_bytes() == frozen[name]
        assert not (root / promoted).exists()
    assert json.loads(frozen["state.json"])["attestations"] == {"genesis": {}}


# --- 4.2 · explicit base selection -----------------------------------------


def test_adv_g21_the_base_is_explicit_and_has_no_fallback(tmp_path: Path) -> None:
    root, base, target = two_revisions(tmp_path, lambda root, state: None)

    # No base at all: the checker infers none.
    result, payload = run_history(root, base=None, target=target)
    assert result.returncode != 0
    assert {problem["code"] for problem in payload["problems"]} == {"ADV-G21"}
    assert "infers none" in payload["problems"][0]["message"]

    # An unresolvable base is a refusal, never a fallback to merge-base or HEAD~1.
    for unusable in ["0" * 40, "refs/heads/does-not-exist", "not a revision"]:
        payload = assert_history_refused(root, "ADV-G21", base=unusable, target=target)
        assert payload["comparison"] == "refused"

    # A name that resolves to a NON-commit is answered, and the answer is no.
    blob = git(root, "rev-parse", "HEAD:" + REGISTRY_PATH)
    assert_history_refused(root, "ADV-G21", base=blob, target=target)

    assert assert_history_clean(root, base=base, target=target)["comparison"] == "pairwise"


def test_adv_g21_a_self_selecting_window_is_refused(tmp_path: Path) -> None:
    """A window containing no change proves nothing, so it may not pass."""
    root, base, target = two_revisions(tmp_path, lambda root, state: None)
    payload = assert_history_refused(root, "ADV-G21", base=target, target=target)
    assert any("selects the target revision itself" in p["message"] for p in payload["problems"])
    # And the same revision reached by a different name is still the same revision.
    assert_history_refused(root, "ADV-G21", base="HEAD", target=target)
    assert_history_clean(root, base=base, target=target)


# --- 4.2 · decision history ------------------------------------------------


def accepted_registry(root: Path) -> dict[str, Any]:
    """The fixture registry with ADR-0001 accepted, committed-ready."""
    state = registry(root)
    adr = state["adrs"][0]
    document = root / adr["path"]
    document.write_text(
        document.read_text(encoding="utf-8").replace("Proposed", "Accepted", 1)
        + "\n- **Accepted:** 2026-08-30\n- **Decider:** @owner\n"
        + "\n- **Closes:** [U4](unresolved.md#u4)\n",
        encoding="utf-8",
    )
    adr["lifecycle"] = "Accepted"
    adr["resolves"] = ["U4"]
    adr["acceptance"] = {
        "transitionDigest": "0" * 64,
        "contentDigest": hashlib.sha256(document.read_bytes()).hexdigest(),
        "reviewedIdentity": {"class": "external-git-commit", "value": "1" * 40},
        "actor": "@owner",
        "outcome": "accepted",
        "decisionDate": "2026-08-30",
        "authority": {
            "type": "github-issue",
            "repository": "pulse-ops-ai/secure-home-agent-platform",
            "number": 106,
        },
    }
    write_state(root, state, REGISTRY_PATH)
    add_fixture_consumer(
        root,
        fixture_consumer_row(
            adr["path"], ["decision-lifecycle", "question-resolution"], "retained-semantic-prose"
        ),
        replace=True,
    )
    return bind_acceptance_digest(root, state, 0, path=REGISTRY_PATH)


def introduce_decision(root: Path, state: dict[str, Any], lifecycle: str) -> None:
    """Introduce a fixture ADR without manufacturing a Proposed predecessor."""
    adr = {
        **state["adrs"][0],
        "id": "ADR-0002",
        "path": "adr2.md",
        "lifecycle": lifecycle,
        "resolves": ["U4"] if lifecycle == "Accepted" else [],
        "supersedes": [],
        "acceptance": None,
    }
    header = "Accepted" if lifecycle == "Superseded" else lifecycle
    text = f"# ADR-0002: Fixture decision\n\n- **Status:** {header}\n\n## Decision\n"
    if lifecycle != "Proposed":
        closes = "[U4](unresolved.md#u4)" if lifecycle == "Accepted" else "no unresolved decision"
        text += f"\n- **{header}:** 2026-08-30\n- **Decider:** @owner\n- **Closes:** {closes}\n"
        adr["acceptance"] = {
            "transitionDigest": "0" * 64,
            "contentDigest": hashlib.sha256(text.encode()).hexdigest(),
            "reviewedIdentity": {"class": "external-git-commit", "value": "1" * 40},
            "actor": "@owner",
            "outcome": header.lower(),
            "decisionDate": "2026-08-30",
            "authority": {
                "type": "github-issue",
                "repository": "pulse-ops-ai/secure-home-agent-platform",
                "number": 106,
            },
        }
    (root / adr["path"]).write_text(text, encoding="utf-8")
    state["adrs"].append(adr)
    add_fixture_consumer(
        root,
        fixture_consumer_row(
            adr["path"],
            ["decision-lifecycle", "question-resolution"]
            if lifecycle == "Accepted"
            else ["decision-lifecycle"],
            "retained-semantic-prose",
        ),
    )


@pytest.mark.parametrize("lifecycle", ["Accepted", "Rejected", "Superseded"])
@pytest.mark.parametrize("rebind", [False, True], ids=["zero-digest", "recomputed-digest"])
def test_adv_g08_target_only_terminal_decisions_are_refused(
    tmp_path: Path, lifecycle: str, rebind: bool
) -> None:
    root = history_repository(tmp_path, "terminal-introduction")
    before = registry(root)
    assert_valid(root, REGISTRY_PATH)
    base = git(root, "rev-parse", "HEAD")
    # A Superseded target also needs a current Accepted successor to make the
    # single snapshot valid. It still has no prior Accepted revision.
    state = accepted_registry(root) if lifecycle == "Superseded" else registry(root)
    introduce_decision(root, state, lifecycle)
    if lifecycle == "Superseded":
        state["adrs"][0]["supersedes"] = ["ADR-0002"]
        document = root / state["adrs"][0]["path"]
        document.write_text(document.read_text() + "\n- **Supersedes:** [ADR-0002](adr2.md)\n")
        state["adrs"][0]["acceptance"]["contentDigest"] = hashlib.sha256(
            document.read_bytes()
        ).hexdigest()
    # A forged but mathematically correct Proposed->terminal preimage cannot
    # supply the absent predecessor. Bind the real successor transition too.
    script = """
import fs from 'node:fs'
import {transitionDigest,primitiveDigest,relationshipDigest}
  from './scripts/governance/model/index.mjs'
const {before,state,rebind}=JSON.parse(fs.readFileSync(0,'utf8'))
for (const adr of state.adrs) {
  if (!adr.acceptance || (!rebind && adr.id === 'ADR-0002')) continue
  adr.acceptance.transitionDigest=transitionDigest({schemaVersion:state.schemaVersion,
    priorStateDigest:primitiveDigest(before),targetPrimitiveDigest:primitiveDigest(state),
    subject:adr.id,from:'Proposed',to:adr.lifecycle,
    contentDigest:adr.acceptance.contentDigest,relationshipDigest:relationshipDigest(state)})
}
console.log(JSON.stringify(state))
"""
    result = subprocess.run(
        ["node", "--input-type=module", "-e", script],
        cwd=REPOSITORY_ROOT,
        input=json.dumps({"before": before, "state": state, "rebind": rebind}),
        capture_output=True,
        text=True,
        check=True,
    )
    target = commit_registry(
        root, json.loads(result.stdout), "hostile terminal first appearance", render=True
    )
    current = assert_valid(root, REGISTRY_PATH)
    if lifecycle == "Accepted":
        assert current["derived"]["questions"]["U4"]["resolved"] is True
        assert current["derived"]["gates"]["runner/GATE-U4"]["satisfied"] is True
    payload = assert_history_refused(root, "ADV-G08", base=base, target=target)
    assert {p["code"] for p in payload["problems"]} == {"ADV-G08"}
    assert any(p["path"] == "$.adrs.ADR-0002.lifecycle" for p in payload["problems"])


def test_a_target_only_proposed_decision_is_legal(attested_genesis: Path) -> None:
    # This positive crosses the canonical surface gate. A genesis-free model
    # fixture without consumers cannot represent an activated predecessor.
    root = attested_genesis
    base = git(root, "rev-parse", "HEAD")
    state = introduce_proposed_consumer(root)
    rendered = run_renderer(root, "write")
    assert rendered.returncode == 0, rendered.stderr
    assert_valid(root, REGISTRY_PATH)
    target = commit_registry(root, state, "introduce Proposed decision")
    assert assert_history_clean(root, base=base, target=target)["comparison"] == "pairwise"


@pytest.mark.parametrize("regressed", ["Proposed", "Rejected"])
def test_adv_g08_an_accepted_decision_cannot_regress(tmp_path: Path, regressed: str) -> None:
    root = history_repository(tmp_path, "regress-" + regressed)
    accepted_registry(root)
    base = commit_registry(root, registry(root), "accepted", render=True)

    state = registry(root)
    state["adrs"][0]["lifecycle"] = regressed
    document = root / state["adrs"][0]["path"]
    document.write_text(
        document.read_text(encoding="utf-8").replace("Accepted", regressed, 1), encoding="utf-8"
    )
    state["adrs"][0]["acceptance"]["contentDigest"] = hashlib.sha256(
        document.read_bytes()
    ).hexdigest()
    state["adrs"][0]["acceptance"]["outcome"] = (
        "rejected" if regressed == "Rejected" else "accepted"
    )
    commit_registry(root, state, "regress the decision")

    payload = assert_history_refused(root, "ADV-G08", base=base)
    assert any("not a legal decision transition" in p["message"] for p in payload["problems"])


def test_adv_g04h_accepted_bytes_and_the_recorded_digest_cannot_move_together(
    tmp_path: Path,
) -> None:
    """The attack the one-revision checker cannot see.

    Rewriting the accepted document AND its recorded digest leaves a
    self-consistent snapshot: every current-revision check passes, because the
    digest really does describe the bytes on disk. Only the prior revision knows
    the bytes were different.
    """
    root = history_repository(tmp_path, "bytes")
    accepted_registry(root)
    base = commit_registry(root, registry(root), "accepted", render=True)

    state = registry(root)
    document = root / state["adrs"][0]["path"]
    document.write_text(
        document.read_text(encoding="utf-8") + "\nsilently added after acceptance\n",
        encoding="utf-8",
    )
    state["adrs"][0]["acceptance"]["contentDigest"] = hashlib.sha256(
        document.read_bytes()
    ).hexdigest()
    target = commit_registry(
        root, state, "rewrite accepted bytes and the digest together", render=True
    )

    # The target is internally consistent: the one-revision checker accepts it.
    single = subprocess.run(
        ["node", str(CHECKER), "--root", str(root), "--state", REGISTRY_PATH, "--json"],
        cwd=REPOSITORY_ROOT,
        capture_output=True,
        text=True,
    )
    assert single.returncode == 0, single.stdout

    assert_history_refused(root, "ADV-G40", base=base, target=target)


def test_adv_g40_acceptance_evidence_of_a_decided_adr_is_immutable(tmp_path: Path) -> None:
    root = history_repository(tmp_path, "evidence")
    accepted_registry(root)
    base = commit_registry(root, registry(root), "accepted", render=True)

    state = registry(root)
    state["adrs"][0]["acceptance"]["actor"] = "@someone-else"
    # Deliberately disagrees with the governed header (ADV-G99) as well as history.
    commit_registry(root, state, "rewrite the acceptance actor")
    assert_history_refused(root, "ADV-G40", base=base)


def test_adv_g35_a_resolved_questions_resolver_cannot_disappear(tmp_path: Path) -> None:
    root = history_repository(tmp_path, "resolver")
    accepted_registry(root)
    base = commit_registry(root, registry(root), "accepted, U4 resolved", render=True)
    assert registry(root)["adrs"][0]["resolves"] == ["U4"]

    state = registry(root)
    state["adrs"][0]["resolves"] = []
    document = root / state["adrs"][0]["path"]
    document.write_text(
        document.read_text(encoding="utf-8").replace(
            "- **Closes:** [U4](unresolved.md#u4)", "- **Closes:** no unresolved decision"
        ),
        encoding="utf-8",
    )
    state["adrs"][0]["acceptance"]["contentDigest"] = hashlib.sha256(
        document.read_bytes()
    ).hexdigest()
    commit_registry(root, state, "drop the resolver relationship", render=True)

    # Both the disappearance and the acceptance-record mutation are reported:
    # one rule does not excuse the other.
    assert_history_refused(root, "ADV-G35", "ADV-G40", base=base)


def test_adv_g34_a_record_cannot_be_deleted_or_renumbered(tmp_path: Path) -> None:
    cases: list[tuple[str, Callable[[dict[str, Any]], None]]] = [
        ("landings", lambda state: state["landings"].clear()),
        ("gates", lambda state: state["gates"].clear()),
        ("questions", lambda state: state["questions"].clear()),
    ]
    for collection, mutate in cases:
        root = history_repository(tmp_path, "delete-" + collection)
        base = commit_registry(root, registry(root), "base")
        state = registry(root)
        mutate(state)
        # Removing a question orphans the gate predicate; removing a gate is
        # clean. Either way the pairwise fact is the deletion.
        if collection == "questions":
            state["gates"].clear()
        if collection == "gates":
            pass
        commit_registry(root, state, "delete " + collection, render=True)
        assert_history_refused(root, "ADV-G34", base=base)


# --- 4.2 · rule inputs are immutable in place ------------------------------


@pytest.mark.parametrize(
    ("code", "mutate"),
    [
        ("ADV-G11", lambda state: state["gates"][0]["predicate"].__setitem__("question", "U6")),
        ("ADV-G13", lambda state: state["landings"][0].__setitem__("requires", [])),
        (
            "ADV-G14",
            lambda state: state["landings"][0]["authorityAnchor"].__setitem__("number", 999),
        ),
        ("ADV-G15", lambda state: state["landings"][0].__setitem__("kind", "spike-landing")),
        (
            "ADV-G15",
            lambda state: state["landings"][0]["delivery"].__setitem__(
                "completionPolicy", "reviewed-spike-evidence-v1"
            ),
        ),
    ],
)
def test_rule_inputs_cannot_be_mutated_in_place(tmp_path: Path, code: str, mutate: Any) -> None:
    """ADV-G11/G13/G14/G15 — one mechanism, distinct refusals."""
    root = history_repository(tmp_path, "rule-" + code + str(abs(hash(str(mutate))))[:6])
    state = registry(root)
    # A second question, so a repointed predicate stays EVALUABLE: otherwise the
    # target is refused for being unevaluable and the rule-input mutation this
    # case exists to prove is never reached.
    state["questions"].append(
        {
            "id": "U6",
            "anchor": "unresolved.md#u6",
            "title": "A second open question",
            "severity": "medium",
        }
    )
    (root / "unresolved.md").write_text(
        (root / "unresolved.md").read_text(encoding="utf-8")
        + "\n## U6\n\nA second open question\n",
        encoding="utf-8",
    )
    # A prerequisite, so its removal is observable.
    state["landings"][0]["requires"] = ["runner/GATE-U4"]
    base = commit_registry(root, state, "base with a prerequisite", render=True)

    state = registry(root)
    mutate(state)
    # Kind/policy disagreement deliberately invalidates the current snapshot.
    commit_registry(root, state, "mutate a rule input", render=code != "ADV-G15")
    assert_history_refused(root, code, base=base)


# --- 4.2 · delivery succession --------------------------------------------


def delivery_history_repository(tmp_path: Path, name: str) -> tuple[Path, dict[str, Any]]:
    """A real repository carrying the registry AND a real archived package."""
    root = tmp_path / name
    shutil.copytree(FIXTURE_ROOT, root)
    (root / "governance").mkdir()
    (root / REGISTRY_PATH).write_text(
        (root / "state.json").read_text(encoding="utf-8"), encoding="utf-8"
    )
    (root / "state.json").unlink()
    install_fixture_governance_surfaces(root)
    render_fixture_registry(root)
    built = build_archived_repository(root)
    # These literal archive members carry test review prose, not live claims.
    for name in [*PLANNING_MEMBERS, *NON_PLANNING_MEMBERS, REVIEW_FILE]:
        add_fixture_consumer(
            root, fixture_consumer_row(f"{ARCHIVE_ROOT}/{name}", [], "not-a-governance-consumer")
        )
    return root, built


def test_ex_g27_a_legal_completion_transition_passes(tmp_path: Path) -> None:
    """The positive control. Without it every refusal below could be vacuous."""
    root, built = delivery_history_repository(tmp_path, "complete")
    base = commit_registry(root, registry(root), "planned")
    assert registry(root)["landings"][0]["delivery"]["lifecycle"] == "Planned"

    complete_state(root, built=built, path=REGISTRY_PATH)
    render_fixture_registry(root)
    git(root, "add", "-A")
    git(root, "commit", "-qm", "complete the landing")

    payload = assert_history_clean(root, base=base)
    assert payload["comparison"] == "pairwise"


def test_adv_g15_a_policy_cannot_be_changed_during_completion(tmp_path: Path) -> None:
    root, built = delivery_history_repository(tmp_path, "policy-swap")
    state = registry(root)
    state["landings"][0]["delivery"]["completionPolicy"] = "reviewed-spike-evidence-v1"
    state["landings"][0]["kind"] = "spike-landing"
    base = commit_registry(root, state, "planned as a spike landing", render=True)

    # The completion arrives AND the policy changes with it.
    state = registry(root)
    state["landings"][0]["kind"] = "implementation-landing"
    state["landings"][0]["delivery"]["completionPolicy"] = "reviewed-delivery-v1"
    write_state(root, state, REGISTRY_PATH)
    complete_state(root, built=built, path=REGISTRY_PATH)
    render_fixture_registry(root)
    git(root, "add", "-A")
    git(root, "commit", "-qm", "complete, changing the policy")

    assert_history_refused(root, "ADV-G15", base=base)


def test_adv_g29_terminal_delivery_evidence_is_immutable(tmp_path: Path) -> None:
    root, built = delivery_history_repository(tmp_path, "terminal")
    complete_state(root, built=built, path=REGISTRY_PATH)
    render_fixture_registry(root)
    git(root, "add", "-A")
    git(root, "commit", "-qm", "completed")
    base = git(root, "rev-parse", "HEAD")

    # Mutated: the attestation actor is provenance the envelope pins.
    state = registry(root)
    state["landings"][0]["delivery"]["completion"]["attestation"]["actor"] = "@someone-else"
    commit_registry(root, state, "rewrite terminal evidence", render=True)
    assert_history_refused(root, "ADV-G29", base=base)

    # Removed: a terminal envelope cannot be dropped by regressing the lifecycle.
    root, built = delivery_history_repository(tmp_path, "terminal-removed")
    complete_state(root, built=built, path=REGISTRY_PATH)
    render_fixture_registry(root)
    git(root, "add", "-A")
    git(root, "commit", "-qm", "completed")
    base = git(root, "rev-parse", "HEAD")
    state = registry(root)
    state["landings"][0]["delivery"]["lifecycle"] = "Planned"
    state["landings"][0]["delivery"]["completion"] = None
    commit_registry(root, state, "un-complete the landing", render=True)
    payload = assert_history_refused(root, "ADV-G29", base=base)
    assert any("terminal" in problem["message"] for problem in payload["problems"])


def test_ex_g25_withdrawal_succession_is_proved_pairwise(tmp_path: Path) -> None:
    for source in ["Planned", "InProgress"]:
        root = history_repository(tmp_path, "withdraw-" + source)
        state = registry(root)
        state["landings"][0]["delivery"]["lifecycle"] = source
        base = commit_registry(root, state, "base " + source, render=True)

        withdrawn_state(root, REGISTRY_PATH)
        state = registry(root)
        state["landings"][0]["delivery"]["withdrawal"]["from"] = source
        bind_withdrawal_digest(root, state, REGISTRY_PATH)
        render_fixture_registry(root)
        git(root, "add", "-A")
        git(root, "commit", "-qm", "withdraw")
        payload = assert_history_clean(root, base=base)
        assert payload["comparison"] == "pairwise"


def test_adv_g75_an_illegal_withdrawal_source_lifecycle_is_refused(tmp_path: Path) -> None:
    """Target-state validity cannot infer a legal predecessor.

    The withdrawn target is perfectly well formed on its own; only the base
    revision knows the landing was already `Complete`.
    """
    root, built = delivery_history_repository(tmp_path, "withdraw-complete")
    complete_state(root, built=built, path=REGISTRY_PATH)
    render_fixture_registry(root)
    git(root, "add", "-A")
    git(root, "commit", "-qm", "completed")
    base = git(root, "rev-parse", "HEAD")

    state = registry(root)
    state["landings"][0]["delivery"]["lifecycle"] = "Planned"
    state["landings"][0]["delivery"]["completion"] = None
    write_state(root, state, REGISTRY_PATH)
    withdrawn_state(root, REGISTRY_PATH)
    render_fixture_registry(root)
    git(root, "add", "-A")
    git(root, "commit", "-qm", "withdraw a completed landing")

    payload = assert_history_refused(root, "ADV-G75", base=base)
    assert any("Planned or InProgress base" in p["message"] for p in payload["problems"])


def test_adv_g75_a_withdrawal_envelope_cannot_claim_a_source_it_did_not_have(
    tmp_path: Path,
) -> None:
    root = history_repository(tmp_path, "withdraw-from")
    base = commit_registry(root, registry(root), "planned")

    withdrawn_state(root, REGISTRY_PATH)
    state = registry(root)
    state["landings"][0]["delivery"]["withdrawal"]["from"] = "InProgress"
    bind_withdrawal_digest(root, state, REGISTRY_PATH)
    render_fixture_registry(root)
    git(root, "add", "-A")
    git(root, "commit", "-qm", "withdraw claiming InProgress")

    assert_history_refused(root, "ADV-G75", base=base)


def test_adv_g29_terminal_withdrawal_evidence_is_immutable(tmp_path: Path) -> None:
    root = history_repository(tmp_path, "withdrawn-terminal")
    withdrawn_state(root, REGISTRY_PATH)
    render_fixture_registry(root)
    git(root, "add", "-A")
    git(root, "commit", "-qm", "withdrawn")
    base = git(root, "rev-parse", "HEAD")

    state = registry(root)
    state["landings"][0]["delivery"]["withdrawal"]["attestation"]["actor"] = "@someone-else"
    commit_registry(root, state, "rewrite withdrawal evidence", render=True)
    assert_history_refused(root, "ADV-G29", base=base)


# --- 4.2 · post-genesis node identity --------------------------------------


def replacement_pair(root: Path, state: dict[str, Any], old_id: str, new_id: str) -> dict[str, Any]:
    """Add `new_id` as a sanctioned replacement of `old_id`, digest bound."""
    old = next(node for node in state["landings"] if node["id"] == old_id)
    replacement = json.loads(json.dumps(old))
    replacement["id"] = new_id
    replacement["replaces"] = old_id
    # `replaces` and `replacement` are paired on the NEW identity: the envelope
    # is the evidence for the transition that introduced it.
    replacement["replacement"] = {
        "digest": "0" * 64,
        "attestation": {
            "digest": "0" * 64,
            "actor": "@owner",
            "at": "2026-08-30T12:00:00Z",
            "outcome": "replaced",
            "authority": {
                "type": "github-issue",
                "repository": "pulse-ops-ai/secure-home-agent-platform",
                "number": 106,
            },
        },
    }
    replacement["delivery"] = {
        "lifecycle": "Planned",
        "completionPolicy": old["delivery"]["completionPolicy"],
        "completion": None,
        "withdrawal": None,
    }
    state["landings"].append(replacement)
    return state


def bind_replacements(root: Path, state: dict[str, Any]) -> dict[str, Any]:
    script = """
import fs from 'node:fs'
import { replacementDigest } from './scripts/governance/model/index.mjs'
const state = JSON.parse(fs.readFileSync(0, 'utf8'))
const nodes = [...state.gates, ...state.landings]
for (const node of nodes) {
  if (!node.replacement || node.replaces === null) continue
  const oldNode = nodes.find((member) => member.id === node.replaces)
  const digest = replacementDigest(oldNode, node)
  node.replacement.digest = digest
  node.replacement.attestation.digest = digest
}
process.stdout.write(JSON.stringify(state))
"""
    updated = subprocess.run(
        ["node", "--input-type=module", "-e", script],
        cwd=REPOSITORY_ROOT,
        input=json.dumps(state),
        capture_output=True,
        text=True,
        check=True,
    )
    return cast(dict[str, Any], json.loads(updated.stdout))


def test_ex_g26_a_legal_replacement_first_appearance_passes(tmp_path: Path) -> None:
    root = history_repository(tmp_path, "replace-legal")
    base = commit_registry(root, registry(root), "base")

    state = bind_replacements(
        root, replacement_pair(root, registry(root), "runner/L8", "runner/L8-v2")
    )
    commit_registry(root, state, "replace runner/L8", render=True)
    assert_history_clean(root, base=base)


def test_adv_g16_an_unlinked_post_genesis_identity_is_refused(tmp_path: Path) -> None:
    root = history_repository(tmp_path, "replace-unlinked")
    base = commit_registry(root, registry(root), "base")

    state = registry(root)
    fresh = json.loads(json.dumps(state["landings"][0]))
    fresh["id"] = "runner/L11"
    fresh["requires"] = []
    state["landings"].append(fresh)
    # L11 is also outside the fixture's identifier vocabulary (ADV-G12).
    commit_registry(root, state, "introduce a brand new landing")

    payload = assert_history_refused(root, "ADV-G16", base=base)
    assert any("without a replacement relationship" in p["message"] for p in payload["problems"])


def test_adv_g16_a_replacement_target_must_have_been_current_in_the_base(
    tmp_path: Path,
) -> None:
    """The fact only a second revision holds.

    The target also violates the one-direct-successor rule (ADV-G66). The
    independent pairwise fact remains that runner/L8 was not current BEFORE
    this change; do not manufacture projections for the malformed target.
    """
    root = history_repository(tmp_path, "replace-stale")
    state = bind_replacements(
        root, replacement_pair(root, registry(root), "runner/L8", "runner/L8-v2")
    )
    base = commit_registry(root, state, "L8 already replaced by L8a", render=True)

    # A second replacement naming the ALREADY non-current runner/L8.
    state = registry(root)
    state = replacement_pair(root, state, "runner/L8", "runner/L8-v3")
    commit_registry(root, bind_replacements(root, state), "replace an already-replaced identity")

    payload = assert_history_refused(root, "ADV-G16", base=base)
    assert any("non-current in the base revision" in p["message"] for p in payload["problems"])


def test_adv_g16_an_existing_replacement_relationship_cannot_be_edited(
    tmp_path: Path,
) -> None:
    root = history_repository(tmp_path, "replace-edited")
    state = bind_replacements(
        root, replacement_pair(root, registry(root), "runner/L8", "runner/L8-v2")
    )
    base = commit_registry(root, state, "L8 replaced", render=True)

    state = registry(root)
    for landing in state["landings"]:
        if landing["id"] == "runner/L8-v2":
            landing["replaces"] = None
    commit_registry(root, state, "detach the replacement relationship")
    assert_history_refused(root, "ADV-G16", base=base)


# --- 4.2 · authorization records -------------------------------------------


def test_adv_g18_an_authorization_record_is_refused_as_an_introduction(
    tmp_path: Path,
) -> None:
    """Both facts are reported: the unknown field, and that it was INTRODUCED.

    The current model can say the field is unknown. Only a second revision can
    say it appeared — which is the fact a reviewer needs.
    """
    root = history_repository(tmp_path, "authorization")
    base = commit_registry(root, registry(root), "base")

    state = registry(root)
    state["landings"][0]["authorizationEvidence"] = {
        "actor": "@owner",
        "outcome": "authorized",
    }
    commit_registry(root, state, "introduce an authorization record")

    payload = assert_history_refused(root, "ADV-G18", "ADV-G02", base=base)
    assert any("was introduced" in p["message"] for p in payload["problems"])


# --- 4.2 · the one genesis exception, admitted by binding -------------------


def registry_less_repository(tmp_path: Path, name: str) -> tuple[Path, str]:
    """A registry-less repository with real source/freeze/freshness proof inputs."""
    root = isolated_genesis(tmp_path, name)
    return root, git(root, "rev-parse", "HEAD")


def activate(root: Path, base: str, **overrides: Any) -> str:
    state = install_test_genesis(root, base)
    state["attestations"]["genesis"].update(overrides)
    return commit_registry(root, state, "activation")


def test_the_bound_activation_revision_is_the_one_genesis_exception(tmp_path: Path) -> None:
    root, base = registry_less_repository(tmp_path, "genesis-legal")
    activate(root, base)
    payload = assert_history_clean(root, base=base)
    assert payload["comparison"] == "genesis"


def test_adv_g58_an_unbound_registry_less_base_cannot_claim_the_exception(
    tmp_path: Path,
) -> None:
    """Absence is not a binding.

    Every commit before activation lacks a registry, so if absence alone
    qualified, any of them could be supplied as the exceptional base.
    """
    root, base = registry_less_repository(tmp_path, "genesis-unbound")
    (root / "note.md").write_text("another pre-activation commit\n", encoding="utf-8")
    git(root, "add", "-A")
    git(root, "commit", "-qm", "a second registry-less commit")
    older = base
    newer = git(root, "rev-parse", "HEAD")
    activate(root, newer)

    assert_history_clean(root, base=newer)
    payload = assert_history_refused(root, "ADV-G58", base=older)
    assert any("not the bound activation base" in p["message"] for p in payload["problems"])


@pytest.mark.parametrize(
    ("label", "overrides"),
    [
        ("stale-freshness", {"activationFreshness": {"outcome": "stale", "digest": "5" * 64}}),
        ("wrong-base", {"activationBaseCommit": "9" * 40}),
    ],
)
def test_adv_g58_the_exception_requires_the_complete_binding(
    tmp_path: Path, label: str, overrides: dict[str, Any]
) -> None:
    root, base = registry_less_repository(tmp_path, "genesis-" + label)
    activate(root, base, **overrides)
    assert_history_refused(root, "ADV-G58", base=base)


def test_adv_g41_a_registry_appearing_without_genesis_evidence_is_refused(
    tmp_path: Path,
) -> None:
    root, base = registry_less_repository(tmp_path, "genesis-absent")
    state = load_state(root, "tests/fixtures/governance/candidate/state.json")
    (root / "governance").mkdir(exist_ok=True)
    shutil.copyfile(
        root / "tests/fixtures/governance/candidate/source-manifest.json",
        root / "governance/genesis-source-manifest.json",
    )
    commit_registry(root, state, "registry with an empty genesis attestation")
    payload = assert_history_refused(root, "ADV-G41", base=base)
    assert any("records no genesis attestation" in p["message"] for p in payload["problems"])


def test_adv_g41_and_g59_a_replacement_activation_is_not_a_second_genesis(
    tmp_path: Path,
) -> None:
    """A registry-less base whose ancestry once held a registry is a revert.

    Version one defines no reactivation, and the difference between "before the
    first activation" and "after a revert" is a fact about the ancestry, not
    about the base's own tree.
    """
    root, first_base = registry_less_repository(tmp_path, "reactivation")
    activate(root, first_base)
    first_state = registry(root)

    # Revert: the registry is deleted.
    (root / REGISTRY_PATH).unlink()
    (root / "governance/genesis-source-manifest.json").unlink()
    git(root, "add", "-A")
    git(root, "commit", "-qm", "revert the activation")
    reverted = git(root, "rev-parse", "HEAD")

    # Deliberately forge a second activation. This is NOT a positive installer:
    # the post-revert revision cannot supply a pre-promotion frozen candidate.
    first_state["attestations"]["genesis"]["activationBaseCommit"] = reverted
    rehash_outer(first_state)
    write_state(
        root,
        json.loads(
            git(
                root,
                "show",
                first_base + ":tests/fixtures/governance/candidate/source-manifest.json",
            )
        ),
        "governance/genesis-source-manifest.json",
    )
    commit_registry(root, first_state, "HOSTILE second genesis after revert")

    payload = assert_history_refused(root, "ADV-G41", "ADV-G59", base=reverted)
    assert any("post-activation" in p["message"] for p in payload["problems"])
    assert any("no reactivation protocol" in p["message"] for p in payload["problems"])


# --- 4.1 · the adapter carries no rules ------------------------------------


HISTORY_ADAPTER = REPOSITORY_ROOT / "scripts/governance/history/index.mjs"
GIT_TREE_ADAPTER = REPOSITORY_ROOT / "scripts/governance/git-tree/index.mjs"

#: Vocabulary that would mean a governance RULE had moved into the adapter.
RULE_VOCABULARY = [
    "Accepted",
    "Proposed",
    "Rejected",
    "Superseded",
    "Complete",
    "Withdrawn",
    "regression",
    "reviewed-delivery-v1",
    "reviewed-spike-evidence-v1",
    "ADV-G",
    "activationBaseCommit",
]


def test_mut_g06_a_rule_moved_into_the_history_adapter_is_detected() -> None:
    """The boundary, and proof the boundary test can fail.

    First the real adapter is checked. Then a rule is planted in a copy and the
    same check is run over it — otherwise a scan that matched nothing would look
    identical to a scan that could never match.
    """
    source = HISTORY_ADAPTER.read_text(encoding="utf-8")
    found = [word for word in RULE_VOCABULARY if word in source]
    assert found == [], found

    planted = source.replace(
        "  const reader = {",
        "  const reader = {\n    isRegression(from, to) {\n"
        "      return from === 'Accepted' && to === 'Proposed'\n    },",
        1,
    )
    assert planted != source, "the mutation did not change the subject bytes"
    replanted = [word for word in RULE_VOCABULARY if word in planted]
    assert "Accepted" in replanted and "Proposed" in replanted, replanted


def test_the_two_adapters_agree_on_which_git_failures_are_answers() -> None:
    """One Git, one vocabulary for 'that name does not resolve'.

    Two adapters that classified the same stderr differently would disagree
    about whether a required absence had been observed or merely not looked for.
    """
    pattern = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            "import { EXPECTED_MISS_PATTERN } from './scripts/governance/history/index.mjs'\n"
            "process.stdout.write(EXPECTED_MISS_PATTERN)",
        ],
        cwd=REPOSITORY_ROOT,
        capture_output=True,
        text=True,
        check=True,
    ).stdout
    assert pattern, "the history adapter exports no miss vocabulary"
    assert pattern in GIT_TREE_ADAPTER.read_text(encoding="utf-8"), pattern


# ===========================================================================
# PR-2 · Task 5 — renderer and query
# ===========================================================================

BEGIN = "<!-- governance:begin {} -->"
END = "<!-- governance:end {} -->"


def projection_root(tmp_path: Path, name: str = "projections") -> Path:
    """A root carrying the registry and every registered projection target."""
    root = tmp_path / name
    shutil.copytree(FIXTURE_ROOT, root)
    (root / "governance").mkdir()
    (root / REGISTRY_PATH).write_text(
        (root / "state.json").read_text(encoding="utf-8"), encoding="utf-8"
    )
    (root / "state.json").unlink()
    install_fixture_governance_surfaces(root)
    return root


def run_renderer(root: Path, mode: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["node", str(RENDERER), "--root", str(root), "--state", REGISTRY_PATH, "--" + mode],
        cwd=REPOSITORY_ROOT,
        capture_output=True,
        text=True,
    )


def target_bytes(root: Path) -> dict[str, bytes]:
    return {
        name: (root / name).read_bytes()
        for name in [
            "governance/STATE.md",
            "docs/decisions/INDEX.md",
            "docs/architecture/unresolved-decisions.md",
        ]
        if (root / name).exists()
    }


def test_ex_g11_check_is_a_byte_exact_no_op_and_writes_nothing(tmp_path: Path) -> None:
    root = projection_root(tmp_path)

    # Before any write, `--check` fails — and changes nothing on disk.
    before = target_bytes(root)
    failed = run_renderer(root, "check")
    assert failed.returncode != 0, failed.stdout
    assert "ADV-G36" in failed.stderr, failed.stderr
    assert target_bytes(root) == before, "--check wrote to the working tree"
    assert not (root / "governance/STATE.md").exists()

    # Write mode is the separate invocation that changes bytes.
    written = run_renderer(root, "write")
    assert written.returncode == 0, written.stderr
    assert (root / "governance/STATE.md").exists()

    # Now `--check` is a no-op, and still writes nothing.
    after = target_bytes(root)
    clean = run_renderer(root, "check")
    assert clean.returncode == 0, clean.stderr
    assert "byte-for-byte no-op" in clean.stdout
    assert target_bytes(root) == after

    # Idempotent: a second write changes nothing either.
    assert run_renderer(root, "write").returncode == 0
    assert target_bytes(root) == after


def test_adv_g36_a_hand_edited_generated_region_is_detected(tmp_path: Path) -> None:
    root = projection_root(tmp_path)
    assert run_renderer(root, "write").returncode == 0

    index = root / "docs/decisions/INDEX.md"
    index.write_text(
        index.read_text(encoding="utf-8").replace("| Proposed |", "| Accepted |", 1),
        encoding="utf-8",
    )
    result = run_renderer(root, "check")
    assert result.returncode != 0
    assert "ADV-G36" in result.stderr
    assert "docs/decisions/INDEX.md" in result.stderr

    # Prose OUTSIDE a generated region is not drift.
    assert run_renderer(root, "write").returncode == 0
    index.write_text(
        index.read_text(encoding="utf-8").replace("prose below", "different prose below"),
        encoding="utf-8",
    )
    assert run_renderer(root, "check").returncode == 0


def test_adv_g22_an_unregistered_marker_or_missing_target_is_an_error(
    tmp_path: Path,
) -> None:
    root = projection_root(tmp_path)
    assert run_renderer(root, "write").returncode == 0

    index = root / "docs/decisions/INDEX.md"
    index.write_text(
        index.read_text(encoding="utf-8")
        + "\n"
        + BEGIN.format("program-blockers")
        + "\nhand written\n"
        + END.format("program-blockers")
        + "\n",
        encoding="utf-8",
    )
    result = run_renderer(root, "check")
    assert result.returncode != 0
    assert "ADV-G22" in result.stderr
    assert "program-blockers" in result.stderr

    # A registered target that has lost its markers is an error, not a skip.
    root = projection_root(tmp_path / "missing-markers")
    (root / "docs/decisions/INDEX.md").write_text("# Decisions\n\nno markers\n", encoding="utf-8")
    result = run_renderer(root, "check")
    assert result.returncode != 0
    assert "ADV-G22" in result.stderr


def test_prop_g04_rendering_is_deterministic_and_order_insensitive(
    tmp_path: Path,
) -> None:
    """The same logical state renders the same bytes, however it was written."""
    root = projection_root(tmp_path, "deterministic")
    assert run_renderer(root, "write").returncode == 0
    first = target_bytes(root)

    other = projection_root(tmp_path, "reordered")
    state = registry(other)
    # A set-valued relationship reversed: canonically the same value.
    state["landings"][0]["requires"] = list(reversed(state["landings"][0].get("requires", [])))
    state["questions"] = list(reversed(state["questions"]))
    write_state(other, state, REGISTRY_PATH)
    assert run_renderer(other, "write").returncode == 0

    assert target_bytes(other) == first


def test_mut_g07_check_must_be_byte_exact(tmp_path: Path) -> None:
    """A `--check` that compared loosely would pass a real hand edit."""
    root = projection_root(tmp_path)
    assert run_renderer(root, "write").returncode == 0
    index = root / "docs/decisions/INDEX.md"
    # Whitespace only, inside the generated region: a trimming comparison would
    # call this equal.
    index.write_text(
        index.read_text(encoding="utf-8").replace("| ADR-0001 |", "|  ADR-0001  |", 1),
        encoding="utf-8",
    )
    checked = run_renderer(root, "check")
    assert checked.returncode != 0
    assert "ADV-G36" in checked.stderr, checked.stderr
    assert "docs/decisions/INDEX.md" in checked.stderr, checked.stderr

    # Target only the ordinary renderer, not preparation's comparison loops.
    anchor = (
        "  const wrote = []\n"
        "  for (const [target, { expected, actual }] of rendered) {\n"
        "    if (expected === actual) continue"
    )
    subject = mutant_subject(
        tmp_path,
        [
            (
                "render-governance-state.mjs",
                anchor,
                anchor.replace(
                    "expected === actual",
                    "expected.replace(/\\s+/gu, '') === String(actual).replace(/\\s+/gu, '')",
                ),
            )
        ],
    )
    weakened = subprocess.run(
        [
            "node",
            str(subject / "scripts/render-governance-state.mjs"),
            "--root",
            str(root),
            "--state",
            REGISTRY_PATH,
            "--check",
        ],
        capture_output=True,
        text=True,
    )
    assert weakened.returncode == 0, "the byte-exact comparison is not load-bearing"
    assert "byte-for-byte no-op" in weakened.stdout, weakened.stdout


# --- 5.2 · the query never authorizes --------------------------------------


def run_query(
    root: Path, *, json_form: bool, node: str | None = None
) -> subprocess.CompletedProcess[str]:
    command = ["node", str(QUERY), "--root", str(root), "--state", REGISTRY_PATH]
    if json_form:
        command.append("--json")
    if node is not None:
        command += ["--node", node]
    return subprocess.run(command, cwd=REPOSITORY_ROOT, capture_output=True, text=True)


@pytest.mark.parametrize("satisfied", [False, True], ids=["unsatisfied", "satisfied"])
def test_a_targeted_gate_keeps_its_collection_and_human_explanation(
    tmp_path: Path, satisfied: bool
) -> None:
    root = projection_root(tmp_path, "targeted-gate")
    if satisfied:
        accepted_registry(root)
    full = run_query(root, json_form=True)
    assert full.returncode == 0, full.stderr
    expected = json.loads(full.stdout)["gates"][0]
    result = run_query(root, json_form=True, node="runner/GATE-U4")
    assert result.returncode == 0, result.stderr
    assert json.loads(result.stdout) == {"nodes": [], "gates": [expected], "questions": []}
    human = run_query(root, json_form=False, node="runner/GATE-U4")
    assert human.returncode == 0, human.stderr
    status = "satisfied" if satisfied else "unsatisfied"
    assert f"runner/GATE-U4  {status}" in human.stdout
    assert "delivery state" not in human.stdout
    assert "prerequisite readiness" not in human.stdout
    assert "undefined" not in human.stdout


def test_a_targeted_landing_keeps_its_query_axes(tmp_path: Path) -> None:
    root = projection_root(tmp_path, "targeted-landing")
    full = run_query(root, json_form=True)
    assert full.returncode == 0, full.stderr
    expected = json.loads(full.stdout)["nodes"][0]
    result = run_query(root, json_form=True, node="runner/L8")
    assert result.returncode == 0, result.stderr
    assert json.loads(result.stdout) == {"nodes": [expected], "gates": [], "questions": []}
    human = run_query(root, json_form=False, node="runner/L8")
    assert human.returncode == 0, human.stderr
    assert "delivery state         Planned" in human.stdout
    assert "prerequisite readiness Ready" in human.stdout
    assert "AUTHORIZATION_REQUIRES_EXTERNAL_VERIFICATION" in human.stdout


@pytest.mark.parametrize("json_form", [False, True], ids=["human", "json"])
def test_a_targeted_unknown_node_is_still_refused(tmp_path: Path, json_form: bool) -> None:
    root = projection_root(tmp_path, "unknown-node")
    result = run_query(root, json_form=json_form, node="runner/missing")
    assert result.returncode != 0
    assert result.stdout == ""
    assert "ADV-G12" in result.stderr


def test_prop_g05_no_query_output_ever_contains_authorized(tmp_path: Path) -> None:
    """Over every shape the fixture can take, in both output forms."""
    shapes: list[tuple[str, Any]] = [
        ("planned-blocked", lambda root: None),
        ("ready", lambda root: registry_requires(root, [])),
        ("complete", lambda root: None),
        ("withdrawn", lambda root: withdrawn_state(root, REGISTRY_PATH)),
    ]
    for label, prepare in shapes:
        root = projection_root(tmp_path / ("query-" + label))
        if label == "complete":
            built = build_archived_repository(root)
            complete_state(root, built=built, path=REGISTRY_PATH)
        else:
            prepare(root)
        for json_form in [True, False]:
            result = run_query(root, json_form=json_form)
            assert result.returncode == 0, (label, result.stderr)
            assert "AUTHORIZED" not in result.stdout, (label, json_form, result.stdout)
            assert "AUTHORIZED" not in result.stderr


def registry_requires(root: Path, requires: list[str]) -> None:
    state = registry(root)
    state["landings"][0]["requires"] = requires
    write_state(root, state, REGISTRY_PATH)


def test_adv_g17_readiness_is_reported_as_readiness_not_permission(
    tmp_path: Path,
) -> None:
    root = projection_root(tmp_path, "blocked")
    registry_requires(root, ["runner/GATE-U4"])
    payload = json.loads(run_query(root, json_form=True).stdout)
    landing = payload["nodes"][0]
    assert landing["prerequisiteReadiness"]["state"] == "NotReady"
    assert landing["prerequisiteReadiness"]["unsatisfied"] == ["runner/GATE-U4"]
    assert landing["authorizationAssessment"] == "PREREQUISITES_NOT_READY"
    assert landing["authorityAnchor"]["number"] == 56

    # Ready is still not permission.
    registry_requires(root, [])
    payload = json.loads(run_query(root, json_form=True).stdout)
    landing = payload["nodes"][0]
    assert landing["prerequisiteReadiness"]["state"] == "Ready"
    assert landing["authorizationAssessment"] == "AUTHORIZATION_REQUIRES_EXTERNAL_VERIFICATION"


def test_a_completed_landing_is_not_described_as_awaiting_start_authorization(
    tmp_path: Path,
) -> None:
    root = projection_root(tmp_path, "terminal-query")
    built = build_archived_repository(root)
    complete_state(root, built=built, path=REGISTRY_PATH)
    payload = json.loads(run_query(root, json_form=True).stdout)
    landing = payload["nodes"][0]
    assert landing["deliveryState"] == "Complete"
    assert landing["authorizationAssessment"] is None
    assert (
        landing["historicalAuthorization"] == "RECORDED_DELIVERY_WITHOUT_LOCAL_AUTHORIZATION_CLAIM"
    )

    explanation = run_query(root, json_form=False).stdout
    assert "not applicable to a terminal delivery" in explanation


def test_mut_g05_collapsing_the_axes_is_detected(tmp_path: Path) -> None:
    """A single collapsed status would read as permission."""
    root = projection_root(tmp_path, "axes")
    registry_requires(root, [])
    payload = json.loads(run_query(root, json_form=True).stdout)
    landing = payload["nodes"][0]
    assert {"deliveryState", "prerequisiteReadiness", "authorizationAssessment"} <= set(landing)

    source = QUERY.read_text(encoding="utf-8")
    anchor = "    authorizationAssessment: readiness?.authorizationAssessment ?? null,"
    assert source.count(anchor) == 1, "the axis anchor moved"
    mutated = source.replace(anchor, "    status: readiness?.state ?? 'NotReady',", 1)
    assert mutated != source, "the mutation did not change the subject bytes"
    try:
        QUERY.write_text(mutated, encoding="utf-8")
        collapsed = json.loads(run_query(root, json_form=True).stdout)
    finally:
        QUERY.write_text(source, encoding="utf-8")
        assert QUERY.read_text(encoding="utf-8") == source
    assert "authorizationAssessment" not in collapsed["nodes"][0], (
        "the separate authorization axis is not load-bearing"
    )


def test_ex_g18_a_hypothetical_acceptance_is_proven_as_a_fixture(
    tmp_path: Path,
) -> None:
    """The derived chain for a hypothetical ADR-0020 acceptance.

    Proven over a FIXTURE. No registry is transitioned, and nothing here
    accepts ADR-0020, resolves U4, or satisfies GATE-U4 in this repository.
    """
    root = projection_root(tmp_path, "hypothetical")
    registry_requires(root, ["runner/GATE-U4"])

    before = json.loads(run_query(root, json_form=True).stdout)
    assert before["questions"][0]["resolved"] is False
    assert before["gates"][0]["satisfied"] is False
    assert before["nodes"][0]["prerequisiteReadiness"]["state"] == "NotReady"

    accepted_registry(root)
    state = registry(root)
    state["landings"][0]["requires"] = ["runner/GATE-U4"]
    write_state(root, state, REGISTRY_PATH)

    after = json.loads(run_query(root, json_form=True).stdout)
    assert after["questions"][0]["resolved"] is True
    assert after["gates"][0]["satisfied"] is True
    assert after["nodes"][0]["prerequisiteReadiness"]["state"] == "Ready"
    # And still not permission.
    assert after["nodes"][0]["authorizationAssessment"] == (
        "AUTHORIZATION_REQUIRES_EXTERNAL_VERIFICATION"
    )


def test_the_query_writes_nothing(tmp_path: Path) -> None:
    root = projection_root(tmp_path, "read-only")
    before = {path: path.read_bytes() for path in sorted(root.rglob("*")) if path.is_file()}
    assert run_query(root, json_form=True).returncode == 0
    assert run_query(root, json_form=False).returncode == 0
    after = {path: path.read_bytes() for path in sorted(root.rglob("*")) if path.is_file()}
    assert after == before


# ===========================================================================
# PR-2 · Task 7.3 — mutation coverage
#
# Every mutation first proves it changed the subject bytes. A mutation runner
# that silently failed to apply its edit would report "the rule is load-bearing"
# for a rule it never removed.
# ===========================================================================

HISTORY_MODEL = REPOSITORY_ROOT / "scripts/governance/model/history.mjs"


def with_mutated_source(
    tmp_path: Path, path: Path, anchor: str, replacement: str, action: Any
) -> Any:
    subject = mutant_subject(
        tmp_path, [(str(path.relative_to(REPOSITORY_ROOT / "scripts")), anchor, replacement)]
    )
    return action(subject / "scripts/check-governance-history.mjs")


def test_mut_g04_explicit_base_exclusivity_is_load_bearing(tmp_path: Path) -> None:
    """Weaken the base rule to a silent fallback and the corpus must notice."""
    root, _base, target = two_revisions(tmp_path, lambda root, state: None, name="mut-base")

    assert run_history(root, base=None, target=target)[0].returncode != 0

    fallback = with_mutated_source(
        tmp_path,
        HISTORY_CHECKER,
        "  if (base === undefined || base === null || base === '') {",
        "  base = base ?? 'HEAD~1' // MUTANT: silently inferred base\n"
        "  if (base === undefined || base === null || base === '') {",
        lambda checker: run_history(root, base=None, target=target, checker=checker),
    )
    assert fallback[0].returncode == 0, (fallback[1], fallback[0].stderr)


def test_mut_g04_the_self_selecting_window_refusal_is_load_bearing(
    tmp_path: Path,
) -> None:
    root, _base, target = two_revisions(tmp_path, lambda root, state: None, name="mut-window")
    assert run_history(root, base=target, target=target)[0].returncode != 0

    allowed = with_mutated_source(
        tmp_path,
        HISTORY_MODEL,
        "  if (baseCommit === targetCommit) {",
        "  if (false) {",
        lambda checker: run_history(root, base=target, target=target, checker=checker),
    )
    assert allowed[0].returncode == 0, "a base==target window is refused by something else"


def test_mut_g08_rule_input_immutability_is_load_bearing(tmp_path: Path) -> None:
    """Remove the in-place mutation rule and an edited anchor must pass."""
    root = history_repository(tmp_path, "mut-rule-input")
    state = registry(root)
    state["landings"][0]["requires"] = ["runner/GATE-U4"]
    base = commit_registry(root, state, "base", render=True)
    state = registry(root)
    state["landings"][0]["authorityAnchor"]["number"] = 999
    commit_registry(root, state, "repoint the authority anchor", render=True)

    assert run_history(root, base=base)[0].returncode != 0

    permitted = with_mutated_source(
        tmp_path,
        HISTORY_MODEL,
        "      if (canonicalText(baseIdentity[field]) === "
        "canonicalText(targetIdentity[field])) continue",
        "      if (true) continue",
        lambda checker: run_history(root, base=base, checker=checker),
    )
    assert permitted[0].returncode == 0, "the rule-input comparison is not load-bearing"


def test_mut_g08_replacement_relationship_immutability_is_load_bearing(
    tmp_path: Path,
) -> None:
    """MUT-G08 covers identity-bearing replacement evidence, not only ordinary edits."""
    root = history_repository(tmp_path, "mut-replacement")
    state = bind_replacements(
        root, replacement_pair(root, registry(root), "runner/L8", "runner/L8-v2")
    )
    base = commit_registry(root, state, "L8 replaced", render=True)
    state = registry(root)
    for landing in state["landings"]:
        if landing["id"] == "runner/L8-v2":
            landing["replacement"]["attestation"]["actor"] = "@someone-else"
    commit_registry(root, state, "edit the replacement attestation", render=True)

    assert run_history(root, base=base)[0].returncode != 0

    permitted = with_mutated_source(
        tmp_path,
        HISTORY_MODEL,
        "      if (canonicalText(baseNode.replacement) !== "
        "canonicalText(targetNode.replacement)) {",
        "      if (false) {",
        lambda checker: run_history(root, base=base, checker=checker),
    )
    assert permitted[0].returncode == 0, "replacement-evidence immutability is not load-bearing"


def test_the_history_checker_owns_no_current_state_rule() -> None:
    """The entry point selects revisions, reads bytes and reports. Nothing else."""
    source = HISTORY_CHECKER.read_text(encoding="utf-8")
    for owned_elsewhere in [
        "exactly-one-current-accepted-resolver",
        "AUTHORIZATION_REQUIRES_EXTERNAL_VERIFICATION",
        "reviewed-delivery-v1",
        "canonicalSerialize",
        "LEGAL_ADR_TRANSITIONS",
    ]:
        assert owned_elsewhere not in source, owned_elsewhere


def structural_pipes(row: str) -> int:
    """Pipes that actually separate columns: those preceded by an EVEN run of
    backslashes. A naive "is there a backslash before it" test calls an injected
    pipe escaped, which is exactly the confusion being tested."""
    count = 0
    backslashes = 0
    for character in row:
        if character == "\\":
            backslashes += 1
            continue
        if character == "|" and backslashes % 2 == 0:
            count += 1
        backslashes = 0
    return count


def question_row(root: Path) -> str:
    rendered = (root / "governance/STATE.md").read_text(encoding="utf-8")
    return next(line for line in rendered.split("\n") if line.startswith("| U4 |"))


def rendered_with_title(root: Path, title: str) -> str:
    state = registry(root)
    state["questions"][0]["title"] = title
    write_state(root, state, REGISTRY_PATH)
    assert run_renderer(root, "write").returncode == 0
    return question_row(root)


def test_authored_text_cannot_forge_a_generated_projection(tmp_path: Path) -> None:
    """A projection must not be forgeable from the content it renders.

    A question title is free-form authored text. Escaping only the pipe left a
    backslash immediately before one able to close its own cell: the escape we
    added became an escaped backslash, and the pipe behind it a live column
    separator. CodeQL named it `js/incomplete-sanitization`; escaping
    backslashes FIRST is the fix, and the order is what makes it work.
    """
    root = projection_root(tmp_path, "forgery")

    # Five columns, so six structural separators, whatever the title contains.
    assert structural_pipes(rendered_with_title(root, "an ordinary title")) == 6

    # The injection: a backslash immediately before a pipe.
    row = rendered_with_title(root, "a\\|b")
    assert structural_pipes(row) == 6, row
    # And the value still reaches the reader intact.
    assert "a\\\\\\|b" in row, row

    # A bare pipe is escaped, not structural.
    assert structural_pipes(rendered_with_title(root, "a | b")) == 6

    # A trailing backslash cannot swallow the separator either.
    assert structural_pipes(rendered_with_title(root, "ends with a backslash \\")) == 6

    # A newline would otherwise end the row; it collapses into the cell.
    row = rendered_with_title(root, "first line\nsecond line")
    assert structural_pipes(row) == 6, row
    assert "first line second line" in row, row


# PR-2 resumption: the real post-PR-2A genesis recipe, exercised only in copies.
DURABLE_PR2A = "83e6cd8fa7d2d05ab246a39de039129b4056966d"
POST_BRIDGE_SOURCE = "c82fda72927464d813ec769aee53f4079ebe3b20"
TEST_ENVELOPE = REPOSITORY_ROOT / "tests/fixtures/governance/genesis/envelope.mjs"
FRESHNESS = REPOSITORY_ROOT / "scripts/governance/genesis/freshness.mjs"
FROZEN_LOADER = TEST_ENVELOPE.with_name("frozen.mjs")
HISTORICAL_PLANNING_REVISIONS = {
    "7a2d731837ea9f14cae09436ddb78e6e47607ee5",
    "fc1b9f4eef748f7cd0f6af7818bec94d3045f46e",
    "5447e78fa9d63ce2c20ea8de81a1cd321bdf9b6a",
    POST_BRIDGE_SOURCE,
}
PREPARATION_PLANNING_PATHS = {
    "openspec/changes/governance-state-substrate/" + name
    for name in [
        "proposal.md",
        "design.md",
        "assurance.md",
        "tasks.md",
        "specs/governance-state/spec.md",
    ]
}


def frozen_preparation_sources(
    root: Path, manifest: dict[str, Any]
) -> tuple[str, list[dict[str, Any]]]:
    """Verify the test fixture's historical source, not current migration bytes.

    Mirror the closed preparation/history distinction already exercised by the
    temporal mutation tests. This selects no real activation base or authority.
    """
    rows = [
        row
        for row in manifest["planningSources"]
        if row["revision"] not in HISTORICAL_PLANNING_REVISIONS
    ]
    assert len(rows) == 5, "preparation requires exactly five rows"
    assert {row["path"] for row in rows} == PREPARATION_PLANNING_PATHS, (
        "preparation requires exactly the five distinct planning paths"
    )
    revisions = {row["revision"] for row in rows}
    assert len(revisions) == 1, "preparation requires one common revision"
    revision = revisions.pop()
    assert re.fullmatch(r"[0-9a-f]{40}", revision), "preparation requires an exact commit"
    assert git(root, "--no-replace-objects", "cat-file", "-t", revision) == "commit"
    git(root, "--no-replace-objects", "merge-base", "--is-ancestor", revision, "HEAD")
    for row in rows:
        entry = git(root, "--no-replace-objects", "ls-tree", revision, "--", row["path"])
        assert entry.startswith("100644 blob ") and entry.endswith("\t" + row["path"]), (
            "preparation requires a regular immutable blob: " + row["path"]
        )
        oid = entry.split("\t")[0].split()[2]
        assert oid == row["blobOid"], "preparation blob OID differs: " + row["path"]
        content = subprocess.run(
            ["git", "--no-replace-objects", "cat-file", "blob", oid],
            cwd=root,
            check=True,
            capture_output=True,
        ).stdout
        assert hashlib.sha256(content).hexdigest() == row["contentSha256"], (
            "preparation content SHA-256 differs: " + row["path"]
        )
    return revision, rows


def frozen_candidate(root: Path = REPOSITORY_ROOT) -> tuple[dict[str, bytes], str]:
    """One JS lifecycle loader; Python does not independently select a copy."""
    result = subprocess.run(
        ["node", str(FROZEN_LOADER), str(root), "--evidence-only"],
        capture_output=True,
        text=True,
        check=True,
    )
    payload = json.loads(result.stdout)
    return {
        name: base64.b64decode(payload[key], validate=True)
        for name, key in [
            ("state.json", "stateBytes"),
            ("source-manifest.json", "manifestBytes"),
            ("consumers.json", "consumersBytes"),
        ]
    }, payload["sourceLayout"]


GOVERNANCE_HARNESS_FILES = frozenset(
    {
        "scripts/render-governance-state.mjs",
        "scripts/query-governance-state.mjs",
        "tests/test_governance_state.py",
        "tests/test_governance_acceptance_audit.py",
    }
)
GOVERNANCE_HARNESS_PREFIXES = (
    "scripts/governance/",
    "tests/fixtures/governance/genesis/",
)


def _is_governance_harness_path(rel: str) -> bool:
    return rel in GOVERNANCE_HARNESS_FILES or rel.startswith(GOVERNANCE_HARNESS_PREFIXES)


HISTORICAL_TEMPORAL_CHECKPOINT = "2beff9ce5ede1f5433a24af78376341654e330c0"
CURRENT_PLANNING_CHECKPOINT = "e838956d1a4cdb4baf54f5234b3dd61a7d205559"


def isolated_genesis(
    tmp_path: Path,
    name: str = "isolated-genesis",
    *,
    checkpoint: str | None = None,
) -> Path:
    """Explicitly reconstruct PRE-activation test history, never real authority.

    Grounds counterfactual pre-activation fixtures at the frozen candidate's own
    verified planning checkpoint (`frozen_preparation_sources`) — or at the
    explicit `activationBaseCommit` once attested, or an explicit historical
    `checkpoint` for historical S (`c82fda72`) temporal tests — and overlays
    only the governance tooling and governance tests under test plus the frozen
    candidate bundle. This keeps frozen-candidate verification isolated from
    unrelated product files advancing on `main` while PR #131 remains parked,
    without altering the frozen 231-row inventory, `discoverConsumers`, or any
    negative control (`ADV-G46`/`ADV-G73`/`ADV-G90`).
    """
    frozen, layout = frozen_candidate(REPOSITORY_ROOT)
    root = tmp_path / name
    subprocess.run(
        ["git", "clone", "--quiet", "--shared", "--no-checkout", str(REPOSITORY_ROOT), str(root)],
        check=True,
        capture_output=True,
        text=True,
    )
    if checkpoint is not None:
        revision = checkpoint
    elif layout == "attested-activation-base":
        revision = registry(REPOSITORY_ROOT)["attestations"]["genesis"]["activationBaseCommit"]
    else:
        manifest = json.loads(frozen["source-manifest.json"])
        revision, _ = frozen_preparation_sources(REPOSITORY_ROOT, manifest)
    scopes, _ = pr3_scope_inputs()
    excluded = set().union(*(scopes[key] for key in ["8.2", "8.2a", "8.3", "8.4", "8.5"]))
    git(root, "checkout", "--quiet", "--detach", revision)
    tracked = git(REPOSITORY_ROOT, "ls-files", "-z")
    changed = subprocess.run(
        ["git", "diff", "--name-only", "-z", "HEAD"],
        cwd=REPOSITORY_ROOT,
        check=True,
        capture_output=True,
        text=True,
    ).stdout
    untracked = subprocess.run(
        ["git", "ls-files", "--others", "--exclude-standard", "-z"],
        cwd=REPOSITORY_ROOT,
        check=True,
        capture_output=True,
        text=True,
    ).stdout
    for rel in sorted(set((tracked + changed + untracked).split("\0")) - {""} - excluded):
        if not _is_governance_harness_path(rel):
            continue
        source, target = REPOSITORY_ROOT / rel, root / rel
        if source.is_file():
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source, target)
        elif target.is_file():
            target.unlink()
    if checkpoint is None:
        for member_name, content in frozen.items():
            target = root / "tests/fixtures/governance/candidate" / member_name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(content)
    assert not (root / REGISTRY_PATH).exists()
    git(root, "add", "-A")
    git(root, "commit", "-q", "--allow-empty", "-m", "isolated TEST pre-activation source")
    return root


def install_test_genesis(root: Path, base: str | None = None) -> dict[str, Any]:
    """No owner act: the actor and authority explicitly name an isolated fixture."""
    frozen, layout = frozen_candidate(root)
    assert layout == "pre-promotion"
    activation_base = base or git(root, "rev-parse", "HEAD")
    result = subprocess.run(
        ["node", str(TEST_ENVELOPE), str(root), activation_base],
        cwd=REPOSITORY_ROOT,
        check=True,
        capture_output=True,
        text=True,
    )
    state = cast(dict[str, Any], json.loads(result.stdout))
    # First model the exact 8.2 promotion, then only the two TEST envelopes.
    promote_preparation_fixture(root)
    for name, promoted in PROMOTION_MEMBERS.items():
        assert (root / promoted).read_bytes() == frozen[name]
        assert not (root / "tests/fixtures/governance/candidate" / name).exists()
    write_state(root, state, REGISTRY_PATH)
    assert {**state, "attestations": {"genesis": {}}} == json.loads(frozen["state.json"])
    assert state["attestations"]["genesis"]["activationBaseCommit"] == activation_base
    for envelope in state["attestations"].values():
        assert envelope["actor"] == "fixture:genesis-mechanism"
        assert envelope["authority"]["repository"] == "fixture/isolated-repository"
    assert frozen_candidate(root) == (frozen, "attested-activation-base")
    migrate_test_activation_surfaces(root, frozen, state)
    rendered = run_renderer(root, "write")
    assert rendered.returncode == 0, rendered.stderr
    return state


def initialize_test_activation_regions(root: Path, state: dict[str, Any]) -> None:
    """Only isolated positive subjects: authored scaffolding, never generated tables."""
    assert root.resolve() != REPOSITORY_ROOT.resolve()
    source_index = git(root, "show", f"{POST_BRIDGE_SOURCE}:docs/decisions/INDEX.md")
    records = [
        match.group(0)
        for match in re.finditer(
            r"(?m)^(#{2,3}) (?:ADR-\d{4} (?:acceptance|rejection) record|Acceptance record)"
            r"\s*\n[\s\S]*?(?=^#{1,3} |\Z)",
            source_index,
        )
    ]
    assert len(records) == 13
    (root / "docs/decisions/INDEX.md").write_text("# TEST decision index\n")
    questions = "# TEST question anchors\n\n" + "\n".join(
        f'<a id="{q["anchor"].split("#")[1]}"></a>\n\n## {q["id"]}\n' for q in state["questions"]
    )
    (root / "docs/architecture/unresolved-decisions.md").write_text(questions)
    add_preparation_markers(root)
    (root / "docs/decisions/INDEX.md").write_text(
        (root / "docs/decisions/INDEX.md").read_text() + "\n" + "".join(records)
    )
    (root / "governance/STATE.md").unlink(missing_ok=True)


def migrate_test_activation_surfaces(
    root: Path, frozen: dict[str, bytes], state: dict[str, Any]
) -> None:
    """Deterministic TEST layout, not a production prose-migration mechanism."""
    assert root.resolve() != REPOSITORY_ROOT.resolve()
    inventory = json.loads(frozen["consumers.json"])
    pointers = sorted(r["path"] for r in inventory["rows"] if r["disposition"] == "stable-pointer")
    tasks = (root / "openspec/changes/governance-state-substrate/tasks.md").read_text()
    task_paths = re.findall(r"<!-- agent-task: 8\.4 paths=(\S+) checks=", tasks)
    assert len(task_paths) == 1
    assert sorted(task_paths[0].split(",")) == pointers
    assert len(pointers) == len(set(pointers)) == 72
    retained = {
        r["path"]: (root / r["path"]).read_bytes()
        for r in inventory["rows"]
        if r["disposition"] == "retained-semantic-prose"
    }
    pointer = "TEST fixture: current governance answers come from governance/state.json."
    for name in pointers:
        path = root / name
        text = path.read_text()
        if path.suffix == ".md":
            # Keep identity/heading and task-scope structure used by test discovery.
            # These fixture documents intentionally carry no normative prose copy.
            headings = re.findall(r"^#{1,6} .*", text, re.MULTILINE)
            metadata = re.findall(r"<!-- agent-task: [^\n]+ -->", text)
            path.write_text(
                (headings[0] if headings else "# TEST pointer")
                + "\n\n"
                + pointer
                + "\n\n"
                + "\n".join(metadata)
                + "\n"
            )
        elif path.suffix == ".yaml":
            migrated, count = re.subn(
                r"^context: \|\n(?:[ \t]+[^\n]*\n|\n)*",
                "context: |\n  " + pointer + "\n\n",
                text,
                count=1,
                flags=re.MULTILINE,
            )
            assert count == 1
            path.write_text(migrated)
        else:
            assert path.name == "Dockerfile"
            # Only fixture comments change; all executable lines remain exact.
            lines = text.splitlines(keepends=True)
            path.write_text(
                "# "
                + pointer
                + "\n"
                + "".join(line for line in lines if not line.lstrip().startswith("#"))
            )
    assert {p: (root / p).read_bytes() for p in retained} == retained
    (root / "governance/README.md").write_text(
        "# Isolated TEST subject\n\nSynthetic fixture only; no human authority.\n"
    )
    initialize_test_activation_regions(root, state)


@pytest.fixture(scope="session")
def temporal_genesis_template(tmp_path_factory: pytest.TempPathFactory) -> Path:
    """Prepare T.5 historical-S (`c82fda72`) copies against the immutable D7.2c checkpoint."""
    root = isolated_genesis(
        tmp_path_factory.mktemp("temporal-proof"),
        checkpoint=HISTORICAL_TEMPORAL_CHECKPOINT,
    )
    result = subprocess.run(
        [
            "node",
            str(REPOSITORY_ROOT / "scripts/governance/genesis/extract.mjs"),
            "--root",
            str(root),
            "--source",
            POST_BRIDGE_SOURCE,
            "--inventory-source",
            "WORKTREE",
        ],
        cwd=REPOSITORY_ROOT,
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, result.stderr
    prepared = json.loads(result.stdout)
    for name, key in [
        ("state.json", "state"),
        ("source-manifest.json", "manifest"),
        ("consumers.json", "inventory"),
    ]:
        write_state(root, prepared[key], "tests/fixtures/governance/candidate/" + name)
    git(root, "add", "-A")
    git(
        root,
        "commit",
        "--allow-empty",
        "-qm",
        "isolated temporal TEST candidate, not a real freeze",
    )
    state = install_test_genesis(root)
    commit_registry(root, state, "isolated temporal TEST genesis, never owner attestation")
    assert_valid(root, REGISTRY_PATH)
    return root


@pytest.fixture
def temporal_genesis(tmp_path: Path, temporal_genesis_template: Path) -> Path:
    root = tmp_path / "temporal-genesis"
    subprocess.run(
        ["git", "clone", "--quiet", "--shared", str(temporal_genesis_template), str(root)],
        check=True,
        capture_output=True,
        text=True,
    )
    git(root, "config", "user.name", "fixture")
    git(root, "config", "user.email", "fixture@example.invalid")
    git(root, "config", "commit.gpgsign", "false")
    return root


def test_temporal_real_source_and_archive_split(temporal_genesis: Path) -> None:
    root = temporal_genesis
    payload = assert_valid(root, REGISTRY_PATH)
    state = registry(root)
    manifest = load_state(root, "governance/genesis-source-manifest.json")
    assert manifest["sourceSnapshotIdentity"]["value"] == POST_BRIDGE_SOURCE
    assert len(manifest["decisionEvidence"]) == 23
    assert payload["derived"]["questions"]["U7"]["resolvedOn"] == "2026-08-15"
    assert "resolvedAt" not in payload["derived"]["questions"]["U7"]
    assert (
        next(a for a in state["adrs"] if a["id"] == "ADR-0022")["acceptance"]["decisionDate"]
        == "2026-09-01"
    )
    for landing in state["landings"]:
        if landing["id"] in ["runner/L4", "runner/L5", "runner/L7"]:
            archive = landing["delivery"]["completion"]["evidence"]["archivedOpenSpec"]
            assert archive["archivedPackageIdentity"]["value"] == DURABLE_PR2A


@pytest.fixture
def temporal_candidate(temporal_genesis: Path) -> Path:
    base = registry(temporal_genesis)["attestations"]["genesis"]["activationBaseCommit"]
    git(temporal_genesis, "checkout", "--quiet", "--detach", base)
    return temporal_genesis


@pytest.mark.parametrize(
    "value",
    [
        None,
        20260901,
        "2026-02-30",
        "0000-01-01",
        "2026-09-01T00:00:00Z",
        "2026-09-01T12:00:00Z",
        "2026-09-01+00:00",
    ],
)
def test_temporal_adv_g100_closed_calendar_date(tmp_path: Path, value: Any) -> None:
    root = copy_fixture(tmp_path)
    state = accepted_state(root, [])
    state["adrs"][0]["acceptance"]["decisionDate"] = value
    write_state(root, state)
    assert_refused(root, "ADV-G02")


@pytest.mark.parametrize("field", ["at", "recordedAt", "gitCommitterAt", "gitAuthorAt"])
def test_temporal_adv_g100_no_legacy_alias(tmp_path: Path, field: str) -> None:
    root = copy_fixture(tmp_path)
    state = accepted_state(root, [])
    state["adrs"][0]["acceptance"][field] = "2026-08-30T00:00:00Z"
    write_state(root, state)
    assert_refused(root, "ADV-G02")


@pytest.mark.parametrize(
    "case",
    [
        "date",
        "missing-row",
        "duplicate-row",
        "missing-transition",
        "missing-source",
        "duplicate-source",
        "wrong-source-revision",
        "source-hash",
        "selector",
        "delivery-transition",
        "predecessor",
        "decided-bytes",
        "message",
        "author",
        "committer",
        "author-as-committer",
        "external-transition",
        "no-disposition",
        "false-comparison",
        "wrong-comparison-date",
        "legacy-kind",
        "legacy-recorded",
        "legacy-differs",
        "legacy-date",
        "extra",
        "unknown-adr",
    ],
)
def test_temporal_rehashed_manifest_refuses(temporal_candidate: Path, case: str) -> None:
    root = temporal_candidate
    path = "tests/fixtures/governance/candidate/source-manifest.json"
    manifest = load_state(root, path)
    row = next(r for r in manifest["decisionEvidence"] if r["adrId"] == "ADR-0022")
    transition = row["transition"]
    if case == "date":
        row["decisionDate"] = "2026-09-02"
        candidate = load_state(root, "tests/fixtures/governance/candidate/state.json")
        next(a for a in candidate["adrs"] if a["id"] == "ADR-0022")["acceptance"][
            "decisionDate"
        ] = "2026-09-02"
        write_state(root, candidate, "tests/fixtures/governance/candidate/state.json")
    elif case == "missing-row":
        manifest["decisionEvidence"].remove(row)
    elif case == "duplicate-row":
        manifest["decisionEvidence"].append(row.copy())
    elif case == "missing-transition":
        del row["transition"]
    elif case == "missing-source":
        row["sources"].pop()
    elif case == "duplicate-source":
        row["sources"].append(row["sources"][0].copy())
    elif case == "wrong-source-revision":
        row["sources"][0]["revision"] = POST_BRIDGE_SOURCE
    elif case == "source-hash":
        row["sources"][0]["contentSha256"] = "a" * 64
    elif case == "selector":
        row["sources"][0]["selector"] = "first-main-v1"
    elif case == "delivery-transition":
        transition["identity"]["value"] = git(
            root,
            "rev-list",
            "--first-parent",
            "--reverse",
            POST_BRIDGE_SOURCE,
            "--",
            "docs/decisions/ADR-0022-decouple-typescript-policy-enforcement-from-lint-engine.md",
        ).splitlines()[-1]
    elif case == "predecessor":
        transition["predecessorIdentity"]["value"] = POST_BRIDGE_SOURCE
    elif case == "decided-bytes":
        transition["contentDigest"] = "b" * 64
    elif case == "message":
        transition["messageSha256"] = "c" * 64
    elif case == "author":
        transition["gitAuthorAt"] = "2026-09-01T12:00:00Z"
    elif case == "committer":
        transition["gitCommitterAt"] = "2026-09-01T12:00:00Z"
    elif case == "author-as-committer":
        row = next(r for r in manifest["decisionEvidence"] if r["adrId"] == "ADR-0015")
        row["transition"]["gitCommitterAt"] = row["transition"]["gitAuthorAt"]
    elif case == "external-transition":
        transition["identity"]["class"] = "external-git-commit"
    elif case == "no-disposition":
        row["disposition"] = None
    elif case == "false-comparison":
        row["committerUtcDateDiffers"] = False
    elif case == "wrong-comparison-date":
        row["disposition"]["committerUtcDate"] = "2026-09-01"
    elif case == "legacy-kind":
        row["disposition"]["kind"] = "decision-date-recording-latency-v1"
    elif case == "legacy-recorded":
        row["recordedAt"] = transition["gitCommitterAt"]
    elif case == "legacy-differs":
        row["recordingDateDiffers"] = True
    elif case == "legacy-date":
        row["disposition"]["recordingDate"] = "2026-09-02"
    elif case == "extra":
        row["futureCommit"] = "d" * 40
    else:
        row["adrId"] = "ADR-0099"
    write_state(root, manifest, path)
    rebind_test_candidate(root)
    forged_test_genesis(root)
    assert_refused(root, "ADV-G104", path=REGISTRY_PATH)


@pytest.mark.parametrize("lifecycle", ["Accepted", "Rejected", "Superseded"])
def test_temporal_adv_g105_rehashed_date_history(tmp_path: Path, lifecycle: str) -> None:
    root = history_repository(tmp_path, "temporal-history")
    state = accepted_registry(root)
    adr = state["adrs"][0]
    document = root / adr["path"]
    if lifecycle == "Rejected":
        document.write_text(
            document.read_text()
            .replace("Accepted", "Rejected")
            .replace("- **Closes:** [U4](unresolved.md#u4)", "- **Closes:** no unresolved decision")
        )
        adr["lifecycle"], adr["resolves"], adr["acceptance"]["outcome"] = "Rejected", [], "rejected"
    elif lifecycle == "Superseded":
        successor = json.loads(json.dumps(adr))
        successor["id"], successor["path"], successor["supersedes"] = (
            "ADR-0002",
            "successor.md",
            [adr["id"]],
        )
        successor_bytes = (
            document.read_text().replace("ADR-0001", "ADR-0002")
            + "\n- **Supersedes:** [ADR-0001](adr.md)\n"
        )
        (root / successor["path"]).write_text(successor_bytes)
        add_fixture_consumer(
            root,
            fixture_consumer_row(
                successor["path"],
                ["decision-lifecycle", "question-resolution"],
                "retained-semantic-prose",
            ),
        )
        successor["acceptance"]["contentDigest"] = hashlib.sha256(
            successor_bytes.encode()
        ).hexdigest()
        state["adrs"].append(successor)
        adr["lifecycle"] = "Superseded"
    adr["acceptance"]["contentDigest"] = hashlib.sha256(document.read_bytes()).hexdigest()
    base = commit_registry(root, state, "TEST terminal decision", render=True)
    assert_valid(root, REGISTRY_PATH)
    before = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            "import {primitiveDigest} from './scripts/governance/model/index.mjs';"
            "import fs from 'node:fs';"
            "console.log(primitiveDigest(JSON.parse(fs.readFileSync(0,'utf8'))))",
        ],
        cwd=REPOSITORY_ROOT,
        input=json.dumps(state),
        text=True,
        capture_output=True,
        check=True,
    ).stdout
    adr["acceptance"]["decisionDate"] = "2026-08-31"
    # First the excluded-metadata property, independently of admissibility.
    after = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            "import {primitiveDigest} from './scripts/governance/model/index.mjs';"
            "import fs from 'node:fs';"
            "console.log(primitiveDigest(JSON.parse(fs.readFileSync(0,'utf8'))))",
        ],
        cwd=REPOSITORY_ROOT,
        input=json.dumps(state),
        text=True,
        capture_output=True,
        check=True,
    ).stdout
    assert after == before
    # Then change even the mirror/content hash: history still owns immutability.
    document.write_text(document.read_text().replace("2026-08-30", "2026-08-31"))
    adr["acceptance"]["contentDigest"] = hashlib.sha256(document.read_bytes()).hexdigest()
    state = bind_acceptance_digest(root, state, 0, REGISTRY_PATH)
    commit_registry(
        root, state, "HOSTILE rewritten decision date with recomputed digests", render=True
    )
    assert_valid(root, REGISTRY_PATH)
    assert_history_refused(root, "ADV-G40", base=base)
    subject = mutant_subject(
        tmp_path,
        [
            (
                "governance/model/history.mjs",
                "if (canonicalText(baseAdr.acceptance) !== canonicalText(targetAdr.acceptance)) {",
                "if (false) {",
            )
        ],
    )
    result, payload = run_subject(subject, root, base=base)
    assert result.returncode == 0, payload  # Independent MUT-G20 kill.


@pytest.mark.parametrize(
    "field", ["gitCommitterAt", "sources", "disposition", "coverage", "recordedAt"]
)
def test_temporal_mut_g21_independent_manifest_kills(
    temporal_candidate: Path, tmp_path: Path, field: str
) -> None:
    root = temporal_candidate
    path = "tests/fixtures/governance/candidate/source-manifest.json"
    manifest = load_state(root, path)
    row = next(r for r in manifest["decisionEvidence"] if r["adrId"] == "ADR-0022")
    if field == "gitCommitterAt":
        row["transition"][field] = "2026-09-01T00:00:00Z"
    elif field == "sources":
        row["sources"].pop()
    elif field == "disposition":
        row[field] = None
    elif field == "coverage":
        manifest["decisionEvidence"].pop()
    else:
        row[field] = "2026-09-02T08:03:21Z"
    write_state(root, manifest, path)
    rebind_test_candidate(root)
    forged_test_genesis(root)
    subject = mutant_subject(
        tmp_path,
        [
            (
                "governance/model/decision-evidence.mjs",
                "if (!same(manifest.decisionEvidence, expected))",
                "if (false)",
            )
        ],
    )
    promote_mutation_control(root, subject)
    assert_refused(root, "ADV-G104", path=REGISTRY_PATH)
    result, payload = run_subject(subject, root)
    assert result.returncode == 0, payload


@pytest.mark.parametrize("mutation", ["primitive-date", "transition-date"])
def test_temporal_prop_g12_mut_g20_causal_exclusions(tmp_path: Path, mutation: str) -> None:
    root = copy_fixture(tmp_path)
    state = accepted_state(root, [])
    script = """
import {pathToFileURL} from 'node:url'
import fs from 'node:fs'
const m=await import(pathToFileURL(process.argv[1]).href)
const a=JSON.parse(fs.readFileSync(0,'utf8')), b=structuredClone(a)
b.adrs[0].acceptance.decisionDate='2026-08-31'
const values=s=>[m.primitiveDigest(s),m.acceptanceDigest(s,s.adrs[0])]
console.log(JSON.stringify({before:values(a),after:values(b),bytesDiffer:m.canonicalSerialize(a)!==m.canonicalSerialize(b)}))
"""

    def evaluate(subject: Path) -> dict[str, Any]:
        result = subprocess.run(
            [
                "node",
                "--input-type=module",
                "-e",
                script,
                str(subject / "scripts/governance/model/index.mjs"),
            ],
            cwd=REPOSITORY_ROOT,
            input=json.dumps(state),
            text=True,
            capture_output=True,
            check=True,
        )
        return cast(dict[str, Any], json.loads(result.stdout))

    control = evaluate(REPOSITORY_ROOT)
    assert control["before"] == control["after"] and control["bytesDiffer"]
    anchor, replacement = (
        ("      delete adr.acceptance.decisionDate", "      void adr.acceptance.decisionDate")
        if mutation == "primitive-date"
        else (
            "    targetPrimitiveDigest: target,",
            "    targetPrimitiveDigest: sha256Text(target + adr.acceptance.decisionDate),",
        )
    )
    subject = mutant_subject(tmp_path, [("governance/model/digests.mjs", anchor, replacement)])
    mutant = evaluate(subject)
    assert mutant["before"] != mutant["after"]


def test_temporal_projection_and_query_dates(temporal_genesis: Path) -> None:
    root = temporal_genesis
    # The positive temporal fixture already has exactly the registered regions.
    result = run_renderer(root, "write")
    assert result.returncode == 0, result.stderr
    assert run_renderer(root, "check").returncode == 0
    rendered = (root / "governance/STATE.md").read_text()
    assert "| ADR-0022 | Accepted | 2026-09-01 |" in rendered
    resolutions = (root / "docs/architecture/unresolved-decisions.md").read_text()
    assert "**U7** — resolved on 2026-08-15" in resolutions
    query = run_query(root, json_form=True)
    assert query.returncode == 0, query.stderr
    data = json.loads(query.stdout)
    assert next(q for q in data["questions"] if q["id"] == "U7")["resolvedOn"] == "2026-08-15"
    assert next(q for q in data["questions"] if q["id"] == "U4")["resolvedOn"] is None
    assert "resolvedAt" not in query.stdout
    assert "U7  resolved by ADR-0015 on 2026-08-15" in run_query(root, json_form=False).stdout
    (root / "governance/STATE.md").write_text(rendered.replace("2026-09-01", "2026-09-02"))
    assert run_renderer(root, "check").returncode != 0


def test_temporal_frozen_planning_bytes_and_rule_values_both_bind(temporal_candidate: Path) -> None:
    root = temporal_candidate
    tasks = root / "openspec/changes/governance-state-substrate/tasks.md"
    tasks.write_text(tasks.read_text() + "\nTEST bookkeeping progress only.\n")
    git(root, "add", "-A")
    git(root, "commit", "-qm", "TEST task progress without governance input changes")
    result, payload = run_freshness(root, git(root, "rev-parse", "HEAD"))
    assert result.returncode != 0 and "ADV-G73" in {p["code"] for p in payload["problems"]}, payload
    design = root / "openspec/changes/governance-state-substrate/design.md"
    text = design.read_text()
    old = "| `runner/L8` | implementation-landing | `runner/L7` | issue #56 | **Planned** |"
    assert text.count(old) == 1
    design.write_text(text.replace(old, old.replace("**Planned**", "**InProgress**")))
    git(root, "add", "-A")
    git(root, "commit", "-qm", "HOSTILE changed planning source primitive")
    result, payload = run_freshness(root, git(root, "rev-parse", "HEAD"))
    assert result.returncode != 0 and "ADV-G69" in {p["code"] for p in payload["problems"]}


@pytest.mark.parametrize("case", ["missing", "mixed-revision", "hash", "dropped-preparation"])
def test_temporal_preparation_planning_bindings_refuse_rehashed_drift(
    temporal_candidate: Path,
    case: str,
) -> None:
    root = temporal_candidate
    path = "tests/fixtures/governance/candidate/source-manifest.json"
    manifest = load_state(root, path)
    _, prepared = frozen_preparation_sources(root, manifest)
    if case == "missing":
        manifest["planningSources"].remove(prepared[0])
    elif case == "mixed-revision":
        prepared[0]["revision"] = git(root, "rev-parse", "HEAD")
    elif case == "hash":
        prepared[0]["contentSha256"] = "a" * 64
    else:
        manifest["planningSources"] = [r for r in manifest["planningSources"] if r not in prepared]
    write_state(root, manifest, path)
    rebind_test_candidate(root)
    forged_test_genesis(root)
    assert_refused(
        root, "ADV-G73" if case == "dropped-preparation" else "ADV-G31", path=REGISTRY_PATH
    )


def test_temporal_extraction_replays_exact_preparation_without_rebinding(tmp_path: Path) -> None:
    root = isolated_genesis(tmp_path)
    preparation = git(root, "rev-parse", "HEAD")
    command = [
        "node",
        str(REPOSITORY_ROOT / "scripts/governance/genesis/extract.mjs"),
        "--root",
        str(root),
        "--source",
        POST_BRIDGE_SOURCE,
        "--inventory-source",
        "WORKTREE",
    ]
    original = subprocess.run(command, capture_output=True, text=True)
    assert original.returncode == 0, original.stderr
    git(root, "commit", "--allow-empty", "-qm", "TEST later proof commit")
    replay = subprocess.run(
        [*command, "--planning-source", preparation], capture_output=True, text=True
    )
    assert replay.returncode == 0, replay.stderr
    assert replay.stdout == original.stdout
    ambiguous = subprocess.run(
        [*command, "--planning-source", "HEAD"], capture_output=True, text=True
    )
    assert ambiguous.returncode != 0 and not ambiguous.stdout
    assert "full commit identity" in ambiguous.stderr
    tasks = root / "openspec/changes/governance-state-substrate/tasks.md"
    tasks.write_text(tasks.read_text() + "\nHOSTILE planning drift after checkpoint.\n")
    changed = subprocess.run(
        [*command, "--planning-source", preparation], capture_output=True, text=True
    )
    assert changed.returncode != 0 and not changed.stdout
    assert "checkpoint current planning bytes" in changed.stderr


def test_temporal_missing_transition_never_emits_partial_candidate(tmp_path: Path) -> None:
    root = tmp_path / "shallow-evidence"
    root.mkdir()
    git(root, "init", "-q")
    git(root, "remote", "add", "origin", str(REPOSITORY_ROOT))
    git(root, "fetch", "--depth=1", "origin", POST_BRIDGE_SOURCE)
    git(root, "checkout", "--quiet", "--detach", "FETCH_HEAD")
    result = subprocess.run(
        [
            "node",
            str(REPOSITORY_ROOT / "scripts/governance/genesis/extract.mjs"),
            "--root",
            str(root),
            "--source",
            POST_BRIDGE_SOURCE,
            "--patch",
        ],
        capture_output=True,
        text=True,
    )
    assert result.returncode != 0 and not result.stdout
    assert "historical acceptance audit blocks candidate generation" in result.stderr
    assert "ADR-0015" in result.stderr and "ADR-0022" in result.stderr
    assert not (root / "tests/fixtures/governance/candidate").exists()


def test_temporal_archive_stage_cannot_be_rebound_to_common_source(
    temporal_candidate: Path,
) -> None:
    root = temporal_candidate
    path = "tests/fixtures/governance/candidate/source-manifest.json"
    manifest = load_state(root, path)
    row = next(r for r in manifest["historicalCompletions"] if r["landingId"] == "runner/L4")
    archive = row["evidence"]["archivedOpenSpec"]
    archive["archivedPackageIdentity"]["value"] = POST_BRIDGE_SOURCE
    script = (
        "import fs from 'node:fs';import {bundleSha256} from "
        "'./scripts/governance/model/archived-openspec.mjs';"
        "console.log(bundleSha256(JSON.parse(fs.readFileSync(0,'utf8'))))"
    )
    result = subprocess.run(
        ["node", "--input-type=module", "-e", script],
        cwd=REPOSITORY_ROOT,
        input=json.dumps(archive),
        text=True,
        capture_output=True,
        check=True,
    )
    archive["bundleSha256"] = result.stdout.strip()
    row["packageDisposition"]["archiveBundleSha256"] = archive["bundleSha256"]
    write_state(root, manifest, path)
    rebind_test_candidate(root)
    forged_test_genesis(root)
    assert_refused(root, "ADV-G98", path=REGISTRY_PATH)


@pytest.mark.parametrize("member", ["bridge-evidence.json", "bridge-verification.md"])
def test_temporal_consumed_bridge_is_immutable_historical_evidence(
    temporal_genesis: Path,
    member: str,
) -> None:
    root = temporal_genesis
    path = root / "openspec/changes/governance-state-substrate" / member
    path.write_bytes(path.read_bytes() + b"\n")
    assert_refused(root, "ADV-G31", path=REGISTRY_PATH)


@pytest.mark.parametrize("lifecycle", ["Accepted", "Rejected"])
def test_temporal_ordinary_non_self_reference_and_no_genesis_replay(
    tmp_path: Path, lifecycle: str
) -> None:
    root = history_repository(tmp_path, "ordinary-temporal")
    before = registry(root)
    base = git(root, "rev-parse", "HEAD")
    state = accepted_registry(root)
    adr = state["adrs"][0]
    if lifecycle == "Rejected":
        adr["lifecycle"], adr["resolves"], adr["acceptance"]["outcome"] = "Rejected", [], "rejected"
        document = root / adr["path"]
        document.write_text(
            document.read_text()
            .replace("Accepted", "Rejected")
            .replace("- **Closes:** [U4](unresolved.md#u4)", "- **Closes:** no unresolved decision")
        )
        adr["acceptance"]["contentDigest"] = hashlib.sha256(document.read_bytes()).hexdigest()
    script = """
import fs from 'node:fs'
import {transitionDigest,primitiveDigest,relationshipDigest}
  from './scripts/governance/model/index.mjs'
const {before,state}=JSON.parse(fs.readFileSync(0,'utf8')), adr=state.adrs[0]
adr.acceptance.transitionDigest=transitionDigest({schemaVersion:1,priorStateDigest:primitiveDigest(before),targetPrimitiveDigest:primitiveDigest(state),subject:adr.id,from:'Proposed',to:adr.lifecycle,contentDigest:adr.acceptance.contentDigest,relationshipDigest:relationshipDigest(state)})
console.log(JSON.stringify(state))
"""
    result = subprocess.run(
        ["node", "--input-type=module", "-e", script],
        cwd=REPOSITORY_ROOT,
        input=json.dumps({"before": before, "state": state}),
        text=True,
        capture_output=True,
        check=True,
    )
    state = json.loads(result.stdout)
    target = commit_registry(root, state, "TEST atomic date-only decision", render=True)
    assert target not in (root / REGISTRY_PATH).read_text()
    payload = assert_history_clean(root, base=base)
    observation = payload["decisionObservations"][0]
    assert observation["evaluatedRevision"] == target
    assert observation["decisionDate"] == "2026-08-30"
    # A genesis-null preimage cannot admit an ordinary transition.
    state = bind_acceptance_digest(root, state, 0, REGISTRY_PATH)
    commit_registry(root, state, "HOSTILE null predecessor digest")
    assert_history_refused(root, "ADV-G19", base=base)


def test_adv_g90_real_candidate_is_unattested_and_not_canonical_authority(tmp_path: Path) -> None:
    root = isolated_genesis(tmp_path)
    state = load_state(root, "tests/fixtures/governance/candidate/state.json")
    assert state["attestations"] == {"genesis": {}}
    assert not (root / REGISTRY_PATH).exists()
    result, payload = run_checker(root, "tests/fixtures/governance/candidate/state.json")
    assert result.returncode == 1, result.stderr
    assert {problem["code"] for problem in payload["problems"]} == {"ADV-G90", "ADV-G51"}


def test_ex_g16_g17_g19_g23_g24_g30_real_seed_with_test_envelopes(tmp_path: Path) -> None:
    root = isolated_genesis(tmp_path)
    base = git(root, "rev-parse", "HEAD")
    source, _ = frozen_candidate(root)
    frozen_before = frozen_candidate()
    state = install_test_genesis(root)
    result, payload = run_checker(root, REGISTRY_PATH)
    assert result.returncode == 0, (payload, result.stderr)
    assert payload["ok"] is True
    accepted = {adr["id"] for adr in state["adrs"] if adr["lifecycle"] == "Accepted"}
    assert accepted == {f"ADR-{number:04}" for number in [*range(1, 20), 21, 22, 23, 24]}
    assert payload["derived"]["questions"]["U4"]["resolved"] is False
    assert payload["derived"]["gates"]["runner/GATE-U4"]["satisfied"] is False
    assert payload["derived"]["readiness"]["runner/L9"]["state"] == "NotReady"
    assert len(state["landings"]) + len(state["gates"]) == 11
    members = state["attestations"]["genesisCompletion"]["members"]
    assert {member["landingId"] for member in members} == {
        f"runner/L{number}" for number in range(2, 8)
    }
    assert state["attestations"]["genesis"]["actor"] == "fixture:genesis-mechanism"
    assert state["attestations"]["genesis"]["activationBaseCommit"] == base
    assert frozen_candidate(root) == (source, "attested-activation-base")
    for name, target in PROMOTION_MEMBERS.items():
        assert (root / target).is_file()
        assert not (root / "tests/fixtures/governance/candidate" / name).exists()
        if name != "state.json":
            assert (root / target).read_bytes() == source[name]
    assert {**state, "attestations": {"genesis": {}}} == json.loads(source["state.json"])
    assert frozen_before == frozen_candidate()
    for landing in state["landings"]:
        completion = landing["delivery"]["completion"]
        if completion is not None:
            assert set(completion) == {"type", "digest", "evidence"}
            assert completion["type"] == "genesis-historical-completion-v1"


def test_ex_g31_genesis_terminal_records_survive_pairwise_continuation(tmp_path: Path) -> None:
    root = isolated_genesis(tmp_path)
    activation_base = git(root, "rev-parse", "HEAD")
    state = install_test_genesis(root)
    original_envelopes = json.loads(json.dumps(state["attestations"]))
    base = commit_registry(root, state, "TEST activation only")
    assert_history_clean(root, base=activation_base)
    state["questions"][0]["severity"] = "medium"
    write_state(root, state, REGISTRY_PATH)
    assert run_renderer(root, "write").returncode == 0
    commit_registry(root, state, "ordinary severity update after TEST genesis")
    assert_valid(root, REGISTRY_PATH)
    assert_history_clean(root, base=base)
    assert registry(root)["attestations"] == original_envelopes
    assert original_envelopes["genesis"]["activationBaseCommit"] == activation_base
    raw = json.loads(
        git(root, "show", activation_base + ":tests/fixtures/governance/candidate/state.json")
    )
    assert raw["questions"][0]["severity"] != state["questions"][0]["severity"]
    assert all(
        not (root / "tests/fixtures/governance/candidate" / name).exists()
        for name in PROMOTION_MEMBERS
    )


@pytest.fixture(scope="session")
def attested_genesis_template(tmp_path_factory: pytest.TempPathFactory) -> Path:
    root = isolated_genesis(tmp_path_factory.mktemp("genesis-template"))
    state = install_test_genesis(root)
    commit_registry(root, state, "isolated TEST genesis template")
    assert_valid(root, REGISTRY_PATH)
    return root


@pytest.fixture
def attested_genesis(tmp_path: Path, attested_genesis_template: Path) -> Path:
    root = tmp_path / "attested"
    subprocess.run(
        ["git", "clone", "--quiet", "--shared", str(attested_genesis_template), str(root)],
        check=True,
        capture_output=True,
        text=True,
    )
    return root


def introduce_proposed_consumer(root: Path) -> dict[str, Any]:
    """An ordinary proposal in a real, already activated TEST repository."""
    state = registry(root)
    path = "docs/decisions/ADR-0099-fixture-inventory-evolution.md"
    (root / path).write_text(
        "# ADR-0099: Fixture inventory evolution\n\n"
        "- **Status:** Proposed\n- **Date:** 2026-10-11\n"
        "- **Supersedes:** none\n- **Closes:** no unresolved decision\n\n"
        "## Context\n\nAn isolated test proposal.\n"
    )
    state["adrs"].append(
        {
            "id": "ADR-0099",
            "path": path,
            "title": "Fixture inventory evolution",
            "lifecycle": "Proposed",
            "proposedOn": "2026-10-11",
            "resolves": [],
            "supersedes": [],
            "acceptance": None,
        }
    )
    inventory = load_state(root, "governance/consumers.json")
    inventory["rows"].append(
        {
            "path": path,
            "factClasses": ["decision-lifecycle"],
            "disposition": "retained-semantic-prose",
            "generatedRegions": [],
            "historicalIdentity": None,
            "migrationLanding": None,
            "retainedReason": (
                "Decision text and its checked lifecycle header remain authored; "
                "the registry owns current lifecycle and terminal bytes remain digest-bound."
            ),
        }
    )
    write_state(root, inventory, "governance/consumers.json")
    write_state(root, state, REGISTRY_PATH)
    return state


PR131_BASE = "c9d2409a20df15e262ac7c8be56eb53379b19f11"
PR145_REVIEWED_HEAD = "1c72b19ffb5d1aa48ee05e793074ccfe38d2bba8"
PR131_FIXTURE = REPOSITORY_ROOT / "tests/fixtures/governance/genesis/pr131-stopped.json"
PR145_REVIEWED_PATHS = [
    "scripts/governance/genesis/README.md",
    "scripts/governance/model/README.md",
    "scripts/governance/model/consumers.mjs",
    "scripts/governance/model/history.mjs",
    "scripts/governance/model/validate.mjs",
    "scripts/render-governance-state.mjs",
    "tests/fixtures/governance/genesis/README.md",
    "tests/fixtures/governance/genesis/frozen.mjs",
    "tests/fixtures/governance/genesis/objects.mjs",
    "tests/test_governance_state.py",
]


def pr131_bytes(packed: dict[str, Any]) -> bytes:
    raw = zlib.decompress(base64.b64decode("".join(packed["zlibBase64"]), validate=True))
    assert hashlib.sha256(raw).hexdigest() == packed["sha256"]
    return raw


def pr131_git_bytes(root: Path, *args: str, data: bytes | None = None) -> bytes:
    return subprocess.run(
        ["git", *args],
        cwd=root,
        input=data,
        check=True,
        capture_output=True,
        env={**os.environ, **GIT_ENV, "GIT_NO_REPLACE_OBJECTS": "1"},
    ).stdout


def pr131_clone(source: Path, root: Path) -> Path:
    subprocess.run(
        ["git", "clone", "--quiet", "--shared", "--no-checkout", str(source), str(root)],
        check=True,
        capture_output=True,
        env={**os.environ, **GIT_ENV, "GIT_NO_REPLACE_OBJECTS": "1"},
    )
    git(root, "checkout", "--quiet", "--detach", git(source, "rev-parse", "HEAD"))
    return root


@pytest.fixture(scope="module")
def pr131_stopped_subject(tmp_path_factory: pytest.TempPathFactory) -> tuple[Path, dict[str, Any]]:
    """Exact read-only stop evidence replayed ONLY into a disposable repository.

    The compressed patch/receipts are historical test bytes, not another live
    governance surface. Their independently recorded hashes are checked before
    use; no local evidence directory, real activation worktree, or guessed base
    is consulted. ADR-0014 promotion determination: this adds reproduction
    evidence for the existing contract, not an architectural or knowledge rule.
    """
    data = json.loads(PR131_FIXTURE.read_bytes())
    proof = data["stopProof"]
    assert data["sourceBase"] == proof["base"] == PR131_BASE
    assert data["reviewedOverlay"] == PR145_REVIEWED_HEAD
    assert data["stopProofBytes"]["sha256"] == (
        "bb6e7814aaabd8243006d03ef15ea885d9d7d2d51bcc8fd994e148f327f0adff"
    )
    assert json.loads(pr131_bytes(data["stopProofBytes"])) == proof
    assert b"stopped at required ordinary-history regression" in pr131_bytes(data["stopNote"])
    patch = pr131_bytes(data["completeDiff"])
    assert (
        data["completeDiff"]["sha256"]
        == proof["completeDiffSha256"]
        == ("f7c80d4a427939c8bd4def9d1e17f036e9b7822c764c99b1cbff73cc400b5469")
    )
    assert data["firstFreshness"] == proof["firstFreshness"]
    assert data["firstFreshness"]["ok"] is True
    assert data["firstFreshness"]["result"]["activationBaseCommit"] == PR131_BASE
    root = pr131_clone(REPOSITORY_ROOT, tmp_path_factory.mktemp("pr131-stop") / "subject")
    git(root, "checkout", "--quiet", "--detach", PR131_BASE)
    intent = root / data["intentPath"]
    intent.write_bytes(pr131_bytes(data["intentBytes"]))
    assert hashlib.sha256(intent.read_bytes()).hexdigest() == proof["intent"]["sha256"]
    git(root, "add", data["intentPath"])
    assert git(root, "write-tree") == proof["intent"]["tree"]
    commit = (
        pr131_git_bytes(
            root,
            "hash-object",
            "-t",
            "commit",
            "-w",
            "--stdin",
            data=pr131_bytes(data["intentCommit"]),
        )
        .decode()
        .strip()
    )
    assert commit == proof["intent"]["commit"]
    git(root, "reset", "--hard", commit)
    assert git(root, "rev-parse", "HEAD^") == PR131_BASE
    pr131_git_bytes(root, "apply", "--binary", "-", data=patch)
    for row in proof["files"]:
        path = root / row["path"]
        assert path.exists() is row["present"], row["path"]
        if row["present"]:
            assert not path.is_symlink() and path.is_file()
            assert hashlib.sha256(path.read_bytes()).hexdigest() == row["sha256"], row["path"]
            path.chmod(row["mode"] & 0o777)
            assert path.stat().st_mode == row["mode"], row["path"]
    untracked = git(root, "ls-files", "--others", "--exclude-standard", "-z").split("\0")
    changed = sorted(set(git(root, "diff", "--name-only").splitlines() + untracked) - {""})
    assert changed == data["paths"] == proof["changedPaths"] == [r["path"] for r in proof["files"]]
    assert len(changed) == proof["changedPathCount"] == 87
    assert pr131_git_bytes(root, "status", "--porcelain=v1").decode() == data["status"]
    assert git(root, "diff", "--cached") == ""
    complete = pr131_git_bytes(root, "diff", "--binary", "--full-index", "--no-ext-diff")
    for path in untracked:
        result = subprocess.run(
            ["git", "diff", "--no-index", "--binary", "--full-index", "--", "/dev/null", path],
            cwd=root,
            capture_output=True,
            env={**os.environ, **GIT_ENV, "GIT_NO_REPLACE_OBJECTS": "1"},
        )
        assert result.returncode == 1
        complete += result.stdout
    assert complete == patch
    scopes, inventory = pr3_scope_inputs()
    assert sorted(assert_pr3_consumer_scope(scopes, inventory)) == changed
    assert (root / "governance/consumers.json").read_bytes() == pr131_git_bytes(
        root, "show", PR131_BASE + ":tests/fixtures/governance/candidate/consumers.json"
    )
    for member in data["firstFreshness"]["result"]["candidateFreezeIdentity"]["members"]:
        raw = pr131_git_bytes(root, "show", PR131_BASE + ":" + member["path"])
        assert hashlib.sha256(raw).hexdigest() == member["contentSha256"]
    # Every shared semantic implementation byte is the old exact-base byte;
    # the four enforcement entry-point edits are only the recorded stop patch.
    for path in git(root, "ls-files", "scripts/governance").splitlines():
        if path.endswith(".mjs"):
            assert (root / path).read_bytes() == pr131_git_bytes(
                root, "show", PR131_BASE + ":" + path
            )
    git(root, "add", "-A")
    assert (
        git(root, "write-tree")
        == data["reconstructedTree"]
        == ("c9b7cf1920d86ac11b8f0fac552c92f2801af220")
    )
    git(root, "commit", "-qm", "TEST preserved stop; no activation authority")
    return root, data


def pr145_overlay(root: Path) -> None:
    """Replay the exact historical PR-145 reviewed delta into a disposable stop copy."""
    assert git(
        REPOSITORY_ROOT, "diff", "--name-only", PR131_BASE, PR145_REVIEWED_HEAD
    ).splitlines() == (PR145_REVIEWED_PATHS)
    for name in PR145_REVIEWED_PATHS:
        reviewed = pr131_git_bytes(REPOSITORY_ROOT, "show", PR145_REVIEWED_HEAD + ":" + name)
        target = root / name
        target.write_bytes(
            (REPOSITORY_ROOT / name).read_bytes()
            if name == "tests/test_governance_state.py"
            else reviewed
        )


def pr131_current(
    root: Path, implementation: Path
) -> tuple[subprocess.CompletedProcess[str], dict[str, Any]]:
    result = subprocess.run(
        [
            "node",
            str(implementation / "scripts/check-governance-state.mjs"),
            "--root",
            str(root),
            "--json",
        ],
        capture_output=True,
        text=True,
    )
    return result, json.loads(result.stdout)


def pr131_render(root: Path, implementation: Path) -> None:
    result = subprocess.run(
        [
            "node",
            str(implementation / "scripts/render-governance-state.mjs"),
            "--root",
            str(root),
            "--write",
        ],
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, result.stdout + result.stderr


def pr131_row_bytes(raw: bytes) -> dict[str, bytes]:
    """Slice authored row bytes; equality is not a Python reserialization oracle."""
    text = raw.decode()
    cursor = text.index("[", text.index('"rows"')) + 1
    result: dict[str, bytes] = {}
    decoder = json.JSONDecoder()
    while True:
        while text[cursor].isspace() or text[cursor] == ",":
            cursor += 1
        if text[cursor] == "]":
            return result
        row, end = decoder.raw_decode(text, cursor)
        assert row["path"] not in result
        result[row["path"]] = text[cursor:end].encode()
        cursor = end


def test_pr131_stopped_old_failure_and_exact_inventory_transition(
    pr131_stopped_subject: tuple[Path, dict[str, Any]], tmp_path: Path
) -> None:
    old, evidence = pr131_stopped_subject
    root = pr131_clone(old, tmp_path / "transition")
    # First replay the actual stopped positive, using the unchanged old test.
    failed = subprocess.run(
        [
            sys.executable,
            "-m",
            "pytest",
            "-q",
            "-x",
            "--tb=short",
            "--basetemp",
            str(tmp_path / "old-test"),
            evidence["stopProof"]["failure"]["test"],
        ],
        cwd=root,
        capture_output=True,
        text=True,
    )
    assert failed.returncode == 1 and "1 failed" in failed.stdout, failed.stdout + failed.stderr
    minimal = sorted(
        {path.resolve() for path in (tmp_path / "old-test").glob("*/proposed-introduction")}
    )
    assert len(minimal) == 1
    run, stopped = run_history(
        minimal[0],
        base=git(minimal[0], "rev-parse", "HEAD^"),
        checker=old / "scripts/check-governance-history.mjs",
    )
    assert run.returncode == 1 and stopped["comparison"] == "pairwise"
    assert stopped["problems"] == evidence["stopProof"]["failure"]["payload"]["problems"]

    # Keep the exact stopped tree, adding only synthetic envelopes/projections.
    # Do not replace its 72 authored pointers with generic fixture prose.
    frozen = (root / "governance/consumers.json").read_bytes()
    generated = subprocess.run(
        [
            "node",
            str(old / "tests/fixtures/governance/genesis/envelope.mjs"),
            str(root),
            PR131_BASE,
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    state = json.loads(generated.stdout)
    assert {**state, "attestations": {"genesis": {}}} == registry(root)
    genesis = state["attestations"]["genesis"]
    first = evidence["firstFreshness"]["result"]
    assert genesis["activationBaseCommit"] == PR131_BASE
    assert genesis["candidateFreezeIdentity"] == first["candidateFreezeIdentity"]
    assert genesis["activationFreshness"]["digest"] == first["activationFreshnessDigest"]
    assert all(a["actor"] == "fixture:genesis-mechanism" for a in state["attestations"].values())
    (root / REGISTRY_PATH).write_text(generated.stdout)
    pr131_render(root, old)
    run, predecessor = pr131_current(root, old)
    assert run.returncode == 0 and predecessor["ok"], (predecessor, run.stderr)
    base = commit_registry(root, state, "TEST activation of exact stopped subject")
    continuation = commit_registry(root, state, "TEST unchanged predecessor continuation")
    run, unchanged = run_history(
        root, base=base, target=continuation, checker=old / "scripts/check-governance-history.mjs"
    )
    assert run.returncode == 0 and unchanged["comparison"] == "pairwise", unchanged
    assert (root / "governance/consumers.json").read_bytes() == frozen
    pointers = [
        r["path"] for r in json.loads(frozen)["rows"] if r["disposition"] == "stable-pointer"
    ]
    assert len(pointers) == 72
    assert all((root / p).read_bytes() == (old / p).read_bytes() for p in pointers)

    proposed = introduce_proposed_consumer(root)
    extended = (root / "governance/consumers.json").read_bytes()
    (root / "governance/consumers.json").write_bytes(frozen)
    pr131_render(root, old)
    missing = commit_registry(root, proposed, "TEST proposal without its row")
    run, missing_row = run_history(
        root, base=base, target=missing, checker=old / "scripts/check-governance-history.mjs"
    )
    assert run.returncode == 1 and missing_row["comparison"] == "pairwise"
    assert {p["code"] for p in missing_row["problems"]} == {"ADV-G46"}, missing_row
    assert any(
        p["message"] == "discovered governance surface has no inventory row"
        for p in missing_row["problems"]
    )
    (root / "governance/consumers.json").write_bytes(extended)
    added = commit_registry(root, proposed, "TEST proposal with its required row")
    run, equality = run_history(
        root, base=base, target=added, checker=old / "scripts/check-governance-history.mjs"
    )
    assert run.returncode == 1 and equality["comparison"] == "pairwise"
    # The old model cannot derive target questions after the inventory refusal,
    # so pairwise history also reports the two missing derived resolutions.
    assert {p["code"] for p in equality["problems"]} == {"ADV-G46", "ADV-G35"}, equality
    assert {(p["path"], p["message"]) for p in equality["problems"] if p["code"] == "ADV-G35"} == {
        ("$.questions.U6", "a resolved question became unresolved"),
        ("$.questions.U7", "a resolved question became unresolved"),
    }
    assert any(
        p["message"] == "the evaluated revision must carry the unchanged frozen consumer inventory"
        for p in equality["problems"]
    )

    pr145_overlay(root)
    pr131_render(root, root)
    run, current = pr131_current(root, root)
    assert run.returncode == 0 and current["ok"], (current, run.stderr)
    target = commit_registry(root, proposed, "TEST same proposal with reviewed PR-145 overlay")
    run, history = run_history(
        root, base=base, target=target, checker=root / "scripts/check-governance-history.mjs"
    )
    assert run.returncode == 0 and history["ok"] and history["comparison"] == "pairwise", history
    after = (root / "governance/consumers.json").read_bytes()
    assert after == extended
    before_rows, after_rows = pr131_row_bytes(frozen), pr131_row_bytes(after)
    assert len(after_rows) == len(before_rows) + 1
    assert all(after_rows[path] == raw for path, raw in before_rows.items())
    assert set(after_rows) - set(before_rows) == {proposed["adrs"][-1]["path"]}
    assert pr131_git_bytes(root, "show", base + ":governance/consumers.json") == frozen
    assert (
        pr131_git_bytes(
            root, "show", PR131_BASE + ":tests/fixtures/governance/candidate/consumers.json"
        )
        == frozen
    )
    assert registry(root)["attestations"] == state["attestations"]
    receipt = {
        "sourceBase": PR131_BASE,
        "reviewedOverlay": PR145_REVIEWED_HEAD,
        "stoppedTree": evidence["reconstructedTree"],
        "stoppedDiffSha256": evidence["completeDiff"]["sha256"],
        "verifiedChangedPaths": evidence["paths"],
        "stoppedHistory": stopped,
        "baselineContinuation": unchanged,
        "oldMissingRow": missing_row,
        "oldFrozenEquality": equality,
        "newCurrent": {"ok": current["ok"], "consumerCounts": current["derived"]["consumerCounts"]},
        "newHistory": history,
        "frozenInventorySha256": hashlib.sha256(frozen).hexdigest(),
        "predecessorRowsByteIdentical": len(before_rows),
        "currentRows": len(after_rows),
    }
    # Outside the subject: a rerunner can inspect the actual CLI receipts without
    # adding a discovered surface to the repository whose behavior is measured.
    (tmp_path / "pr131-transition-receipt.json").write_text(json.dumps(receipt, indent=2) + "\n")


_PR131_POST_ENFORCEMENT_BATCHES = (
    "standalone-controls",
    "attested-controls-1",
    "attested-controls-2",
)


@pytest.fixture(scope="module")
def pr131_post_enforcement_subject(
    pr131_stopped_subject: tuple[Path, dict[str, Any]],
    tmp_path_factory: pytest.TempPathFactory,
) -> tuple[Path, dict[str, list[str]]]:
    """Verify PR-131 stop refusal, PR-145 overlay parity, and the exact 29-control partition."""
    old, evidence = pr131_stopped_subject
    root = pr131_clone(old, tmp_path_factory.mktemp("pr131-controls") / "controls")
    _, before = pr131_current(root, old)
    assert not before["ok"]
    assert Counter(p["code"] for p in before["problems"]) == {
        "ADV-G90": 6,
        "ADV-G51": 7,
        "ADV-G76": 1,
    }
    pr145_overlay(root)
    _, after = pr131_current(root, root)
    assert after["problems"] == before["problems"], after
    collect = subprocess.run(
        [
            sys.executable,
            "-m",
            "pytest",
            "--collect-only",
            "-q",
            *evidence["postEnforcementSelection"],
        ],
        cwd=root,
        capture_output=True,
        text=True,
        check=True,
    )
    nodes = [line for line in collect.stdout.splitlines() if line.startswith("tests/")]
    assert nodes == evidence["collectedPostEnforcementControls"]
    assert nodes[:23] == evidence["previouslyPassingControls"]
    assert evidence["previouslyPassingControlCount"] == 23 and len(nodes) == 28
    all_controls = [evidence["stopProof"]["failure"]["test"], *nodes]
    assert len(all_controls) == 29
    # Partition the exact 29 verified controls into 3 disjoint balanced batches so
    # CI shards execute them in parallel instead of hitting a ~12-15m single-test
    # Amdahl floor while preserving every assertion and negative control:
    #   - standalone-controls: 4 tmp_path-only controls (no attested_genesis_template)
    #   - attested-controls-1 / attested-controls-2: balanced halves of the remaining 25
    batches: dict[str, list[str]] = {
        "standalone-controls": all_controls[1:5],
        "attested-controls-1": [all_controls[0], *all_controls[5:21], all_controls[28]],
        "attested-controls-2": all_controls[21:28],
    }
    assert tuple(batches) == _PR131_POST_ENFORCEMENT_BATCHES
    flattened = [node for batch in batches.values() for node in batch]
    assert len(flattened) == len(all_controls) == 29
    assert len(set(flattened)) == 29
    assert set(flattened) == set(all_controls)
    return root, batches


@pytest.mark.parametrize("batch", _PR131_POST_ENFORCEMENT_BATCHES)
def test_pr131_stopped_post_enforcement_controls(
    pr131_post_enforcement_subject: tuple[Path, dict[str, list[str]]],
    tmp_path: Path,
    batch: str,
) -> None:
    root, batches = pr131_post_enforcement_subject
    selected = batches[batch]
    assert selected
    result = subprocess.run(
        [
            sys.executable,
            "-m",
            "pytest",
            "-q",
            "-x",
            "--tb=short",
            "--basetemp",
            str(tmp_path / "nested"),
            "-p",
            "no:cacheprovider",
            *selected,
        ],
        cwd=root,
        env={**os.environ, "PYTHONDONTWRITEBYTECODE": "1"},
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert f"{len(selected)} passed" in result.stdout, result.stdout


def test_pr131_portable_evidence_does_not_change_discovery_or_frozen_scope() -> None:
    script = """
import {readFileSync} from 'node:fs'
import {discoverConsumers} from './scripts/governance/model/consumers.mjs'
const path='tests/fixtures/governance/genesis/pr131-stopped.json'
const entries=new Map([[path,{bytes:readFileSync(path)}]])
console.log(JSON.stringify(discoverConsumers({entries})))
"""
    result = subprocess.run(
        ["node", "--input-type=module", "-e", script],
        cwd=REPOSITORY_ROOT,
        capture_output=True,
        text=True,
        check=True,
    )
    assert json.loads(result.stdout) == []
    scopes, inventory = pr3_scope_inputs()
    evidence = json.loads(PR131_FIXTURE.read_bytes())
    assert sorted(assert_pr3_consumer_scope(scopes, inventory)) == evidence["paths"]


def test_post_genesis_new_proposal_preserves_genesis_and_evolves_consumers(
    attested_genesis: Path,
) -> None:
    root = attested_genesis
    before = registry(root)
    original_inventory = load_state(root, "governance/consumers.json")
    manifest = (root / "governance/genesis-source-manifest.json").read_bytes()
    base = git(root, "rev-parse", "HEAD")
    state = introduce_proposed_consumer(root)
    rendered = run_renderer(root, "write")
    assert rendered.returncode == 0, rendered.stderr
    payload = assert_valid(root, REGISTRY_PATH)
    assert payload["derived"]["consumerCounts"]["retained-semantic-prose"] == 70
    assert payload["derived"]["genesisConsumerCounts"]["retained-semantic-prose"] == 69
    assert "| ADR-0099 | Proposed |" in (root / "docs/decisions/INDEX.md").read_text()
    rendered_state = (root / "governance/STATE.md").read_text()
    frozen_table, current_table = rendered_state.split("## Current consumer inventory", 1)
    assert "| retained-semantic-prose | 69 |" in frozen_table
    assert "| retained-semantic-prose | 70 |" in current_table
    commit_registry(root, state, "TEST ordinary proposal and consumer registration")
    assert assert_history_clean(root, base=base)["comparison"] == "pairwise"
    assert run_renderer(root, "check").returncode == 0
    assert run_query(root, json_form=True).returncode == 0
    assert state["attestations"] == before["attestations"]
    assert (root / "governance/genesis-source-manifest.json").read_bytes() == manifest
    frozen = json.loads(
        git(
            root,
            "show",
            before["attestations"]["genesis"]["activationBaseCommit"]
            + ":tests/fixtures/governance/candidate/consumers.json",
        )
    )
    assert frozen == original_inventory
    current = load_state(root, "governance/consumers.json")
    assert all(row in current["rows"] for row in frozen["rows"])
    recovered, layout = frozen_candidate(root)
    assert layout == "attested-activation-base"
    assert json.loads(recovered["consumers.json"]) == original_inventory


def test_post_genesis_projection_order_under_activation_enforcement(
    temporal_genesis: Path,
    pr131_stopped_subject: tuple[Path, dict[str, Any]],
    tmp_path: Path,
) -> None:
    # The portable stopped subject supplies real task-8.5 entry points, even
    # while the repository's own main is still pre-activation. No gate mock.
    # Use temporal_genesis (complete non-Tier-2-skipped inventory matching the
    # frozen PR-131 checkGovernanceSurfaces CLI) while overlaying the live
    # governance model and renderer below.
    stopped, _ = pr131_stopped_subject
    implementation = pr131_clone(stopped, tmp_path / "enforcement")
    pr145_overlay(implementation)
    # Overlay the current governance model/renderer on top of the task-8.5 CLI
    # entry points so enforcement exercises the live witness/consumer contract
    # that produced temporal_genesis, rather than stale PR-145 model bytes.
    for rel in (
        "scripts/governance/model/consumers.mjs",
        "scripts/governance/model/decision-evidence.mjs",
        "scripts/governance/model/validate.mjs",
        "scripts/render-governance-state.mjs",
    ):
        (implementation / rel).write_bytes((REPOSITORY_ROOT / rel).read_bytes())
    root = temporal_genesis
    run, predecessor = pr131_current(root, implementation)
    assert run.returncode == 0 and predecessor["ok"], (predecessor, run.stderr)
    original_envelopes = registry(root)["attestations"]
    base = git(root, "rev-parse", "HEAD")
    state = introduce_proposed_consumer(root)
    stale_targets = target_bytes(root)
    run, stale = pr131_current(root, implementation)
    assert run.returncode == 1 and not stale["ok"], (stale, run.stderr)
    assert {(p["code"], p["path"]) for p in stale["problems"]} == {
        ("ADV-G36", "governance/STATE.md"),
        ("ADV-G36", "docs/decisions/INDEX.md"),
    }
    assert target_bytes(root) == stale_targets
    pr131_render(root, implementation)
    run, current = pr131_current(root, implementation)
    assert run.returncode == 0 and current["ok"], (current, run.stderr)
    assert run_renderer(root, "check").returncode == 0
    assert registry(root) == state
    assert state["attestations"] == original_envelopes
    target = commit_registry(root, state, "TEST render proposal before current/history validation")
    run, history = run_history(
        root,
        base=base,
        target=target,
        checker=implementation / "scripts/check-governance-history.mjs",
    )
    assert run.returncode == 0 and history["ok"] and history["comparison"] == "pairwise", history
    (tmp_path / "projection-order-receipt.json").write_text(
        json.dumps(
            {
                "beforeRender": {"ok": stale["ok"], "problems": stale["problems"]},
                "afterRender": {"ok": current["ok"], "problems": current["problems"]},
                "history": history,
            },
            indent=2,
        )
        + "\n"
    )


def test_post_genesis_repository_setup_recovers_only_frozen_evidence(
    attested_genesis: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root = attested_genesis
    frozen, _ = frozen_candidate(root)
    state = introduce_proposed_consumer(root)
    commit_registry(root, state, "TEST evolved repository for evidence setup")
    hydrated = subprocess.run(
        ["node", str(REPOSITORY_ROOT / "tests/fixtures/governance/genesis/objects.mjs"), str(root)],
        capture_output=True,
        text=True,
    )
    assert hydrated.returncode == 0, hydrated.stderr
    strict = subprocess.run(["node", str(FROZEN_LOADER), str(root)], capture_output=True, text=True)
    assert strict.returncode != 0 and not strict.stdout
    # Reconstruct the exact pre-activation test subject from this evolved repo.
    # This must not copy the later proposal back into the frozen seed.
    monkeypatch.setattr(sys.modules[__name__], "REPOSITORY_ROOT", root)
    reconstructed = isolated_genesis(tmp_path, "reconstructed-pre-activation")
    assert not (reconstructed / "docs/decisions/ADR-0099-fixture-inventory-evolution.md").exists()
    assert frozen_candidate(reconstructed) == (frozen, "pre-promotion")
    install_test_genesis(reconstructed)
    assert_valid(reconstructed, REGISTRY_PATH)


@pytest.mark.parametrize(
    "case",
    [
        "missing-row",
        "orphan-row",
        "historical-record",
        "not-a-governance-consumer",
        "stable-pointer",
        "duplicate-row",
        "unknown-field",
        "uncovered-class",
        "invented-historical-identity",
    ],
)
def test_post_genesis_proposal_inventory_is_closed(attested_genesis: Path, case: str) -> None:
    root = attested_genesis
    base = git(root, "rev-parse", "HEAD")
    state = introduce_proposed_consumer(root)
    inventory = load_state(root, "governance/consumers.json")
    row = next(r for r in inventory["rows"] if "ADR-0099-" in r["path"])
    if case == "missing-row":
        inventory["rows"].remove(row)
    elif case == "orphan-row":
        state["adrs"] = [adr for adr in state["adrs"] if adr["id"] != "ADR-0099"]
    elif case in {"historical-record", "not-a-governance-consumer", "stable-pointer"}:
        row["disposition"] = case
    elif case == "duplicate-row":
        inventory["rows"].append(row.copy())
    elif case == "unknown-field":
        inventory["evolutionApproved"] = True
    elif case == "uncovered-class":
        with (root / row["path"]).open("a") as document:
            document.write("\nU4 remains unresolved.\n")
    else:
        row["historicalIdentity"] = {"class": "local-git-commit", "value": base}
    write_state(root, inventory, "governance/consumers.json")
    write_state(root, state, REGISTRY_PATH)
    assert_refused(root, "ADV-G46", path=REGISTRY_PATH)
    commit_registry(root, state, "HOSTILE incomplete or weakened consumer registration")
    assert_history_refused(root, "ADV-G46", base=base)


@pytest.mark.parametrize(
    "disposition",
    [
        "generated-region",
        "stable-pointer",
        "historical-record",
        "retained-semantic-prose",
        "not-a-governance-consumer",
    ],
)
def test_post_genesis_frozen_classifications_cannot_be_downgraded(
    attested_genesis: Path, disposition: str
) -> None:
    root = attested_genesis
    base = git(root, "rev-parse", "HEAD")
    inventory = load_state(root, "governance/consumers.json")
    row = next(r for r in inventory["rows"] if r["disposition"] == disposition)
    row["disposition"] = (
        "not-a-governance-consumer"
        if disposition != "not-a-governance-consumer"
        else "retained-semantic-prose"
    )
    row["generatedRegions"] = []
    row["historicalIdentity"] = None
    row["retainedReason"] = "HOSTILE replacement rationale is not classification authority."
    write_state(root, inventory, "governance/consumers.json")
    assert_refused(root, "ADV-G46", path=REGISTRY_PATH)
    recovered = subprocess.run(
        ["node", str(FROZEN_LOADER), str(root), "--evidence-only"],
        capture_output=True,
        text=True,
    )
    assert recovered.returncode != 0 and not recovered.stdout
    commit_registry(root, registry(root), "HOSTILE genesis row reclassification")
    assert_history_refused(root, "ADV-G46", base=base)


@pytest.mark.parametrize(
    "path",
    [
        "unregistered.md",
        "unregistered.yaml",
        "unregistered.bin",
        "openspec/changes/unregistered/design.md",
        "governance/unregistered.md",
        "scripts/unregistered.mjs",
    ],
)
def test_post_genesis_discovery_never_inherits_a_directory_exemption(
    attested_genesis: Path, path: str
) -> None:
    root = attested_genesis
    base = git(root, "rev-parse", "HEAD")
    document = root / path
    document.parent.mkdir(parents=True, exist_ok=True)
    document.write_bytes(b"ADR-0020 Proposed\n" + (b"\xff" if path.endswith(".bin") else b""))
    # Checkout sees the new file before staging; history sees only its own tree.
    assert_refused(root, "ADV-G46", path=REGISTRY_PATH)
    commit_registry(root, registry(root), "HOSTILE unclassified surface after genesis")
    assert_history_refused(root, "ADV-G46", base=base)


@pytest.mark.parametrize("case", ["frozen-delete", "new-classification-change", "new-row-delete"])
def test_post_genesis_predecessor_rows_survive_every_revision(
    attested_genesis: Path, case: str
) -> None:
    root = attested_genesis
    state = introduce_proposed_consumer(root)
    rendered = run_renderer(root, "write")
    assert rendered.returncode == 0, rendered.stderr
    assert_valid(root, REGISTRY_PATH)
    base = commit_registry(root, state, "TEST first proposal registration")
    inventory = load_state(root, "governance/consumers.json")
    new_row = next(r for r in inventory["rows"] if "ADR-0099-" in r["path"])
    if case == "new-classification-change":
        # Shape and current coverage remain valid; only predecessor comparison
        # can prove that this established row's fact classification was changed.
        new_row["factClasses"].append("question-resolution")
    else:
        inventory["rows"].remove(new_row if case == "new-row-delete" else inventory["rows"][0])
    write_state(root, inventory, "governance/consumers.json")
    if case == "new-classification-change":
        assert_valid(root, REGISTRY_PATH)
    else:
        assert_refused(root, "ADV-G46", path=REGISTRY_PATH)
    commit_registry(root, state, "HOSTILE post-genesis predecessor row mutation")
    assert_history_refused(root, "ADV-G46", base=base)


def test_post_genesis_extension_cannot_use_the_genesis_exception(attested_genesis: Path) -> None:
    root = attested_genesis
    state = introduce_proposed_consumer(root)
    rendered = run_renderer(root, "write")
    assert rendered.returncode == 0, rendered.stderr
    assert_valid(root, REGISTRY_PATH)
    commit_registry(root, state, "HOSTILE extension disguised as first activation")
    payload = assert_history_refused(
        root, "ADV-G46", base=state["attestations"]["genesis"]["activationBaseCommit"]
    )
    assert any(
        "evolution requires a registry predecessor" in p["message"] for p in payload["problems"]
    )


@pytest.mark.parametrize("lifecycle", ["Accepted", "Rejected"])
def test_post_genesis_proposal_row_survives_terminal_transition(
    attested_genesis: Path, lifecycle: str
) -> None:
    root = attested_genesis
    frozen_manifest = (root / "governance/genesis-source-manifest.json").read_bytes()
    old_base = git(root, "rev-parse", "HEAD")
    before = introduce_proposed_consumer(root)
    rendered = run_renderer(root, "write")
    assert rendered.returncode == 0, rendered.stderr
    assert_valid(root, REGISTRY_PATH)
    base = commit_registry(root, before, "TEST new decision starts as proposal")
    assert assert_history_clean(root, base=old_base)["comparison"] == "pairwise"
    assert (root / "governance/genesis-source-manifest.json").read_bytes() == frozen_manifest
    state = registry(root)
    inventory_bytes = (root / "governance/consumers.json").read_bytes()
    adr = next(adr for adr in state["adrs"] if adr["id"] == "ADR-0099")
    document = root / adr["path"]
    document.write_text(
        document.read_text().replace(
            "- **Status:** Proposed",
            f"- **Status:** {lifecycle}\n- **{lifecycle}:** 2026-10-11\n- **Deciders:** @fixture",
        )
    )
    content_digest = hashlib.sha256(document.read_bytes()).hexdigest()
    adr["lifecycle"] = lifecycle
    adr["acceptance"] = {
        "transitionDigest": "0" * 64,
        "contentDigest": content_digest,
        "reviewedIdentity": {"class": "content-sha256", "value": content_digest},
        "actor": "@fixture",
        "decisionDate": "2026-10-11",
        "outcome": lifecycle.lower(),
        "authority": {
            "type": "github-issue",
            "repository": "fixture/isolated-repository",
            "number": 1,
        },
    }
    script = """
import fs from 'node:fs'
import {transitionDigest,primitiveDigest,relationshipDigest}
  from './scripts/governance/model/index.mjs'
const {before,state}=JSON.parse(fs.readFileSync(0,'utf8'))
const adr=state.adrs.find(row=>row.id==='ADR-0099')
adr.acceptance.transitionDigest=transitionDigest({schemaVersion:1,
  priorStateDigest:primitiveDigest(before),targetPrimitiveDigest:primitiveDigest(state),
  subject:adr.id,from:'Proposed',to:adr.lifecycle,contentDigest:adr.acceptance.contentDigest,
  relationshipDigest:relationshipDigest(state)})
console.log(JSON.stringify(state))
"""
    result = subprocess.run(
        ["node", "--input-type=module", "-e", script],
        cwd=REPOSITORY_ROOT,
        input=json.dumps({"before": before, "state": state}),
        text=True,
        capture_output=True,
        check=True,
    )
    state = json.loads(result.stdout)
    write_state(root, state, REGISTRY_PATH)
    rendered = run_renderer(root, "write")
    assert rendered.returncode == 0, rendered.stderr
    assert_valid(root, REGISTRY_PATH)
    commit_registry(root, state, "TEST ordinary terminal decision")
    assert assert_history_clean(root, base=base)["comparison"] == "pairwise"
    assert (root / "governance/consumers.json").read_bytes() == inventory_bytes
    assert (root / "governance/genesis-source-manifest.json").read_bytes() == frozen_manifest
    assert state["attestations"] == before["attestations"]
    # Collapsing introduction and the terminal transition skips the required
    # predecessor. A well-formed current snapshot cannot prove that history.
    assert_history_refused(root, "ADV-G08", "ADV-G46", base=old_base)


@pytest.mark.parametrize(
    "case,code",
    [
        ("missing-base", "ADV-G76"),
        ("malformed-base", "ADV-G76"),
        ("unresolvable-base", "ADV-G76"),
        ("no-checkout-fallback", "ADV-G76"),
        ("source-not-base", "ADV-G76"),
        ("missing-member", "ADV-G76"),
        ("executable-member", "ADV-G76"),
        ("symlink-member", "ADV-G76"),
        ("gitlink-member", "ADV-G76"),
        ("noncanonical-member", "ADV-G76"),
        ("duplicate-key", "ADV-G76"),
        ("attested-seed", "ADV-G76"),
        ("altered-member", "ADV-G76"),
        ("wrong-freeze", "ADV-G76"),
        ("wrong-seed", "ADV-G62"),
        ("wrong-relationship", "ADV-G20"),
        ("wrong-source", "ADV-G87"),
        ("wrong-freshness", "ADV-G74"),
    ],
)
def test_genesis_recovery_uses_only_exact_attested_base(
    attested_genesis: Path, tmp_path: Path, case: str, code: str
) -> None:
    root = attested_genesis
    state = registry(root)
    genesis = state["attestations"]["genesis"]
    original_base = genesis["activationBaseCommit"]
    if case == "missing-base":
        del genesis["activationBaseCommit"]
    elif case == "malformed-base":
        genesis["activationBaseCommit"] = "HEAD~1"
    elif case in {"unresolvable-base", "no-checkout-fallback"}:
        genesis["activationBaseCommit"] = "0" * 40
        if case == "no-checkout-fallback":
            # Valid matching copies must not rescue an unobservable bound base.
            for name, candidate_bytes in frozen_candidate(root)[0].items():
                (root / "tests/fixtures/governance/candidate" / name).write_bytes(candidate_bytes)
    elif case == "source-not-base":
        genesis["activationBaseCommit"] = genesis["sourceSnapshotIdentity"]["value"]
    elif case.endswith("member") or case in {"duplicate-key", "attested-seed"}:
        # Construct an exact hostile Git object without replacing HEAD or
        # resurrecting candidate files in the promoted subject's working tree.
        index = tmp_path / "recovery-test-index"
        env = {
            **GIT_ENV,
            "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
            "HOME": str(root),
            "GIT_INDEX_FILE": str(index),
            "GIT_NO_REPLACE_OBJECTS": "1",
        }

        def indexed(*args: str, content: str | None = None) -> str:
            return subprocess.run(
                ["git", *args],
                cwd=root,
                env=env,
                input=content,
                text=True,
                capture_output=True,
                check=True,
            ).stdout.strip()

        member = "tests/fixtures/governance/candidate/" + (
            "state.json" if case == "attested-seed" else "consumers.json"
        )
        try:
            indexed("read-tree", original_base)
            if case == "missing-member":
                indexed("update-index", "--force-remove", member)
            else:
                content = git(root, "show", original_base + ":" + member) + "\n"
                mode = "100644"
                if case == "executable-member":
                    mode = "100755"
                elif case == "symlink-member":
                    mode, content = "120000", "state.json"
                elif case == "noncanonical-member":
                    content = json.dumps(json.loads(content))
                elif case == "duplicate-key":
                    content = content.replace(
                        '"schemaVersion": 1', '"schemaVersion": 1, "schemaVersion": 1', 1
                    )
                elif case == "attested-seed":
                    content = content.replace(
                        '"genesis": {}', '"genesis": {"actor": "fixture:hostile"}'
                    )
                elif case == "altered-member":
                    content = content.replace("Frozen pre-activation", "HOSTILE pre-activation", 1)
                oid = indexed("hash-object", "-w", "--stdin", content=content)
                if case == "gitlink-member":
                    mode, oid = "160000", original_base
                indexed("update-index", "--add", "--cacheinfo", mode, oid, member)
            tree = indexed("write-tree")
            genesis["activationBaseCommit"] = indexed(
                "commit-tree", tree, "-p", original_base, "-m", "HOSTILE exact recovery base"
            )
        finally:
            index.unlink(missing_ok=True)
    elif case == "wrong-freeze":
        genesis["candidateFreezeIdentity"]["bundleSha256"] = "0" * 64
    elif case == "wrong-seed":
        genesis["seedDigest"] = "0" * 64
    elif case == "wrong-relationship":
        genesis["relationshipEquivalenceDigest"] = "0" * 64
    elif case == "wrong-source":
        genesis["sourceSnapshotIdentity"]["value"] = "0" * 40
    else:
        genesis["activationFreshness"]["digest"] = "0" * 64
    if case != "missing-base":
        rehash_outer(state)
    write_state(root, state, REGISTRY_PATH)
    payload = assert_refused(root, code, path=REGISTRY_PATH)
    assert "derived" not in payload
    # The valid base still exists. It must not be selected in place of the
    # exact hostile binding by HEAD-parent, matching-content or source guessing.
    assert git(root, "cat-file", "-t", original_base) == "commit"
    assert all(
        (root / "tests/fixtures/governance/candidate" / n).exists()
        == (case == "no-checkout-fallback")
        for n in PROMOTION_MEMBERS
    )
    commit_registry(root, state, "HOSTILE genesis recovery evidence")
    assert_history_refused(root, code, base=original_base)


@pytest.mark.parametrize(
    "case", ["surviving-one", "surviving-all", "missing-consumers", "changed-consumers"]
)
def test_positive_genesis_promoted_layout_is_load_bearing(
    attested_genesis: Path, case: str
) -> None:
    root = attested_genesis
    frozen, layout = frozen_candidate(root)
    assert layout == "attested-activation-base"
    if case.startswith("surviving"):
        names = list(PROMOTION_MEMBERS) if case == "surviving-all" else ["state.json"]
        for name in names:
            (root / "tests/fixtures/governance/candidate" / name).write_bytes(frozen[name])
        code = "ADV-G55"
    else:
        path = root / "governance/consumers.json"
        if case == "missing-consumers":
            path.unlink()
        else:
            path.write_bytes(path.read_bytes() + b"\n")
        code = "ADV-G46"
    assert_refused(root, code, path=REGISTRY_PATH)
    refused = subprocess.run(
        ["node", str(FROZEN_LOADER), str(root)], capture_output=True, text=True
    )
    assert refused.returncode != 0 and not refused.stdout


@pytest.mark.parametrize(
    ("case", "code"),
    [
        ("ordinary-digest", "ADV-G88"),
        ("prior-lifecycle", "ADV-G02"),
        ("per-landing-attestation", "ADV-G02"),
        ("type-alias", "ADV-G88"),
        ("extra-row", "ADV-G87"),
        ("missing-row", "ADV-G87"),
        ("source-mismatch", "ADV-G87"),
        ("evidence-mismatch", "ADV-G87"),
        ("extra-waiver", "ADV-G86"),
        ("missing-waiver", "ADV-G86"),
        ("wildcard-waiver", "ADV-G86"),
        ("duplicate-waiver", "ADV-G86"),
        ("misbound-landing", "ADV-G86"),
        ("wrong-profile", "ADV-G86"),
        ("wrong-witness", "ADV-G86"),
        ("spike-disposition", "ADV-G86"),
        ("missing-member", "ADV-G51"),
        ("extra-member", "ADV-G51"),
        ("duplicate-member", "ADV-G65"),
        ("reassociated-digest", "ADV-G65"),
        ("manifest-as-attestation", "ADV-G02"),
        ("unattested", "ADV-G90"),
        ("general-source", "ADV-G87"),
        ("seed-digest", "ADV-G62"),
        ("relationship-count", "ADV-G20"),
        ("freeze-label", "ADV-G76"),
        ("freeze-missing-member", "ADV-G76"),
        ("freshness-skipped", "ADV-G74"),
        ("closed-row-alias", "ADV-G02"),
    ],
)
def test_adv_g51_g52_g57_g62_g65_g76_g86_g87_g88_genesis_hostile_bindings(
    attested_genesis: Path,
    case: str,
    code: str,
) -> None:
    root = attested_genesis
    state = registry(root)
    manifest = load_state(root, "governance/genesis-source-manifest.json")
    landing = next(node for node in state["landings"] if node["id"] == "runner/L4")
    completion = landing["delivery"]["completion"]
    row = next(
        item for item in manifest["historicalCompletions"] if item["landingId"] == "runner/L4"
    )
    if case in {"missing-waiver", "duplicate-waiver"}:
        row = next(
            item for item in manifest["historicalCompletions"] if item["landingId"] == "runner/L5"
        )
    disposition = row["packageDisposition"]
    genesis = state["attestations"]["genesis"]
    members = state["attestations"]["genesisCompletion"]["members"]
    if case == "ordinary-digest":
        completion["digest"] = "a" * 64
    elif case == "prior-lifecycle":
        completion["from"] = "Planned"
    elif case == "per-landing-attestation":
        completion["attestation"] = {}
    elif case == "type-alias":
        completion["type"] = "historical-completion"
    elif case == "extra-row":
        extra = json.loads(json.dumps(row))
        extra["landingId"] = "runner/L8"
        manifest["historicalCompletions"].append(extra)
    elif case == "missing-row":
        manifest["historicalCompletions"].remove(row)
    elif case == "source-mismatch":
        row["sourceSnapshotIdentity"]["value"] = git(root, "rev-parse", DURABLE_PR2A + "^")
    elif case == "evidence-mismatch":
        row["evidence"]["archivedOpenSpec"]["bundleSha256"] = "a" * 64
    elif case == "extra-waiver":
        disposition["waivedMinimumArtifacts"].append("proposal.md")
    elif case == "missing-waiver":
        assert disposition["waivedMinimumArtifacts"]
        disposition["waivedMinimumArtifacts"] = []
    elif case == "wildcard-waiver":
        disposition["waivedMinimumArtifacts"] = ["*"]
    elif case == "duplicate-waiver":
        disposition["waivedMinimumArtifacts"] *= 2
    elif case == "misbound-landing":
        disposition["landingId"] = "runner/L5"
    elif case == "wrong-profile":
        disposition["packageProfile"] = "ordinary"
    elif case == "wrong-witness":
        disposition["reviewWitness"] = "required-content-backed-v2"
    elif case == "spike-disposition":
        spike = next(
            item for item in manifest["historicalCompletions"] if item["landingId"] == "runner/L6"
        )
        spike["packageDisposition"] = disposition
    elif case == "missing-member":
        members.pop()
    elif case == "extra-member":
        members.append({"landingId": "runner/L8", "digest": "8" * 64})
    elif case == "duplicate-member":
        members.append(members[0].copy())
    elif case == "reassociated-digest":
        members[1]["digest"] = members[0]["digest"]
    elif case == "manifest-as-attestation":
        state["attestations"]["genesisCompletion"] = manifest
    elif case == "unattested":
        state["attestations"] = {"genesis": {}}
    elif case == "general-source":
        genesis["sourceSnapshotIdentity"]["value"] = git(root, "rev-parse", DURABLE_PR2A + "^")
    elif case == "seed-digest":
        genesis["seedDigest"] = "a" * 64
    elif case == "relationship-count":
        genesis["relationshipEquivalenceDigest"] = hashlib.sha256(b"2 resolved").hexdigest()
    elif case == "freeze-label":
        genesis["candidateFreezeIdentity"] = {"label": "reviewed-candidate"}
    elif case == "freeze-missing-member":
        genesis["candidateFreezeIdentity"]["members"].pop()
    elif case == "freshness-skipped":
        genesis["activationFreshness"]["digest"] = "a" * 64
    elif case == "closed-row-alias":
        row["rationale"] = "a forbidden row-level alias"
    else:
        raise AssertionError(case)
    write_state(root, manifest, "governance/genesis-source-manifest.json")
    write_state(root, state, REGISTRY_PATH)
    assert_refused(root, code, path=REGISTRY_PATH)


@pytest.mark.parametrize("case", ["missing", "duplicate-key", "noncanonical", "symlink"])
def test_adv_g87_source_manifest_must_be_available_strict_and_canonical(
    attested_genesis: Path,
    tmp_path: Path,
    case: str,
) -> None:
    source = attested_genesis / "governance/genesis-source-manifest.json"
    if case == "missing":
        source.unlink()
    elif case == "duplicate-key":
        source.write_text(
            source.read_text().replace(
                '"schemaVersion": 1,', '"schemaVersion": 1, "schemaVersion": 1,', 1
            )
        )
    elif case == "noncanonical":
        source.write_text(json.dumps(json.loads(source.read_text())))
    else:
        outside = tmp_path / "outside-manifest.json"
        outside.write_bytes(source.read_bytes())
        source.unlink()
        source.symlink_to(outside)
    result, payload = run_checker(attested_genesis, REGISTRY_PATH)
    assert result.returncode == 1 and result.stderr == "", (payload, result.stderr)
    assert any(p["code"] == "ADV-G87" for p in payload["problems"]), payload
    if case == "symlink":
        assert any(
            p["code"] == "ADV-G87" and "governance/genesis-source-manifest.json" in p["message"]
            for p in payload["problems"]
        ), payload
        if checker_enforcement_mode(CHECKER.read_bytes()) == "final-8.5":
            assert any(
                p["code"] == "ADV-G46"
                and p["path"] == "$.checkout"
                and "governance/genesis-source-manifest.json" in p["message"]
                for p in payload["problems"]
            ), payload


@pytest.mark.parametrize("case", ["changed", "deleted", "extra", "executable", "symlink"])
def test_adv_g86_historical_waivers_do_not_waive_existing_archive_members(
    attested_genesis: Path,
    tmp_path: Path,
    case: str,
) -> None:
    archive = attested_genesis / "openspec/changes/archive/2026-09-13-runner-control-orchestration"
    member = archive / "proposal.md"
    if case == "changed":
        member.write_bytes(member.read_bytes() + b"\nchanged historical bytes\n")
    elif case == "deleted":
        member.unlink()
    elif case == "extra":
        (archive / ".extra-evidence").write_text("unreviewed member\n")
    elif case == "executable":
        member.chmod(0o755)
    else:
        outside = tmp_path / "outside-proposal.md"
        outside.write_bytes(member.read_bytes())
        member.unlink()
        member.symlink_to(outside)
    result, payload = run_checker(attested_genesis, REGISTRY_PATH)
    assert result.returncode == 1 and result.stderr == "", (payload, result.stderr)
    assert any(
        problem["code"] in {"ADV-G80", "ADV-G84", "ADV-G85"} for problem in payload["problems"]
    ), payload
    if case == "symlink":
        rel_member = "openspec/changes/archive/2026-09-13-runner-control-orchestration/proposal.md"
        assert any(rel_member in p["message"] for p in payload["problems"]), payload
        if checker_enforcement_mode(CHECKER.read_bytes()) == "final-8.5":
            assert any(
                p["code"] == "ADV-G46" and p["path"] == "$.checkout" and rel_member in p["message"]
                for p in payload["problems"]
            ), payload


@pytest.fixture
def fresh_genesis(tmp_path: Path, attested_genesis_template: Path) -> Path:
    root = tmp_path / "freshness"
    base = registry(attested_genesis_template)["attestations"]["genesis"]["activationBaseCommit"]
    subprocess.run(
        [
            "git",
            "clone",
            "--quiet",
            "--shared",
            "--no-checkout",
            str(attested_genesis_template),
            str(root),
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    git(root, "checkout", "--quiet", "--detach", base)
    return root


def run_freshness(root: Path, base: str) -> tuple[subprocess.CompletedProcess[str], dict[str, Any]]:
    result = subprocess.run(
        ["node", str(FRESHNESS), "--root", str(root), "--base", base],
        check=False,
        capture_output=True,
        text=True,
    )
    return result, cast(dict[str, Any], json.loads(result.stdout))


def test_ex_g28_equivalent_different_commit_is_not_commit_only_freshness(
    fresh_genesis: Path,
) -> None:
    root = fresh_genesis
    before_run, before = run_freshness(root, git(root, "rev-parse", "HEAD"))
    assert before_run.returncode == 0, (before, before_run.stderr)
    (root / "unrelated-note.txt").write_text("No source or governance fact changes.\n")
    git(root, "add", "unrelated-note.txt")
    git(root, "commit", "-qm", "unrelated equivalent test base")
    after_run, after = run_freshness(root, git(root, "rev-parse", "HEAD"))
    assert after_run.returncode == 0, (after, after_run.stderr)
    assert before["result"]["candidateFreezeIdentity"] == after["result"]["candidateFreezeIdentity"]
    assert (
        before["result"]["comparisonTupleIdentities"]
        == after["result"]["comparisonTupleIdentities"]
    )
    assert (
        before["result"]["activationFreshnessDigest"]
        != after["result"]["activationFreshnessDigest"]
    )
    assert after["result"]["outcome"] == "equivalent"


@pytest.mark.parametrize(
    ("case", "code"),
    [
        ("lifecycle", "ADV-G69"),
        ("relationship", "ADV-G69"),
        ("new-adr", "ADV-G70"),
        ("yaml-consumer", "ADV-G71"),
        ("binary-consumer", "ADV-G71"),
        ("archive-evidence", "ADV-G72"),
        ("source-artifact", "ADV-G73"),
    ],
)
@pytest.mark.parametrize("promoted", [False, True])
def test_adv_g69_to_g74_unchanged_candidate_cannot_hide_base_drift(
    fresh_genesis: Path,
    case: str,
    code: str,
    promoted: bool,
) -> None:
    root = fresh_genesis
    candidate = root / "tests/fixtures/governance/candidate"
    before = {path.name: path.read_bytes() for path in candidate.glob("*.json")}
    adr = root / "docs/decisions/ADR-0020-place-runner-control-by-workload-class.md"
    if case == "lifecycle":
        adr.write_text(adr.read_text().replace("**Status:** Proposed", "**Status:** Accepted", 1))
    elif case == "relationship":
        text = adr.read_text()
        old = "**Decides:** [U4](../architecture/unresolved-decisions.md#u4)"
        assert old in text
        adr.write_text(text.replace("U4", "U3").replace("#u4", "#u3"))
    elif case == "new-adr":
        (root / "docs/decisions/ADR-0099-fixture-only.md").write_text(
            "# ADR-0099: Fixture only\n\n- **Status:** Proposed\n- **Date:** 2026-09-20\n"
            "- **Closes:** no unresolved decision\n\n---\n\nNo real decision.\n"
        )
    elif case in {"yaml-consumer", "binary-consumer"}:
        claim = b"current_decisions: ADR-0001 through ADR-0022 are Accepted\n"
        (root / "unregistered-consumer.yaml").write_bytes(
            claim + (b"\xff" if case == "binary-consumer" else b"")
        )
    elif case == "archive-evidence":
        member = root / "openspec/changes/archive/2026-09-13-runner-image-lineage/proposal.md"
        member.write_bytes(member.read_bytes() + b"\nchanged historical evidence\n")
    else:
        source = root / "openspec/changes/governance-state-substrate/proposal.md"
        source.write_bytes(source.read_bytes() + b"\nsource bytes changed, same derived counts\n")
    git(root, "add", "-A")
    git(root, "commit", "-qm", "hostile activation base: " + case)
    if promoted:
        promote_preparation_fixture(root)
    result, payload = run_freshness(root, git(root, "rev-parse", "HEAD"))
    assert result.returncode == 1, (payload, result.stderr)
    assert code in {problem["code"] for problem in payload["problems"]}, payload
    assert "result" not in payload, payload
    assert before == {
        name: (root / target if promoted else candidate / name).read_bytes()
        for name, target in PROMOTION_MEMBERS.items()
    }


@pytest.mark.parametrize(
    "revision",
    [
        "dcd32f073c4ca6f8da6efd7e38e0f1b327f70e8e",
        "7309acb17e8e8d4a855d25c4d24317f621692b82",
        "HEAD",
    ],
)
def test_adv_g98_g110_extraction_never_substitutes_a_branch_or_preparation_head(
    revision: str,
) -> None:
    result = subprocess.run(
        [
            "node",
            str(REPOSITORY_ROOT / "scripts/governance/genesis/extract.mjs"),
            "--root",
            str(REPOSITORY_ROOT),
            "--source",
            revision,
        ],
        check=False,
        capture_output=True,
        text=True,
    )
    assert result.returncode == 1
    assert "ADV-G110" in result.stderr  # D12 now requires the post-bridge source, not just M.
    assert result.stdout == ""


@pytest.mark.parametrize(
    "case",
    ["row", "classification", "program", "waiver", "source", "digest", "inventory", "reason"],
)
def test_adv_g42_g43_g44_g46_g47_g76_g98_frozen_input_mutations_are_refused(
    fresh_genesis: Path,
    case: str,
) -> None:
    root = fresh_genesis
    prefix = "tests/fixtures/governance/candidate/"
    manifest = load_state(root, prefix + "source-manifest.json")
    seed = load_state(root, prefix + "state.json")
    inventory = load_state(root, prefix + "consumers.json")
    if case == "row":
        manifest["rows"].pop()
    elif case == "classification":
        row = next(
            row for row in manifest["rows"] if row["classification"] == "externally-attested"
        )
        row["classification"] = "locally-verified"
    elif case == "program":
        seed["landings"] = [node for node in seed["landings"] if node["id"] != "runner/L10"]
    elif case == "waiver":
        row = next(
            row for row in manifest["historicalCompletions"] if row["landingId"] == "runner/L5"
        )
        row["packageDisposition"]["waivedMinimumArtifacts"].append("tasks.md")
    elif case == "source":
        manifest["sourceSnapshotIdentity"]["value"] = "24b34a0c0fe42a47d3e1710b87e3ef22e07f387b"
    elif case == "digest":
        node = next(node for node in seed["landings"] if node["id"] == "runner/L5")
        node["delivery"]["completion"]["digest"] = "a" * 64
    elif case == "inventory":
        inventory["rows"] = [
            row for row in inventory["rows"] if row["path"] != "openspec/config.yaml"
        ]
    else:
        row = next(
            row for row in inventory["rows"] if row["disposition"] == "retained-semantic-prose"
        )
        row["retainedReason"] = ""
    for name, value in [
        ("state.json", seed),
        ("source-manifest.json", manifest),
        ("consumers.json", inventory),
    ]:
        write_state(root, value, prefix + name)
    result, payload = run_freshness(root, git(root, "rev-parse", "HEAD"))
    assert result.returncode == 1, (payload, result.stderr)
    expected = {
        "row": "ADV-G42",
        "classification": "ADV-G43",
        "program": "ADV-G44",
        "waiver": "ADV-G86",
        "source": "ADV-G87",
        "digest": "ADV-G88",
        "inventory": "ADV-G46",
        "reason": "ADV-G47",
    }[case]
    assert expected in {problem["code"] for problem in payload["problems"]}, payload


@pytest.mark.parametrize(
    ("policy", "expected_digest"),
    [
        ("delivery", "a4d58baa78f63d9c1657d5a781a49da9b2493b6009209802e46e4ad6cf55e8d6"),
        ("spike", "1ed508f48d1487ee69fa0aaf4b1ec3f8de7edb323181901dab157890d15a27a9"),
    ],
)
def test_adv_g53_g57_g63_g87_literal_historical_vectors_and_every_input_field(
    policy: str,
    expected_digest: str,
) -> None:
    """Hand-ordered literal preimages, independently SHA-256 checked.

    These files were not obtained from the subject's preimage/serializer/digest
    functions. A wrong subject cannot regenerate the expected vector for itself.
    """
    raw = (TEST_ENVELOPE.parent / (policy + "-preimage.json")).read_bytes()
    assert hashlib.sha256(raw).hexdigest() == expected_digest
    script = """
import {canonicalSerialize, genesisHistoricalCompletionPreimage,
  genesisHistoricalCompletionDigest, genesisCompletionEnvelopeDigest}
  from './scripts/governance/model/index.mjs'
let text = ''; for await (const chunk of process.stdin) text += chunk
const expected = JSON.parse(text)
const input = {landing: {id: expected.landingId, authorityAnchor: expected.authorityAnchor,
  delivery: {completionPolicy: expected.completionPolicy,
    completion: {evidence: expected.policyEvidenceIdentities[0]}}},
  row: {sourceSnapshotIdentity: expected.sourceSnapshotIdentity,
    packageDisposition: expected.historicalPackageDisposition}}
const digest = genesisHistoricalCompletionDigest(input.landing, input.row)
const paths = []
function visit(value, path) {
  if (value !== null && typeof value === 'object') {
    for (const [key, member] of Object.entries(value)) visit(member, [...path, key])
  } else paths.push(path)
}
visit(input, [])
for (const path of paths) {
  const changed = structuredClone(input)
  let holder = changed; for (const key of path.slice(0, -1)) holder = holder[key]
  const key = path.at(-1), old = holder[key]
  holder[key] = old === null ? {} : typeof old === 'number' ? old + 1 : String(old) + '-changed'
  if (genesisHistoricalCompletionDigest(changed.landing, changed.row) === digest)
    throw new Error('unbound preimage input: ' + path.join('.'))
}
const original = canonicalSerialize(genesisHistoricalCompletionPreimage(input.landing, input.row))
input.landing.delivery.completion.from = 'Planned'
input.landing.delivery.completion.to = 'Complete'
if (genesisHistoricalCompletionDigest(input.landing, input.row) !== digest)
  throw new Error('an ordinary transition leaked into the historical preimage')
const member = {landingId: expected.landingId, digest}
const before = genesisCompletionEnvelopeDigest([member])
member.digest = '0'.repeat(64)
if (before === genesisCompletionEnvelopeDigest([member])) throw new Error('unbound envelope member')
console.log(JSON.stringify({preimage: original, digest, fields: paths.length}))
"""
    result = subprocess.run(
        ["node", "--input-type=module", "-e", script],
        cwd=REPOSITORY_ROOT,
        input=raw.decode(),
        capture_output=True,
        text=True,
        check=True,
    )
    payload = json.loads(result.stdout)
    assert payload["preimage"].encode() == raw
    assert payload["digest"] == expected_digest
    assert payload["fields"] >= 20


def test_prop_g09_genesis_source_waiver_and_member_permutations_are_canonical(
    attested_genesis: Path,
) -> None:
    root = attested_genesis
    state = registry(root)
    manifest = load_state(root, "governance/genesis-source-manifest.json")
    before_state = (root / REGISTRY_PATH).read_bytes()
    before_manifest = (root / "governance/genesis-source-manifest.json").read_bytes()
    state["attestations"]["genesisCompletion"]["members"].reverse()
    state["landings"].reverse()
    state["adrs"].reverse()
    manifest["rows"].reverse()
    manifest["planningSources"].reverse()
    manifest["historicalCompletions"].reverse()
    manifest["decisionEvidence"].reverse()
    for row in manifest["decisionEvidence"]:
        row["sources"].reverse()
    for row in manifest["historicalCompletions"]:
        if row["packageDisposition"] is not None:
            row["packageDisposition"]["waivedMinimumArtifacts"].reverse()
    write_state(root, state, REGISTRY_PATH)
    write_state(root, manifest, "governance/genesis-source-manifest.json")
    assert (root / REGISTRY_PATH).read_bytes() == before_state
    assert (root / "governance/genesis-source-manifest.json").read_bytes() == before_manifest
    assert_valid(root, REGISTRY_PATH)


def ordinary_l8_completion(root: Path, state: dict[str, Any]) -> dict[str, Any]:
    """A NEW ordinary delivery in an isolated repository, not a historical waiver."""
    built = build_archived_repository(root)
    landing = next(node for node in state["landings"] if node["id"] == "runner/L8")
    landing["delivery"]["lifecycle"] = "Complete"
    landing["delivery"]["completion"] = {
        "from": "Planned",
        "to": "Complete",
        "digest": "0" * 64,
        "evidence": {
            "policy": "reviewed-delivery-v1",
            "deliveredIdentity": {
                "class": "local-git-commit",
                "value": built["archivedCommit"],
                "scope": [ARCHIVE_ROOT],
            },
            "archivedOpenSpec": archived_openspec(built, reviewed_form="commit"),
        },
        "attestation": {
            "digest": "0" * 64,
            "actor": "fixture:ordinary-completion",
            "at": "2026-09-16T01:00:00Z",
            "outcome": "completed",
            "authority": landing["authorityAnchor"],
        },
    }
    digest = completion_digest_of(landing)
    landing["delivery"]["completion"]["digest"] = digest
    landing["delivery"]["completion"]["attestation"]["digest"] = digest
    return state


def test_ex_g31_later_ordinary_completion_keeps_exact_genesis_set(attested_genesis: Path) -> None:
    root = attested_genesis
    base = git(root, "rev-parse", "HEAD")
    state = registry(root)
    before_envelopes = json.dumps(state["attestations"], sort_keys=True)
    before_source = (root / "governance/genesis-source-manifest.json").read_bytes()
    ordinary_l8_completion(root, state)
    write_state(root, state, REGISTRY_PATH)
    assert run_renderer(root, "write").returncode == 0
    commit_registry(root, state, "isolated ordinary L8 completion after TEST genesis")
    assert_valid(root, REGISTRY_PATH)
    assert_history_clean(root, base=base)
    assert json.dumps(registry(root)["attestations"], sort_keys=True) == before_envelopes
    assert (root / "governance/genesis-source-manifest.json").read_bytes() == before_source
    assert len(state["attestations"]["genesisCompletion"]["members"]) == 6


def test_adv_g83_ordinary_completion_cannot_borrow_retained_historical_profile(
    attested_genesis: Path,
) -> None:
    root = attested_genesis
    state = registry(root)
    ordinary_l8_completion(root, state)
    l8 = next(node for node in state["landings"] if node["id"] == "runner/L8")
    l5 = next(node for node in state["landings"] if node["id"] == "runner/L5")
    completion = l8["delivery"]["completion"]
    completion["evidence"] = json.loads(json.dumps(l5["delivery"]["completion"]["evidence"]))
    digest = completion_digest_of(l8)
    completion["digest"] = digest
    completion["attestation"]["digest"] = digest
    write_state(root, state, REGISTRY_PATH)
    payload = assert_refused(root, path=REGISTRY_PATH)
    assert any(".openspec.yaml" in problem["message"] for problem in payload["problems"]), payload
    assert "derived" not in payload


@pytest.mark.parametrize(
    "case",
    [
        "member-set",
        "general-envelope",
        "completion-envelope",
        "historical-source",
        "terminal-variant",
    ],
)
def test_adv_g89_historical_genesis_records_are_pairwise_immutable(
    attested_genesis: Path, case: str
) -> None:
    root = attested_genesis
    base = git(root, "rev-parse", "HEAD")
    state = registry(root)
    if case == "member-set":
        state["attestations"]["genesisCompletion"]["members"].pop()
    elif case == "general-envelope":
        state["attestations"]["genesis"]["actor"] = "fixture:changed-general"
    elif case == "completion-envelope":
        state["attestations"]["genesisCompletion"]["actor"] = "fixture:changed-completion"
    elif case == "historical-source":
        manifest = load_state(root, "governance/genesis-source-manifest.json")
        manifest["historicalCompletions"][0]["packageDisposition"]["rationale"] += " edited"
        write_state(root, manifest, "governance/genesis-source-manifest.json")
    else:
        node = next(node for node in state["landings"] if node["id"] == "runner/L5")
        node["delivery"]["completion"]["from"] = "Planned"
        del node["delivery"]["completion"]["type"]
    commit_registry(root, state, "hostile TEST terminal edit: " + case)
    payload = assert_history_refused(root, base=base)
    assert any(problem["code"] in {"ADV-G89", "ADV-G29"} for problem in payload["problems"]), (
        payload
    )


def rebind_test_candidate(
    root: Path, source: str | None = None, *, subject: Path = REPOSITORY_ROOT
) -> None:
    """Recompute all dependent values, only inside a disposable fixture."""
    assert root.resolve() != REPOSITORY_ROOT.resolve()
    helper = subject / "tests/fixtures/governance/genesis/rebind.mjs"
    command = ["node", str(helper), str(root), "candidate"]
    if source is not None:
        command.append(source)
    result = subprocess.run(command, capture_output=True, text=True, check=True)
    for path, text in json.loads(result.stdout).items():
        (root / path).write_text(text, encoding="utf-8")


def forged_test_genesis(
    root: Path, *, subject: Path = REPOSITORY_ROOT, base: str | None = None
) -> dict[str, Any]:
    """A deliberately unvalidated, fully rehashed claim: the checker must refuse it."""
    assert root.resolve() != REPOSITORY_ROOT.resolve()
    if base is None:
        git(root, "add", "-A")
        git(
            root,
            "commit",
            "-q",
            "--allow-empty",
            "-m",
            "HOSTILE test candidate, not owner attestation",
        )
        base = git(root, "rev-parse", "HEAD")
    else:
        assert base == git(root, "rev-parse", "HEAD")
        assert not git(root, "status", "--porcelain")
    result = subprocess.run(
        [
            "node",
            str(subject / "tests/fixtures/governance/genesis/rebind.mjs"),
            str(root),
            "forged-envelope",
            base,
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    state = cast(dict[str, Any], json.loads(result.stdout))
    (root / "governance").mkdir(exist_ok=True)
    write_state(root, state, REGISTRY_PATH)
    write_state(
        root,
        load_state(root, "tests/fixtures/governance/candidate/source-manifest.json"),
        "governance/genesis-source-manifest.json",
    )
    return state


def promote_mutation_control(root: Path, subject: Path) -> None:
    """Explicit opt-in for guard-removal controls, not general hostile cleanup.

    Preserve every forged claim. Remove only unrelated layout failures so the
    production refusal and mutant acceptance isolate the named evidence guard.
    The deficient model must render its own claimed projections; neither these
    bytes nor its result are valid production evidence.
    """
    frozen = {
        name: (root / "tests/fixtures/governance/candidate" / name).read_bytes()
        for name in PROMOTION_MEMBERS
    }
    forged = (root / REGISTRY_PATH).read_bytes()
    promote_preparation_fixture(root)
    (root / REGISTRY_PATH).write_bytes(forged)
    migrate_test_activation_surfaces(root, frozen, json.loads(forged))
    rendered = subprocess.run(
        [
            "node",
            str(subject / "scripts/render-governance-state.mjs"),
            "--root",
            str(root),
            "--write",
        ],
        capture_output=True,
        text=True,
    )
    assert rendered.returncode == 0, rendered.stderr
    assert (root / REGISTRY_PATH).read_bytes() == forged


def content_backed_historical_candidate(root: Path, **kwargs: Any) -> str:
    """Synthetic history for EX-G30, never rewriting the actual M-bound archives.

    MAN-G03 association is a TEST assertion. Machines cannot establish the
    conceptual association from a valid package or its filename.
    """
    built = build_archived_repository(root, **kwargs)
    source = built["archivedCommit"]
    manifest = load_state(root, "tests/fixtures/governance/candidate/source-manifest.json")
    row = next(
        item for item in manifest["historicalCompletions"] if item["landingId"] == "runner/L4"
    )
    row["evidence"] = {
        "policy": "reviewed-delivery-v1",
        "deliveredIdentity": {
            "class": "local-git-commit",
            "value": source,
            "scope": [ARCHIVE_ROOT],
        },
        "archivedOpenSpec": archived_openspec(built, reviewed_form="content"),
    }
    row["packageDisposition"]["waivedMinimumArtifacts"] = []
    row["packageDisposition"]["reviewWitness"] = "required-content-backed-v2"
    row["packageDisposition"]["rationale"] = (
        "TEST-only association with a synthetic content-backed package; not MAN-G03 owner judgment."
    )
    write_state(root, manifest, "tests/fixtures/governance/candidate/source-manifest.json")
    rebind_test_candidate(root, source)
    git(root, "add", "-A")
    git(root, "commit", "-qm", "synthetic reviewed historical fixture candidate")
    return git(root, "rev-parse", "HEAD")


def test_ex_g30_content_backed_historical_delivery_retains_complete_accepting_witness(
    fresh_genesis: Path,
) -> None:
    root = fresh_genesis
    base = content_backed_historical_candidate(root)
    state = install_test_genesis(root)
    commit_registry(root, state, "TEST-only content-backed historical genesis")
    assert_valid(root, REGISTRY_PATH)
    assert_history_clean(root, base=base)
    completion = next(node for node in state["landings"] if node["id"] == "runner/L4")["delivery"][
        "completion"
    ]
    assert (
        completion["evidence"]["archivedOpenSpec"]["reviewedIdentity"]["class"] == "content-sha256"
    )


@pytest.mark.parametrize("case", ["partial", "nonaccepting", "wrong-reviewed-bytes"])
def test_adv_g86_content_historical_witness_is_not_waived(fresh_genesis: Path, case: str) -> None:
    root = fresh_genesis
    kwargs: dict[str, Any] = {}
    if case == "partial":
        kwargs["manifest_paths"] = [".openspec.yaml"]
    elif case == "nonaccepting":
        kwargs["review_overrides"] = {"verdict": "CHANGES_REQUIRED"}
    else:
        kwargs["corrupt_review_digest"] = True
    content_backed_historical_candidate(root, **kwargs)
    forged_test_genesis(root)
    payload = assert_refused(root, path=REGISTRY_PATH)
    assert any(problem["code"] == "ADV-G81" for problem in payload["problems"]), payload
    assert "derived" not in payload


def mutant_subject(tmp_path: Path, changes: list[tuple[str, str, str]]) -> Path:
    """Copy the real entry points and dependencies; never mutate shipped code."""
    subject = tmp_path / "mutated-subject"
    shutil.copytree(REPOSITORY_ROOT / "scripts", subject / "scripts")
    shutil.copytree(TEST_ENVELOPE.parent, subject / "tests/fixtures/governance/genesis")
    for name, old, new in changes:
        target = subject / "scripts" / name
        original = target.read_text(encoding="utf-8")
        assert original.count(old) == 1, (name, old)
        assert old != new
        target.write_text(original.replace(old, new, 1), encoding="utf-8")
    return subject


def run_subject(
    subject: Path,
    root: Path,
    *,
    base: str | None = None,
    freshness: bool = False,
    state: str = REGISTRY_PATH,
) -> tuple[subprocess.CompletedProcess[str], dict[str, Any]]:
    if freshness:
        command = [
            "node",
            str(subject / "scripts/governance/genesis/freshness.mjs"),
            "--root",
            str(root),
            "--base",
            str(base),
        ]
    else:
        script = (
            "check-governance-history.mjs" if base is not None else "check-governance-state.mjs"
        )
        command = [
            "node",
            str(subject / "scripts" / script),
            "--root",
            str(root),
            "--state",
            state,
            "--json",
        ]
        if base is not None:
            command += ["--base", base]
    result = subprocess.run(command, capture_output=True, text=True)
    return result, json.loads(result.stdout)


def test_mut_g14_each_independent_freshness_source_class_is_load_bearing(
    fresh_genesis: Path,
    tmp_path: Path,
) -> None:
    root = fresh_genesis
    source = root / "openspec/changes/governance-state-substrate/proposal.md"
    source.write_text(
        source.read_text(encoding="utf-8") + "\nUnrelated wording drift.\n", encoding="utf-8"
    )
    git(root, "add", "-A")
    git(root, "commit", "-qm", "hostile source-only drift")
    base = git(root, "rev-parse", "HEAD")
    result, payload = run_freshness(root, base)
    assert result.returncode != 0 and {p["code"] for p in payload["problems"]} == {"ADV-G73"}, (
        payload
    )
    subject = mutant_subject(
        tmp_path,
        [("governance/model/validate.mjs", "      ['localEvidenceIdentities', 'ADV-G72'],\n", "")],
    )
    mutated, after = run_subject(subject, root, base=base, freshness=True)
    assert mutated.returncode == 0 and after["ok"] is True, (after, mutated.stderr)


def test_mut_g14_non_markdown_consumer_extraction_is_load_bearing(
    fresh_genesis: Path, tmp_path: Path
) -> None:
    root = fresh_genesis
    (root / "unregistered-governance-copy.yml").write_text(
        "decision: ADR-0020 Proposed\n", encoding="utf-8"
    )
    git(root, "add", "-A")
    git(root, "commit", "-qm", "hostile unclassified YAML claim")
    base = git(root, "rev-parse", "HEAD")
    result, payload = run_freshness(root, base)
    assert result.returncode != 0 and "ADV-G71" in {p["code"] for p in payload["problems"]}, payload
    subject = mutant_subject(
        tmp_path,
        [("governance/model/validate.mjs", "      ['consumerInventory', 'ADV-G71'],\n", "")],
    )
    mutated, after = run_subject(subject, root, base=base, freshness=True)
    assert mutated.returncode == 0 and after["ok"] is True, (after, mutated.stderr)


def rehash_outer(state: dict[str, Any]) -> None:
    script = """
import {genesisCompletionEnvelopeDigest,genesisAttestationDigest}
  from './scripts/governance/model/index.mjs'
let raw=''; for await (const chunk of process.stdin) raw+=chunk
const state=JSON.parse(raw)
if (state.attestations.genesisCompletion)
  state.attestations.genesisCompletion.envelopeDigest=genesisCompletionEnvelopeDigest(state.attestations.genesisCompletion.members)
if (Object.keys(state.attestations.genesis).length)
  state.attestations.genesis.digest=genesisAttestationDigest(state.attestations.genesis)
console.log(JSON.stringify(state.attestations))
"""
    result = subprocess.run(
        ["node", "--input-type=module", "-e", script],
        cwd=REPOSITORY_ROOT,
        input=json.dumps(state),
        capture_output=True,
        text=True,
        check=True,
    )
    state["attestations"] = json.loads(result.stdout)


@pytest.mark.parametrize("missing", [False, True])
def test_mut_g16_rehashed_outer_member_binding_is_load_bearing(
    attested_genesis: Path, tmp_path: Path, missing: bool
) -> None:
    root = attested_genesis
    state = registry(root)
    members = state["attestations"]["genesisCompletion"]["members"]
    if missing:
        members.pop()
    else:
        members[0]["digest"] = "0" * 64
    rehash_outer(state)
    write_state(root, state, REGISTRY_PATH)
    payload = assert_refused(root, "ADV-G51", path=REGISTRY_PATH)
    assert {problem["code"] for problem in payload["problems"]} == {"ADV-G51"}, payload
    changes = [
        (
            "governance/model/validate.mjs",
            "    members.filter(\n      (member) => member?.landingId === landing.id && "
            "member.digest === completion.digest,\n    ).length !== 1",
            "    false",
        )
    ]
    if missing:
        # One logical membership guard has per-record AND exact-set enforcement.
        changes.append(
            (
                "governance/model/validate.mjs",
                "    canonicalSerialize(members.map((member) => member?.landingId)"
                ".sort(compareText)) !==\n      canonicalSerialize(historicalIds)",
                "    false",
            )
        )
    subject = mutant_subject(tmp_path, changes)
    mutated, after = run_subject(subject, root)
    assert mutated.returncode == 0 and after["ok"] is True, (after, mutated.stderr)


@pytest.mark.parametrize("case", ["profile", "waiver", "disposition-source", "disposition-bundle"])
def test_mut_g16_rehashed_historical_disposition_guards_are_load_bearing(
    fresh_genesis: Path,
    tmp_path: Path,
    case: str,
) -> None:
    root = fresh_genesis
    path = "tests/fixtures/governance/candidate/source-manifest.json"
    manifest = load_state(root, path)
    row = next(
        item for item in manifest["historicalCompletions"] if item["landingId"] == "runner/L5"
    )
    disposition = row["packageDisposition"]
    if case == "profile":
        disposition["packageProfile"] = "waive-everything"
        old, new = "    disposition.packageProfile !== 'observed-historical-v1' ||\n", ""
    elif case == "waiver":
        disposition["waivedMinimumArtifacts"].append("proposal.md")
        old, new = (
            "  if (JSON.stringify(disposition.waivedMinimumArtifacts) !== JSON.stringify(absent))",
            "  if (false)",
        )
    elif case == "disposition-source":
        disposition["sourceSnapshotIdentity"]["value"] = git(root, "rev-parse", "HEAD")
        old, new = (
            "    canonicalSerialize(disposition.sourceSnapshotIdentity) !== "
            "canonicalSerialize(source)",
            "    false",
        )
    else:
        disposition["archiveBundleSha256"] = "0" * 64
        old, new = "    disposition.archiveBundleSha256 !== value.bundleSha256 ||\n", ""
    write_state(root, manifest, path)
    rebind_test_candidate(root)
    forged_test_genesis(root)
    subject = mutant_subject(tmp_path, [("governance/model/archived-openspec.mjs", old, new)])
    promote_mutation_control(root, subject)
    payload = assert_refused(root, "ADV-G86", path=REGISTRY_PATH)
    assert {p["code"] for p in payload["problems"]} == {"ADV-G86"}, payload
    mutated, after = run_subject(subject, root)
    assert mutated.returncode == 0 and after["ok"] is True, (after, mutated.stderr)


def test_mut_g10_relationship_equivalence_is_not_a_row_count(
    attested_genesis: Path, tmp_path: Path
) -> None:
    root = attested_genesis
    state = registry(root)
    manifest = load_state(root, "governance/genesis-source-manifest.json")
    count = sum(
        row["collection"] == "adrs" and row["field"] in {"resolves", "supersedes"}
        for row in manifest["rows"]
    )
    # A fully rehashed envelope over a mere count is not equivalence proof.
    state["attestations"]["genesis"]["relationshipEquivalenceDigest"] = hashlib.sha256(
        (str(count) + "\n").encode()
    ).hexdigest()
    rehash_outer(state)
    write_state(root, state, REGISTRY_PATH)
    payload = assert_refused(root, "ADV-G20", path=REGISTRY_PATH)
    assert {p["code"] for p in payload["problems"]} == {"ADV-G20"}, payload
    subject = mutant_subject(
        tmp_path,
        [
            (
                "governance/model/digests.mjs",
                "  return digestPreimage([...rows].sort((a, b) => compareText(a.id, b.id)))",
                "  return digestPreimage(rows.length)",
            )
        ],
    )
    mutated, after = run_subject(subject, root)
    assert mutated.returncode == 0 and after["ok"] is True, (after, mutated.stderr)


def test_mut_g16_raw_typed_records_do_not_satisfy_prerequisites_without_envelopes(
    fresh_genesis: Path,
    tmp_path: Path,
) -> None:
    root = fresh_genesis
    path = "tests/fixtures/governance/candidate/state.json"
    payload = assert_refused(root, "ADV-G51", "ADV-G90", path=path)
    assert {p["code"] for p in payload["problems"]} == {"ADV-G51", "ADV-G90"}, payload
    model = "governance/model/validate.mjs"
    subject = mutant_subject(
        tmp_path,
        [
            (
                model,
                "    addProblem(problems, 'ADV-G90', path, "
                "'the unattested candidate is not completed genesis proof')",
                "    void 0 // MUTANT: unattended typed records are trusted",
            ),
            (
                model,
                "  const members = context.state.attestations?.genesisCompletion?.members\n  if (",
                "  const members = context.state.attestations?.genesisCompletion?.members\n"
                "  if (false && (",
            ),
            (
                model,
                "    ).length !== 1\n  )\n    addProblem(",
                "    ).length !== 1\n  ))\n    addProblem(",
            ),
            (
                model,
                "  const members = state.attestations?.genesisCompletion?.members\n  if (",
                "  const members = state.attestations?.genesisCompletion?.members\n"
                "  if (false && (",
            ),
            (
                model,
                "      canonicalSerialize(historicalIds)\n  )\n    addProblem(",
                "      canonicalSerialize(historicalIds)\n  ))\n    addProblem(",
            ),
        ],
    )
    mutated, after = run_subject(subject, root, state=path)
    assert mutated.returncode == 0 and after["ok"] is True, (after, mutated.stderr)


MUT_G16_CHECKER_MODES = {
    "cbdc4eb2eb41fc6289866eacc0fb89d60ac7b26cc6d8ecc7cf1d937177100567": "pre-8.5",
    "14cda66ce944af9a120adb8168378d8f737e6738619235cd072c9f78dd967a4f": "final-8.5",
    "0971d3d257def4983857853c58c70f97064ce014b64807f7373f07632dd02e69": "final-8.5",
}
MUT_G16_DELETED_CONSUMERS = (
    "openspec/changes/archive/2026-09-13-runner-image-lineage/assurance.md",
    "openspec/changes/archive/2026-09-13-runner-image-lineage/design.md",
    "openspec/changes/archive/2026-09-13-runner-image-lineage/proposal.md",
    "openspec/changes/archive/2026-09-13-runner-image-lineage/tasks.md",
)
MUT_G16_EMPTY_ARCHIVE_PROBLEM = (
    "ADV-G85",
    "$.landings[4].delivery.completion.evidence.archivedOpenSpec",
    "the current checkout does not match the declared members: observed ",
)
MUT_G16_SURFACE_DEFINITION = (
    "export function checkGovernanceSurfaces({ snapshot, evaluation, readSnapshot, pathExists }) {"
)
MUT_G16_SURFACE_INVOCATION = """\
  const result = checkGovernanceState({ root: options.root, statePath })
  if (
    relative(resolve(options.root), safePath(resolve(options.root), statePath)) ===
    'governance/state.json'
  ) {
    try {
      const surfaces = checkGovernanceSurfaces({
        snapshot: readCheckoutSnapshot(resolve(options.root)),
        evaluation: result,
        readSnapshot: createGenesisReader(resolve(options.root)),
        pathExists: (path) => checkoutPathExists(resolve(options.root), path),
      })
      result.problems.push(...surfaces.problems)
      result.ok = result.ok && surfaces.ok"""


def checker_enforcement_mode(checker_bytes: bytes) -> str:
    """Closed reviewed subjects; guard removal can never select compatibility."""
    identity = hashlib.sha256(checker_bytes).hexdigest()
    assert identity in MUT_G16_CHECKER_MODES, f"unreviewed checker identity: {identity}"
    return MUT_G16_CHECKER_MODES[identity]


def assert_final_8_5_surface_wiring(checker_text: str) -> None:
    assert checker_text.count(MUT_G16_SURFACE_DEFINITION) == 1
    assert checker_text.count(MUT_G16_SURFACE_INVOCATION) == 1


def problem_multiset(payload: dict[str, Any]) -> Counter[tuple[str, str, str]]:
    return Counter((p["code"], p["path"], p["message"]) for p in payload["problems"])


def mut_g16_membership_problems(mode: str) -> Counter[tuple[str, str, str]]:
    # Expectations are authored from the reviewed contract, never from output.
    expected = Counter(
        ("ADV-G46", f"$.consumers.{path}", "registered consumer path is absent")
        for path in MUT_G16_DELETED_CONSUMERS
    )
    if mode == "final-8.5":
        expected.update(
            ("ADV-G46", path, "inventoried consumer is missing")
            for path in MUT_G16_DELETED_CONSUMERS
        )
    else:
        assert mode == "pre-8.5"
    return expected


def assert_pre_8_5_single_producer_compatibility(
    checker_bytes: bytes, payload: dict[str, Any]
) -> None:
    """Named compatibility proof, run against the exact pre-activation subject."""
    assert checker_enforcement_mode(checker_bytes) == "pre-8.5"
    assert problem_multiset(payload) == mut_g16_membership_problems("pre-8.5") + Counter(
        [MUT_G16_EMPTY_ARCHIVE_PROBLEM]
    )


@pytest.mark.parametrize("empty", [False, True])
def test_mut_g16_historical_profile_keeps_existing_members_and_nonvacuity(
    attested_genesis: Path,
    tmp_path: Path,
    empty: bool,
) -> None:
    checker_bytes = CHECKER.read_bytes()
    mode = checker_enforcement_mode(checker_bytes)
    if mode == "final-8.5":
        checker_text = checker_bytes.decode("utf-8")
        assert_final_8_5_surface_wiring(checker_text)
        # Both structural checks are independently load-bearing. Removing one
        # or both also produces an unknown identity, never pre-8.5 fallback.
        for removed in (
            (MUT_G16_SURFACE_DEFINITION,),
            (MUT_G16_SURFACE_INVOCATION,),
            (MUT_G16_SURFACE_DEFINITION, MUT_G16_SURFACE_INVOCATION),
        ):
            damaged = checker_text
            for fragment in removed:
                damaged = damaged.replace(fragment, "", 1)
            with pytest.raises(AssertionError):
                assert_final_8_5_surface_wiring(damaged)
            with pytest.raises(AssertionError, match="unreviewed checker identity"):
                checker_enforcement_mode(damaged.encode("utf-8"))
    else:
        assert mode == "pre-8.5"
    with pytest.raises(AssertionError, match="unreviewed checker identity"):
        checker_enforcement_mode(checker_bytes + b"\n")
    root = attested_genesis
    state = registry(root)
    landing = next(node for node in state["landings"] if node["id"] == "runner/L5")
    archive = (
        root / landing["delivery"]["completion"]["evidence"]["archivedOpenSpec"]["archiveRoot"]
    )
    assert archive.is_relative_to(root) and root.resolve() != REPOSITORY_ROOT.resolve()
    archive_path = archive.relative_to(root).as_posix()
    inventory = load_state(root, "governance/consumers.json")
    deleted_consumers = sorted(
        row["path"] for row in inventory["rows"] if row["path"].startswith(archive_path + "/")
    )
    assert deleted_consumers == list(MUT_G16_DELETED_CONSUMERS)
    if empty:
        # Delete fixture members only; keep the empty directory observable.
        for path in archive.rglob("*"):
            if path.is_file():
                path.unlink()
    else:
        target = archive / "proposal.md"
        target.write_text("Hostile edit of an existing member.\n", encoding="utf-8")
    control = assert_refused(root, "ADV-G85", path=REGISTRY_PATH)
    if empty:
        if mode == "pre-8.5":
            assert_pre_8_5_single_producer_compatibility(checker_bytes, control)
        else:
            assert problem_multiset(control) == mut_g16_membership_problems(mode) + Counter(
                [MUT_G16_EMPTY_ARCHIVE_PROBLEM]
            )
    anchor = (
        "  const before = problems.length\n"
        "  if (!validateArchive(value, path, problems, context, disposition)"
    )
    predicate = "context.checkout.tree(value.archiveRoot)?.size === 0" if empty else "true"
    replacement = f"  if ({predicate}) return true // MUTANT: historical profile bypass\n" + anchor
    archive_change = ("governance/model/archived-openspec.mjs", anchor, replacement)
    subject = mutant_subject(tmp_path, [archive_change])
    mutated, after = run_subject(subject, root)
    if empty:
        # Current inventory membership now independently protects these paths.
        # Each single guard removal must still refuse; only the explicit double
        # mutant may admit the empty archive. Production keeps both guards.
        assert mutated.returncode != 0
        assert problem_multiset(after) == mut_g16_membership_problems(mode), after
        exempt = json.dumps(deleted_consumers)
        inventory_changes = [
            (
                "governance/model/consumers.mjs",
                "    if (!CANDIDATE_PATHS.includes(row.path) && !snapshot.entries.has(row.path))\n",
                "    if (!CANDIDATE_PATHS.includes(row.path) && !snapshot.entries.has(row.path)"
                f" && !{exempt}.includes(row.path))\n",
            ),
        ]
        # Final 8.5 independently repeats missing-member enforcement at the CLI
        # surface boundary. Isolate the same four paths in BOTH producers;
        # schema, discovery, classification and every other row remain checked.
        if mode == "final-8.5":
            inventory_changes.append(
                (
                    "check-governance-state.mjs",
                    "        fail('ADV-G46', row.path, 'inventoried consumer is missing')\n",
                    f"        if (!{exempt}.includes(row.path))\n"
                    "          fail('ADV-G46', row.path, 'inventoried consumer is missing')\n",
                )
            )
        membership_subject = mutant_subject(tmp_path / "membership-only", inventory_changes)
        membership_run, membership = run_subject(membership_subject, root)
        assert membership_run.returncode != 0
        assert problem_multiset(membership) == Counter([MUT_G16_EMPTY_ARCHIVE_PROBLEM]), membership
        combined = mutant_subject(tmp_path / "combined", [archive_change, *inventory_changes])
        mutated, after = run_subject(combined, root)
    assert mutated.returncode == 0 and after["ok"] is True, (after, mutated.stderr)
    assert after["problems"] == []


def test_mut_g16_historical_row_evidence_must_mirror_the_record(
    attested_genesis: Path, tmp_path: Path
) -> None:
    root = attested_genesis
    state = registry(root)
    node = next(item for item in state["landings"] if item["id"] == "runner/L4")
    node["delivery"]["completion"]["evidence"]["deliveredIdentity"]["scope"] = [
        "services/runner-control/README.md"
    ]
    script = """
import {genesisHistoricalCompletionDigest} from './scripts/governance/model/index.mjs'
let raw='';for await(const chunk of process.stdin) raw+=chunk
const {node,row}=JSON.parse(raw);console.log(genesisHistoricalCompletionDigest(node,row))
"""
    manifest = load_state(root, "governance/genesis-source-manifest.json")
    row = next(
        item for item in manifest["historicalCompletions"] if item["landingId"] == node["id"]
    )
    result = subprocess.run(
        ["node", "--input-type=module", "-e", script],
        cwd=REPOSITORY_ROOT,
        input=json.dumps({"node": node, "row": row}),
        capture_output=True,
        text=True,
        check=True,
    )
    node["delivery"]["completion"]["digest"] = result.stdout.strip()
    member = next(
        item
        for item in state["attestations"]["genesisCompletion"]["members"]
        if item["landingId"] == node["id"]
    )
    member["digest"] = result.stdout.strip()
    rehash_outer(state)
    write_state(root, state, REGISTRY_PATH)
    payload = assert_refused(root, "ADV-G87", path=REGISTRY_PATH)
    assert {p["code"] for p in payload["problems"]} == {"ADV-G87"}, payload
    subject = mutant_subject(
        tmp_path,
        [
            (
                "governance/model/validate.mjs",
                "    !equal(row.evidence, completion.evidence) ||\n",
                "",
            )
        ],
    )
    mutated, after = run_subject(subject, root)
    assert mutated.returncode == 0 and after["ok"] is True, (after, mutated.stderr)


def test_genesis_task_7_2_projection_and_query_use_the_full_validated_seed(
    attested_genesis: Path,
) -> None:
    root = attested_genesis
    # Positive installation already owns the registered markers and promotion.
    result = run_renderer(root, "write")
    assert result.returncode == 0, result.stderr
    first = target_bytes(root)
    assert run_renderer(root, "check").returncode == 0
    assert first == target_bytes(root)
    rendered = (root / "governance/STATE.md").read_text(encoding="utf-8")
    assert "L1 is the post-ratification human program-materialization event" in rendered
    assert "L2←L1" in rendered and "issue #19 saying L5 is next" in rendered
    assert "| ADR-0020 | Proposed | — | U4 |" in rendered
    assert "| runner/GATE-U4 | gate | — | Unsatisfied |" in rendered
    assert "| runner/L9 | implementation-landing | Planned | NotReady |" in rendered
    inventory = load_state(root, "governance/consumers.json")
    for disposition in {row["disposition"] for row in inventory["rows"]}:
        count = sum(row["disposition"] == disposition for row in inventory["rows"])
        assert f"| {disposition} | {count} |" in rendered
    for json_form in [False, True]:
        query = run_query(root, json_form=json_form)
        assert query.returncode == 0, query.stderr
        assert "AUTHORIZED" not in query.stdout
    payload = json.loads(run_query(root, json_form=True).stdout)
    l8 = next(node for node in payload["nodes"] if node["id"] == "runner/L8")
    l9 = next(node for node in payload["nodes"] if node["id"] == "runner/L9")
    assert l8["prerequisiteReadiness"]["state"] == "Ready"
    assert l8["authorizationAssessment"] == "AUTHORIZATION_REQUIRES_EXTERNAL_VERIFICATION"
    assert l9["prerequisiteReadiness"]["state"] == "NotReady"
    (root / "governance/STATE.md").write_text(
        rendered.replace("| historical-record |", "| tampered-count |"), encoding="utf-8"
    )
    drift = run_renderer(root, "check")
    assert drift.returncode != 0 and "ADV-G36" in drift.stderr


def test_ex_g31_terminal_genesis_survives_multilevel_ordinary_replacement(
    attested_genesis: Path,
) -> None:
    root = attested_genesis
    base = git(root, "rev-parse", "HEAD")
    state = registry(root)
    original = json.dumps(state["attestations"], sort_keys=True)
    terminal = {
        node["id"]: json.dumps(node, sort_keys=True)
        for node in state["landings"]
        if node["delivery"]["lifecycle"] == "Complete"
    }
    for old, new in [
        ("runner/L8", "runner/L8-v2"),
        ("runner/L9", "runner/L9-v2"),
        ("runner/L10", "runner/L10-v2"),
    ]:
        replacement_pair(root, state, old, new)
    for node in state["landings"]:
        if node["id"].endswith("-v2"):
            node["requires"] = [
                item + "-v2" if item in {"runner/L8", "runner/L9"} else item
                for item in node["requires"]
            ]
            node["replacement"]["attestation"]["actor"] = "fixture:ordinary-replacement"
    state = bind_replacements(root, state)
    write_state(root, state, REGISTRY_PATH)
    assert run_renderer(root, "write").returncode == 0
    commit_registry(root, state, "TEST ordinary replacement closure after genesis")
    assert_valid(root, REGISTRY_PATH)
    assert_history_clean(root, base=base)
    assert json.dumps(state["attestations"], sort_keys=True) == original
    assert all(
        json.dumps(node, sort_keys=True) == terminal[node["id"]]
        for node in state["landings"]
        if node["id"] in terminal
    )


@pytest.mark.parametrize(
    "case",
    [
        "undeclared-relationship",
        "stored-resolution",
        "accepted-lifecycle",
        "bare-node",
        "impossible-prerequisite",
    ],
)
def test_task_7_2_invalid_seed_never_yields_readiness(fresh_genesis: Path, case: str) -> None:
    root = fresh_genesis
    path = "tests/fixtures/governance/candidate/state.json"
    state = load_state(root, path)
    if case == "undeclared-relationship":
        next(adr for adr in state["adrs"] if adr["id"] == "ADR-0020")["resolves"].append("U5")
        code = "ADV-G20"
    elif case == "stored-resolution":
        state["questions"][0]["resolved"] = True
        code = "ADV-G02"
    elif case == "accepted-lifecycle":
        next(adr for adr in state["adrs"] if adr["id"] == "ADR-0020")["lifecycle"] = "Accepted"
        code = "ADV-G20"
    elif case == "bare-node":
        state["landings"][0]["requires"] = ["L1"]
        code = "ADV-G12"
    else:
        next(node for node in state["landings"] if node["id"] == "runner/L2")["requires"] = [
            "runner/GATE-U4"
        ]
        code = "ADV-G56"
    write_state(root, state, path)
    rebind_test_candidate(root)
    # Even recomputing all content identities is not a source-equivalence proof.
    forged_test_genesis(root)
    payload = assert_refused(root, code, path=REGISTRY_PATH)
    assert "derived" not in payload
    query = run_query(root, json_form=True)
    assert query.returncode != 0 and '"prerequisiteReadiness"' not in query.stdout


@pytest.mark.parametrize(
    "field",
    [
        "schemaVersion",
        "landingId",
        "observedLifecycle",
        "sourceSnapshotIdentity",
        "authorityAnchor",
        "completionPolicy",
        "scopedDeliveredIdentity",
        "policyEvidenceIdentities",
        "historicalPackageDisposition",
    ],
)
def test_mut_g16_every_historical_preimage_field_is_load_bearing(
    fresh_genesis: Path, tmp_path: Path, field: str
) -> None:
    root = fresh_genesis
    subject = mutant_subject(
        tmp_path,
        [
            (
                "governance/model/digests.mjs",
                "  return digestPreimage(genesisHistoricalCompletionPreimage(landing, row))",
                "  const preimage = genesisHistoricalCompletionPreimage(landing, row)\n"
                f"  delete preimage.{field}\n  return digestPreimage(preimage)",
            )
        ],
    )
    # Rehash every dependent candidate/envelope value using the deficient digest.
    # Stale outer hashes must not be what makes the production checker refuse it.
    rebind_test_candidate(root, subject=subject)
    forged_test_genesis(root, subject=subject)
    promote_mutation_control(root, subject)
    assert_refused(root, "ADV-G88", path=REGISTRY_PATH)
    mutated, after = run_subject(subject, root)
    assert mutated.returncode == 0 and after["ok"] is True, (after, mutated.stderr)


def test_adv_g83_mut_g16_fully_rehashed_genesis_cannot_replace_ordinary_transitions(
    fresh_genesis: Path,
    tmp_path: Path,
) -> None:
    root = fresh_genesis
    frozen, layout = frozen_candidate(root)
    assert layout == "pre-promotion"
    activation_base = git(root, "rev-parse", "HEAD")
    # Preserve a fully rehashed historical claim before deleting its raw inputs.
    # Its immutable recovery base is distinct from the ordinary history base.
    forged = forged_test_genesis(root, base=activation_base)
    promote_preparation_fixture(root)
    # A current-valid registry-bearing base, deliberately with no genesis
    # exception available. Its normal completion transitions need normal proof.
    state = json.loads(frozen["state.json"])
    for node in state["landings"]:
        node["delivery"]["lifecycle"] = "Planned"
        node["delivery"]["completion"] = None
    write_state(root, state, REGISTRY_PATH)
    # No historical completion or genesis envelope exists in the ordinary base;
    # it must not carry a manifest claiming those absent historical completions
    # or genesis historical acceptance sections in INDEX.md.
    (root / "governance/genesis-source-manifest.json").unlink()
    migrate_test_activation_surfaces(root, frozen, state)
    witnessed_index = (root / "docs/decisions/INDEX.md").read_bytes()
    (root / "docs/decisions/INDEX.md").write_text(
        "# TEST decision index\n\n"
        "<!-- governance:begin decision-lifecycle -->\n"
        "<!-- governance:end decision-lifecycle -->\n",
        encoding="utf-8",
    )
    base = commit_registry(
        root, state, "current-valid ordinary registry without genesis exception", render=True
    )
    assert_valid(root, REGISTRY_PATH)
    assert state["attestations"] == {"genesis": {}}
    assert all(not (root / "tests/fixtures/governance/candidate" / p).exists() for p in frozen)
    (root / "governance/genesis-source-manifest.json").write_bytes(frozen["source-manifest.json"])
    (root / "docs/decisions/INDEX.md").write_bytes(witnessed_index)
    commit_registry(
        root, forged, "HOSTILE fully rehashed post-genesis historical fallback", render=True
    )
    assert forged["attestations"]["genesis"]["activationBaseCommit"] == activation_base != base
    assert_valid(root, REGISTRY_PATH)  # No stale digest is responsible for refusal.
    payload = assert_history_refused(root, "ADV-G83", "ADV-G89", base=base)
    assert {p["code"] for p in payload["problems"]} <= {"ADV-G83", "ADV-G89", "ADV-G29"}, payload
    subject = mutant_subject(
        tmp_path,
        [
            (
                "governance/model/history.mjs",
                "  compareGenesisPreservation(base, target, problems)\n",
                "",
            ),
            (
                "governance/model/history.mjs",
                "      } else if (completion.from !== from) {",
                "      } else if (completion.type !== 'genesis-historical-completion-v1' "
                "&& completion.from !== from) {",
            ),
        ],
    )
    mutated, after = run_subject(subject, root, base=base)
    assert mutated.returncode == 0 and after["ok"] is True, (after, mutated.stderr)


def test_d76_handoff_positive_is_evidence_not_a_primitive(attested_genesis: Path) -> None:
    root = attested_genesis
    state = registry(root)
    genesis = state["attestations"]["genesis"]
    assert genesis["actor"] == "fixture:genesis-mechanism"
    assert genesis["authority"]["id"] == "mechanical-test-only"
    assert genesis["externalIndexHandoff"]["commentId"] == 1  # Not the real owner comment.
    payload = assert_valid(root, REGISTRY_PATH)
    assert len(state["adrs"]) == 28
    assert sum(a["lifecycle"] in {"Accepted", "Rejected"} for a in state["adrs"]) == 23
    assert sum(a["lifecycle"] == "Proposed" for a in state["adrs"]) == 5
    assert next(a for a in state["adrs"] if a["id"] == "ADR-0020")["lifecycle"] == "Proposed"
    assert payload["derived"]["questions"]["U4"]["resolved"] is False
    assert payload["derived"]["gates"]["runner/GATE-U4"]["satisfied"] is False
    assert payload["derived"]["readiness"]["runner/L9"]["state"] == "NotReady"
    assert_history_clean(root, base=genesis["activationBaseCommit"])
    script = """
import {primitiveDigest,relationshipDigest,genesisAttestationDigest}
  from './scripts/governance/model/index.mjs'
let raw=''; for await (const chunk of process.stdin) raw+=chunk
const state=JSON.parse(raw)
const before=[primitiveDigest(state),relationshipDigest(state)]
const genesis=state.attestations.genesis
const digest=genesisAttestationDigest(genesis)
genesis.externalIndexHandoff.commentId++
const changed=genesisAttestationDigest(genesis)
genesis.activationIdentity.number++
console.log(JSON.stringify({before,after:[primitiveDigest(state),relationshipDigest(state)],
  bound: digest !== changed && changed !== genesisAttestationDigest(genesis)}))
"""
    result = subprocess.run(
        ["node", "--input-type=module", "-e", script],
        cwd=REPOSITORY_ROOT,
        input=json.dumps(state),
        capture_output=True,
        text=True,
        check=True,
    )
    proof = json.loads(result.stdout)
    assert proof["before"] == proof["after"]
    assert proof["bound"] is True


@pytest.mark.parametrize(
    ("member", "value", "code"),
    [
        ("missing-handoff", None, "ADV-G49"),
        ("null-handoff", None, "ADV-G49"),
        ("extra", True, "ADV-G02"),
        ("activationIdentity", {}, "ADV-G02"),
        ("contract", "github-issue-conditional-handoff-v2", "ADV-G49"),
        ("index", None, "ADV-G49"),
        ("index.type", "github-pull-request", "ADV-G49"),
        ("index.number", 20, "ADV-G49"),
        ("index.number", "19", "ADV-G49"),
        ("index.repository", "fixture/another-repository", "ADV-G49"),
        ("index.extra", True, "ADV-G02"),
        ("commentId", 0, "ADV-G49"),
        ("commentId", -1, "ADV-G49"),
        ("commentId", 1.5, "ADV-G49"),
        ("commentId", True, "ADV-G49"),
        ("commentId", "1", "ADV-G49"),
        ("commentId", 9007199254740992, "ADV-G49"),
        ("commentBodySha256", "A" * 64, "ADV-G49"),
        ("commentBodySha256", "0" * 63, "ADV-G49"),
        ("commentBodySha256", None, "ADV-G49"),
        ("canonicalRegistryPath", "tests/fixtures/governance/candidate/state.json", "ADV-G49"),
        ("sibling.type", "github-issue", "ADV-G49"),
        ("sibling.repository", "fixture/another-repository", "ADV-G49"),
        ("missing-commentId", None, "ADV-G49"),
    ],
)
def test_d76_closed_handoff_refuses_malformed_evidence(
    attested_genesis: Path, member: str, value: Any, code: str
) -> None:
    root = attested_genesis
    state = registry(root)
    genesis = state["attestations"]["genesis"]
    handoff = genesis["externalIndexHandoff"]
    if member == "missing-handoff":
        del genesis["externalIndexHandoff"]
    elif member == "null-handoff":
        genesis["externalIndexHandoff"] = None
    elif member == "missing-commentId":
        del handoff["commentId"]
    elif member.startswith("sibling."):
        genesis["activationIdentity"][member.split(".")[1]] = value
    elif member.startswith("index."):
        handoff["index"][member.split(".")[1]] = value
    else:
        handoff[member] = value
    rehash_outer(state)  # Shape refusal must not merely be an outdated digest.
    write_state(root, state, REGISTRY_PATH)
    payload = assert_refused(root, code, path=REGISTRY_PATH)
    assert "derived" not in payload


@pytest.mark.parametrize("substitute", ["externalReferences", "pr-metadata"])
def test_d76_handoff_cannot_be_supplied_outside_genesis(
    attested_genesis: Path, substitute: str
) -> None:
    root = attested_genesis
    state = registry(root)
    handoff = state["attestations"]["genesis"].pop("externalIndexHandoff")
    if substitute == "externalReferences":
        # Even a shape-valid external reference is not the attested D7.6 carrier.
        state["externalReferences"].append(
            {"id": "fixture/handoff", "reference": handoff["index"], "role": json.dumps(handoff)}
        )
    else:
        # Local representation of external PR metadata: never checker authority.
        (root / "pr-metadata.json").write_text(json.dumps(handoff), encoding="utf-8")
    rehash_outer(state)
    write_state(root, state, REGISTRY_PATH)
    payload = assert_refused(root, "ADV-G49", path=REGISTRY_PATH)
    assert any(
        p["path"] == "$.attestations.genesis.externalIndexHandoff" for p in payload["problems"]
    )


@pytest.mark.parametrize(
    ("member", "value"),
    [
        ("contract", "github-issue-conditional-handoff-v2"),
        ("index.type", "github-pull-request"),
        ("index.repository", "fixture/another-repository"),
        ("index.number", 20),
        ("commentId", 2),
        ("commentBodySha256", "1" * 64),
        ("canonicalRegistryPath", "governance/other.json"),
    ],
)
def test_d76_each_handoff_member_is_immutable_even_when_rehashed(
    attested_genesis: Path, tmp_path: Path, member: str, value: Any
) -> None:
    root = attested_genesis
    base = git(root, "rev-parse", "HEAD")
    state = registry(root)
    handoff = state["attestations"]["genesis"]["externalIndexHandoff"]
    if member.startswith("index."):
        handoff["index"][member.split(".")[1]] = value
    else:
        handoff[member] = value
    rehash_outer(state)
    commit_registry(root, state, "HOSTILE test-only D7.6 evidence mutation")
    if member in {"commentId", "commentBodySha256"}:
        # Both snapshots are valid alone; only history can detect this mutation.
        assert_valid(root, REGISTRY_PATH)
        assert_history_refused(root, "ADV-G89", base=base)
        subject = mutant_subject(
            tmp_path,
            [
                (
                    "governance/model/history.mjs",
                    "  compareGenesisPreservation(base, target, problems)\n",
                    "",
                )
            ],
        )
        result, payload = run_subject(subject, root, base=base)
        assert result.returncode == 0 and payload["ok"] is True, payload
    else:
        assert_refused(root, "ADV-G49", path=REGISTRY_PATH)
        assert_history_refused(root, base=base)


def test_d76_digest_omission_mutant_is_detected(attested_genesis: Path, tmp_path: Path) -> None:
    root = attested_genesis
    state = registry(root)
    script = """
import {genesisAttestationPreimage,digestPreimage} from './scripts/governance/model/digests.mjs'
let raw=''; for await (const chunk of process.stdin) raw+=chunk
const preimage=genesisAttestationPreimage(JSON.parse(raw))
if (!Object.hasOwn(preimage,'externalIndexHandoff')) throw new Error('handoff omitted')
delete preimage.externalIndexHandoff
console.log(digestPreimage(preimage))
"""
    omitted = subprocess.run(
        ["node", "--input-type=module", "-e", script],
        cwd=REPOSITORY_ROOT,
        input=json.dumps(state["attestations"]["genesis"]),
        capture_output=True,
        text=True,
        check=True,
    )
    state["attestations"]["genesis"]["digest"] = omitted.stdout.strip()
    write_state(root, state, REGISTRY_PATH)
    assert_refused(root, "ADV-G62", path=REGISTRY_PATH)
    subject = mutant_subject(
        tmp_path,
        [
            (
                "governance/model/digests.mjs",
                "    externalIndexHandoff: value.externalIndexHandoff,\n",
                "",
            )
        ],
    )
    result, payload = run_subject(subject, root)
    assert result.returncode == 0 and payload["ok"] is True, payload


def test_adv_g89_mut_g16_rehashed_genesis_envelope_remains_immutable(
    attested_genesis: Path, tmp_path: Path
) -> None:
    root = attested_genesis
    base = git(root, "rev-parse", "HEAD")
    state = registry(root)
    state["attestations"]["genesis"]["actor"] = "fixture:changed-general-envelope"
    rehash_outer(state)
    commit_registry(root, state, "HOSTILE fully rehashed envelope edit")
    assert_valid(root, REGISTRY_PATH)
    payload = assert_history_refused(root, "ADV-G89", base=base)
    assert {p["code"] for p in payload["problems"]} == {"ADV-G89"}, payload
    subject = mutant_subject(
        tmp_path,
        [
            (
                "governance/model/history.mjs",
                "  compareGenesisPreservation(base, target, problems)\n",
                "",
            )
        ],
    )
    mutated, after = run_subject(subject, root, base=base)
    assert mutated.returncode == 0 and after["ok"] is True, (after, mutated.stderr)


def test_mut_g14_matching_source_commit_is_not_complete_freshness(
    temporal_candidate: Path, tmp_path: Path
) -> None:
    root = temporal_candidate
    result, payload = run_freshness(root, POST_BRIDGE_SOURCE)
    assert result.returncode != 0 and "ADV-G71" in {p["code"] for p in payload["problems"]}, payload
    old = """    const classes = [
      ['primitiveSourceTuples', 'ADV-G69'],
      ['relationshipTuples', 'ADV-G69'],
      ['localEvidenceIdentities', 'ADV-G72'],
      ['consumerInventory', 'ADV-G71'],
    ]"""
    subject = mutant_subject(
        tmp_path,
        [
            (
                "governance/model/validate.mjs",
                old,
                old.replace(
                    "const classes = [",
                    "const classes = activationBaseCommit === source.commit ? [] : [",
                ),
            )
        ],
    )
    mutated, after = run_subject(subject, root, base=POST_BRIDGE_SOURCE, freshness=True)
    assert mutated.returncode == 0 and after["ok"] is True, (after, mutated.stderr)


@pytest.mark.parametrize(
    "case",
    ["missing-source", "unparseable-relationship", "conflicting-status", "duplicate-relationship"],
)
def test_adv_g31_source_failures_are_observed_at_the_explicit_revision(
    fresh_genesis: Path, case: str
) -> None:
    root = fresh_genesis
    state = load_state(root, "tests/fixtures/governance/candidate/state.json")
    adr = next(item for item in state["adrs"] if item["id"] == "ADR-0020")
    source = root / adr["path"]
    if case == "missing-source":
        source.unlink()
    else:
        text = source.read_text(encoding="utf-8")
        if case == "unparseable-relationship":
            text = text.replace(
                "- **Status:** Proposed",
                "- **Status:** Proposed\n- **Closes:** U5 without a structural source link",
            )
        elif case == "conflicting-status":
            text = text.replace(
                "- **Status:** Proposed", "- **Status:** Proposed\n- **Status:** Accepted"
            )
        else:
            text = text.replace(
                "- **Status:** Proposed",
                "- **Status:** Proposed\n- **Closes:** None\n"
                "- **Closes:** [U5](../architecture/unresolved-decisions.md#u5)",
            )
        source.write_text(text, encoding="utf-8")
    git(root, "add", "-A")
    git(root, "commit", "-qm", "HOSTILE unreadable or conflicting genesis source")
    result, payload = run_freshness(root, git(root, "rev-parse", "HEAD"))
    assert result.returncode != 0 and payload["ok"] is False, payload
    assert any(p["code"] in {"ADV-G31", "ADV-G74"} for p in payload["problems"]), payload


@pytest.mark.parametrize(
    "name,args",
    [
        ("extract.mjs", ["--source", DURABLE_PR2A, "--historical-mode"]),
        ("freshness.mjs", ["--base", DURABLE_PR2A, "--skip-source"]),
    ],
)
def test_genesis_clis_have_no_hidden_bypass_switch(name: str, args: list[str]) -> None:
    result = subprocess.run(
        ["node", str(FRESHNESS.with_name(name)), "--root", str(REPOSITORY_ROOT), *args],
        capture_output=True,
        text=True,
    )
    assert result.returncode != 0 and "Unknown option" in result.stderr


PR3_PROTECTED_CONTEXT = {
    "openspec/changes/runner-adapter-conformance-seed/assurance.md": ["program-state"],
    "openspec/changes/runner-adapter-conformance-seed/design.md": [
        "decision-lifecycle",
        "program-state",
    ],
    "openspec/changes/runner-adapter-conformance-seed/proposal.md": [
        "program-state",
        "question-resolution",
    ],
    "openspec/changes/runner-adapter-conformance-seed/tasks.md": ["program-state"],
}
PR3_NON_POINTER_SCOPE = {
    "8.2": {
        "governance/state.json",
        "governance/genesis-source-manifest.json",
        "governance/consumers.json",
        "governance/README.md",
        "tests/fixtures/governance/candidate/state.json",
        "tests/fixtures/governance/candidate/source-manifest.json",
        "tests/fixtures/governance/candidate/consumers.json",
    },
    "8.2a": {"openspec/changes/governance-state-substrate/ACTIVATION-INTENT.md"},
    "8.3": {
        "governance/STATE.md",
        "docs/decisions/INDEX.md",
        "docs/architecture/unresolved-decisions.md",
    },
    "8.5": {
        ".github/workflows/checks.yml",
        "scripts/validate-scaffold.sh",
        "scripts/check-governance-state.mjs",
        "scripts/check-governance-history.mjs",
    },
}
PR3_INVENTORY_COUNTS = {
    "stable-pointer": 72,
    "retained-semantic-prose": 69,
    "generated-region": 2,
    "historical-record": 66,
    "not-a-governance-consumer": 22,
}
PR3_RETAINED_MEANING = (
    "Frozen pre-activation / source-era PR-101 planning context",
    "PR-3 deliberately leaves these bytes unchanged",
    "After activation this is NOT a current governance authority",
    "live decision lifecycle, question-resolution and program-state answers",
    "come only from governance/state.json / the canonical query",
    "PR #101 remains separately governed",
    "cannot be modified until the post-PR-3 handoff",
)
PR3_RETAINED_KNOWLEDGE = {
    "knowledge/platform/governance/decisions.md": (
        "1c56fdffe802c701a558d328cc4cbab0308516759a2dca908b6e7fea99a8191e"
    ),
    "knowledge/platform/governance/precedence.md": (
        "e9196782a14c77c69fcec378e11f9e0bb5b9dea6b073b838ba4896b667d29b4e"
    ),
    "knowledge/platform/worker-conventions/placement.md": (
        "6ea4436479b5c58e5a5d62e80d4f48a23446cacb5240246be644602bb72e4c47"
    ),
}
PR3_KNOWLEDGE_RETAINED_MEANING = (
    "Exact-byte-reviewed portable-knowledge source",
    "governed separately by ADR-0016",
    "durable semantic explanation rather than mutable governance state",
    "subordinate to governance/state.json / the canonical query",
    "not an independent mutable-current-state authority",
    "PR-3 must leave these bytes unchanged",
    "not replace a mutable-copy claim this file does not carry",
)


def pr3_scope_inputs() -> tuple[dict[str, list[str]], dict[str, Any]]:
    """Read actual task metadata and the same frozen inventory across promotion."""
    tasks = (REPOSITORY_ROOT / "openspec/changes/governance-state-substrate/tasks.md").read_text()
    scopes: dict[str, list[str]] = {}
    for task, paths in re.findall(r"<!-- agent-task: (8\.[\da-z]+) paths=(\S+) checks=", tasks):
        assert task not in scopes, f"duplicate task {task}"
        scopes[task] = paths.split(",")
    frozen, _ = frozen_candidate(REPOSITORY_ROOT)
    inventory = json.loads(frozen["consumers.json"])
    return scopes, inventory


def assert_pr3_consumer_scope(scopes: dict[str, list[str]], inventory: dict[str, Any]) -> set[str]:
    """Planning consistency oracle only; does not replace a production state rule."""
    rows = inventory["rows"]
    by_path = {row["path"]: row for row in rows}
    assert len(by_path) == len(rows) == 231
    assert Counter(row["disposition"] for row in rows) == PR3_INVENTORY_COUNTS
    pointers = {row["path"] for row in rows if row["disposition"] == "stable-pointer"}
    assert len(scopes["8.4"]) == len(set(scopes["8.4"])) == len(pointers) == 72
    assert set(scopes["8.4"]) == pointers, "task 8.4 and stable-pointer rows differ"
    assert "packages/runner-core/README.md" not in scopes["8.4"]
    assert "packages/runner-core/README.md" not in by_path
    assert pointers.isdisjoint(PR3_PROTECTED_CONTEXT)
    assert pointers.isdisjoint(PR3_RETAINED_KNOWLEDGE)
    for path in PR3_RETAINED_KNOWLEDGE:
        row = by_path[path]
        assert row["disposition"] == "retained-semantic-prose"
        assert row["generatedRegions"] == []
        assert row["historicalIdentity"] is None
        assert row["migrationLanding"] == "PR-3"
        assert isinstance(row["retainedReason"], str)
        for meaning in PR3_KNOWLEDGE_RETAINED_MEANING:
            assert meaning in row["retainedReason"], f"{path}: missing {meaning}"
    for path, fact_classes in PR3_PROTECTED_CONTEXT.items():
        row = by_path[path]
        assert row["disposition"] == "retained-semantic-prose"
        assert row["factClasses"] == fact_classes
        assert row["generatedRegions"] == []
        assert row["historicalIdentity"] is None
        assert row["migrationLanding"] == "PR-3"
        assert isinstance(row["retainedReason"], str)
        for meaning in PR3_RETAINED_MEANING:
            assert meaning in row["retainedReason"], f"{path}: missing {meaning}"
    for task, expected in PR3_NON_POINTER_SCOPE.items():
        assert len(scopes[task]) == len(set(scopes[task]))
        assert set(scopes[task]) == expected, f"unexpected non-pointer scope {task}"
    union = set().union(*(scopes[task] for task in ["8.2", "8.2a", "8.3", "8.4", "8.5"]))
    expected_union = pointers.union(*PR3_NON_POINTER_SCOPE.values())
    assert union == expected_union
    assert len(union) == 87
    assert all(not any(char in path for char in "*?[]") for path in union), "glob scope"
    return union


def test_pr3_consumer_scope_matches_real_inventory_and_task_metadata() -> None:
    scopes, inventory = pr3_scope_inputs()
    assert len(assert_pr3_consumer_scope(scopes, inventory)) == 87
    design = (REPOSITORY_ROOT / "openspec/changes/governance-state-substrate/design.md").read_text()
    table = design.split("<!-- consumer-scope-counts:begin -->", 1)[1].split(
        "<!-- consumer-scope-counts:end -->", 1
    )[0]
    displayed = {name: int(count) for name, count in re.findall(r"\| ([a-z-]+) \| (\d+) \|", table)}
    assert displayed == {**PR3_INVENTORY_COUNTS, "total": len(inventory["rows"])}
    spec = (
        REPOSITORY_ROOT
        / "openspec/changes/governance-state-substrate/specs/governance-state/spec.md"
    ).read_text()
    assert "72 pointer rows, 69 retained" in spec
    assert "2 generated-region rows, 66 historical rows and 22 non-consumers" in spec
    assert "231 total" in spec and "exactly 87 paths" in spec


@pytest.mark.parametrize(
    "case",
    [
        "omitted-pointer",
        "duplicate-pointer",
        "smuggled-non-pointer",
        "stale-runner-core",
        "protected-in-task",
        "swapped-same-count",
        "changed-disposition",
        "historical-protected",
        "missing-reason",
        "changed-fact-classes",
        "generated-protected",
        "historical-identity",
        "wrong-landing",
        "unknown-row",
        "missing-row",
        "seam-extra",
        "seam-omitted",
        "seam-substitution",
        "seam-duplicate",
        "glob",
    ],
)
def test_pr3_consumer_scope_hostile_mutations_refuse(case: str) -> None:
    scopes, inventory = pr3_scope_inputs()
    row = next(row for row in inventory["rows"] if row["path"] in PR3_PROTECTED_CONTEXT)
    if case == "omitted-pointer":
        scopes["8.4"].pop()
    elif case == "duplicate-pointer":
        scopes["8.4"].append(scopes["8.4"][0])
    elif case == "smuggled-non-pointer":
        scopes["8.4"].append("docs/decisions/INDEX.md")
    elif case == "stale-runner-core":
        scopes["8.4"].append("packages/runner-core/README.md")
    elif case == "protected-in-task":
        scopes["8.4"].append(row["path"])
    elif case == "swapped-same-count":
        scopes["8.4"][0] = row["path"]
    elif case == "changed-disposition":
        next(r for r in inventory["rows"] if r["disposition"] == "stable-pointer")[
            "disposition"
        ] = "retained-semantic-prose"
    elif case == "historical-protected":
        row["disposition"] = "historical-record"
    elif case == "missing-reason":
        row["retainedReason"] = ""
    elif case == "changed-fact-classes":
        row["factClasses"] = []
    elif case == "generated-protected":
        row["generatedRegions"] = ["decision-lifecycle"]
    elif case == "historical-identity":
        row["historicalIdentity"] = {"class": "local-git-commit", "value": POST_BRIDGE_SOURCE}
    elif case == "wrong-landing":
        row["migrationLanding"] = "PR-4"
    elif case == "unknown-row":
        inventory["rows"].append({**row, "path": "unreviewed.md"})
    elif case == "missing-row":
        inventory["rows"].remove(row)
    elif case == "seam-extra":
        scopes["8.5"].append("scripts/query-governance-state.mjs")
    elif case == "seam-omitted":
        scopes["8.2"].pop()
    elif case == "seam-substitution":
        scopes["8.5"][0] = "scripts/query-governance-state.mjs"
    elif case == "seam-duplicate":
        scopes["8.2"].append(scopes["8.2"][0])
    else:
        scopes["8.4"][0] = "docs/**"
    with pytest.raises(AssertionError):
        assert_pr3_consumer_scope(scopes, inventory)


@pytest.mark.parametrize("meaning", PR3_RETAINED_MEANING)
def test_pr3_consumer_scope_each_retention_obligation_is_required(meaning: str) -> None:
    scopes, inventory = pr3_scope_inputs()
    row = next(row for row in inventory["rows"] if row["path"] in PR3_PROTECTED_CONTEXT)
    row["retainedReason"] = row["retainedReason"].replace(meaning, "")
    with pytest.raises(AssertionError):
        assert_pr3_consumer_scope(scopes, inventory)


@pytest.mark.parametrize("path", PR3_RETAINED_KNOWLEDGE)
@pytest.mark.parametrize("case", ["pointer", "historical", "in-task", "no-reason"])
def test_pr3_consumer_scope_knowledge_retention_cannot_be_bypassed(path: str, case: str) -> None:
    scopes, inventory = pr3_scope_inputs()
    row = next(row for row in inventory["rows"] if row["path"] == path)
    if case == "pointer":
        row["disposition"] = "stable-pointer"
        scopes["8.4"].append(path)
    elif case == "historical":
        row["disposition"] = "historical-record"
    elif case == "in-task":
        scopes["8.4"].append(path)
    else:
        row["retainedReason"] = ""
    with pytest.raises(AssertionError):
        assert_pr3_consumer_scope(scopes, inventory)


@pytest.mark.parametrize("path", PR3_RETAINED_KNOWLEDGE)
@pytest.mark.parametrize("meaning", PR3_KNOWLEDGE_RETAINED_MEANING)
def test_pr3_consumer_scope_knowledge_reason_is_explicit(path: str, meaning: str) -> None:
    scopes, inventory = pr3_scope_inputs()
    row = next(row for row in inventory["rows"] if row["path"] == path)
    row["retainedReason"] = row["retainedReason"].replace(meaning, "")
    with pytest.raises(AssertionError):
        assert_pr3_consumer_scope(scopes, inventory)


@pytest.mark.parametrize("path,digest", PR3_RETAINED_KNOWLEDGE.items())
def test_pr3_retained_knowledge_semantic_adjudication_is_byte_bound(path: str, digest: str) -> None:
    # D7.2c records the semantic inspection; a regex cannot prove arbitrary prose
    # has no mutable fact. This independent pin invalidates that inspection on
    # ANY byte change, including one which discovery's keyword scan misses.
    assert hashlib.sha256((REPOSITORY_ROOT / path).read_bytes()).hexdigest() == digest
    source_bytes = subprocess.run(
        ["git", "show", POST_BRIDGE_SOURCE + ":" + path],
        cwd=REPOSITORY_ROOT,
        check=True,
        capture_output=True,
        env={**os.environ, "GIT_NO_REPLACE_OBJECTS": "1"},
    ).stdout
    assert source_bytes == (REPOSITORY_ROOT / path).read_bytes()


def retained_freshness_inputs(root: Path, revision: str) -> dict[str, Any]:
    """Observe the real extractor's four inputs, not a Python freshness model."""
    script = """
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {createGenesisReader,createCommitReader} from './scripts/governance/genesis/observations.mjs'
import {discoverConsumers,retainedSemanticKnowledgePaths}
  from './scripts/governance/model/consumers.mjs'
import {extractFreshnessInputs,digestPreimage,candidateFreezeIdentity,CANDIDATE_PATHS,
  activationFreshnessPreimage} from './scripts/governance/model/index.mjs'
const [root,revision]=process.argv.slice(1)
const bytes=new Map(CANDIDATE_PATHS.map(path=>[path,readFileSync(join(root,path))]))
const [inventory,manifest,seed]=[...bytes.values()].map(value=>JSON.parse(value))
const frozen={inventory,manifest,seed,identity:candidateFreezeIdentity(bytes)}
const readSnapshot=createGenesisReader(root)
const context={readSnapshot,...createCommitReader(root)}
const snapshot=readSnapshot(revision)
const inputs=extractFreshnessInputs(frozen,snapshot,context)
const paths=retainedSemanticKnowledgePaths(inventory)
const reference=extractFreshnessInputs(frozen,
  readSnapshot(manifest.sourceSnapshotIdentity.value),context)
const select=values=>values.filter(row=>paths.includes(row.path))
const identity=digestPreimage(inputs.localEvidenceIdentities)
const digest=digestPreimage(activationFreshnessPreimage(frozen.identity,revision,inputs))
inputs.localEvidenceIdentities.artifactIdentities=inputs.localEvidenceIdentities.artifactIdentities
  .filter(row=>!paths.includes(row.path))
console.log(JSON.stringify({paths,
  discovered:select(discoverConsumers(snapshot)),
  reference:select(reference.localEvidenceIdentities.artifactIdentities),
  observed:select(extractFreshnessInputs(frozen,snapshot,context).localEvidenceIdentities.artifactIdentities),
  identity,digest,
  omittedIdentity:digestPreimage(inputs.localEvidenceIdentities),
  omittedDigest:digestPreimage(activationFreshnessPreimage(frozen.identity,revision,inputs))}))
"""
    result = subprocess.run(
        ["node", "--input-type=module", "-e", script, str(root), revision],
        cwd=REPOSITORY_ROOT,
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, (result.stdout, result.stderr)
    return cast(dict[str, Any], json.loads(result.stdout))


def test_pr3_retained_knowledge_freshness_binds_candidate_source_witness(tmp_path: Path) -> None:
    root = isolated_genesis(tmp_path)
    base = git(root, "rev-parse", "HEAD")
    run, payload = run_freshness(root, base)
    assert run.returncode == 0 and payload["ok"], (payload, run.stderr)
    assert payload["result"]["outcome"] == "equivalent"
    inputs = retained_freshness_inputs(root, base)
    expected = [
        {"path": path, "contentSha256": digest}
        for path, digest in sorted(PR3_RETAINED_KNOWLEDGE.items())
    ]
    assert inputs["paths"] == sorted(PR3_RETAINED_KNOWLEDGE)
    assert inputs["reference"] == inputs["observed"] == expected
    assert (
        payload["result"]["comparisonTupleIdentities"]["localEvidenceIdentities"]
        == inputs["identity"]
        != inputs["omittedIdentity"]
    )
    assert (
        payload["result"]["activationFreshnessDigest"]
        == inputs["digest"]
        != inputs["omittedDigest"]
    )


@pytest.mark.parametrize("path", PR3_RETAINED_KNOWLEDGE)
@pytest.mark.parametrize("promoted", [False, True])
def test_pr3_retained_knowledge_post_freeze_drift_refuses_same_fact_classes(
    tmp_path: Path, path: str, promoted: bool
) -> None:
    root = isolated_genesis(tmp_path)
    base = git(root, "rev-parse", "HEAD")
    baseline_run, baseline = run_freshness(root, base)
    assert baseline_run.returncode == 0 and baseline["ok"], (baseline, baseline_run.stderr)
    before = retained_freshness_inputs(root, base)
    candidate = root / "tests/fixtures/governance/candidate"
    frozen = {
        name: (candidate / name).read_bytes()
        for name in ("state.json", "consumers.json", "source-manifest.json")
    }
    target = root / path
    target.write_bytes(target.read_bytes() + b"\nADR-0020 is Accepted.\n")
    git(root, "add", path)
    git(root, "commit", "-qm", "TEST post-freeze retained source drift")
    changed_base = git(root, "rev-parse", "HEAD")
    assert git(root, "rev-parse", "HEAD^") == base
    assert git(root, "diff", "--name-only", base, changed_base) == path
    after = retained_freshness_inputs(root, changed_base)
    assert after["paths"] == before["paths"]
    assert after["discovered"] == before["discovered"]
    assert after["reference"] == before["reference"]
    assert after["observed"] != before["observed"]
    assert after["identity"] != before["identity"]
    for name, content in frozen.items():
        assert (candidate / name).read_bytes() == content
    row = next(row for row in json.loads(frozen["consumers.json"])["rows"] if row["path"] == path)
    assert row["disposition"] == "retained-semantic-prose"
    assert row["factClasses"] == next(
        row["factClasses"] for row in after["discovered"] if row["path"] == path
    )
    if promoted:
        promote_preparation_fixture(root)
    run, payload = run_freshness(root, changed_base)
    assert run.returncode == 1 and payload["ok"] is False, (payload, run.stderr)
    assert payload.get("result") is None
    assert "activationFreshnessDigest" not in json.dumps(payload)
    assert {problem["code"] for problem in payload["problems"]} == {"ADV-G73"}, payload

    # Independently kill omission of the byte identity from the real comparison.
    # This reproduces the former false-equivalent behavior, not a string-only kill.
    subject = mutant_subject(
        tmp_path,
        [
            (
                "governance/model/validate.mjs",
                "    ...retainedSemanticKnowledgePaths(inventory),",
                "    // MUTANT: omit the frozen retained byte identities",
            )
        ],
    )
    mutant_run, mutant = run_subject(subject, root, base=changed_base, freshness=True)
    assert mutant_run.returncode == 0 and mutant["ok"], (mutant, mutant_run.stderr)
    assert mutant["result"]["outcome"] == "equivalent"


@pytest.mark.parametrize("path", PR3_RETAINED_KNOWLEDGE)
@pytest.mark.parametrize(
    "claim",
    ["ADR-0020 is Accepted.", "U4 is resolved.", "GATE-U4 is satisfied; runner/L9 is Ready."],
)
def test_pr3_retained_knowledge_cannot_hide_mutable_current_copy(
    tmp_path: Path, path: str, claim: str
) -> None:
    root = isolated_genesis(tmp_path)
    target = root / path
    target.write_bytes(target.read_bytes() + ("\n" + claim + "\n").encode())
    result = subprocess.run(
        [
            "node",
            str(REPOSITORY_ROOT / "scripts/governance/genesis/extract.mjs"),
            "--root",
            str(root),
            "--source",
            POST_BRIDGE_SOURCE,
            "--inventory-source",
            "WORKTREE",
        ],
        capture_output=True,
        text=True,
    )
    assert result.returncode != 0 and not result.stdout
    assert (
        "D7.2c: retained knowledge source changed; semantic review required: " + path
        in result.stderr
    )


@pytest.mark.parametrize(
    "case,path",
    [("remove", path) for path in PR3_RETAINED_KNOWLEDGE]
    + [("add", "knowledge/unreviewed.md"), ("duplicate", next(iter(PR3_RETAINED_KNOWLEDGE)))],
)
def test_pr3_retained_knowledge_model_set_mutants_cannot_narrow_frozen_selector(
    tmp_path: Path, case: str, path: str
) -> None:
    root = isolated_genesis(tmp_path)
    base = git(root, "rev-parse", "HEAD")
    baseline_run, baseline = run_freshness(root, base)
    assert baseline_run.returncode == 0 and baseline["ok"], (baseline, baseline_run.stderr)
    before = retained_freshness_inputs(root, base)
    candidate = root / "tests/fixtures/governance/candidate"
    frozen = {
        name: (candidate / name).read_bytes()
        for name in ("state.json", "consumers.json", "source-manifest.json")
    }
    if case == "remove":
        target = root / path
        target.write_bytes(target.read_bytes() + b"\nADR-0020 is Accepted.\n")
        git(root, "add", path)
        git(root, "commit", "-qm", "TEST selector narrowing with same-class retained drift")
        changed_base = git(root, "rev-parse", "HEAD")
        assert git(root, "rev-parse", "HEAD^") == base
        assert git(root, "diff", "--name-only", base, changed_base) == path
        after = retained_freshness_inputs(root, changed_base)
        assert before["discovered"] == after["discovered"]
        assert before["paths"] == after["paths"]
        assert before["reference"] == after["reference"]
        assert before["observed"] != after["observed"]
    else:
        changed_base = base

    model = "governance/model/consumers.mjs"
    if case == "remove":
        source = (REPOSITORY_ROOT / "scripts" / model).read_text()
        entries = re.findall(
            r"  Object\.freeze\(\{\n    path: '" + re.escape(path) + r"',\n[\s\S]*?\n  \}\),\n",
            source,
        )
        assert len(entries) == 1
        old, new = entries[0], ""
    else:
        old = "export const RETAINED_SEMANTIC_KNOWLEDGE = Object.freeze(["
        new = old + "\n  Object.freeze({path: '" + path + "', explanation: 'TEST model drift'}),"
    subject = mutant_subject(tmp_path, [(model, old, new)])
    run, payload = run_subject(subject, root, base=changed_base, freshness=True)
    assert run.returncode == 1 and payload["ok"] is False, (payload, run.stderr)
    assert payload.get("result") is None
    assert "activationFreshnessDigest" not in json.dumps(payload)
    # Refusal must be the set disagreement, not discovery, missing extra bytes,
    # or even the changed content digest which an omitted selector would miss.
    assert {problem["code"] for problem in payload["problems"]} == {"ADV-G74"}, payload
    assert all(
        "D7.2c: frozen/model retained path-set mismatch" in problem["message"]
        for problem in payload["problems"]
    ), payload

    extraction = subprocess.run(
        [
            "node",
            str(subject / "scripts/governance/genesis/extract.mjs"),
            "--root",
            str(root),
            "--source",
            POST_BRIDGE_SOURCE,
            "--inventory-source",
            "WORKTREE",
        ],
        capture_output=True,
        text=True,
    )
    assert extraction.returncode != 0 and not extraction.stdout
    assert "D7.2c: frozen/model retained path-set mismatch" in extraction.stderr
    for name, content in frozen.items():
        assert (candidate / name).read_bytes() == content


@pytest.mark.parametrize("case", ["exact", "removed-marker", "added-marker", "duplicate-row"])
def test_pr3_retained_knowledge_selector_uses_only_frozen_row_marker(case: str) -> None:
    script = """
import {loadFrozenCandidateForTest} from './tests/fixtures/governance/genesis/frozen.mjs'
import {retainedSemanticKnowledgePaths} from './scripts/governance/model/consumers.mjs'
const inventory=JSON.parse(loadFrozenCandidateForTest('.', { evidenceOnly: true }).consumersBytes)
const marker='Exact-byte-reviewed portable-knowledge source, governed separately by ADR-0016.'
const rows=inventory.rows.filter(row=>row.disposition==='retained-semantic-prose')
const selected=rows.filter(row=>row.retainedReason.startsWith(marker))
const others=rows.filter(row=>!row.retainedReason.startsWith(marker))
const kind=process.argv[1]
if(kind==='removed-marker') selected[0].retainedReason='Unmarked TEST prose'
if(kind==='added-marker') others[0].retainedReason=selected[0].retainedReason
if(kind==='duplicate-row') inventory.rows.push({...selected[0]})
try {
  console.log(JSON.stringify({paths:retainedSemanticKnowledgePaths(inventory),
    selected:selected.length,others:others.length}))
} catch(error) {
  console.log(JSON.stringify({error:error.message}))
  process.exitCode=1
}
"""
    run = subprocess.run(
        ["node", "--input-type=module", "-e", script, case],
        cwd=REPOSITORY_ROOT,
        capture_output=True,
        text=True,
    )
    payload = json.loads(run.stdout)
    if case == "exact":
        assert run.returncode == 0, payload
        assert payload == {"paths": sorted(PR3_RETAINED_KNOWLEDGE), "selected": 3, "others": 66}
    else:
        assert run.returncode == 1, payload
        assert "D7.2c: frozen/model retained path-set mismatch" in payload["error"]


def test_pr3_consumer_scope_complete_discovery_uses_production_inventory_validator(
    tmp_path: Path,
) -> None:
    root = isolated_genesis(tmp_path)
    script = """
import {loadFrozenCandidateForTest} from './tests/fixtures/governance/genesis/frozen.mjs'
import {readCheckoutSnapshot,createGenesisReader}
  from './scripts/governance/genesis/observations.mjs'
import {
  classifyTier2Surface,
  discoverConsumers,
  validateConsumerInventory,
} from './scripts/governance/model/consumers.mjs'
const frozen=loadFrozenCandidateForTest(process.argv[1])
const inventory=JSON.parse(frozen.consumersBytes)
const manifest=JSON.parse(frozen.manifestBytes)
const snapshot=readCheckoutSnapshot(process.argv[1])
const source=createGenesisReader(process.argv[1])(manifest.sourceSnapshotIdentity.value)
const problems=[]
validateConsumerInventory(inventory,snapshot,problems,source)
const discovered=discoverConsumers(snapshot)
const invPaths=new Set(inventory.rows.map(r=>r.path))
const skipped=discovered.filter(row=>!invPaths.has(row.path))
const uninventoriedNonTier2=skipped.filter(row=>{
  const tier2=classifyTier2Surface(row.path)
  return !tier2 || tier2 === 'archived-openspec'
}).length
console.log(JSON.stringify({
  problems,
  discovered:discovered.length,
  rows:inventory.rows.length,
  skippedTier2:skipped.length,
  uninventoriedNonTier2,
}))
process.exitCode=problems.length?1:0
"""
    result = subprocess.run(
        ["node", "--input-type=module", "-e", script, str(root)],
        cwd=REPOSITORY_ROOT,
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, (result.stdout, result.stderr)
    payload = json.loads(result.stdout)
    assert payload == {
        "problems": [],
        "discovered": 300,
        "rows": 231,
        "skippedTier2": 69,
        "uninventoriedNonTier2": 0,
    }


def test_isolated_genesis_decouples_product_evolution_while_preserving_adv_g46(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Product files outside governance must not break pre-activation fixtures,
    while uninventoried claims inside the reconstructed candidate still fail ADV-G46."""
    repo_copy = tmp_path / "product-evolution-repo"
    subprocess.run(
        ["git", "clone", "--quiet", "--shared", str(REPOSITORY_ROOT), str(repo_copy)],
        check=True,
        capture_output=True,
        text=True,
    )
    git(repo_copy, "config", "user.name", "fixture")
    git(repo_copy, "config", "user.email", "fixture@example.invalid")
    git(repo_copy, "config", "commit.gpgsign", "false")
    # Copy current gate-under-test file into repo_copy before adding product files.
    shutil.copy2(
        REPOSITORY_ROOT / "tests/test_governance_state.py",
        repo_copy / "tests/test_governance_state.py",
    )
    product_code = repo_copy / "services/control-plane/src/identity/probe.ts"
    product_code.parent.mkdir(parents=True, exist_ok=True)
    product_code.write_text(
        "// Implements accepted ADR-0012; unresolved decisions U2 and U3 remain open.\n"
        "export const unresolvedDecisions = ['U2', 'U3'] as const\n"
    )
    product_spec = repo_copy / "openspec/changes/product-probe/proposal.md"
    product_spec.parent.mkdir(parents=True, exist_ok=True)
    product_spec.write_text("# Proposal\n\nGoverned by ADR-0012.\n")
    git(repo_copy, "add", "-A")
    git(repo_copy, "commit", "-qm", "TEST ordinary product evolution outside governance")

    with monkeypatch.context() as patch:
        patch.setattr(sys.modules[__name__], "REPOSITORY_ROOT", repo_copy)
        reconstructed = isolated_genesis(tmp_path, "reconstructed-from-product-head")

    base = git(reconstructed, "rev-parse", "HEAD")
    ok_run, ok_payload = run_freshness(reconstructed, base)
    assert ok_run.returncode == 0 and ok_payload["ok"], (ok_payload, ok_run.stderr)
    assert not (reconstructed / "services/control-plane/src/identity/probe.ts").exists()
    assert not (reconstructed / "openspec/changes/product-probe/proposal.md").exists()

    # Negative control: introducing an uninventoried governance surface directly
    # into the reconstructed candidate subject STILL fails closed with ADV-G46.
    intruder = reconstructed / "docs/architecture/uninventoried-claim.md"
    intruder.write_text("ADR-0020 is Accepted and U4 is resolved.\n")
    git(reconstructed, "add", "docs/architecture/uninventoried-claim.md")
    git(reconstructed, "commit", "-qm", "HOSTILE uninventoried claim in candidate")
    bad_base = git(reconstructed, "rev-parse", "HEAD")
    bad_run, bad_payload = run_freshness(reconstructed, bad_base)
    assert bad_run.returncode == 1 and bad_payload["ok"] is False
    assert any(
        p["code"] == "ADV-G46" and "uninventoried-claim.md" in p["path"]
        for p in bad_payload["problems"]
    ), bad_payload


def test_active_inventory_rejects_uninventoried_openspec_governance_claim(
    tmp_path: Path,
) -> None:
    """Active openspec/changes/<id>/** files remain Tier 1: an uninventoried
    governance-state claim is rejected with ADV-G46 against the active inventory."""
    repo_copy = tmp_path / "openspec-claim-repo"
    subprocess.run(
        ["git", "clone", "--quiet", "--shared", str(REPOSITORY_ROOT), str(repo_copy)],
        check=True,
        capture_output=True,
        text=True,
    )
    git(repo_copy, "config", "user.name", "fixture")
    git(repo_copy, "config", "user.email", "fixture@example.invalid")
    git(repo_copy, "config", "commit.gpgsign", "false")
    probe_rel = "openspec/changes/product-probe/proposal.md"
    product_spec = repo_copy / probe_rel
    product_spec.parent.mkdir(parents=True, exist_ok=True)
    product_spec.write_text(
        "# Proposal\n\nFollows accepted ADR-0012 while U1, U8, U9 remain open.\n"
    )
    git(repo_copy, "add", probe_rel)
    git(repo_copy, "commit", "-qm", "HOSTILE uninventoried OpenSpec governance claim")

    # Validate against the checkout's active inventory via the production
    # inventory validator (works identically pre-promotion, promoted-unattested,
    # and post-attestation).
    frozen, layout = frozen_candidate(REPOSITORY_ROOT)
    active_consumers = (
        repo_copy / "governance/consumers.json"
        if (repo_copy / "governance/consumers.json").is_file()
        else repo_copy / "tests/fixtures/governance/candidate/consumers.json"
    )
    active_state = (
        repo_copy / "governance/state.json"
        if (repo_copy / "governance/state.json").is_file()
        else repo_copy / "tests/fixtures/governance/candidate/state.json"
    )
    assert active_consumers.is_file() and active_state.is_file()
    frozen_consumers_path = tmp_path / "frozen-consumers.json"
    frozen_consumers_path.write_bytes(frozen["consumers.json"])
    probe_script = (
        "import { readFileSync } from 'node:fs';\n"
        "import { pathToFileURL } from 'node:url';\n"
        "const [root, consumersPath, statePath, frozenPath] = process.argv.slice(1);\n"
        "const modUrl = (rel) => pathToFileURL(root + '/' + rel).href;\n"
        "const consumersMod = await import(modUrl('scripts/governance/model/consumers.mjs'));\n"
        "const obsMod = await import(modUrl('scripts/governance/genesis/observations.mjs'));\n"
        "const problems = [];\n"
        "consumersMod.validateCurrentConsumerInventory(\n"
        "  readFileSync(consumersPath),\n"
        "  JSON.parse(readFileSync(frozenPath, 'utf8')),\n"
        "  JSON.parse(readFileSync(statePath, 'utf8')),\n"
        "  obsMod.readCheckoutSnapshot(root),\n"
        "  problems,\n"
        ");\n"
        "process.stdout.write(JSON.stringify(problems));\n"
    )
    val_run = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            probe_script,
            str(repo_copy),
            str(active_consumers),
            str(active_state),
            str(frozen_consumers_path),
        ],
        capture_output=True,
        text=True,
        check=True,
        env={**os.environ, "GIT_NO_REPLACE_OBJECTS": "1"},
    )
    problems = json.loads(val_run.stdout)
    expected_path = f"$.consumers.{probe_rel}"
    assert any(p.get("code") == "ADV-G46" and p.get("path") == expected_path for p in problems), (
        problems
    )

    # On an attested checkout, the evidence-only frozen loader itself enforces
    # validateCurrentConsumerInventory and refuses the same path with ADV-G46.
    if layout == "attested-activation-base":
        loader_run = subprocess.run(
            ["node", str(FROZEN_LOADER), str(repo_copy), "--evidence-only"],
            capture_output=True,
            text=True,
            env={**os.environ, "GIT_NO_REPLACE_OBJECTS": "1"},
        )
        assert loader_run.returncode == 1, (loader_run.stdout, loader_run.stderr)
        assert "ADV-G46" in loader_run.stderr and expected_path in loader_run.stderr, (
            loader_run.stderr
        )


# D7.3a: explicit preparation composes proof, never substitutes for attestation.
PREPARATION_BASELINE = "1b0f3d98f36608cddf894526379cca3aadb27616"
PROMOTION_MEMBERS = {
    "state.json": "governance/state.json",
    "source-manifest.json": "governance/genesis-source-manifest.json",
    "consumers.json": "governance/consumers.json",
}


def preparation_binding(root: Path) -> dict[str, str]:
    base = git(root, "rev-parse", "HEAD")
    result, payload = run_freshness(root, base)
    assert result.returncode == 0, (payload, result.stderr)
    proof = payload["result"]
    return {
        "activationBaseCommit": base,
        "candidateBundleSha256": proof["candidateFreezeIdentity"]["bundleSha256"],
        "activationFreshnessDigest": proof["activationFreshnessDigest"],
    }


def promote_preparation_fixture(root: Path) -> None:
    assert root.resolve() != REPOSITORY_ROOT.resolve()
    (root / "governance").mkdir(exist_ok=True)
    for name, target in PROMOTION_MEMBERS.items():
        (root / "tests/fixtures/governance/candidate" / name).replace(root / target)


def test_second_freshness_after_promotion_is_the_identical_complete_receipt(
    fresh_genesis: Path,
) -> None:
    root = fresh_genesis
    base = git(root, "rev-parse", "HEAD")
    frozen, _ = frozen_candidate(root)
    first_run, first = run_freshness(root, base)
    assert first_run.returncode == 0 and first["ok"], (first, first_run.stderr)
    receipt = first["result"]
    assert receipt["outcome"] == "equivalent"
    assert set(receipt["comparisonTupleIdentities"]) == {
        "primitiveSourceTuples",
        "relationshipTuples",
        "localEvidenceIdentities",
        "consumerInventory",
    }
    binding = {
        "activationBaseCommit": base,
        "candidateBundleSha256": receipt["candidateFreezeIdentity"]["bundleSha256"],
        "activationFreshnessDigest": receipt["activationFreshnessDigest"],
    }
    promote_preparation_fixture(root)
    add_preparation_markers(root)
    prepared = run_preparation(root, binding)
    assert prepared["ok"] and prepared["freshness"] == receipt, prepared
    assert run_preparation(root, binding, write=False)["ok"]
    # Representative authorized migration/enforcement edits are not the frozen
    # evidence. Neither the second invocation nor preparation uses them as base.
    (root / "openspec/changes/governance-state-substrate/design.md").write_text(
        "# Fixture migration\n\nCurrent governance: governance/state.json.\n"
    )
    gate = root / "scripts/check-governance-state.mjs"
    gate.write_bytes(gate.read_bytes() + b"\n// TEST-only enforcement seam observation.\n")
    targets = target_bytes(root)
    second_run, second = run_freshness(root, base)
    assert second_run.returncode == 0 and second == first, (second, second_run.stderr)
    assert target_bytes(root) == targets
    for name, target in PROMOTION_MEMBERS.items():
        assert (root / target).read_bytes() == frozen[name]
        assert not (root / "tests/fixtures/governance/candidate" / name).exists()
    assert registry(root)["attestations"] == {"genesis": {}}
    # Freshness equivalence never substitutes for ordinary owner attestation.
    assert run_checker(root, REGISTRY_PATH)[0].returncode != 0


@pytest.mark.parametrize("name", PROMOTION_MEMBERS)
@pytest.mark.parametrize("case", ["missing", "changed", "executable", "symlink", "directory"])
@pytest.mark.parametrize("promoted", [False, True])
def test_freshness_current_layout_members_are_load_bearing(
    fresh_genesis: Path, name: str, case: str, promoted: bool
) -> None:
    root = fresh_genesis
    base = git(root, "rev-parse", "HEAD")
    candidate = "tests/fixtures/governance/candidate/" + name
    original = (root / candidate).read_bytes()
    if promoted:
        promote_preparation_fixture(root)
    target = root / (PROMOTION_MEMBERS[name] if promoted else candidate)
    if case == "changed":
        # Valid JSON but noncanonical bytes: recovery must not hide this change.
        target.write_bytes(original + b"\n")
    elif case == "executable":
        target.chmod(0o755)
    else:
        target.unlink()
        if case == "symlink":
            target.symlink_to(root / "README.md")
        elif case == "directory":
            target.mkdir()
    run, payload = run_freshness(root, base)
    assert run.returncode == 1 and not payload["ok"], (payload, run.stderr)
    assert payload.get("result") is None
    assert "activationFreshnessDigest" not in json.dumps(payload)
    # The untouched historical member still exists; no fallback can mask the
    # defective CURRENT candidate or promoted member.
    assert subprocess.check_output(["git", "show", f"{base}:{candidate}"], cwd=root) == original


def test_first_freshness_cannot_replace_current_candidate_with_base_bytes(
    fresh_genesis: Path, tmp_path: Path
) -> None:
    root = fresh_genesis
    base = git(root, "rev-parse", "HEAD")
    path = "tests/fixtures/governance/candidate/consumers.json"
    inventory = load_state(root, path)
    retained = next(r for r in inventory["rows"] if r["disposition"] == "retained-semantic-prose")
    retained["retainedReason"] += " TEST-only changed frozen bytes."
    write_state(root, inventory, path)  # Still canonical and structurally valid.
    run, payload = run_freshness(root, base)
    assert run.returncode == 1 and not payload["ok"], (payload, run.stderr)
    assert payload.get("result") is None
    assert "ADV-G76" in {p["code"] for p in payload["problems"]}
    subject = mutant_subject(
        tmp_path,
        [
            (
                "governance/model/validate.mjs",
                "readBytes: (path) => checkout.entries.get(path)?.bytes",
                "readBytes: (path) => "
                "context.readSnapshot(activationBaseCommit).entries.get(path)?.bytes",
            )
        ],
    )
    mutant_run, mutant = run_subject(subject, root, base=base, freshness=True)
    assert mutant_run.returncode == 0 and mutant["ok"], (mutant, mutant_run.stderr)
    assert mutant["result"]["outcome"] == "equivalent"


@pytest.mark.parametrize("case", ["one", "all", "directory", "attested"])
def test_second_freshness_refuses_surviving_sources_or_attestations(
    fresh_genesis: Path, case: str
) -> None:
    root = fresh_genesis
    base = git(root, "rev-parse", "HEAD")
    frozen, _ = frozen_candidate(root)
    promote_preparation_fixture(root)
    if case == "attested":
        state = registry(root)
        state["attestations"]["genesis"] = {"actor": "TEST-ONLY-NOT-OWNER"}
        write_state(root, state, REGISTRY_PATH)
    else:
        names = list(PROMOTION_MEMBERS) if case == "all" else ["state.json"]
        for name in names:
            target = root / "tests/fixtures/governance/candidate" / name
            if case == "directory":
                target.mkdir()
            else:
                target.write_bytes(frozen[name])
    run, payload = run_freshness(root, base)
    assert run.returncode == 1 and not payload["ok"], (payload, run.stderr)
    assert payload.get("result") is None
    assert {problem["code"] for problem in payload["problems"]} == {"ADV-G76"}


@pytest.mark.parametrize("name", PROMOTION_MEMBERS)
@pytest.mark.parametrize("case", ["missing", "changed", "executable", "symlink", "directory"])
def test_second_freshness_recovers_only_regular_exact_base_candidate_members(
    fresh_genesis: Path, name: str, case: str
) -> None:
    root = fresh_genesis
    original_base = git(root, "rev-parse", "HEAD")
    frozen, _ = frozen_candidate(root)
    path = "tests/fixtures/governance/candidate/" + name
    target = root / path
    if case == "changed":
        target.write_bytes(target.read_bytes() + b"\n")
    elif case == "executable":
        target.chmod(0o755)
    else:
        target.unlink()
        if case == "symlink":
            target.symlink_to("README.md")
        elif case == "directory":
            target.mkdir()
            (target / "member").write_text("TEST non-regular candidate\n")
    git(root, "add", "-A")
    git(root, "commit", "-qm", "TEST defective exact activation base")
    bad_base = git(root, "rev-parse", "HEAD")
    # Reconstruct a byte-exact promoted checkout from the GOOD frozen evidence;
    # the explicitly requested BAD base may not fall back to its good parent.
    git(root, "checkout", "--detach", original_base)
    promote_preparation_fixture(root)
    run, payload = run_freshness(root, bad_base)
    assert run.returncode == 1 and not payload["ok"], (payload, run.stderr)
    assert payload.get("result") is None
    assert "activationFreshnessDigest" not in json.dumps(payload)
    assert all((root / target).read_bytes() == frozen[n] for n, target in PROMOTION_MEMBERS.items())


@pytest.mark.parametrize("base", ["HEAD", "0" * 40, "c82fda72927464d813ec769aee53f4079ebe3b20"])
def test_second_freshness_never_infers_a_candidate_bearing_base(
    fresh_genesis: Path, base: str
) -> None:
    promote_preparation_fixture(fresh_genesis)
    run, payload = run_freshness(fresh_genesis, base)
    assert run.returncode == 1 and not payload["ok"], (payload, run.stderr)
    assert payload.get("result") is None


def test_second_freshness_requires_observed_snapshot_identity(
    fresh_genesis: Path, tmp_path: Path
) -> None:
    root = fresh_genesis
    base = git(root, "rev-parse", "HEAD")
    promote_preparation_fixture(root)
    # Deliberately dishonest observation adapter, with identical bytes. The
    # model must reject the mismatched identity rather than trust the adapter.
    subject = mutant_subject(
        tmp_path,
        [
            (
                "governance/genesis/freshness.mjs",
                "    readSnapshot: createGenesisReader(root),",
                "    readSnapshot: (revision) => ({...createGenesisReader(root)(revision), "
                "commit: '0'.repeat(40)}),",
            )
        ],
    )
    run, payload = run_subject(subject, root, base=base, freshness=True)
    assert run.returncode == 1 and not payload["ok"], (payload, run.stderr)
    assert payload.get("result") is None
    assert any("snapshot does not equal the exact" in p["message"] for p in payload["problems"])


def test_frozen_loader_pre_promotion(fresh_genesis: Path) -> None:
    members, layout = frozen_candidate(fresh_genesis)
    assert layout == "pre-promotion"
    assert members == frozen_candidate()[0]
    assert json.loads(members["state.json"])["attestations"] == {"genesis": {}}


@pytest.mark.parametrize("helper,args", [("envelope.mjs", []), ("rebind.mjs", ["candidate"])])
def test_synthetic_helpers_refuse_real_repository_and_alias(
    tmp_path: Path,
    helper: str,
    args: list[str],
) -> None:
    alias = tmp_path / "not-an-isolated-copy"
    alias.symlink_to(REPOSITORY_ROOT, target_is_directory=True)
    for root in [REPOSITORY_ROOT, alias]:
        result = subprocess.run(
            ["node", str(TEST_ENVELOPE.with_name(helper)), str(root), *args],
            capture_output=True,
            text=True,
        )
        assert result.returncode != 0 and not result.stdout
        assert "isolated" in result.stderr or "temporary test repository" in result.stderr


@pytest.mark.parametrize("attested", [False, True])
def test_frozen_loader_promoted_lifecycle(fresh_genesis: Path, attested: bool) -> None:
    root = fresh_genesis
    before, _ = frozen_candidate(root)
    base = git(root, "rev-parse", "HEAD")
    envelope = subprocess.run(
        ["node", str(TEST_ENVELOPE), str(root), base],
        check=True,
        capture_output=True,
        text=True,
    ).stdout
    promote_preparation_fixture(root)
    if attested:
        write_state(root, json.loads(envelope), REGISTRY_PATH)
    original = {path: (root / path).read_bytes() for path in PROMOTION_MEMBERS.values()}
    recovered, layout = frozen_candidate(root)
    assert layout == ("attested-activation-base" if attested else "promoted-unattested")
    assert recovered == before
    # The same TEST envelope can be constructed after promotion. Freshness runs
    # only in the helper's disposable base checkout, not a production fallback.
    rebuilt = subprocess.run(
        ["node", str(TEST_ENVELOPE), str(root), base],
        check=True,
        capture_output=True,
        text=True,
    )
    assert rebuilt.stdout == envelope
    assert {path: (root / path).read_bytes() for path in original} == original
    for name in PROMOTION_MEMBERS:
        assert not (root / "tests/fixtures/governance/candidate" / name).exists()
    hydrated = subprocess.run(
        ["node", str(TEST_ENVELOPE.with_name("objects.mjs")), str(root)],
        check=True,
        capture_output=True,
        text=True,
    )
    assert json.loads(hydrated.stdout)["exactHistoricalObjects"] > 0


@pytest.mark.parametrize(
    "case",
    [
        "partial-candidate",
        "surviving-one",
        "surviving-all",
        "surviving-unreadable",
        "missing-canonical",
        "not-unattested",
        "consumers-mismatch",
        "manifest-mismatch",
        "unrecoverable-base",
        "missing-base",
        "state-delta",
        "freeze-mismatch",
        "missing-completion",
        "symlink",
    ],
)
def test_frozen_loader_refuses_ambiguous_or_changed_layout(fresh_genesis: Path, case: str) -> None:
    root = fresh_genesis
    members, _ = frozen_candidate(root)
    candidate = root / "tests/fixtures/governance/candidate"
    attested_cases = {
        "consumers-mismatch",
        "manifest-mismatch",
        "unrecoverable-base",
        "missing-base",
        "state-delta",
        "freeze-mismatch",
        "missing-completion",
    }
    envelope = None
    if case in attested_cases:
        envelope = json.loads(
            subprocess.run(
                ["node", str(TEST_ENVELOPE), str(root), git(root, "rev-parse", "HEAD")],
                check=True,
                capture_output=True,
                text=True,
            ).stdout
        )
    if case == "partial-candidate":
        (candidate / "state.json").unlink()
    else:
        promote_preparation_fixture(root)
        if envelope is not None:
            write_state(root, envelope, REGISTRY_PATH)
        if case.startswith("surviving-"):
            for name in members if case == "surviving-all" else ["state.json"]:
                (candidate / name).write_bytes(members[name])
        elif case == "missing-canonical":
            (root / "governance/consumers.json").unlink()
        elif case == "not-unattested":
            state = registry(root)
            state["attestations"] = {"genesis": {}, "genesisCompletion": {}}
            write_state(root, state, REGISTRY_PATH)
        elif case in {"consumers-mismatch", "manifest-mismatch"}:
            path = (
                "governance/consumers.json"
                if case == "consumers-mismatch"
                else "governance/genesis-source-manifest.json"
            )
            value = load_state(root, path)
            value["rows"].pop()
            write_state(root, value, path)
        elif case == "symlink":
            linked_path = root / "governance/consumers.json"
            linked_path.unlink()
            linked_path.symlink_to(root / "governance/genesis-source-manifest.json")
        else:
            assert envelope is not None
            if case == "unrecoverable-base":
                envelope["attestations"]["genesis"]["activationBaseCommit"] = POST_BRIDGE_SOURCE
            elif case == "missing-base":
                del envelope["attestations"]["genesis"]["activationBaseCommit"]
            elif case == "state-delta":
                envelope["questions"][0]["severity"] = "medium"
            elif case == "freeze-mismatch":
                envelope["attestations"]["genesis"]["candidateFreezeIdentity"]["bundleSha256"] = (
                    "0" * 64
                )
            else:
                del envelope["attestations"]["genesisCompletion"]
            # A matching outer hash cannot legalize a different recovery source,
            # freeze, or primitive delta. Refuse the binding, not a stale digest.
            rehash_outer(envelope)
            write_state(root, envelope, REGISTRY_PATH)
    before = subprocess.run(
        ["git", "diff", "--binary", "HEAD"],
        cwd=root,
        check=True,
        capture_output=True,
    ).stdout
    original_mode = candidate.stat().st_mode
    try:
        if case == "surviving-unreadable":
            candidate.chmod(0)
        refused = subprocess.run(
            ["node", str(FROZEN_LOADER), str(root)],
            capture_output=True,
            text=True,
        )
    finally:
        if case == "surviving-unreadable":
            candidate.chmod(original_mode)
    assert refused.returncode == 1 and not refused.stdout
    assert "ENOENT" not in refused.stderr
    expected = {
        "consumers-mismatch": "promoted consumers differ",
        "manifest-mismatch": "promoted manifest differs",
        "freeze-mismatch": "attested freeze identity differs",
        "state-delta": "changed outside the two task-8.7 envelopes",
        "unrecoverable-base": "missing or non-regular immutable member",
    }.get(case)
    if expected:
        assert expected in refused.stderr
    assert (
        subprocess.run(
            ["git", "diff", "--binary", "HEAD"],
            cwd=root,
            check=True,
            capture_output=True,
        ).stdout
        == before
    )


@pytest.mark.parametrize("planning_count", [1, 5], ids=["design-migrated", "all-five-migrated"])
def test_isolated_genesis_uses_frozen_planning_after_pointer_migration(
    fresh_genesis: Path,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    planning_count: int,
) -> None:
    root = fresh_genesis
    frozen, layout = frozen_candidate(root)
    assert layout == "pre-promotion"
    checkpoint, rows = frozen_preparation_sources(root, json.loads(frozen["source-manifest.json"]))
    # Regression expectation only: selection above is manifest-derived.
    assert checkpoint == CURRENT_PLANNING_CHECKPOINT
    binding = preparation_binding(root)
    promote_preparation_fixture(root)
    add_preparation_markers(root)
    prepared = run_preparation(root, binding)
    assert prepared["ok"], prepared
    checked = run_preparation(root, binding, write=False)
    assert checked["ok"] and checked["wrote"] == [], checked
    assert frozen_candidate(root) == (frozen, "promoted-unattested")
    assert registry(root)["attestations"] == {"genesis": {}}
    for name in PROMOTION_MEMBERS:
        assert not (root / "tests/fixtures/governance/candidate" / name).exists()

    design = "openspec/changes/governance-state-substrate/design.md"
    paths = [design, *sorted(PREPARATION_PLANNING_PATHS - {design})][:planning_count]
    for path in paths:
        paragraphs = (root / path).read_text().split("\n\n")
        # Representative task-8.4 migration: replace a live status paragraph
        # with a canonical pointer, preserving task metadata and other prose.
        index = next(i for i, text in enumerate(paragraphs) if "PR #124" in text)
        paragraphs[index] = (
            "Current governance state: consult `governance/state.json` / the canonical query."
        )
        (root / path).write_text("\n\n".join(paragraphs))
    migrated = {path: (root / path).read_bytes() for path in paths}
    assert all(
        hashlib.sha256(migrated[row["path"]]).hexdigest() != row["contentSha256"]
        for row in rows
        if row["path"] in migrated
    )
    with monkeypatch.context() as patch:
        patch.setattr(sys.modules[__name__], "REPOSITORY_ROOT", root)
        reconstructed = isolated_genesis(tmp_path, "after-planning-migration")
    assert git(reconstructed, "rev-parse", "HEAD^") == checkpoint
    assert frozen_candidate(reconstructed) == (frozen, "pre-promotion")
    assert not (reconstructed / "governance").exists()
    for row in rows:
        assert (
            hashlib.sha256((reconstructed / row["path"]).read_bytes()).hexdigest()
            == row["contentSha256"]
        )
    # Current test code is overlaid; every planning/seam path stays historical.
    assert (reconstructed / "tests/test_governance_state.py").read_bytes() == (
        root / "tests/test_governance_state.py"
    ).read_bytes()
    assert {path: (root / path).read_bytes() for path in paths} == migrated
    assert frozen_candidate(root) == (frozen, "promoted-unattested")


@pytest.mark.parametrize(
    "case,diagnostic",
    [
        ("missing", "exactly five rows"),
        ("extra", "exactly five rows"),
        ("dropped-preparation", "exactly five rows"),
        ("mixed-revision", "one common revision"),
        ("duplicate-path", "five distinct planning paths"),
        ("unexpected-path", "five distinct planning paths"),
        ("missing-commit", None),
        ("unreachable-commit", None),
        ("missing-blob", "regular immutable blob"),
        ("executable-blob", "regular immutable blob"),
        ("symlink-blob", "regular immutable blob"),
        ("blob-oid", "blob OID differs"),
        ("hash", "content SHA-256 differs"),
    ],
)
def test_isolated_genesis_refuses_malformed_frozen_preparation(
    fresh_genesis: Path,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    case: str,
    diagnostic: str | None,
) -> None:
    root = fresh_genesis
    frozen, _ = frozen_candidate(root)
    manifest = json.loads(frozen["source-manifest.json"])
    checkpoint, rows = frozen_preparation_sources(root, manifest)
    if case == "missing":
        manifest["planningSources"].remove(rows[0])
    elif case == "extra":
        manifest["planningSources"].append(dict(rows[0]))
    elif case == "dropped-preparation":
        manifest["planningSources"] = [r for r in manifest["planningSources"] if r not in rows]
    elif case == "mixed-revision":
        rows[0]["revision"] = git(root, "rev-parse", "HEAD")
    elif case == "duplicate-path":
        rows[0]["path"] = rows[1]["path"]
    elif case == "unexpected-path":
        rows[0]["path"] = "tests/README.md"
    elif case in ["missing-commit", "unreachable-commit"]:
        revision = "0" * 40
        if case == "unreachable-commit":
            # Existing immutable objects with correct bytes, but no ancestry.
            revision = git(
                root, "commit-tree", checkpoint + "^{tree}", "-m", "TEST unreachable preparation"
            )
            assert git(root, "cat-file", "-t", revision) == "commit"
        for row in rows:
            row["revision"] = revision
    elif case in ["missing-blob", "executable-blob", "symlink-blob"]:
        path = root / rows[0]["path"]
        if case == "executable-blob":
            path.chmod(0o755)
        else:
            path.unlink()
            if case == "symlink-blob":
                path.symlink_to("README.md")
        git(root, "add", "--", rows[0]["path"])
        git(root, "commit", "-qm", "TEST non-regular planning source")
        for row in rows:
            row["revision"] = git(root, "rev-parse", "HEAD")
    elif case == "blob-oid":
        rows[0]["blobOid"] = "0" * 40
    else:
        rows[0]["contentSha256"] = "0" * 64

    # Unlike live migration edits, drift in the frozen manifest must prevent
    # constructing the counterfactual fixture. Exercise the real call site.
    promote_preparation_fixture(root)
    write_state(root, manifest, "governance/genesis-source-manifest.json")
    with monkeypatch.context() as patch:
        patch.setattr(sys.modules[__name__], "REPOSITORY_ROOT", root)
        if diagnostic is None:
            with pytest.raises(subprocess.CalledProcessError) as failure:
                isolated_genesis(tmp_path, "invalid-planning")
            command = failure.value.cmd
            assert ("cat-file" if case == "missing-commit" else "merge-base") in command
        else:
            with pytest.raises(AssertionError, match=diagnostic):
                isolated_genesis(tmp_path, "invalid-planning")


@pytest.mark.parametrize("attested", [False, True])
def test_promoted_layout_executes_genesis_tests_without_candidate_enoent(
    fresh_genesis: Path,
    attested: bool,
) -> None:
    """Actual 8.2 deletion + 8.3 preparation; run test bodies, not just hydration."""
    root = fresh_genesis
    binding = preparation_binding(root)
    envelope = subprocess.run(
        ["node", str(TEST_ENVELOPE), str(root), binding["activationBaseCommit"]],
        check=True,
        capture_output=True,
        text=True,
    ).stdout
    promote_preparation_fixture(root)
    add_preparation_markers(root)
    assert run_preparation(root, binding)["ok"]
    assert run_preparation(root, binding, write=False)["ok"]
    if attested:
        write_state(root, json.loads(envelope), REGISTRY_PATH)
    # Commit the simulated seam so the child cannot accidentally depend on a
    # pre-promotion HEAD (the old uncommitted-only setup masked that boundary).
    git(root, "add", "-A")
    git(root, "commit", "-qm", "isolated TEST promoted layout, no owner attestation")
    assert (root / REGISTRY_PATH).is_file()
    if not attested:
        assert registry(root)["attestations"] == {"genesis": {}}
    promoted_before = {path: (root / path).read_bytes() for path in PROMOTION_MEMBERS.values()}
    for name in PROMOTION_MEMBERS:
        assert not (root / "tests/fixtures/governance/candidate" / name).exists()
    selection = [
        "test_pr2_completion_boundary_has_no_canonical_registry",
        "test_pr3_consumer_scope_matches_real_inventory_and_task_metadata",
        "test_ex_g31_genesis_terminal_records_survive_pairwise_continuation",
        "test_adv_g90_real_candidate_is_unattested_and_not_canonical_authority",
        "test_ex_g16_g17_g19_g23_g24_g30_real_seed_with_test_envelopes",
        "test_pr3_consumer_scope_complete_discovery_uses_production_inventory_validator",
        "test_pr3_retained_knowledge_selector_uses_only_frozen_row_marker",
        "test_preparation_parity_with_equivalent_normal_test_attested_state",
        "test_adv_g69_to_g74_unchanged_candidate_cannot_hide_base_drift",
    ]
    result = subprocess.run(
        [
            sys.executable,
            "-m",
            "pytest",
            "-q",
            "--tb=short",
            *["tests/test_governance_state.py::" + name for name in selection],
            "tests/test_governance_acceptance_audit.py",
        ],
        cwd=root,
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert "passed" in result.stdout and "ENOENT" not in result.stdout + result.stderr
    assert {path: (root / path).read_bytes() for path in promoted_before} == promoted_before
    for name in PROMOTION_MEMBERS:
        assert not (root / "tests/fixtures/governance/candidate" / name).exists()


def add_preparation_markers(root: Path) -> None:
    for name, regions in {
        "docs/decisions/INDEX.md": ["decision-lifecycle"],
        "docs/architecture/unresolved-decisions.md": ["question-summary", "resolution-banners"],
    }.items():
        path = root / name
        path.write_text(
            path.read_text()
            + "\n"
            + "\n".join(BEGIN.format(region) + "\n" + END.format(region) for region in regions)
            + "\n"
        )


def run_preparation(
    root: Path,
    binding: dict[str, str],
    *,
    write: bool = True,
    subject: Path = REPOSITORY_ROOT,
    model_only: bool = False,
) -> dict[str, Any]:
    module = "governance/genesis/freshness.mjs" if model_only else "render-governance-state.mjs"
    function = "evaluateProjectionPreparation" if model_only else "prepareGovernanceProjections"
    script = (
        f"import {{{function}}} from {json.dumps((subject / 'scripts' / module).as_uri())};"
        "let raw='';for await(const chunk of process.stdin)raw+=chunk;"
        f"console.log(JSON.stringify({function}(JSON.parse(raw))))"
    )
    options: dict[str, Any] = {"root": str(root), **binding}
    if not model_only:
        options["write"] = write
    result = subprocess.run(
        ["node", "--input-type=module", "-e", script],
        input=json.dumps(options),
        capture_output=True,
        text=True,
        check=True,
    )
    return cast(dict[str, Any], json.loads(result.stdout))


def test_preparation_parity_with_equivalent_normal_test_attested_state(fresh_genesis: Path) -> None:
    root = fresh_genesis
    frozen, _ = frozen_candidate(root)
    binding = preparation_binding(root)
    test_state = install_test_genesis(root, binding["activationBaseCommit"])
    initialize_test_activation_regions(root, test_state)
    initial_targets = target_bytes(root)
    normal = run_renderer(root, "write")
    assert normal.returncode == 0, normal.stderr
    expected = target_bytes(root)
    # Restore identical target inputs and the exact RAW seed in the already
    # promoted isolated subject; never resurrect candidate source copies.
    for path, value in initial_targets.items():
        (root / path).write_bytes(value)
    (root / "governance/STATE.md").unlink()
    (root / REGISTRY_PATH).write_bytes(frozen["state.json"])
    assert frozen_candidate(root) == (frozen, "promoted-unattested")
    raw = registry(root)
    assert {**raw, "attestations": test_state["attestations"]} == test_state
    assert raw["attestations"] == {"genesis": {}}
    # Full current and ordinary rendering remain refused before owner attestation.
    assert run_checker(root, REGISTRY_PATH)[0].returncode == 1
    assert run_renderer(root, "write").returncode == 1
    prepared = run_preparation(root, binding)
    assert prepared["ok"], prepared
    assert prepared["phase"] == "pre-attestation-projection-preparation"
    assert prepared["freshness"]["activationBaseCommit"] == binding["activationBaseCommit"]
    assert (
        prepared["freshness"]["activationFreshnessDigest"] == binding["activationFreshnessDigest"]
    )
    assert target_bytes(root) == expected
    assert run_preparation(root, binding, write=False)["ok"]
    assert target_bytes(root) == expected
    assert registry(root) == raw
    model = run_preparation(root, binding, model_only=True)
    assert model["derived"]["questions"]["U4"]["resolved"] is False
    assert model["derived"]["gates"]["runner/GATE-U4"]["satisfied"] is False
    assert model["derived"]["readiness"]["runner/L9"]["state"] == "NotReady"
    # Test-only envelopes remain inadmissible to preparation, including after rendering.
    write_state(root, test_state, REGISTRY_PATH)
    refused = run_preparation(root, binding)
    assert not refused["ok"] and refused["wrote"] == []


def test_preparation_inputs_are_bound_copies_not_mutable_rereads(fresh_genesis: Path) -> None:
    root = fresh_genesis
    binding = preparation_binding(root)
    promote_preparation_fixture(root)
    add_preparation_markers(root)
    script = """
import fs from 'node:fs'
import {resolve} from 'node:path'
import {evaluateProjectionPreparation} from './scripts/governance/genesis/freshness.mjs'
import {readProjectionPreparationSnapshot} from './scripts/governance/genesis/observations.mjs'
import {projectionPreparationLayoutIdentity} from './scripts/governance/model/index.mjs'
let raw='';for await(const chunk of process.stdin)raw+=chunk
const options=JSON.parse(raw), result=evaluateProjectionPreparation(options)
if(!result.ok)throw new Error(JSON.stringify(result.problems))
const observe=()=>projectionPreparationLayoutIdentity(
  readProjectionPreparationSnapshot(options.root,result.preparationRoots))
const before=observe(), target='docs/decisions/INDEX.md'
const original=Buffer.from(result.preparationInput(target).bytes)
const escaped=result.preparationInput(target).bytes
escaped.fill(0) // The caller cannot mutate the retained observation.
fs.appendFileSync(resolve(options.root,target),'\\nExternal edit after proof\\n')
console.log(JSON.stringify({
  stable:before===result.preparationLayoutIdentity,
  detectsChange:observe()!==before,
  captured:Buffer.from(result.preparationInput(target).bytes).equals(original),
  identity:result.preparationLayoutIdentity,
}))
"""
    result = subprocess.run(
        ["node", "--input-type=module", "-e", script],
        cwd=REPOSITORY_ROOT,
        input=json.dumps({"root": str(root), **binding}),
        capture_output=True,
        text=True,
        check=True,
    )
    payload = json.loads(result.stdout)
    assert payload["stable"] and payload["detectsChange"] and payload["captured"], payload
    assert re.fullmatch(r"[0-9a-f]{64}", payload["identity"])
    assert not (root / "governance/STATE.md").exists()


@pytest.mark.parametrize("existing_state", [False, True])
@pytest.mark.parametrize(
    "failure", ["read-only", "stage", "publish-second", "publish-third", "cleanup"]
)
def test_preparation_io_failure_restores_all_targets(
    fresh_genesis: Path, existing_state: bool, failure: str
) -> None:
    root = fresh_genesis
    binding = preparation_binding(root)
    promote_preparation_fixture(root)
    add_preparation_markers(root)
    if existing_state:
        (root / "governance/STATE.md").write_bytes(b"Prior projection bytes.\n")
        (root / "governance/STATE.md").chmod(0o640)
    index = root / "docs/decisions/INDEX.md"
    if failure == "read-only":
        index.chmod(0o444)
    before = target_bytes(root)
    modes = {path: (root / path).stat().st_mode for path in before}
    # Inject real filesystem failures, not a replacement validator/renderer.
    # A partial staging write simulates ENOSPC; a late rename failure occurs
    # after earlier projections have actually been published.
    script = """
import fs from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import {basename} from 'node:path'
let raw=''; for await (const chunk of process.stdin) raw+=chunk
const {failure, ...options}=JSON.parse(raw)
let injected=false, published=0, staged=0
const write=fs.writeFileSync, rename=fs.renameSync, remove=fs.rmSync
fs.writeFileSync=(path, value, ...args)=>{
  if(basename(String(path))==='prepared' && ++staged===2 && failure==='stage'){
    injected=true
    write(path, 'partial staging bytes', ...args)
    throw Object.assign(new Error('injected partial staging write'), {code:'ENOSPC'})
  }
  return write(path,value,...args)
}
fs.renameSync=(source,target)=>{
  if(basename(String(source))==='prepared'){
    const failAt=failure==='publish-second'?2:failure==='publish-third'?3:0
    if(published+1===failAt && !injected){
      injected=true
      throw Object.assign(new Error('injected late publish failure'), {code:'EACCES'})
    }
    const result=rename(source,target); published++; return result
  }
  return rename(source,target)
}
fs.rmSync=(path,...args)=>{
  // Remove a backup first, then fail: rollback must not depend solely on a
  // backup that cleanup may already have deleted.
  const result=remove(path,...args)
  if(failure==='cleanup' && !injected){
    injected=true
    throw Object.assign(new Error('injected late cleanup failure'), {code:'EIO'})
  }
  return result
}
syncBuiltinESMExports()
const {prepareGovernanceProjections}=await import(MODULE)
const result=prepareGovernanceProjections(options)
console.log(JSON.stringify({result,injected,published}))
""".replace("MODULE", json.dumps(RENDERER.as_uri()))
    process = subprocess.run(
        ["node", "--input-type=module", "-e", script],
        input=json.dumps({"root": str(root), "write": True, "failure": failure, **binding}),
        capture_output=True,
        text=True,
    )
    try:
        # Check restoration even if the entry point threw instead of refusing.
        assert target_bytes(root) == before
        assert {path: (root / path).stat().st_mode for path in before} == modes
        assert not list(root.rglob(".governance-projection-*"))
        assert process.returncode == 0, process.stderr
        payload = json.loads(process.stdout)
        result = payload["result"]
        assert result["ok"] is False and result["wrote"] == [], result
        assert any(p["code"] == "ADV-G36" for p in result["problems"]), result
        if failure != "read-only":
            assert payload["injected"] is True
            assert (
                payload["published"]
                == {"stage": 0, "publish-second": 1, "publish-third": 2, "cleanup": 3}[failure]
            )
    finally:
        index.chmod(0o644)
    # A failed attempt leaves no damaged bytes or stale transaction artifacts;
    # the same bound invocation can prepare and subsequently check normally.
    assert run_preparation(root, binding)["ok"]
    assert run_preparation(root, binding, write=False)["ok"]


@pytest.mark.parametrize(
    "case",
    [
        "promoted-state",
        "promoted-manifest",
        "promoted-inventory",
        "resurrected-candidate",
        "target-bytes",
        "missing-member",
        "mode",
        "directory-mode",
        "target-layout",
        "new-adr",
        "archive-bytes",
        "ignored-extra",
        "after-staging",
        "staged-bytes",
        "staged-mode",
        "staged-extra",
    ],
)
def test_preparation_snapshot_application_fence(
    fresh_genesis: Path, tmp_path: Path, case: str
) -> None:
    root = fresh_genesis
    binding = preparation_binding(root)
    promote_preparation_fixture(root)
    add_preparation_markers(root)
    before = target_bytes(root)
    index = "docs/decisions/INDEX.md"
    if case.startswith("promoted-") or case == "after-staging":
        path = {
            "promoted-state": REGISTRY_PATH,
            "promoted-manifest": "governance/genesis-source-manifest.json",
            "promoted-inventory": "governance/consumers.json",
            "after-staging": REGISTRY_PATH,
        }[case]
        mutation = f"faultFs.appendFileSync(resolve(root, {json.dumps(path)}), '\\n')"
    elif case == "resurrected-candidate":
        mutation = (
            "faultFs.copyFileSync(resolve(root, 'governance/state.json'),"
            "resolve(root, 'tests/fixtures/governance/candidate/state.json'))"
        )
    elif case == "target-bytes":
        # This also removes the markers. A mutable input reread would fail with
        # ADV-G22 before reaching the layout fence, rather than render the
        # captured valid inputs then refuse ADV-G76 with zero publications.
        mutation = f"faultFs.writeFileSync(resolve(root, {json.dumps(index)}), 'External edit\\n')"
        before[index] = b"External edit\n"
    elif case == "missing-member":
        mutation = "faultFs.unlinkSync(resolve(root, 'governance/consumers.json'))"
    elif case == "mode":
        mutation = (
            f"faultFs.chmodSync(resolve(root, {json.dumps(index)}),"
            f" (faultFs.statSync(resolve(root, {json.dumps(index)})).mode & 0o777) ^ 0o040)"
        )
    elif case == "directory-mode":
        mutation = "faultFs.chmodSync(resolve(root, 'docs/decisions'), 0o700)"
    elif case == "target-layout":
        mutation = "faultFs.mkdirSync(resolve(root, 'governance/STATE.md'))"
    elif case == "new-adr":
        mutation = (
            "faultFs.writeFileSync(resolve(root, 'docs/decisions/ADR-9999-race.md'), '# New\\n')"
        )
    elif case == "archive-bytes":
        row = next(row for row in registry(root)["landings"] if row["id"] == "runner/L4")
        path = (
            row["delivery"]["completion"]["evidence"]["archivedOpenSpec"]["archiveRoot"]
            + "/proposal.md"
        )
        mutation = f"faultFs.appendFileSync(resolve(root, {json.dumps(path)}), '\\n')"
    elif case.startswith("staged-"):
        mutation = {
            "staged-bytes": "faultFs.appendFileSync(staged[0].prepared, 'tampered')",
            "staged-mode": "faultFs.chmodSync(staged[0].prepared, staged[0].mode ^ 0o040)",
            "staged-extra": "faultFs.writeFileSync(staged[0].backup, 'unexpected')",
        }[case]
    else:
        # Git ignores .evidence; relevant promotion roots must still include it.
        mutation = (
            "faultFs.mkdirSync(resolve(root, 'governance/.evidence'));"
            "faultFs.writeFileSync(resolve(root, 'governance/.evidence/unexpected'), 'extra')"
        )
    hook = (
        "    fencePreparationLayout(\n      root,\n      evaluation,"
        if case == "after-staging" or case.startswith("staged-")
        else "  const problems = []\n  let rendered\n  const read = (target) => {"
    )
    # Existing isolated-subject convention: insert one interleaving after real
    # proof/derivation, without replacing a validator or adding production hooks.
    # Keep an independently observed replacement counter in the test process.
    subject = mutant_subject(
        tmp_path,
        [
            (
                "render-governance-state.mjs",
                "import { dirname, relative, resolve } from 'node:path'",
                "import * as faultFs from 'node:fs'\n"
                "import { dirname, relative, resolve } from 'node:path'",
            ),
            ("render-governance-state.mjs", hook, mutation + "\n" + hook),
        ],
    )
    script = """
import fs from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
let publications=0
const rename=fs.renameSync
fs.renameSync=(source,target)=>{publications++;return rename(source,target)}
syncBuiltinESMExports()
const {prepareGovernanceProjections}=await import(MODULE)
let raw=''; for await(const chunk of process.stdin) raw+=chunk
const result=prepareGovernanceProjections(JSON.parse(raw))
console.log(JSON.stringify({result,publications}))
""".replace("MODULE", json.dumps((subject / "scripts/render-governance-state.mjs").as_uri()))
    invocation = subprocess.run(
        ["node", "--input-type=module", "-e", script],
        input=json.dumps({"root": str(root), "write": True, **binding}),
        text=True,
        capture_output=True,
        check=True,
    )
    payload = json.loads(invocation.stdout)
    assert payload["publications"] == 0, payload
    assert payload["result"]["ok"] is False and payload["result"]["wrote"] == [], payload
    assert any(p["code"] == "ADV-G76" for p in payload["result"]["problems"]), payload
    # Retain the external actor's edit, but never apply the stale render plan.
    actual = {path: (root / path).read_bytes() for path in before}
    assert actual == before
    state_target = root / "governance/STATE.md"
    assert state_target.is_dir() if case == "target-layout" else not state_target.exists()
    assert not list(root.rglob(".governance-projection-*"))


@pytest.mark.parametrize(
    "case",
    [
        "missing-base",
        "unknown-base",
        "wrong-bundle",
        "wrong-freshness",
        "unknown-field",
        "state-bytes",
        "manifest-bytes",
        "inventory-bytes",
        "missing-member",
        "surviving-source",
        "test-envelope",
        "adr-bytes",
        "adr-enumeration",
        "archive-bytes",
        "unregistered-marker",
        "same-bundle-other-base",
        "prior-registry",
    ],
)
def test_preparation_hostile_inputs_refuse_without_writes(fresh_genesis: Path, case: str) -> None:
    root = fresh_genesis
    binding = preparation_binding(root)
    if case in {"same-bundle-other-base", "prior-registry"}:
        if case == "prior-registry":
            (root / "governance").mkdir()
            path = root / REGISTRY_PATH
            path.write_text("{}\n")
            git(root, "add", "-A")
            git(root, "commit", "-qm", "HOSTILE prior registry")
            path.unlink()
        git(root, "add", "-A")
        git(root, "commit", "--allow-empty", "-qm", "different explicit base")
        binding["activationBaseCommit"] = git(root, "rev-parse", "HEAD")
    promote_preparation_fixture(root)
    add_preparation_markers(root)
    if case == "missing-base":
        binding.pop("activationBaseCommit")
    elif case == "unknown-base":
        binding["activationBaseCommit"] = "0" * 40
    elif case == "wrong-bundle":
        binding["candidateBundleSha256"] = "0" * 64
    elif case == "wrong-freshness":
        binding["activationFreshnessDigest"] = "0" * 64
    elif case == "unknown-field":
        binding["ignore"] = "ADV-G90"
    elif case in {"state-bytes", "manifest-bytes", "inventory-bytes"}:
        name = {
            "state-bytes": "state.json",
            "manifest-bytes": "source-manifest.json",
            "inventory-bytes": "consumers.json",
        }[case]
        path = root / PROMOTION_MEMBERS[name]
        path.write_bytes(path.read_bytes() + b"\n")
    elif case == "missing-member":
        (root / "governance/consumers.json").unlink()
    elif case == "surviving-source":
        shutil.copyfile(
            root / REGISTRY_PATH, root / "tests/fixtures/governance/candidate/state.json"
        )
    elif case == "test-envelope":
        state = registry(root)
        state["attestations"]["genesis"] = {"actor": "fixture:never-owner"}
        write_state(root, state, REGISTRY_PATH)
    elif case == "adr-bytes":
        path = root / registry(root)["adrs"][0]["path"]
        path.write_text(path.read_text() + "\nHOSTILE changed ADR bytes\n")
    elif case == "adr-enumeration":
        (root / "docs/decisions/ADR-9999-unreviewed.md").write_text("# Unreviewed\n")
    elif case == "archive-bytes":
        row = next(row for row in registry(root)["landings"] if row["id"] == "runner/L4")
        path = (
            root
            / row["delivery"]["completion"]["evidence"]["archivedOpenSpec"]["archiveRoot"]
            / "proposal.md"
        )
        path.write_text(path.read_text() + "\nHOSTILE archive drift\n")
    elif case == "unregistered-marker":
        path = root / "docs/decisions/INDEX.md"
        path.write_text(path.read_text() + "\n" + BEGIN.format("unregistered") + "\n")
    before = target_bytes(root)
    payload = run_preparation(root, binding)
    assert payload["ok"] is False and payload["wrote"] == [], payload
    assert target_bytes(root) == before
    if case != "unregistered-marker":
        model = run_preparation(root, binding, model_only=True)
        assert not model["ok"] and "derived" not in model, model


def test_preparation_normal_raw_diagnostics_identical_to_pre_correction(
    temporal_candidate: Path,
    fresh_genesis: Path,
    tmp_path: Path,
) -> None:
    # 1. Pre-Tier-2 historical baseline parity against PREPARATION_BASELINE (1b0f3d98):
    # adding --prepare did not alter normal raw-candidate refusal diagnostics.
    historical_root = temporal_candidate
    baseline = tmp_path / "baseline"
    subprocess.run(
        [
            "git",
            "clone",
            "--quiet",
            "--shared",
            "--no-checkout",
            str(REPOSITORY_ROOT),
            str(baseline),
        ],
        check=True,
    )
    git(baseline, "checkout", "--quiet", "--detach", PREPARATION_BASELINE)
    state_path = "tests/fixtures/governance/candidate/state.json"
    before_historical = target_bytes(historical_root)
    for script, args in [
        ("check-governance-state.mjs", ["--json"]),
        ("render-governance-state.mjs", ["--check"]),
        ("render-governance-state.mjs", ["--write"]),
    ]:
        results = [
            subprocess.run(
                [
                    "node",
                    str(subject / "scripts" / script),
                    "--root",
                    str(historical_root),
                    "--state",
                    state_path,
                    *args,
                ],
                capture_output=True,
                text=True,
            )
            for subject in [baseline, REPOSITORY_ROOT]
        ]
        assert results[0].returncode == results[1].returncode == 1
        assert results[0].stdout == results[1].stdout
        assert results[0].stderr == results[1].stderr
        assert "ADV-G90" in results[1].stdout + results[1].stderr
        assert "ADV-G51" in results[1].stdout + results[1].stderr
    assert target_bytes(historical_root) == before_historical

    # 2. Refreshed current raw candidate (28 ADRs / 231 rows) still refuses with
    # the exact 13 unattested genesis diagnostics (6 ADV-G90 + 7 ADV-G51), zero
    # derived output, and zero target writes.
    current_root = fresh_genesis
    before_current = target_bytes(current_root)
    check_run = subprocess.run(
        [
            "node",
            str(REPOSITORY_ROOT / "scripts/check-governance-state.mjs"),
            "--root",
            str(current_root),
            "--state",
            state_path,
            "--json",
        ],
        capture_output=True,
        text=True,
    )
    assert check_run.returncode == 1
    check_payload = json.loads(check_run.stdout)
    assert check_payload["ok"] is False and "derived" not in check_payload
    assert Counter(p["code"] for p in check_payload["problems"]) == {
        "ADV-G90": 6,
        "ADV-G51": 7,
    }, check_payload["problems"]
    for args in [["--check"], ["--write"]]:
        render_run = subprocess.run(
            [
                "node",
                str(REPOSITORY_ROOT / "scripts/render-governance-state.mjs"),
                "--root",
                str(current_root),
                "--state",
                state_path,
                *args,
            ],
            capture_output=True,
            text=True,
        )
        assert render_run.returncode == 1 and not render_run.stdout
        assert "13 refusal(s)" in render_run.stderr
        assert "ADV-G90" in render_run.stderr and "ADV-G51" in render_run.stderr
    assert target_bytes(current_root) == before_current


@pytest.mark.parametrize(
    "case,code",
    [
        ("primitive", "ADV-G69"),
        ("relationship", "ADV-G69"),
        ("evidence", "ADV-G73"),
        ("consumer", "ADV-G71"),
    ],
)
def test_preparation_recomputes_each_freshness_class(
    fresh_genesis: Path,
    case: str,
    code: str,
) -> None:
    root = fresh_genesis
    binding = preparation_binding(root)
    adr = root / "docs/decisions/ADR-0020-place-runner-control-by-workload-class.md"
    if case == "primitive":
        adr.write_text(adr.read_text().replace("**Status:** Proposed", "**Status:** Accepted", 1))
    elif case == "relationship":
        adr.write_text(adr.read_text().replace("U4", "U3").replace("#u4", "#u3"))
    elif case == "evidence":
        path = root / "openspec/changes/governance-state-substrate/proposal.md"
        path.write_text(path.read_text() + "\nSource drift.\n")
    else:
        (root / "unregistered-consumer.yaml").write_text(
            "current_decisions: ADR-0001 through ADR-0022 are Accepted\n"
        )
    git(root, "add", "-A")
    git(root, "commit", "-qm", "HOSTILE changed base proof class")
    binding["activationBaseCommit"] = git(root, "rev-parse", "HEAD")
    promote_preparation_fixture(root)
    model = run_preparation(root, binding, model_only=True)
    assert not model["ok"] and "derived" not in model, model
    assert code in {problem["code"] for problem in model["problems"]}, model


@pytest.mark.parametrize("binding_kind", ["freshness", "promoted-bytes"])
def test_preparation_independent_binding_mutants_are_killed(
    fresh_genesis: Path,
    tmp_path: Path,
    binding_kind: str,
) -> None:
    root = fresh_genesis
    binding = preparation_binding(root)
    promote_preparation_fixture(root)
    add_preparation_markers(root)
    if binding_kind == "freshness":
        binding["activationFreshnessDigest"] = "0" * 64
        old = "if (freshness.activationFreshnessDigest !== activationFreshnessDigest)"
        new = "if (false) // MUTANT: omit exact-pair freshness digest comparison"
    else:
        path = root / REGISTRY_PATH
        path.write_bytes(path.read_bytes() + b"\n")
        old = "contentDigest(entry.bytes) !== contentDigest(frozen.bytes.get(path))"
        new = "false /* MUTANT: omit promoted-byte binding */"
    before = target_bytes(root)
    refused = run_preparation(root, binding)
    assert not refused["ok"] and refused["wrote"] == [], refused
    assert target_bytes(root) == before
    subject = mutant_subject(tmp_path, [("governance/model/validate.mjs", old, new)])
    bypass = run_preparation(root, binding, subject=subject)
    assert bypass["ok"] and bypass["wrote"], bypass


def test_preparation_cli_requires_explicit_complete_binding(fresh_genesis: Path) -> None:
    root = fresh_genesis
    binding = preparation_binding(root)
    promote_preparation_fixture(root)
    add_preparation_markers(root)
    arguments = [
        "--base",
        binding["activationBaseCommit"],
        "--bundle",
        binding["candidateBundleSha256"],
        "--freshness-digest",
        binding["activationFreshnessDigest"],
    ]
    command = ["node", str(RENDERER), "--root", str(root)]
    for args in [
        ["--write", *arguments],
        ["--prepare", "--write"],
        ["--prepare", "--write", *arguments, "--ignore-ADV-G90"],
        ["--prepare", "--write", *arguments, "--bundle", binding["candidateBundleSha256"]],
        ["--prepare", "--prepare", "--write", *arguments],
    ]:
        result = subprocess.run(command + args, capture_output=True, text=True)
        assert result.returncode != 0
        assert not (root / "governance/STATE.md").exists()
    for mode in ["--write", "--check"]:
        result = subprocess.run(
            [*command, "--prepare", mode, *arguments], capture_output=True, text=True
        )
        assert result.returncode == 0, result.stderr
        assert "Preparation only" in result.stdout


@pytest.mark.parametrize("member", ["state.json", "source-manifest.json"])
def test_preparation_structural_proof_refuses_rehashed_malformed_base(
    fresh_genesis: Path,
    member: str,
) -> None:
    root = fresh_genesis
    binding = preparation_binding(root)
    path = "tests/fixtures/governance/candidate/" + member
    value = load_state(root, path)
    value["unreviewed"] = "not a schema member"
    write_state(root, value, path)
    git(root, "add", "-A")
    git(root, "commit", "-qm", "HOSTILE malformed frozen candidate")
    binding["activationBaseCommit"] = git(root, "rev-parse", "HEAD")
    # Bind the actual hostile bytes, so rejection must come from validation,
    # not merely an old expected bundle digest.
    script = """
import fs from 'node:fs'
import {candidateFreezeIdentity,CANDIDATE_PATHS} from './scripts/governance/model/index.mjs'
const bytes=new Map(CANDIDATE_PATHS.map(p=>[p,fs.readFileSync(p)]))
console.log(candidateFreezeIdentity(bytes).bundleSha256)
"""
    binding["candidateBundleSha256"] = subprocess.run(
        ["node", "--input-type=module", "-e", script],
        cwd=root,
        text=True,
        capture_output=True,
        check=True,
    ).stdout.strip()
    promote_preparation_fixture(root)
    payload = run_preparation(root, binding, model_only=True)
    assert not payload["ok"] and "derived" not in payload, payload
    assert any("unreviewed" in p["path"] for p in payload["problems"]), payload


def test_preparation_missing_historical_observation_fails_closed(fresh_genesis: Path) -> None:
    root = fresh_genesis
    binding = preparation_binding(root)
    promote_preparation_fixture(root)
    # Inject an observation failure, without deleting shared Git objects or
    # replacing the production model with a test validator.
    script = """
import {prepareProjectionState} from './scripts/governance/model/index.mjs'
import {createGenesisReader,createCommitReader} from './scripts/governance/genesis/observations.mjs'
let raw='';for await(const chunk of process.stdin)raw+=chunk
const {root,binding}=JSON.parse(raw), read=createGenesisReader(root)
const result=prepareProjectionState(binding,{
  ...createCommitReader(root),
  hasCompleteHistory:()=>true,
  readSnapshot(revision){
    if(revision!==binding.activationBaseCommit)
      throw new Error('required historical object unavailable')
    return read(revision)
  }
})
console.log(JSON.stringify(result))
"""
    result = subprocess.run(
        ["node", "--input-type=module", "-e", script],
        cwd=REPOSITORY_ROOT,
        input=json.dumps({"root": str(root), "binding": binding}),
        text=True,
        capture_output=True,
        check=True,
    )
    payload = json.loads(result.stdout)
    assert not payload["ok"] and "derived" not in payload
    assert any(
        "required historical object unavailable" in p["message"] for p in payload["problems"]
    )


def test_preparation_shallow_history_cannot_prove_no_prior_registry(fresh_genesis: Path) -> None:
    root = fresh_genesis
    binding = preparation_binding(root)
    promote_preparation_fixture(root)
    # Only this isolated clone's shallow metadata changes, never shared objects.
    (root / ".git/shallow").write_text(binding["activationBaseCommit"] + "\n")
    payload = run_preparation(root, binding, model_only=True)
    assert not payload["ok"] and "derived" not in payload
    assert any("non-shallow history" in p["message"] for p in payload["problems"])
