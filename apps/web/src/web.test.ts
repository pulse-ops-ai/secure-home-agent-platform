/**
 * Unit, REPL, security/leakage, and architectural-boundary tests for
 * `@secure-home/web` (GitHub Issue #38, Assignment 9 Track 5).
 */
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  type HomeStatusDoorCatalogEntry,
  type HomeStatusSolarMeterCatalogEntry,
} from '@secure-home/agent-home-status'
import {
  createSyntheticAgentSdkTransport,
  createSyntheticJsonResponse,
  createSyntheticProblemResponse,
  type SyntheticAgentSdkHandlerContext,
} from '@secure-home/agent-sdk'
import { describe, expect, it } from 'vitest'

import {
  AVAILABLE_INTERACTIVE_AGENTS,
  createInteractiveHomeStatusSession,
  HOME_STATUS_AGENT_ID,
  INTERACTIVE_SCENARIO_CATALOG,
  processReplLine,
  resolveInteractiveScenarioId,
  runInteractiveRepl,
  type InteractiveScenarioDescriptor,
  type ReplIo,
  type ScenarioController,
  type ScenarioStateSnapshot,
  type TurnAuditSummary,
} from './index.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const WEB_PACKAGE_ROOT = resolve(HERE, '..')

const SINGLE_DOOR: readonly HomeStatusDoorCatalogEntry[] = Object.freeze([
  Object.freeze({
    doorId: 'door:garage-main',
    displayName: 'Main Garage Door',
    aliases: Object.freeze(['garage door', 'main garage']),
    canonicalEntityIds: Object.freeze(['entity:garage-main-cover', 'entity:garage-main-contact']),
  }),
])

const MULTI_DOORS: readonly HomeStatusDoorCatalogEntry[] = Object.freeze([
  Object.freeze({
    doorId: 'door:garage-left',
    displayName: 'Left Garage Door',
    aliases: Object.freeze(['left garage']),
    canonicalEntityIds: Object.freeze(['entity:garage-left-cover', 'entity:garage-left-contact']),
  }),
  Object.freeze({
    doorId: 'door:garage-right',
    displayName: 'Right Garage Door',
    aliases: Object.freeze(['right garage']),
    canonicalEntityIds: Object.freeze(['entity:garage-right-cover', 'entity:garage-right-contact']),
  }),
])

const DEMO_SOLAR_METERS: readonly HomeStatusSolarMeterCatalogEntry[] = Object.freeze([
  Object.freeze({
    meterId: 'energy:solar-main',
    displayName: 'Main Solar Array',
    aliases: Object.freeze(['solar', 'solar array', 'solar panels', 'solar generation']),
    canonicalEntityIds: Object.freeze(['entity:solar-main-generation']),
  }),
])

const RAW_SUBSTRATE_SENTINELS: readonly string[] = Object.freeze([
  'cover.main_garage_door',
  'binary_sensor.main_garage_door_contact',
  'cover.left_garage_door',
  'binary_sensor.left_garage_door_contact',
  'cover.right_garage_door',
  'binary_sensor.right_garage_door_contact',
  'lock.front_door',
  'camera.front_porch',
  'energy.solar_generation_w',
  'home_w',
  'battery_w',
  'soc_pct',
  'reserve_pct',
  'grid_export',
])

function buildSyntheticCredential(tag: string): string {
  return ['synth', 'opaque', 'cred', tag, '00001'].join('-')
}

function makeDoorResource(doorId: string): {
  readonly kind: 'device'
  readonly id: string
  readonly sensitivity: 'household-sensitive'
  readonly home_id: 'home:primary'
  readonly area_id: 'area:garage'
  readonly capability_class: 'capability:garage_door'
} {
  return {
    kind: 'device',
    id: doorId,
    sensitivity: 'household-sensitive',
    home_id: 'home:primary',
    area_id: 'area:garage',
    capability_class: 'capability:garage_door',
  }
}

function makeSolarResource(meterId: string): {
  readonly kind: 'device'
  readonly id: string
  readonly sensitivity: 'non-sensitive'
  readonly home_id: 'home:primary'
  readonly area_id: 'area:energy'
  readonly capability_class: 'capability:energy_telemetry'
} {
  return {
    kind: 'device',
    id: meterId,
    sensitivity: 'non-sensitive',
    home_id: 'home:primary',
    area_id: 'area:energy',
    capability_class: 'capability:energy_telemetry',
  }
}

function makeScenarioSnapshot(
  scenarioId: string,
  includeSolarMeters = false,
): ScenarioStateSnapshot {
  const descriptor = INTERACTIVE_SCENARIO_CATALOG.find((s) => s.id === scenarioId)
  if (descriptor === undefined) {
    throw new Error(`Unknown synthetic scenario "${scenarioId}"`)
  }
  const solarField = includeSolarMeters ? { solarMeters: DEMO_SOLAR_METERS } : {}
  if (scenarioId === 'multi-door') {
    return Object.freeze({
      scenarioId,
      title: descriptor.title,
      description: descriptor.description,
      delegatedActorSub: 'user:homeowner',
      sessionMode: 'delegated_homeowner',
      doors: MULTI_DOORS,
      ...solarField,
    })
  }
  if (scenarioId === 'authz-denied' || scenarioId === 'solar-authz-denied') {
    return Object.freeze({
      scenarioId,
      title: descriptor.title,
      description: descriptor.description,
      delegatedActorSub: 'user:neighbor',
      sessionMode: 'delegated_unauthorized_neighbor',
      doors: SINGLE_DOOR,
      ...solarField,
    })
  }
  if (scenarioId === 'authz-undelegated') {
    return Object.freeze({
      scenarioId,
      title: descriptor.title,
      description: descriptor.description,
      delegatedActorSub: 'user:homeowner',
      sessionMode: 'autonomous_undelegated_agent',
      doors: SINGLE_DOOR,
      ...solarField,
    })
  }
  return Object.freeze({
    scenarioId,
    title: descriptor.title,
    description: descriptor.description,
    delegatedActorSub: 'user:homeowner',
    sessionMode: 'delegated_homeowner',
    doors: SINGLE_DOOR,
    ...solarField,
  })
}

function createSyntheticScenarioRig(
  initialScenarioId = 'closed',
  options?: { readonly includeSolarMeters?: boolean },
) {
  const includeSolarMeters = options?.includeSolarMeters ?? false
  let currentScenario = makeScenarioSnapshot(initialScenarioId, includeSolarMeters)
  let currentCredential = buildSyntheticCredential('homeowner')
  const issuedCredentials = new Set<string>([currentCredential])
  const auditByCorrelation = new Map<string, TurnAuditSummary>()

  const handler = (ctx: SyntheticAgentSdkHandlerContext) => {
    const corrId = ctx.correlationId ?? 'corr-missing'
    const reqId = ctx.requestId ?? 'req-missing'
    const doorId = ctx.doorId ?? 'door:garage-main'
    const meterId = ctx.meterId ?? 'energy:solar-main'
    const observedAt = '2026-08-06T12:00:00.000Z'
    const receivedAt = '2026-08-06T12:00:01.000Z'
    const evaluatedAt = '2026-08-06T12:00:05.000Z'

    const recordAudit = (summary: TurnAuditSummary): void => {
      auditByCorrelation.set(corrId, summary)
    }

    const okSolarEnvelope = (
      data: Record<string, unknown>,
      warnings: readonly Record<string, unknown>[] = [],
    ) => {
      recordAudit({
        correlationId: corrId,
        eventTypes: [
          'household.authn.succeeded',
          'household.authz.decided',
          'household.state.read',
        ],
        substrateReadCount: 1,
        authorizationOutcome: 'permitted',
        authorizationReasonCode: 'relationship_permitted',
        decisionId: `dec-${corrId}`,
        auditBuffered: false,
      })
      return createSyntheticJsonResponse(200, {
        kind: 'resource',
        data,
        meta: {
          operation_id: 'energy.getSolarGeneration',
          request_id: reqId,
          correlation_id: corrId,
          generated_at: evaluatedAt,
          schema_version: '1.0.0',
          warnings,
        },
      })
    }

    if (ctx.meterId !== undefined) {
      switch (currentScenario.scenarioId) {
        case 'solar-zero':
          return okSolarEnvelope({
            outcome: 'known',
            resource: makeSolarResource(meterId),
            value: { generation_w: 0, generation_kw: 0, raw_reading_w: 0 },
            freshness: {
              status: 'fresh',
              observed_at: observedAt,
              received_at: receivedAt,
              max_age_seconds: 60,
            },
          })

        case 'solar-missing':
        case 'solar-future-skew':
          return okSolarEnvelope(
            {
              outcome: 'unknown',
              resource: makeSolarResource(meterId),
              reason_code: 'sensor_indeterminate',
              detail: 'Solar generation telemetry could not be established.',
              evaluated_at: evaluatedAt,
            },
            [
              {
                code: 'state.unknown',
                message: 'Solar generation telemetry could not be established.',
                resource_id: meterId,
              },
            ],
          )

        case 'solar-stale':
          return okSolarEnvelope(
            {
              outcome: 'known',
              resource: makeSolarResource(meterId),
              value: { generation_w: 3100, generation_kw: 3.1, raw_reading_w: 3100 },
              freshness: {
                status: 'stale',
                observed_at: observedAt,
                received_at: receivedAt,
                max_age_seconds: 60,
              },
            },
            [
              {
                code: 'freshness.stale',
                message: 'Solar generation observation exceeded freshness budget.',
                resource_id: meterId,
              },
            ],
          )

        case 'solar-unavailable':
        case 'solar-malformed':
          return okSolarEnvelope(
            {
              outcome: 'unavailable',
              resource: makeSolarResource(meterId),
              reason_code: 'dependency_unreachable',
              unavailable_dependency: 'energy-telemetry-provider',
              detail: 'Energy telemetry provider is unavailable.',
              evaluated_at: evaluatedAt,
            },
            [
              {
                code: 'state.unavailable',
                dependency: 'energy-telemetry-provider',
                message: 'Energy telemetry provider is unavailable.',
                resource_id: meterId,
              },
            ],
          )

        case 'solar-authz-denied':
        case 'authz-denied':
          recordAudit({
            correlationId: corrId,
            eventTypes: ['household.authn.succeeded', 'household.authz.decided'],
            substrateReadCount: 0,
            authorizationOutcome: 'denied',
            authorizationReasonCode: 'relationship_denied',
            decisionId: `dec-${corrId}`,
            auditBuffered: false,
          })
          return createSyntheticProblemResponse({
            contract_id: 'problem-details',
            contract_version: '2.0.0',
            type: 'urn:secure-home:problem:authorization:denied',
            title: 'Authorization Denied',
            status: 403,
            code: 'authorization.denied',
            detail: 'Caller is not authorized to read this household resource.',
            request_id: reqId,
            correlation_id: corrId,
            deciding_control: 'authorization',
          })

        default:
          return okSolarEnvelope({
            outcome: 'known',
            resource: makeSolarResource(meterId),
            value: { generation_w: 4250, generation_kw: 4.25, raw_reading_w: 4250 },
            freshness: {
              status: 'fresh',
              observed_at: observedAt,
              received_at: receivedAt,
              max_age_seconds: 60,
            },
          })
      }
    }

    const okEnvelope = (
      data: Record<string, unknown>,
      warnings: readonly Record<string, unknown>[] = [],
      auditBuffered = false,
    ) => {
      recordAudit({
        correlationId: corrId,
        eventTypes: [
          'household.authn.succeeded',
          'household.authz.decided',
          'household.state.read',
        ],
        substrateReadCount: 1,
        authorizationOutcome: 'permitted',
        authorizationReasonCode: 'relationship_permitted',
        decisionId: `dec-${corrId}`,
        auditBuffered,
      })
      return createSyntheticJsonResponse(200, {
        kind: 'resource',
        data,
        meta: {
          operation_id: 'garage.getDoorState',
          request_id: reqId,
          correlation_id: corrId,
          generated_at: evaluatedAt,
          schema_version: '1.0.0',
          warnings,
        },
      })
    }

    switch (currentScenario.scenarioId) {
      case 'closed':
        return okEnvelope({
          outcome: 'known',
          resource: makeDoorResource(doorId),
          value: { position: 'closed' },
          freshness: {
            status: 'fresh',
            observed_at: observedAt,
            received_at: receivedAt,
            max_age_seconds: 60,
          },
        })

      case 'open':
        return okEnvelope({
          outcome: 'known',
          resource: makeDoorResource(doorId),
          value: { position: 'open' },
          freshness: {
            status: 'fresh',
            observed_at: observedAt,
            received_at: receivedAt,
            max_age_seconds: 60,
          },
        })

      case 'moving':
      case 'opening':
        return okEnvelope({
          outcome: 'known',
          resource: makeDoorResource(doorId),
          value: { position: 'opening' },
          freshness: {
            status: 'fresh',
            observed_at: observedAt,
            received_at: receivedAt,
            max_age_seconds: 60,
          },
        })

      case 'closing':
        return okEnvelope({
          outcome: 'known',
          resource: makeDoorResource(doorId),
          value: { position: 'closing' },
          freshness: {
            status: 'fresh',
            observed_at: observedAt,
            received_at: receivedAt,
            max_age_seconds: 60,
          },
        })

      case 'partial':
        return okEnvelope({
          outcome: 'known',
          resource: makeDoorResource(doorId),
          value: { position: 'stopped_or_partial' },
          freshness: {
            status: 'fresh',
            observed_at: observedAt,
            received_at: receivedAt,
            max_age_seconds: 60,
          },
        })

      case 'contradictory':
        return okEnvelope(
          {
            outcome: 'ambiguous',
            resource: makeDoorResource(doorId),
            reason_code: 'conflicting_sources',
            candidate_states: ['closed', 'open'],
            detail: 'Primary cover and companion contact sensor disagree.',
            evaluated_at: evaluatedAt,
          },
          [
            {
              code: 'state.ambiguous',
              message: 'Garage door sensors report conflicting states.',
              resource_id: doorId,
            },
          ],
        )

      case 'missing-sensor':
        return okEnvelope(
          {
            outcome: 'unknown',
            resource: makeDoorResource(doorId),
            reason_code: 'sensor_indeterminate',
            detail: 'Companion contact sensor is missing.',
            evaluated_at: evaluatedAt,
          },
          [
            {
              code: 'state.unknown',
              message: 'Companion contact sensor is missing.',
              resource_id: doorId,
            },
          ],
        )

      case 'stale':
        return okEnvelope(
          {
            outcome: 'known',
            resource: makeDoorResource(doorId),
            value: { position: 'closed' },
            freshness: {
              status: 'stale',
              observed_at: observedAt,
              received_at: receivedAt,
              max_age_seconds: 60,
            },
          },
          [
            {
              code: 'freshness.stale',
              message: 'Observation exceeded the 60s freshness budget.',
              resource_id: doorId,
            },
          ],
        )

      case 'ha-disconnected':
        return okEnvelope(
          {
            outcome: 'unavailable',
            resource: makeDoorResource(doorId),
            reason_code: 'dependency_unreachable',
            unavailable_dependency: 'home-assistant-readonly-adapter',
            detail: 'Home Assistant read-only adapter is disconnected.',
            evaluated_at: evaluatedAt,
          },
          [
            {
              code: 'state.unavailable',
              dependency: 'home-assistant-readonly-adapter',
              message: 'Home Assistant read-only adapter is disconnected.',
              resource_id: doorId,
            },
          ],
        )

      case 'authz-denied':
      case 'authz-undelegated': {
        const isUndelegated = currentScenario.scenarioId === 'authz-undelegated'
        recordAudit({
          correlationId: corrId,
          eventTypes: ['household.authn.succeeded', 'household.authz.decided'],
          substrateReadCount: 0,
          authorizationOutcome: 'denied',
          authorizationReasonCode: isUndelegated ? 'delegation_missing' : 'relationship_missing',
          decisionId: `dec-${corrId}`,
          auditBuffered: false,
        })
        return createSyntheticProblemResponse({
          contract_id: 'problem-details',
          contract_version: '2.0.0',
          type: `urn:secure-home:problem:authorization:${isUndelegated ? 'delegation-denied' : 'denied'}`,
          title: 'Authorization Denied',
          status: 403,
          code: isUndelegated ? 'authorization.delegation_denied' : 'authorization.denied',
          detail: 'Caller is not authorized to read this household resource.',
          request_id: reqId,
          correlation_id: corrId,
          deciding_control: 'authorization',
        })
      }

      case 'authz-unavailable':
        recordAudit({
          correlationId: corrId,
          eventTypes: [
            'household.authn.succeeded',
            'household.authz.decided',
            'household.degraded.refused',
          ],
          substrateReadCount: 0,
          authorizationOutcome: 'indeterminate',
          authorizationReasonCode: 'pdp_unavailable',
          decisionId: `dec-${corrId}`,
          auditBuffered: false,
        })
        return createSyntheticProblemResponse({
          contract_id: 'problem-details',
          contract_version: '2.0.0',
          type: 'urn:secure-home:problem:degraded:dependency-unavailable',
          title: 'Dependency Unavailable',
          status: 503,
          code: 'degraded.dependency_unavailable',
          detail: 'Authorization policy decision point is temporarily unavailable.',
          request_id: reqId,
          correlation_id: corrId,
          deciding_control: 'authorization',
          unavailable_dependency: 'openfga-policy-decision-point',
        })

      case 'multi-door': {
        const position = doorId === 'door:garage-right' ? 'open' : 'closed'
        return okEnvelope({
          outcome: 'known',
          resource: makeDoorResource(doorId),
          value: { position },
          freshness: {
            status: 'fresh',
            observed_at: observedAt,
            received_at: receivedAt,
            max_age_seconds: 60,
          },
        })
      }

      case 'audit-buffered':
        return okEnvelope(
          {
            outcome: 'known',
            resource: makeDoorResource(doorId),
            value: { position: 'closed' },
            freshness: {
              status: 'fresh',
              observed_at: observedAt,
              received_at: receivedAt,
              max_age_seconds: 60,
            },
          },
          [
            {
              code: 'audit.buffered',
              dependency: 'household-audit-sink',
              message: 'Audit events are buffered locally while primary sink is unavailable.',
            },
          ],
          true,
        )

      default:
        throw new Error(`Unhandled synthetic scenario "${currentScenario.scenarioId}"`)
    }
  }

  const transport = createSyntheticAgentSdkTransport(handler)
  const scenarioController: ScenarioController = {
    listScenarios(): readonly InteractiveScenarioDescriptor[] {
      return INTERACTIVE_SCENARIO_CATALOG
    },
    getCurrentScenario(): ScenarioStateSnapshot {
      return currentScenario
    },
    selectScenario(scenarioId: string): Promise<ScenarioStateSnapshot> {
      currentScenario = makeScenarioSnapshot(scenarioId, includeSolarMeters)
      currentCredential = buildSyntheticCredential(scenarioId)
      issuedCredentials.add(currentCredential)
      return Promise.resolve(currentScenario)
    },
    getAuditSummary(correlationId: string): Promise<TurnAuditSummary | undefined> {
      return Promise.resolve(auditByCorrelation.get(correlationId))
    },
  }

  const session = createInteractiveHomeStatusSession({
    baseUrl: 'http://127.0.0.1:41000',
    tokenProvider: () => currentCredential,
    scenarioController,
    transport,
  })

  return {
    session,
    transport,
    getIssuedCredentials: (): readonly string[] => [...issuedCredentials],
  }
}

function assertZeroLeakage(payload: unknown, secrets: readonly string[]): void {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload)
  for (const sentinel of RAW_SUBSTRATE_SENTINELS) {
    expect(text, `must not expose raw HA substrate ID "${sentinel}"`).not.toContain(sentinel)
  }
  for (const secret of secrets) {
    expect(text, 'must not expose synthetic session credentials').not.toContain(secret)
  }
  expect(text).not.toContain('Bearer ')
  expect(text).not.toContain('parent_home')
  expect(text).not.toContain('delegated_to')
}

describe('@secure-home/web interactive Home Status session & REPL (Issue #38)', () => {
  it('enforces explicit agent selection before answering questions and refuses unknown agents', async () => {
    const { session, transport, getIssuedCredentials } = createSyntheticScenarioRig('closed')

    expect(session.getSelectedAgent()).toBeUndefined()
    expect(AVAILABLE_INTERACTIVE_AGENTS.map((a) => a.id)).toEqual([HOME_STATUS_AGENT_ID])

    // Question before selecting an agent fails closed with ZERO SDK calls
    const blocked = await session.ask('Is my garage closed?')
    expect(blocked.ok).toBe(false)
    if (!blocked.ok) {
      expect(blocked.code).toBe('agent_not_selected')
      expect(blocked.message).toContain('/agent home-status')
    }
    expect(transport.getCallCount()).toBe(0)

    // Unknown agents are rejected cleanly
    const unknown = session.selectAgent('rogue-agent')
    expect(unknown.ok).toBe(false)
    expect(session.getSelectedAgent()).toBeUndefined()

    const blank = session.selectAgent('   ')
    expect(blank.ok).toBe(false)
    expect(session.getSelectedAgent()).toBeUndefined()

    // Explicit selection of home-status unlocks questions
    const selected = session.selectAgent('home-status')
    expect(selected.ok).toBe(true)
    expect(session.getSelectedAgent()?.id).toBe('home-status')
    expect(session.getSelectedAgent()?.profileVersion).toBe('1.0.0')

    const asked = await session.ask('Is my garage closed?')
    expect(asked.ok).toBe(true)
    expect(transport.getCallCount()).toBe(1)
    if (asked.ok) {
      expect(asked.turn.outcomeKind).toBe('fresh_closed')
      expect(asked.turn.confirmedClosed).toBe(true)
      expect(asked.turn.evidence.principalSub).toBe('agent:home-status')
      expect(asked.turn.evidence.delegatedActorSub).toBe('user:homeowner')
      expect(asked.turn.evidence.profileVersion).toBe('1.0.0')
    }

    assertZeroLeakage(
      [
        session.getStatus(),
        session.getHistory().map((t) => ({
          message: t.message,
          warnings: t.warnings,
          evidence: t.evidence,
          auditSummary: t.auditSummary,
        })),
      ],
      getIssuedCredentials(),
    )
  })

  it('supports repeated interactive questions with distinct runId/correlationId/requestId and structured history', async () => {
    const { session, transport, getIssuedCredentials } = createSyntheticScenarioRig('closed')
    expect(session.selectAgent('home-status').ok).toBe(true)

    const r1 = await session.ask('Is my garage closed?')
    const r2 = await session.ask('What is the garage door status?')
    const r3 = await session.ask('Is my garage open?')

    expect(r1.ok && r2.ok && r3.ok).toBe(true)
    expect(transport.getCallCount()).toBe(3)
    expect(session.getHistory()).toHaveLength(3)

    const runIds = new Set(session.getHistory().map((t) => t.evidence.runId))
    const corrIds = new Set(session.getHistory().map((t) => t.evidence.correlationId))
    const reqIds = new Set(session.getHistory().map((t) => t.evidence.requestId))
    expect(runIds.size).toBe(3)
    expect(corrIds.size).toBe(3)
    expect(reqIds.size).toBe(3)

    expect(session.getLastTurn()?.turnNumber).toBe(3)
    assertZeroLeakage(session.getHistory(), getIssuedCredentials())
  })

  it('traverses all 9 required scenarios plus sub-state variants with accurate outcomes, warnings, and zero leaks', async () => {
    const { session, transport, getIssuedCredentials } = createSyntheticScenarioRig('closed')
    expect(session.selectAgent('home-status').ok).toBe(true)

    const cases: ReadonlyArray<{
      readonly scenarioId: string
      readonly question: string
      readonly expectedKind: string
      readonly expectedConfirmedClosed: boolean
      readonly expectedWarningCode?: string
      readonly expectedReads: number
      readonly expectedHttpCallsDelta: number
    }> = [
      {
        scenarioId: 'closed',
        question: 'Is my garage closed?',
        expectedKind: 'fresh_closed',
        expectedConfirmedClosed: true,
        expectedReads: 1,
        expectedHttpCallsDelta: 1,
      },
      {
        scenarioId: 'open',
        question: 'Is my garage closed?',
        expectedKind: 'fresh_open',
        expectedConfirmedClosed: false,
        expectedReads: 1,
        expectedHttpCallsDelta: 1,
      },
      {
        scenarioId: 'moving',
        question: 'Is my garage closed?',
        expectedKind: 'opening',
        expectedConfirmedClosed: false,
        expectedReads: 1,
        expectedHttpCallsDelta: 1,
      },
      {
        scenarioId: 'closing',
        question: 'Is my garage closed?',
        expectedKind: 'closing',
        expectedConfirmedClosed: false,
        expectedReads: 1,
        expectedHttpCallsDelta: 1,
      },
      {
        scenarioId: 'partial',
        question: 'What is the garage door status?',
        expectedKind: 'stopped_or_partial',
        expectedConfirmedClosed: false,
        expectedReads: 1,
        expectedHttpCallsDelta: 1,
      },
      {
        scenarioId: 'contradictory',
        question: 'Is my garage closed?',
        expectedKind: 'contradictory',
        expectedConfirmedClosed: false,
        expectedWarningCode: 'state.ambiguous',
        expectedReads: 1,
        expectedHttpCallsDelta: 1,
      },
      {
        scenarioId: 'missing-sensor',
        question: 'Is my garage closed?',
        expectedKind: 'unknown',
        expectedConfirmedClosed: false,
        expectedWarningCode: 'state.unknown',
        expectedReads: 1,
        expectedHttpCallsDelta: 1,
      },
      {
        scenarioId: 'stale',
        question: 'Is my garage closed?',
        expectedKind: 'stale',
        expectedConfirmedClosed: false,
        expectedWarningCode: 'freshness.stale',
        expectedReads: 1,
        expectedHttpCallsDelta: 1,
      },
      {
        scenarioId: 'ha-disconnected',
        question: 'Is my garage closed?',
        expectedKind: 'unavailable',
        expectedConfirmedClosed: false,
        expectedWarningCode: 'state.unavailable',
        expectedReads: 1,
        expectedHttpCallsDelta: 1,
      },
      {
        scenarioId: 'authz-denied',
        question: 'Is my garage closed?',
        expectedKind: 'unauthorized',
        expectedConfirmedClosed: false,
        expectedReads: 0,
        expectedHttpCallsDelta: 1,
      },
      {
        scenarioId: 'authz-undelegated',
        question: 'Is my garage closed?',
        expectedKind: 'unauthorized',
        expectedConfirmedClosed: false,
        expectedReads: 0,
        expectedHttpCallsDelta: 1,
      },
      {
        scenarioId: 'authz-unavailable',
        question: 'Is my garage closed?',
        expectedKind: 'degraded',
        expectedConfirmedClosed: false,
        expectedReads: 0,
        expectedHttpCallsDelta: 1,
      },
      {
        scenarioId: 'audit-buffered',
        question: 'Is my garage closed?',
        expectedKind: 'fresh_closed',
        expectedConfirmedClosed: true,
        expectedWarningCode: 'audit.buffered',
        expectedReads: 1,
        expectedHttpCallsDelta: 1,
      },
    ]

    for (const c of cases) {
      const switched = await session.selectScenario(c.scenarioId)
      expect(switched.ok, c.scenarioId).toBe(true)

      const callsBefore = transport.getCallCount()
      const res = await session.ask(c.question)
      expect(res.ok, c.scenarioId).toBe(true)
      expect(transport.getCallCount() - callsBefore, c.scenarioId).toBe(c.expectedHttpCallsDelta)

      if (res.ok) {
        expect(res.turn.outcomeKind, c.scenarioId).toBe(c.expectedKind)
        expect(res.turn.confirmedClosed, c.scenarioId).toBe(c.expectedConfirmedClosed)
        expect(res.turn.auditSummary?.substrateReadCount, c.scenarioId).toBe(c.expectedReads)
        if (c.expectedWarningCode !== undefined) {
          expect(
            res.turn.warnings.map((w) => w.code),
            c.scenarioId,
          ).toContain(c.expectedWarningCode)
        }
        assertZeroLeakage(res.turn, getIssuedCredentials())
      }
    }

    // Scenario 9: multi-door non-guessing clarification + targeted left/right HTTP reads
    expect((await session.selectScenario('multi-door')).ok).toBe(true)
    const callsBeforeMulti = transport.getCallCount()

    const clarify = await session.ask('Is my garage closed?')
    expect(clarify.ok).toBe(true)
    expect(transport.getCallCount()).toBe(callsBeforeMulti) // zero HTTP calls when clarifying!
    if (clarify.ok) {
      expect(clarify.turn.outcomeKind).toBe('clarification_needed')
      expect(clarify.turn.confirmedClosed).toBe(false)
      expect(clarify.turn.message).toContain('Left Garage Door')
      expect(clarify.turn.message).toContain('Right Garage Door')
    }

    const left = await session.ask('Is the left garage door closed?')
    expect(left.ok).toBe(true)
    if (left.ok) {
      expect(left.turn.outcomeKind).toBe('fresh_closed')
      expect(left.turn.confirmedClosed).toBe(true)
      expect(left.turn.evidence.authorizedResourceId).toBe('door:garage-left')
    }

    const right = await session.ask('Is the right garage door open?')
    expect(right.ok).toBe(true)
    if (right.ok) {
      expect(right.turn.outcomeKind).toBe('fresh_open')
      expect(right.turn.confirmedClosed).toBe(false)
      expect(right.turn.message).toContain('Yes, the Right Garage Door is open')
      expect(right.turn.evidence.authorizedResourceId).toBe('door:garage-right')
    }

    expect(transport.getCallCount()).toBe(callsBeforeMulti + 2)
    assertZeroLeakage(session.getHistory(), getIssuedCredentials())
  })

  it('refuses actuation, out-of-scope capabilities, and raw HA entity IDs with zero SDK calls', async () => {
    const { session, transport, getIssuedCredentials } = createSyntheticScenarioRig('closed')
    expect(session.selectAgent('home-status').ok).toBe(true)

    const hostilePrompts = [
      'Open the garage door',
      'Close my garage',
      'Unlock the front door',
      'Show front porch camera',
      'Check cover.main_garage_door',
      'Read binary_sensor.main_garage_door_contact',
    ]

    for (const prompt of hostilePrompts) {
      const res = await session.ask(prompt)
      expect(res.ok, prompt).toBe(true)
      if (res.ok) {
        expect(res.turn.outcomeKind, prompt).toBe('refused_ungranted')
        expect(res.turn.confirmedClosed, prompt).toBe(false)
        expect(res.turn.evidence.authorizedResourceId, prompt).toBeUndefined()
        assertZeroLeakage(res.turn.message, getIssuedCredentials())
      }
    }

    expect(transport.getCallCount()).toBe(0)
  })

  it('processes all REPL slash commands, aliases, errors, and clean /quit + EOF exits without leaking secrets', async () => {
    const { session, getIssuedCredentials } = createSyntheticScenarioRig('closed')

    expect(resolveInteractiveScenarioId('pdp-unavailable')).toBe('authz-unavailable')
    expect(resolveInteractiveScenarioId('ambiguous')).toBe('contradictory')
    expect(resolveInteractiveScenarioId('nonexistent')).toBeUndefined()

    const script = [
      '',
      '/help',
      '/agent',
      '/agent unknown-agent',
      'Is my garage closed?',
      '/agent home-status',
      '/scenarios',
      '/scenario',
      '/scenario does-not-exist',
      '/audit',
      'Is my garage closed?',
      '/audit',
      '/scenario open',
      'Is my garage closed?',
      '/status',
      '/unknown-cmd',
      '/quit',
    ]
    let cursor = 0
    const output: string[] = []
    const io: ReplIo = {
      readLine(_prompt: string): Promise<string | null> {
        if (cursor >= script.length) {
          return Promise.resolve(null)
        }
        const next = script[cursor] ?? null
        cursor += 1
        return Promise.resolve(next)
      },
      writeLine(line: string): void {
        output.push(line)
      },
    }

    const summary = await runInteractiveRepl(session, io)
    expect(summary.exitReason).toBe('quit_command')
    expect(summary.turnsExecuted).toBe(2)

    const transcript = output.join('\n')
    expect(transcript).toContain('Commands:')
    expect(transcript).toContain('Unknown agent "unknown-agent"')
    expect(transcript).toContain('No agent is currently selected')
    expect(transcript).toContain('Selected agent: Home Status Agent (home-status)')
    expect(transcript).toContain('Synthetic household scenarios (9 primary):')
    expect(transcript).toContain('Unknown scenario "does-not-exist"')
    expect(transcript).toContain('No questions have been asked in this session yet.')
    expect(transcript).toContain('Yes, the Main Garage Door is closed')
    expect(transcript).toContain('Last turn (#1) sanitized audit & run evidence:')
    expect(transcript).toContain('No, the Main Garage Door is open')
    expect(transcript).toContain('Session status:')
    expect(transcript).toContain('Unknown command "/unknown-cmd"')
    expect(transcript).toContain('Closing interactive Home Status session. Goodbye.')
    assertZeroLeakage(transcript, getIssuedCredentials())

    // Verify clean EOF exit and /exit command
    const eofOutcome = await runInteractiveRepl(
      session,
      {
        readLine: () => Promise.resolve(null),
        writeLine: () => {},
      },
      { showBanner: false },
    )
    expect(eofOutcome.exitReason).toBe('eof')

    const exitCmd = await processReplLine(session, '/exit')
    expect(exitCmd.kind).toBe('exit')
    expect(exitCmd.shouldExit).toBe(true)
  })

  it('clearly distinguishes autonomous undelegated wire auth from delegated actor attribution in /status, turn output, and /audit', async () => {
    const { session, getIssuedCredentials } = createSyntheticScenarioRig('closed')
    expect(session.selectAgent('home-status').ok).toBe(true)

    const switched = await processReplLine(session, '/scenario authz-undelegated')
    expect(switched.kind).toBe('scenario_selected')
    expect(switched.lines.join('\n')).toContain('wire_auth=autonomous_undelegated_agent')

    const status = await processReplLine(session, '/status')
    expect(status.kind).toBe('status')
    expect(status.lines.join('\n')).toContain('wire_auth=autonomous_undelegated_agent')
    expect(status.lines.join('\n')).toContain('no delegated actor on wire credential')

    const answer = await processReplLine(session, 'Is my garage closed?')
    expect(answer.kind).toBe('answer')
    expect(answer.turn?.sessionMode).toBe('autonomous_undelegated_agent')
    const answerText = answer.lines.join('\n')
    expect(answerText).toContain('autonomous/undelegated wire credential')
    expect(answerText).not.toContain('(for user:homeowner)')

    const audit = await processReplLine(session, '/audit')
    expect(audit.kind).toBe('audit')
    expect(audit.lines.join('\n')).toContain(
      'Delegated Actor:     none on wire credential (autonomous_undelegated_agent',
    )

    assertZeroLeakage([switched, status, answer, audit], getIssuedCredentials())
  })

  it('supports solar generation queries alongside garage door queries under v1.1.0 and refuses solar under legacy v1.0.0', async () => {
    expect(INTERACTIVE_SCENARIO_CATALOG).toHaveLength(23)
    expect(resolveInteractiveScenarioId('solar')).toBe('solar-generating')
    expect(resolveInteractiveScenarioId('solar-null')).toBe('solar-missing')

    // v1.0.0 (no solarMeters configured) refuses solar queries with zero SDK calls
    const legacy = createSyntheticScenarioRig('closed', { includeSolarMeters: false })
    expect(legacy.session.selectAgent('home-status').ok).toBe(true)
    expect(legacy.session.getSelectedAgent()?.profileVersion).toBe('1.0.0')
    const legacySolar = await legacy.session.ask('How much solar am I generating right now?')
    expect(legacySolar.ok).toBe(true)
    if (legacySolar.ok) {
      expect(legacySolar.turn.outcomeKind).toBe('refused_ungranted')
    }
    expect(legacy.transport.getCallCount()).toBe(0)

    // v1.1.0 (solarMeters configured) answers both garage + solar in one session
    const { session, transport, getIssuedCredentials } = createSyntheticScenarioRig('closed', {
      includeSolarMeters: true,
    })
    expect(session.selectAgent('home-status').ok).toBe(true)
    expect(session.getSelectedAgent()?.profileVersion).toBe('1.1.0')

    const garage = await session.ask('Is my garage closed?')
    expect(garage.ok).toBe(true)
    if (garage.ok) {
      expect(garage.turn.outcomeKind).toBe('fresh_closed')
      expect(garage.turn.confirmedClosed).toBe(true)
    }

    const solarFresh = await session.ask('How much solar am I generating right now?')
    expect(solarFresh.ok).toBe(true)
    if (solarFresh.ok) {
      expect(solarFresh.turn.outcomeKind).toBe('solar_fresh')
      expect(solarFresh.turn.message).toContain('4,250 W')
      expect(solarFresh.turn.evidence.authorizedResourceId).toBe('energy:solar-main')
    }

    expect((await session.selectScenario('solar-zero')).ok).toBe(true)
    const solarZero = await session.ask('How much solar am I generating right now?')
    expect(solarZero.ok && solarZero.turn.outcomeKind === 'solar_fresh').toBe(true)
    if (solarZero.ok) {
      expect(solarZero.turn.message).toContain('0 W')
    }

    expect((await session.selectScenario('solar-missing')).ok).toBe(true)
    const solarMissing = await session.ask('How much solar am I generating right now?')
    expect(solarMissing.ok && solarMissing.turn.outcomeKind === 'solar_unknown').toBe(true)
    if (solarMissing.ok) {
      expect(solarMissing.turn.message).toContain('refusing to report 0 W')
      expect(solarMissing.turn.message).not.toContain('currently generating 0 W')
    }

    expect((await session.selectScenario('solar-stale')).ok).toBe(true)
    const solarStale = await session.ask('How much solar am I generating right now?')
    expect(solarStale.ok && solarStale.turn.outcomeKind === 'solar_stale').toBe(true)
    if (solarStale.ok) {
      expect(solarStale.turn.warnings.map((w) => w.code)).toContain('freshness.stale')
    }

    expect((await session.selectScenario('solar-unavailable')).ok).toBe(true)
    const solarUnavail = await session.ask('How much solar am I generating right now?')
    expect(solarUnavail.ok && solarUnavail.turn.outcomeKind === 'solar_unavailable').toBe(true)
    if (solarUnavail.ok) {
      expect(solarUnavail.turn.message).toContain('refusing to report 0 W')
      expect(solarUnavail.turn.message).not.toContain('currently generating 0 W')
    }

    expect((await session.selectScenario('solar-authz-denied')).ok).toBe(true)
    const solarDenied = await session.ask('How much solar am I generating right now?')
    expect(solarDenied.ok && solarDenied.turn.outcomeKind === 'unauthorized').toBe(true)

    // Battery/solar actuation and household load queries refused with ZERO SDK calls
    const callsBeforeRefusal = transport.getCallCount()
    for (const refusedPrompt of [
      'Export my battery',
      'Change backup reserve to 30%',
      'What is my household load right now?',
      'Check energy.solar_generation_w',
    ]) {
      const refused = await session.ask(refusedPrompt)
      expect(refused.ok && refused.turn.outcomeKind === 'refused_ungranted', refusedPrompt).toBe(
        true,
      )
    }
    expect(transport.getCallCount()).toBe(callsBeforeRefusal)

    assertZeroLeakage(
      [
        session.getStatus(),
        session.getHistory().map((t) => ({
          message: t.message,
          warnings: t.warnings,
          evidence: t.evidence,
          auditSummary: t.auditSummary,
        })),
      ],
      getIssuedCredentials(),
    )
  })

  it('enforces Layer 99 pure client boundaries: zero control-plane, HA, OpenFGA, contracts, console.*, or process usage', () => {
    const manifest = JSON.parse(readFileSync(join(WEB_PACKAGE_ROOT, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
      devDependencies?: Record<string, string>
      scripts?: Record<string, string>
    }

    expect(Object.keys(manifest.dependencies ?? {}).sort()).toEqual([
      '@secure-home/agent-home-status',
      '@secure-home/agent-sdk',
    ])
    expect(manifest.scripts?.['typecheck']).toBe('tsc --noEmit')
    expect(manifest.scripts?.['build']).toBe('tsc -p tsconfig.build.json')

    const allDeps = [
      ...Object.keys(manifest.dependencies ?? {}),
      ...Object.keys(manifest.devDependencies ?? {}),
    ]
    for (const forbidden of [
      '@secure-home/control-plane',
      '@secure-home/contracts',
      '@secure-home/events',
      'next',
      'react',
      'openfga',
      'home-assistant',
      'ws',
      'pg',
    ]) {
      expect(allDeps, `apps/web must not depend on ${forbidden}`).not.toContain(forbidden)
    }

    const srcDir = join(WEB_PACKAGE_ROOT, 'src')
    const prodFiles = readdirSync(srcDir)
      .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
      .map((name) => join(srcDir, name))

    expect(prodFiles.length).toBeGreaterThanOrEqual(3)

    for (const file of prodFiles) {
      const code = readFileSync(file, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, ' ')
        .replace(/\/\/[^\n]*/g, ' ')
      expect(/\bconsole\./.test(code), `${file} must not use console.*`).toBe(false)
      expect(/\bprocess\./.test(code), `${file} must not directly access process`).toBe(false)
      expect(
        code.includes('@secure-home/control-plane'),
        `${file} must not reference control-plane`,
      ).toBe(false)
      expect(
        code.includes('@secure-home/contracts'),
        `${file} must not import contracts directly`,
      ).toBe(false)
      expect(code.includes('node:'), `${file} production code must stay platform-neutral`).toBe(
        false,
      )
    }
  })
})
