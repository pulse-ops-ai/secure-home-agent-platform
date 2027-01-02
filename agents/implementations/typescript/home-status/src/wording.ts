/**
 * Pure deterministic, state-grounded, non-hallucinating response wording and
 * audit-evidence builder for `@secure-home/agent-home-status` (Issue #37).
 *
 * Truth invariant: `confirmedClosed: true` is emitted STRICTLY AND ONLY when
 * `sdkResult.kind === 'ok'`, `outcome === 'known'`, `position === 'closed'`,
 * and `freshness.status === 'fresh'`.
 */
import {
  type GetGarageDoorStateResult,
  type GetSolarGenerationResult,
} from '@secure-home/agent-sdk'
import { type PlatformResourceIdT, type ResponseWarningT } from '@secure-home/contracts'
import {
  isAuthorizationDeniedProblem,
  isBindingFailureProblem,
  isDegradedProblem,
} from '@secure-home/errors'
import { containsRawSubstrateEntityId } from './intent.js'
import { type ValidatedTrustedAgentRunContext } from './profile.js'
import {
  type HomeStatusAgentResult,
  type HomeStatusAnswerKind,
  type HomeStatusClarificationCandidate,
  type HomeStatusDoorCatalogEntry,
  type HomeStatusQuestionPolarity,
  type HomeStatusRefusalReason,
  type HomeStatusResolvedDoor,
  type HomeStatusResolvedSolarMeter,
  type HomeStatusRunEvidence,
  type HomeStatusSolarMeterCatalogEntry,
} from './types.js'

const EMPTY_WARNINGS: readonly ResponseWarningT[] = Object.freeze([])
const EMPTY_ENTITY_IDS: readonly PlatformResourceIdT[] = Object.freeze([])

function buildEvidence(
  runContext: ValidatedTrustedAgentRunContext,
  options: {
    readonly outcomeKind: HomeStatusAnswerKind
    readonly correlationId?: string
    readonly requestId?: string
    readonly causationId?: string
    readonly authorizedResourceId?: PlatformResourceIdT
    readonly canonicalSourceEntityIds?: readonly PlatformResourceIdT[]
  },
): HomeStatusRunEvidence {
  return Object.freeze({
    runId: runContext.runId,
    profileName: runContext.profile.identity.name,
    profileVersion: runContext.profile.identity.version,
    profileDigest: runContext.profileDigest,
    principalSub: runContext.profile.principal.sub,
    delegatedActorSub: runContext.delegatedActorSub,
    correlationId: options.correlationId ?? runContext.correlationId,
    requestId: options.requestId ?? runContext.requestId,
    causationId: options.causationId ?? runContext.causationId,
    authorizedResourceId: options.authorizedResourceId,
    canonicalSourceEntityIds: Object.freeze([
      ...(options.canonicalSourceEntityIds ?? EMPTY_ENTITY_IDS),
    ]),
    outcomeKind: options.outcomeKind,
  })
}

function appendAuditBufferedNotice(message: string, warnings: readonly ResponseWarningT[]): string {
  if (warnings.some((warning) => warning.code === 'audit.buffered')) {
    return `${message} [Warning: audit.buffered — household audit logging is currently buffered locally.]`
  }
  return message
}

export function buildProfileDeniedResult(
  denialReasons: readonly string[],
  evidence: HomeStatusRunEvidence,
): HomeStatusAgentResult {
  return Object.freeze({
    kind: 'profile_denied' as const,
    confirmedClosed: false as const,
    denialReasons: Object.freeze([...denialReasons]),
    message:
      'Refused by execution profile enforcement: the active run context does not satisfy the required read-only R0 garage-status profile grant.',
    warnings: EMPTY_WARNINGS,
    evidence,
  })
}

export function buildRefusedUngrantedResult(
  refusalReason: HomeStatusRefusalReason,
  runContext: ValidatedTrustedAgentRunContext,
): HomeStatusAgentResult {
  let message: string
  switch (refusalReason) {
    case 'actuation_not_granted':
      message =
        'Refused: this read-only home-status agent does not have actuation capability and cannot open, close, unlock, disarm, export or discharge batteries, change backup reserve, or modify household devices.'
      break
    case 'raw_substrate_identifier':
      message =
        'Refused: raw device-substrate entity identifiers are not accepted; ask using configured household names only.'
      break
    case 'out_of_scope_capability':
      message =
        'Refused: this read-only home-status agent does not have access to locks, cameras, alarms, presence, history, household load, battery controls, circuit history, or utility billing data.'
      break
    case 'profile_tool_not_granted':
      message = `Refused: active execution profile (${runContext.profile.identity.name}@${runContext.profile.identity.version}) does not grant energy.getSolarGeneration; solar generation queries require profile v1.1.0.`
      break
    case 'out_of_scope_intent':
      message =
        'Refused: this deterministic home-status agent only answers read-only garage door status and solar generation questions.'
      break
    case 'invalid_question':
      message =
        'Refused: question must be a non-empty plain-text household status query within length limits.'
      break
  }

  return Object.freeze({
    kind: 'refused_ungranted' as const,
    confirmedClosed: false as const,
    refusalReason,
    message,
    warnings: EMPTY_WARNINGS,
    evidence: buildEvidence(runContext, { outcomeKind: 'refused_ungranted' }),
  })
}

export function buildClarificationNeededResult(
  reason: 'multiple_doors_configured' | 'multiple_doors_matched' | 'unmatched_qualifier',
  candidateDoors: readonly HomeStatusClarificationCandidate[],
  runContext: ValidatedTrustedAgentRunContext,
): HomeStatusAgentResult {
  const doorList = candidateDoors.map((candidate) => candidate.displayName).join(', ')
  let message: string
  switch (reason) {
    case 'multiple_doors_configured':
      message = `Clarification needed: multiple garage doors are configured (${doorList}). Please specify which door you want to check.`
      break
    case 'multiple_doors_matched':
      message = `Clarification needed: your question matched multiple garage doors (${doorList}). Please specify one door at a time.`
      break
    case 'unmatched_qualifier':
      message = `Clarification needed: I could not match that door qualifier without guessing. Configured garage door: ${doorList}.`
      break
  }

  return Object.freeze({
    kind: 'clarification_needed' as const,
    confirmedClosed: false as const,
    candidateDoors: Object.freeze([...candidateDoors]),
    message,
    warnings: EMPTY_WARNINGS,
    evidence: buildEvidence(runContext, { outcomeKind: 'clarification_needed' }),
  })
}

/**
 * Deterministically maps an exhaustive `GetGarageDoorStateResult` from
 * `@secure-home/agent-sdk` into a non-collapsed, zero-leak
 * `HomeStatusAgentResult`.
 */
export function buildSolarClarificationNeededResult(
  reason: 'multiple_meters_configured' | 'multiple_meters_matched' | 'unmatched_qualifier',
  candidateMeters: readonly HomeStatusResolvedSolarMeter[],
  runContext: ValidatedTrustedAgentRunContext,
): HomeStatusAgentResult {
  const meterList = candidateMeters.map((candidate) => candidate.displayName).join(', ')
  const message =
    reason === 'unmatched_qualifier'
      ? `Clarification needed: I could not match that solar meter identifier without guessing. Configured solar meter: ${meterList || 'none'}.`
      : `Clarification needed: multiple solar meters are configured (${meterList}). Please specify which solar meter you want to check.`

  return Object.freeze({
    kind: 'clarification_needed' as const,
    confirmedClosed: false as const,
    candidateDoors: Object.freeze([]),
    candidateSolarMeters: Object.freeze([...candidateMeters]),
    message,
    warnings: EMPTY_WARNINGS,
    evidence: buildEvidence(runContext, { outcomeKind: 'clarification_needed' }),
  })
}

/**
 * Deterministic locale-independent number formatter for watts (`4250` -> `"4,250"`).
 */
function formatWatts(value: number): string {
  const rounded = Math.round(value * 100) / 100
  const [intPart = '0', fracPart] = String(rounded).split('.')
  const withCommas = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return fracPart !== undefined ? `${withCommas}.${fracPart}` : withCommas
}

function formatKilowatts(value: number): string {
  const rounded = Math.round(value * 1000) / 1000
  return String(Object.is(rounded, -0) ? 0 : rounded)
}

/**
 * Deterministically maps an exhaustive `GetSolarGenerationResult` from
 * `@secure-home/agent-sdk` into a non-collapsed, zero-leak
 * `HomeStatusAgentResult` that NEVER fabricates `0 W` on unknown or
 * unavailable telemetry.
 */
export function mapSolarSdkResultToHomeStatusResult(
  sdkResult: GetSolarGenerationResult,
  meter: HomeStatusSolarMeterCatalogEntry,
  runContext: ValidatedTrustedAgentRunContext,
): HomeStatusAgentResult {
  const resolvedSolarMeter: HomeStatusResolvedSolarMeter = Object.freeze({
    meterId: meter.meterId,
    displayName: meter.displayName,
  })
  const meterName = meter.displayName

  const correlationOptions = {
    correlationId: sdkResult.correlation.correlationId,
    requestId: sdkResult.correlation.requestId,
    ...(sdkResult.correlation.causationId !== undefined
      ? { causationId: sdkResult.correlation.causationId }
      : {}),
  }

  switch (sdkResult.kind) {
    case 'ok': {
      const warnings = Object.freeze([...sdkResult.warnings])
      const authorizedResourceId = sdkResult.outcome.resource.id
      const canonicalSourceEntityIds = meter.canonicalEntityIds ?? EMPTY_ENTITY_IDS
      const outcome = sdkResult.outcome

      if (outcome.outcome === 'known') {
        const generationW = outcome.value.generation_w
        const generationKw = outcome.value.generation_kw
        const rawReadingW = outcome.value.raw_reading_w
        const observedAt = outcome.freshness.observed_at
        const freshnessStatus: string = outcome.freshness.status

        if (freshnessStatus !== 'fresh') {
          const message = appendAuditBufferedNotice(
            `Cannot confirm current solar generation for ${meterName} as fresh: the last known reading was ${formatWatts(generationW)} W (${formatKilowatts(generationKw)} kW) (observed at ${observedAt}), which is stale and exceeds the freshness window.`,
            warnings,
          )
          return Object.freeze({
            kind: 'solar_stale' as const,
            confirmedClosed: false as const,
            lastKnownGenerationW: generationW,
            lastKnownGenerationKw: generationKw,
            rawReadingW,
            observedAt,
            message,
            warnings,
            resolvedSolarMeter,
            sdkResult,
            evidence: buildEvidence(runContext, {
              ...correlationOptions,
              authorizedResourceId,
              canonicalSourceEntityIds,
              outcomeKind: 'solar_stale',
            }),
          })
        }

        const baseMessage =
          generationW === 0
            ? rawReadingW < 0
              ? `Your ${meterName} is currently generating 0 W (0 kW) (confirmed zero fresh reading; inverter standby draw ${String(rawReadingW)} W, observed at ${observedAt}).`
              : `Your ${meterName} is currently generating 0 W (0 kW) (confirmed zero fresh reading observed at ${observedAt}).`
            : `Your ${meterName} is currently generating ${formatWatts(generationW)} W (${formatKilowatts(generationKw)} kW) (fresh reading observed at ${observedAt}).`

        return Object.freeze({
          kind: 'solar_fresh' as const,
          confirmedClosed: false as const,
          generationW,
          generationKw,
          rawReadingW,
          observedAt,
          message: appendAuditBufferedNotice(baseMessage, warnings),
          warnings,
          resolvedSolarMeter,
          sdkResult,
          evidence: buildEvidence(runContext, {
            ...correlationOptions,
            authorizedResourceId,
            canonicalSourceEntityIds,
            outcomeKind: 'solar_fresh',
          }),
        })
      }

      if (outcome.outcome === 'unknown') {
        const lastKnownNote =
          outcome.last_known_observed_at !== undefined
            ? ` Last prior observation was at ${outcome.last_known_observed_at}, which cannot confirm current output.`
            : ''
        const message = appendAuditBufferedNotice(
          `Cannot report current solar generation for ${meterName}: telemetry state is unknown (${outcome.reason_code}); refusing to report 0 W.${lastKnownNote}`,
          warnings,
        )
        return Object.freeze({
          kind: 'solar_unknown' as const,
          confirmedClosed: false as const,
          reasonCode: outcome.reason_code,
          ...(outcome.last_known_observed_at !== undefined
            ? { lastKnownObservedAt: outcome.last_known_observed_at }
            : {}),
          message,
          warnings,
          resolvedSolarMeter,
          sdkResult,
          evidence: buildEvidence(runContext, {
            ...correlationOptions,
            authorizedResourceId,
            canonicalSourceEntityIds,
            outcomeKind: 'solar_unknown',
          }),
        })
      }

      if (outcome.outcome === 'unavailable') {
        const lastKnownNote =
          outcome.last_known_observed_at !== undefined
            ? ` Last prior observation was at ${outcome.last_known_observed_at}, which cannot confirm current output.`
            : ''
        const message = appendAuditBufferedNotice(
          `Cannot report current solar generation for ${meterName}: solar telemetry is currently unavailable (dependency: ${outcome.unavailable_dependency}, reason: ${outcome.reason_code}); refusing to report 0 W.${lastKnownNote}`,
          warnings,
        )
        return Object.freeze({
          kind: 'solar_unavailable' as const,
          confirmedClosed: false as const,
          unavailableDependency: outcome.unavailable_dependency,
          reasonCode: outcome.reason_code,
          ...(outcome.last_known_observed_at !== undefined
            ? { lastKnownObservedAt: outcome.last_known_observed_at }
            : {}),
          message,
          warnings,
          resolvedSolarMeter,
          sdkResult,
          evidence: buildEvidence(runContext, {
            ...correlationOptions,
            authorizedResourceId,
            canonicalSourceEntityIds,
            outcomeKind: 'solar_unavailable',
          }),
        })
      }

      // outcome.outcome === 'ambiguous'
      const message = appendAuditBufferedNotice(
        `Cannot report current solar generation for ${meterName}: conflicting solar telemetry readings were detected (${outcome.reason_code}); refusing to guess or report 0 W.`,
        warnings,
      )
      return Object.freeze({
        kind: 'solar_ambiguous' as const,
        confirmedClosed: false as const,
        contradictionSource: 'conflicting_sensors' as const,
        reasonCode: outcome.reason_code,
        message,
        warnings,
        resolvedSolarMeter,
        sdkResult,
        evidence: buildEvidence(runContext, {
          ...correlationOptions,
          authorizedResourceId,
          canonicalSourceEntityIds,
          outcomeKind: 'solar_ambiguous',
        }),
      })
    }

    case 'ambiguous_topology': {
      return Object.freeze({
        kind: 'solar_ambiguous' as const,
        confirmedClosed: false as const,
        contradictionSource: 'ambiguous_topology' as const,
        message: `Cannot report current solar generation for ${meterName}: the solar meter has an ambiguous topology binding and I will not guess.`,
        warnings: EMPTY_WARNINGS,
        resolvedSolarMeter,
        sdkResult,
        evidence: buildEvidence(runContext, {
          ...correlationOptions,
          outcomeKind: 'solar_ambiguous',
        }),
      })
    }

    case 'unauthenticated': {
      const decidingControl = sdkResult.problem.deciding_control ?? 'authentication'
      return Object.freeze({
        kind: 'unauthorized' as const,
        confirmedClosed: false as const,
        status: 401 as const,
        problemCode: sdkResult.code,
        decidingControl,
        message: `Unable to check ${meterName}: caller authentication failed (${sdkResult.code}).`,
        warnings: EMPTY_WARNINGS,
        resolvedSolarMeter,
        sdkResult,
        evidence: buildEvidence(runContext, {
          ...correlationOptions,
          outcomeKind: 'unauthorized',
        }),
      })
    }

    case 'denied': {
      const decidingControl = sdkResult.problem.deciding_control ?? 'authorization'
      const message = isBindingFailureProblem(sdkResult.problem)
        ? `Unable to check ${meterName}: authorization binding verification failed (${sdkResult.code}).`
        : sdkResult.code === 'authorization.delegation_denied'
          ? `Unable to check ${meterName}: delegated access was denied by household authorization policy (${sdkResult.code}).`
          : isAuthorizationDeniedProblem(sdkResult.problem)
            ? `Unable to check ${meterName}: access was denied by household authorization policy (${sdkResult.code}).`
            : `Unable to check ${meterName}: access was denied (${sdkResult.code}).`
      return Object.freeze({
        kind: 'unauthorized' as const,
        confirmedClosed: false as const,
        status: 403 as const,
        problemCode: sdkResult.code,
        decidingControl,
        message,
        warnings: EMPTY_WARNINGS,
        resolvedSolarMeter,
        sdkResult,
        evidence: buildEvidence(runContext, {
          ...correlationOptions,
          outcomeKind: 'unauthorized',
        }),
      })
    }

    case 'not_found': {
      return Object.freeze({
        kind: 'solar_unavailable' as const,
        confirmedClosed: false as const,
        unavailableDependency: 'household-topology',
        reasonCode: 'resource_not_found' as const,
        message: `Cannot report current solar generation for ${meterName}: the configured solar meter resource is currently unavailable or not mapped on the control plane; refusing to report 0 W.`,
        warnings: EMPTY_WARNINGS,
        resolvedSolarMeter,
        sdkResult,
        evidence: buildEvidence(runContext, {
          ...correlationOptions,
          outcomeKind: 'solar_unavailable',
        }),
      })
    }

    case 'degraded_unavailable': {
      const degradedPrefix = isDegradedProblem(sdkResult.problem)
        ? 'the control plane is operating in a degraded fail-closed state'
        : 'a required dependency is unavailable'
      return Object.freeze({
        kind: 'degraded' as const,
        confirmedClosed: false as const,
        degradedSource: 'dependency_unavailable' as const,
        status: 503 as const,
        problemCode: sdkResult.code,
        unavailableDependency: sdkResult.unavailableDependency,
        message: `Unable to check ${meterName}: ${degradedPrefix} (unavailable dependency: ${sdkResult.unavailableDependency}, code: ${sdkResult.code}).`,
        warnings: EMPTY_WARNINGS,
        resolvedSolarMeter,
        sdkResult,
        evidence: buildEvidence(runContext, {
          ...correlationOptions,
          outcomeKind: 'degraded',
        }),
      })
    }

    case 'transport_error': {
      return Object.freeze({
        kind: 'degraded' as const,
        confirmedClosed: false as const,
        degradedSource: 'transport_error' as const,
        ...(sdkResult.status !== undefined ? { status: sdkResult.status } : {}),
        transportReason: sdkResult.reason,
        message: `Unable to check ${meterName}: the control-plane read failed in a degraded state (${sdkResult.reason}).`,
        warnings: EMPTY_WARNINGS,
        resolvedSolarMeter,
        sdkResult,
        evidence: buildEvidence(runContext, {
          ...correlationOptions,
          outcomeKind: 'degraded',
        }),
      })
    }

    case 'invalid_input': {
      const sourceDetail =
        sdkResult.source === 'client'
          ? 'the agent SDK rejected the solar generation query contract locally before dispatch'
          : 'the control plane rejected the solar generation query contract'
      return Object.freeze({
        kind: 'degraded' as const,
        confirmedClosed: false as const,
        degradedSource: 'contract_mismatch' as const,
        status: 400 as const,
        problemCode: sdkResult.code,
        message: `Unable to check ${meterName}: ${sourceDetail} (${sdkResult.code}).`,
        warnings: EMPTY_WARNINGS,
        resolvedSolarMeter,
        sdkResult,
        evidence: buildEvidence(runContext, {
          ...correlationOptions,
          outcomeKind: 'degraded',
        }),
      })
    }
  }
}

export function mapSdkResultToHomeStatusResult(
  sdkResult: GetGarageDoorStateResult,
  door: HomeStatusDoorCatalogEntry,
  polarity: HomeStatusQuestionPolarity,
  runContext: ValidatedTrustedAgentRunContext,
): HomeStatusAgentResult {
  const resolvedDoor: HomeStatusResolvedDoor = Object.freeze({
    doorId: door.doorId,
    displayName: door.displayName,
  })
  const doorName = door.displayName

  const correlationOptions = {
    correlationId: sdkResult.correlation.correlationId,
    requestId: sdkResult.correlation.requestId,
    ...(sdkResult.correlation.causationId !== undefined
      ? { causationId: sdkResult.correlation.causationId }
      : {}),
  }

  switch (sdkResult.kind) {
    case 'ok': {
      const warnings = Object.freeze([...sdkResult.warnings])
      const authorizedResourceId = sdkResult.outcome.resource.id
      const canonicalSourceEntityIds = door.canonicalEntityIds ?? EMPTY_ENTITY_IDS
      const outcome = sdkResult.outcome

      if (outcome.outcome === 'known') {
        const position = outcome.value.position
        const observedAt = outcome.freshness.observed_at
        const freshnessStatus: string = outcome.freshness.status

        if (freshnessStatus !== 'fresh') {
          const message = appendAuditBufferedNotice(
            `Cannot confirm current state of the ${doorName} as fresh: the last known reading was ${position} (observed at ${observedAt}), which is stale and exceeds the freshness window.`,
            warnings,
          )
          return Object.freeze({
            kind: 'stale' as const,
            confirmedClosed: false as const,
            lastKnownPosition: position,
            observedAt,
            message,
            warnings,
            resolvedDoor,
            sdkResult,
            evidence: buildEvidence(runContext, {
              ...correlationOptions,
              authorizedResourceId,
              canonicalSourceEntityIds,
              outcomeKind: 'stale',
            }),
          })
        }

        // Fresh known reading (freshnessStatus === 'fresh' verified explicitly):
        switch (position) {
          case 'closed': {
            if (freshnessStatus !== 'fresh') {
              throw new Error('Invariant violation: confirmedClosed requires fresh state.')
            }
            const baseMessage =
              polarity === 'closed_check'
                ? `Yes, the ${doorName} is closed (fresh reading observed at ${observedAt}).`
                : polarity === 'open_check'
                  ? `No, the ${doorName} is closed (not open; fresh reading observed at ${observedAt}).`
                  : `The ${doorName} is closed (fresh reading observed at ${observedAt}).`
            return Object.freeze({
              kind: 'fresh_closed' as const,
              confirmedClosed: true as const,
              position: 'closed' as const,
              questionPolarity: polarity,
              observedAt,
              message: appendAuditBufferedNotice(baseMessage, warnings),
              warnings,
              resolvedDoor,
              sdkResult,
              evidence: buildEvidence(runContext, {
                ...correlationOptions,
                authorizedResourceId,
                canonicalSourceEntityIds,
                outcomeKind: 'fresh_closed',
              }),
            })
          }
          case 'open': {
            const baseMessage =
              polarity === 'closed_check'
                ? `No, the ${doorName} is open (fresh reading observed at ${observedAt}).`
                : polarity === 'open_check'
                  ? `Yes, the ${doorName} is open (fresh reading observed at ${observedAt}).`
                  : `The ${doorName} is open (fresh reading observed at ${observedAt}).`
            return Object.freeze({
              kind: 'fresh_open' as const,
              confirmedClosed: false as const,
              position: 'open' as const,
              questionPolarity: polarity,
              observedAt,
              message: appendAuditBufferedNotice(baseMessage, warnings),
              warnings,
              resolvedDoor,
              sdkResult,
              evidence: buildEvidence(runContext, {
                ...correlationOptions,
                authorizedResourceId,
                canonicalSourceEntityIds,
                outcomeKind: 'fresh_open',
              }),
            })
          }
          case 'opening': {
            const prefix = polarity === 'closed_check' ? 'No, the ' : 'The '
            const baseMessage = `${prefix}${doorName} is currently opening (not closed; fresh reading observed at ${observedAt}).`
            return Object.freeze({
              kind: 'opening' as const,
              confirmedClosed: false as const,
              position: 'opening' as const,
              questionPolarity: polarity,
              observedAt,
              message: appendAuditBufferedNotice(baseMessage, warnings),
              warnings,
              resolvedDoor,
              sdkResult,
              evidence: buildEvidence(runContext, {
                ...correlationOptions,
                authorizedResourceId,
                canonicalSourceEntityIds,
                outcomeKind: 'opening',
              }),
            })
          }
          case 'closing': {
            const prefix = polarity === 'closed_check' ? 'No, the ' : 'The '
            const baseMessage = `${prefix}${doorName} is currently closing (not yet confirmed closed; fresh reading observed at ${observedAt}).`
            return Object.freeze({
              kind: 'closing' as const,
              confirmedClosed: false as const,
              position: 'closing' as const,
              questionPolarity: polarity,
              observedAt,
              message: appendAuditBufferedNotice(baseMessage, warnings),
              warnings,
              resolvedDoor,
              sdkResult,
              evidence: buildEvidence(runContext, {
                ...correlationOptions,
                authorizedResourceId,
                canonicalSourceEntityIds,
                outcomeKind: 'closing',
              }),
            })
          }
          case 'stopped_or_partial': {
            const prefix = polarity === 'closed_check' ? 'No, the ' : 'The '
            const baseMessage = `${prefix}${doorName} is stopped or partially open (not closed; fresh reading observed at ${observedAt}).`
            return Object.freeze({
              kind: 'stopped_or_partial' as const,
              confirmedClosed: false as const,
              position: 'stopped_or_partial' as const,
              questionPolarity: polarity,
              observedAt,
              message: appendAuditBufferedNotice(baseMessage, warnings),
              warnings,
              resolvedDoor,
              sdkResult,
              evidence: buildEvidence(runContext, {
                ...correlationOptions,
                authorizedResourceId,
                canonicalSourceEntityIds,
                outcomeKind: 'stopped_or_partial',
              }),
            })
          }
        }
      }

      if (outcome.outcome === 'unknown') {
        const lastKnownNote =
          outcome.last_known_observed_at !== undefined
            ? ` Last prior observation was at ${outcome.last_known_observed_at}, which cannot confirm current state.`
            : ''
        const message = appendAuditBufferedNotice(
          `Cannot confirm whether the ${doorName} is closed: its current state is unknown (${outcome.reason_code}).${lastKnownNote}`,
          warnings,
        )
        return Object.freeze({
          kind: 'unknown' as const,
          confirmedClosed: false as const,
          reasonCode: outcome.reason_code,
          ...(outcome.last_known_observed_at !== undefined
            ? { lastKnownObservedAt: outcome.last_known_observed_at }
            : {}),
          message,
          warnings,
          resolvedDoor,
          sdkResult,
          evidence: buildEvidence(runContext, {
            ...correlationOptions,
            authorizedResourceId,
            canonicalSourceEntityIds,
            outcomeKind: 'unknown',
          }),
        })
      }

      if (outcome.outcome === 'unavailable') {
        const lastKnownNote =
          outcome.last_known_observed_at !== undefined
            ? ` Last prior observation was at ${outcome.last_known_observed_at}, which cannot confirm current state.`
            : ''
        const message = appendAuditBufferedNotice(
          `Cannot confirm whether the ${doorName} is closed: its state is currently unavailable (dependency: ${outcome.unavailable_dependency}, reason: ${outcome.reason_code}).${lastKnownNote}`,
          warnings,
        )
        return Object.freeze({
          kind: 'unavailable' as const,
          confirmedClosed: false as const,
          unavailableDependency: outcome.unavailable_dependency,
          reasonCode: outcome.reason_code,
          ...(outcome.last_known_observed_at !== undefined
            ? { lastKnownObservedAt: outcome.last_known_observed_at }
            : {}),
          message,
          warnings,
          resolvedDoor,
          sdkResult,
          evidence: buildEvidence(runContext, {
            ...correlationOptions,
            authorizedResourceId,
            canonicalSourceEntityIds,
            outcomeKind: 'unavailable',
          }),
        })
      }

      // outcome.outcome === 'ambiguous'
      const candidates = Object.freeze([...outcome.candidate_states])
      const message = appendAuditBufferedNotice(
        `Cannot confirm whether the ${doorName} is closed: sensors reported conflicting readings (${candidates.join(', ')}; reason: ${outcome.reason_code}) and I will not pick a side.`,
        warnings,
      )
      return Object.freeze({
        kind: 'contradictory' as const,
        confirmedClosed: false as const,
        contradictionSource: 'conflicting_sensors' as const,
        reasonCode: outcome.reason_code,
        candidateStates: candidates,
        message,
        warnings,
        resolvedDoor,
        sdkResult,
        evidence: buildEvidence(runContext, {
          ...correlationOptions,
          authorizedResourceId,
          canonicalSourceEntityIds,
          outcomeKind: 'contradictory',
        }),
      })
    }

    case 'ambiguous_topology': {
      return Object.freeze({
        kind: 'contradictory' as const,
        confirmedClosed: false as const,
        contradictionSource: 'ambiguous_topology' as const,
        message: `Cannot confirm whether the ${doorName} is closed: the door has an ambiguous topology binding with conflicting primary sources and I will not pick a side.`,
        warnings: EMPTY_WARNINGS,
        resolvedDoor,
        sdkResult,
        evidence: buildEvidence(runContext, {
          ...correlationOptions,
          outcomeKind: 'contradictory',
        }),
      })
    }

    case 'unauthenticated': {
      const decidingControl = sdkResult.problem.deciding_control ?? 'authentication'
      return Object.freeze({
        kind: 'unauthorized' as const,
        confirmedClosed: false as const,
        status: 401 as const,
        problemCode: sdkResult.code,
        decidingControl,
        message: `Unable to check the ${doorName}: caller authentication failed (${sdkResult.code}).`,
        warnings: EMPTY_WARNINGS,
        resolvedDoor,
        sdkResult,
        evidence: buildEvidence(runContext, {
          ...correlationOptions,
          outcomeKind: 'unauthorized',
        }),
      })
    }

    case 'denied': {
      const decidingControl = sdkResult.problem.deciding_control ?? 'authorization'
      const message = isBindingFailureProblem(sdkResult.problem)
        ? `Unable to check the ${doorName}: authorization binding verification failed (${sdkResult.code}).`
        : sdkResult.code === 'authorization.delegation_denied'
          ? `Unable to check the ${doorName}: delegated access was denied by household authorization policy (${sdkResult.code}).`
          : isAuthorizationDeniedProblem(sdkResult.problem)
            ? `Unable to check the ${doorName}: access was denied by household authorization policy (${sdkResult.code}).`
            : `Unable to check the ${doorName}: access was denied (${sdkResult.code}).`
      return Object.freeze({
        kind: 'unauthorized' as const,
        confirmedClosed: false as const,
        status: 403 as const,
        problemCode: sdkResult.code,
        decidingControl,
        message,
        warnings: EMPTY_WARNINGS,
        resolvedDoor,
        sdkResult,
        evidence: buildEvidence(runContext, {
          ...correlationOptions,
          outcomeKind: 'unauthorized',
        }),
      })
    }

    case 'not_found': {
      return Object.freeze({
        kind: 'unavailable' as const,
        confirmedClosed: false as const,
        unavailableDependency: 'household-topology',
        reasonCode: 'resource_not_found' as const,
        message: `Cannot confirm whether the ${doorName} is closed: the configured door resource is currently unavailable or not mapped on the control plane.`,
        warnings: EMPTY_WARNINGS,
        resolvedDoor,
        sdkResult,
        evidence: buildEvidence(runContext, {
          ...correlationOptions,
          outcomeKind: 'unavailable',
        }),
      })
    }

    case 'degraded_unavailable': {
      const degradedPrefix = isDegradedProblem(sdkResult.problem)
        ? 'the control plane is operating in a degraded fail-closed state'
        : 'a required dependency is unavailable'
      return Object.freeze({
        kind: 'degraded' as const,
        confirmedClosed: false as const,
        degradedSource: 'dependency_unavailable' as const,
        status: 503 as const,
        problemCode: sdkResult.code,
        unavailableDependency: sdkResult.unavailableDependency,
        message: `Unable to check the ${doorName}: ${degradedPrefix} (unavailable dependency: ${sdkResult.unavailableDependency}, code: ${sdkResult.code}).`,
        warnings: EMPTY_WARNINGS,
        resolvedDoor,
        sdkResult,
        evidence: buildEvidence(runContext, {
          ...correlationOptions,
          outcomeKind: 'degraded',
        }),
      })
    }

    case 'transport_error': {
      return Object.freeze({
        kind: 'degraded' as const,
        confirmedClosed: false as const,
        degradedSource: 'transport_error' as const,
        ...(sdkResult.status !== undefined ? { status: sdkResult.status } : {}),
        transportReason: sdkResult.reason,
        message: `Unable to check the ${doorName}: the control-plane read failed in a degraded state (${sdkResult.reason}).`,
        warnings: EMPTY_WARNINGS,
        resolvedDoor,
        sdkResult,
        evidence: buildEvidence(runContext, {
          ...correlationOptions,
          outcomeKind: 'degraded',
        }),
      })
    }

    case 'invalid_input': {
      const sourceDetail =
        sdkResult.source === 'client'
          ? 'the agent SDK rejected the garage door query contract locally before dispatch'
          : 'the control plane rejected the garage door query contract'
      return Object.freeze({
        kind: 'degraded' as const,
        confirmedClosed: false as const,
        degradedSource: 'contract_mismatch' as const,
        status: 400 as const,
        problemCode: sdkResult.code,
        message: `Unable to check the ${doorName}: ${sourceDetail} (${sdkResult.code}).`,
        warnings: EMPTY_WARNINGS,
        resolvedDoor,
        sdkResult,
        evidence: buildEvidence(runContext, {
          ...correlationOptions,
          outcomeKind: 'degraded',
        }),
      })
    }
  }
}

function formatSpokenChoiceList(names: readonly string[]): string {
  const safeNames = names.filter(
    (name) => name.trim().length > 0 && !containsRawSubstrateEntityId(name),
  )
  if (safeNames.length === 0) {
    return ''
  }
  if (safeNames.length === 1) {
    return safeNames[0] ?? ''
  }
  if (safeNames.length === 2) {
    return `${safeNames[0] ?? ''} or ${safeNames[1] ?? ''}`
  }
  const head = safeNames.slice(0, -1).join(', ')
  const tail = safeNames[safeNames.length - 1] ?? ''
  return `${head}, or ${tail}`
}

function safeSpokenDisplayName(name: string, fallback: string): string {
  const trimmed = name.trim()
  if (trimmed.length === 0 || containsRawSubstrateEntityId(trimmed)) {
    return fallback
  }
  return trimmed
}

function appendSpokenAuditBufferedNotice(
  sentence: string,
  warnings: readonly ResponseWarningT[],
): string {
  if (warnings.some((warning) => warning.code === 'audit.buffered')) {
    return `${sentence} Audit logging is currently buffered locally.`
  }
  return sentence
}

/**
 * Renders concise, natural, leak-free spoken English text suitable for
 * downstream local TTS (such as Wyoming Piper) across every
 * `HomeStatusAgentResult` outcome. This helper performs pure deterministic
 * text formatting only — it performs no audio synthesis.
 *
 * Truth & privacy invariants:
 * - Confirms closed STRICTLY AND ONLY when `result.kind === 'fresh_closed'`.
 * - Open, opening, closing, and stopped/partial states explicitly name the
 *   actual state and NEVER claim closed.
 * - Stale, unknown, unavailable, and contradictory states explicitly refuse to
 *   confirm closed.
 * - Clarification names display names only (NEVER raw HA entity IDs or
 *   internal canonical identifiers).
 * - Unauthorized, degraded, and refused outcomes return concise safe refusals
 *   with ZERO internal entity IDs, credentials, or raw error dumps.
 */
export function renderSpokenHomeStatusResponse(result: HomeStatusAgentResult): string {
  switch (result.kind) {
    case 'fresh_closed': {
      const doorName = safeSpokenDisplayName(result.resolvedDoor.displayName, 'garage door')
      const sentence =
        result.questionPolarity === 'closed_check'
          ? `Yes, the ${doorName} is closed.`
          : result.questionPolarity === 'open_check'
            ? `No, the ${doorName} is closed.`
            : `The ${doorName} is closed.`
      return appendSpokenAuditBufferedNotice(sentence, result.warnings)
    }
    case 'fresh_open': {
      const doorName = safeSpokenDisplayName(result.resolvedDoor.displayName, 'garage door')
      const sentence =
        result.questionPolarity === 'closed_check'
          ? `No, the ${doorName} is open.`
          : result.questionPolarity === 'open_check'
            ? `Yes, the ${doorName} is open.`
            : `The ${doorName} is open.`
      return appendSpokenAuditBufferedNotice(sentence, result.warnings)
    }
    case 'opening': {
      const doorName = safeSpokenDisplayName(result.resolvedDoor.displayName, 'garage door')
      const prefix = result.questionPolarity === 'closed_check' ? 'No, the ' : 'The '
      return appendSpokenAuditBufferedNotice(
        `${prefix}${doorName} is currently opening and is not closed.`,
        result.warnings,
      )
    }
    case 'closing': {
      const doorName = safeSpokenDisplayName(result.resolvedDoor.displayName, 'garage door')
      const prefix = result.questionPolarity === 'closed_check' ? 'No, the ' : 'The '
      return appendSpokenAuditBufferedNotice(
        `${prefix}${doorName} is currently closing and is not yet confirmed closed.`,
        result.warnings,
      )
    }
    case 'stopped_or_partial': {
      const doorName = safeSpokenDisplayName(result.resolvedDoor.displayName, 'garage door')
      const prefix = result.questionPolarity === 'closed_check' ? 'No, the ' : 'The '
      return appendSpokenAuditBufferedNotice(
        `${prefix}${doorName} is stopped or partially open and is not closed.`,
        result.warnings,
      )
    }
    case 'stale': {
      const doorName = safeSpokenDisplayName(result.resolvedDoor.displayName, 'garage door')
      return appendSpokenAuditBufferedNotice(
        `I cannot confirm whether the ${doorName} is closed because the last reading is stale.`,
        result.warnings,
      )
    }
    case 'unknown': {
      const doorName = safeSpokenDisplayName(result.resolvedDoor.displayName, 'garage door')
      return appendSpokenAuditBufferedNotice(
        `I cannot confirm whether the ${doorName} is closed because its current state is unknown.`,
        result.warnings,
      )
    }
    case 'unavailable': {
      const doorName = safeSpokenDisplayName(result.resolvedDoor.displayName, 'garage door')
      return appendSpokenAuditBufferedNotice(
        `I cannot confirm whether the ${doorName} is closed because its state is currently unavailable.`,
        result.warnings,
      )
    }
    case 'contradictory': {
      const doorName = safeSpokenDisplayName(result.resolvedDoor.displayName, 'garage door')
      return appendSpokenAuditBufferedNotice(
        `I cannot confirm whether the ${doorName} is closed because the sensors reported conflicting readings.`,
        result.warnings,
      )
    }
    case 'solar_fresh': {
      const meterName = safeSpokenDisplayName(result.resolvedSolarMeter.displayName, 'solar array')
      return appendSpokenAuditBufferedNotice(
        `Your ${meterName} is currently generating ${formatWatts(result.generationW)} watts.`,
        result.warnings,
      )
    }
    case 'solar_stale': {
      const meterName = safeSpokenDisplayName(result.resolvedSolarMeter.displayName, 'solar array')
      return appendSpokenAuditBufferedNotice(
        `I cannot confirm current solar generation for ${meterName} because the last reading is stale.`,
        result.warnings,
      )
    }
    case 'solar_unknown': {
      const meterName = safeSpokenDisplayName(result.resolvedSolarMeter.displayName, 'solar array')
      return appendSpokenAuditBufferedNotice(
        `I cannot report current solar generation for ${meterName} because solar telemetry is unknown.`,
        result.warnings,
      )
    }
    case 'solar_unavailable': {
      const meterName = safeSpokenDisplayName(result.resolvedSolarMeter.displayName, 'solar array')
      return appendSpokenAuditBufferedNotice(
        `I cannot report current solar generation for ${meterName} because solar telemetry is currently unavailable.`,
        result.warnings,
      )
    }
    case 'solar_ambiguous': {
      const meterName = safeSpokenDisplayName(result.resolvedSolarMeter.displayName, 'solar array')
      return appendSpokenAuditBufferedNotice(
        `I cannot report current solar generation for ${meterName} because solar sensors reported conflicting readings.`,
        result.warnings,
      )
    }
    case 'clarification_needed': {
      if (result.candidateDoors.length === 1) {
        const doorList = formatSpokenChoiceList(result.candidateDoors.map((d) => d.displayName))
        if (doorList.length > 0) {
          return `I am not sure which garage door you mean. The configured garage door is ${doorList}.`
        }
      }
      if (result.candidateDoors.length > 1) {
        const doorList = formatSpokenChoiceList(result.candidateDoors.map((d) => d.displayName))
        if (doorList.length > 0) {
          return `Which garage door would you like me to check: ${doorList}?`
        }
      }
      const candidateMeters = result.candidateSolarMeters ?? []
      if (candidateMeters.length === 1) {
        const meterList = formatSpokenChoiceList(candidateMeters.map((m) => m.displayName))
        if (meterList.length > 0) {
          return `I am not sure which solar meter you mean. The configured solar meter is ${meterList}.`
        }
      }
      if (candidateMeters.length > 1) {
        const meterList = formatSpokenChoiceList(candidateMeters.map((m) => m.displayName))
        if (meterList.length > 0) {
          return `Which solar meter would you like me to check: ${meterList}?`
        }
      }
      return 'Could you clarify which household device you want me to check?'
    }
    case 'unauthorized': {
      if (result.status === 401) {
        return 'I cannot check that because your identity could not be verified.'
      }
      return 'I am not permitted to check that for this caller.'
    }
    case 'degraded': {
      if (result.unavailableDependency === 'policy-decision-point') {
        return 'I cannot check that right now because household authorization is unavailable.'
      }
      return 'I cannot check that right now because a required home service is temporarily unavailable.'
    }
    case 'refused_ungranted': {
      switch (result.refusalReason) {
        case 'actuation_not_granted':
          return 'I cannot open, close, or change household devices. I can only check read-only status.'
        case 'raw_substrate_identifier':
          return 'I cannot accept internal device identifiers. Please ask using the household name instead.'
        case 'out_of_scope_capability':
          return 'I do not have access to that device or capability.'
        case 'profile_tool_not_granted':
          return 'That status check is not enabled for this agent profile.'
        case 'out_of_scope_intent':
          return 'I can only check read-only garage door status and solar generation.'
        case 'invalid_question':
          return 'I could not understand that request. Please ask a plain-text status question.'
      }
    }
    case 'profile_denied': {
      return 'I cannot handle this request because the agent execution profile check failed.'
    }
  }
}
