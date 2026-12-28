#!/usr/bin/env bash
#
# check-drift.sh — strictly READ-ONLY host configuration drift detector.
#
# Compares live (/) or staged (--root <dir>) host files, modes, directories,
# and /opt/secure-home/provenance.json against deploy/pi/host-baseline.manifest.json.
#
# Optional/deferred features (such as `ssh_hardening`) are reported as
# `SKIPPED_OPTIONAL` (compliant) by default unless `--require-ssh-hardening` is
# passed, the feature is enabled in provenance.json, or the target file exists.
#
# Reports exact COMPLIANT / SKIPPED_OPTIONAL / DRIFTED / MISSING / UNREADABLE
# status per managed item and exits non-zero whenever any required item is
# drifted, missing, unreadable, or an incomplete-apply marker exists.
#
# Usage:
#   bash deploy/pi/check-drift.sh [--root <dir>] [--manifest <path>] [--require-ssh-hardening] [--json]
#
# Exit codes:
#   0  all required managed files, directories, and provenance are COMPLIANT
#   1  one or more items are DRIFTED, MISSING, UNREADABLE, or incomplete apply detected
#   2  invalid invocation or unreadable/corrupt manifest
#
# Governed by deploy/AGENTS.md and docs/operations/pi-recovery-and-reproducibility.md.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
MANIFEST_PATH="${REPO_ROOT}/deploy/pi/host-baseline.manifest.json"
TARGET_ROOT="/"
JSON_OUTPUT=0
REQUIRE_SSH_HARDENING=0

usage() {
  cat <<'EOF'
Usage: bash deploy/pi/check-drift.sh [options]

Options:
  --root <dir>              Target host root to inspect (default: /; non-/ enables offline staging inspection)
  --manifest <path>         Override host-baseline.manifest.json path
  --require-ssh-hardening   Enforce optional ssh_hardening drop-in (deferred by default)
  --json                    Emit machine-readable JSON drift report
  -h, --help                Show this help text
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --root)
      [ "$#" -ge 2 ] || { printf 'Missing argument for --root\n' >&2; exit 2; }
      TARGET_ROOT="$2"
      shift 2
      ;;
    --manifest)
      [ "$#" -ge 2 ] || { printf 'Missing argument for --manifest\n' >&2; exit 2; }
      MANIFEST_PATH="$2"
      shift 2
      ;;
    --require-ssh-hardening)
      REQUIRE_SSH_HARDENING=1
      shift
      ;;
    --json)
      JSON_OUTPUT=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      printf 'Unknown option: %s\n' "$1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if ! command -v python3 >/dev/null 2>&1; then
  printf 'python3 is required to run check-drift.sh\n' >&2
  exit 2
fi

if [ ! -f "$MANIFEST_PATH" ]; then
  printf 'Manifest not found: %s\n' "$MANIFEST_PATH" >&2
  exit 2
fi

if [ "$TARGET_ROOT" != "/" ]; then
  if [ -z "$TARGET_ROOT" ] || [ ! -d "$TARGET_ROOT" ]; then
    printf 'Target --root directory does not exist: %s\n' "$TARGET_ROOT" >&2
    exit 2
  fi
  TARGET_ROOT="$(cd "$TARGET_ROOT" && pwd -P)"
fi

python3 - "$MANIFEST_PATH" "$TARGET_ROOT" "$JSON_OUTPUT" "$REQUIRE_SSH_HARDENING" <<'PY'
import grp
import hashlib
import json
import os
import pwd
import sys
from pathlib import Path

manifest_path = Path(sys.argv[1])
target_root = Path(sys.argv[2])
json_mode = sys.argv[3] == "1"
require_ssh = sys.argv[4] == "1"
is_staging = str(target_root) != "/"
root_canonical = Path("/") if not is_staging else target_root.resolve(strict=True)
# os.stat() exposes uid/gid even for non-root users on live /.
check_owner = not is_staging

try:
    manifest_bytes = manifest_path.read_bytes()
    manifest_sha256 = hashlib.sha256(manifest_bytes).hexdigest()
    manifest = json.loads(manifest_bytes.decode("utf-8"))
except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
    msg = f"Failed to read or parse manifest {manifest_path}: {exc}"
    if json_mode:
        print(json.dumps({"overall": "ERROR", "error": msg}, indent=2))
    else:
        print(msg, file=sys.stderr)
    sys.exit(2)

def inspect_rooted_path(abs_target: str) -> tuple[Path, str | None]:
    raw_parts = [p for p in abs_target.lstrip("/").split("/") if p and p != "."]
    if any(p == ".." for p in raw_parts):
        return root_canonical, f"unsafe parent traversal in path {abs_target}"
    cur = root_canonical
    for idx, seg in enumerate(raw_parts):
        cur = cur / seg
        if cur.is_symlink():
            if idx == len(raw_parts) - 1:
                return cur, f"symlink target '{cur}' violates baseline"
            return cur, f"symlinked ancestor '{cur}' violates baseline"
    if is_staging:
        resolved = cur.resolve(strict=False)
        if resolved != root_canonical and root_canonical not in resolved.parents:
            return cur, f"resolved path '{resolved}' escapes staging root '{root_canonical}'"
    return cur, None

def owner_group_str(st: os.stat_result) -> str:
    try:
        u = pwd.getpwuid(st.st_uid).pw_name
    except KeyError:
        u = str(st.st_uid)
    try:
        g = grp.getgrgid(st.st_gid).gr_name
    except KeyError:
        g = str(st.st_gid)
    return f"{u}:{g}"

results = []

# 0. Fail closed if an interrupted/failed apply left an incomplete marker.
inc_path, inc_err = inspect_rooted_path("/opt/secure-home/provenance.incomplete.json")
if inc_err:
    results.append(
        {
            "kind": "provenance",
            "id": "provenance-incomplete",
            "path": "/opt/secure-home/provenance.incomplete.json",
            "status": "DRIFTED",
            "detail": inc_err,
        }
    )
elif inc_path.exists():
    results.append(
        {
            "kind": "provenance",
            "id": "provenance-incomplete",
            "path": "/opt/secure-home/provenance.incomplete.json",
            "status": "DRIFTED",
            "detail": "incomplete or rolled-back apply marker present; inspect rollback dir and re-apply cleanly",
        }
    )

# 1. Check provenance.json
prov_path, prov_err = inspect_rooted_path("/opt/secure-home/provenance.json")
prov_by_id = {}
enabled_features: set[str] = set()
prov_obj = None
if prov_err:
    results.append(
        {
            "kind": "provenance",
            "id": "provenance",
            "path": "/opt/secure-home/provenance.json",
            "status": "DRIFTED",
            "detail": prov_err,
        }
    )
elif not prov_path.is_file():
    results.append(
        {
            "kind": "provenance",
            "id": "provenance",
            "path": "/opt/secure-home/provenance.json",
            "status": "MISSING",
            "detail": "provenance.json not found (run prepare-host.sh --apply)",
        }
    )
else:
    try:
        prov_obj = json.loads(prov_path.read_text(encoding="utf-8"))
        for feat in prov_obj.get("enabled_features") or []:
            if isinstance(feat, str):
                enabled_features.add(feat)
        if prov_obj.get("schema_version") != "1.0.0":
            results.append(
                {
                    "kind": "provenance",
                    "id": "provenance",
                    "path": "/opt/secure-home/provenance.json",
                    "status": "DRIFTED",
                    "detail": f"unexpected schema_version={prov_obj.get('schema_version')!r}",
                }
            )
        elif prov_obj.get("status") not in (None, "COMPLETE"):
            results.append(
                {
                    "kind": "provenance",
                    "id": "provenance",
                    "path": "/opt/secure-home/provenance.json",
                    "status": "DRIFTED",
                    "detail": f"non-complete provenance status={prov_obj.get('status')!r}",
                }
            )
        elif prov_obj.get("manifest_sha256") != manifest_sha256:
            results.append(
                {
                    "kind": "provenance",
                    "id": "provenance",
                    "path": "/opt/secure-home/provenance.json",
                    "status": "DRIFTED",
                    "detail": (
                        f"manifest_sha256 mismatch (host={str(prov_obj.get('manifest_sha256', ''))[:12]}.. "
                        f"repo={manifest_sha256[:12]}..)"
                    ),
                }
            )
        else:
            results.append(
                {
                    "kind": "provenance",
                    "id": "provenance",
                    "path": "/opt/secure-home/provenance.json",
                    "status": "COMPLIANT",
                    "detail": f"manifest_sha256={manifest_sha256[:12]}.. git_commit={str(prov_obj.get('git_commit', 'unknown'))[:12]}",
                }
            )
        for item in prov_obj.get("files", []):
            if isinstance(item, dict) and "id" in item:
                prov_by_id[item["id"]] = item
    except Exception as exc:
        results.append(
            {
                "kind": "provenance",
                "id": "provenance",
                "path": "/opt/secure-home/provenance.json",
                "status": "DRIFTED",
                "detail": f"invalid JSON: {exc}",
            }
        )

# 2. Check canonical directories
for dspec in manifest.get("directories", []):
    dpath, derr = inspect_rooted_path(dspec["path"])
    if derr:
        results.append(
            {
                "kind": "directory",
                "id": dspec["path"],
                "path": dspec["path"],
                "status": "DRIFTED",
                "detail": derr,
            }
        )
        continue
    if not dpath.is_dir():
        results.append(
            {
                "kind": "directory",
                "id": dspec["path"],
                "path": dspec["path"],
                "status": "MISSING",
                "detail": "directory missing",
            }
        )
        continue
    st = os.stat(dpath)
    actual_mode = f"{st.st_mode & 0o7777:04o}"
    issues = []
    if actual_mode != dspec["mode"]:
        issues.append(f"mode expected={dspec['mode']} actual={actual_mode}")
    if check_owner:
        expected_og = f"{dspec['owner']}:{dspec['group']}"
        actual_og = owner_group_str(st)
        if actual_og != expected_og:
            issues.append(f"owner expected={expected_og} actual={actual_og}")
    if issues:
        results.append(
            {
                "kind": "directory",
                "id": dspec["path"],
                "path": dspec["path"],
                "status": "DRIFTED",
                "detail": "; ".join(issues),
            }
        )
    else:
        results.append(
            {
                "kind": "directory",
                "id": dspec["path"],
                "path": dspec["path"],
                "status": "COMPLIANT",
                "detail": f"mode={actual_mode}",
            }
        )

# 3. Check managed host files
for entry in manifest.get("managed_files", []):
    fid = entry["id"]
    fpath, ferr = inspect_rooted_path(entry["target_path"])
    is_optional = bool(entry.get("optional"))
    feature = entry.get("feature", "")

    if ferr:
        results.append(
            {
                "kind": "file",
                "id": fid,
                "path": entry["target_path"],
                "status": "DRIFTED",
                "detail": ferr,
            }
        )
        continue

    if is_optional:
        feature_required = (feature == "ssh_hardening" and require_ssh) or (feature in enabled_features)
        if not feature_required and not fpath.exists():
            results.append(
                {
                    "kind": "file",
                    "id": fid,
                    "path": entry["target_path"],
                    "status": "SKIPPED_OPTIONAL",
                    "detail": f"optional feature '{feature}' deferred/disabled by default",
                }
            )
            continue

    if not fpath.is_file():
        results.append(
            {
                "kind": "file",
                "id": fid,
                "path": entry["target_path"],
                "status": "MISSING",
                "detail": "file missing",
            }
        )
        continue

    st = os.stat(fpath)
    actual_mode = f"{st.st_mode & 0o7777:04o}"
    try:
        actual_sha = hashlib.sha256(fpath.read_bytes()).hexdigest()
    except PermissionError:
        results.append(
            {
                "kind": "file",
                "id": fid,
                "path": entry["target_path"],
                "status": "UNREADABLE",
                "detail": f"permission denied reading file (mode={actual_mode}; re-run with sudo)",
            }
        )
        continue
    except OSError as exc:
        results.append(
            {
                "kind": "file",
                "id": fid,
                "path": entry["target_path"],
                "status": "UNREADABLE",
                "detail": f"I/O error reading file: {exc}",
            }
        )
        continue
    issues = []

    if actual_mode != entry["mode"]:
        issues.append(f"mode expected={entry['mode']} actual={actual_mode}")

    if check_owner:
        expected_og = f"{entry['owner']}:{entry['group']}"
        actual_og = owner_group_str(st)
        if actual_og != expected_og:
            issues.append(f"owner expected={expected_og} actual={actual_og}")

    if entry["render_mode"] == "exact":
        if actual_sha != entry["template_sha256"]:
            issues.append(
                f"sha256 expected={entry['template_sha256'][:12]}.. actual={actual_sha[:12]}.."
            )
    else:
        pentry = prov_by_id.get(fid)
        if not pentry:
            issues.append("missing provenance record for parameterized file")
        else:
            if pentry.get("template_sha256") != entry["template_sha256"]:
                issues.append(
                    f"source template updated (installed_tpl={str(pentry.get('template_sha256', ''))[:12]}.. "
                    f"manifest_tpl={entry['template_sha256'][:12]}..)"
                )
            if pentry.get("installed_sha256") != actual_sha:
                issues.append(
                    f"parameterized file mutated (expected={str(pentry.get('installed_sha256', ''))[:12]}.. "
                    f"actual={actual_sha[:12]}..)"
                )

    if issues:
        results.append(
            {
                "kind": "file",
                "id": fid,
                "path": entry["target_path"],
                "status": "DRIFTED",
                "detail": "; ".join(issues),
            }
        )
    else:
        results.append(
            {
                "kind": "file",
                "id": fid,
                "path": entry["target_path"],
                "status": "COMPLIANT",
                "detail": f"mode={actual_mode} sha256={actual_sha[:12]}..",
            }
        )

compliant = sum(1 for r in results if r["status"] == "COMPLIANT")
skipped_optional = sum(1 for r in results if r["status"] == "SKIPPED_OPTIONAL")
drifted = sum(1 for r in results if r["status"] == "DRIFTED")
missing = sum(1 for r in results if r["status"] == "MISSING")
unreadable = sum(1 for r in results if r["status"] == "UNREADABLE")
overall = "COMPLIANT" if (drifted == 0 and missing == 0 and unreadable == 0) else "DRIFT_DETECTED"

if json_mode:
    print(
        json.dumps(
            {
                "overall": overall,
                "staging_mode": is_staging,
                "counts": {
                    "compliant": compliant,
                    "skipped_optional": skipped_optional,
                    "drifted": drifted,
                    "missing": missing,
                    "unreadable": unreadable,
                },
                "items": results,
            },
            indent=2,
        )
    )
else:
    mode_banner = f"staging={target_root}" if is_staging else "live=/"
    print(f"== Configuration Drift Report ({mode_banner}) ==")
    for r in results:
        print(f"  {r['status']:<16} [{r['kind']}] {r['path']} — {r['detail']}")
    print(
        f"\nSummary: COMPLIANT={compliant} | SKIPPED_OPTIONAL={skipped_optional} "
        f"| DRIFTED={drifted} | MISSING={missing} | UNREADABLE={unreadable} => {overall}"
    )

sys.exit(0 if overall == "COMPLIANT" else 1)
PY
