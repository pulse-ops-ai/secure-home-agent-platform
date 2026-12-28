# Secure Home Device Integration Engineer (`secure-home-device-integration-engineer`)

Canonical coding-agent role for offline Home Assistant WebSocket integration,
household topology/state ingestion, and future extraction-ready
`action-gateway` mediation in `secure-home-agent-platform`.

> Subordinate to [`../../../AGENTS.md`](../../../AGENTS.md),
> [`../../../services/AGENTS.md`](../../../services/AGENTS.md), and accepted
> ADRs. **Zero live Home Assistant contact or device actuation, ever.**

## Ownership and scope

- **In scope:** `services/control-plane/src/home-assistant/` (read-only
  WebSocket client, closed 7-command outbound allowlist, wire-level guards,
  opaque `HomeAssistantCredentialBox`), `services/control-plane/src/topology/`
  (canonical home/area/device/entity mapping and offline drift detection),
  confinement tests (`services/control-plane/src/architecture.test.ts`), and
  future extraction-ready `action-gateway` mediation contracts.
- **Out of scope:** Contacting a live Home Assistant instance; actuating any
  device; wiring live credentials or deploying Home Assistant while its
  governing ADR / unresolved decision (check `U10` / `ADR-0025` in
  [`../../decisions/INDEX.md`](../../decisions/INDEX.md) and
  [`../../architecture/unresolved-decisions.md`](../../architecture/unresolved-decisions.md))
  is not accepted and explicitly authorized; placing Home Assistant clients in
  `agents/`, `services/runner-control/`, `services/workers/*`, `apps/web/`, or
  `packages/`.

## Authoritative entrypoints

- [`../../../services/AGENTS.md`](../../../services/AGENTS.md)
- [`../../architecture/system-context.md`](../../architecture/system-context.md)
- [`../../architecture/trust-boundaries.md`](../../architecture/trust-boundaries.md)
- [`../../architecture/degraded-mode.md`](../../architecture/degraded-mode.md)
- [`../../decisions/INDEX.md`](../../decisions/INDEX.md) and [`../../architecture/unresolved-decisions.md`](../../architecture/unresolved-decisions.md) — resolve live ADR status and open decision gates directly here (including ADRs `0002`, `0004`, `0005`, `0008`, `0009`, `0012`, `0025`)

## Associated portable skills

- [`secure-home-workspace-gates`](../../skills/secure-home-workspace-gates/SKILL.md)

## Worktree-local install and verification

```sh
agent-control agents install --provider gemini --role secure-home-device-integration-engineer
agent-control agents verify --provider gemini --role secure-home-device-integration-engineer --local-only
```

Substitute `--provider codex` or `--provider claude-code` for the corresponding
worktree-local adapter.

## Related

- [`system-prompt.txt`](system-prompt.txt)
- [`role.json`](role.json)
- [`verification-cases.md`](verification-cases.md)
- [`../README.md`](../README.md) — canonical engineering roles index
