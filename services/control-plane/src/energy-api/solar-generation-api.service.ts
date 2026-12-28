/**
 * Governed read-only `GET /v1/energy/solar/{meterId}/state` request pipeline
 * (Assignment 11 Track 3 — Offline Solar Generation Vertical Slice).
 *
 * Strictly enforces the identical fail-closed 5-step pipeline as
 * `GarageDoorApiService`:
 *   Step A — Correlation + B3 authentication + spoofing header rejection + authn audit
 *   Step B — Contract input validation via `@secure-home/api-contracts` (`GetSolarGeneration`)
 *   Step C — Canonical topology lookup + OpenFGA relationship authorization
 *            (`household.energy.solar.read`) STRICTLY BEFORE any telemetry read
 *            and WITHOUT disclosing resource existence to unauthorized callers
 *   Step D — Live read-only solar telemetry read & normalization (strictly after `permit`)
 *   Step E — `household.state.read` audit emission, `audit.buffered` warning propagation,
 *            fail-closed `AuditBufferOverflowError` handling, and response contract validation.
 */
import { randomUUID } from 'node:crypto'
import { Inject, Injectable, Optional } from '@nestjs/common'
import {
  GetSolarGeneration,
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
  type HouseholdPrincipalT,
  type HouseholdResourceRefT,
  type PlatformResourceIdT,
  type ProblemCodeT,
  type ProblemFieldErrorT,
  type ResponseWarningT,
  type SolarGenerationStateResourceResponseT,
} from '@secure-home/contracts'
import {
  createBindingFailureProblem,
  createDegradedRefusalProblem,
  createDeniedProblem,
  createProblemDetails,
  createValidationProblem,
} from '@secure-home/errors'
import { type HouseholdAuditEventT } from '@secure-home/events'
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
import { type GarageApiAuditTraceRegistry } from '../garage-api/tokens.js'
import {
  authenticationFailureToProblemDetails,
  resolveCallerCorrelationContext,
  type HeaderMap,
  type IdentityBoundaryPort,
} from '../identity/index.js'
import { CONTROL_PLANE_TOKENS } from '../tokens.js'
import { PUBLIC_RESOURCE_NOT_FOUND_DETAIL } from '../topology/index.js'
import {
  buildSolarGenerationStateResourceResponse,
  ENERGY_TELEMETRY_CAPABILITY_CLASS,
  type CanonicalSolarMeterLookupResult,
  type SolarGenerationStateService,
} from './solar-generation-state.service.js'
import { ENERGY_API_TOKENS, EnergyApiProblemException } from './tokens.js'

const RAW_SUBSTRATE_ENTITY_ID_RE = /^[a-z][a-z0-9_]*\.[a-z0-9_]+$/

const IDENTITY_BOUNDARY_DEPENDENCY = 'identity-boundary'
const ENERGY_STATE_BOUNDARY_DEPENDENCY = 'energy-telemetry-provider'

const UNIFORM_AUTHZ_DENIED_DETAIL = 'Authorization policy denied the requested household read.'
const UNIFORM_DELEGATION_DENIED_DETAIL = 'Authorization policy denied the delegated household read.'
const UNIFORM_AMBIGUOUS_BINDING_DETAIL =
  'The requested solar meter has an ambiguous primary entity binding and cannot be read safely without explicit disambiguation.'

/**
 * Exhaustive set of RFC 9457 `ProblemDetails` error codes emitted by
 * `SolarGenerationApiService` on HTTP error responses — aligned 1-to-1 with
 * `GetSolarGeneration.errorResponses`.
 */
export const SOLAR_GENERATION_API_RUNTIME_ERROR_CODES: readonly ProblemCodeT[] = Object.freeze([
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

export interface HandleGetSolarGenerationInput {
  readonly rawMeterId: unknown
  readonly rawUrl: string
  readonly query: unknown
  readonly body?: unknown
  readonly headers: HeaderMap
  readonly remoteAddress?: string
  readonly requestContext?: RequestContext
}

export interface HandleGetSolarGenerationResult {
  readonly status: 200
  readonly body: SolarGenerationStateResourceResponseT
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

@Injectable()
export class SolarGenerationApiService {
  readonly #identityBoundary: IdentityBoundaryPort
  readonly #authorizationPort: HouseholdAuthorizationPort
  readonly #auditSink: HouseholdAuditSink
  readonly #logger: StructuredLogger
  readonly #solarGenerationStateService: SolarGenerationStateService | undefined
  readonly #traceRegistry: GarageApiAuditTraceRegistry | undefined
  readonly #auditEventFactory: HouseholdAuditEventFactory
  readonly #clock: () => Date

  public constructor(
    @Inject(CONTROL_PLANE_TOKENS.identityBoundary) identityBoundary: IdentityBoundaryPort,
    @Inject(CONTROL_PLANE_TOKENS.householdAuthorizationPort)
    authorizationPort: HouseholdAuthorizationPort,
    @Inject(HOUSEHOLD_AUDIT_TOKENS.sink) auditSink: HouseholdAuditSink,
    @Inject(CONTROL_PLANE_TOKENS.logger) logger: StructuredLogger,
    @Optional()
    @Inject(ENERGY_API_TOKENS.solarGenerationStateService)
    solarGenerationStateService?: SolarGenerationStateService,
    @Optional()
    @Inject(ENERGY_API_TOKENS.traceRegistry)
    traceRegistry?: GarageApiAuditTraceRegistry,
    @Optional()
    @Inject(ENERGY_API_TOKENS.auditEventFactory)
    auditEventFactory?: HouseholdAuditEventFactory,
    @Optional()
    @Inject(ENERGY_API_TOKENS.clock)
    clock?: () => Date,
  ) {
    this.#identityBoundary = identityBoundary
    this.#authorizationPort = authorizationPort
    this.#auditSink = auditSink
    this.#logger = logger.child({ component: 'energy-api' })
    this.#solarGenerationStateService = solarGenerationStateService
    this.#traceRegistry = traceRegistry
    this.#clock = clock ?? (() => new Date())
    this.#auditEventFactory =
      auditEventFactory ?? new HouseholdAuditEventFactory({ clock: this.#clock })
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
      throw new EnergyApiProblemException(
        createDegradedRefusalProblem({
          declaredClass: GetSolarGeneration.degradedMode.class,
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
      action: GetSolarGeneration.capability,
      resource,
      occurredAt: decision.decided_at,
      ...(decision.policy_model_version !== undefined
        ? { policyModelVersion: decision.policy_model_version }
        : {}),
      ...(unavailableDependency !== undefined ? { unavailableDependency } : {}),
    })
    return this.#recordAuditOrFailClosed(event, correlation, instance, onBuffered)
  }

  public async handleGetSolarGeneration(
    input: HandleGetSolarGenerationInput,
  ): Promise<HandleGetSolarGenerationResult> {
    const instance = GetSolarGeneration.path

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

        throw new EnergyApiProblemException(
          createDegradedRefusalProblem({
            declaredClass: GetSolarGeneration.degradedMode.class,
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
      throw new EnergyApiProblemException({
        ...baseProblem,
        request_id: correlation.request_id,
        correlation_id: correlation.correlation_id,
      })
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

    const trace = this.#auditEventFactory.startTrace({
      requestId: correlation.request_id,
      correlationId: correlation.correlation_id,
      ...(correlation.causation_id !== undefined
        ? { initialCausationId: correlation.causation_id }
        : {}),
      principal,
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
    // Step B — Contract Input Validation (Fail-Closed, ZERO telemetry reads)
    // -----------------------------------------------------------------------
    const hasQuery = hasUnexpectedQueryParameters(input.rawUrl, input.query)
    const rawOperationInput: RawOperationInput = {
      params: { meterId: input.rawMeterId },
      ...(hasQuery ? { query: input.query ?? {} } : {}),
      ...(input.body !== undefined ? { body: input.body } : {}),
    }

    const problemCorrelation = {
      requestId: correlation.request_id,
      correlationId: correlation.correlation_id,
      instance,
    } as const

    const inputValidation = validateOperationInput(
      GetSolarGeneration,
      rawOperationInput,
      problemCorrelation,
    )

    const isRawSubstrateId =
      typeof input.rawMeterId === 'string' && RAW_SUBSTRATE_ENTITY_ID_RE.test(input.rawMeterId)

    if (!inputValidation.ok) {
      if (
        isRawSubstrateId &&
        !(inputValidation.problem.field_errors ?? []).some((fe) => fe.path === 'params.meterId')
      ) {
        const combinedFieldErrors: ProblemFieldErrorT[] = [
          ...(inputValidation.problem.field_errors ?? []),
          {
            path: 'params.meterId',
            code: 'invalid_format',
            message:
              'meterId must be a canonical provider-neutral platform resource identifier, not a raw device-substrate entity identifier.',
          },
        ]
        throw new EnergyApiProblemException(
          createValidationProblem(
            inputValidation.problem.detail,
            combinedFieldErrors,
            problemCorrelation,
          ),
        )
      }
      throw new EnergyApiProblemException(inputValidation.problem)
    }

    if (isRawSubstrateId) {
      throw new EnergyApiProblemException(
        createValidationProblem(
          `Request failed contract validation for operation "${GetSolarGeneration.operationId}".`,
          [
            {
              path: 'params.meterId',
              code: 'invalid_format',
              message:
                'meterId must be a canonical provider-neutral platform resource identifier, not a raw device-substrate entity identifier.',
            },
          ],
          problemCorrelation,
        ),
      )
    }

    const meterId: PlatformResourceIdT = inputValidation.value.params.meterId

    // -----------------------------------------------------------------------
    // Step C — Canonical Topology Lookup + OpenFGA Authorization BEFORE Read
    //          (NEVER return 404/409 or call upstream Gridwise before permit!)
    // -----------------------------------------------------------------------
    const canonicalLookup: CanonicalSolarMeterLookupResult =
      this.#solarGenerationStateService !== undefined
        ? this.#solarGenerationStateService.lookupCanonicalSolarMeter(meterId)
        : Object.freeze({ outcome: 'not_found' as const })

    const authzResource: HouseholdResourceRefT =
      canonicalLookup.outcome === 'bound'
        ? canonicalLookup.binding.resource
        : canonicalLookup.outcome === 'ambiguous'
          ? canonicalLookup.resource
          : Object.freeze({
              kind: 'device',
              id: meterId,
              sensitivity: GetSolarGeneration.sensitivity,
              capability_class: ENERGY_TELEMETRY_CAPABILITY_CLASS,
            })

    const authzRequest: AuthorizationDecisionRequestT = {
      contract_id: AUTHORIZATION_DECISION_REQUEST_ID,
      contract_version: AUTHORIZATION_DECISION_REQUEST_VERSION,
      principal,
      action: GetSolarGeneration.capability,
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
        operationId: GetSolarGeneration.operationId,
        action: GetSolarGeneration.capability,
        resource: authzResource,
        outageMode: 'authz_unreachable',
        declaredDegradedClass: GetSolarGeneration.degradedMode.class,
        unavailableDependency: decision.unavailable_dependency,
        ...(authzCausationOverride !== undefined ? { causationId: authzCausationOverride } : {}),
      })
      await this.#recordAuditOrFailClosed(
        degradedEvent,
        correlation,
        instance,
        recordBufferedWarning,
      )

      throw new EnergyApiProblemException(
        createDegradedRefusalProblem({
          declaredClass: GetSolarGeneration.degradedMode.class,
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
      throw new EnergyApiProblemException(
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

    // Post-permit correlation, bound_action, & temporal binding verification.
    if (
      decision.correlation.request_id !== correlation.request_id ||
      decision.correlation.correlation_id !== correlation.correlation_id
    ) {
      const bindingFailureEvent = trace.bindingFailure({
        boundary: 'action_mediation',
        decisionId: decision.decision_id,
        expectedAction: GetSolarGeneration.capability,
        observedAction: GetSolarGeneration.capability,
        expectedResourceId: meterId,
        observedResourceId: meterId,
        mismatchKind: 'context_digest',
        policyModelVersion: decision.policy_model_version,
      })
      await this.#recordAuditOrFailClosed(
        bindingFailureEvent,
        correlation,
        instance,
        recordBufferedWarning,
      )

      throw new EnergyApiProblemException(
        createBindingFailureProblem({
          detail: 'Authorization decision correlation binding verification failed.',
          requestId: correlation.request_id,
          correlationId: correlation.correlation_id,
          instance,
        }),
      )
    }

    if (decision.bound_action !== undefined) {
      const actionMismatch = decision.bound_action.action_type !== GetSolarGeneration.capability
      const resourceMismatch = decision.bound_action.resource_id !== meterId
      if (actionMismatch || resourceMismatch) {
        const bindingFailureEvent = trace.bindingFailure({
          boundary: 'action_mediation',
          decisionId: decision.decision_id,
          expectedAction: GetSolarGeneration.capability,
          observedAction: decision.bound_action.action_type,
          expectedResourceId: meterId,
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

        throw new EnergyApiProblemException(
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
        expectedAction: GetSolarGeneration.capability,
        observedAction: GetSolarGeneration.capability,
        expectedResourceId: meterId,
        observedResourceId: meterId,
        mismatchKind: 'decision_expired',
        policyModelVersion: decision.policy_model_version,
      })
      await this.#recordAuditOrFailClosed(
        bindingFailureEvent,
        correlation,
        instance,
        recordBufferedWarning,
      )

      throw new EnergyApiProblemException(
        createBindingFailureProblem({
          detail: 'Authorization decision expired before solar telemetry execution.',
          requestId: correlation.request_id,
          correlationId: correlation.correlation_id,
          instance,
        }),
      )
    }

    if (this.#solarGenerationStateService === undefined) {
      const degradedEvent = trace.degradedRefused({
        boundary: 'control_plane',
        decidingControl: 'authorization',
        reasonCode: 'dependency_unavailable',
        operationId: GetSolarGeneration.operationId,
        action: GetSolarGeneration.capability,
        resource: authzResource,
        outageMode: 'vps_down',
        declaredDegradedClass: GetSolarGeneration.degradedMode.class,
        unavailableDependency: ENERGY_STATE_BOUNDARY_DEPENDENCY,
      })
      await this.#recordAuditOrFailClosed(
        degradedEvent,
        correlation,
        instance,
        recordBufferedWarning,
      )

      throw new EnergyApiProblemException(
        createDegradedRefusalProblem({
          declaredClass: GetSolarGeneration.degradedMode.class,
          unavailableDependency: ENERGY_STATE_BOUNDARY_DEPENDENCY,
          detail: 'Energy telemetry boundary is not configured; failing closed.',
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
        expectedAction: GetSolarGeneration.capability,
        observedAction: GetSolarGeneration.capability,
        expectedResourceId: meterId,
        observedResourceId: meterId,
        mismatchKind: 'resource_id',
        policyModelVersion: decision.policy_model_version,
      })
      await this.#recordAuditOrFailClosed(
        bindingFailureEvent,
        correlation,
        instance,
        recordBufferedWarning,
      )

      throw new EnergyApiProblemException(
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
      canonicalBinding.device.id !== meterId ||
      canonicalBinding.device.capability_class !== ENERGY_TELEMETRY_CAPABILITY_CLASS ||
      !canonicalBinding.boundEntities.every(
        (entity) =>
          entity.device_id === meterId &&
          entity.capability_class === ENERGY_TELEMETRY_CAPABILITY_CLASS,
      )
    ) {
      const bindingFailureEvent = trace.bindingFailure({
        boundary: 'action_mediation',
        decisionId: decision.decision_id,
        expectedAction: GetSolarGeneration.capability,
        observedAction: GetSolarGeneration.capability,
        expectedResourceId: meterId,
        observedResourceId: meterId,
        mismatchKind: 'resource_id',
        policyModelVersion: decision.policy_model_version,
      })
      await this.#recordAuditOrFailClosed(
        bindingFailureEvent,
        correlation,
        instance,
        recordBufferedWarning,
      )

      throw new EnergyApiProblemException(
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
    // Step D — Read Normalized Solar Generation (STRICTLY After `permit`!)
    // -----------------------------------------------------------------------
    const stateResult = await this.#solarGenerationStateService.readSolarGenerationByCanonicalId(
      meterId,
      { correlation: problemCorrelation },
    )

    if (stateResult.kind !== 'state') {
      const bindingFailureEvent = trace.bindingFailure({
        boundary: 'action_mediation',
        decisionId: decision.decision_id,
        expectedAction: GetSolarGeneration.capability,
        observedAction: GetSolarGeneration.capability,
        expectedResourceId: meterId,
        observedResourceId: meterId,
        mismatchKind: 'resource_id',
        policyModelVersion: decision.policy_model_version,
      })
      await this.#recordAuditOrFailClosed(
        bindingFailureEvent,
        correlation,
        instance,
        recordBufferedWarning,
      )

      throw new EnergyApiProblemException(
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
    // Step E — Emit `household.state.read` + Validate Final Response Contract
    // -----------------------------------------------------------------------
    const { state } = stateResult
    const stateReadEvent = trace.stateRead({
      boundary: 'control_plane',
      operationId: GetSolarGeneration.operationId,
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

    const responseCandidate = buildSolarGenerationStateResourceResponse(stateResult, {
      requestId: correlation.request_id,
      correlationId: correlation.correlation_id,
      causationId: stateReadEvent.event_id,
      generatedAt: this.#clock().toISOString(),
      ...(auditBufferedWarning !== undefined ? { extraWarnings: [auditBufferedWarning] } : {}),
    })

    const validatedResponse = validateOperationResponse(
      GetSolarGeneration,
      responseCandidate,
      problemCorrelation,
    )
    if (!validatedResponse.ok) {
      this.#logger.error('control_plane.energy_solar.response_validation_failed', {
        operationId: GetSolarGeneration.operationId,
        deviceId: stateResult.provenance.deviceId,
        requestId: correlation.request_id,
        correlationId: correlation.correlation_id,
        fieldErrorCount: validatedResponse.problem.field_errors?.length ?? 0,
      })
      throw new EnergyApiProblemException(
        createProblemDetails({
          code: 'internal.unexpected',
          detail: 'Solar generation state response failed contract validation.',
          requestId: correlation.request_id,
          correlationId: correlation.correlation_id,
          instance,
        }),
      )
    }

    this.#logger.info('control_plane.energy_solar.state_read', {
      operationId: GetSolarGeneration.operationId,
      deviceId: stateResult.provenance.deviceId,
      primaryEntityId: stateResult.provenance.primaryEntityId,
      stateOutcome: state.outcome,
      ...(state.outcome === 'known'
        ? {
            generationW: state.value.generation_w,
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
