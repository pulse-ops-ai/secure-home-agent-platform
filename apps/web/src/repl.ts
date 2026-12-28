/**
 * Deterministic text command / REPL processor for `@secure-home/web`
 * (GitHub Issue #38, Assignment 9 Track 5).
 *
 * Strictly pure and I/O-injected (ZERO `console.*`, ZERO direct `process`
 * access) so it satisfies `@secure-home/lint-config` (`application` role) and
 * can be driven identically by interactive terminals, piped stdin scripts,
 * walkthrough mode, and unit tests.
 */
import {
  HOME_STATUS_AGENT_ID,
  type InteractiveHomeStatusSession,
  type InteractiveScenarioDescriptor,
  type InteractiveSessionStatus,
  type InteractiveTurnRecord,
} from './session.js'

export interface ReplIo {
  readLine(prompt: string): Promise<string | null>
  writeLine(line: string): void
}

export type ReplOutcomeKind =
  | 'empty'
  | 'help'
  | 'agent_listed'
  | 'agent_selected'
  | 'scenarios_listed'
  | 'scenario_selected'
  | 'status'
  | 'audit'
  | 'answer'
  | 'error'
  | 'exit'

export interface ReplLineOutcome {
  readonly kind: ReplOutcomeKind
  readonly lines: readonly string[]
  readonly shouldExit: boolean
  readonly turn?: InteractiveTurnRecord
}

export interface RunInteractiveReplOptions {
  readonly showBanner?: boolean
  readonly prompt?: string
}

export interface RunInteractiveReplSummary {
  readonly turnsExecuted: number
  readonly linesProcessed: number
  readonly exitReason: 'quit_command' | 'eof'
}

export function formatHelpLines(): readonly string[] {
  return Object.freeze([
    'Commands:',
    `  /agent <id>        Explicitly select an agent (available: ${HOME_STATUS_AGENT_ID})`,
    '  /agent             List available agents and active selection',
    '  /scenarios         List all 9 synthetic household scenarios and variants',
    '  /scenario <name>   Switch the offline household scenario live',
    '  /status            Show selected agent, active scenario, caller posture, and doors',
    '  /audit             Show sanitized audit & run evidence from the last question',
    '  /help              Show this help text',
    '  /quit, /exit       Exit cleanly',
    'Example questions (after selecting /agent home-status):',
    '  Is my garage closed?',
    '  Is my garage open?',
    '  What is the garage door status?',
    '  How much solar am I generating right now?',
    '  What is my current solar generation?',
    '  Is the left garage door closed?    (in multi-door scenario)',
    '  Is the right garage door open?     (in multi-door scenario)',
    '  Open the garage door               (refused: read-only profile)',
    '  Export my battery                  (refused: read-only profile)',
  ])
}

export function formatWelcomeLines(status: InteractiveSessionStatus): readonly string[] {
  const agentLine =
    status.selectedAgent !== undefined
      ? `Selected agent: ${status.selectedAgent.displayName} (${status.selectedAgent.id} | ${status.selectedAgent.routingClass} v${status.selectedAgent.profileVersion})`
      : `Selected agent: (none — run "/agent ${HOME_STATUS_AGENT_ID}" before asking questions)`
  const doorNames = status.scenario.doors
    .map((door) => `${door.displayName} [${door.doorId}]`)
    .join(', ')
  const solarMeters = status.scenario.solarMeters ?? []
  const solarNames = solarMeters
    .map((meter) => `${meter.displayName} [${meter.meterId}]`)
    .join(', ')
  const activeVersion =
    status.selectedAgent?.profileVersion ?? (solarMeters.length > 0 ? '1.1.0' : '1.0.0')

  return Object.freeze([
    '=== Secure Home — Interactive Local Home Status CLI (Offline Governed Demo) ===',
    `Path: @secure-home/web -> HomeStatusAgent (R0 v${activeVersion}) -> @secure-home/agent-sdk -> loopback HTTP -> control-plane`,
    agentLine,
    `Active scenario: ${status.scenario.scenarioId} — ${status.scenario.title}`,
    `Configured doors: ${doorNames}`,
    ...(solarNames.length > 0 ? [`Configured solar meters: ${solarNames}`] : []),
    'Type /help for commands, /scenarios to inspect scenarios, or /quit to exit.',
  ])
}

export function formatScenarioCatalogLines(
  scenarios: readonly InteractiveScenarioDescriptor[],
  activeScenarioId: string,
): readonly string[] {
  const lines: string[] = ['Synthetic household scenarios (9 primary):']
  for (const scenario of scenarios.filter((entry) => entry.primary)) {
    const marker = scenario.id === activeScenarioId ? '*' : ' '
    const num = scenario.number !== undefined ? `${String(scenario.number)}. ` : ''
    lines.push(` ${marker} ${num}${scenario.id.padEnd(18)} — ${scenario.title}`)
    lines.push(`      ${scenario.description}`)
  }

  const variants = scenarios.filter((entry) => !entry.primary)
  if (variants.length > 0) {
    lines.push('Additional sub-state variants:')
    for (const variant of variants) {
      const marker = variant.id === activeScenarioId ? '*' : ' '
      lines.push(` ${marker} ${variant.id.padEnd(20)} — ${variant.title}`)
    }
  }
  return Object.freeze(lines)
}

export function formatSessionStatusLines(status: InteractiveSessionStatus): readonly string[] {
  const agentSummary =
    status.selectedAgent !== undefined
      ? `${status.selectedAgent.displayName} (${status.selectedAgent.id}) | profile=${status.selectedAgent.profileName}@${status.selectedAgent.profileVersion} (${status.selectedAgent.routingClass}) | principal=${status.selectedAgent.principalSub}`
      : `(none selected — available: ${status.availableAgentIds.join(', ')})`
  const doorList = status.scenario.doors
    .map((door) => `${door.displayName} (${door.doorId})`)
    .join(', ')
  const solarList = (status.scenario.solarMeters ?? [])
    .map((meter) => `${meter.displayName} (${meter.meterId})`)
    .join(', ')
  const sessionSummary =
    status.scenario.sessionMode === 'autonomous_undelegated_agent'
      ? `wire_auth=autonomous_undelegated_agent (no delegated actor on wire credential; local run context actor=${status.scenario.delegatedActorSub})`
      : `actor=${status.scenario.delegatedActorSub} | mode=${status.scenario.sessionMode}`

  return Object.freeze([
    'Session status:',
    `  Agent:     ${agentSummary}`,
    `  Scenario:  ${status.scenario.scenarioId} — ${status.scenario.title}`,
    `  Session:   ${sessionSummary}`,
    `  Doors:     ${doorList}`,
    ...(solarList.length > 0 ? [`  Solar:     ${solarList}`] : []),
    `  Turns:     ${String(status.turnCount)}`,
  ])
}

export function formatTurnLines(turn: InteractiveTurnRecord): readonly string[] {
  const lines: string[] = [
    `Agent [${turn.agentId} | R0 v${turn.evidence.profileVersion}]: ${turn.message}`,
    `  Outcome: ${turn.outcomeKind} | confirmedClosed=${String(turn.confirmedClosed)} | scenario=${turn.scenarioId}`,
  ]

  if (turn.warnings.length > 0) {
    const warningText = turn.warnings
      .map((warning) =>
        warning.dependency !== undefined ? `${warning.code} (${warning.dependency})` : warning.code,
      )
      .join(', ')
    lines.push(`  Warnings: ${warningText}`)
  }

  const resourceLabel = turn.evidence.authorizedResourceId ?? 'none'
  const actorLabel = turn.evidence.delegatedActorSub ?? 'none'
  const principalAttribution =
    turn.sessionMode === 'autonomous_undelegated_agent'
      ? `principal=${turn.evidence.principalSub} (autonomous/undelegated wire credential; local run context actor=${actorLabel})`
      : `principal=${turn.evidence.principalSub} (for ${actorLabel})`
  const auditParts: string[] = [
    `run=${turn.evidence.runId}`,
    `corr=${turn.evidence.correlationId}`,
    principalAttribution,
    `resource=${resourceLabel}`,
  ]
  if (turn.auditSummary !== undefined) {
    auditParts.push(`reads=${String(turn.auditSummary.substrateReadCount)}`)
    const eventsLabel =
      turn.auditSummary.eventTypes.length > 0 ? turn.auditSummary.eventTypes.join(' -> ') : 'none'
    auditParts.push(`audit=[${eventsLabel}]`)
  }
  lines.push(`  Evidence: ${auditParts.join(' | ')}`)

  return Object.freeze(lines)
}

export function formatAuditLines(turn: InteractiveTurnRecord | undefined): readonly string[] {
  if (turn === undefined) {
    return Object.freeze(['No questions have been asked in this session yet.'])
  }

  const e = turn.evidence
  const delegatedActorLine =
    turn.sessionMode === 'autonomous_undelegated_agent'
      ? `none on wire credential (autonomous_undelegated_agent; local run context actor=${e.delegatedActorSub ?? 'none'})`
      : (e.delegatedActorSub ?? 'none')
  const lines: string[] = [
    `Last turn (#${String(turn.turnNumber)}) sanitized audit & run evidence:`,
    `  Scenario:            ${turn.scenarioId}`,
    `  Question:            ${turn.question}`,
    `  Outcome:             ${e.outcomeKind} (confirmedClosed=${String(turn.confirmedClosed)})`,
    `  Run ID:              ${e.runId}`,
    `  Profile:             ${e.profileName}@${e.profileVersion}`,
    `  Profile Digest:      ${e.profileDigest}`,
    `  Principal:           ${e.principalSub}`,
    `  Delegated Actor:     ${delegatedActorLine}`,
    `  Correlation ID:      ${e.correlationId}`,
    `  Request ID:          ${e.requestId ?? 'none'}`,
    `  Authorized Resource: ${e.authorizedResourceId ?? 'none'}`,
    `  Canonical Entities:  ${e.canonicalSourceEntityIds.length > 0 ? e.canonicalSourceEntityIds.join(', ') : 'none'}`,
    `  Warnings:            ${turn.warnings.length > 0 ? turn.warnings.map((w) => w.code).join(', ') : 'none'}`,
  ]

  if (turn.auditSummary !== undefined) {
    const summary = turn.auditSummary
    lines.push(
      `  Control-Plane Audit: ${summary.eventTypes.length > 0 ? summary.eventTypes.join(' -> ') : 'none (zero HTTP calls)'}`,
    )
    lines.push(`  Substrate Reads:     ${String(summary.substrateReadCount)}`)
    if (summary.authorizationOutcome !== undefined) {
      const reason =
        summary.authorizationReasonCode !== undefined ? ` (${summary.authorizationReasonCode})` : ''
      lines.push(`  Authz Decision:      ${summary.authorizationOutcome}${reason}`)
    }
    if (summary.decisionId !== undefined) {
      lines.push(`  Decision ID:         ${summary.decisionId}`)
    }
    lines.push(`  Audit Buffered:      ${String(summary.auditBuffered)}`)
  }

  return Object.freeze(lines)
}

/**
 * Processes one line of user input (slash command or natural-language household
 * question) against an `InteractiveHomeStatusSession`.
 */
export async function processReplLine(
  session: InteractiveHomeStatusSession,
  rawLine: string,
): Promise<ReplLineOutcome> {
  const trimmed = rawLine.trim()
  if (trimmed.length === 0) {
    return Object.freeze({
      kind: 'empty' as const,
      lines: Object.freeze([]),
      shouldExit: false,
    })
  }

  if (trimmed.startsWith('/')) {
    const [rawCommand = '', ...rest] = trimmed.split(/\s+/)
    const command = rawCommand.toLowerCase()
    const arg = rest.join(' ').trim()

    switch (command) {
      case '/help':
      case '/?':
        return Object.freeze({
          kind: 'help' as const,
          lines: formatHelpLines(),
          shouldExit: false,
        })

      case '/quit':
      case '/exit':
        return Object.freeze({
          kind: 'exit' as const,
          lines: Object.freeze(['Closing interactive Home Status session. Goodbye.']),
          shouldExit: true,
        })

      case '/agent': {
        if (arg.length === 0) {
          const selected = session.getSelectedAgent()
          const lines: string[] = [
            `Selected agent: ${selected !== undefined ? `${selected.displayName} (${selected.id})` : '(none)'}`,
            'Available agents:',
            ...session
              .listAgents()
              .map(
                (agent) =>
                  `  ${agent.id} — ${agent.displayName} (${agent.profileName}@${agent.profileVersion}, ${agent.routingClass})`,
              ),
          ]
          return Object.freeze({
            kind: 'agent_listed' as const,
            lines: Object.freeze(lines),
            shouldExit: false,
          })
        }

        const selection = session.selectAgent(arg)
        if (!selection.ok) {
          return Object.freeze({
            kind: 'error' as const,
            lines: Object.freeze([`Error: ${selection.error}`]),
            shouldExit: false,
          })
        }

        return Object.freeze({
          kind: 'agent_selected' as const,
          lines: Object.freeze([
            `Selected agent: ${selection.agent.displayName} (${selection.agent.id}) — profile ${selection.agent.profileName}@${selection.agent.profileVersion} (${selection.agent.routingClass}, principal=${selection.agent.principalSub}).`,
          ]),
          shouldExit: false,
        })
      }

      case '/scenarios': {
        const current = session.getCurrentScenario()
        return Object.freeze({
          kind: 'scenarios_listed' as const,
          lines: formatScenarioCatalogLines(session.listScenarios(), current.scenarioId),
          shouldExit: false,
        })
      }

      case '/scenario': {
        if (arg.length === 0) {
          const current = session.getCurrentScenario()
          return Object.freeze({
            kind: 'status' as const,
            lines: Object.freeze([
              `Active scenario: ${current.scenarioId} — ${current.title}`,
              `  ${current.description}`,
              'Usage: /scenario <name> (run /scenarios to list all scenarios).',
            ]),
            shouldExit: false,
          })
        }

        const switched = await session.selectScenario(arg)
        if (!switched.ok) {
          return Object.freeze({
            kind: 'error' as const,
            lines: Object.freeze([`Error: ${switched.error}`]),
            shouldExit: false,
          })
        }

        const doorList = switched.scenario.doors
          .map((door) => `${door.displayName} (${door.doorId})`)
          .join(', ')
        const solarList = (switched.scenario.solarMeters ?? [])
          .map((meter) => `${meter.displayName} (${meter.meterId})`)
          .join(', ')
        const sessionLabel =
          switched.scenario.sessionMode === 'autonomous_undelegated_agent'
            ? 'wire_auth=autonomous_undelegated_agent (no delegated actor on wire credential)'
            : `actor=${switched.scenario.delegatedActorSub} (${switched.scenario.sessionMode})`
        return Object.freeze({
          kind: 'scenario_selected' as const,
          lines: Object.freeze([
            `Switched scenario -> ${switched.scenario.scenarioId} (${switched.scenario.title})`,
            `  ${switched.scenario.description}`,
            `  Session: ${sessionLabel} | Doors: ${doorList}${solarList.length > 0 ? ` | Solar: ${solarList}` : ''}`,
          ]),
          shouldExit: false,
        })
      }

      case '/status':
        return Object.freeze({
          kind: 'status' as const,
          lines: formatSessionStatusLines(session.getStatus()),
          shouldExit: false,
        })

      case '/audit':
        return Object.freeze({
          kind: 'audit' as const,
          lines: formatAuditLines(session.getLastTurn()),
          shouldExit: false,
        })

      default:
        return Object.freeze({
          kind: 'error' as const,
          lines: Object.freeze([
            `Error: Unknown command "${rawCommand}". Type /help for available commands.`,
          ]),
          shouldExit: false,
        })
    }
  }

  const askResult = await session.ask(trimmed)
  if (!askResult.ok) {
    return Object.freeze({
      kind: 'error' as const,
      lines: Object.freeze([`Notice: ${askResult.message}`]),
      shouldExit: false,
    })
  }

  return Object.freeze({
    kind: 'answer' as const,
    lines: formatTurnLines(askResult.turn),
    shouldExit: false,
    turn: askResult.turn,
  })
}

/**
 * Runs an interactive text loop over an injected `ReplIo` pair until `/quit`,
 * `/exit`, or EOF (`readLine` returning `null`).
 */
export async function runInteractiveRepl(
  session: InteractiveHomeStatusSession,
  io: ReplIo,
  options: RunInteractiveReplOptions = {},
): Promise<RunInteractiveReplSummary> {
  if (options.showBanner !== false) {
    for (const line of formatWelcomeLines(session.getStatus())) {
      io.writeLine(line)
    }
  }

  let turnsExecuted = 0
  let linesProcessed = 0

  for (;;) {
    const status = session.getStatus()
    const agentPromptTag = status.selectedAgent?.id ?? 'no-agent'
    const prompt = options.prompt ?? `[${agentPromptTag} | ${status.scenario.scenarioId}] > `
    const rawLine = await io.readLine(prompt)
    if (rawLine === null) {
      return Object.freeze({
        turnsExecuted,
        linesProcessed,
        exitReason: 'eof' as const,
      })
    }

    linesProcessed += 1
    const outcome = await processReplLine(session, rawLine)
    for (const line of outcome.lines) {
      io.writeLine(line)
    }
    if (outcome.turn !== undefined) {
      turnsExecuted += 1
    }
    if (outcome.shouldExit) {
      return Object.freeze({
        turnsExecuted,
        linesProcessed,
        exitReason: 'quit_command' as const,
      })
    }
  }
}
