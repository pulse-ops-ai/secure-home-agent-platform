# scripts/benchmarks/

Reproducible, disposable benchmark harnesses for verifying sizing estimates on
disposable or staging hardware before production reliance.

## Contents

| Directory | Purpose |
| --- | --- |
| [`openfga-sqlite/`](openfga-sqlite/README.md) | Disposable ARM64 OpenFGA embedded-SQLite benchmark loading the canonical `household-model.fga` (`1.0.0`) under the `0.5` CPU / `256 MiB` RAM target caps (`ADR-0026` obligation `O3`) |

## Safety boundary

- **Never execute benchmark harnesses against a live production household host**
  (such as `home-agent-pi`) without explicit human operator authorization.
- Harnesses use disposable temporary directories, loopback-only ephemeral ports,
  and zero real household secrets or production host data mounts.
- Consult [`governance/STATE.md`](../../governance/STATE.md) or
  `node scripts/query-governance-state.mjs --json` for current decision
  lifecycle state.
