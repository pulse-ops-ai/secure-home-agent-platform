#!/usr/bin/env bash
#
# backup-verify.sh — encrypted backup creation, SHA-256 manifest verification,
# SQLite WAL-safe snapshot + PRAGMA integrity_check, and isolated staging restore.
#
# SAFETY INVARIANTS:
#   - NEVER copies or archives /run/secure-home/secrets or secret-shaped files.
#   - Uses WAL-safe SQLite Online Backup API (sqlite3 `.backup` or Python stdlib
#     `sqlite3.Connection.backup`), NEVER raw file copy of active SQLite/WAL DBs.
#   - Runs `PRAGMA integrity_check` before archiving AND after restoring.
#   - Refuses to restore into `/` (strictly requires an isolated staging dir).
#   - Rejects archive path traversal (`..`, absolute paths, escaping symlinks).
#   - Supports --dry-run (writes zero files) and --root <fixture-dir> for offline
#     disposable-fixture verification.
#   - Encrypts archives with `gpg` (AES256 symmetric in isolated temp GNUPGHOME),
#     `age` (when installed), or `openssl` (AES-256-CBC + PBKDF2).
#
# Usage:
#   Create:
#     bash deploy/pi/backup-verify.sh --mode create --root <dir> --out-dir <dir> \
#       --key-file <passphrase-file> [--cipher gpg|age|openssl] [--name <prefix>] [--dry-run]
#
#   Verify & restore into staging:
#     bash deploy/pi/backup-verify.sh --mode verify --archive <path.enc> \
#       --key-file <passphrase-file> --restore-dir <staging-dir> [--cipher gpg|age|openssl]
#
# Governed by deploy/AGENTS.md, docs/operations/pi-deployment-baseline.md, and
# docs/operations/pi-recovery-and-reproducibility.md.

set -euo pipefail

MODE=""
SOURCE_ROOT=""
OUT_DIR=""
ARCHIVE_PATH=""
RESTORE_DIR=""
KEY_FILE=""
CIPHER="gpg"
BACKUP_NAME="secure-home-backup"
DRY_RUN=0

usage() {
  cat <<'EOF'
Usage: bash deploy/pi/backup-verify.sh --mode <create|verify> [options]

Modes:
  --mode create               Snapshot SQLite DBs + non-secret config, encrypt, and emit SHA-256 manifest
  --mode verify               Verify archive SHA-256, decrypt, verify member hashes, restore to staging, run SQLite integrity_check

Options:
  --root <dir>                Source root containing opt/secure-home & var/lib/secure-home (required for create)
  --out-dir <dir>             Destination directory for encrypted archive + manifest (required for create)
  --archive <path>            Path to encrypted backup archive (.enc) (required for verify)
  --restore-dir <dir>         Isolated staging directory for verified restore (required for verify; never /)
  --key-file <path>           File containing symmetric passphrase (strictly operator/fixture managed)
  --cipher <gpg|age|openssl>  Encryption backend (default: gpg)
  --name <prefix>             Archive filename prefix (default: secure-home-backup)
  --dry-run                   Plan backup inventory without creating or writing any files (create mode)
  -h, --help                  Show this help text
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --mode)
      [ "$#" -ge 2 ] || { printf 'Missing argument for --mode\n' >&2; exit 2; }
      MODE="$2"
      shift 2
      ;;
    --root)
      [ "$#" -ge 2 ] || { printf 'Missing argument for --root\n' >&2; exit 2; }
      SOURCE_ROOT="$2"
      shift 2
      ;;
    --out-dir)
      [ "$#" -ge 2 ] || { printf 'Missing argument for --out-dir\n' >&2; exit 2; }
      OUT_DIR="$2"
      shift 2
      ;;
    --archive)
      [ "$#" -ge 2 ] || { printf 'Missing argument for --archive\n' >&2; exit 2; }
      ARCHIVE_PATH="$2"
      shift 2
      ;;
    --restore-dir)
      [ "$#" -ge 2 ] || { printf 'Missing argument for --restore-dir\n' >&2; exit 2; }
      RESTORE_DIR="$2"
      shift 2
      ;;
    --key-file)
      [ "$#" -ge 2 ] || { printf 'Missing argument for --key-file\n' >&2; exit 2; }
      KEY_FILE="$2"
      shift 2
      ;;
    --cipher)
      [ "$#" -ge 2 ] || { printf 'Missing argument for --cipher\n' >&2; exit 2; }
      CIPHER="$2"
      shift 2
      ;;
    --name)
      [ "$#" -ge 2 ] || { printf 'Missing argument for --name\n' >&2; exit 2; }
      BACKUP_NAME="$2"
      shift 2
      ;;
    --dry-run)
      DRY_RUN=1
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

case "$MODE" in
  create|verify) ;;
  *)
    printf 'Invalid or missing --mode (expected create or verify)\n' >&2
    usage >&2
    exit 2
    ;;
esac

case "$CIPHER" in
  gpg|age|openssl) ;;
  *)
    printf 'Unsupported --cipher: %s (expected gpg, age, or openssl)\n' "$CIPHER" >&2
    exit 2
    ;;
esac

if ! command -v python3 >/dev/null 2>&1; then
  printf 'python3 is required to run backup-verify.sh\n' >&2
  exit 2
fi

check_cipher_bin() {
  if ! command -v "$CIPHER" >/dev/null 2>&1; then
    printf 'Selected cipher binary not found on PATH: %s\n' "$CIPHER" >&2
    exit 2
  fi
}

encrypt_file() {
  local src="$1" dst="$2" keyfile="$3"
  case "$CIPHER" in
    gpg)
      local gpghome
      gpghome="$(mktemp -d)"
      chmod 0700 "$gpghome"
      GNUPGHOME="$gpghome" gpg --batch --yes --pinentry-mode loopback \
        --symmetric --cipher-algo AES256 \
        --passphrase-file "$keyfile" \
        --output "$dst" "$src" >/dev/null 2>&1
      rm -rf "$gpghome"
      ;;
    age)
      # Uses age recipient/identity file or passphrase depending on keyfile content.
      age -r "$(head -n 1 "$keyfile")" -o "$dst" "$src"
      ;;
    openssl)
      openssl enc -aes-256-cbc -pbkdf2 -salt -in "$src" -out "$dst" -pass "file:${keyfile}"
      ;;
  esac
}

decrypt_file() {
  local src="$1" dst="$2" keyfile="$3"
  case "$CIPHER" in
    gpg)
      local gpghome
      gpghome="$(mktemp -d)"
      chmod 0700 "$gpghome"
      local rc=0
      GNUPGHOME="$gpghome" gpg --batch --yes --pinentry-mode loopback \
        --decrypt --passphrase-file "$keyfile" \
        --output "$dst" "$src" >/dev/null 2>&1 || rc=$?
      rm -rf "$gpghome"
      return "$rc"
      ;;
    age)
      age -d -i "$keyfile" -o "$dst" "$src"
      ;;
    openssl)
      openssl enc -d -aes-256-cbc -pbkdf2 -in "$src" -out "$dst" -pass "file:${keyfile}"
      ;;
  esac
}

WORK_DIR="$(mktemp -d)"
cleanup() {
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

# ---------------------------------------------------------------------------
# MODE: create
# ---------------------------------------------------------------------------

if [ "$MODE" = "create" ]; then
  if [ -z "$SOURCE_ROOT" ] || [ ! -d "$SOURCE_ROOT" ]; then
    printf 'create mode requires an existing --root <dir>\n' >&2
    exit 2
  fi
  if [ -z "$OUT_DIR" ]; then
    printf 'create mode requires --out-dir <dir>\n' >&2
    exit 2
  fi
  if [ "$DRY_RUN" -eq 0 ]; then
    if [ -z "$KEY_FILE" ] || [ ! -r "$KEY_FILE" ] || [ ! -s "$KEY_FILE" ]; then
      printf 'create mode requires a readable non-empty --key-file <path>\n' >&2
      exit 2
    fi
    check_cipher_bin
  fi

  SOURCE_ROOT="$(cd "$SOURCE_ROOT" && pwd)"
  STAGE_DIR="${WORK_DIR}/stage"
  mkdir -p "$STAGE_DIR"

  # Collect non-secret config + WAL-safe SQLite backups + integrity checks via Python.
  python3 - "$SOURCE_ROOT" "$STAGE_DIR" "$CIPHER" "$DRY_RUN" <<'PY'
import datetime
import hashlib
import json
import os
import re
import shutil
import sqlite3
import sys
from pathlib import Path

source_root = Path(sys.argv[1])
stage_dir = Path(sys.argv[2])
cipher = sys.argv[3]
dry_run = sys.argv[4] == "1"

FORBIDDEN_NAME_RE = re.compile(
    r"(^|/)\.env($|\.)|\.pem$|\.key$|\.p12$|\.pfx$|\.jks$"
    r"|(^|/)id_(rsa|ed25519)$"
    r"|(^|/)(ha_read_token|openfga_client_key|openfga_authn_config\.yaml|credentials\.json)$",
    re.I,
)

def is_forbidden(rel_posix: str) -> bool:
    if rel_posix.startswith("run/secure-home/secrets") or "/secrets/" in f"/{rel_posix}":
        return True
    return bool(FORBIDDEN_NAME_RE.search(rel_posix))

members = []
sqlite_checks = []

# 1. Non-secret config and provenance under opt/secure-home
opt_root = source_root / "opt" / "secure-home"
if opt_root.is_dir():
    for path in sorted(opt_root.rglob("*")):
        if not path.is_file() or path.is_symlink():
            continue
        rel = path.relative_to(source_root).as_posix()
        if is_forbidden(rel):
            print(f"  [EXCLUDE] forbidden secret-shaped path skipped: {rel}")
            continue
        if dry_run:
            print(f"  [PLAN]    include config file: {rel}")
            continue
        dst = stage_dir / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(path, dst)
        data = dst.read_bytes()
        members.append(
            {
                "path": rel,
                "kind": "config",
                "size_bytes": len(data),
                "sha256": hashlib.sha256(data).hexdigest(),
            }
        )

# 2. SQLite databases under var/lib/secure-home/openfga/*.db (WAL-safe Online Backup API)
openfga_dir = source_root / "var" / "lib" / "secure-home" / "openfga"
if openfga_dir.is_dir():
    for db_path in sorted(openfga_dir.glob("*.db")):
        if not db_path.is_file() or db_path.is_symlink():
            continue
        rel = db_path.relative_to(source_root).as_posix()
        if dry_run:
            print(f"  [PLAN]    online SQLite snapshot + PRAGMA integrity_check: {rel}")
            continue
        dst = stage_dir / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        src_conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
        dst_conn = sqlite3.connect(str(dst))
        try:
            src_conn.backup(dst_conn)
        finally:
            dst_conn.close()
            src_conn.close()

        # Verify snapshot integrity before archiving (fail closed).
        chk_conn = sqlite3.connect(f"file:{dst}?mode=ro", uri=True)
        try:
            rows = chk_conn.execute("PRAGMA integrity_check;").fetchall()
        finally:
            chk_conn.close()
        result_str = ";".join(str(r[0]) for r in rows)
        if rows != [("ok",)]:
            print(f"  [ERROR]   SQLite PRAGMA integrity_check failed on {rel}: {result_str}", file=sys.stderr)
            sys.exit(1)

        data = dst.read_bytes()
        members.append(
            {
                "path": rel,
                "kind": "sqlite_db",
                "size_bytes": len(data),
                "sha256": hashlib.sha256(data).hexdigest(),
                "integrity_check": "ok",
            }
        )
        sqlite_checks.append({"path": rel, "integrity_check": "ok"})
        print(f"  [SNAP]    SQLite WAL-safe snapshot verified (PRAGMA integrity_check=ok): {rel}")

if dry_run:
    print("  [DRY-RUN] Backup plan complete. Zero files written.")
    sys.exit(0)

if not members:
    print("  [ERROR]   No eligible config or SQLite database files found under --root", file=sys.stderr)
    sys.exit(1)

manifest = {
    "schema_version": "1.0.0",
    "created_at_utc": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    "cipher": cipher,
    "secrets_excluded": True,
    "sqlite_checks": sqlite_checks,
    "members": members,
}
(stage_dir / "backup-manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
print(f"  [STAGED]  {len(members)} member(s) staged with backup-manifest.json")
PY

  if [ "$DRY_RUN" -eq 1 ]; then
    exit 0
  fi

  mkdir -p "$OUT_DIR"
  OUT_DIR="$(cd "$OUT_DIR" && pwd)"

  PLAIN_TAR="${WORK_DIR}/${BACKUP_NAME}.tar.gz"
  ENC_ARCHIVE="${OUT_DIR}/${BACKUP_NAME}.tar.gz.enc"
  SHA_FILE="${ENC_ARCHIVE}.sha256"
  META_FILE="${OUT_DIR}/${BACKUP_NAME}.manifest.json"

  tar -C "$STAGE_DIR" -czf "$PLAIN_TAR" .
  encrypt_file "$PLAIN_TAR" "$ENC_ARCHIVE" "$KEY_FILE"
  chmod 0600 "$ENC_ARCHIVE"

  archive_sha="$(sha256sum "$ENC_ARCHIVE" | awk '{print $1}')"
  printf '%s  %s\n' "$archive_sha" "$(basename "$ENC_ARCHIVE")" > "$SHA_FILE"
  chmod 0644 "$SHA_FILE"

  python3 - "${STAGE_DIR}/backup-manifest.json" "$META_FILE" "$(basename "$ENC_ARCHIVE")" "$archive_sha" <<'PY'
import json, sys
from pathlib import Path
m = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
m["archive_filename"] = sys.argv[3]
m["archive_sha256"] = sys.argv[4]
Path(sys.argv[2]).write_text(json.dumps(m, indent=2) + "\n", encoding="utf-8")
PY
  chmod 0644 "$META_FILE"

  printf '  [CREATED] %s (sha256=%s)\n' "$ENC_ARCHIVE" "$archive_sha"
  printf '  [CHECKSUM] %s\n' "$SHA_FILE"
  printf '  [MANIFEST] %s\n' "$META_FILE"
  exit 0
fi

# ---------------------------------------------------------------------------
# MODE: verify (checksum -> decrypt -> safe extract -> manifest SHA-256 -> SQLite integrity)
# ---------------------------------------------------------------------------

if [ -z "$ARCHIVE_PATH" ] || [ ! -r "$ARCHIVE_PATH" ]; then
  printf 'verify mode requires a readable --archive <path.enc>\n' >&2
  exit 2
fi
if [ -z "$KEY_FILE" ] || [ ! -r "$KEY_FILE" ] || [ ! -s "$KEY_FILE" ]; then
  printf 'verify mode requires a readable non-empty --key-file <path>\n' >&2
  exit 2
fi
if [ -z "$RESTORE_DIR" ]; then
  printf 'verify mode requires --restore-dir <staging-dir>\n' >&2
  exit 2
fi

# Strictly refuse restoring onto live filesystem root /.
norm_restore="${RESTORE_DIR%/}"
if [ -z "$norm_restore" ] || [ "$norm_restore" = "/" ]; then
  printf 'Refusing to restore directly onto / — specify an isolated staging directory.\n' >&2
  exit 2
fi

check_cipher_bin

SHA_FILE="${ARCHIVE_PATH}.sha256"
if [ ! -r "$SHA_FILE" ]; then
  printf '  [ERROR]   Missing checksum file: %s\n' "$SHA_FILE" >&2
  exit 1
fi

expected_sha="$(awk '{print $1}' "$SHA_FILE")"
actual_sha="$(sha256sum "$ARCHIVE_PATH" | awk '{print $1}')"
if [ -z "$expected_sha" ] || [ "$expected_sha" != "$actual_sha" ]; then
  printf '  [ERROR]   Archive SHA-256 verification FAILED (expected=%s actual=%s)\n' "${expected_sha:-empty}" "$actual_sha" >&2
  exit 1
fi
printf '  [OK]      Encrypted archive SHA-256 verified (%s..)\n' "${actual_sha:0:12}"

DEC_TAR="${WORK_DIR}/decrypted.tar.gz"
if ! decrypt_file "$ARCHIVE_PATH" "$DEC_TAR" "$KEY_FILE"; then
  printf '  [ERROR]   Decryption failed for %s (wrong passphrase or tampered ciphertext)\n' "$ARCHIVE_PATH" >&2
  exit 1
fi
printf '  [OK]      Encrypted archive decrypted cleanly (%s)\n' "$CIPHER"

mkdir -p "$RESTORE_DIR"
RESTORE_DIR="$(cd "$RESTORE_DIR" && pwd)"

# Safe tar extraction + strict member SHA-256 verification + SQLite PRAGMA integrity_check.
python3 - "$DEC_TAR" "$RESTORE_DIR" <<'PY'
import hashlib
import json
import sqlite3
import sys
import tarfile
from pathlib import Path

tar_path = Path(sys.argv[1])
restore_dir = Path(sys.argv[2]).resolve()

with tarfile.open(tar_path, "r:gz") as tf:
    for member in tf.getmembers():
        name = member.name
        if name in (".", "./"):
            continue
        clean = name[2:] if name.startswith("./") else name
        if clean.startswith("/") or ".." in Path(clean).parts:
            print(f"  [ERROR]   Refusing unsafe tar member path: {name}", file=sys.stderr)
            sys.exit(1)
        if member.issym() or member.islnk():
            print(f"  [ERROR]   Refusing symlink/hardlink in backup archive: {name}", file=sys.stderr)
            sys.exit(1)
        target = (restore_dir / clean).resolve()
        if restore_dir not in target.parents and target != restore_dir:
            print(f"  [ERROR]   Tar member escapes restore root: {name}", file=sys.stderr)
            sys.exit(1)
    if sys.version_info >= (3, 12):
        tf.extractall(path=restore_dir, filter="data")
    else:
        tf.extractall(path=restore_dir)

manifest_path = restore_dir / "backup-manifest.json"
if not manifest_path.is_file():
    print("  [ERROR]   Restored archive is missing backup-manifest.json", file=sys.stderr)
    sys.exit(1)

manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
if manifest.get("schema_version") != "1.0.0":
    print(f"  [ERROR]   Unsupported backup manifest schema: {manifest.get('schema_version')!r}", file=sys.stderr)
    sys.exit(1)

members = manifest.get("members") or []
if not members:
    print("  [ERROR]   Backup manifest lists zero members", file=sys.stderr)
    sys.exit(1)

for entry in members:
    rel = entry["path"]
    if "secrets" in Path(rel).parts:
        print(f"  [ERROR]   Backup unexpectedly contains a secrets path: {rel}", file=sys.stderr)
        sys.exit(1)
    fpath = restore_dir / rel
    if not fpath.is_file():
        print(f"  [ERROR]   Missing restored member: {rel}", file=sys.stderr)
        sys.exit(1)
    actual = hashlib.sha256(fpath.read_bytes()).hexdigest()
    if actual != entry["sha256"]:
        print(
            f"  [ERROR]   Restored member SHA-256 mismatch for {rel} "
            f"(expected={entry['sha256'][:12]}.. actual={actual[:12]}..)",
            file=sys.stderr,
        )
        sys.exit(1)
    if entry.get("kind") == "sqlite_db":
        conn = sqlite3.connect(f"file:{fpath}?mode=ro", uri=True)
        try:
            rows = conn.execute("PRAGMA integrity_check;").fetchall()
        finally:
            conn.close()
        if rows != [("ok",)]:
            print(f"  [ERROR]   Restored SQLite integrity_check failed for {rel}: {rows}", file=sys.stderr)
            sys.exit(1)
        print(f"  [OK]      Restored SQLite DB verified (SHA-256 + PRAGMA integrity_check=ok): {rel}")
    else:
        print(f"  [OK]      Restored config verified (SHA-256): {rel}")

print(f"  [VERIFIED] Restored {len(members)} member(s) cleanly into staging dir: {restore_dir}")
PY
