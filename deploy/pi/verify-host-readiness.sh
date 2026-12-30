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

usage() {
  cat <<'EOF'
Usage: bash deploy/pi/verify-host-readiness.sh [options]

Options:
  --root <dir>              Inspect a staged root directory instead of / (offline fixture mode)
  --fixture-env <file>      Key=value fixture metadata file for offline tests (never sourced)
  --stage <stage-a|full>    Verify Stage A or full host baseline (default: reads provenance.json, else full)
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

# Read non-secret stage/phase/interface metadata from provenance.json when available.
EFFECTIVE_STAGE="${REQUESTED_STAGE:-full}"
RECORDED_STAGE=""
RECORDED_HA_PHASE="none"
EFFECTIVE_LAN_IFACE="eth0"
LAN_IFACE_INVALID_IN_PROV=""
PROV_PRE_READ="$(host_path /opt/secure-home/provenance.json)"
if [ -r "$PROV_PRE_READ" ] && command -v python3 >/dev/null 2>&1; then
  prov_meta="$(python3 - "$PROV_PRE_READ" <<'PY'
import json, re, sys
try:
    obj = json.loads(open(sys.argv[1], encoding="utf-8").read())
except Exception:
    print("|||")
    sys.exit(0)
iface_re = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.:-]{0,14}$")
st = obj.get("stage", "") if obj.get("stage") in ("stage-a", "full") else ""
hp = obj.get("ha_firewall_phase", "") if obj.get("ha_firewall_phase") in ("none", "phase1", "phase2") else ""
raw_li = obj.get("lan_iface")
li = ""
li_bad = ""
if raw_li is not None:
    if isinstance(raw_li, str) and raw_li != "lo" and iface_re.fullmatch(raw_li):
        li = raw_li
    else:
        li_bad = "1"
print(f"{st}|{hp}|{li}|{li_bad}")
PY
)"
  IFS='|' read -r p_stage p_ha_phase p_lan_iface p_lan_iface_bad <<< "$prov_meta"
  RECORDED_STAGE="$p_stage"
  if [ -z "$REQUESTED_STAGE" ] && [ -n "$p_stage" ]; then
    EFFECTIVE_STAGE="$p_stage"
  fi
  if [ -n "$p_ha_phase" ]; then
    RECORDED_HA_PHASE="$p_ha_phase"
  fi
  if [ -n "$p_lan_iface" ]; then
    EFFECTIVE_LAN_IFACE="$p_lan_iface"
  fi
  if [ "$p_lan_iface_bad" = "1" ]; then
    LAN_IFACE_INVALID_IN_PROV="1"
  fi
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

nft_present="$(fixture_get "NFT_PRESENT" 2>/dev/null || echo '')"
if [ "$nft_present" = "yes" ] || { [ -z "$nft_present" ] && command -v nft >/dev/null 2>&1; }; then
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
  if command -v python3 >/dev/null 2>&1; then
    phase_check="$(python3 - "$nft_conf" "$RECORDED_HA_PHASE" <<'PY'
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
      pass "/etc/nftables.conf matches managed ha_firewall_phase=${RECORDED_HA_PHASE}"
    else
      fail "/etc/nftables.conf failed ha_firewall_phase=${RECORDED_HA_PHASE} check (${phase_check#FAIL:})"
    fi
  fi
else
  fail "/etc/nftables.conf is missing or unreadable"
fi

live_ruleset="$(fixture_get "NFT_RULESET" 2>/dev/null || echo '')"
if [ -z "$live_ruleset" ] && [ "$OFFLINE_MODE" -eq 0 ] && [ "$(id -u)" -eq 0 ] && command -v nft >/dev/null 2>&1; then
  live_ruleset="$(nft list ruleset 2>/dev/null || echo '')"
fi

if [ -n "$live_ruleset" ]; then
  if printf '%s\n' "$live_ruleset" | grep -qE 'hook input .*policy drop'; then
    pass "Live kernel nftables ruleset enforces input policy drop"
  else
    fail "Live kernel nftables ruleset does NOT enforce input policy drop"
  fi
  if printf '%s\n' "$live_ruleset" | grep -qE 'chain[[:space:]]+docker_user_guard\b'; then
    pass "Live kernel nftables ruleset includes chain docker_user_guard"
  else
    fail "Live kernel nftables ruleset is missing chain docker_user_guard (install deploy/pi/nftables-home-pi.conf)"
  fi
else
  warn "Run with sudo to verify live kernel nftables ruleset (skipping privileged netfilter read)"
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
  fail "/opt/secure-home/provenance.incomplete.json exists (previous prepare-host.sh run was interrupted or rolled back)"
fi

PROV_JSON="$(host_path /opt/secure-home/provenance.json)"
if [ -r "$PROV_JSON" ] && command -v python3 >/dev/null 2>&1; then
  prov_ok="$(python3 - "$PROV_JSON" "$REQUESTED_STAGE" <<'PY'
import json, re, sys
try:
    obj = json.loads(open(sys.argv[1], encoding="utf-8").read())
    req_stage = sys.argv[2]
    prov_stage = obj.get("stage", "full")
    raw_li = obj.get("lan_iface")
    iface_re = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.:-]{0,14}$")
    if not (
        obj.get("schema_version") == "1.0.0"
        and obj.get("status") in (None, "COMPLETE")
        and isinstance(obj.get("files"), list)
        and obj.get("manifest_sha256")
    ):
        print("BAD_SCHEMA")
    elif prov_stage not in ("stage-a", "full"):
        print(f"BAD_STAGE:{prov_stage}")
    elif req_stage and prov_stage != req_stage:
        print(f"STAGE_MISMATCH:expected={req_stage},recorded={prov_stage}")
    elif raw_li is not None and (not isinstance(raw_li, str) or raw_li == "lo" or not iface_re.fullmatch(raw_li)):
        print("BAD_LAN_IFACE")
    else:
        print("OK")
except Exception:
    print("BAD_JSON")
PY
)"
  if [ "$prov_ok" = "OK" ]; then
    pass "/opt/secure-home/provenance.json present and valid (schema 1.0.0)"
  else
    fail "/opt/secure-home/provenance.json validation failed (${prov_ok})"
  fi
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
