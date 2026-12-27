"""Tests for ``scripts/check-source-imports.mjs``.

Manifest policy cannot prove import direction, and this is the check that says
so out loud.

``check-workspace.mjs`` excludes ``devDependencies`` from architectural layering
for a good reason — every member devDepends on ``@secure-home/testing`` (layer
6), so counting that as an architectural edge would make the layer map unusable.
The cost of that exclusion is a hole: a package may declare an outer package as
a ``devDependency`` and then import it from ``src/**``. TypeScript resolves it,
``tsc`` builds it, and manifest validation permits it.

So the two checks are separate and neither substitutes for the other. These
tests prove the separation rather than assuming it — including one that runs
*both* checks over the same fixture and asserts they disagree.

Every fixture is built in ``tmp_path``. Proving a rule by mutating this
repository's own manifests is how a manifest gets left mutated.
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from workflow_model import governance_jobs, has_condition, job_sections

REPO_ROOT = Path(__file__).resolve().parent.parent
IMPORT_CHECK = REPO_ROOT / "scripts" / "check-source-imports.mjs"
WORKSPACE_CHECK = REPO_ROOT / "scripts" / "check-workspace.mjs"
WORKFLOW = REPO_ROOT / ".github" / "workflows" / "checks.yml"

STANDARD_SCRIPTS = dict.fromkeys(("lint", "typecheck", "test", "build"), "true")


class Workspace:
    """A fixture repository laid out like the real one.

    Directory names match the real layer map, so the fixtures exercise the
    *actual* layering rather than a parallel one invented for the tests.
    """

    def __init__(self, root: Path) -> None:
        self.root = root
        root.mkdir(parents=True, exist_ok=True)

    def member(self, rel: str, name: str, **fields: dict[str, str]) -> Workspace:
        directory = self.root / rel
        directory.mkdir(parents=True, exist_ok=True)
        manifest: dict[str, object] = {
            "name": name,
            "version": "0.0.0",
            "private": True,
            "description": f"fixture boundary for {name}",
            "scripts": dict(STANDARD_SCRIPTS),
        }
        manifest.update(fields)
        (directory / "package.json").write_text(json.dumps(manifest, indent=2) + "\n")
        return self

    def source(self, rel: str, body: str) -> Workspace:
        path = self.root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(body if body.endswith("\n") else body + "\n")
        return self


def _run(script: Path, root: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["node", str(script), str(root)],
        capture_output=True,
        text=True,
        check=False,
    )


def _imports(root: Path) -> subprocess.CompletedProcess[str]:
    return _run(IMPORT_CHECK, root)


def _output(result: subprocess.CompletedProcess[str]) -> str:
    return result.stdout + result.stderr


def _base(tmp_path: Path, name: str = "ws") -> Workspace:
    """contracts(1) · query-model(2) · logging(4) · testing(6) · a service."""
    ws = Workspace(tmp_path / name)
    ws.member(
        "packages/contracts",
        "@secure-home/contracts",
        devDependencies={
            "@secure-home/lint-config": "workspace:*",
            "@secure-home/tsconfig": "workspace:*",
            "@secure-home/logging": "workspace:*",
            "@secure-home/testing": "workspace:*",
        },
    )
    ws.member("packages/lint-config", "@secure-home/lint-config")
    ws.member("packages/tsconfig", "@secure-home/tsconfig")
    ws.member("packages/logging", "@secure-home/logging")
    ws.member("packages/observability", "@secure-home/observability")
    ws.member("packages/testing", "@secure-home/testing")
    ws.member(
        "packages/query-model",
        "@secure-home/query-model",
        dependencies={"@secure-home/contracts": "workspace:*"},
    )
    ws.member(
        "services/control-plane",
        "@secure-home/control-plane",
        dependencies={"@secure-home/contracts": "workspace:*"},
        devDependencies={"@secure-home/testing": "workspace:*"},
    )
    ws.source("packages/contracts/src/index.ts", "export {}")
    ws.source("packages/logging/src/index.ts", "export {}")
    ws.source("packages/testing/src/index.ts", "export {}")
    ws.source("services/control-plane/src/index.ts", "export {}")
    return ws


# --- the reported hole ------------------------------------------------------


def test_a_devdependency_does_not_license_an_outward_source_import(tmp_path: Path) -> None:
    """THE finding: manifest layering ignores devDependencies, so source must not.

    `contracts` (layer 1) declares `logging` (layer 4) as a devDependency —
    which manifest policy permits — and then imports it from `src/**`. Node and
    TypeScript both resolve it. Only a source-level check can see it.
    """
    ws = _base(tmp_path)
    ws.source(
        "packages/contracts/src/index.ts",
        "import { log } from '@secure-home/logging'\nexport const a = log",
    )

    result = _imports(ws.root)
    assert result.returncode != 0, "an outward import via a devDependency must be rejected"
    assert "direction is inward only" in _output(result)
    assert "devDependency does not make the import inward" in _output(result)


def test_the_two_checks_are_independent_and_disagree_on_this_fixture(tmp_path: Path) -> None:
    """The proof that neither check substitutes for the other.

    The same fixture must PASS manifest validation and FAIL source validation.
    If manifest validation ever started rejecting it, the two checks would have
    collapsed into one and this test would say so.
    """
    ws = _base(tmp_path)
    ws.source(
        "packages/contracts/src/index.ts",
        "import { log } from '@secure-home/logging'\nexport const a = log",
    )

    manifest_result = _run(WORKSPACE_CHECK, ws.root)
    import_result = _imports(ws.root)

    assert manifest_result.returncode == 0, (
        "the manifest is legal by manifest policy — that is exactly the gap:\n"
        + _output(manifest_result)
    )
    assert import_result.returncode != 0, "the source import must still be rejected"


def test_contracts_cannot_import_outer_packages_from_production_source(tmp_path: Path) -> None:
    """Required by review: logging, observability, and testing are all out."""
    for index, dep in enumerate(
        ("@secure-home/logging", "@secure-home/observability", "@secure-home/testing")
    ):
        ws = _base(tmp_path, f"ws-{index}")
        # Declared as a devDependency, which manifest policy allows.
        manifest = ws.root / "packages" / "contracts" / "package.json"
        pkg = json.loads(manifest.read_text())
        pkg["devDependencies"][dep] = "workspace:*"
        manifest.write_text(json.dumps(pkg, indent=2) + "\n")
        ws.source("packages/contracts/src/index.ts", f"import '{dep}'\nexport {{}}")

        result = _imports(ws.root)
        assert result.returncode != 0, f"contracts/src importing {dep} must be rejected"


def test_no_production_source_may_import_the_test_only_package(tmp_path: Path) -> None:
    """Required by review — including from a service, not only from a package."""
    for index, (member, source) in enumerate(
        (
            ("packages/contracts", "packages/contracts/src/index.ts"),
            ("services/control-plane", "services/control-plane/src/index.ts"),
        )
    ):
        ws = _base(tmp_path, f"ws-testonly-{index}")
        ws.source(
            source, "import { fixture } from '@secure-home/testing'\nexport const a = fixture"
        )

        result = _imports(ws.root)
        assert result.returncode != 0, f"{member} may not import the test-only package"
        assert "test-only package" in _output(result)


def test_production_source_may_not_import_a_knowledge_bundle(tmp_path: Path) -> None:
    """ADR-0010: no agent, service, or profile reads a bundle file directly.

    Checked over the PARSED module specifier rather than over the file's text,
    so this is a property of the import graph and not of formatting.
    """
    ws = _base(tmp_path, "ws-knowledge-static")
    ws.source(
        "services/control-plane/src/index.ts",
        "import catalog from '../../knowledge/catalog.json'\nexport const a = catalog",
    )

    result = _imports(ws.root)
    assert result.returncode != 0, "a direct knowledge import must be refused"
    assert "never imported directly" in _output(result)


def test_a_dynamic_literal_knowledge_import_is_also_refused(tmp_path: Path) -> None:
    """`import()` with a literal argument is an edge the parser sees."""
    ws = _base(tmp_path, "ws-knowledge-dynamic")
    ws.source(
        "services/control-plane/src/index.ts",
        "export const a = await import('../../knowledge/catalog.json')",
    )

    result = _imports(ws.root)
    assert result.returncode != 0
    assert "never imported directly" in _output(result)


def test_a_knowledge_path_in_a_comment_or_string_is_not_a_finding(tmp_path: Path) -> None:
    """The guard reads specifiers, not text.

    A lexical scan over ``"knowledge/"`` would flag both lines below, and
    prose citing ``knowledge/README.md`` is exactly what governed documents do.
    """
    ws = _base(tmp_path, "ws-knowledge-mention")
    ws.source(
        "services/control-plane/src/index.ts",
        "// see knowledge/README.md for the boundary\nexport const a = 'knowledge/catalog.json'",
    )

    result = _imports(ws.root)
    assert result.returncode == 0, _output(result)


def test_production_outside_src_is_still_governed(tmp_path: Path) -> None:
    """A member cannot escape the rule by putting the file somewhere else."""
    ws = _base(tmp_path, "ws-knowledge-outside-src")
    ws.source(
        "services/control-plane/runtime/boot.ts",
        "import catalog from '../../knowledge/catalog.json'\nexport const a = catalog",
    )

    result = _imports(ws.root)
    assert result.returncode != 0, "production outside src/ is production"
    assert "never imported directly" in _output(result)


def test_a_filesystem_read_is_not_claimed_to_be_covered(tmp_path: Path) -> None:
    """The boundary of the guarantee, pinned so it cannot be overclaimed later.

    ``readFileSync(join("knowledge", name))`` is a CALL, not an import, and a
    path assembled at runtime is not statically decidable at all. This check
    proves a property of the import graph; it does not prove that a direct
    filesystem read is impossible.

    The fixture below passes, and that is the correct and honest outcome. If a
    future change makes it fail, the guarantee has grown — update this test and
    the comment in ``check-source-imports.mjs`` together, so the claim and the
    mechanism never drift apart.
    """
    ws = _base(tmp_path, "ws-knowledge-fsread")
    ws.source(
        "services/control-plane/src/index.ts",
        "import { readFileSync } from 'node:fs'\n"
        "import { join } from 'node:path'\n"
        "export const read = (name: string) => readFileSync(join('knowledge', name))",
    )

    result = _imports(ws.root)
    assert result.returncode == 0, (
        "this is NOT caught, and the mjs comment says so — a filesystem read is "
        "not an import, and the import guard must not be read as proof about it"
    )


def test_build_tooling_may_not_be_imported_from_production_source(tmp_path: Path) -> None:
    """Layer 0 is *below* everything, so layering alone would allow this.

    Direction is not the only property that matters: compiler configuration has
    no business resolving inside a deployed artifact regardless of its layer.

    This used to import the retired ESLint config. `@secure-home/tsconfig` is
    the other build-tooling package and makes the same point, which matters:
    the rule must be about the ROLE of a package, not about one package name
    that happened to be in the set.
    """
    ws = _base(tmp_path)
    ws.source(
        "packages/contracts/src/index.ts",
        "import cfg from '@secure-home/tsconfig/base.json'\nexport default cfg",
    )

    result = _imports(ws.root)
    assert result.returncode != 0
    assert "build-tooling package" in _output(result)


def test_the_lint_policy_authority_may_not_be_imported_from_production_source(
    tmp_path: Path,
) -> None:
    """`@secure-home/lint-config` is build tooling, exactly like the engine config.

    It holds the policy manifest, the engine mappings, and the dual-engine
    runner. Nothing resolves any of that at runtime, so a production import
    would drag lint machinery into a deployed artifact -- and its layer (0)
    would otherwise permit it, because layering answers direction, not role.

    This matters more than for the ESLint config it outlived: task 3.4 retired
    `packages/eslint-config`, and this package is what remains.
    """
    ws = _base(tmp_path)
    ws.source(
        "packages/contracts/src/index.ts",
        "import policy from '@secure-home/lint-config/policy'\nexport default policy",
    )

    result = _imports(ws.root)
    assert result.returncode != 0
    assert "build-tooling package" in _output(result)


def test_a_lint_config_import_from_a_build_config_remains_allowed(tmp_path: Path) -> None:
    """The boundary of the rule. Refusing production imports must not refuse the
    build-time use the package exists for."""
    ws = _base(tmp_path)
    ws.source(
        "packages/contracts/prettier.config.js",
        "import policy from '@secure-home/lint-config/policy'\nexport default policy",
    )

    result = _imports(ws.root)
    assert result.returncode == 0, _output(result)


# --- what must remain allowed -----------------------------------------------


def test_services_and_apps_may_import_inner_packages(tmp_path: Path) -> None:
    """Required by review: the rule must not block the legitimate direction."""
    ws = _base(tmp_path)
    ws.source(
        "services/control-plane/src/index.ts",
        "import { c } from '@secure-home/contracts'\nexport const a = c",
    )
    ws.source(
        "packages/query-model/src/index.ts",
        "import { c } from '@secure-home/contracts'\nexport const a = c",
    )

    result = _imports(ws.root)
    assert result.returncode == 0, _output(result)


def test_test_files_and_build_configs_may_reach_their_tooling(tmp_path: Path) -> None:
    """A test may use a test helper; a vitest config may load one.

    Neither ships in the compiled artifact, so applying production layering to
    them would forbid the setup every package in this repository already uses.
    """
    ws = _base(tmp_path)
    ws.source(
        "packages/contracts/tests/contract.test.ts",
        "import { fixture } from '@secure-home/testing'\nexport const a = fixture",
    )
    ws.source(
        "packages/contracts/vitest.config.ts",
        "import { definePackageConfig } from '@secure-home/testing/vitest'\n"
        "export default definePackageConfig()",
    )
    ws.source(
        "packages/contracts/prettier.config.js",
        "import config from '@secure-home/lint-config/policy'\nexport default config",
    )

    result = _imports(ws.root)
    assert result.returncode == 0, _output(result)


def test_a_package_name_in_a_doc_comment_is_not_an_import(tmp_path: Path) -> None:
    """Only import-shaped constructs count, or every README-ish comment fails."""
    ws = _base(tmp_path)
    ws.source(
        "packages/contracts/src/index.ts",
        "/**\n"
        " * Consumed by @secure-home/logging and @secure-home/testing.\n"
        " * See @secure-home/observability for the counters.\n"
        " */\n"
        "export {}",
    )

    result = _imports(ws.root)
    assert result.returncode == 0, _output(result)


def test_generated_output_is_not_scanned(tmp_path: Path) -> None:
    """`dist/` holds the compiled copy of a violation already reported in `src/`."""
    ws = _base(tmp_path)
    ws.source(
        "packages/contracts/dist/index.js",
        "import { log } from '@secure-home/logging'\nexport const a = log",
    )

    result = _imports(ws.root)
    assert result.returncode == 0, _output(result)


# --- every import form is seen ----------------------------------------------


def test_every_import_form_creates_an_edge(tmp_path: Path) -> None:
    """A rule that only sees `import ... from` is a rule with five bypasses.

    Type-only imports count too: `import type` is erased at runtime, but
    `contracts` knowing `logging`'s types is still `contracts` depending on
    `logging`, which is what ADR-0012 §15 forbids.
    """
    forms = {
        "static": "import { log } from '@secure-home/logging'\nexport const a = log",
        "type-only": "import type { L } from '@secure-home/logging'\nexport type A = L",
        "side-effect": "import '@secure-home/logging'\nexport {}",
        "re-export": "export { log } from '@secure-home/logging'",
        "star-re-export": "export * from '@secure-home/logging'",
        "dynamic": "export const a = () => import('@secure-home/logging')",
        "require": "const l = require('@secure-home/logging')\nexport default l",
        "subpath": "import { log } from '@secure-home/logging/child'\nexport const a = log",
        "multiline": (
            "import {\n  log,\n  warn,\n} from '@secure-home/logging'\nexport const a = log"
        ),
    }
    for index, (label, body) in enumerate(forms.items()):
        ws = _base(tmp_path, f"ws-form-{index}")
        ws.source("packages/contracts/src/index.ts", body)

        result = _imports(ws.root)
        assert result.returncode != 0, f"the {label} import form was not seen as an edge"
        assert "direction is inward only" in _output(result), label


def test_a_non_literal_dynamic_import_is_rejected_in_production_source(tmp_path: Path) -> None:
    """The static-analysis blind spot is closed by prohibition, not left open.

    A computed specifier cannot be resolved without running the program, so
    permitting one would be a silent bypass of every rule above.
    """
    ws = _base(tmp_path)
    ws.source(
        "packages/contracts/src/index.ts",
        "export const load = (name) => import(name)",
    )

    result = _imports(ws.root)
    assert result.returncode != 0
    assert "non-literal" in _output(result)


@pytest.mark.parametrize(
    ("label", "rel"),
    [
        ("a test file", "packages/contracts/src/thing.test.ts"),
        ("a build config", "packages/contracts/vitest.config.ts"),
    ],
)
def test_a_non_literal_dynamic_import_is_permitted_outside_production(
    tmp_path: Path, label: str, rel: str
) -> None:
    """CONTROL for the test above, and the other half of the zone rule.

    The prohibition is deliberately production-only: a test may load a subject
    it computed, and a build config may resolve a plugin by name. Pinned here
    because this is the file that owns the decision -- another gate reading the
    same load sites must not quietly refuse what this one permits, and cannot
    be shown not to unless the permission is written down.
    """
    ws = _base(tmp_path, f"ws-nl-{label.replace(' ', '-')}")
    ws.source(rel, "export const load = (name) => import(name)")

    result = _imports(ws.root)
    assert result.returncode == 0, _output(result)


# --- lexical structure: what a regex could not see ---------------------------
#
# The checker reads TypeScript's AST rather than matching patterns against raw
# text. These tests are the reason. Each one is a construct that a regular
# expression gets wrong in one of the two possible directions: reporting an
# import that is not there, or missing one that is.


def _contracts_source(tmp_path: Path, label: str, body: str) -> subprocess.CompletedProcess[str]:
    ws = _base(tmp_path, f"ws-lex-{label}")
    ws.source("packages/contracts/src/index.ts", body)
    return _imports(ws.root)


def test_a_commented_out_import_is_not_an_import(tmp_path: Path) -> None:
    """False positive: inert text must not fail the build."""
    inert = {
        "line": "// import { log } from '@secure-home/logging'\nexport {}",
        "block": "/* import { log } from '@secure-home/logging' */\nexport {}",
        "jsdoc": ("/**\n * import { log } from '@secure-home/logging'\n */\nexport {}"),
        "trailing": "export {} // import { log } from '@secure-home/logging'",
        "nested-in-code": ("export const a = 1 /* import { log } from '@secure-home/logging' */"),
    }
    for label, body in inert.items():
        result = _contracts_source(tmp_path, f"inert-{label}", body)
        assert result.returncode == 0, (
            f"a {label} comment was read as an import:\n{_output(result)}"
        )


def test_a_comment_between_tokens_does_not_hide_an_import(tmp_path: Path) -> None:
    """False negative — the dangerous direction. Valid syntax, still an edge."""
    evasive = {
        "before-specifier": "import { log } from /* c */ '@secure-home/logging'\nexport {}",
        "after-import": "import /* c */ { log } from '@secure-home/logging'\nexport {}",
        "everywhere": ("import/* a */{ log }/* b */from/* c */'@secure-home/logging'\nexport {}"),
        "newline-comment": (
            "import { log }\n  // which layer?\n  from '@secure-home/logging'\nexport {}"
        ),
        "side-effect": "import /* c */ '@secure-home/logging'\nexport {}",
        "dynamic": "export const a = () => import(/* c */ '@secure-home/logging')",
    }
    for label, body in evasive.items():
        result = _contracts_source(tmp_path, f"evasive-{label}", body)
        assert result.returncode != 0, f"a comment between tokens hid the {label} import"
        assert "direction is inward only" in _output(result), label


def test_an_import_inside_a_literal_is_text_not_an_import(tmp_path: Path) -> None:
    """False positive: quoting an import statement does not perform it."""
    quoted = {
        "double": "export const doc = \"import { log } from '@secure-home/logging'\"",
        "single": "export const doc = 'import { log } from \"@secure-home/logging\"'",
        "template": "export const doc = `import { log } from '@secure-home/logging'`",
        "template-substitution": (
            "const x = 1\nexport const doc = `import ${x} from '@secure-home/logging'`"
        ),
    }
    for label, body in quoted.items():
        result = _contracts_source(tmp_path, f"quoted-{label}", body)
        assert result.returncode == 0, (
            f"a {label} literal was read as an import:\n{_output(result)}"
        )


def test_a_regex_literal_containing_quotes_does_not_desynchronise_the_scan(
    tmp_path: Path,
) -> None:
    """The construct that breaks quote-tracking scanners.

    A scanner that tracks quotes without tracking syntax treats the `'` inside
    `/['"]/` as the start of a string, runs past the real import, and reports
    nothing. That is a silent bypass, so it gets its own test.
    """
    body = (
        "const quoted = /['\"]/g\n"
        "const divided = 10 / 2 / 1\n"
        "import { log } from '@secure-home/logging'\n"
        "export const a = [quoted, divided, log]"
    )
    result = _contracts_source(tmp_path, "regex", body)
    assert result.returncode != 0, "a regex literal hid the import that followed it"
    assert "direction is inward only" in _output(result)


def test_jsx_text_containing_an_apostrophe_does_not_hide_an_import(tmp_path: Path) -> None:
    """`don't` in JSX text is not an unterminated string, and `//` is not a comment."""
    ws = _base(tmp_path, "ws-jsx")
    ws.member(
        "apps/web",
        "@secure-home/web",
        dependencies={"@secure-home/contracts": "workspace:*"},
        devDependencies={"@secure-home/testing": "workspace:*"},
    )
    ws.source(
        "apps/web/src/page.tsx",
        "import { fixture } from '@secure-home/testing'\n"
        "export const Page = () => <p>don't visit http://example.test</p>\n"
        "export const a = fixture",
    )

    result = _imports(ws.root)
    assert result.returncode != 0, "JSX text hid the import above it"
    assert "test-only package" in _output(result)


def test_typescript_only_import_forms_are_edges(tmp_path: Path) -> None:
    """`import x = require()` and `typeof import()` are imports too."""
    forms = {
        "import-equals": ("import log = require('@secure-home/logging')\nexport const a = log"),
        "import-type-node": "export type A = typeof import('@secure-home/logging')",
        "import-type-member": "export type A = import('@secure-home/logging').Logger",
    }
    for label, body in forms.items():
        result = _contracts_source(tmp_path, f"ts-{label}", body)
        assert result.returncode != 0, f"the {label} form was not seen as an edge"


def test_a_file_that_does_not_parse_is_reported(tmp_path: Path) -> None:
    """A file that cannot be parsed cannot be verified, so it must not pass.

    This also pins the parser-diagnostic behaviour: the checker reads
    `parseDiagnostics`, which is not published API. If a future TypeScript
    release stops providing it, this test fails rather than the gate going quiet.
    """
    result = _contracts_source(
        tmp_path,
        "broken",
        "import { log from '@secure-home/logging'\nexport const a = (",
    )
    assert result.returncode != 0
    assert "cannot be parsed" in _output(result)


def test_a_deeply_nested_import_is_still_found(tmp_path: Path) -> None:
    """Walking the whole tree, not just the top level."""
    body = (
        "export function outer() {\n"
        "  return {\n"
        "    async inner() {\n"
        "      if (globalThis) {\n"
        "        return await import('@secure-home/logging')\n"
        "      }\n"
        "      return null\n"
        "    },\n"
        "  }\n"
        "}"
    )
    result = _contracts_source(tmp_path, "nested", body)
    assert result.returncode != 0, "a dynamic import nested in a closure was missed"
    assert "direction is inward only" in _output(result)


def test_an_export_without_a_source_is_not_an_import(tmp_path: Path) -> None:
    """`export { a }` has no module specifier and creates no edge."""
    result = _contracts_source(tmp_path, "local-export", "const a = 1\nexport { a }")
    assert result.returncode == 0, _output(result)


# --- fail-closed structure --------------------------------------------------


def test_production_is_the_default_zone(tmp_path: Path) -> None:
    """Code outside `src/` must not escape the rules by choosing a directory.

    An allowlist of production paths would let a package opt out by moving a
    file. The zone rules name the exemptions instead: tests and build configs.
    """
    ws = _base(tmp_path)
    ws.source(
        "packages/contracts/lib/helper.ts",
        "import { log } from '@secure-home/logging'\nexport const a = log",
    )

    result = _imports(ws.root)
    assert result.returncode != 0, "a file outside src/ is still production source"


def test_an_undeclared_internal_import_is_rejected(tmp_path: Path) -> None:
    """An import that resolves only by hoisting breaks the moment layout changes."""
    ws = _base(tmp_path)
    ws.source(
        "packages/query-model/src/index.ts",
        "import { o } from '@secure-home/observability'\nexport const a = o",
    )

    result = _imports(ws.root)
    assert result.returncode != 0
    assert "without declaring it" in _output(result)


def test_nothing_may_import_a_service_or_an_app(tmp_path: Path) -> None:
    ws = _base(tmp_path)
    ws.source(
        "packages/logging/src/index.ts",
        "import { cp } from '@secure-home/control-plane'\nexport const a = cp",
    )

    result = _imports(ws.root)
    assert result.returncode != 0
    assert "nothing may import a service or an app" in _output(result)


def test_a_package_missing_from_the_layer_map_is_rejected(tmp_path: Path) -> None:
    """Fail closed, exactly as the manifest checker does."""
    ws = _base(tmp_path)
    ws.member("packages/zz-unplaced", "@secure-home/zz-unplaced")
    ws.source("packages/zz-unplaced/src/index.ts", "export {}")

    result = _imports(ws.root)
    assert result.returncode != 0
    assert "layer map" in _output(result)


def test_a_package_may_not_import_its_own_name_from_production_source(tmp_path: Path) -> None:
    """Self-reference through `exports` resolves differently before and after build."""
    ws = _base(tmp_path)
    ws.source(
        "packages/contracts/src/other.ts",
        "import { a } from '@secure-home/contracts'\nexport const b = a",
    )

    result = _imports(ws.root)
    assert result.returncode != 0
    assert "relative path" in _output(result)


# --- the check is wired in --------------------------------------------------


def test_the_layer_map_has_exactly_one_definition() -> None:
    """Two copies of the layer map would silently stop agreeing."""
    definitions = [
        path.name
        for path in (REPO_ROOT / "scripts").glob("*.mjs")
        if "const LAYERS = {" in path.read_text()
    ]
    assert definitions == ["workspace-model.mjs"], (
        f"the layer map must be defined once, in workspace-model.mjs; found in {definitions}"
    )


def test_the_source_import_check_runs_in_ci_and_in_the_aggregate_check() -> None:
    """A check that runs nowhere enforces nothing."""
    assert "check:imports" in (REPO_ROOT / "package.json").read_text()
    assert "check:imports" in (REPO_ROOT / "scripts" / "check.sh").read_text()

    assert "check:imports" in WORKFLOW.read_text(), "the merge gate must run the check"

    # It must sit in a GOVERNANCE-UNCONDITIONAL job: an import-direction gate
    # that path filtering can skip is a gate a bad change turns off.
    hosting = {
        name: section for name, section in governance_jobs().items() if "check:imports" in section
    }
    assert hosting, "the source import check must sit in a GOVERNANCE-UNCONDITIONAL job"
    for name, section in hosting.items():
        assert not has_condition(section), f"job {name} acquired an `if:` condition"


def _external_imports(script: str) -> list[str]:
    """Third-party module specifiers in a script, ignoring its documentation."""
    specifier = re.compile(r"""(?:from|import)\s*['"]([^'"]+)['"]""")
    block_comment = re.compile(r"/\*.*?\*/", re.DOTALL)
    line_comment = re.compile(r"^\s*//.*$", re.MULTILINE)

    text = (REPO_ROOT / "scripts" / script).read_text()
    code = line_comment.sub("", block_comment.sub("", text))
    return [
        found for found in specifier.findall(code) if not found.startswith(("node:", "./", "../"))
    ]


def test_the_pre_install_checks_stay_dependency_free() -> None:
    """These run before any `pnpm install`, so a dependency would break them.

    `affected-targets.mjs` runs in the `select` job, which never installs, and
    `workspace-model.mjs` is imported by `check-workspace.mjs`. A third-party
    import in either would fail on a freshly-prepared Pi.
    """
    for script in ("workspace-model.mjs", "check-workspace.mjs", "affected-targets.mjs"):
        assert not _external_imports(script), (
            f"{script} runs before install and may use only the Node standard library"
        )


def test_the_gate_takes_one_dependency_and_runs_after_install() -> None:
    """The parser is worth a dependency; the ordering that makes it safe is not optional.

    Reading the AST instead of matching patterns costs one import. Since PR-B
    task 1.13 that import is the BOUNDED COMPATIBILITY SEAM rather than the
    normal compiler: this gate needs a parser, not compiler authority, and
    importing `typescript` coupled the two so that a compiler cutover would
    silently change how architecture is parsed.

    That is only sound if the gate runs after the lockfile install — so the
    ordering is asserted rather than assumed, in CI and in the aggregate check.
    """
    assert _external_imports("check-source-imports.mjs") == ["@typescript/typescript6"], (
        "the source import gate should need the bounded parsing seam and nothing else"
    )

    # Declared at the pinned catalog version, like every other external dependency.
    root_manifest = json.loads((REPO_ROOT / "package.json").read_text())
    assert root_manifest["devDependencies"]["@typescript/typescript6"] == "catalog:"

    # The normal compiler stays declared too, and stays the compiler: it is what
    # `pnpm typecheck` and every build resolve. The seam did not replace it.
    assert root_manifest["devDependencies"]["typescript"] == "catalog:"

    governance = governance_jobs()["governance"]
    assert governance.index("pnpm install --frozen-lockfile") < governance.index("check:imports"), (
        "the merge gate must install before running the source import check"
    )

    check_sh = (REPO_ROOT / "scripts" / "check.sh").read_text()
    assert check_sh.index("pnpm install --frozen-lockfile") < check_sh.index("check:imports")


def test_the_governance_test_suite_is_not_path_gated() -> None:
    """Regression: these tests ran only when a Python fan-out path changed.

    `tests/test_source_imports.py` guards an unconditional gate, but the
    unconditional job ran a hand-listed subset that did not include it — so it
    executed only when something happened to touch `pyproject.toml`, `uv.lock`,
    or the workflow. A test for a governance gate that itself runs conditionally
    is not a governance test.
    """
    classifier = governance_jobs()["classifier"]
    assert "uv run pytest -q" in classifier, (
        "the unconditional job must run the whole suite, not a hand-maintained list "
        "that a new governance test can be forgotten from"
    )

    # These tests invoke the real checks as subprocesses, and the source-import
    # check parses with TypeScript. Skipping them when the module is absent
    # would verify an unconditional gate conditionally, so the job installs the
    # toolchain instead.
    assert "pnpm install --frozen-lockfile" in classifier, (
        "the governance suite runs the real checks, so its job must install them"
    )

    # And the path-gated Python job must not be where the suite lives.
    python_job = job_sections()["python"]
    assert "uv run pytest" not in python_job, (
        "the governance suite must not run behind a path filter — that is strictly "
        "weaker than the unconditional job that already runs it"
    )


# --- reaching into another member by relative path --------------------------
#
# ROUND-4 BLOCKER. The layering rules above all key on ``@secure-home/*``
# specifiers, so they never looked at an ordinary relative import. That left the
# package boundary enforceable only for code that chose to respect it: a member
# could bypass another member's public API entirely by walking the filesystem to
# its source.
#
# It matters more now that the architecture depends on package-private modules.
# ``sealAdmitted``/``openAdmitted`` and the tolerant ``readForeign`` are
# deliberately absent from ``packages/knowledge-toolchain``'s root — but absence
# from the root is worth nothing if any member can write
# ``../../knowledge-toolchain/src/admitted.js``.
#
# The invariant is provider-neutral and zone-independent: workspace members
# communicate through governed package exports, never by reaching into another
# member's source tree.


def _member_escape(tmp_path: Path, name: str) -> Workspace:
    """A base workspace plus a stand-in for the knowledge toolchain."""
    ws = _base(tmp_path, name)
    ws.member("packages/knowledge-toolchain", "@secure-home/knowledge-toolchain")
    ws.source("packages/knowledge-toolchain/src/index.ts", "export {}")
    ws.source("packages/knowledge-toolchain/src/admitted.ts", "export const sealAdmitted = 0")
    ws.source("packages/knowledge-toolchain/src/query.ts", "export const readForeign = 0")
    return ws


def test_a_relative_import_inside_the_member_is_allowed(tmp_path: Path) -> None:
    """CONTROL. A package addresses its own modules by relative path — that is
    what the "imports its own package name" rule tells it to do. The new rule
    must not make ordinary intra-member structure a violation."""
    ws = _member_escape(tmp_path, "ws-rel-inside")
    ws.source("packages/contracts/src/deep/nested/leaf.ts", "export const leaf = 1")
    ws.source("packages/contracts/src/deep/mid.ts", "export * from './nested/leaf.js'")
    ws.source(
        "packages/contracts/src/index.ts",
        "import { leaf } from './deep/nested/leaf.js'\n"
        "import { leaf as l2 } from '../src/deep/mid.js'\n"
        "export const a = leaf + l2",
    )

    result = _imports(ws.root)
    assert result.returncode == 0, _output(result)


def test_a_package_may_not_reach_into_another_member_by_relative_path(tmp_path: Path) -> None:
    """THE HOLE. `query-model` walks up out of its own directory and imports
    `contracts` source directly. Every existing rule is blind to it: there is no
    `@secure-home/*` specifier to inspect."""
    ws = _member_escape(tmp_path, "ws-rel-package")
    ws.source("packages/contracts/src/internal.ts", "export const secret = 1")
    ws.source(
        "packages/query-model/src/index.ts",
        "import { secret } from '../../contracts/src/internal.js'\nexport const a = secret",
    )

    result = _imports(ws.root)
    assert result.returncode != 0, "a relative import out of the member must be rejected"
    assert "outside its own workspace member" in _output(result)


def test_a_service_may_not_reach_into_a_package_by_relative_path(tmp_path: Path) -> None:
    """The same rule for a deployable. A service sits one directory deeper, so a
    rule written against a fixed number of `..` segments would pass here."""
    ws = _member_escape(tmp_path, "ws-rel-service")
    ws.source("packages/contracts/src/internal.ts", "export const secret = 1")
    ws.source(
        "services/control-plane/src/index.ts",
        "import { secret } from '../../../packages/contracts/src/internal.js'\n"
        "export const a = secret",
    )

    result = _imports(ws.root)
    assert result.returncode != 0, "a service reaching into a package must be rejected"
    assert "outside its own workspace member" in _output(result)


def test_no_member_can_reach_the_knowledge_toolchain_private_modules(tmp_path: Path) -> None:
    """THE CONCRETE CASE. `admitted.ts` mints and opens the admission proof;
    `query.ts` holds the tolerant foreign reader. Neither is exported from the
    package root, and this is what makes that absence load-bearing."""
    for private in ("admitted", "query"):
        ws = _member_escape(tmp_path, f"ws-rel-private-{private}")
        ws.source(
            "packages/query-model/src/index.ts",
            f"import * as m from '../../knowledge-toolchain/src/{private}.js'\nexport const a = m",
        )

        result = _imports(ws.root)
        assert result.returncode != 0, f"reaching {private}.ts must be rejected"
        assert "outside its own workspace member" in _output(result)


def test_a_test_file_may_not_become_a_production_bypass(tmp_path: Path) -> None:
    """Tests keep their existing relaxations, but not this one.

    If a test file could escape its member, it would be a laundering step: a
    test re-exports another member's private module and production source
    imports the test file by an intra-member relative path, which is allowed.
    The escape rule is therefore zone-independent.
    """
    ws = _member_escape(tmp_path, "ws-rel-test")
    ws.source(
        "packages/query-model/src/bypass.test.ts",
        "export * from '../../knowledge-toolchain/src/admitted.js'",
    )

    result = _imports(ws.root)
    assert result.returncode != 0, "a test file is not a licence to reach into another member"
    assert "outside its own workspace member" in _output(result)


def test_a_test_file_keeps_its_existing_relaxation(tmp_path: Path) -> None:
    """CONTROL for the test above: the relaxation that already exists is intact.

    `contracts` (layer 1) may use the test-only `testing` package (layer 6) from
    a test file. Only the *escape* rule became zone-independent.
    """
    ws = _member_escape(tmp_path, "ws-rel-test-ok")
    ws.source(
        "packages/contracts/src/thing.test.ts",
        "import { harness } from '@secure-home/testing'\nexport const a = harness",
    )

    result = _imports(ws.root)
    assert result.returncode == 0, _output(result)


def test_an_absolute_path_specifier_is_also_outside_the_member(tmp_path: Path) -> None:
    """A relative walk is not the only way to name a path. An absolute specifier
    reaches outside by construction, so the rule would be open if it only looked
    at `../`."""
    ws = _member_escape(tmp_path, "ws-abs")
    ws.source(
        "packages/query-model/src/index.ts",
        "import * as m from '/etc/passwd'\nexport const a = m",
    )

    result = _imports(ws.root)
    assert result.returncode != 0, "an absolute specifier must be rejected"
    assert "outside its own workspace member" in _output(result)


def test_the_real_repository_has_no_cross_member_relative_import() -> None:
    """The rule holds where it matters, not only over fixtures."""
    result = _imports(REPO_ROOT)
    assert result.returncode == 0, _output(result)
    assert "outside its own workspace member" not in _output(result)


# --- an absolute specifier is absolute in every spelling --------------------
#
# ROUND-5 P1. `ABSOLUTE_SPECIFIER` recognised three shapes — POSIX root, a
# Windows drive path, and a `file:` URL — but the rejection that followed asked
# whether the RESOLVED string began with `/`, `../`, or was exactly `..`. Only
# the POSIX spelling satisfies that. The other two matched the guard, skipped
# the failure, and fell through to `continue`: recognised, then waved past.
#
# An absolute specifier cannot be "inside this member" under any portable
# workspace model, so matching it is the whole decision.


def test_a_file_url_specifier_is_rejected(tmp_path: Path) -> None:
    ws = _member_escape(tmp_path, "ws-file-url")
    ws.source(
        "packages/query-model/src/index.ts",
        "import * as m from 'file:///outside/private.js'\nexport const a = m",
    )

    result = _imports(ws.root)
    assert result.returncode != 0, "a file: URL is outside the member"
    assert "outside its own workspace member" in _output(result)


def test_a_windows_drive_path_specifier_is_rejected(tmp_path: Path) -> None:
    ws = _member_escape(tmp_path, "ws-drive-path")
    ws.source(
        "packages/query-model/src/index.ts",
        r"import * as m from 'C:\\outside\\private.js'" + "\nexport const a = m",
    )

    result = _imports(ws.root)
    assert result.returncode != 0, "a drive-letter path is outside the member"
    assert "outside its own workspace member" in _output(result)


# --- task 3.5: the bounded seam, re-proven under TypeScript 7 ---------------
#
# Scope 2 moved the normal compiler to 7.0.2 while the architecture gate keeps
# parsing through `@typescript/typescript6` 6.0.2. Those are now two different
# TypeScript generations in one repository, and the question this section
# answers is whether TypeScript 7 can bypass or replace the gate.
#
# The facts each task established are CONNECTED here rather than restated:
# task 3.1 froze the TS7-language corpus, task 3.2 proved the compiler identity
# and that TypeScript 7's root export has no traditional API. What was missing
# is the behaviour that links them — that the gate still sees what it must, and
# fails closed when it cannot.

SEAM = "@typescript/typescript6"
NORMAL_COMPILER = "typescript"
TS7_FIXTURES = REPO_ROOT / "tests" / "fixtures" / "ts7-language"
GOVERNED_EDGE = "@secure-home/contracts"


def _load_report(root: Path) -> dict[str, Any]:
    result = subprocess.run(
        [
            "node",
            str(REPO_ROOT / "scripts" / "check-source-imports.mjs"),
            "--report-loads",
            str(root),
        ],
        capture_output=True,
        text=True,
        cwd=REPO_ROOT,
    )
    assert result.returncode == 0, result.stderr
    parsed: dict[str, Any] = json.loads(result.stdout)
    return parsed


def _probe_gate(edits: dict[str, Callable[[str], str]] | None = None) -> Path:
    """A copy of the gate and its rule model, mutable without touching the repo.

    Placed under `node_modules/`, deliberately. A mutation applied in place would
    leave the repository dirty if a run were interrupted and would race anything
    else reading those files — the exact hygiene defect this repository has
    already been bitten by. `node_modules/` is gitignored, skipped by every
    scanner here, and still lets a bare `@typescript/typescript6` specifier
    resolve by walking up, so the copy behaves like the original.
    """
    probe = REPO_ROOT / "node_modules" / ".architecture-gate-probe"
    if probe.exists():
        shutil.rmtree(probe)
    probe.mkdir(parents=True)
    for name in ("check-source-imports.mjs", "workspace-model.mjs"):
        text = (REPO_ROOT / "scripts" / name).read_text()
        if edits and name in edits:
            mutated = edits[name](text)
            assert mutated != text, f"the mutation did not change {name}"
            text = mutated
        (probe / name).write_text(text)
    return probe


def _run_probe(probe: Path, *args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["node", str(probe / "check-source-imports.mjs"), *args],
        capture_output=True,
        text=True,
        cwd=REPO_ROOT,
    )


def test_the_gate_parses_through_the_seam_and_the_normal_compiler_cannot_replace_it() -> None:
    """The seam is load-bearing, and TypeScript 7 is what makes that visible.

    Under TypeScript 6 both the seam and the normal compiler exposed the
    traditional API, so repointing this import changed nothing observable and
    the seam looked like a redundancy anyone could revert. TypeScript 7's root
    export has no traditional API, so the same repoint now breaks the gate
    outright.
    """
    # As committed, the gate's only external dependency is the seam.
    assert _external_imports("check-source-imports.mjs") == [SEAM]

    probe = _probe_gate(
        {
            "check-source-imports.mjs": lambda text: text.replace(
                f"import ts from '{SEAM}'", f"import ts from '{NORMAL_COMPILER}'", 1
            )
        }
    )
    try:
        repointed = _run_probe(probe, str(REPO_ROOT))
        assert repointed.returncode != 0, (
            "the gate ran against the normal compiler's root export; the seam is not load-bearing"
        )
        # It fails because the traditional API is absent, not for some other reason.
        assert "ScriptKind" in repointed.stdout + repointed.stderr

        # The unmutated copy, by contrast, works.
        healthy = _run_probe(_probe_gate(), str(REPO_ROOT))
        assert healthy.returncode == 0, healthy.stdout + healthy.stderr
    finally:
        shutil.rmtree(probe, ignore_errors=True)


def test_a_gate_that_stopped_importing_the_seam_is_refused() -> None:
    """Removal, not just repointing. The seam check is what notices."""
    seam_check = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            "import {checkCompatibilitySeam} from "
            f"{str(REPO_ROOT / 'packages' / 'lint-config' / 'src' / 'check-policy.mjs')!r};"
            "process.stdout.write(JSON.stringify(checkCompatibilitySeam(process.cwd())))",
        ],
        capture_output=True,
        text=True,
        cwd=REPO_ROOT,
    )
    assert seam_check.returncode == 0, seam_check.stderr
    assert json.loads(seam_check.stdout) == [], "the committed tree does not pass the seam check"

    # The allowlist names exactly one consumer, and it really loads the seam.
    loads = _load_report(REPO_ROOT)
    consumers = sorted(file for file, entry in loads.items() if SEAM in entry.get("specifiers", []))
    assert consumers == ["scripts/check-source-imports.mjs"], consumers


def test_the_ts7_language_corpus_invariant_is_live(tmp_path: Path) -> None:
    """MUTATION on the invariant itself.

    Every fixture currently satisfies "extracted OR refused" through the
    extracted arm, so the assertion could hold while being unable to detect a
    violation. This copies the corpus, adds a construct that is NEITHER — a
    governed edge behind a computed specifier, which the TypeScript 6 parser
    reports no error for and extracts nothing from — and requires the invariant
    to notice.
    """
    corpus = tmp_path / "ts7-language"
    shutil.copytree(TS7_FIXTURES, corpus)
    intruder = corpus / "regression-invisible-edge.ts"
    intruder.write_text(
        "const name = '@secure-home/' + 'contracts'\nexport const v = import(name)\n"
    )

    report = _load_report(corpus)
    sites = report["regression-invisible-edge.ts"]
    assert GOVERNED_EDGE not in sites["specifiers"] and not sites["syntaxErrors"], (
        "the intruder does not violate the invariant, so this proves nothing"
    )

    violations = [
        name
        for name, entry in report.items()
        if GOVERNED_EDGE not in entry["specifiers"] and not entry["syntaxErrors"]
    ]
    assert violations == ["regression-invisible-edge.ts"], violations

    # And the committed corpus itself has no violation.
    assert [
        name
        for name, entry in _load_report(TS7_FIXTURES).items()
        if GOVERNED_EDGE not in entry["specifiers"] and not entry["syntaxErrors"]
    ] == []


def test_an_edge_the_parser_cannot_see_literally_is_still_refused_in_production(
    tmp_path: Path,
) -> None:
    """The two mechanisms leave no hole between them.

    The invariant says a governed edge is extracted or refused. The case it
    cannot resolve — a specifier the parser sees but cannot read — is closed by
    a different rule: production source must import by literal specifier. So the
    construct that would hide an edge is refused before the invariant has to
    have an opinion about it.
    """
    ws = _base(tmp_path, "ws-invisible-edge")
    ws.source(
        "packages/contracts/src/index.ts",
        "const name = '@secure-home/' + 'logging'\nexport const v = import(name)",
    )
    result = _imports(ws.root)
    assert result.returncode != 0
    assert "non-literal" in _output(result)


def test_syntax_recovery_cannot_hide_a_governed_edge(tmp_path: Path) -> None:
    """Fail closed, on a subject that also carries a real edge.

    A parser that recovered from unreadable syntax could report no error and
    quietly drop what followed. The gate refuses the file instead, so an edge
    can never disappear into recovery.
    """
    ws = _base(tmp_path, "ws-recovery")
    ws.source(
        "packages/contracts/src/index.ts",
        f"import {{ thing }} from '{GOVERNED_EDGE}'\nexport const broken = (",
    )
    result = _imports(ws.root)
    assert result.returncode != 0
    assert "cannot be parsed" in _output(result)


def test_the_compiler_and_the_architecture_gate_stay_separate_authorities() -> None:
    """Neither can answer the other's question.

    The gate resolves the seam and never the normal compiler; the compiler entry
    points resolve the normal compiler and never the seam. Task 3.2 proves the
    second half across every member — this asserts the first, and that the two
    run as separate steps rather than one reporting for the other.
    """
    assert _external_imports("check-source-imports.mjs") == [SEAM]

    workflow = WORKFLOW.read_text()
    assert "run: pnpm run check:imports" in workflow
    for other in ("pnpm lint", "pnpm typecheck"):
        assert f"{other} && pnpm run check:imports" not in workflow
        assert f"pnpm run check:imports && {other}" not in workflow


def test_removing_the_independent_ci_invocation_fails_the_structural_proof() -> None:
    """MUTATION. A gate CI stops invoking is a gate that enforces nothing.

    Driven over the workflow TEXT rather than by editing the file, so the
    repository is never left in the mutated state.
    """
    original = WORKFLOW.read_text()
    mutated = original.replace("        run: pnpm run check:imports\n", "", 1)
    assert mutated != original, "the mutation did not change the workflow"

    assert {n for n, s in governance_jobs(original).items() if "check:imports" in s}, (
        "the committed workflow does not invoke the gate unconditionally"
    )
    assert not {n for n, s in governance_jobs(mutated).items() if "check:imports" in s}, (
        "removing the invocation was not detected"
    )


def test_mutating_an_architecture_rule_fails_the_behavioural_corpus(tmp_path: Path) -> None:
    """MUTATION on the rules, with the seam untouched.

    The seam being healthy says the gate can PARSE. It says nothing about what
    the gate then decides, so a rule could be relaxed while every seam proof
    stayed green. The behavioural corpus is what notices.
    """
    ws = _base(tmp_path, "ws-rule-mutation")
    ws.source(
        "packages/contracts/src/index.ts",
        "import cfg from '@secure-home/tsconfig/base.json'\nexport default cfg",
    )

    # As committed, this production import of build tooling is refused.
    assert _run_probe(_probe_gate(), str(ws.root)).returncode != 0

    probe = _probe_gate(
        {"workspace-model.mjs": lambda text: text.replace("  '@secure-home/tsconfig',\n", "", 1)}
    )
    try:
        relaxed = _run_probe(probe, str(ws.root))
        assert relaxed.returncode == 0, (
            "the rule mutation did not change the gate's decision, so it proves nothing:\n"
            + relaxed.stdout
            + relaxed.stderr
        )
    finally:
        shutil.rmtree(probe, ignore_errors=True)


# --- piped output flushing (>64 KiB) and CLI exit semantics -----------------


def test_report_loads_flushes_complete_json_exceeding_64kib_through_pipe(
    tmp_path: Path,
) -> None:
    """Regression: `--report-loads` must flush complete JSON beyond a 64 KiB pipe.

    Linux pipes buffer 64 KiB. Calling `process.exit(0)` immediately after
    writing JSON larger than 65,536 bytes terminates Node before libuv drains
    the piped stdout stream, leaving consumers with truncated JSON at byte
    65,536. Writing to stdout and letting the process exit naturally preserves
    the full payload.
    """
    fixture_root = tmp_path / "large-load-report"
    expected_files: dict[str, list[str]] = {}

    # 1,000 files with descriptive paths and specifiers deterministically
    # produce > 120 KiB of compact JSON, well above the 64 KiB pipe buffer.
    for index in range(1000):
        rel = f"packages/contracts/src/generated/segment_{index:04d}_module_entry.ts"
        specifier = f"@secure-home/fixture-dep-{index:04d}"
        path = fixture_root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(f"import {{ item }} from '{specifier}'\nexport const v = item\n")
        expected_files[rel] = [specifier]

    result = subprocess.run(
        ["node", str(IMPORT_CHECK), "--report-loads", str(fixture_root)],
        capture_output=True,
        text=True,
        cwd=REPO_ROOT,
        check=False,
    )

    assert result.returncode == 0, result.stderr
    assert result.stderr == ""
    payload_bytes = len(result.stdout.encode("utf-8"))
    assert payload_bytes > 65_536, (
        f"fixture must exceed the 64 KiB pipe buffer to exercise flushing; got {payload_bytes} B"
    )
    assert result.stdout.endswith("\n")

    parsed = json.loads(result.stdout)
    assert len(parsed) == len(expected_files)
    assert set(parsed.keys()) == set(expected_files.keys())

    first_rel = "packages/contracts/src/generated/segment_0000_module_entry.ts"
    last_rel = "packages/contracts/src/generated/segment_0999_module_entry.ts"
    for rel in (first_rel, last_rel):
        assert parsed[rel] == {
            "specifiers": expected_files[rel],
            "nonLiteral": [],
            "syntaxErrors": [],
        }


def test_cli_preserves_success_and_failure_exit_semantics(tmp_path: Path) -> None:
    """Removing explicit `process.exit` calls must preserve exact CLI semantics.

    Clean workspaces exit 0 with the success summary on stdout; workspaces with
    violations exit 1 with the complete failure report on stderr (including
    reports that exceed 64 KiB through a pipe).
    """
    clean_ws = _base(tmp_path, "ws-cli-clean")
    clean = _imports(clean_ws.root)
    assert clean.returncode == 0, _output(clean)
    assert "✓ source import direction" in clean.stdout
    assert clean.stderr == ""

    failing_ws = _base(tmp_path, "ws-cli-failing")
    violation_count = 600
    for index in range(violation_count):
        failing_ws.source(
            f"packages/contracts/src/violation_{index:04d}_outward_import.ts",
            "import { log } from '@secure-home/logging'\nexport const v = log",
        )

    failing = _imports(failing_ws.root)
    assert failing.returncode == 1
    assert failing.stdout == ""
    assert len(failing.stderr.encode("utf-8")) > 65_536
    assert f"✗ source import direction — {violation_count} problem(s)" in failing.stderr
    assert "violation_0000_outward_import.ts" in failing.stderr
    assert f"violation_{violation_count - 1:04d}_outward_import.ts" in failing.stderr
