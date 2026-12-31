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
EXPECTED_STAGE=""

usage() {
  cat <<'EOF'
Usage: bash deploy/pi/check-drift.sh [options]

Options:
  --root <dir>              Target host root to inspect (default: /; non-/ enables offline staging inspection)
  --manifest <path>         Override host-baseline.manifest.json path
  --stage <stage-a|full>    Assert expected provisioning stage (default: reads stage from provenance.json, else full)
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
    --stage)
      [ "$#" -ge 2 ] || { printf 'Missing argument for --stage\n' >&2; exit 2; }
      case "$2" in
        stage-a|full) EXPECTED_STAGE="$2" ;;
        *) printf 'Invalid --stage value: %s (expected stage-a or full)\n' "$2" >&2; exit 2 ;;
      esac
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

python3 - "$MANIFEST_PATH" "$TARGET_ROOT" "$JSON_OUTPUT" "$REQUIRE_SSH_HARDENING" "$EXPECTED_STAGE" <<'PY'
import grp
import hashlib
import json
import os
import pwd
import re
import sys
from pathlib import Path

manifest_path = Path(sys.argv[1])
target_root = Path(sys.argv[2])
json_mode = sys.argv[3] == "1"
require_ssh = sys.argv[4] == "1"
expected_stage_cli = sys.argv[5]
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
active_stage = expected_stage_cli or "full"
recorded_ha_phase = "none"
prov_ha_phase_valid = True
iface_re = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.:-]{0,14}$")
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
        if not isinstance(prov_obj, dict):
            raise ValueError("DAMAGED_PROVENANCE: provenance.json root must be a JSON object")

        raw_features = prov_obj.get("enabled_features")
        if raw_features is not None and isinstance(raw_features, list):
            for feat in raw_features:
                if isinstance(feat, str):
                    enabled_features.add(feat)

        files_list = prov_obj.get("files")
        files_valid = (
            isinstance(files_list, list)
            and len(files_list) > 0
            and all(isinstance(item, dict) and isinstance(item.get("id"), str) for item in files_list)
        )
        file_ids = {item["id"] for item in files_list} if files_valid else set()

        has_stage = "stage" in prov_obj
        has_ha_phase = "ha_firewall_phase" in prov_obj
        applied_at = prov_obj.get("applied_at_utc") or prov_obj.get("generated_at_utc")
        is_legacy_full = (
            not has_stage
            and not has_ha_phase
            and prov_obj.get("schema_version") == "1.0.0"
            and prov_obj.get("status") in (None, "COMPLETE")
            and files_valid
            and isinstance(applied_at, str)
            and bool(applied_at.strip())
            and {"tmpfiles-secure-home", "systemd-secrets-mount"}.issubset(file_ids)
        )

        prov_issues = []
        if prov_obj.get("schema_version") != "1.0.0":
            prov_issues.append(f"DAMAGED_PROVENANCE: unexpected schema_version={prov_obj.get('schema_version')!r}")
        if prov_obj.get("status") not in (None, "COMPLETE"):
            prov_issues.append(f"DAMAGED_PROVENANCE: non-complete provenance status={prov_obj.get('status')!r}")
        if not files_valid:
            prov_issues.append("DAMAGED_PROVENANCE: missing or invalid files list")

        if is_legacy_full:
            prov_stage = "full"
            prov_ha_phase = "none"
        else:
            if has_stage:
                prov_stage = prov_obj["stage"]
            else:
                prov_stage = None
            if has_ha_phase:
                prov_ha_phase = prov_obj["ha_firewall_phase"]
            else:
                prov_ha_phase = None

        if isinstance(prov_stage, str) and prov_stage in ("stage-a", "full"):
            if not expected_stage_cli:
                active_stage = prov_stage
            elif prov_stage != expected_stage_cli:
                prov_issues.append(
                    f"stage mismatch (expected={expected_stage_cli} recorded={prov_stage})"
                )
        else:
            if not expected_stage_cli:
                active_stage = "invalid"
            prov_issues.append(f"INVALID_STAGE: invalid or missing recorded stage={prov_stage!r}")

        if isinstance(prov_ha_phase, str) and prov_ha_phase in ("none", "phase1", "phase2"):
            recorded_ha_phase = prov_ha_phase
        else:
            recorded_ha_phase = "invalid"
            prov_ha_phase_valid = False
            prov_issues.append(
                f"INVALID_HA_FIREWALL_PHASE: invalid or missing recorded ha_firewall_phase={prov_ha_phase!r}"
            )

        valid_li = ""
        if "lan_iface" in prov_obj:
            raw_li = prov_obj["lan_iface"]
            if isinstance(raw_li, str) and raw_li != "lo" and iface_re.fullmatch(raw_li):
                valid_li = raw_li
            else:
                prov_issues.append(f"INVALID_PROVENANCE_INTERFACE: invalid recorded lan_iface={raw_li!r}")
        valid_ti = ""
        if "tailscale_iface" in prov_obj:
            raw_ti = prov_obj["tailscale_iface"]
            if isinstance(raw_ti, str) and raw_ti != "lo" and iface_re.fullmatch(raw_ti):
                valid_ti = raw_ti
            else:
                prov_issues.append(f"INVALID_PROVENANCE_INTERFACE: invalid recorded tailscale_iface={raw_ti!r}")
        if valid_li and valid_ti and valid_li == valid_ti:
            prov_issues.append(
                f"INVALID_PROVENANCE_INTERFACE: recorded lan_iface and tailscale_iface are identical ({valid_li!r})"
            )

        if files_valid:
            for item in files_list:
                if item.get("id") == "nftables-home-pi" and "ha_firewall_phase" in item:
                    f_hp = item["ha_firewall_phase"]
                    if not isinstance(f_hp, str) or f_hp not in ("none", "phase1", "phase2"):
                        prov_issues.append(
                            f"INVALID_HA_FIREWALL_PHASE: invalid nftables-home-pi ha_firewall_phase={f_hp!r}"
                        )
                    elif prov_ha_phase_valid and f_hp != recorded_ha_phase:
                        prov_issues.append(
                            f"INVALID_HA_FIREWALL_PHASE: conflicting top-level ({recorded_ha_phase}) vs nftables-home-pi ({f_hp}) ha_firewall_phase"
                        )

        if prov_obj.get("manifest_sha256") != manifest_sha256:
            prov_issues.append(
                f"manifest_sha256 mismatch (host={str(prov_obj.get('manifest_sha256', ''))[:12]}.. "
                f"repo={manifest_sha256[:12]}..)"
            )

        if prov_issues:
            results.append(
                {
                    "kind": "provenance",
                    "id": "provenance",
                    "path": "/opt/secure-home/provenance.json",
                    "status": "DRIFTED",
                    "detail": "; ".join(prov_issues),
                }
            )
        else:
            results.append(
                {
                    "kind": "provenance",
                    "id": "provenance",
                    "path": "/opt/secure-home/provenance.json",
                    "status": "COMPLIANT",
                    "detail": (
                        f"manifest_sha256={manifest_sha256[:12]}.. "
                        f"stage={active_stage} ha_firewall_phase={recorded_ha_phase} "
                        f"git_commit={str(prov_obj.get('git_commit', 'unknown'))[:12]}"
                    ),
                }
            )
        if isinstance(files_list, list):
            for item in files_list:
                if isinstance(item, dict) and "id" in item:
                    prov_by_id[item["id"]] = item
    except Exception as exc:
        if not expected_stage_cli:
            active_stage = "invalid"
        recorded_ha_phase = "invalid"
        prov_ha_phase_valid = False
        results.append(
            {
                "kind": "provenance",
                "id": "provenance",
                "path": "/opt/secure-home/provenance.json",
                "status": "DRIFTED",
                "detail": f"DAMAGED_PROVENANCE: invalid JSON: {exc}",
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
    if active_stage == "stage-a" and dspec.get("stage") == "stage-b" and not dpath.exists():
        results.append(
            {
                "kind": "directory",
                "id": dspec["path"],
                "path": dspec["path"],
                "status": "SKIPPED_STAGE_B",
                "detail": "Stage B directory intentionally absent in stage-a",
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
        eff_owner = dspec.get("stage_a_owner", dspec["owner"]) if active_stage == "stage-a" else dspec["owner"]
        eff_group = dspec.get("stage_a_group", dspec["group"]) if active_stage == "stage-a" else dspec["group"]
        expected_og = f"{eff_owner}:{eff_group}"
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

    if active_stage == "stage-a" and entry.get("stage") == "stage-b" and not fpath.exists():
        results.append(
            {
                "kind": "file",
                "id": fid,
                "path": entry["target_path"],
                "status": "SKIPPED_STAGE_B",
                "detail": "Stage B managed file intentionally absent in stage-a",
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
        raw_bytes = fpath.read_bytes()
        actual_sha = hashlib.sha256(raw_bytes).hexdigest()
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
            if fid == "nftables-home-pi":
                file_phase = pentry.get("ha_firewall_phase", recorded_ha_phase)
                nft_active = "\n".join(
                    ln for ln in raw_bytes.decode("utf-8", errors="replace").splitlines()
                    if not ln.lstrip().startswith("#")
                )
                if not prov_ha_phase_valid:
                    issues.append(f"INVALID_HA_FIREWALL_PHASE: top-level provenance ha_firewall_phase is invalid")
                elif "ha_firewall_phase" in pentry and file_phase != recorded_ha_phase:
                    issues.append(
                        f"INVALID_HA_FIREWALL_PHASE: nftables-home-pi ha_firewall_phase={file_phase!r} conflicts with top-level {recorded_ha_phase!r}"
                    )
                elif file_phase == "none":
                    if re.search(r"\bdport\s+(8123|5353|1900)\b|\bdport\s*\{\s*5353\s*,\s*1900\s*\}", nft_active):
                        issues.append("ha_firewall_phase=none forbids active HA ports (8123/5353/1900)")
                elif file_phase == "phase1":
                    if not re.search(r'iifname\s*!=\s*"lo"\s+tcp\s+dport\s+8123\b.*drop', nft_active):
                        issues.append("ha_firewall_phase=phase1 missing non-loopback 8123/tcp drop rule")
                    if re.search(r"tcp\s+dport\s+8123\b.*accept", nft_active):
                        issues.append("ha_firewall_phase=phase1 must not accept non-loopback 8123/tcp")
                elif file_phase == "phase2":
                    for label, pat in (
                        ("LAN 8123/tcp accept", r"iifname\s+\$LAN_IFACE\s+ip\s+saddr\s+\$LAN_SUBNET\s+tcp\s+dport\s+8123\b.*accept"),
                        ("Tailscale 8123/tcp accept", r"iifname\s+\$TAILSCALE_IFACE\s+ip\s+saddr\s+\$TAILSCALE_CGNAT\s+tcp\s+dport\s+8123\b.*accept"),
                        ("LAN 5353/1900 udp accept", r"iifname\s+\$LAN_IFACE\s+ip\s+saddr\s+\$LAN_SUBNET\s+udp\s+dport\s*\{\s*5353\s*,\s*1900\s*\}.*accept"),
                        ("LAN IPv6 fe80::/10 5353 udp accept", r"iifname\s+\$LAN_IFACE\s+ip6\s+saddr\s+fe80::/10\s+udp\s+dport\s+5353\b.*accept"),
                    ):
                        if not re.search(pat, nft_active):
                            issues.append(f"ha_firewall_phase=phase2 missing {label}")
                else:
                    issues.append(f"INVALID_HA_FIREWALL_PHASE: invalid ha_firewall_phase={file_phase!r}")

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
        detail = f"mode={actual_mode} sha256={actual_sha[:12]}.."
        if fid == "nftables-home-pi":
            detail = f"{detail} ha_firewall_phase={recorded_ha_phase}"
        results.append(
            {
                "kind": "file",
                "id": fid,
                "path": entry["target_path"],
                "status": "COMPLIANT",
                "detail": detail,
            }
        )

compliant = sum(1 for r in results if r["status"] == "COMPLIANT")
skipped_optional = sum(1 for r in results if r["status"] == "SKIPPED_OPTIONAL")
skipped_stage_b = sum(1 for r in results if r["status"] == "SKIPPED_STAGE_B")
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
                "stage": active_stage,
                "ha_firewall_phase": recorded_ha_phase,
                "counts": {
                    "compliant": compliant,
                    "skipped_optional": skipped_optional,
                    "skipped_stage_b": skipped_stage_b,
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
    print(f"== Configuration Drift Report ({mode_banner}, stage={active_stage}, ha_firewall_phase={recorded_ha_phase}) ==")
    for r in results:
        print(f"  {r['status']:<16} [{r['kind']}] {r['path']} — {r['detail']}")
    print(
        f"\nSummary: COMPLIANT={compliant} | SKIPPED_OPTIONAL={skipped_optional} "
        f"| SKIPPED_STAGE_B={skipped_stage_b} | DRIFTED={drifted} | MISSING={missing} "
        f"| UNREADABLE={unreadable} => {overall}"
    )

sys.exit(0 if overall == "COMPLIANT" else 1)
PY
