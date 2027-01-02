/**
 * Governed read-only `GET /v1/garage/doors/{doorId}/state` request pipeline
 * (GitHub Issue #35, ADR-0004, ADR-0005, ADR-0008, ADR-0009, ADR-0012).
 *
 * Strictly enforces the fail-closed 5-step pipeline on every request:
 *   Step A — Correlation + B3 authentication + spoofing header rejection + authn audit
 *   Step B — Contract input validation via `@secure-home/api-contracts` (`GetGarageDoorState`)
 *   Step C — Canonical resource binding + OpenFGA relationship authorization BEFORE any sensor read
 *            and WITHOUT disclosing resource existence to unauthorized callers
 *   Step D — Canonical-ID-only normalized garage-door state read (strictly after `permit` & binding check)
 *   Step E — `household.state.read` audit emission, `audit.buffered` warning propagation,
 *            fail-closed `AuditBufferOverflowError` handling, and response contract validation.
 */
import { randomUUID } from 'node:crypto'
import { Inject, Injectable, Optional } from '@nestjs/common'
import {
  GetGarageDoorState,
  validateOperationInput,
  validateOperationResponse,
  type RawOperationInput,
} from '@secure-home/api-contracts'
import {
  AUTHORIZATION_DECISION_REQUEST_ID,
  AUTHORIZATION_DECISION_REQUEST_VERSION,
  type AuthorizationDecisionRequestT,
  type AuthorizationDecisionT,
  type AuthorizationReasonCodeT,
  type CorrelationContextT,
  type CorrelationIdT,
  type GarageDoorStateResourceResponseT,
  type HouseholdPrincipalT,
  type HouseholdResourceRefT,
  type PlatformResourceIdT,
  type ProblemCodeT,
  type ProblemFieldErrorT,
  type ResponseWarningT,
} from '@secure-home/contracts'
import {
  createBindingFailureProblem,
  createDegradedRefusalProblem,
  createDeniedProblem,
  createProblemDetails,
  createValidationProblem,
} from '@secure-home/errors'
import { type AgentRunProvenanceT, type HouseholdAuditEventT } from '@secure-home/events'
import { type RequestContext, type StructuredLogger } from '@secure-home/logging'

import {
  AuditBufferOverflowError,
  AuditSinkUnavailableError,
  containsForbiddenAuditSecret,
  createHouseholdPrincipal,
  createUnauthenticatedPrincipal,
  HOUSEHOLD_AUDIT_TOKENS,
  HouseholdAuditEventFactory,
  type AuditRecordResult,
  type HouseholdAuditSink,
  type HouseholdAuditTrace,
} from '../audit/index.js'
import {
  FailClosedHouseholdAuthorizationPort,
  isHouseholdAuthorizationIndeterminate,
  isHouseholdAuthorizationPermit,
  parseStrictIsoTimestampMs,
  type HouseholdAuthorizationPort,
} from '../authorization/index.js'
import {
  buildGarageDoorStateResourceResponse,
  GARAGE_DOOR_CAPABILITY_CLASS,
  type CanonicalGarageDoorLookupResult,
  type GarageDoorStateService,
} from '../household-state/index.js'
import {
  authenticationFailureToProblemDetails,
  resolveCallerCorrelationContext,
  type AuthenticatedIdentityOutcome,
  type HeaderMap,
  type IdentityBoundaryPort,
} from '../identity/index.js'
import { CONTROL_PLANE_TOKENS } from '../tokens.js'
import { PUBLIC_RESOURCE_NOT_FOUND_DETAIL } from '../topology/index.js'
import {
  GARAGE_API_TOKENS,
  type GarageApiAuditTraceRegistry,
  GarageApiProblemException,
} from './tokens.js'

const RAW_SUBSTRATE_ENTITY_ID_RE = /^[a-z][a-z0-9_]*\.[a-z0-9_]+$/

const IDENTITY_BOUNDARY_DEPENDENCY = 'identity-boundary'
const HOUSEHOLD_STATE_BOUNDARY_DEPENDENCY = 'household-state-boundary'

const UNIFORM_AUTHZ_DENIED_DETAIL = 'Authorization policy denied the requested household read.'
const UNIFORM_DELEGATION_DENIED_DETAIL = 'Authorization policy denied the delegated household read.'
const UNIFORM_AMBIGUOUS_BINDING_DETAIL =
  'The requested garage door has an ambiguous primary entity binding and cannot be read safely without explicit disambiguation.'

/**
 * Exhaustive set of RFC 9457 `ProblemDetails` error codes emitted by
 * `GarageDoorApiService` on HTTP error responses — aligned 1-to-1 with
 * `GetGarageDoorState.errorResponses`.
 */
export const GARAGE_DOOR_API_RUNTIME_ERROR_CODES: readonly ProblemCodeT[] = Object.freeze([
  'validation.invalid_input',
  'authentication.required',
  'authentication.invalid',
  'authentication.expired',
  'authorization.denied',
  'authorization.delegation_denied',
  'authorization.binding_failure',
  'degraded.dependency_unavailable',
  'resource.not_found',
  'state.ambiguous',
])

export interface HandleGetGarageDoorStateInput {
  readonly rawDoorId: unknown
  readonly rawUrl: string
  readonly query: unknown
  readonly body?: unknown
  readonly headers: HeaderMap
  readonly remoteAddress?: string
  readonly requestContext?: RequestContext
}

export interface HandleGetGarageDoorStateResult {
  readonly status: 200
  readonly body: GarageDoorStateResourceResponseT
  readonly correlationId: CorrelationIdT
  readonly requestId: CorrelationIdT
  readonly causationId: CorrelationIdT
}

const CORRELATION_HEADER_NAMES: ReadonlySet<string> = new Set([
  'x-request-id',
  'x-correlation-id',
  'x-causation-id',
])

function headerValueContainsSecret(value: string | readonly string[] | undefined): boolean {
  if (typeof value === 'string') {
    return containsForbiddenAuditSecret(value)
  }
  if (Array.isArray(value)) {
    return value.some((entry) => typeof entry === 'string' && containsForbiddenAuditSecret(entry))
  }
  return false
}

/**
 * Strips any secret-shaped caller correlation headers (`x-request-id`,
 * `x-correlation-id`, `x-causation-id`) before forwarding headers to
 * `IdentityBoundaryPort` while leaving `authorization` and any spoofed
 * identity headers completely untouched for B3 verification.
 */
function stripSecretCorrelationHeaders(headers: HeaderMap): HeaderMap {
  const sanitized = Object.create(null) as Record<string, string | readonly string[] | undefined>
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.trim().toLowerCase()
    if (CORRELATION_HEADER_NAMES.has(lower) && headerValueContainsSecret(value)) {
      continue
    }
    Object.defineProperty(sanitized, name, {
      value,
      enumerable: true,
      writable: false,
      configurable: false,
    })
  }
  return Object.freeze(sanitized)
}

/**
 * Replaces any secret-shaped `request_id` or `correlation_id` with a fresh
 * UUID and drops any secret-shaped `causation_id` so audit redaction never
 * fails closed with an unexpected 500 and secret values are never echoed.
 */
function sanitizeAuditCorrelationContext(correlation: CorrelationContextT): CorrelationContextT {
  const safeRequestId = containsForbiddenAuditSecret(correlation.request_id)
    ? randomUUID()
    : correlation.request_id
  const safeCorrelationId = containsForbiddenAuditSecret(correlation.correlation_id)
    ? randomUUID()
    : correlation.correlation_id
  const safeCausationId =
    correlation.causation_id !== undefined &&
    !containsForbiddenAuditSecret(correlation.causation_id)
      ? correlation.causation_id
      : undefined
  return Object.freeze({
    request_id: safeRequestId,
    correlation_id: safeCorrelationId,
    ...(safeCausationId !== undefined ? { causation_id: safeCausationId } : {}),
  })
}

function hasUnexpectedQueryParameters(rawUrl: string, query: unknown): boolean {
  if (rawUrl.includes('?')) {
    return true
  }
  if (typeof query === 'object' && query !== null && !Array.isArray(query)) {
    return Object.keys(query as Record<string, unknown>).length > 0
  }
  return query !== undefined
}

function isDelegationDenialReason(reasonCode: AuthorizationReasonCodeT): boolean {
  return (
    reasonCode === 'delegation_missing' ||
    reasonCode === 'delegation_denied' ||
    reasonCode === 'autonomous_not_permitted'
  )
}

export type GarageApiAgentProvenanceResolver = (
  identity: AuthenticatedIdentityOutcome,
) => AgentRunProvenanceT | undefined

@Injectable()
export class GarageDoorApiService {
  readonly #identityBoundary: IdentityBoundaryPort
  readonly #authorizationPort: HouseholdAuthorizationPort
  readonly #auditSink: HouseholdAuditSink
  readonly #logger: StructuredLogger
  readonly #garageDoorStateService: GarageDoorStateService | undefined
  readonly #traceRegistry: GarageApiAuditTraceRegistry | undefined
  readonly #auditEventFactory: HouseholdAuditEventFactory
  readonly #clock: () => Date
  readonly #agentProvenanceResolver: GarageApiAgentProvenanceResolver | undefined

  public constructor(
    @Inject(CONTROL_PLANE_TOKENS.identityBoundary) identityBoundary: IdentityBoundaryPort,
    @Inject(CONTROL_PLANE_TOKENS.householdAuthorizationPort)
    authorizationPort: HouseholdAuthorizationPort,
    @Inject(HOUSEHOLD_AUDIT_TOKENS.sink) auditSink: HouseholdAuditSink,
    @Inject(CONTROL_PLANE_TOKENS.logger) logger: StructuredLogger,
    @Optional()
    @Inject(GARAGE_API_TOKENS.garageDoorStateService)
    garageDoorStateService?: GarageDoorStateService,
    @Optional()
    @Inject(GARAGE_API_TOKENS.traceRegistry)
    traceRegistry?: GarageApiAuditTraceRegistry,
    @Optional()
    @Inject(GARAGE_API_TOKENS.auditEventFactory)
    auditEventFactory?: HouseholdAuditEventFactory,
    @Optional()
    @Inject(GARAGE_API_TOKENS.clock)
    clock?: () => Date,
    @Optional()
    @Inject(GARAGE_API_TOKENS.agentProvenanceResolver)
    agentProvenanceResolver?: GarageApiAgentProvenanceResolver,
  ) {
    this.#identityBoundary = identityBoundary
    this.#authorizationPort = authorizationPort
    this.#auditSink = auditSink
    this.#logger = logger.child({ component: 'garage-api' })
    this.#garageDoorStateService = garageDoorStateService
    this.#traceRegistry = traceRegistry
    this.#clock = clock ?? (() => new Date())
    this.#auditEventFactory =
      auditEventFactory ?? new HouseholdAuditEventFactory({ clock: this.#clock })
    this.#agentProvenanceResolver = agentProvenanceResolver
  }

  async #recordAuditOrFailClosed(
    event: HouseholdAuditEventT,
    correlation: CorrelationContextT,
    instance: string,
    onBuffered?: (warning: ResponseWarningT) => void,
  ): Promise<AuditRecordResult> {
    try {
      const result = await this.#auditSink.record(event)
      if (result.status === 'buffered') {
        onBuffered?.(result.responseWarning)
      }
      return result
    } catch (error: unknown) {
      this.#rethrowAuditOutageAs503(error, correlation, instance)
      throw error
    }
  }

  #rethrowAuditOutageAs503(
    error: unknown,
    correlation: CorrelationContextT,
    instance: string,
  ): void {
    if (error instanceof AuditBufferOverflowError || error instanceof AuditSinkUnavailableError) {
      throw new GarageApiProblemException(
        createDegradedRefusalProblem({
          declaredClass: GetGarageDoorState.degradedMode.class,
          unavailableDependency: error.dependency,
          detail:
            'Household audit sink is unavailable and local outage buffer capacity is exhausted; refusing to proceed without durable audit.',
          requestId: correlation.request_id,
          correlationId: correlation.correlation_id,
          instance,
        }),
      )
    }
  }

  #resolveFallbackAuthzAudit(
    trace: HouseholdAuditTrace,
    decision: AuthorizationDecisionT,
    resource: HouseholdResourceRefT,
    correlation: CorrelationContextT,
    instance: string,
    onBuffered: (warning: ResponseWarningT) => void,
  ): Promise<AuditRecordResult> {
    const outcome =
      decision.verdict === 'permit'
        ? 'permitted'
        : decision.verdict === 'deny'
          ? 'denied'
          : 'indeterminate'
    const unavailableDependency =
      decision.verdict === 'permit' ? undefined : decision.unavailable_dependency
    const event = trace.authzDecided({
      boundary: 'policy_decision_point',
      outcome,
      decidingControl: decision.deciding_control,
      reasonCode: decision.reason_code,
      decisionId: decision.decision_id,
      action: GetGarageDoorState.capability,
      resource,
      occurredAt: decision.decided_at,
      ...(decision.policy_model_version !== undefined
        ? { policyModelVersion: decision.policy_model_version }
        : {}),
      ...(unavailableDependency !== undefined ? { unavailableDependency } : {}),
    })
    return this.#recordAuditOrFailClosed(event, correlation, instance, onBuffered)
  }

  public async handleGetGarageDoorState(
    input: HandleGetGarageDoorStateInput,
  ): Promise<HandleGetGarageDoorStateResult> {
    // Use the canonical route template for `ProblemDetails.instance` and authn
    // rejection logs so caller-supplied raw HA entity IDs or secret-shaped path
    // segments are never echoed into HTTP responses or logs.
    const instance = GetGarageDoorState.path

    // -----------------------------------------------------------------------
    // Step A — Correlation + B3 Authentication + Spoofing Protection + Audit
    // -----------------------------------------------------------------------
    const safeHeaders = stripSecretCorrelationHeaders(input.headers)
    const initialCorrelation = sanitizeAuditCorrelationContext(
      resolveCallerCorrelationContext({
        headers: safeHeaders,
        correlationId:
          input.requestContext?.correlationId !== undefined &&
          !containsForbiddenAuditSecret(input.requestContext.correlationId)
            ? input.requestContext.correlationId
            : '',
        ...(input.requestContext?.requestId !== undefined &&
        !containsForbiddenAuditSecret(input.requestContext.requestId)
          ? { requestId: input.requestContext.requestId }
          : {}),
        ...(input.requestContext?.causationId !== undefined &&
        !containsForbiddenAuditSecret(input.requestContext.causationId)
          ? { causationId: input.requestContext.causationId }
          : {}),
        instance,
      }),
    )

    const identityOutcome = await this.#identityBoundary.verifyCallerIdentity({
      headers: safeHeaders,
      ...(input.remoteAddress !== undefined ? { remoteAddress: input.remoteAddress } : {}),
      correlationId: initialCorrelation.correlation_id,
      requestId: initialCorrelation.request_id,
      ...(initialCorrelation.causation_id !== undefined
        ? { causationId: initialCorrelation.causation_id }
        : {}),
      instance,
    })

    if (identityOutcome.outcome === 'unauthenticated') {
      const correlation = sanitizeAuditCorrelationContext(
        identityOutcome.correlation ?? initialCorrelation,
      )
      const unauthenticatedPrincipal = createUnauthenticatedPrincipal('user')

      if (identityOutcome.reasonCode === 'IDENTITY_BOUNDARY_NOT_CONFIGURED') {
        const failedEvent = this.#auditEventFactory.buildAuthnFailed({
          boundary: 'control_plane',
          requestId: correlation.request_id,
          correlationId: correlation.correlation_id,
          ...(correlation.causation_id !== undefined
            ? { causationId: correlation.causation_id }
            : {}),
          principal: unauthenticatedPrincipal,
          reasonCode: 'dependency_unavailable',
          unavailableDependency: IDENTITY_BOUNDARY_DEPENDENCY,
        })
        await this.#recordAuditOrFailClosed(failedEvent, correlation, instance)

        throw new GarageApiProblemException(
          createDegradedRefusalProblem({
            declaredClass: GetGarageDoorState.degradedMode.class,
            decidingControl: 'authentication',
            unavailableDependency: IDENTITY_BOUNDARY_DEPENDENCY,
            detail: 'Identity verification boundary is not configured; failing closed.',
            requestId: correlation.request_id,
            correlationId: correlation.correlation_id,
            instance,
          }),
        )
      }

      const authnReasonCode: AuthorizationReasonCodeT =
        identityOutcome.problemCode === 'authentication.expired'
          ? 'credential_expired'
          : 'authentication_invalid'

      const failedEvent = this.#auditEventFactory.buildAuthnFailed({
        boundary: 'control_plane',
        requestId: correlation.request_id,
        correlationId: correlation.correlation_id,
        ...(correlation.causation_id !== undefined
          ? { causationId: correlation.causation_id }
          : {}),
        principal: unauthenticatedPrincipal,
        reasonCode: authnReasonCode,
      })
      await this.#recordAuditOrFailClosed(failedEvent, correlation, instance)

      const baseProblem =
        identityOutcome.problem ??
        authenticationFailureToProblemDetails(identityOutcome, {
          instance,
          requestId: correlation.request_id,
          correlationId: correlation.correlation_id,
        })
      const sanitizedProblem = {
        ...baseProblem,
        request_id: correlation.request_id,
        correlation_id: correlation.correlation_id,
      }
      throw new GarageApiProblemException(sanitizedProblem)
    }

    const correlation = sanitizeAuditCorrelationContext(
      identityOutcome.correlation ?? initialCorrelation,
    )
    const principal: HouseholdPrincipalT =
      identityOutcome.principal ??
      createHouseholdPrincipal({
        subjectId: identityOutcome.principalSub,
        principalType: identityOutcome.principalType,
        actorAttribution: identityOutcome.actor.kind,
        ...(identityOutcome.actor.kind === 'delegated'
          ? { delegatedActor: identityOutcome.actor.sub }
          : {}),
      })

    const agentProvenance =
      this.#agentProvenanceResolver !== undefined
        ? this.#agentProvenanceResolver(identityOutcome)
        : undefined

    const trace = this.#auditEventFactory.startTrace({
      requestId: correlation.request_id,
      correlationId: correlation.correlation_id,
      ...(correlation.causation_id !== undefined
        ? { initialCausationId: correlation.causation_id }
        : {}),
      principal,
      ...(agentProvenance !== undefined ? { agentProvenance } : {}),
    })

    let auditBufferedWarning: ResponseWarningT | undefined
    const recordBufferedWarning = (warning: ResponseWarningT): void => {
      auditBufferedWarning = warning
    }

    const authnSucceededEvent = trace.authnSucceeded({ boundary: 'control_plane' })
    await this.#recordAuditOrFailClosed(
      authnSucceededEvent,
      correlation,
      instance,
      recordBufferedWarning,
    )

    // -----------------------------------------------------------------------
    // Step B — Contract Input Validation (Fail-Closed, ZERO topology/HA reads)
    // -----------------------------------------------------------------------
    const hasQuery = hasUnexpectedQueryParameters(input.rawUrl, input.query)
    const rawOperationInput: RawOperationInput = {
      params: { doorId: input.rawDoorId },
      ...(hasQuery ? { query: input.query ?? {} } : {}),
      ...(input.body !== undefined ? { body: input.body } : {}),
    }

    const problemCorrelation = {
      requestId: correlation.request_id,
      correlationId: correlation.correlation_id,
      instance,
    } as const

    const inputValidation = validateOperationInput(
      GetGarageDoorState,
      rawOperationInput,
      problemCorrelation,
    )

    const isRawSubstrateId =
      typeof input.rawDoorId === 'string' && RAW_SUBSTRATE_ENTITY_ID_RE.test(input.rawDoorId)

    if (!inputValidation.ok) {
      if (
        isRawSubstrateId &&
        !(inputValidation.problem.field_errors ?? []).some((fe) => fe.path === 'params.doorId')
      ) {
        const combinedFieldErrors: ProblemFieldErrorT[] = [
          ...(inputValidation.problem.field_errors ?? []),
          {
            path: 'params.doorId',
            code: 'invalid_format',
            message:
              'doorId must be a canonical provider-neutral platform resource identifier, not a raw device-substrate entity identifier.',
          },
        ]
        throw new GarageApiProblemException(
          createValidationProblem(
            inputValidation.problem.detail,
            combinedFieldErrors,
            problemCorrelation,
          ),
        )
      }
      throw new GarageApiProblemException(inputValidation.problem)
    }

    if (isRawSubstrateId) {
      throw new GarageApiProblemException(
        createValidationProblem(
          `Request failed contract validation for operation "${GetGarageDoorState.operationId}".`,
          [
            {
              path: 'params.doorId',
              code: 'invalid_format',
              message:
                'doorId must be a canonical provider-neutral platform resource identifier, not a raw device-substrate entity identifier.',
            },
          ],
          problemCorrelation,
        ),
      )
    }

    const doorId: PlatformResourceIdT = inputValidation.value.params.doorId

    // -----------------------------------------------------------------------
    // Step C — Canonical Resource Binding + Authorization BEFORE Sensor Read
    //          (NEVER return 404 or 409 before authorization!)
    // -----------------------------------------------------------------------
    const canonicalLookup: CanonicalGarageDoorLookupResult =
      this.#garageDoorStateService !== undefined
        ? this.#garageDoorStateService.lookupCanonicalGarageDoor(doorId)
        : Object.freeze({ outcome: 'not_found' as const })

    const authzResource: HouseholdResourceRefT =
      canonicalLookup.outcome === 'bound'
        ? canonicalLookup.binding.resource
        : canonicalLookup.outcome === 'ambiguous'
          ? canonicalLookup.resource
          : Object.freeze({
              kind: 'device',
              id: doorId,
              sensitivity: GetGarageDoorState.sensitivity,
              capability_class: GARAGE_DOOR_CAPABILITY_CLASS,
            })

    const authzRequest: AuthorizationDecisionRequestT = {
      contract_id: AUTHORIZATION_DECISION_REQUEST_ID,
      contract_version: AUTHORIZATION_DECISION_REQUEST_VERSION,
      principal,
      action: GetGarageDoorState.capability,
      resource: authzResource,
      correlation: {
        request_id: correlation.request_id,
        correlation_id: correlation.correlation_id,
        ...(trace.currentCausationId !== undefined
          ? { causation_id: trace.currentCausationId }
          : {}),
      },
      requested_at: this.#clock().toISOString(),
    }

    let decision: AuthorizationDecisionT
    let authzAlreadyRecordedOnTrace = false
    try {
      if (this.#traceRegistry !== undefined) {
        const traced = await this.#traceRegistry.runWithTrace(
          trace,
          (result: AuditRecordResult) => {
            if (result.status === 'buffered') {
              recordBufferedWarning(result.responseWarning)
            }
          },
          () => this.#authorizationPort.authorize(authzRequest),
        )
        decision = traced.value
        authzAlreadyRecordedOnTrace = traced.authzRecorded
      } else {
        decision = await this.#authorizationPort.authorize(authzRequest)
      }
    } catch (error: unknown) {
      this.#rethrowAuditOutageAs503(error, correlation, instance)
      throw error
    }

    let authzCausationOverride: string | undefined
    if (!authzAlreadyRecordedOnTrace) {
      if (this.#authorizationPort instanceof FailClosedHouseholdAuthorizationPort) {
        // `FailClosedHouseholdAuthorizationPort` may have emitted its own
        // `household.authz.decided` event directly to `this.#auditSink` when
        // wired without `createGarageApiAuthorizationAuditRecorder`. Locate
        // that emitted event to keep `causation_id` chained cleanly; if absent,
        // emit the fallback decision onto `trace`.
        let recordedAuthzEventId: string | undefined
        try {
          const existingEvents = await this.#auditSink.queryByCorrelationId(
            correlation.correlation_id,
          )
          const matched = existingEvents.find(
            (event) =>
              event.event_type === 'household.authz.decided' &&
              event.decision_id === decision.decision_id &&
              event.request_id === correlation.request_id,
          )
          recordedAuthzEventId = matched?.event_id
        } catch (error: unknown) {
          this.#rethrowAuditOutageAs503(error, correlation, instance)
        }

        if (recordedAuthzEventId !== undefined) {
          authzCausationOverride = recordedAuthzEventId
        } else {
          await this.#resolveFallbackAuthzAudit(
            trace,
            decision,
            authzResource,
            correlation,
            instance,
            recordBufferedWarning,
          )
        }
      } else {
        await this.#resolveFallbackAuthzAudit(
          trace,
          decision,
          authzResource,
          correlation,
          instance,
          recordBufferedWarning,
        )
      }
    }

    if (isHouseholdAuthorizationIndeterminate(decision)) {
      const degradedEvent = trace.degradedRefused({
        boundary: 'control_plane',
        decidingControl: decision.deciding_control,
        reasonCode: decision.reason_code,
        operationId: GetGarageDoorState.operationId,
        action: GetGarageDoorState.capability,
        resource: authzResource,
        outageMode: 'authz_unreachable',
        declaredDegradedClass: GetGarageDoorState.degradedMode.class,
        unavailableDependency: decision.unavailable_dependency,
        ...(authzCausationOverride !== undefined ? { causationId: authzCausationOverride } : {}),
      })
      await this.#recordAuditOrFailClosed(
        degradedEvent,
        correlation,
        instance,
        recordBufferedWarning,
      )

      throw new GarageApiProblemException(
        createDegradedRefusalProblem({
          declaredClass: GetGarageDoorState.degradedMode.class,
          decidingControl: decision.deciding_control,
          unavailableDependency: decision.unavailable_dependency,
          detail: 'Household authorization dependency is unavailable; failing closed.',
          requestId: correlation.request_id,
          correlationId: correlation.correlation_id,
          instance,
        }),
      )
    }

    if (!isHouseholdAuthorizationPermit(decision)) {
      const isDelegationDenial = isDelegationDenialReason(decision.reason_code)
      throw new GarageApiProblemException(
        createDeniedProblem({
          code: isDelegationDenial ? 'authorization.delegation_denied' : 'authorization.denied',
          decidingControl: decision.deciding_control,
          detail: isDelegationDenial
            ? UNIFORM_DELEGATION_DENIED_DETAIL
            : UNIFORM_AUTHZ_DENIED_DETAIL,
          requestId: correlation.request_id,
          correlationId: correlation.correlation_id,
          instance,
        }),
      )
    }

    // Post-permit approval, correlation, temporal, & canonical topology binding
    // verification (STRICTLY BEFORE ANY sensor read!).
    if (
      decision.correlation.request_id !== correlation.request_id ||
      decision.correlation.correlation_id !== correlation.correlation_id
    ) {
      const bindingFailureEvent = trace.bindingFailure({
        boundary: 'action_mediation',
        decisionId: decision.decision_id,
        expectedAction: GetGarageDoorState.capability,
        observedAction: GetGarageDoorState.capability,
        expectedResourceId: doorId,
        observedResourceId: doorId,
        mismatchKind: 'context_digest',
        policyModelVersion: decision.policy_model_version,
      })
      await this.#recordAuditOrFailClosed(
        bindingFailureEvent,
        correlation,
        instance,
        recordBufferedWarning,
      )

      throw new GarageApiProblemException(
        createBindingFailureProblem({
          detail: 'Authorization decision correlation binding verification failed.',
          requestId: correlation.request_id,
          correlationId: correlation.correlation_id,
          instance,
        }),
      )
    }

    if (decision.bound_action !== undefined) {
      const actionMismatch = decision.bound_action.action_type !== GetGarageDoorState.capability
      const resourceMismatch = decision.bound_action.resource_id !== doorId
      if (actionMismatch || resourceMismatch) {
        const bindingFailureEvent = trace.bindingFailure({
          boundary: 'action_mediation',
          decisionId: decision.decision_id,
          expectedAction: GetGarageDoorState.capability,
          observedAction: decision.bound_action.action_type,
          expectedResourceId: doorId,
          observedResourceId: decision.bound_action.resource_id,
          mismatchKind: actionMismatch ? 'action_type' : 'resource_id',
          policyModelVersion: decision.policy_model_version,
        })
        await this.#recordAuditOrFailClosed(
          bindingFailureEvent,
          correlation,
          instance,
          recordBufferedWarning,
        )

        throw new GarageApiProblemException(
          createBindingFailureProblem({
            detail: 'Authorization decision binding verification failed.',
            requestId: correlation.request_id,
            correlationId: correlation.correlation_id,
            instance,
          }),
        )
      }
    }

    const decisionExpiresMs = parseStrictIsoTimestampMs(decision.expires_at)
    if (decisionExpiresMs === undefined || decisionExpiresMs <= this.#clock().getTime()) {
      const bindingFailureEvent = trace.bindingFailure({
        boundary: 'action_mediation',
        decisionId: decision.decision_id,
        expectedAction: GetGarageDoorState.capability,
        observedAction: GetGarageDoorState.capability,
        expectedResourceId: doorId,
        observedResourceId: doorId,
        mismatchKind: 'decision_expired',
        policyModelVersion: decision.policy_model_version,
      })
      await this.#recordAuditOrFailClosed(
        bindingFailureEvent,
        correlation,
        instance,
        recordBufferedWarning,
      )

      throw new GarageApiProblemException(
        createBindingFailureProblem({
          detail: 'Authorization decision expired before household state execution.',
          requestId: correlation.request_id,
          correlationId: correlation.correlation_id,
          instance,
        }),
      )
    }

    if (this.#garageDoorStateService === undefined) {
      const degradedEvent = trace.degradedRefused({
        boundary: 'control_plane',
        decidingControl: 'authorization',
        reasonCode: 'dependency_unavailable',
        operationId: GetGarageDoorState.operationId,
        action: GetGarageDoorState.capability,
        resource: authzResource,
        outageMode: 'vps_down',
        declaredDegradedClass: GetGarageDoorState.degradedMode.class,
        unavailableDependency: HOUSEHOLD_STATE_BOUNDARY_DEPENDENCY,
      })
      await this.#recordAuditOrFailClosed(
        degradedEvent,
        correlation,
        instance,
        recordBufferedWarning,
      )

      throw new GarageApiProblemException(
        createDegradedRefusalProblem({
          declaredClass: GetGarageDoorState.degradedMode.class,
          unavailableDependency: HOUSEHOLD_STATE_BOUNDARY_DEPENDENCY,
          detail: 'Household state boundary is not configured; failing closed.',
          requestId: correlation.request_id,
          correlationId: correlation.correlation_id,
          instance,
        }),
      )
    }

    if (canonicalLookup.outcome === 'ambiguous') {
      const bindingFailureEvent = trace.bindingFailure({
        boundary: 'action_mediation',
        decisionId: decision.decision_id,
        expectedAction: GetGarageDoorState.capability,
        observedAction: GetGarageDoorState.capability,
        expectedResourceId: doorId,
        observedResourceId: doorId,
        mismatchKind: 'resource_id',
        policyModelVersion: decision.policy_model_version,
      })
      await this.#recordAuditOrFailClosed(
        bindingFailureEvent,
        correlation,
        instance,
        recordBufferedWarning,
      )

      throw new GarageApiProblemException(
        createProblemDetails({
          code: 'state.ambiguous',
          title: 'Ambiguous household resource binding',
          detail: UNIFORM_AMBIGUOUS_BINDING_DETAIL,
          requestId: correlation.request_id,
          correlationId: correlation.correlation_id,
          instance,
        }),
      )
    }

    const canonicalBinding =
      canonicalLookup.outcome === 'bound' ? canonicalLookup.binding : undefined

    if (
      canonicalBinding === undefined ||
      canonicalBinding.device.id !== doorId ||
      canonicalBinding.device.capability_class !== GARAGE_DOOR_CAPABILITY_CLASS ||
      !canonicalBinding.boundEntities.every(
        (entity) =>
          entity.device_id === doorId && entity.capability_class === GARAGE_DOOR_CAPABILITY_CLASS,
      )
    ) {
      const bindingFailureEvent = trace.bindingFailure({
        boundary: 'action_mediation',
        decisionId: decision.decision_id,
        expectedAction: GetGarageDoorState.capability,
        observedAction: GetGarageDoorState.capability,
        expectedResourceId: doorId,
        observedResourceId: doorId,
        mismatchKind: 'resource_id',
        policyModelVersion: decision.policy_model_version,
      })
      await this.#recordAuditOrFailClosed(
        bindingFailureEvent,
        correlation,
        instance,
        recordBufferedWarning,
      )

      throw new GarageApiProblemException(
        createProblemDetails({
          code: 'resource.not_found',
          title: 'Household resource not found',
          detail: PUBLIC_RESOURCE_NOT_FOUND_DETAIL,
          requestId: correlation.request_id,
          correlationId: correlation.correlation_id,
          instance,
        }),
      )
    }

    // -----------------------------------------------------------------------
    // Step D — Read Normalized Garage-Door State (STRICTLY After `permit`!)
    // -----------------------------------------------------------------------
    const stateResult = this.#garageDoorStateService.readGarageDoorStateByCanonicalId(doorId, {
      correlation: problemCorrelation,
    })

    if (stateResult.kind !== 'state') {
      const bindingFailureEvent = trace.bindingFailure({
        boundary: 'action_mediation',
        decisionId: decision.decision_id,
        expectedAction: GetGarageDoorState.capability,
        observedAction: GetGarageDoorState.capability,
        expectedResourceId: doorId,
        observedResourceId: doorId,
        mismatchKind: 'resource_id',
        policyModelVersion: decision.policy_model_version,
      })
      await this.#recordAuditOrFailClosed(
        bindingFailureEvent,
        correlation,
        instance,
        recordBufferedWarning,
      )

      throw new GarageApiProblemException(
        createProblemDetails({
          code: 'resource.not_found',
          title: 'Household resource not found',
          detail: PUBLIC_RESOURCE_NOT_FOUND_DETAIL,
          requestId: correlation.request_id,
          correlationId: correlation.correlation_id,
          instance,
        }),
      )
    }

    // -----------------------------------------------------------------------
    // Step E — Emit `household.state.read` + Validate Final v2.0.0 Response
    // -----------------------------------------------------------------------
    const { state } = stateResult
    const stateReadEvent = trace.stateRead({
      boundary: 'control_plane',
      operationId: GetGarageDoorState.operationId,
      resource: state.resource,
      stateOutcome: state.outcome,
      ...(state.outcome === 'known' ? { freshnessStatus: state.freshness.status } : {}),
      decisionId: decision.decision_id,
      decidingControl: decision.deciding_control,
      reasonCode: decision.reason_code,
      ...(state.outcome === 'unavailable'
        ? { unavailableDependency: state.unavailable_dependency }
        : {}),
    })
    await this.#recordAuditOrFailClosed(
      stateReadEvent,
      correlation,
      instance,
      recordBufferedWarning,
    )

    const responseCandidate = buildGarageDoorStateResourceResponse(stateResult, {
      requestId: correlation.request_id,
      correlationId: correlation.correlation_id,
      causationId: stateReadEvent.event_id,
      generatedAt: this.#clock().toISOString(),
      ...(auditBufferedWarning !== undefined ? { extraWarnings: [auditBufferedWarning] } : {}),
    })

    const validatedResponse = validateOperationResponse(
      GetGarageDoorState,
      responseCandidate,
      problemCorrelation,
    )
    if (!validatedResponse.ok) {
      this.#logger.error('control_plane.garage_door.response_validation_failed', {
        operationId: GetGarageDoorState.operationId,
        deviceId: stateResult.provenance.deviceId,
        requestId: correlation.request_id,
        correlationId: correlation.correlation_id,
        fieldErrorCount: validatedResponse.problem.field_errors?.length ?? 0,
      })
      throw new GarageApiProblemException(
        createProblemDetails({
          code: 'internal.unexpected',
          detail: 'Garage door state response failed contract validation.',
          requestId: correlation.request_id,
          correlationId: correlation.correlation_id,
          instance,
        }),
      )
    }

    this.#logger.info('control_plane.garage_door.state_read', {
      operationId: GetGarageDoorState.operationId,
      deviceId: stateResult.provenance.deviceId,
      primaryEntityId: stateResult.provenance.primaryEntityId,
      sourceEntityIds: stateResult.provenance.sourceEntities.map((entity) => entity.entityId),
      stateOutcome: state.outcome,
      ...(state.outcome === 'known'
        ? {
            position: state.value.position,
            freshnessStatus: state.freshness.status,
          }
        : {}),
      decisionId: decision.decision_id,
      auditEventId: stateReadEvent.event_id,
      requestId: correlation.request_id,
      correlationId: correlation.correlation_id,
      auditBuffered: auditBufferedWarning !== undefined,
    })

    return Object.freeze({
      status: 200 as const,
      body: validatedResponse.value,
      correlationId: correlation.correlation_id,
      requestId: correlation.request_id,
      causationId: stateReadEvent.event_id,
    })
  }
}
