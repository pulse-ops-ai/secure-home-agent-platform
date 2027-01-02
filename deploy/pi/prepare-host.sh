#!/usr/bin/env bash
#
# prepare-host.sh — idempotent Raspberry Pi 5 (Debian 13 arm64) host-baseline
# configuration applier with dry-run (--check), offline staging (--root),
# persistent-config remote-access rollback, and post-disable service verification.
#
# SAFETY INVARIANTS:
#   - Refuses all writes unless --apply is explicitly passed (use --check for dry-run).
#   - Supports --root <staging-dir> for safe offline disposable-fixture testing;
#     never calls systemctl, sshd, nft, adduser, or touches paths outside --root.
#   - SSH HARDENING IS OPTIONAL & DEFERRED BY DEFAULT: does NOT install or modify
#     /etc/ssh/sshd_config.d/ unless explicitly opted in via BOTH `--harden-ssh`
#     AND `--confirm-ssh-pubkey-verified` (plus valid operator `authorized_keys`),
#     preserving existing SSH auth, user accounts, sudo (`010_pi-nopasswd`), and tmux.
#   - Validates LAN_SUBNET strictly (canonical IPv4 CIDR with strict=True) and
#     refuses ANY subnet overlapping RFC 5737 TEST-NET-1/2/3 on live /.
#   - Validates --uid and --gid separately as strict non-root integers (1..65534).
#   - Refuses to traverse symlinked ancestors or write through symlinks at any
#     managed target, directory, rollback snapshot, provenance marker, or cmdline.
#   - Snapshots prior persistent /etc/nftables.conf, live nft ruleset, and (when
#     --harden-ssh) prior /etc/ssh/sshd_config.d/00-secure-home-hardening.conf into
#     a protected rollback dir with a self-contained `restore-remote-access.sh`,
#     arms the 120s rollback timer STRICTLY BEFORE mutating remote-access files
#     (failing closed if arming fails), and triggers automatic rollback +
#     `provenance.incomplete.json` on ERR/INT/TERM interruption.
#   - Verifies disabled/masked service state (`is-active`, `is-enabled`, and port
#     111 closed for rpcbind) before reporting success — failing closed if any
#     target service remains active.
#   - NEVER starts containers, NEVER writes/reads secrets, NEVER installs Home Assistant.
#   - Retains Bluetooth & Avahi by default; never disables ModemManager, printing
#     (cups), desktop (lightdm), or autologin unless explicitly opted in.
#
# Governed by deploy/AGENTS.md, docs/operations/pi-deployment-baseline.md, and
# docs/operations/pi-recovery-and-reproducibility.md.

set -euo pipefail

PREPARE_HOST_CHANGED_TRACK_FILE=""
PREPARE_HOST_PLAN_REMOTE_FILE=""

cleanup_temp_files() {
  local rc=$?
  if [ -n "${PREPARE_HOST_CHANGED_TRACK_FILE:-}" ]; then
    rm -f -- "$PREPARE_HOST_CHANGED_TRACK_FILE" || true
    PREPARE_HOST_CHANGED_TRACK_FILE=""
  fi
  if [ -n "${PREPARE_HOST_PLAN_REMOTE_FILE:-}" ]; then
    rm -f -- "$PREPARE_HOST_PLAN_REMOTE_FILE" || true
    PREPARE_HOST_PLAN_REMOTE_FILE=""
  fi
  return "$rc"
}

log_info() { printf '  [INFO]    %s\n' "$1"; }
log_warn() { printf '  [WARN]    %s\n' "$1"; }
log_err()  { printf '  [ERROR]   %s\n' "$1" >&2; }

# ---------------------------------------------------------------------------
# Strict rooted path safety guard (rejects symlinked ancestors & root escapes)
# ---------------------------------------------------------------------------

assert_safe_rooted_path() {
  local root_canonical="$1"
  local abs_target="$2"

  if [ -z "$root_canonical" ] || [ ! -d "$root_canonical" ]; then
    log_err "Invalid or missing canonical root directory: '${root_canonical}'"
    return 1
  fi
  if [ -z "$abs_target" ] || [[ "$abs_target" != /* ]]; then
    log_err "Target path must be absolute: '${abs_target}'"
    return 1
  fi

  local rel="${abs_target#/}"
  local -a raw_segs=()
  local -a clean_segs=()
  local IFS='/'
  read -r -a raw_segs <<< "$rel"
  local seg
  for seg in "${raw_segs[@]}"; do
    [ -n "$seg" ] || continue
    if [ "$seg" = "." ]; then
      continue
    fi
    if [ "$seg" = ".." ]; then
      log_err "Refusing parent-traversal component '..' in rooted path: ${abs_target}"
      return 1
    fi
    clean_segs+=("$seg")
  done

  local cur="$root_canonical"
  local count="${#clean_segs[@]}"
  local idx=0
  while [ "$idx" -lt "$count" ]; do
    seg="${clean_segs[$idx]}"
    if [ "$cur" = "/" ]; then
      cur="/${seg}"
    else
      cur="${cur}/${seg}"
    fi
    if [ -L "$cur" ]; then
      if [ "$idx" -eq $((count - 1)) ]; then
        log_err "Refusing to operate on symlink target at ${abs_target} (${cur})"
      else
        log_err "Refusing to traverse symlinked ancestor '${cur}' for ${abs_target}"
      fi
      return 1
    fi
    idx=$((idx + 1))
  done

  if [ "$root_canonical" != "/" ]; then
    local resolved=""
    if command -v realpath >/dev/null 2>&1; then
      resolved="$(realpath -m -- "$cur")"
    else
      resolved="$(python3 -c 'import sys; from pathlib import Path; print(Path(sys.argv[1]).resolve(strict=False))' "$cur")"
    fi
    case "$resolved" in
      "$root_canonical"|"$root_canonical"/*) ;;
      *)
        log_err "Refusing path escaping root '${root_canonical}': ${abs_target} (resolved=${resolved})"
        return 1
        ;;
    esac
  fi
  return 0
}

# ---------------------------------------------------------------------------
# Post-disable service & rollback-timer helpers (unit-testable via sourcing)
# ---------------------------------------------------------------------------

disarm_remote_rollback_timer() {
  local systemctl_cmd="${SYSTEMCTL_BIN:-systemctl}"
  if command -v "$systemctl_cmd" >/dev/null 2>&1; then
    "$systemctl_cmd" stop secure-home-remote-rollback.timer 2>/dev/null || true
    "$systemctl_cmd" reset-failed secure-home-remote-rollback.service secure-home-remote-rollback.timer 2>/dev/null || true
  fi
}

handle_post_disable_verification_failure() {
  local target_root="$1"
  local staging_mode="$2"
  local rollback_dir="${3:-}"
  local rollback_script="${4:-}"
  local rollback_timer_armed="${5:-0}"

  if [ "$rollback_timer_armed" -eq 1 ]; then
    log_warn "Disarming secure-home-remote-rollback.timer after post-disable service verification failure."
    disarm_remote_rollback_timer
  fi

  if [ -n "$rollback_script" ] && [ -x "$rollback_script" ]; then
    log_warn "Executing immediate table-scoped remote-access rollback after service verification failure: ${rollback_script}"
    local rb_rc=0
    "$rollback_script" || rb_rc=$?
    write_incomplete_provenance_marker "$target_root" "$staging_mode" "service_disable_verification_failed" "$rollback_dir" "$rb_rc"
  else
    write_incomplete_provenance_marker "$target_root" "$staging_mode" "service_disable_verification_failed" "none" "0" "FAILED_INCOMPLETE"
  fi
}

disable_and_verify_unit() {
  local unit="$1"
  local systemctl_cmd="${SYSTEMCTL_BIN:-systemctl}"
  local ss_cmd="${SS_BIN:-ss}"

  if ! command -v "$systemctl_cmd" >/dev/null 2>&1; then
    log_err "systemctl command not available: ${systemctl_cmd}"
    return 1
  fi

  local present=0
  if "$systemctl_cmd" list-unit-files "$unit" --no-legend 2>/dev/null | grep -q .; then
    present=1
  elif "$systemctl_cmd" is-active --quiet "$unit" 2>/dev/null; then
    present=1
  fi

  if [ "$present" -eq 0 ]; then
    log_info "Unit absent (already clean): ${unit}"
    return 0
  fi

  "$systemctl_cmd" disable --now "$unit" || true
  "$systemctl_cmd" mask "$unit" || return 1

  local active_state enabled_state
  active_state="$("$systemctl_cmd" is-active "$unit" 2>/dev/null || true)"
  case "$active_state" in
    active|activating|reloading)
      log_err "Post-disable verification FAILED: ${unit} is still '${active_state}'"
      return 1
      ;;
  esac

  enabled_state="$("$systemctl_cmd" is-enabled "$unit" 2>/dev/null || true)"
  case "$enabled_state" in
    masked|masked-runtime|not-found)
      ;;
    *)
      log_err "Post-disable verification FAILED: ${unit} enabled state is '${enabled_state:-unknown}' (expected masked)"
      return 1
      ;;
  esac

  log_info "Disabled, masked, and verified inactive: ${unit} (active=${active_state:-inactive}, enabled=${enabled_state})"
  return 0
}

verify_port_111_closed() {
  local ss_cmd="${SS_BIN:-ss}"
  if command -v "$ss_cmd" >/dev/null 2>&1; then
    if "$ss_cmd" -tuln 2>/dev/null | grep -qE '[:.]111[[:space:]]'; then
      log_err "Post-disable verification FAILED: port 111 (rpcbind) is still listening after masking rpcbind.socket and rpcbind.service"
      return 1
    fi
  fi
  return 0
}

# ---------------------------------------------------------------------------
# Persistent remote-access rollback snapshot & script generator
# ---------------------------------------------------------------------------

create_remote_access_rollback_snapshot() {
  local target_root="$1"
  local staging_mode="$2"
  local harden_ssh="$3"

  local root_canonical="/"
  if [ "$staging_mode" -eq 1 ]; then
    if [ -z "$target_root" ] || [ ! -d "$target_root" ]; then
      log_err "Invalid staging target_root for rollback snapshot: '${target_root}'"
      return 1
    fi
    root_canonical="$(cd "$target_root" && pwd -P)"
  fi

  local ts rollback_rel rollback_base rollback_dir
  ts="$(date -u +%Y%m%dT%H%M%SZ)"
  rollback_rel="/var/lib/secure-home/rollback/${ts}-$$"

  # Reject symlinked ancestors or targets BEFORE creating any rollback directory or reading configs.
  assert_safe_rooted_path "$root_canonical" "/var/lib/secure-home/rollback" || return 1
  assert_safe_rooted_path "$root_canonical" "$rollback_rel" || return 1
  assert_safe_rooted_path "$root_canonical" "/var/lib/secure-home/rollback/LATEST" || return 1
  assert_safe_rooted_path "$root_canonical" "/etc/nftables.conf" || return 1
  assert_safe_rooted_path "$root_canonical" "/opt/secure-home/provenance.json" || return 1
  if [ "$harden_ssh" -eq 1 ]; then
    assert_safe_rooted_path "$root_canonical" "/etc/ssh/sshd_config.d/00-secure-home-hardening.conf" || return 1
  fi

  if [ "$staging_mode" -eq 1 ]; then
    rollback_base="${root_canonical}/var/lib/secure-home/rollback"
    rollback_dir="${root_canonical}${rollback_rel}"
  else
    rollback_base="/var/lib/secure-home/rollback"
    rollback_dir="${rollback_rel}"
  fi
  mkdir -p "$rollback_base"
  chmod 0700 "$rollback_base"
  mkdir -p "$rollback_dir"
  chmod 0700 "$rollback_dir"

  local nft_path sshd_path prov_path
  if [ "$staging_mode" -eq 1 ]; then
    nft_path="${root_canonical}/etc/nftables.conf"
    sshd_path="${root_canonical}/etc/ssh/sshd_config.d/00-secure-home-hardening.conf"
    prov_path="${root_canonical}/opt/secure-home/provenance.json"
  else
    nft_path="/etc/nftables.conf"
    sshd_path="/etc/ssh/sshd_config.d/00-secure-home-hardening.conf"
    prov_path="/opt/secure-home/provenance.json"
  fi

  # Snapshot prior persistent /etc/nftables.conf
  if [ -f "$nft_path" ] && [ ! -L "$nft_path" ]; then
    cp -p "$nft_path" "${rollback_dir}/nftables.conf.orig"
    stat -c '%04a' "$nft_path" > "${rollback_dir}/nftables.conf.mode"
  else
    : > "${rollback_dir}/nftables.conf.absent"
  fi

  # Snapshot prior /opt/secure-home/provenance.json so a rolled-back phase or stage
  # transition never leaves stale ha_firewall_phase/stage metadata for repeat --apply.
  if [ -f "$prov_path" ] && [ ! -L "$prov_path" ]; then
    cp -p "$prov_path" "${rollback_dir}/provenance.json.orig"
    stat -c '%04a' "$prov_path" > "${rollback_dir}/provenance.json.mode"
  else
    : > "${rollback_dir}/provenance.json.absent"
  fi

  # Snapshot prior live nftables.service state, full kernel ruleset (forensics),
  # and exact prior `table inet secure_home_host` definition (or verified absence).
  # Never assume absence if `nft` inspection fails unexpectedly!
  local systemctl_cmd="${SYSTEMCTL_BIN:-systemctl}"
  local nft_cmd="${NFT_BIN:-nft}"
  if [ "$staging_mode" -eq 0 ] || [ "${SECURE_HOME_TEST_SNAPSHOT_NFT_STATE:-0}" = "1" ]; then
    if command -v "$systemctl_cmd" >/dev/null 2>&1; then
      if "$systemctl_cmd" is-active --quiet nftables.service 2>/dev/null; then
        : > "${rollback_dir}/nftables.service.was_active"
      fi
      if "$systemctl_cmd" is-enabled --quiet nftables.service 2>/dev/null; then
        : > "${rollback_dir}/nftables.service.was_enabled"
      fi
    fi
    if command -v "$nft_cmd" >/dev/null 2>&1; then
      if "$nft_cmd" list ruleset > "${rollback_dir}/nftables.ruleset.orig" 2>/dev/null; then
        chmod 0600 "${rollback_dir}/nftables.ruleset.orig"
      else
        rm -f "${rollback_dir}/nftables.ruleset.orig"
      fi

      local tbl_tmp="${rollback_dir}/.prior-table.tmp"
      local tbl_err="${rollback_dir}/.prior-table.err"
      local tbl_rc=0
      "$nft_cmd" list table inet secure_home_host > "$tbl_tmp" 2> "$tbl_err" || tbl_rc=$?
      if [ "$tbl_rc" -eq 0 ]; then
        if [ -s "$tbl_tmp" ] && grep -qE '^[[:space:]]*table[[:space:]]+inet[[:space:]]+secure_home_host\b' "$tbl_tmp"; then
          mv -f "$tbl_tmp" "${rollback_dir}/prior-secure-home-table.nft"
          chmod 0600 "${rollback_dir}/prior-secure-home-table.nft"
          : > "${rollback_dir}/prior-secure-home-table.existed"
        else
          rm -f "$tbl_tmp"
          printf 'nft list table inet secure_home_host exited 0 without a valid table definition\n' \
            > "${rollback_dir}/prior-secure-home-table.inspect_error"
          chmod 0600 "${rollback_dir}/prior-secure-home-table.inspect_error"
        fi
        rm -f "$tbl_err"
      else
        rm -f "$tbl_tmp"
        local tables_tmp="${rollback_dir}/.prior-tables.tmp"
        local tables_err="${rollback_dir}/.prior-tables.err"
        local tables_rc=0
        "$nft_cmd" list tables > "$tables_tmp" 2> "$tables_err" || tables_rc=$?
        if [ "$tables_rc" -eq 0 ]; then
          if grep -qxE 'table[[:space:]]+inet[[:space:]]+secure_home_host' "$tables_tmp"; then
            {
              printf 'nft list table inet secure_home_host failed (rc=%s) while table was listed in nft list tables: ' "$tbl_rc"
              cat "$tbl_err"
            } > "${rollback_dir}/prior-secure-home-table.inspect_error"
            chmod 0600 "${rollback_dir}/prior-secure-home-table.inspect_error"
          else
            : > "${rollback_dir}/prior-secure-home-table.absent"
          fi
        else
          {
            printf 'nft inspection failed (list table rc=%s, list tables rc=%s): ' "$tbl_rc" "$tables_rc"
            cat "$tables_err" "$tbl_err"
          } > "${rollback_dir}/prior-secure-home-table.inspect_error"
          chmod 0600 "${rollback_dir}/prior-secure-home-table.inspect_error"
        fi
        rm -f "$tbl_err" "$tables_tmp" "$tables_err"
      fi
      if [ -f "${rollback_dir}/prior-secure-home-table.inspect_error" ] && [ "$staging_mode" -eq 0 ]; then
        log_err "Refusing to mutate live firewall: prior nftables state inspection failed ($(tr '\n' ' ' < "${rollback_dir}/prior-secure-home-table.inspect_error"))"
        return 1
      fi
    fi
  fi

  # Snapshot prior sshd drop-in when --harden-ssh is opted in
  if [ "$harden_ssh" -eq 1 ]; then
    if [ -f "$sshd_path" ] && [ ! -L "$sshd_path" ]; then
      cp -p "$sshd_path" "${rollback_dir}/sshd-00-secure-home-hardening.conf.orig"
      stat -c '%04a' "$sshd_path" > "${rollback_dir}/sshd-00-secure-home-hardening.conf.mode"
    else
      : > "${rollback_dir}/sshd-00-secure-home-hardening.conf.absent"
    fi
  fi

  local restore_script="${rollback_dir}/restore-remote-access.sh"
  python3 - "$restore_script" "$rollback_dir" "$root_canonical" "$rollback_rel" "$staging_mode" "$harden_ssh" <<'PY'
import os
import shlex
import sys
from pathlib import Path

script_path = Path(sys.argv[1])
rollback_dir = sys.argv[2]
root_canonical = sys.argv[3]
rollback_rel = sys.argv[4]
staging_mode = sys.argv[5]
harden_ssh = sys.argv[6]

content = f"""#!/usr/bin/env bash
# Auto-generated self-contained remote-access rollback script.
# Restores exact prior persistent /etc/nftables.conf and (when opted in)
# prior /etc/ssh/sshd_config.d/00-secure-home-hardening.conf, reloads live
# daemons when not in staging mode, and records rollback-status.json.
set -euo pipefail

ROLLBACK_DIR={shlex.quote(rollback_dir)}
ROOT_CANONICAL={shlex.quote(root_canonical)}
ROLLBACK_REL={shlex.quote(rollback_rel)}
STAGING_MODE={shlex.quote(staging_mode)}
HARDEN_SSH={shlex.quote(harden_ssh)}

assert_safe_rooted_path() {{
  local root_c="$1"
  local abs_target="$2"
  if [ -z "$root_c" ] || [ ! -d "$root_c" ]; then
    printf '  [ERROR]   Invalid root directory for rollback: %s\\n' "$root_c" >&2
    return 1
  fi
  if [ -z "$abs_target" ] || [[ "$abs_target" != /* ]]; then
    printf '  [ERROR]   Target path must be absolute: %s\\n' "$abs_target" >&2
    return 1
  fi
  local rel="${{abs_target#/}}"
  local -a raw_segs=()
  local -a clean_segs=()
  local IFS='/'
  read -r -a raw_segs <<< "$rel"
  local seg
  for seg in "${{raw_segs[@]}}"; do
    [ -n "$seg" ] || continue
    [ "$seg" = "." ] && continue
    if [ "$seg" = ".." ]; then
      printf '  [ERROR]   Refusing parent traversal in rollback path: %s\\n' "$abs_target" >&2
      return 1
    fi
    clean_segs+=("$seg")
  done
  local cur="$root_c"
  local count="${{#clean_segs[@]}}"
  local idx=0
  while [ "$idx" -lt "$count" ]; do
    seg="${{clean_segs[$idx]}}"
    if [ "$cur" = "/" ]; then
      cur="/${{seg}}"
    else
      cur="${{cur}}/${{seg}}"
    fi
    if [ -L "$cur" ]; then
      if [ "$idx" -eq $((count - 1)) ]; then
        printf '  [ERROR]   Refusing rollback on symlink target at %s (%s)\\n' "$abs_target" "$cur" >&2
      else
        printf '  [ERROR]   Refusing rollback through symlinked ancestor %s for %s\\n' "$cur" "$abs_target" >&2
      fi
      return 1
    fi
    idx=$((idx + 1))
  done
  if [ "$root_c" != "/" ]; then
    local resolved=""
    if command -v realpath >/dev/null 2>&1; then
      resolved="$(realpath -m -- "$cur")"
    else
      resolved="$(python3 -c 'import sys; from pathlib import Path; print(Path(sys.argv[1]).resolve(strict=False))' "$cur")"
    fi
    case "$resolved" in
      "$root_c"|"$root_c"/*) ;;
      *)
        printf '  [ERROR]   Refusing rollback path escaping root %s: %s (resolved=%s)\\n' "$root_c" "$abs_target" "$resolved" >&2
        return 1
        ;;
    esac
  fi
  return 0
}}

if [ "$STAGING_MODE" = "1" ]; then
  NFT_PATH="${{ROOT_CANONICAL}}/etc/nftables.conf"
  SSHD_PATH="${{ROOT_CANONICAL}}/etc/ssh/sshd_config.d/00-secure-home-hardening.conf"
  PROV_PATH="${{ROOT_CANONICAL}}/opt/secure-home/provenance.json"
else
  NFT_PATH="/etc/nftables.conf"
  SSHD_PATH="/etc/ssh/sshd_config.d/00-secure-home-hardening.conf"
  PROV_PATH="/opt/secure-home/provenance.json"
fi

# Verify rollback directory and every target path have zero symlinked ancestors before any write.
assert_safe_rooted_path "$ROOT_CANONICAL" "${{ROLLBACK_REL}}/rollback-status.json"
assert_safe_rooted_path "$ROOT_CANONICAL" "/etc/nftables.conf"
assert_safe_rooted_path "$ROOT_CANONICAL" "/opt/secure-home/provenance.json"
if [ "$HARDEN_SSH" = "1" ]; then
  assert_safe_rooted_path "$ROOT_CANONICAL" "/etc/ssh/sshd_config.d/00-secure-home-hardening.conf"
fi

nft_action="untouched"
sshd_action="untouched"
sshd_live_action="not_applicable"
prov_action="untouched"
nft_live_action="skipped_staging"
nft_verified=0
nft_warning=""
overall_rc=0
ERRORS=()

record_error() {{
  local msg="$1"
  ERRORS+=("$msg")
  overall_rc=1
  printf '  [ERROR]   %s\\n' "$msg" >&2
}}

# 1. Restore persistent /etc/nftables.conf
#    Note: /etc/systemd/system/nftables.service.d/10-secure-home-table-scoped.conf
#    is intentionally left in place on rollback so Debian's default
#    ExecStop=/usr/sbin/nft flush ruleset is never re-exposed.
if [ -f "${{ROLLBACK_DIR}}/nftables.conf.orig" ]; then
  if mkdir -p "$(dirname "$NFT_PATH")"; then
    tmp_nft=""
    if tmp_nft="$(mktemp "$(dirname "$NFT_PATH")/.nft-restore.XXXXXX")"; then
      orig_mode="$(cat "${{ROLLBACK_DIR}}/nftables.conf.mode" 2>/dev/null || echo 0640)"
      if cp "${{ROLLBACK_DIR}}/nftables.conf.orig" "$tmp_nft" \
         && chmod "$orig_mode" "$tmp_nft" \
         && mv -f "$tmp_nft" "$NFT_PATH"; then
        nft_action="restored_original"
      else
        rm -f "$tmp_nft"
        nft_action="failed"
        record_error "Failed to restore persistent ${{NFT_PATH}} from rollback snapshot"
      fi
    else
      nft_action="failed"
      record_error "Failed to create temporary file to restore ${{NFT_PATH}}"
    fi
  else
    nft_action="failed"
    record_error "Failed to create parent directory for ${{NFT_PATH}}"
  fi
elif [ -f "${{ROLLBACK_DIR}}/nftables.conf.absent" ]; then
  if rm -f "$NFT_PATH"; then
    nft_action="removed_new"
  else
    nft_action="failed"
    record_error "Failed to remove newly created ${{NFT_PATH}}"
  fi
fi

# 2. Restore and verify live nftables kernel state (live host only; or unit-test harness)
#    CRITICAL SAFETY INVARIANTS:
#    - NEVER call `systemctl stop nftables.service` or `systemctl disable --now nftables.service`:
#      Debian's default nftables.service ExecStop runs `/usr/sbin/nft flush ruleset`, which
#      wipes Docker (ip filter/nat, ip6 filter) and Tailscale (inet tailscale) tables!
#    - NEVER silently swallow nftables validation, load, delete, or verification failures!
#    - Preserve Docker, Tailscale, and unrelated firewall tables at all times.
NFT_CMD="${{NFT_BIN:-nft}}"
SYSTEMCTL_CMD="${{SYSTEMCTL_BIN:-systemctl}}"
SSHD_CMD="${{SSHD_BIN:-sshd}}"

verify_secure_home_table_absent() {{
  local list_out="" list_err="" list_rc=0
  local err_f=""
  err_f="$(mktemp "${{ROLLBACK_DIR}}/.nft-verify.XXXXXX")"
  list_out="$("$NFT_CMD" list tables 2>"$err_f")" || list_rc=$?
  list_err="$(tr '\\n' ' ' < "$err_f" | sed -e 's/[[:space:]]\\+/ /g' -e 's/^ //;s/ $//')"
  rm -f "$err_f"
  if [ "$list_rc" -ne 0 ]; then
    record_error "Post-rollback verification 'nft list tables' failed (rc=${{list_rc}}): ${{list_err:-unknown error}}"
    return 1
  fi
  if printf '%s\\n' "$list_out" | grep -qxE 'table[[:space:]]+inet[[:space:]]+secure_home_host'; then
    record_error "Post-rollback verification failed: table inet secure_home_host is still present in live kernel"
    return 1
  fi
  return 0
}}

delete_secure_home_table_if_present() {{
  local list_out="" list_err="" list_rc=0
  local err_f=""
  err_f="$(mktemp "${{ROLLBACK_DIR}}/.nft-list.XXXXXX")"
  list_out="$("$NFT_CMD" list tables 2>"$err_f")" || list_rc=$?
  list_err="$(tr '\\n' ' ' < "$err_f" | sed -e 's/[[:space:]]\\+/ /g' -e 's/^ //;s/ $//')"
  rm -f "$err_f"
  if [ "$list_rc" -ne 0 ]; then
    record_error "Live nftables inspection 'nft list tables' failed before delete (rc=${{list_rc}}): ${{list_err:-unknown error}}"
    return 1
  fi
  if printf '%s\\n' "$list_out" | grep -qxE 'table[[:space:]]+inet[[:space:]]+secure_home_host'; then
    local del_rc=0 del_err=""
    err_f="$(mktemp "${{ROLLBACK_DIR}}/.nft-del.XXXXXX")"
    "$NFT_CMD" delete table inet secure_home_host 2>"$err_f" || del_rc=$?
    del_err="$(tr '\\n' ' ' < "$err_f" | sed -e 's/[[:space:]]\\+/ /g' -e 's/^ //;s/ $//')"
    rm -f "$err_f"
    if [ "$del_rc" -ne 0 ]; then
      record_error "Failed to delete live table inet secure_home_host (rc=${{del_rc}}): ${{del_err:-unknown error}}"
      return 1
    fi
  fi
  return 0
}}

if [ "$STAGING_MODE" = "0" ] || [ "${{SECURE_HOME_TEST_RUN_LIVE_NFT_RESTORE:-0}}" = "1" ]; then
  if ! command -v "$NFT_CMD" >/dev/null 2>&1; then
    nft_live_action="failed_nft_unavailable"
    nft_verified=0
    record_error "nft binary '${{NFT_CMD}}' is unavailable; cannot restore or verify live kernel firewall state"
  elif [ -f "${{ROLLBACK_DIR}}/prior-secure-home-table.inspect_error" ]; then
    inspect_msg="$(tr '\\n' ' ' < "${{ROLLBACK_DIR}}/prior-secure-home-table.inspect_error" | sed -e 's/[[:space:]]\\+/ /g' -e 's/^ //;s/ $//')"
    nft_live_action="failed_unknown_prior_state"
    nft_verified=0
    record_error "Prior live table inet secure_home_host state could not be snapshotted before apply (${{inspect_msg}}); refusing to report restored"
  elif [ -f "${{ROLLBACK_DIR}}/prior-secure-home-table.existed" ]; then
    # Case 1: Prior managed `table inet secure_home_host` existed -> atomic table-scoped restore + live verification
    prior_tbl="${{ROLLBACK_DIR}}/prior-secure-home-table.nft"
    if [ ! -s "$prior_tbl" ]; then
      nft_live_action="failed_prior_secure_home_table_restore"
      nft_verified=0
      record_error "Prior table marker existed, but ${{prior_tbl}} is missing or empty"
    else
      snap_unsafe=""
      snap_rc=0
      snap_err_f="$(mktemp "${{ROLLBACK_DIR}}/.snap-inspect.XXXXXX")"
      snap_unsafe="$(python3 - "$prior_tbl" 2>"$snap_err_f" <<'PY_SNAP_SAFE'
import re, sys
from pathlib import Path

def sanitize_nft_lines(raw_text: str) -> list[str]:
    collapsed = re.sub(r"\\\\\\r?\\n", " ", raw_text)
    cleaned: list[str] = []
    for raw in collapsed.splitlines():
        out: list[str] = []
        in_quote = False
        esc = False
        for ch in raw:
            if in_quote:
                if esc:
                    esc = False
                elif ch == "\\\\":
                    esc = True
                elif ch == '"':
                    in_quote = False
                    out.append('"')
                continue
            if ch == "#":
                break
            if ch == '"':
                in_quote = True
                out.append('"')
                continue
            out.append(ch)
        line = "".join(out).strip()
        if line:
            cleaned.append(line)
    return cleaned

try:
    raw_text = Path(sys.argv[1]).read_text(encoding="utf-8", errors="replace")
except OSError as exc:
    print(f"cannot read snapshot: {{exc}}", file=sys.stderr)
    sys.exit(2)

for line in sanitize_nft_lines(raw_text):
    if re.search(r"\\bflush\\s+ruleset\\b", line):
        print("flush_ruleset")
        sys.exit(0)
    if re.search(r"(?:^|;)\\s*include\\b", line):
        print("include_directive")
        sys.exit(0)
sys.exit(0)
PY_SNAP_SAFE
)" || snap_rc=$?
      snap_err_msg="$(tr '\\n' ' ' < "$snap_err_f" | sed -e 's/[[:space:]]\\+/ /g' -e 's/^ //;s/ $//')"
      rm -f "$snap_err_f"
      if [ "$snap_rc" -ne 0 ]; then
        nft_live_action="failed_prior_secure_home_table_restore"
        nft_verified=0
        record_error "Failed to inspect prior-secure-home-table.nft (rc=${{snap_rc}}): ${{snap_err_msg:-unknown error}}"
      elif [ -n "$snap_unsafe" ]; then
        nft_live_action="failed_prior_secure_home_table_restore"
        nft_verified=0
        record_error "Refusing unsafe prior-secure-home-table.nft containing ${{snap_unsafe}}"
      else
        bundle_f="$(mktemp "${{ROLLBACK_DIR}}/.restore-table.XXXXXX")"
        chmod 0600 "$bundle_f"
        {{
          printf 'table inet secure_home_host\\n'
          printf 'delete table inet secure_home_host\\n'
          cat "$prior_tbl"
        }} > "$bundle_f"
        err_f="$(mktemp "${{ROLLBACK_DIR}}/.nft-err.XXXXXX")"
        chk_rc=0
        "$NFT_CMD" -c -f "$bundle_f" 2>"$err_f" || chk_rc=$?
        if [ "$chk_rc" -ne 0 ]; then
          chk_err="$(tr '\\n' ' ' < "$err_f" | sed -e 's/[[:space:]]\\+/ /g' -e 's/^ //;s/ $//')"
          nft_live_action="failed_prior_secure_home_table_restore"
          nft_verified=0
          record_error "Atomic restore validation 'nft -c -f' failed for prior table inet secure_home_host (rc=${{chk_rc}}): ${{chk_err:-unknown error}}"
        else
          load_rc=0
          "$NFT_CMD" -f "$bundle_f" 2>"$err_f" || load_rc=$?
          if [ "$load_rc" -ne 0 ]; then
            load_err="$(tr '\\n' ' ' < "$err_f" | sed -e 's/[[:space:]]\\+/ /g' -e 's/^ //;s/ $//')"
            nft_live_action="failed_prior_secure_home_table_restore"
            nft_verified=0
            record_error "Atomic restore load 'nft -f' failed for prior table inet secure_home_host (rc=${{load_rc}}): ${{load_err:-unknown error}}"
          else
            live_out_f="$(mktemp "${{ROLLBACK_DIR}}/.nft-post.XXXXXX")"
            post_rc=0
            "$NFT_CMD" list table inet secure_home_host > "$live_out_f" 2>"$err_f" || post_rc=$?
            if [ "$post_rc" -ne 0 ]; then
              post_err="$(tr '\\n' ' ' < "$err_f" | sed -e 's/[[:space:]]\\+/ /g' -e 's/^ //;s/ $//')"
              nft_live_action="failed_prior_secure_home_table_restore"
              nft_verified=0
              record_error "Post-restore verification 'nft list table inet secure_home_host' failed (rc=${{post_rc}}): ${{post_err:-unknown error}}"
            else
              cmp_rc=0
              python3 - "$prior_tbl" "$live_out_f" <<'PY_CMP_TBL' || cmp_rc=$?
import re, sys
from pathlib import Path

def norm(p: str) -> str:
    txt = Path(p).read_text(encoding="utf-8", errors="replace")
    txt = re.sub(r"\\bcounter\\s+packets\\s+\\d+\\s+bytes\\s+\\d+\\b", "counter", txt)
    lines = [ln.rstrip() for ln in txt.splitlines() if ln.strip()]
    return "\\n".join(lines)

expected = norm(sys.argv[1])
actual = norm(sys.argv[2])
if not actual or actual != expected:
    sys.exit(1)
PY_CMP_TBL
              if [ "$cmp_rc" -ne 0 ]; then
                nft_live_action="failed_prior_secure_home_table_restore"
                nft_verified=0
                record_error "Post-restore live table inet secure_home_host does not match prior snapshot ${{prior_tbl}}"
              else
                nft_live_action="restored_prior_secure_home_table"
                nft_verified=1
              fi
            fi
            rm -f "$live_out_f"
          fi
        fi
        rm -f "$bundle_f" "$err_f"
      fi
    fi
  elif [ -f "${{ROLLBACK_DIR}}/nftables.service.was_active" ] && [ "$nft_action" = "restored_original" ] && [ -s "$NFT_PATH" ]; then
    # Case 2: No prior table snapshot; prior /etc/nftables.conf existed and nftables.service was active
    del_ok=1
    if ! delete_secure_home_table_if_present; then
      del_ok=0
      nft_live_action="failed_delete_secure_home_table"
      nft_verified=0
    fi
    inspect_rc=0
    inspect_out=""
    inspect_err_f="$(mktemp "${{ROLLBACK_DIR}}/.nft-inspect.XXXXXX")"
    inspect_out="$(python3 - "$NFT_PATH" 2>"$inspect_err_f" <<'PY_FLUSH'
import re, sys
from pathlib import Path

def sanitize_nft_lines(raw_text: str) -> list[str]:
    # Collapse backslash continuations, blank quoted string contents (quote-aware),
    # and strip `# ...` comments strictly outside double quotes so `#` inside a
    # comment string can NEVER hide `; flush ruleset` or `; include ...`.
    collapsed = re.sub(r"\\\\\\r?\\n", " ", raw_text)
    cleaned: list[str] = []
    for raw in collapsed.splitlines():
        out: list[str] = []
        in_quote = False
        esc = False
        for ch in raw:
            if in_quote:
                if esc:
                    esc = False
                elif ch == "\\\\":
                    esc = True
                elif ch == '"':
                    in_quote = False
                    out.append('"')
                continue
            if ch == "#":
                break
            if ch == '"':
                in_quote = True
                out.append('"')
                continue
            out.append(ch)
        line = "".join(out).strip()
        if line:
            cleaned.append(line)
    return cleaned

try:
    raw_text = Path(sys.argv[1]).read_text(encoding="utf-8", errors="replace")
except OSError as exc:
    print(f"cannot read {{sys.argv[1]}}: {{exc}}", file=sys.stderr)
    sys.exit(2)

reason = ""
declares_secure_home = False
for line in sanitize_nft_lines(raw_text):
    if re.search(r"\\btable\\s+inet\\s+secure_home_host\\b", line):
        declares_secure_home = True
    if not reason and re.search(r"\\bflush\\s+ruleset\\b", line):
        reason = "flush_ruleset"
    elif not reason and re.search(r"(?:^|;)\\s*include\\b", line):
        reason = "include_directive"
print(f"{{reason}}|{{'1' if declares_secure_home else '0'}}")
PY_FLUSH
)" || inspect_rc=$?
    inspect_err_msg="$(tr '\\n' ' ' < "$inspect_err_f" | sed -e 's/[[:space:]]\\+/ /g' -e 's/^ //;s/ $//')"
    rm -f "$inspect_err_f"
    if [ "$inspect_rc" -ne 0 ]; then
      nft_live_action="failed_prior_active_ruleset_reload"
      nft_verified=0
      record_error "Failed to inspect restored ${{NFT_PATH}} before live reload (rc=${{inspect_rc}}): ${{inspect_err_msg:-unknown error}}"
      unsafe_reload_reason=""
      prior_declares_sh="0"
      del_ok=0
    else
      unsafe_reload_reason="${{inspect_out%%|*}}"
      prior_declares_sh="${{inspect_out#*|}}"
    fi
    if [ "$inspect_rc" -ne 0 ]; then
      :
    elif [ -n "$unsafe_reload_reason" ]; then
      nft_live_action="skipped_global_flush_reload"
      if [ "$unsafe_reload_reason" = "include_directive" ]; then
        nft_warning="Prior /etc/nftables.conf contains an 'include' directive that could transitively execute global 'flush ruleset'; skipped 'nft -f' reload to preserve Docker/Tailscale tables and deleted only inet secure_home_host."
      else
        nft_warning="Prior /etc/nftables.conf contains global 'flush ruleset'; skipped 'nft -f' reload to preserve Docker/Tailscale tables and deleted only inet secure_home_host."
      fi
      printf '  [WARN]    %s\\n' "$nft_warning" >&2
      if [ "$del_ok" -eq 1 ]; then
        if verify_secure_home_table_absent; then
          if [ -f "${{ROLLBACK_DIR}}/prior-secure-home-table.absent" ] && [ "$prior_declares_sh" = "0" ]; then
            nft_verified=1
          else
            nft_verified=0
            record_error "Prior /etc/nftables.conf could not be safely reloaded due to ${{unsafe_reload_reason}} and prior managed table state could not be confirmed absent"
          fi
        else
          nft_verified=0
        fi
      fi
    elif [ "$del_ok" -eq 1 ]; then
      err_f="$(mktemp "${{ROLLBACK_DIR}}/.nft-err.XXXXXX")"
      chk_rc=0
      "$NFT_CMD" -c -f "$NFT_PATH" 2>"$err_f" || chk_rc=$?
      if [ "$chk_rc" -ne 0 ]; then
        chk_err="$(tr '\\n' ' ' < "$err_f" | sed -e 's/[[:space:]]\\+/ /g' -e 's/^ //;s/ $//')"
        nft_live_action="failed_prior_active_ruleset_reload"
        nft_verified=0
        record_error "Prior ruleset validation 'nft -c -f ${{NFT_PATH}}' failed (rc=${{chk_rc}}): ${{chk_err:-unknown error}}"
      else
        load_rc=0
        "$NFT_CMD" -f "$NFT_PATH" 2>"$err_f" || load_rc=$?
        if [ "$load_rc" -ne 0 ]; then
          load_err="$(tr '\\n' ' ' < "$err_f" | sed -e 's/[[:space:]]\\+/ /g' -e 's/^ //;s/ $//')"
          nft_live_action="failed_prior_active_ruleset_reload"
          nft_verified=0
          record_error "Prior ruleset reload 'nft -f ${{NFT_PATH}}' failed (rc=${{load_rc}}): ${{load_err:-unknown error}}"
        else
          post_tables_out="" post_tables_rc=0
          post_tables_out="$("$NFT_CMD" list tables 2>"$err_f")" || post_tables_rc=$?
          if [ "$post_tables_rc" -ne 0 ]; then
            post_err="$(tr '\\n' ' ' < "$err_f" | sed -e 's/[[:space:]]\\+/ /g' -e 's/^ //;s/ $//')"
            nft_live_action="failed_prior_active_ruleset_reload"
            nft_verified=0
            record_error "Post-reload verification 'nft list tables' failed (rc=${{post_tables_rc}}): ${{post_err:-unknown error}}"
          else
            verify_rc=0
            verify_msg="$(python3 - "$NFT_PATH" "$post_tables_out" "$prior_declares_sh" <<'PY_VERIFY_RELOAD'
import re, sys
from pathlib import Path

def sanitize_nft_lines(raw_text: str) -> list[str]:
    collapsed = re.sub(r"\\\\\\r?\\n", " ", raw_text)
    cleaned: list[str] = []
    for raw in collapsed.splitlines():
        out: list[str] = []
        in_quote = False
        esc = False
        for ch in raw:
            if in_quote:
                if esc:
                    esc = False
                elif ch == "\\\\":
                    esc = True
                elif ch == '"':
                    in_quote = False
                    out.append('"')
                continue
            if ch == "#":
                break
            if ch == '"':
                in_quote = True
                out.append('"')
                continue
            out.append(ch)
        line = "".join(out).strip()
        if line:
            cleaned.append(line)
    return cleaned

try:
    conf_text = Path(sys.argv[1]).read_text(encoding="utf-8", errors="replace")
except OSError as exc:
    print(f"cannot read {{sys.argv[1]}}: {{exc}}")
    sys.exit(1)

live_tables = {{ln.strip() for ln in sys.argv[2].splitlines() if ln.strip()}}
prior_declares_sh = sys.argv[3] == "1"
expected_tables = set()
known_families = {{"ip", "ip6", "inet", "arp", "bridge", "netdev"}}
for line in sanitize_nft_lines(conf_text):
    for stmt in line.split(";"):
        stmt = stmt.strip()
        if not stmt:
            continue
        m = re.match(r"^(?:add\\s+)?table\\s+([A-Za-z0-9_-]+)(?:\\s+([A-Za-z0-9_-]+))?", stmt)
        if m:
            t1, t2 = m.group(1), m.group(2)
            if t1 in known_families and t2:
                expected_tables.add(f"table {{t1}} {{t2}}")
            elif t1 not in known_families:
                expected_tables.add(f"table ip {{t1}}")
missing = sorted(expected_tables - live_tables)
if missing:
    print("missing expected prior table(s): " + ", ".join(missing))
    sys.exit(1)
if not prior_declares_sh and "table inet secure_home_host" in live_tables:
    print("table inet secure_home_host still present after reload")
    sys.exit(1)
PY_VERIFY_RELOAD
)" || verify_rc=$?
            if [ "$verify_rc" -ne 0 ]; then
              nft_live_action="failed_prior_active_ruleset_reload"
              nft_verified=0
              record_error "Post-reload verification failed: ${{verify_msg:-table state mismatch}}"
            else
              nft_live_action="reloaded_prior_active_ruleset"
              nft_verified=1
            fi
          fi
        fi
      fi
      rm -f "$err_f"
    fi
  else
    # Case 3: Previously absent managed table or nftables.service was inactive -> delete ONLY inet secure_home_host and verify absent
    if delete_secure_home_table_if_present && verify_secure_home_table_absent; then
      nft_live_action="deleted_secure_home_table_only"
      nft_verified=1
    else
      nft_live_action="failed_delete_secure_home_table"
      nft_verified=0
    fi
  fi

  # Restore disabled unit state whenever nftables.service was not previously enabled
  # (including prior active-but-disabled hosts), strictly WITHOUT `--now` or `stop`.
  if command -v "$SYSTEMCTL_CMD" >/dev/null 2>&1; then
    if [ ! -f "${{ROLLBACK_DIR}}/nftables.service.was_enabled" ]; then
      dis_err_f="$(mktemp "${{ROLLBACK_DIR}}/.sc-err.XXXXXX")"
      dis_rc=0
      "$SYSTEMCTL_CMD" disable nftables.service 2>"$dis_err_f" || dis_rc=$?
      if [ "$dis_rc" -ne 0 ]; then
        dis_err="$(tr '\\n' ' ' < "$dis_err_f" | sed -e 's/[[:space:]]\\+/ /g' -e 's/^ //;s/ $//')"
        record_error "Failed to restore disabled state of nftables.service (rc=${{dis_rc}}): ${{dis_err:-unknown error}}"
      fi
      rm -f "$dis_err_f"
    fi
  fi
fi

# 3. Restore persistent /etc/ssh/sshd_config.d/00-secure-home-hardening.conf (if --harden-ssh)
if [ "$HARDEN_SSH" = "1" ]; then
  if [ -f "${{ROLLBACK_DIR}}/sshd-00-secure-home-hardening.conf.orig" ]; then
    if mkdir -p "$(dirname "$SSHD_PATH")"; then
      tmp_ssh=""
      if tmp_ssh="$(mktemp "$(dirname "$SSHD_PATH")/.sshd-restore.XXXXXX")"; then
        orig_ssh_mode="$(cat "${{ROLLBACK_DIR}}/sshd-00-secure-home-hardening.conf.mode" 2>/dev/null || echo 0644)"
        if cp "${{ROLLBACK_DIR}}/sshd-00-secure-home-hardening.conf.orig" "$tmp_ssh" \
           && chmod "$orig_ssh_mode" "$tmp_ssh" \
           && mv -f "$tmp_ssh" "$SSHD_PATH"; then
          sshd_action="restored_original"
        else
          rm -f "$tmp_ssh"
          sshd_action="failed"
          record_error "Failed to restore ${{SSHD_PATH}} from rollback snapshot"
        fi
      else
        sshd_action="failed"
        record_error "Failed to create temporary file to restore ${{SSHD_PATH}}"
      fi
    else
      sshd_action="failed"
      record_error "Failed to create parent directory for ${{SSHD_PATH}}"
    fi
  elif [ -f "${{ROLLBACK_DIR}}/sshd-00-secure-home-hardening.conf.absent" ]; then
    if rm -f "$SSHD_PATH"; then
      sshd_action="removed_new"
    else
      sshd_action="failed"
      record_error "Failed to remove newly created ${{SSHD_PATH}}"
    fi
  fi
  if [ "$STAGING_MODE" = "0" ] || [ "${{SECURE_HOME_TEST_RUN_LIVE_SSH_RESTORE:-0}}" = "1" ]; then
    if [ "$sshd_action" != "failed" ]; then
      if command -v "$SSHD_CMD" >/dev/null 2>&1; then
        ssh_err_f="$(mktemp "${{ROLLBACK_DIR}}/.sshd-err.XXXXXX")"
        sshd_t_rc=0
        "$SSHD_CMD" -t 2>"$ssh_err_f" || sshd_t_rc=$?
        if [ "$sshd_t_rc" -ne 0 ]; then
          ssh_err="$(tr '\\n' ' ' < "$ssh_err_f" | sed -e 's/[[:space:]]\\+/ /g' -e 's/^ //;s/ $//')"
          sshd_live_action="failed_validation"
          record_error "Restored SSH configuration failed 'sshd -t' (rc=${{sshd_t_rc}}): ${{ssh_err:-unknown error}}"
        else
          if "$SYSTEMCTL_CMD" reload ssh 2>"$ssh_err_f" || "$SYSTEMCTL_CMD" reload sshd 2>>"$ssh_err_f"; then
            sshd_live_action="reloaded"
          else
            ssh_err="$(tr '\\n' ' ' < "$ssh_err_f" | sed -e 's/[[:space:]]\\+/ /g' -e 's/^ //;s/ $//')"
            sshd_live_action="failed_reload"
            record_error "Failed to reload ssh/sshd after rollback: ${{ssh_err:-unknown error}}"
          fi
        fi
        rm -f "$ssh_err_f"
      else
        sshd_live_action="failed_validation"
        record_error "sshd binary '${{SSHD_CMD}}' unavailable; cannot validate or reload restored SSH config"
      fi
    else
      sshd_live_action="failed_restore"
    fi
  else
    sshd_live_action="skipped_staging"
  fi
fi

# 4. Restore prior /opt/secure-home/provenance.json so a rolled-back apply never
#    leaves stale stage / ha_firewall_phase metadata behind for repeat --apply.
if [ -f "${{ROLLBACK_DIR}}/provenance.json.orig" ]; then
  if mkdir -p "$(dirname "$PROV_PATH")"; then
    tmp_prov=""
    if tmp_prov="$(mktemp "$(dirname "$PROV_PATH")/.prov-restore.XXXXXX")"; then
      orig_prov_mode="$(cat "${{ROLLBACK_DIR}}/provenance.json.mode" 2>/dev/null || echo 0644)"
      if cp "${{ROLLBACK_DIR}}/provenance.json.orig" "$tmp_prov" \
         && chmod "$orig_prov_mode" "$tmp_prov" \
         && mv -f "$tmp_prov" "$PROV_PATH"; then
        prov_action="restored_original"
      else
        rm -f "$tmp_prov"
        prov_action="failed"
        record_error "Failed to restore ${{PROV_PATH}} from rollback snapshot"
      fi
    else
      prov_action="failed"
      record_error "Failed to create temporary file to restore ${{PROV_PATH}}"
    fi
  else
    prov_action="failed"
    record_error "Failed to create parent directory for ${{PROV_PATH}}"
  fi
elif [ -f "${{ROLLBACK_DIR}}/provenance.json.absent" ]; then
  if rm -f "$PROV_PATH"; then
    prov_action="removed_new"
  else
    prov_action="failed"
    record_error "Failed to remove newly created ${{PROV_PATH}}"
  fi
fi

restored_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
python3 - "${{ROLLBACK_DIR}}/rollback-status.json" "$restored_at" "$STAGING_MODE" "$nft_action" "$nft_live_action" "$nft_verified" "$sshd_action" "$sshd_live_action" "$nft_warning" "$prov_action" "$overall_rc" "${{ERRORS[@]+"${{ERRORS[@]}}"}}" <<'PY_STATUS'
import json, os, sys
from pathlib import Path

out_path = Path(sys.argv[1])
restored_at = sys.argv[2]
staging_mode = sys.argv[3] == "1"
nft_action = sys.argv[4]
nft_live_action = sys.argv[5]
nft_verified = sys.argv[6] == "1"
sshd_action = sys.argv[7]
sshd_live_action = sys.argv[8]
nft_warning = sys.argv[9]
prov_action = sys.argv[10]
exit_code = int(sys.argv[11])
errors = list(sys.argv[12:])

restored = exit_code == 0 and len(errors) == 0
any_restored = (
    nft_action in ("restored_original", "removed_new")
    or sshd_action in ("restored_original", "removed_new")
    or prov_action in ("restored_original", "removed_new")
    or nft_verified
)
if restored:
    outcome = "restored"
elif any_restored:
    outcome = "partial"
else:
    outcome = "failed"

payload = {{
    "restored": restored,
    "outcome": outcome,
    "restored_at_utc": restored_at,
    "staging_mode": staging_mode,
    "nftables_action": nft_action,
    "nftables_live_action": nft_live_action,
    "nftables_verified": nft_verified,
    "sshd_action": sshd_action,
    "sshd_live_action": sshd_live_action,
    "provenance_action": prov_action,
    "errors": errors,
    "exit_code": 0 if restored else (exit_code if exit_code != 0 else 1),
}}
if nft_warning:
    payload["nftables_warning"] = nft_warning
out_path.write_text(json.dumps(payload, indent=2) + "\\n", encoding="utf-8")
os.chmod(out_path, 0o644)
PY_STATUS

exit "$overall_rc"
"""

script_path.write_text(content, encoding="utf-8")
os.chmod(script_path, 0o700)
PY

  if [ -L "${rollback_base}/LATEST" ]; then
    log_err "Refusing symlink at ${rollback_base}/LATEST"
    return 1
  fi
  printf '%s\n' "$rollback_dir" > "${rollback_base}/LATEST"
  chmod 0644 "${rollback_base}/LATEST"
  printf '%s' "$rollback_dir"
}

write_incomplete_provenance_marker() {
  local target_root="$1"
  local staging_mode="$2"
  local reason="$3"
  local rollback_dir="$4"
  local rollback_rc="$5"
  local explicit_status="${6:-}"

  local root_canonical="/"
  if [ "$staging_mode" -eq 1 ]; then
    if [ -z "$target_root" ] || [ ! -d "$target_root" ]; then
      log_err "Invalid staging target_root for incomplete provenance marker: '${target_root}'"
      return 1
    fi
    root_canonical="$(cd "$target_root" && pwd -P)"
  fi

  assert_safe_rooted_path "$root_canonical" "/opt/secure-home/provenance.incomplete.json" || return 1

  local marker_path
  if [ "$staging_mode" -eq 1 ]; then
    marker_path="${root_canonical}/opt/secure-home/provenance.incomplete.json"
  else
    marker_path="/opt/secure-home/provenance.incomplete.json"
  fi
  mkdir -p "$(dirname "$marker_path")"
  python3 - "$marker_path" "$reason" "$rollback_dir" "$rollback_rc" "$staging_mode" "$explicit_status" <<'PY'
import datetime, json, os, sys
from pathlib import Path

path = Path(sys.argv[1])
if path.is_symlink():
    sys.exit(1)
rollback_dir = sys.argv[3]
rollback_rc = int(sys.argv[4])
explicit_status = sys.argv[6]
if explicit_status:
    status = explicit_status
elif rollback_dir in ("", "none"):
    status = "FAILED_INCOMPLETE"
elif rollback_rc == 0:
    status = "FAILED_ROLLED_BACK"
else:
    status = "FAILED_ROLLBACK_ERROR"

payload = {
    "schema_version": "1.0.0",
    "status": status,
    "reason": sys.argv[2],
    "rollback_dir": rollback_dir,
    "rollback_exit_code": rollback_rc,
    "staging_mode": sys.argv[5] == "1",
    "failed_at_utc": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
}
path.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
os.chmod(path, 0o644)
PY
}

# ---------------------------------------------------------------------------
# Main CLI entry point
# ---------------------------------------------------------------------------

main() {
  set -o errtrace
  local script_dir repo_root manifest_path
  script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  repo_root="$(cd "${script_dir}/../.." && pwd)"
  manifest_path="${repo_root}/deploy/pi/host-baseline.manifest.json"

  local mode=""
  local target_root="/"
  local lan_subnet=""
  local lan_iface=""
  local tailscale_iface=""
  local ha_firewall_phase=""
  local stage=""
  local confirm_provenance_recovery=0
  local memory_cgroup_only=0
  local operator_user=""
  local override_uid=""
  local override_gid=""
  local harden_ssh=0
  local confirm_ssh_pubkey_verified=0
  local enable_memory_cgroup=0
  local disable_modem_manager=0
  local disable_bluetooth=0
  local disable_desktop=0
  local disable_printing=0
  local disable_autologin=0
  local no_nft_rollback=0

  usage() {
    cat <<'EOF'
Usage: bash deploy/pi/prepare-host.sh (--check | --apply) [options]

Required mode (choose exactly one):
  --check, --dry-run              Preview planned actions and run preflights without writing
  --apply                         Apply host baseline idempotently to --root

Standalone boot preparation (Finding A):
  --memory-cgroup-only, --phase boot
                                  Standalone FAT32-safe boot-prep mode: ONLY validates and updates
                                  /boot/firmware/cmdline.txt with cgroup_enable=memory cgroup_memory=1
                                  (no --lan-subnet required; touches zero users, firewall, or Stage B files)

Host baseline & scoping options:
  --root <dir>                    Target root directory (default: /; non-/ enables offline staging mode)
  --manifest <path>               Override host-baseline.manifest.json path
  --stage <stage-a|full>          Provisioning scope: 'stage-a' skips Stage B secure-home user,
                                  openfga/audit-buffer dirs, tmpfiles, and /run/secure-home/secrets mount
                                  (default: preserves recorded stage in provenance.json, else 'full')
  --lan-subnet <cidr>             Canonical IPv4 CIDR for /etc/nftables.conf LAN_SUBNET (required on live /; rejects RFC 5737)
  --lan-iface <iface>             Wired LAN interface name for /etc/nftables.conf (default: recorded or eth0; verified present before apply)
  --tailscale-iface <iface>       Tailscale interface name for /etc/nftables.conf (default: recorded or tailscale0)
  --ha-firewall-phase <none|phase1|phase2>
                                  Managed Home Assistant firewall policy rendered into /etc/nftables.conf:
                                    none   - default-deny baseline with zero HA ports (default on fresh host)
                                    phase1 - Stage A onboarding lock-down (drops non-loopback 8123/tcp)
                                    phase2 - Stage A steady-state (LAN/Tailscale 8123/tcp + LAN 5353/1900/udp)
                                  (default: preserves recorded phase in provenance.json on repeat --apply)
  --confirm-provenance-recovery   Explicitly recover from damaged/corrupt/incomplete provenance.json or
                                  provenance.incomplete.json; REQUIRES explicit --stage and
                                  --ha-firewall-phase (never guesses 'full' during recovery)
  --uid <num>                     Override numeric secure-home UID (1..65534) for Stage B tmpfs mount unit
  --gid <num>                     Override numeric secure-home GID (1..65534) for Stage B tmpfs mount unit
  --enable-memory-cgroup          Idempotently append cgroup_enable=memory cgroup_memory=1 to cmdline.txt

Optional / deferred SSH hardening (DISABLED by default to preserve SSH/sudo/tmux):
  --harden-ssh                    Opt-in to install /etc/ssh/sshd_config.d/00-secure-home-hardening.conf
  --confirm-ssh-pubkey-verified   REQUIRED with --harden-ssh: attests workstation verified
                                  `ssh -o PubkeyAuthentication=yes -o PasswordAuthentication=no <host> true`
  --operator-user <user>          Operator account verified for ~/.ssh/authorized_keys (required with --harden-ssh)

Optional / owner-gated service controls (Bluetooth & Avahi retained by default):
  --disable-modem-manager         Opt-in: disable/mask ModemManager.service after confirming zero dependencies
  --disable-printing, --disable-cups
                                  Opt-in: disable/mask cups*.service/socket after confirming zero printing dependencies
  --disable-desktop               Opt-in: disable/mask lightdm.service + set multi-user.target (headless with recovery)
  --disable-autologin             Opt-in: remove console/display autologin drop-ins during authorized preparation
  --disable-bluetooth             Owner-gated opt-in: disable/mask bluetooth.service (NOT recommended if HA uses Bluetooth)
  --no-nft-rollback               Skip 120s systemd-run remote-access rollback timer (local console only)
  -h, --help                      Show this help text
EOF
  }

  while [ "$#" -gt 0 ]; do
    case "$1" in
      --check|--dry-run)
        if [ -n "$mode" ] && [ "$mode" != "check" ]; then
          printf 'Cannot combine --check and --apply\n' >&2
          exit 2
        fi
        mode="check"
        shift
        ;;
      --apply)
        if [ -n "$mode" ] && [ "$mode" != "apply" ]; then
          printf 'Cannot combine --check and --apply\n' >&2
          exit 2
        fi
        mode="apply"
        shift
        ;;
      --root)
        [ "$#" -ge 2 ] || { printf 'Missing argument for --root\n' >&2; exit 2; }
        target_root="$2"
        shift 2
        ;;
      --manifest)
        [ "$#" -ge 2 ] || { printf 'Missing argument for --manifest\n' >&2; exit 2; }
        manifest_path="$2"
        shift 2
        ;;
      --operator-user)
        [ "$#" -ge 2 ] || { printf 'Missing argument for --operator-user\n' >&2; exit 2; }
        operator_user="$2"
        shift 2
        ;;
      --lan-subnet)
        [ "$#" -ge 2 ] || { printf 'Missing argument for --lan-subnet\n' >&2; exit 2; }
        lan_subnet="$2"
        shift 2
        ;;
      --lan-iface)
        [ "$#" -ge 2 ] || { printf 'Missing argument for --lan-iface\n' >&2; exit 2; }
        lan_iface="$2"
        shift 2
        ;;
      --tailscale-iface)
        [ "$#" -ge 2 ] || { printf 'Missing argument for --tailscale-iface\n' >&2; exit 2; }
        tailscale_iface="$2"
        shift 2
        ;;
      --ha-firewall-phase)
        [ "$#" -ge 2 ] || { printf 'Missing argument for --ha-firewall-phase\n' >&2; exit 2; }
        ha_firewall_phase="$2"
        shift 2
        ;;
      --stage)
        [ "$#" -ge 2 ] || { printf 'Missing argument for --stage\n' >&2; exit 2; }
        stage="$2"
        shift 2
        ;;
      --confirm-provenance-recovery)
        confirm_provenance_recovery=1
        shift
        ;;
      --memory-cgroup-only)
        memory_cgroup_only=1
        shift
        ;;
      --phase)
        [ "$#" -ge 2 ] || { printf 'Missing argument for --phase\n' >&2; exit 2; }
        if [ "$2" != "boot" ]; then
          printf 'Invalid --phase value %s (only --phase boot is supported; use --ha-firewall-phase for HA firewall phases)\n' "$2" >&2
          exit 2
        fi
        memory_cgroup_only=1
        shift 2
        ;;
      --uid)
        [ "$#" -ge 2 ] || { printf 'Missing argument for --uid\n' >&2; exit 2; }
        override_uid="$2"
        shift 2
        ;;
      --gid)
        [ "$#" -ge 2 ] || { printf 'Missing argument for --gid\n' >&2; exit 2; }
        override_gid="$2"
        shift 2
        ;;
      --harden-ssh)
        harden_ssh=1
        shift
        ;;
      --confirm-ssh-pubkey-verified)
        confirm_ssh_pubkey_verified=1
        shift
        ;;
      --enable-memory-cgroup)
        enable_memory_cgroup=1
        shift
        ;;
      --disable-modem-manager)
        disable_modem_manager=1
        shift
        ;;
      --disable-bluetooth)
        disable_bluetooth=1
        shift
        ;;
      --disable-desktop)
        disable_desktop=1
        shift
        ;;
      --disable-printing|--disable-cups)
        disable_printing=1
        shift
        ;;
      --disable-autologin)
        disable_autologin=1
        shift
        ;;
      --no-nft-rollback)
        no_nft_rollback=1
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

  if [ -z "$mode" ]; then
    printf 'Refusing to run without an explicit mode: pass --check (dry-run) or --apply.\n' >&2
    usage >&2
    exit 2
  fi

  if ! command -v python3 >/dev/null 2>&1; then
    printf 'python3 is required to run prepare-host.sh\n' >&2
    exit 2
  fi

  if [ ! -f "$manifest_path" ]; then
    printf 'Baseline manifest not found: %s\n' "$manifest_path" >&2
    exit 2
  fi

  # Normalize TARGET_ROOT (canonicalize symlinks/slashes so /// or /tmp/.. resolve cleanly).
  if [ -z "$target_root" ] || [ ! -d "$target_root" ]; then
    printf 'Target --root directory does not exist: %s\n' "$target_root" >&2
    exit 2
  fi
  target_root="$(cd "$target_root" && pwd -P)"

  local staging_mode=0
  if [ "$target_root" != "/" ]; then
    staging_mode=1
  fi

  # -------------------------------------------------------------------------
  # Preflight 1: Live root privilege check
  # -------------------------------------------------------------------------

  if [ "$staging_mode" -eq 0 ] && [ "$mode" = "apply" ] && [ "$(id -u)" -ne 0 ]; then
    log_err "Live --apply against / requires root privileges (run with sudo)."
    exit 1
  fi

  # -------------------------------------------------------------------------
  # Standalone Boot-Prep Mode (--memory-cgroup-only / --phase boot)
  # ONLY validates and updates /boot/firmware/cmdline.txt (FAT32/vfat-safe).
  # Zero --lan-subnet, zero user/firewall/systemd/docker/Stage-B side effects!
  # -------------------------------------------------------------------------

  if [ "$memory_cgroup_only" -eq 1 ]; then
    if [ "$harden_ssh" -eq 1 ] || [ -n "$ha_firewall_phase" ] || [ -n "$stage" ] \
       || [ "$confirm_provenance_recovery" -eq 1 ] \
       || [ -n "$lan_subnet" ] || [ -n "$lan_iface" ] || [ -n "$tailscale_iface" ] \
       || [ -n "$override_uid" ] || [ -n "$override_gid" ] \
       || [ "$disable_modem_manager" -eq 1 ] || [ "$disable_bluetooth" -eq 1 ] \
       || [ "$disable_desktop" -eq 1 ] || [ "$disable_printing" -eq 1 ] \
       || [ "$disable_autologin" -eq 1 ]; then
      log_err "--memory-cgroup-only cannot be combined with host, firewall, SSH, Stage B, or service-control flags."
      exit 2
    fi

    printf '== prepare-host.sh (mode=%s, staging=%s, boot_only=1) ==\n' "$mode" "$staging_mode"
    if [ "$staging_mode" -eq 1 ]; then
      log_info "OFFLINE STAGING MODE: root=${target_root} (standalone boot-prep; zero live host side effects)"
    fi

    python3 - "$manifest_path" "$target_root" "$mode" "$staging_mode" <<'PY'
import errno
import json
import os
import sys
import tempfile
from pathlib import Path

manifest_path = Path(sys.argv[1])
target_root = Path(sys.argv[2])
is_apply = sys.argv[3] == "apply"
is_staging = sys.argv[4] == "1"

manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
root_canonical = Path("/") if not is_staging else target_root.resolve(strict=True)

def assert_safe_rooted_path(abs_target: str) -> Path:
    if not abs_target or not abs_target.startswith("/"):
        print(f"  [ERROR]   Target path must be absolute: {abs_target!r}", file=sys.stderr)
        sys.exit(1)
    raw_parts = [p for p in abs_target.lstrip("/").split("/") if p and p != "."]
    if any(p == ".." for p in raw_parts):
        print(f"  [ERROR]   Refusing parent-traversal component '..' in {abs_target}", file=sys.stderr)
        sys.exit(1)
    cur = root_canonical
    for idx, seg in enumerate(raw_parts):
        cur = cur / seg
        if cur.is_symlink():
            if idx == len(raw_parts) - 1:
                print(
                    f"  [ERROR]   Refusing to operate on symlink target at {abs_target} ({cur})",
                    file=sys.stderr,
                )
            else:
                print(
                    f"  [ERROR]   Refusing to traverse symlinked ancestor '{cur}' for {abs_target}",
                    file=sys.stderr,
                )
            sys.exit(1)
    if is_staging:
        resolved = cur.resolve(strict=False)
        if resolved != root_canonical and root_canonical not in resolved.parents:
            print(
                f"  [ERROR]   Refusing path escaping staging root '{root_canonical}': {abs_target} (resolved={resolved})",
                file=sys.stderr,
            )
            sys.exit(1)
    return cur

def write_file_vfat_safe(target: Path, payload: bytes, orig_mode: int | None) -> None:
    fd, tmp_name = tempfile.mkstemp(prefix=".cmdline.", dir=str(target.parent))
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())
        if orig_mode is not None:
            try:
                os.chmod(tmp_name, orig_mode)
            except OSError as exc:
                if exc.errno not in (errno.EPERM, errno.ENOTSUP, errno.EOPNOTSUPP, errno.EINVAL):
                    raise
        os.replace(tmp_name, target)
    except Exception:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
        raise

cmdline_rel = manifest["kernel_requirements"]["cmdline_path"]
req_params = manifest["kernel_requirements"]["required_cmdline_params"]
cmdline_path = assert_safe_rooted_path(cmdline_rel)
backup_path = assert_safe_rooted_path(f"{cmdline_rel}.bak")

if not cmdline_path.is_file():
    print(f"  [ERROR]   Required boot cmdline file not found: {cmdline_rel}", file=sys.stderr)
    sys.exit(1)

orig_bytes = cmdline_path.read_bytes()
raw_text = orig_bytes.decode("utf-8")
non_empty_lines = [ln.strip() for ln in raw_text.splitlines() if ln.strip()]
if not non_empty_lines:
    print(f"  [ERROR]   Refusing to modify empty kernel cmdline file: {cmdline_rel}", file=sys.stderr)
    sys.exit(1)
if len(non_empty_lines) > 1:
    print(
        f"  [ERROR]   Refusing multi-line kernel cmdline file ({len(non_empty_lines)} non-empty lines): {cmdline_rel}",
        file=sys.stderr,
    )
    sys.exit(1)

tokens = non_empty_lines[0].split()
missing_params = [p for p in req_params if p not in tokens]

if not missing_params:
    print(f"  [UNCHANGED] kernel cmdline already includes {' '.join(req_params)}")
    print("  [INFO]      Verify active controller: grep -qw memory /sys/fs/cgroup/cgroup.controllers")
    sys.exit(0)

new_cmdline_bytes = (" ".join(tokens + missing_params) + "\n").encode("utf-8")
if not is_apply:
    print(f"  [PLAN]      append {' '.join(missing_params)} to {cmdline_rel} (FAT32-safe single-line update; REBOOT REQUIRED)")
    print("  [INFO]      Dry-run complete (--check --memory-cgroup-only). Zero files written.")
    sys.exit(0)

# FAT32/vfat-safe plain content backup (NO shutil.copy2 / copystat / chmod metadata failure)
if not backup_path.exists():
    with open(backup_path, "wb") as bak_handle:
        bak_handle.write(orig_bytes)
        bak_handle.flush()
        os.fsync(bak_handle.fileno())
    print(f"  [BACKUP]    plain content backup saved to {cmdline_rel}.bak")

orig_mode = os.stat(cmdline_path).st_mode & 0o7777
write_file_vfat_safe(cmdline_path, new_cmdline_bytes, orig_mode)
print(f"  [UPDATED]   kernel cmdline updated with {' '.join(missing_params)} (REBOOT REQUIRED)")
print("  [INFO]      Next steps: reboot the Pi ('sudo systemctl reboot'), then verify:")
print("              grep -qw memory /sys/fs/cgroup/cgroup.controllers")
print("              docker info --format '{{.MemoryLimit}}'")
PY
    exit 0
  fi

  # -------------------------------------------------------------------------
  # Validate explicit CLI --stage / --ha-firewall-phase / recovery intent and
  # classify existing provenance state strictly BEFORE mutating anything!
  #
  # Refuses (exit 2, ZERO host mutation) on damaged, corrupt, invalid, or
  # incomplete provenance rather than silently falling back to stage=full!
  # -------------------------------------------------------------------------

  local explicit_stage="$stage"
  local explicit_ha_phase="$ha_firewall_phase"

  if [ -n "$explicit_stage" ]; then
    case "$explicit_stage" in
      stage-a|full) ;;
      *)
        log_err "Invalid --stage value '${explicit_stage}' (expected 'stage-a' or 'full')."
        exit 2
        ;;
    esac
  fi

  if [ -n "$explicit_ha_phase" ]; then
    case "$explicit_ha_phase" in
      none|phase1|phase2) ;;
      *)
        log_err "Invalid --ha-firewall-phase value '${explicit_ha_phase}' (expected 'none', 'phase1', or 'phase2')."
        exit 2
        ;;
    esac
  fi

  if [ "$confirm_provenance_recovery" -eq 1 ]; then
    if [ -z "$explicit_stage" ] || [ -z "$explicit_ha_phase" ]; then
      log_err "PROVENANCE_RECOVERY_INCOMPLETE_ARGS: --confirm-provenance-recovery requires BOTH explicit --stage <stage-a|full> AND explicit --ha-firewall-phase <none|phase1|phase2> (refusing to guess defaults during recovery)."
      exit 2
    fi
  fi

  assert_safe_rooted_path "$target_root" "/opt/secure-home/provenance.json" || exit 1
  assert_safe_rooted_path "$target_root" "/opt/secure-home/provenance.incomplete.json" || exit 1

  local existing_prov_path existing_inc_path
  if [ "$staging_mode" -eq 1 ]; then
    existing_prov_path="${target_root}/opt/secure-home/provenance.json"
    existing_inc_path="${target_root}/opt/secure-home/provenance.incomplete.json"
  else
    existing_prov_path="/opt/secure-home/provenance.json"
    existing_inc_path="/opt/secure-home/provenance.incomplete.json"
  fi

  local prov_classification=""
  prov_classification="$(python3 - "$existing_prov_path" "$existing_inc_path" <<'PY'
import json
import os
import re
import sys
from pathlib import Path

prov_path = Path(sys.argv[1])
inc_path = Path(sys.argv[2])

prov_exists = os.path.lexists(prov_path)
inc_exists = os.path.lexists(inc_path)

if not prov_exists and not inc_exists:
    print("CLEAN_FRESH|||||")
    sys.exit(0)

issues: list[tuple[str, str]] = []
if inc_exists:
    issues.append(("INCOMPLETE_PROVENANCE", "/opt/secure-home/provenance.incomplete.json exists from an interrupted or rolled-back run"))

obj = None
if prov_exists:
    if not prov_path.is_file():
        issues.append(("DAMAGED_PROVENANCE", "/opt/secure-home/provenance.json is not a regular file"))
    else:
        try:
            raw = prov_path.read_text(encoding="utf-8")
        except OSError as exc:
            issues.append(("DAMAGED_PROVENANCE", f"/opt/secure-home/provenance.json unreadable: {exc}"))
        else:
            if not raw.strip():
                issues.append(("DAMAGED_PROVENANCE", "/opt/secure-home/provenance.json is empty"))
            else:
                try:
                    parsed = json.loads(raw)
                except json.JSONDecodeError as exc:
                    issues.append(("DAMAGED_PROVENANCE", f"/opt/secure-home/provenance.json is invalid JSON: {exc}"))
                else:
                    if not isinstance(parsed, dict):
                        issues.append(("DAMAGED_PROVENANCE", "/opt/secure-home/provenance.json root must be a JSON object"))
                    else:
                        obj = parsed

if obj is None:
    if not issues:
        issues.append(("DAMAGED_PROVENANCE", "incomplete provenance state without valid provenance.json"))
    detail = "; ".join(f"{c}: {m}" for c, m in issues).replace("\n", " ").replace("|", "/")
    print(f"DAMAGED|||||{detail}")
    sys.exit(0)

iface_re = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.:-]{0,14}$")

if obj.get("schema_version") != "1.0.0":
    issues.append(("DAMAGED_PROVENANCE", f"invalid or missing schema_version={obj.get('schema_version')!r}"))
if obj.get("status") not in (None, "COMPLETE"):
    issues.append(("DAMAGED_PROVENANCE", f"non-complete provenance status={obj.get('status')!r}"))
if not isinstance(obj.get("manifest_sha256"), str) or not obj["manifest_sha256"].strip():
    issues.append(("DAMAGED_PROVENANCE", "missing or invalid manifest_sha256"))

files = obj.get("files")
if not isinstance(files, list) or not files or not all(isinstance(x, dict) and isinstance(x.get("id"), str) for x in files):
    issues.append(("DAMAGED_PROVENANCE", "missing or invalid files list in provenance.json"))

has_stage = "stage" in obj
has_ha_phase = "ha_firewall_phase" in obj

stage_val = ""
ha_phase_val = ""
lan_val = ""
ts_val = ""

if has_stage:
    raw_st = obj["stage"]
    if isinstance(raw_st, str) and raw_st in ("stage-a", "full"):
        stage_val = raw_st
    else:
        issues.append(("INVALID_STAGE", f"invalid recorded stage={raw_st!r} (expected 'stage-a' or 'full')"))

if has_ha_phase:
    raw_hp = obj["ha_firewall_phase"]
    if isinstance(raw_hp, str) and raw_hp in ("none", "phase1", "phase2"):
        ha_phase_val = raw_hp
    else:
        issues.append(("INVALID_HA_FIREWALL_PHASE", f"invalid recorded ha_firewall_phase={raw_hp!r} (expected 'none', 'phase1', or 'phase2')"))

if has_stage != has_ha_phase:
    issues.append(("DAMAGED_PROVENANCE", "partial provenance schema (only one of 'stage' or 'ha_firewall_phase' is present)"))

if "lan_iface" in obj:
    raw_li = obj["lan_iface"]
    if isinstance(raw_li, str) and raw_li != "lo" and iface_re.fullmatch(raw_li):
        lan_val = raw_li
    else:
        issues.append(("INVALID_PROVENANCE_INTERFACE", f"invalid recorded lan_iface={raw_li!r}"))

if "tailscale_iface" in obj:
    raw_ti = obj["tailscale_iface"]
    if isinstance(raw_ti, str) and raw_ti != "lo" and iface_re.fullmatch(raw_ti):
        ts_val = raw_ti
    else:
        issues.append(("INVALID_PROVENANCE_INTERFACE", f"invalid recorded tailscale_iface={raw_ti!r}"))

if lan_val and ts_val and lan_val == ts_val:
    issues.append(("INVALID_PROVENANCE_INTERFACE", f"recorded lan_iface and tailscale_iface are identical ({lan_val!r})"))

if isinstance(files, list):
    for item in files:
        if isinstance(item, dict) and item.get("id") == "nftables-home-pi" and "ha_firewall_phase" in item:
            f_hp = item["ha_firewall_phase"]
            if not isinstance(f_hp, str) or f_hp not in ("none", "phase1", "phase2"):
                issues.append(("INVALID_HA_FIREWALL_PHASE", f"invalid nftables-home-pi ha_firewall_phase={f_hp!r}"))
            elif ha_phase_val and f_hp != ha_phase_val:
                issues.append(("INVALID_HA_FIREWALL_PHASE", f"conflicting top-level ({ha_phase_val}) vs nftables-home-pi ({f_hp}) ha_firewall_phase"))

if issues:
    detail = "; ".join(f"{c}: {m}" for c, m in issues).replace("\n", " ").replace("|", "/")
    print(f"DAMAGED|||||{detail}")
    sys.exit(0)

if has_stage and has_ha_phase:
    print(f"VALID_CURRENT|{stage_val}|{ha_phase_val}|{lan_val}|{ts_val}|")
    sys.exit(0)

# Supported legacy pre-PR-#193 provenance.json (neither stage nor ha_firewall_phase key exists)
applied_at = obj.get("applied_at_utc") or obj.get("generated_at_utc")
if not isinstance(applied_at, str) or not applied_at.strip():
    print("DAMAGED|||||DAMAGED_PROVENANCE: legacy provenance.json missing applied_at_utc")
    sys.exit(0)

file_ids = {item["id"] for item in files}
if {"tmpfiles-secure-home", "systemd-secrets-mount"}.issubset(file_ids):
    print(f"VALID_LEGACY_FULL|full|none|{lan_val}|{ts_val}|")
else:
    print(f"AMBIGUOUS_LEGACY|||{lan_val}|{ts_val}|legacy provenance.json lacks stage/ha_firewall_phase and does not include Stage B entries")
PY
)"

  local prov_state="" prev_stage="" prev_ha_phase="" prev_lan_iface="" prev_ts_iface="" prov_detail=""
  IFS='|' read -r prov_state prev_stage prev_ha_phase prev_lan_iface prev_ts_iface prov_detail <<< "$prov_classification"

  case "$prov_state" in
    CLEAN_FRESH)
      if [ -z "$stage" ]; then
        stage="full"
      fi
      if [ -z "$ha_firewall_phase" ]; then
        ha_firewall_phase="none"
      fi
      ;;
    VALID_CURRENT)
      if [ -z "$stage" ]; then
        stage="$prev_stage"
        log_info "Preserving recorded stage='${stage}' from /opt/secure-home/provenance.json"
      fi
      if [ -z "$ha_firewall_phase" ]; then
        ha_firewall_phase="$prev_ha_phase"
        log_info "Preserving recorded ha_firewall_phase='${ha_firewall_phase}' from /opt/secure-home/provenance.json"
      fi
      if [ -z "$lan_iface" ] && [ -n "$prev_lan_iface" ]; then
        lan_iface="$prev_lan_iface"
      fi
      if [ -z "$tailscale_iface" ] && [ -n "$prev_ts_iface" ]; then
        tailscale_iface="$prev_ts_iface"
      fi
      ;;
    VALID_LEGACY_FULL)
      log_info "Recognized supported legacy pre-stage provenance.json (Stage B entries present -> stage='full', ha_firewall_phase='none')."
      if [ -z "$stage" ]; then
        stage="$prev_stage"
      fi
      if [ -z "$ha_firewall_phase" ]; then
        ha_firewall_phase="$prev_ha_phase"
      fi
      if [ -z "$lan_iface" ] && [ -n "$prev_lan_iface" ]; then
        lan_iface="$prev_lan_iface"
      fi
      if [ -z "$tailscale_iface" ] && [ -n "$prev_ts_iface" ]; then
        tailscale_iface="$prev_ts_iface"
      fi
      ;;
    AMBIGUOUS_LEGACY)
      if [ -z "$explicit_stage" ]; then
        log_err "AMBIGUOUS_LEGACY_PROVENANCE: ${prov_detail}. Refusing to assume stage='full' on an existing host without Stage B provenance entries."
        log_err "Inspect host state and re-run with explicit '--stage <stage-a|full>' (and '--ha-firewall-phase <none|phase1|phase2>')."
        exit 2
      fi
      if [ -z "$ha_firewall_phase" ]; then
        ha_firewall_phase="none"
      fi
      if [ -z "$lan_iface" ] && [ -n "$prev_lan_iface" ]; then
        lan_iface="$prev_lan_iface"
      fi
      if [ -z "$tailscale_iface" ] && [ -n "$prev_ts_iface" ]; then
        tailscale_iface="$prev_ts_iface"
      fi
      ;;
    DAMAGED)
      if [ "$confirm_provenance_recovery" -ne 1 ]; then
        log_err "Refusing to proceed against damaged or incomplete host provenance (${prov_detail})."
        log_err "Zero host files, directories, users, systemd units, rollback snapshots, or firewall rules were modified."
        log_err "Recovery: inspect host state and /var/lib/secure-home/rollback/LATEST (restore from rollback if appropriate), OR explicitly re-establish host intent with:"
        log_err "  bash deploy/pi/prepare-host.sh --apply --stage <stage-a|full> --ha-firewall-phase <none|phase1|phase2> --confirm-provenance-recovery ..."
        exit 2
      fi
      log_warn "Confirmed provenance recovery (--confirm-provenance-recovery): replacing damaged/incomplete provenance (${prov_detail}) with explicit stage='${stage}', ha_firewall_phase='${ha_firewall_phase}'."
      ;;
    *)
      log_err "DAMAGED_PROVENANCE: unexpected provenance classification '${prov_state}'; refusing to mutate host."
      exit 2
      ;;
  esac

  if [ -z "$lan_iface" ]; then
    lan_iface="eth0"
  fi
  if [ -z "$tailscale_iface" ]; then
    tailscale_iface="tailscale0"
  fi

  validate_iface_name() {
    local label="$1" iface="$2"
    if [ "$iface" = "lo" ]; then
      log_err "${label} cannot be loopback interface 'lo'."
      exit 2
    fi
    if [[ "$iface" == *$'\n'* || "$iface" == *$'\r'* ]] || [[ ! "$iface" =~ ^[A-Za-z0-9][A-Za-z0-9_.:-]{0,14}$ ]]; then
      log_err "Invalid interface name for ${label}: '${iface}' (must match ^[A-Za-z0-9][A-Za-z0-9_.:-]{0,14}$)"
      exit 2
    fi
  }
  validate_iface_name "--lan-iface" "$lan_iface"
  validate_iface_name "--tailscale-iface" "$tailscale_iface"
  if [ "$lan_iface" = "$tailscale_iface" ]; then
    log_err "--lan-iface and --tailscale-iface cannot be identical ('${lan_iface}')."
    exit 2
  fi

  printf '== prepare-host.sh (mode=%s, stage=%s, ha_firewall_phase=%s, staging=%s, harden_ssh=%s) ==\n' \
    "$mode" "$stage" "$ha_firewall_phase" "$staging_mode" "$harden_ssh"
  if [ "$staging_mode" -eq 1 ]; then
    log_info "OFFLINE STAGING MODE: root=${target_root} (zero live host/systemd/container side effects)"
  fi
  if [ "$harden_ssh" -eq 0 ]; then
    log_info "SSH hardening DEFERRED (default): existing SSH auth, users, sudo (010_pi-nopasswd), and tmux preserved."
  fi
  if [ "$stage" = "stage-a" ]; then
    log_info "Stage A scoping active (--stage stage-a): skipping Stage B secure-home user, openfga/audit-buffer dirs, tmpfiles, and /run/secure-home/secrets mount."
  fi

  # -------------------------------------------------------------------------
  # Preflight 2: Strict canonical LAN_SUBNET validation, RFC 5737 guard,
  #              and network interface presence preflight (Finding E)
  # -------------------------------------------------------------------------

  if [ -z "$lan_subnet" ]; then
    if [ "$staging_mode" -eq 0 ]; then
      log_err "Live host requires --lan-subnet <CIDR> (refusing RFC 5737 TEST-NET on /)."
      exit 1
    fi
    lan_subnet="192.0.2.0/24"
  fi

  local cidr_rc=0
  python3 - "$lan_subnet" "$staging_mode" <<'PY' || cidr_rc=$?
import ipaddress
import sys

raw = sys.argv[1]
is_staging = sys.argv[2] == "1"

try:
    net = ipaddress.IPv4Network(raw, strict=True)
except ValueError as exc:
    print(f"  [ERROR]   Invalid canonical IPv4 CIDR for --lan-subnet '{raw}': {exc}", file=sys.stderr)
    sys.exit(2)

if net.prefixlen < 8 or net.prefixlen > 30:
    print(f"  [ERROR]   --lan-subnet prefix length must be between /8 and /30 (got /{net.prefixlen})", file=sys.stderr)
    sys.exit(2)

if not is_staging:
    rfc5737_blocks = (
        ipaddress.IPv4Network("192.0.2.0/24"),
        ipaddress.IPv4Network("198.51.100.0/24"),
        ipaddress.IPv4Network("203.0.113.0/24"),
    )
    for block in rfc5737_blocks:
        if net.overlaps(block):
            print(
                f"  [ERROR]   Refusing RFC 5737 TEST-NET subnet '{net}' (overlaps {block}) on live /",
                file=sys.stderr,
            )
            sys.exit(1)
PY
  if [ "$cidr_rc" -ne 0 ]; then
    exit "$cidr_rc"
  fi

  # Verify LAN_IFACE exists before applying default-deny firewall (prevents SSH
  # lockout when wired Ethernet is renamed, e.g. end0/enp1s0). In offline staging
  # mode, runs whenever a non-symlinked <root>/sys/class/net fixture exists.
  local sys_net_dir=""
  if [ "$staging_mode" -eq 0 ]; then
    sys_net_dir="/sys/class/net"
  elif [ ! -L "${target_root}/sys" ] && [ ! -L "${target_root}/sys/class" ] \
       && [ ! -L "${target_root}/sys/class/net" ] && [ -d "${target_root}/sys/class/net" ]; then
    sys_net_dir="${target_root}/sys/class/net"
  fi

  if [ -n "$sys_net_dir" ]; then
    if [ ! -e "${sys_net_dir}/${lan_iface}" ]; then
      log_err "Network interface preflight FAILED: LAN interface '${lan_iface}' does not exist in ${sys_net_dir} (check 'ip -br link' and pass --lan-iface <iface>). Refusing to apply default-deny firewall."
      exit 1
    fi
    log_info "Network interface preflight confirmed: LAN interface '${lan_iface}' present in ${sys_net_dir}"
    if [ ! -e "${sys_net_dir}/${tailscale_iface}" ]; then
      log_warn "Tailscale interface '${tailscale_iface}' not currently present in ${sys_net_dir}; Tailscale rules will activate once '${tailscale_iface}' is up."
    fi
  fi

  # -------------------------------------------------------------------------
  # Preflight 3: Opt-in SSH hardening preflight (ONLY when --harden-ssh)
  # Requires BOTH valid authorized_keys AND --confirm-ssh-pubkey-verified!
  # -------------------------------------------------------------------------

  if [ "$harden_ssh" -eq 1 ]; then
    if [ "$confirm_ssh_pubkey_verified" -ne 1 ]; then
      log_err "SSH hardening refused: --harden-ssh requires --confirm-ssh-pubkey-verified attesting you empirically ran 'ssh -o PubkeyAuthentication=yes -o PasswordAuthentication=no <host> true' from your workstation."
      exit 2
    fi

    if [ -z "$operator_user" ]; then
      if [ "$staging_mode" -eq 0 ] && [ -n "${SUDO_USER:-}" ] && [ "${SUDO_USER}" != "root" ]; then
        operator_user="${SUDO_USER}"
      else
        log_err "SSH hardening requires --operator-user <user> for authorized_keys preflight."
        exit 1
      fi
    fi

    if [ "$operator_user" = "root" ] || [ "$operator_user" = "secure-home" ]; then
      log_err "Operator user cannot be '${operator_user}' (must be a non-root human operator account)."
      exit 1
    fi

    if [[ "$operator_user" == *$'\n'* || "$operator_user" == *$'\r'* ]] || [[ ! "$operator_user" =~ ^[a-z_][a-z0-9_-]{0,31}$ ]]; then
      log_err "Invalid operator username syntax: ${operator_user}"
      exit 2
    fi

    local auth_keys_path
    if [ "$staging_mode" -eq 1 ]; then
      assert_safe_rooted_path "$target_root" "/home/${operator_user}/.ssh/authorized_keys" || exit 1
      auth_keys_path="${target_root}/home/${operator_user}/.ssh/authorized_keys"
    else
      local op_home
      op_home="$(getent passwd "$operator_user" 2>/dev/null | awk -F: '{print $6}' || true)"
      if [ -z "$op_home" ]; then
        log_err "Operator user '${operator_user}' does not exist on this host."
        exit 1
      fi
      auth_keys_path="${op_home}/.ssh/authorized_keys"
    fi

    if [ ! -r "$auth_keys_path" ]; then
      log_err "SSH key preflight FAILED: ${auth_keys_path} is missing or unreadable. Refusing to harden sshd."
      exit 1
    fi

    if ! grep -qE '^(ssh-(ed25519|rsa)|ecdsa-sha2-nistp(256|384|521)|sk-(ssh-ed25519|ecdsa-sha2-nistp256)@openssh\.com)[[:space:]]+[A-Za-z0-9+/=]{20,}' "$auth_keys_path"; then
      log_err "SSH key preflight FAILED: ${auth_keys_path} contains no valid SSH public key. Refusing to harden sshd."
      exit 1
    fi
    log_info "SSH public-key preflight AND workstation attestation confirmed for operator '${operator_user}'"
  fi

  # -------------------------------------------------------------------------
  # Preflight 4: Resolve & strictly validate numeric non-root UID/GID
  # (Skipped in --stage stage-a so Stage B user `secure-home` is never created)
  # -------------------------------------------------------------------------

  validate_nonroot_id() {
    local label="$1" val="$2"
    if [[ "$val" == *$'\n'* || "$val" == *$'\r'* ]] || [[ ! "$val" =~ ^[0-9]+$ ]]; then
      log_err "${label} must be a base-10 integer (got '${val}')"
      exit 2
    fi
    local num=$((10#$val))
    if [ "$num" -lt 1 ] || [ "$num" -gt 65534 ]; then
      log_err "${label} must be a non-root integer in range 1..65534 (got '${val}')"
      exit 2
    fi
  }

  local resolved_uid="" resolved_gid=""
  if [ "$stage" = "stage-a" ]; then
    if [ -n "$override_uid" ]; then
      validate_nonroot_id "--uid" "$override_uid"
      resolved_uid="$override_uid"
    fi
    if [ -n "$override_gid" ]; then
      validate_nonroot_id "--gid" "$override_gid"
      resolved_gid="$override_gid"
    fi
  else
    if [ "$staging_mode" -eq 0 ]; then
      if ! id -u secure-home >/dev/null 2>&1; then
        if [ "$mode" = "apply" ]; then
          log_info "Creating unprivileged system user secure-home (/usr/sbin/nologin)"
          adduser --system --group --no-create-home --shell /usr/sbin/nologin secure-home
        else
          log_info "PLAN: create unprivileged system user secure-home (/usr/sbin/nologin)"
        fi
      fi
      resolved_uid="${override_uid:-$(id -u secure-home 2>/dev/null || echo 65532)}"
      resolved_gid="${override_gid:-$(id -g secure-home 2>/dev/null || echo 65532)}"
    else
      resolved_uid="${override_uid:-65532}"
      resolved_gid="${override_gid:-65532}"
    fi
    validate_nonroot_id "--uid" "$resolved_uid"
    validate_nonroot_id "--gid" "$resolved_gid"
  fi

  # -------------------------------------------------------------------------
  # Preflight 5: Pre-check whether remote-access files will change
  # (so rollback snapshot + timer are armed STRICTLY BEFORE any mutation!)
  # -------------------------------------------------------------------------

  local git_commit
  git_commit="$(git -C "$repo_root" rev-parse HEAD 2>/dev/null || echo "unknown")"
  PREPARE_HOST_CHANGED_TRACK_FILE=""
  PREPARE_HOST_PLAN_REMOTE_FILE=""
  trap cleanup_temp_files EXIT
  PREPARE_HOST_CHANGED_TRACK_FILE="$(mktemp)"
  PREPARE_HOST_PLAN_REMOTE_FILE="$(mktemp)"

  local rollback_dir=""
  local rollback_script=""
  local remote_mutation_active=0
  local rollback_timer_armed=0

  on_apply_abort() {
    local abort_rc="${1:-$?}"
    local abort_source="${2:-err}"
    trap - ERR INT TERM
    if [ -z "$abort_rc" ] || [ "$abort_rc" -eq 0 ]; then
      abort_rc=1
    fi
    if [ "${rollback_timer_armed:-0}" -eq 1 ]; then
      disarm_remote_rollback_timer
      rollback_timer_armed=0
    fi
    if [ "${remote_mutation_active:-0}" -eq 1 ] && [ -n "${rollback_script:-}" ] && [ -x "$rollback_script" ]; then
      log_warn "Interrupted or failed during remote-access apply (${abort_source}, rc=${abort_rc}); invoking rollback: ${rollback_script}"
      local rb_rc=0
      "$rollback_script" || rb_rc=$?
      write_incomplete_provenance_marker "${target_root:-/}" "${staging_mode:-0}" "apply_aborted_${abort_source}_rc_${abort_rc}" "${rollback_dir:-none}" "$rb_rc" || true
    elif [ "${mode:-}" = "apply" ]; then
      write_incomplete_provenance_marker "${target_root:-/}" "${staging_mode:-0}" "apply_aborted_${abort_source}_rc_${abort_rc}" "none" "0" "FAILED_INCOMPLETE" || true
    fi
    cleanup_temp_files || true
    exit "$abort_rc"
  }

  # Plan remote-access mutations AND validate EVERY rooted path for symlinked
  # ancestors read-only first (BEFORE creating rollback snapshots or writing a byte!).
  python3 - \
    "$repo_root" \
    "$manifest_path" \
    "$target_root" \
    "$staging_mode" \
    "$lan_subnet" \
    "$lan_iface" \
    "$tailscale_iface" \
    "$ha_firewall_phase" \
    "$stage" \
    "$resolved_uid" \
    "$resolved_gid" \
    "$harden_ssh" \
    "$disable_autologin" \
    "$PREPARE_HOST_PLAN_REMOTE_FILE" <<'PY'
import hashlib, json, os, re, sys
from pathlib import Path

(
    repo_root_str,
    manifest_path_str,
    target_root_str,
    staging_flag,
    lan_subnet,
    lan_iface,
    tailscale_iface,
    ha_firewall_phase,
    stage,
    uid_str,
    gid_str,
    harden_ssh_flag,
    disable_autologin_flag,
    plan_out_str,
) = sys.argv[1:]

repo_root = Path(repo_root_str)
manifest = json.loads(Path(manifest_path_str).read_text(encoding="utf-8"))
target_root = Path(target_root_str)
is_staging = staging_flag == "1"
harden_ssh = harden_ssh_flag == "1"
disable_autologin = disable_autologin_flag == "1"
plan_out = Path(plan_out_str)

root_canonical = Path("/") if not is_staging else target_root.resolve(strict=True)

def assert_safe_rooted_path(abs_target: str) -> Path:
    if not abs_target or not abs_target.startswith("/"):
        print(f"  [ERROR]   Target path must be absolute: {abs_target!r}", file=sys.stderr)
        sys.exit(1)
    raw_parts = [p for p in abs_target.lstrip("/").split("/") if p and p != "."]
    if any(p == ".." for p in raw_parts):
        print(f"  [ERROR]   Refusing parent-traversal component '..' in {abs_target}", file=sys.stderr)
        sys.exit(1)
    cur = root_canonical
    for idx, seg in enumerate(raw_parts):
        cur = cur / seg
        if cur.is_symlink():
            if idx == len(raw_parts) - 1:
                print(
                    f"  [ERROR]   Refusing to operate on symlink target at {abs_target} ({cur})",
                    file=sys.stderr,
                )
            else:
                print(
                    f"  [ERROR]   Refusing to traverse symlinked ancestor '{cur}' for {abs_target}",
                    file=sys.stderr,
                )
            sys.exit(1)
    if is_staging:
        resolved = cur.resolve(strict=False)
        if resolved != root_canonical and root_canonical not in resolved.parents:
            print(
                f"  [ERROR]   Refusing path escaping staging root '{root_canonical}': {abs_target} (resolved={resolved})",
                file=sys.stderr,
            )
            sys.exit(1)
    return cur

def render_nftables(raw: str) -> str:
    iface_pat = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.:-]{0,14}$")
    if lan_iface == "lo" or not iface_pat.fullmatch(lan_iface):
        print(f"  [ERROR]   Invalid LAN_IFACE value: {lan_iface!r}", file=sys.stderr)
        sys.exit(2)
    if tailscale_iface == "lo" or not iface_pat.fullmatch(tailscale_iface):
        print(f"  [ERROR]   Invalid TAILSCALE_IFACE value: {tailscale_iface!r}", file=sys.stderr)
        sys.exit(2)
    rendered, c_lan = re.subn(
        r'^(define\s+LAN_IFACE\s*=\s*)"eth0"',
        lambda m: f'{m.group(1)}"{lan_iface}"',
        raw,
        count=1,
        flags=re.M,
    )
    if c_lan != 1:
        print("  [ERROR]   Failed to substitute LAN_IFACE in nftables template", file=sys.stderr)
        sys.exit(1)
    rendered, c_ts = re.subn(
        r'^(define\s+TAILSCALE_IFACE\s*=\s*)"tailscale0"',
        lambda m: f'{m.group(1)}"{tailscale_iface}"',
        rendered,
        count=1,
        flags=re.M,
    )
    if c_ts != 1:
        print("  [ERROR]   Failed to substitute TAILSCALE_IFACE in nftables template", file=sys.stderr)
        sys.exit(1)
    rendered, c_sub = re.subn(
        r"^(define\s+LAN_SUBNET\s*=\s*)192\.0\.2\.0/24\b",
        lambda m: f"{m.group(1)}{lan_subnet}",
        rendered,
        count=1,
        flags=re.M,
    )
    if c_sub != 1:
        print("  [ERROR]   Failed to substitute LAN_SUBNET in nftables template", file=sys.stderr)
        sys.exit(1)

    if ha_firewall_phase == "none":
        ha_block = "    # MANAGED_HA_FIREWALL_PHASE_RULES: none"
    elif ha_firewall_phase == "phase1":
        ha_block = "\n".join(
            [
                "    # MANAGED_HA_FIREWALL_PHASE_RULES: phase1 (Stage A onboarding lock-down)",
                '    iifname != "lo" tcp dport 8123 limit rate 5/minute log prefix "secure-home-ha-onboarding-drop: " flags all',
                '    iifname != "lo" tcp dport 8123 counter drop comment "Stage A Phase 1: block unclaimed HA 8123/tcp on all non-loopback interfaces"',
            ]
        )
    elif ha_firewall_phase == "phase2":
        ha_block = "\n".join(
            [
                "    # MANAGED_HA_FIREWALL_PHASE_RULES: phase2 (Stage A post-onboarding steady-state)",
                '    iifname $LAN_IFACE ip saddr $LAN_SUBNET tcp dport 8123 ct state new counter accept comment "Stage A Phase 2: Home Assistant UI/WS from household LAN only"',
                '    iifname $TAILSCALE_IFACE ip saddr $TAILSCALE_CGNAT tcp dport 8123 ct state new counter accept comment "Stage A Phase 2: Home Assistant UI/WS from private Tailscale CGNAT only"',
                '    iifname $LAN_IFACE ip saddr $LAN_SUBNET udp dport { 5353, 1900 } counter accept comment "Stage A Phase 2: LAN-only mDNS and SSDP device discovery (IPv4)"',
                '    iifname $LAN_IFACE ip6 saddr fe80::/10 udp dport 5353 counter accept comment "Stage A Phase 2: LAN-only link-local IPv6 mDNS discovery"',
            ]
        )
    else:
        print(f"  [ERROR]   Invalid ha_firewall_phase: {ha_firewall_phase}", file=sys.stderr)
        sys.exit(2)

    rendered, c_ha = re.subn(
        r"^[ \t]*#\s*MANAGED_HA_FIREWALL_PHASE_RULES:\s*none\s*$",
        lambda _m: ha_block,
        rendered,
        count=1,
        flags=re.M,
    )
    if c_ha != 1:
        print("  [ERROR]   Failed to locate MANAGED_HA_FIREWALL_PHASE_RULES marker in nftables template", file=sys.stderr)
        sys.exit(1)
    return rendered

# Pre-validate ALL active directories, managed files, cmdline, optional autologin,
# provenance, and rollback paths BEFORE creating any rollback snapshot or writing anything.
for dspec in manifest["directories"]:
    if stage == "stage-a" and dspec.get("stage") == "stage-b":
        continue
    assert_safe_rooted_path(dspec["path"])

for entry in manifest["managed_files"]:
    if stage == "stage-a" and entry.get("stage") == "stage-b":
        continue
    if entry.get("optional") and entry.get("feature") == "ssh_hardening" and not harden_ssh:
        continue
    assert_safe_rooted_path(entry["target_path"])

cmdline_rel = manifest["kernel_requirements"]["cmdline_path"]
assert_safe_rooted_path(cmdline_rel)
assert_safe_rooted_path(f"{cmdline_rel}.bak")

if disable_autologin:
    assert_safe_rooted_path("/etc/systemd/system/getty@tty1.service.d/autologin.conf")
    assert_safe_rooted_path("/etc/lightdm/lightdm.conf")

assert_safe_rooted_path("/opt/secure-home/provenance.json")
assert_safe_rooted_path("/opt/secure-home/provenance.incomplete.json")
assert_safe_rooted_path("/var/lib/secure-home/rollback")
assert_safe_rooted_path("/var/lib/secure-home/rollback/LATEST")

remote_changes = []
for entry in manifest["managed_files"]:
    fid = entry["id"]
    if stage == "stage-a" and entry.get("stage") == "stage-b":
        continue
    if entry.get("optional") and entry.get("feature") == "ssh_hardening" and not harden_ssh:
        continue
    if fid not in ("nftables-home-pi", "sshd-hardening"):
        continue
    tpl = repo_root / entry["template_path"]
    if not tpl.is_file():
        print(f"  [ERROR]   Missing source template: {entry['template_path']}", file=sys.stderr)
        sys.exit(1)
    raw = tpl.read_text(encoding="utf-8")
    rendered = render_nftables(raw) if fid == "nftables-home-pi" else raw
    dst = assert_safe_rooted_path(entry["target_path"])
    want_sha = hashlib.sha256(rendered.encode("utf-8")).hexdigest()
    changed = True
    if dst.is_file():
        cur_sha = hashlib.sha256(dst.read_bytes()).hexdigest()
        cur_mode = f"{os.stat(dst).st_mode & 0o7777:04o}"
        if cur_sha == want_sha and cur_mode == entry["mode"]:
            changed = False
    if changed:
        remote_changes.append(fid)

plan_out.write_text("\n".join(remote_changes) + ("\n" if remote_changes else ""), encoding="utf-8")
PY

  local need_remote_rollback=0
  if [ -s "$PREPARE_HOST_PLAN_REMOTE_FILE" ]; then
    need_remote_rollback=1
  elif [ "$staging_mode" -eq 0 ] && command -v nft >/dev/null 2>&1; then
    if ! nft list table inet secure_home_host >/dev/null 2>&1; then
      need_remote_rollback=1
    fi
  fi

  # Arm persistent rollback snapshot & timer STRICTLY BEFORE mutating remote-access files!
  if [ "$mode" = "apply" ] && [ "$need_remote_rollback" -eq 1 ]; then
    rollback_dir="$(create_remote_access_rollback_snapshot "$target_root" "$staging_mode" "$harden_ssh")"
    rollback_script="${rollback_dir}/restore-remote-access.sh"
    log_info "Created persistent remote-access rollback snapshot: ${rollback_dir}"

    if [ "$staging_mode" -eq 0 ] && [ "$no_nft_rollback" -eq 0 ]; then
      if ! command -v systemd-run >/dev/null 2>&1; then
        log_err "systemd-run is unavailable; refusing to modify remote-access configs without rollback timer (pass --no-nft-rollback on local console)."
        exit 1
      fi
      disarm_remote_rollback_timer
      log_warn "Arming 120-second persistent remote-access rollback timer BEFORE mutating nftables/sshd (unit: secure-home-remote-rollback)."
      log_warn "Verify a second SSH session works, then cancel with: sudo systemctl stop secure-home-remote-rollback.timer"
      # Fail closed BEFORE touching /etc/nftables.conf or /etc/ssh/sshd_config.d/ if arming fails!
      systemd-run --unit=secure-home-remote-rollback --on-active=120s "$rollback_script"
      rollback_timer_armed=1
    fi

    remote_mutation_active=1
    trap 'on_apply_abort "$?" "err"' ERR
    trap 'on_apply_abort 130 "sigint"' INT
    trap 'on_apply_abort 143 "sigterm"' TERM
  elif [ "$mode" = "apply" ]; then
    trap 'on_apply_abort "$?" "err"' ERR
    trap 'on_apply_abort 130 "sigint"' INT
    trap 'on_apply_abort 143 "sigterm"' TERM
  fi

  # -------------------------------------------------------------------------
  # Phase 6: Apply directories, managed files, cmdline, and optional autologin
  # -------------------------------------------------------------------------

  python3 - \
    "$repo_root" \
    "$manifest_path" \
    "$target_root" \
    "$mode" \
    "$staging_mode" \
    "$lan_subnet" \
    "$lan_iface" \
    "$tailscale_iface" \
    "$ha_firewall_phase" \
    "$stage" \
    "$resolved_uid" \
    "$resolved_gid" \
    "$enable_memory_cgroup" \
    "$harden_ssh" \
    "$disable_autologin" \
    "$git_commit" \
    "$PREPARE_HOST_CHANGED_TRACK_FILE" <<'PY'
import datetime
import errno
import grp
import hashlib
import json
import os
import pwd
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

(
    repo_root_str,
    manifest_path_str,
    target_root_str,
    mode,
    staging_flag,
    lan_subnet,
    lan_iface,
    tailscale_iface,
    ha_firewall_phase,
    stage,
    uid_str,
    gid_str,
    enable_mem_cgroup_flag,
    harden_ssh_flag,
    disable_autologin_flag,
    git_commit,
    changed_track_str,
) = sys.argv[1:]

repo_root = Path(repo_root_str)
manifest_path = Path(manifest_path_str)
target_root = Path(target_root_str)
changed_track_path = Path(changed_track_str)
is_apply = mode == "apply"
is_staging = staging_flag == "1"
enable_mem_cgroup = enable_mem_cgroup_flag == "1"
harden_ssh = harden_ssh_flag == "1"
disable_autologin = disable_autologin_flag == "1"
is_root_uid = os.geteuid() == 0

manifest_bytes = manifest_path.read_bytes()
manifest_sha256 = hashlib.sha256(manifest_bytes).hexdigest()
manifest = json.loads(manifest_bytes.decode("utf-8"))

root_canonical = Path("/") if not is_staging else target_root.resolve(strict=True)

def assert_safe_rooted_path(abs_target: str) -> Path:
    if not abs_target or not abs_target.startswith("/"):
        print(f"  [ERROR]   Target path must be absolute: {abs_target!r}", file=sys.stderr)
        sys.exit(1)
    raw_parts = [p for p in abs_target.lstrip("/").split("/") if p and p != "."]
    if any(p == ".." for p in raw_parts):
        print(f"  [ERROR]   Refusing parent-traversal component '..' in {abs_target}", file=sys.stderr)
        sys.exit(1)
    cur = root_canonical
    for idx, seg in enumerate(raw_parts):
        cur = cur / seg
        if cur.is_symlink():
            if idx == len(raw_parts) - 1:
                print(
                    f"  [ERROR]   Refusing to operate on symlink target at {abs_target} ({cur})",
                    file=sys.stderr,
                )
            else:
                print(
                    f"  [ERROR]   Refusing to traverse symlinked ancestor '{cur}' for {abs_target}",
                    file=sys.stderr,
                )
            sys.exit(1)
    if is_staging:
        resolved = cur.resolve(strict=False)
        if resolved != root_canonical and root_canonical not in resolved.parents:
            print(
                f"  [ERROR]   Refusing path escaping staging root '{root_canonical}': {abs_target} (resolved={resolved})",
                file=sys.stderr,
            )
            sys.exit(1)
    return cur

def chown_if_live(path: Path, owner: str, group: str) -> None:
    if is_staging or not is_root_uid:
        return
    u = pwd.getpwnam(owner).pw_uid
    g = grp.getgrnam(group).gr_gid
    os.chown(path, u, g)

def render_nftables(raw: str) -> str:
    iface_pat = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.:-]{0,14}$")
    if lan_iface == "lo" or not iface_pat.fullmatch(lan_iface):
        print(f"  [ERROR]   Invalid LAN_IFACE value: {lan_iface!r}", file=sys.stderr)
        sys.exit(2)
    if tailscale_iface == "lo" or not iface_pat.fullmatch(tailscale_iface):
        print(f"  [ERROR]   Invalid TAILSCALE_IFACE value: {tailscale_iface!r}", file=sys.stderr)
        sys.exit(2)
    rendered, c_lan = re.subn(
        r'^(define\s+LAN_IFACE\s*=\s*)"eth0"',
        lambda m: f'{m.group(1)}"{lan_iface}"',
        raw,
        count=1,
        flags=re.M,
    )
    if c_lan != 1:
        print("  [ERROR]   Failed to substitute LAN_IFACE in nftables template", file=sys.stderr)
        sys.exit(1)
    rendered, c_ts = re.subn(
        r'^(define\s+TAILSCALE_IFACE\s*=\s*)"tailscale0"',
        lambda m: f'{m.group(1)}"{tailscale_iface}"',
        rendered,
        count=1,
        flags=re.M,
    )
    if c_ts != 1:
        print("  [ERROR]   Failed to substitute TAILSCALE_IFACE in nftables template", file=sys.stderr)
        sys.exit(1)
    rendered, c_sub = re.subn(
        r"^(define\s+LAN_SUBNET\s*=\s*)192\.0\.2\.0/24\b",
        lambda m: f"{m.group(1)}{lan_subnet}",
        rendered,
        count=1,
        flags=re.M,
    )
    if c_sub != 1:
        print("  [ERROR]   Failed to substitute LAN_SUBNET in nftables template", file=sys.stderr)
        sys.exit(1)

    if ha_firewall_phase == "none":
        ha_block = "    # MANAGED_HA_FIREWALL_PHASE_RULES: none"
    elif ha_firewall_phase == "phase1":
        ha_block = "\n".join(
            [
                "    # MANAGED_HA_FIREWALL_PHASE_RULES: phase1 (Stage A onboarding lock-down)",
                '    iifname != "lo" tcp dport 8123 limit rate 5/minute log prefix "secure-home-ha-onboarding-drop: " flags all',
                '    iifname != "lo" tcp dport 8123 counter drop comment "Stage A Phase 1: block unclaimed HA 8123/tcp on all non-loopback interfaces"',
            ]
        )
    elif ha_firewall_phase == "phase2":
        ha_block = "\n".join(
            [
                "    # MANAGED_HA_FIREWALL_PHASE_RULES: phase2 (Stage A post-onboarding steady-state)",
                '    iifname $LAN_IFACE ip saddr $LAN_SUBNET tcp dport 8123 ct state new counter accept comment "Stage A Phase 2: Home Assistant UI/WS from household LAN only"',
                '    iifname $TAILSCALE_IFACE ip saddr $TAILSCALE_CGNAT tcp dport 8123 ct state new counter accept comment "Stage A Phase 2: Home Assistant UI/WS from private Tailscale CGNAT only"',
                '    iifname $LAN_IFACE ip saddr $LAN_SUBNET udp dport { 5353, 1900 } counter accept comment "Stage A Phase 2: LAN-only mDNS and SSDP device discovery (IPv4)"',
                '    iifname $LAN_IFACE ip6 saddr fe80::/10 udp dport 5353 counter accept comment "Stage A Phase 2: LAN-only link-local IPv6 mDNS discovery"',
            ]
        )
    else:
        print(f"  [ERROR]   Invalid ha_firewall_phase: {ha_firewall_phase}", file=sys.stderr)
        sys.exit(2)

    rendered, c_ha = re.subn(
        r"^[ \t]*#\s*MANAGED_HA_FIREWALL_PHASE_RULES:\s*none\s*$",
        lambda _m: ha_block,
        rendered,
        count=1,
        flags=re.M,
    )
    if c_ha != 1:
        print("  [ERROR]   Failed to locate MANAGED_HA_FIREWALL_PHASE_RULES marker in nftables template", file=sys.stderr)
        sys.exit(1)
    return rendered

# 1. Verify every source template matches manifest SHA-256 before writing a byte.
for entry in manifest["managed_files"]:
    tpl = repo_root / entry["template_path"]
    if not tpl.is_file():
        print(f"  [ERROR]   Missing source template: {entry['template_path']}", file=sys.stderr)
        sys.exit(1)
    actual_sha = hashlib.sha256(tpl.read_bytes()).hexdigest()
    if actual_sha != entry["template_sha256"]:
        print(
            f"  [ERROR]   Template SHA-256 mismatch for {entry['template_path']} "
            f"(expected {entry['template_sha256'][:12]}.., got {actual_sha[:12]}..). "
            "Run validate-config.sh before applying.",
            file=sys.stderr,
        )
        sys.exit(1)

# 2. Directories
for dspec in manifest["directories"]:
    if stage == "stage-a" and dspec.get("stage") == "stage-b":
        print(f"  [SKIPPED]   dir  {dspec['path']} (Stage B only; skipped in --stage stage-a)")
        continue
    dpath = assert_safe_rooted_path(dspec["path"])
    mode_int = int(dspec["mode"], 8)
    eff_owner = dspec.get("stage_a_owner", dspec["owner"]) if stage == "stage-a" else dspec["owner"]
    eff_group = dspec.get("stage_a_group", dspec["group"]) if stage == "stage-a" else dspec["group"]
    if not dpath.exists():
        if is_apply:
            dpath.mkdir(parents=True, exist_ok=True)
            os.chmod(dpath, mode_int)
            chown_if_live(dpath, eff_owner, eff_group)
            print(f"  [CREATED] dir  {dspec['path']} (mode {dspec['mode']})")
        else:
            print(f"  [PLAN]    create dir {dspec['path']} ({eff_owner}:{eff_group} mode {dspec['mode']})")
    else:
        cur_mode = f"{os.stat(dpath).st_mode & 0o7777:04o}"
        if cur_mode != dspec["mode"]:
            if is_apply:
                os.chmod(dpath, mode_int)
                chown_if_live(dpath, eff_owner, eff_group)
                print(f"  [UPDATED] dir  {dspec['path']} (mode {cur_mode} -> {dspec['mode']})")
            else:
                print(f"  [PLAN]    chmod dir {dspec['path']} ({cur_mode} -> {dspec['mode']})")
        else:
            if is_apply:
                chown_if_live(dpath, eff_owner, eff_group)
            print(f"  [UNCHANGED] dir {dspec['path']} (mode {dspec['mode']})")

# 3. Managed host configuration files (non-remote first, remote-access last!)
managed_ordered = [
    e for e in manifest["managed_files"] if e["id"] not in ("nftables-home-pi", "sshd-hardening")
] + [
    e for e in manifest["managed_files"] if e["id"] in ("nftables-home-pi", "sshd-hardening")
]

provenance_files = []
changed_ids: list[str] = []

for entry in managed_ordered:
    if stage == "stage-a" and entry.get("stage") == "stage-b":
        print(f"  [SKIPPED]   file {entry['target_path']} (Stage B only; skipped in --stage stage-a)")
        continue
    if entry.get("optional") and entry.get("feature") == "ssh_hardening" and not harden_ssh:
        print(f"  [DEFERRED]  file {entry['target_path']} (optional feature 'ssh_hardening' disabled by default)")
        continue

    tpl_path = repo_root / entry["template_path"]
    raw_text = tpl_path.read_text(encoding="utf-8")
    rendered_text = raw_text

    if entry["render_mode"] == "parameterized":
        if entry["id"] == "nftables-home-pi":
            rendered_text = render_nftables(rendered_text)
        elif entry["id"] == "systemd-secrets-mount":
            rendered_text = rendered_text.replace("@SECURE_HOME_UID@", uid_str).replace(
                "@SECURE_HOME_GID@", gid_str
            )

    rendered_bytes = rendered_text.encode("utf-8")
    rendered_sha = hashlib.sha256(rendered_bytes).hexdigest()
    dst_path = assert_safe_rooted_path(entry["target_path"])
    mode_int = int(entry["mode"], 8)

    needs_write = True
    needs_chmod = False
    if dst_path.is_file():
        existing_sha = hashlib.sha256(dst_path.read_bytes()).hexdigest()
        existing_mode = f"{os.stat(dst_path).st_mode & 0o7777:04o}"
        if existing_sha == rendered_sha:
            needs_write = False
            needs_chmod = existing_mode != entry["mode"]

    if not needs_write and not needs_chmod:
        if is_apply:
            chown_if_live(dst_path, entry["owner"], entry["group"])
        print(f"  [UNCHANGED] file {entry['target_path']} (mode {entry['mode']}, sha256={rendered_sha[:12]}..)")
    elif is_apply:
        dst_path.parent.mkdir(parents=True, exist_ok=True)
        if needs_write:
            fd, tmp_name = tempfile.mkstemp(prefix=".secure-home.", dir=str(dst_path.parent))
            try:
                with os.fdopen(fd, "wb") as handle:
                    handle.write(rendered_bytes)
                    handle.flush()
                    os.fsync(handle.fileno())
                os.chmod(tmp_name, mode_int)
                chown_if_live(Path(tmp_name), entry["owner"], entry["group"])
                # Validate rendered nftables syntax BEFORE replacing /etc/nftables.conf on live /.
                if (
                    entry["id"] == "nftables-home-pi"
                    and not is_staging
                    and is_root_uid
                    and shutil.which("nft")
                ):
                    check = subprocess.run(
                        ["nft", "-c", "-f", tmp_name],
                        capture_output=True,
                        text=True,
                        check=False,
                    )
                    if check.returncode != 0:
                        print(
                            f"  [ERROR]   Pre-replace 'nft -c -f' failed for rendered nftables config:\n{check.stderr}",
                            file=sys.stderr,
                        )
                        os.unlink(tmp_name)
                        sys.exit(1)
                os.replace(tmp_name, dst_path)
            except Exception:
                if os.path.exists(tmp_name):
                    os.unlink(tmp_name)
                raise
            changed_ids.append(entry["id"])
            print(f"  [INSTALLED] file {entry['target_path']} (mode {entry['mode']}, sha256={rendered_sha[:12]}..)")
        else:
            os.chmod(dst_path, mode_int)
            chown_if_live(dst_path, entry["owner"], entry["group"])
            changed_ids.append(entry["id"])
            print(f"  [CHMOD]     file {entry['target_path']} (mode {entry['mode']})")
    else:
        action = "install" if needs_write else "chmod"
        print(f"  [PLAN]      {action} file {entry['target_path']} ({entry['owner']}:{entry['group']} mode {entry['mode']}, sha256={rendered_sha[:12]}..)")

    prov_entry = {
        "id": entry["id"],
        "template_path": entry["template_path"],
        "template_sha256": entry["template_sha256"],
        "target_path": entry["target_path"],
        "installed_sha256": rendered_sha,
        "expected_owner": entry["owner"],
        "expected_group": entry["group"],
        "expected_mode": entry["mode"],
        "render_mode": entry["render_mode"],
    }
    if entry["id"] == "nftables-home-pi":
        prov_entry["ha_firewall_phase"] = ha_firewall_phase
        prov_entry["lan_iface"] = lan_iface
        prov_entry["tailscale_iface"] = tailscale_iface
    provenance_files.append(prov_entry)

# 4. Optional autologin disable (owner-selected Track 4 host planning default, opt-in)
if disable_autologin:
    getty_autologin = assert_safe_rooted_path("/etc/systemd/system/getty@tty1.service.d/autologin.conf")
    if getty_autologin.is_file():
        if is_apply:
            getty_autologin.unlink()
            changed_ids.append("autologin-disabled")
            print("  [REMOVED]   /etc/systemd/system/getty@tty1.service.d/autologin.conf")
        else:
            print("  [PLAN]      remove /etc/systemd/system/getty@tty1.service.d/autologin.conf")
    lightdm_conf = assert_safe_rooted_path("/etc/lightdm/lightdm.conf")
    if lightdm_conf.is_file():
        raw_ldm = lightdm_conf.read_text(encoding="utf-8")
        new_ldm, n_sub = re.subn(
            r"^(autologin-user=.*)$", r"# disabled-by-secure-home: \1", raw_ldm, flags=re.M
        )
        if n_sub > 0:
            if is_apply:
                fd, tmp_name = tempfile.mkstemp(prefix=".lightdm.", dir=str(lightdm_conf.parent))
                try:
                    with os.fdopen(fd, "wb") as handle:
                        handle.write(new_ldm.encode("utf-8"))
                        handle.flush()
                        os.fsync(handle.fileno())
                    os.chmod(tmp_name, os.stat(lightdm_conf).st_mode & 0o7777)
                    os.replace(tmp_name, lightdm_conf)
                except Exception:
                    if os.path.exists(tmp_name):
                        os.unlink(tmp_name)
                    raise
                changed_ids.append("autologin-disabled")
                print("  [UPDATED]   commented out autologin-user in /etc/lightdm/lightdm.conf")
            else:
                print("  [PLAN]      comment out autologin-user in /etc/lightdm/lightdm.conf")

# 5. Kernel memory cgroup cmdline check / optional FAT32-safe atomic update
cmdline_rel = manifest["kernel_requirements"]["cmdline_path"]
cmdline_path = assert_safe_rooted_path(cmdline_rel)
req_params = manifest["kernel_requirements"]["required_cmdline_params"]
if cmdline_path.is_file():
    orig_cmdline_bytes = cmdline_path.read_bytes()
    cmdline_lines = [ln.strip() for ln in orig_cmdline_bytes.decode("utf-8").splitlines() if ln.strip()]
    if not cmdline_lines:
        print(f"  [ERROR]   Refusing to modify empty kernel cmdline file: {cmdline_rel}", file=sys.stderr)
        sys.exit(1)
    if len(cmdline_lines) > 1:
        print(
            f"  [ERROR]   Refusing multi-line kernel cmdline file ({len(cmdline_lines)} non-empty lines): {cmdline_rel}",
            file=sys.stderr,
        )
        sys.exit(1)
    tokens = cmdline_lines[0].split()
    missing_params = [p for p in req_params if p not in tokens]
    if not missing_params:
        print(f"  [UNCHANGED] kernel cmdline already includes {' '.join(req_params)}")
    elif enable_mem_cgroup:
        new_cmdline_bytes = (" ".join(tokens + missing_params) + "\n").encode("utf-8")
        if is_apply:
            backup_path = assert_safe_rooted_path(f"{cmdline_rel}.bak")
            if not backup_path.exists():
                with open(backup_path, "wb") as bak_handle:
                    bak_handle.write(orig_cmdline_bytes)
                    bak_handle.flush()
                    os.fsync(bak_handle.fileno())
            orig_mode = os.stat(cmdline_path).st_mode & 0o7777
            fd, tmp_name = tempfile.mkstemp(prefix=".cmdline.", dir=str(cmdline_path.parent))
            try:
                with os.fdopen(fd, "wb") as handle:
                    handle.write(new_cmdline_bytes)
                    handle.flush()
                    os.fsync(handle.fileno())
                try:
                    os.chmod(tmp_name, orig_mode)
                except OSError as exc:
                    if exc.errno not in (errno.EPERM, errno.ENOTSUP, errno.EOPNOTSUPP, errno.EINVAL):
                        raise
                os.replace(tmp_name, cmdline_path)
            except Exception:
                if os.path.exists(tmp_name):
                    os.unlink(tmp_name)
                raise
            print(f"  [UPDATED]   kernel cmdline atomically updated with {' '.join(missing_params)} (REBOOT REQUIRED)")
        else:
            print(f"  [PLAN]      append {' '.join(missing_params)} to {cmdline_rel} (REBOOT REQUIRED)")
    else:
        print(
            f"  [WARN]      kernel cmdline lacks {' '.join(missing_params)} — Docker memory limits are unenforced until enabled "
            "(run '--apply --memory-cgroup-only' or update /boot/firmware/cmdline.txt and reboot)"
        )
else:
    print(f"  [INFO]      {cmdline_rel} not present under target root (skipped cmdline update)")

# Optional offline-staging-only failure/signal injection AFTER remote-access mutations to prove trap rollback.
if is_apply and is_staging:
    if os.environ.get("SECURE_HOME_TEST_FAIL_AFTER_REMOTE") == "1":
        print("  [TEST]      Simulated mid-apply error after remote-access mutation", file=sys.stderr)
        sys.exit(99)
    sig_inject = os.environ.get("SECURE_HOME_TEST_SIGNAL_AFTER_REMOTE", "")
    if sig_inject in ("TERM", "INT"):
        import signal
        sig_num = signal.SIGTERM if sig_inject == "TERM" else signal.SIGINT
        print(f"  [TEST]      Simulated mid-apply SIG{sig_inject} after remote-access mutation", file=sys.stderr)
        os.kill(os.getppid(), sig_num)
        sys.exit(0)

# 6. Non-secret provenance manifest (/opt/secure-home/provenance.json)
prov_path = assert_safe_rooted_path("/opt/secure-home/provenance.json")
enabled_features = ["ssh_hardening"] if harden_ssh else []
stable_payload = {
    "schema_version": "1.0.0",
    "status": "COMPLETE",
    "stage": stage,
    "ha_firewall_phase": ha_firewall_phase,
    "lan_iface": lan_iface,
    "tailscale_iface": tailscale_iface,
    "git_commit": git_commit,
    "manifest_sha256": manifest_sha256,
    "staging_mode": is_staging,
    "target_root_label": "<staging>" if is_staging else "/",
    "enabled_features": enabled_features,
    "files": provenance_files,
}

existing_matches = False
if prov_path.is_file():
    try:
        existing_obj = json.loads(prov_path.read_text(encoding="utf-8"))
        comparable = {k: v for k, v in existing_obj.items() if k != "applied_at_utc"}
        if comparable == stable_payload and f"{os.stat(prov_path).st_mode & 0o7777:04o}" == "0644":
            existing_matches = True
    except Exception:
        existing_matches = False

if existing_matches:
    print("  [UNCHANGED] provenance /opt/secure-home/provenance.json")
elif is_apply:
    full_payload = dict(stable_payload)
    full_payload["applied_at_utc"] = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    prov_bytes = (json.dumps(full_payload, indent=2) + "\n").encode("utf-8")
    prov_path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".provenance.", dir=str(prov_path.parent))
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(prov_bytes)
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(tmp_name, 0o644)
        chown_if_live(Path(tmp_name), "root", "root" if stage == "stage-a" else "secure-home")
        os.replace(tmp_name, prov_path)
    except Exception:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
        raise
    print("  [WRITTEN]   provenance /opt/secure-home/provenance.json (mode 0644)")
else:
    print("  [PLAN]      write non-secret provenance /opt/secure-home/provenance.json (mode 0644)")

# Clear any prior incomplete marker upon successful staging/apply write.
if is_apply:
    inc_path = assert_safe_rooted_path("/opt/secure-home/provenance.incomplete.json")
    if inc_path.is_file():
        inc_path.unlink()

changed_track_path.write_text("\n".join(changed_ids) + ("\n" if changed_ids else ""), encoding="utf-8")
PY

  # -------------------------------------------------------------------------
  # Live-host service/daemon reloads & post-disable verification
  # (NEVER executed in --root staging or --check; all success paths return
  # cleanly past the end of main() so the top-level EXIT trap exercises the
  # exact same cleanup lifecycle on staging and live hosts.)
  # -------------------------------------------------------------------------

  if [ "$staging_mode" -eq 1 ]; then
    remote_mutation_active=0
    trap - ERR INT TERM
    log_info "Staging run complete (${mode}). Live systemd/sshd/nft/docker actions skipped by design."
  elif [ "$mode" = "check" ]; then
    trap - ERR INT TERM
    log_info "Dry-run complete (--check). Zero files written and zero services modified."
  else
    # Live --apply steps below (only reached when staging_mode=0 and mode=apply and uid=0)

    file_changed() {
      grep -qxF "$1" "$PREPARE_HOST_CHANGED_TRACK_FILE" 2>/dev/null
    }

    log_info "Evaluating selective reloads for systemd units, journald, docker, nftables, and opt-in sshd..."

    if [ "$stage" = "full" ] && command -v systemd-tmpfiles >/dev/null 2>&1; then
      if file_changed "tmpfiles-secure-home" || [ ! -d /run/secure-home/secrets ]; then
        systemd-tmpfiles --create /etc/tmpfiles.d/secure-home.conf
      fi
    fi

    if command -v systemctl >/dev/null 2>&1; then
      local need_daemon_reload=0
      if file_changed "nftables-table-scoped-dropin" || file_changed "autologin-disabled"; then
        need_daemon_reload=1
      fi
      if [ "$stage" = "full" ]; then
        if file_changed "systemd-secrets-mount" || ! systemctl is-active --quiet 'run-secure\x2dhome-secrets.mount' 2>/dev/null; then
          need_daemon_reload=1
        fi
      fi
      if [ "$need_daemon_reload" -eq 1 ]; then
        systemctl daemon-reload
      fi
      if [ "$stage" = "full" ]; then
        if file_changed "systemd-secrets-mount" || ! systemctl is-active --quiet 'run-secure\x2dhome-secrets.mount' 2>/dev/null; then
          systemctl enable --now 'run-secure\x2dhome-secrets.mount'
        fi
      fi
      if file_changed "journald-secure-home" || ! systemctl is-active --quiet systemd-journald 2>/dev/null; then
        systemctl restart systemd-journald
      fi
      if file_changed "docker-daemon" && systemctl list-unit-files docker.service --no-legend 2>/dev/null | grep -q .; then
        systemctl restart docker
      fi
    fi

    # Reload sshd ONLY when explicitly opted in via --harden-ssh AND drop-in changed
    if [ "$harden_ssh" -eq 1 ] && command -v sshd >/dev/null 2>&1; then
      if file_changed "sshd-hardening"; then
        sshd -t
        systemctl reload ssh 2>/dev/null || systemctl reload sshd
      fi
    fi

    # Apply nftables ONLY when nftables.conf changed or table inet secure_home_host is unloaded
    if command -v nft >/dev/null 2>&1; then
      local need_nft_reload=0
      if file_changed "nftables-home-pi"; then
        need_nft_reload=1
      elif ! nft list table inet secure_home_host >/dev/null 2>&1; then
        need_nft_reload=1
      fi

      if [ "$need_nft_reload" -eq 1 ]; then
        nft -c -f /etc/nftables.conf
        nft -f /etc/nftables.conf
        systemctl enable --now nftables.service
      else
        log_info "nftables.conf unchanged and table inet secure_home_host already loaded (skipping reload)."
      fi
    fi

    # Mandatory disabled units (zero need; port 111 RPC exposure) — verified post-disable!
    local service_verify_failed=0
    local unit
    for unit in rpcbind.socket rpcbind.service nfs-blkmap.service; do
      if ! disable_and_verify_unit "$unit"; then
        service_verify_failed=1
      fi
    done
    # Verify port 111 is closed AFTER both rpcbind.socket and rpcbind.service are masked.
    if ! verify_port_111_closed; then
      service_verify_failed=1
    fi

    # Recommended opt-in hardening (USB serial dongle safety) — only after confirming zero dependencies
    if [ "$disable_modem_manager" -eq 1 ]; then
      if ! disable_and_verify_unit "ModemManager.service"; then
        service_verify_failed=1
      fi
    else
      log_info "ModemManager.service left unchanged (pass --disable-modem-manager after confirming zero operational dependencies)."
    fi

    # Owner-gated opt-in units (Bluetooth & Avahi retained by default)
    if [ "$disable_bluetooth" -eq 1 ]; then
      log_warn "Owner opted in to disabling bluetooth.service (retained by default for HA Bluetooth integrations)."
      if ! disable_and_verify_unit "bluetooth.service"; then
        service_verify_failed=1
      fi
    fi
    if [ "$disable_desktop" -eq 1 ]; then
      log_warn "Owner opted in to disabling lightdm.service and switching to multi-user.target."
      if ! disable_and_verify_unit "lightdm.service"; then
        service_verify_failed=1
      fi
      systemctl set-default multi-user.target
    fi
    if [ "$disable_printing" -eq 1 ]; then
      log_warn "Owner opted in to disabling printing (CUPS) units."
      for unit in cups.socket cups.service cups-browsed.service; do
        if ! disable_and_verify_unit "$unit"; then
          service_verify_failed=1
        fi
      done
    fi

    if [ "$service_verify_failed" -ne 0 ]; then
      log_err "One or more targeted host services failed post-disable verification."
      trap - ERR INT TERM
      handle_post_disable_verification_failure "$target_root" "$staging_mode" "$rollback_dir" "$rollback_script" "$rollback_timer_armed"
      rollback_timer_armed=0
      remote_mutation_active=0
      exit 1
    fi

    remote_mutation_active=0
    trap - ERR INT TERM
    log_info "Host baseline applied and verified cleanly. Run 'sudo bash deploy/pi/verify-host-readiness.sh' and 'sudo bash deploy/pi/check-drift.sh' next."
    if [ -n "$rollback_dir" ] && [ "$no_nft_rollback" -eq 0 ]; then
      log_warn "Remember to verify a second SSH session and cancel the 120s rollback timer: sudo systemctl stop secure-home-remote-rollback.timer"
    fi
    log_info "Reminder: NO containers were started and NO secrets were written."
  fi
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  main "$@"
fi
