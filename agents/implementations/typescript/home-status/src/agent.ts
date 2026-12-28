/**
 * Offline deterministic read-only household home-status agent (`HomeStatusAgent`
 * / `createHomeStatusAgent`) — GitHub Issue #37, Assignment 9 Track 4 +
 * Assignment 11 Track 3 (Solar Generation Vertical Slice).
 *
 * Execution pipeline (strictly fail-closed, ZERO LLM, ZERO guessing):
 *   1. Validate `TrustedAgentRunContext` and `ExecutionProfile` grant
 *      (`v1.0.0`: `garage.getDoorState` only; `v1.1.0`: `garage.getDoorState` +
 *      `energy.getSolarGeneration`; `R0`, read-only, `principal.sub === 'agent:home-status'`,
 *      `actor_required === true`, valid human `delegatedActorSub`, matching
 *      `profileDigest`) BEFORE touching the SDK.
 *   2. Deterministically parse intent & target resource:
 *      - Refuse raw substrate entity IDs, actuation requests (garage + battery/solar),
 *        and out-of-scope capabilities (locks, cameras, load, circuits, utility bills)
 *        with `kind: 'refused_ungranted'` and ZERO SDK calls.
 *      - Refuse solar queries under `v1.0.0` (garage-only) with
 *        `kind: 'refused_ungranted'` (`profile_tool_not_granted`) and ZERO SDK calls.
 *      - Refuse to guess on multi-door/multi-meter ambiguity with
 *        `kind: 'clarification_needed'` and ZERO SDK calls.
 *   3. Invoke strictly `sdk.getGarageDoorState({ doorId }, context)` or
 *      `sdk.getSolarGeneration({ meterId }, context)` carrying governed
 *      correlation IDs and local `runAttribution`.
 *   4. Render deterministic, state-grounded, zero-leak wording and structured
 *      `HomeStatusRunEvidence` across all outcomes.
 */
import { type AgentSdkCallContext, type HouseholdAgentSdk } from '@secure-home/agent-sdk'
import {
  HomeStatusAgentConfigurationError,
  resolveHomeStatusIntent,
  validateDoorCatalog,
  validateSolarMeterCatalog,
} from './intent.js'
import {
  HOME_STATUS_PROFILE_NAME,
  HOME_STATUS_PROFILE_VERSION,
  HOME_STATUS_REQUIRED_CAPABILITY,
  HOME_STATUS_REQUIRED_TOOL,
  HOME_STATUS_SOLAR_TOOL,
  validateTrustedAgentRunContext,
} from './profile.js'
import {
  type HomeStatusAgentOptions,
  type HomeStatusAgentResult,
  type HomeStatusAskOptions,
  type HomeStatusDoorCatalogEntry,
  type HomeStatusSolarMeterCatalogEntry,
  type TrustedAgentRunContext,
} from './types.js'
import {
  buildClarificationNeededResult,
  buildProfileDeniedResult,
  buildRefusedUngrantedResult,
  buildSolarClarificationNeededResult,
  mapSdkResultToHomeStatusResult,
  mapSolarSdkResultToHomeStatusResult,
} from './wording.js'

function validateSdkSurface(sdk: unknown): HouseholdAgentSdk {
  if (typeof sdk !== 'object' || sdk === null) {
    throw new HomeStatusAgentConfigurationError(
      'HomeStatusAgent requires a valid HouseholdAgentSdk instance.',
    )
  }
  const candidate = sdk as Partial<HouseholdAgentSdk>
  if (typeof candidate.getGarageDoorState !== 'function') {
    throw new HomeStatusAgentConfigurationError(
      'HomeStatusAgent sdk must expose getGarageDoorState.',
    )
  }
  const capabilities = candidate.capabilities
  if (
    capabilities === undefined ||
    !Array.isArray(capabilities.allowlistedToolNames) ||
    !capabilities.allowlistedToolNames.includes(HOME_STATUS_REQUIRED_TOOL) ||
    !Array.isArray(capabilities.capabilities) ||
    !capabilities.capabilities.includes(HOME_STATUS_REQUIRED_CAPABILITY)
  ) {
    throw new HomeStatusAgentConfigurationError(
      'HomeStatusAgent sdk capability catalog must declare garage.getDoorState / household.garage.read.',
    )
  }
  return candidate as HouseholdAgentSdk
}

/**
 * Offline deterministic read-only household home-status agent.
 *
 * Holds ZERO Home Assistant, Gridwise, OpenFGA, database, NestJS, Fastify, LLM,
 * or control-plane dependencies — reaches household state strictly through
 * `@secure-home/agent-sdk`.
 */
export class HomeStatusAgent {
  public readonly profileName: typeof HOME_STATUS_PROFILE_NAME = HOME_STATUS_PROFILE_NAME
  public readonly profileVersion: typeof HOME_STATUS_PROFILE_VERSION = HOME_STATUS_PROFILE_VERSION
  public readonly doorCatalog: readonly HomeStatusDoorCatalogEntry[]
  public readonly solarMeterCatalog: readonly HomeStatusSolarMeterCatalogEntry[]

  readonly #sdk: HouseholdAgentSdk

  public constructor(options: HomeStatusAgentOptions) {
    if (typeof options !== 'object' || options === null) {
      throw new HomeStatusAgentConfigurationError('HomeStatusAgent options must be an object.')
    }
    this.#sdk = validateSdkSurface(options.sdk)
    this.doorCatalog = validateDoorCatalog(options.doorCatalog)
    this.solarMeterCatalog = validateSolarMeterCatalog(options.solarMeterCatalog)
    Object.freeze(this)
  }

  public async ask(
    question: string,
    runContext: TrustedAgentRunContext,
    options?: HomeStatusAskOptions,
  ): Promise<HomeStatusAgentResult> {
    // Gate 1 — Fail-closed execution profile & trusted run context verification
    // BEFORE any intent dispatch or SDK call.
    const validatedRun = validateTrustedAgentRunContext(runContext)
    if (!validatedRun.ok) {
      return buildProfileDeniedResult(validatedRun.reasons, validatedRun.evidence)
    }

    const trustedRun = validatedRun.value

    // Gate 2 — Pure deterministic natural-language intent & target resolution
    // (ZERO LLM, ZERO guessing, ZERO SDK calls on refusal or clarification).
    const intent = resolveHomeStatusIntent(question, this.doorCatalog, this.solarMeterCatalog)
    if (intent.kind === 'refused_ungranted') {
      return buildRefusedUngrantedResult(intent.refusalReason, trustedRun)
    }
    if (intent.kind === 'clarification_needed') {
      return buildClarificationNeededResult(intent.reason, intent.candidateDoors, trustedRun)
    }

    const callContext: AgentSdkCallContext = Object.freeze({
      correlationId: trustedRun.correlationId,
      ...(trustedRun.requestId !== undefined ? { requestId: trustedRun.requestId } : {}),
      ...(trustedRun.causationId !== undefined ? { causationId: trustedRun.causationId } : {}),
      runAttribution: Object.freeze({
        runId: trustedRun.runId,
        profileId: trustedRun.profile.identity.name,
        profileVersion: trustedRun.profile.identity.version,
      }),
      ...(options?.signal !== undefined ? { signal: options.signal } : {}),
      ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    })

    if (intent.kind === 'query_solar') {
      // Enforce per-profile tool grant: v1.0.0 (garage-only) refuses solar with ZERO SDK calls!
      if (!trustedRun.grantedTools.includes(HOME_STATUS_SOLAR_TOOL)) {
        return buildRefusedUngrantedResult('profile_tool_not_granted', trustedRun)
      }
      if (intent.clarificationReason !== undefined && intent.candidateMeters !== undefined) {
        return buildSolarClarificationNeededResult(
          intent.clarificationReason,
          intent.candidateMeters,
          trustedRun,
        )
      }
      if (intent.meter === undefined) {
        return buildRefusedUngrantedResult('out_of_scope_capability', trustedRun)
      }
      if (typeof this.#sdk.getSolarGeneration !== 'function') {
        return buildRefusedUngrantedResult('out_of_scope_capability', trustedRun)
      }

      const solarSdkResult = await this.#sdk.getSolarGeneration(
        Object.freeze({ meterId: intent.meter.meterId }),
        callContext,
      )
      return mapSolarSdkResultToHomeStatusResult(solarSdkResult, intent.meter, trustedRun)
    }

    // Gate 3 — Narrow read-only SDK invocation strictly for the resolved
    // canonical garage door ID.
    const sdkResult = await this.#sdk.getGarageDoorState(
      Object.freeze({ doorId: intent.door.doorId }),
      callContext,
    )

    // Gate 4 — Deterministic state-grounded response wording & evidence join.
    return mapSdkResultToHomeStatusResult(sdkResult, intent.door, intent.polarity, trustedRun)
  }
}

/** Factory creating a frozen deterministic `HomeStatusAgent` instance. */
export function createHomeStatusAgent(options: HomeStatusAgentOptions): HomeStatusAgent {
  return new HomeStatusAgent(options)
}
