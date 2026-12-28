# Assurance Plan: governed-agent-sdk

## Purpose

Defines the security and correctness invariants, hostile inputs, proof
obligations, and verification gates proving `@secure-home/agent-sdk` (GitHub
Issue #36) enforces strict capability scoping, fail-closed validation,
spoofing-safe transport, zero credential leakage, non-collapsed outcomes, and
Track 2 TS7 workspace conformance.

---

## Risk Classification

**Risk:** `high`

### Rationale

`@secure-home/agent-sdk` is the client boundary through which household agents
consume sensitive physical state from the control plane. Any generic HTTP
escape hatch, raw substrate leakage, credential leak, silent error collapse,
or spoofed-header defect would compromise least privilege or misreport
sensitive household state.

## Critical Invariants

| ID | Invariant | Class |
|---|---|---|
| SDK-INV-001 | `@secure-home/agent-sdk` sits at Layer 4 with runtime dependencies strictly limited to `@secure-home/contracts`, `@secure-home/errors`, and `@secure-home/api-contracts`, zero external runtime deps, and zero substrate/framework/control-plane imports. | architecture / layering |
| SDK-INV-002 | Public export surface and SDK instance expose ONLY the approved read-only `garage.getDoorState` capability (`mcp.eligible: false`); zero generic HTTP methods and zero actuation or non-garage-read capabilities exist. | security / capability |
| SDK-INV-003 | Invalid `baseUrl` values (non-http/https, userinfo credentials, queries, fragments, traversal) fail closed at construction without leaking credentials; raw HA entity IDs, aliases, prototype keys, traversal segments, and extra fields fail closed locally (`invalid_input`, `source: 'client'`) with zero token lookup and zero transport calls. | security / validation |
| SDK-INV-004 | Outbound wire headers contain ONLY `accept`, `authorization`, `x-correlation-id`, `x-request-id`, and optional `x-causation-id` (zero spoofed identity/run headers); `redirect: 'manual'` prevents redirect token forwarding; tokens never appear in errors, URLs, SDK serialization, or recorded synthetic calls. | security / transport |
| SDK-INV-005 | Every `200` response passes `application/json` + `validateOperationResponse(GetGarageDoorState, ...)` + `resource.id === doorId`, every handled error passes `application/problem+json` + `ProblemDetails` + matching status, and every canonical outcome (`ok` fresh/stale/unknown/unavailable/ambiguous, `401`, `403`, `404`, `409`, `400`, `503`, `transport_error`) remains strictly non-collapsed. | correctness / contract |
| SDK-INV-006 | Real `FetchAgentSdkTransport` against live `#35` `startGovernedControlPlane` satisfies all authorized, unauthenticated, denied, ambiguous-topology, degraded/overflow, audit-buffered, local-reject, and causal audit trace join contracts. | integration / e2e |
| SDK-INV-007 | Clean-`dist/` build, lint, typecheck, Syncpack, Prettier, workspace/imports, lint-policy, toolchain-boundaries, scaffold, secret-scan, OpenSpec strict validation, and Track 2 TS7 pytest admission suites all pass. | governance / toolchain |

## Proof Obligations

| Invariant | Proof Class | Verification Target |
|---|---|---|
| SDK-INV-001 | Manifest & production source AST/regex assertions + `check:workspace` + `check:imports` + `inertness.test.ts` | `packages/agent-sdk/src/agent-sdk.test.ts` & workspace gates |
| SDK-INV-002 | Exhaustive public export & SDK instance key allowlist + forbidden method negative assertions | `packages/agent-sdk/src/agent-sdk.test.ts` |
| SDK-INV-003 | Hostile `baseUrl`, `doorId`, prototype pollution, and `context` negative suite + zero-transport & zero-token-call spies | `packages/agent-sdk/src/agent-sdk.test.ts` |
| SDK-INV-004 | Wire header allowlist check, token redaction tests across errors/serialization/synthetic logs, CRLF token rejection, `redirect: 'manual'` check | `packages/agent-sdk/src/agent-sdk.test.ts` |
| SDK-INV-005 | Complete discriminated union outcome matrix + malformed JSON/content-type/schema/resource-ID/size/timeout fail-closed suite | `packages/agent-sdk/src/agent-sdk.test.ts` |
| SDK-INV-006 | Live real-HTTP contract suite against `#35` `startGovernedControlPlane` + `FakeHomeAssistantServer` + `OpenFgaReferenceAuthorizationAdapter` + `BufferedHouseholdAuditSink` | `services/control-plane/src/garage-api/agent-sdk.contract.test.ts` |
| SDK-INV-007 | Full clean-`dist/` build/lint/typecheck/test, `openspec validate governed-agent-sdk --strict`, and TS7 pytest admission suite | Full validation command suite |

## Hostile Corpus

- Base URL abuse: `file:///etc/passwd`, `ws://127.0.0.1:8123`, `javascript:alert(1)`, `https://alice:secret@127.0.0.1:3000`, query strings, fragments, `..` and `%2e%2e` path traversal, CR/LF control characters.
- Input & prototype abuse: `cover.garage_main`, `cover.main_garage_door`, `binary_sensor.main_garage_door_contact`, `lock.front_door`, `main garage`, `__proto__`, `constructor`, `prototype`, JSON-parsed `__proto__` pollution object, extra properties.
- Credential & transport abuse: CRLF header injection in `tokenProvider`, throwing `tokenProvider` with embedded JWT, network error echoing `Bearer <token>`, `302` redirect to external host, oversized response bodies, timeouts, caller `AbortSignal` cancellation.
- Protocol & contract drift: `200` with `text/plain`, malformed JSON, invalid schema, mismatched `resource.id` or `operation_id`, `403` with `application/json`, `ProblemDetails` missing `deciding_control` or with mismatched `status`, `500` unexpected status.

## Property Tests

`not_applicable` — deterministic matrix and hostile-corpus tests cover the
complete finite outcome space, wire-header allowlist, and validation rules
exhaustively without probabilistic flakiness.

## Rollout and Rollback

`not_applicable` — `@secure-home/agent-sdk` is an opt-in library package not
yet wired into production control-plane runtime code (`devDependencies` only in
`services/control-plane`); rollback is reverting the branch commit.

## Knowledge Promotion Determination (ADR-0014)

`not_promoted` — implements existing accepted ADRs (0001, 0004, 0005, 0008,
0009, 0012, 0022) cleanly without adding a new cross-cutting invariant.
