"""Scope-2 task 3.1 — the TypeScript 7 compatibility audit & post-cutover admission.

THE RISK THIS COVERS. After the Scope-2 cutover the normal compiler is
TypeScript 7, but the architecture import gate keeps parsing every repository
file with the traditional TypeScript 6 API through the bounded compatibility
seam. Those are two different parsers reading the same source.

If TypeScript 7 accepts syntax that TypeScript 6 merely RECOVERS from, the gate
can parse a file, report no error, and simply not see an import. A forbidden
edge would then disappear through parser recovery rather than being refused --
silently, with the gate green.

So for every TypeScript-7-accepted construct the required property is:

    the TS6 parser extracts the governed edge
      OR
    it reports a syntax error, and the gate fails closed on that

Never both absent. "The gate is green" is not evidence when the question is
whether the gate could see the thing at all.

TWO DISTINCT OBLIGATIONS LIVE HERE:

1. **Immutable historical 3.1 baseline verification.**
   `tests/evidence/ts7-compatibility-audit.json` and `tests/fixtures/ts7-language/*.ts`
   are frozen historical evidence and must never be silently edited. Every
   surviving baseline config (`SURVIVES_TO_TS7`), baseline compiler command
   identity + body, baseline compiler option, and generator identity must remain
   intact (`RETIRES_IN_3_4` may be absent ONLY because `packages/eslint-config/`
   was actually retired).

2. **Rule-based post-cutover workspace admission (zero package-specific bypass).**
   Legitimate workspace growth after the cutover is admitted strictly by rule:
   any post-baseline `tsconfig*.json` or `tsc` script must belong to a registered
   workspace member placed in `scripts/workspace-model.mjs`, parse cleanly as
   JSON/JSONC, chain to an audited `@secure-home/tsconfig` export, use ONLY
   audited `compilerOptions` keys, pass live TypeScript 7.0.2 validation
   (`tsc --showConfig` and config-diagnostic checking), use approved TypeScript 7
   CLI command shapes, declare zero runtime compiler dependencies, and introduce
   zero unadmitted `typescript` / `@typescript/typescript6` source imports.
"""

from __future__ import annotations

import hashlib
import json
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Any

import pytest

REPO = Path(__file__).resolve().parents[1]
GATE = REPO / "scripts" / "check-source-imports.mjs"
WORKSPACE_CHECK = REPO / "scripts" / "check-workspace.mjs"
WORKSPACE_MODEL = REPO / "scripts" / "workspace-model.mjs"
TSC = REPO / "node_modules" / ".bin" / "tsc"
FIXTURES = REPO / "tests" / "fixtures" / "ts7-language"

EVIDENCE_REL = "tests/evidence/ts7-compatibility-audit.json"
EVIDENCE_PATH = REPO / EVIDENCE_REL
# Exact immutable identity of the Scope-2 task-3.1 audit evidence.
EVIDENCE_SHA256 = "d860133a10c0ee9a277517d905fd1dab3119e2f66b81acf6e1683ffcde6313a1"
EVIDENCE_GIT_BLOB = "8cea9647372720db5a43c3e4fae12d2031320e92"

GOVERNED_EDGE = "@secure-home/contracts"

EVIDENCE: dict[str, Any] = json.loads(EVIDENCE_PATH.read_text())

# Package FAMILIES, not exact names. TypeScript 7 exposes the traditional API
# behind `typescript/unstable/*`, so a subpath import is a real consumer of the
# normal compiler API and an exact-name check would not see it.
NORMAL_COMPILER = "typescript"
COMPATIBILITY_SEAM = "@typescript/typescript6"
EXPECTED_SEAM_CONSUMER = "scripts/check-source-imports.mjs"

# Compatibility answers a question about TypeScript 7. Lifecycle answers a
# question about the accepted task sequence. They were one field, which made
# "it is going away" a substitute for "it works" -- two different facts, and a
# config can truthfully carry both.
COMPATIBILITY_RESULTS = {
    "TS7_TYPECHECK_PASS": "typecheckedConfigs",
    "TS7_EMIT_PASS": "emittedConfigs",
    "TS7_CONFIG_PARSE_PASS": "configParsedConfigs",
}
LIFECYCLES = {"SURVIVES_TO_TS7", "RETIRES_IN_3_4"}
RETIREMENT_SCOPE = "packages/eslint-config/"

# Workspace member discovery roots (matching pnpm-workspace.yaml and
# scripts/workspace-model.mjs MEMBER_GLOBS).
MEMBER_GLOBS = (
    "services",
    "services/workers",
    "apps",
    "packages",
    "agents",
    "agents/adapters/coding",
    "agents/implementations/typescript",
)
DEPLOYABLE_ROOTS = frozenset({"services", "apps"})
RUNTIME_DEP_FIELDS = ("dependencies", "peerDependencies", "optionalDependencies")

# Closed set of approved TypeScript 7 CLI invocations for post-baseline
# workspace members. Arbitrary CLI flags, compiler overrides, or unaudited
# script shapes are rejected fail-closed.
APPROVED_POST_BASELINE_COMMANDS: dict[str, frozenset[str]] = {
    "typecheck": frozenset(
        {
            "tsc --noEmit",
            "pnpm run deps && tsc --noEmit",
        }
    ),
    "build": frozenset(
        {
            "tsc -p tsconfig.build.json",
            "pnpm run deps && tsc -p tsconfig.build.json",
            "tsc --noEmit",
            "pnpm run deps && tsc --noEmit",
        }
    ),
}

_TSC_SCRIPT_RE = re.compile(r"\btsc6?\b")
_TS_JSON_DIAGNOSTIC_RE = re.compile(r"^[^(\n]+\.json\(\d+,\d+\):\s*error TS\d+:")
_TS_CONFIG_DIAGNOSTIC_RE = re.compile(r"^error TS(?:5\d{3}|6\d{3}|18002):")


def _report(root: Path, *, gate: Path = GATE) -> dict[str, dict[str, list[Any]]]:
    result = subprocess.run(
        ["node", str(gate), "--report-loads", str(root)],
        capture_output=True,
        text=True,
        cwd=REPO,
    )
    assert result.returncode == 0, result.stderr
    parsed: dict[str, dict[str, list[Any]]] = json.loads(result.stdout)
    return parsed


def _family(specifier: str, package: str) -> bool:
    return specifier == package or specifier.startswith(f"{package}/")


def _tracked(pattern: str | None = None, *, root: Path = REPO) -> list[str]:
    cmd = ["git", "ls-files"] if pattern is None else ["git", "ls-files", pattern]
    return subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        cwd=root,
        check=True,
    ).stdout.split()


def _strip_jsonc_comments(text: str) -> str:
    """Remove JSONC `//` and `/* ... */` comments outside string literals.

    String-aware so URLs such as `"https://json.schemastore.org/tsconfig"` are
    preserved verbatim while unterminated block comments fail closed.
    """
    out: list[str] = []
    i = 0
    length = len(text)
    in_string = False
    escaped = False

    while i < length:
        ch = text[i]
        if in_string:
            out.append(ch)
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == '"':
                in_string = False
            i += 1
            continue

        if ch == '"':
            in_string = True
            out.append(ch)
            i += 1
            continue

        if ch == "/" and i + 1 < length:
            nxt = text[i + 1]
            if nxt == "/":
                i += 2
                while i < length and text[i] != "\n":
                    i += 1
                continue
            if nxt == "*":
                end = text.find("*/", i + 2)
                if end == -1:
                    raise ValueError("unterminated block comment in JSONC")
                i = end + 2
                continue

        out.append(ch)
        i += 1

    return "".join(out)


def _reject_duplicate_json_keys(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    """Fail closed on duplicate JSON object keys at any nesting level.

    TypeScript 7 deep-merges duplicate `compilerOptions` objects while Python's
    default `json.loads` silently keeps only the last key, which would let a
    duplicate object smuggle unaudited options past static inspection.
    """
    obj: dict[str, Any] = {}
    for key, value in pairs:
        if key in obj:
            raise ValueError(f"duplicate JSON key: {key!r}")
        obj[key] = value
    return obj


def _loads_strict_json(text: str) -> Any:
    """Parse JSON while rejecting duplicate object keys at any nesting level."""
    return json.loads(text, object_pairs_hook=_reject_duplicate_json_keys)


def _parse_tsconfig(path: Path) -> dict[str, Any]:
    """Parse a tsconfig JSON/JSONC file strictly; reject malformed inputs."""
    if path.is_symlink() or not path.is_file():
        raise ValueError(f"{path}: expected a regular file")
    stripped = _strip_jsonc_comments(path.read_text(encoding="utf-8"))
    try:
        parsed = _loads_strict_json(stripped)
    except json.JSONDecodeError as exc:
        raise ValueError(f"malformed JSON/JSONC: {exc}") from exc
    if not isinstance(parsed, dict):
        raise ValueError(f"expected JSON object root, got {type(parsed).__name__}")
    return parsed


def _verify_evidence_integrity(
    evidence_path: Path,
    fixtures_dir: Path,
    *,
    expected_evidence_sha256: str = EVIDENCE_SHA256,
) -> list[str]:
    """Verify historical 3.1 audit JSON and language fixture bytes are intact."""
    problems: list[str] = []
    if evidence_path.is_symlink() or not evidence_path.is_file():
        return [f"{evidence_path}: historical audit evidence must be a regular file"]

    actual_sha = hashlib.sha256(evidence_path.read_bytes()).hexdigest()
    if actual_sha != expected_evidence_sha256:
        problems.append(
            f"{evidence_path.name}: historical audit evidence was modified "
            f"(expected SHA-256 {expected_evidence_sha256}, got {actual_sha})"
        )

    try:
        doc = _loads_strict_json(evidence_path.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, ValueError) as exc:
        problems.append(f"{evidence_path.name}: invalid JSON ({exc})")
        return problems

    frozen_fixtures: dict[str, str] = doc.get("probeResults", {}).get("ts7LanguageFixtures", {})
    if fixtures_dir.is_symlink() or not fixtures_dir.is_dir():
        problems.append(f"{fixtures_dir}: language fixture directory must be a real directory")
        return problems

    on_disk: dict[str, str] = {}
    for path in sorted(fixtures_dir.glob("*.ts")):
        if path.is_symlink() or not path.is_file():
            problems.append(f"{path.name}: fixture must be a regular file")
            continue
        on_disk[path.name] = hashlib.sha256(path.read_bytes()).hexdigest()

    if on_disk != frozen_fixtures:
        missing = sorted(set(frozen_fixtures) - set(on_disk))
        extra = sorted(set(on_disk) - set(frozen_fixtures))
        changed = sorted(
            name
            for name in set(frozen_fixtures) & set(on_disk)
            if on_disk[name] != frozen_fixtures[name]
        )
        problems.append(
            "TypeScript 7 language fixtures changed after the 3.1 probe "
            f"(missing={missing}, extra={extra}, changed={changed})"
        )
    return problems


def _workspace_model_layers(root: Path = REPO) -> dict[str, int]:
    """Read `LAYERS` from the repository's single workspace-model authority."""
    model_script = root / "scripts" / "workspace-model.mjs"
    if not model_script.is_file():
        model_script = WORKSPACE_MODEL
    result = subprocess.run(
        ["node", str(model_script), "--json"],
        capture_output=True,
        text=True,
        cwd=root,
        check=True,
    )
    payload: dict[str, Any] = json.loads(result.stdout)
    return {str(k): int(v) for k, v in payload["layers"].items()}


def _registered_workspace_members(root: Path = REPO) -> set[str]:
    """Concrete workspace members with `package.json` AND placed in `workspace-model.mjs`."""
    layers = _workspace_model_layers(root)
    registered: set[str] = set()
    for glob in MEMBER_GLOBS:
        parent = root / glob
        if not parent.is_dir():
            continue
        for entry in sorted(parent.iterdir()):
            if not entry.is_dir() or not (entry / "package.json").is_file():
                continue
            rel = f"{glob}/{entry.name}"
            top = rel.split("/", 1)[0]
            if top in DEPLOYABLE_ROOTS or rel in layers:
                registered.add(rel)
    return registered


def _owning_member(rel: str, registered_members: set[str]) -> str | None:
    """Return the longest-matching registered workspace member owning `rel`."""
    matches = [m for m in registered_members if rel.startswith(f"{m}/")]
    if not matches:
        return None
    return max(matches, key=len)


def _shared_tsconfig_exports(root: Path = REPO) -> dict[str, str]:
    """Map exported `@secure-home/tsconfig/<subpath>` specifiers to repo-relative files."""
    manifest = root / "packages" / "tsconfig" / "package.json"
    exports: dict[str, str] = _loads_strict_json(manifest.read_text(encoding="utf-8"))["exports"]
    return {
        f"@secure-home/tsconfig/{key.removeprefix('./')}": (
            "packages/tsconfig/" + value.removeprefix("./")
        )
        for key, value in exports.items()
    }


def _compiler_commands(
    root: Path = REPO, manifests: list[str] | None = None
) -> dict[tuple[str, str], str]:
    found: dict[tuple[str, str], str] = {}
    targets = _tracked("*package.json", root=root) if manifests is None else manifests
    for rel in targets:
        raw_scripts = _loads_strict_json((root / rel).read_text(encoding="utf-8")).get("scripts")
        scripts = raw_scripts if isinstance(raw_scripts, dict) else {}
        for name, body in scripts.items():
            if isinstance(body, str) and _TSC_SCRIPT_RE.search(body):
                found[(rel, name)] = body
    return found


def _compiler_config_surface(root: Path = REPO) -> set[str]:
    """The compiler-config surface, built semantically.

    A glob like `*tsconfig*.json` matches on the whole path, so
    `packages/tsconfig/package.json` was being counted as a TypeScript config
    because of its DIRECTORY name. It is a package manifest; the compiler-command
    inventory governs it. The surface is instead: tracked files whose BASENAME is
    `tsconfig*.json`, plus the shared config JSONs `packages/tsconfig` exports.
    """
    tracked = _tracked(root=root)
    by_basename = {
        t for t in tracked if Path(t).name.startswith("tsconfig") and t.endswith(".json")
    }
    shared = set(_shared_tsconfig_exports(root).values())
    return by_basename | shared


def _validate_extends_chain(
    root: Path,
    rel: str,
    member_rel: str,
    allowed_shared: set[str],
    frozen_options: set[str],
    *,
    _seen: frozenset[str] = frozenset(),
) -> list[str]:
    """Verify a post-baseline tsconfig chains cleanly to `@secure-home/tsconfig`
    and uses only audited `compilerOptions` keys at every hop."""
    problems: list[str] = []
    if rel in _seen:
        return [f"{rel}: circular tsconfig `extends` chain"]

    try:
        parsed = _parse_tsconfig(root / rel)
    except ValueError as exc:
        return [f"{rel}: {exc}"]

    raw_opts = parsed.get("compilerOptions")
    if raw_opts is not None:
        if not isinstance(raw_opts, dict):
            problems.append(f"{rel}: `compilerOptions` must be a JSON object")
        else:
            unaudited = sorted(set(raw_opts) - frozen_options)
            if unaudited:
                problems.append(
                    f"{rel}: uses unaudited compilerOptions outside the 3.1 audit: {unaudited}"
                )

    raw_extends = parsed.get("extends")
    if isinstance(raw_extends, str):
        extends_list = [raw_extends]
    elif (
        isinstance(raw_extends, list)
        and raw_extends
        and all(isinstance(item, str) for item in raw_extends)
    ):
        extends_list = list(raw_extends)
    else:
        problems.append(
            f"{rel}: must declare `extends` chaining to an audited @secure-home/tsconfig export"
        )
        return problems

    member_root = (root / member_rel).resolve()
    root_resolved = root.resolve()

    for ext in extends_list:
        if not ext.strip():
            problems.append(f"{rel}: empty `extends` entry")
            continue
        if ext.startswith("@secure-home/tsconfig/"):
            if ".." in ext or ext not in allowed_shared:
                problems.append(
                    f"{rel}: extends {ext!r}, which is not an audited export of "
                    f"@secure-home/tsconfig ({sorted(allowed_shared)})"
                )
            continue
        if ext.startswith(("./", "../")):
            raw_target = (root / rel).parent / ext
            if raw_target.is_symlink():
                problems.append(f"{rel}: relative extends {ext!r} must not follow a symlink")
                continue
            target = raw_target.resolve()
            if not target.is_relative_to(member_root):
                problems.append(
                    f"{rel}: relative extends {ext!r} escapes workspace member {member_rel}"
                )
                continue
            if not target.is_file():
                problems.append(f"{rel}: relative extends {ext!r} does not exist")
                continue
            if not (target.name.startswith("tsconfig") and target.name.endswith(".json")):
                problems.append(
                    f"{rel}: relative extends {ext!r} must target a sibling tsconfig*.json, "
                    "not an arbitrary JSON file"
                )
                continue
            target_rel = target.relative_to(root_resolved).as_posix()
            problems.extend(
                _validate_extends_chain(
                    root,
                    target_rel,
                    member_rel,
                    allowed_shared,
                    frozen_options,
                    _seen=_seen | {rel},
                )
            )
            continue

        problems.append(
            f"{rel}: extends {ext!r} is unanchored — post-baseline configs must chain "
            "to an audited @secure-home/tsconfig export"
        )

    return problems


def _validate_config_with_ts7(root: Path, rel: str, *, tsc_bin: Path = TSC) -> list[str]:
    """Validate a post-baseline tsconfig against live TypeScript 7.0.2.

    Runs BOTH:
      1. `tsc --showConfig -p <rel>` (must exit 0, empty stderr, valid JSON with
         a non-empty resolved `compilerOptions` object — TS 7.0.2 silently emits
         `compilerOptions: {}` on broken extends or malformed JSON).
      2. `tsc --noEmit --pretty false -p <rel>` inspected specifically for
         config-level diagnostics (`.json(line,col): error TS...` or unlocated
         `error TS5xxx`/`TS6xxx`/`TS18002`), catching invalid values for audited
         option keys (e.g. `"target": "ES9999"`) that `--showConfig` ignores.
    """
    if not tsc_bin.is_file():
        return [f"{rel}: authoritative tsc binary is missing at {tsc_bin}"]

    show = subprocess.run(
        [str(tsc_bin), "--showConfig", "-p", rel],
        capture_output=True,
        text=True,
        cwd=root,
        check=False,
    )
    if show.returncode != 0 or show.stderr.strip():
        detail = (show.stderr or show.stdout).strip()
        return [f"{rel}: `tsc --showConfig` failed (rc={show.returncode}): {detail}"]

    try:
        resolved = json.loads(show.stdout)
    except json.JSONDecodeError as exc:
        return [f"{rel}: `tsc --showConfig` emitted invalid JSON: {exc}"]

    resolved_opts = resolved.get("compilerOptions") if isinstance(resolved, dict) else None
    if not isinstance(resolved_opts, dict) or not resolved_opts:
        return [f"{rel}: `tsc --showConfig` resolved empty compilerOptions (broken config/extends)"]

    with tempfile.TemporaryDirectory(prefix="ts7-config-validate-") as scratch_dir:
        build_info = Path(scratch_dir) / "tsconfig.tsbuildinfo"
        check = subprocess.run(
            [
                str(tsc_bin),
                "--noEmit",
                "--pretty",
                "false",
                "--tsBuildInfoFile",
                str(build_info),
                "-p",
                rel,
            ],
            capture_output=True,
            text=True,
            cwd=root,
            check=False,
        )
    combined = f"{check.stdout}\n{check.stderr}"
    config_errors = [
        line.strip()
        for line in combined.splitlines()
        if _TS_JSON_DIAGNOSTIC_RE.match(line.strip())
        or _TS_CONFIG_DIAGNOSTIC_RE.match(line.strip())
    ]
    if config_errors:
        return [f"{rel}: TypeScript 7 config diagnostics: {config_errors}"]
    return []


def _compiler_config_problems(
    root: Path,
    baseline: set[str],
    dispositions: dict[str, dict[str, str]],
    current: set[str],
    *,
    scope_exists: bool,
    registered_members: set[str],
    allowed_shared: set[str],
    frozen_options: set[str],
    validate_live: bool = True,
    tsc_bin: Path = TSC,
) -> list[str]:
    """Enforce BOTH historical 3.1 baseline integrity AND post-baseline admission."""
    problems: list[str] = []

    # 1. Immutable historical 3.1 baseline preservation.
    for path in sorted(baseline):
        if path in current:
            continue
        record = dispositions[path]
        if record["lifecycle"] != "RETIRES_IN_3_4":
            problems.append(f"{path} left the surface but is marked {record['lifecycle']}")
        elif scope_exists:
            problems.append(
                f"{path} is missing while {RETIREMENT_SCOPE} still exists — that is a file "
                "disappearing, not task 3.4 retiring a package"
            )

    for path, record in sorted(dispositions.items()):
        if record["lifecycle"] == "SURVIVES_TO_TS7" and path not in current:
            problems.append(f"{path} must survive to the cutover but is absent")

    # 2. Rule-based admission for post-baseline compiler configs.
    for rel in sorted(current - baseline):
        member_rel = _owning_member(rel, registered_members)
        if member_rel is None:
            problems.append(
                f"{rel}: post-baseline compiler config does not belong to a registered "
                "workspace member in scripts/workspace-model.mjs"
            )
            continue

        chain_problems = _validate_extends_chain(
            root, rel, member_rel, allowed_shared, frozen_options
        )
        if chain_problems:
            problems.extend(chain_problems)
            continue

        if validate_live:
            problems.extend(_validate_config_with_ts7(root, rel, tsc_bin=tsc_bin))

    return problems


def _command_baseline_problems(
    frozen: dict[tuple[str, str], str],
    current: dict[tuple[str, str], str],
    scope_exists: bool,
    *,
    registered_members: set[str] | None = None,
    root: Path | None = None,
) -> list[str]:
    """Lifecycle-aware 3.1 baseline rule PLUS rule-based post-baseline admission.

    Baseline commands must never silently disappear (except inside
    `packages/eslint-config/` once retired) and their bodies must remain
    byte-identical. Post-baseline commands are admitted strictly by rule: they
    must belong to a registered workspace member and use an approved TypeScript 7
    CLI command shape.
    """
    problems: list[str] = []

    # 1. Baseline command preservation (identity + exact body).
    for manifest, script in sorted(set(frozen) - set(current)):
        if not manifest.startswith(RETIREMENT_SCOPE):
            problems.append(
                f"{manifest}:{script} left the compiler surface, and it is not inside the "
                f"{RETIREMENT_SCOPE}** retirement scope. A command disappearing on its own is "
                "a defect, not a lifecycle"
            )
        elif not scope_exists:
            continue
        else:
            problems.append(
                f"{manifest}:{script} is missing while {RETIREMENT_SCOPE} still exists — that "
                "is a script disappearing, not task 3.4 retiring a package"
            )

    changed = sorted(k for k in frozen if k in current and current[k] != frozen[k])
    if changed:
        problems.append(f"compiler command bodies changed: {changed}")

    # 2. Post-baseline compiler command admission (zero package-specific bypass).
    members = set() if registered_members is None else registered_members
    for manifest, script in sorted(set(current) - set(frozen)):
        body = current[(manifest, script)]
        member_rel = Path(manifest).parent.as_posix()
        if member_rel not in members or manifest != f"{member_rel}/package.json":
            problems.append(
                f"{manifest}:{script} appeared after the 3.1 baseline outside any registered "
                "workspace member"
            )
            continue

        allowed_bodies = APPROVED_POST_BASELINE_COMMANDS.get(script)
        if allowed_bodies is None or body not in allowed_bodies:
            problems.append(
                f"{manifest}:{script} has unapproved post-baseline compiler command body {body!r}"
            )
            continue

        if root is not None and (root / manifest).is_file():
            raw_scripts = _loads_strict_json((root / manifest).read_text(encoding="utf-8")).get(
                "scripts"
            )
            manifest_scripts = raw_scripts if isinstance(raw_scripts, dict) else {}
            if body.startswith("pnpm run deps && ") and "deps" not in manifest_scripts:
                problems.append(
                    f"{manifest}:{script} invokes `pnpm run deps` but manifest declares no `deps` "
                    "script"
                )
            if (
                "-p tsconfig.build.json" in body
                and not (root / member_rel / "tsconfig.build.json").is_file()
            ):
                problems.append(
                    f"{manifest}:{script} targets tsconfig.build.json, which does not exist in "
                    f"{member_rel}"
                )
            if "--noEmit" in body and not (root / member_rel / "tsconfig.json").is_file():
                problems.append(
                    f"{manifest}:{script} runs `tsc --noEmit` without a tsconfig.json in "
                    f"{member_rel}"
                )

    return problems


def _compiler_option_problems(
    root: Path,
    baseline_configs: set[str],
    current_configs: set[str],
    frozen_options: set[str],
) -> list[str]:
    """Verify zero unaudited compilerOptions exist and baseline options stay intact."""
    problems: list[str] = []
    baseline_seen: set[str] = set()
    all_seen: set[str] = set()

    for rel in sorted(current_configs):
        try:
            parsed = _parse_tsconfig(root / rel)
        except ValueError as exc:
            problems.append(f"{rel}: unreadable compilerOptions ({exc})")
            continue
        raw_opts = parsed.get("compilerOptions", {})
        if not isinstance(raw_opts, dict):
            problems.append(f"{rel}: `compilerOptions` must be a JSON object")
            continue
        keys = set(raw_opts)
        all_seen |= keys
        if rel in baseline_configs:
            baseline_seen |= keys

    added = sorted(all_seen - frozen_options)
    if added:
        problems.append(f"unaudited compilerOptions entered the workspace surface: {added}")
    removed = sorted(frozen_options - baseline_seen)
    if removed:
        problems.append(
            f"audited baseline compilerOptions disappeared from baseline configs: {removed}"
        )
    return problems


def _compiler_api_source_problems(
    root: Path,
    *,
    expected_seam_consumers: set[str] | None = None,
    gate: Path = GATE,
) -> list[str]:
    """Verify the AST load-site inventory keeps the compiler API strictly bounded."""
    expected = (
        {EXPECTED_SEAM_CONSUMER} if expected_seam_consumers is None else expected_seam_consumers
    )
    report = _report(root, gate=gate)
    problems: list[str] = []

    seam = sorted(
        name
        for name, sites in report.items()
        if any(_family(s, COMPATIBILITY_SEAM) for s in sites["specifiers"])
    )
    if set(seam) != expected:
        problems.append(
            f"compatibility seam consumers mismatch: expected {sorted(expected)}, found {seam}"
        )

    direct = sorted(
        name
        for name, sites in report.items()
        if any(
            _family(s, NORMAL_COMPILER) and not _family(s, COMPATIBILITY_SEAM)
            for s in sites["specifiers"]
        )
    )
    if direct:
        problems.append(f"direct normal-compiler API consumers exist: {direct}")

    return problems


def _compiler_runtime_dependency_problems(root: Path, manifests: list[str]) -> list[str]:
    """Refuse compiler packages in runtime deps (or the seam in member devDeps)."""
    problems: list[str] = []
    for rel in sorted(manifests):
        path = root / rel
        try:
            pkg = _loads_strict_json(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError, ValueError) as exc:
            problems.append(f"{rel}: unreadable package.json ({exc})")
            continue
        if not isinstance(pkg, dict):
            problems.append(f"{rel}: package.json must be a JSON object")
            continue

        for field in RUNTIME_DEP_FIELDS:
            deps = pkg.get(field) or {}
            if not isinstance(deps, dict):
                continue
            for dep in sorted(deps):
                if _family(dep, NORMAL_COMPILER) or _family(dep, COMPATIBILITY_SEAM):
                    problems.append(
                        f"{rel}: {field}.{dep} declares a compiler package as a runtime dependency"
                    )

        if rel != "package.json":
            dev_deps = pkg.get("devDependencies") or {}
            if isinstance(dev_deps, dict):
                for dep in sorted(dev_deps):
                    if _family(dep, COMPATIBILITY_SEAM):
                        problems.append(
                            f"{rel}: devDependencies.{dep} is forbidden in workspace members "
                            "(only repository root hosts the singleton compatibility seam)"
                        )

    return problems


def _frozen_commands() -> dict[tuple[str, str], str]:
    return {
        (c["manifest"], c["script"]): c["body"] for c in EVIDENCE["surface"]["compilerCommands"]
    }


# --- fixture corpus & parser invariant --------------------------------------


@pytest.fixture(scope="module")
def fixture_report() -> dict[str, dict[str, list[Any]]]:
    report = _report(FIXTURES)
    assert report, "no TypeScript 7 language fixtures were inventoried"
    return report


def test_every_ts7_fixture_is_inventoried(fixture_report: dict[str, Any]) -> None:
    """The corpus is the audit's subject; a vanished fixture weakens every case."""
    on_disk = {p.name for p in FIXTURES.glob("*.ts")}
    assert on_disk, "the TypeScript 7 fixture corpus is empty"
    assert set(fixture_report) == on_disk, (
        f"inventoried={sorted(fixture_report)} on_disk={sorted(on_disk)}"
    )


def test_a_governed_edge_cannot_vanish_through_parser_recovery(
    fixture_report: dict[str, Any],
) -> None:
    """THE INVARIANT: extracted, or refused. Never silently absent."""
    for name, sites in sorted(fixture_report.items()):
        extracted = GOVERNED_EDGE in sites["specifiers"]
        refused = len(sites["syntaxErrors"]) > 0
        assert extracted or refused, (
            f"{name}: the TypeScript 6 parser neither extracted the governed edge "
            f"{GOVERNED_EDGE} nor reported a syntax error. A TypeScript 7 file "
            "would pass the architecture gate with its import invisible"
        )


def test_the_audit_corpus_covers_the_constructs_that_were_probed(
    fixture_report: dict[str, Any],
) -> None:
    """Freezing WHICH constructs were audited, not merely that some were."""
    expected = {
        "using-declaration.ts",
        "await-using.ts",
        "const-type-parameter.ts",
        "accessor-keyword.ts",
        "satisfies-operator.ts",
        "modern-decorator.ts",
        "import-attributes.ts",
        "import-defer.ts",
        "explicit-resource-management.ts",
    }
    assert set(fixture_report) == expected


# --- immutable historical evidence integrity --------------------------------


def test_historical_audit_evidence_is_immutable() -> None:
    """Pin the exact historical 3.1 audit JSON and language fixture bytes."""
    assert _verify_evidence_integrity(EVIDENCE_PATH, FIXTURES) == []
    git_blob = subprocess.run(
        ["git", "rev-parse", f"HEAD:{EVIDENCE_REL}"],
        capture_output=True,
        text=True,
        cwd=REPO,
        check=True,
    ).stdout.strip()
    assert git_blob == EVIDENCE_GIT_BLOB, (
        f"{EVIDENCE_REL}: git blob changed from {EVIDENCE_GIT_BLOB} to {git_blob}"
    )


def test_authoritative_tsc_binary_matches_probed_version() -> None:
    """Live post-baseline config validation must execute against audited TS 7.0.2."""
    assert TSC.is_file(), f"missing authoritative tsc binary at {TSC}"
    result = subprocess.run(
        [str(TSC), "--version"],
        capture_output=True,
        text=True,
        cwd=REPO,
        check=True,
    )
    assert result.stdout.strip() == f"Version {EVIDENCE['probe']['version']}"


# --- the compiler surface this scope must keep working ----------------------


def test_a_package_manifest_is_not_a_compiler_config() -> None:
    """The enumeration must be semantic, not a directory-name coincidence."""
    surface = _compiler_config_surface()
    assert "packages/tsconfig/package.json" not in surface
    assert "packages/tsconfig/package.json" not in EVIDENCE["surface"]["compilerConfigs"]
    # Still governed — as a compiler COMMAND, which is where it belongs.
    commands = {manifest for manifest, _ in _compiler_commands()}
    assert "packages/tsconfig/package.json" in commands


def test_the_compiler_commands_are_exactly_the_audited_identities() -> None:
    """Baseline command identities + bodies stay frozen; new members enter by rule.

    The 3.1 inventory is historical identity and is never rewritten by a later
    task. A baseline command may be absent ONLY because the package it lives in
    was retired (`packages/eslint-config/`), and surviving baseline command
    bodies must match byte for byte. Any post-baseline command must belong to a
    registered workspace member and use an approved TypeScript 7 CLI shape.
    """
    problems = _command_baseline_problems(
        _frozen_commands(),
        _compiler_commands(),
        (REPO / RETIREMENT_SCOPE).exists(),
        registered_members=_registered_workspace_members(REPO),
        root=REPO,
    )
    assert not problems, problems


def test_the_retirement_actually_removed_a_frozen_command() -> None:
    """Otherwise every lifecycle test below is about nothing."""
    inside = {k for k in _frozen_commands() if k[0].startswith(RETIREMENT_SCOPE)}
    assert inside, "the retirement scope held no compiler command"
    assert not (REPO / RETIREMENT_SCOPE).exists(), "the retirement has not happened"
    assert not (inside & set(_compiler_commands())), "the retired commands are still present"


def test_a_non_retired_command_disappearing_is_a_failure() -> None:
    """Mutation: a command outside the retirement scope goes quiet.

    The retirement grants an allowance, and the allowance reaches exactly as
    far as the retirement did. This is the case where a real regression would
    otherwise ride along inside a legitimate removal.
    """
    frozen = _frozen_commands()
    current = _compiler_commands()
    victim = next(k for k in current if not k[0].startswith(RETIREMENT_SCOPE))
    mutated = {k: v for k, v in current.items() if k != victim}
    assert mutated != current, "the mutation did not change the command set"

    problems = _command_baseline_problems(
        frozen,
        mutated,
        scope_exists=False,
        registered_members=_registered_workspace_members(REPO),
    )
    assert any("is not inside the" in p and victim[0] in p for p in problems), problems


def test_the_retired_command_disappearing_alone_is_a_failure() -> None:
    """Mutation: the ESLint typecheck command goes, but its package stays.

    The exact shape of a script being deleted and called a lifecycle. The
    allowance is granted BY the package retirement; with the package still
    present there is no retirement to grant it.
    """
    frozen = _frozen_commands()
    retired = next(k for k in frozen if k[0].startswith(RETIREMENT_SCOPE))
    current = {k: v for k, v in frozen.items() if k != retired}
    assert current != frozen, "the mutation did not change the command set"

    problems = _command_baseline_problems(
        frozen,
        current,
        scope_exists=True,
        registered_members=_registered_workspace_members(REPO),
    )
    assert any("still exists" in p and retired[0] in p for p in problems), problems

    # And the same absence is accepted once the package is genuinely gone.
    assert (
        _command_baseline_problems(
            frozen,
            current,
            scope_exists=False,
            registered_members=_registered_workspace_members(REPO),
        )
        == []
    )


def test_a_surviving_command_may_not_be_edited_by_a_retirement() -> None:
    """Mutation: a body repointed under cover of the removal.

    Retirement removes commands; it does not license editing the ones that
    remain. A script kept by name and repointed is a substitution, which is the
    property the body comparison exists for.
    """
    frozen = _frozen_commands()
    victim = next(k for k in frozen if not k[0].startswith(RETIREMENT_SCOPE))
    current = dict(frozen)
    current[victim] = f"{frozen[victim]} --different"
    assert current[victim] != frozen[victim], "the mutation did not change the body"

    problems = _command_baseline_problems(
        frozen,
        current,
        scope_exists=False,
        registered_members=_registered_workspace_members(REPO),
    )
    assert any("bodies changed" in p for p in problems), problems


def test_an_unregistered_member_command_is_refused_even_after_a_retirement() -> None:
    """Mutation: an unregistered package adds a compiler command.

    Retirement does not open the door to unplaced packages.
    """
    frozen = _frozen_commands()
    current = dict(frozen)
    current[("packages/brand-new/package.json", "typecheck")] = "tsc --noEmit"
    assert current != frozen, "the mutation did not change the command set"

    problems = _command_baseline_problems(
        frozen,
        current,
        scope_exists=False,
        registered_members=_registered_workspace_members(REPO),
    )
    assert any("outside any registered workspace member" in p for p in problems), problems


def test_the_compiler_options_are_exactly_the_audited_set() -> None:
    problems = _compiler_option_problems(
        REPO,
        set(EVIDENCE["surface"]["compilerConfigs"]),
        _compiler_config_surface(REPO),
        set(EVIDENCE["surface"]["compilerOptions"]),
    )
    assert not problems, problems


def test_the_generator_commands_are_exactly_the_audited_identities() -> None:
    frozen = {(g["manifest"], g["script"]) for g in EVIDENCE["surface"]["generatorCommands"]}
    current = {k for k in _compiler_commands() if k[1].startswith("generate")}
    assert current == frozen, f"generator surface changed: {sorted(current)}"


def test_the_traditional_compiler_api_has_exactly_one_consumer() -> None:
    """The seam stays a singleton, matched by package FAMILY.

    TypeScript 7's package main exports only `version`/`versionMajorMinor`; the
    traditional API it needs is behind `./unstable/*`. Matching exact names only
    would let `typescript/unstable/sync` become a direct compiler-API consumer
    without being seen.
    """
    problems = _compiler_api_source_problems(REPO)
    assert not problems, problems


def test_no_manifest_declares_compiler_as_runtime_dependency() -> None:
    """Compiler packages are build tooling, never runtime dependencies."""
    problems = _compiler_runtime_dependency_problems(REPO, _tracked("*package.json"))
    assert not problems, problems


@pytest.mark.parametrize(
    ("label", "specifier"),
    [
        ("a TypeScript 7 unstable subpath", "typescript/unstable/sync"),
        ("the normal compiler package", "typescript"),
        ("a compatibility-seam subpath", "@typescript/typescript6/lib/typescript.js"),
        ("the compatibility seam itself", "@typescript/typescript6"),
    ],
)
def test_an_unadmitted_compiler_api_consumer_is_detected(
    tmp_path: Path, label: str, specifier: str
) -> None:
    """Placed in a member-SHAPED isolated subject, not in the repository.

    `--report-loads` walks whatever root it is given and reports what the AST
    says; it does not consult workspace membership, so nothing about this proof
    needs the real tree. Planting into `packages/errors/src/` did: the file was
    visible to any concurrently running gate, typecheck or formatter for the
    length of the assertion, and survived an interrupt.

    Everything that made it a proof is kept — the REAL gate executes, the
    planted source really exists, the exact specifier is extracted from it, and
    the family classification is applied to that specifier.
    """
    rel = "packages/errors/src/ts7-audit-consumer.ts"
    planted = tmp_path / rel
    planted.parent.mkdir(parents=True, exist_ok=True)
    planted.write_text(f"import * as api from '{specifier}'\nexport const v = api\n")
    assert planted.is_file(), f"{label}: the planted consumer was never written"

    report = _report(tmp_path)
    assert rel in report, f"{label}: the planted consumer was not inventoried"
    seen = report[rel]["specifiers"]
    assert specifier in seen, f"{label}: specifier not extracted, got {seen}"
    assert _family(specifier, NORMAL_COMPILER) or _family(specifier, COMPATIBILITY_SEAM), (
        f"{label}: the family match does not classify {specifier}"
    )

    # The mutation subject was never the repository.
    assert not (REPO / rel).exists(), "the audit planted a consumer in the real member tree"


def test_the_audit_probe_leaves_no_consumer_in_the_repository() -> None:
    """Stated as its own fact, because the old placement's failure mode was a
    file left behind by an interrupted run rather than a failing assertion."""
    assert not (REPO / "packages" / "errors" / "src" / "ts7-audit-consumer.ts").exists()


# --- the frozen TypeScript 7.0.2 probe --------------------------------------


@pytest.mark.parametrize(("compatibility", "result_set"), sorted(COMPATIBILITY_RESULTS.items()))
def test_each_compatibility_claim_matches_its_probe_result_set(
    compatibility: str, result_set: str
) -> None:
    """ONE authority for what was probed.

    `probeResults` and `configDispositions` were two representations of the same
    fact and had already diverged: 18 in one, 20 in the other, kept apart by
    filtering that existed only to preserve the older number. Neither side may
    now claim a success the other does not record.
    """
    claimed = {
        path
        for path, record in EVIDENCE["configDispositions"].items()
        if record["compatibility"] == compatibility
    }
    probed = set(EVIDENCE["probeResults"][result_set])
    assert claimed == probed, (
        f"{compatibility}: claimed-but-not-probed={sorted(claimed - probed)} "
        f"probed-but-not-claimed={sorted(probed - claimed)}"
    )


def test_every_frozen_config_has_exactly_one_compatibility_and_one_lifecycle() -> None:
    """3.1 completes only when no used compiler surface is untested."""
    baseline = set(EVIDENCE["surface"]["compilerConfigs"])
    dispositions = EVIDENCE["configDispositions"]

    assert sorted(dispositions) == sorted(baseline), (
        f"undispositioned={sorted(baseline - set(dispositions))} "
        f"orphaned={sorted(set(dispositions) - baseline)}"
    )
    for path, record in sorted(dispositions.items()):
        assert record["compatibility"] in COMPATIBILITY_RESULTS, path
        assert record["lifecycle"] in LIFECYCLES, path
        assert record.get("compatibilityReason", "").strip(), path


def test_the_probe_result_sets_partition_the_baseline() -> None:
    """Exactly once each: no config probed twice, none missed."""
    baseline = EVIDENCE["surface"]["compilerConfigs"]
    sets = [set(EVIDENCE["probeResults"][name]) for name in COMPATIBILITY_RESULTS.values()]
    union: set[str] = set()
    for s in sets:
        assert union.isdisjoint(s), f"config appears in two probe-result sets: {sorted(union & s)}"
        union |= s
    assert union == set(baseline), (
        f"unprobed={sorted(set(baseline) - union)} extra={sorted(union - set(baseline))}"
    )
    assert len(baseline) == len(set(baseline)), "duplicate identities in the baseline"


def test_only_configs_inside_the_retirement_scope_may_claim_retirement() -> None:
    """Task 3.4 owns exactly `packages/eslint-config/**`."""
    for path, record in sorted(EVIDENCE["configDispositions"].items()):
        if record["lifecycle"] == "RETIRES_IN_3_4":
            assert path.startswith(RETIREMENT_SCOPE), (
                f"{path} claims retirement but is outside {RETIREMENT_SCOPE}, which is the "
                "exact scope task 3.4 owns"
            )
            assert record.get("lifecycleReason", "").strip(), path
    assert EVIDENCE["lifecycle"]["retirementScope"] == "packages/eslint-config/**"
    assert EVIDENCE["lifecycle"]["retiringTask"] == "3.4"


def test_the_frozen_baseline_still_holds_against_the_working_tree() -> None:
    """Historical 3.1 baseline stays intact; post-baseline configs enter by rule.

    Before 3.4 every baseline config exists. After 3.4 a baseline config may be
    absent ONLY if its lifecycle is `RETIRES_IN_3_4` AND the package retirement
    it belongs to actually happened -- one file vanishing on its own is a defect
    wearing a lifecycle's clothes. Any config added after 3.1 must pass full
    rule-based admission (registered member, valid JSON/JSONC, audited
    `@secure-home/tsconfig` chain, audited `compilerOptions` only, and live TS
    7.0.2 config validation).
    """
    problems = _compiler_config_problems(
        REPO,
        set(EVIDENCE["surface"]["compilerConfigs"]),
        EVIDENCE["configDispositions"],
        _compiler_config_surface(REPO),
        scope_exists=(REPO / RETIREMENT_SCOPE).exists(),
        registered_members=_registered_workspace_members(REPO),
        allowed_shared=set(_shared_tsconfig_exports(REPO)),
        frozen_options=set(EVIDENCE["surface"]["compilerOptions"]),
        validate_live=True,
    )
    assert not problems, problems


def test_the_probe_records_the_exact_compiler_version() -> None:
    assert EVIDENCE["probe"]["version"] == "7.0.2"
    assert EVIDENCE["probe"]["compiler"] == "typescript"


def test_the_audited_compiler_is_now_the_authoritative_one() -> None:
    """3.1 audited 7.0.2 without adopting it; task 3.2 adopted it.

    This guard read the other way around until the cutover — "the pin must
    still be 6.0.3, because the audit does not adopt" — and its own docstring
    named 3.2 as the task that would flip it. Flipped, not deleted: the audit
    probed exactly 7.0.2, so the pin landing on any OTHER version would mean
    the repository adopted a compiler nothing audited.
    """
    catalog = (REPO / "pnpm-workspace.yaml").read_text()
    probed = EVIDENCE["probe"]["version"]
    assert re.search(rf"^  typescript: {re.escape(probed)}$", catalog, re.M), (
        f"the audit probed TypeScript {probed}; the catalog pins something else"
    )


def test_the_probed_generators_still_exist_exactly() -> None:
    frozen = {(g["manifest"], g["script"]) for g in EVIDENCE["probeResults"]["generatorsCompiled"]}
    current = {k for k in _compiler_commands() if k[1].startswith("generate")}
    assert current == frozen


def test_the_probed_fixture_bytes_are_unchanged() -> None:
    """The probe accepted THESE bytes. Editing a fixture silently re-points it."""
    frozen = EVIDENCE["probeResults"]["ts7LanguageFixtures"]
    current = {
        f.name: hashlib.sha256(f.read_bytes()).hexdigest() for f in sorted(FIXTURES.glob("*.ts"))
    }
    assert current == frozen, (
        "TypeScript 7 language fixtures changed after the probe accepted them; "
        "re-run the 3.1 probe and update the frozen evidence together"
    )


def test_every_probe_disposition_is_recorded() -> None:
    """The two probe artefacts and the API-shape finding stay written down."""
    subjects = " ".join(d["subject"] for d in EVIDENCE["dispositions"])
    assert "packages/tsconfig/" in subjects
    assert "apps/web" in subjects
    assert "typescript@7.0.2" in subjects


def test_the_live_compiler_input_of_the_config_package_is_probed() -> None:
    """`packages/tsconfig` runs `tsc --noEmit`, which consumes its own tsconfig.

    It sat in the frozen surface but outside the probe set — an inventory entry
    standing in for evidence, and the reason this closure exists.
    """
    assert ("packages/tsconfig/package.json", "typecheck") in _compiler_commands()
    record = EVIDENCE["configDispositions"]["packages/tsconfig/tsconfig.json"]
    assert record["compatibility"] == "TS7_TYPECHECK_PASS"
    assert record["lifecycle"] == "SURVIVES_TO_TS7"
    assert "packages/tsconfig/tsconfig.json" in EVIDENCE["probeResults"]["typecheckedConfigs"]


@pytest.mark.parametrize(
    "config",
    [
        "packages/tsconfig/base.json",
        "packages/tsconfig/test.json",
        "packages/tsconfig/tsconfig.json",
        "packages/eslint-config/tsconfig.json",
        "packages/eslint-config/tests/fixtures/tsconfig.json",
        "packages/lint-config/tests/fixtures/tsconfig.json",
        "packages/lint-config/tests/lint-subject/tsconfig.json",
    ],
)
def test_each_named_config_is_explicitly_resolved(config: str) -> None:
    """Named because each was ambiguous until it was probed or dispositioned."""
    record = EVIDENCE["configDispositions"][config]
    assert record["compatibility"] in COMPATIBILITY_RESULTS
    assert record["lifecycle"] in LIFECYCLES
    # Compatibility is a measured fact even for a config that will retire.
    assert config in EVIDENCE["probeResults"][COMPATIBILITY_RESULTS[record["compatibility"]]]


def test_retiring_configs_still_carry_measured_compatibility() -> None:
    """Retirement is not an excuse for not knowing.

    `packages/eslint-config/**` leaves before the cutover, but "it is going
    away" answers a lifecycle question, not a compatibility one. Both configs
    were probed anyway.
    """
    retiring = {
        path
        for path, record in EVIDENCE["configDispositions"].items()
        if record["lifecycle"] == "RETIRES_IN_3_4"
    }
    assert retiring == {
        "packages/eslint-config/tsconfig.json",
        "packages/eslint-config/tests/fixtures/tsconfig.json",
    }
    for path in retiring:
        record = EVIDENCE["configDispositions"][path]
        assert path in EVIDENCE["probeResults"][COMPATIBILITY_RESULTS[record["compatibility"]]]


# --- post-cutover workspace extensibility regression suite (R1-R5) ----------
#
# Every regression test runs in an isolated `tmp_path` fixture workspace and
# drives the real workspace/import/compiler checks without ever mutating `REPO`.


def _materialize_isolated_workspace(
    tmp_path: Path,
    name: str,
    *,
    extra_layers: dict[str, int] | None = None,
) -> Path:
    """Create a minimal self-contained workspace copy in `tmp_path`.

    Carries real copies of `scripts/workspace-model.mjs`, `check-workspace.mjs`,
    `check-source-imports.mjs`, and `packages/tsconfig`, plus symlinks inside
    `node_modules/` so real Node/tsc 7.0.2 resolution works offline and fast
    without touching the real repository.
    """
    ws = tmp_path / name
    (ws / "scripts").mkdir(parents=True, exist_ok=True)

    model_text = WORKSPACE_MODEL.read_text(encoding="utf-8")
    if extra_layers:
        additions = "".join(f"  '{rel}': {layer},\n" for rel, layer in sorted(extra_layers.items()))
        anchor = "  // 6 — test helpers may reach anything below them.\n"
        assert anchor in model_text
        model_text = model_text.replace(anchor, additions + anchor, 1)
    (ws / "scripts" / "workspace-model.mjs").write_text(model_text, encoding="utf-8")
    shutil.copy2(WORKSPACE_CHECK, ws / "scripts" / "check-workspace.mjs")
    shutil.copy2(GATE, ws / "scripts" / "check-source-imports.mjs")

    # Shared tsconfig package (copied so the fixture owns its own exports).
    tsconfig_dir = ws / "packages" / "tsconfig"
    tsconfig_dir.mkdir(parents=True, exist_ok=True)
    for cfg_file in (REPO / "packages" / "tsconfig").glob("*.json"):
        shutil.copy2(cfg_file, tsconfig_dir / cfg_file.name)

    # Minimal testing member so packages/tsconfig's devDependency resolves cleanly.
    testing_dir = ws / "packages" / "testing"
    (testing_dir / "src").mkdir(parents=True, exist_ok=True)
    (testing_dir / "package.json").write_text(
        json.dumps(
            {
                "name": "@secure-home/testing",
                "version": "0.0.0",
                "private": True,
                "type": "module",
                "description": "fixture testing helpers",
                "scripts": {
                    "lint": "secure-home-lint src",
                    "typecheck": "tsc --noEmit",
                    "test": "vitest run",
                    "build": "tsc -p tsconfig.build.json",
                },
                "devDependencies": {
                    "@secure-home/tsconfig": "workspace:*",
                    "typescript": "catalog:",
                },
            },
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    (testing_dir / "tsconfig.json").write_text(
        json.dumps({"extends": "@secure-home/tsconfig/test"}, indent=2) + "\n",
        encoding="utf-8",
    )
    (testing_dir / "tsconfig.build.json").write_text(
        json.dumps({"extends": "@secure-home/tsconfig/library"}, indent=2) + "\n",
        encoding="utf-8",
    )
    (testing_dir / "src" / "index.ts").write_text("export const helper = true\n", encoding="utf-8")

    # Minimal contracts member so post-baseline members can exercise inward deps.
    contracts = ws / "packages" / "contracts"
    (contracts / "src").mkdir(parents=True, exist_ok=True)
    (contracts / "package.json").write_text(
        json.dumps(
            {
                "name": "@secure-home/contracts",
                "version": "0.0.0",
                "private": True,
                "type": "module",
                "description": "fixture contracts",
                "scripts": {
                    "lint": "secure-home-lint src",
                    "typecheck": "tsc --noEmit",
                    "test": "vitest run",
                    "build": "tsc -p tsconfig.build.json",
                },
                "devDependencies": {
                    "@secure-home/tsconfig": "workspace:*",
                    "typescript": "catalog:",
                },
            },
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    (contracts / "tsconfig.json").write_text(
        json.dumps({"extends": "@secure-home/tsconfig/test"}, indent=2) + "\n",
        encoding="utf-8",
    )
    (contracts / "tsconfig.build.json").write_text(
        json.dumps({"extends": "@secure-home/tsconfig/library"}, indent=2) + "\n",
        encoding="utf-8",
    )
    (contracts / "src" / "index.ts").write_text(
        "export interface ContractMarker { readonly id: string }\n", encoding="utf-8"
    )

    # Symlink only the two resolved packages into the isolated node_modules/.
    (ws / "node_modules" / "@secure-home").mkdir(parents=True, exist_ok=True)
    (ws / "node_modules" / "@secure-home" / "tsconfig").symlink_to(tsconfig_dir)
    (ws / "node_modules" / "@typescript").symlink_to(REPO / "node_modules" / "@typescript")

    return ws


def _add_member(
    ws: Path,
    rel: str,
    *,
    pkg_name: str,
    scripts: dict[str, str] | None = None,
    dependencies: dict[str, str] | None = None,
    dev_dependencies: dict[str, str] | None = None,
    peer_dependencies: dict[str, str] | None = None,
    optional_dependencies: dict[str, str] | None = None,
    tsconfig: dict[str, Any] | str | None = None,
    tsconfig_build: dict[str, Any] | str | None = None,
    source_code: str = "export const version = '1.0.0'\n",
) -> Path:
    member = ws / rel
    (member / "src").mkdir(parents=True, exist_ok=True)
    manifest: dict[str, Any] = {
        "name": pkg_name,
        "version": "0.0.0",
        "private": True,
        "type": "module",
        "description": f"isolated regression fixture for {pkg_name}",
        "scripts": scripts
        if scripts is not None
        else {
            "lint": "secure-home-lint src",
            "typecheck": "tsc --noEmit",
            "test": "vitest run",
            "build": "tsc -p tsconfig.build.json",
        },
        "devDependencies": dev_dependencies
        if dev_dependencies is not None
        else {
            "@secure-home/tsconfig": "workspace:*",
            "typescript": "catalog:",
        },
    }
    if dependencies is not None:
        manifest["dependencies"] = dependencies
    if peer_dependencies is not None:
        manifest["peerDependencies"] = peer_dependencies
    if optional_dependencies is not None:
        manifest["optionalDependencies"] = optional_dependencies
    (member / "package.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")

    if tsconfig is not None:
        body = tsconfig if isinstance(tsconfig, str) else json.dumps(tsconfig, indent=2) + "\n"
        (member / "tsconfig.json").write_text(body, encoding="utf-8")
    if tsconfig_build is not None:
        body = (
            tsconfig_build
            if isinstance(tsconfig_build, str)
            else json.dumps(tsconfig_build, indent=2) + "\n"
        )
        (member / "tsconfig.build.json").write_text(body, encoding="utf-8")
    (member / "src" / "index.ts").write_text(source_code, encoding="utf-8")
    return member


def _workspace_configs(root: Path) -> set[str]:
    """Discover tsconfig*.json + shared exports under an isolated workspace root."""
    ignored = {"node_modules", ".git", "dist", "build", "coverage", ".venv"}
    found: set[str] = set()
    for path in root.rglob("*.json"):
        rel_parts = path.relative_to(root).parts
        if any(part in ignored for part in rel_parts):
            continue
        if path.name.startswith("tsconfig"):
            found.add(path.relative_to(root).as_posix())
    found |= set(_shared_tsconfig_exports(root).values())
    return found


def _workspace_manifests(root: Path) -> list[str]:
    ignored = {"node_modules", ".git", "dist", "build", "coverage", ".venv"}
    found: list[str] = []
    for path in root.rglob("package.json"):
        rel_parts = path.relative_to(root).parts
        if any(part in ignored for part in rel_parts):
            continue
        found.append(path.relative_to(root).as_posix())
    return sorted(found)


def _surviving_baseline_configs() -> set[str]:
    return {
        path
        for path, rec in EVIDENCE["configDispositions"].items()
        if rec["lifecycle"] == "SURVIVES_TO_TS7"
    }


def _surviving_baseline_commands() -> dict[tuple[str, str], str]:
    return {k: v for k, v in _frozen_commands().items() if not k[0].startswith(RETIREMENT_SCOPE)}


# --- R1: Legitimate new conforming packages are ACCEPTED --------------------


def test_r1_legitimate_new_conforming_package_is_admitted(tmp_path: Path) -> None:
    """R1: a conforming post-baseline package passes workspace, import, and TS7 admission."""
    new_rel = "packages/new-sdk"
    ws = _materialize_isolated_workspace(tmp_path, "r1-conforming", extra_layers={new_rel: 3})
    _add_member(
        ws,
        new_rel,
        pkg_name="@secure-home/new-sdk",
        dependencies={"@secure-home/contracts": "workspace:*"},
        tsconfig={"extends": "@secure-home/tsconfig/test", "compilerOptions": {"noEmit": True}},
        tsconfig_build={
            "extends": "@secure-home/tsconfig/library",
            "compilerOptions": {"composite": False},
        },
        source_code="export function greet(name: string): string {\n  return `hello ${name}`\n}\n",
    )

    # 1. Real workspace & source-import gates accept the new registered member.
    ws_check = subprocess.run(
        ["node", str(ws / "scripts" / "check-workspace.mjs"), str(ws)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert ws_check.returncode == 0, ws_check.stdout + ws_check.stderr
    imp_check = subprocess.run(
        ["node", str(ws / "scripts" / "check-source-imports.mjs"), str(ws)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert imp_check.returncode == 0, imp_check.stdout + imp_check.stderr

    registered = _registered_workspace_members(ws)
    assert new_rel in registered

    # 2. Compiler config admission (including real TS 7.0.2 --showConfig and --noEmit).
    new_configs = {f"{new_rel}/tsconfig.json", f"{new_rel}/tsconfig.build.json"}
    config_problems = _compiler_config_problems(
        ws,
        set(EVIDENCE["surface"]["compilerConfigs"]),
        EVIDENCE["configDispositions"],
        _surviving_baseline_configs() | new_configs,
        scope_exists=False,
        registered_members=registered,
        allowed_shared=set(_shared_tsconfig_exports(ws)),
        frozen_options=set(EVIDENCE["surface"]["compilerOptions"]),
        validate_live=True,
    )
    assert config_problems == [], config_problems

    # 3. Compiler command admission.
    new_commands = _compiler_commands(ws, [f"{new_rel}/package.json"])
    assert new_commands == {
        (f"{new_rel}/package.json", "typecheck"): "tsc --noEmit",
        (f"{new_rel}/package.json", "build"): "tsc -p tsconfig.build.json",
    }
    cmd_problems = _command_baseline_problems(
        _frozen_commands(),
        {**_surviving_baseline_commands(), **new_commands},
        scope_exists=False,
        registered_members=registered,
        root=ws,
    )
    assert cmd_problems == [], cmd_problems

    # 4. Audited compilerOptions only across all configs in the isolated workspace.
    ws_cfgs = _workspace_configs(ws)
    assert new_configs <= ws_cfgs
    option_problems = _compiler_option_problems(
        ws,
        ws_cfgs - new_configs,
        ws_cfgs,
        set(EVIDENCE["surface"]["compilerOptions"]),
    )
    # Only the baseline subset present in the fixture contributes to baseline_seen;
    # confirm zero unaudited options and zero unreadable configs were reported.
    assert not [p for p in option_problems if "unaudited" in p or "unreadable" in p], (
        option_problems
    )

    # 5. Zero unadmitted compiler API source imports or runtime dependencies.
    assert _compiler_api_source_problems(ws, gate=ws / "scripts" / "check-source-imports.mjs") == []
    assert _compiler_runtime_dependency_problems(ws, _workspace_manifests(ws)) == []


def test_r1_conforming_package_extending_base_and_sibling_chain_is_admitted(
    tmp_path: Path,
) -> None:
    """R1 (sibling chain + base + deps): zero package-specific allowlist required."""
    new_rel = "agents/adapters/coding/new-adapter"
    ws = _materialize_isolated_workspace(tmp_path, "r1-base-chain", extra_layers={new_rel: 3})
    _add_member(
        ws,
        new_rel,
        pkg_name="@secure-home/adapter-new",
        scripts={
            "lint": "secure-home-lint src",
            "deps": "pnpm --filter @secure-home/contracts run build",
            "typecheck": "pnpm run deps && tsc --noEmit",
            "test": "vitest run",
            "build": "tsc -p tsconfig.build.json",
        },
        tsconfig={
            "extends": "@secure-home/tsconfig/base",
            "compilerOptions": {"noEmit": True},
            "include": ["src"],
        },
        tsconfig_build={
            "extends": "./tsconfig.json",
            "compilerOptions": {
                "noEmit": False,
                "rootDir": "src",
                "outDir": "dist",
            },
        },
        source_code="export const adapterId = 'new-adapter'\n",
    )

    registered = _registered_workspace_members(ws)
    assert new_rel in registered

    new_configs = {f"{new_rel}/tsconfig.json", f"{new_rel}/tsconfig.build.json"}
    assert (
        _compiler_config_problems(
            ws,
            set(EVIDENCE["surface"]["compilerConfigs"]),
            EVIDENCE["configDispositions"],
            _surviving_baseline_configs() | new_configs,
            scope_exists=False,
            registered_members=registered,
            allowed_shared=set(_shared_tsconfig_exports(ws)),
            frozen_options=set(EVIDENCE["surface"]["compilerOptions"]),
            validate_live=True,
        )
        == []
    )

    new_commands = _compiler_commands(ws, [f"{new_rel}/package.json"])
    assert (
        _command_baseline_problems(
            _frozen_commands(),
            {**_surviving_baseline_commands(), **new_commands},
            scope_exists=False,
            registered_members=registered,
            root=ws,
        )
        == []
    )


def test_r1_conforming_package_with_jsonc_schema_and_composite_is_clean(
    tmp_path: Path,
) -> None:
    """R1 (JSONC + $schema + composite): preserves URL strings and leaves no .tsbuildinfo."""
    new_rel = "packages/new-jsonc-sdk"
    ws = _materialize_isolated_workspace(tmp_path, "r1-jsonc", extra_layers={new_rel: 3})
    jsonc_config = (
        "// Package tsconfig with JSONC comments and $schema URL.\n"
        "{\n"
        '  "$schema": "https://json.schemastore.org/tsconfig",\n'
        "  /* Inherit audited test role */\n"
        '  "extends": "@secure-home/tsconfig/test",\n'
        '  "compilerOptions": {\n'
        '    "noEmit": true\n'
        "  }\n"
        "}\n"
    )
    _add_member(
        ws,
        new_rel,
        pkg_name="@secure-home/new-jsonc-sdk",
        tsconfig=jsonc_config,
        tsconfig_build={
            "$schema": "https://json.schemastore.org/tsconfig",
            "extends": "@secure-home/tsconfig/library",
            "compilerOptions": {"composite": True},
        },
        source_code="export const schemaAware = true\n",
    )

    registered = _registered_workspace_members(ws)
    new_configs = {f"{new_rel}/tsconfig.json", f"{new_rel}/tsconfig.build.json"}
    problems = _compiler_config_problems(
        ws,
        set(EVIDENCE["surface"]["compilerConfigs"]),
        EVIDENCE["configDispositions"],
        _surviving_baseline_configs() | new_configs,
        scope_exists=False,
        registered_members=registered,
        allowed_shared=set(_shared_tsconfig_exports(ws)),
        frozen_options=set(EVIDENCE["surface"]["compilerOptions"]),
        validate_live=True,
    )
    assert problems == [], problems
    # Live tsc --noEmit validation must redirect .tsbuildinfo out of the workspace.
    assert list(ws.rglob("*.tsbuildinfo")) == []


# --- R2: Unauthorized historical evidence edits are REJECTED ----------------


@pytest.mark.parametrize(
    "mutation",
    [
        "edit_json_entry",
        "mutate_evidence_bytes",
        "symlink_evidence",
        "symlink_fixtures_dir",
        "mutate_fixture_bytes",
        "delete_fixture",
        "add_fixture",
    ],
)
def test_r2_unauthorized_historical_evidence_edits_are_rejected(
    tmp_path: Path, mutation: str
) -> None:
    """R2: tampering with ts7-compatibility-audit.json or language fixtures fails."""
    ev_copy = tmp_path / "ts7-compatibility-audit.json"
    fx_copy = tmp_path / "ts7-language"
    shutil.copy2(EVIDENCE_PATH, ev_copy)
    shutil.copytree(FIXTURES, fx_copy)

    # Positive control before mutation.
    assert _verify_evidence_integrity(ev_copy, fx_copy) == []

    if mutation == "edit_json_entry":
        doc = json.loads(ev_copy.read_text(encoding="utf-8"))
        doc["surface"]["compilerOptions"].append("experimentalDecoratorsExtra")
        ev_copy.write_text(json.dumps(doc, indent=2) + "\n", encoding="utf-8")
    elif mutation == "mutate_evidence_bytes":
        ev_copy.write_bytes(ev_copy.read_bytes() + b"\n")
    elif mutation == "symlink_evidence":
        ev_copy.unlink()
        ev_copy.symlink_to(EVIDENCE_PATH)
    elif mutation == "symlink_fixtures_dir":
        shutil.rmtree(fx_copy)
        fx_copy.symlink_to(FIXTURES)
    elif mutation == "mutate_fixture_bytes":
        target = fx_copy / "using-declaration.ts"
        target.write_text(target.read_text(encoding="utf-8") + "// tampered\n", encoding="utf-8")
    elif mutation == "delete_fixture":
        (fx_copy / "using-declaration.ts").unlink()
    elif mutation == "add_fixture":
        (fx_copy / "unexpected.ts").write_text("export const x = 1\n", encoding="utf-8")

    problems = _verify_evidence_integrity(ev_copy, fx_copy)
    assert problems, f"{mutation}: mutation was not rejected"


# --- R3: Invalid compiler configurations and commands are REJECTED ----------


@pytest.mark.parametrize(
    ("label", "cfg_body", "extra_files", "expected_fragment"),
    [
        (
            "malformed_json",
            "{ not valid json",
            {},
            "malformed JSON/JSONC",
        ),
        (
            "unterminated_block_comment",
            '/* unclosed comment\n{"extends": "@secure-home/tsconfig/test"}\n',
            {},
            "unterminated block comment",
        ),
        (
            "duplicate_compiler_options_key",
            (
                "{\n"
                '  "extends": "@secure-home/tsconfig/test",\n'
                '  "compilerOptions": { "jsx": "react-jsx" },\n'
                '  "compilerOptions": { "noEmit": true }\n'
                "}\n"
            ),
            {},
            "duplicate JSON key: 'compilerOptions'",
        ),
        (
            "missing_extends",
            {"compilerOptions": {"strict": True, "noEmit": True}},
            {},
            "must declare `extends`",
        ),
        (
            "external_unanchored_extends",
            {"extends": "@tsconfig/node24/tsconfig.json"},
            {},
            "unanchored",
        ),
        (
            "nonexistent_shared_export",
            {"extends": "@secure-home/tsconfig/does-not-exist"},
            {},
            "not an audited export",
        ),
        (
            "unexported_json_suffix",
            {"extends": "@secure-home/tsconfig/base.json"},
            {},
            "not an audited export",
        ),
        (
            "relative_escape_out_of_member",
            {"extends": "../../packages/tsconfig/base.json"},
            {},
            "escapes workspace member",
        ),
        (
            "circular_relative_extends",
            {"extends": "./tsconfig.build.json"},
            {"tsconfig.build.json": json.dumps({"extends": "./tsconfig.json"})},
            "circular tsconfig `extends` chain",
        ),
        (
            "unaudited_compiler_option",
            {
                "extends": "@secure-home/tsconfig/test",
                "compilerOptions": {"jsx": "react-jsx"},
            },
            {},
            "unaudited compilerOptions",
        ),
        (
            "invalid_option_value_rejected_by_live_ts7",
            {
                "extends": "@secure-home/tsconfig/test",
                "compilerOptions": {"target": "ES9999"},
            },
            {},
            "TypeScript 7 config diagnostics",
        ),
        (
            "smuggled_non_tsconfig_relative_extends",
            {"extends": "./sneaky.json"},
            {
                "sneaky.json": json.dumps(
                    {
                        "extends": "@secure-home/tsconfig/test",
                        "compilerOptions": {"jsx": "react-jsx"},
                    }
                )
            },
            "must target a sibling tsconfig*.json",
        ),
    ],
)
def test_r3_invalid_post_baseline_compiler_configs_are_rejected(
    tmp_path: Path,
    label: str,
    cfg_body: dict[str, Any] | str,
    extra_files: dict[str, str],
    expected_fragment: str,
) -> None:
    """R3 (configs): invalid post-baseline tsconfig files are refused fail-closed."""
    new_rel = "packages/new-bad-cfg"
    ws = _materialize_isolated_workspace(tmp_path, f"r3-{label}", extra_layers={new_rel: 3})
    member = _add_member(ws, new_rel, pkg_name="@secure-home/new-bad-cfg", tsconfig=cfg_body)
    for rel_name, content in extra_files.items():
        (member / rel_name).write_text(content, encoding="utf-8")

    registered = _registered_workspace_members(ws)
    problems = _compiler_config_problems(
        ws,
        set(EVIDENCE["surface"]["compilerConfigs"]),
        EVIDENCE["configDispositions"],
        _surviving_baseline_configs() | {f"{new_rel}/tsconfig.json"},
        scope_exists=False,
        registered_members=registered,
        allowed_shared=set(_shared_tsconfig_exports(ws)),
        frozen_options=set(EVIDENCE["surface"]["compilerOptions"]),
        validate_live=True,
    )
    assert any(expected_fragment in p for p in problems), (label, problems)


@pytest.mark.parametrize(
    ("label", "target_is_outside"),
    [
        ("in_member_symlink", False),
        ("out_of_member_symlink", True),
    ],
)
def test_r3_symlinked_relative_extends_is_rejected(
    tmp_path: Path, label: str, target_is_outside: bool
) -> None:
    """R3 (symlinked extends): relative extends targeting a symlink must fail closed."""
    new_rel = "packages/new-symlink-cfg"
    ws = _materialize_isolated_workspace(tmp_path, f"r3-sym-{label}", extra_layers={new_rel: 3})
    member = _add_member(
        ws,
        new_rel,
        pkg_name="@secure-home/new-symlink-cfg",
        tsconfig={"extends": "./tsconfig.link.json"},
    )
    if target_is_outside:
        target = ws / "packages" / "tsconfig" / "base.json"
    else:
        target = member / "tsconfig.real.json"
        target.write_text(json.dumps({"extends": "@secure-home/tsconfig/test"}) + "\n")
    (member / "tsconfig.link.json").symlink_to(target)

    problems = _compiler_config_problems(
        ws,
        set(EVIDENCE["surface"]["compilerConfigs"]),
        EVIDENCE["configDispositions"],
        _surviving_baseline_configs() | {f"{new_rel}/tsconfig.json"},
        scope_exists=False,
        registered_members=_registered_workspace_members(ws),
        allowed_shared=set(_shared_tsconfig_exports(ws)),
        frozen_options=set(EVIDENCE["surface"]["compilerOptions"]),
        validate_live=True,
    )
    assert any("must not follow a symlink" in p for p in problems), (label, problems)


@pytest.mark.parametrize(
    "orphan_rel",
    [
        "packages/unregistered/tsconfig.json",
        "tools/tsconfig.json",
        "tsconfig.json",
    ],
)
def test_r3_orphan_tsconfig_outside_registered_member_is_rejected(
    tmp_path: Path, orphan_rel: str
) -> None:
    """R3 (orphan configs): a tsconfig outside any registered workspace member fails."""
    ws = _materialize_isolated_workspace(tmp_path, f"r3-orphan-{orphan_rel.replace('/', '-')}")
    target = ws / orphan_rel
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps({"extends": "@secure-home/tsconfig/test"}) + "\n")

    problems = _compiler_config_problems(
        ws,
        set(EVIDENCE["surface"]["compilerConfigs"]),
        EVIDENCE["configDispositions"],
        _surviving_baseline_configs() | {orphan_rel},
        scope_exists=False,
        registered_members=_registered_workspace_members(ws),
        allowed_shared=set(_shared_tsconfig_exports(ws)),
        frozen_options=set(EVIDENCE["surface"]["compilerOptions"]),
        validate_live=True,
    )
    assert any("does not belong to a registered workspace member" in p for p in problems), problems


@pytest.mark.parametrize(
    ("label", "manifest", "script", "body", "extra_scripts", "expected_fragment"),
    [
        (
            "arbitrary_tsc_flag",
            "packages/new-cmd/package.json",
            "typecheck",
            "tsc --noEmit --target ESNext",
            {},
            "unapproved post-baseline compiler command body",
        ),
        (
            "bare_tsc",
            "packages/new-cmd/package.json",
            "build",
            "tsc",
            {},
            "unapproved post-baseline compiler command body",
        ),
        (
            "custom_project_flag",
            "packages/new-cmd/package.json",
            "build",
            "tsc -p tsconfig.custom.json",
            {},
            "unapproved post-baseline compiler command body",
        ),
        (
            "compatibility_binary_tsc6",
            "packages/new-cmd/package.json",
            "typecheck",
            "tsc6 --noEmit",
            {},
            "unapproved post-baseline compiler command body",
        ),
        (
            "unapproved_script_name",
            "packages/new-cmd/package.json",
            "custom:typecheck",
            "tsc --noEmit",
            {},
            "unapproved post-baseline compiler command body",
        ),
        (
            "deps_prefix_without_deps_script",
            "packages/new-cmd/package.json",
            "typecheck",
            "pnpm run deps && tsc --noEmit",
            {},
            "manifest declares no `deps` script",
        ),
        (
            "unregistered_member_manifest",
            "packages/unregistered/package.json",
            "typecheck",
            "tsc --noEmit",
            {},
            "outside any registered workspace member",
        ),
        (
            "root_manifest_tsc",
            "package.json",
            "typecheck",
            "tsc --noEmit",
            {},
            "outside any registered workspace member",
        ),
    ],
)
def test_r3_invalid_post_baseline_compiler_commands_are_rejected(
    tmp_path: Path,
    label: str,
    manifest: str,
    script: str,
    body: str,
    extra_scripts: dict[str, str],
    expected_fragment: str,
) -> None:
    """R3 (commands): unsafe/arbitrary tsc scripts and unregistered manifests fail."""
    member_rel = "packages/new-cmd"
    ws = _materialize_isolated_workspace(tmp_path, f"r3-cmd-{label}", extra_layers={member_rel: 3})
    _add_member(
        ws,
        member_rel,
        pkg_name="@secure-home/new-cmd",
        scripts={
            "lint": "secure-home-lint src",
            "test": "vitest run",
            "build": "tsc -p tsconfig.build.json",
            "typecheck": "tsc --noEmit",
            **extra_scripts,
            **({script: body} if manifest == f"{member_rel}/package.json" else {}),
        },
        tsconfig={"extends": "@secure-home/tsconfig/test"},
        tsconfig_build={"extends": "@secure-home/tsconfig/library"},
    )

    current = {**_surviving_baseline_commands(), (manifest, script): body}
    problems = _command_baseline_problems(
        _frozen_commands(),
        current,
        scope_exists=False,
        registered_members=_registered_workspace_members(ws),
        root=ws,
    )
    assert any(expected_fragment in p for p in problems), (label, problems)


# --- R4: Unapproved compiler API dependencies are REJECTED ------------------


@pytest.mark.parametrize(
    "specifier",
    [
        "typescript",
        "typescript/unstable/sync",
        "@typescript/typescript6",
        "@typescript/typescript6/lib/typescript.js",
    ],
)
def test_r4_unapproved_compiler_api_source_imports_in_new_package_are_rejected(
    tmp_path: Path, specifier: str
) -> None:
    """R4 (source imports): a post-baseline package importing any compiler API fails."""
    new_rel = "packages/new-sdk"
    ws = _materialize_isolated_workspace(
        tmp_path,
        f"r4-src-{specifier.replace('/', '-').replace('@', '')}",
        extra_layers={new_rel: 3},
    )
    _add_member(
        ws,
        new_rel,
        pkg_name="@secure-home/new-sdk",
        tsconfig={"extends": "@secure-home/tsconfig/test"},
        tsconfig_build={"extends": "@secure-home/tsconfig/library"},
        source_code=f"import * as api from '{specifier}'\nexport const v = api\n",
    )

    problems = _compiler_api_source_problems(ws, gate=ws / "scripts" / "check-source-imports.mjs")
    assert any(f"{new_rel}/src/index.ts" in p for p in problems), (specifier, problems)


@pytest.mark.parametrize(
    ("label", "field", "dep"),
    [
        ("runtime_typescript", "dependencies", "typescript"),
        ("runtime_seam", "dependencies", "@typescript/typescript6"),
        ("peer_typescript", "peerDependencies", "typescript"),
        ("optional_typescript", "optionalDependencies", "typescript"),
        ("member_dev_seam", "devDependencies", "@typescript/typescript6"),
    ],
)
def test_r4_compiler_runtime_manifest_dependencies_are_rejected(
    tmp_path: Path, label: str, field: str, dep: str
) -> None:
    """R4 (manifest deps): compiler packages cannot be runtime deps or member seam deps."""
    new_rel = "packages/new-sdk"
    ws = _materialize_isolated_workspace(tmp_path, f"r4-dep-{label}", extra_layers={new_rel: 3})
    kwargs: dict[str, Any] = {}
    if field == "dependencies":
        kwargs["dependencies"] = {dep: "catalog:"}
    elif field == "peerDependencies":
        kwargs["peer_dependencies"] = {dep: "catalog:"}
    elif field == "optionalDependencies":
        kwargs["optional_dependencies"] = {dep: "catalog:"}
    elif field == "devDependencies":
        kwargs["dev_dependencies"] = {
            "@secure-home/tsconfig": "workspace:*",
            "typescript": "catalog:",
            dep: "catalog:",
        }

    _add_member(
        ws,
        new_rel,
        pkg_name="@secure-home/new-sdk",
        tsconfig={"extends": "@secure-home/tsconfig/test"},
        tsconfig_build={"extends": "@secure-home/tsconfig/library"},
        **kwargs,
    )

    problems = _compiler_runtime_dependency_problems(ws, [f"{new_rel}/package.json"])
    assert any(dep in p and field in p for p in problems), (label, problems)


def test_r4_duplicate_manifest_keys_rejected_and_null_scripts_safe(tmp_path: Path) -> None:
    """Duplicate JSON keys in package.json fail closed; `"scripts": null` does not crash."""
    new_rel = "packages/new-sdk"
    ws = _materialize_isolated_workspace(tmp_path, "r4-manifest-edge", extra_layers={new_rel: 3})
    member = _add_member(
        ws,
        new_rel,
        pkg_name="@secure-home/new-sdk",
        tsconfig={"extends": "@secure-home/tsconfig/test"},
        tsconfig_build={"extends": "@secure-home/tsconfig/library"},
    )
    manifest = member / "package.json"
    manifest.write_text(
        "{\n"
        '  "name": "@secure-home/new-sdk",\n'
        '  "private": true,\n'
        '  "dependencies": { "typescript": "catalog:" },\n'
        '  "dependencies": {},\n'
        '  "scripts": null\n'
        "}\n",
        encoding="utf-8",
    )
    dep_problems = _compiler_runtime_dependency_problems(ws, [f"{new_rel}/package.json"])
    assert any("duplicate JSON key: 'dependencies'" in p for p in dep_problems), dep_problems

    # Clean manifest with `"scripts": null` is handled cleanly by `_compiler_commands`.
    manifest.write_text(
        json.dumps({"name": "@secure-home/new-sdk", "private": True, "scripts": None}, indent=2)
        + "\n",
        encoding="utf-8",
    )
    assert _compiler_commands(ws, [f"{new_rel}/package.json"]) == {}


# --- R5: Existing baseline regressions remain DETECTED & REJECTED -----------


def test_r5_baseline_config_regressions_are_detected(tmp_path: Path) -> None:
    """R5 (configs): deleting a SURVIVES_TO_TS7 config (even with a valid new pkg)
    or deleting a RETIRES_IN_3_4 config while its package exists must fail."""
    new_rel = "packages/new-sdk"
    ws = _materialize_isolated_workspace(tmp_path, "r5-cfg", extra_layers={new_rel: 3})
    _add_member(
        ws,
        new_rel,
        pkg_name="@secure-home/new-sdk",
        tsconfig={"extends": "@secure-home/tsconfig/test"},
        tsconfig_build={"extends": "@secure-home/tsconfig/library"},
    )
    registered = _registered_workspace_members(ws)
    allowed_shared = set(_shared_tsconfig_exports(ws))
    frozen_options = set(EVIDENCE["surface"]["compilerOptions"])

    # 1. Deleting a SURVIVES_TO_TS7 baseline config while adding a valid new package
    # (substitution attack) must still fail.
    victim = "packages/errors/tsconfig.json"
    assert EVIDENCE["configDispositions"][victim]["lifecycle"] == "SURVIVES_TO_TS7"
    substituted = (_surviving_baseline_configs() - {victim}) | {f"{new_rel}/tsconfig.json"}
    problems = _compiler_config_problems(
        ws,
        set(EVIDENCE["surface"]["compilerConfigs"]),
        EVIDENCE["configDispositions"],
        substituted,
        scope_exists=False,
        registered_members=registered,
        allowed_shared=allowed_shared,
        frozen_options=frozen_options,
        validate_live=True,
    )
    assert any(victim in p and "SURVIVES_TO_TS7" in p for p in problems), problems

    # 2. Deleting a RETIRES_IN_3_4 config while packages/eslint-config/ still exists must fail.
    retired_cfg = "packages/eslint-config/tsconfig.json"
    assert EVIDENCE["configDispositions"][retired_cfg]["lifecycle"] == "RETIRES_IN_3_4"
    problems_while_present = _compiler_config_problems(
        ws,
        set(EVIDENCE["surface"]["compilerConfigs"]),
        EVIDENCE["configDispositions"],
        _surviving_baseline_configs(),
        scope_exists=True,
        registered_members=registered,
        allowed_shared=allowed_shared,
        frozen_options=frozen_options,
        validate_live=False,
    )
    assert any(retired_cfg in p and "still exists" in p for p in problems_while_present), (
        problems_while_present
    )


def test_r5_baseline_command_regressions_are_detected(tmp_path: Path) -> None:
    """R5 (commands): baseline deletion, body alteration, and premature retirement fail."""
    new_rel = "packages/new-sdk"
    ws = _materialize_isolated_workspace(tmp_path, "r5-cmd", extra_layers={new_rel: 3})
    _add_member(
        ws,
        new_rel,
        pkg_name="@secure-home/new-sdk",
        tsconfig={"extends": "@secure-home/tsconfig/test"},
        tsconfig_build={"extends": "@secure-home/tsconfig/library"},
    )
    registered = _registered_workspace_members(ws)
    frozen = _frozen_commands()
    surviving = _surviving_baseline_commands()

    # 1. Baseline command deleted even while adding a valid post-baseline command.
    victim = ("packages/errors/package.json", "typecheck")
    assert victim in surviving
    substituted = {
        **{k: v for k, v in surviving.items() if k != victim},
        (f"{new_rel}/package.json", "typecheck"): "tsc --noEmit",
    }
    del_problems = _command_baseline_problems(
        frozen, substituted, scope_exists=False, registered_members=registered, root=ws
    )
    assert any(victim[0] in p and "is not inside the" in p for p in del_problems), del_problems

    # 2. Baseline command body altered.
    altered = dict(surviving)
    altered[victim] = "tsc --noEmit --skipLibCheck false"
    alt_problems = _command_baseline_problems(
        frozen, altered, scope_exists=False, registered_members=registered, root=ws
    )
    assert any("bodies changed" in p and victim[0] in p for p in alt_problems), alt_problems

    # 3. Retired command missing while packages/eslint-config/ still exists.
    retired = ("packages/eslint-config/package.json", "typecheck")
    assert retired in frozen
    premature_problems = _command_baseline_problems(
        frozen, surviving, scope_exists=True, registered_members=registered, root=ws
    )
    assert any(retired[0] in p and "still exists" in p for p in premature_problems), (
        premature_problems
    )
