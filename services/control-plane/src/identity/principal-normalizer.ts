/**
 * Canonical principal normalization and explicit delegation handling (Issue #32,
 * ADR-0004, `@secure-home/contracts`).
 *
 * Security invariants:
 * - `principal_type` (`user` | `service` | `agent`) is NEVER self-declared by
 *   callers via headers, query parameters, unverified claims, or username
 *   heuristics (`service-account-*`). It is derived strictly from configured
 *   trusted issuer/client policy (`azp` / `client_id`) and cross-checked
 *   against any issuer-signed `principal_type` claim.
 * - `sub` and delegated `actor` (`act.sub` per RFC 8693) are strictly distinct
 *   and never collapsed; self-impersonation (`act.sub === sub`) fails closed.
 * - Autonomous agent runs must declare explicit `actor_attribution: "autonomous"`
 *   rather than silently falling back when `act` is omitted (ADR-0004 §6).
 * - Output is strictly validated against `@secure-home/contracts`'s
 *   `HouseholdPrincipal.parse(...)`.
 */
import {
  HouseholdPrincipal,
  PRINCIPAL_TYPES,
  PrincipalSub,
  PrincipalType,
  type ActingContextT,
  type HouseholdPrincipalT,
  type PrincipalTypeT,
} from '@secure-home/contracts'

import { type VerifiedTokenClaims } from './token-verifier.js'

const VALID_PRINCIPAL_TYPE_SET: ReadonlySet<string> = new Set(PRINCIPAL_TYPES)
const ALLOWED_ACT_KEYS: ReadonlySet<string> = new Set(['sub', 'iss', 'principal_type'])

// Linear-time O(n) single-character-class validators.
const SAFE_METADATA_ID_RE = /^[\x21-\x7e]{1,128}$/
const ASCII_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/

export interface ClientPrincipalRule {
  /** Trusted OAuth2/OIDC client identifier (`azp` or `client_id`). */
  readonly clientId: string
  /** Canonical principal classification bound by policy to this client. */
  readonly principalType: PrincipalTypeT
  /**
   * Whether tokens from this client may carry RFC 8693 `act` delegation claims.
   * Defaults to `true` for `'agent'` and `false` for `'user'` and `'service'`.
   */
  readonly allowDelegation?: boolean
  /**
   * Whether tokens from this client may execute without a separate delegating
   * actor. Defaults to `true`.
   */
  readonly allowAutonomous?: boolean
  /** Optional mandatory prefix on `sub` (e.g. `'agent:'`, `'user:'`, `'service:'`). */
  readonly requiredSubjectPrefix?: string
}

export interface PrincipalNormalizationPolicy {
  /** Explicit trusted `client_id` / `azp` -> principal classification rules. */
  readonly trustedClients: readonly ClientPrincipalRule[]
  /**
   * Require agent tokens without an `act` claim to explicitly declare
   * `actor_attribution: "autonomous"` (ADR-0004 §6). Defaults to `true`.
   */
  readonly requireExplicitAgentAttribution?: boolean
}

export class PrincipalNormalizationConfigError extends Error {
  public constructor(message: string) {
    super(`Invalid principal normalization policy: ${message}`)
    this.name = 'PrincipalNormalizationConfigError'
  }
}

export type PrincipalNormalizationFailureReason =
  | 'MISSING_CLIENT_IDENTIFIER'
  | 'CONFLICTING_CLIENT_CLAIMS'
  | 'UNTRUSTED_CLIENT'
  | 'PRINCIPAL_TYPE_MISMATCH'
  | 'SUBJECT_PREFIX_MISMATCH'
  | 'MALFORMED_DELEGATION_CLAIM'
  | 'UNSUPPORTED_NESTED_DELEGATION'
  | 'DELEGATION_NOT_PERMITTED_FOR_CLIENT'
  | 'AUTONOMOUS_NOT_PERMITTED_FOR_CLIENT'
  | 'MISSING_DELEGATED_ACTOR'
  | 'MISSING_AGENT_ATTRIBUTION'
  | 'INCONSISTENT_DELEGATION_CLAIMS'
  | 'DELEGATION_SELF_IMPERSONATION'
  | 'INVALID_AGENT_METADATA'
  | 'INVALID_SESSION_METADATA'
  | 'INVALID_CANONICAL_PRINCIPAL'

export interface NormalizedCallerIdentity {
  readonly principal: HouseholdPrincipalT
  readonly issuer: string
  readonly audience: readonly string[]
  readonly clientId: string
  readonly expiresAt: number
  readonly issuedAt?: number
  readonly jti?: string
  readonly agentProfileId?: string
  readonly runId?: string
  readonly sessionId?: string
}

export interface PrincipalNormalizationSuccess {
  readonly ok: true
  readonly identity: NormalizedCallerIdentity
}

export interface PrincipalNormalizationFailure {
  readonly ok: false
  readonly reasonCode: PrincipalNormalizationFailureReason
  readonly detail: string
}

export type PrincipalNormalizationResult =
  PrincipalNormalizationSuccess | PrincipalNormalizationFailure

interface ResolvedClientRule {
  readonly clientId: string
  readonly principalType: PrincipalTypeT
  readonly allowDelegation: boolean
  readonly allowAutonomous: boolean
  readonly requiredSubjectPrefix?: string
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function makeFailure(
  reasonCode: PrincipalNormalizationFailureReason,
  detail: string,
): PrincipalNormalizationFailure {
  return Object.freeze({
    ok: false,
    reasonCode,
    detail,
  })
}

function parseNonEmptyClaimString(raw: unknown): string | undefined {
  if (
    typeof raw !== 'string' ||
    raw.length === 0 ||
    raw.length > 256 ||
    raw.trim() !== raw ||
    ASCII_CONTROL_CHAR_RE.test(raw)
  ) {
    return undefined
  }
  return raw
}

function parseOptionalSafeId(raw: unknown): { readonly valid: boolean; readonly value?: string } {
  if (raw === undefined) {
    return { valid: true }
  }
  if (typeof raw !== 'string' || !SAFE_METADATA_ID_RE.test(raw)) {
    return { valid: false }
  }
  return { valid: true, value: raw }
}

/**
 * Deterministic policy-driven principal normalizer transforming verified JWS
 * claims into canonical `@secure-home/contracts` `HouseholdPrincipal`.
 */
export class PrincipalNormalizer {
  private readonly clientsById: ReadonlyMap<string, ResolvedClientRule>
  private readonly requireExplicitAgentAttribution: boolean

  public constructor(policy: PrincipalNormalizationPolicy) {
    if (!Array.isArray(policy.trustedClients) || policy.trustedClients.length === 0) {
      throw new PrincipalNormalizationConfigError(
        'trustedClients must declare at least one explicit client-to-principal rule',
      )
    }

    const clientMap = new Map<string, ResolvedClientRule>()
    for (const rule of policy.trustedClients) {
      if (typeof rule.clientId !== 'string' || !SAFE_METADATA_ID_RE.test(rule.clientId)) {
        throw new PrincipalNormalizationConfigError('clientId must be a valid printable identifier')
      }
      if (!VALID_PRINCIPAL_TYPE_SET.has(rule.principalType)) {
        throw new PrincipalNormalizationConfigError(
          `unsupported principalType for client "${rule.clientId}"`,
        )
      }
      if (
        rule.requiredSubjectPrefix !== undefined &&
        (typeof rule.requiredSubjectPrefix !== 'string' ||
          rule.requiredSubjectPrefix.length === 0 ||
          ASCII_CONTROL_CHAR_RE.test(rule.requiredSubjectPrefix))
      ) {
        throw new PrincipalNormalizationConfigError(
          `invalid requiredSubjectPrefix for client "${rule.clientId}"`,
        )
      }
      if (clientMap.has(rule.clientId)) {
        throw new PrincipalNormalizationConfigError(`duplicate trusted client "${rule.clientId}"`)
      }

      const allowDelegation = rule.allowDelegation ?? rule.principalType === 'agent'
      const allowAutonomous = rule.allowAutonomous ?? true
      if (!allowDelegation && !allowAutonomous) {
        throw new PrincipalNormalizationConfigError(
          `client "${rule.clientId}" must allow delegation, autonomous execution, or both`,
        )
      }

      clientMap.set(
        rule.clientId,
        Object.freeze({
          clientId: rule.clientId,
          principalType: rule.principalType,
          allowDelegation,
          allowAutonomous,
          ...(rule.requiredSubjectPrefix !== undefined
            ? { requiredSubjectPrefix: rule.requiredSubjectPrefix }
            : {}),
        }),
      )
    }

    this.clientsById = clientMap
    this.requireExplicitAgentAttribution = policy.requireExplicitAgentAttribution ?? true
  }

  public normalize(claims: VerifiedTokenClaims): PrincipalNormalizationResult {
    const raw = claims.raw

    // 0. Validate caller subject independently so standalone normalizer callers
    //    cannot bypass subject invariants.
    const verifiedSub = parseNonEmptyClaimString(claims.sub)
    if (verifiedSub === undefined || !PrincipalSub.safeParse(verifiedSub).success) {
      return makeFailure(
        'INVALID_CANONICAL_PRINCIPAL',
        'Verified credential subject claim is missing or invalid.',
      )
    }

    // 1. Resolve verified client identifier strictly from `azp` / `client_id`.
    const rawAzp = raw['azp']
    const rawClientId = raw['client_id']

    let azp: string | undefined
    if (rawAzp !== undefined) {
      azp = parseNonEmptyClaimString(rawAzp)
      if (azp === undefined) {
        return makeFailure('MISSING_CLIENT_IDENTIFIER', 'Verified azp claim is malformed.')
      }
    }

    let clientIdClaim: string | undefined
    if (rawClientId !== undefined) {
      clientIdClaim = parseNonEmptyClaimString(rawClientId)
      if (clientIdClaim === undefined) {
        return makeFailure('MISSING_CLIENT_IDENTIFIER', 'Verified client_id claim is malformed.')
      }
    }

    if (azp !== undefined && clientIdClaim !== undefined && azp !== clientIdClaim) {
      return makeFailure('CONFLICTING_CLIENT_CLAIMS', 'Verified azp and client_id claims disagree.')
    }

    const clientId = azp ?? clientIdClaim
    if (clientId === undefined) {
      return makeFailure(
        'MISSING_CLIENT_IDENTIFIER',
        'Verified credential must declare an authorized client identifier (azp or client_id).',
      )
    }

    // 2. Derive principal_type strictly from configured trusted client policy.
    const rule = this.clientsById.get(clientId)
    if (rule === undefined) {
      return makeFailure(
        'UNTRUSTED_CLIENT',
        'Credential client identifier is not bound to a trusted principal classification policy.',
      )
    }

    // Cross-check any issuer-signed principal_type claim against policy so a
    // caller or mis-minted claim can never escalate or self-declare a type.
    const rawPrincipalType = raw['principal_type']
    if (rawPrincipalType !== undefined) {
      const parsedType = PrincipalType.safeParse(rawPrincipalType)
      if (!parsedType.success || parsedType.data !== rule.principalType) {
        return makeFailure(
          'PRINCIPAL_TYPE_MISMATCH',
          'Credential principal_type claim does not match trusted client classification policy.',
        )
      }
    }

    if (raw['principalType'] !== undefined) {
      return makeFailure(
        'PRINCIPAL_TYPE_MISMATCH',
        'Non-canonical principalType claim is not permitted.',
      )
    }

    // Optional subject namespace prefix policy enforcement.
    if (rule.requiredSubjectPrefix !== undefined) {
      if (
        !claims.sub.startsWith(rule.requiredSubjectPrefix) ||
        claims.sub.length <= rule.requiredSubjectPrefix.length
      ) {
        return makeFailure(
          'SUBJECT_PREFIX_MISMATCH',
          'Credential subject does not satisfy the configured namespace prefix for this client.',
        )
      }
    }

    // 3. Explicit delegation & autonomous attribution (ADR-0004 & RFC 8693).
    // Reject competing flat actor claim names so only RFC 8693 `act` is authoritative.
    if (raw['actor'] !== undefined || raw['delegated_actor'] !== undefined) {
      return makeFailure(
        'MALFORMED_DELEGATION_CLAIM',
        'Non-standard flat actor claims are rejected; delegation must use RFC 8693 act.',
      )
    }

    const rawAttribution = raw['actor_attribution']
    let declaredAttribution: 'delegated' | 'autonomous' | undefined
    if (rawAttribution !== undefined) {
      if (rawAttribution !== 'delegated' && rawAttribution !== 'autonomous') {
        return makeFailure(
          'MALFORMED_DELEGATION_CLAIM',
          'Credential actor_attribution claim must be "delegated" or "autonomous".',
        )
      }
      declaredAttribution = rawAttribution
    }

    const rawAct = raw['act']
    let acting: ActingContextT

    if (rawAct !== undefined) {
      if (!isPlainRecord(rawAct)) {
        return makeFailure(
          'MALFORMED_DELEGATION_CLAIM',
          'RFC 8693 act delegation claim must be a JSON object.',
        )
      }

      const actKeys = Object.getOwnPropertyNames(rawAct)
      for (const key of actKeys) {
        if (key === 'act') {
          return makeFailure(
            'UNSUPPORTED_NESTED_DELEGATION',
            'Chained/nested RFC 8693 act.act delegation is not permitted.',
          )
        }
        if (!ALLOWED_ACT_KEYS.has(key)) {
          return makeFailure(
            'MALFORMED_DELEGATION_CLAIM',
            'RFC 8693 act delegation claim contains an unsupported field.',
          )
        }
      }

      const rawActSub = parseNonEmptyClaimString(rawAct['sub'])
      if (rawActSub === undefined || !PrincipalSub.safeParse(rawActSub).success) {
        return makeFailure(
          'MALFORMED_DELEGATION_CLAIM',
          'RFC 8693 act delegation claim requires a valid non-empty sub.',
        )
      }

      if (rawAct['iss'] !== undefined) {
        const actIss = parseNonEmptyClaimString(rawAct['iss'])
        if (actIss === undefined || actIss !== claims.iss) {
          return makeFailure(
            'MALFORMED_DELEGATION_CLAIM',
            'RFC 8693 act.iss claim must match the verified credential issuer.',
          )
        }
      }

      if (
        rawAct['principal_type'] !== undefined &&
        !PrincipalType.safeParse(rawAct['principal_type']).success
      ) {
        return makeFailure(
          'MALFORMED_DELEGATION_CLAIM',
          'RFC 8693 act.principal_type claim is invalid.',
        )
      }

      if (rawActSub === claims.sub) {
        return makeFailure(
          'DELEGATION_SELF_IMPERSONATION',
          'Delegated actor subject must be distinct from the calling principal subject.',
        )
      }

      if (declaredAttribution === 'autonomous') {
        return makeFailure(
          'INCONSISTENT_DELEGATION_CLAIMS',
          'Credential cannot declare actor_attribution "autonomous" while carrying an act claim.',
        )
      }

      if (!rule.allowDelegation) {
        return makeFailure(
          'DELEGATION_NOT_PERMITTED_FOR_CLIENT',
          'Delegated actor claims are not permitted for this client classification.',
        )
      }

      acting = Object.freeze({ kind: 'delegated' as const, sub: rawActSub })
    } else {
      if (declaredAttribution === 'delegated') {
        return makeFailure(
          'MISSING_DELEGATED_ACTOR',
          'Credential declares delegated attribution without a verified RFC 8693 act.sub claim.',
        )
      }

      if (
        rule.principalType === 'agent' &&
        this.requireExplicitAgentAttribution &&
        declaredAttribution !== 'autonomous'
      ) {
        return makeFailure(
          'MISSING_AGENT_ATTRIBUTION',
          'Autonomous agent credentials must explicitly declare actor_attribution "autonomous" (ADR-0004).',
        )
      }

      if (!rule.allowAutonomous) {
        return makeFailure(
          'AUTONOMOUS_NOT_PERMITTED_FOR_CLIENT',
          'Autonomous execution without a delegating actor is not permitted for this client.',
        )
      }

      acting = Object.freeze({ kind: 'autonomous' as const })
    }

    // 4. Validate optional agent/session attribution metadata.
    const profileCheck = parseOptionalSafeId(raw['agent_profile_id'])
    const runCheck = parseOptionalSafeId(raw['run_id'])
    if (!profileCheck.valid || !runCheck.valid) {
      return makeFailure(
        'INVALID_AGENT_METADATA',
        'Credential agent_profile_id or run_id metadata is malformed.',
      )
    }
    if (
      rule.principalType !== 'agent' &&
      (profileCheck.value !== undefined || runCheck.value !== undefined)
    ) {
      return makeFailure(
        'INVALID_AGENT_METADATA',
        'Agent execution metadata is only permitted on agent principals.',
      )
    }

    const sessionCheck = parseOptionalSafeId(raw['session_id'])
    const sidCheck = parseOptionalSafeId(raw['sid'])
    if (!sessionCheck.valid || !sidCheck.valid) {
      return makeFailure(
        'INVALID_SESSION_METADATA',
        'Credential session identifier metadata is malformed.',
      )
    }
    if (
      sessionCheck.value !== undefined &&
      sidCheck.value !== undefined &&
      sessionCheck.value !== sidCheck.value
    ) {
      return makeFailure(
        'INVALID_SESSION_METADATA',
        'Credential session_id and sid claims disagree.',
      )
    }
    const sessionId = sessionCheck.value ?? sidCheck.value

    // 5. Validate final principal strictly against `@secure-home/contracts`.
    const parsedPrincipal = HouseholdPrincipal.safeParse({
      sub: claims.sub,
      principal_type: rule.principalType,
      acting,
    })
    if (!parsedPrincipal.success) {
      return makeFailure(
        'INVALID_CANONICAL_PRINCIPAL',
        'Normalized principal failed canonical HouseholdPrincipal contract validation.',
      )
    }

    const frozenPrincipal: HouseholdPrincipalT = Object.freeze({
      sub: parsedPrincipal.data.sub,
      principal_type: parsedPrincipal.data.principal_type,
      acting:
        parsedPrincipal.data.acting.kind === 'delegated'
          ? Object.freeze({ kind: 'delegated', sub: parsedPrincipal.data.acting.sub })
          : Object.freeze({ kind: 'autonomous' }),
    })

    const identity: NormalizedCallerIdentity = Object.freeze({
      principal: frozenPrincipal,
      issuer: claims.iss,
      audience: claims.aud,
      clientId,
      expiresAt: claims.exp,
      ...(claims.iat !== undefined ? { issuedAt: claims.iat } : {}),
      ...(claims.jti !== undefined ? { jti: claims.jti } : {}),
      ...(profileCheck.value !== undefined ? { agentProfileId: profileCheck.value } : {}),
      ...(runCheck.value !== undefined ? { runId: runCheck.value } : {}),
      ...(sessionId !== undefined ? { sessionId } : {}),
    })

    return Object.freeze({
      ok: true,
      identity,
    })
  }
}

export function normalizeVerifiedClaims(
  claims: VerifiedTokenClaims,
  policy: PrincipalNormalizationPolicy,
): PrincipalNormalizationResult {
  return new PrincipalNormalizer(policy).normalize(claims)
}
