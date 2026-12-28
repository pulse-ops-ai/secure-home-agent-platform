/**
 * Interactive local text session controller for `@secure-home/web`
 * (GitHub Issue #38, Assignment 9 Track 5).
 *
 * Architectural boundaries:
 * - Pure client application (Workspace Layer 99 -> Layers 5 & 4 ONLY).
 * - Holds ZERO `@secure-home/control-plane`, Home Assistant, OpenFGA, database,
 *   Next.js, or direct `@secure-home/contracts` dependencies.
 * - Never answers household questions locally, never bypasses authorization,
 *   and never exposes bearer credentials or raw device-substrate entity IDs.
 * - Every household question flows through `HomeStatusAgent` (`R0` v1.0.0) ->
 *   `@secure-home/agent-sdk` (`FetchAgentSdkTransport` by default) -> real
 *   loopback HTTP `GET /v1/garage/doors/{doorId}/state`.
 */
import {
  computeExecutionProfileDigest,
  createHomeStatusAgent,
  HOME_STATUS_PRINCIPAL_SUB,
  HOME_STATUS_PROFILE_NAME,
  HOME_STATUS_PROFILE_V1_1_VERSION,
  HOME_STATUS_PROFILE_VERSION,
  loadHomeStatusExecutionProfileByVersion,
  type HomeStatusAgent,
  type HomeStatusAgentResult,
  type HomeStatusDoorCatalogEntry,
  type HomeStatusRunEvidence,
  type HomeStatusSolarMeterCatalogEntry,
  type HomeStatusSupportedProfileVersion,
  type TrustedAgentRunContext,
} from '@secure-home/agent-home-status'
import {
  createFetchAgentSdkTransport,
  createHouseholdAgentSdk,
  type AgentSdkTokenProvider,
  type AgentSdkTransport,
  type HouseholdAgentSdk,
} from '@secure-home/agent-sdk'

export const HOME_STATUS_AGENT_ID = 'home-status' as const

export type InteractiveSessionMode =
  'delegated_homeowner' | 'delegated_unauthorized_neighbor' | 'autonomous_undelegated_agent'

export interface InteractiveAgentDescriptor {
  readonly id: string
  readonly displayName: string
  readonly profileName: string
  readonly profileVersion: string
  readonly routingClass: 'R0'
  readonly principalSub: string
  readonly description: string
}

export const HOME_STATUS_AGENT_DESCRIPTOR: InteractiveAgentDescriptor = Object.freeze({
  id: HOME_STATUS_AGENT_ID,
  displayName: 'Home Status Agent',
  profileName: HOME_STATUS_PROFILE_NAME,
  profileVersion: HOME_STATUS_PROFILE_VERSION,
  routingClass: 'R0' as const,
  principalSub: HOME_STATUS_PRINCIPAL_SUB,
  description:
    'Deterministic zero-LLM read-only garage door status agent governed by R0 execution profile v1.0.0.',
})

export const AVAILABLE_INTERACTIVE_AGENTS: readonly InteractiveAgentDescriptor[] = Object.freeze([
  HOME_STATUS_AGENT_DESCRIPTOR,
])

export interface InteractiveScenarioDescriptor {
  readonly id: string
  readonly number?: number
  readonly title: string
  readonly description: string
  readonly primary: boolean
  readonly aliases: readonly string[]
}

/**
 * Canonical catalog of all 9 required synthetic offline household scenarios
 * plus selectable sub-state variants for thorough local exploration.
 */
export const INTERACTIVE_SCENARIO_CATALOG: readonly InteractiveScenarioDescriptor[] = Object.freeze(
  [
    Object.freeze({
      id: 'closed',
      number: 1,
      title: 'Garage closed (fresh)',
      description: 'Main Garage Door closed with matching contact sensor and fresh observation.',
      primary: true,
      aliases: Object.freeze(['fresh-closed', 'closed-fresh']),
    }),
    Object.freeze({
      id: 'open',
      number: 2,
      title: 'Garage open (fresh)',
      description: 'Main Garage Door open with matching contact sensor and fresh observation.',
      primary: true,
      aliases: Object.freeze(['fresh-open', 'open-fresh']),
    }),
    Object.freeze({
      id: 'moving',
      number: 3,
      title: 'Garage moving or partially open',
      description:
        'Main Garage Door actively opening (see also variants: opening, closing, partial).',
      primary: true,
      aliases: Object.freeze(['in-motion']),
    }),
    Object.freeze({
      id: 'contradictory',
      number: 4,
      title: 'Contradictory sensors',
      description:
        'Cover reports closed while companion contact sensor reports open (ambiguous; see also missing-sensor).',
      primary: true,
      aliases: Object.freeze(['ambiguous', 'conflict']),
    }),
    Object.freeze({
      id: 'stale',
      number: 5,
      title: 'Stale reading',
      description:
        'Main Garage Door last observed closed 15 minutes ago, exceeding the 60s freshness budget.',
      primary: true,
      aliases: Object.freeze(['stale-closed']),
    }),
    Object.freeze({
      id: 'ha-disconnected',
      number: 6,
      title: 'Home Assistant disconnected',
      description:
        'Read-only Home Assistant substrate adapter is disconnected (unavailable / dependency_unreachable).',
      primary: true,
      aliases: Object.freeze(['disconnected', 'ha-offline']),
    }),
    Object.freeze({
      id: 'authz-denied',
      number: 7,
      title: 'Authorization denied',
      description:
        'Session delegated to unauthorized caller (user:neighbor) — control plane enforces HTTP 403 with zero sensor reads.',
      primary: true,
      aliases: Object.freeze(['denied', 'unauthorized']),
    }),
    Object.freeze({
      id: 'authz-unavailable',
      number: 8,
      title: 'Authorization unavailable',
      description:
        'OpenFGA policy decision point injected into unavailable fault mode — fail-closed HTTP 503 with zero sensor reads.',
      primary: true,
      aliases: Object.freeze(['pdp-unavailable', 'authz-outage']),
    }),
    Object.freeze({
      id: 'multi-door',
      number: 9,
      title: 'Multiple garage doors',
      description:
        'Left Garage Door fresh closed and Right Garage Door fresh open — unqualified prompts ask for clarification without guessing.',
      primary: true,
      aliases: Object.freeze(['multi', 'two-doors']),
    }),
    Object.freeze({
      id: 'opening',
      title: 'Garage opening (variant of moving)',
      description: 'Main Garage Door actively opening (fresh transitional reading).',
      primary: false,
      aliases: Object.freeze([]),
    }),
    Object.freeze({
      id: 'closing',
      title: 'Garage closing (variant of moving)',
      description:
        'Main Garage Door actively closing (fresh transitional reading — not yet confirmed closed).',
      primary: false,
      aliases: Object.freeze([]),
    }),
    Object.freeze({
      id: 'partial',
      title: 'Garage stopped or partially open (variant of moving)',
      description: 'Main Garage Door stopped at 45% open (stopped_or_partial).',
      primary: false,
      aliases: Object.freeze(['stopped', 'stopped-or-partial']),
    }),
    Object.freeze({
      id: 'missing-sensor',
      title: 'Missing companion sensor (variant of contradictory)',
      description:
        'Companion contact sensor missing from substrate (unknown / sensor_indeterminate).',
      primary: false,
      aliases: Object.freeze(['unknown', 'missing-contact']),
    }),
    Object.freeze({
      id: 'authz-undelegated',
      title: 'Undelegated autonomous agent (variant of authz-denied)',
      description:
        'Autonomous undelegated agent bearer token rejected by OpenFGA with HTTP 403 and zero sensor reads.',
      primary: false,
      aliases: Object.freeze(['undelegated']),
    }),
    Object.freeze({
      id: 'audit-buffered',
      title: 'Audit primary outage buffered locally',
      description:
        'Main Garage Door fresh closed while primary audit sink is unreachable (surfaces audit.buffered warning).',
      primary: false,
      aliases: Object.freeze(['buffered-audit']),
    }),
    Object.freeze({
      id: 'solar-generating',
      title: 'Solar generating (fresh 4,250 W)',
      description: 'Main Solar Array generating 4,250 W (4.25 kW) with fresh observation.',
      primary: false,
      aliases: Object.freeze(['solar-fresh', 'solar']),
    }),
    Object.freeze({
      id: 'solar-zero',
      title: 'Solar confirmed zero (nighttime 0 W)',
      description: 'Main Solar Array confirmed at 0 W (0 kW) with fresh nighttime observation.',
      primary: false,
      aliases: Object.freeze(['solar-night', 'solar-standby']),
    }),
    Object.freeze({
      id: 'solar-missing',
      title: 'Solar telemetry missing or null',
      description:
        'Energy telemetry provider returns null/missing solar_w (unknown; never fabricated as 0 W).',
      primary: false,
      aliases: Object.freeze(['solar-null', 'solar-unknown']),
    }),
    Object.freeze({
      id: 'solar-stale',
      title: 'Solar reading stale',
      description:
        'Main Solar Array last observed 3,100 W 15 minutes ago (known + stale + freshness.stale).',
      primary: false,
      aliases: Object.freeze(['solar-old']),
    }),
    Object.freeze({
      id: 'solar-future-skew',
      title: 'Solar future timestamp skew',
      description:
        'Solar observation timestamp skewed 30 seconds into the future (unknown; never fresh).',
      primary: false,
      aliases: Object.freeze(['solar-skew']),
    }),
    Object.freeze({
      id: 'solar-unavailable',
      title: 'Solar telemetry provider unavailable',
      description:
        'Energy telemetry provider returning HTTP 500 TelemetryUnavailable (unavailable; never 0 W).',
      primary: false,
      aliases: Object.freeze(['solar-offline', 'solar-500']),
    }),
    Object.freeze({
      id: 'solar-authz-denied',
      title: 'Solar authorization denied',
      description:
        'Session delegated to unauthorized caller (user:neighbor) — control plane enforces HTTP 403 with zero upstream telemetry reads.',
      primary: false,
      aliases: Object.freeze(['solar-denied']),
    }),
    Object.freeze({
      id: 'solar-malformed',
      title: 'Solar malformed upstream response',
      description: 'Energy telemetry provider returning malformed JSON (unavailable; never 0 W).',
      primary: false,
      aliases: Object.freeze(['solar-bad-json']),
    }),
  ],
)

/**
 * Resolves a user-supplied scenario ID or alias to its canonical scenario ID,
 * or returns `undefined` if unrecognized.
 */
export function resolveInteractiveScenarioId(
  rawInput: string,
  catalog: readonly InteractiveScenarioDescriptor[] = INTERACTIVE_SCENARIO_CATALOG,
): string | undefined {
  const normalized = rawInput.trim().toLowerCase()
  if (normalized.length === 0) {
    return undefined
  }
  for (const entry of catalog) {
    if (entry.id === normalized || entry.aliases.includes(normalized)) {
      return entry.id
    }
  }
  return undefined
}

/**
 * Sanitized current scenario snapshot returned by an injected
 * `ScenarioController`. Contains strictly canonical door catalog metadata and
 * actor posture — NEVER tokens, secrets, or raw substrate entity IDs.
 */
export interface ScenarioStateSnapshot {
  readonly scenarioId: string
  readonly title: string
  readonly description: string
  readonly delegatedActorSub: TrustedAgentRunContext['delegatedActorSub']
  readonly sessionMode: InteractiveSessionMode
  readonly doors: readonly HomeStatusDoorCatalogEntry[]
  readonly solarMeters?: readonly HomeStatusSolarMeterCatalogEntry[]
}

/**
 * Sanitized control-plane audit & substrate-read evidence for a completed turn.
 * Contains zero raw Home Assistant entity IDs, zero bearer credentials, and
 * zero internal OpenFGA tuples.
 */
export interface TurnAuditSummary {
  readonly correlationId: string
  readonly eventTypes: readonly string[]
  readonly substrateReadCount: number
  readonly authorizationOutcome?: string
  readonly authorizationReasonCode?: string
  readonly decisionId?: string
  readonly auditBuffered: boolean
}

/**
 * Injected harness seam for switching offline synthetic household fixtures and
 * inspecting sanitized control-plane audit summaries.
 *
 * Intentionally exposes ZERO question-answering or direct state-reading
 * methods: every household question traverses `HomeStatusAgent` ->
 * `@secure-home/agent-sdk` -> real HTTP `GET /v1/garage/doors/{doorId}/state`.
 */
export interface ScenarioController {
  listScenarios(): readonly InteractiveScenarioDescriptor[]
  getCurrentScenario(): ScenarioStateSnapshot
  selectScenario(scenarioId: string): Promise<ScenarioStateSnapshot>
  getAuditSummary?(correlationId: string): Promise<TurnAuditSummary | undefined>
}

export interface InteractiveTurnWarning {
  readonly code: string
  readonly message: string
  readonly dependency?: string
}

export interface InteractiveTurnRecord {
  readonly turnNumber: number
  readonly agentId: string
  readonly scenarioId: string
  readonly sessionMode: InteractiveSessionMode
  readonly question: string
  readonly outcomeKind: HomeStatusAgentResult['kind']
  readonly confirmedClosed: boolean
  readonly message: string
  readonly warnings: readonly InteractiveTurnWarning[]
  readonly evidence: HomeStatusRunEvidence
  readonly resolvedDoor?: {
    readonly doorId: HomeStatusDoorCatalogEntry['doorId']
    readonly displayName: string
  }
  readonly resolvedSolarMeter?: {
    readonly meterId: HomeStatusSolarMeterCatalogEntry['meterId']
    readonly displayName: string
  }
  readonly result: HomeStatusAgentResult
  readonly auditSummary?: TurnAuditSummary
}

export type InteractiveSelectAgentResult =
  | {
      readonly ok: true
      readonly agent: InteractiveAgentDescriptor
    }
  | {
      readonly ok: false
      readonly error: string
    }

export type InteractiveSelectScenarioResult =
  | {
      readonly ok: true
      readonly scenario: ScenarioStateSnapshot
    }
  | {
      readonly ok: false
      readonly error: string
    }

export type InteractiveAskResult =
  | {
      readonly ok: true
      readonly turn: InteractiveTurnRecord
    }
  | {
      readonly ok: false
      readonly code: 'agent_not_selected' | 'empty_question'
      readonly message: string
    }

export interface InteractiveSessionStatus {
  readonly selectedAgent?: InteractiveAgentDescriptor
  readonly scenario: ScenarioStateSnapshot
  readonly turnCount: number
  readonly availableAgentIds: readonly string[]
}

export type SessionIdKind = 'run' | 'corr' | 'req'

export interface InteractiveHomeStatusSessionOptions {
  readonly baseUrl: string
  readonly tokenProvider: AgentSdkTokenProvider
  readonly scenarioController: ScenarioController
  readonly transport?: AgentSdkTransport
  readonly defaultTimeoutMs?: number
  readonly idGenerator?: (kind: SessionIdKind, sequence: number) => string
  readonly initialAgentId?: string
  readonly profileVersion?: HomeStatusSupportedProfileVersion
}

const SAFE_CORRELATION_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/

function formatDefaultId(kind: SessionIdKind, sequence: number): string {
  const padded = String(sequence).padStart(4, '0')
  return `${kind}-local-cli-${padded}`
}

function catalogSignature(
  doors: readonly HomeStatusDoorCatalogEntry[],
  solarMeters: readonly HomeStatusSolarMeterCatalogEntry[],
): string {
  const doorSig = doors
    .map(
      (door) =>
        `${door.doorId}|${door.displayName}|${door.aliases.join(',')}|${(door.canonicalEntityIds ?? []).join(',')}`,
    )
    .join(';')
  const solarSig = solarMeters
    .map(
      (meter) =>
        `${meter.meterId}|${meter.displayName}|${meter.aliases.join(',')}|${(meter.canonicalEntityIds ?? []).join(',')}`,
    )
    .join(';')
  return `${doorSig}##${solarSig}`
}

function freezeDoors(
  doors: readonly HomeStatusDoorCatalogEntry[],
): readonly HomeStatusDoorCatalogEntry[] {
  return Object.freeze(
    doors.map((door) =>
      Object.freeze({
        doorId: door.doorId,
        displayName: door.displayName,
        aliases: Object.freeze([...door.aliases]),
        ...(door.canonicalEntityIds !== undefined
          ? { canonicalEntityIds: Object.freeze([...door.canonicalEntityIds]) }
          : {}),
      }),
    ),
  )
}

function freezeSolarMeters(
  solarMeters: readonly HomeStatusSolarMeterCatalogEntry[],
): readonly HomeStatusSolarMeterCatalogEntry[] {
  return Object.freeze(
    solarMeters.map((meter) =>
      Object.freeze({
        meterId: meter.meterId,
        displayName: meter.displayName,
        aliases: Object.freeze([...meter.aliases]),
        ...(meter.canonicalEntityIds !== undefined
          ? { canonicalEntityIds: Object.freeze([...meter.canonicalEntityIds]) }
          : {}),
      }),
    ),
  )
}

function freezeSnapshot(snapshot: ScenarioStateSnapshot): ScenarioStateSnapshot {
  return Object.freeze({
    scenarioId: snapshot.scenarioId,
    title: snapshot.title,
    description: snapshot.description,
    delegatedActorSub: snapshot.delegatedActorSub,
    sessionMode: snapshot.sessionMode,
    doors: freezeDoors(snapshot.doors),
    ...(snapshot.solarMeters !== undefined
      ? { solarMeters: freezeSolarMeters(snapshot.solarMeters) }
      : {}),
  })
}

function freezeAuditSummary(summary: TurnAuditSummary): TurnAuditSummary {
  return Object.freeze({
    correlationId: summary.correlationId,
    eventTypes: Object.freeze([...summary.eventTypes]),
    substrateReadCount: summary.substrateReadCount,
    ...(summary.authorizationOutcome !== undefined
      ? { authorizationOutcome: summary.authorizationOutcome }
      : {}),
    ...(summary.authorizationReasonCode !== undefined
      ? { authorizationReasonCode: summary.authorizationReasonCode }
      : {}),
    ...(summary.decisionId !== undefined ? { decisionId: summary.decisionId } : {}),
    auditBuffered: summary.auditBuffered,
  })
}

/**
 * Pure client interactive session mediating explicit agent selection, live
 * offline scenario switching, and repeated read-only home-status questions
 * through `HomeStatusAgent` and `@secure-home/agent-sdk`.
 */
export class InteractiveHomeStatusSession {
  readonly #sdk: HouseholdAgentSdk
  readonly #scenarioController: ScenarioController
  readonly #idGenerator: (kind: SessionIdKind, sequence: number) => string
  readonly #profileVersion: HomeStatusSupportedProfileVersion
  readonly #profile: ReturnType<typeof loadHomeStatusExecutionProfileByVersion>
  readonly #profileDigest: ReturnType<typeof computeExecutionProfileDigest>
  readonly #agentDescriptor: InteractiveAgentDescriptor
  readonly #history: InteractiveTurnRecord[] = []

  #selectedAgent: InteractiveAgentDescriptor | undefined
  #cachedAgent: HomeStatusAgent | undefined
  #cachedCatalogSig: string | undefined
  #sequence = 0

  public constructor(options: InteractiveHomeStatusSessionOptions) {
    if (typeof options.tokenProvider !== 'function') {
      throw new TypeError('InteractiveHomeStatusSession requires an opaque tokenProvider function.')
    }
    if (
      typeof options.scenarioController !== 'object' ||
      options.scenarioController === null ||
      typeof options.scenarioController.getCurrentScenario !== 'function' ||
      typeof options.scenarioController.selectScenario !== 'function' ||
      typeof options.scenarioController.listScenarios !== 'function'
    ) {
      throw new TypeError('InteractiveHomeStatusSession requires a valid scenarioController.')
    }

    const transport = options.transport ?? createFetchAgentSdkTransport()
    this.#sdk = createHouseholdAgentSdk({
      baseUrl: options.baseUrl,
      tokenProvider: options.tokenProvider,
      transport,
      ...(options.defaultTimeoutMs !== undefined
        ? { defaultTimeoutMs: options.defaultTimeoutMs }
        : {}),
    })
    this.#scenarioController = options.scenarioController
    this.#idGenerator = options.idGenerator ?? formatDefaultId

    const initialScenario = options.scenarioController.getCurrentScenario()
    const resolvedVersion: HomeStatusSupportedProfileVersion =
      options.profileVersion ??
      ((initialScenario.solarMeters?.length ?? 0) > 0
        ? HOME_STATUS_PROFILE_V1_1_VERSION
        : HOME_STATUS_PROFILE_VERSION)
    this.#profileVersion = resolvedVersion
    this.#profile = loadHomeStatusExecutionProfileByVersion(resolvedVersion)
    this.#profileDigest = computeExecutionProfileDigest(this.#profile)
    this.#agentDescriptor = Object.freeze({
      id: HOME_STATUS_AGENT_ID,
      displayName: 'Home Status Agent',
      profileName: HOME_STATUS_PROFILE_NAME,
      profileVersion: this.#profileVersion,
      routingClass: 'R0' as const,
      principalSub: HOME_STATUS_PRINCIPAL_SUB,
      description:
        resolvedVersion === HOME_STATUS_PROFILE_V1_1_VERSION
          ? 'Deterministic zero-LLM read-only garage door and solar generation status agent governed by R0 execution profile v1.1.0.'
          : HOME_STATUS_AGENT_DESCRIPTOR.description,
    })

    if (options.initialAgentId !== undefined) {
      const selected = this.selectAgent(options.initialAgentId)
      if (!selected.ok) {
        throw new RangeError(selected.error)
      }
    }
  }

  public listAgents(): readonly InteractiveAgentDescriptor[] {
    return Object.freeze([this.#agentDescriptor])
  }

  public getSelectedAgent(): InteractiveAgentDescriptor | undefined {
    return this.#selectedAgent
  }

  public selectAgent(agentId: string): InteractiveSelectAgentResult {
    const normalized = agentId.trim().toLowerCase()
    if (normalized.length === 0) {
      return Object.freeze({
        ok: false as const,
        error: `Agent identifier is required. Available agents: ${this.#agentDescriptor.id}.`,
      })
    }
    if (normalized !== this.#agentDescriptor.id) {
      return Object.freeze({
        ok: false as const,
        error: `Unknown agent "${agentId.trim()}". Available agents: ${this.#agentDescriptor.id}.`,
      })
    }
    this.#selectedAgent = this.#agentDescriptor
    return Object.freeze({
      ok: true as const,
      agent: this.#agentDescriptor,
    })
  }

  public listScenarios(): readonly InteractiveScenarioDescriptor[] {
    return Object.freeze([...this.#scenarioController.listScenarios()])
  }

  public getCurrentScenario(): ScenarioStateSnapshot {
    return freezeSnapshot(this.#scenarioController.getCurrentScenario())
  }

  public async selectScenario(rawScenarioId: string): Promise<InteractiveSelectScenarioResult> {
    const catalog = this.#scenarioController.listScenarios()
    const resolvedId = resolveInteractiveScenarioId(rawScenarioId, catalog)
    if (resolvedId === undefined) {
      const primaryIds = catalog
        .filter((s) => s.primary)
        .map((s) => s.id)
        .join(', ')
      return Object.freeze({
        ok: false as const,
        error: `Unknown scenario "${rawScenarioId.trim()}". Primary scenarios: ${primaryIds}. Run /scenarios for the full list.`,
      })
    }

    try {
      const next = await this.#scenarioController.selectScenario(resolvedId)
      return Object.freeze({
        ok: true as const,
        scenario: freezeSnapshot(next),
      })
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'Unable to switch scenario.'
      return Object.freeze({
        ok: false as const,
        error: `Failed to switch scenario to "${resolvedId}": ${detail}`,
      })
    }
  }

  public getHistory(): readonly InteractiveTurnRecord[] {
    return Object.freeze([...this.#history])
  }

  public getLastTurn(): InteractiveTurnRecord | undefined {
    return this.#history[this.#history.length - 1]
  }

  public getStatus(): InteractiveSessionStatus {
    return Object.freeze({
      ...(this.#selectedAgent !== undefined ? { selectedAgent: this.#selectedAgent } : {}),
      scenario: this.getCurrentScenario(),
      turnCount: this.#history.length,
      availableAgentIds: Object.freeze(AVAILABLE_INTERACTIVE_AGENTS.map((a) => a.id)),
    })
  }

  public async ask(question: string): Promise<InteractiveAskResult> {
    if (this.#selectedAgent === undefined) {
      return Object.freeze({
        ok: false as const,
        code: 'agent_not_selected' as const,
        message: `No agent is currently selected. Run "/agent ${HOME_STATUS_AGENT_ID}" to explicitly select the read-only Home Status agent first.`,
      })
    }

    const trimmed = question.trim()
    if (trimmed.length === 0) {
      return Object.freeze({
        ok: false as const,
        code: 'empty_question' as const,
        message: 'Please enter a household garage-door status question or type /help.',
      })
    }

    const scenario = this.getCurrentScenario()
    const agent = this.#getOrCreateAgent(scenario.doors, scenario.solarMeters ?? [])

    this.#sequence += 1
    const seq = this.#sequence
    const runId = this.#nextSafeId('run', seq)
    const correlationId = this.#nextSafeId('corr', seq)
    const requestId = this.#nextSafeId('req', seq)

    const runContext: TrustedAgentRunContext = Object.freeze({
      runId,
      profile: this.#profile,
      profileDigest: this.#profileDigest,
      delegatedActorSub: scenario.delegatedActorSub,
      correlationId,
      requestId,
    })

    const result = await agent.ask(trimmed, runContext)

    let auditSummary: TurnAuditSummary | undefined
    if (typeof this.#scenarioController.getAuditSummary === 'function') {
      try {
        const fetched = await this.#scenarioController.getAuditSummary(
          result.evidence.correlationId,
        )
        if (fetched !== undefined) {
          auditSummary = freezeAuditSummary(fetched)
        }
      } catch {
        auditSummary = undefined
      }
    }

    const warnings: readonly InteractiveTurnWarning[] = Object.freeze(
      result.warnings.map((warning) =>
        Object.freeze({
          code: warning.code,
          message: warning.message,
          ...(warning.dependency !== undefined ? { dependency: warning.dependency } : {}),
        }),
      ),
    )

    const turn: InteractiveTurnRecord = Object.freeze({
      turnNumber: this.#history.length + 1,
      agentId: this.#selectedAgent.id,
      scenarioId: scenario.scenarioId,
      sessionMode: scenario.sessionMode,
      question: trimmed,
      outcomeKind: result.kind,
      confirmedClosed: result.confirmedClosed,
      message: result.message,
      warnings,
      evidence: result.evidence,
      ...(result.resolvedDoor !== undefined
        ? {
            resolvedDoor: Object.freeze({
              doorId: result.resolvedDoor.doorId,
              displayName: result.resolvedDoor.displayName,
            }),
          }
        : {}),
      ...(result.resolvedSolarMeter !== undefined
        ? {
            resolvedSolarMeter: Object.freeze({
              meterId: result.resolvedSolarMeter.meterId,
              displayName: result.resolvedSolarMeter.displayName,
            }),
          }
        : {}),
      result,
      ...(auditSummary !== undefined ? { auditSummary } : {}),
    })

    this.#history.push(turn)
    return Object.freeze({
      ok: true as const,
      turn,
    })
  }

  #getOrCreateAgent(
    doors: readonly HomeStatusDoorCatalogEntry[],
    solarMeters: readonly HomeStatusSolarMeterCatalogEntry[],
  ): HomeStatusAgent {
    const signature = catalogSignature(doors, solarMeters)
    if (this.#cachedAgent !== undefined && this.#cachedCatalogSig === signature) {
      return this.#cachedAgent
    }
    const created = createHomeStatusAgent({
      sdk: this.#sdk,
      doorCatalog: doors,
      ...(solarMeters.length > 0 ? { solarMeterCatalog: solarMeters } : {}),
    })
    this.#cachedAgent = created
    this.#cachedCatalogSig = signature
    return created
  }

  #nextSafeId(kind: SessionIdKind, sequence: number): string {
    const candidate = this.#idGenerator(kind, sequence)
    if (typeof candidate !== 'string' || !SAFE_CORRELATION_ID_RE.test(candidate)) {
      return formatDefaultId(kind, sequence)
    }
    return candidate
  }
}

export function createInteractiveHomeStatusSession(
  options: InteractiveHomeStatusSessionOptions,
): InteractiveHomeStatusSession {
  return new InteractiveHomeStatusSession(options)
}
