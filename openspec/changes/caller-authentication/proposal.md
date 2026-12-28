# Change Proposal: caller-authentication

## Why

Roadmap #4's governed read-only vertical slice and GitHub Issue #32 require the
household control plane (`@secure-home/control-plane`) to cryptographically
verify caller credentials at boundary B3, normalize verified claims into
canonical `@secure-home/contracts` `HouseholdPrincipal` and `CorrelationContext`
records, preserve strict `sub` vs delegated `actor` separation (ADR-0004), and
reject spoofed internal/edge identity headers fail-closed without leaking raw
credentials.

Today, `services/control-plane/src/identity/` contains only the bootstrap
fail-closed placeholder (`UnconfiguredIdentityBoundary` from Issue #26). Without
an offline B3 verification and normalization implementation, downstream
control-plane handlers (#35) have no verified principal boundary and cannot
distinguish `user`, `service`, autonomous `agent`, and delegated `agent`
callers.

## Problem

- **What happens today:** `services/control-plane` has no offline asymmetric
  JWS verifier, no trusted-client principal normalizer, no header-spoofing
  guard, no RFC 9457 authentication error projection, and no ephemeral test
  issuer for local verification.
- **What should be possible instead:** Operators and tests can configure
  `VerifiedIdentityBoundary` (and `CallerAuthGuard`) with explicit asymmetric
  public keys and trusted client classification rules so valid `user`,
  `service`, autonomous `agent`, and delegated `agent` callers normalize into
  canonical `HouseholdPrincipal` records while spoofed headers, invalid/expired
  credentials, algorithm confusion, and delegation spoofing fail closed with
  zero-leak HTTP `401` RFC 9457 `ProblemDetails`.
- **Who is affected:** Downstream control-plane request handlers, authorization
  request construction, audit emitters, and local developers testing caller
  authentication flows.
- **Consequence of leaving unchanged:** Control-plane endpoints cannot verify
  caller identities locally at B3 without risking header spoofing, algorithm
  confusion, caller self-classification, or collapsed `sub`/`actor`
  attribution.

## Proposed Capability

An offline caller authentication capability under
`services/control-plane/src/identity/` providing:

1. Fail-closed header-spoofing guard and strict single-header
   `Authorization: Bearer` extraction (`spoofing-guard.ts`).
2. Strict offline asymmetric RFC 7515 / RFC 7519 compact JWS verifier built on
   `node:crypto` supporting `EdDSA`, `RS256`, and `ES256` with prototype-safe,
   duplicate-key-free JSON parsing and bounded clock skew (`token-verifier.ts`).
3. Policy-driven canonical `HouseholdPrincipal` normalization enforcing trusted
   `azp`/`client_id` classification and explicit `sub` vs RFC 8693 `act.sub`
   separation (`principal-normalizer.ts`).
4. `VerifiedIdentityBoundary`, `CallerAuthGuard`, `CallerAuthenticationException`,
   correlation context extraction, and zero-leak RFC 9457 `ProblemDetails`
   projection (`verified-identity.boundary.ts`) plus canonical 4xx ProblemDetails
   preservation in `ProblemDetailsFilter`.
5. Ephemeral in-memory synthetic JWS issuer (`test-issuer.ts`) using runtime
   key generation for local development and tests (zero static keys or JWT
   literals).

## Scope

### In scope

- `services/control-plane/src/identity/` implementation, exports, README, and
  unit + NestJS/Fastify HTTP integration tests.
- Backward-compatible canonical 4xx `ProblemDetailsT` preservation in
  `services/control-plane/src/http/problem-details.filter.ts` and widened
  identity mode union in `services/control-plane/src/health/health.types.ts`.
- Side-effect-free production re-exports in `services/control-plane/src/index.ts`.
- Documentation in `services/control-plane/README.md` and
  `openspec/changes/caller-authentication/`.

### Out of scope

- Minting L6 internal identity envelopes (blocked on `U3` / Issue #8).
- Live Keycloak / identity-provider network calls or remote JWKS fetching.
- Runner workload-identity federation (`U2`).
- Household authorization decisions (B5 / PDP).
- Changing default control-plane startup (`app.module.ts`, `bootstrap.ts`,
  `main.ts`) away from fail-closed `UnconfiguredIdentityBoundary`.
- Adding external npm dependencies or modifying `package.json` / `tsconfig*.json`.

## Affected Areas

- `services/control-plane/src/identity/**`
- `services/control-plane/src/http/problem-details.filter.ts`
- `services/control-plane/src/health/health.types.ts`
- `services/control-plane/src/index.ts`
- `services/control-plane/README.md`
- `openspec/changes/caller-authentication/**`

## Governance

Governing accepted ADRs from `docs/decisions/INDEX.md`:

- **ADR-0001** — security-first architecture and fail-closed B3 trust boundary.
- **ADR-0004** — treat agents as clients, never insiders; distinct
  `principal_type`, strict `sub` vs `actor` separation, explicit `autonomous`
  attribution, and rejection of `preferred_username` heuristics.
- **ADR-0005** — separation of authentication, authorization, and safety policy;
  every authentication denial explicitly names `deciding_control: "authentication"`.
- **ADR-0012** — Zod schema validation against `@secure-home/contracts` (§7),
  RFC 9457 `ProblemDetails` (§14), structured logging with zero secret leakage
  (§14), and zero unnecessary external dependencies (§19).
- **ADR-0022** — repository-owned Oxlint policy compliance.

Unresolved decisions dependency declaration:

- **Depends on U1–U11:** `none` — this change operates strictly at B3 local
  credential verification and principal normalization. It mints no L6 internal
  identity envelope (`U3`), makes no runner workload-identity federation
  assumption (`U2`), makes no authorization decision (`U1`, `U8`, `U9`), touches
  no Home Assistant integration (`U10`), and introduces no persistence (`U11`).
  Tracked set `U1–U11` remains unchanged (`U6` and `U7` resolved; all others
  open).
- This change proposes **no ADR status change** and edits no accepted ADR.
