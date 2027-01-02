#!/usr/bin/env bash
#
# run-disposable-ha-voice-e2e.sh — operator-runnable disposable Docker E2E
# verification harness for the Home Assistant 2026.12.4 `secure_home_assist`
# ConversationEntity integration + Wyoming Whisper 3.13.0 + Wyoming Piper 2.5.7.
#
# STRICT BOUNDARIES:
#   - Coding agents MUST NEVER run Docker execution mode (AGENTS.md / deploy/AGENTS.md).
#     Use `--dry-run` for offline plan verification and guardrail tests.
#   - Multi-source production-host guardrail refuses `home-agent-pi` fail-closed
#     across distinct OS sources (`hostname`, `uname -n`, `/etc/hostname`, and
#     `/proc/sys/kernel/hostname`), using fixed OS binary paths in live mode.
#   - `--test-hostname` and override env vars (`HOSTNAME_BIN`, `UNAME_BIN`,
#     `ETC_HOSTNAME_PATH`, `PROC_HOSTNAME_PATH`) are strictly restricted to
#     `--dry-run`; passing any of them without `--dry-run` fails closed (exit 2)
#     immediately without invoking `docker`.
#   - Pins exact parent multi-arch OCI digests matching deploy/home-assistant/docker-compose.yml.
#   - Mounts ONLY `integrations/home-assistant/custom_components/secure_home_assist`
#     read-only and disposable temp files; ZERO live host mounts.
#   - Binds strictly to 127.0.0.1 ephemeral ports and tears down containers,
#     network, and temp directory once via `trap cleanup EXIT` with signal exits.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
CUSTOM_COMPONENT_SRC="$REPO_ROOT/integrations/home-assistant/custom_components/secure_home_assist"
HARNESS_PY="$SCRIPT_DIR/harness.py"

# Pinned parent multi-arch OCI index digests matching deploy/home-assistant/docker-compose.yml
HA_IMAGE_REF="ghcr.io/home-assistant/home-assistant@sha256:c3df3045f5b54ba0d889fe0f584284fb0c0feb249e2cfd93c1908e831d6cbfea"
WHISPER_IMAGE_REF="rhasspy/wyoming-whisper@sha256:7f7a34703ccf5ba6bb9343be6c9194caa9422ef2be0cdadb2ea577f092b3dfdd"
PIPER_IMAGE_REF="rhasspy/wyoming-piper@sha256:c20e2b4db66e4deafab706bc9200243f6848e87d42e17aa9c7c22b7f8b9d7020"

DRY_RUN=0
KEEP_TEMP=0
TEST_HOSTNAME=""

usage() {
  cat <<'EOF'
Usage: run-disposable-ha-voice-e2e.sh [--dry-run] [--test-hostname NAME] [--keep-temp] [-h|--help]

Options:
  --dry-run               Print deterministic JSON execution plan without invoking docker.
  --test-hostname NAME    Simulate hostname (STRICTLY permitted only with --dry-run).
  --keep-temp             Keep non-secret temp directory logs after container teardown.
  -h, --help              Show this help message.
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --keep-temp)
      KEEP_TEMP=1
      shift
      ;;
    --test-hostname)
      if [ "$#" -lt 2 ] || [ -z "$2" ]; then
        printf 'ERROR: --test-hostname requires a non-empty value\n' >&2
        exit 2
      fi
      TEST_HOSTNAME="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      printf 'ERROR: unknown argument: %s\n' "$1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

# Fail closed: --test-hostname and test override env vars are strictly forbidden outside --dry-run.
if [ "$DRY_RUN" -ne 1 ]; then
  if [ -n "$TEST_HOSTNAME" ]; then
    printf 'ERROR: --test-hostname is strictly restricted to --dry-run mode (refusing execution)\n' >&2
    exit 2
  fi
  for _override_var in HOSTNAME_BIN UNAME_BIN ETC_HOSTNAME_PATH PROC_HOSTNAME_PATH; do
    if [ -n "${!_override_var:-}" ]; then
      printf 'ERROR: %s override is strictly restricted to --dry-run mode (refusing execution)\n' "$_override_var" >&2
      exit 2
    fi
  done
fi

# ---------------------------------------------------------------------------
# Multi-source production-host guardrail (fail closed, zero bypass in execution)
# ---------------------------------------------------------------------------

resolve_fixed_os_binary() {
  local name="$1"
  local candidate
  for candidate in "/usr/bin/${name}" "/bin/${name}"; do
    if [ -f "$candidate" ] && [ -x "$candidate" ]; then
      printf '%s' "$candidate"
      return 0
    fi
  done
  return 1
}

normalize_hostname() {
  local raw="$1"
  raw="${raw//$'\r'/}"
  raw="${raw//$'\n'/}"
  raw="${raw#"${raw%%[![:space:]]*}"}"
  raw="${raw%"${raw##*[![:space:]]}"}"
  raw="${raw%.}"
  printf '%s' "${raw,,}"
}

is_forbidden_hostname() {
  local norm
  norm="$(normalize_hostname "$1")"
  [ -n "$norm" ] || return 0
  local short="${norm%%.*}"
  case "$norm" in
    home-agent-pi|home-agent-pi.*) return 0 ;;
  esac
  case "$short" in
    home-agent-pi) return 0 ;;
  esac
  return 1
}

OBSERVED_HOSTNAMES=()

check_production_host_guardrail() {
  local hostname_bin=""
  local uname_bin=""
  local etc_hostname="/etc/hostname"
  local proc_hostname="/proc/sys/kernel/hostname"

  if [ "$DRY_RUN" -eq 1 ]; then
    if [ -n "$TEST_HOSTNAME" ]; then
      local norm
      norm="$(normalize_hostname "$TEST_HOSTNAME")"
      if [ -z "$norm" ] || [[ "$norm" =~ [[:space:]] ]]; then
        printf 'ERROR: invalid simulated hostname for --dry-run: %q\n' "$TEST_HOSTNAME" >&2
        exit 3
      fi
      if is_forbidden_hostname "$norm"; then
        printf 'ERROR: refusing to run disposable E2E harness on forbidden production host (%s)\n' "$norm" >&2
        exit 3
      fi
      OBSERVED_HOSTNAMES=("$norm")
      return 0
    fi
    hostname_bin="${HOSTNAME_BIN:-$(resolve_fixed_os_binary hostname || true)}"
    uname_bin="${UNAME_BIN:-$(resolve_fixed_os_binary uname || true)}"
    etc_hostname="${ETC_HOSTNAME_PATH:-/etc/hostname}"
    proc_hostname="${PROC_HOSTNAME_PATH:-/proc/sys/kernel/hostname}"
  else
    # Live mode NEVER consults mutable $PATH or env overrides for host identity.
    hostname_bin="$(resolve_fixed_os_binary hostname || true)"
    uname_bin="$(resolve_fixed_os_binary uname || true)"
  fi

  local valid_sources=0
  local candidate=""
  local norm=""

  # Distinct source 1: OS hostname binary (check both -s and default; count at most once).
  if [ -n "$hostname_bin" ] && [ -x "$hostname_bin" ]; then
    local hostname_source_valid=0
    if candidate="$("$hostname_bin" -s 2>/dev/null)"; then
      norm="$(normalize_hostname "$candidate")"
      if [ -n "$norm" ] && ! [[ "$norm" =~ [[:space:]] ]]; then
        hostname_source_valid=1
        OBSERVED_HOSTNAMES+=("$norm")
        if is_forbidden_hostname "$norm"; then
          printf 'ERROR: refusing to run on forbidden production host detected via hostname -s (%s)\n' "$norm" >&2
          exit 3
        fi
      fi
    fi
    if candidate="$("$hostname_bin" 2>/dev/null)"; then
      norm="$(normalize_hostname "$candidate")"
      if [ -n "$norm" ] && ! [[ "$norm" =~ [[:space:]] ]]; then
        hostname_source_valid=1
        OBSERVED_HOSTNAMES+=("$norm")
        if is_forbidden_hostname "$norm"; then
          printf 'ERROR: refusing to run on forbidden production host detected via hostname (%s)\n' "$norm" >&2
          exit 3
        fi
      fi
    fi
    if [ "$hostname_source_valid" -eq 1 ]; then
      valid_sources=$((valid_sources + 1))
    fi
  fi

  # Distinct source 2: OS uname -n.
  if [ -n "$uname_bin" ] && [ -x "$uname_bin" ]; then
    if candidate="$("$uname_bin" -n 2>/dev/null)"; then
      norm="$(normalize_hostname "$candidate")"
      if [ -n "$norm" ] && ! [[ "$norm" =~ [[:space:]] ]]; then
        valid_sources=$((valid_sources + 1))
        OBSERVED_HOSTNAMES+=("$norm")
        if is_forbidden_hostname "$norm"; then
          printf 'ERROR: refusing to run on forbidden production host detected via uname -n (%s)\n' "$norm" >&2
          exit 3
        fi
      fi
    fi
  fi

  # Distinct source 3: /etc/hostname.
  if [ -r "$etc_hostname" ] && [ -f "$etc_hostname" ]; then
    if candidate="$(head -n 1 "$etc_hostname" 2>/dev/null)"; then
      norm="$(normalize_hostname "$candidate")"
      if [ -n "$norm" ] && ! [[ "$norm" =~ [[:space:]] ]]; then
        valid_sources=$((valid_sources + 1))
        OBSERVED_HOSTNAMES+=("$norm")
        if is_forbidden_hostname "$norm"; then
          printf 'ERROR: refusing to run on forbidden production host detected via %s (%s)\n' "$etc_hostname" "$norm" >&2
          exit 3
        fi
      fi
    fi
  fi

  # Distinct source 4: /proc/sys/kernel/hostname.
  if [ -r "$proc_hostname" ] && [ -f "$proc_hostname" ]; then
    if candidate="$(head -n 1 "$proc_hostname" 2>/dev/null)"; then
      norm="$(normalize_hostname "$candidate")"
      if [ -n "$norm" ] && ! [[ "$norm" =~ [[:space:]] ]]; then
        valid_sources=$((valid_sources + 1))
        OBSERVED_HOSTNAMES+=("$norm")
        if is_forbidden_hostname "$norm"; then
          printf 'ERROR: refusing to run on forbidden production host detected via %s (%s)\n' "$proc_hostname" "$norm" >&2
          exit 3
        fi
      fi
    fi
  fi

  if [ "$valid_sources" -lt 2 ]; then
    printf 'ERROR: hostname detection failed or incomplete (%d distinct valid sources); failing closed\n' "$valid_sources" >&2
    exit 3
  fi
}

check_production_host_guardrail

if [ ! -d "$CUSTOM_COMPONENT_SRC" ] || [ ! -f "$HARNESS_PY" ]; then
  printf 'ERROR: required integration sources missing under %s\n' "$REPO_ROOT" >&2
  exit 1
fi

# ---------------------------------------------------------------------------
# Deterministic --dry-run JSON execution plan (NEVER invokes docker)
# ---------------------------------------------------------------------------

if [ "$DRY_RUN" -eq 1 ]; then
  python3 - "$HA_IMAGE_REF" "$WHISPER_IMAGE_REF" "$PIPER_IMAGE_REF" "${OBSERVED_HOSTNAMES[@]}" <<'PY'
import json
import sys

ha_img, whisper_img, piper_img = sys.argv[1:4]
observed = sorted(set(sys.argv[4:]))

plan = {
    "mode": "dry-run",
    "dockerInvoked": False,
    "hostGuardrail": {
        "forbiddenHosts": ["home-agent-pi"],
        "sourcesChecked": [
            "hostname",
            "uname -n",
            "/etc/hostname",
            "/proc/sys/kernel/hostname",
        ],
        "distinctSourcesRequired": 2,
        "observedHostnames": observed,
        "allowed": True,
    },
    "images": {
        "homeAssistant": ha_img,
        "wyomingWhisper": whisper_img,
        "wyomingPiper": piper_img,
    },
    "networking": {
        "bindAddress": "127.0.0.1",
        "ephemeralPorts": True,
        "dockerNetwork": "disposable-bridge",
        "liveHostMounts": [],
    },
    "disposableConfig": {
        "customComponentMount": {
            "source": "integrations/home-assistant/custom_components/secure_home_assist",
            "target": "/config/custom_components/secure_home_assist",
            "readOnly": True,
        },
        "preferLocalIntents": True,
        "conversationEngine": "conversation.secure_home_assist",
        "unexposedGarageFixture": {
            "entityId": "cover.disposable_garage_door",
            "exposedToAssist": False,
        },
        "bridgeTokenFileMode": "0400",
        "liveHostStateMounted": False,
    },
    "cleanup": {
        "trap": "EXIT (INT->130, TERM->143)",
        "removesContainers": True,
        "removesNetwork": True,
        "removesTempDir": True,
    },
    "verificationStages": [
        "a_wyoming_describe_and_piper_whisper_roundtrip",
        "b_ha_loads_secure_home_assist_conversation_entity",
        "c_what_time_is_it_resolves_locally_zero_bridge_calls",
        "d_ha_intent_stage_is_my_garage_closed_routes_once_to_bridge_tts_skipped",
        "e_revoked_satellite_fails_closed",
    ],
}
print(json.dumps(plan, indent=2))
PY
  exit 0
fi

# ---------------------------------------------------------------------------
# Operator-only disposable Docker E2E execution
# ---------------------------------------------------------------------------

DOCKER_BIN="${DOCKER_BIN:-docker}"
if ! command -v "$DOCKER_BIN" >/dev/null 2>&1; then
  printf 'ERROR: docker binary not found (%s)\n' "$DOCKER_BIN" >&2
  exit 1
fi
if ! command -v python3 >/dev/null 2>&1; then
  printf 'ERROR: python3 binary not found\n' >&2
  exit 1
fi

RUN_ID="$(python3 -c 'import secrets; print(secrets.token_hex(4))')"
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/secure-home-ha-e2e.XXXXXX")"
chmod 0700 "$WORK_DIR"

NET_NAME="secure-home-e2e-net-${RUN_ID}"
HA_CONTAINER="secure-home-e2e-ha-${RUN_ID}"
WHISPER_CONTAINER="secure-home-e2e-whisper-${RUN_ID}"
PIPER_CONTAINER="secure-home-e2e-piper-${RUN_ID}"

cleanup() {
  local rc=$?
  "$DOCKER_BIN" rm -f "$HA_CONTAINER" "$WHISPER_CONTAINER" "$PIPER_CONTAINER" >/dev/null 2>&1 || true
  "$DOCKER_BIN" network rm "$NET_NAME" >/dev/null 2>&1 || true
  if [ -n "${WORK_DIR:-}" ] && [ -d "$WORK_DIR" ]; then
    rm -f "$WORK_DIR/secrets/ha_voice_bridge_credential" >/dev/null 2>&1 || true
    if [ "$KEEP_TEMP" -eq 0 ]; then
      chmod -R u+w "$WORK_DIR" >/dev/null 2>&1 || true
      rm -rf "$WORK_DIR" >/dev/null 2>&1 || true
    fi
  fi
  return "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

allocate_loopback_port() {
  python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1]); s.close()'
}

HA_PORT="$(allocate_loopback_port)"
WHISPER_PORT="$(allocate_loopback_port)"
PIPER_PORT="$(allocate_loopback_port)"

mkdir -p "$WORK_DIR/ha-config" "$WORK_DIR/secrets" "$WORK_DIR/bridge-state" \
  "$WORK_DIR/wyoming/whisper" "$WORK_DIR/wyoming/piper"
chmod 0700 "$WORK_DIR/secrets"

python3 - "$WORK_DIR/secrets/ha_voice_bridge_credential" <<'PY'
import os
import secrets
import sys
from pathlib import Path

dest = Path(sys.argv[1])
fd = os.open(str(dest), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o400)
try:
    os.write(fd, (secrets.token_urlsafe(32) + "\n").encode("utf-8"))
finally:
    os.close(fd)
PY

cat > "$WORK_DIR/ha-config/configuration.yaml" <<'YAML'
homeassistant:
  name: Disposable Secure Home E2E
  time_zone: UTC
  unit_system: metric

api:
config:
frontend:
http:
conversation:
assist_pipeline:

template:
  - cover:
      - name: Disposable Garage Door
        unique_id: disposable_garage_door
        default_entity_id: cover.disposable_garage_door
        device_class: garage
        state: "closed"
        open_cover: []
        close_cover: []
YAML

"$DOCKER_BIN" network create --driver bridge "$NET_NAME" >/dev/null

"$DOCKER_BIN" run -d \
  --name "$WHISPER_CONTAINER" \
  --network "$NET_NAME" \
  --network-alias wyoming-whisper \
  -p "127.0.0.1:${WHISPER_PORT}:10300" \
  --security-opt no-new-privileges:true \
  --cap-drop ALL \
  --memory 1024m \
  --cpus 2.0 \
  --pids-limit 128 \
  -v "$WORK_DIR/wyoming/whisper:/data" \
  "$WHISPER_IMAGE_REF" \
  --model tiny-int8 --language en --download-dir /data --compute-type int8 --beam-size 1 >/dev/null

"$DOCKER_BIN" run -d \
  --name "$PIPER_CONTAINER" \
  --network "$NET_NAME" \
  --network-alias wyoming-piper \
  -p "127.0.0.1:${PIPER_PORT}:10200" \
  --security-opt no-new-privileges:true \
  --cap-drop ALL \
  --memory 512m \
  --cpus 1.0 \
  --pids-limit 64 \
  -v "$WORK_DIR/wyoming/piper:/data" \
  "$PIPER_IMAGE_REF" \
  --voice en_US-lessac-medium --download-dir /data >/dev/null

"$DOCKER_BIN" run -d \
  --name "$HA_CONTAINER" \
  --network "$NET_NAME" \
  -p "127.0.0.1:${HA_PORT}:8123" \
  --security-opt no-new-privileges:true \
  --cap-drop ALL \
  --cap-add CHOWN --cap-add DAC_OVERRIDE --cap-add FOWNER --cap-add SETGID --cap-add SETUID \
  --memory 2048m \
  --cpus 2.0 \
  --pids-limit 256 \
  -e TZ=UTC \
  -v "$WORK_DIR/ha-config:/config" \
  -v "$CUSTOM_COMPONENT_SRC:/config/custom_components/secure_home_assist:ro" \
  -v "$WORK_DIR/secrets/ha_voice_bridge_credential:/run/secure-home/secrets/ha_voice_bridge_credential:ro" \
  -v "$WORK_DIR/bridge-state:/run/secure-home/e2e-state" \
  -v "$HARNESS_PY:/opt/e2e/harness.py:ro" \
  "$HA_IMAGE_REF" >/dev/null

"$DOCKER_BIN" exec -d "$HA_CONTAINER" \
  python3 /opt/e2e/harness.py \
  --serve-bridge \
  --host 127.0.0.1 \
  --port 8787 \
  --credential-file /run/secure-home/secrets/ha_voice_bridge_credential \
  --bridge-state-file /run/secure-home/e2e-state/bridge-state.json

python3 "$HARNESS_PY" \
  --ha-port "$HA_PORT" \
  --whisper-port "$WHISPER_PORT" \
  --piper-port "$PIPER_PORT" \
  --credential-file "$WORK_DIR/secrets/ha_voice_bridge_credential" \
  --bridge-state-file "$WORK_DIR/bridge-state/bridge-state.json"
