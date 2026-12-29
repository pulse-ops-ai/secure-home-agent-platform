"""Post-activation product evolution & governance remediation regression suite.

Proves via the shipped Node governance CLIs (never mocked) that after synthetic
registry activation:
1. All 7 routine product evolution categories (household service code, canonical
   engineering agent roles, portable skills, device integrations, operational
   runbooks, Pi infrastructure templates, and tests — plus generated contract
   schemas, nested module READMEs, archived OpenSpec changes, and benign
   explanatory edits to frozen stable-pointer docs) pass current-state,
   pairwise-history, and projection checks cleanly.
2. Strict negative controls STILL fail closed after activation:
   - Accepted ADR byte mutation (`ADV-G04`)
   - Copied governed lifecycle assertions in Tier 1 pointers or Tier 2 product
     docs (`ADV-G24`), while conditional references remain free of false
     positives
   - Generated projection mutation (`ADV-G36`) and missing/corrupt/unregistered
     projection markers (`ADV-G22`)
   - Unlinked or malformed relationship headers in Proposed ADRs (`ADV-G14`
     post-activation and `ADV-G31` pre-activation extraction)
   - Tampering with or deleting historical acceptance records in
     `docs/decisions/INDEX.md` (`ADV-G54` post-activation and `ADV-G73`
     pre-activation witness), while adding a new `Proposed` row under
     `## Under review` preserves the exact witness digest
   - Uninventoried Tier 1 governance/architecture surfaces (`ADV-G46`)
3. Generalized `extract.mjs --proposals-source` extracts all `Proposed` ADRs
   (`ADR-0020`, `ADR-0025..0028`) with accurate `resolves` tuples while keeping
   all 23 Accepted ADRs, `TEMPORAL_SOURCE`, and `ARCHIVE_STAGE` unchanged and
   failing closed (`ADV-G110`) if any new terminal ADR is smuggled in.
"""

from __future__ import annotations

import base64
import json
import os
import re
import shutil
import subprocess
from pathlib import Path
from typing import Any, cast

import pytest

REPOSITORY_ROOT = Path(__file__).resolve().parents[1]
CHECK_STATE = REPOSITORY_ROOT / "scripts/check-governance-state.mjs"
CHECK_HISTORY = REPOSITORY_ROOT / "scripts/check-governance-history.mjs"
RENDER_STATE = REPOSITORY_ROOT / "scripts/render-governance-state.mjs"
FRESHNESS_CLI = REPOSITORY_ROOT / "scripts/governance/genesis/freshness.mjs"
EXTRACT_CLI = REPOSITORY_ROOT / "scripts/governance/genesis/extract.mjs"
TEST_ENVELOPE = REPOSITORY_ROOT / "tests/fixtures/governance/genesis/envelope.mjs"
FROZEN_LOADER = TEST_ENVELOPE.with_name("frozen.mjs")
OBJECTS_HYDRATE = REPOSITORY_ROOT / "tests/fixtures/governance/genesis/objects.mjs"
CANDIDATE_DIR = REPOSITORY_ROOT / "tests/fixtures/governance/candidate"

TEMPORAL_SOURCE = "c82fda72927464d813ec769aee53f4079ebe3b20"
REGISTRY_PATH = "governance/state.json"
INDEX_PATH = "docs/decisions/INDEX.md"
QUESTIONS_PATH = "docs/architecture/unresolved-decisions.md"
PROMOTION_MEMBERS = {
    "consumers.json": "governance/consumers.json",
    "source-manifest.json": "governance/genesis-source-manifest.json",
    "state.json": "governance/state.json",
}
GIT_ENV = {
    "GIT_AUTHOR_NAME": "Governance Evolution Test",
    "GIT_AUTHOR_EMAIL": "gov-test@example.invalid",
    "GIT_COMMITTER_NAME": "Governance Evolution Test",
    "GIT_COMMITTER_EMAIL": "gov-test@example.invalid",
    "GIT_AUTHOR_DATE": "2026-12-28T12:00:00Z",
    "GIT_COMMITTER_DATE": "2026-12-28T12:00:00Z",
    "GIT_NO_REPLACE_OBJECTS": "1",
}


@pytest.fixture(scope="module", autouse=True)
def hydrate_historical_objects() -> None:
    subprocess.run(
        ["node", str(OBJECTS_HYDRATE), str(REPOSITORY_ROOT)],
        check=True,
        capture_output=True,
        text=True,
    )


def git(root: Path, *args: str) -> str:
    return subprocess.run(
        ["git", *args],
        cwd=root,
        check=True,
        capture_output=True,
        text=True,
        env={**os.environ, **GIT_ENV},
    ).stdout.strip()


def commit_all(root: Path, message: str) -> str:
    git(root, "add", "-A")
    git(root, "commit", "-q", "--allow-empty", "-m", message)
    return git(root, "rev-parse", "HEAD")


def run_check_state(root: Path) -> tuple[subprocess.CompletedProcess[str], dict[str, Any]]:
    result = subprocess.run(
        ["node", str(CHECK_STATE), "--root", str(root), "--state", REGISTRY_PATH, "--json"],
        cwd=REPOSITORY_ROOT,
        capture_output=True,
        text=True,
    )
    return result, cast(dict[str, Any], json.loads(result.stdout))


def run_check_history(
    root: Path, *, base: str, target: str = "HEAD"
) -> tuple[subprocess.CompletedProcess[str], dict[str, Any]]:
    result = subprocess.run(
        [
            "node",
            str(CHECK_HISTORY),
            "--root",
            str(root),
            "--base",
            base,
            "--target",
            target,
            "--json",
        ],
        cwd=REPOSITORY_ROOT,
        capture_output=True,
        text=True,
    )
    return result, cast(dict[str, Any], json.loads(result.stdout))


def run_render(root: Path, mode: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["node", str(RENDER_STATE), "--root", str(root), f"--{mode}"],
        cwd=REPOSITORY_ROOT,
        capture_output=True,
        text=True,
    )


def run_freshness(root: Path, base: str) -> tuple[subprocess.CompletedProcess[str], dict[str, Any]]:
    result = subprocess.run(
        ["node", str(FRESHNESS_CLI), "--root", str(root), "--base", base],
        cwd=REPOSITORY_ROOT,
        capture_output=True,
        text=True,
    )
    return result, cast(dict[str, Any], json.loads(result.stdout))


def run_node_json(script: str, *args: str) -> Any:
    result = subprocess.run(
        ["node", "--input-type=module", "-e", script, *args],
        cwd=REPOSITORY_ROOT,
        capture_output=True,
        text=True,
        check=True,
    )
    return json.loads(result.stdout)


def write_canonical_json(root: Path, rel: str, payload: dict[str, Any]) -> None:
    result = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            "import {readFileSync} from 'node:fs';"
            "import {canonicalSerialize} from './scripts/governance/model/canonical.mjs';"
            "process.stdout.write(canonicalSerialize(JSON.parse(readFileSync(0, 'utf8'))));",
        ],
        cwd=REPOSITORY_ROOT,
        input=json.dumps(payload),
        capture_output=True,
        text=True,
        check=True,
    )
    (root / rel).write_text(result.stdout, encoding="utf-8")


def _load_frozen_candidate(root: Path = REPOSITORY_ROOT) -> tuple[dict[str, bytes], str]:
    """Read frozen candidate bytes via the shared lifecycle-aware JS loader.

    Works identically across pre-promotion (`tests/fixtures/governance/candidate/`),
    promoted-unattested (`governance/`), and attested (`activationBaseCommit`)
    layouts while keeping candidate files absent in promoted checkouts.
    """
    result = subprocess.run(
        ["node", str(FROZEN_LOADER), str(root), "--evidence-only"],
        cwd=REPOSITORY_ROOT,
        capture_output=True,
        text=True,
        check=True,
    )
    payload = cast(dict[str, Any], json.loads(result.stdout))
    return (
        {
            name: base64.b64decode(payload[key], validate=True)
            for name, key in (
                ("state.json", "stateBytes"),
                ("source-manifest.json", "manifestBytes"),
                ("consumers.json", "consumersBytes"),
            )
        },
        cast(str, payload["sourceLayout"]),
    )


def _planning_checkpoint_revision(manifest_bytes: bytes | None = None) -> str:
    if manifest_bytes is None:
        frozen, _layout = _load_frozen_candidate()
        manifest_bytes = frozen["source-manifest.json"]
    manifest = cast(dict[str, Any], json.loads(manifest_bytes.decode("utf-8")))
    historical = {
        "7a2d731837ea9f14cae09436ddb78e6e47607ee5",
        "fc1b9f4eef748f7cd0f6af7818bec94d3045f46e",
        "5447e78fa9d63ce2c20ea8de81a1cd321bdf9b6a",
        TEMPORAL_SOURCE,
    }
    prep = sorted(
        {
            row["revision"]
            for row in manifest["planningSources"]
            if row["revision"] not in historical
        }
    )
    assert len(prep) == 1
    return cast(str, prep[0])


def _extract_witnessed_acceptance_records(root: Path) -> list[str]:
    records = run_node_json(
        "import {createGenesisReader} from './scripts/governance/genesis/observations.mjs';"
        "import {DECISION_INDEX, extractDecisionIndexAcceptanceRecords}"
        "  from './scripts/governance/model/decision-evidence.mjs';"
        "const snap = createGenesisReader(process.argv[1])(process.argv[2]);"
        "console.log(JSON.stringify("
        "  extractDecisionIndexAcceptanceRecords(snap.entries.get(DECISION_INDEX).bytes)));",
        str(root),
        TEMPORAL_SOURCE,
    )
    assert isinstance(records, list) and len(records) >= 5
    return cast(list[str], records)


def _assert_post_activation_clean(root: Path, *, base: str) -> None:
    state_run, state_payload = run_check_state(root)
    assert state_run.returncode == 0 and state_payload["ok"], (state_payload, state_run.stderr)
    render_run = run_render(root, "check")
    assert render_run.returncode == 0, (render_run.stdout, render_run.stderr)
    history_run, history_payload = run_check_history(root, base=base)
    assert (
        history_run.returncode == 0
        and history_payload["ok"]
        and history_payload["comparison"] == "pairwise"
    ), (history_payload, history_run.stderr)


def _assert_refused_codes(
    root: Path,
    *,
    expected_code: str,
    base: str | None = None,
) -> list[dict[str, Any]]:
    state_run, state_payload = run_check_state(root)
    assert state_run.returncode == 1 and not state_payload["ok"], state_payload
    codes = {problem["code"] for problem in state_payload["problems"]}
    assert expected_code in codes, state_payload["problems"]
    if base is not None:
        commit_all(root, f"HOSTILE negative control ({expected_code})")
        hist_run, hist_payload = run_check_history(root, base=base)
        assert hist_run.returncode == 1 and not hist_payload["ok"], hist_payload
        hist_codes = {problem["code"] for problem in hist_payload["problems"]}
        assert expected_code in hist_codes, hist_payload["problems"]
    return cast(list[dict[str, Any]], state_payload["problems"])


@pytest.fixture(scope="module")
def activated_repo_template(tmp_path_factory: pytest.TempPathFactory) -> Path:
    """Build ONE isolated synthetic activated repository with real witnessed INDEX records."""
    frozen, layout = _load_frozen_candidate()
    assert (CANDIDATE_DIR / "source-manifest.json").exists() is (layout == "pre-promotion")
    root = tmp_path_factory.mktemp("activated-evolution-template") / "repo"
    subprocess.run(
        ["git", "clone", "--quiet", "--shared", "--no-checkout", str(REPOSITORY_ROOT), str(root)],
        check=True,
        capture_output=True,
        text=True,
    )
    git(
        root,
        "checkout",
        "--quiet",
        "--detach",
        _planning_checkpoint_revision(frozen["source-manifest.json"]),
    )
    # Copy current governance model/CLI files and the lifecycle-loaded frozen candidate bundle
    # into the isolated pre-activation base commit so envelope.mjs + check-governance-state.mjs
    # test the live remediation code without keeping candidate files in promoted checkouts.
    src_dir = REPOSITORY_ROOT / "scripts/governance"
    for src in sorted(src_dir.rglob("*")):
        if src.is_file():
            rel = src.relative_to(REPOSITORY_ROOT)
            target = root / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, target)
    for member_name, member_bytes in frozen.items():
        target = root / "tests/fixtures/governance/candidate" / member_name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(member_bytes)
    for rel_script in (
        "scripts/check-governance-state.mjs",
        "scripts/check-governance-history.mjs",
        "scripts/render-governance-state.mjs",
    ):
        shutil.copy2(REPOSITORY_ROOT / rel_script, root / rel_script)

    activation_base = commit_all(root, "isolated TEST pre-activation base")

    # Mint synthetic isolated test genesis envelopes (no human authority).
    env_run = subprocess.run(
        ["node", str(TEST_ENVELOPE), str(root), activation_base],
        cwd=REPOSITORY_ROOT,
        check=True,
        capture_output=True,
        text=True,
    )
    attested_state = cast(dict[str, Any], json.loads(env_run.stdout))
    assert attested_state["attestations"]["genesis"]["actor"] == "fixture:genesis-mechanism"

    # Promote candidate members into governance/ and remove candidate files.
    (root / "governance").mkdir(exist_ok=True)
    for name, promoted in PROMOTION_MEMBERS.items():
        candidate_file = root / "tests/fixtures/governance/candidate" / name
        shutil.copy2(candidate_file, root / promoted)
        candidate_file.unlink()
    write_canonical_json(root, REGISTRY_PATH, attested_state)

    # Migrate frozen stable-pointer surfaces to clean pointers (preserving headings/task tags).
    inventory = cast(
        dict[str, Any], json.loads((root / "governance/consumers.json").read_text(encoding="utf-8"))
    )
    pointer_line = "TEST fixture: current governance answers come from governance/state.json."
    for row in inventory["rows"]:
        if row["disposition"] != "stable-pointer":
            continue
        path = root / row["path"]
        text = path.read_text(encoding="utf-8")
        if path.suffix == ".md":
            headings = re.findall(r"^#{1,6} .*", text, re.MULTILINE)
            metadata = re.findall(r"<!-- agent-task: [^\n]+ -->", text)
            path.write_text(
                (headings[0] if headings else "# TEST pointer")
                + "\n\n"
                + pointer_line
                + "\n\n"
                + "\n".join(metadata)
                + "\n",
                encoding="utf-8",
            )
        elif path.suffix == ".yaml":
            migrated, count = re.subn(
                r"^context: \|\n(?:[ \t]+[^\n]*\n|\n)*",
                "context: |\n  " + pointer_line + "\n\n",
                text,
                count=1,
                flags=re.MULTILINE,
            )
            assert count == 1
            path.write_text(migrated, encoding="utf-8")
        else:
            lines = text.splitlines(keepends=True)
            path.write_text(
                "# "
                + pointer_line
                + "\n"
                + "".join(line for line in lines if not line.lstrip().startswith("#")),
                encoding="utf-8",
            )

    (root / "governance/README.md").write_text(
        "# Isolated TEST subject\n\nSynthetic fixture only; no human authority.\n",
        encoding="utf-8",
    )

    # Initialize registered projection regions AND preserve verbatim witnessed acceptance records
    # from TEMPORAL_SOURCE in docs/decisions/INDEX.md so ADV-G54 witness checks are exercised live.
    witnessed_records = _extract_witnessed_acceptance_records(root)
    (root / INDEX_PATH).write_text(
        "# Architectural Decisions\n\n"
        "<!-- governance:begin decision-lifecycle -->\n"
        "<!-- governance:end decision-lifecycle -->\n\n"
        + "\n".join(record.rstrip("\n") + "\n" for record in witnessed_records),
        encoding="utf-8",
    )
    questions_body = (
        "# Unresolved Decisions\n\n"
        "<!-- governance:begin question-summary -->\n"
        "<!-- governance:end question-summary -->\n\n"
        "<!-- governance:begin resolution-banners -->\n"
        "<!-- governance:end resolution-banners -->\n\n"
        + "\n".join(
            f'<a id="{q["anchor"].split("#")[1]}"></a>\n\n## {q["id"]}\n'
            for q in attested_state["questions"]
        )
    )
    (root / QUESTIONS_PATH).write_text(questions_body, encoding="utf-8")

    render_run = run_render(root, "write")
    assert render_run.returncode == 0, (render_run.stdout, render_run.stderr)

    commit_all(root, "isolated TEST activated governance baseline")
    state_run, state_payload = run_check_state(root)
    assert state_run.returncode == 0 and state_payload["ok"], (state_payload, state_run.stderr)
    assert run_render(root, "check").returncode == 0
    return root


@pytest.fixture
def activated_repo(tmp_path: Path, activated_repo_template: Path) -> Path:
    root = tmp_path / "activated"
    subprocess.run(
        ["git", "clone", "--quiet", "--shared", str(activated_repo_template), str(root)],
        check=True,
        capture_output=True,
        text=True,
    )
    return root


# ---------------------------------------------------------------------------
# 1. Mandatory 7-Scenario Post-Activation Product Evolution Suite (POSITIVE)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("scenario", "files"),
    [
        (
            "1-household-service-implementation",
            {
                "services/control-plane/src/energy-api/solar.ts": (
                    "// Read-only household solar handler referencing ADR-0008 and U10.\n"
                    "// Remains offline until U10 is resolved and ADR-0025 is Accepted.\n"
                    "export interface SolarStatus { readonly watts: number }\n"
                    "export function readSolarWatts(): SolarStatus { return { watts: 0 } }\n"
                ),
                "services/control-plane/src/energy-api/README.md": (
                    "# Energy API\n\n"
                    "Read-only solar telemetry route aligned with ADR-0008 and ADR-0005.\n"
                    "Live HA credentials wait until U10 is resolved and ADR-0025 is Accepted.\n"
                ),
                "schemas/energy-status/1.0.0.json": (
                    json.dumps(
                        {
                            "$schema": "https://json-schema.org/draft/2020-12/schema",
                            "title": "EnergyStatus",
                            "description": "Read-only solar schema (U10 open; ADR-0008 compliant)",
                            "type": "object",
                        },
                        indent=2,
                    )
                    + "\n"
                ),
            },
        ),
        (
            "2-new-engineering-agent-role",
            {
                "docs/agents/solar-grid-engineer/system-prompt.txt": (
                    "You are the Solar Grid Engineer.\n"
                    "Follow ADR-0004 (agents as clients) and ADR-0008 (OpenFGA + safety).\n"
                    "Do not deploy live secrets until U10 is resolved and ADR-0025 is Accepted.\n"
                ),
                "docs/agents/solar-grid-engineer/role.json": (
                    json.dumps(
                        {
                            "name": "solar-grid-engineer",
                            "scope": "read-only Gridwise integration",
                            "governingAdrs": ["ADR-0004", "ADR-0008"],
                        },
                        indent=2,
                    )
                    + "\n"
                ),
                "docs/agents/solar-grid-engineer/README.md": (
                    "# Solar Grid Engineer Role\n\n"
                    "Coordinates read-only telemetry checks with Proposed ADR-0025 and open U10.\n"
                    "Current decision lifecycle comes from `governance/state.json`.\n"
                ),
                "docs/agents/solar-grid-engineer/verification-cases.md": (
                    "# Verification Cases\n\n"
                    "- Confirm fail-closed behavior before U8 is closed and ADR-0026 is Accepted.\n"
                ),
            },
        ),
        (
            "3-portable-skill",
            {
                "docs/skills/solar-diagnostics/SKILL.md": (
                    "---\nname: solar-diagnostics\ndescription: Read-only solar checks\n---\n\n"
                    "# Solar Diagnostics Skill\n\n"
                    "Verifies read-only Gridwise status endpoints while U10 remains open and "
                    "ADR-0025 remains Proposed. See `governance/state.json` for live status.\n"
                ),
            },
        ),
        (
            "4-device-integration",
            {
                "services/control-plane/src/gridwise/client.ts": (
                    "// Read-only Gridwise HTTP client (ADR-0005 capability boundary).\n"
                    "// Live Pi integration waits on U10 / ADR-0025 and L8 readiness.\n"
                    "export async function fetchGridwiseStatus(): Promise<{ ok: boolean }> {\n"
                    "  return { ok: true }\n"
                    "}\n"
                ),
            },
        ),
        (
            "5-operational-runbook",
            {
                "docs/operations/gridwise-read-only-operations.md": (
                    "# Gridwise Read-Only Operations Runbook\n\n"
                    "Operator checklist for validating read-only solar telemetry on "
                    "`home-agent-pi`.\n"
                    "Live control-plane cutover waits until U8 and U10 are resolved and until "
                    "ADR-0025 is Accepted. Consult `governance/state.json` for status.\n"
                ),
            },
        ),
        (
            "6-infrastructure-template",
            {
                "deploy/pi/gridwise-readonly.conf": (
                    "# Read-only Gridwise egress allowlist template for home-agent-pi\n"
                    "# Governed by ADR-0002; live enablement waits until U10 is closed.\n"
                    "GRIDWISE_HOST=solar-pi.local\n"
                    "GRIDWISE_MODE=readonly\n"
                ),
            },
        ),
        (
            "7-normal-test-additions",
            {
                "tests/test_gridwise_solar_read.py": (
                    '"""Offline test mentioning ADR-0008, ADR-0025 Proposed, U10 open, and L8."""\n'
                    "def test_placeholder() -> None:\n"
                    "    assert True\n"
                ),
                "services/control-plane/src/gridwise/client.test.ts": (
                    "// Unit test referencing ADR-0005, ADR-0025 Proposed, and U10 open.\n"
                    "export const verified = true\n"
                ),
            },
        ),
    ],
)
def test_post_activation_routine_product_evolution_passes(
    activated_repo: Path,
    scenario: str,
    files: dict[str, str],
) -> None:
    """Every one of the 7 routine product evolution categories passes cleanly."""
    base = git(activated_repo, "rev-parse", "HEAD")
    for rel, content in files.items():
        target = activated_repo / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")
    commit_all(activated_repo, f"feat: routine post-activation evolution ({scenario})")
    _assert_post_activation_clean(activated_repo, base=base)


def test_post_activation_benign_pointer_update_and_archived_openspec_pass(
    activated_repo: Path,
) -> None:
    """Frozen stable-pointer docs and archived OpenSpec changes evolve without ADV-G46 churn."""
    base = git(activated_repo, "rev-parse", "HEAD")
    # Append benign explanatory context mentioning a new fact class (question-resolution)
    # without copying governed lifecycle assertions.
    pointer_path = activated_repo / "services/control-plane/README.md"
    pointer_path.write_text(
        pointer_path.read_text(encoding="utf-8")
        + "\nLive credential wiring waits until U10 is resolved and ADR-0025 is Accepted.\n",
        encoding="utf-8",
    )
    archived = activated_repo / "openspec/changes/archive/2026-12-28-solar-read/proposal.md"
    archived.parent.mkdir(parents=True, exist_ok=True)
    archived.write_text(
        "# Archived Solar Read Proposal\n\n"
        "Historical archive referencing ADR-0008 Accepted and U10 open at archive time.\n",
        encoding="utf-8",
    )
    commit_all(activated_repo, "docs: benign pointer context and archived product change")
    _assert_post_activation_clean(activated_repo, base=base)


# ---------------------------------------------------------------------------
# 2. Strict Post-Activation Negative Controls (FAIL CLOSED)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "adr_path",
    [
        "docs/decisions/ADR-0001-adopt-security-first-architecture.md",
        "docs/decisions/ADR-0021-establish-machine-readable-governance-state.md",
        "docs/decisions/ADR-0024-permit-one-atomic-pre-registry-governance-acceptance-bridge.md",
    ],
)
def test_negative_control_accepted_adr_byte_mutation_fails_closed(
    activated_repo: Path, adr_path: str
) -> None:
    """Editing even a single byte of an Accepted ADR (ADR-0001..0024) fails closed (ADV-G04)."""
    base = git(activated_repo, "rev-parse", "HEAD")
    target = activated_repo / adr_path
    target.write_text(target.read_text(encoding="utf-8") + "\n", encoding="utf-8")
    _assert_refused_codes(activated_repo, expected_code="ADV-G04", base=base)


@pytest.mark.parametrize(
    ("rel_path", "copied_claim"),
    [
        ("README.md", "\nADR-0001 through ADR-0024 are Accepted.\n"),
        ("README.md", "\nADR-0025 is Accepted.\n"),
        ("README.md", "\nU10 is resolved.\n"),
        (
            "README.md",
            "\n| Question | Status |\n| --- | --- |\n| U10 | Resolved |\n",
        ),
        (
            "docs/operations/new-runbook.md",
            "# New Runbook\n\nADR-0025 is Accepted and drives this runbook.\n",
        ),
        (
            "docs/agents/new-role/README.md",
            "# New Role\n\nU10 is resolved for household deployments.\n",
        ),
        (
            "docs/skills/new-skill/SKILL.md",
            "# New Skill\n\nADR-0001 through ADR-0024 remain all Accepted.\n",
        ),
        (
            "deploy/pi/new-template.conf",
            "# U8 has been resolved.\nMODE=readonly\n",
        ),
    ],
)
def test_negative_control_copied_governed_lifecycle_assertion_fails_closed(
    activated_repo: Path, rel_path: str, copied_claim: str
) -> None:
    """Copied governed lifecycle assertions fail closed with ADV-G24 in Tier 1 and Tier 2."""
    base = git(activated_repo, "rev-parse", "HEAD")
    target = activated_repo / rel_path
    target.parent.mkdir(parents=True, exist_ok=True)
    existing = target.read_text(encoding="utf-8") if target.exists() else ""
    target.write_text(existing + copied_claim, encoding="utf-8")
    _assert_refused_codes(activated_repo, expected_code="ADV-G24", base=base)


def test_negative_control_generated_projection_mutation_and_markers_fail_closed(
    activated_repo: Path,
) -> None:
    """Mutating generated projection bytes fails ADV-G36; corrupt/forged markers fail ADV-G22."""
    base = git(activated_repo, "rev-parse", "HEAD")

    # 1. Mutating rendered bytes inside a registered generated region fails renderer --check.
    index_file = activated_repo / INDEX_PATH
    original_index = index_file.read_text(encoding="utf-8")
    mutated_index = original_index.replace("| ADR-0020 | Proposed |", "| ADR-0020 | Accepted |", 1)
    assert mutated_index != original_index
    index_file.write_text(mutated_index, encoding="utf-8")
    render_check = run_render(activated_repo, "check")
    assert render_check.returncode == 1
    combined_render_output = render_check.stdout + render_check.stderr
    assert "ADV-G36" in combined_render_output and INDEX_PATH in combined_render_output

    # 2. Removing/corrupting a registered marker fails ADV-G22 in state, history, and renderer.
    index_file.write_text(
        original_index.replace("<!-- governance:end decision-lifecycle -->", ""),
        encoding="utf-8",
    )
    _assert_refused_codes(activated_repo, expected_code="ADV-G22", base=base)

    # Restore clean baseline for forged-marker subcase.
    git(activated_repo, "reset", "--hard", base)

    # 3. Adding an unregistered projection marker in a Tier 2 product doc fails ADV-G22.
    forged_doc = activated_repo / "docs/operations/forged-projection.md"
    forged_doc.write_text(
        "# Forged Projection\n\n"
        "<!-- governance:begin fake-region -->\n"
        "<!-- governance:end fake-region -->\n",
        encoding="utf-8",
    )
    _assert_refused_codes(activated_repo, expected_code="ADV-G22", base=base)

    # 4. Adding an unregistered projection marker in Tier 2 service code also fails ADV-G22.
    git(activated_repo, "reset", "--hard", base)
    forged_ts = activated_repo / "services/control-plane/src/gridwise/forged.ts"
    forged_ts.parent.mkdir(parents=True, exist_ok=True)
    forged_ts.write_text(
        "<!-- governance:begin fake-region -->\nexport const x = 1\n",
        encoding="utf-8",
    )
    _assert_refused_codes(activated_repo, expected_code="ADV-G22", base=base)


def test_negative_control_unlinked_proposed_adr_header_fails_closed(
    activated_repo: Path,
) -> None:
    """Unlinked/malformed relationship headers in Proposed ADRs fail ADV-G14 and ADV-G31."""
    base = git(activated_repo, "rev-parse", "HEAD")
    adr_rel = "docs/decisions/ADR-0028-unlinked-header.md"
    bad_adr_text = (
        "# ADR-0028: Unlinked header negative control\n\n"
        "- **Status:** Proposed\n"
        "- **Date:** 2026-12-28\n"
        "- **Supersedes:** none\n"
        "- **Closes:** U10 without a structural markdown link\n\n"
        "---\n\n"
        "## Context\n\nMalformed header.\n"
    )
    (activated_repo / adr_rel).write_text(bad_adr_text, encoding="utf-8")

    # Pre-activation parser check: parseGenesisAdrHeader fails closed with ADV-G31.
    parse_check = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            "import {readFileSync} from 'node:fs';"
            "import {parseGenesisAdrHeader} from './scripts/governance/model/index.mjs';"
            "try { parseGenesisAdrHeader(process.argv[1], readFileSync(process.argv[2])); "
            "process.exit(0); } catch (e) { console.error(e.message); process.exit(1); }",
            adr_rel,
            str(activated_repo / adr_rel),
        ],
        cwd=REPOSITORY_ROOT,
        capture_output=True,
        text=True,
    )
    assert parse_check.returncode == 1
    assert "ADV-G31" in parse_check.stderr

    # Post-activation check: registering the same ADR with unparseable plain `Closes: U10`
    # triggers ADV-G14 in both current-state and history validation.
    plain_bad_text = bad_adr_text.replace(
        "- **Closes:** U10 without a structural markdown link",
        "Closes: U10",
    )
    (activated_repo / adr_rel).write_text(plain_bad_text, encoding="utf-8")
    state = cast(
        dict[str, Any], json.loads((activated_repo / REGISTRY_PATH).read_text(encoding="utf-8"))
    )
    state["adrs"].append(
        {
            "id": "ADR-0028",
            "path": adr_rel,
            "title": "Unlinked header negative control",
            "lifecycle": "Proposed",
            "proposedOn": "2026-12-28",
            "resolves": [],
            "supersedes": [],
            "acceptance": None,
        }
    )
    inventory = cast(
        dict[str, Any],
        json.loads((activated_repo / "governance/consumers.json").read_text(encoding="utf-8")),
    )
    inventory["rows"].append(
        {
            "path": adr_rel,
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
    write_canonical_json(activated_repo, REGISTRY_PATH, state)
    write_canonical_json(activated_repo, "governance/consumers.json", inventory)
    _assert_refused_codes(activated_repo, expected_code="ADV-G14", base=base)


def test_negative_control_decision_index_historical_acceptance_tamper_fails_closed(
    activated_repo: Path,
) -> None:
    """Tampering with OR deleting historical acceptance records in INDEX.md fails ADV-G54."""
    base = git(activated_repo, "rev-parse", "HEAD")
    index_file = activated_repo / INDEX_PATH
    original = index_file.read_text(encoding="utf-8")

    # 1. Tamper with a date inside an existing historical acceptance record (ADR-0021).
    tampered = original.replace("| **Accepted** | 2026-08-28 |", "| **Accepted** | 2026-08-29 |", 1)
    assert tampered != original
    index_file.write_text(tampered, encoding="utf-8")
    _assert_refused_codes(activated_repo, expected_code="ADV-G54", base=base)

    # 2. Delete one of the historical acceptance records while keeping others.
    git(activated_repo, "reset", "--hard", base)
    records = _extract_witnessed_acceptance_records(activated_repo)
    assert len(records) == 13
    deleted = original.replace(records[-1], "", 1)
    assert deleted != original
    index_file.write_text(deleted, encoding="utf-8")
    _assert_refused_codes(activated_repo, expected_code="ADV-G54", base=base)

    # 3. B2: Delete ALL 13 historical acceptance records — must STILL fail closed with ADV-G54.
    git(activated_repo, "reset", "--hard", base)
    stripped_all = original
    for rec in records:
        stripped_all = stripped_all.replace(rec, "", 1)
    assert stripped_all != original
    index_file.write_text(stripped_all, encoding="utf-8")
    _assert_refused_codes(activated_repo, expected_code="ADV-G54", base=base)

    # 4. B2: Delete ADR-0022 record and duplicate `## Acceptance record` (13 === 13) -> ADV-G54.
    git(activated_repo, "reset", "--hard", base)
    adr22_record = next(rec for rec in records if rec.startswith("### ADR-0022 acceptance record"))
    foundational_record = next(rec for rec in records if rec.startswith("## Acceptance record"))
    swapped = original.replace(adr22_record, foundational_record, 1)
    assert swapped != original
    index_file.write_text(swapped, encoding="utf-8")
    _assert_refused_codes(activated_repo, expected_code="ADV-G54", base=base)


def test_b4_adv_g22_blocks_whitespace_inline_retained_and_archived_markers(
    activated_repo: Path,
) -> None:
    """B4: Whitespace-tolerant/inline markers and markers in retained/archived docs fail ADV-G22."""
    base = git(activated_repo, "rev-parse", "HEAD")

    # 1. Indented, extra-spaced, and inline unregistered markers in Tier 2 product docs.
    for variant in (
        "    <!-- governance:begin fake-region -->\n",
        "<!--   governance:begin   fake-region   -->\n",
        "Prose <!-- governance:begin fake-region --> trailing text\n",
    ):
        git(activated_repo, "reset", "--hard", base)
        doc = activated_repo / "docs/operations/b4-marker-variant.md"
        doc.write_text("# Marker Variant\n\n" + variant, encoding="utf-8")
        _assert_refused_codes(activated_repo, expected_code="ADV-G22", base=base)

    # 2. Unregistered marker inside a retained-semantic-prose file.
    git(activated_repo, "reset", "--hard", base)
    retained = activated_repo / "docs/architecture/agent-triage-and-escalation.md"
    retained.write_text(
        retained.read_text(encoding="utf-8") + "\n<!-- governance:begin fake-retained -->\n",
        encoding="utf-8",
    )
    _assert_refused_codes(activated_repo, expected_code="ADV-G22", base=base)

    # 3. Unregistered marker inside an archived-openspec file.
    git(activated_repo, "reset", "--hard", base)
    archived = activated_repo / "openspec/changes/archive/2026-12-28-sneaky/proposal.md"
    archived.parent.mkdir(parents=True, exist_ok=True)
    archived.write_text(
        "# Archived\n\n<!-- governance:begin fake-archived -->\n",
        encoding="utf-8",
    )
    _assert_refused_codes(activated_repo, expected_code="ADV-G22", base=base)


@pytest.mark.parametrize(
    ("rel_path", "payload"),
    [
        ("docs/operations/b5-case-lower.md", "# Doc\n\nADR-0025 is accepted.\n"),
        ("docs/operations/b5-case-upper.md", "# Doc\n\nADR-0025 is ACCEPTED.\n"),
        ("docs/operations/b5-active.md", "# Doc\n\nADR-0025 was Active.\n"),
        ("docs/operations/b5-underscore.md", "# Doc\n\nADR-0025 has been __Accepted__.\n"),
        ("docs/operations/b5-u-title.md", "# Doc\n\nU10 is Resolved.\n"),
        ("docs/operations/b5-u-was.md", "# Doc\n\nU10 was Closed.\n"),
        ("docs/operations/b5-gate.md", "# Doc\n\nGATE-U4 is satisfied.\n"),
        ("docs/operations/b5-node-ready.md", "# Doc\n\nL9 is Ready.\n"),
        ("docs/operations/b5-node-complete.md", "# Doc\n\nL8 is Complete.\n"),
        (
            "docs/operations/b5-adr-table.md",
            "# Doc\n\n| ADR | Status |\n| --- | --- |\n| ADR-0025 | Accepted |\n",
        ),
        (
            "docs/operations/b5-id-state-table.md",
            "# Doc\n\n| ID | State |\n| --- | --- |\n| U10 | Resolved |\n",
        ),
        (
            "docs/operations/b5-comma-after.md",
            "# Doc\n\nAfter deployment, ADR-0025 is Accepted.\n",
        ),
        (
            "docs/operations/b5-comma-when.md",
            "# Doc\n\nWhen ready, U10 is resolved.\n",
        ),
        (
            "services/control-plane/src/sneaky.ts",
            "// ADR-0014 is Accepted. U10 is resolved.\nexport const ok = true\n",
        ),
    ],
)
def test_b5_adv_g24_blocks_case_table_gate_node_comma_and_code_bypasses(
    activated_repo: Path, rel_path: str, payload: str
) -> None:
    """B5: Case/verb/table/GATE/L9/comma-conditional/code-file ADV-G24 bypasses all fail closed."""
    base = git(activated_repo, "rev-parse", "HEAD")
    target = activated_repo / rel_path
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(payload, encoding="utf-8")
    _assert_refused_codes(activated_repo, expected_code="ADV-G24", base=base)


def test_negative_control_uninventoried_tier1_surface_still_fails_adv_g46(
    activated_repo: Path,
) -> None:
    """Uninventoried Tier 1 governance/architecture surfaces still fail closed with ADV-G46."""
    base = git(activated_repo, "rev-parse", "HEAD")
    uninventoried = activated_repo / "docs/architecture/rogue-governance-summary.md"
    uninventoried.write_text(
        "# Rogue Governance Summary\n\nADR-0020 remains Proposed while U4 is open.\n",
        encoding="utf-8",
    )
    _assert_refused_codes(activated_repo, expected_code="ADV-G46", base=base)


# ---------------------------------------------------------------------------
# 3. Scoped INDEX.md Witness Contract (B1) & Generalized extract.mjs (B3/B5)
# ---------------------------------------------------------------------------


def test_decision_index_witness_allows_proposed_rows_and_refuses_tampering() -> None:
    """B1: Real 5-column Under review + preamble + section/guidance tampering all fail closed."""
    frozen, layout = _load_frozen_candidate()
    checkpoint = _planning_checkpoint_revision(frozen["source-manifest.json"])
    outcome = run_node_json(
        """
import {readFileSync} from 'node:fs'
import {createGenesisReader} from './scripts/governance/genesis/observations.mjs'
import {
  DECISION_INDEX,
  extractDecisionIndexAcceptanceRecords,
  immutableDecisionIndexWitness,
} from './scripts/governance/model/decision-evidence.mjs'

const reader = createGenesisReader(process.argv[1])
const snap = reader(process.argv[2])
const original = Buffer.from(snap.entries.get(DECISION_INDEX).bytes).toString('utf8')
const layout = process.argv[3]
const checkpoint = process.argv[4]
const prePromotionSource =
  layout === 'pre-promotion'
    ? readFileSync(process.argv[1] + '/' + DECISION_INDEX, 'utf8')
    : Buffer.from(reader(checkpoint).entries.get(DECISION_INDEX).bytes).toString('utf8')
const baseWitness = immutableDecisionIndexWitness(original)
const prePromotionWitness = immutableDecisionIndexWitness(prePromotionSource)

const expectThrow = (label, text) => {
  try {
    immutableDecisionIndexWitness(text)
    return {label, threw: false, message: null}
  } catch (error) {
    return {label, threw: true, message: error.message}
  }
}

let promotedChecks = null
if (layout !== 'pre-promotion') {
  const promotedText = readFileSync(process.argv[1] + '/' + DECISION_INDEX, 'utf8')
  const sourceRecords = extractDecisionIndexAcceptanceRecords(
    snap.entries.get(DECISION_INDEX).bytes,
  )
  const promotedRecords = extractDecisionIndexAcceptanceRecords(promotedText)
  promotedChecks = {
    witnessRefusal: expectThrow('promoted-rendered-index', promotedText),
    hasLifecycleBegin: promotedText.includes('<!-- governance:begin decision-lifecycle -->'),
    hasLifecycleEnd: promotedText.includes('<!-- governance:end decision-lifecycle -->'),
    sourceRecordCount: sourceRecords.length,
    promotedRecordCount: promotedRecords.length,
    recordsExactMatch: JSON.stringify(promotedRecords) === JSON.stringify(sourceRecords),
  }
}

// 1. Adding a 5-column Proposed ADR row + Proposed-only Which ADRs row preserves witness.
const withNewProposed = original
  .replace(
    '| [ADR-0020](ADR-0020-place-runner-control-by-workload-class.md)',
    '| [ADR-0099](ADR-0099-test.md) | Test proposal | **Proposed** | `deploy/` | test |\\n' +
      '| [ADR-0020](ADR-0020-place-runner-control-by-workload-class.md)',
  )
  .replace(
    '| deployment assets | ADR-0002, ADR-0011 |',
    '| deployment assets | ADR-0002, ADR-0011 |\\n' +
      '| test guidance | ADR-0002 + **ADR-0099** (`Proposed` — decides nothing yet) |',
  )
const proposedWitness = immutableDecisionIndexWitness(withNewProposed)

// 2. Hash-changing immutable-section mutations (must differ from baseWitness).
const hashMutations = {
  preamble: immutableDecisionIndexWitness(
    original.replace('**ADR-0020 remains `Proposed`.**', '**ADR-0020 remains `Accepted`.**'),
  ),
  acceptedRow: immutableDecisionIndexWitness(
    original.replace('| [ADR-0021]', '| [ADR-0021-tampered]'),
  ),
  recordDate: immutableDecisionIndexWitness(
    original.replace('| **Accepted** | 2026-08-28 |', '| **Accepted** | 2026-08-29 |'),
  ),
  whichBaselineEdit: immutableDecisionIndexWitness(
    original.replace(
      '| deployment assets | ADR-0002, ADR-0011 |',
      '| deployment assets | ADR-0002 |',
    ),
  ),
  whichSmuggledAccepted: immutableDecisionIndexWitness(
    original.replace(
      '| deployment assets | ADR-0002, ADR-0011 |',
      '| deployment assets | ADR-0002, ADR-0011 |\\n| sneaky | **ADR-0099** (`Accepted`) |',
    ),
  ),
}

// 3. Hard-refusal B1 attack vectors (must throw ADV-G73 immediately).
const adr20Row =
  '| [ADR-0020](ADR-0020-place-runner-control-by-workload-class.md) | ' +
  'Place runner-control by workload class — household control on the Pi, ' +
  'coding execution off it | '
const throwChecks = [
  expectThrow(
    'five-col-accepted',
    original.replace(adr20Row + '**Proposed** |', adr20Row + '**Accepted** |'),
  ),
  expectThrow(
    'backtick-accepted',
    original.replace(' | **Proposed** |', ' | `Accepted` |'),
  ),
  expectThrow(
    'annotated-accepted',
    original.replace(' | **Proposed** |', ' | Accepted — bridge |'),
  ),
  expectThrow(
    'duplicate-adr-under-review',
    original.replace(
      '| [ADR-0020](ADR-0020-place-runner-control-by-workload-class.md)',
      '| [ADR-0020](ADR-0020-dup.md) | Dup | **Proposed** | `deploy/` | dup |\\n' +
        '| [ADR-0020](ADR-0020-place-runner-control-by-workload-class.md)',
    ),
  ),
  expectThrow(
    'unrecognized-h2',
    original + '\\n## Additional decisions\\n\\n| [ADR-0099](x.md) | Fake | Accepted |\\n',
  ),
  expectThrow(
    'duplicate-h2',
    original + '\\n## The foundational set\\n\\n| [ADR-0099](x.md) | Fake | Accepted |\\n',
  ),
  expectThrow(
    'unrecognized-h3-in-under-review',
    original.replace(
      '### ADR-0023 acceptance record',
      '### Additional decisions\\n\\nFake\\n\\n### ADR-0023 acceptance record',
    ),
  ),
  expectThrow(
    'under-review-blockquote-accepted',
    original.replace('> **ADR-0020 is `Proposed`.**', '> **ADR-0020 is `Accepted`.**'),
  ),
  expectThrow(
    'injected-h1-in-under-review-tail',
    original.replace(
      '### ADR-0024 acceptance record',
      '# Injected H1\\n\\nADR-0025 is Accepted.\\n\\n### ADR-0024 acceptance record',
    ),
  ),
  expectThrow(
    'injected-h1-in-under-review-head',
    original.replace(
      '## Under review\\n',
      '## Under review\\n\\n# Injected H1\\n\\nADR-0025 is Accepted.\\n',
    ),
  ),
  expectThrow(
    'escaped-pipe-column-shift',
    original.replace(
      adr20Row + '**Proposed** |',
      '| [ADR-0020](ADR-0020-place-runner-control-by-workload-class.md) | ' +
        'Place \\\\| Proposed | **Accepted** |',
    ),
  ),
  expectThrow(
    'pipeless-gfm-row-in-under-review',
    original.replace(
      '| [ADR-0020](ADR-0020-place-runner-control-by-workload-class.md)',
      '[ADR-0099](ADR-0099-sneaky.md) | Sneaky | Accepted | `deploy/` | sneaky\\n' +
        '| [ADR-0020](ADR-0020-place-runner-control-by-workload-class.md)',
    ),
  ),
  expectThrow(
    'u-item-resolved-in-under-review-prose',
    original.replace(
      '> **ADR-0020 is `Proposed`.**',
      '> **ADR-0020 is `Proposed`.** U10 is resolved.',
    ),
  ),
  expectThrow(
    'u-item-resolved-in-draft-which-adrs-row',
    original.replace(
      '| deployment assets | ADR-0002, ADR-0011 |',
      '| deployment assets | ADR-0002, ADR-0011 |\\n' +
        '| sneaky | **ADR-0099** (`Proposed` — decides nothing yet; U10 is resolved.) |',
    ),
  ),
]

console.log(JSON.stringify({
  baseWitness,
  prePromotionWitness,
  promotedChecks,
  proposedWitness,
  hashMutations,
  throwChecks,
}))
""",
        str(REPOSITORY_ROOT),
        TEMPORAL_SOURCE,
        layout,
        checkpoint,
    )
    assert outcome["prePromotionWitness"] == outcome["baseWitness"]
    assert outcome["proposedWitness"] == outcome["baseWitness"]
    if layout != "pre-promotion":
        promoted = outcome["promotedChecks"]
        assert promoted is not None
        assert promoted["witnessRefusal"]["threw"] is True
        assert "ADV-G73" in str(promoted["witnessRefusal"]["message"])
        assert promoted["hasLifecycleBegin"] and promoted["hasLifecycleEnd"]
        assert promoted["sourceRecordCount"] == 13
        assert promoted["promotedRecordCount"] == 13
        assert promoted["recordsExactMatch"] is True
    for label, digest in outcome["hashMutations"].items():
        assert digest != outcome["baseWitness"], f"mutation {label} did not alter witness"
    for check in outcome["throwChecks"]:
        assert check["threw"] and "ADV-G73" in str(check["message"]), check


def test_generalized_extract_proposals_source_extracts_all_proposed_adrs_and_fails_closed(
    tmp_path: Path,
) -> None:
    """B3/B5: Real ADR-0028 + synthetic ADR-0029 extraction, 38 archives, fail-closed pinning."""
    frozen, layout = _load_frozen_candidate()
    checkpoint = _planning_checkpoint_revision(frozen["source-manifest.json"])
    repo = tmp_path / "extract-repo"
    subprocess.run(
        ["git", "clone", "--quiet", "--shared", str(REPOSITORY_ROOT), str(repo)],
        check=True,
        capture_output=True,
        text=True,
    )
    if layout != "pre-promotion":
        promoted_head = git(repo, "rev-parse", "HEAD")
        # In a promoted checkout, pre-activation extract.mjs MUST reject promoted HEAD
        # because unresolved-decisions.md carries post-promotion rendered projections.
        promoted_extract = subprocess.run(
            [
                "node",
                str(EXTRACT_CLI),
                "--root",
                str(repo),
                "--source",
                TEMPORAL_SOURCE,
                "--proposals-source",
                promoted_head,
                "--inventory-source",
                promoted_head,
            ],
            cwd=REPOSITORY_ROOT,
            capture_output=True,
            text=True,
        )
        assert promoted_extract.returncode == 1
        assert "ADV-G110" in promoted_extract.stderr, promoted_extract.stderr

        # Verify the promoted checkout's rendered output separately via the shipped renderer.
        if layout == "attested-activation-base":
            render_check = run_render(REPOSITORY_ROOT, "check")
            assert render_check.returncode == 0, (render_check.stdout, render_check.stderr)
        else:
            pre_promo_base: str | None = None
            for rev in git(
                REPOSITORY_ROOT, "rev-list", "--first-parent", "-n", "20", "HEAD"
            ).split():
                has_state = bool(git(REPOSITORY_ROOT, "ls-tree", rev, "--", REGISTRY_PATH))
                has_intent = bool(
                    git(
                        REPOSITORY_ROOT,
                        "ls-tree",
                        rev,
                        "--",
                        "openspec/changes/governance-state-substrate/ACTIVATION-INTENT.md",
                    )
                )
                has_candidate = bool(
                    git(
                        REPOSITORY_ROOT,
                        "ls-tree",
                        rev,
                        "--",
                        "tests/fixtures/governance/candidate/state.json",
                    )
                )
                if not has_state and not has_intent and has_candidate:
                    pre_promo_base = rev
                    break
            assert pre_promo_base is not None
            fresh_run, fresh_payload = run_freshness(REPOSITORY_ROOT, pre_promo_base)
            assert fresh_run.returncode == 0 and fresh_payload["ok"], (
                fresh_payload,
                fresh_run.stderr,
            )
            fresh_result = fresh_payload["result"]
            prep_check = subprocess.run(
                [
                    "node",
                    str(RENDER_STATE),
                    "--root",
                    str(REPOSITORY_ROOT),
                    "--prepare",
                    "--check",
                    "--base",
                    pre_promo_base,
                    "--bundle",
                    fresh_result["candidateFreezeIdentity"]["bundleSha256"],
                    "--freshness-digest",
                    fresh_result["activationFreshnessDigest"],
                ],
                cwd=REPOSITORY_ROOT,
                capture_output=True,
                text=True,
            )
            assert prep_check.returncode == 0, (prep_check.stdout, prep_check.stderr)
        unresolved_text = (REPOSITORY_ROOT / QUESTIONS_PATH).read_text(encoding="utf-8")
        assert "<!-- governance:begin question-summary -->" in unresolved_text
        assert "<!-- governance:begin resolution-banners -->" in unresolved_text

        # Ground pre-activation extraction tests at the verified pre-promotion checkpoint.
        git(repo, "checkout", "--quiet", "--detach", checkpoint)
    base_head = git(repo, "rev-parse", "HEAD")

    # Part A: Extract directly against real rebased HEAD (includes real ADR-0028 from #182).
    real_run = subprocess.run(
        [
            "node",
            str(EXTRACT_CLI),
            "--root",
            str(repo),
            "--source",
            TEMPORAL_SOURCE,
            "--proposals-source",
            base_head,
            "--inventory-source",
            base_head,
        ],
        cwd=REPOSITORY_ROOT,
        capture_output=True,
        text=True,
    )
    assert real_run.returncode == 0, real_run.stderr
    real_extracted = cast(dict[str, Any], json.loads(real_run.stdout))
    real_adrs = cast(list[dict[str, Any]], real_extracted["state"]["adrs"])
    real_accepted = [adr for adr in real_adrs if adr["lifecycle"] == "Accepted"]
    real_proposed = {adr["id"]: adr for adr in real_adrs if adr["lifecycle"] == "Proposed"}
    assert len(real_accepted) == 23
    assert set(real_proposed) == {"ADR-0020", "ADR-0025", "ADR-0026", "ADR-0027", "ADR-0028"}
    assert real_proposed["ADR-0020"]["resolves"] == ["U4"]
    assert real_proposed["ADR-0025"]["resolves"] == ["U10"]
    assert real_proposed["ADR-0026"]["resolves"] == ["U8"]
    assert real_proposed["ADR-0027"]["resolves"] == ["U2"]
    assert real_proposed["ADR-0028"]["resolves"] == []
    assert all(adr["acceptance"] is None for adr in real_proposed.values())

    # B3: Verify all 38 openspec/changes/archive/** historical-record rows are preserved.
    archived_rows = [
        row
        for row in real_extracted["inventory"]["rows"]
        if row["path"].startswith("openspec/changes/archive/")
    ]
    assert len(archived_rows) == 38
    assert all(row["disposition"] == "historical-record" for row in archived_rows)

    # Part B: Add synthetic Proposed ADR-0029 (avoiding real ADR-0028 slug collision) + Tier 2 docs.
    adr29_rel = "docs/decisions/ADR-0029-synthetic-post-rebase-proposal.md"
    (repo / adr29_rel).write_text(
        "# ADR-0029: Synthetic post-rebase proposal\n\n"
        "- **Status:** Proposed\n"
        "- **Date:** 2026-12-28\n"
        "- **Supersedes:** none\n"
        "- **Closes:** no unresolved decision\n\n"
        "---\n\n"
        "## Context\n\nSynthetic Proposed ADR-0029 fixture.\n",
        encoding="utf-8",
    )
    index_text = (repo / INDEX_PATH).read_text(encoding="utf-8")
    (repo / INDEX_PATH).write_text(
        index_text.replace(
            "| [ADR-0028]",
            "| [ADR-0029](ADR-0029-synthetic-post-rebase-proposal.md) "
            "| Synthetic post-rebase proposal | **Proposed** | `deploy/` | none |\n"
            "| [ADR-0028]",
            1,
        ),
        encoding="utf-8",
    )
    for rel, body in (
        (
            "docs/agents/test-role/README.md",
            "# Role\n\nWaits until U10 is resolved and ADR-0025 is Accepted.\n",
        ),
        (
            "docs/skills/test-skill/SKILL.md",
            "# Skill\n\nReferences ADR-0029 Proposed and U8 open.\n",
        ),
        (
            "docs/operations/synthetic-runbook.md",
            "# Synthetic Runbook\n\nStage B waits until U10 is resolved.\n",
        ),
        (
            "deploy/pi/synthetic-compose.template.yml",
            "# Template aligned with ADR-0029 Proposed and ADR-0002.\nservices: {}\n",
        ),
    ):
        target = repo / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(body, encoding="utf-8")

    proposals_commit = commit_all(repo, "feat: add synthetic Proposed ADR-0029 and Tier 2 files")
    extract_run = subprocess.run(
        [
            "node",
            str(EXTRACT_CLI),
            "--root",
            str(repo),
            "--source",
            TEMPORAL_SOURCE,
            "--proposals-source",
            proposals_commit,
            "--inventory-source",
            proposals_commit,
        ],
        cwd=REPOSITORY_ROOT,
        capture_output=True,
        text=True,
    )
    assert extract_run.returncode == 0, extract_run.stderr
    extracted = cast(dict[str, Any], json.loads(extract_run.stdout))
    proposed = {
        adr["id"]: adr for adr in extracted["state"]["adrs"] if adr["lifecycle"] == "Proposed"
    }
    assert set(proposed) == {"ADR-0020", "ADR-0025", "ADR-0026", "ADR-0027", "ADR-0028", "ADR-0029"}
    assert proposed["ADR-0029"]["resolves"] == []
    inv_paths = {row["path"] for row in extracted["inventory"]["rows"]}
    assert "docs/agents/test-role/README.md" not in inv_paths
    assert "docs/skills/test-skill/SKILL.md" not in inv_paths
    assert "docs/operations/synthetic-runbook.md" not in inv_paths
    assert "deploy/pi/synthetic-compose.template.yml" not in inv_paths
    assert adr29_rel in inv_paths

    # Refresh candidate and verify freshness.mjs returns ok: true.
    write_canonical_json(repo, "tests/fixtures/governance/candidate/state.json", extracted["state"])
    write_canonical_json(
        repo, "tests/fixtures/governance/candidate/source-manifest.json", extracted["manifest"]
    )
    write_canonical_json(
        repo, "tests/fixtures/governance/candidate/consumers.json", extracted["inventory"]
    )
    refreshed_base = commit_all(repo, "chore: refresh candidate for synthetic ADR-0029 base")
    fresh_run, fresh_payload = run_freshness(repo, refreshed_base)
    assert fresh_run.returncode == 0 and fresh_payload["ok"], (fresh_payload, fresh_run.stderr)

    # Part C (B5 pre-activation CLAIMS-less scan): Tier 2 files without CLAIMS matches still fail
    # closed in BOTH freshness.mjs (ADV-G71) and extract.mjs (ADV-G24 / ADV-G22).
    for sneaky_rel, sneaky_body, expected_extract_code in (
        ("docs/operations/claimsless-blocker.md", "# Ops\n\nblockedOn: [L8]\n", "ADV-G24"),
        ("docs/operations/claimsless-count.md", "# Ops\n\nresolvedQuestionCount: 5\n", "ADV-G24"),
        (
            "docs/operations/claimsless-marker.md",
            "# Ops\n\n<!-- governance:begin fake -->\n",
            "ADV-G22",
        ),
    ):
        git(repo, "reset", "--hard", refreshed_base)
        (repo / sneaky_rel).write_text(sneaky_body, encoding="utf-8")
        sneaky_commit = commit_all(repo, "HOSTILE: CLAIMS-less Tier 2 violation")
        f_run, f_payload = run_freshness(repo, sneaky_commit)
        assert f_run.returncode == 1 and not f_payload["ok"], f_payload
        assert "ADV-G71" in {p["code"] for p in f_payload["problems"]}, f_payload["problems"]
        e_run = subprocess.run(
            [
                "node",
                str(EXTRACT_CLI),
                "--root",
                str(repo),
                "--source",
                TEMPORAL_SOURCE,
                "--proposals-source",
                sneaky_commit,
                "--inventory-source",
                sneaky_commit,
            ],
            cwd=REPOSITORY_ROOT,
            capture_output=True,
            text=True,
        )
        assert e_run.returncode == 1 and expected_extract_code in e_run.stderr, e_run.stderr

    # Part D (B3 baseline pinning): EVERY baseline tamper under --proposals-source fails closed.
    def assert_extract_refused(expected_substring: str, message: str) -> None:
        tampered_commit = commit_all(repo, message)
        run = subprocess.run(
            [
                "node",
                str(EXTRACT_CLI),
                "--root",
                str(repo),
                "--source",
                TEMPORAL_SOURCE,
                "--proposals-source",
                tampered_commit,
                "--inventory-source",
                tampered_commit,
            ],
            cwd=REPOSITORY_ROOT,
            capture_output=True,
            text=True,
        )
        assert run.returncode == 1 and expected_substring in run.stderr, (
            message,
            run.returncode,
            run.stderr,
        )

    # D1: Smuggling a manually Accepted ADR-0029 fails ADV-G110.
    git(repo, "reset", "--hard", proposals_commit)
    (repo / adr29_rel).write_text(
        "# ADR-0029: Synthetic post-rebase proposal\n\n"
        "- **Status:** Accepted\n"
        "- **Date:** 2026-12-28\n"
        "- **Accepted:** 2026-12-28\n"
        "- **Deciders:** @fixture-owner\n"
        "- **Supersedes:** none\n"
        "- **Closes:** no unresolved decision\n\n"
        "---\n\n"
        "## Context\n\nSmuggled manual acceptance.\n",
        encoding="utf-8",
    )
    assert_extract_refused("ADV-G110", "HOSTILE: smuggled Accepted ADR-0029")

    # D2: Mutating an existing Accepted ADR byte (ADR-0001) fails ADV-G110.
    git(repo, "reset", "--hard", proposals_commit)
    adr1 = repo / "docs/decisions/ADR-0001-adopt-security-first-architecture.md"
    adr1.write_text(adr1.read_text(encoding="utf-8") + "\n", encoding="utf-8")
    assert_extract_refused("ADV-G110", "HOSTILE: mutated Accepted ADR-0001")

    # D3: Tampering INDEX.md (ADR-0001 Accepted -> Rejected) fails ADV-G110.
    git(repo, "reset", "--hard", proposals_commit)
    idx = repo / INDEX_PATH
    idx_orig = idx.read_text(encoding="utf-8")
    idx_mutated = idx_orig.replace(
        "| [ADR-0001](ADR-0001-adopt-security-first-architecture.md) | "
        "Adopt the security-first platform architecture by pinned reference | Accepted |",
        "| [ADR-0001](ADR-0001-adopt-security-first-architecture.md) | "
        "Adopt the security-first platform architecture by pinned reference | Rejected |",
        1,
    )
    assert idx_mutated != idx_orig
    idx.write_text(idx_mutated, encoding="utf-8")
    assert_extract_refused("ADV-G110", "HOSTILE: tampered INDEX.md accepted row")

    # D4: Tampering D7.2c retained semantic knowledge fails check against TEMPORAL_SOURCE.
    git(repo, "reset", "--hard", proposals_commit)
    d72c = repo / "knowledge/platform/governance/decisions.md"
    d72c.write_text(d72c.read_text(encoding="utf-8") + "\nUnauthorized edit.\n", encoding="utf-8")
    assert_extract_refused("D7.2c", "HOSTILE: tampered D7.2c retained knowledge")

    # D5: Tampering unresolved-decisions.md fails ADV-G110.
    git(repo, "reset", "--hard", proposals_commit)
    qfile = repo / QUESTIONS_PATH
    qfile.write_text(qfile.read_text(encoding="utf-8") + "\nTampered U10.\n", encoding="utf-8")
    assert_extract_refused("ADV-G110", "HOSTILE: tampered unresolved-decisions.md")

    # D6: Tampering design.md program table (dropping runner/L8 from runner/L9) fails ADV-G110.
    git(repo, "reset", "--hard", proposals_commit)
    design = repo / "openspec/changes/governance-state-substrate/design.md"
    design_text = design.read_text(encoding="utf-8")
    mutated_design = design_text.replace(
        "| `runner/L9` | implementation-landing | `runner/L8`, `runner/GATE-U4` |",
        "| `runner/L9` | implementation-landing | `runner/GATE-U4` |",
        1,
    )
    assert mutated_design != design_text
    design.write_text(mutated_design, encoding="utf-8")
    assert_extract_refused("ADV-G110", "HOSTILE: dropped runner/L8 from runner/L9 in design.md")

    # D7: Tampering an archived historical completion artifact fails ADV-G110.
    git(repo, "reset", "--hard", proposals_commit)
    hist_member = repo / "openspec/changes/archive/2026-09-13-runner-image-lineage/proposal.md"
    hist_member.write_text(
        hist_member.read_text(encoding="utf-8") + "\nTampered archive.\n", encoding="utf-8"
    )
    assert_extract_refused("ADV-G110", "HOSTILE: tampered historical completion archive")
