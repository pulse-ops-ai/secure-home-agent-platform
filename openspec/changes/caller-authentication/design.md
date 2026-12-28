# Design: caller-authentication

## Context

This design implements GitHub Issue #32 (Caller Authentication — offline
asymmetric JWS verification, canonical `HouseholdPrincipal` normalization,
explicit delegation handling, header-spoofing protection, and zero-leak RFC 9457
error mapping) inside `services/control-plane/src/identity/` under accepted
ADRs 0001, 0004, 0005, 0012, and 0022.

## Goals

- Verify compact asymmetric JWS credentials (`EdDSA`, `RS256`, `ES256`) offline
  using Node 24's built-in `node:crypto` with zero new external npm
  dependencies and zero live network calls.
- Reject spoofed internal/edge identity assertion headers fail-closed before
  credential extraction, even alongside valid Bearer credentials.
- Normalize verified claims strictly into `@secure-home/contracts`
  `HouseholdPrincipal` and `HouseholdPrincipalContract` using configured
  trusted client classification rules (`azp`/`client_id`) and explicit RFC 8693
  `act.sub` vs `actor_attribution: "autonomous"` semantics.
- Emit canonical HTTP `401` RFC 9457 `ProblemDetails` via `@secure-home/errors`
  with guaranteed zero raw credential leakage across errors, responses, and
  Winston logs.
- Keep default control-plane startup (`app.module.ts`, `bootstrap.ts`,
  `main.ts`) untouched and fail-closed on `UnconfiguredIdentityBoundary`,
  preserving U2 and U3 (Issue #8) as open.

## Non-Goals

- Minting L6 internal identity envelopes (blocked on `U3` / Issue #8).
- Live Keycloak OIDC discovery or remote JWKS fetching.
- Runner workload-identity federation (`U2`).
- Authorization policy evaluation (B5 / OpenFGA).
- Adding new npm dependencies or modifying workspace `package.json`/`tsconfig*.json`.

## Proposed Architecture

```text
services/control-plane/src/identity/
  ├── identity.port.ts              IdentityBoundaryPort contract + UnconfiguredIdentityBoundary (default)
  ├── spoofing-guard.ts             Spoofed header detection + strict single-header Bearer extractor
  ├── token-verifier.ts             Offline node:crypto asymmetric JWS verifier (EdDSA/RS256/ES256)
  ├── principal-normalizer.ts       Trusted-client principal_type policy + RFC 8693 act/autonomous rules
  ├── verified-identity.boundary.ts VerifiedIdentityBoundary + CallerAuthGuard + RFC 9457 projection
  ├── identity.module.ts            Default UnconfiguredIdentityBoundary + IdentityModule.forVerifier()
  ├── test-issuer.ts                Ephemeral runtime-keypair synthetic JWS issuer (local dev/tests only)
  ├── index.ts                      Bounded module exports
  ├── README.md                     Module documentation
  ├── identity.test.ts              Bootstrap UnconfiguredIdentityBoundary tests (unchanged)
  └── caller-auth.test.ts           Comprehensive unit, hostile, zero-leak, and NestJS/Fastify E2E tests
```

## Decisions

### D1: Built-in `node:crypto` offline asymmetric verification only

- **Decision:** Implement RFC 7515 compact JWS verification directly on Node
  24's `node:crypto` (`createPublicKey`, `verify`) supporting only `EdDSA`
  (Ed25519), `RS256` (RSA >= 2048-bit PKCS#1 v1.5 SHA-256), and `ES256`
  (P-256 SHA-256 with `dsaEncoding: 'ieee-p1363'`).
- **Rationale:** Zero new external dependencies, zero hidden `alg` fallback
  surface, explicit binding of `kid` to configured `alg` and key type, and
  deterministic rejection of `alg: "none"`, `HS*` confusion, and embedded key
  headers (`jwk`, `jku`, `x5u`, `x5c`, `crit`, `b64`, `zip`).

### D2: Linear-time O(n) strict base64url and prototype/duplicate-key JSON safety

- **Decision:** Enforce canonical base64url round-trip verification before
  decoding, fatal UTF-8 decoding, and a character-by-character linear-time JSON
  key/depth scanner that decodes every object key (catching Unicode-escaped
  `__proto__`) and rejects `__proto__`, `constructor`, `prototype`, duplicate
  object keys, and nesting depth > 8 before copying into null-prototype objects.
- **Rationale:** Closes prototype-pollution, Unicode escape bypass, duplicate
  claim smuggling (`{"sub":"a","sub":"b"}`), and polynomial ReDoS vectors.

### D3: Trusted client-policy classification with explicit RFC 8693 delegation

- **Decision:** Derive `principal_type` strictly from explicit
  `PrincipalNormalizationPolicy.trustedClients` keyed by verified `azp` /
  `client_id` (cross-checked against any signed `principal_type` claim), keep
  `sub` and RFC 8693 `act.sub` strictly distinct, reject self-impersonation and
  nested `act.act`, and require explicit `actor_attribution: "autonomous"` on
  autonomous agent tokens by default.
- **Rationale:** Directly fulfills ADR-0004 without trusting caller headers,
  query params, unverified self-assertions, or `preferred_username` heuristics.

### D4: Canonical 4xx `ProblemDetails` preservation in `ProblemDetailsFilter`

- **Decision:** Update `ProblemDetailsFilter` so 4xx `HttpException` responses
  already matching `isProblemDetails(response)` preserve their canonical
  `@secure-home/contracts` RFC 9457 payload (with query-stripped `instance`,
  redacted `detail`, correlation enrichment, and `WWW-Authenticate: Bearer` on
  `401`), leaving all non-canonical 4xx and all 5xx paths unchanged.
- **Rationale:** Keeps all 125 existing control-plane tests unchanged while
  delivering contract-compliant RFC 9457 `401` responses from `CallerAuthGuard`.

### D5: Preserve default fail-closed bootstrap and open U2/U3 boundaries

- **Decision:** Keep default `IdentityModule` wired to
  `UnconfiguredIdentityBoundary`, expose `IdentityModule.forVerifier(...)` for
  explicit opt-in composition, and keep `envelopeId` unpopulated (`never`) on
  `VerifiedAuthenticatedOutcome`.
- **Rationale:** Respects U2 and U3 (Issue #8) without introducing synthetic
  envelopes or silently activating authentication in the bootstrap shell.

## Verification Pipeline Order

| Step | Control | Failure ProblemCode |
|---|---|---|
| 1 | Spoofed internal/edge identity header detection | `authentication.invalid` |
| 2 | Strict single `Authorization: Bearer` extraction | `authentication.required` / `authentication.invalid` |
| 3 | Size bound, 3-segment canonical base64url, safe JSON header, `kid`+`alg` binding, asymmetric signature verification | `authentication.invalid` |
| 4 | Safe JSON payload, `iss`, `aud`, `sub`, `exp`, `nbf`, `iat`, `jti` checks | `authentication.expired` / `authentication.invalid` |
| 5 | Trusted `azp`/`client_id` principal classification, `sub`/`act.sub` validation, `HouseholdPrincipal.parse` | `authentication.invalid` |
| 6 | `HouseholdPrincipalContract.parse` + safe structured log (zero credential bytes) | n/a |

## Deferred Behavior

- L6 internal identity envelope issuance -> blocked on `U3` / Issue #8.
- Runner workload-identity credential issuance -> blocked on `U2`.
- Live Keycloak / JWKS refresh and degraded-mode IdP caching -> separate work.
- Wiring `CallerAuthGuard` onto household read endpoints -> Issue #35.
