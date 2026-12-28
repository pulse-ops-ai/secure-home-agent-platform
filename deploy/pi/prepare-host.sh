#!/usr/bin/env bash
#
# prepare-host.sh — idempotent Raspberry Pi 5 (Debian 13 arm64) host-baseline
# configuration applier with dry-run (--check) and offline staging (--root) support.
#
# SAFETY INVARIANTS:
#   - Refuses all writes unless --apply is explicitly passed (use --check for dry-run).
#   - Supports --root <staging-dir> for safe offline disposable-fixture testing;
#     never calls systemctl, sshd, nft, adduser, or touches paths outside --root.
#   - Enforces SSH public-key presence preflight (~/.ssh/authorized_keys) BEFORE
#     installing /etc/ssh/sshd_config.d/00-secure-home-hardening.conf.
#   - Refuses to apply RFC 5737 TEST-NET-1 (192.0.2.0/24) to a live host firewall.
#   - Arms a 120-second rollback timer before applying nftables on a live host
#     unless --no-nft-rollback is explicitly supplied.
#   - NEVER starts containers, NEVER writes/reads secrets, NEVER installs Home Assistant.
#   - NEVER disables bluetooth, avahi-daemon, lightdm, or cups unless explicitly opted in.
#   - Records non-secret Git SHA + template/installed SHA-256 provenance in
#     <root>/opt/secure-home/provenance.json.
#
# Governed by deploy/AGENTS.md, docs/operations/pi-deployment-baseline.md, and
# docs/operations/pi-recovery-and-reproducibility.md.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
MANIFEST_PATH="${REPO_ROOT}/deploy/pi/host-baseline.manifest.json"

MODE=""
TARGET_ROOT="/"
LAN_SUBNET=""
OPERATOR_USER=""
OVERRIDE_UID=""
OVERRIDE_GID=""
ENABLE_MEMORY_CGROUP=0
DISABLE_MODEM_MANAGER=0
DISABLE_BLUETOOTH=0
DISABLE_DESKTOP=0
DISABLE_CUPS=0
NO_NFT_ROLLBACK=0

usage() {
  cat <<'EOF'
Usage: bash deploy/pi/prepare-host.sh (--check | --apply) [options]

Required mode (choose exactly one):
  --check, --dry-run          Preview planned actions and run preflights without writing
  --apply                     Apply host baseline idempotently to --root

Options:
  --root <dir>                Target root directory (default: /; non-/ enables offline staging mode)
  --manifest <path>           Override host-baseline.manifest.json path
  --operator-user <user>      Operator account checked for ~/.ssh/authorized_keys before SSH hardening
  --lan-subnet <cidr>         IPv4 CIDR for /etc/nftables.conf LAN_SUBNET (required on live /)
  --uid <num>                 Override numeric secure-home UID for tmpfs mount unit
  --gid <num>                 Override numeric secure-home GID for tmpfs mount unit
  --enable-memory-cgroup      Idempotently append cgroup_enable=memory cgroup_memory=1 to cmdline.txt
  --disable-modem-manager     Recommended opt-in: disable/mask ModemManager.service (live / only)
  --disable-bluetooth         Owner-gated opt-in: disable/mask bluetooth.service (live / only)
  --disable-desktop           Owner-gated opt-in: disable/mask lightdm.service + set multi-user.target
  --disable-cups              Owner-gated opt-in: disable/mask cups*.service/socket (live / only)
  --no-nft-rollback           Skip 120s systemd-run nftables rollback timer (local console only)
  -h, --help                  Show this help text
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --check|--dry-run)
      if [ -n "$MODE" ] && [ "$MODE" != "check" ]; then
        printf 'Cannot combine --check and --apply\n' >&2
        exit 2
      fi
      MODE="check"
      shift
      ;;
    --apply)
      if [ -n "$MODE" ] && [ "$MODE" != "apply" ]; then
        printf 'Cannot combine --check and --apply\n' >&2
        exit 2
      fi
      MODE="apply"
      shift
      ;;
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
    --operator-user)
      [ "$#" -ge 2 ] || { printf 'Missing argument for --operator-user\n' >&2; exit 2; }
      OPERATOR_USER="$2"
      shift 2
      ;;
    --lan-subnet)
      [ "$#" -ge 2 ] || { printf 'Missing argument for --lan-subnet\n' >&2; exit 2; }
      LAN_SUBNET="$2"
      shift 2
      ;;
    --uid)
      [ "$#" -ge 2 ] || { printf 'Missing argument for --uid\n' >&2; exit 2; }
      OVERRIDE_UID="$2"
      shift 2
      ;;
    --gid)
      [ "$#" -ge 2 ] || { printf 'Missing argument for --gid\n' >&2; exit 2; }
      OVERRIDE_GID="$2"
      shift 2
      ;;
    --enable-memory-cgroup)
      ENABLE_MEMORY_CGROUP=1
      shift
      ;;
    --disable-modem-manager)
      DISABLE_MODEM_MANAGER=1
      shift
      ;;
    --disable-bluetooth)
      DISABLE_BLUETOOTH=1
      shift
      ;;
    --disable-desktop)
      DISABLE_DESKTOP=1
      shift
      ;;
    --disable-cups)
      DISABLE_CUPS=1
      shift
      ;;
    --no-nft-rollback)
      NO_NFT_ROLLBACK=1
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

if [ -z "$MODE" ]; then
  printf 'Refusing to run without an explicit mode: pass --check (dry-run) or --apply.\n' >&2
  usage >&2
  exit 2
fi

if ! command -v python3 >/dev/null 2>&1; then
  printf 'python3 is required to run prepare-host.sh\n' >&2
  exit 2
fi

if [ ! -f "$MANIFEST_PATH" ]; then
  printf 'Baseline manifest not found: %s\n' "$MANIFEST_PATH" >&2
  exit 2
fi

# Normalize TARGET_ROOT (strip trailing slash unless it is /).
if [ "$TARGET_ROOT" != "/" ]; then
  TARGET_ROOT="${TARGET_ROOT%/}"
  if [ ! -d "$TARGET_ROOT" ]; then
    printf 'Target --root directory does not exist: %s\n' "$TARGET_ROOT" >&2
    exit 2
  fi
  TARGET_ROOT="$(cd "$TARGET_ROOT" && pwd)"
fi

STAGING_MODE=0
if [ "$TARGET_ROOT" != "/" ]; then
  STAGING_MODE=1
fi

log_info() { printf '  [INFO]    %s\n' "$1"; }
log_warn() { printf '  [WARN]    %s\n' "$1"; }
log_err()  { printf '  [ERROR]   %s\n' "$1" >&2; }

printf '== prepare-host.sh (mode=%s, staging=%s) ==\n' "$MODE" "$STAGING_MODE"
if [ "$STAGING_MODE" -eq 1 ]; then
  log_info "OFFLINE STAGING MODE: root=${TARGET_ROOT} (zero live host/systemd/container side effects)"
fi

# ---------------------------------------------------------------------------
# Preflight 1: Live root privilege check
# ---------------------------------------------------------------------------

if [ "$STAGING_MODE" -eq 0 ] && [ "$MODE" = "apply" ] && [ "$(id -u)" -ne 0 ]; then
  log_err "Live --apply against / requires root privileges (run with sudo)."
  exit 1
fi

# ---------------------------------------------------------------------------
# Preflight 2: LAN_SUBNET validation
# ---------------------------------------------------------------------------

if [ -z "$LAN_SUBNET" ]; then
  if [ "$STAGING_MODE" -eq 0 ]; then
    log_err "Live host requires --lan-subnet <CIDR> (refusing RFC 5737 placeholder 192.0.2.0/24 on /)."
    exit 1
  fi
  LAN_SUBNET="192.0.2.0/24"
fi

if ! python3 - "$LAN_SUBNET" <<'PY'
import ipaddress, sys
try:
    net = ipaddress.IPv4Network(sys.argv[1], strict=False)
    if net.prefixlen < 8 or net.prefixlen > 30:
        sys.exit(1)
except Exception:
    sys.exit(1)
PY
then
  log_err "Invalid IPv4 CIDR for --lan-subnet: ${LAN_SUBNET}"
  exit 2
fi

if [ "$STAGING_MODE" -eq 0 ] && [ "$LAN_SUBNET" = "192.0.2.0/24" ]; then
  log_err "Refusing RFC 5737 TEST-NET-1 placeholder (192.0.2.0/24) on a live host."
  exit 1
fi

# ---------------------------------------------------------------------------
# Preflight 3: Mandatory SSH public-key presence check (prevents SSH lockout)
# ---------------------------------------------------------------------------

if [ -z "$OPERATOR_USER" ]; then
  if [ "$STAGING_MODE" -eq 0 ] && [ -n "${SUDO_USER:-}" ] && [ "${SUDO_USER}" != "root" ]; then
    OPERATOR_USER="${SUDO_USER}"
  else
    log_err "Missing --operator-user <user> for mandatory SSH authorized_keys preflight."
    exit 1
  fi
fi

if [ "$OPERATOR_USER" = "root" ] || [ "$OPERATOR_USER" = "secure-home" ]; then
  log_err "Operator user cannot be '${OPERATOR_USER}' (must be a non-root human operator account)."
  exit 1
fi

if ! printf '%s' "$OPERATOR_USER" | grep -qE '^[a-z_][a-z0-9_-]{0,31}$'; then
  log_err "Invalid operator username syntax: ${OPERATOR_USER}"
  exit 2
fi

if [ "$STAGING_MODE" -eq 1 ]; then
  AUTH_KEYS_PATH="${TARGET_ROOT}/home/${OPERATOR_USER}/.ssh/authorized_keys"
else
  op_home="$(getent passwd "$OPERATOR_USER" 2>/dev/null | awk -F: '{print $6}' || true)"
  if [ -z "$op_home" ]; then
    log_err "Operator user '${OPERATOR_USER}' does not exist on this host."
    exit 1
  fi
  AUTH_KEYS_PATH="${op_home}/.ssh/authorized_keys"
fi

if [ ! -r "$AUTH_KEYS_PATH" ]; then
  log_err "SSH key preflight FAILED: ${AUTH_KEYS_PATH} is missing or unreadable. Refusing to harden sshd."
  exit 1
fi

if ! grep -qE '^(ssh-(ed25519|rsa)|ecdsa-sha2-nistp(256|384|521)|sk-(ssh-ed25519|ecdsa-sha2-nistp256)@openssh\.com)[[:space:]]+[A-Za-z0-9+/=]{20,}' "$AUTH_KEYS_PATH"; then
  log_err "SSH key preflight FAILED: ${AUTH_KEYS_PATH} contains no valid SSH public key. Refusing to harden sshd."
  exit 1
fi
log_info "SSH public-key preflight passed for operator '${OPERATOR_USER}'"

# ---------------------------------------------------------------------------
# Preflight 4: Resolve secure-home UID/GID
# ---------------------------------------------------------------------------

if [ "$STAGING_MODE" -eq 0 ]; then
  if ! id -u secure-home >/dev/null 2>&1; then
    if [ "$MODE" = "apply" ]; then
      log_info "Creating unprivileged system user secure-home (/usr/sbin/nologin)"
      adduser --system --group --no-create-home --shell /usr/sbin/nologin secure-home
    else
      log_info "PLAN: create unprivileged system user secure-home (/usr/sbin/nologin)"
    fi
  fi
  RESOLVED_UID="${OVERRIDE_UID:-$(id -u secure-home 2>/dev/null || echo 65532)}"
  RESOLVED_GID="${OVERRIDE_GID:-$(id -g secure-home 2>/dev/null || echo 65532)}"
else
  RESOLVED_UID="${OVERRIDE_UID:-65532}"
  RESOLVED_GID="${OVERRIDE_GID:-65532}"
fi

case "$RESOLVED_UID:$RESOLVED_GID" in
  *[!0-9:]*)
    log_err "UID and GID must be numeric integers (got uid=${RESOLVED_UID}, gid=${RESOLVED_GID})"
    exit 2
    ;;
esac

# ---------------------------------------------------------------------------
# Preflight 5: Validate template SHA-256 parity before applying anything
# ---------------------------------------------------------------------------

git_commit="$(git -C "$REPO_ROOT" rev-parse HEAD 2>/dev/null || echo "unknown")"

# Execute deterministic directory creation, file rendering/installation, cmdline
# inspection, and provenance recording via Python (avoids shell escaping pitfalls
# with systemd \x2d unit filenames and ensures atomic idempotency).
python3 - \
  "$REPO_ROOT" \
  "$MANIFEST_PATH" \
  "$TARGET_ROOT" \
  "$MODE" \
  "$STAGING_MODE" \
  "$LAN_SUBNET" \
  "$RESOLVED_UID" \
  "$RESOLVED_GID" \
  "$ENABLE_MEMORY_CGROUP" \
  "$git_commit" <<'PY'
import datetime
import grp
import hashlib
import json
import os
import pwd
import re
import shutil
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
    uid_str,
    gid_str,
    enable_mem_cgroup_flag,
    git_commit,
) = sys.argv[1:]

repo_root = Path(repo_root_str)
manifest_path = Path(manifest_path_str)
target_root = Path(target_root_str)
is_apply = mode == "apply"
is_staging = staging_flag == "1"
enable_mem_cgroup = enable_mem_cgroup_flag == "1"
is_root_uid = os.geteuid() == 0

manifest_bytes = manifest_path.read_bytes()
manifest_sha256 = hashlib.sha256(manifest_bytes).hexdigest()
manifest = json.loads(manifest_bytes.decode("utf-8"))

def map_path(abs_target: str) -> Path:
    rel = abs_target.lstrip("/")
    return Path("/") / rel if not is_staging else target_root / rel

def chown_if_live(path: Path, owner: str, group: str) -> None:
    if is_staging or not is_root_uid:
        return
    u = pwd.getpwnam(owner).pw_uid
    g = grp.getgrnam(group).gr_gid
    os.chown(path, u, g)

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
    dpath = map_path(dspec["path"])
    mode_int = int(dspec["mode"], 8)
    if not dpath.exists():
        if is_apply:
            dpath.mkdir(parents=True, exist_ok=True)
            os.chmod(dpath, mode_int)
            chown_if_live(dpath, dspec["owner"], dspec["group"])
            print(f"  [CREATED] dir  {dspec['path']} (mode {dspec['mode']})")
        else:
            print(f"  [PLAN]    create dir {dspec['path']} ({dspec['owner']}:{dspec['group']} mode {dspec['mode']})")
    else:
        cur_mode = f"{os.stat(dpath).st_mode & 0o7777:04o}"
        if cur_mode != dspec["mode"]:
            if is_apply:
                os.chmod(dpath, mode_int)
                chown_if_live(dpath, dspec["owner"], dspec["group"])
                print(f"  [UPDATED] dir  {dspec['path']} (mode {cur_mode} -> {dspec['mode']})")
            else:
                print(f"  [PLAN]    chmod dir {dspec['path']} ({cur_mode} -> {dspec['mode']})")
        else:
            if is_apply:
                chown_if_live(dpath, dspec["owner"], dspec["group"])
            print(f"  [UNCHANGED] dir {dspec['path']} (mode {dspec['mode']})")

# 3. Managed host configuration files
provenance_files = []
for entry in manifest["managed_files"]:
    tpl_path = repo_root / entry["template_path"]
    raw_text = tpl_path.read_text(encoding="utf-8")
    rendered_text = raw_text

    if entry["render_mode"] == "parameterized":
        if entry["id"] == "nftables-home-pi":
            rendered_text, count = re.subn(
                r"^(define\s+LAN_SUBNET\s*=\s*)192\.0\.2\.0/24\b",
                rf"\g<1>{lan_subnet}",
                rendered_text,
                count=1,
                flags=re.M,
            )
            if count != 1:
                print("  [ERROR]   Failed to substitute LAN_SUBNET in nftables template", file=sys.stderr)
                sys.exit(1)
        elif entry["id"] == "systemd-secrets-mount":
            rendered_text = rendered_text.replace("@SECURE_HOME_UID@", uid_str).replace(
                "@SECURE_HOME_GID@", gid_str
            )

    rendered_bytes = rendered_text.encode("utf-8")
    rendered_sha = hashlib.sha256(rendered_bytes).hexdigest()
    dst_path = map_path(entry["target_path"])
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
                os.replace(tmp_name, dst_path)
            except Exception:
                if os.path.exists(tmp_name):
                    os.unlink(tmp_name)
                raise
            print(f"  [INSTALLED] file {entry['target_path']} (mode {entry['mode']}, sha256={rendered_sha[:12]}..)")
        else:
            os.chmod(dst_path, mode_int)
            chown_if_live(dst_path, entry["owner"], entry["group"])
            print(f"  [CHMOD]     file {entry['target_path']} (mode {entry['mode']})")
    else:
        action = "install" if needs_write else "chmod"
        print(f"  [PLAN]      {action} file {entry['target_path']} ({entry['owner']}:{entry['group']} mode {entry['mode']}, sha256={rendered_sha[:12]}..)")

    provenance_files.append(
        {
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
    )

# 4. Kernel memory cgroup cmdline check / optional safe update
cmdline_path = map_path(manifest["kernel_requirements"]["cmdline_path"])
req_params = manifest["kernel_requirements"]["required_cmdline_params"]
if cmdline_path.is_file():
    cmdline_raw = cmdline_path.read_text(encoding="utf-8").strip()
    tokens = cmdline_raw.split()
    missing_params = [p for p in req_params if p not in tokens]
    if not missing_params:
        print(f"  [UNCHANGED] kernel cmdline already includes {' '.join(req_params)}")
    elif enable_mem_cgroup:
        new_cmdline = " ".join(tokens + missing_params) + "\n"
        if is_apply:
            backup_path = Path(f"{cmdline_path}.bak")
            if not backup_path.exists():
                shutil.copy2(cmdline_path, backup_path)
            cmdline_path.write_text(new_cmdline, encoding="utf-8")
            print(f"  [UPDATED]   kernel cmdline updated with {' '.join(missing_params)} (REBOOT REQUIRED)")
        else:
            print(f"  [PLAN]      append {' '.join(missing_params)} to {manifest['kernel_requirements']['cmdline_path']} (REBOOT REQUIRED)")
    else:
        print(
            f"  [WARN]      kernel cmdline lacks {' '.join(missing_params)} — Docker memory limits are unenforced until enabled "
            "(re-run with --enable-memory-cgroup or update /boot/firmware/cmdline.txt and reboot)"
        )
else:
    print(f"  [INFO]      {manifest['kernel_requirements']['cmdline_path']} not present under target root (skipped cmdline update)")

# 5. Non-secret provenance manifest (/opt/secure-home/provenance.json)
prov_path = map_path("/opt/secure-home/provenance.json")
stable_payload = {
    "schema_version": "1.0.0",
    "git_commit": git_commit,
    "manifest_sha256": manifest_sha256,
    "staging_mode": is_staging,
    "target_root_label": "<staging>" if is_staging else "/",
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
        chown_if_live(Path(tmp_name), "root", "secure-home")
        os.replace(tmp_name, prov_path)
    except Exception:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
        raise
    print("  [WRITTEN]   provenance /opt/secure-home/provenance.json (mode 0644)")
else:
    print("  [PLAN]      write non-secret provenance /opt/secure-home/provenance.json (mode 0644)")
PY

# ---------------------------------------------------------------------------
# Live-host service/daemon reloads (NEVER executed in --root staging or --check)
# ---------------------------------------------------------------------------

if [ "$STAGING_MODE" -eq 1 ]; then
  log_info "Staging run complete (${MODE}). Live systemd/sshd/nft/docker actions skipped by design."
  exit 0
fi

if [ "$MODE" = "check" ]; then
  log_info "Dry-run complete (--check). Zero files written and zero services modified."
  exit 0
fi

# Live --apply steps below (only reached when STAGING_MODE=0 and MODE=apply and uid=0)

log_info "Validating and reloading systemd units, sshd, journald, docker, and nftables..."

if command -v systemd-tmpfiles >/dev/null 2>&1; then
  systemd-tmpfiles --create /etc/tmpfiles.d/secure-home.conf
fi

if command -v systemctl >/dev/null 2>&1; then
  systemctl daemon-reload
  systemctl enable --now 'run-secure\x2dhome-secrets.mount'
  systemctl restart systemd-journald
  if systemctl list-unit-files docker.service --no-legend 2>/dev/null | grep -q .; then
    systemctl restart docker
  fi
fi

if command -v sshd >/dev/null 2>&1; then
  sshd -t
  systemctl reload ssh 2>/dev/null || systemctl reload sshd
fi

if command -v nft >/dev/null 2>&1; then
  nft -c -f /etc/nftables.conf
  if [ "$NO_NFT_ROLLBACK" -eq 0 ] && command -v systemd-run >/dev/null 2>&1; then
    log_warn "Arming 120-second nftables rollback timer (unit: nft-rollback)."
    log_warn "Verify a second SSH session works, then cancel with: sudo systemctl stop nft-rollback.timer"
    systemd-run --unit=nft-rollback --on-active=120s /usr/sbin/nft delete table inet secure_home_host >/dev/null 2>&1 || true
  fi
  nft -f /etc/nftables.conf
  systemctl enable --now nftables.service
fi

# Mandatory disabled units (zero need; port 111 RPC exposure)
disable_unit_if_present() {
  local unit="$1"
  if systemctl list-unit-files "$unit" --no-legend 2>/dev/null | grep -q .; then
    systemctl disable --now "$unit" || true
    systemctl mask "$unit" || true
    log_info "Disabled and masked unit: ${unit}"
  fi
}

for unit in rpcbind.socket rpcbind.service nfs-blkmap.service; do
  disable_unit_if_present "$unit"
done

# Recommended opt-in hardening (USB serial dongle safety)
if [ "$DISABLE_MODEM_MANAGER" -eq 1 ]; then
  disable_unit_if_present "ModemManager.service"
else
  log_info "ModemManager.service left unchanged (pass --disable-modem-manager for recommended USB serial dongle hardening)."
fi

# Owner-gated opt-in units (NEVER disabled by default)
if [ "$DISABLE_BLUETOOTH" -eq 1 ]; then
  log_warn "Owner opted in to disabling bluetooth.service (may affect future HA Bluetooth integrations)."
  disable_unit_if_present "bluetooth.service"
fi
if [ "$DISABLE_DESKTOP" -eq 1 ]; then
  log_warn "Owner opted in to disabling lightdm.service and switching to multi-user.target."
  disable_unit_if_present "lightdm.service"
  systemctl set-default multi-user.target
fi
if [ "$DISABLE_CUPS" -eq 1 ]; then
  log_warn "Owner opted in to disabling CUPS printing units."
  for unit in cups.socket cups.service cups-browsed.service; do
    disable_unit_if_present "$unit"
  done
fi

log_info "Host baseline applied cleanly. Run 'sudo bash deploy/pi/verify-host-readiness.sh' and 'sudo bash deploy/pi/check-drift.sh' next."
log_info "Reminder: NO containers were started and NO secrets were written."
