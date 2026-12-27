import { Injectable } from '@nestjs/common'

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
}

export interface AuthenticatedIdentityOutcome {
  readonly outcome: 'authenticated'
  readonly principalSub: string
  readonly principalType: PrincipalType
  readonly actor: ActorAttribution
  readonly envelopeId: string
}

export interface UnauthenticatedIdentityOutcome {
  readonly outcome: 'unauthenticated'
  readonly boundary: 'B3'
  readonly reasonCode: string
  readonly detail: string
  readonly unresolvedDecisions: readonly string[]
}

export type IdentityVerificationOutcome =
  AuthenticatedIdentityOutcome | UnauthenticatedIdentityOutcome

export interface IdentityBoundaryStatus {
  readonly configured: false
  readonly mode: 'unconfigured_placeholder'
  readonly unresolvedDecisions: readonly string[]
}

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

  public boundaryStatus(): IdentityBoundaryStatus {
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
