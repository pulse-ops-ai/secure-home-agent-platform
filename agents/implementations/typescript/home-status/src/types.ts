/**
 * Public type surface for `@secure-home/agent-home-status` (GitHub Issue #37,
 * Assignment 9 Track 4).
 *
 * Keeps every deterministic household home-status outcome strictly distinct so
 * `confirmedClosed: true` is representable ONLY for `kind: 'fresh_closed'`.
 */
import {
  type AgentSdkDegradedUnavailableCode,
  type AgentSdkDeniedCode,
  type AgentSdkTransportErrorReason,
  type AgentSdkUnauthenticatedCode,
  type GetGarageDoorStateResult,
  type HouseholdAgentSdk,
} from '@secure-home/agent-sdk'
import {
  type AmbiguousStateReasonT,
  type CorrelationIdT,
  type DecidingControlT,
  type DigestT,
  type ExecutionProfileT,
  type GarageDoorKnownPositionT,
  type PlatformResourceIdT,
  type PrincipalSubT,
  type ResponseWarningT,
  type UnavailableStateReasonT,
  type UnknownStateReasonT,
} from '@secure-home/contracts'

/**
 * Validated read-only household door catalog entry supplied to
 * `createHomeStatusAgent`.
 *
 * Raw device-substrate entity IDs (e.g., `cover.garage_main`) are strictly
 * forbidden in `doorId`, `displayName`, `aliases`, and `canonicalEntityIds`.
 */
export interface HomeStatusDoorCatalogEntry {
  readonly doorId: PlatformResourceIdT
  readonly displayName: string
  readonly aliases: readonly string[]
  /**
   * Optional canonical provider-neutral entity IDs (e.g.,
   * `entity:garage-main-cover`, `entity:garage-main-contact`) bound to this
   * door in the platform topology. Raw substrate IDs are rejected fail-closed.
   */
  readonly canonicalEntityIds?: readonly PlatformResourceIdT[]
}

/**
 * Programmatic synthetic run context supplied by the trusted offline harness.
 *
 * NEVER constructed from untrusted caller HTTP headers. Every field is
 * re-validated fail-closed before `@secure-home/agent-sdk` is ever invoked.
 */
export interface TrustedAgentRunContext {
  readonly runId: CorrelationIdT
  readonly profile: ExecutionProfileT
  readonly profileDigest: DigestT
  readonly delegatedActorSub: PrincipalSubT
  readonly correlationId: CorrelationIdT
  readonly requestId?: CorrelationIdT
  readonly causationId?: CorrelationIdT
}

/** Per-invocation transport controls that cannot widen authority or headers. */
export interface HomeStatusAskOptions {
  readonly signal?: AbortSignal
  readonly timeoutMs?: number
}

/** Question polarity detected deterministically without an LLM. */
export type HomeStatusQuestionPolarity = 'closed_check' | 'open_check' | 'status_query'

/** Exhaustive non-collapsed outcome vocabulary for `HomeStatusAgent`. */
export type HomeStatusAnswerKind =
  | 'fresh_closed'
  | 'fresh_open'
  | 'opening'
  | 'closing'
  | 'stopped_or_partial'
  | 'stale'
  | 'unknown'
  | 'unavailable'
  | 'contradictory'
  | 'unauthorized'
  | 'degraded'
  | 'clarification_needed'
  | 'refused_ungranted'
  | 'profile_denied'

/** Machine-readable refusal reason for ungranted or out-of-scope questions. */
export type HomeStatusRefusalReason =
  | 'actuation_not_granted'
  | 'raw_substrate_identifier'
  | 'out_of_scope_capability'
  | 'out_of_scope_intent'
  | 'invalid_question'

/** Candidate door surfaced during multi-door clarification without guessing. */
export interface HomeStatusClarificationCandidate {
  readonly doorId: PlatformResourceIdT
  readonly displayName: string
}

/** Resolved target door summary carried on door-targeted results. */
export interface HomeStatusResolvedDoor {
  readonly doorId: PlatformResourceIdT
  readonly displayName: string
}

/**
 * Structured audit/run evidence joining agent execution provenance to
 * control-plane correlation, authorized resource, and canonical entities.
 */
export interface HomeStatusRunEvidence {
  readonly runId: string
  readonly profileName: string
  readonly profileVersion: string
  readonly profileDigest: string
  readonly principalSub: string
  readonly delegatedActorSub: string | undefined
  readonly correlationId: string
  readonly requestId: string | undefined
  readonly causationId: string | undefined
  readonly authorizedResourceId: PlatformResourceIdT | undefined
  readonly canonicalSourceEntityIds: readonly PlatformResourceIdT[]
  readonly outcomeKind: HomeStatusAnswerKind
}

interface HomeStatusResultBase {
  readonly message: string
  readonly warnings: readonly ResponseWarningT[]
  readonly evidence: HomeStatusRunEvidence
  readonly resolvedDoor?: HomeStatusResolvedDoor | undefined
  readonly sdkResult?: GetGarageDoorStateResult | undefined
}

/** ONLY branch where `confirmedClosed` is `true` (fresh known closed). */
export interface HomeStatusFreshClosedResult extends HomeStatusResultBase {
  readonly kind: 'fresh_closed'
  readonly confirmedClosed: true
  readonly position: 'closed'
  readonly observedAt: string
  readonly resolvedDoor: HomeStatusResolvedDoor
  readonly sdkResult: GetGarageDoorStateResult
}

export interface HomeStatusFreshOpenResult extends HomeStatusResultBase {
  readonly kind: 'fresh_open'
  readonly confirmedClosed: false
  readonly position: 'open'
  readonly observedAt: string
  readonly resolvedDoor: HomeStatusResolvedDoor
  readonly sdkResult: GetGarageDoorStateResult
}

export interface HomeStatusOpeningResult extends HomeStatusResultBase {
  readonly kind: 'opening'
  readonly confirmedClosed: false
  readonly position: 'opening'
  readonly observedAt: string
  readonly resolvedDoor: HomeStatusResolvedDoor
  readonly sdkResult: GetGarageDoorStateResult
}

export interface HomeStatusClosingResult extends HomeStatusResultBase {
  readonly kind: 'closing'
  readonly confirmedClosed: false
  readonly position: 'closing'
  readonly observedAt: string
  readonly resolvedDoor: HomeStatusResolvedDoor
  readonly sdkResult: GetGarageDoorStateResult
}

export interface HomeStatusStoppedOrPartialResult extends HomeStatusResultBase {
  readonly kind: 'stopped_or_partial'
  readonly confirmedClosed: false
  readonly position: 'stopped_or_partial'
  readonly observedAt: string
  readonly resolvedDoor: HomeStatusResolvedDoor
  readonly sdkResult: GetGarageDoorStateResult
}

export interface HomeStatusStaleResult extends HomeStatusResultBase {
  readonly kind: 'stale'
  readonly confirmedClosed: false
  readonly lastKnownPosition: GarageDoorKnownPositionT
  readonly observedAt: string
  readonly resolvedDoor: HomeStatusResolvedDoor
  readonly sdkResult: GetGarageDoorStateResult
}

export interface HomeStatusUnknownResult extends HomeStatusResultBase {
  readonly kind: 'unknown'
  readonly confirmedClosed: false
  readonly reasonCode: UnknownStateReasonT
  readonly lastKnownObservedAt?: string
  readonly resolvedDoor: HomeStatusResolvedDoor
  readonly sdkResult: GetGarageDoorStateResult
}

export interface HomeStatusUnavailableResult extends HomeStatusResultBase {
  readonly kind: 'unavailable'
  readonly confirmedClosed: false
  readonly unavailableDependency: string
  readonly reasonCode: UnavailableStateReasonT | 'resource_not_found'
  readonly lastKnownObservedAt?: string
  readonly resolvedDoor: HomeStatusResolvedDoor
  readonly sdkResult: GetGarageDoorStateResult
}

export interface HomeStatusContradictoryResult extends HomeStatusResultBase {
  readonly kind: 'contradictory'
  readonly confirmedClosed: false
  readonly contradictionSource: 'conflicting_sensors' | 'ambiguous_topology'
  readonly reasonCode?: AmbiguousStateReasonT
  readonly candidateStates?: readonly GarageDoorKnownPositionT[]
  readonly resolvedDoor: HomeStatusResolvedDoor
  readonly sdkResult: GetGarageDoorStateResult
}

export interface HomeStatusUnauthorizedResult extends HomeStatusResultBase {
  readonly kind: 'unauthorized'
  readonly confirmedClosed: false
  readonly status: 401 | 403
  readonly problemCode: AgentSdkUnauthenticatedCode | AgentSdkDeniedCode
  readonly decidingControl: DecidingControlT
  readonly resolvedDoor: HomeStatusResolvedDoor
  readonly sdkResult: GetGarageDoorStateResult
}

export interface HomeStatusDegradedResult extends HomeStatusResultBase {
  readonly kind: 'degraded'
  readonly confirmedClosed: false
  readonly degradedSource: 'dependency_unavailable' | 'transport_error' | 'contract_mismatch'
  readonly status?: number
  readonly problemCode?: AgentSdkDegradedUnavailableCode | 'validation.invalid_input'
  readonly unavailableDependency?: string
  readonly transportReason?: AgentSdkTransportErrorReason
  readonly resolvedDoor: HomeStatusResolvedDoor
  readonly sdkResult: GetGarageDoorStateResult
}

export interface HomeStatusClarificationNeededResult extends HomeStatusResultBase {
  readonly kind: 'clarification_needed'
  readonly confirmedClosed: false
  readonly candidateDoors: readonly HomeStatusClarificationCandidate[]
  readonly sdkResult?: undefined
}

export interface HomeStatusRefusedUngrantedResult extends HomeStatusResultBase {
  readonly kind: 'refused_ungranted'
  readonly confirmedClosed: false
  readonly refusalReason: HomeStatusRefusalReason
  readonly sdkResult?: undefined
}

export interface HomeStatusProfileDeniedResult extends HomeStatusResultBase {
  readonly kind: 'profile_denied'
  readonly confirmedClosed: false
  readonly denialReasons: readonly string[]
  readonly sdkResult?: undefined
}

/** Exhaustive discriminated union returned by `HomeStatusAgent.ask`. */
export type HomeStatusAgentResult =
  | HomeStatusFreshClosedResult
  | HomeStatusFreshOpenResult
  | HomeStatusOpeningResult
  | HomeStatusClosingResult
  | HomeStatusStoppedOrPartialResult
  | HomeStatusStaleResult
  | HomeStatusUnknownResult
  | HomeStatusUnavailableResult
  | HomeStatusContradictoryResult
  | HomeStatusUnauthorizedResult
  | HomeStatusDegradedResult
  | HomeStatusClarificationNeededResult
  | HomeStatusRefusedUngrantedResult
  | HomeStatusProfileDeniedResult

/** Result of `validateHomeStatusProfileGrant`. */
export type HomeStatusProfileGrantValidationResult =
  | {
      readonly ok: true
      readonly profile: ExecutionProfileT
      readonly profileDigest: DigestT
      readonly grantedTool: 'garage.getDoorState'
      readonly grantedCapability: 'household.garage.read'
    }
  | {
      readonly ok: false
      readonly reasons: readonly string[]
    }

/** Deterministic intent & door-target classification result. */
export type HomeStatusIntentResolution =
  | {
      readonly kind: 'query_door'
      readonly polarity: HomeStatusQuestionPolarity
      readonly door: HomeStatusDoorCatalogEntry
    }
  | {
      readonly kind: 'clarification_needed'
      readonly reason:
        'multiple_doors_configured' | 'multiple_doors_matched' | 'unmatched_qualifier'
      readonly candidateDoors: readonly HomeStatusClarificationCandidate[]
    }
  | {
      readonly kind: 'refused_ungranted'
      readonly refusalReason: HomeStatusRefusalReason
    }

/** Construction options for `createHomeStatusAgent` / `new HomeStatusAgent`. */
export interface HomeStatusAgentOptions {
  readonly sdk: HouseholdAgentSdk
  readonly doorCatalog: readonly HomeStatusDoorCatalogEntry[]
}
