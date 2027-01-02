#!/usr/bin/env bash
# ==============================================================================
# DISPOSABLE ARM64 OPENFGA SQLITE BENCHMARK RUNNER (ADR-0026 OBLIGATION O3)
# ==============================================================================
#
# WARNING — DISPOSABLE / STAGING ARM64 HARDWARE OR QEMU EMULATION ONLY:
#   NEVER run this script on a live production `home-agent-pi` without explicit
#   human operator authorization. By default this script refuses to execute if
#   the local hostname matches `home-agent-pi`, uses ONLY a temporary disposable
#   directory, publishes strictly to 127.0.0.1, never touches `/var/lib/secure-home`
#   or `/run/secure-home`, and cleans up all containers and temporary volumes
#   unconditionally on exit.
#
# Pinned OCI release provenance (verified against Docker Hub Registry v2):
#   Release tag:               openfga/openfga:v1.23.1 (2026-12-10T08:40:42Z)
#   Multi-arch index digest:   sha256:f13741663ffebe9ad606fe9f6ed8b38120f55555cf91cdc6e7f322f642517f54
#   Exact linux/arm64 digest:  sha256:004f35e86e257bea8c7afee761ad35287b561eb1dc3bc3337cf22f0962ba1387

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../../.." && pwd)"
MODEL_PATH="${REPO_ROOT}/services/control-plane/src/authorization/household-model.fga"

# Immutable pinned linux/arm64 digest (never a floating tag)
OPENFGA_IMAGE_REPO="openfga/openfga"
OPENFGA_ARM64_DIGEST="sha256:004f35e86e257bea8c7afee761ad35287b561eb1dc3bc3337cf22f0962ba1387"
OPENFGA_PINNED_IMAGE="${OPENFGA_IMAGE_REPO}@${OPENFGA_ARM64_DIGEST}"

# Exact ADR-0026 O3 SQLite & container resource parameters
OPENFGA_DATASTORE_ENGINE="sqlite"
OPENFGA_DATASTORE_URI="file:/var/lib/openfga/openfga.db?_journal_mode=WAL&_busy_timeout=5000"
OPENFGA_DATASTORE_MAX_OPEN_CONNS="4"
OPENFGA_PLAYGROUND_ENABLED="false"
CONTAINER_CPUS="0.5"
CONTAINER_MEMORY="256m"
CONTAINER_MEMORY_MIB="256"
CONTAINER_PIDS_LIMIT="64"
CONTAINER_USER="$(id -u):$(id -g)"

ITERATIONS=100
WARMUP=10
EXTRA_TUPLES=200
CONCURRENCY=8
HOST_PORT=18080
P99_THRESHOLD_MS=50
OUTPUT_DIR=""
DRY_RUN=0
ALLOW_PROD_HOST=0
TEST_HOSTNAME_SET=0
TEST_HOSTNAME_OVERRIDE=""

usage() {
  cat <<'EOF'
Usage: run-arm64-sqlite-benchmark.sh [options]

Disposable ARM64 OpenFGA SQLite benchmark matching ADR-0026 obligation O3.
WARNING: Disposable / staging ARM64 hardware or QEMU emulation ONLY. Never run
on production `home-agent-pi` without explicit human operator authorization.

Options:
  --dry-run                         Print pinned image, O3 tuning, and commands without running Docker
  --iterations N                    Measured iterations per Check scenario (default: 100)
  --warmup N                        Warmup iterations per Check scenario (default: 10)
  --extra-tuples N                  Synthetic household tuples added beyond canonical fixtures (default: 200)
  --concurrency N                   Concurrent Check readers during revocation test (default: 8)
  --port PORT                       Loopback host port bound to 127.0.0.1 (default: 18080)
  --p99-threshold-ms MS             Aggregate Check p99 threshold in ms (default: 50)
  --output-dir DIR                  Directory for JSON and Markdown summary reports
  --allow-production-host           Required (paired with ALLOW_PRODUCTION_PI_BENCHMARK=YES) ONLY if a human
                                    operator explicitly authorizes running on a host matching home-agent-pi
  --test-hostname HOST              Simulated hostname for offline guardrail verification; strictly permitted
                                    ONLY together with --dry-run (rejected with exit 2 otherwise)
  -h, --help                        Show this help text
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1; shift ;;
    --iterations) [ $# -ge 2 ] || { echo "ERROR: $1 requires a value" >&2; usage >&2; exit 2; }; ITERATIONS="$2"; shift 2 ;;
    --warmup) [ $# -ge 2 ] || { echo "ERROR: $1 requires a value" >&2; usage >&2; exit 2; }; WARMUP="$2"; shift 2 ;;
    --extra-tuples) [ $# -ge 2 ] || { echo "ERROR: $1 requires a value" >&2; usage >&2; exit 2; }; EXTRA_TUPLES="$2"; shift 2 ;;
    --concurrency) [ $# -ge 2 ] || { echo "ERROR: $1 requires a value" >&2; usage >&2; exit 2; }; CONCURRENCY="$2"; shift 2 ;;
    --port) [ $# -ge 2 ] || { echo "ERROR: $1 requires a value" >&2; usage >&2; exit 2; }; HOST_PORT="$2"; shift 2 ;;
    --p99-threshold-ms) [ $# -ge 2 ] || { echo "ERROR: $1 requires a value" >&2; usage >&2; exit 2; }; P99_THRESHOLD_MS="$2"; shift 2 ;;
    --output-dir) [ $# -ge 2 ] || { echo "ERROR: $1 requires a value" >&2; usage >&2; exit 2; }; OUTPUT_DIR="$2"; shift 2 ;;
    --allow-production-host) ALLOW_PROD_HOST=1; shift ;;
    --test-hostname) [ $# -ge 2 ] || { echo "ERROR: $1 requires a value" >&2; usage >&2; exit 2; }; TEST_HOSTNAME_SET=1; TEST_HOSTNAME_OVERRIDE="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "ERROR: unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

if [ "${TEST_HOSTNAME_SET}" -eq 1 ]; then
  if [ "${DRY_RUN}" -ne 1 ]; then
    echo "ERROR: --test-hostname is only permitted together with --dry-run (production-host guardrail cannot be overridden for execution)." >&2
    exit 2
  fi
  if [ -z "${TEST_HOSTNAME_OVERRIDE}" ]; then
    echo "ERROR: --test-hostname requires a non-empty hostname value." >&2
    exit 2
  fi
fi

normalize_hostname_token() {
  printf '%s' "$1" | tr '[:upper:]' '[:lower:]' | tr -d '\r\n' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//'
}

is_prod_pi_hostname() {
  local token
  token="$(normalize_hostname_token "$1")"
  [ -n "${token}" ] || return 1
  case "${token}" in
    home-agent-pi|home-agent-pi.*) return 0 ;;
    *) return 1 ;;
  esac
}

enforce_production_host_guardrail() {
  local tokens=()
  local h_short="" h_full="" u_node="" etc_host=""

  if [ "${DRY_RUN}" -eq 1 ] && [ "${TEST_HOSTNAME_SET}" -eq 1 ]; then
    tokens+=("${TEST_HOSTNAME_OVERRIDE}")
  else
    h_short="$(normalize_hostname_token "$(hostname -s 2>/dev/null || true)")"
    h_full="$(normalize_hostname_token "$(hostname 2>/dev/null || true)")"
    u_node="$(normalize_hostname_token "$(uname -n 2>/dev/null || true)")"

    # Fail closed if BOTH hostname and uname -n fail or return empty.
    # /etc/hostname is inspected strictly as an additional defense-in-depth
    # production-host signal, never as a fallback that masks broken host probes.
    if [ -z "${h_short}" ] && [ -z "${h_full}" ] && [ -z "${u_node}" ]; then
      echo "ERROR: unable to determine host identity reliably; refusing to run benchmark." >&2
      exit 2
    fi

    [ -n "${h_short}" ] && tokens+=("${h_short}")
    [ -n "${h_full}" ] && tokens+=("${h_full}")
    [ -n "${u_node}" ] && tokens+=("${u_node}")

    if [ -r /etc/hostname ]; then
      etc_host="$(normalize_hostname_token "$(cat /etc/hostname 2>/dev/null || true)")"
      [ -n "${etc_host}" ] && tokens+=("${etc_host}")
    fi
  fi

  local tok
  for tok in "${tokens[@]}"; do
    if is_prod_pi_hostname "${tok}"; then
      if [ "${ALLOW_PROD_HOST}" -ne 1 ] || [ "${ALLOW_PRODUCTION_PI_BENCHMARK:-}" != "YES" ]; then
        echo "REFUSED: detected production Pi hostname '${tok}' (production-host guardrail)." >&2
        echo "This benchmark is intended ONLY for disposable/staging ARM64 hardware or QEMU emulation." >&2
        echo "If a human operator explicitly authorizes a disposable run on this host, set BOTH:" >&2
        echo "  ALLOW_PRODUCTION_PI_BENCHMARK=YES and --allow-production-host" >&2
        exit 2
      fi
    fi
  done
}

enforce_production_host_guardrail

if [ ! -f "${MODEL_PATH}" ]; then
  echo "ERROR: canonical household model not found at ${MODEL_PATH}" >&2
  exit 2
fi

HOST_ARCH="$(uname -m)"
EMULATED_FLAG=""
if [ "${HOST_ARCH}" != "aarch64" ] && [ "${HOST_ARCH}" != "arm64" ]; then
  EMULATED_FLAG="--emulated"
fi

echo "=============================================================================="
echo "DISPOSABLE ARM64 OPENFGA SQLITE BENCHMARK (ADR-0026 OBLIGATION O3)"
echo "WARNING: Disposable / staging ARM64 or QEMU emulation ONLY."
echo "Pinned Image: ${OPENFGA_PINNED_IMAGE}"
echo "Platform:     linux/arm64 (host arch: ${HOST_ARCH})"
echo "Model:        ${MODEL_PATH}"
echo "Tuning:       engine=${OPENFGA_DATASTORE_ENGINE} max_open_conns=${OPENFGA_DATASTORE_MAX_OPEN_CONNS} playground=${OPENFGA_PLAYGROUND_ENABLED}"
echo "Caps:         --cpus=${CONTAINER_CPUS} --memory=${CONTAINER_MEMORY} --memory-swap=${CONTAINER_MEMORY} --pids-limit=${CONTAINER_PIDS_LIMIT}"
echo "=============================================================================="

if [ "${DRY_RUN}" -eq 1 ]; then
  cat <<EOF
[dry-run] Would create disposable temp workspace and ephemeral 0400 Viper auth config.
[dry-run] Step 1 (migrate):
  docker run --rm --platform linux/arm64 \\
    --user "${CONTAINER_USER}" \\
    --cpus=${CONTAINER_CPUS} --memory=${CONTAINER_MEMORY} --memory-swap=${CONTAINER_MEMORY} --pids-limit=${CONTAINER_PIDS_LIMIT} \\
    --read-only --cap-drop=ALL --security-opt=no-new-privileges:true \\
    --tmpfs /tmp:rw,noexec,nosuid,nodev,size=16m \\
    -e OPENFGA_DATASTORE_ENGINE=${OPENFGA_DATASTORE_ENGINE} \\
    -e "OPENFGA_DATASTORE_URI=${OPENFGA_DATASTORE_URI}" \\
    -e OPENFGA_DATASTORE_MAX_OPEN_CONNS=${OPENFGA_DATASTORE_MAX_OPEN_CONNS} \\
    -v "<DISPOSABLE_DIR>/data:/var/lib/openfga" \\
    "${OPENFGA_PINNED_IMAGE}" migrate
[dry-run] Step 2 (run):
  docker run -d --name "<DISPOSABLE_CONTAINER>" --platform linux/arm64 \\
    --user "${CONTAINER_USER}" \\
    --cpus=${CONTAINER_CPUS} --memory=${CONTAINER_MEMORY} --memory-swap=${CONTAINER_MEMORY} --pids-limit=${CONTAINER_PIDS_LIMIT} \\
    --read-only --cap-drop=ALL --security-opt=no-new-privileges:true \\
    --tmpfs /tmp:rw,noexec,nosuid,nodev,size=16m \\
    -p "127.0.0.1:${HOST_PORT}:8080" \\
    -e OPENFGA_DATASTORE_ENGINE=${OPENFGA_DATASTORE_ENGINE} \\
    -e "OPENFGA_DATASTORE_URI=${OPENFGA_DATASTORE_URI}" \\
    -e OPENFGA_DATASTORE_MAX_OPEN_CONNS=${OPENFGA_DATASTORE_MAX_OPEN_CONNS} \\
    -e OPENFGA_PLAYGROUND_ENABLED=${OPENFGA_PLAYGROUND_ENABLED} \\
    -e OPENFGA_AUTHN_METHOD=preshared \\
    -e OPENFGA_HTTP_ADDR=0.0.0.0:8080 \\
    -e OPENFGA_GRPC_ADDR=0.0.0.0:8081 \\
    -e OPENFGA_LOG_FORMAT=json \\
    -e OPENFGA_LOG_LEVEL=warn \\
    -v "<DISPOSABLE_DIR>/data:/var/lib/openfga" \\
    -v "<DISPOSABLE_DIR>/config.yaml:/etc/openfga/config.yaml:ro" \\
    "${OPENFGA_PINNED_IMAGE}" run
[dry-run] Step 3 (benchmark + clean restart persistence):
  node "${SCRIPT_DIR}/benchmark.mjs" --phase benchmark --base-url "http://127.0.0.1:${HOST_PORT}" \\
    --iterations "${ITERATIONS}" --warmup "${WARMUP}" --extra-tuples "${EXTRA_TUPLES}" --concurrency "${CONCURRENCY}"
  docker stop --time 15 "<DISPOSABLE_CONTAINER>" && docker start "<DISPOSABLE_CONTAINER>"
  node "${SCRIPT_DIR}/benchmark.mjs" --phase verify-restart --base-url "http://127.0.0.1:${HOST_PORT}"
EOF
  exit 0
fi

for cmd in docker node curl python3; do
  if ! command -v "${cmd}" >/dev/null 2>&1; then
    echo "ERROR: required command '${cmd}' not found in PATH" >&2
    exit 2
  fi
done

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/openfga-sqlite-bench.XXXXXX")"
CONTAINER_NAME="openfga-sqlite-bench-$$"
SAMPLER_PID=""

cleanup() {
  if [ -n "${SAMPLER_PID}" ]; then
    kill "${SAMPLER_PID}" >/dev/null 2>&1 || true
    wait "${SAMPLER_PID}" 2>/dev/null || true
  fi
  docker rm -f "${CONTAINER_NAME}" >/dev/null 2>&1 || true
  rm -rf "${WORK_DIR}"
}
trap cleanup EXIT

mkdir -p "${WORK_DIR}/data" "${WORK_DIR}/out"
chmod 0700 "${WORK_DIR}" "${WORK_DIR}/data"

# Generate an ephemeral runtime-only preshared key (never printed or committed)
EPHEMERAL_KEY_FILE="${WORK_DIR}/bench_key"
VIPER_CONFIG_FILE="${WORK_DIR}/config.yaml"
(
  umask 077
  python3 -c 'import secrets; print(secrets.token_hex(24), end="")' > "${EPHEMERAL_KEY_FILE}"
  chmod 0400 "${EPHEMERAL_KEY_FILE}"
  python3 - "${EPHEMERAL_KEY_FILE}" "${VIPER_CONFIG_FILE}" <<'PY'
import json, pathlib, sys
key_val = pathlib.Path(sys.argv[1]).read_text(encoding="utf-8").strip()
cfg = {"authn": {"method": "preshared", "preshared": {"keys": [key_val]}}}
pathlib.Path(sys.argv[2]).write_text(json.dumps(cfg) + "\n", encoding="utf-8")
PY
  chmod 0400 "${VIPER_CONFIG_FILE}"
)

now_ms() {
  python3 -c 'import time; print(f"{time.monotonic() * 1000:.3f}")'
}

diff_ms() {
  python3 -c 'import sys; print(f"{max(0.0, float(sys.argv[2]) - float(sys.argv[1])):.3f}")' "$1" "$2"
}

wait_healthz() {
  local start_t deadline=60 running
  start_t="$(now_ms)"
  for _ in $(seq 1 $((deadline * 10))); do
    if curl -fsS "http://127.0.0.1:${HOST_PORT}/healthz" >/dev/null 2>&1; then
      diff_ms "${start_t}" "$(now_ms)"
      return 0
    fi
    running="$(docker inspect --format '{{.State.Running}}' "${CONTAINER_NAME}" 2>/dev/null || echo false)"
    if [ "${running}" != "true" ]; then
      echo "ERROR: OpenFGA container '${CONTAINER_NAME}' exited before passing /healthz" >&2
      docker logs "${CONTAINER_NAME}" >&2 || true
      return 1
    fi
    sleep 0.1
  done
  echo "ERROR: OpenFGA container did not pass /healthz within ${deadline}s" >&2
  docker logs "${CONTAINER_NAME}" >&2 || true
  return 1
}

sample_rss_mib() {
  local raw
  if ! raw="$(docker stats --no-stream --format '{{.MemUsage}}' "${CONTAINER_NAME}" 2>/dev/null)"; then
    echo "ERROR: docker stats failed for ${CONTAINER_NAME} (is memory cgroup accounting enabled?)" >&2
    return 1
  fi
  python3 - "${raw}" <<'PY'
import re, sys
raw = sys.argv[1].split("/")[0].strip()
m = re.match(r"^([0-9]+(?:\.[0-9]+)?)\s*([A-Za-z]+)$", raw)
if not m:
    print(f"ERROR: failed to parse positive RSS from docker stats MemUsage: {sys.argv[1]!r}", file=sys.stderr)
    sys.exit(1)
val = float(m.group(1))
unit = m.group(2).lower()
factors = {
    "b": 1 / (1024 * 1024),
    "kib": 1 / 1024,
    "kb": 1000 / (1024 * 1024),
    "mib": 1.0,
    "mb": 1000 * 1000 / (1024 * 1024),
    "gib": 1024.0,
    "gb": 1000 ** 3 / (1024 * 1024),
}
if unit not in factors:
    print(f"ERROR: unknown RSS unit in docker stats MemUsage: {sys.argv[1]!r}", file=sys.stderr)
    sys.exit(1)
mib = val * factors[unit]
if mib <= 0.0:
    print(f"ERROR: non-positive RSS ({mib:.6f} MiB) from docker stats MemUsage: {sys.argv[1]!r} (memory cgroups disabled?)", file=sys.stderr)
    sys.exit(1)
print(f"{mib:.3f}")
PY
}

echo "Step 1/5: Running disposable openfga migrate..."
MIG_START="$(now_ms)"
docker run --rm \
  --platform linux/arm64 \
  --user "${CONTAINER_USER}" \
  --cpus="${CONTAINER_CPUS}" \
  --memory="${CONTAINER_MEMORY}" \
  --memory-swap="${CONTAINER_MEMORY}" \
  --pids-limit="${CONTAINER_PIDS_LIMIT}" \
  --read-only \
  --cap-drop=ALL \
  --security-opt=no-new-privileges:true \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=16m \
  -e "OPENFGA_DATASTORE_ENGINE=${OPENFGA_DATASTORE_ENGINE}" \
  -e "OPENFGA_DATASTORE_URI=${OPENFGA_DATASTORE_URI}" \
  -e "OPENFGA_DATASTORE_MAX_OPEN_CONNS=${OPENFGA_DATASTORE_MAX_OPEN_CONNS}" \
  -v "${WORK_DIR}/data:/var/lib/openfga" \
  "${OPENFGA_PINNED_IMAGE}" migrate
MIGRATE_MS="$(diff_ms "${MIG_START}" "$(now_ms)")"

echo "Step 2/5: Starting disposable ARM64 openfga run (${CONTAINER_CPUS} CPU / ${CONTAINER_MEMORY})..."
docker run -d \
  --name "${CONTAINER_NAME}" \
  --platform linux/arm64 \
  --user "${CONTAINER_USER}" \
  --cpus="${CONTAINER_CPUS}" \
  --memory="${CONTAINER_MEMORY}" \
  --memory-swap="${CONTAINER_MEMORY}" \
  --pids-limit="${CONTAINER_PIDS_LIMIT}" \
  --read-only \
  --cap-drop=ALL \
  --security-opt=no-new-privileges:true \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=16m \
  -p "127.0.0.1:${HOST_PORT}:8080" \
  -e "OPENFGA_DATASTORE_ENGINE=${OPENFGA_DATASTORE_ENGINE}" \
  -e "OPENFGA_DATASTORE_URI=${OPENFGA_DATASTORE_URI}" \
  -e "OPENFGA_DATASTORE_MAX_OPEN_CONNS=${OPENFGA_DATASTORE_MAX_OPEN_CONNS}" \
  -e "OPENFGA_PLAYGROUND_ENABLED=${OPENFGA_PLAYGROUND_ENABLED}" \
  -e "OPENFGA_AUTHN_METHOD=preshared" \
  -e "OPENFGA_HTTP_ADDR=0.0.0.0:8080" \
  -e "OPENFGA_GRPC_ADDR=0.0.0.0:8081" \
  -e "OPENFGA_LOG_FORMAT=json" \
  -e "OPENFGA_LOG_LEVEL=warn" \
  -v "${WORK_DIR}/data:/var/lib/openfga" \
  -v "${VIPER_CONFIG_FILE}:/etc/openfga/config.yaml:ro" \
  "${OPENFGA_PINNED_IMAGE}" run >/dev/null

COLD_START_MS="$(wait_healthz)"
IDLE_RSS_MIB="$(sample_rss_mib)"

echo "Step 3/5: Running Check + concurrent revocation benchmark..."
RSS_LOG="${WORK_DIR}/rss_samples.txt"
printf '%s\n' "${IDLE_RSS_MIB}" > "${RSS_LOG}"
(
  while true; do
    if rss_sample="$(sample_rss_mib 2>/dev/null)"; then
      printf '%s\n' "${rss_sample}" >> "${RSS_LOG}"
    fi
    sleep 0.5
  done
) &
SAMPLER_PID=$!

STATE_FILE="${WORK_DIR}/phase1-state.json"
# shellcheck disable=SC2086
node "${SCRIPT_DIR}/benchmark.mjs" \
  --phase benchmark \
  --base-url "http://127.0.0.1:${HOST_PORT}" \
  --auth-key-file "${EPHEMERAL_KEY_FILE}" \
  --model-path "${MODEL_PATH}" \
  --iterations "${ITERATIONS}" \
  --warmup "${WARMUP}" \
  --extra-tuples "${EXTRA_TUPLES}" \
  --concurrency "${CONCURRENCY}" \
  --state-out "${STATE_FILE}"

kill "${SAMPLER_PID}" >/dev/null 2>&1 || true
wait "${SAMPLER_PID}" 2>/dev/null || true
SAMPLER_PID=""

BURST_RSS_MIB="$(python3 - "${RSS_LOG}" <<'PY'
import sys
vals = [float(x) for x in open(sys.argv[1], encoding="utf-8") if x.strip()]
positive = [v for v in vals if v > 0.0]
if not positive:
    print("ERROR: no positive RSS samples recorded (memory cgroups disabled?)", file=sys.stderr)
    sys.exit(1)
print(f"{max(positive):.3f}")
PY
)"

file_size_or_zero() {
  if [ -f "$1" ]; then
    stat -c '%s' "$1"
  else
    echo "0"
  fi
}

SQLITE_DB_BYTES="$(file_size_or_zero "${WORK_DIR}/data/openfga.db")"
SQLITE_WAL_BYTES="$(file_size_or_zero "${WORK_DIR}/data/openfga.db-wal")"
SQLITE_SHM_BYTES="$(file_size_or_zero "${WORK_DIR}/data/openfga.db-shm")"

echo "Step 4/5: Executing clean container restart and verifying persistence..."
docker stop --time 15 "${CONTAINER_NAME}" >/dev/null
docker start "${CONTAINER_NAME}" >/dev/null
RESTART_MS="$(wait_healthz)"

JSON_REPORT="${WORK_DIR}/out/report.json"
MD_REPORT="${WORK_DIR}/out/summary.md"
if [ -n "${OUTPUT_DIR}" ]; then
  mkdir -p "${OUTPUT_DIR}"
  JSON_REPORT="${OUTPUT_DIR}/openfga-sqlite-benchmark.json"
  MD_REPORT="${OUTPUT_DIR}/openfga-sqlite-benchmark.md"
fi

echo "Step 5/5: Running restart persistence verification and emitting reports..."
BENCH_EXIT=0
# shellcheck disable=SC2086
node "${SCRIPT_DIR}/benchmark.mjs" \
  --phase verify-restart \
  --base-url "http://127.0.0.1:${HOST_PORT}" \
  --auth-key-file "${EPHEMERAL_KEY_FILE}" \
  --model-path "${MODEL_PATH}" \
  --state-in "${STATE_FILE}" \
  --pinned-image "${OPENFGA_PINNED_IMAGE}" \
  --host-arch "${HOST_ARCH}" \
  ${EMULATED_FLAG} \
  --migrate-ms "${MIGRATE_MS}" \
  --cold-start-ms "${COLD_START_MS}" \
  --restart-ms "${RESTART_MS}" \
  --idle-rss-mib "${IDLE_RSS_MIB}" \
  --burst-rss-mib "${BURST_RSS_MIB}" \
  --sqlite-db-bytes "${SQLITE_DB_BYTES}" \
  --sqlite-wal-bytes "${SQLITE_WAL_BYTES}" \
  --sqlite-shm-bytes "${SQLITE_SHM_BYTES}" \
  --memory-cap-mib "${CONTAINER_MEMORY_MIB}" \
  --cpu-cap-cores "${CONTAINER_CPUS}" \
  --p99-threshold-ms "${P99_THRESHOLD_MS}" \
  --json-out "${JSON_REPORT}" \
  --markdown-out "${MD_REPORT}" || BENCH_EXIT=$?

if [ -f "${MD_REPORT}" ]; then
  if [ "${BENCH_EXIT}" -ne 0 ]; then
    cat "${MD_REPORT}" >&2
  else
    cat "${MD_REPORT}"
  fi
fi
if [ -n "${OUTPUT_DIR}" ]; then
  echo "Reports written to:"
  echo "  JSON:     ${JSON_REPORT}"
  echo "  Markdown: ${MD_REPORT}"
fi
exit "${BENCH_EXIT}"
