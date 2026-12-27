/**
 * Stable RFC 9457 error taxonomy (`urn:secure-home:problem:...`) with
 * strictly non-overlapping error codes, URIs, and categories (ADR-0005,
 * ADR-0008 §3, ADR-0009, ADR-0012 §14).
 */
import type { DecidingControlT, ProblemCodeT, ProblemTypeUriT } from '@secure-home/contracts'

export type ProblemCategory =
  | 'validation'
  | 'authentication'
  | 'authorization'
  | 'binding_failure'
  | 'safety_policy'
  | 'sandbox_capability'
  | 'degraded'
  | 'state_observation'
  | 'resource'
  | 'concurrency'
  | 'idempotency'
  | 'internal'

export interface ProblemTaxonomyEntry {
  readonly code: ProblemCodeT
  readonly type: ProblemTypeUriT
  readonly title: string
  readonly defaultStatus: number
  readonly category: ProblemCategory
  readonly expectedDecidingControl?: DecidingControlT
  readonly requiresDecidingControl: boolean
  readonly requiresUnavailableDependency: boolean
}

export const PROBLEM_TAXONOMY: Readonly<Record<ProblemCodeT, ProblemTaxonomyEntry>> = {
  'validation.invalid_input': {
    code: 'validation.invalid_input',
    type: 'urn:secure-home:problem:validation:invalid-input',
    title: 'Invalid request input',
    defaultStatus: 400,
    category: 'validation',
    requiresDecidingControl: false,
    requiresUnavailableDependency: false,
  },
  'authentication.required': {
    code: 'authentication.required',
    type: 'urn:secure-home:problem:authentication:required',
    title: 'Authentication required',
    defaultStatus: 401,
    category: 'authentication',
    expectedDecidingControl: 'authentication',
    requiresDecidingControl: true,
    requiresUnavailableDependency: false,
  },
  'authentication.invalid': {
    code: 'authentication.invalid',
    type: 'urn:secure-home:problem:authentication:invalid',
    title: 'Authentication invalid',
    defaultStatus: 401,
    category: 'authentication',
    expectedDecidingControl: 'authentication',
    requiresDecidingControl: true,
    requiresUnavailableDependency: false,
  },
  'authentication.expired': {
    code: 'authentication.expired',
    type: 'urn:secure-home:problem:authentication:expired',
    title: 'Authentication credential expired',
    defaultStatus: 401,
    category: 'authentication',
    expectedDecidingControl: 'authentication',
    requiresDecidingControl: true,
    requiresUnavailableDependency: false,
  },
  'authorization.denied': {
    code: 'authorization.denied',
    type: 'urn:secure-home:problem:authorization:denied',
    title: 'Authorization denied',
    defaultStatus: 403,
    category: 'authorization',
    expectedDecidingControl: 'authorization',
    requiresDecidingControl: true,
    requiresUnavailableDependency: false,
  },
  'authorization.delegation_denied': {
    code: 'authorization.delegation_denied',
    type: 'urn:secure-home:problem:authorization:delegation-denied',
    title: 'Delegation authorization denied',
    defaultStatus: 403,
    category: 'authorization',
    expectedDecidingControl: 'authorization',
    requiresDecidingControl: true,
    requiresUnavailableDependency: false,
  },
  'authorization.binding_failure': {
    code: 'authorization.binding_failure',
    type: 'urn:secure-home:problem:authorization:binding-failure',
    title: 'Approval binding verification failed',
    defaultStatus: 403,
    category: 'binding_failure',
    expectedDecidingControl: 'authorization',
    requiresDecidingControl: true,
    requiresUnavailableDependency: false,
  },
  'safety.policy_denied': {
    code: 'safety.policy_denied',
    type: 'urn:secure-home:problem:safety:policy-denied',
    title: 'Deterministic safety policy denied',
    defaultStatus: 403,
    category: 'safety_policy',
    expectedDecidingControl: 'safety_policy',
    requiresDecidingControl: true,
    requiresUnavailableDependency: false,
  },
  'sandbox.capability_denied': {
    code: 'sandbox.capability_denied',
    type: 'urn:secure-home:problem:sandbox:capability-denied',
    title: 'Sandbox capability denied',
    defaultStatus: 403,
    category: 'sandbox_capability',
    expectedDecidingControl: 'sandbox_capability',
    requiresDecidingControl: true,
    requiresUnavailableDependency: false,
  },
  'degraded.dependency_unavailable': {
    code: 'degraded.dependency_unavailable',
    type: 'urn:secure-home:problem:degraded:dependency-unavailable',
    title: 'Required dependency unavailable',
    defaultStatus: 503,
    category: 'degraded',
    requiresDecidingControl: false,
    requiresUnavailableDependency: true,
  },
  'degraded.bounded_fail_closed': {
    code: 'degraded.bounded_fail_closed',
    type: 'urn:secure-home:problem:degraded:bounded-fail-closed',
    title: 'Bounded degraded operation failed closed',
    defaultStatus: 503,
    category: 'degraded',
    expectedDecidingControl: 'authorization',
    requiresDecidingControl: false,
    requiresUnavailableDependency: true,
  },
  'degraded.unclassified_fail_closed': {
    code: 'degraded.unclassified_fail_closed',
    type: 'urn:secure-home:problem:degraded:unclassified-fail-closed',
    title: 'Unclassified degraded operation failed closed',
    defaultStatus: 503,
    category: 'degraded',
    requiresDecidingControl: false,
    requiresUnavailableDependency: true,
  },
  'state.unknown': {
    code: 'state.unknown',
    type: 'urn:secure-home:problem:state:unknown',
    title: 'Household state unknown',
    defaultStatus: 422,
    category: 'state_observation',
    requiresDecidingControl: false,
    requiresUnavailableDependency: false,
  },
  'state.unavailable': {
    code: 'state.unavailable',
    type: 'urn:secure-home:problem:state:unavailable',
    title: 'Household state unavailable',
    defaultStatus: 503,
    category: 'state_observation',
    requiresDecidingControl: false,
    requiresUnavailableDependency: true,
  },
  'state.ambiguous': {
    code: 'state.ambiguous',
    type: 'urn:secure-home:problem:state:ambiguous',
    title: 'Household state ambiguous',
    defaultStatus: 409,
    category: 'state_observation',
    requiresDecidingControl: false,
    requiresUnavailableDependency: false,
  },
  'state.stale': {
    code: 'state.stale',
    type: 'urn:secure-home:problem:state:stale',
    title: 'Household state stale',
    defaultStatus: 412,
    category: 'state_observation',
    requiresDecidingControl: false,
    requiresUnavailableDependency: false,
  },
  'resource.not_found': {
    code: 'resource.not_found',
    type: 'urn:secure-home:problem:resource:not-found',
    title: 'Resource not found',
    defaultStatus: 404,
    category: 'resource',
    requiresDecidingControl: false,
    requiresUnavailableDependency: false,
  },
  'concurrency.precondition_failed': {
    code: 'concurrency.precondition_failed',
    type: 'urn:secure-home:problem:concurrency:precondition-failed',
    title: 'Optimistic concurrency precondition failed',
    defaultStatus: 412,
    category: 'concurrency',
    requiresDecidingControl: false,
    requiresUnavailableDependency: false,
  },
  'idempotency.key_required': {
    code: 'idempotency.key_required',
    type: 'urn:secure-home:problem:idempotency:key-required',
    title: 'Idempotency key required',
    defaultStatus: 400,
    category: 'idempotency',
    requiresDecidingControl: false,
    requiresUnavailableDependency: false,
  },
  'idempotency.conflict': {
    code: 'idempotency.conflict',
    type: 'urn:secure-home:problem:idempotency:conflict',
    title: 'Idempotency conflict',
    defaultStatus: 409,
    category: 'idempotency',
    requiresDecidingControl: false,
    requiresUnavailableDependency: false,
  },
  'internal.unexpected': {
    code: 'internal.unexpected',
    type: 'urn:secure-home:problem:internal:unexpected',
    title: 'Unexpected internal error',
    defaultStatus: 500,
    category: 'internal',
    requiresDecidingControl: false,
    requiresUnavailableDependency: false,
  },
}

export const getProblemTaxonomyEntry = (code: ProblemCodeT): ProblemTaxonomyEntry =>
  PROBLEM_TAXONOMY[code]
