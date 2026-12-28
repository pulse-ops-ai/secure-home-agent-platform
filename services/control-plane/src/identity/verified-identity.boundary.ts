/**
 * Verified B3 caller authentication boundary, RFC 9457 ProblemDetails
 * projection, and NestJS authentication guard (Issue #32, ADR-0004).
 *
 * Orchestrates:
 * 1. Client-supplied spoofed identity header rejection (always fail-closed,
 *    even alongside a valid Bearer credential).
 * 2. Strict `Authorization: Bearer` extraction.
 * 3. Offline asymmetric JWS signature & registered claims verification.
 * 4. Policy-driven canonical `HouseholdPrincipal` normalization (`sub` vs
 *    delegated `actor` / explicit `autonomous`).
 * 5. Canonical `CorrelationContext` and `HouseholdPrincipalContract` assembly.
 * 6. Zero-leak RFC 9457 `ProblemDetails` (`authentication.required`,
 *    `authentication.invalid`, `authentication.expired`) and structured logging.
 *
 * Explicitly respects open decisions U2 and U3 (Issue #8):
 * - Does NOT mint any L6 internal identity envelope.
 * - Does NOT make live Keycloak/JWKS network calls.
 * - Does NOT render household authorization decisions.
 */
import { randomUUID } from 'node:crypto'
import {
  type CanActivate,
  type ExecutionContext,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
} from '@nestjs/common'
import {
  CorrelationContext,
  CorrelationId,
  HOUSEHOLD_PRINCIPAL_ID,
  HOUSEHOLD_PRINCIPAL_VERSION,
  HouseholdPrincipalContract,
  type CorrelationContextT,
  type HouseholdPrincipalContractT,
  type HouseholdPrincipalT,
  type ProblemDetailsT,
} from '@secure-home/contracts'
import { createProblemDetails } from '@secure-home/errors'
import {
  type RequestContext,
  type RequestContextStore,
  type StructuredLogger,
} from '@secure-home/logging'

import { sanitizeRequestPath } from '../http/request-context.hook.js'
import { CONTROL_PLANE_TOKENS } from '../tokens.js'
import {
  type ActorAttribution,
  type AuthenticatedIdentityOutcome,
  type ConfiguredIdentityBoundaryStatus,
  type IdentityBoundaryPort,
  type IdentityVerificationInput,
  type PrincipalType,
  type UnauthenticatedIdentityOutcome,
} from './identity.port.js'
import { PrincipalNormalizer, type PrincipalNormalizationPolicy } from './principal-normalizer.js'
import {
  buildHeaderMapFromRawHeaders,
  detectSpoofedIdentityHeaders,
  extractBearerCredential,
  type AuthenticationProblemCode,
  type HeaderMap,
} from './spoofing-guard.js'
import { LocalAsymmetricTokenVerifier, type TokenVerifierConfig } from './token-verifier.js'

export interface VerifiedIdentityBoundaryOptions {
  readonly verifier: TokenVerifierConfig | LocalAsymmetricTokenVerifier
  readonly normalization: PrincipalNormalizationPolicy | PrincipalNormalizer
  readonly logger?: StructuredLogger
}

export interface VerifiedAuthenticatedOutcome extends AuthenticatedIdentityOutcome {
  readonly outcome: 'authenticated'
  readonly boundary: 'B3'
  readonly principalSub: string
  readonly principalType: PrincipalType
  readonly actor: ActorAttribution
  readonly envelopeId?: never
  readonly principal: HouseholdPrincipalT
  readonly principalContract: HouseholdPrincipalContractT
  readonly correlation: CorrelationContextT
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

export interface VerifiedUnauthenticatedOutcome extends UnauthenticatedIdentityOutcome {
  readonly outcome: 'unauthenticated'
  readonly boundary: 'B3'
  readonly problemCode: AuthenticationProblemCode
  readonly reasonCode: string
  readonly detail: string
  readonly unresolvedDecisions: readonly string[]
  readonly correlation: CorrelationContextT
  readonly problem: ProblemDetailsT
  readonly spoofedHeaders?: readonly string[]
}

export type VerifiedIdentityOutcome = VerifiedAuthenticatedOutcome | VerifiedUnauthenticatedOutcome

const MAX_LOGGED_SPOOFED_HEADER_NAMES = 8
const MAX_LOGGED_HEADER_NAME_LENGTH = 64

function boundLoggedHeaderNames(names: readonly string[]): readonly string[] {
  return Object.freeze(
    names
      .slice(0, MAX_LOGGED_SPOOFED_HEADER_NAMES)
      .map((name) =>
        name.length > MAX_LOGGED_HEADER_NAME_LENGTH
          ? `${name.slice(0, MAX_LOGGED_HEADER_NAME_LENGTH)}...`
          : name,
      ),
  )
}

function readHeaderFirstValue(headers: HeaderMap, lowerName: string): string | undefined {
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || name.trim().toLowerCase() !== lowerName) {
      continue
    }
    if (typeof value === 'string') {
      return value.trim()
    }
    if (Array.isArray(value) && typeof value[0] === 'string') {
      return value[0].trim()
    }
  }
  return undefined
}

function validCorrelationIdOrUndefined(candidate: string | undefined): string | undefined {
  if (candidate === undefined) {
    return undefined
  }
  const trimmed = candidate.trim()
  const parsed = CorrelationId.safeParse(trimmed)
  return parsed.success ? parsed.data : undefined
}

/**
 * Extracts a canonical `@secure-home/contracts` `CorrelationContext` from
 * verification inputs and headers, generating safe UUID fallbacks whenever
 * caller-supplied identifiers are absent or invalid.
 */
export function resolveCallerCorrelationContext(
  input: IdentityVerificationInput,
): CorrelationContextT {
  const requestId =
    validCorrelationIdOrUndefined(input.requestId) ??
    validCorrelationIdOrUndefined(readHeaderFirstValue(input.headers, 'x-request-id')) ??
    randomUUID()

  const correlationId =
    validCorrelationIdOrUndefined(input.correlationId) ??
    validCorrelationIdOrUndefined(readHeaderFirstValue(input.headers, 'x-correlation-id')) ??
    requestId

  const causationId =
    validCorrelationIdOrUndefined(input.causationId) ??
    validCorrelationIdOrUndefined(readHeaderFirstValue(input.headers, 'x-causation-id'))

  return Object.freeze(
    CorrelationContext.parse({
      request_id: requestId,
      correlation_id: correlationId,
      ...(causationId !== undefined ? { causation_id: causationId } : {}),
    }),
  )
}

export interface AuthenticationProblemOptions {
  readonly instance?: string
  readonly requestId?: string
  readonly correlationId?: string
}

/**
 * Projects any unauthenticated identity outcome (including unconfigured
 * bootstrap failures) into a canonical RFC 9457 `ProblemDetails` document from
 * `@secure-home/errors` (`deciding_control: "authentication"`, HTTP 401).
 */
export function authenticationFailureToProblemDetails(
  outcome: UnauthenticatedIdentityOutcome,
  options: AuthenticationProblemOptions = {},
): ProblemDetailsT {
  const code: AuthenticationProblemCode = outcome.problemCode ?? 'authentication.invalid'
  const requestId =
    validCorrelationIdOrUndefined(options.requestId) ?? outcome.correlation?.request_id
  const correlationId =
    validCorrelationIdOrUndefined(options.correlationId) ?? outcome.correlation?.correlation_id
  const rawInstance = options.instance ?? outcome.problem?.instance
  const instance = rawInstance !== undefined ? sanitizeRequestPath(rawInstance) : undefined

  return createProblemDetails({
    code,
    decidingControl: 'authentication',
    detail: outcome.detail,
    ...(requestId !== undefined ? { requestId } : {}),
    ...(correlationId !== undefined ? { correlationId } : {}),
    ...(instance !== undefined ? { instance } : {}),
  })
}

/**
 * HTTP 401 exception carrying a canonical `@secure-home/contracts` RFC 9457
 * `ProblemDetails` body. Handled by `ProblemDetailsFilter`.
 */
export class CallerAuthenticationException extends HttpException {
  public readonly problem: ProblemDetailsT

  public constructor(problem: ProblemDetailsT) {
    super(problem, problem.status || HttpStatus.UNAUTHORIZED)
    this.name = 'CallerAuthenticationException'
    this.problem = Object.freeze({ ...problem })
  }
}

/**
 * Builds an enriched `@secure-home/logging` `RequestContext` carrying canonical
 * principal and actor attribution metadata (never raw credential material).
 */
export function buildAuthenticatedRequestContext(
  outcome: AuthenticatedIdentityOutcome,
  base: RequestContext,
): RequestContext {
  return Object.freeze({
    requestId: outcome.correlation?.request_id ?? base.requestId,
    correlationId: outcome.correlation?.correlation_id ?? base.correlationId,
    ...(outcome.correlation?.causation_id !== undefined
      ? { causationId: outcome.correlation.causation_id }
      : base.causationId !== undefined
        ? { causationId: base.causationId }
        : {}),
    principalSub: outcome.principalSub,
    actor: outcome.actor.kind === 'delegated' ? outcome.actor.sub : 'autonomous',
  })
}

/**
 * Local offline B3 caller authentication boundary implementing
 * `IdentityBoundaryPort` with strict header-spoofing protection, asymmetric
 * JWS verification, canonical principal normalization, and zero-leak RFC 9457
 * error mapping.
 */
@Injectable()
export class VerifiedIdentityBoundary implements IdentityBoundaryPort {
  private readonly unresolved: readonly string[] = Object.freeze(['U2', 'U3'])
  private readonly verifier: LocalAsymmetricTokenVerifier
  private readonly normalizer: PrincipalNormalizer
  private readonly logger?: StructuredLogger

  public constructor(options: VerifiedIdentityBoundaryOptions) {
    this.verifier =
      options.verifier instanceof LocalAsymmetricTokenVerifier
        ? options.verifier
        : new LocalAsymmetricTokenVerifier(options.verifier)
    this.normalizer =
      options.normalization instanceof PrincipalNormalizer
        ? options.normalization
        : new PrincipalNormalizer(options.normalization)
    if (options.logger !== undefined) {
      this.logger = options.logger
    }
  }

  public boundaryStatus(): ConfiguredIdentityBoundaryStatus {
    return Object.freeze({
      configured: true,
      mode: 'local_token_verifier',
      unresolvedDecisions: this.unresolved,
    })
  }

  public authenticate(input: IdentityVerificationInput): Promise<VerifiedIdentityOutcome> {
    const correlation = resolveCallerCorrelationContext(input)
    const sanitizedInstance =
      input.instance !== undefined ? sanitizeRequestPath(input.instance) : undefined

    const buildFailure = (
      problemCode: AuthenticationProblemCode,
      reasonCode: string,
      detail: string,
      spoofedHeaders?: readonly string[],
    ): VerifiedUnauthenticatedOutcome => {
      const problem = createProblemDetails({
        code: problemCode,
        decidingControl: 'authentication',
        detail,
        requestId: correlation.request_id,
        correlationId: correlation.correlation_id,
        ...(sanitizedInstance !== undefined ? { instance: sanitizedInstance } : {}),
      })

      this.logger?.warn('control_plane.identity.rejected', {
        boundary: 'B3',
        decidingControl: 'authentication',
        problemCode,
        reasonCode,
        requestId: correlation.request_id,
        correlationId: correlation.correlation_id,
        ...(correlation.causation_id !== undefined
          ? { causationId: correlation.causation_id }
          : {}),
        ...(sanitizedInstance !== undefined ? { instance: sanitizedInstance } : {}),
        ...(spoofedHeaders !== undefined
          ? {
              spoofedHeaderCount: spoofedHeaders.length,
              spoofedHeaderNames: boundLoggedHeaderNames(spoofedHeaders),
            }
          : {}),
      })

      return Object.freeze({
        outcome: 'unauthenticated',
        boundary: 'B3',
        problemCode,
        reasonCode,
        detail,
        unresolvedDecisions: this.unresolved,
        correlation,
        problem,
        ...(spoofedHeaders !== undefined ? { spoofedHeaders } : {}),
      })
    }

    // 1. Fail closed on ANY client-supplied internal/edge identity header,
    //    even if a valid Bearer credential is also present.
    const spoofedHeaders = detectSpoofedIdentityHeaders(input.headers)
    if (spoofedHeaders.length > 0) {
      return Promise.resolve(
        buildFailure(
          'authentication.invalid',
          'SPOOFED_IDENTITY_HEADER',
          'Client-supplied trusted identity headers are forbidden.',
          spoofedHeaders,
        ),
      )
    }

    // 2. Strictly extract a single Authorization: Bearer credential.
    const extracted = extractBearerCredential(input.headers)
    if (!extracted.ok) {
      return Promise.resolve(
        buildFailure(extracted.problemCode, extracted.reasonCode, extracted.detail),
      )
    }

    // 3. Cryptographically verify asymmetric compact JWS & registered claims.
    const verified = this.verifier.verify(extracted.compactJws)
    if (!verified.ok) {
      return Promise.resolve(
        buildFailure(verified.problemCode, verified.reasonCode, verified.detail),
      )
    }

    // 4. Normalize verified claims into canonical HouseholdPrincipal.
    const normalized = this.normalizer.normalize(verified.claims)
    if (!normalized.ok) {
      return Promise.resolve(
        buildFailure('authentication.invalid', normalized.reasonCode, normalized.detail),
      )
    }

    const identity = normalized.identity
    const principalContract = Object.freeze(
      HouseholdPrincipalContract.parse({
        contract_id: HOUSEHOLD_PRINCIPAL_ID,
        contract_version: HOUSEHOLD_PRINCIPAL_VERSION,
        principal: identity.principal,
        correlation,
      }),
    )

    const actor: ActorAttribution =
      identity.principal.acting.kind === 'delegated'
        ? Object.freeze({ kind: 'delegated', sub: identity.principal.acting.sub })
        : Object.freeze({ kind: 'autonomous' })

    this.logger?.info('control_plane.identity.authenticated', {
      boundary: 'B3',
      principalSub: identity.principal.sub,
      principalType: identity.principal.principal_type,
      actorKind: actor.kind,
      ...(actor.kind === 'delegated' ? { actorSub: actor.sub } : {}),
      issuer: identity.issuer,
      clientId: identity.clientId,
      ...(identity.jti !== undefined ? { jti: identity.jti } : {}),
      ...(identity.agentProfileId !== undefined ? { agentProfileId: identity.agentProfileId } : {}),
      ...(identity.runId !== undefined ? { runId: identity.runId } : {}),
      ...(identity.sessionId !== undefined ? { sessionId: identity.sessionId } : {}),
      requestId: correlation.request_id,
      correlationId: correlation.correlation_id,
      ...(correlation.causation_id !== undefined ? { causationId: correlation.causation_id } : {}),
    })

    // Note: `envelopeId` is deliberately omitted because L6 internal identity
    // envelope minting remains blocked on U3 (Issue #8).
    return Promise.resolve(
      Object.freeze({
        outcome: 'authenticated',
        boundary: 'B3',
        principalSub: identity.principal.sub,
        principalType: identity.principal.principal_type,
        actor,
        principal: identity.principal,
        principalContract,
        correlation,
        issuer: identity.issuer,
        audience: identity.audience,
        clientId: identity.clientId,
        expiresAt: identity.expiresAt,
        ...(identity.issuedAt !== undefined ? { issuedAt: identity.issuedAt } : {}),
        ...(identity.jti !== undefined ? { jti: identity.jti } : {}),
        ...(identity.agentProfileId !== undefined
          ? { agentProfileId: identity.agentProfileId }
          : {}),
        ...(identity.runId !== undefined ? { runId: identity.runId } : {}),
        ...(identity.sessionId !== undefined ? { sessionId: identity.sessionId } : {}),
      }),
    )
  }

  public verifyCallerIdentity(input: IdentityVerificationInput): Promise<VerifiedIdentityOutcome> {
    return this.authenticate(input)
  }
}

interface HttpRequestWithIdentity {
  readonly headers?: HeaderMap
  readonly raw?: { readonly rawHeaders?: readonly string[] }
  readonly url?: string
  readonly routeOptions?: { readonly url?: string }
  readonly ip?: string
}

const AUTHENTICATED_CALLER_STORE = new WeakMap<object, AuthenticatedIdentityOutcome>()

/**
 * Retrieves the verified caller identity bound to a Fastify/NestJS request by
 * `CallerAuthGuard`. Returns `undefined` if the request was not authenticated.
 */
export function getAuthenticatedCaller(request: object): AuthenticatedIdentityOutcome | undefined {
  return AUTHENTICATED_CALLER_STORE.get(request)
}

/**
 * NestJS `CanActivate` guard enforcing B3 caller authentication via the
 * injected `IdentityBoundaryPort` and throwing RFC 9457 HTTP 401
 * `CallerAuthenticationException` on any authentication failure.
 */
@Injectable()
export class CallerAuthGuard implements CanActivate {
  private readonly identityBoundary: IdentityBoundaryPort
  private readonly contextStore: RequestContextStore
  private readonly logger: StructuredLogger

  public constructor(
    @Inject(CONTROL_PLANE_TOKENS.identityBoundary) identityBoundary: IdentityBoundaryPort,
    @Inject(CONTROL_PLANE_TOKENS.contextStore) contextStore: RequestContextStore,
    @Inject(CONTROL_PLANE_TOKENS.logger) logger: StructuredLogger,
  ) {
    this.identityBoundary = identityBoundary
    this.contextStore = contextStore
    this.logger = logger.child({ component: 'caller-auth-guard' })
  }

  public async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<HttpRequestWithIdentity>()
    const activeContext = this.contextStore.get()
    const instance = sanitizeRequestPath(request.url ?? '/', request.routeOptions?.url)

    const rawHeaders = request.raw?.rawHeaders
    const effectiveHeaders: HeaderMap =
      Array.isArray(rawHeaders) && rawHeaders.length > 0
        ? buildHeaderMapFromRawHeaders(rawHeaders)
        : (request.headers ?? {})

    const outcome = await this.identityBoundary.verifyCallerIdentity({
      headers: effectiveHeaders,
      ...(request.ip !== undefined ? { remoteAddress: request.ip } : {}),
      correlationId: activeContext?.correlationId ?? randomUUID(),
      ...(activeContext?.requestId !== undefined ? { requestId: activeContext.requestId } : {}),
      ...(activeContext?.causationId !== undefined
        ? { causationId: activeContext.causationId }
        : {}),
      instance,
    })

    if (outcome.outcome === 'unauthenticated') {
      const problem =
        outcome.problem ??
        authenticationFailureToProblemDetails(outcome, {
          instance,
          ...(activeContext?.requestId !== undefined ? { requestId: activeContext.requestId } : {}),
          ...(activeContext?.correlationId !== undefined
            ? { correlationId: activeContext.correlationId }
            : {}),
        })

      if (outcome.problem === undefined) {
        this.logger.warn('control_plane.identity.rejected', {
          boundary: outcome.boundary,
          decidingControl: 'authentication',
          problemCode: problem.code,
          reasonCode: outcome.reasonCode,
          instance,
        })
      }

      throw new CallerAuthenticationException(problem)
    }

    AUTHENTICATED_CALLER_STORE.set(request as object, outcome)
    return true
  }
}
