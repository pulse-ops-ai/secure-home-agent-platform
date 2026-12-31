#!/usr/bin/env bash
#
# backup-verify.sh — encrypted backup creation, SHA-256 manifest verification,
# SQLite WAL-safe snapshot + PRAGMA integrity_check, and isolated staging restore.
#
# SAFETY INVARIANTS:
#   - NEVER copies or archives /run/secure-home/secrets or secret-shaped files.
#   - Uses WAL-safe SQLite Online Backup API (Python stdlib `sqlite3.Connection.backup`
#     via RFC 8089 `file://` URI), checkpoints to single-file DELETE mode, and
#     verifies `PRAGMA integrity_check` before archiving AND after restoring.
#   - Strictly validates `--name` (`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`, no `..`),
#     writes plaintext payloads strictly inside a private `umask 077` temp dir.
#   - Canonicalizes `--restore-dir` before `mkdir -p` and refuses `/` or live
#     system/secure-home roots.
#   - Rejects non-regular/non-dir tar members, path traversal, forbidden secret
#     paths, and any unlisted tar member not declared in `backup-manifest.json`.
#   - Supports `--dry-run` (writes zero files) and `--root <fixture-dir>` for
#     offline disposable-fixture verification.
#   - Encryption backends:
#       * `age` (PUBLIC-KEY-ONLY ON PI):
#           - `create` REQUIRES `--recipient-file <age-public-recipients.txt>`
#             containing `age1...` public recipient key(s) and FAILS CLOSED if
#             any `AGE-SECRET-KEY-` private key is present or `--key-file` is
#             passed! Encrypts via `age -e -R <recipient-file>` (zero key
#             material in `argv`; production Pi NEVER holds private recovery key).
#           - `verify` uses `--key-file <age-identity.txt>` (`age -d -i`)
#             strictly for off-host / workstation / disposable-fixture restore
#             verification (private identity stored in owner's 1Password vault).
#       * `gpg`: AES256 symmetric in private `$WORK_DIR/gnupg.*` dir; `--key-file`
#         contains symmetric passphrase.
#       * `openssl`: `aes-256-cbc -pbkdf2 -iter 100000`; `--key-file` contains
#         symmetric passphrase.
#
#   - INDEPENDENT INTEGRITY, AUTHENTICITY, & ROLLBACK PROTECTION (Finding D):
#       * `verify` FAILS CLOSED by default unless at least one independent trust
#         anchor is supplied:
#           1. `--expected-sha256 <64-hex>` (owner-custodied digest from 1Password / offline ledger;
#              provides BOTH integrity/forgery defense AND rollback resistance)
#           2. `--expected-manifest <external-path>` (owner-custodied outer `.manifest.json` stored
#              off-storage; provides integrity/forgery defense, rollback resistance, & inner parity)
#           3. `--allowed-signers <off-storage-path>` + `--signer-identity <id>`
#              (zero-dependency OpenSSH `ssh-keygen -Y verify`, namespace `secure-home-backup`,
#              paired with `--sign-key <ed25519-key>` on `create`; proves origin authenticity
#              against forgery & cross-filename swaps — pair with `--expected-sha256` /
#              `--expected-manifest` or unique timestamped `--name` + `created_at_utc` check
#              for full rollback resistance against an older genuinely signed archive!)
#       * Trusting an adjacent `.sha256` sidecar on the same storage is REFUSED
#         unless `--allow-adjacent-checksum-only` is explicitly passed (which logs
#         a loud security warning that bit-rot checks do not stop forgery or rollback).
#       * Verifies outer manifest <-> actual archive filename & SHA-256 <->
#         decrypted inner `backup-manifest.json` parity end-to-end.
#
# Usage:
#   Create (public-key age on Pi — preferred production backup posture):
#     bash deploy/pi/backup-verify.sh --mode create --root <dir> --out-dir <dir> \
#       --cipher age --recipient-file <age-public-recipients.txt> \
#       [--sign-key <ed25519-backup-signing-key>] [--name <prefix>] [--dry-run]
#
#   Create (symmetric gpg or openssl):
#     bash deploy/pi/backup-verify.sh --mode create --root <dir> --out-dir <dir> \
#       --cipher gpg|openssl --key-file <passphrase-file> \
#       [--sign-key <ed25519-backup-signing-key>] [--name <prefix>] [--dry-run]
#
#   Verify & restore into isolated staging (workstation / off-host / fixture):
#     bash deploy/pi/backup-verify.sh --mode verify --archive <path.enc> \
#       --key-file <age-identity-or-passphrase-file> --restore-dir <staging-dir> \
#       (--expected-sha256 <64-hex> | --expected-manifest <off-storage.manifest.json> | \
#        --allowed-signers <off-storage-allowed-signers> --signer-identity <id>) \
#       [--signature <path.sig>] [--cipher age|gpg|openssl]
#
# Governed by deploy/AGENTS.md, docs/operations/pi-deployment-baseline.md, and
# docs/operations/pi-recovery-and-reproducibility.md.

set -euo pipefail
umask 077

SIGN_NAMESPACE="secure-home-backup"

MODE=""
SOURCE_ROOT=""
OUT_DIR=""
ARCHIVE_PATH=""
RESTORE_DIR=""
KEY_FILE=""
RECIPIENT_FILE=""
SIGN_KEY=""
EXPECTED_SHA256=""
EXPECTED_MANIFEST=""
ALLOWED_SIGNERS=""
SIGNER_IDENTITY=""
SIGNATURE_PATH=""
ALLOW_ADJACENT_CHECKSUM_ONLY=0
CIPHER="gpg"
BACKUP_NAME="secure-home-backup"
DRY_RUN=0

usage() {
  cat <<'EOF'
Usage: bash deploy/pi/backup-verify.sh --mode <create|verify> [options]

Modes:
  --mode create               Snapshot SQLite DBs + non-secret config, encrypt, and emit SHA-256 manifest (+ optional OpenSSH .sig)
  --mode verify               Verify independent trust anchor(s), decrypt, verify outer<->inner manifest parity, restore to staging, run SQLite integrity_check

Options (create):
  --root <dir>                Source root containing opt/secure-home & var/lib/secure-home (required for create)
  --out-dir <dir>             Destination directory for encrypted archive + manifest (required for create)
  --recipient-file <path>     Public `age1...` recipients file for `--mode create --cipher age` (MUST NOT contain private keys)
  --key-file <path>           Passphrase file (gpg/openssl) or off-host age-keygen identity file (`verify --cipher age` only)
  --sign-key <path>           Optional dedicated Ed25519 SSH private key to sign outer .manifest.json via `ssh-keygen -Y sign`
                              (distinct from age decryption key; emits detached <manifest>.sig in namespace secure-home-backup)
  --cipher <age|gpg|openssl>  Encryption backend (default: gpg; use `age` + `--recipient-file` for public-key-only Pi backups)
  --name <prefix>             Archive filename prefix matching ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$ (no ..; default: secure-home-backup)
  --dry-run                   Plan backup inventory without creating or writing any files (create mode)

Options (verify — FAILS CLOSED unless an independent trust anchor is supplied):
  --archive <path>            Path to encrypted backup archive (.enc) (required for verify)
  --restore-dir <dir>         Isolated staging directory for verified restore (required for verify; never / or system roots)
  --expected-sha256 <64-hex>  Independent owner-custodied SHA-256 digest of the encrypted archive (forgery + rollback defense)
  --expected-manifest <path>  Independent owner-custodied outer .manifest.json stored off-storage (forgery + rollback + inner parity)
  --allowed-signers <path>    Off-storage OpenSSH allowed_signers file for `ssh-keygen -Y verify` (origin authenticity; pair with
                              --expected-sha256/--expected-manifest or timestamped --name + created_at_utc for rollback resistance)
  --signer-identity <id>      Expected OpenSSH signer principal identity (requires --allowed-signers)
  --signature <path>          Optional detached signature path (defaults to <manifest>.sig; requires --allowed-signers)
  --allow-adjacent-checksum-only
                              INSECURE OPT-IN: trust adjacent .sha256 sidecar on same storage (bit-rot only; warns loudly; does NOT stop forgery/rollback)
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
    --recipient-file)
      [ "$#" -ge 2 ] || { printf 'Missing argument for --recipient-file\n' >&2; exit 2; }
      RECIPIENT_FILE="$2"
      shift 2
      ;;
    --sign-key)
      [ "$#" -ge 2 ] || { printf 'Missing argument for --sign-key\n' >&2; exit 2; }
      SIGN_KEY="$2"
      shift 2
      ;;
    --expected-sha256)
      [ "$#" -ge 2 ] || { printf 'Missing argument for --expected-sha256\n' >&2; exit 2; }
      EXPECTED_SHA256="$2"
      shift 2
      ;;
    --expected-manifest)
      [ "$#" -ge 2 ] || { printf 'Missing argument for --expected-manifest\n' >&2; exit 2; }
      EXPECTED_MANIFEST="$2"
      shift 2
      ;;
    --allowed-signers)
      [ "$#" -ge 2 ] || { printf 'Missing argument for --allowed-signers\n' >&2; exit 2; }
      ALLOWED_SIGNERS="$2"
      shift 2
      ;;
    --signer-identity)
      [ "$#" -ge 2 ] || { printf 'Missing argument for --signer-identity\n' >&2; exit 2; }
      SIGNER_IDENTITY="$2"
      shift 2
      ;;
    --signature)
      [ "$#" -ge 2 ] || { printf 'Missing argument for --signature\n' >&2; exit 2; }
      SIGNATURE_PATH="$2"
      shift 2
      ;;
    --allow-adjacent-checksum-only)
      ALLOW_ADJACENT_CHECKSUM_ONLY=1
      shift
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
    printf 'Unsupported --cipher: %s (expected age, gpg, or openssl)\n' "$CIPHER" >&2
    exit 2
    ;;
esac

if [[ "$BACKUP_NAME" == *$'\n'* || "$BACKUP_NAME" == *$'\r'* ]] || [[ ! "$BACKUP_NAME" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$ ]]; then
  printf 'Invalid --name %s (must match ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$)\n' "$BACKUP_NAME" >&2
  exit 2
fi
case "$BACKUP_NAME" in
  *..*)
    printf 'Invalid --name %s (must not contain "..")\n' "$BACKUP_NAME" >&2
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

validate_age_recipient_file() {
  local rfile="$1"
  if [ -z "$rfile" ] || [ ! -r "$rfile" ] || [ ! -s "$rfile" ]; then
    printf 'create --cipher age requires a readable non-empty --recipient-file <public-age1-recipients.txt>\n' >&2
    exit 2
  fi
  # Fail closed if a private recovery key (`AGE-SECRET-KEY-`) is accidentally supplied.
  local priv_prefix="AGE-SEC""RET-KEY-"
  if grep -qF "$priv_prefix" "$rfile" 2>/dev/null; then
    printf 'Refusing --recipient-file containing a private age recovery key! A production Pi must hold ONLY public age1... recipients.\n' >&2
    exit 2
  fi
  if ! grep -qE '^[[:space:]]*age1[0-9a-z]{20,}[[:space:]]*$' "$rfile" 2>/dev/null; then
    printf 'Invalid --recipient-file: expected at least one public age1... recipient line.\n' >&2
    exit 2
  fi
}

WORK_DIR="$(mktemp -d)"
chmod 0700 "$WORK_DIR"
cleanup() {
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

encrypt_file() {
  local src="$1" dst="$2" material_file="$3"
  case "$CIPHER" in
    gpg)
      local gpghome
      gpghome="$(mktemp -d "${WORK_DIR}/gnupg.XXXXXX")"
      chmod 0700 "$gpghome"
      GNUPGHOME="$gpghome" gpg --batch --yes --pinentry-mode loopback \
        --symmetric --cipher-algo AES256 \
        --passphrase-file "$material_file" \
        --output "$dst" "$src" >/dev/null 2>&1
      ;;
    age)
      # Public-key-only encryption via recipients file (-R); private key never
      # lives on the Pi and key material never enters process argv.
      age -e -R "$material_file" -o "$dst" "$src"
      ;;
    openssl)
      openssl enc -aes-256-cbc -pbkdf2 -iter 100000 -salt \
        -in "$src" -out "$dst" -pass "file:${material_file}"
      ;;
  esac
}

decrypt_file() {
  local src="$1" dst="$2" keyfile="$3"
  case "$CIPHER" in
    gpg)
      local gpghome
      gpghome="$(mktemp -d "${WORK_DIR}/gnupg.XXXXXX")"
      chmod 0700 "$gpghome"
      GNUPGHOME="$gpghome" gpg --batch --yes --pinentry-mode loopback \
        --decrypt --passphrase-file "$keyfile" \
        --output "$dst" "$src" >/dev/null 2>&1
      ;;
    age)
      # Off-host / workstation / disposable-fixture verification using private identity file.
      age -d -i "$keyfile" -o "$dst" "$src"
      ;;
    openssl)
      openssl enc -d -aes-256-cbc -pbkdf2 -iter 100000 \
        -in "$src" -out "$dst" -pass "file:${keyfile}"
      ;;
  esac
}

# ---------------------------------------------------------------------------
# MODE: create
# ---------------------------------------------------------------------------

if [ "$MODE" = "create" ]; then
  if [ -n "$EXPECTED_SHA256" ] || [ -n "$EXPECTED_MANIFEST" ] || [ -n "$ALLOWED_SIGNERS" ] \
     || [ -n "$SIGNER_IDENTITY" ] || [ -n "$SIGNATURE_PATH" ] || [ "$ALLOW_ADJACENT_CHECKSUM_ONLY" -eq 1 ]; then
    printf 'Verify-only integrity/signature options cannot be used with --mode create\n' >&2
    exit 2
  fi
  if [ -z "$SOURCE_ROOT" ] || [ ! -d "$SOURCE_ROOT" ]; then
    printf 'create mode requires an existing --root <dir>\n' >&2
    exit 2
  fi
  if [ -z "$OUT_DIR" ]; then
    printf 'create mode requires --out-dir <dir>\n' >&2
    exit 2
  fi

  if [ -n "$SIGN_KEY" ]; then
    if [ ! -r "$SIGN_KEY" ] || [ ! -s "$SIGN_KEY" ]; then
      printf '--sign-key must be a readable non-empty OpenSSH private signing key file: %s\n' "$SIGN_KEY" >&2
      exit 2
    fi
    age_priv_guard="AGE-SEC""RET-KEY-"
    if grep -qF "$age_priv_guard" "$SIGN_KEY" 2>/dev/null; then
      printf 'Refusing --sign-key containing a private age recovery key! Use a dedicated Ed25519 SSH signing key incapable of decrypting age backups.\n' >&2
      exit 2
    fi
    if [ "$DRY_RUN" -eq 0 ] && ! command -v ssh-keygen >/dev/null 2>&1; then
      printf 'ssh-keygen is required when --sign-key is specified\n' >&2
      exit 2
    fi
  fi

  ENCRYPT_MATERIAL_FILE=""
  if [ "$CIPHER" = "age" ]; then
    if [ -n "$KEY_FILE" ]; then
      printf 'Refusing --key-file with --mode create --cipher age: a production Pi must NEVER hold the private age recovery key; pass --recipient-file <public-age1-recipients.txt> instead.\n' >&2
      exit 2
    fi
    if [ "$DRY_RUN" -eq 0 ] || [ -n "$RECIPIENT_FILE" ]; then
      validate_age_recipient_file "$RECIPIENT_FILE"
      ENCRYPT_MATERIAL_FILE="$RECIPIENT_FILE"
    fi
  else
    if [ -n "$RECIPIENT_FILE" ]; then
      printf '--recipient-file is only valid with --cipher age\n' >&2
      exit 2
    fi
    if [ "$DRY_RUN" -eq 0 ]; then
      if [ -z "$KEY_FILE" ] || [ ! -r "$KEY_FILE" ] || [ ! -s "$KEY_FILE" ]; then
        printf 'create mode requires a readable non-empty --key-file <path>\n' >&2
        exit 2
      fi
      ENCRYPT_MATERIAL_FILE="$KEY_FILE"
    fi
  fi

  if [ "$DRY_RUN" -eq 0 ]; then
    check_cipher_bin
  fi

  SOURCE_ROOT="$(cd "$SOURCE_ROOT" && pwd -P)"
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

source_root = Path(sys.argv[1]).resolve(strict=True)
stage_dir = Path(sys.argv[2])
cipher = sys.argv[3]
dry_run = sys.argv[4] == "1"

def assert_safe_source_path(rel_parts: tuple[str, ...]) -> Path:
    cur = source_root
    for idx, seg in enumerate(rel_parts):
        cur = cur / seg
        if cur.is_symlink():
            if idx == len(rel_parts) - 1:
                print(
                    f"  [ERROR]   Refusing symlinked backup source directory: {cur}",
                    file=sys.stderr,
                )
            else:
                print(
                    f"  [ERROR]   Refusing to traverse symlinked ancestor '{cur}' under --root",
                    file=sys.stderr,
                )
            sys.exit(1)
    resolved = cur.resolve(strict=False)
    if resolved != source_root and source_root not in resolved.parents:
        print(
            f"  [ERROR]   Refusing backup source escaping --root '{source_root}': {cur}",
            file=sys.stderr,
        )
        sys.exit(1)
    return cur

FORBIDDEN_NAME_RE = re.compile(
    r"(^|/)\.env($|\.)|\.pem$|\.key$|\.p12$|\.pfx$|\.jks$"
    r"|(^|/)id_(rsa|ed25519)$"
    r"|(^|/)(ha_read_token|openfga_client_key|openfga_authn_config\.yaml|credentials\.json)$",
    re.I,
)

def is_forbidden(rel_posix: str) -> bool:
    parts = Path(rel_posix).parts
    if "secrets" in parts:
        return True
    return bool(FORBIDDEN_NAME_RE.search(rel_posix))

members = []
sqlite_checks = []

# 1. Non-secret config and provenance under opt/secure-home (no symlinked ancestors/subdirs)
opt_root = assert_safe_source_path(("opt", "secure-home"))
if opt_root.is_dir():
    collected_files: list[Path] = []
    for dirpath, dirnames, filenames in os.walk(opt_root, followlinks=False):
        dirnames.sort()
        filenames.sort()
        cur_dir = Path(dirpath)
        for dname in dirnames:
            sub = cur_dir / dname
            if sub.is_symlink():
                print(
                    f"  [ERROR]   Refusing to traverse symlinked subdirectory '{sub}' under --root",
                    file=sys.stderr,
                )
                sys.exit(1)
        for fname in filenames:
            fpath = cur_dir / fname
            if fpath.is_symlink():
                continue
            if fpath.is_file():
                collected_files.append(fpath)
    for path in sorted(collected_files):
        resolved = path.resolve(strict=False)
        if source_root not in resolved.parents:
            print(
                f"  [ERROR]   Refusing file escaping --root '{source_root}': {path}",
                file=sys.stderr,
            )
            sys.exit(1)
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
openfga_dir = assert_safe_source_path(("var", "lib", "secure-home", "openfga"))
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
        src_uri = f"{db_path.resolve().as_uri()}?mode=ro"
        src_conn = sqlite3.connect(src_uri, uri=True)
        dst_conn = sqlite3.connect(str(dst))
        try:
            src_conn.backup(dst_conn)
            # Materialize a self-contained single-file snapshot with zero -wal/-shm sidecars.
            # Services opening the restored DB with ?_journal_mode=WAL re-enable WAL cleanly.
            dst_conn.execute("PRAGMA wal_checkpoint(TRUNCATE);")
            dst_conn.execute("PRAGMA journal_mode=DELETE;")
        finally:
            dst_conn.close()
            src_conn.close()

        # Verify snapshot integrity before archiving (fail closed; immutable=1 avoids sidecars).
        chk_uri = f"{dst.resolve().as_uri()}?mode=ro&immutable=1"
        chk_conn = sqlite3.connect(chk_uri, uri=True)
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
    "public_key_only": cipher == "age",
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

  # Keep plaintext archive strictly at a fixed internal path inside private WORK_DIR.
  PLAIN_TAR="${WORK_DIR}/payload.tar.gz"
  ENC_ARCHIVE="${OUT_DIR}/${BACKUP_NAME}.tar.gz.enc"
  SHA_FILE="${ENC_ARCHIVE}.sha256"
  META_FILE="${OUT_DIR}/${BACKUP_NAME}.manifest.json"

  tar -C "$STAGE_DIR" -czf "$PLAIN_TAR" .
  chmod 0600 "$PLAIN_TAR"
  encrypt_file "$PLAIN_TAR" "$ENC_ARCHIVE" "$ENCRYPT_MATERIAL_FILE"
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
Path(sys.argv[2]).write_text(json.dumps(m, indent=2, sort_keys=True) + "\n", encoding="utf-8")
PY
  chmod 0644 "$META_FILE"

  SIG_FILE=""
  if [ -n "$SIGN_KEY" ]; then
    SIG_FILE="${META_FILE}.sig"
    rm -f "$SIG_FILE"
    sign_out=""
    if ! sign_out="$(ssh-keygen -Y sign -f "$SIGN_KEY" -n "$SIGN_NAMESPACE" "$META_FILE" 2>&1)"; then
      printf '  [ERROR]   ssh-keygen -Y sign failed for --sign-key %s: %s\n' "$SIGN_KEY" "$sign_out" >&2
      exit 1
    fi
    if [ ! -s "$SIG_FILE" ]; then
      printf '  [ERROR]   Failed to generate detached OpenSSH signature: %s\n' "$SIG_FILE" >&2
      exit 1
    fi
    chmod 0644 "$SIG_FILE"
  fi

  printf '  [CREATED] %s (sha256=%s)\n' "$ENC_ARCHIVE" "$archive_sha"
  printf '  [CHECKSUM] %s\n' "$SHA_FILE"
  printf '  [MANIFEST] %s\n' "$META_FILE"
  if [ -n "$SIG_FILE" ]; then
    printf '  [SIGNATURE] %s (namespace=%s)\n' "$SIG_FILE" "$SIGN_NAMESPACE"
  fi
  printf '  [CUSTODY]  Record sha256=%s (or copy %s off-storage into 1Password/ledger) for authenticated, rollback-resistant verification.\n' \
    "$archive_sha" "$(basename "$META_FILE")"
  exit 0
fi

# ---------------------------------------------------------------------------
# MODE: verify (independent trust anchor -> decrypt -> safe extract -> outer<->inner parity -> SQLite integrity)
# ---------------------------------------------------------------------------

if [ -n "$SIGN_KEY" ]; then
  printf '--sign-key is only valid with --mode create\n' >&2
  exit 2
fi
if [ -n "$RECIPIENT_FILE" ]; then
  printf 'verify mode requires --key-file (public --recipient-file cannot decrypt)\n' >&2
  exit 2
fi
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

if [ -n "$EXPECTED_SHA256" ]; then
  if [[ "$EXPECTED_SHA256" == *$'\n'* || "$EXPECTED_SHA256" == *$'\r'* ]] || [[ ! "$EXPECTED_SHA256" =~ ^[0-9a-fA-F]{64}$ ]]; then
    printf 'Invalid --expected-sha256 (must be exactly 64 hex characters)\n' >&2
    exit 2
  fi
  EXPECTED_SHA256="$(printf '%s' "$EXPECTED_SHA256" | tr 'A-F' 'a-f')"
fi

if [ -n "$EXPECTED_MANIFEST" ]; then
  if [ ! -f "$EXPECTED_MANIFEST" ] || [ ! -r "$EXPECTED_MANIFEST" ]; then
    printf 'Unreadable or missing --expected-manifest: %s\n' "$EXPECTED_MANIFEST" >&2
    exit 2
  fi
fi

if [ -n "$ALLOWED_SIGNERS" ] || [ -n "$SIGNER_IDENTITY" ]; then
  if [ -z "$ALLOWED_SIGNERS" ] || [ -z "$SIGNER_IDENTITY" ]; then
    printf '--allowed-signers and --signer-identity must be provided together\n' >&2
    exit 2
  fi
  if [[ "$SIGNER_IDENTITY" == *$'\n'* || "$SIGNER_IDENTITY" == *$'\r'* ]]; then
    printf 'Invalid --signer-identity (must be a single line)\n' >&2
    exit 2
  fi
  if [ ! -f "$ALLOWED_SIGNERS" ] || [ ! -r "$ALLOWED_SIGNERS" ] || [ ! -s "$ALLOWED_SIGNERS" ]; then
    printf 'Unreadable or empty --allowed-signers file: %s\n' "$ALLOWED_SIGNERS" >&2
    exit 2
  fi
  if ! command -v ssh-keygen >/dev/null 2>&1; then
    printf 'ssh-keygen is required when --allowed-signers is specified\n' >&2
    exit 2
  fi
elif [ -n "$SIGNATURE_PATH" ]; then
  printf '--signature requires --allowed-signers and --signer-identity\n' >&2
  exit 2
fi

HAS_INDEPENDENT_ANCHOR=0
if [ -n "$EXPECTED_SHA256" ] || [ -n "$EXPECTED_MANIFEST" ] || [ -n "$ALLOWED_SIGNERS" ]; then
  HAS_INDEPENDENT_ANCHOR=1
fi

if [ "$HAS_INDEPENDENT_ANCHOR" -eq 0 ] && [ "$ALLOW_ADJACENT_CHECKSUM_ONLY" -eq 0 ]; then
  printf '  [ERROR]   Refusing unanchored verification: trusting an adjacent .sha256 sidecar on the same storage does NOT stop dual-replacement forgery or rollback/swap attacks.\n' >&2
  printf '            Supply at least one independent trust anchor:\n' >&2
  printf '              --expected-sha256 <64-hex>  (from 1Password / offline operator ledger)\n' >&2
  printf '              --expected-manifest <off-storage.manifest.json>\n' >&2
  printf '              --allowed-signers <off-storage-allowed-signers> --signer-identity <id>\n' >&2
  printf '            (Or pass --allow-adjacent-checksum-only explicitly for insecure bit-rot-only local checks.)\n' >&2
  exit 2
fi

if [ "$HAS_INDEPENDENT_ANCHOR" -eq 1 ] && [ "$ALLOW_ADJACENT_CHECKSUM_ONLY" -eq 1 ]; then
  printf 'Cannot combine --allow-adjacent-checksum-only with independent trust anchor flags\n' >&2
  exit 2
fi

# Canonicalize --restore-dir BEFORE mkdir -p and strictly refuse / or live system roots.
CANON_RESTORE_DIR="$(python3 - "$RESTORE_DIR" <<'PY'
import sys
from pathlib import Path

raw = sys.argv[1]
resolved = Path(raw).resolve(strict=False)
forbidden_exact = {
    Path("/"),
    Path("/etc"),
    Path("/opt"),
    Path("/var"),
    Path("/run"),
    Path("/usr"),
    Path("/boot"),
    Path("/home"),
    Path("/root"),
    Path("/opt/secure-home"),
    Path("/var/lib/secure-home"),
    Path("/run/secure-home"),
    Path("/run/secure-home/secrets"),
}
if resolved in forbidden_exact:
    print(f"Refusing unsafe --restore-dir target (resolved={resolved})", file=sys.stderr)
    sys.exit(2)
print(str(resolved))
PY
)" || exit $?

check_cipher_bin

# Freeze an immutable private copy of the encrypted archive inside WORK_DIR before hashing
# and decrypting so concurrent mutations on shared/remote backup storage cannot cause TOCTOU.
FROZEN_ARCHIVE="${WORK_DIR}/archive.enc"
cp -- "$ARCHIVE_PATH" "$FROZEN_ARCHIVE"
chmod 0600 "$FROZEN_ARCHIVE"
actual_sha="$(sha256sum "$FROZEN_ARCHIVE" | awk '{print $1}')"
archive_basename="$(basename "$ARCHIVE_PATH")"

derive_adjacent_manifest_path() {
  local arch="$1"
  case "$arch" in
    *.tar.gz.enc) printf '%s.manifest.json' "${arch%.tar.gz.enc}" ;;
    *) printf '%s.manifest.json' "$arch" ;;
  esac
}

freeze_outer_manifest() {
  local src="$1"
  local dst="${WORK_DIR}/outer.manifest.json"
  cp -- "$src" "$dst"
  chmod 0600 "$dst"
  printf '%s' "$dst"
}

OUTER_MANIFEST_SOURCE=""
OUTER_MANIFEST_FOR_PARITY=""

if [ "$ALLOW_ADJACENT_CHECKSUM_ONLY" -eq 1 ]; then
  printf '  [WARN]    INSECURE BIT-ROT-ONLY MODE (--allow-adjacent-checksum-only): trusting adjacent .sha256 sidecar on the same storage detects ONLY accidental bit-rot, NOT forgery or rollback!\n' >&2
  SHA_FILE="${ARCHIVE_PATH}.sha256"
  if [ ! -r "$SHA_FILE" ]; then
    printf '  [ERROR]   Missing checksum file: %s\n' "$SHA_FILE" >&2
    exit 1
  fi
  expected_sha="$(awk '{print $1}' "$SHA_FILE")"
  if [ -z "$expected_sha" ] || [ "$expected_sha" != "$actual_sha" ]; then
    printf '  [ERROR]   Archive SHA-256 verification FAILED (expected=%s actual=%s)\n' "${expected_sha:-empty}" "$actual_sha" >&2
    exit 1
  fi
  printf '  [OK]      Encrypted archive adjacent SHA-256 matched (%s..; bit-rot only)\n' "${actual_sha:0:12}"
  adj_manifest="$(derive_adjacent_manifest_path "$ARCHIVE_PATH")"
  if [ -f "$adj_manifest" ] && [ -r "$adj_manifest" ]; then
    OUTER_MANIFEST_SOURCE="$adj_manifest"
    OUTER_MANIFEST_FOR_PARITY="$(freeze_outer_manifest "$adj_manifest")"
  fi
else
  # Resolve authoritative outer manifest if --expected-manifest or --allowed-signers was supplied,
  # and freeze an immutable copy into WORK_DIR BEFORE authentication and all subsequent checks.
  if [ -n "$EXPECTED_MANIFEST" ]; then
    OUTER_MANIFEST_SOURCE="$EXPECTED_MANIFEST"
    OUTER_MANIFEST_FOR_PARITY="$(freeze_outer_manifest "$EXPECTED_MANIFEST")"
  elif [ -n "$ALLOWED_SIGNERS" ]; then
    adj_manifest="$(derive_adjacent_manifest_path "$ARCHIVE_PATH")"
    if [ ! -f "$adj_manifest" ] || [ ! -r "$adj_manifest" ]; then
      printf '  [ERROR]   Missing outer manifest required for signature verification: %s\n' "$adj_manifest" >&2
      exit 1
    fi
    OUTER_MANIFEST_SOURCE="$adj_manifest"
    OUTER_MANIFEST_FOR_PARITY="$(freeze_outer_manifest "$adj_manifest")"
  fi

  # 1. Verify OpenSSH detached signature over the frozen canonical outer manifest.
  if [ -n "$ALLOWED_SIGNERS" ]; then
    SIG_SOURCE="${SIGNATURE_PATH:-${OUTER_MANIFEST_SOURCE}.sig}"
    if [ ! -f "$SIG_SOURCE" ] || [ ! -r "$SIG_SOURCE" ] || [ ! -s "$SIG_SOURCE" ]; then
      printf '  [ERROR]   Missing or unreadable detached signature file: %s\n' "$SIG_SOURCE" >&2
      exit 1
    fi
    SIG_TO_VERIFY="${WORK_DIR}/outer.manifest.sig"
    cp -- "$SIG_SOURCE" "$SIG_TO_VERIFY"
    chmod 0600 "$SIG_TO_VERIFY"
    if ! ssh-keygen -Y verify \
      -f "$ALLOWED_SIGNERS" \
      -I "$SIGNER_IDENTITY" \
      -n "$SIGN_NAMESPACE" \
      -s "$SIG_TO_VERIFY" < "$OUTER_MANIFEST_FOR_PARITY" >/dev/null 2>&1; then
      printf '  [ERROR]   OpenSSH signature verification FAILED for %s (identity=%s, namespace=%s, sig=%s)\n' \
        "$OUTER_MANIFEST_SOURCE" "$SIGNER_IDENTITY" "$SIGN_NAMESPACE" "$SIG_SOURCE" >&2
      exit 1
    fi
    printf '  [OK]      OpenSSH manifest signature verified (identity=%s, namespace=%s)\n' "$SIGNER_IDENTITY" "$SIGN_NAMESPACE"
  fi

  # 2. Verify independent --expected-sha256 directly against actual archive digest.
  if [ -n "$EXPECTED_SHA256" ]; then
    if [ "$EXPECTED_SHA256" != "$actual_sha" ]; then
      printf '  [ERROR]   Archive SHA-256 verification FAILED against --expected-sha256 (expected=%s actual=%s)\n' \
        "$EXPECTED_SHA256" "$actual_sha" >&2
      exit 1
    fi
    printf '  [OK]      Encrypted archive matches independent --expected-sha256 (%s..)\n' "${actual_sha:0:12}"
  fi
fi

# 3. Validate outer manifest metadata against actual archive filename, SHA-256, cipher, & --expected-sha256.
outer_created_at=""
if [ -n "$OUTER_MANIFEST_FOR_PARITY" ]; then
  outer_created_at="$(python3 - "$OUTER_MANIFEST_FOR_PARITY" "$archive_basename" "$actual_sha" "$CIPHER" "$EXPECTED_SHA256" <<'PY'
import json
import re
import sys
from pathlib import Path

outer_path = Path(sys.argv[1])
actual_name = sys.argv[2]
actual_sha = sys.argv[3]
expected_cipher = sys.argv[4]
cli_expected_sha = sys.argv[5]

try:
    outer = json.loads(outer_path.read_text(encoding="utf-8"))
except Exception as exc:
    print(f"  [ERROR]   Failed to parse outer manifest {outer_path}: {exc}", file=sys.stderr)
    sys.exit(1)

if not isinstance(outer, dict) or outer.get("schema_version") != "1.0.0":
    print(f"  [ERROR]   Unsupported outer manifest schema_version: {outer.get('schema_version')!r}", file=sys.stderr)
    sys.exit(1)

outer_name = outer.get("archive_filename")
if not isinstance(outer_name, str) or outer_name != actual_name:
    print(
        f"  [ERROR]   Outer manifest archive_filename mismatch (expected={outer_name!r} actual={actual_name!r}) — possible archive swap!",
        file=sys.stderr,
    )
    sys.exit(1)

outer_sha = outer.get("archive_sha256")
if not isinstance(outer_sha, str) or not re.fullmatch(r"[0-9a-f]{64}", outer_sha):
    print(f"  [ERROR]   Invalid archive_sha256 in outer manifest: {outer_sha!r}", file=sys.stderr)
    sys.exit(1)

if outer_sha != actual_sha:
    print(
        f"  [ERROR]   Archive SHA-256 verification FAILED against outer manifest (expected={outer_sha} actual={actual_sha})",
        file=sys.stderr,
    )
    sys.exit(1)

if cli_expected_sha and outer_sha != cli_expected_sha:
    print(
        f"  [ERROR]   Conflicting --expected-sha256 ({cli_expected_sha}) vs outer manifest archive_sha256 ({outer_sha})",
        file=sys.stderr,
    )
    sys.exit(1)

if outer.get("cipher") != expected_cipher:
    print(
        f"  [ERROR]   Outer manifest cipher mismatch (manifest={outer.get('cipher')!r} cli={expected_cipher!r})",
        file=sys.stderr,
    )
    sys.exit(1)

created_at = outer.get("created_at_utc")
if not isinstance(created_at, str) or not created_at:
    print("  [ERROR]   Outer manifest missing created_at_utc timestamp", file=sys.stderr)
    sys.exit(1)

if not isinstance(outer.get("members"), list) or not outer["members"]:
    print("  [ERROR]   Outer manifest lists zero members", file=sys.stderr)
    sys.exit(1)

print(created_at)
PY
)"
  printf '  [OK]      Outer manifest filename, cipher, created_at_utc=%s, & SHA-256 verified (%s, %s..)\n' \
    "$outer_created_at" "$archive_basename" "${actual_sha:0:12}"
  if [ -n "$ALLOWED_SIGNERS" ] && [ -z "$EXPECTED_SHA256" ] && [ -z "$EXPECTED_MANIFEST" ]; then
    printf '  [NOTE]    --allowed-signers alone proves origin authenticity (blocking forgery and cross-filename swaps); for rollback resistance against an older genuinely signed archive with the same filename, also pin --expected-sha256 or --expected-manifest off-storage (or use unique timestamped --name values and verify created_at_utc=%s).\n' \
      "$outer_created_at"
  fi
fi

DEC_TAR="${WORK_DIR}/decrypted.tar.gz"
if ! decrypt_file "$FROZEN_ARCHIVE" "$DEC_TAR" "$KEY_FILE"; then
  printf '  [ERROR]   Decryption failed for %s (wrong key/passphrase or tampered ciphertext)\n' "$ARCHIVE_PATH" >&2
  exit 1
fi
printf '  [OK]      Encrypted archive decrypted cleanly (%s)\n' "$CIPHER"

mkdir -p "$CANON_RESTORE_DIR"
RESTORE_DIR="$(cd "$CANON_RESTORE_DIR" && pwd)"

# Safe tar inspection & extraction + exact outer<->inner manifest parity + SQLite PRAGMA integrity_check.
python3 - "$DEC_TAR" "$RESTORE_DIR" "$OUTER_MANIFEST_FOR_PARITY" <<'PY'
import hashlib
import json
import re
import sqlite3
import sys
import tarfile
from pathlib import Path

tar_path = Path(sys.argv[1])
restore_dir = Path(sys.argv[2]).resolve(strict=True)
outer_manifest_arg = sys.argv[3]

FORBIDDEN_ROOTS = {
    Path("/"),
    Path("/etc"),
    Path("/opt"),
    Path("/var"),
    Path("/run"),
    Path("/usr"),
    Path("/boot"),
    Path("/home"),
    Path("/root"),
    Path("/opt/secure-home"),
    Path("/var/lib/secure-home"),
    Path("/run/secure-home"),
    Path("/run/secure-home/secrets"),
}
if restore_dir in FORBIDDEN_ROOTS:
    print(f"  [ERROR]   Refusing to extract into protected directory: {restore_dir}", file=sys.stderr)
    sys.exit(2)

FORBIDDEN_NAME_RE = re.compile(
    r"(^|/)\.env($|\.)|\.pem$|\.key$|\.p12$|\.pfx$|\.jks$"
    r"|(^|/)id_(rsa|ed25519)$"
    r"|(^|/)(ha_read_token|openfga_client_key|openfga_authn_config\.yaml|credentials\.json)$",
    re.I,
)

def is_forbidden(rel_posix: str) -> bool:
    parts = Path(rel_posix).parts
    if "secrets" in parts:
        return True
    return bool(FORBIDDEN_NAME_RE.search(rel_posix))

extracted_files: set[str] = set()

with tarfile.open(tar_path, "r:gz") as tf:
    for member in tf.getmembers():
        name = member.name
        if name in (".", "./"):
            continue
        if not (member.isfile() or member.isdir()):
            print(f"  [ERROR]   Refusing non-regular/non-directory tar member: {name}", file=sys.stderr)
            sys.exit(1)
        clean = name[2:] if name.startswith("./") else name
        clean_stripped = clean.rstrip("/")
        if not clean_stripped:
            continue
        clean_path = Path(clean_stripped)
        if clean_stripped.startswith("/") or ".." in clean_path.parts:
            print(f"  [ERROR]   Refusing unsafe tar member path: {name}", file=sys.stderr)
            sys.exit(1)
        norm_posix = clean_path.as_posix()
        if is_forbidden(norm_posix):
            print(f"  [ERROR]   Refusing forbidden secret-shaped tar member: {norm_posix}", file=sys.stderr)
            sys.exit(1)
        cur_check = restore_dir
        for seg in clean_path.parts:
            cur_check = cur_check / seg
            if cur_check.is_symlink():
                print(
                    f"  [ERROR]   Refusing to extract through pre-existing symlink '{cur_check}' in restore root",
                    file=sys.stderr,
                )
                sys.exit(1)
        target = (restore_dir / norm_posix).resolve(strict=False)
        if restore_dir not in target.parents:
            print(f"  [ERROR]   Tar member escapes restore root: {name}", file=sys.stderr)
            sys.exit(1)
        if member.isfile():
            if norm_posix in extracted_files:
                print(f"  [ERROR]   Duplicate tar member detected: {norm_posix}", file=sys.stderr)
                sys.exit(1)
            extracted_files.add(norm_posix)

    if sys.version_info >= (3, 12):
        tf.extractall(path=restore_dir, filter="data")
    else:
        tf.extractall(path=restore_dir)

manifest_path = restore_dir / "backup-manifest.json"
if not manifest_path.is_file() or manifest_path.is_symlink():
    print("  [ERROR]   Restored archive is missing backup-manifest.json", file=sys.stderr)
    sys.exit(1)

manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
if manifest.get("schema_version") != "1.0.0":
    print(f"  [ERROR]   Unsupported backup manifest schema: {manifest.get('schema_version')!r}", file=sys.stderr)
    sys.exit(1)

# Verify exact parity between verified outer manifest and decrypted inner backup-manifest.json.
if outer_manifest_arg:
    outer_manifest = json.loads(Path(outer_manifest_arg).read_text(encoding="utf-8"))
    outer_inner_view = {
        k: v for k, v in outer_manifest.items() if k not in ("archive_filename", "archive_sha256")
    }
    if outer_inner_view != manifest:
        print(
            "  [ERROR]   Outer manifest <-> decrypted inner backup-manifest.json parity FAILED",
            file=sys.stderr,
        )
        sys.exit(1)
    print("  [OK]      Outer manifest <-> decrypted inner backup-manifest.json parity verified")

members = manifest.get("members") or []
if not isinstance(members, list) or not members:
    print("  [ERROR]   Backup manifest lists zero members", file=sys.stderr)
    sys.exit(1)

declared_files: set[str] = set()

for entry in members:
    rel = entry.get("path", "")
    if not isinstance(rel, str) or not rel or rel.startswith("/"):
        print(f"  [ERROR]   Invalid manifest member path: {rel!r}", file=sys.stderr)
        sys.exit(1)
    rel_path = Path(rel)
    if ".." in rel_path.parts:
        print(f"  [ERROR]   Manifest member path traversal rejected: {rel}", file=sys.stderr)
        sys.exit(1)
    norm_rel = rel_path.as_posix()
    if norm_rel == "backup-manifest.json" or is_forbidden(norm_rel):
        print(f"  [ERROR]   Backup manifest references forbidden path: {norm_rel}", file=sys.stderr)
        sys.exit(1)
    if norm_rel in declared_files:
        print(f"  [ERROR]   Duplicate manifest member path: {norm_rel}", file=sys.stderr)
        sys.exit(1)
    declared_files.add(norm_rel)

    fpath = (restore_dir / norm_rel).resolve(strict=False)
    if restore_dir not in fpath.parents:
        print(f"  [ERROR]   Manifest member path escapes restore root: {norm_rel}", file=sys.stderr)
        sys.exit(1)
    if not fpath.is_file() or fpath.is_symlink():
        print(f"  [ERROR]   Missing or non-regular restored member: {norm_rel}", file=sys.stderr)
        sys.exit(1)

    actual = hashlib.sha256(fpath.read_bytes()).hexdigest()
    if actual != entry.get("sha256"):
        print(
            f"  [ERROR]   Restored member SHA-256 mismatch for {norm_rel} "
            f"(expected={str(entry.get('sha256', ''))[:12]}.. actual={actual[:12]}..)",
            file=sys.stderr,
        )
        sys.exit(1)

    if entry.get("kind") == "sqlite_db":
        db_uri = f"{fpath.resolve().as_uri()}?mode=ro"
        conn = sqlite3.connect(db_uri, uri=True)
        try:
            rows = conn.execute("PRAGMA integrity_check;").fetchall()
        finally:
            conn.close()
        if rows != [("ok",)]:
            print(f"  [ERROR]   Restored SQLite integrity_check failed for {norm_rel}: {rows}", file=sys.stderr)
            sys.exit(1)
        print(f"  [OK]      Restored SQLite DB verified (SHA-256 + PRAGMA integrity_check=ok): {norm_rel}")
    else:
        print(f"  [OK]      Restored config verified (SHA-256): {norm_rel}")

# Exact set parity: refuse any unlisted tar member not declared in backup-manifest.json.
payload_files = extracted_files - {"backup-manifest.json"}
if payload_files != declared_files:
    extra = sorted(payload_files - declared_files)
    missing = sorted(declared_files - payload_files)
    if extra:
        print(f"  [ERROR]   Unlisted tar member(s) not declared in backup-manifest.json: {extra}", file=sys.stderr)
    if missing:
        print(f"  [ERROR]   Declared manifest member(s) missing from tar archive: {missing}", file=sys.stderr)
    sys.exit(1)

print(f"  [VERIFIED] Restored {len(members)} member(s) cleanly with exact manifest parity into staging dir: {restore_dir}")
PY
