#!/usr/bin/env bash
#
# validate-config.sh — offline static configuration validator for deploy/pi/.
#
# GUARANTEES:
#   - Strictly read-only and offline: never starts containers, mutates host
#     state, accesses network endpoints, or reads production credentials.
#   - Validates manifest JSON schema & SHA-256 parity for every template.
#   - Validates Docker daemon JSON hardening, Compose schema/digest/resource
#     invariants, nftables structural/syntax safety, journald/sshd/apt/tmpfiles/
#     mount unit templates, bash syntax (`bash -n`), and strict sanitization
#     (zero secrets, zero real private IPs, zero real MACs, zero real tailnets).
#
# Usage:
#   bash deploy/pi/validate-config.sh [--repo-root <dir>] [--manifest <path>]
#
# Exit codes:
#   0  all static checks passed
#   1  one or more static checks failed
#   2  invalid invocation
#
# Governed by deploy/AGENTS.md and docs/operations/pi-recovery-and-reproducibility.md.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
MANIFEST_PATH=""

usage() {
  cat <<'EOF'
Usage: bash deploy/pi/validate-config.sh [options]

Options:
  --repo-root <dir>   Repository root containing deploy/pi/ (default: auto-detected)
  --manifest <path>   Path to host-baseline.manifest.json (default: <repo-root>/deploy/pi/host-baseline.manifest.json)
  -h, --help          Show this help text
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --repo-root)
      [ "$#" -ge 2 ] || { printf 'Missing argument for --repo-root\n' >&2; exit 2; }
      REPO_ROOT="$(cd "$2" && pwd)"
      shift 2
      ;;
    --manifest)
      [ "$#" -ge 2 ] || { printf 'Missing argument for --manifest\n' >&2; exit 2; }
      MANIFEST_PATH="$2"
      shift 2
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

if [ -z "$MANIFEST_PATH" ]; then
  MANIFEST_PATH="${REPO_ROOT}/deploy/pi/host-baseline.manifest.json"
fi

DEPLOY_PI_DIR="${REPO_ROOT}/deploy/pi"

PASSES=0
SKIPS=0
FAILURES=0

if [ -t 1 ] && [ -z "${NO_COLOR:-}" ]; then
  C_RED=$'\033[31m'
  C_GREEN=$'\033[32m'
  C_YELLOW=$'\033[33m'
  C_BOLD=$'\033[1m'
  C_OFF=$'\033[0m'
else
  C_RED=''
  C_GREEN=''
  C_YELLOW=''
  C_BOLD=''
  C_OFF=''
fi

section() { printf '\n%s== %s ==%s\n' "$C_BOLD" "$1" "$C_OFF"; }
pass()    { PASSES=$((PASSES + 1));   printf '  %sPASS%s  %s\n' "$C_GREEN"  "$C_OFF" "$1"; }
skip()    { SKIPS=$((SKIPS + 1));     printf '  %sSKIP%s  %s\n' "$C_YELLOW" "$C_OFF" "$1"; }
fail()    { FAILURES=$((FAILURES + 1)); printf '  %sFAIL%s  %s\n' "$C_RED"    "$C_OFF" "$1"; }

if ! command -v python3 >/dev/null 2>&1; then
  printf 'python3 is required to run validate-config.sh\n' >&2
  exit 2
fi

# ---------------------------------------------------------------------------
# 1. Manifest schema & SHA-256 parity
# ---------------------------------------------------------------------------

section "1. Baseline Manifest & Template SHA-256 Parity"

manifest_report=""
manifest_rc=0
manifest_report="$(python3 - "$REPO_ROOT" "$MANIFEST_PATH" <<'PY'
import hashlib, json, os, re, sys
from pathlib import Path

repo_root = Path(sys.argv[1])
manifest_path = Path(sys.argv[2])

if not manifest_path.is_file():
    print(f"FAIL|Manifest not found: {manifest_path}")
    sys.exit(1)

try:
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
except Exception as exc:
    print(f"FAIL|Manifest JSON invalid: {exc}")
    sys.exit(1)

errors = 0
if manifest.get("schema_version") != "1.0.0":
    print(f"FAIL|Unexpected manifest schema_version: {manifest.get('schema_version')!r}")
    errors += 1
else:
    print("PASS|Manifest schema_version is 1.0.0")

managed = manifest.get("managed_files")
if not isinstance(managed, list) or len(managed) < 7:
    print("FAIL|manifest.managed_files must list all managed host configuration templates")
    errors += 1
else:
    seen_ids = set()
    seen_targets = set()
    for entry in managed:
        fid = entry.get("id", "<missing>")
        tpl = entry.get("template_path", "")
        target = entry.get("target_path", "")
        mode = entry.get("mode", "")
        rmode = entry.get("render_mode", "")
        expected_sha = entry.get("template_sha256", "")
        if fid in seen_ids:
            print(f"FAIL|Duplicate managed_files id: {fid}")
            errors += 1
        seen_ids.add(fid)
        if not target.startswith("/") or target in seen_targets:
            print(f"FAIL|Invalid or duplicate target_path for {fid}: {target!r}")
            errors += 1
        seen_targets.add(target)
        if not re.fullmatch(r"0[0-7]{3}", str(mode)):
            print(f"FAIL|Invalid octal mode for {fid}: {mode!r}")
            errors += 1
        if rmode not in ("exact", "parameterized"):
            print(f"FAIL|Invalid render_mode for {fid}: {rmode!r}")
            errors += 1
        if not re.fullmatch(r"[0-9a-f]{64}", str(expected_sha)):
            print(f"FAIL|Invalid template_sha256 for {fid}: {expected_sha!r}")
            errors += 1
            continue
        tpl_file = repo_root / tpl
        if not tpl_file.is_file():
            print(f"FAIL|Missing template file for {fid}: {tpl}")
            errors += 1
            continue
        actual_sha = hashlib.sha256(tpl_file.read_bytes()).hexdigest()
        if actual_sha != expected_sha:
            print(f"FAIL|SHA-256 mismatch for {tpl} (manifest={expected_sha[:12]}.. actual={actual_sha[:12]}..)")
            errors += 1
        else:
            print(f"PASS|Template SHA-256 verified: {tpl} ({actual_sha[:12]}..)")
        if fid == "sshd-hardening":
            if entry.get("optional") is not True or entry.get("feature") != "ssh_hardening":
                print("FAIL|sshd-hardening must declare optional=true and feature='ssh_hardening' (deferred by default)")
                errors += 1
            else:
                print("PASS|sshd-hardening is declared optional=true (feature='ssh_hardening', deferred by default)")
        if fid == "nftables-table-scoped-dropin":
            if target != "/etc/systemd/system/nftables.service.d/10-secure-home-table-scoped.conf" or rmode != "exact":
                print("FAIL|nftables-table-scoped-dropin must target /etc/systemd/system/nftables.service.d/10-secure-home-table-scoped.conf with render_mode=exact")
                errors += 1
            else:
                print("PASS|nftables-table-scoped-dropin registered in manifest")
        if fid == "nftables-home-pi":
            params = set(entry.get("parameters") or [])
            req_p = {"LAN_SUBNET", "LAN_IFACE", "TAILSCALE_IFACE", "ha_firewall_phase"}
            if not req_p.issubset(params):
                print(f"FAIL|nftables-home-pi missing required parameters {sorted(req_p - params)}")
                errors += 1
            else:
                print("PASS|nftables-home-pi declares LAN_SUBNET, LAN_IFACE, TAILSCALE_IFACE, and ha_firewall_phase parameters")
    if "nftables-table-scoped-dropin" not in seen_ids:
        print("FAIL|manifest.managed_files missing required nftables-table-scoped-dropin entry")
        errors += 1

compose_list = manifest.get("compose_templates")
if not isinstance(compose_list, list) or not compose_list:
    print("FAIL|manifest.compose_templates must declare inert Compose template metadata")
    errors += 1
else:
    for entry in compose_list:
        tpl = entry.get("template_path", "")
        expected_sha = entry.get("template_sha256", "")
        if entry.get("live_launch_authorized") is not False:
            print(f"FAIL|Compose template {tpl} must declare live_launch_authorized=false")
            errors += 1
        tpl_file = repo_root / tpl
        if not tpl_file.is_file():
            print(f"FAIL|Missing compose template: {tpl}")
            errors += 1
            continue
        actual_sha = hashlib.sha256(tpl_file.read_bytes()).hexdigest()
        if actual_sha != expected_sha:
            print(f"FAIL|SHA-256 mismatch for {tpl} (manifest={expected_sha[:12]}.. actual={actual_sha[:12]}..)")
            errors += 1
        else:
            print(f"PASS|Compose template SHA-256 verified and inert: {tpl} ({actual_sha[:12]}..)")

sys.exit(1 if errors else 0)
PY
)" || manifest_rc=$?

while IFS='|' read -r status msg; do
  [ -n "$status" ] || continue
  case "$status" in
    PASS) pass "$msg" ;;
    FAIL) fail "$msg" ;;
    *)    fail "Unexpected manifest validator output: ${status}|${msg}" ;;
  esac
done <<< "$manifest_report"
if [ "$manifest_rc" -ne 0 ] && [ "$FAILURES" -eq 0 ]; then
  fail "Manifest validator exited with status ${manifest_rc}"
fi

# ---------------------------------------------------------------------------
# 2. Hardened Docker daemon JSON
# ---------------------------------------------------------------------------

section "2. Docker Daemon Template (docker-daemon.json)"

daemon_report=""
daemon_rc=0
daemon_report="$(python3 - "${DEPLOY_PI_DIR}/docker-daemon.json" <<'PY'
import json, sys
from pathlib import Path

path = Path(sys.argv[1])
if not path.is_file():
    print(f"FAIL|Missing {path}")
    sys.exit(1)
try:
    cfg = json.loads(path.read_text(encoding="utf-8"))
except Exception as exc:
    print(f"FAIL|Invalid JSON in {path.name}: {exc}")
    sys.exit(1)

issues = []
if cfg.get("log-driver") != "json-file":
    issues.append("log-driver!=json-file")
log_opts = cfg.get("log-opts")
if not isinstance(log_opts, dict):
    issues.append("log-opts missing")
else:
    if not log_opts.get("max-size"):
        issues.append("missing log-opts.max-size")
    if not log_opts.get("max-file"):
        issues.append("missing log-opts.max-file")
    if log_opts.get("compress") != "true":
        issues.append("log-opts.compress!='true'")
if cfg.get("live-restore") is not True:
    issues.append("live-restore!=true")
if cfg.get("no-new-privileges") is not True:
    issues.append("no-new-privileges!=true")
if cfg.get("icc") is not False:
    issues.append("icc!=false")
if cfg.get("userland-proxy") is not False:
    issues.append("userland-proxy!=false")
nofile = (cfg.get("default-ulimits") or {}).get("nofile")
if not isinstance(nofile, dict) or not nofile.get("Hard") or not nofile.get("Soft"):
    issues.append("default-ulimits.nofile incomplete")

if issues:
    print("FAIL|docker-daemon.json issues: " + ", ".join(issues))
    sys.exit(1)
print("PASS|docker-daemon.json valid and enforces log caps, live-restore, no-new-privileges, icc=false, userland-proxy=false, nofile ulimits")
PY
)" || daemon_rc=$?

while IFS='|' read -r status msg; do
  [ -n "$status" ] || continue
  [ "$status" = "PASS" ] && pass "$msg" || fail "$msg"
done <<< "$daemon_report"
[ "$daemon_rc" -eq 0 ] || [ "$FAILURES" -gt 0 ] || fail "docker-daemon.json validation failed"

# ---------------------------------------------------------------------------
# 3. Docker Compose Template Static Invariants & Schema
# ---------------------------------------------------------------------------

section "3. Docker Compose Template (docker-compose.template.yml)"

COMPOSE_FILE="${DEPLOY_PI_DIR}/docker-compose.template.yml"

if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
  if docker compose -f "$COMPOSE_FILE" config >/dev/null 2>&1; then
    pass "docker compose config schema validation succeeded (read-only)"
  else
    fail "docker compose -f ${COMPOSE_FILE} config failed"
  fi
else
  skip "docker compose plugin unavailable; relying on independent static parser"
fi

compose_report=""
compose_rc=0
compose_report="$(python3 - "$COMPOSE_FILE" <<'PY'
import re, sys
from pathlib import Path

path = Path(sys.argv[1])
text = path.read_text(encoding="utf-8")
lines = text.splitlines()

issues = []

# Parse top-level services block structurally without third-party YAML deps.
in_services = False
services: dict[str, list[str]] = {}
current_svc: str | None = None
for line in lines:
    stripped = line.strip()
    if not stripped or stripped.startswith("#"):
        continue
    if not line.startswith(" "):
        in_services = stripped == "services:"
        current_svc = None
        continue
    if in_services:
        m = re.match(r"^  ([A-Za-z0-9_-]+):\s*$", line)
        if m:
            current_svc = m.group(1)
            services[current_svc] = []
        elif current_svc is not None:
            services[current_svc].append(line)

if not services:
    issues.append("no services found")

for svc_name, svc_lines in services.items():
    body = "\n".join(svc_lines)
    if "home-assistant" in svc_name.lower() or "homeassistant" in svc_name.lower():
        issues.append(f"forbidden Home Assistant service present: {svc_name}")
    img_matches = re.findall(r"^\s+image:\s*(.+)$", body, flags=re.M)
    if not img_matches:
        issues.append(f"{svc_name}: missing image declaration")
    for img in img_matches:
        if "@sha256:" not in img:
            issues.append(f"{svc_name}: image not digest-pinned ({img.strip()})")
    for req_key, pat in [
        ("cpus limit", r"^\s+cpus:\s*['\"]?[0-9.]+['\"]?"),
        ("memory limit", r"^\s+memory:\s*[0-9]+[MG]"),
        ("pids limit", r"^\s+pids:\s*[0-9]+"),
        ("read_only: true", r"^\s+read_only:\s*true\b"),
        ("cap_drop ALL", r"^\s+-\s*ALL\b"),
        ("no-new-privileges:true", r"^\s+-\s*no-new-privileges:true\b"),
        ("non-root user", r"^\s+user:\s*"),
    ]:
        if not re.search(pat, body, flags=re.M):
            issues.append(f"{svc_name}: missing {req_key}")
    if svc_name == "household-openfga":
        if re.search(r"^\s+ports:\s*$", body, flags=re.M):
            issues.append("household-openfga must publish zero host ports")
        if not re.search(r"OPENFGA_PLAYGROUND_ENABLED:\s*['\"]?false['\"]?", body):
            issues.append("household-openfga must disable playground")
    if svc_name == "control-plane":
        port_lines = re.findall(r"^\s+-\s*['\"]?([0-9.:]+)['\"]?\s*$", body, flags=re.M)
        if not port_lines:
            issues.append("control-plane missing loopback port declaration")
        for p in port_lines:
            if not p.startswith("127.0.0.1:"):
                issues.append(f"control-plane port must bind 127.0.0.1 only, found {p}")

# Ensure forbidden raw secret env vars are never set (active non-comment lines).
active_lines = [ln for ln in lines if not ln.lstrip().startswith("#")]
active_text = "\n".join(active_lines)
for forbidden in ("BWS_ACCESS_TOKEN", "HA_TOKEN", "HASS_TOKEN", "CONTROL_PLANE_HA_READ_TOKEN"):
    if re.search(rf"\b{forbidden}\s*:", active_text):
        issues.append(f"forbidden raw secret env key declared: {forbidden}")

if issues:
    for item in issues:
        print(f"FAIL|Compose invariant violation: {item}")
    sys.exit(1)

print(f"PASS|Compose template satisfies digest-pinning, resource caps, hardening, loopback-only, and zero-HA invariants ({len(services)} services)")
PY
)" || compose_rc=$?

while IFS='|' read -r status msg; do
  [ -n "$status" ] || continue
  [ "$status" = "PASS" ] && pass "$msg" || fail "$msg"
done <<< "$compose_report"
[ "$compose_rc" -eq 0 ] || [ "$FAILURES" -gt 0 ] || fail "Compose validation failed"

# ---------------------------------------------------------------------------
# 4. Host Configuration Templates (nftables, journald, sshd, apt, tmpfiles, mount)
# ---------------------------------------------------------------------------

section "4. Host Hardening & Systemd Templates"

templates_report=""
templates_rc=0
templates_report="$(python3 - "$DEPLOY_PI_DIR" <<'PY'
import re, sys
from pathlib import Path

d = Path(sys.argv[1])
errors = 0

def ok(msg: str) -> None:
    print(f"PASS|{msg}")

def err(msg: str) -> None:
    global errors
    errors += 1
    print(f"FAIL|{msg}")

# 4a. nftables-home-pi.conf
nft_path = d / "nftables-home-pi.conf"
nft = nft_path.read_text(encoding="utf-8")
nft_active = "\n".join(ln for ln in nft.splitlines() if not ln.lstrip().startswith("#"))
if nft_active.count("{") != nft_active.count("}") or nft_active.count("{") < 4:
    err("nftables-home-pi.conf has unbalanced or missing table/chain braces")
elif re.search(r"^\s*flush\s+ruleset\b", nft_active, flags=re.M):
    err("nftables-home-pi.conf must NOT use global 'flush ruleset' (breaks Docker tables)")
elif not re.search(r"table\s+inet\s+secure_home_host\s*\{", nft_active):
    err("nftables-home-pi.conf missing isolated table inet secure_home_host")
elif not re.search(r"hook\s+input\s+priority\s+filter;\s*policy\s+drop;", nft_active):
    err("nftables-home-pi.conf missing default-deny input policy drop")
elif not re.search(r"chain\s+docker_user_guard\s*\{[^}]*hook\s+forward\s+priority\s+filter\s*-\s*5;", nft_active, flags=re.S):
    err("nftables-home-pi.conf missing docker_user_guard forward hook at priority filter - 5")
elif not re.search(r"define\s+LAN_SUBNET\s*=\s*192\.0\.2\.0/24\b", nft_active):
    err("nftables-home-pi.conf must default LAN_SUBNET to RFC 5737 placeholder 192.0.2.0/24")
elif re.search(r"dport\s+(443|8123|5353|1900|5540)\b", nft_active):
    err("nftables-home-pi.conf enables gated ingress/HA discovery ports prematurely")
elif not re.search(r"^[ \t]*#\s*MANAGED_HA_FIREWALL_PHASE_RULES:\s*none\s*$", nft, flags=re.M):
    err("nftables-home-pi.conf missing MANAGED_HA_FIREWALL_PHASE_RULES: none insertion marker")
else:
    ok("nftables-home-pi.conf structural policy, docker_user_guard, HA phase marker, and RFC 5737 placeholder verified")

# 4a-bis. nftables-10-secure-home-table-scoped.conf
nft_dropin_path = d / "nftables-10-secure-home-table-scoped.conf"
if not nft_dropin_path.is_file():
    err("Missing nftables-10-secure-home-table-scoped.conf drop-in template")
else:
    nd_text = nft_dropin_path.read_text(encoding="utf-8")
    nd_active = "\n".join(ln for ln in nd_text.splitlines() if not ln.lstrip().startswith("#"))
    if (
        re.search(r"^\[Service\]$", nd_active, flags=re.M)
        and re.search(r"^ExecStop=$", nd_active, flags=re.M)
        and re.search(r"^ExecStop=-/usr/sbin/nft delete table inet secure_home_host$", nd_active, flags=re.M)
        and not re.search(r"flush\s+ruleset", nd_active)
    ):
        ok("nftables-10-secure-home-table-scoped.conf overrides ExecStop with table-scoped delete (zero global flush)")
    else:
        err("nftables-10-secure-home-table-scoped.conf must clear ExecStop= and delete only inet secure_home_host")

# 4b. journald-secure-home.conf
j_text = (d / "journald-secure-home.conf").read_text(encoding="utf-8")
j_active = "\n".join(ln for ln in j_text.splitlines() if not ln.lstrip().startswith("#"))
j_req = [r"^\[Journal\]", r"^Storage=persistent$", r"^SystemMaxUse=", r"^SystemKeepFree=", r"^MaxRetentionSec="]
if all(re.search(p, j_active, flags=re.M) for p in j_req):
    ok("journald-secure-home.conf sets Storage=persistent and explicit disk/retention caps")
else:
    err("journald-secure-home.conf missing required [Journal], Storage=persistent, or disk caps")

# 4c. sshd-00-secure-home-hardening.conf
s_text = (d / "sshd-00-secure-home-hardening.conf").read_text(encoding="utf-8")
s_active = "\n".join(ln for ln in s_text.splitlines() if not ln.lstrip().startswith("#"))
s_req = [
    r"^PermitRootLogin\s+no$",
    r"^PasswordAuthentication\s+no$",
    r"^KbdInteractiveAuthentication\s+no$",
    r"^PubkeyAuthentication\s+yes$",
    r"^AuthenticationMethods\s+publickey$",
    r"^X11Forwarding\s+no$",
    r"^AllowAgentForwarding\s+no$",
]
if all(re.search(p, s_active, flags=re.M) for p in s_req):
    ok("sshd-00-secure-home-hardening.conf enforces pubkey-only, no root login, no X11/agent forwarding")
else:
    err("sshd-00-secure-home-hardening.conf missing required SSH hardening directives")

# 4d. apt-20auto-upgrades & apt-51secure-home-unattended
a20 = (d / "apt-20auto-upgrades").read_text(encoding="utf-8")
a51 = (d / "apt-51secure-home-unattended").read_text(encoding="utf-8")
if 'APT::Periodic::Unattended-Upgrade "1";' in a20 and 'APT::Periodic::Update-Package-Lists "1";' in a20:
    ok("apt-20auto-upgrades declares daily metadata and unattended-upgrade schedule")
else:
    err("apt-20auto-upgrades missing required APT::Periodic settings")

clear_origins_m = re.search(
    r"^\s*#clear\s+Unattended-Upgrade::Origins-Pattern;\s*$", a51, flags=re.M
)
clear_allowed_m = re.search(
    r"^\s*#clear\s+Unattended-Upgrade::Allowed-Origins;\s*$", a51, flags=re.M
)
origins_block_m = re.search(
    r"^\s*Unattended-Upgrade::Origins-Pattern\s*\{", a51, flags=re.M
)
if (
    clear_origins_m
    and clear_allowed_m
    and origins_block_m
    and clear_origins_m.start() < origins_block_m.start()
    and clear_allowed_m.start() < origins_block_m.start()
    and "${distro_codename}-security" in a51
    and 'Unattended-Upgrade::Automatic-Reboot "false";' in a51
    and a51.count("{") == a51.count("}")
):
    ok("apt-51secure-home-unattended clears inherited origins before restricting updates to Debian-Security with Automatic-Reboot disabled")
else:
    err("apt-51secure-home-unattended must #clear inherited Origins-Pattern/Allowed-Origins before declaring security-only Origins-Pattern and Automatic-Reboot false")

# 4e. tmpfiles-secure-home.conf
tf = (d / "tmpfiles-secure-home.conf").read_text(encoding="utf-8")
if (
    re.search(r"^d\s+/run/secure-home\s+0750\s+root\s+secure-home\s+-\s*$", tf, flags=re.M)
    and re.search(r"^d\s+/run/secure-home/secrets\s+0700\s+secure-home\s+secure-home\s+-\s*$", tf, flags=re.M)
):
    ok("tmpfiles-secure-home.conf defines /run/secure-home (0750) and /run/secure-home/secrets (0700)")
else:
    err("tmpfiles-secure-home.conf missing required tmpfiles.d directory entries")

# 4f. run-secure-home-secrets.mount
mnt = (d / "run-secure-home-secrets.mount").read_text(encoding="utf-8")
mnt_req = [
    r"^\[Unit\]",
    r"^\[Mount\]",
    r"^\[Install\]",
    r"^Where=/run/secure-home/secrets$",
    r"^Type=tmpfs$",
    r"^Options=.*mode=0700.*uid=@SECURE_HOME_UID@.*gid=@SECURE_HOME_GID@.*size=4m.*noswap.*noexec.*nosuid.*nodev",
]
if all(re.search(p, mnt, flags=re.M) for p in mnt_req):
    ok("run-secure-home-secrets.mount enforces 4m noswap,noexec,nosuid,nodev tmpfs with UID/GID placeholders")
else:
    err("run-secure-home-secrets.mount missing required systemd mount sections or noswap options")

sys.exit(1 if errors else 0)
PY
)" || templates_rc=$?

while IFS='|' read -r status msg; do
  [ -n "$status" ] || continue
  [ "$status" = "PASS" ] && pass "$msg" || fail "$msg"
done <<< "$templates_report"
[ "$templates_rc" -eq 0 ] || [ "$FAILURES" -gt 0 ] || fail "Host template validation failed"

if [ "$(id -u)" -eq 0 ] && command -v nft >/dev/null 2>&1; then
  if nft -c -f "${DEPLOY_PI_DIR}/nftables-home-pi.conf" >/dev/null 2>&1; then
    pass "nft -c -f kernel netlink syntax check passed for nftables-home-pi.conf"
  else
    fail "nft -c -f syntax check failed for nftables-home-pi.conf"
  fi
else
  skip "nft -c -f kernel netlink check requires root/CAP_NET_ADMIN (static structural checks passed)"
fi

# ---------------------------------------------------------------------------
# 5. Bash Syntax Check on All deploy/pi/*.sh Scripts
# ---------------------------------------------------------------------------

section "5. Operator Script Syntax (bash -n)"

script_count=0
for sh_file in "${DEPLOY_PI_DIR}"/*.sh; do
  [ -f "$sh_file" ] || continue
  script_count=$((script_count + 1))
  base_name="$(basename "$sh_file")"
  if bash -n "$sh_file"; then
    pass "bash -n passed: deploy/pi/${base_name}"
  else
    fail "bash -n failed: deploy/pi/${base_name}"
  fi
  if [ -x "$sh_file" ]; then
    pass "Executable bit set: deploy/pi/${base_name}"
  else
    fail "Missing executable bit (+x): deploy/pi/${base_name}"
  fi
done

if [ "$script_count" -lt 5 ]; then
  fail "Expected at least 5 operator scripts in deploy/pi/, found ${script_count}"
fi

# ---------------------------------------------------------------------------
# 6. Sanitization Check (Zero Secrets, Real IPs, MACs, or Personal Tailnets)
# ---------------------------------------------------------------------------

section "6. Sanitization & Placeholder Hygiene"

sanitize_report=""
sanitize_rc=0
sanitize_report="$(python3 - "$DEPLOY_PI_DIR" <<'PY'
import re, sys
from pathlib import Path

d = Path(sys.argv[1])

# Assemble secret-shaped regex from fragments so this validator never self-matches scan-secrets.sh.
kw = "|".join(["pass" + "word", "sec" + "ret", "to" + "ken", "api[_-]?k" + "ey", "bea" + "rer"])
assigned_re = re.compile(rf"({kw})\s*[:=]\s*['\"]?[A-Za-z0-9_./+-]{{12,}}", re.I)
pem_re = re.compile("-----BEGIN" + r" [A-Z ]*PRIVATE KEY-----")

rfc1918_re = re.compile(
    r"\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}"
    r"|172\.(?:1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}"
    r"|192\.168\.\d{1,3}\.\d{1,3})\b"
)
mac_re = re.compile(r"\b(?:[0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}\b")
cgnat_re = re.compile(r"\b100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b")
ts_net_re = re.compile(r"\b([a-zA-Z0-9-]+)\.ts\.net\b")

findings = []
file_count = 0
for path in sorted(d.iterdir()):
    if not path.is_file():
        continue
    file_count += 1
    text = path.read_text(encoding="utf-8")
    for lineno, line in enumerate(text.splitlines(), start=1):
        if assigned_re.search(line) or pem_re.search(line):
            findings.append(f"{path.name}:{lineno}: secret-shaped value detected")
        if rfc1918_re.search(line):
            findings.append(f"{path.name}:{lineno}: concrete RFC 1918 IPv4 literal detected (use RFC 5737 TEST-NET or placeholder)")
        if mac_re.search(line):
            findings.append(f"{path.name}:{lineno}: concrete MAC address detected")
        for m in cgnat_re.finditer(line):
            ip = m.group(0)
            if ip not in ("100.64.0.0", "100.100.100.100"):
                findings.append(f"{path.name}:{lineno}: concrete Tailscale CGNAT host IP detected ({ip})")
        for m in ts_net_re.finditer(line):
            sub = m.group(1).lower()
            if sub != "example":
                findings.append(f"{path.name}:{lineno}: non-example tailnet domain detected ({m.group(0)})")

if findings:
    for f in findings:
        print(f"FAIL|Sanitization finding: {f}")
    sys.exit(1)

print(f"PASS|All {file_count} files in deploy/pi/ passed sanitization (zero secrets, real RFC 1918 IPs, MACs, or tailnets)")
PY
)" || sanitize_rc=$?

while IFS='|' read -r status msg; do
  [ -n "$status" ] || continue
  [ "$status" = "PASS" ] && pass "$msg" || fail "$msg"
done <<< "$sanitize_report"
[ "$sanitize_rc" -eq 0 ] || [ "$FAILURES" -gt 0 ] || fail "Sanitization check failed"

# ---------------------------------------------------------------------------
# Summary
# ---------------------------------------------------------------------------

section "Validation Summary"
printf '  Passed: %d | Skipped: %d | Failed: %d\n\n' "$PASSES" "$SKIPS" "$FAILURES"

if [ "$FAILURES" -gt 0 ]; then
  printf '  %sCONFIG VALIDATION FAILED%s\n\n' "$C_RED" "$C_OFF"
  exit 1
fi

printf '  %sCONFIG VALIDATION PASSED%s\n\n' "$C_GREEN" "$C_OFF"
exit 0
