/**
 * Header spoofing guard and strict `Authorization: Bearer` credential extractor
 * for the B3 control-plane identity boundary (Issue #32, ADR-0004,
 * `docs/architecture/trust-boundaries.md`).
 *
 * Security invariants:
 * - Client-supplied internal/edge identity assertion headers are ALWAYS
 *   rejected fail-closed — NEVER silently stripped and ignored, and NEVER
 *   overridden by a co-present valid Bearer credential.
 * - Offending header names (never values) are reported so spoofed credential
 *   or header payloads never leak into ProblemDetails or structured logs.
 * - Duplicate `Authorization` headers and non-`Bearer` schemes fail closed
 *   without echoing any credential bytes.
 */

export type HeaderMap = Readonly<Record<string, string | readonly string[] | undefined>>

export type AuthenticationProblemCode =
  'authentication.required' | 'authentication.invalid' | 'authentication.expired'

/**
 * Exact lowercased header names representing internal, proxy, edge, or
 * self-declared identity assertions that untrusted callers must never supply.
 */
export const SPOOFED_IDENTITY_HEADERS: readonly string[] = Object.freeze([
  'remote-user',
  'x-acting-as',
  'x-actor-id',
  'x-actor-sub',
  'x-agent-id',
  'x-agent-profile-id',
  'x-auth-request-access-token',
  'x-auth-request-email',
  'x-auth-request-groups',
  'x-auth-request-user',
  'x-authenticated-actor',
  'x-authenticated-groups',
  'x-authenticated-principal',
  'x-authenticated-role',
  'x-authenticated-user',
  'x-delegated-actor',
  'x-forwarded-access-token',
  'x-forwarded-email',
  'x-forwarded-groups',
  'x-forwarded-preferred-username',
  'x-forwarded-role',
  'x-forwarded-roles',
  'x-forwarded-user',
  'x-identity-envelope',
  'x-internal-identity',
  'x-platform-edge-actor',
  'x-platform-edge-authz',
  'x-platform-edge-authz-decision-id',
  'x-platform-edge-decision',
  'x-platform-edge-principal',
  'x-platform-edge-principal-type',
  'x-platform-edge-sub',
  'x-platform-edge-verified',
  'x-principal-id',
  'x-principal-sub',
  'x-principal-type',
  'x-remote-user',
  'x-run-id',
  'x-secure-home-actor',
  'x-secure-home-authz',
  'x-secure-home-envelope',
  'x-secure-home-identity',
  'x-secure-home-principal',
  'x-user-id',
  'x-user-role',
])

/**
 * Lowercased header prefixes reserved for internal edge/platform identity
 * assertions. Until origin provenance is designed and explicitly enabled,
 * every header under these prefixes fails closed.
 */
export const SPOOFED_IDENTITY_HEADER_PREFIXES: readonly string[] = Object.freeze([
  'x-auth-request-',
  'x-authenticated-',
  'x-platform-edge-',
  'x-principal-',
  'x-actor-',
  'x-secure-home-',
])

const SPOOFED_HEADER_SET: ReadonlySet<string> = new Set(SPOOFED_IDENTITY_HEADERS)

// Linear-time O(n) single-character-class checks (no nested quantifiers).
const ASCII_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/
const INVALID_BEARER_VALUE_CHAR_RE = /[\s,]/

export function isSpoofedIdentityHeaderName(rawHeaderName: string): boolean {
  const normalized = rawHeaderName.trim().toLowerCase()
  if (normalized.length === 0) {
    return false
  }
  if (SPOOFED_HEADER_SET.has(normalized)) {
    return true
  }
  for (const prefix of SPOOFED_IDENTITY_HEADER_PREFIXES) {
    if (normalized.startsWith(prefix)) {
      return true
    }
  }
  return false
}

/**
 * Inspects request headers case-insensitively and returns a deterministically
 * sorted, deduplicated list of forbidden identity-spoofing header names
 * (never their values).
 */
export function detectSpoofedIdentityHeaders(headers: HeaderMap): readonly string[] {
  const detected = new Set<string>()
  for (const [rawName, rawValue] of Object.entries(headers)) {
    if (rawValue === undefined) {
      continue
    }
    const normalized = rawName.trim().toLowerCase()
    if (isSpoofedIdentityHeaderName(normalized)) {
      detected.add(normalized)
    }
  }
  return Object.freeze([...detected].sort())
}

export type BearerExtractionFailureReason =
  | 'MISSING_AUTHORIZATION'
  | 'MULTIPLE_AUTHORIZATION_HEADERS'
  | 'INVALID_AUTHORIZATION_SCHEME'
  | 'MALFORMED_AUTHORIZATION_HEADER'

export interface BearerExtractionSuccess {
  readonly ok: true
  readonly compactJws: string
}

export interface BearerExtractionFailure {
  readonly ok: false
  readonly problemCode: 'authentication.required' | 'authentication.invalid'
  readonly reasonCode: BearerExtractionFailureReason
  readonly detail: string
}

export type BearerExtractionResult = BearerExtractionSuccess | BearerExtractionFailure

/**
 * Extracts a single `Authorization: Bearer <compact-jws>` credential strictly.
 *
 * Rejects missing headers (`authentication.required`), duplicate Authorization
 * headers (including mixed-case duplicates), non-Bearer schemes (`Basic`,
 * `Digest`, raw values), control characters, commas, and embedded whitespace
 * without ever echoing header content.
 */
export function extractBearerCredential(headers: HeaderMap): BearerExtractionResult {
  const values: string[] = []
  let sawEmptyArray = false

  for (const [rawName, rawValue] of Object.entries(headers)) {
    if (rawValue === undefined) {
      continue
    }
    if (rawName.trim().toLowerCase() !== 'authorization') {
      continue
    }
    if (typeof rawValue === 'string') {
      values.push(rawValue)
    } else if (Array.isArray(rawValue)) {
      if (rawValue.length === 0) {
        sawEmptyArray = true
      } else {
        for (const entry of rawValue) {
          values.push(String(entry))
        }
      }
    }
  }

  if (values.length === 0) {
    if (sawEmptyArray) {
      return Object.freeze({
        ok: false,
        problemCode: 'authentication.invalid',
        reasonCode: 'MALFORMED_AUTHORIZATION_HEADER',
        detail: 'Authorization header must contain a valid Bearer credential.',
      })
    }
    return Object.freeze({
      ok: false,
      problemCode: 'authentication.required',
      reasonCode: 'MISSING_AUTHORIZATION',
      detail: 'Bearer authorization credential is required.',
    })
  }

  if (values.length > 1) {
    return Object.freeze({
      ok: false,
      problemCode: 'authentication.invalid',
      reasonCode: 'MULTIPLE_AUTHORIZATION_HEADERS',
      detail: 'Multiple Authorization headers are not permitted.',
    })
  }

  const singleHeader = values[0]
  if (singleHeader === undefined || ASCII_CONTROL_CHAR_RE.test(singleHeader)) {
    return Object.freeze({
      ok: false,
      problemCode: 'authentication.invalid',
      reasonCode: 'MALFORMED_AUTHORIZATION_HEADER',
      detail: 'Authorization header contains invalid characters.',
    })
  }

  const trimmed = singleHeader.trim()
  if (trimmed.length === 0) {
    return Object.freeze({
      ok: false,
      problemCode: 'authentication.invalid',
      reasonCode: 'INVALID_AUTHORIZATION_SCHEME',
      detail: 'Authorization header must use the Bearer scheme.',
    })
  }

  const firstSpace = trimmed.indexOf(' ')
  if (firstSpace <= 0) {
    return Object.freeze({
      ok: false,
      problemCode: 'authentication.invalid',
      reasonCode: 'INVALID_AUTHORIZATION_SCHEME',
      detail: 'Authorization header must use the Bearer scheme.',
    })
  }

  const scheme = trimmed.slice(0, firstSpace)
  if (scheme.toLowerCase() !== 'bearer') {
    return Object.freeze({
      ok: false,
      problemCode: 'authentication.invalid',
      reasonCode: 'INVALID_AUTHORIZATION_SCHEME',
      detail: 'Only the Bearer authorization scheme is accepted.',
    })
  }

  const credential = trimmed.slice(firstSpace + 1).trimStart()
  if (credential.length === 0 || INVALID_BEARER_VALUE_CHAR_RE.test(credential)) {
    return Object.freeze({
      ok: false,
      problemCode: 'authentication.invalid',
      reasonCode: 'MALFORMED_AUTHORIZATION_HEADER',
      detail: 'Bearer authorization credential is malformed.',
    })
  }

  return Object.freeze({
    ok: true,
    compactJws: credential,
  })
}
