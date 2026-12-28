# Assurance Plan: garage-door-state-api

## Purpose

Defines the security and correctness invariants, hostile inputs, proof
obligations, and verification gates proving that `garage-door-state-api`
(GitHub issue #35) satisfies ADR-0001, ADR-0004, ADR-0005, ADR-0008, ADR-0009,
and ADR-0012 end-to-end over HTTP.

---

## Risk Classification

**Risk:** `high`

### Rationale

`GET /v1/garage/doors/{doorId}/state` is the first external HTTP endpoint
serving sensitive physical household state. Any defect in authentication,
spoofing defense, non-disclosing authorization ordering, canonical binding,
state-integrity normalization, or fail-closed audit overflow would directly
expose sensitive household occupancy/security state or create unaudited access.

## Critical Invariants

| ID | Invariant | Class |
|---|---|---|
| GA-INV-001 | Control plane exposes strictly `GET /v1/garage/doors/{doorId}/state` matching `projectOpenApiDocument(HOUSEHOLD_OPERATION_CATALOG, ...)` with `mcp.eligible: false`, zero convenience routes, and zero actuation endpoints. | contract / surface |
| GA-INV-002 | Authentication and spoofing-header checks run BEFORE input validation, topology lookup, authorization, and sensor reads; missing, expired, invalid, and spoofed requests return `401` (or `503` on unconfigured bootstrap), emit `household.authn.failed`, echo zero secrets, and execute zero substrate reads. | security / authn |
| GA-INV-003 | Unexpected query parameters, aliases with spaces, and raw Home Assistant entity IDs fail closed at Step B with `400 validation.invalid_input` and zero substrate reads. | security / validation |
| GA-INV-004 | Canonical-ID-only binding NEVER returns `404` before authorization; unauthorized callers receive indistinguishable `403` across `door:garage-main`, `door:nonexistent`, and `lock:front-door`; delegation denials return `403 authorization.delegation_denied`; PDP `unavailable` / `model_mismatch` return `503` + `household.degraded.refused`; post-permit unmapped/non-garage permits emit `household.authz.binding_failure` + uniform `404` — ALL with zero substrate reads. | security / authz |
| GA-INV-005 | Permitted reads invoke `GarageDoorSubstrateReader` ONLY for the bound canonical `capability:garage_door` entities of the authorized `device.id`, preserve all 4 Track 2 state-integrity regressions end-to-end over HTTP, and validate every `200` payload via `validateOperationResponse(GetGarageDoorState, ...)`. | correctness / integrity |
| GA-INV-006 | Every request emits a causally chained audit trace (`correlation_id` + `causation_id`) with zero raw HA entity IDs or secrets; primary audit outages surface `audit.buffered` in `meta.warnings` and replay FIFO without duplicates on recovery; `AuditBufferOverflowError` at any step fails closed with `503` and never returns unaudited household state. | security / audit |
| GA-INV-007 | Default `ControlPlaneModule` bootstrap opens zero sockets, reads zero secrets, preserves `app.test.ts` / `health.test.ts` / `caller-auth.test.ts` B4 500 safety, keeps `typecheck` & `build` scripts byte-identical, and passes all clean-`dist/` workspace, lint, TS7, scaffold, secret-scan, and OpenSpec gates. | compatibility / governance |

## Proof Obligations

| Invariant | Proof Class | Verification Target |
|---|---|---|
| GA-INV-001 | OpenAPI projection parity & live Fastify 404 method/route probes | `services/control-plane/src/garage-api/garage-api.test.ts` |
| GA-INV-002 | Real-HTTP 401/503 tests for missing/expired/alg:none/HS256/wrong-key/spoofed headers + zero-read spy + secret scan + default bootstrap test | `services/control-plane/src/garage-api/garage-api.test.ts` |
| GA-INV-003 | Real-HTTP 400 tests for aliases, raw HA IDs, `?fields=id`, `?includes=area`, bare `?` + zero-read spy | `services/control-plane/src/garage-api/garage-api.test.ts` |
| GA-INV-004 | Indistinguishable 403 comparison (`user:neighbor`), delegation denial suite, guest expiry zero-cache check, PDP `unavailable`/`model_mismatch` 503 suite, custom permissive PDP post-permit binding failure 404 suite + zero-read spy | `services/control-plane/src/garage-api/garage-api.test.ts` |
| GA-INV-005 | Real-HTTP state matrix (all positions, stale, missing/offline/conflicting companion, disconnect/reconnect, two independent doors, entity-ID scoping spy) + all 4 Track 2 state-integrity regressions through HTTP | `services/control-plane/src/garage-api/garage-api.test.ts` |
| GA-INV-006 | Causal `causation_id` trace assertions, audit outage `audit.buffered` warning + FIFO replay test, and buffer overflow tests at authn, authz, and `state.read` | `services/control-plane/src/garage-api/garage-api.test.ts` & `garage-http-demo.ts` |
| GA-INV-007 | Clean-`dist/` build, lint, typecheck, full vitest suite, `demo:garage-http` (text + `--json`), Syncpack, Prettier, workspace/imports, scaffold, secret scan, OpenSpec strict validate, and Python pytest suite | Full local validation command suite |

## Hostile Corpus

- AuthN & spoofing: missing Bearer, expired JWS, `alg: "none"`, `HS256` key-confusion, wrong signing key, `x-platform-edge-sub` and `x-forwarded-user` alongside a valid Bearer token.
- Input & projection smuggling: URL-encoded alias with spaces (`main%20garage`), uppercase display names, raw HA entity IDs (`cover.garage_main`, `cover.main_garage_door`), `?fields=id`, `?includes=area`, bare `?`.
- Existence-oracle probing: unauthorized `user:neighbor` and authorized `user:homeowner` probing `door:garage-main`, `door:nonexistent`, `lock:front-door`, and `camera:front-porch`.
- Delegation abuse: `agent:rogue` (no delegation), autonomous `agent:home-status`, `agent:expired-delegate`, delegated agent acting for `user:neighbor` or `user:guest-expired`.
- Outage & overflow faults: PDP `unavailable` / `model_mismatch`, primary audit outage with buffer exhaustion at authn / authz / `state.read`, HA WebSocket drop & reconnect.
- Track 2 state-integrity faults: mismatched `entity_id` in `state_changed`, +10m future-dated sensor timestamp + clock catch-up, refresh snapshot omission + delayed pre-snapshot `closed` event, same-millisecond microsecond reordering and exact-microsecond conflicting tie.

## Property Tests

`not_applicable` — deterministic end-to-end real-HTTP matrix tests cover the
complete finite space of authentication, input validation, authorization
verdicts, state outcomes, Track 2 integrity faults, and audit buffer states
deterministically.

## Rollout and Rollback

`not_applicable` — default control-plane bootstrap stays fail-closed without
external sockets or secrets; rollback is reverting the branch commit.

## Knowledge Promotion Determination (ADR-0014)

`not_promoted` — composes existing accepted ADRs (0001, 0004, 0005, 0008, 0009,
0012) directly without introducing a new cross-cutting platform invariant.
