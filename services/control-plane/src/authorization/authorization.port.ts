import { Inject, Injectable } from '@nestjs/common'

import { type AuditPort } from '../audit/index.js'
import { type ActorAttribution, type PrincipalType } from '../identity/index.js'
import { CONTROL_PLANE_TOKENS } from '../tokens.js'

export { type ActorAttribution, type PrincipalType }

export type AuthorizationSensitivity = 'non-sensitive' | 'household-sensitive' | 'high-risk'

export interface AuthorizationPrincipal {
  readonly sub: string
  readonly type: PrincipalType
}

/**
 * Relationship-authorization decision request (ADR-0008, trust-boundaries B5).
 *
 * Intentionally carries ONLY principal, actor attribution, action, resource,
 * sensitivity, and correlationId — NEVER request bodies, household payloads,
 * or device commands.
 */
export interface AuthorizationDecisionRequest {
  readonly principal: AuthorizationPrincipal
  readonly actor: ActorAttribution
  readonly action: string
  readonly resource: string
  readonly sensitivity: AuthorizationSensitivity
  readonly correlationId: string
  readonly causationId?: string
}

export interface PermitAuthorizationDecision {
  readonly outcome: 'permit'
  readonly decidingControl: 'authorization'
  readonly decisionId: string
  readonly boundActionDigest: string
  readonly expiresAt: string
}

export interface DenyAuthorizationDecision {
  readonly outcome: 'deny'
  readonly decidingControl: 'authorization'
  readonly reasonCode: string
  readonly detail: string
  readonly unavailableDependency?: string
}

export interface IndeterminateAuthorizationDecision {
  readonly outcome: 'indeterminate'
  readonly decidingControl: 'authorization'
  readonly reasonCode: string
  readonly detail: string
  readonly unavailableDependency: string
}

export type AuthorizationDecision =
  PermitAuthorizationDecision | DenyAuthorizationDecision | IndeterminateAuthorizationDecision

export interface AuthorizationPort {
  readonly configured: boolean
  readonly unresolvedDecisions: readonly string[]
  authorize(request: AuthorizationDecisionRequest): Promise<AuthorizationDecision>
}

/**
 * Fail-closed guard: only an explicit `'permit'` decision grants access.
 * `'deny'` and `'indeterminate'` never evaluate to permitted (ADR-0009).
 */
export function isPermit(decision: AuthorizationDecision): decision is PermitAuthorizationDecision {
  return decision.outcome === 'permit'
}

/**
 * Bootstrap fail-closed authorization port (issue #26).
 *
 * No OpenFGA runtime, local replica, signed grant, or decision cache is
 * configured here (U1, U8, U9 remain open). Every decision fails closed, names
 * the deciding control and unavailable dependency, and records an audit event
 * before returning — never silently dropping audit failures (ADR-0005/0009).
 */
@Injectable()
export class FailClosedAuthorizationPort implements AuthorizationPort {
  public readonly configured = false
  public readonly unresolvedDecisions: readonly string[] = Object.freeze(['U1', 'U8', 'U9'])
  private readonly auditPort: AuditPort

  public constructor(@Inject(CONTROL_PLANE_TOKENS.auditPort) auditPort: AuditPort) {
    this.auditPort = auditPort
  }

  public async authorize(request: AuthorizationDecisionRequest): Promise<AuthorizationDecision> {
    const decision: DenyAuthorizationDecision = Object.freeze({
      outcome: 'deny',
      decidingControl: 'authorization',
      reasonCode: 'AUTHORIZATION_PDP_UNCONFIGURED',
      unavailableDependency: 'authorization-pdp',
      detail:
        'Authorization PDP is not configured in the bootstrap control-plane shell (blocked on U1/U8/U9); failing closed.',
    })

    await this.auditPort.record({
      eventName: 'control_plane.authorization.denied',
      boundary: 'B5',
      outcome: 'deny',
      decidingControl: decision.decidingControl,
      reasonCode: decision.reasonCode,
      unavailableDependency: 'authorization-pdp',
      correlationId: request.correlationId,
      ...(request.causationId !== undefined ? { causationId: request.causationId } : {}),
      principalSub: request.principal.sub,
      principalType: request.principal.type,
      actor: request.actor,
      action: request.action,
      resource: request.resource,
      sensitivity: request.sensitivity,
      detail: decision.detail,
    })

    return decision
  }
}
