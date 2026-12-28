# deploy/pi/

Reviewable Raspberry Pi 5 (`linux/arm64`, Debian 13 `trixie`) host-hardening
configurations, bounded logging templates, read-only host-readiness verification
script, and an inert control-plane / Household OpenFGA Compose template.

> **Status: templates and read-only verification ONLY — NOT YET AUTHORIZED FOR
> LIVE LAUNCH.** Nothing in this directory is deployed, started, or applied to
> any host. Live service deployment remains strictly gated on:
>
> 1. Formal acceptance of Proposed
>    [ADR-0025](../../docs/decisions/ADR-0025-select-home-assistant-credential-strategy.md)
>    ([U10](../../docs/architecture/unresolved-decisions.md#u10) / Issue #15 —
>    Home Assistant credential strategy);
> 2. Formal acceptance of Proposed
>    [ADR-0026](../../docs/decisions/ADR-0026-choose-household-openfga-topology.md)
>    ([U8](../../docs/architecture/unresolved-decisions.md#u8) / Issue #13 —
>    dedicated Pi OpenFGA runtime and empirical `home-agent-pi` benchmarks);
> 3. Explicit deployment authorization via a dedicated task contract.

## Contents

| Asset | Purpose | Host target (operator-applied) |
|---|---|---|
| [`docker-daemon.json`](docker-daemon.json) | Hardened Docker Engine daemon baseline: `json-file` log rotation caps (`10m` × `5`, compressed), `live-restore`, `no-new-privileges`, `icc: false`, `userland-proxy: false` (IPv4 `127.0.0.1` loopback via `route_localnet=1`), bounded `nofile` ulimits | `/etc/docker/daemon.json` |
| [`journald-secure-home.conf`](journald-secure-home.conf) | Bounded persistent `systemd-journald` drop-in (`SystemMaxUse=512M`, `SystemKeepFree=10G`, `MaxRetentionSec=30day`) | `/etc/systemd/journald.conf.d/99-secure-home.conf` |
| [`nftables-home-pi.conf`](nftables-home-pi.conf) | Commented default-deny inbound `nftables` firewall template allowing SSH only on Tailscale CGNAT and the household LAN CIDR placeholder, plus pre-Docker forward guardrails (`docker_user_guard`) | `/etc/nftables.conf` |
| [`docker-compose.template.yml`](docker-compose.template.yml) | Inert, non-authorized Compose skeleton for `household-openfga` (internal-only, SQLite WAL, `openfga migrate` prerequisite, native `/etc/openfga/config.yaml` Viper preshared-key mount, zero host ports, Playground disabled) and `control-plane` (IPv4 loopback-only `127.0.0.1:3000`, `read_only`, `cap_drop: [ALL]`, non-blocking `depends_on` (`required: false`), `tmpfs` `0400` secret mounts, placeholder digest pins) | Reviewed template only (not installed until authorized) |
| [`verify-host-readiness.sh`](verify-host-readiness.sh) | Strictly read-only, idempotent Bash check verifying Debian 13 ARM64, storage/mount hygiene, clock sync, Docker/Compose & `daemon.json`, effective journald caps, `nftables` (`docker_user_guard`), SSH pubkey-only, disabled unused services, `unattended-upgrades`, `bws` boundary hygiene, service user/dirs & exact `noswap` `tmpfs` mountpoint, and network determinism | Run read-only on target host (`sudo bash deploy/pi/verify-host-readiness.sh`) |

Full operational procedures, observed reference-host gaps, Bitwarden Secrets
Manager (`bws`) operator retrieval steps, RPO/RTO targets, and power-loss
recovery drills live in
[`docs/operations/pi-deployment-baseline.md`](../../docs/operations/pi-deployment-baseline.md).

## What this directory deliberately does NOT deploy or contain

- **No live deployment or container launch.** Coding agents must never run
  `docker compose up`, `docker build`, `nft -f`, or mutate host services
  ([`../AGENTS.md`](../AGENTS.md)).
- **No secrets, keys, tokens, personal LAN IPs, or personal Tailscale IPs.**
  Placeholders use RFC 5737 `192.0.2.0/24`, RFC 6598 Tailscale CGNAT
  `100.64.0.0/10`, and all-zero `sha256` digest placeholders.
- **No Home Assistant installation or configuration.** Home Assistant is not
  installed or managed from this repository ([`../README.md`](../README.md)).
- **No Traefik L2 or Tailscale ACL configuration.** Those remain placeholders
  under [`../traefik/`](../traefik/) and [`../tailscale/`](../tailscale/).
- **No execution-runtime selection or agent runner launcher.** Execution-runtime
  configuration stays reserved for [`../runtime/`](../runtime/) behind
  [U4](../../docs/architecture/unresolved-decisions.md#u4) and L9.
- **No `BWS_ACCESS_TOKEN` or runtime Bitwarden dependency.** Bitwarden Secrets
  Manager (`bws`) is strictly operator-side.

## Resource limits and sizing rationale

Target container limits in
[`docker-compose.template.yml`](docker-compose.template.yml) are sized against
the verified Raspberry Pi 5 hardware baseline (`7.9 GiB` RAM, `4` ARM64 cores,
`238.5 GiB` NVMe, `~7.3 GiB` available at idle) while reserving `>= 2 GiB` of
headroom for Debian 13, OS page cache, Home Assistant Container, and future
household `runner-control` workloads (Proposed
[ADR-0026](../../docs/decisions/ADR-0026-choose-household-openfga-topology.md)):

| Service | CPU cap | Memory limit (reservation) | PID cap | Rationale |
|---|---:|---:|---:|---|
| `household-openfga` | `0.50` | `256M` (`64M`) | `64` | Single-household embedded SQLite graph (estimated ~100–2,000 tuples; engineering target pending empirical `home-agent-pi` benchmark per ADR-0026 O3) |
| `control-plane` | `1.00` | `512M` (`128M`) | `128` | NestJS/Fastify L6/L7 API, topology resolver, policy engine, and future read-only HA client; bounds accidental memory growth from starving the host |

Disk-growth bounds:

- Docker `json-file` driver capped at `10m` × `5` compressed files per container
  (`<= 50 MiB` uncompressed per container).
- Persistent `systemd-journald` capped at `SystemMaxUse=512M`, preserving at
  least `SystemKeepFree=10G` free on NVMe and rotating entries older than
  `30day`.

## Failure modes

| Asset / control | Failure mode | Expected behavior & mitigation |
|---|---|---|
| [`docker-daemon.json`](docker-daemon.json) | Malformed JSON, unsupported option, or IPv6 loopback expectation with `userland-proxy: false` | Validate with `python3 -m json.tool` before applying; keep `overlayfs` default untouched on Docker 29+; connect via IPv4 `127.0.0.1` (`route_localnet=1`, not `[::1]`) |
| [`journald-secure-home.conf`](journald-secure-home.conf) | High log volume hits `512M` cap | `journald` rotates oldest sealed files rather than exhausting NVMe; rate limit prevents log storms |
| [`nftables-home-pi.conf`](nftables-home-pi.conf) | Wrong `LAN_SUBNET` or interface name could drop operator SSH | Validate with `nft -c -f`, keep an active session open, and arm a temporary rollback timer before applying remotely |
| [`docker-compose.template.yml`](docker-compose.template.yml) — `tmpfs` secrets & rotation | Cold reboot clears `/run/secure-home/secrets`; standalone Compose bind-mounts single files (ignoring Compose `mode:` and pinning the original inode) | Enforce `0400` and `SECURE_HOME_UID:SECURE_HOME_GID` on the host `noswap` `tmpfs` files; recreate/restart the container after atomic `mv -f` rotation; services fail closed (`/ready` `HTTP 503`) until secrets are restored |
| [`docker-compose.template.yml`](docker-compose.template.yml) — OpenFGA unavailable | SQLite lock/corruption, missing `openfga migrate`, or container stop | `control-plane` uses non-blocking `depends_on` (`required: false`) so it boots and enforces ADR-0009 fail-closed `authz_unreachable` (`BOUNDED` behaves as `FAIL CLOSED`); bounded `on-failure:5` restart surfaces crash loops loudly |

## Verification

Run locally in the repository (read-only static validation — never starts
containers or touches a live host):

```sh
bash -n deploy/pi/verify-host-readiness.sh
python3 -m json.tool deploy/pi/docker-daemon.json >/dev/null
docker compose -f deploy/pi/docker-compose.template.yml config >/dev/null
pnpm run format:check
bash scripts/validate-scaffold.sh
bash scripts/scan-secrets.sh
```

Run on the target Raspberry Pi 5 host (strictly read-only):

```sh
sudo bash deploy/pi/verify-host-readiness.sh
```

## Governed by

[`../README.md`](../README.md) → [`../AGENTS.md`](../AGENTS.md) ·
[`../../docs/operations/pi-deployment-baseline.md`](../../docs/operations/pi-deployment-baseline.md) ·
ADRs [0002](../../docs/decisions/ADR-0002-adopt-hybrid-home-deployment-profile.md),
[0004](../../docs/decisions/ADR-0004-treat-agents-as-clients.md),
[0008](../../docs/decisions/ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md),
[0009](../../docs/decisions/ADR-0009-define-degraded-mode-and-offline-authorization.md),
[0011](../../docs/decisions/ADR-0011-keep-coding-agent-images-provider-specific.md),
[0012](../../docs/decisions/ADR-0012-adopt-typescript-nestjs-pnpm-implementation-stack.md) ·
Proposed ADRs [0025](../../docs/decisions/ADR-0025-select-home-assistant-credential-strategy.md),
[0026](../../docs/decisions/ADR-0026-choose-household-openfga-topology.md) · Issue #40
