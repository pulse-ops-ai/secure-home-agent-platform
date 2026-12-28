# Caller Authentication Module (`src/identity/`)

Offline asymmetric JWS/JWT verification, canonical `HouseholdPrincipal`
normalization, explicit `sub` vs delegated `actor` attribution, header spoofing
protection, and RFC 9457 ProblemDetails error mapping for the B3 control-plane
identity boundary (GitHub issue #32, ADR-0004).

## Responsibilities

| File | Purpose |
|---|---|
| `identity.port.ts` | B3 `IdentityBoundaryPort` contract and default fail-closed bootstrap placeholder `UnconfiguredIdentityBoundary` (preserves U2/U3 as open). |
| `spoofing-guard.ts` | Case-insensitive rejection of untrusted client-supplied internal/edge identity headers (`x-platform-edge-*`, `x-forwarded-user`, `x-auth-request-*`, `x-authenticated-*`, `x-principal-*`, `x-actor-*`, `x-secure-home-*`, etc.) and strict single-header `Authorization: Bearer` extraction. |
| `token-verifier.ts` | Offline RFC 7515 / RFC 7519 asymmetric compact JWS verifier built on `node:crypto` supporting `EdDSA` (Ed25519), `RS256` (RSA >= 2048-bit), and `ES256` (P-256 IEEE P1363) with prototype-safe duplicate-key-free JSON parsing and bounded clock skew. |
| `principal-normalizer.ts` | Policy-driven normalization into `@secure-home/contracts` `HouseholdPrincipal`, enforcing trusted `azp`/`client_id` principal classification, explicit `sub` vs RFC 8693 `act.sub` separation, and explicit autonomous agent attribution. |
| `verified-identity.boundary.ts` | `VerifiedIdentityBoundary` (`IdentityBoundaryPort`), `CallerAuthGuard`, `CallerAuthenticationException`, correlation context extraction, and zero-leak RFC 9457 `ProblemDetails` projection via `@secure-home/errors`. |
| `identity.module.ts` | Default `IdentityModule` (fail-closed `UnconfiguredIdentityBoundary`) plus explicit `IdentityModule.forVerifier(...)` dynamic module factory. |
| `test-issuer.ts` | Ephemeral in-memory synthetic JWS issuer (`EdDSA`, `ES256`, `RS256`) using runtime `crypto.generateKeyPairSync` for local development and automated tests only (never wired into production startup). |

## Security Invariants

1. **Fail-closed default startup:** Default control-plane composition keeps
   `UnconfiguredIdentityBoundary` active; network position, tailnet origin,
   loopback addresses, and unverified headers grant zero authority.
2. **Header spoofing protection:** Any client-supplied internal or edge
   identity assertion header fails closed immediately (`SPOOFED_IDENTITY_HEADER`),
   even when accompanied by a valid `Authorization: Bearer` credential — never
   silently stripped and ignored.
3. **Asymmetric cryptography only:** `alg: "none"`, symmetric `HS*` algorithm
   confusion, embedded key headers (`jwk`, `jku`, `x5u`, `x5c`, `x5t`,
   `x5t#S256`), `crit`, `b64`, `zip`, missing/unknown `kid`, and `alg`/`kid`
   mismatches are strictly rejected.
4. **No caller self-classification (ADR-0004):** `principal_type` (`user`,
   `service`, `agent`) is derived strictly from configured trusted client rules
   (`azp` / `client_id`) and cross-checked against any signed `principal_type`
   claim. Upstream `preferred_username` heuristics are never used.
5. **Explicit `sub` vs `actor` attribution (ADR-0004 §5–§6):** Delegated calls
   preserve distinct `sub` and `act.sub` (self-impersonation and nested
   `act.act` fail closed). Autonomous agent credentials must declare explicit
   `actor_attribution: "autonomous"` rather than relying on an omitted `act`
   claim.
6. **Zero credential leakage:** Raw JWS strings, signatures, custom claim
   values, and spoofed header values never appear in thrown errors, RFC 9457
   `ProblemDetails`, or Winston JSON logs.
7. **Respects open decisions U2 and U3:** Performs local B3 authentication and
   principal normalization only — mints no L6 internal identity envelope (U3 /
   Issue #8), makes no live Keycloak/JWKS network fetches, and makes no
   household authorization decisions.

## Related

- [`services/control-plane/README.md`](../../README.md) — Control-plane service overview
- [`openspec/changes/caller-authentication/`](../../../../openspec/changes/caller-authentication/proposal.md) — Change proposal, specification, design, and assurance plan
- [`packages/contracts/src/household/principal.ts`](../../../../packages/contracts/src/household/principal.ts) — Canonical `HouseholdPrincipal` and `CorrelationContext` contracts
- [`docs/decisions/ADR-0004-treat-agents-as-clients.md`](../../../../docs/decisions/ADR-0004-treat-agents-as-clients.md) — Agents as clients and `sub`/`actor` separation
