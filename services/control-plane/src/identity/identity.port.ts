import { Injectable } from '@nestjs/common'
import {
  type CorrelationContextT,
  type HouseholdPrincipalContractT,
  type HouseholdPrincipalT,
  type ProblemDetailsT,
} from '@secure-home/contracts'

import { type AuthenticationProblemCode } from './spoofing-guard.js'

/**
 * Canonical principal classification aligned with ADR-0004 and
 * `docs/architecture/identity-and-authorization-flow.md`.
 */
export type PrincipalType = 'user' | 'service' | 'agent'

/**
 * Explicit actor attribution (ADR-0004 §6): autonomous execution must be
 * represented explicitly rather than as an omitted or empty string.
 */
export type ActorAttribution =
  { readonly kind: 'delegated'; readonly sub: string } | { readonly kind: 'autonomous' }

export interface IdentityVerificationInput {
  readonly headers: Readonly<Record<string, string | readonly string[] | undefined>>
  readonly remoteAddress?: string
  readonly correlationId: string
  readonly requestId?: string
  readonly causationId?: string
  readonly instance?: string
}

export interface AuthenticatedIdentityOutcome {
  readonly outcome: 'authenticated'
  readonly boundary?: 'B3'
  readonly principalSub: string
  readonly principalType: PrincipalType
  readonly actor: ActorAttribution
  /**
   * Reserved for L6 internal identity envelope issuance once U3 (Issue #8) is
   * resolved. Never populated by local caller authentication (Issue #32).
   */
  readonly envelopeId?: string
  readonly principal?: HouseholdPrincipalT
  readonly principalContract?: HouseholdPrincipalContractT
  readonly correlation?: CorrelationContextT
  readonly issuer?: string
  readonly audience?: readonly string[]
  readonly clientId?: string
  readonly expiresAt?: number
  readonly issuedAt?: number
  readonly jti?: string
  readonly agentProfileId?: string
  readonly runId?: string
  readonly sessionId?: string
}

export interface UnauthenticatedIdentityOutcome {
  readonly outcome: 'unauthenticated'
  readonly boundary: 'B3'
  readonly problemCode?: AuthenticationProblemCode
  readonly reasonCode: string
  readonly detail: string
  readonly unresolvedDecisions: readonly string[]
  readonly correlation?: CorrelationContextT
  readonly problem?: ProblemDetailsT
  readonly spoofedHeaders?: readonly string[]
}

export type IdentityVerificationOutcome =
  AuthenticatedIdentityOutcome | UnauthenticatedIdentityOutcome

export interface UnconfiguredIdentityBoundaryStatus {
  readonly configured: false
  readonly mode: 'unconfigured_placeholder'
  readonly unresolvedDecisions: readonly string[]
}

export interface ConfiguredIdentityBoundaryStatus {
  readonly configured: true
  readonly mode: 'local_token_verifier'
  readonly unresolvedDecisions: readonly string[]
}

export type IdentityBoundaryStatus =
  UnconfiguredIdentityBoundaryStatus | ConfiguredIdentityBoundaryStatus

/**
 * Identity verification boundary port (trust-boundaries B3, ADR-0004).
 *
 * Network position (Docker network, tailnet, loopback) and unverified edge
 * headers are never authority.
 */
export interface IdentityBoundaryPort {
  boundaryStatus(): IdentityBoundaryStatus
  verifyCallerIdentity(input: IdentityVerificationInput): Promise<IdentityVerificationOutcome>
}

export type IdentityBoundary = IdentityBoundaryPort

/**
 * Honest fail-closed bootstrap identity boundary placeholder (issue #26).
 *
 * Refuses every caller rather than minting a synthetic principal or trusting
 * unverified headers, preserving U2 (runner workload identity) and U3 (L6
 * internal identity envelope issuer) as unresolved.
 */
@Injectable()
export class UnconfiguredIdentityBoundary implements IdentityBoundaryPort {
  private readonly unresolved: readonly string[] = Object.freeze(['U2', 'U3'])

  public boundaryStatus(): UnconfiguredIdentityBoundaryStatus {
    return Object.freeze({
      configured: false,
      mode: 'unconfigured_placeholder',
      unresolvedDecisions: this.unresolved,
    })
  }

  public verifyCallerIdentity(
    _input: IdentityVerificationInput,
  ): Promise<IdentityVerificationOutcome> {
    return Promise.resolve(
      Object.freeze({
        outcome: 'unauthenticated',
        boundary: 'B3',
        reasonCode: 'IDENTITY_BOUNDARY_NOT_CONFIGURED',
        detail:
          'Identity verification is not configured in the bootstrap shell (blocked on U2/U3); network position and unverified headers grant no identity.',
        unresolvedDecisions: this.unresolved,
      }),
    )
  }
}
