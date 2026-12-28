# Assurance Plan: caller-authentication

## Purpose

Defines the critical invariants, hostile inputs, proof obligations, and
verification plan proving that `caller-authentication` (GitHub Issue #32) meets
all functional, cryptographic, anti-spoofing, zero-leak, and repository
conformance requirements.

---

## Risk Classification

**Risk:** `high`

### Rationale

Caller authentication enforces trust boundary B3 for every user, service, and
agent entering the household control plane. Defects in signature verification,
algorithm validation, header-spoofing rejection, principal classification, or
delegation separation directly enable identity spoofing, privilege escalation,
or credential leakage.

## Critical Invariants

| ID | Invariant | Class |
|---|---|---|
| CA-INV-001 | Only cryptographically verified asymmetric JWS credentials (`EdDSA`, `RS256` >= 2048-bit, `ES256` P-256) matching an explicitly configured `kid` + `alg` binding, trusted `iss`, required `aud`, valid `sub`, and temporal bounds (`exp`, `nbf`, `iat`) succeed; expired credentials fail with `authentication.expired`. | security / crypto |
| CA-INV-002 | `alg: "none"`, symmetric `HS*` algorithm confusion, embedded key parameters (`jwk`, `jku`, `x5u`, `x5c`, `crit`, `b64`, `zip`), missing/unknown `kid`, `alg`/`kid` mismatch, wrong keys, and tampered payloads/signatures always fail closed. | security / crypto |
| CA-INV-003 | Any client-supplied internal/edge identity assertion header (case-insensitive) fails closed with `SPOOFED_IDENTITY_HEADER` even alongside a valid Bearer credential, and duplicate or non-Bearer `Authorization` headers fail closed. | security / trust |
| CA-INV-004 | `principal_type` is derived strictly from configured trusted client rules (`azp`/`client_id`), never self-declared by callers or username heuristics; `sub` and RFC 8693 `act.sub` stay strictly distinct; autonomous agents must declare explicit `actor_attribution: "autonomous"`; every authenticated principal satisfies `HouseholdPrincipal.parse`. | security / ADR-0004 |
| CA-INV-005 | Prototype-pollution keys (`__proto__`, `constructor`, `prototype`, including Unicode escapes), duplicate JSON keys, deep nesting, and oversized/adversarial inputs fail closed in linear time without mutating `Object.prototype`. | security / DoS |
| CA-INV-006 | Raw JWS strings, signatures, custom claim values, and spoofed header values never appear in thrown errors, RFC 9457 `ProblemDetails`, or Winston structured logs. | privacy / security |
| CA-INV-007 | No L6 internal identity envelope is minted (`U3` / Issue #8), no live IdP/JWKS network calls occur, default startup remains fail-closed (`UnconfiguredIdentityBoundary`), zero external npm dependencies are added, and all existing 125 control-plane tests plus repository gates pass. | governance / compatibility |

## Proof Obligations

| Invariant | Proof Class | Verification Target |
|---|---|---|
| CA-INV-001 | positive matrix across `EdDSA`/`ES256`/`RS256` (KeyObject + JWK), key rotation, clock skew, temporal failures | `services/control-plane/src/identity/caller-auth.test.ts` |
| CA-INV-002 | hostile algorithm confusion (`none`, `HS256`), header key-injection, wrong key, tampered payload/sig, insecure config tests | `services/control-plane/src/identity/caller-auth.test.ts` |
| CA-INV-003 | exhaustive loop over all spoofed headers alone and paired with valid Bearer, plus duplicate/non-Bearer Authorization tests | `services/control-plane/src/identity/caller-auth.test.ts` |
| CA-INV-004 | untrusted client, self-declared type escalation, `service-account-*` trap, self-impersonation, missing/inconsistent/nested delegation, contract validation | `services/control-plane/src/identity/caller-auth.test.ts` |
| CA-INV-005 | signed prototype-pollution (raw + Unicode-escaped), duplicate JSON key, deep nesting, and 40k-char linear-time timing tests | `services/control-plane/src/identity/caller-auth.test.ts` |
| CA-INV-006 | high-entropy credential, claim, query-string, and spoofed header sentinels asserted absent across outcomes, HTTP ProblemDetails, and Winston logs | `services/control-plane/src/identity/caller-auth.test.ts` |
| CA-INV-007 | NestJS/Fastify E2E tests (configured + unconfigured), `identity.test.ts`, `app.test.ts`, `architecture.test.ts`, secret scan, scaffold, TS7, and workspace gates | Full local validation command suite |

## Hostile Corpus

- All forbidden identity headers in `SPOOFED_IDENTITY_HEADERS` plus prefix extensions (`x-platform-edge-*`, `x-secure-home-*`, `x-auth-request-*`, `x-authenticated-*`, `x-principal-*`, `x-actor-*`) in mixed casing, alone and co-present with valid Bearer credentials.
- Duplicate `Authorization` headers (array and mixed-case keys), `Basic`/`Digest`/bare values, CR/LF injection, and multi-segment Bearer values.
- `alg: "none"`, `HS256` signed with public key SPKI DER bytes, embedded `jwk`/`jku`/`x5u`/`x5c`/`crit`/`b64`/`zip`, missing/unknown `kid`, `alg`/`kid` mismatch, non-canonical base64url, oversized JWS.
- Signed JSON headers/payloads containing `__proto__`, `constructor`, `prototype`, `\u005f\u005fproto\u005f\u005f`, duplicate `"sub"` keys, and 12-level nested objects.
- Self-declared `principal_type`, `preferred_username: "service-account-admin"`, `act.sub === sub`, missing `act` with `actor_attribution: "delegated"`, omitted agent attribution, nested `act.act`, stray flat `actor`/`delegated_actor`, and agent metadata on `user` callers.

## Property Tests

`not_applicable` — exhaustive parameterized matrices over all 3 asymmetric
algorithms, all forbidden spoofed header classes, all JWS header-injection
parameters, and all delegation/normalization failure branches provide direct
deterministic proof without nondeterministic fuzzing.

## Rollout and Rollback

`not_applicable` — default control-plane startup stays on
`UnconfiguredIdentityBoundary`; `VerifiedIdentityBoundary` is opt-in via
`IdentityModule.forVerifier(...)`. Rollback is reverting the branch commit.

## Knowledge Promotion Determination (ADR-0014)

`not_promoted` — directly implements GitHub Issue #32 under accepted ADR-0004,
ADR-0005, and ADR-0012 without introducing a new cross-cutting platform
invariant requiring a separate knowledge bundle.
