# Caller Authentication

## Purpose

Defines offline asymmetric JWS verification, canonical `HouseholdPrincipal`
normalization, explicit `sub` vs delegated `actor` handling, header-spoofing
protection, correlation context propagation, and zero-leak RFC 9457 error
mapping for the control-plane B3 identity boundary (GitHub issue #32,
ADR-0004).

---

## ADDED Requirements

### Requirement: Fail-Closed Header Spoofing Protection and Strict Bearer Extraction

The control-plane identity boundary (`services/control-plane/src/identity/`)
SHALL inspect request headers case-insensitively and reject any request
carrying client-supplied internal or edge identity assertion headers
(`x-forwarded-user`, `x-forwarded-email`, `x-forwarded-groups`,
`x-forwarded-role`, `x-auth-request-*`, `x-authenticated-*`, `x-principal-*`,
`x-actor-*`, `x-delegated-actor`, `x-identity-envelope`, `x-platform-edge-*`,
`x-secure-home-*`, and related headers) fail-closed with
`authentication.invalid`, even when a valid `Authorization: Bearer` credential
is co-present, and SHALL extract credentials exclusively from a single valid
`Authorization: Bearer` header.

#### Scenario: Spoofed internal identity header is rejected even alongside a valid Bearer credential

- **GIVEN** a configured `VerifiedIdentityBoundary` and a valid signed Bearer
  credential
- **WHEN** a request includes any forbidden internal or edge identity header
  (in any casing) either alone or alongside `Authorization: Bearer`
- **THEN** authentication fails closed with `outcome: "unauthenticated"`,
  `problemCode: "authentication.invalid"`, `reasonCode: "SPOOFED_IDENTITY_HEADER"`,
  and `deciding_control: "authentication"`
- **AND** the response and structured logs never echo the spoofed header value
  or raw Bearer credential

#### Scenario: Missing, duplicate, or non-Bearer Authorization headers fail closed

- **GIVEN** a configured `VerifiedIdentityBoundary`
- **WHEN** a request omits `Authorization`
- **THEN** authentication fails closed with `problemCode: "authentication.required"`
- **WHEN** a request supplies duplicate `Authorization` headers or a non-Bearer
  scheme (`Basic`, `Digest`, bare string, control characters, or whitespace)
- **THEN** authentication fails closed with `problemCode: "authentication.invalid"`
  without echoing any header bytes

### Requirement: Strict Offline Asymmetric JWS Verification

The token verifier SHALL verify RFC 7515 compact JWS credentials offline using
Node's built-in `node:crypto` against explicitly configured asymmetric public
keys (`EdDSA` Ed25519, `RS256` >= 2048-bit RSA, `ES256` P-256 IEEE P1363)
without live IdP/JWKS network calls, and SHALL enforce strict base64url
decoding, prototype-safe duplicate-key-free JSON parsing, key/algorithm
binding, and registered RFC 7519 claims (`iss`, `aud`, `sub`, `exp`, `nbf`,
`iat`, `jti`) under an injectable clock with bounded skew (<= 60 seconds).

#### Scenario: Algorithm confusion, alg:none, embedded keys, and tampering are rejected

- **GIVEN** a `LocalAsymmetricTokenVerifier` configured with trusted asymmetric
  public keys
- **WHEN** presented with `alg: "none"`, symmetric `HS256` signed with the
  public key bytes, embedded header parameters (`jwk`, `jku`, `x5u`, `x5c`,
  `crit`, `b64`, `zip`), missing or unknown `kid`, `alg`/`kid` mismatch, wrong
  signing key, or tampered payload/signature
- **THEN** verification fails closed with `problemCode: "authentication.invalid"`

#### Scenario: Expired and temporal claim violations fail closed accurately

- **GIVEN** a `LocalAsymmetricTokenVerifier` with an injectable clock and
  bounded clock skew
- **WHEN** a cryptographically valid credential is expired beyond skew
- **THEN** verification fails closed with `problemCode: "authentication.expired"`
  and `reasonCode: "TOKEN_EXPIRED"`
- **WHEN** a credential has `nbf` or `iat` in the future beyond skew
- **THEN** verification fails closed with `problemCode: "authentication.invalid"`

#### Scenario: Prototype-pollution keys and duplicate JSON keys are rejected

- **GIVEN** a JWS header or payload JSON containing `__proto__`, `constructor`,
  `prototype` (including Unicode-escaped variants), or duplicate object keys
- **WHEN** verification runs
- **THEN** verification fails closed without mutating `Object.prototype`

### Requirement: Policy-Driven Canonical Principal Normalization and Explicit Delegation

The principal normalizer SHALL derive `principal_type` (`user`, `service`,
`agent`) strictly from configured trusted client policy (`azp` / `client_id`)
rather than caller self-assertion or username heuristics, SHALL keep `sub` and
RFC 8693 `act.sub` strictly distinct, SHALL require explicit autonomous
attribution for autonomous agent credentials (ADR-0004 §6), and SHALL validate
every authenticated principal against `@secure-home/contracts`
`HouseholdPrincipal` without minting any L6 internal identity envelope (U3).

#### Scenario: Valid human, service, autonomous agent, and delegated agent callers normalize canonically

- **GIVEN** cryptographically verified credentials from configured `user`,
  `service`, and `agent` clients
- **WHEN** `VerifiedIdentityBoundary.authenticate` executes
- **THEN** each caller normalizes to a frozen `HouseholdPrincipal` validated by
  `HouseholdPrincipal.parse` and `HouseholdPrincipalContract.parse`
- **AND** delegated agents preserve distinct `sub` and `acting: { kind: "delegated", sub }`
- **AND** autonomous agents carry explicit `acting: { kind: "autonomous" }`
- **AND** `envelopeId` remains absent (`undefined`) while U3 is open

#### Scenario: Caller self-classification and delegation spoofing fail closed

- **GIVEN** a verified credential from an untrusted client, a `user` client
  asserting `principal_type: "agent"`, an agent with `act.sub === sub`, an
  agent declaring `actor_attribution: "delegated"` without `act.sub`, an agent
  omitting both `act` and `actor_attribution: "autonomous"`, nested `act.act`,
  or non-standard flat `actor` claims
- **WHEN** normalization executes
- **THEN** authentication fails closed with `problemCode: "authentication.invalid"`

### Requirement: Zero-Leak RFC 9457 HTTP Error Projection and Fail-Closed Default Startup

The control plane SHALL project authentication failures to HTTP `401` RFC 9457
`ProblemDetails` (`application/problem+json`, `deciding_control: "authentication"`,
stripped `instance`, matching correlation identifiers) with zero raw credential
leakage in responses or Winston logs, while keeping default control-plane
startup fail-closed on `UnconfiguredIdentityBoundary`.

#### Scenario: End-to-end HTTP caller authentication enforces 401 ProblemDetails and propagates correlation

- **GIVEN** a NestJS/Fastify control-plane route guarded by `CallerAuthGuard`
  and `ProblemDetailsFilter`
- **WHEN** an authenticated request arrives with valid Bearer credentials and
  correlation headers
- **THEN** the route receives the verified canonical `HouseholdPrincipal` and
  `CorrelationContext` with zero raw credential bytes logged
- **WHEN** an unauthenticated, expired, or spoofed request arrives
- **THEN** the service responds with HTTP `401`,
  `content-type: application/problem+json`, canonical `ProblemDetails`,
  `deciding_control: "authentication"`, query-stripped `instance`, and zero
  credential or spoofed header bytes in body or Winston logs
