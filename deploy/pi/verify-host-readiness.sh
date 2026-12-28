#!/usr/bin/env bash
#
# verify-host-readiness.sh — strictly READ-ONLY host-readiness verification
# for a Debian 13 (trixie) ARM64 Raspberry Pi 5 control-plane host.
#
# GUARANTEES:
#   - Strictly read-only and idempotent: never modifies files, installs
#     packages, restarts services, or mutates host or container state.
#   - Never reads, echoes, or prints secret file contents or secret variables.
#   - Safe to run before and after applying docs/operations/pi-deployment-baseline.md.
#
# Exit codes:
#   0  all baseline checks passed (warnings may still be reported)
#   1  one or more required baseline checks failed
#
# Governed by docs/operations/pi-deployment-baseline.md and deploy/AGENTS.md.

set -uo pipefail

# Ensure standard sbin locations are searchable even when invoked without sudo.
export PATH="/usr/sbin:/sbin:${PATH}"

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
detail()  { printf '        %s\n' "$1"; }

MIN_RAM_MIB=7000
MIN_DISK_FREE_GIB=20
MAX_DISK_USED_PCT=85

# ---------------------------------------------------------------------------
# 1. OS, Architecture, CPU, RAM
# ---------------------------------------------------------------------------

section "1. OS & ARM64 Hardware"

if [ -r /etc/os-release ]; then
  # Read fields without sourcing untrusted shell lines directly.
  os_id="$(awk -F= '$1=="ID" {gsub(/"/, "", $2); print $2}' /etc/os-release)"
  os_ver="$(awk -F= '$1=="VERSION_ID" {gsub(/"/, "", $2); print $2}' /etc/os-release)"
  os_code="$(awk -F= '$1=="VERSION_CODENAME" {gsub(/"/, "", $2); print $2}' /etc/os-release)"
  if [ "$os_id" = "debian" ] && [ "$os_ver" = "13" ]; then
    pass "OS is Debian 13 (${os_code:-trixie})"
  else
    fail "Expected Debian 13 (trixie), found id=${os_id:-unknown} version=${os_ver:-unknown}"
  fi
else
  fail "/etc/os-release is missing or unreadable"
fi

arch="$(uname -m 2>/dev/null || echo unknown)"
if [ "$arch" = "aarch64" ]; then
  pass "Kernel architecture is aarch64 ($(uname -r))"
else
  fail "Expected aarch64 architecture, found ${arch}"
fi

if command -v dpkg >/dev/null 2>&1; then
  dpkg_arch="$(dpkg --print-architecture 2>/dev/null || echo unknown)"
  if [ "$dpkg_arch" = "arm64" ]; then
    pass "dpkg userspace architecture is arm64"
  else
    fail "Expected dpkg architecture arm64, found ${dpkg_arch}"
  fi
fi

cpus="$(nproc 2>/dev/null || echo 0)"
if [ "$cpus" -ge 4 ]; then
  pass "CPU count is ${cpus} (>= 4)"
else
  fail "Expected >= 4 CPU cores, found ${cpus}"
fi

mem_kib="$(awk '/^MemTotal:/ {print $2}' /proc/meminfo 2>/dev/null || echo 0)"
mem_mib=$((mem_kib / 1024))
if [ "$mem_mib" -ge "$MIN_RAM_MIB" ]; then
  pass "Total RAM is ${mem_mib} MiB (>= ${MIN_RAM_MIB} MiB)"
else
  fail "Expected >= ${MIN_RAM_MIB} MiB RAM, found ${mem_mib} MiB"
fi

# ---------------------------------------------------------------------------
# 2. Storage Headroom & Mount Options
# ---------------------------------------------------------------------------

section "2. Storage & Mount Hygiene"

root_free_gib="$(df -BG --output=avail / 2>/dev/null | awk 'NR==2 {gsub(/[^0-9]/, "", $1); print $1}')"
root_used_pct="$(df --output=pcent / 2>/dev/null | awk 'NR==2 {gsub(/[^0-9]/, "", $1); print $1}')"
if [ -n "$root_free_gib" ] && [ "$root_free_gib" -ge "$MIN_DISK_FREE_GIB" ]; then
  pass "Root filesystem has ${root_free_gib} GiB free (>= ${MIN_DISK_FREE_GIB} GiB)"
else
  fail "Root filesystem free space (${root_free_gib:-unknown} GiB) is below ${MIN_DISK_FREE_GIB} GiB"
fi

if [ -n "$root_used_pct" ] && [ "$root_used_pct" -lt "$MAX_DISK_USED_PCT" ]; then
  pass "Root filesystem usage is ${root_used_pct}% (< ${MAX_DISK_USED_PCT}%)"
else
  fail "Root filesystem usage (${root_used_pct:-unknown}%) meets or exceeds ${MAX_DISK_USED_PCT}%"
fi

if command -v findmnt >/dev/null 2>&1; then
  root_opts="$(findmnt -no OPTIONS / 2>/dev/null || echo '')"
  if printf ',%s,' "$root_opts" | grep -q ',noatime,'; then
    pass "Root filesystem mounted with noatime"
  else
    warn "Root filesystem does not have noatime set (options: ${root_opts:-unknown})"
  fi
fi

# ---------------------------------------------------------------------------
# 3. Time Synchronization
# ---------------------------------------------------------------------------

section "3. Clock Synchronization"

if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet systemd-timesyncd; then
  pass "systemd-timesyncd.service is active"
else
  fail "systemd-timesyncd.service is not active"
fi

if command -v timedatectl >/dev/null 2>&1; then
  ntp_sync="$(timedatectl show -p NTPSynchronized --value 2>/dev/null || echo no)"
  if [ "$ntp_sync" = "yes" ]; then
    pass "System clock is NTP-synchronized"
  else
    fail "System clock is NOT NTP-synchronized (NTPSynchronized=${ntp_sync})"
  fi
else
  warn "timedatectl not available; cannot verify NTPSynchronized status"
fi

# ---------------------------------------------------------------------------
# 4. Docker Engine, Compose & Hardened daemon.json
# ---------------------------------------------------------------------------

section "4. Docker Runtime & daemon.json"

if command -v docker >/dev/null 2>&1; then
  docker_ver="$(docker --version 2>/dev/null || echo unknown)"
  pass "Docker CLI present (${docker_ver})"
else
  fail "Docker CLI not found"
fi

if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
  compose_ver="$(docker compose version 2>/dev/null || echo unknown)"
  pass "Docker Compose plugin present (${compose_ver})"
else
  fail "Docker Compose plugin not available"
fi

if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet docker; then
  pass "docker.service is active"
else
  fail "docker.service is not active"
fi

DAEMON_JSON="/etc/docker/daemon.json"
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
        pass "${DAEMON_JSON} valid with log caps, live-restore, no-new-privileges, icc=false"
        ;;
      PARSE_ERR:*)
        fail "${DAEMON_JSON} is invalid JSON (${daemon_check#PARSE_ERR:})"
        ;;
      ISSUES:*)
        fail "${DAEMON_JSON} missing hardening settings: ${daemon_check#ISSUES:}"
        ;;
      *)
        fail "${DAEMON_JSON} validation failed unexpectedly (${daemon_check:-empty output})"
        ;;
    esac
  else
    warn "python3 unavailable; skipping deep JSON check of ${DAEMON_JSON}"
  fi
else
  fail "${DAEMON_JSON} is missing or unreadable (install deploy/pi/docker-daemon.json)"
fi

# ---------------------------------------------------------------------------
# 5. Bounded Persistent Journald
# ---------------------------------------------------------------------------

section "5. Persistent Journald Bounds"

if [ -d /var/log/journal ]; then
  pass "/var/log/journal exists (persistent storage directory present)"
else
  fail "/var/log/journal is missing"
fi

journald_cfg=""
if command -v systemd-analyze >/dev/null 2>&1; then
  journald_cfg="$(systemd-analyze cat-config systemd/journald.conf 2>/dev/null || echo '')"
fi

if [ -n "$journald_cfg" ]; then
  effective_max_use="$(printf '%s\n' "$journald_cfg" \
    | awk -F= '/^[[:space:]]*SystemMaxUse[[:space:]]*=/ {v=$2; gsub(/^[[:space:]]+|[[:space:]]+$/, "", v); last=v} END {print last}')"
else
  effective_max_use="$(grep -rhE '^[[:space:]]*SystemMaxUse[[:space:]]*=' \
    /etc/systemd/journald.conf /etc/systemd/journald.conf.d/*.conf 2>/dev/null \
    | awk -F= '{v=$2; gsub(/^[[:space:]]+|[[:space:]]+$/, "", v); last=v} END {print last}')"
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

if command -v nft >/dev/null 2>&1; then
  pass "nft binary present"
else
  fail "nftables package (nft) is not installed"
fi

if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet nftables; then
  pass "nftables.service is active"
else
  fail "nftables.service is not active"
fi

if [ -r /etc/nftables.conf ]; then
  if grep -qE 'policy[[:space:]]+drop' /etc/nftables.conf 2>/dev/null; then
    pass "/etc/nftables.conf declares a default-deny drop policy"
  else
    fail "/etc/nftables.conf does not declare policy drop"
  fi
else
  fail "/etc/nftables.conf is missing or unreadable"
fi

if [ "$(id -u)" -eq 0 ] && command -v nft >/dev/null 2>&1; then
  live_ruleset="$(nft list ruleset 2>/dev/null || echo '')"
  if printf '%s\n' "$live_ruleset" | grep -qE 'hook input .*policy drop'; then
    pass "Live kernel nftables ruleset enforces input policy drop"
  else
    fail "Live kernel nftables ruleset does NOT enforce input policy drop"
  fi
  # Match chain docker_user_guard specifically (Docker's empty default DOCKER-USER must NOT satisfy this check).
  if printf '%s\n' "$live_ruleset" | grep -qE 'chain[[:space:]]+docker_user_guard\b'; then
    pass "Live kernel nftables ruleset includes chain docker_user_guard"
  else
    fail "Live kernel nftables ruleset is missing chain docker_user_guard (install deploy/pi/nftables-home-pi.conf)"
  fi
else
  warn "Run with sudo to verify live kernel nftables ruleset (skipping privileged netfilter read)"
fi

# ---------------------------------------------------------------------------
# 7. SSH Hardening (Pubkey-Only; OpenSSH first-match-wins)
# ---------------------------------------------------------------------------

section "7. SSH Hardening"

sshd_effective=""
if [ "$(id -u)" -eq 0 ] && command -v sshd >/dev/null 2>&1; then
  sshd_effective="$(sshd -T 2>/dev/null || echo '')"
fi

if [ -n "$sshd_effective" ]; then
  pw_auth="$(printf '%s\n' "$sshd_effective" | awk '$1=="passwordauthentication" {print $2}')"
  root_login="$(printf '%s\n' "$sshd_effective" | awk '$1=="permitrootlogin" {print $2}')"
  pubkey_auth="$(printf '%s\n' "$sshd_effective" | awk '$1=="pubkeyauthentication" {print $2}')"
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
else
  # Non-root fallback: flag any conflicting PasswordAuthentication yes and NEVER
  # report PASS without effective sshd -T verification (OpenSSH is first-match-wins).
  if grep -rqiE '^[[:space:]]*PasswordAuthentication[[:space:]]+yes\b' /etc/ssh/sshd_config.d/ /etc/ssh/sshd_config 2>/dev/null; then
    fail "Found active 'PasswordAuthentication yes' in /etc/ssh/sshd_config* (OpenSSH is first-match-wins; use 00-secure-home-hardening.conf and verify via sudo sshd -T)"
  elif grep -rqiE '^[[:space:]]*PasswordAuthentication[[:space:]]+no\b' /etc/ssh/sshd_config.d/ /etc/ssh/sshd_config 2>/dev/null; then
    warn "Found 'PasswordAuthentication no' in sshd files, but run with sudo to confirm effective sshd -T posture"
  else
    fail "PasswordAuthentication no not found in /etc/ssh/sshd_config* (and sudo sshd -T was unavailable)"
  fi
fi

# ---------------------------------------------------------------------------
# 8. Unnecessary Host Services Disabled
# ---------------------------------------------------------------------------

section "8. Unnecessary Services & Listening Ports"

UNWANTED_UNITS=(
  rpcbind.service
  rpcbind.socket
  nfs-blkmap.service
  cups.service
  cups.socket
  cups-browsed.service
  bluetooth.service
  lightdm.service
  ModemManager.service
)

if command -v systemctl >/dev/null 2>&1; then
  for unit in "${UNWANTED_UNITS[@]}"; do
    if systemctl is-active --quiet "$unit" 2>/dev/null; then
      fail "Unnecessary unit is active: ${unit}"
    else
      pass "Unit inactive/absent: ${unit}"
    fi
  done
fi

if command -v ss >/dev/null 2>&1; then
  if ss -tuln 2>/dev/null | grep -qE '[:.]111[[:space:]]'; then
    fail "Port 111 (rpcbind) is listening"
  else
    pass "Port 111 (rpcbind) is not listening"
  fi
fi

# ---------------------------------------------------------------------------
# 9. Automatic Security Updates, Tooling & Bitwarden Boundary
# ---------------------------------------------------------------------------

section "9. Patching, Tooling & Secret-Boundary Hygiene"

if dpkg -s unattended-upgrades >/dev/null 2>&1; then
  pass "unattended-upgrades package is installed"
else
  fail "unattended-upgrades package is not installed"
fi

for tool in sqlite3 jq git; do
  if command -v "$tool" >/dev/null 2>&1; then
    pass "Operational tool present: ${tool}"
  else
    fail "Missing required operational tool: ${tool}"
  fi
done

if command -v bws >/dev/null 2>&1; then
  bws_ver="$(bws --version 2>/dev/null | head -n 1 || echo unknown)"
  pass "Bitwarden Secrets Manager CLI present (${bws_ver}; operator-side use only)"
elif [ -x /usr/local/bin/bws ]; then
  bws_ver="$(/usr/local/bin/bws --version 2>/dev/null | head -n 1 || echo unknown)"
  pass "Bitwarden Secrets Manager CLI present at /usr/local/bin/bws (${bws_ver}; operator-side use only)"
else
  warn "bws CLI not installed on this host (acceptable if retrieval happens strictly from an operator workstation)"
fi

# Never print or inspect secret values — check ONLY whether the variable name is ambiently exported/persisted.
if [ -n "${BWS_ACCESS_TOKEN:-}" ]; then
  fail "BWS_ACCESS_TOKEN is exported in the ambient environment (must never persist on the Pi)"
else
  pass "BWS_ACCESS_TOKEN is not exported in this shell environment"
fi

if grep -qE '(^|[[:space:]])BWS_ACCESS_TOKEN=' /etc/environment /etc/profile /etc/profile.d/* 2>/dev/null; then
  fail "BWS_ACCESS_TOKEN found in system-wide environment configuration"
else
  pass "BWS_ACCESS_TOKEN not present in /etc/environment or /etc/profile*"
fi

# ---------------------------------------------------------------------------
# 10. Service User, Directory Layout & Exact tmpfs Secret Boundary
# ---------------------------------------------------------------------------

section "10. Service User & Directory Layout"

if id -u secure-home >/dev/null 2>&1; then
  sh_shell="$(getent passwd secure-home | awk -F: '{print $7}')"
  sh_groups="$(id -nG secure-home 2>/dev/null || echo '')"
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

check_dir_spec() {
  local path="$1" expected_owner="$2" expected_mode="$3"
  if [ ! -d "$path" ]; then
    fail "Required directory missing: ${path}"
    return
  fi
  local actual_owner actual_mode
  actual_owner="$(stat -c '%U:%G' "$path" 2>/dev/null || echo unknown)"
  actual_mode="$(stat -c '%a' "$path" 2>/dev/null || echo unknown)"
  if [ "$actual_owner" = "$expected_owner" ] && [ "$actual_mode" = "$expected_mode" ]; then
    pass "Directory ${path} (${actual_owner}, mode 0${actual_mode})"
  else
    fail "Directory ${path} expected ${expected_owner} mode 0${expected_mode}, found ${actual_owner} mode 0${actual_mode}"
  fi
}

check_dir_spec /opt/secure-home              "root:secure-home"        "750"
check_dir_spec /opt/secure-home/config       "root:secure-home"        "750"
check_dir_spec /var/lib/secure-home          "secure-home:secure-home" "750"
check_dir_spec /var/lib/secure-home/openfga  "secure-home:secure-home" "700"
check_dir_spec /var/lib/secure-home/audit-buffer "secure-home:secure-home" "700"
check_dir_spec /var/lib/secure-home/backups  "root:root"               "700"
check_dir_spec /run/secure-home              "root:secure-home"        "750"

SECRETS_DIR="/run/secure-home/secrets"
if [ -d "$SECRETS_DIR" ]; then
  sec_owner="$(stat -c '%U:%G' "$SECRETS_DIR" 2>/dev/null || echo unknown)"
  sec_mode="$(stat -c '%a' "$SECRETS_DIR" 2>/dev/null || echo unknown)"
  sec_mount="$(findmnt -no FSTYPE,OPTIONS --mountpoint "$SECRETS_DIR" 2>/dev/null || echo '')"
  if [ -z "$sec_mount" ]; then
    fail "${SECRETS_DIR} is NOT a dedicated mountpoint (expected dedicated tmpfs mount with noswap,noexec,nosuid,nodev)"
  else
    sec_fs="$(printf '%s' "$sec_mount" | awk '{print $1}')"
    sec_opts="$(printf '%s' "$sec_mount" | awk '{print $2}')"
    sec_issues=()
    [ "$sec_fs" = "tmpfs" ] || sec_issues+=("fstype=${sec_fs}")
    [ "$sec_owner" = "secure-home:secure-home" ] || sec_issues+=("owner=${sec_owner}")
    [ "$sec_mode" = "700" ] || sec_issues+=("mode=0${sec_mode}")
    for opt in noswap noexec nosuid nodev; do
      if ! printf ',%s,' "$sec_opts" | grep -q ",${opt},"; then
        sec_issues+=("missing-${opt}")
      fi
    done
    if [ "${#sec_issues[@]}" -eq 0 ]; then
      pass "${SECRETS_DIR} is a dedicated tmpfs mount (secure-home:secure-home, mode 0700, noswap,noexec,nosuid,nodev)"
    else
      fail "${SECRETS_DIR} mount hardening incomplete: ${sec_issues[*]}"
    fi
  fi
else
  fail "${SECRETS_DIR} dedicated tmpfs directory is missing"
fi

# ---------------------------------------------------------------------------
# 11. Network Determinism & WAN-Independent Local Resolution
# ---------------------------------------------------------------------------

section "11. Network Determinism"

if [ -r /sys/class/net/eth0/operstate ]; then
  eth0_state="$(cat /sys/class/net/eth0/operstate 2>/dev/null || echo unknown)"
  if [ "$eth0_state" = "up" ]; then
    pass "Wired interface eth0 operstate is up (verify static DHCP reservation on router)"
  else
    fail "Wired interface eth0 operstate is ${eth0_state} (expected up)"
  fi
else
  warn "Interface eth0 not present (verify wired Ethernet interface name on this host)"
fi

if [ -r /sys/class/net/wlan0/operstate ]; then
  wlan0_state="$(cat /sys/class/net/wlan0/operstate 2>/dev/null || echo unknown)"
  if [ "$wlan0_state" = "down" ]; then
    pass "Wireless interface wlan0 is down"
  else
    warn "Wireless interface wlan0 operstate is ${wlan0_state} (wired-only baseline expects down)"
  fi
fi

if [ -r /etc/resolv.conf ] && grep -q '100\.100\.100\.100' /etc/resolv.conf 2>/dev/null; then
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
  printf '  %sHOST NOT READY%s — remediate failed items per docs/operations/pi-deployment-baseline.md.\n\n' "$C_RED" "$C_OFF"
  exit 1
fi

printf '  %sHOST BASELINE READY%s (note: live service launch still requires ADR-0025 & ADR-0026 acceptance and explicit authorization).\n\n' "$C_GREEN" "$C_OFF"
exit 0
