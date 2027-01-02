# Disposable ARM64 OpenFGA SQLite Benchmark (`ADR-0026` Obligation `O3`)

Self-contained, reproducible, disposable benchmark harness that exercises the
**actual canonical**
[`services/control-plane/src/authorization/household-model.fga`](../../../services/control-plane/src/authorization/household-model.fga)
(`schema 1.1`, `1.0.0`) against an immutable `linux/arm64` digest-pinned
`openfga/openfga` container configured with `ADR-0026` obligation `O3` SQLite
tuning and Pi 5 resource ceilings (`0.5` CPU / `256 MiB` RAM).

> **WARNING — DISPOSABLE / STAGING HARDWARE OR QEMU EMULATION ONLY**
>
> **NEVER** execute this benchmark on a live production `home-agent-pi` without
> explicit human operator authorization. The runner script inspects actual host
> identity across `hostname -s`, `hostname`, `uname -n`, and `/etc/hostname` (as
> defense-in-depth), fails closed (`exit 2`) if host identity cannot be
> determined reliably, and refuses execution (`exit 2`) if **any** detected
> hostname token matches `home-agent-pi` or `home-agent-pi.*` unless **both**
> `ALLOW_PRODUCTION_PI_BENCHMARK=YES` and `--allow-production-host` are
> explicitly set. The `--test-hostname` flag is strictly restricted to
> `--dry-run` preview mode (exits `2` without running Docker if used without
> `--dry-run`). The runner never touches `/var/lib/secure-home` or
> `/run/secure-home`, publishes strictly to `127.0.0.1`, and destroys its
> disposable container and temporary SQLite volume unconditionally on exit.
>
> Consult [`governance/STATE.md`](../../../governance/STATE.md) for current
> decision lifecycle state.

## Pinned OCI Image and Exact `O3` Configuration

| Setting | Value | Rationale |
| --- | --- | --- |
| **Pinned image** | `openfga/openfga@sha256:004f35e86e257bea8c7afee761ad35287b561eb1dc3bc3337cf22f0962ba1387` | Immutable `linux/arm64` manifest digest for `openfga/openfga:v1.23.1` (multi-arch index `sha256:f13741663ffebe9ad606fe9f6ed8b38120f55555cf91cdc6e7f322f642517f54`) |
| **Platform** | `--platform linux/arm64` | Matches Raspberry Pi 5 target architecture (runs natively on ARM64 or via QEMU binfmt on x86_64) |
| **Resource caps** | `--cpus=0.5`, `--memory=256m`, `--memory-swap=256m`, `--pids-limit=64` | Matches `ADR-0026` initial Pi 5 target caps (`--memory-swap=256m` prevents swap from masking RSS pressure) |
| **Container hardening** | `--user "$(id -u):$(id -g)"`, `--read-only`, `--cap-drop=ALL`, `--security-opt=no-new-privileges:true`, ephemeral `--tmpfs /tmp:rw,noexec,nosuid,nodev,size=16m` | Matches host bind-mount UID/GID ownership (`0700` data / `0400` auth config) and mirrors [`deploy/pi/docker-compose.template.yml`](../../../deploy/pi/docker-compose.template.yml) |
| **Datastore** | `OPENFGA_DATASTORE_ENGINE=sqlite`, `OPENFGA_DATASTORE_URI=file:/var/lib/openfga/openfga.db?_journal_mode=WAL&_busy_timeout=5000`, `OPENFGA_DATASTORE_MAX_OPEN_CONNS=4` | Exact `ADR-0026` `O3` WAL + busy-timeout + connection-pool bounds |
| **Playground & auth** | `OPENFGA_PLAYGROUND_ENABLED=false`, `OPENFGA_AUTHN_METHOD=preshared` (ephemeral runtime-generated key in disposable `0400` Viper `/etc/openfga/config.yaml`) | Zero playground exposure, authenticated B5 posture, zero committed credentials |
| **Model under test** | [`services/control-plane/src/authorization/household-model.fga`](../../../services/control-plane/src/authorization/household-model.fga) | Loaded directly from disk and converted to OpenFGA `schema 1.1` JSON (`1.0.0`, 8 canonical types + `not_expired` condition) |

## Files

| File | Role |
| --- | --- |
| [`run-arm64-sqlite-benchmark.sh`](run-arm64-sqlite-benchmark.sh) | Disposable ARM64 Docker harness: runs `openfga migrate`, starts `openfga run` under `0.5 CPU / 256m`, samples idle/burst RSS and SQLite WAL/SHM footprint, runs `benchmark.mjs`, executes a clean container restart, verifies persistence, emits JSON + Markdown reports, and cleans up unconditionally |
| [`benchmark.mjs`](benchmark.mjs) | Dependency-free Node.js benchmark driver: parses canonical `household-model.fga` into OpenFGA `schema 1.1` JSON, seeds canonical household fixtures + configurable synthetic tuples, measures `Check` p50/p95/p99 latency across delegated permit, unauthorized deny, autonomous deny, and guest-expiry checks, measures concurrent `Check` + tuple revocation latency, verifies clean restart persistence, and evaluates measured RSS/latency/footprint against `ADR-0026` target caps |

## What the Benchmark Measures

1. **Container migration & cold start (`migrate_ms`, `cold_start_ms`):** time
   for `openfga migrate` and time from `openfga run` container start until
   `/healthz` reports healthy.
2. **Canonical model & tuple load (`model_load_ms`, `tuple_load_ms`):** time to
   load `household-model.fga` (`1.0.0`) and seed the canonical household graph
   plus configurable synthetic tuples (`--extra-tuples`, default `200`, matching
   the estimated 100–2,000 single-household tuple range).
3. **Pinned-model `Check` latency (`p50_ms`, `p95_ms`, `p99_ms`)** with explicit
   `authorization_model_id` pinning on every request:
   - `delegated_permit`: 3-step delegated household garage-door read
     (`user:homeowner` → `agent:home-status` → `capability:garage_door` →
     `door:garage-main`)
   - `unauthorized_deny`: `user:neighbor` denied `can_read_sensitive` on
     `door:garage-main`
   - `autonomous_deny`: `agent:home-status` denied `can_read_sensitive` on
     `door:garage-main` (alongside non-sensitive `sensor:garage-temp` sanity
     check)
   - `guest_expiry_active_permit` & `guest_expiry_expired_deny`: `not_expired`
     timestamp condition before (`12:00:00Z`) and after (`18:00:01Z`) guest
     expiry
4. **Concurrent `Check` + tuple revocation latency:** concurrent read workers
   against SQLite WAL while deleting an active guest tuple, measuring delete
   commit latency, zero SQLite lock errors (`concurrent_check_errors === 0`),
   and immediate post-revocation `allowed: false`.
5. **Memory & NVMe SQLite footprint:** idle RSS MiB, peak burst RSS MiB (compared
   against `256 MiB` cap), and SQLite `.db`, `-wal`, and `-shm` sizes (compared
   against `50 MiB` target).
6. **Clean restart persistence:** stops and restarts the container cleanly
   (`docker stop --time 15`), re-verifies the pinned `authorization_model_id`,
   confirms `delegated_permit` persists, and confirms the revoked guest tuple
   remains revoked across restart.

## Usage (Disposable / Staging Hardware Only)

Preview exact pinned digest, flags, and container commands offline (`--dry-run`
touches nothing and requires no Docker daemon):

```sh
bash scripts/benchmarks/openfga-sqlite/run-arm64-sqlite-benchmark.sh --dry-run
```

Run on a disposable/staging ARM64 host (or local x86_64 Docker with QEMU binfmt
emulation, noting emulation latency is slower than native Pi 5 NVMe):

```sh
bash scripts/benchmarks/openfga-sqlite/run-arm64-sqlite-benchmark.sh \
  --iterations 100 \
  --extra-tuples 200 \
  --concurrency 8 \
  --output-dir ./benchmark-results
```

## Offline Regression Verification (CI / Zero Docker Required)

Deterministic offline tests exercise `benchmark.mjs` end-to-end against a
loopback mock OpenFGA HTTP server, verify `bash -n` and `node --check`, validate
the pinned `linux/arm64` `@sha256:` digest, confirm `OPENFGA_PLAYGROUND_ENABLED=false`
and production-host refusal guardrails, and test pass/fail threshold checks:

```sh
UV_PYTHON=3.13 uv run --offline pytest tests/test_openfga_benchmark.py -q
```
