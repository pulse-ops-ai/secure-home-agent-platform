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
issues = []
if cfg.get("log-driver") != "json-file":
    issues.append("log-driver!=json-file")
log_opts = cfg.get("log-opts") or {}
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

if grep -rqE '^[[:space:]]*SystemMaxUse[[:space:]]*=' /etc/systemd/journald.conf.d/ /etc/systemd/journald.conf 2>/dev/null; then
  max_use="$(grep -rhE '^[[:space:]]*SystemMaxUse[[:space:]]*=' /etc/systemd/journald.conf.d/ /etc/systemd/journald.conf 2>/dev/null | tail -n 1)"
  pass "journald SystemMaxUse is configured (${max_use})"
else
  fail "No journald SystemMaxUse cap found in /etc/systemd/journald.conf.d/ (install deploy/pi/journald-secure-home.conf)"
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
  if nft list ruleset 2>/dev/null | grep -qE 'hook input .*policy drop'; then
    pass "Live kernel nftables ruleset enforces input policy drop"
  else
    fail "Live kernel nftables ruleset does NOT enforce input policy drop"
  fi
  if nft list ruleset 2>/dev/null | grep -qE '(docker_user_guard|chain DOCKER-USER)'; then
    pass "Live kernel nftables ruleset includes Docker forward/DOCKER-USER guard"
  else
    warn "No docker_user_guard or DOCKER-USER chain detected in live ruleset"
  fi
else
  warn "Run with sudo to verify live kernel nftables ruleset (skipping privileged netfilter read)"
fi

# ---------------------------------------------------------------------------
# 7. SSH Hardening (Pubkey-Only)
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
  warn "Run with sudo to inspect effective sshd -T configuration; checking drop-in files read-only"
  if grep -rqiE '^[[:space:]]*PasswordAuthentication[[:space:]]+no' /etc/ssh/sshd_config.d/ /etc/ssh/sshd_config 2>/dev/null; then
    pass "Found PasswordAuthentication no in sshd configuration files"
  else
    fail "PasswordAuthentication no not found in /etc/ssh/sshd_config*"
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
# 10. Service User, Directory Layout & tmpfs Secret Boundary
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

for dir in /opt/secure-home /var/lib/secure-home; do
  if [ -d "$dir" ]; then
    mode="$(stat -c '%a' "$dir" 2>/dev/null || echo unknown)"
    pass "Directory exists: ${dir} (mode ${mode})"
  else
    fail "Required directory missing: ${dir}"
  fi
done

SECRETS_DIR="/run/secure-home/secrets"
if [ -d "$SECRETS_DIR" ]; then
  sec_mode="$(stat -c '%a' "$SECRETS_DIR" 2>/dev/null || echo unknown)"
  sec_fs="$(findmnt -no FSTYPE -T "$SECRETS_DIR" 2>/dev/null || echo unknown)"
  if [ "$sec_mode" = "700" ] && [ "$sec_fs" = "tmpfs" ]; then
    pass "${SECRETS_DIR} exists on tmpfs with mode 0700"
  else
    fail "${SECRETS_DIR} expected tmpfs mode 700, found fstype=${sec_fs} mode=${sec_mode}"
  fi
else
  fail "${SECRETS_DIR} tmpfs directory is missing"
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
