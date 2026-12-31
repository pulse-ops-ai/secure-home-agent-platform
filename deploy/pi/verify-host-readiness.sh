#!/usr/bin/env bash
#
# verify-host-readiness.sh — strictly READ-ONLY host-readiness verification
# for a Debian 13 (trixie) ARM64 Raspberry Pi 5 control-plane host.
#
# GUARANTEES:
#   - Strictly read-only and idempotent: never modifies files, installs
#     packages, restarts services, or mutates host or container state.
#   - Never reads, echoes, or prints secret file contents or secret variables.
#   - Safe to run before and after applying deploy/pi/prepare-host.sh.
#   - Supports --root <dir> and --fixture-env <file> for offline fixture tests.
#
# Exit codes:
#   0  all required baseline checks passed (warnings may still be reported)
#   1  one or more required baseline checks failed
#   2  invalid invocation
#
# Governed by docs/operations/pi-deployment-baseline.md,
# docs/operations/pi-recovery-and-reproducibility.md, and deploy/AGENTS.md.

set -uo pipefail

# Ensure standard sbin locations are searchable even when invoked without sudo.
export PATH="/usr/sbin:/sbin:${PATH}"

TARGET_ROOT="/"
FIXTURE_ENV=""
REQUIRE_SSH_HARDENING=0
REQUESTED_STAGE=""
REQUESTED_HA_PHASE=""
REQUIRE_ONBOARDING_READY=0

usage() {
  cat <<'EOF'
Usage: bash deploy/pi/verify-host-readiness.sh [options]

Options:
  --root <dir>              Inspect a staged root directory instead of / (offline fixture mode)
  --fixture-env <file>      Key=value fixture metadata file for offline tests (never sourced)
  --stage <stage-a|full>    Verify Stage A or full host baseline (default: reads provenance.json, else full)
  --expected-ha-firewall-phase <none|phase1|phase2>
                            Assert expected HA firewall phase on disk, in provenance.json, and in live kernel nftables
  --require-onboarding-ready, --onboarding-ready
                            Strictly require effective live kernel Phase 1 HA onboarding isolation
                            (non-loopback 8123/tcp drop, zero 8123/tcp accept) before reporting ready
  --require-ssh-hardening   Enforce optional SSH pubkey-only hardening (deferred/INFO by default)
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
    --fixture-env)
      [ "$#" -ge 2 ] || { printf 'Missing argument for --fixture-env\n' >&2; exit 2; }
      FIXTURE_ENV="$2"
      shift 2
      ;;
    --stage)
      [ "$#" -ge 2 ] || { printf 'Missing argument for --stage\n' >&2; exit 2; }
      case "$2" in
        stage-a|full) REQUESTED_STAGE="$2" ;;
        *) printf 'Invalid --stage value: %s (expected stage-a or full)\n' "$2" >&2; exit 2 ;;
      esac
      shift 2
      ;;
    --expected-ha-firewall-phase)
      [ "$#" -ge 2 ] || { printf 'Missing argument for --expected-ha-firewall-phase\n' >&2; exit 2; }
      case "$2" in
        none|phase1|phase2) REQUESTED_HA_PHASE="$2" ;;
        *) printf 'Invalid --expected-ha-firewall-phase value: %s (expected none, phase1, or phase2)\n' "$2" >&2; exit 2 ;;
      esac
      shift 2
      ;;
    --require-onboarding-ready|--onboarding-ready)
      REQUIRE_ONBOARDING_READY=1
      shift
      ;;
    --require-ssh-hardening)
      REQUIRE_SSH_HARDENING=1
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

if [ "$TARGET_ROOT" != "/" ]; then
  if [ -z "$TARGET_ROOT" ] || [ ! -d "$TARGET_ROOT" ]; then
    printf 'Target --root directory does not exist: %s\n' "$TARGET_ROOT" >&2
    exit 2
  fi
  TARGET_ROOT="$(cd "$TARGET_ROOT" && pwd -P)"
fi

if [ -n "$FIXTURE_ENV" ] && [ ! -r "$FIXTURE_ENV" ]; then
  printf 'Fixture env file not readable: %s\n' "$FIXTURE_ENV" >&2
  exit 2
fi

OFFLINE_MODE=0
if [ "$TARGET_ROOT" != "/" ] || [ -n "$FIXTURE_ENV" ]; then
  OFFLINE_MODE=1
fi

host_path() {
  local p="$1"
  if [ "$TARGET_ROOT" = "/" ]; then
    printf '%s' "$p"
  else
    printf '%s/%s' "$TARGET_ROOT" "${p#/}"
  fi
}

# Read a key from --fixture-env without executing or sourcing arbitrary shell code.
fixture_get() {
  local key="$1"
  if [ -z "$FIXTURE_ENV" ]; then
    return 1
  fi
  awk -F= -v k="$key" '$1 == k {sub(/^[^=]*=/, ""); print; found=1; exit} END {exit(found ? 0 : 1)}' "$FIXTURE_ENV"
}

fixture_has_key() {
  local key="$1"
  if [ -z "$FIXTURE_ENV" ]; then
    return 1
  fi
  awk -F= -v k="$key" '$1 == k {found=1; exit} END {exit(found ? 0 : 1)}' "$FIXTURE_ENV"
}

PASSES=0
WARNINGS=0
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
warn()    { WARNINGS=$((WARNINGS + 1)); printf '  %sWARN%s  %s\n' "$C_YELLOW" "$C_OFF" "$1"; }
fail()    { FAILURES=$((FAILURES + 1)); printf '  %sFAIL%s  %s\n' "$C_RED"    "$C_OFF" "$1"; }
info()    { printf '  INFO  %s\n' "$1"; }

MIN_RAM_MIB=7000
MIN_DISK_FREE_GIB=20
MAX_DISK_USED_PCT=85

if [ "$OFFLINE_MODE" -eq 1 ]; then
  printf '%s[OFFLINE FIXTURE MODE — NOT LIVE HOST EVIDENCE] root=%s%s\n' "$C_YELLOW" "$TARGET_ROOT" "$C_OFF"
fi

# In offline --root staging mode, refuse symlinked ancestors/targets under TARGET_ROOT
# so read-only verification never escapes the staging root onto live host files.
if [ "$TARGET_ROOT" != "/" ]; then
  symlink_escape_found=0
  for rel_seg in \
    etc etc/apt etc/apt/apt.conf.d etc/docker etc/systemd etc/systemd/journald.conf.d \
    etc/systemd/system etc/systemd/system/nftables.service.d \
    etc/systemd/system/nftables.service.d/10-secure-home-table-scoped.conf \
    etc/ssh etc/ssh/sshd_config.d etc/nftables.conf etc/os-release etc/resolv.conf \
    opt opt/secure-home opt/secure-home/config opt/secure-home/provenance.json \
    opt/secure-home/provenance.incomplete.json \
    var var/lib var/lib/secure-home var/log var/log/journal \
    run run/secure-home run/secure-home/secrets \
    boot boot/firmware boot/firmware/cmdline.txt \
    sys sys/fs sys/fs/cgroup sys/fs/cgroup/cgroup.controllers \
    usr usr/lib usr/lib/systemd usr/lib/systemd/journald.conf.d; do
    cand="${TARGET_ROOT}/${rel_seg}"
    if [ -L "$cand" ]; then
      printf '  %sFAIL%s  Refusing symlinked path inside staging --root: %s\n' "$C_RED" "$C_OFF" "$cand" >&2
      symlink_escape_found=1
    fi
  done
  if [ "$symlink_escape_found" -ne 0 ]; then
    exit 1
  fi
fi

unit_is_active() {
  local unit="$1"
  local active_list=""
  if active_list="$(fixture_get "ACTIVE_UNITS" 2>/dev/null)"; then
    printf ',%s,' "$active_list" | grep -qF ",${unit},"
    return $?
  fi
  if [ "$OFFLINE_MODE" -eq 1 ]; then
    return 1
  fi
  command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet "$unit" 2>/dev/null
}

# Read non-secret stage/phase/interface metadata from provenance.json strictly
# (failing closed on damaged JSON or invalid stage/ha_firewall_phase values).
EFFECTIVE_STAGE="${REQUESTED_STAGE:-full}"
RECORDED_STAGE=""
RECORDED_HA_PHASE=""
EFFECTIVE_LAN_IFACE="eth0"
EFFECTIVE_TAILSCALE_IFACE="tailscale0"
LAN_IFACE_INVALID_IN_PROV=""
PROV_PRE_STATUS="MISSING"
PROV_PRE_ISSUES=""
PROV_PRE_READ="$(host_path /opt/secure-home/provenance.json)"
if [ -e "$PROV_PRE_READ" ] && command -v python3 >/dev/null 2>&1; then
  prov_meta="$(python3 - "$PROV_PRE_READ" <<'PY'
import json, re, sys
from pathlib import Path

p = Path(sys.argv[1])
if not p.is_file():
    print("DAMAGED|||||0|DAMAGED_PROVENANCE:not_regular_file")
    sys.exit(0)
try:
    raw_prov = p.read_text(encoding="utf-8")
except OSError as exc:
    msg = str(exc).replace("\n", " ").replace("|", "/")
    print(f"DAMAGED|||||0|DAMAGED_PROVENANCE:unreadable:{msg}")
    sys.exit(0)
try:
    obj = json.loads(raw_prov)
except Exception as exc:
    msg = str(exc).replace("\n", " ").replace("|", "/")
    print(f"DAMAGED|||||0|DAMAGED_PROVENANCE:invalid_json:{msg}")
    sys.exit(0)

if not isinstance(obj, dict):
    print("DAMAGED|||||0|DAMAGED_PROVENANCE:root_not_object")
    sys.exit(0)

iface_re = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.:-]{0,14}$")
issues: list[str] = []

files = obj.get("files")
files_valid = (
    isinstance(files, list)
    and len(files) > 0
    and all(isinstance(x, dict) and isinstance(x.get("id"), str) for x in files)
)
file_ids = {x["id"] for x in files} if files_valid else set()
has_stage = "stage" in obj
has_ha_phase = "ha_firewall_phase" in obj
applied_at = obj.get("applied_at_utc") or obj.get("generated_at_utc")
is_legacy_full = (
    not has_stage
    and not has_ha_phase
    and obj.get("schema_version") == "1.0.0"
    and obj.get("status") in (None, "COMPLETE")
    and files_valid
    and isinstance(applied_at, str)
    and bool(applied_at.strip())
    and {"tmpfiles-secure-home", "systemd-secrets-mount"}.issubset(file_ids)
)

if obj.get("schema_version") != "1.0.0" or obj.get("status") not in (None, "COMPLETE") or not files_valid or not obj.get("manifest_sha256"):
    issues.append("BAD_SCHEMA")

st = ""
hp = ""
if is_legacy_full:
    st = "full"
    hp = "none"
else:
    raw_st = obj.get("stage") if has_stage else None
    if isinstance(raw_st, str) and raw_st in ("stage-a", "full"):
        st = raw_st
    else:
        issues.append(f"INVALID_STAGE:{raw_st!r}")
    raw_hp = obj.get("ha_firewall_phase") if has_ha_phase else None
    if isinstance(raw_hp, str) and raw_hp in ("none", "phase1", "phase2"):
        hp = raw_hp
    else:
        issues.append(f"INVALID_HA_FIREWALL_PHASE:{raw_hp!r}")

li = ""
li_bad = "0"
if "lan_iface" in obj:
    raw_li = obj["lan_iface"]
    if isinstance(raw_li, str) and raw_li != "lo" and iface_re.fullmatch(raw_li):
        li = raw_li
    else:
        li_bad = "1"
        issues.append("BAD_LAN_IFACE")

ti = ""
if "tailscale_iface" in obj:
    raw_ti = obj["tailscale_iface"]
    if isinstance(raw_ti, str) and raw_ti != "lo" and iface_re.fullmatch(raw_ti):
        ti = raw_ti
    else:
        issues.append("BAD_TAILSCALE_IFACE")

if li and ti and li == ti:
    issues.append(f"INVALID_PROVENANCE_INTERFACE:identical_lan_and_tailscale_iface:{li}")

if files_valid:
    for item in files:
        if item.get("id") == "nftables-home-pi" and "ha_firewall_phase" in item:
            f_hp = item["ha_firewall_phase"]
            if not isinstance(f_hp, str) or f_hp not in ("none", "phase1", "phase2"):
                issues.append(f"INVALID_HA_FIREWALL_PHASE:file_phase={f_hp!r}")
            elif hp and f_hp != hp:
                issues.append(f"INVALID_HA_FIREWALL_PHASE:conflicting_file_phase:{f_hp}!={hp}")

status = "VALID" if not issues else "DAMAGED"
issue_str = ";".join(issues).replace("|", "/")
print(f"{status}|{st}|{hp}|{li}|{ti}|{li_bad}|{issue_str}")
PY
)"
  IFS='|' read -r PROV_PRE_STATUS p_stage p_ha_phase p_lan_iface p_ts_iface p_lan_iface_bad PROV_PRE_ISSUES <<< "$prov_meta"
  RECORDED_STAGE="$p_stage"
  RECORDED_HA_PHASE="$p_ha_phase"
  if [ -z "$REQUESTED_STAGE" ] && [ -n "$p_stage" ]; then
    EFFECTIVE_STAGE="$p_stage"
  fi
  if [ -n "$p_lan_iface" ]; then
    EFFECTIVE_LAN_IFACE="$p_lan_iface"
  fi
  if [ -n "$p_ts_iface" ]; then
    EFFECTIVE_TAILSCALE_IFACE="$p_ts_iface"
  fi
  if [ "$p_lan_iface_bad" = "1" ]; then
    LAN_IFACE_INVALID_IN_PROV="1"
  fi
fi

EXPECTED_HA_PHASE=""
if [ -n "$REQUESTED_HA_PHASE" ]; then
  EXPECTED_HA_PHASE="$REQUESTED_HA_PHASE"
elif [ -n "$RECORDED_HA_PHASE" ]; then
  EXPECTED_HA_PHASE="$RECORDED_HA_PHASE"
elif [ "$PROV_PRE_STATUS" = "MISSING" ]; then
  EXPECTED_HA_PHASE="none"
else
  EXPECTED_HA_PHASE="invalid"
fi

# ---------------------------------------------------------------------------
# 1. OS, Architecture, CPU, RAM & Kernel Memory Cgroup Controller
# ---------------------------------------------------------------------------

section "1. OS, ARM64 Hardware & Kernel Memory Cgroup"

os_release_file="$(host_path /etc/os-release)"
if [ -r "$os_release_file" ]; then
  os_id="$(awk -F= '$1=="ID" {gsub(/"/, "", $2); print $2}' "$os_release_file")"
  os_ver="$(awk -F= '$1=="VERSION_ID" {gsub(/"/, "", $2); print $2}' "$os_release_file")"
  os_code="$(awk -F= '$1=="VERSION_CODENAME" {gsub(/"/, "", $2); print $2}' "$os_release_file")"
  if [ "$os_id" = "debian" ] && [ "$os_ver" = "13" ]; then
    pass "OS is Debian 13 (${os_code:-trixie})"
  else
    fail "Expected Debian 13 (trixie), found id=${os_id:-unknown} version=${os_ver:-unknown}"
  fi
else
  fail "${os_release_file} is missing or unreadable"
fi

arch="$(fixture_get "UNAME_M" 2>/dev/null || uname -m 2>/dev/null || echo unknown)"
kernel_rel="$(fixture_get "UNAME_R" 2>/dev/null || uname -r 2>/dev/null || echo unknown)"
if [ "$arch" = "aarch64" ]; then
  pass "Kernel architecture is aarch64 (${kernel_rel})"
else
  fail "Expected aarch64 architecture, found ${arch}"
fi

dpkg_arch="$(fixture_get "DPKG_ARCH" 2>/dev/null || (command -v dpkg >/dev/null 2>&1 && dpkg --print-architecture 2>/dev/null) || echo '')"
if [ -n "$dpkg_arch" ]; then
  if [ "$dpkg_arch" = "arm64" ]; then
    pass "dpkg userspace architecture is arm64"
  else
    fail "Expected dpkg architecture arm64, found ${dpkg_arch}"
  fi
fi

cpus="$(fixture_get "NPROC" 2>/dev/null || nproc 2>/dev/null || echo 0)"
if [ "$cpus" -ge 4 ] 2>/dev/null; then
  pass "CPU count is ${cpus} (>= 4)"
else
  fail "Expected >= 4 CPU cores, found ${cpus}"
fi

mem_mib="$(fixture_get "MEM_MIB" 2>/dev/null || echo '')"
if [ -z "$mem_mib" ]; then
  mem_kib="$(awk '/^MemTotal:/ {print $2}' /proc/meminfo 2>/dev/null || echo 0)"
  mem_mib=$((mem_kib / 1024))
fi
if [ "$mem_mib" -ge "$MIN_RAM_MIB" ] 2>/dev/null; then
  pass "Total RAM is ${mem_mib} MiB (>= ${MIN_RAM_MIB} MiB)"
else
  fail "Expected >= ${MIN_RAM_MIB} MiB RAM, found ${mem_mib} MiB"
fi

# Critical Raspberry Pi OS finding: kernel memory cgroup controller is disabled by default.
cgroup_controllers_file="$(host_path /sys/fs/cgroup/cgroup.controllers)"
if [ -r "$cgroup_controllers_file" ]; then
  if grep -qw memory "$cgroup_controllers_file" 2>/dev/null; then
    pass "Kernel cgroup v2 memory controller is enabled (${cgroup_controllers_file})"
  else
    controllers_val="$(cat "$cgroup_controllers_file" 2>/dev/null || echo unknown)"
    fail "Kernel cgroup memory controller is DISABLED (controllers='${controllers_val}'); Docker memory limits are unenforced — add 'cgroup_enable=memory cgroup_memory=1' to /boot/firmware/cmdline.txt and reboot"
  fi
else
  fail "${cgroup_controllers_file} is unreadable; cannot verify kernel memory cgroup enforcement"
fi

cmdline_file="$(host_path /boot/firmware/cmdline.txt)"
if [ -r "$cmdline_file" ]; then
  if grep -qw 'cgroup_enable=memory' "$cmdline_file" && grep -qw 'cgroup_memory=1' "$cmdline_file"; then
    pass "/boot/firmware/cmdline.txt declares cgroup_enable=memory cgroup_memory=1"
  else
    warn "/boot/firmware/cmdline.txt lacks 'cgroup_enable=memory cgroup_memory=1' (required for persistent memory cgroup enforcement across reboots)"
  fi
fi

# ---------------------------------------------------------------------------
# 2. Storage Headroom & Mount Options
# ---------------------------------------------------------------------------

section "2. Storage & Mount Hygiene"

root_free_gib="$(fixture_get "DISK_FREE_GIB" 2>/dev/null || df -BG --output=avail / 2>/dev/null | awk 'NR==2 {gsub(/[^0-9]/, "", $1); print $1}')"
root_used_pct="$(fixture_get "DISK_USED_PCT" 2>/dev/null || df --output=pcent / 2>/dev/null | awk 'NR==2 {gsub(/[^0-9]/, "", $1); print $1}')"

if [ -n "$root_free_gib" ] && [ "$root_free_gib" -ge "$MIN_DISK_FREE_GIB" ] 2>/dev/null; then
  pass "Root filesystem has ${root_free_gib} GiB free (>= ${MIN_DISK_FREE_GIB} GiB)"
else
  fail "Root filesystem free space (${root_free_gib:-unknown} GiB) is below ${MIN_DISK_FREE_GIB} GiB"
fi

if [ -n "$root_used_pct" ] && [ "$root_used_pct" -lt "$MAX_DISK_USED_PCT" ] 2>/dev/null; then
  pass "Root filesystem usage is ${root_used_pct}% (< ${MAX_DISK_USED_PCT}%)"
else
  fail "Root filesystem usage (${root_used_pct:-unknown}%) meets or exceeds ${MAX_DISK_USED_PCT}%"
fi

root_opts="$(fixture_get "ROOT_MOUNT_OPTS" 2>/dev/null || (command -v findmnt >/dev/null 2>&1 && findmnt -no OPTIONS / 2>/dev/null) || echo '')"
if [ -n "$root_opts" ]; then
  if printf ',%s,' "$root_opts" | grep -q ',noatime,'; then
    pass "Root filesystem mounted with noatime"
  else
    warn "Root filesystem does not have noatime set (options: ${root_opts})"
  fi
fi

# ---------------------------------------------------------------------------
# 3. Time Synchronization & RTC Battery
# ---------------------------------------------------------------------------

section "3. Clock Synchronization & RTC"

if unit_is_active "systemd-timesyncd.service" || unit_is_active "systemd-timesyncd"; then
  pass "systemd-timesyncd.service is active"
else
  fail "systemd-timesyncd.service is not active"
fi

ntp_sync="$(fixture_get "NTP_SYNC" 2>/dev/null || echo '')"
if [ -z "$ntp_sync" ] && command -v timedatectl >/dev/null 2>&1 && [ "$OFFLINE_MODE" -eq 0 ]; then
  ntp_sync="$(timedatectl show -p NTPSynchronized --value 2>/dev/null || echo no)"
fi
if [ "$ntp_sync" = "yes" ]; then
  pass "System clock is NTP-synchronized"
elif [ -n "$ntp_sync" ]; then
  fail "System clock is NOT NTP-synchronized (NTPSynchronized=${ntp_sync})"
else
  warn "timedatectl not available; cannot verify NTPSynchronized status"
fi

rtc_mv="$(fixture_get "RTC_BATTERY_UV" 2>/dev/null || echo '')"
if [ -z "$rtc_mv" ] && [ "$OFFLINE_MODE" -eq 0 ]; then
  for rtc_path in /sys/devices/platform/soc*/soc*:rpi_rtc/rtc/rtc0/battery_voltage /sys/class/rtc/rtc0/device/battery_voltage; do
    if [ -r "$rtc_path" ]; then
      rtc_mv="$(cat "$rtc_path" 2>/dev/null || echo '')"
      break
    fi
  done
fi
if [ -n "$rtc_mv" ]; then
  if [ "$rtc_mv" -gt 2000000 ] 2>/dev/null; then
    pass "Pi 5 RTC battery voltage healthy (${rtc_mv} uV; aids WAN-down cold-boot clock stability)"
  else
    warn "Pi 5 RTC battery voltage low or absent (${rtc_mv} uV); verify LAN NTP fallback for WAN-down cold boots"
  fi
else
  info "Pi 5 RTC battery voltage sysfs node not present (verify LAN NTP fallback in systemd-timesyncd)"
fi

# ---------------------------------------------------------------------------
# 4. Docker Engine, Compose & Hardened daemon.json
# ---------------------------------------------------------------------------

section "4. Docker Runtime & daemon.json"

docker_ver="$(fixture_get "DOCKER_VERSION" 2>/dev/null || (command -v docker >/dev/null 2>&1 && docker --version 2>/dev/null) || echo '')"
if [ -n "$docker_ver" ]; then
  pass "Docker CLI present (${docker_ver})"
else
  fail "Docker CLI not found"
fi

compose_ver="$(fixture_get "COMPOSE_VERSION" 2>/dev/null || (command -v docker >/dev/null 2>&1 && docker compose version 2>/dev/null) || echo '')"
if [ -n "$compose_ver" ]; then
  pass "Docker Compose plugin present (${compose_ver})"
else
  fail "Docker Compose plugin not available"
fi

if unit_is_active "docker.service" || unit_is_active "docker"; then
  pass "docker.service is active"
else
  fail "docker.service is not active"
fi

DAEMON_JSON="$(host_path /etc/docker/daemon.json)"
if [ -r "$DAEMON_JSON" ]; then
  if command -v python3 >/dev/null 2>&1; then
    daemon_check="$(python3 - "$DAEMON_JSON" <<'PY'
import json, sys
path = sys.argv[1]
try:
    with open(path, 'r', encoding='utf-8') as f:
        cfg = json.load(f)
except Exception as exc:
    print(f"PARSE_ERR:{exc}")
    sys.exit(0)
if not isinstance(cfg, dict):
    print("PARSE_ERR:root JSON value must be an object")
    sys.exit(0)
issues = []
if cfg.get("log-driver") != "json-file":
    issues.append("log-driver!=json-file")
log_opts = cfg.get("log-opts")
if not isinstance(log_opts, dict):
    issues.append("log-opts must be an object")
else:
    if not log_opts.get("max-size"):
        issues.append("missing log-opts.max-size")
    if not log_opts.get("max-file"):
        issues.append("missing log-opts.max-file")
if cfg.get("live-restore") is not True:
    issues.append("live-restore!=true")
if cfg.get("no-new-privileges") is not True:
    issues.append("no-new-privileges!=true")
if cfg.get("icc") is not False:
    issues.append("icc!=false")
print("OK" if not issues else "ISSUES:" + ", ".join(issues))
PY
)"
    case "$daemon_check" in
      OK)
        pass "/etc/docker/daemon.json valid with log caps, live-restore, no-new-privileges, icc=false"
        ;;
      PARSE_ERR:*)
        fail "/etc/docker/daemon.json is invalid JSON (${daemon_check#PARSE_ERR:})"
        ;;
      ISSUES:*)
        fail "/etc/docker/daemon.json missing hardening settings: ${daemon_check#ISSUES:}"
        ;;
      *)
        fail "/etc/docker/daemon.json validation failed unexpectedly (${daemon_check:-empty output})"
        ;;
    esac
  else
    warn "python3 unavailable; skipping deep JSON check of ${DAEMON_JSON}"
  fi
else
  fail "/etc/docker/daemon.json is missing or unreadable (install deploy/pi/docker-daemon.json)"
fi

# ---------------------------------------------------------------------------
# 5. Bounded Persistent Journald (Effective Config Precedence)
# ---------------------------------------------------------------------------

section "5. Persistent Journald Bounds"

journal_dir="$(host_path /var/log/journal)"
if [ -d "$journal_dir" ]; then
  pass "/var/log/journal exists (persistent storage directory present)"
else
  fail "/var/log/journal is missing"
fi

effective_storage=""
effective_max_use=""

if [ "$OFFLINE_MODE" -eq 0 ] && command -v systemd-analyze >/dev/null 2>&1; then
  journald_cfg="$(systemd-analyze cat-config systemd/journald.conf 2>/dev/null || echo '')"
  if [ -n "$journald_cfg" ]; then
    effective_storage="$(printf '%s\n' "$journald_cfg" \
      | awk -F= '/^[[:space:]]*Storage[[:space:]]*=/ {v=$2; gsub(/^[[:space:]]+|[[:space:]]+$/, "", v); last=v} END {print last}')"
    effective_max_use="$(printf '%s\n' "$journald_cfg" \
      | awk -F= '/^[[:space:]]*SystemMaxUse[[:space:]]*=/ {v=$2; gsub(/^[[:space:]]+|[[:space:]]+$/, "", v); last=v} END {print last}')"
  fi
fi

# Root-overrideable / fallback systemd drop-in precedence evaluator:
# Evaluates /usr/lib/systemd/journald.conf -> /etc/systemd/journald.conf, then
# drop-ins across /usr/lib, /run, /etc sorted by filename (matching systemd's
# exact precedence, including 40-rpi-volatile-storage.conf vs 99-secure-home.conf).
if [ -z "$effective_storage" ] && [ -z "$effective_max_use" ] && command -v python3 >/dev/null 2>&1; then
  eval_out="$(python3 - "$TARGET_ROOT" <<'PY'
import sys
from pathlib import Path

root = Path(sys.argv[1])
def p(abs_p: str) -> Path:
    return Path(abs_p) if str(root) == "/" else root / abs_p.lstrip("/")

files: list[Path] = []
for base in ("/usr/lib/systemd/journald.conf", "/etc/systemd/journald.conf"):
    bp = p(base)
    if bp.is_file():
        files.append(bp)

# Drop-in directories in ascending priority; same filename in higher-priority dir overrides lower.
dropin_map: dict[str, Path] = {}
for d in (
    "/usr/lib/systemd/journald.conf.d",
    "/run/systemd/journald.conf.d",
    "/etc/systemd/journald.conf.d",
):
    dp = p(d)
    if dp.is_dir():
        for conf in sorted(dp.glob("*.conf")):
            dropin_map[conf.name] = conf

for name in sorted(dropin_map.keys()):
    files.append(dropin_map[name])

storage = ""
max_use = ""
for f in files:
    try:
        for raw in f.read_text(encoding="utf-8", errors="replace").splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or line.startswith(";") or "=" not in line:
                continue
            k, v = [part.strip() for part in line.split("=", 1)]
            if k == "Storage":
                storage = v
            elif k == "SystemMaxUse":
                max_use = v
    except OSError:
        continue

print(f"{storage}|{max_use}")
PY
)"
  effective_storage="${eval_out%%|*}"
  effective_max_use="${eval_out#*|}"
fi

# Fixes PR #172 false PASS: Raspberry Pi OS 40-rpi-volatile-storage.conf forces
# Storage=volatile even when /var/log/journal exists. Require effective Storage=persistent.
if [ "$effective_storage" = "persistent" ]; then
  pass "journald effective Storage is persistent (overrides any 40-rpi-volatile-storage.conf drop-in)"
else
  fail "journald effective Storage is '${effective_storage:-unset/auto}' (expected 'persistent' — install deploy/pi/journald-secure-home.conf at /etc/systemd/journald.conf.d/99-secure-home.conf)"
fi

if [ -n "$effective_max_use" ]; then
  pass "journald effective SystemMaxUse is configured (${effective_max_use})"
else
  fail "No non-empty effective journald SystemMaxUse cap found (install deploy/pi/journald-secure-home.conf)"
fi

# ---------------------------------------------------------------------------
# 6. Host Firewall (nftables)
# ---------------------------------------------------------------------------

section "6. Host Firewall (nftables)"

NFT_CMD="${NFT_BIN:-nft}"
nft_present="$(fixture_get "NFT_PRESENT" 2>/dev/null || echo '')"
if [ "$nft_present" = "yes" ] || { [ -z "$nft_present" ] && command -v "$NFT_CMD" >/dev/null 2>&1; }; then
  pass "nft binary present"
else
  fail "nftables package (nft) is not installed"
fi

if unit_is_active "nftables.service" || unit_is_active "nftables"; then
  pass "nftables.service is active"
else
  fail "nftables.service is not active"
fi

nft_dropin="$(host_path /etc/systemd/system/nftables.service.d/10-secure-home-table-scoped.conf)"
if [ -r "$nft_dropin" ]; then
  if grep -qE '^\[Service\]$' "$nft_dropin" \
     && grep -qE '^ExecStop=$' "$nft_dropin" \
     && grep -qE '^ExecStop=-/usr/sbin/nft delete table inet secure_home_host$' "$nft_dropin" \
     && ! grep -vE '^[[:space:]]*(#|;|$)' "$nft_dropin" | grep -qE 'flush[[:space:]]+ruleset'; then
    pass "nftables.service table-scoped ExecStop drop-in installed (10-secure-home-table-scoped.conf; prevents global flush ruleset)"
  else
    fail "/etc/systemd/system/nftables.service.d/10-secure-home-table-scoped.conf is malformed (must clear ExecStop= and delete only inet secure_home_host)"
  fi
else
  fail "Missing /etc/systemd/system/nftables.service.d/10-secure-home-table-scoped.conf (Debian nftables.service ExecStop would run global 'nft flush ruleset')"
fi

if [ -n "$REQUESTED_HA_PHASE" ] && [ -n "$RECORDED_HA_PHASE" ] && [ "$REQUESTED_HA_PHASE" != "$RECORDED_HA_PHASE" ]; then
  fail "HA_FIREWALL_PHASE_MISMATCH: --expected-ha-firewall-phase=${REQUESTED_HA_PHASE} conflicts with /opt/secure-home/provenance.json ha_firewall_phase=${RECORDED_HA_PHASE}"
fi

if [ "$REQUIRE_ONBOARDING_READY" -eq 1 ] && [ "$EXPECTED_HA_PHASE" != "phase1" ]; then
  fail "ONBOARDING_NOT_READY: --require-onboarding-ready strictly requires ha_firewall_phase=phase1 (expected/recorded phase is '${EXPECTED_HA_PHASE}')"
fi

nft_conf="$(host_path /etc/nftables.conf)"
if [ -r "$nft_conf" ]; then
  if grep -qE 'policy[[:space:]]+drop' "$nft_conf" 2>/dev/null; then
    pass "/etc/nftables.conf declares a default-deny drop policy"
  else
    fail "/etc/nftables.conf does not declare policy drop"
  fi
  if [ "$OFFLINE_MODE" -eq 0 ] && grep -qE '^[[:space:]]*define[[:space:]]+LAN_SUBNET[[:space:]]*=[[:space:]]*192\.0\.2\.0/24\b' "$nft_conf" 2>/dev/null; then
    fail "/etc/nftables.conf still contains RFC 5737 placeholder 192.0.2.0/24 (substitute household LAN CIDR)"
  fi
  if [ "$EXPECTED_HA_PHASE" = "invalid" ]; then
    fail "INVALID_HA_FIREWALL_PHASE: cannot validate /etc/nftables.conf against invalid recorded provenance (${PROV_PRE_ISSUES})"
  elif command -v python3 >/dev/null 2>&1; then
    phase_check="$(python3 - "$nft_conf" "$EXPECTED_HA_PHASE" <<'PY'
import re, sys
from pathlib import Path
text = Path(sys.argv[1]).read_text(encoding="utf-8", errors="replace")
phase = sys.argv[2]
active = "\n".join(ln for ln in text.splitlines() if not ln.lstrip().startswith("#"))
if phase == "none":
    if re.search(r"\bdport\s+(8123|5353|1900)\b|\bdport\s*\{\s*5353\s*,\s*1900\s*\}", active):
        print("FAIL:active HA ports present under ha_firewall_phase=none")
    else:
        print("OK")
elif phase == "phase1":
    if not re.search(r'iifname\s*!=\s*"lo"\s+tcp\s+dport\s+8123\b.*drop', active):
        print("FAIL:missing non-loopback 8123/tcp drop rule for phase1")
    elif re.search(r"tcp\s+dport\s+8123\b.*accept", active):
        print("FAIL:phase1 must not accept 8123/tcp")
    else:
        print("OK")
elif phase == "phase2":
    checks = (
        r"iifname\s+\$LAN_IFACE\s+ip\s+saddr\s+\$LAN_SUBNET\s+tcp\s+dport\s+8123\b.*accept",
        r"iifname\s+\$TAILSCALE_IFACE\s+ip\s+saddr\s+\$TAILSCALE_CGNAT\s+tcp\s+dport\s+8123\b.*accept",
        r"iifname\s+\$LAN_IFACE\s+ip\s+saddr\s+\$LAN_SUBNET\s+udp\s+dport\s*\{\s*5353\s*,\s*1900\s*\}.*accept",
        r"iifname\s+\$LAN_IFACE\s+ip6\s+saddr\s+fe80::/10\s+udp\s+dport\s+5353\b.*accept",
    )
    if all(re.search(p, active) for p in checks):
        print("OK")
    else:
        print("FAIL:incomplete Stage A phase2 HA firewall rules")
else:
    print(f"FAIL:unknown phase {phase}")
PY
)"
    if [ "$phase_check" = "OK" ]; then
      pass "/etc/nftables.conf matches managed ha_firewall_phase=${EXPECTED_HA_PHASE}"
    else
      fail "/etc/nftables.conf failed ha_firewall_phase=${EXPECTED_HA_PHASE} check (${phase_check#FAIL:})"
    fi
  fi
else
  fail "/etc/nftables.conf is missing or unreadable"
fi

# Verify effective live kernel `table inet secure_home_host` (fails closed on
# missing table, unavailable live inspection, or phase mismatch between disk and kernel!)
live_table_text=""
live_inspect_error=""
if fixture_has_key "NFT_RULESET"; then
  live_table_text="$(fixture_get "NFT_RULESET" 2>/dev/null || echo '')"
  if [ -z "$live_table_text" ]; then
    live_inspect_error="MISSING_LIVE_TABLE: fixture NFT_RULESET is empty (table inet secure_home_host missing)"
  fi
else
  if ! command -v "$NFT_CMD" >/dev/null 2>&1; then
    live_inspect_error="LIVE_INSPECTION_UNAVAILABLE: nft binary '${NFT_CMD}' not found; cannot inspect live kernel table inet secure_home_host"
  else
    nft_err_file="$(mktemp)"
    nft_list_rc=0
    live_table_text="$("$NFT_CMD" list table inet secure_home_host 2>"$nft_err_file")" || nft_list_rc=$?
    nft_err_msg="$(tr '\n' ' ' < "$nft_err_file" | sed -e 's/[[:space:]]\+/ /g' -e 's/^ //;s/ $//')"
    if [ "$nft_list_rc" -eq 0 ]; then
      if [ -z "$live_table_text" ]; then
        live_inspect_error="LIVE_INSPECTION_UNAVAILABLE: '${NFT_CMD} list table inet secure_home_host' returned empty output"
      fi
    else
      nft_tables_rc=0
      nft_tables_out=""
      nft_tables_out="$("$NFT_CMD" list tables 2>"$nft_err_file")" || nft_tables_rc=$?
      nft_tables_err="$(tr '\n' ' ' < "$nft_err_file" | sed -e 's/[[:space:]]\+/ /g' -e 's/^ //;s/ $//')"
      if [ "$nft_tables_rc" -eq 0 ]; then
        if printf '%s\n' "$nft_tables_out" | grep -qxE 'table[[:space:]]+inet[[:space:]]+secure_home_host'; then
          live_inspect_error="LIVE_INSPECTION_UNAVAILABLE: '${NFT_CMD} list table inet secure_home_host' failed (${nft_err_msg:-rc=$nft_list_rc}) despite table being listed"
        else
          live_inspect_error="MISSING_LIVE_TABLE: live kernel is missing table inet secure_home_host (load /etc/nftables.conf or re-run prepare-host.sh --apply)"
        fi
      else
        live_inspect_error="LIVE_INSPECTION_UNAVAILABLE: cannot read live kernel table inet secure_home_host (${nft_tables_err:-${nft_err_msg:-rc=$nft_list_rc}}; re-run with sudo)"
      fi
    fi
    rm -f "$nft_err_file"
  fi
fi

live_target_phase="$EXPECTED_HA_PHASE"
if [ "$REQUIRE_ONBOARDING_READY" -eq 1 ]; then
  live_target_phase="phase1"
fi

if [ -n "$live_inspect_error" ]; then
  fail "$live_inspect_error"
  if [ "$REQUIRE_ONBOARDING_READY" -eq 1 ]; then
    fail "ONBOARDING_NOT_READY: cannot confirm Phase 1 onboarding isolation without live kernel table inet secure_home_host"
  fi
elif [ "$live_target_phase" = "invalid" ]; then
  fail "INVALID_HA_FIREWALL_PHASE: cannot validate live table inet secure_home_host against invalid recorded provenance"
elif command -v python3 >/dev/null 2>&1; then
  live_check_res="$(python3 - "$live_target_phase" "$EFFECTIVE_LAN_IFACE" "$EFFECTIVE_TAILSCALE_IFACE" "$nft_conf" "$live_table_text" <<'PY'
import ipaddress
import re
import sys
from pathlib import Path

phase = sys.argv[1]
lan_iface = sys.argv[2]
ts_iface = sys.argv[3]
nft_conf_path = Path(sys.argv[4])
raw_text = sys.argv[5]


def blank_all_quotes(text: str) -> str:
    """Replace contents of all double-quoted strings with empty quotes (quote-aware)."""
    out: list[str] = []
    in_quote = False
    esc = False
    for ch in text:
        if in_quote:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_quote = False
                out.append('"')
            continue
        if ch == '"':
            in_quote = True
            out.append('"')
            continue
        out.append(ch)
    return "".join(out)


def strip_comments_outside_quotes(text: str) -> str:
    """Strip `# ...` comments only when outside double-quoted strings."""
    out: list[str] = []
    in_quote = False
    esc = False
    in_comment = False
    for ch in text:
        if in_comment:
            if ch == "\n":
                in_comment = False
                out.append(ch)
            continue
        if in_quote:
            out.append(ch)
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_quote = False
            continue
        if ch == "#":
            in_comment = True
            continue
        if ch == '"':
            in_quote = True
            out.append(ch)
            continue
        out.append(ch)
    return "".join(out)


def strip_non_iface_quotes(stmt: str) -> str:
    """Preserve quoted interface names after iifname/oifname; blank all other string literals."""
    out: list[str] = []
    idx = 0
    n = len(stmt)
    while idx < n:
        ch = stmt[idx]
        if ch == '"':
            prefix = "".join(out)
            keep_literal = bool(
                re.search(r"\b(?:iifname|oifname)\s*(?:!=|==)?\s*(?:\{\s*(?:[^}]*,\s*)?)?$", prefix)
            )
            end = idx + 1
            esc = False
            while end < n:
                c2 = stmt[end]
                if esc:
                    esc = False
                elif c2 == "\\":
                    esc = True
                elif c2 == '"':
                    end += 1
                    break
                end += 1
            if keep_literal:
                out.append(stmt[idx:end])
            else:
                out.append('""')
            idx = end
        else:
            out.append(ch)
            idx += 1
    return "".join(out)


def extract_block(text: str, header_re: str) -> str | None:
    sanitized = blank_all_quotes(strip_comments_outside_quotes(text))
    # Map matches on quote-blanked text back by searching directly with quote-aware brace scan:
    # Since blank_all_quotes can shrink string lengths, locate block in comment-stripped text
    # ensuring match occurs outside quotes.
    no_comments = strip_comments_outside_quotes(text)
    for m in re.finditer(header_re, no_comments):
        # Verify match start is not inside quotes
        in_q = False
        esc = False
        for ch in no_comments[: m.start()]:
            if in_q:
                if esc:
                    esc = False
                elif ch == "\\":
                    esc = True
                elif ch == '"':
                    in_q = False
            elif ch == '"':
                in_q = True
        if in_q:
            continue
        brace_start = no_comments.find("{", m.end() - 1)
        if brace_start == -1:
            continue
        depth = 0
        in_quote = False
        esc = False
        for idx in range(brace_start, len(no_comments)):
            ch = no_comments[idx]
            if in_quote:
                if esc:
                    esc = False
                elif ch == "\\":
                    esc = True
                elif ch == '"':
                    in_quote = False
                continue
            if ch == '"':
                in_quote = True
            elif ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
                if depth == 0:
                    return no_comments[brace_start + 1 : idx]
    _ = sanitized
    return None


def split_statements(body: str) -> list[str]:
    stmts: list[str] = []
    buf: list[str] = []
    depth = 0
    in_quote = False
    esc = False
    for ch in body:
        if in_quote:
            buf.append(ch)
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_quote = False
            continue
        if ch == '"':
            in_quote = True
            buf.append(ch)
            continue
        if ch == "{":
            depth += 1
            buf.append(ch)
        elif ch == "}":
            depth = max(0, depth - 1)
            buf.append(ch)
        elif ch in (";", "\n") and depth == 0:
            stmt = "".join(buf).strip()
            if stmt:
                stmts.append(stmt)
            buf = []
        else:
            buf.append(ch)
    tail = "".join(buf).strip()
    if tail:
        stmts.append(tail)
    return stmts


def extract_configured_lan_subnet(conf_path: Path) -> ipaddress.IPv4Network | None:
    if not conf_path.is_file():
        return None
    try:
        raw = conf_path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None
    clean = strip_comments_outside_quotes(raw)
    m = re.search(r"^\s*define\s+LAN_SUBNET\s*=\s*([0-9./]+)\b", clean, flags=re.M)
    if not m:
        return None
    try:
        net = ipaddress.IPv4Network(m.group(1), strict=False)
    except ValueError:
        return None
    if net.prefixlen == 0:
        return None
    return net


def _port_spec_contains(spec: str, target_port: int, op: str) -> bool:
    s = spec.strip()
    if op == "!=":
        return not _port_spec_contains(s, target_port, "==")
    if op in ("<", "<=", ">", ">="):
        if not s.isdigit():
            return True
        v = int(s)
        if op == "<":
            return target_port < v
        if op == "<=":
            return target_port <= v
        if op == ">":
            return target_port > v
        return target_port >= v
    if s.startswith("{") and s.endswith("}"):
        inner = s[1:-1]
        for elem in inner.split(","):
            elem = elem.strip()
            if not elem:
                continue
            if _port_spec_contains(elem, target_port, "=="):
                return True
        return False
    m_range = re.fullmatch(r"(\d+)\s*-\s*(\d+)", s)
    if m_range:
        lo, hi = int(m_range.group(1)), int(m_range.group(2))
        return lo <= target_port <= hi
    if s.isdigit():
        return int(s) == target_port
    return False


_DPORT_RE = re.compile(
    r"\b(tcp|udp|th)\s+dport\s*(?:(==|!=|<=|>=|<|>)\s*)?(\{[^}]*\}|\d+\s*-\s*\d+|\d+)"
)


def rule_matches_port(no_quotes_stmt: str, proto: str, target_port: int) -> bool:
    allowed = {proto, "th"}
    for m in _DPORT_RE.finditer(no_quotes_stmt):
        p_kind, op, spec = m.group(1), (m.group(2) or "=="), m.group(3)
        if p_kind in allowed and _port_spec_contains(spec, target_port, op):
            return True
    return False


def has_explicit_tcp_or_th_dport(no_quotes_stmt: str) -> bool:
    return any(m.group(1) in ("tcp", "th") for m in _DPORT_RE.finditer(no_quotes_stmt))


def has_explicit_udp_only(no_quotes_stmt: str) -> bool:
    if re.search(r"\b(?:tcp|th)\b", no_quotes_stmt):
        return False
    return bool(
        re.search(r"\budp\s+(?:dport|sport)\b", no_quotes_stmt)
        or re.search(r"\bmeta\s+l4proto\s+udp\b", no_quotes_stmt)
    )


def has_explicit_icmp_only(no_quotes_stmt: str) -> bool:
    if re.search(r"\b(?:tcp|udp|th)\b", no_quotes_stmt):
        return False
    return bool(
        re.search(r"\bicmpv?6?\s+type\b", no_quotes_stmt)
        or re.search(r"\bmeta\s+l4proto\s+(?:icmp|icmpv6|ipv6-icmp)\b", no_quotes_stmt)
    )


def is_established_related_only(no_quotes_stmt: str) -> bool:
    m = re.search(r"\bct\s+state\s+(\{[^}]*\}|[A-Za-z,]+)", no_quotes_stmt)
    if not m:
        return False
    raw_states = m.group(1).strip("{}").replace(" ", "")
    states = {tok for tok in raw_states.split(",") if tok}
    return bool(states) and states.issubset({"established", "related"})


def is_ct_invalid_only(no_quotes_stmt: str) -> bool:
    m = re.search(r"\bct\s+state\s+(\{[^}]*\}|[A-Za-z,]+)", no_quotes_stmt)
    if not m:
        return False
    raw_states = m.group(1).strip("{}").replace(" ", "")
    states = {tok for tok in raw_states.split(",") if tok}
    return states == {"invalid"}


def is_strict_loopback_only(iface_clean: str) -> bool:
    return bool(re.search(r'^\s*iifname\s+(?:==\s*)?"lo"(?:\s|$)', iface_clean))


def is_safe_non_8123_rule(no_quotes_stmt: str, iface_clean: str) -> bool:
    """Return True only if the rule cannot accept/branch on unsolicited non-loopback 8123/tcp."""
    if is_strict_loopback_only(iface_clean):
        return True
    if is_established_related_only(no_quotes_stmt):
        return True
    if has_explicit_icmp_only(no_quotes_stmt):
        return True
    if has_explicit_udp_only(no_quotes_stmt):
        return True
    if has_explicit_tcp_or_th_dport(no_quotes_stmt) and not rule_matches_port(
        no_quotes_stmt, "tcp", 8123
    ):
        return True
    return False


def rule_is_accept(no_quotes_stmt: str) -> bool:
    return bool(re.search(r"\baccept\s*$", no_quotes_stmt))


def rule_is_drop_or_reject(no_quotes_stmt: str) -> bool:
    return bool(re.search(r"\b(?:drop|reject(?:\b.*)?)\s*$", no_quotes_stmt))


def rule_is_jump_or_goto(no_quotes_stmt: str) -> bool:
    return bool(re.search(r"\b(?:jump|goto)\s+\S+|\bvmap\b", no_quotes_stmt))


def extract_ipv4_saddr(no_quotes_stmt: str) -> ipaddress.IPv4Network | None:
    m = re.search(
        r"\bip\s+saddr\s+(?:==\s*)?(\d{1,3}(?:\.\d{1,3}){3}(?:/\d{1,2})?)\b",
        no_quotes_stmt,
    )
    if not m:
        return None
    try:
        return ipaddress.IPv4Network(m.group(1), strict=False)
    except ValueError:
        return None


table_body = extract_block(raw_text, r"\btable\s+inet\s+secure_home_host\s*\{")
if table_body is None:
    print("FAIL|MISSING_LIVE_TABLE: live ruleset does not contain table inet secure_home_host")
    sys.exit(0)

input_body = extract_block(table_body, r"\bchain\s+input\s*\{")
if input_body is None:
    print("FAIL|LIVE_FIREWALL_INVALID: live table inet secure_home_host is missing chain input")
    sys.exit(0)

docker_guard_body = extract_block(table_body, r"\bchain\s+docker_user_guard\s*\{")
if docker_guard_body is None:
    print("FAIL|LIVE_FIREWALL_INVALID: live table inet secure_home_host is missing chain docker_user_guard")
    sys.exit(0)

# Strictly verify chain input base header with ALL quoted strings blanked so
# `log prefix "policy drop "` can NEVER spoof `policy drop` on a `policy accept` chain!
input_body_no_quotes = blank_all_quotes(input_body)
if re.search(r"\bpolicy\s+accept\b", input_body_no_quotes):
    print("FAIL|LIVE_FIREWALL_INVALID: live table inet secure_home_host chain input declares policy accept (expected policy drop)")
    sys.exit(0)

header_re = re.compile(
    r"^\s*type\s+filter\s+hook\s+input\b[^;\n]*;\s*policy\s+drop\s*(?:;|\n|$)"
)
header_m = header_re.match(input_body_no_quotes)
if not header_m:
    print("FAIL|LIVE_FIREWALL_INVALID: live table inet secure_home_host chain input base header does NOT enforce hook input with policy drop")
    sys.exit(0)

# Split remaining rule statements in exact evaluation order (skipping the verified base header)
raw_stmts = split_statements(input_body)
rule_stmts: list[tuple[str, str]] = []
for raw_s in raw_stmts:
    nq = re.sub(r'\s+comment\s+""\s*$', "", blank_all_quotes(raw_s)).strip()
    if not nq or re.match(r"^\s*type\s+filter\s+hook\s+input\b", nq) or re.fullmatch(r"policy\s+drop", nq):
        continue
    ic = re.sub(r'\s+comment\s+""\s*$', "", strip_non_iface_quotes(raw_s)).strip()
    rule_stmts.append((nq, ic))

lan_if_re = rf'^\s*iifname\s+(?:==\s*)?"{re.escape(lan_iface)}"\s+'
ts_if_re = rf'^\s*iifname\s+(?:==\s*)?"{re.escape(ts_iface)}"\s+'
tailscale_cgnat = ipaddress.IPv4Network("100.64.0.0/10")

# Strict positive-allowlist grammar for the universal Stage A Phase 1 drop rule:
# ONLY allows `iifname != "lo"`, matching TCP/TH dport covering 8123, optional
# non-filtering counter/log actions, and `drop`. Explicitly rejects ANY narrowing
# predicate (ip/ip6 daddr/saddr, meta nfproto, tcp sport, ct state, limit rate, etc.).
_UNIVERSAL_P1_DROP_RE = re.compile(
    r'^\s*iifname\s*!=\s*"lo"\s+'
    r"(?:(?:meta\s+l4proto\s+tcp\s+)?tcp|th)\s+dport\s+(?:==\s*)?"
    r"(?P<port_spec>\{[^}]*\}|\d+\s*-\s*\d+|\d+)"
    r'(?:\s+(?:counter(?:\s+packets\s+\d+\s+bytes\s+\d+)?|log(?:\s+prefix\s+""|\s+level\s+\S+|\s+flags\s+\S+|\s+group\s+\d+|\s+snaplen\s+\d+|\s+queue-threshold\s+\d+)*))*'
    r"\s+drop\s*$"
)


def is_universal_p1_8123_drop(iface_clean: str) -> bool:
    m = _UNIVERSAL_P1_DROP_RE.fullmatch(iface_clean)
    if not m:
        return False
    return _port_spec_contains(m.group("port_spec"), 8123, "==")


p1_drop_indices = [
    idx for idx, (_nq, ic) in enumerate(rule_stmts) if is_universal_p1_8123_drop(ic)
]

if phase == "phase1":
    errs = []
    if not p1_drop_indices:
        errs.append(
            'missing universal non-loopback `iifname != "lo" tcp dport 8123 ... drop` rule '
            "(must not carry narrowing predicates such as ip/ip6 daddr, meta nfproto, ct state, or limit rate)"
        )

    for idx, (nq, ic) in enumerate(rule_stmts):
        if rule_is_jump_or_goto(nq):
            errs.append(
                f"rule #{idx + 1} performs jump/goto/vmap (forbidden anywhere in phase1 input chain)"
            )
        elif not is_strict_loopback_only(ic) and rule_is_accept(nq):
            if rule_matches_port(nq, "tcp", 8123):
                errs.append(f"rule #{idx + 1} accepts TCP port 8123 (forbidden in phase1)")
            elif not is_safe_non_8123_rule(nq, ic):
                errs.append(
                    f"rule #{idx + 1} performs blanket/broad accept (forbidden anywhere in phase1 input chain)"
                )
        if rule_is_accept(nq) and (
            rule_matches_port(nq, "udp", 5353) or rule_matches_port(nq, "udp", 1900)
        ):
            errs.append(f"rule #{idx + 1} accepts UDP 5353/1900 discovery ports (forbidden in phase1)")

    if errs:
        print("FAIL|LIVE_FIREWALL_PHASE_MISMATCH: expected live ha_firewall_phase=phase1, but " + "; ".join(errs))
    else:
        print("OK|phase1")

elif phase == "phase2":
    errs = []
    configured_lan_net = extract_configured_lan_subnet(nft_conf_path)
    if configured_lan_net is None:
        errs.append(f"cannot determine valid non-/0 LAN_SUBNET from {nft_conf_path}")

    if p1_drop_indices:
        errs.append("live chain input still contains phase1 non-loopback 8123/tcp drop rule")

    lan_8123_idx: int | None = None
    ts_8123_idx: int | None = None
    udp_5353_idx: int | None = None
    udp_1900_idx: int | None = None
    ipv6_mdns_idx: int | None = None

    for idx, (nq, ic) in enumerate(rule_stmts):
        if rule_is_jump_or_goto(nq):
            errs.append(
                f"rule #{idx + 1} performs jump/goto/vmap (forbidden anywhere in phase2 input chain)"
            )
            continue

        if (
            rule_is_drop_or_reject(nq)
            and rule_matches_port(nq, "tcp", 8123)
            and not is_ct_invalid_only(nq)
        ):
            errs.append(f"rule #{idx + 1} drops/rejects TCP port 8123 (forbidden in phase2)")

        saddr_v4 = extract_ipv4_saddr(nq)
        # Reject any /0 (0.0.0.0/0), blanket, broad port-range, or unconfigured-subnet 8123/tcp accept rule!
        if not is_strict_loopback_only(ic) and rule_is_accept(nq) and not is_safe_non_8123_rule(nq, ic):
            if not rule_matches_port(nq, "tcp", 8123):
                errs.append(
                    f"rule #{idx + 1} performs blanket/unscoped accept (must scope HA 8123/tcp strictly to {lan_iface} {configured_lan_net} or {ts_iface} {tailscale_cgnat})"
                )
                continue
            if saddr_v4 is not None and saddr_v4.prefixlen == 0:
                errs.append(f"rule #{idx + 1} accepts 8123/tcp from 0.0.0.0/0 (forbidden)")
                continue
            exact_8123 = bool(re.search(r"\btcp\s+dport\s+8123\b", nq)) and not re.search(
                r"\btcp\s+dport\s*(?:!=|<=|>=|<|>|\{|\d+\s*-)", nq
            )
            is_lan_match = (
                exact_8123
                and configured_lan_net is not None
                and bool(re.search(lan_if_re, ic))
                and saddr_v4 == configured_lan_net
            )
            is_ts_match = exact_8123 and bool(re.search(ts_if_re, ic)) and saddr_v4 == tailscale_cgnat
            if is_lan_match and lan_8123_idx is None:
                lan_8123_idx = idx
            elif is_ts_match and ts_8123_idx is None:
                ts_8123_idx = idx
            elif not (is_lan_match or is_ts_match):
                errs.append(
                    f"rule #{idx + 1} accepts 8123/tcp for unexpected interface/subnet/port-spec "
                    f"(expected exact tcp dport 8123 on {lan_iface} {configured_lan_net} or {ts_iface} {tailscale_cgnat})"
                )

        if configured_lan_net is not None and rule_is_accept(nq) and re.search(lan_if_re, ic):
            if saddr_v4 == configured_lan_net:
                if rule_matches_port(nq, "udp", 5353) and udp_5353_idx is None:
                    udp_5353_idx = idx
                if rule_matches_port(nq, "udp", 1900) and udp_1900_idx is None:
                    udp_1900_idx = idx
            if (
                re.search(r"\bip6\s+saddr\s+fe80::/10\b", nq)
                and rule_matches_port(nq, "udp", 5353)
                and ipv6_mdns_idx is None
            ):
                ipv6_mdns_idx = idx

    if lan_8123_idx is None:
        errs.append(f"missing LAN ({lan_iface}, {configured_lan_net}) 8123/tcp accept rule")
    if ts_8123_idx is None:
        errs.append(f"missing Tailscale ({ts_iface}, 100.64.0.0/10) 8123/tcp accept rule")
    if udp_5353_idx is None or udp_1900_idx is None:
        errs.append(
            f"missing LAN ({lan_iface}, {configured_lan_net}) IPv4 UDP 5353/1900 discovery accept rule(s)"
        )
    if ipv6_mdns_idx is None:
        errs.append(f"missing LAN ({lan_iface}) IPv6 fe80::/10 UDP 5353 mDNS accept rule")

    # Verify NO broad/unscoped drop/reject rule precedes ANY required Phase 2 accept rule!
    max_accept_idx = max(
        [
            i
            for i in (lan_8123_idx, ts_8123_idx, udp_5353_idx, udp_1900_idx, ipv6_mdns_idx)
            if i is not None
        ],
        default=-1,
    )
    if max_accept_idx >= 0:
        for idx in range(max_accept_idx):
            nq, ic = rule_stmts[idx]
            if is_ct_invalid_only(nq):
                continue
            if rule_is_drop_or_reject(nq) and not is_safe_non_8123_rule(nq, ic):
                errs.append(
                    f"rule #{idx + 1} broadly drops/rejects traffic before phase2 HA accept rule(s)"
                )

    if errs:
        print("FAIL|LIVE_FIREWALL_PHASE_MISMATCH: expected live ha_firewall_phase=phase2, but " + "; ".join(errs))
    else:
        print("OK|phase2")

elif phase == "none":
    errs = []
    if p1_drop_indices:
        errs.append("live chain input still contains phase1 8123/tcp drop rule (expected phase none)")
    for idx, (nq, ic) in enumerate(rule_stmts):
        if rule_is_jump_or_goto(nq):
            errs.append(
                f"rule #{idx + 1} performs jump/goto/vmap (forbidden anywhere in phase none input chain)"
            )
        elif not is_strict_loopback_only(ic):
            if rule_is_accept(nq) and not is_safe_non_8123_rule(nq, ic):
                errs.append(f"rule #{idx + 1} permits 8123/tcp or blanket accept (forbidden in phase none)")
            elif rule_is_drop_or_reject(nq) and rule_matches_port(nq, "tcp", 8123) and not is_ct_invalid_only(nq):
                errs.append(f"rule #{idx + 1} contains explicit 8123/tcp drop/reject (expected phase none)")
        if rule_is_accept(nq) and (
            rule_matches_port(nq, "udp", 5353) or rule_matches_port(nq, "udp", 1900)
        ):
            errs.append(f"rule #{idx + 1} accepts UDP 5353/1900 discovery ports (forbidden in phase none)")

    if errs:
        print("FAIL|LIVE_FIREWALL_PHASE_MISMATCH: expected live ha_firewall_phase=none, but " + "; ".join(errs))
    else:
        print("OK|none")
else:
    print(f"FAIL|INVALID_HA_FIREWALL_PHASE: unsupported phase {phase!r}")
PY
)"
  case "$live_check_res" in
    OK\|*)
      pass "Live kernel table inet secure_home_host enforces input policy drop, chain docker_user_guard, and effective ha_firewall_phase=${live_target_phase}"
      if [ "$REQUIRE_ONBOARDING_READY" -eq 1 ]; then
        pass "Stage A onboarding isolation verified in live kernel (ha_firewall_phase=phase1; non-loopback 8123/tcp dropped, zero 8123/tcp accept rules)"
      fi
      info "Live kernel table inet secure_home_host verified; separately confirm external LAN/Tailscale reachability from an operator workstation before claiming HA UI accessibility or isolation externally."
      ;;
    FAIL\|*)
      fail "${live_check_res#FAIL|}"
      if [ "$REQUIRE_ONBOARDING_READY" -eq 1 ]; then
        fail "ONBOARDING_NOT_READY: live kernel table inet secure_home_host failed Phase 1 onboarding isolation verification"
      fi
      ;;
    *)
      fail "LIVE_INSPECTION_UNAVAILABLE: unexpected live nftables verifier output (${live_check_res:-empty})"
      if [ "$REQUIRE_ONBOARDING_READY" -eq 1 ]; then
        fail "ONBOARDING_NOT_READY: live kernel table inet secure_home_host verification failed unexpectedly"
      fi
      ;;
  esac
else
  fail "LIVE_INSPECTION_UNAVAILABLE: python3 is required to verify live kernel table inet secure_home_host"
fi

# ---------------------------------------------------------------------------
# 7. SSH Posture (Optional / Deferred by Default)
# ---------------------------------------------------------------------------

section "7. SSH Posture (Optional / Deferred by Default)"

sshd_effective="$(fixture_get "SSHD_EFFECTIVE" 2>/dev/null || echo '')"
if [ -n "$sshd_effective" ]; then
  sshd_effective="$(printf '%s' "$sshd_effective" | tr ';' '\n')"
elif [ "$OFFLINE_MODE" -eq 0 ] && [ "$(id -u)" -eq 0 ] && command -v sshd >/dev/null 2>&1; then
  sshd_effective="$(sshd -T 2>/dev/null || echo '')"
fi

if [ "$REQUIRE_SSH_HARDENING" -eq 0 ]; then
  info "SSH hardening is optional/deferred by default (existing SSH, sudo, and tmux preserved; pass --require-ssh-hardening to enforce)."
  if [ -n "$sshd_effective" ]; then
    pw_auth="$(printf '%s\n' "$sshd_effective" | awk '$1=="passwordauthentication" {print $2}')"
    root_login="$(printf '%s\n' "$sshd_effective" | awk '$1=="permitrootlogin" {print $2}')"
    pubkey_auth="$(printf '%s\n' "$sshd_effective" | awk '$1=="pubkeyauthentication" {print $2}')"
    info "Observed sshd effective posture: PasswordAuthentication=${pw_auth:-unknown}, PermitRootLogin=${root_login:-unknown}, PubkeyAuthentication=${pubkey_auth:-unknown}"
  fi
else
  if [ -n "$sshd_effective" ]; then
    pw_auth="$(printf '%s\n' "$sshd_effective" | awk '$1=="passwordauthentication" {print $2}')"
    root_login="$(printf '%s\n' "$sshd_effective" | awk '$1=="permitrootlogin" {print $2}')"
    pubkey_auth="$(printf '%s\n' "$sshd_effective" | awk '$1=="pubkeyauthentication" {print $2}')"
    x11_fwd="$(printf '%s\n' "$sshd_effective" | awk '$1=="x11forwarding" {print $2}')"
    agent_fwd="$(printf '%s\n' "$sshd_effective" | awk '$1=="allowagentforwarding" {print $2}')"
    if [ "$pw_auth" = "no" ]; then
      pass "sshd effective PasswordAuthentication is no"
    else
      fail "sshd effective PasswordAuthentication is ${pw_auth:-unknown} (expected no)"
    fi
    if [ "$root_login" = "no" ]; then
      pass "sshd effective PermitRootLogin is no"
    else
      fail "sshd effective PermitRootLogin is ${root_login:-unknown} (expected no)"
    fi
    if [ "$pubkey_auth" = "yes" ]; then
      pass "sshd effective PubkeyAuthentication is yes"
    else
      fail "sshd effective PubkeyAuthentication is ${pubkey_auth:-unknown} (expected yes)"
    fi
    if [ -n "$x11_fwd" ] && [ "$x11_fwd" != "no" ]; then
      warn "sshd effective X11Forwarding is ${x11_fwd} (expected no)"
    fi
    if [ -n "$agent_fwd" ] && [ "$agent_fwd" != "no" ]; then
      warn "sshd effective AllowAgentForwarding is ${agent_fwd} (expected no)"
    fi
  else
    sshd_dropin="$(host_path /etc/ssh/sshd_config.d/00-secure-home-hardening.conf)"
    sshd_dir="$(host_path /etc/ssh/sshd_config.d)"
    sshd_main="$(host_path /etc/ssh/sshd_config)"
    if [ -r "$sshd_dropin" ] && grep -qiE '^[[:space:]]*PasswordAuthentication[[:space:]]+no\b' "$sshd_dropin" \
       && grep -qiE '^[[:space:]]*PermitRootLogin[[:space:]]+no\b' "$sshd_dropin"; then
      warn "00-secure-home-hardening.conf is present; run with sudo to confirm effective sshd -T posture"
    elif grep -rqiE '^[[:space:]]*PasswordAuthentication[[:space:]]+yes\b' "$sshd_dir" "$sshd_main" 2>/dev/null; then
      fail "Found active 'PasswordAuthentication yes' in /etc/ssh/sshd_config* (OpenSSH is first-match-wins; install 00-secure-home-hardening.conf)"
    else
      fail "Hardened /etc/ssh/sshd_config.d/00-secure-home-hardening.conf not found (and sudo sshd -T was unavailable)"
    fi
  fi
fi

# ---------------------------------------------------------------------------
# 8. Host Services — Tiered Safety Policy
# ---------------------------------------------------------------------------

section "8. Host Services & Listening Ports (Tiered Safety Policy)"

# Tier 1: Mandatory disabled (zero need; exposes RPC port 111)
MANDATORY_DISABLED_UNITS=(
  rpcbind.service
  rpcbind.socket
  nfs-blkmap.service
)

for unit in "${MANDATORY_DISABLED_UNITS[@]}"; do
  if unit_is_active "$unit"; then
    fail "Mandatory-disabled unit is active: ${unit}"
  else
    pass "Mandatory-disabled unit inactive/absent: ${unit}"
  fi
done

port_111_listening=0
listening_ports="$(fixture_get "LISTENING_PORTS" 2>/dev/null || echo '')"
if [ -n "$listening_ports" ]; then
  if printf ',%s,' "$listening_ports" | grep -q ',111,'; then
    port_111_listening=1
  fi
elif [ "$OFFLINE_MODE" -eq 0 ] && command -v ss >/dev/null 2>&1; then
  if ss -tuln 2>/dev/null | grep -qE '[:.]111[[:space:]]'; then
    port_111_listening=1
  fi
fi
if [ "$port_111_listening" -eq 1 ]; then
  fail "Port 111 (rpcbind) is listening"
else
  pass "Port 111 (rpcbind) is not listening"
fi

# Tier 2: Recommended opt-in hardening (WARN only; protects future USB Zigbee/Z-Wave/Thread dongles)
if unit_is_active "ModemManager.service"; then
  warn "Recommended hardening: ModemManager.service is active (known hazard for USB Zigbee/Z-Wave/Thread serial dongles; disable with --disable-modem-manager unless cellular modem is attached)"
else
  pass "Recommended hardening: ModemManager.service inactive/absent"
fi

# Tier 3: Explicitly owner-gated optional units (NEVER fail readiness; may be needed by HA or owner)
OWNER_GATED_UNITS=(
  bluetooth.service
  avahi-daemon.service
  lightdm.service
  cups.service
  cups-browsed.service
)
for unit in "${OWNER_GATED_UNITS[@]}"; do
  if unit_is_active "$unit"; then
    info "Owner-gated unit active (NOT forced disabled): ${unit}"
  else
    info "Owner-gated unit inactive/absent: ${unit}"
  fi
done

# ---------------------------------------------------------------------------
# 9. Automatic Security Updates, Tooling & Secret-Boundary Hygiene
# ---------------------------------------------------------------------------

section "9. Patching, Tooling & Secret-Boundary Hygiene"

unattended_installed="$(fixture_get "UNATTENDED_UPGRADES_INSTALLED" 2>/dev/null || echo '')"
if [ "$unattended_installed" = "yes" ] || { [ -z "$unattended_installed" ] && [ "$OFFLINE_MODE" -eq 0 ] && dpkg -s unattended-upgrades >/dev/null 2>&1; }; then
  pass "unattended-upgrades package is installed"
else
  fail "unattended-upgrades package is not installed"
fi

apt_20="$(host_path /etc/apt/apt.conf.d/20auto-upgrades)"
apt_51="$(host_path /etc/apt/apt.conf.d/51secure-home-unattended)"
if [ -r "$apt_20" ] && [ -r "$apt_51" ] \
   && grep -qE '^[[:space:]]*#clear[[:space:]]+Unattended-Upgrade::Origins-Pattern;' "$apt_51" 2>/dev/null \
   && grep -qE '^[[:space:]]*#clear[[:space:]]+Unattended-Upgrade::Allowed-Origins;' "$apt_51" 2>/dev/null \
   && grep -q 'Automatic-Reboot "false"' "$apt_51" 2>/dev/null; then
  pass "Security-only unattended-upgrades drop-ins installed (#clear inherited origins, Automatic-Reboot disabled)"
else
  fail "Missing or incomplete /etc/apt/apt.conf.d/{20auto-upgrades,51secure-home-unattended} (must #clear inherited origins and set Automatic-Reboot false)"
fi

required_tools="$(fixture_get "PRESENT_TOOLS" 2>/dev/null || echo '')"
for tool in sqlite3 jq git; do
  if [ -n "$required_tools" ]; then
    if printf ',%s,' "$required_tools" | grep -q ",${tool},"; then
      pass "Operational tool present: ${tool}"
    else
      fail "Missing required operational tool: ${tool}"
    fi
  elif command -v "$tool" >/dev/null 2>&1; then
    pass "Operational tool present: ${tool}"
  else
    fail "Missing required operational tool: ${tool}"
  fi
done

if [ "$OFFLINE_MODE" -eq 0 ]; then
  if command -v op >/dev/null 2>&1; then
    pass "1Password CLI (op) present (preferred operator vault; operator-side use only)"
  else
    info "1Password CLI (op) not installed on Pi (preferred operator vault typically runs from operator workstation; not required for standalone HA)"
  fi

  if command -v bws >/dev/null 2>&1 || [ -x /usr/local/bin/bws ]; then
    info "Bitwarden Secrets Manager CLI (bws) present (optional ADR-0025 compatible operator CLI; not required for standalone HA)"
  fi

  dev_tools_found=()
  [ -d "${HOME:-/nonexistent}/.nvm" ] && dev_tools_found+=("nvm")
  [ -d "${HOME:-/nonexistent}/.vscode-server" ] && dev_tools_found+=("vscode-server")
  command -v uv >/dev/null 2>&1 && dev_tools_found+=("uv")
  command -v pnpm >/dev/null 2>&1 && dev_tools_found+=("pnpm")
  if [ "${#dev_tools_found[@]}" -gt 0 ]; then
    warn "Developer tooling present on runtime host (${dev_tools_found[*]}) — exclude nvm/pnpm/uv/vscode-server/coding CLIs on clean production rebuilds"
  else
    pass "No unnecessary developer tooling detected in active operator environment"
  fi
fi

# Never print or inspect secret values — check ONLY whether ambient vault tokens are exported/persisted.
if [ -n "${BWS_ACCESS_TOKEN:-}" ] || [ -n "${OP_SERVICE_ACCOUNT_TOKEN:-}" ]; then
  fail "Ambient vault token (BWS_ACCESS_TOKEN or OP_SERVICE_ACCOUNT_TOKEN) is exported in this shell (must never persist on the Pi)"
else
  pass "Neither BWS_ACCESS_TOKEN nor OP_SERVICE_ACCOUNT_TOKEN is exported in this shell"
fi

env_file="$(host_path /etc/environment)"
profile_file="$(host_path /etc/profile)"
profile_d="$(host_path /etc/profile.d)"
if grep -rqE '(^|[[:space:]])(BWS_ACCESS_TOKEN|OP_SERVICE_ACCOUNT_TOKEN)=' "$env_file" "$profile_file" "$profile_d" 2>/dev/null; then
  fail "Vault token (BWS_ACCESS_TOKEN or OP_SERVICE_ACCOUNT_TOKEN) found in system-wide environment configuration"
else
  pass "No ambient vault token present in /etc/environment or /etc/profile*"
fi

# ---------------------------------------------------------------------------
# 10. Service User, Directory Layout, Provenance & Exact tmpfs Secret Boundary
# ---------------------------------------------------------------------------

section "10. Service User, Directory Layout, Provenance & tmpfs Secret Boundary"

check_dir_spec() {
  local rel_path="$1" expected_owner="$2" expected_mode="$3"
  local full_path
  full_path="$(host_path "$rel_path")"
  if [ ! -d "$full_path" ]; then
    fail "Required directory missing: ${rel_path}"
    return
  fi
  local actual_owner actual_mode
  actual_mode="$(stat -c '%a' "$full_path" 2>/dev/null || echo unknown)"
  if [ "$OFFLINE_MODE" -eq 1 ]; then
    if [ "$actual_mode" = "$expected_mode" ]; then
      pass "Directory ${rel_path} (mode 0${actual_mode}; owner check skipped in offline staging)"
    else
      fail "Directory ${rel_path} expected mode 0${expected_mode}, found mode 0${actual_mode}"
    fi
    return
  fi
  actual_owner="$(stat -c '%U:%G' "$full_path" 2>/dev/null || echo unknown)"
  if [ "$actual_owner" = "$expected_owner" ] && [ "$actual_mode" = "$expected_mode" ]; then
    pass "Directory ${rel_path} (${actual_owner}, mode 0${actual_mode})"
  else
    fail "Directory ${rel_path} expected ${expected_owner} mode 0${expected_mode}, found ${actual_owner} mode 0${actual_mode}"
  fi
}

if [ "$EFFECTIVE_STAGE" = "stage-a" ]; then
  info "Stage A scope active (stage=stage-a): Stage B secure-home user, openfga/audit-buffer dirs, and /run/secure-home/secrets tmpfs mount are intentionally deferred."
  check_dir_spec /opt/secure-home              "root:root" "750"
  check_dir_spec /opt/secure-home/config       "root:root" "750"
  check_dir_spec /var/lib/secure-home          "root:root" "750"
  check_dir_spec /var/lib/secure-home/backups  "root:root" "700"
  check_dir_spec /var/lib/secure-home/rollback "root:root" "700"
else
  sh_shell="$(fixture_get "SECURE_HOME_SHELL" 2>/dev/null || echo '')"
  sh_groups="$(fixture_get "SECURE_HOME_GROUPS" 2>/dev/null || echo '')"
  if [ -z "$sh_shell" ] && [ "$OFFLINE_MODE" -eq 0 ]; then
    if id -u secure-home >/dev/null 2>&1; then
      sh_shell="$(getent passwd secure-home | awk -F: '{print $7}')"
      sh_groups="$(id -nG secure-home 2>/dev/null || echo '')"
    fi
  fi

  if [ -n "$sh_shell" ]; then
    if [ "$sh_shell" = "/usr/sbin/nologin" ] || [ "$sh_shell" = "/bin/false" ]; then
      pass "Service user secure-home exists with non-interactive shell (${sh_shell})"
    else
      fail "Service user secure-home has interactive shell (${sh_shell}); expected /usr/sbin/nologin"
    fi
    if printf ' %s ' "$sh_groups" | grep -qE ' (sudo|docker|wheel) '; then
      fail "Service user secure-home is in privileged group(s): ${sh_groups}"
    else
      pass "Service user secure-home is not in sudo or docker groups"
    fi
  else
    fail "Service user secure-home does not exist"
  fi

  check_dir_spec /opt/secure-home                  "root:secure-home"        "750"
  check_dir_spec /opt/secure-home/config           "root:secure-home"        "750"
  check_dir_spec /var/lib/secure-home              "secure-home:secure-home" "750"
  check_dir_spec /var/lib/secure-home/openfga      "secure-home:secure-home" "700"
  check_dir_spec /var/lib/secure-home/audit-buffer "secure-home:secure-home" "700"
  check_dir_spec /var/lib/secure-home/backups      "root:root"               "700"
  check_dir_spec /var/lib/secure-home/rollback     "root:root"               "700"
  check_dir_spec /run/secure-home                  "root:secure-home"        "750"

  SECRETS_DIR="$(host_path /run/secure-home/secrets)"
  if [ -d "$SECRETS_DIR" ]; then
    sec_mode="$(stat -c '%a' "$SECRETS_DIR" 2>/dev/null || echo unknown)"
    sec_owner="$(fixture_get "SECRETS_MOUNT_OWNER" 2>/dev/null || stat -c '%U:%G' "$SECRETS_DIR" 2>/dev/null || echo unknown)"
    sec_mount="$(fixture_get "SECRETS_MOUNT_INFO" 2>/dev/null || echo '')"
    if [ -z "$sec_mount" ] && [ "$OFFLINE_MODE" -eq 0 ] && command -v findmnt >/dev/null 2>&1; then
      sec_mount="$(findmnt -no FSTYPE,OPTIONS --mountpoint "$SECRETS_DIR" 2>/dev/null || echo '')"
    fi
    if [ -z "$sec_mount" ]; then
      fail "/run/secure-home/secrets is NOT a dedicated mountpoint (expected dedicated tmpfs mount with noswap,noexec,nosuid,nodev)"
    else
      sec_fs="$(printf '%s' "$sec_mount" | awk '{print $1}')"
      sec_opts="$(printf '%s' "$sec_mount" | awk '{print $2}')"
      sec_issues=()
      [ "$sec_fs" = "tmpfs" ] || sec_issues+=("fstype=${sec_fs}")
      if [ "$OFFLINE_MODE" -eq 0 ] || [ -n "$(fixture_get "SECRETS_MOUNT_OWNER" 2>/dev/null || true)" ]; then
        [ "$sec_owner" = "secure-home:secure-home" ] || sec_issues+=("owner=${sec_owner}")
      fi
      [ "$sec_mode" = "700" ] || sec_issues+=("mode=0${sec_mode}")
      for opt in noswap noexec nosuid nodev; do
        if ! printf ',%s,' "$sec_opts" | grep -q ",${opt},"; then
          sec_issues+=("missing-${opt}")
        fi
      done
      if [ "${#sec_issues[@]}" -eq 0 ]; then
        pass "/run/secure-home/secrets is a dedicated tmpfs mount (mode 0700, noswap,noexec,nosuid,nodev)"
      else
        fail "/run/secure-home/secrets mount hardening incomplete: ${sec_issues[*]}"
      fi
    fi
  else
    fail "/run/secure-home/secrets dedicated tmpfs directory is missing"
  fi
fi

PROV_INC="$(host_path /opt/secure-home/provenance.incomplete.json)"
if [ -e "$PROV_INC" ]; then
  fail "INCOMPLETE_PROVENANCE: /opt/secure-home/provenance.incomplete.json exists (previous prepare-host.sh run was interrupted or rolled back)"
fi

PROV_JSON="$(host_path /opt/secure-home/provenance.json)"
if [ -r "$PROV_JSON" ] && command -v python3 >/dev/null 2>&1; then
  prov_ok="$(python3 - "$PROV_JSON" "$REQUESTED_STAGE" "$REQUESTED_HA_PHASE" <<'PY'
import json, re, sys
try:
    obj = json.loads(open(sys.argv[1], encoding="utf-8").read())
    if not isinstance(obj, dict):
        print("DAMAGED_PROVENANCE:root_not_object")
        sys.exit(0)
    req_stage = sys.argv[2]
    req_ha_phase = sys.argv[3]
    files = obj.get("files")
    files_valid = (
        isinstance(files, list)
        and len(files) > 0
        and all(isinstance(x, dict) and isinstance(x.get("id"), str) for x in files)
    )
    file_ids = {x["id"] for x in files} if files_valid else set()
    has_stage = "stage" in obj
    has_ha_phase = "ha_firewall_phase" in obj
    applied_at = obj.get("applied_at_utc") or obj.get("generated_at_utc")
    is_legacy_full = (
        not has_stage
        and not has_ha_phase
        and obj.get("schema_version") == "1.0.0"
        and obj.get("status") in (None, "COMPLETE")
        and files_valid
        and isinstance(applied_at, str)
        and bool(applied_at.strip())
        and {"tmpfiles-secure-home", "systemd-secrets-mount"}.issubset(file_ids)
    )
    prov_stage = "full" if is_legacy_full else (obj.get("stage") if has_stage else None)
    prov_ha_phase = "none" if is_legacy_full else (obj.get("ha_firewall_phase") if has_ha_phase else None)
    raw_li = obj.get("lan_iface")
    raw_ti = obj.get("tailscale_iface")
    iface_re = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.:-]{0,14}$")
    if not (
        obj.get("schema_version") == "1.0.0"
        and obj.get("status") in (None, "COMPLETE")
        and files_valid
        and isinstance(obj.get("manifest_sha256"), str)
        and bool(obj.get("manifest_sha256").strip())
    ):
        print("DAMAGED_PROVENANCE:BAD_SCHEMA")
    elif not isinstance(prov_stage, str) or prov_stage not in ("stage-a", "full"):
        print(f"INVALID_STAGE:{prov_stage!r}")
    elif req_stage and prov_stage != req_stage:
        print(f"STAGE_MISMATCH:expected={req_stage},recorded={prov_stage}")
    elif not isinstance(prov_ha_phase, str) or prov_ha_phase not in ("none", "phase1", "phase2"):
        print(f"INVALID_HA_FIREWALL_PHASE:{prov_ha_phase!r}")
    elif req_ha_phase and prov_ha_phase != req_ha_phase:
        print(f"HA_FIREWALL_PHASE_MISMATCH:expected={req_ha_phase},recorded={prov_ha_phase}")
    elif "lan_iface" in obj and (not isinstance(raw_li, str) or raw_li == "lo" or not iface_re.fullmatch(raw_li)):
        print("BAD_LAN_IFACE")
    elif "tailscale_iface" in obj and (not isinstance(raw_ti, str) or raw_ti == "lo" or not iface_re.fullmatch(raw_ti)):
        print("BAD_TAILSCALE_IFACE")
    elif isinstance(raw_li, str) and isinstance(raw_ti, str) and raw_li == raw_ti:
        print("INVALID_PROVENANCE_INTERFACE:identical_lan_and_tailscale_iface")
    else:
        file_phase_err = ""
        for item in files:
            if item.get("id") == "nftables-home-pi" and "ha_firewall_phase" in item:
                f_hp = item["ha_firewall_phase"]
                if not isinstance(f_hp, str) or f_hp not in ("none", "phase1", "phase2"):
                    file_phase_err = f"INVALID_HA_FIREWALL_PHASE:file_phase={f_hp!r}"
                    break
                if f_hp != prov_ha_phase:
                    file_phase_err = f"INVALID_HA_FIREWALL_PHASE:conflicting_file_phase:{f_hp}!={prov_ha_phase}"
                    break
        print(file_phase_err if file_phase_err else "OK")
except Exception:
    print("DAMAGED_PROVENANCE:BAD_JSON")
PY
)"
  if [ "$prov_ok" = "OK" ]; then
    pass "/opt/secure-home/provenance.json present and valid (schema 1.0.0)"
  else
    fail "/opt/secure-home/provenance.json validation failed (${prov_ok})"
  fi
elif [ -e "$PROV_JSON" ] && [ ! -r "$PROV_JSON" ]; then
  fail "DAMAGED_PROVENANCE: /opt/secure-home/provenance.json exists but is unreadable (check permissions or re-run with sudo)"
else
  fail "/opt/secure-home/provenance.json is missing (run prepare-host.sh --apply)"
fi

# ---------------------------------------------------------------------------
# 11. Network Determinism & WAN-Independent Local Resolution
# ---------------------------------------------------------------------------

section "11. Network Determinism"

if [ -n "$LAN_IFACE_INVALID_IN_PROV" ] \
   || [[ "$EFFECTIVE_LAN_IFACE" == *$'\n'* || "$EFFECTIVE_LAN_IFACE" == *$'\r'* ]] \
   || [[ ! "$EFFECTIVE_LAN_IFACE" =~ ^[A-Za-z0-9][A-Za-z0-9_.:-]{0,14}$ ]] \
   || [ "$EFFECTIVE_LAN_IFACE" = "lo" ]; then
  fail "Invalid lan_iface recorded in /opt/secure-home/provenance.json (refusing /sys/class/net lookup)"
else
  eth0_state="$(fixture_get "LAN_IFACE_STATE" 2>/dev/null || fixture_get "ETH0_STATE" 2>/dev/null || echo '')"
  if [ -z "$eth0_state" ] && [ -r "$(host_path "/sys/class/net/${EFFECTIVE_LAN_IFACE}/operstate")" ]; then
    eth0_state="$(cat "$(host_path "/sys/class/net/${EFFECTIVE_LAN_IFACE}/operstate")" 2>/dev/null || echo unknown)"
  fi
  if [ -n "$eth0_state" ]; then
    if [ "$eth0_state" = "up" ]; then
      pass "Wired interface ${EFFECTIVE_LAN_IFACE} operstate is up (verify static DHCP reservation on router)"
    else
      fail "Wired interface ${EFFECTIVE_LAN_IFACE} operstate is ${eth0_state} (expected up)"
    fi
  else
    warn "Interface ${EFFECTIVE_LAN_IFACE} not present (verify wired Ethernet interface name on this host)"
  fi
fi

wlan0_state="$(fixture_get "WLAN0_STATE" 2>/dev/null || echo '')"
if [ -z "$wlan0_state" ] && [ -r "$(host_path /sys/class/net/wlan0/operstate)" ]; then
  wlan0_state="$(cat "$(host_path /sys/class/net/wlan0/operstate)" 2>/dev/null || echo unknown)"
fi
if [ -n "$wlan0_state" ]; then
  if [ "$wlan0_state" = "down" ]; then
    pass "Wireless interface wlan0 is down"
  else
    warn "Wireless interface wlan0 operstate is ${wlan0_state} (wired-only baseline expects down)"
  fi
fi

resolv_file="$(host_path /etc/resolv.conf)"
if [ -r "$resolv_file" ] && grep -q '100\.100\.100\.100' "$resolv_file" 2>/dev/null; then
  warn "/etc/resolv.conf uses Tailscale MagicDNS (100.100.100.100) — ensure local Home Assistant and Pi LAN resolution never depend on WAN MagicDNS"
else
  pass "/etc/resolv.conf does not point exclusively at Tailscale MagicDNS"
fi

# ---------------------------------------------------------------------------
# Summary
# ---------------------------------------------------------------------------

section "Readiness Summary"
printf '  Passed: %d | Warnings: %d | Failed: %d\n\n' "$PASSES" "$WARNINGS" "$FAILURES"

if [ "$FAILURES" -gt 0 ]; then
  printf '  %sHOST NOT READY%s — remediate failed items per docs/operations/pi-deployment-baseline.md and docs/operations/pi-recovery-and-reproducibility.md.\n\n' "$C_RED" "$C_OFF"
  exit 1
fi

printf '  %sHOST BASELINE READY%s (note: live service launch still requires ADR-0025 & ADR-0026 acceptance and explicit authorization).\n\n' "$C_GREEN" "$C_OFF"
exit 0
