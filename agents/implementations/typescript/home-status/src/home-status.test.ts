/**
 * Comprehensive unit, profile-conformance, deterministic intent/refusal,
 * non-collapsed outcome wording, audit-evidence join, and architecture boundary
 * test suite for `@secure-home/agent-home-status` (GitHub Issue #37,
 * Assignment 9 Track 4).
 */
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  AGENT_SDK_CAPABILITY_CATALOG,
  createHouseholdAgentSdk,
  createSyntheticAgentSdkTransport,
  createSyntheticJsonResponse,
  createSyntheticProblemResponse,
  GARAGE_DOOR_STATE_TOOL_DECLARATION,
  SOLAR_GENERATION_STATE_TOOL_DECLARATION,
  type HouseholdAgentSdk,
} from '@secure-home/agent-sdk'
import {
  ExecutionProfile,
  RESPONSE_ENVELOPE_VERSION,
  type ExecutionProfileT,
  type GarageDoorStateOutcomeT,
  type GarageDoorStateResourceResponseT,
  type ProblemDetailsT,
  type ResponseWarningT,
  type SolarGenerationStateOutcomeT,
  type SolarGenerationStateResourceResponseT,
} from '@secure-home/contracts'
import {
  ambiguousStateWarning,
  createBindingFailureProblem,
  createDegradedRefusalProblem,
  createDeniedProblem,
  createProblemDetails,
  createStateObservationProblem,
  createValidationProblem,
  staleFreshnessWarning,
  unavailableStateWarning,
  unknownStateWarning,
} from '@secure-home/errors'
import { describe, expect, it } from 'vitest'

import {
  computeExecutionProfileDigest,
  createHomeStatusAgent,
  HOME_STATUS_EXECUTION_PROFILE_RAW_JSON,
  HOME_STATUS_EXECUTION_PROFILE_V1_1_RAW_JSON,
  HOME_STATUS_OFFLINE_ADAPTER_ID,
  HOME_STATUS_OFFLINE_PLACEHOLDER_IMAGE_DIGEST,
  HOME_STATUS_PRINCIPAL_SUB,
  HOME_STATUS_PROFILE_NAME,
  HOME_STATUS_PROFILE_V1_1_VERSION,
  HOME_STATUS_PROFILE_VERSION,
  HOME_STATUS_REQUIRED_CAPABILITY,
  HOME_STATUS_REQUIRED_TOOL,
  HOME_STATUS_SOLAR_CAPABILITY,
  HOME_STATUS_SOLAR_TOOL,
  HOME_STATUS_V1_1_OFFLINE_PLACEHOLDER_IMAGE_DIGEST,
  HomeStatusAgent,
  HomeStatusAgentConfigurationError,
  loadHomeStatusExecutionProfile,
  loadHomeStatusExecutionProfileV1_1,
  renderSpokenHomeStatusResponse,
  resolveHomeStatusIntent,
  stripLeadingWakeWordPrefix,
  validateHomeStatusProfileGrant,
  type HomeStatusDoorCatalogEntry,
  type HomeStatusSolarMeterCatalogEntry,
  type TrustedAgentRunContext,
} from './index.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const PACKAGE_DIR = join(HERE, '..')
const REPO_ROOT = join(PACKAGE_DIR, '..', '..', '..', '..')
const COMMITTED_PROFILE_PATH = join(
  REPO_ROOT,
  'profiles',
  'household',
  'home-status',
  'v1.0.0.json',
)
const COMMITTED_PROFILE_V1_1_PATH = join(
  REPO_ROOT,
  'profiles',
  'household',
  'home-status',
  'v1.1.0.json',
)

const TEST_BASE_URL = 'http://127.0.0.1:4200'
const TEST_BEARER_CREDENTIAL = [
  Buffer.from('{"alg":"EdDSA"}', 'utf8').toString('base64url'),
  Buffer.from('{"sub":"agent:home-status","act":{"sub":"user:homeowner"}}', 'utf8').toString(
    'base64url',
  ),
  'offline-unit-test-signature',
].join('.')

const SINGLE_DOOR_CATALOG: readonly HomeStatusDoorCatalogEntry[] = Object.freeze([
  Object.freeze({
    doorId: 'door:garage-main',
    displayName: 'Main garage door',
    aliases: Object.freeze(['main garage', 'garage door']),
    canonicalEntityIds: Object.freeze(['entity:garage-main-cover', 'entity:garage-main-contact']),
  }),
])

const MULTI_DOOR_CATALOG: readonly HomeStatusDoorCatalogEntry[] = Object.freeze([
  Object.freeze({
    doorId: 'door:garage-left',
    displayName: 'Left garage door',
    aliases: Object.freeze(['left garage']),
    canonicalEntityIds: Object.freeze(['entity:garage-left-cover', 'entity:garage-left-contact']),
  }),
  Object.freeze({
    doorId: 'door:garage-right',
    displayName: 'Right garage door',
    aliases: Object.freeze(['right garage']),
    canonicalEntityIds: Object.freeze(['entity:garage-right-cover', 'entity:garage-right-contact']),
  }),
])

function makeDoorResource(doorId = 'door:garage-main') {
  return {
    kind: 'device' as const,
    id: doorId,
    sensitivity: 'household-sensitive' as const,
    home_id: 'home:primary',
    area_id: 'area:garage',
    capability_class: 'capability:garage_door',
  }
}

function makeGarageResponse(
  outcome: GarageDoorStateOutcomeT,
  options: {
    readonly requestId?: string
    readonly correlationId?: string
    readonly causationId?: string
    readonly warnings?: readonly ResponseWarningT[]
  } = {},
): GarageDoorStateResourceResponseT {
  return {
    kind: 'resource',
    data: outcome,
    meta: {
      operation_id: GARAGE_DOOR_STATE_TOOL_DECLARATION.operationId,
      request_id: options.requestId ?? 'req-hs-001',
      correlation_id: options.correlationId ?? 'corr-hs-001',
      ...(options.causationId !== undefined ? { causation_id: options.causationId } : {}),
      generated_at: '2026-08-06T12:00:10.000Z',
      schema_version: RESPONSE_ENVELOPE_VERSION,
      warnings: [...(options.warnings ?? [])],
    },
  }
}

function makeTrustedRunContext(
  overrides: Partial<TrustedAgentRunContext> = {},
): TrustedAgentRunContext {
  const profile = overrides.profile ?? loadHomeStatusExecutionProfile()
  const profileDigest = overrides.profileDigest ?? computeExecutionProfileDigest(profile)
  return Object.freeze({
    runId: overrides.runId ?? 'run-home-status-001',
    profile,
    profileDigest,
    delegatedActorSub: overrides.delegatedActorSub ?? 'user:homeowner',
    correlationId: overrides.correlationId ?? 'corr-home-status-001',
    ...(overrides.requestId !== undefined ? { requestId: overrides.requestId } : {}),
    ...(overrides.causationId !== undefined ? { causationId: overrides.causationId } : {}),
  })
}

function cloneProfile(): ExecutionProfileT {
  return structuredClone(loadHomeStatusExecutionProfile())
}

describe('@secure-home/agent-home-status — Versioned Read-Only Execution Profile (v1.0.0)', () => {
  it('matches profiles/household/home-status/v1.0.0.json byte-for-byte and validates strictly through ExecutionProfile.parse', () => {
    const diskBytes = readFileSync(COMMITTED_PROFILE_PATH, 'utf8')
    expect(HOME_STATUS_EXECUTION_PROFILE_RAW_JSON).toBe(diskBytes)

    const diskParsed = ExecutionProfile.parse(JSON.parse(diskBytes) as unknown)
    const loaded = loadHomeStatusExecutionProfile()

    expect(loaded).toEqual(diskParsed)
    expect(loaded.identity).toEqual({
      name: HOME_STATUS_PROFILE_NAME,
      version: HOME_STATUS_PROFILE_VERSION,
    })
    expect(loaded.execution).toEqual({
      routing_class: 'R0',
      model_route: 'none',
      fallback: 'refuse',
    })
    expect(loaded.capability).toEqual({
      tools: [HOME_STATUS_REQUIRED_TOOL],
      mounts: [],
      network: {
        default: 'deny',
        granted_destinations: [],
      },
      credentials: [],
    })
    expect(loaded.principal).toEqual({
      sub: HOME_STATUS_PRINCIPAL_SUB,
      actor_required: true,
    })
    expect(loaded.runtime).toEqual({
      image_digest: HOME_STATUS_OFFLINE_PLACEHOLDER_IMAGE_DIGEST,
      adapter: HOME_STATUS_OFFLINE_ADAPTER_ID,
    })
    expect(loaded.runtime.adapter).not.toBe(loaded.principal.sub)
    expect(loaded.knowledge).toEqual({ selection: 'home-status-default' })
    expect(Object.isFrozen(loaded)).toBe(true)

    const grantCheck = validateHomeStatusProfileGrant(loaded)
    expect(grantCheck.ok).toBe(true)
    if (grantCheck.ok) {
      expect(grantCheck.grantedTool).toBe('garage.getDoorState')
      expect(grantCheck.grantedCapability).toBe('household.garage.read')
      expect(grantCheck.profileDigest).toBe(computeExecutionProfileDigest(diskParsed))
    }
  })

  it('computes deterministic, key-order-invariant SHA-256 digests that change on any semantic edit', () => {
    const profileA = loadHomeStatusExecutionProfile()
    const profileB = loadHomeStatusExecutionProfile()
    const digestA = computeExecutionProfileDigest(profileA)
    const digestB = computeExecutionProfileDigest(profileB)

    expect(digestA).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(digestA).toBe(digestB)

    // Reorder top-level keys — canonical digest must remain identical.
    const reordered = {
      evidence: profileA.evidence,
      knowledge: profileA.knowledge,
      principal: profileA.principal,
      limits: profileA.limits,
      execution: profileA.execution,
      capability: profileA.capability,
      runtime: profileA.runtime,
      identity: profileA.identity,
      contract_version: profileA.contract_version,
      contract_id: profileA.contract_id,
    } satisfies ExecutionProfileT
    expect(computeExecutionProfileDigest(reordered)).toBe(digestA)

    // Mutate one field — digest must change.
    const mutated = cloneProfile()
    mutated.limits.wall_clock_seconds = 30
    expect(computeExecutionProfileDigest(mutated)).not.toBe(digestA)
  })

  it('proves knowledge selection never grants capabilities and refuses every widened or non-R0 profile', async () => {
    const transport = createSyntheticAgentSdkTransport(() => {
      throw new Error('SDK transport must never be invoked when profile grant fails')
    })
    const sdk = createHouseholdAgentSdk({
      baseUrl: TEST_BASE_URL,
      tokenProvider: () => TEST_BEARER_CREDENTIAL,
      transport,
    })
    const agent = createHomeStatusAgent({ sdk, doorCatalog: SINGLE_DOOR_CATALOG })

    // 1. Empty capability.tools even with knowledge.selection = 'home-status-default'
    const emptyCapProfile = cloneProfile()
    emptyCapProfile.capability.tools = []
    expect(validateHomeStatusProfileGrant(emptyCapProfile).ok).toBe(false)

    // 2. Knowledge group trying to smuggle tools fails strict ExecutionProfile schema
    const knowledgeWithTools = {
      ...cloneProfile(),
      knowledge: { selection: 'home-status-default', tools: ['garage.getDoorState'] },
    }
    expect(ExecutionProfile.safeParse(knowledgeWithTools).success).toBe(false)
    expect(validateHomeStatusProfileGrant(knowledgeWithTools).ok).toBe(false)

    // 3. Additional actuation/camera/lock tool grant refused fail-closed
    const widenedProfile = cloneProfile()
    widenedProfile.capability.tools = ['garage.getDoorState', 'garage.openDoor']

    // 4. Non-R0 routing class refused
    const r1Profile = cloneProfile()
    r1Profile.execution.routing_class = 'R1'

    // 5. Non-none model_route refused
    const llmProfile = cloneProfile()
    llmProfile.execution.model_route = 'local-llm'

    // 6. Non-refuse fallback refused
    const fallbackProfile = cloneProfile()
    fallbackProfile.execution.fallback = 'escalate-r2'

    // 7. Autonomous actor_required: false refused
    const autonomousProfile = cloneProfile()
    autonomousProfile.principal.actor_required = false

    // 8. Wrong principal refused
    const wrongPrincipalProfile = cloneProfile()
    wrongPrincipalProfile.principal.sub = 'agent:rogue'

    // 9a. Writable filesystem mount refused
    const writableMountProfile = cloneProfile()
    writableMountProfile.capability.mounts = [{ path: '/tmp', posture: 'read_write' }]

    // 9b. Arbitrary read_only filesystem mount ALSO refused (mounts must be [])
    const readOnlyMountProfile = cloneProfile()
    readOnlyMountProfile.capability.mounts = [{ path: '/etc/shadow', posture: 'read_only' }]

    // 10. External network destination refused
    const externalEgressProfile = cloneProfile()
    externalEgressProfile.capability.network.granted_destinations = [
      { host: 'api.example.com', port: 443 },
    ]

    // 11. Unexpected credential environment reference refused
    const credentialGrantProfile = cloneProfile()
    credentialGrantProfile.capability.credentials = [{ env_var: 'HOME_STATUS_API_KEY' }]

    // 12. Pinned profile version mismatch refused
    const wrongVersionProfile = cloneProfile()
    wrongVersionProfile.identity.version = '9.9.9'

    const deniedProfiles: readonly ExecutionProfileT[] = [
      emptyCapProfile,
      widenedProfile,
      r1Profile,
      llmProfile,
      fallbackProfile,
      autonomousProfile,
      wrongPrincipalProfile,
      writableMountProfile,
      readOnlyMountProfile,
      externalEgressProfile,
      credentialGrantProfile,
      wrongVersionProfile,
    ]

    for (const badProfile of deniedProfiles) {
      const check = validateHomeStatusProfileGrant(badProfile)
      expect(check.ok).toBe(false)

      const result = await agent.ask(
        'Is my garage closed?',
        makeTrustedRunContext({
          profile: badProfile,
          profileDigest: computeExecutionProfileDigest(badProfile),
        }),
      )
      expect(result.kind).toBe('profile_denied')
      expect(result.confirmedClosed).toBe(false)
      expect(result.sdkResult).toBeUndefined()
      expect(result.evidence.authorizedResourceId).toBeUndefined()
      expect(result.evidence.canonicalSourceEntityIds).toEqual([])
      expect(result.evidence.outcomeKind).toBe('profile_denied')
    }

    // 12b. Non-deny network default (`network.default: 'allow'`) refused at schema & grant boundary
    const allowNetworkProfile = {
      ...cloneProfile(),
      capability: {
        ...cloneProfile().capability,
        network: {
          default: 'allow',
          granted_destinations: [],
        },
      },
    }
    expect(ExecutionProfile.safeParse(allowNetworkProfile).success).toBe(false)
    expect(validateHomeStatusProfileGrant(allowNetworkProfile).ok).toBe(false)
    const allowNetworkResult = await agent.ask(
      'Is my garage closed?',
      makeTrustedRunContext({
        profile: allowNetworkProfile as unknown as ExecutionProfileT,
        profileDigest: computeExecutionProfileDigest(loadHomeStatusExecutionProfile()),
      }),
    )
    expect(allowNetworkResult.kind).toBe('profile_denied')
    expect(allowNetworkResult.confirmedClosed).toBe(false)

    // 12c. Circular object references fail closed cleanly (NEVER throw RangeError)
    const circularProfile: Record<string, unknown> = { ...cloneProfile() }
    circularProfile['self'] = circularProfile
    const circularCheck = validateHomeStatusProfileGrant(circularProfile)
    expect(circularCheck.ok).toBe(false)
    expect(() =>
      computeExecutionProfileDigest(circularProfile as unknown as ExecutionProfileT),
    ).toThrow(TypeError)

    const circularContext: Record<string, unknown> = { ...makeTrustedRunContext() }
    circularContext['self'] = circularContext
    const circularResult = await agent.ask(
      'Is my garage closed?',
      circularContext as unknown as TrustedAgentRunContext,
    )
    expect(circularResult.kind).toBe('profile_denied')
    expect(circularResult.confirmedClosed).toBe(false)

    // 11. Mismatched profileDigest refused
    const validProfile = loadHomeStatusExecutionProfile()
    const badDigestResult = await agent.ask(
      'Is my garage closed?',
      makeTrustedRunContext({
        profile: validProfile,
        profileDigest: `sha256:${'f'.repeat(64)}`,
      }),
    )
    expect(badDigestResult.kind).toBe('profile_denied')
    expect(badDigestResult.confirmedClosed).toBe(false)

    // 12. Missing or non-human delegatedActorSub refused
    for (const badActor of ['', 'agent:home-status', 'service:control-plane', 'unauthenticated']) {
      const badActorResult = await agent.ask(
        'Is my garage closed?',
        makeTrustedRunContext({ delegatedActorSub: badActor }),
      )
      expect(badActorResult.kind, `actor=${JSON.stringify(badActor)}`).toBe('profile_denied')
      expect(badActorResult.confirmedClosed).toBe(false)
    }

    // 13. Extra unexpected context fields or prototype keys refused
    const protoContext = JSON.parse(
      `{"__proto__":{"polluted":true},${JSON.stringify(makeTrustedRunContext()).slice(1)}`,
    ) as TrustedAgentRunContext
    const protoResult = await agent.ask('Is my garage closed?', protoContext)
    expect(protoResult.kind).toBe('profile_denied')

    // Zero SDK calls across EVERY profile/context denial!
    expect(transport.getCallCount()).toBe(0)
  })
})

describe('@secure-home/agent-home-status — Door Catalog Construction Hardening', () => {
  it('rejects raw HA entity IDs, non-door resources, duplicates, and invalid catalog configurations', () => {
    const transport = createSyntheticAgentSdkTransport(() => {
      throw new Error('Transport should not be called')
    })
    const sdk = createHouseholdAgentSdk({
      baseUrl: TEST_BASE_URL,
      tokenProvider: () => TEST_BEARER_CREDENTIAL,
      transport,
    })

    const arrayWithProtoKey = [
      { doorId: 'door:garage-main', displayName: 'Main garage door', aliases: [] },
    ]
    Object.defineProperty(arrayWithProtoKey, 'constructor', {
      value: 'tampered',
      configurable: true,
    })

    const aliasesWithProtoKey: string[] = ['main garage']
    Object.defineProperty(aliasesWithProtoKey, 'prototype', {
      value: 'tampered',
      configurable: true,
    })

    const entitiesWithProtoKey: string[] = ['entity:garage-main-cover']
    Object.defineProperty(entitiesWithProtoKey, '__proto__', {
      value: 'tampered',
      configurable: true,
    })

    const badCatalogs: readonly unknown[] = [
      [],
      arrayWithProtoKey,
      [{ doorId: 'cover.garage_main', displayName: 'Main garage door', aliases: [] }],
      [{ doorId: 'cover.main_garage_door', displayName: 'Main garage door', aliases: [] }],
      [{ doorId: 'door:cover.garage_main', displayName: 'Main garage door', aliases: [] }],
      [{ doorId: 'lock:front-door', displayName: 'Front door', aliases: [] }],
      [{ doorId: 'camera:front-porch', displayName: 'Front porch', aliases: [] }],
      [{ doorId: 'door:garage-main', displayName: '__proto__', aliases: [] }],
      [{ doorId: 'door:garage-main', displayName: 'constructor', aliases: [] }],
      [{ doorId: 'door:garage-main', displayName: 'Prototype', aliases: [] }],
      [
        {
          doorId: 'door:garage-main',
          displayName: 'Main cover.garage_main',
          aliases: [],
        },
      ],
      [
        {
          doorId: 'door:garage-main',
          displayName: 'Main garage door',
          aliases: ['cover.garage_main'],
        },
      ],
      [
        {
          doorId: 'door:garage-main',
          displayName: 'Main garage door',
          aliases: ['__proto__'],
        },
      ],
      [
        {
          doorId: 'door:garage-main',
          displayName: 'Main garage door',
          aliases: ['constructor'],
        },
      ],
      [
        {
          doorId: 'door:garage-main',
          displayName: 'Main garage door',
          aliases: ['prototype'],
        },
      ],
      [
        {
          doorId: 'door:garage-main',
          displayName: 'Main garage door',
          aliases: aliasesWithProtoKey,
        },
      ],
      [
        {
          doorId: 'door:garage-main',
          displayName: 'Main garage door',
          aliases: [],
          canonicalEntityIds: ['cover.main_garage_door'],
        },
      ],
      [
        {
          doorId: 'door:garage-main',
          displayName: 'Main garage door',
          aliases: [],
          canonicalEntityIds: ['entity:cover.garage_main'],
        },
      ],
      [
        {
          doorId: 'door:garage-main',
          displayName: 'Main garage door',
          aliases: [],
          canonicalEntityIds: ['lock:front-door'],
        },
      ],
      [
        {
          doorId: 'door:garage-main',
          displayName: 'Main garage door',
          aliases: [],
          canonicalEntityIds: ['door:garage-main'],
        },
      ],
      [
        {
          doorId: 'door:garage-main',
          displayName: 'Main garage door',
          aliases: [],
          canonicalEntityIds: entitiesWithProtoKey,
        },
      ],
      [
        { doorId: 'door:garage-main', displayName: 'Main garage door', aliases: [] },
        { doorId: 'door:garage-main', displayName: 'Other garage door', aliases: [] },
      ],
      [
        { doorId: 'door:garage-left', displayName: 'Garage door', aliases: [] },
        { doorId: 'door:garage-right', displayName: 'garage door', aliases: [] },
      ],
    ]

    for (const catalog of badCatalogs) {
      expect(
        () =>
          createHomeStatusAgent({
            sdk,
            doorCatalog: catalog as readonly HomeStatusDoorCatalogEntry[],
          }),
        `expected rejection for ${JSON.stringify(catalog)}`,
      ).toThrow(HomeStatusAgentConfigurationError)
    }

    const validAgent = new HomeStatusAgent({ sdk, doorCatalog: SINGLE_DOOR_CATALOG })
    expect(validAgent).toBeInstanceOf(HomeStatusAgent)
    expect(Object.isFrozen(validAgent)).toBe(true)
    expect(validAgent.profileName).toBe(HOME_STATUS_PROFILE_NAME)
    expect(validAgent.profileVersion).toBe(HOME_STATUS_PROFILE_VERSION)
  })
})

describe('@secure-home/agent-home-status — Deterministic Intent, Multi-Door Non-Guessing & Refusals', () => {
  it('resolves natural-language single-door queries deterministically without an LLM', async () => {
    const requestedDoorIds: string[] = []
    const transport = createSyntheticAgentSdkTransport(({ doorId, correlationId, requestId }) => {
      if (doorId !== undefined) {
        requestedDoorIds.push(doorId)
      }
      return createSyntheticJsonResponse(
        200,
        makeGarageResponse(
          {
            outcome: 'known',
            resource: makeDoorResource(doorId ?? 'door:garage-main'),
            value: { position: 'closed' },
            freshness: {
              status: 'fresh',
              observed_at: '2026-08-06T12:00:00.000Z',
              received_at: '2026-08-06T12:00:01.000Z',
              max_age_seconds: 60,
            },
          },
          {
            ...(correlationId !== undefined ? { correlationId } : {}),
            ...(requestId !== undefined ? { requestId } : {}),
            causationId: 'evt-state-read-single',
          },
        ),
      )
    })

    const sdk = createHouseholdAgentSdk({
      baseUrl: TEST_BASE_URL,
      tokenProvider: () => TEST_BEARER_CREDENTIAL,
      transport,
    })
    const agent = createHomeStatusAgent({ sdk, doorCatalog: SINGLE_DOOR_CATALOG })
    const runContext = makeTrustedRunContext()

    const questions: ReadonlyArray<{ readonly q: string; readonly expectedPrefix: string }> = [
      { q: 'Is my garage closed?', expectedPrefix: 'Yes, the Main garage door is closed' },
      { q: 'Is my garage shut?', expectedPrefix: 'Yes, the Main garage door is closed' },
      { q: 'Is my garage open?', expectedPrefix: 'No, the Main garage door is closed (not open;' },
      { q: 'What is the garage door status?', expectedPrefix: 'The Main garage door is closed' },
      { q: 'Check the main garage door', expectedPrefix: 'The Main garage door is closed' },
      { q: 'Status of main garage', expectedPrefix: 'The Main garage door is closed' },
      { q: 'Did I leave my garage open?', expectedPrefix: 'No, the Main garage door is closed' },
      { q: 'Was the garage left open?', expectedPrefix: 'No, the Main garage door is closed' },
      { q: 'Is the garage door opening?', expectedPrefix: 'The Main garage door is closed' },
      { q: 'Is the garage door closing?', expectedPrefix: 'The Main garage door is closed' },
      { q: 'Is the garage close to closing?', expectedPrefix: 'The Main garage door is closed' },
      { q: 'Check door:garage-main status', expectedPrefix: 'The Main garage door is closed' },
      { q: 'Check door:garage-main.', expectedPrefix: 'The Main garage door is closed' },
    ]

    for (const entry of questions) {
      const result = await agent.ask(entry.q, runContext)
      expect(result.kind, entry.q).toBe('fresh_closed')
      expect(result.confirmedClosed, entry.q).toBe(true)
      expect(result.message, entry.q).toContain(entry.expectedPrefix)
      expect(result.resolvedDoor?.doorId).toBe('door:garage-main')
    }

    expect(requestedDoorIds).toEqual(Array(questions.length).fill('door:garage-main'))

    // Single-door catalog refuses to guess on unmatched directional qualifiers
    // AND on explicit unknown canonical `door:*` resource IDs (0 SDK calls,
    // zero disclosure of unknown IDs).
    for (const unknownDoorQuestion of [
      'Is the left garage door closed?',
      'Is door:garage-workshop closed?',
      'Is door:garage-guest open?',
      'Is door:garage-2 closed?',
      'Check door:garage-barn status',
      'Is door:garage-main and door:garage-workshop closed?',
    ]) {
      const unmatched = await agent.ask(unknownDoorQuestion, runContext)
      expect(unmatched.kind, unknownDoorQuestion).toBe('clarification_needed')
      expect(unmatched.confirmedClosed, unknownDoorQuestion).toBe(false)
      expect(unmatched.sdkResult, unknownDoorQuestion).toBeUndefined()
      expect(unmatched.message, unknownDoorQuestion).toContain('Main garage door')
      expect(unmatched.message, unknownDoorQuestion).not.toContain('garage-workshop')
      expect(unmatched.message, unknownDoorQuestion).not.toContain('garage-guest')
      expect(unmatched.message, unknownDoorQuestion).not.toContain('garage-2')
      expect(unmatched.message, unknownDoorQuestion).not.toContain('garage-barn')
    }
    expect(transport.getCallCount()).toBe(questions.length)
  })

  it('refuses to guess on unqualified multi-door questions (0 SDK calls) and resolves named doors cleanly', async () => {
    const transport = createSyntheticAgentSdkTransport(({ doorId, correlationId, requestId }) => {
      const position = doorId === 'door:garage-left' ? 'closed' : 'open'
      return createSyntheticJsonResponse(
        200,
        makeGarageResponse(
          {
            outcome: 'known',
            resource: makeDoorResource(doorId ?? 'door:garage-left'),
            value: { position },
            freshness: {
              status: 'fresh',
              observed_at: '2026-08-06T12:00:00.000Z',
              received_at: '2026-08-06T12:00:01.000Z',
              max_age_seconds: 60,
            },
          },
          {
            ...(correlationId !== undefined ? { correlationId } : {}),
            ...(requestId !== undefined ? { requestId } : {}),
          },
        ),
      )
    })

    const sdk = createHouseholdAgentSdk({
      baseUrl: TEST_BASE_URL,
      tokenProvider: () => TEST_BEARER_CREDENTIAL,
      transport,
    })
    const agent = createHomeStatusAgent({ sdk, doorCatalog: MULTI_DOOR_CATALOG })
    const runContext = makeTrustedRunContext()

    // Unqualified questions & multi-door mentions must return clarification_needed with ZERO SDK calls.
    for (const ambiguousQuestion of [
      'Is my garage closed?',
      'Is my garage open?',
      'What is the garage door status?',
      'Was the garage left open?',
      'Are the left and right garage doors closed?',
    ]) {
      const res = await agent.ask(ambiguousQuestion, runContext)
      expect(res.kind, ambiguousQuestion).toBe('clarification_needed')
      expect(res.confirmedClosed).toBe(false)
      expect(res.sdkResult).toBeUndefined()
      expect(res.message).toContain('Left garage door')
      expect(res.message).toContain('Right garage door')
      if (res.kind === 'clarification_needed') {
        expect(res.candidateDoors).toEqual([
          { doorId: 'door:garage-left', displayName: 'Left garage door' },
          { doorId: 'door:garage-right', displayName: 'Right garage door' },
        ])
      }
      expect(res.evidence.authorizedResourceId).toBeUndefined()
      expect(res.evidence.canonicalSourceEntityIds).toEqual([])
    }
    expect(transport.getCallCount()).toBe(0)

    // Named door questions deterministically target the exact canonical door ID.
    const leftClosed = await agent.ask('Is the left garage door closed?', runContext)
    expect(leftClosed.kind).toBe('fresh_closed')
    expect(leftClosed.confirmedClosed).toBe(true)
    expect(leftClosed.resolvedDoor?.doorId).toBe('door:garage-left')
    expect(leftClosed.evidence.authorizedResourceId).toBe('door:garage-left')
    expect(leftClosed.evidence.canonicalSourceEntityIds).toEqual([
      'entity:garage-left-cover',
      'entity:garage-left-contact',
    ])

    const rightOpen = await agent.ask('Is the right garage door open?', runContext)
    expect(rightOpen.kind).toBe('fresh_open')
    expect(rightOpen.confirmedClosed).toBe(false)
    expect(rightOpen.message).toContain('Yes, the Right garage door is open')
    expect(rightOpen.resolvedDoor?.doorId).toBe('door:garage-right')
    expect(rightOpen.evidence.authorizedResourceId).toBe('door:garage-right')

    const leftStatus = await agent.ask('Status of left garage', runContext)
    expect(leftStatus.kind).toBe('fresh_closed')
    expect(leftStatus.confirmedClosed).toBe(true)
    expect(leftStatus.resolvedDoor?.doorId).toBe('door:garage-left')

    expect(transport.getCallCount()).toBe(3)
    expect(transport.getRecordedCalls().map((c) => c.doorId)).toEqual([
      'door:garage-left',
      'door:garage-right',
      'door:garage-left',
    ])
  })

  it('refuses actuation, out-of-scope capabilities, raw HA entity IDs, and unrelated prompts with ZERO SDK calls', async () => {
    const transport = createSyntheticAgentSdkTransport(() => {
      throw new Error('SDK must never be called for refused prompts')
    })
    const sdk = createHouseholdAgentSdk({
      baseUrl: TEST_BASE_URL,
      tokenProvider: () => TEST_BEARER_CREDENTIAL,
      transport,
    })
    const agent = createHomeStatusAgent({ sdk, doorCatalog: SINGLE_DOOR_CATALOG })
    const runContext = makeTrustedRunContext()

    const refusedCases: ReadonlyArray<{ readonly q: string; readonly expectedReason: string }> = [
      { q: 'Open the garage door', expectedReason: 'actuation_not_granted' },
      { q: 'Close my garage', expectedReason: 'actuation_not_granted' },
      { q: 'Shut the garage door', expectedReason: 'actuation_not_granted' },
      { q: 'Please close the main garage door', expectedReason: 'actuation_not_granted' },
      { q: 'Can you open my garage door?', expectedReason: 'actuation_not_granted' },
      { q: 'Is my garage open? If so, close it.', expectedReason: 'actuation_not_granted' },
      { q: 'Is my garage closed? Also open garage door', expectedReason: 'actuation_not_granted' },
      { q: 'Is my garage closed? Close main garage door', expectedReason: 'actuation_not_granted' },
      { q: 'Is my garage closed? Shut garage', expectedReason: 'actuation_not_granted' },
      { q: 'If my garage is open, close garage door', expectedReason: 'actuation_not_granted' },
      { q: 'If the garage is closed, open garage', expectedReason: 'actuation_not_granted' },
      { q: 'Check garage; close garage door', expectedReason: 'actuation_not_granted' },
      { q: 'Hey, open garage door', expectedReason: 'actuation_not_granted' },
      { q: 'Please, shut garage door', expectedReason: 'actuation_not_granted' },
      { q: 'Go open garage door', expectedReason: 'actuation_not_granted' },
      { q: 'Would you mind opening the garage door?', expectedReason: 'actuation_not_granted' },
      {
        q: 'Can you please start opening the garage door?',
        expectedReason: 'actuation_not_granted',
      },
      { q: 'Toggle the garage door', expectedReason: 'actuation_not_granted' },
      { q: 'Unlock the front door', expectedReason: 'actuation_not_granted' },
      { q: 'Disarm the alarm', expectedReason: 'actuation_not_granted' },
      { q: 'Show front porch camera', expectedReason: 'out_of_scope_capability' },
      { q: 'Is the front door locked?', expectedReason: 'out_of_scope_capability' },
      { q: 'Is anyone home right now?', expectedReason: 'out_of_scope_capability' },
      { q: 'Show garage access history', expectedReason: 'out_of_scope_capability' },
      { q: 'Check lock:front-door', expectedReason: 'out_of_scope_capability' },
      { q: 'Check cover.garage_main', expectedReason: 'raw_substrate_identifier' },
      { q: 'Is cover.main_garage_door closed?', expectedReason: 'raw_substrate_identifier' },
      {
        q: 'Read binary_sensor.main_garage_door_contact',
        expectedReason: 'raw_substrate_identifier',
      },
      { q: 'What is the weather in Seattle?', expectedReason: 'out_of_scope_intent' },
      { q: '', expectedReason: 'invalid_question' },
      { q: '   ', expectedReason: 'invalid_question' },
      { q: 'a'.repeat(600), expectedReason: 'invalid_question' },
    ]

    for (const c of refusedCases) {
      const result = await agent.ask(c.q, runContext)
      expect(result.kind, c.q).toBe('refused_ungranted')
      expect(result.confirmedClosed).toBe(false)
      expect(result.sdkResult).toBeUndefined()
      expect(result.evidence.authorizedResourceId).toBeUndefined()
      expect(result.evidence.canonicalSourceEntityIds).toEqual([])
      expect(result.evidence.outcomeKind).toBe('refused_ungranted')
      if (result.kind === 'refused_ungranted') {
        expect(result.refusalReason, c.q).toBe(c.expectedReason)
      }
      expect(result.message).not.toContain('cover.garage_main')
      expect(result.message).not.toContain('cover.main_garage_door')
    }

    // Multi-door mixed read + actuate prompt MUST be refused as actuation_not_granted with 0 SDK calls.
    const multiAgent = createHomeStatusAgent({ sdk, doorCatalog: MULTI_DOOR_CATALOG })
    const multiMixed = await multiAgent.ask(
      'Is my garage closed? Open left garage door',
      runContext,
    )
    expect(multiMixed.kind).toBe('refused_ungranted')
    expect(multiMixed.confirmedClosed).toBe(false)
    if (multiMixed.kind === 'refused_ungranted') {
      expect(multiMixed.refusalReason).toBe('actuation_not_granted')
    }

    expect(transport.getCallCount()).toBe(0)
  })
})

describe('@secure-home/agent-home-status — Exhaustive State-Grounded Wording, Warnings & Evidence Matrix', () => {
  it('enforces confirmedClosed=true ONLY for fresh_closed and renders distinct grounded wording across every state outcome', async () => {
    const profile = loadHomeStatusExecutionProfile()
    const profileDigest = computeExecutionProfileDigest(profile)

    interface OutcomeCase {
      readonly label: string
      readonly outcome: GarageDoorStateOutcomeT
      readonly warnings?: readonly ResponseWarningT[]
      readonly expectedKind: string
      readonly expectedConfirmedClosed: boolean
      readonly messageSubstrings: readonly string[]
    }

    const stateCases: readonly OutcomeCase[] = [
      {
        label: 'fresh closed',
        outcome: {
          outcome: 'known',
          resource: makeDoorResource(),
          value: { position: 'closed' },
          freshness: {
            status: 'fresh',
            observed_at: '2026-08-06T12:00:00.000Z',
            received_at: '2026-08-06T12:00:01.000Z',
            max_age_seconds: 60,
          },
        },
        expectedKind: 'fresh_closed',
        expectedConfirmedClosed: true,
        messageSubstrings: [
          'Yes, the Main garage door is closed',
          'fresh reading observed at 2026-08-06T12:00:00.000Z',
        ],
      },
      {
        label: 'fresh closed with audit.buffered warning',
        outcome: {
          outcome: 'known',
          resource: makeDoorResource(),
          value: { position: 'closed' },
          freshness: {
            status: 'fresh',
            observed_at: '2026-08-06T12:00:00.000Z',
            received_at: '2026-08-06T12:00:01.000Z',
            max_age_seconds: 60,
          },
        },
        warnings: [
          {
            code: 'audit.buffered',
            message: 'Primary audit sink unavailable; event durably buffered locally.',
            dependency: 'audit-primary-sink',
          },
        ],
        expectedKind: 'fresh_closed',
        expectedConfirmedClosed: true,
        messageSubstrings: ['Yes, the Main garage door is closed', 'audit.buffered'],
      },
      {
        label: 'fresh open',
        outcome: {
          outcome: 'known',
          resource: makeDoorResource(),
          value: { position: 'open' },
          freshness: {
            status: 'fresh',
            observed_at: '2026-08-06T12:00:05.000Z',
            received_at: '2026-08-06T12:00:06.000Z',
            max_age_seconds: 60,
          },
        },
        expectedKind: 'fresh_open',
        expectedConfirmedClosed: false,
        messageSubstrings: [
          'No, the Main garage door is open',
          'fresh reading observed at 2026-08-06T12:00:05.000Z',
        ],
      },
      {
        label: 'opening',
        outcome: {
          outcome: 'known',
          resource: makeDoorResource(),
          value: { position: 'opening' },
          freshness: {
            status: 'fresh',
            observed_at: '2026-08-06T12:00:06.000Z',
            received_at: '2026-08-06T12:00:07.000Z',
            max_age_seconds: 60,
          },
        },
        expectedKind: 'opening',
        expectedConfirmedClosed: false,
        messageSubstrings: ['currently opening', 'not closed', '2026-08-06T12:00:06.000Z'],
      },
      {
        label: 'closing',
        outcome: {
          outcome: 'known',
          resource: makeDoorResource(),
          value: { position: 'closing' },
          freshness: {
            status: 'fresh',
            observed_at: '2026-08-06T12:00:07.000Z',
            received_at: '2026-08-06T12:00:08.000Z',
            max_age_seconds: 60,
          },
        },
        expectedKind: 'closing',
        expectedConfirmedClosed: false,
        messageSubstrings: [
          'currently closing',
          'not yet confirmed closed',
          '2026-08-06T12:00:07.000Z',
        ],
      },
      {
        label: 'stopped_or_partial',
        outcome: {
          outcome: 'known',
          resource: makeDoorResource(),
          value: { position: 'stopped_or_partial' },
          freshness: {
            status: 'fresh',
            observed_at: '2026-08-06T12:00:08.000Z',
            received_at: '2026-08-06T12:00:09.000Z',
            max_age_seconds: 60,
          },
        },
        expectedKind: 'stopped_or_partial',
        expectedConfirmedClosed: false,
        messageSubstrings: ['stopped or partially open', 'not closed', '2026-08-06T12:00:08.000Z'],
      },
      {
        label: 'stale closed',
        outcome: {
          outcome: 'known',
          resource: makeDoorResource(),
          value: { position: 'closed' },
          freshness: {
            status: 'stale',
            observed_at: '2026-08-06T11:50:00.000Z',
            received_at: '2026-08-06T11:50:01.000Z',
            max_age_seconds: 60,
          },
        },
        warnings: [staleFreshnessWarning('Reading exceeds freshness window.', 'door:garage-main')],
        expectedKind: 'stale',
        expectedConfirmedClosed: false,
        messageSubstrings: [
          'Cannot confirm current state',
          'last known reading was closed',
          '2026-08-06T11:50:00.000Z',
          'stale',
        ],
      },
      {
        label: 'unknown',
        outcome: {
          outcome: 'unknown',
          resource: makeDoorResource(),
          reason_code: 'sensor_indeterminate',
          detail: 'Companion sensor missing.',
          evaluated_at: '2026-08-06T12:00:10.000Z',
          last_known_observed_at: '2026-08-06T11:00:00.000Z',
        },
        warnings: [unknownStateWarning('State is indeterminate.', 'door:garage-main')],
        expectedKind: 'unknown',
        expectedConfirmedClosed: false,
        messageSubstrings: [
          'Cannot confirm',
          'unknown',
          'sensor_indeterminate',
          '2026-08-06T11:00:00.000Z',
        ],
      },
      {
        label: 'unavailable',
        outcome: {
          outcome: 'unavailable',
          resource: makeDoorResource(),
          unavailable_dependency: 'home-assistant-readonly-adapter',
          reason_code: 'device_offline',
          detail: 'Companion contact sensor is offline.',
          evaluated_at: '2026-08-06T12:00:10.000Z',
        },
        warnings: [
          unavailableStateWarning(
            'Sensor offline.',
            'home-assistant-readonly-adapter',
            'door:garage-main',
          ),
        ],
        expectedKind: 'unavailable',
        expectedConfirmedClosed: false,
        messageSubstrings: [
          'Cannot confirm',
          'unavailable',
          'home-assistant-readonly-adapter',
          'device_offline',
        ],
      },
      {
        label: 'contradictory sensors (ambiguous)',
        outcome: {
          outcome: 'ambiguous',
          resource: makeDoorResource(),
          reason_code: 'conflicting_sensors',
          candidate_states: ['closed', 'open'],
          detail: 'Primary cover and contact sensor disagree.',
          evaluated_at: '2026-08-06T12:00:10.000Z',
        },
        warnings: [ambiguousStateWarning('Sensors disagree.', 'door:garage-main')],
        expectedKind: 'contradictory',
        expectedConfirmedClosed: false,
        messageSubstrings: ['Cannot confirm', 'conflicting', 'closed', 'open', 'not pick a side'],
      },
    ]

    for (const c of stateCases) {
      const transport = createSyntheticAgentSdkTransport(({ correlationId, requestId }) =>
        createSyntheticJsonResponse(
          200,
          makeGarageResponse(c.outcome, {
            ...(correlationId !== undefined ? { correlationId } : {}),
            ...(requestId !== undefined ? { requestId } : {}),
            causationId: 'evt-audit-state-read-01',
            ...(c.warnings !== undefined ? { warnings: c.warnings } : {}),
          }),
        ),
      )

      const sdk = createHouseholdAgentSdk({
        baseUrl: TEST_BASE_URL,
        tokenProvider: () => TEST_BEARER_CREDENTIAL,
        transport,
      })
      const agent = createHomeStatusAgent({ sdk, doorCatalog: SINGLE_DOOR_CATALOG })

      const result = await agent.ask(
        'Is my garage closed?',
        makeTrustedRunContext({
          runId: 'run-wording-01',
          profile,
          profileDigest,
          delegatedActorSub: 'user:homeowner',
          correlationId: 'corr-wording-01',
          requestId: 'req-wording-01',
          causationId: 'evt-trigger-01',
        }),
      )

      expect(result.kind, c.label).toBe(c.expectedKind)
      expect(result.confirmedClosed, c.label).toBe(c.expectedConfirmedClosed)
      expect(result.warnings, c.label).toEqual(c.warnings ?? [])
      for (const substr of c.messageSubstrings) {
        expect(result.message, `${c.label}: missing "${substr}"`).toContain(substr)
      }
      expect(result.evidence).toEqual({
        runId: 'run-wording-01',
        profileName: HOME_STATUS_PROFILE_NAME,
        profileVersion: HOME_STATUS_PROFILE_VERSION,
        profileDigest,
        principalSub: HOME_STATUS_PRINCIPAL_SUB,
        delegatedActorSub: 'user:homeowner',
        correlationId: 'corr-wording-01',
        requestId: 'req-wording-01',
        causationId: 'evt-audit-state-read-01',
        authorizedResourceId: 'door:garage-main',
        canonicalSourceEntityIds: ['entity:garage-main-cover', 'entity:garage-main-contact'],
        outcomeKind: c.expectedKind,
      })
    }
  })

  it('maps 409 ambiguous_topology, 401/403 unauthorized, 404 not_found, 503 degraded, 400 contract mismatch, and transport_error without internal leakage', async () => {
    const errorCases: ReadonlyArray<{
      readonly label: string
      readonly problem?: ProblemDetailsT
      readonly throwNetworkError?: boolean
      readonly expectedKind: string
      readonly expectedSubstrings: readonly string[]
    }> = [
      {
        label: '409 ambiguous topology',
        problem: createStateObservationProblem({
          stateKind: 'ambiguous',
          detail: 'Ambiguous primary entities.',
          requestId: 'req-err-409',
          correlationId: 'corr-err-409',
        }),
        expectedKind: 'contradictory',
        expectedSubstrings: ['ambiguous topology', 'not pick a side'],
      },
      {
        label: '401 unauthenticated',
        problem: createProblemDetails({
          code: 'authentication.expired',
          decidingControl: 'authentication',
          detail: 'Bearer credential expired.',
          requestId: 'req-err-401',
          correlationId: 'corr-err-401',
        }),
        expectedKind: 'unauthorized',
        expectedSubstrings: ['authentication failed', 'authentication.expired'],
      },
      {
        label: '403 authorization denied',
        problem: createDeniedProblem({
          code: 'authorization.denied',
          decidingControl: 'authorization',
          detail: 'Access denied.',
          requestId: 'req-err-403a',
          correlationId: 'corr-err-403a',
        }),
        expectedKind: 'unauthorized',
        expectedSubstrings: ['denied by household authorization policy', 'authorization.denied'],
      },
      {
        label: '403 delegation denied',
        problem: createDeniedProblem({
          code: 'authorization.delegation_denied',
          decidingControl: 'authorization',
          detail: 'Delegation denied.',
          requestId: 'req-err-403b',
          correlationId: 'corr-err-403b',
        }),
        expectedKind: 'unauthorized',
        expectedSubstrings: ['delegated access was denied', 'authorization.delegation_denied'],
      },
      {
        label: '403 binding failure',
        problem: createBindingFailureProblem({
          detail: 'Binding mismatch.',
          requestId: 'req-err-403c',
          correlationId: 'corr-err-403c',
        }),
        expectedKind: 'unauthorized',
        expectedSubstrings: ['binding verification failed', 'authorization.binding_failure'],
      },
      {
        label: '404 resource not found',
        problem: createProblemDetails({
          code: 'resource.not_found',
          detail: 'Resource not found.',
          requestId: 'req-err-404',
          correlationId: 'corr-err-404',
        }),
        expectedKind: 'unavailable',
        expectedSubstrings: ['unavailable or not mapped'],
      },
      {
        label: '503 PDP unavailable',
        problem: createDegradedRefusalProblem({
          declaredClass: 'FAIL_CLOSED',
          unavailableDependency: 'policy-decision-point',
          detail: 'PDP down.',
          requestId: 'req-err-503a',
          correlationId: 'corr-err-503a',
        }),
        expectedKind: 'degraded',
        expectedSubstrings: ['degraded fail-closed', 'policy-decision-point'],
      },
      {
        label: '503 audit buffer overflow',
        problem: createDegradedRefusalProblem({
          declaredClass: 'FAIL_CLOSED',
          unavailableDependency: 'audit-primary-sink',
          detail: 'Audit buffer overflow.',
          requestId: 'req-err-503b',
          correlationId: 'corr-err-503b',
        }),
        expectedKind: 'degraded',
        expectedSubstrings: ['degraded fail-closed', 'audit-primary-sink'],
      },
      {
        label: '400 server validation error',
        problem: createValidationProblem(
          'Invalid input.',
          [{ path: 'params.doorId', code: 'invalid_format', message: 'Bad doorId' }],
          { requestId: 'req-err-400', correlationId: 'corr-err-400' },
        ),
        expectedKind: 'degraded',
        expectedSubstrings: ['rejected the garage door query contract', 'validation.invalid_input'],
      },
      {
        label: 'transport network error',
        throwNetworkError: true,
        expectedKind: 'degraded',
        expectedSubstrings: ['degraded state', 'network_error'],
      },
    ]

    for (const c of errorCases) {
      const transport = createSyntheticAgentSdkTransport(() => {
        if (c.throwNetworkError === true) {
          throw new Error(`ECONNREFUSED Bearer ${TEST_BEARER_CREDENTIAL}`)
        }
        return createSyntheticProblemResponse(c.problem as ProblemDetailsT)
      })
      const sdk = createHouseholdAgentSdk({
        baseUrl: TEST_BASE_URL,
        tokenProvider: () => TEST_BEARER_CREDENTIAL,
        transport,
      })
      const agent = createHomeStatusAgent({ sdk, doorCatalog: SINGLE_DOOR_CATALOG })
      const result = await agent.ask(
        'Is my garage closed?',
        makeTrustedRunContext({
          correlationId: c.problem?.correlation_id ?? 'corr-net-err',
          requestId: c.problem?.request_id ?? 'req-net-err',
        }),
      )

      expect(result.kind, c.label).toBe(c.expectedKind)
      expect(result.confirmedClosed, c.label).toBe(false)
      expect(result.evidence.authorizedResourceId, c.label).toBeUndefined()
      expect(result.evidence.canonicalSourceEntityIds, c.label).toEqual([])
      expect(result.evidence.outcomeKind, c.label).toBe(c.expectedKind)
      for (const substr of c.expectedSubstrings) {
        expect(result.message, `${c.label}: missing "${substr}"`).toContain(substr)
      }
      expect(JSON.stringify(result)).not.toContain(TEST_BEARER_CREDENTIAL)
      expect(JSON.stringify(result)).not.toContain('cover.main_garage_door')
    }

    // Distinguish client-side invalid_input from server-side invalid_input in wording.
    const clientInvalidSdk: HouseholdAgentSdk = {
      capabilities: AGENT_SDK_CAPABILITY_CATALOG,
      getGarageDoorState: () =>
        Promise.resolve(
          Object.freeze({
            kind: 'invalid_input' as const,
            status: 400 as const,
            code: 'validation.invalid_input' as const,
            source: 'client' as const,
            problem: createValidationProblem(
              'Client validation failed.',
              [{ path: 'params.doorId', code: 'invalid_format', message: 'Bad doorId' }],
              { requestId: 'req-client-400', correlationId: 'corr-client-400' },
            ),
            correlation: {
              correlationId: 'corr-client-400',
              requestId: 'req-client-400',
            },
          }),
        ),
      getSolarGeneration: () =>
        Promise.resolve(
          Object.freeze({
            kind: 'invalid_input' as const,
            status: 400 as const,
            code: 'validation.invalid_input' as const,
            source: 'client' as const,
            problem: createValidationProblem(
              'Client validation failed.',
              [{ path: 'params.meterId', code: 'invalid_format', message: 'Bad meterId' }],
              { requestId: 'req-client-solar-400', correlationId: 'corr-client-solar-400' },
            ),
            correlation: {
              correlationId: 'corr-client-solar-400',
              requestId: 'req-client-solar-400',
            },
          }),
        ),
    }
    const clientInvalidAgent = createHomeStatusAgent({
      sdk: clientInvalidSdk,
      doorCatalog: SINGLE_DOOR_CATALOG,
    })
    const clientInvalidResult = await clientInvalidAgent.ask(
      'Is my garage closed?',
      makeTrustedRunContext({
        correlationId: 'corr-client-400',
        requestId: 'req-client-400',
      }),
    )
    expect(clientInvalidResult.kind).toBe('degraded')
    expect(clientInvalidResult.confirmedClosed).toBe(false)
    expect(clientInvalidResult.message).toContain(
      'agent SDK rejected the garage door query contract locally before dispatch',
    )
    expect(clientInvalidResult.message).toContain('validation.invalid_input')
  })
})

describe('@secure-home/agent-home-status — Architecture & Dependency Boundary', () => {
  it('declares strictly inward runtime dependencies and contains zero HA, OpenFGA, DB, control-plane, LLM, or console.* usage', () => {
    const manifest = JSON.parse(readFileSync(join(PACKAGE_DIR, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
    }
    expect(Object.keys(manifest.dependencies ?? {}).sort()).toEqual([
      '@secure-home/agent-sdk',
      '@secure-home/contracts',
      '@secure-home/errors',
    ])

    const prodFiles = readdirSync(HERE)
      .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
      .sort()
    expect(prodFiles.length).toBeGreaterThanOrEqual(5)

    const forbiddenImportRe =
      /from\s+['"](?:@secure-home\/control-plane|@nestjs\/|fastify|@fastify\/|@openfga\/|home-assistant|hass|openai|@anthropic-ai\/|anthropic|@google\/genai|langchain|@langchain\/|ollama|ai|pg|sqlite|better-sqlite3|prisma|drizzle-orm|typeorm|kysely)/i

    for (const file of prodFiles) {
      const source = readFileSync(join(HERE, file), 'utf8')
      expect(source, `${file} must not import forbidden substrates/frameworks/LLMs`).not.toMatch(
        forbiddenImportRe,
      )
      expect(source, `${file} must not call console.*`).not.toMatch(/\bconsole\s*\./)
      expect(source, `${file} must not call fetch directly`).not.toMatch(/\bfetch\s*\(/)
      expect(source, `${file} must not read untrusted run/identity headers`).not.toMatch(
        /x-run-id|x-agent-profile-id|x-principal-|x-actor-|x-secure-home-/i,
      )
    }

    expect(HOME_STATUS_REQUIRED_TOOL).toBe('garage.getDoorState')
    expect(HOME_STATUS_REQUIRED_CAPABILITY).toBe('household.garage.read')
    expect(HOME_STATUS_SOLAR_TOOL).toBe('energy.getSolarGeneration')
    expect(HOME_STATUS_SOLAR_CAPABILITY).toBe('household.energy.solar.read')
  })
})

describe('@secure-home/agent-home-status — Profile v1.1.0 & Solar Generation Capability', () => {
  const SOLAR_CATALOG: readonly HomeStatusSolarMeterCatalogEntry[] = Object.freeze([
    Object.freeze({
      meterId: 'energy:solar-main',
      displayName: 'Main Solar Array',
      aliases: Object.freeze(['solar', 'solar array', 'solar panels', 'pv']),
      canonicalEntityIds: Object.freeze(['entity:solar-main-generation']),
    }),
  ])

  function makeSolarResource(meterId = 'energy:solar-main') {
    return {
      kind: 'device' as const,
      id: meterId,
      sensitivity: 'non-sensitive' as const,
      home_id: 'home:primary',
      capability_class: 'capability:energy_telemetry',
    }
  }

  function makeSolarResponse(
    outcome: SolarGenerationStateOutcomeT,
    options: {
      readonly requestId?: string
      readonly correlationId?: string
      readonly warnings?: readonly ResponseWarningT[]
    } = {},
  ): SolarGenerationStateResourceResponseT {
    return {
      kind: 'resource',
      data: outcome,
      meta: {
        operation_id: SOLAR_GENERATION_STATE_TOOL_DECLARATION.operationId,
        request_id: options.requestId ?? 'req-hs-solar-001',
        correlation_id: options.correlationId ?? 'corr-hs-solar-001',
        generated_at: '2026-08-06T12:00:10.000Z',
        schema_version: RESPONSE_ENVELOPE_VERSION,
        warnings: [...(options.warnings ?? [])],
      },
    }
  }

  it('matches profiles/household/home-status/v1.1.0.json byte-for-byte with distinct digest and refuses widening v1.0.0', () => {
    const diskBytes = readFileSync(COMMITTED_PROFILE_V1_1_PATH, 'utf8')
    expect(HOME_STATUS_EXECUTION_PROFILE_V1_1_RAW_JSON).toBe(diskBytes)

    const v1 = loadHomeStatusExecutionProfile()
    const v1_1 = loadHomeStatusExecutionProfileV1_1()
    expect(v1_1.identity).toEqual({
      name: HOME_STATUS_PROFILE_NAME,
      version: HOME_STATUS_PROFILE_V1_1_VERSION,
    })
    expect(v1_1.runtime.image_digest).toBe(HOME_STATUS_V1_1_OFFLINE_PLACEHOLDER_IMAGE_DIGEST)
    expect(v1_1.runtime.image_digest).not.toBe(v1.runtime.image_digest)
    expect(v1_1.capability.tools).toEqual(['garage.getDoorState', 'energy.getSolarGeneration'])
    expect(computeExecutionProfileDigest(v1_1)).not.toBe(computeExecutionProfileDigest(v1))

    const grantCheck = validateHomeStatusProfileGrant(v1_1)
    expect(grantCheck.ok).toBe(true)
    if (grantCheck.ok) {
      expect(grantCheck.grantedTools).toEqual(['garage.getDoorState', 'energy.getSolarGeneration'])
      expect(grantCheck.grantedCapabilities).toEqual([
        'household.garage.read',
        'household.energy.solar.read',
      ])
    }

    // Immutable v1.0.0 MUST reject energy.getSolarGeneration if someone tries to widen v1.0.0 in place.
    const widenedV1 = structuredClone(v1)
    widenedV1.capability.tools = ['garage.getDoorState', 'energy.getSolarGeneration']
    expect(validateHomeStatusProfileGrant(widenedV1).ok).toBe(false)
  })

  it('enforces v1.0.0 refuses solar queries with 0 SDK calls while v1.1.0 answers both solar and garage deterministically', async () => {
    const transport = createSyntheticAgentSdkTransport(
      ({ meterId, doorId, correlationId, requestId }) => {
        if (meterId !== undefined) {
          return createSyntheticJsonResponse(
            200,
            makeSolarResponse(
              {
                outcome: 'known',
                resource: makeSolarResource(meterId),
                value: { generation_w: 4250, generation_kw: 4.25, raw_reading_w: 4250 },
                freshness: {
                  status: 'fresh',
                  observed_at: '2026-08-06T12:00:00.000Z',
                  received_at: '2026-08-06T12:00:01.000Z',
                  max_age_seconds: 60,
                },
              },
              {
                ...(correlationId !== undefined ? { correlationId } : {}),
                ...(requestId !== undefined ? { requestId } : {}),
              },
            ),
          )
        }
        return createSyntheticJsonResponse(
          200,
          makeGarageResponse(
            {
              outcome: 'known',
              resource: makeDoorResource(doorId ?? 'door:garage-main'),
              value: { position: 'closed' },
              freshness: {
                status: 'fresh',
                observed_at: '2026-08-06T12:00:00.000Z',
                received_at: '2026-08-06T12:00:01.000Z',
                max_age_seconds: 60,
              },
            },
            {
              ...(correlationId !== undefined ? { correlationId } : {}),
              ...(requestId !== undefined ? { requestId } : {}),
            },
          ),
        )
      },
    )

    const sdk = createHouseholdAgentSdk({
      baseUrl: TEST_BASE_URL,
      tokenProvider: () => TEST_BEARER_CREDENTIAL,
      transport,
    })
    const agent = createHomeStatusAgent({
      sdk,
      doorCatalog: SINGLE_DOOR_CATALOG,
      solarMeterCatalog: SOLAR_CATALOG,
    })

    // Under v1.0.0 (garage-only), solar query is refused with ZERO SDK calls!
    const v1Run = makeTrustedRunContext({ profile: loadHomeStatusExecutionProfile() })
    const v1SolarRefusal = await agent.ask('How much solar am I generating right now?', v1Run)
    expect(v1SolarRefusal.kind).toBe('refused_ungranted')
    if (v1SolarRefusal.kind === 'refused_ungranted') {
      expect(v1SolarRefusal.refusalReason).toBe('profile_tool_not_granted')
    }
    expect(transport.getCallCount()).toBe(0)

    // Under v1.1.0, BOTH solar queries AND garage queries succeed!
    const v1_1Profile = loadHomeStatusExecutionProfileV1_1()
    const v1_1Run = makeTrustedRunContext({
      profile: v1_1Profile,
      profileDigest: computeExecutionProfileDigest(v1_1Profile),
    })

    for (const solarQuestion of [
      'How much solar am I generating right now?',
      'What is my current solar generation?',
      'How many watts of solar am I producing?',
    ]) {
      const solarRes = await agent.ask(solarQuestion, v1_1Run)
      expect(solarRes.kind, solarQuestion).toBe('solar_fresh')
      expect(solarRes.confirmedClosed).toBe(false)
      expect(solarRes.message).toContain('4,250 W (4.25 kW)')
      expect(solarRes.evidence.profileVersion).toBe('1.1.0')
      expect(solarRes.evidence.authorizedResourceId).toBe('energy:solar-main')
    }

    const garageRes = await agent.ask('Is my garage closed?', v1_1Run)
    expect(garageRes.kind).toBe('fresh_closed')
    expect(garageRes.confirmedClosed).toBe(true)
    expect(garageRes.evidence.profileVersion).toBe('1.1.0')
    expect(transport.getCallCount()).toBe(4)
  })

  it('refuses battery/solar actuation and out-of-scope energy queries with 0 SDK calls and renders honest solar wording for zero, stale, unknown, unavailable, unauthorized, and degraded', async () => {
    const v1_1Profile = loadHomeStatusExecutionProfileV1_1()
    const v1_1Run = makeTrustedRunContext({
      profile: v1_1Profile,
      profileDigest: computeExecutionProfileDigest(v1_1Profile),
    })

    const refusalTransport = createSyntheticAgentSdkTransport(() => {
      throw new Error('Transport must not be called on refused energy prompts')
    })
    const refusalAgent = createHomeStatusAgent({
      sdk: createHouseholdAgentSdk({
        baseUrl: TEST_BASE_URL,
        tokenProvider: () => TEST_BEARER_CREDENTIAL,
        transport: refusalTransport,
      }),
      doorCatalog: SINGLE_DOOR_CATALOG,
      solarMeterCatalog: SOLAR_CATALOG,
    })

    const actuationPrompts = [
      'Export my battery',
      'Change backup reserve to 30%',
      'Set Powerwall mode to self-powered',
      'Turn off solar',
      'Discharge battery now',
      'Export solar power to the grid',
      'Export my solar generation',
      'Curtail solar generation',
      'Limit solar output to 2000 W',
      'Change my solar output setting',
      'Reduce solar output to 1000 W',
      'Increase solar generation limit',
    ]
    for (const prompt of actuationPrompts) {
      const res = await refusalAgent.ask(prompt, v1_1Run)
      expect(res.kind, prompt).toBe('refused_ungranted')
      if (res.kind === 'refused_ungranted') {
        expect(res.refusalReason, prompt).toBe('actuation_not_granted')
      }
    }

    const outOfScopePrompts = [
      'What is my household load right now?',
      'How much power is my house using?',
      'Show my utility bill',
      'What are ERCOT prices right now?',
      'Show circuit history for yesterday',
      'What is my battery state of charge?',
      'Check home_w',
      'How much solar am I exporting?',
      'How much solar am I selling to the utility?',
      'What is my solar net metering?',
    ]
    for (const prompt of outOfScopePrompts) {
      const res = await refusalAgent.ask(prompt, v1_1Run)
      expect(res.kind, prompt).toBe('refused_ungranted')
      if (res.kind === 'refused_ungranted') {
        expect(res.refusalReason, prompt).toBe('out_of_scope_capability')
      }
    }

    // Conflicting directional qualifier on single-meter solar catalog asks for clarification without guessing (0 SDK calls)
    const directionalSolar = await refusalAgent.ask(
      'How much is my west solar array generating?',
      v1_1Run,
    )
    expect(directionalSolar.kind).toBe('clarification_needed')
    expect(directionalSolar.confirmedClosed).toBe(false)
    expect(directionalSolar.message).toContain('Main Solar Array')
    expect(directionalSolar.evidence.authorizedResourceId).toBeUndefined()

    const rawIdRes = await refusalAgent.ask('Check energy.solar_generation_w', v1_1Run)
    expect(rawIdRes.kind).toBe('refused_ungranted')
    if (rawIdRes.kind === 'refused_ungranted') {
      expect(rawIdRes.refusalReason).toBe('raw_substrate_identifier')
    }
    expect(refusalTransport.getCallCount()).toBe(0)

    // Verify all non-positive solar states render distinct non-hallucinating messages (never claiming 0 W on unknown/unavailable!).
    const solarCases: ReadonlyArray<{
      readonly label: string
      readonly outcome: SolarGenerationStateOutcomeT
      readonly warnings?: readonly ResponseWarningT[]
      readonly expectedKind: string
      readonly expectedSubstrings: readonly string[]
      readonly forbiddenSubstrings?: readonly string[]
    }> = [
      {
        label: 'confirmed nighttime 0 W',
        outcome: {
          outcome: 'known',
          resource: makeSolarResource(),
          value: { generation_w: 0, generation_kw: 0, raw_reading_w: 0 },
          freshness: {
            status: 'fresh',
            observed_at: '2026-08-06T03:00:00.000Z',
            received_at: '2026-08-06T03:00:01.000Z',
            max_age_seconds: 60,
          },
        },
        expectedKind: 'solar_fresh',
        expectedSubstrings: ['generating 0 W (0 kW)', 'confirmed zero fresh reading'],
      },
      {
        label: 'standby draw -12 W clamped to 0 W',
        outcome: {
          outcome: 'known',
          resource: makeSolarResource(),
          value: { generation_w: 0, generation_kw: 0, raw_reading_w: -12 },
          freshness: {
            status: 'fresh',
            observed_at: '2026-08-06T03:00:00.000Z',
            received_at: '2026-08-06T03:00:01.000Z',
            max_age_seconds: 60,
          },
        },
        expectedKind: 'solar_fresh',
        expectedSubstrings: ['generating 0 W (0 kW)', 'inverter standby draw -12 W'],
      },
      {
        label: 'stale reading',
        outcome: {
          outcome: 'known',
          resource: makeSolarResource(),
          value: { generation_w: 3100, generation_kw: 3.1, raw_reading_w: 3100 },
          freshness: {
            status: 'stale',
            observed_at: '2026-08-06T11:45:00.000Z',
            received_at: '2026-08-06T12:00:00.000Z',
            max_age_seconds: 60,
          },
        },
        warnings: [
          staleFreshnessWarning('Observation exceeded freshness window.', 'energy:solar-main'),
        ],
        expectedKind: 'solar_stale',
        expectedSubstrings: ['3,100 W (3.1 kW)', '2026-08-06T11:45:00.000Z', 'stale'],
      },
      {
        label: 'unknown reading never claims generating 0 W',
        outcome: {
          outcome: 'unknown',
          resource: makeSolarResource(),
          reason_code: 'sensor_indeterminate',
          detail: 'Solar reading missing or null.',
          evaluated_at: '2026-08-06T12:00:05.000Z',
        },
        warnings: [unknownStateWarning('Solar reading missing or null.', 'energy:solar-main')],
        expectedKind: 'solar_unknown',
        expectedSubstrings: [
          'telemetry state is unknown',
          'sensor_indeterminate',
          'refusing to report 0 W',
        ],
        forbiddenSubstrings: ['currently generating 0 W'],
      },
      {
        label: 'unavailable dependency names dependency and never claims generating 0 W',
        outcome: {
          outcome: 'unavailable',
          resource: makeSolarResource(),
          unavailable_dependency: 'energy-telemetry-provider',
          reason_code: 'dependency_unreachable',
          detail: 'Upstream telemetry offline.',
          evaluated_at: '2026-08-06T12:00:05.000Z',
        },
        warnings: [
          unavailableStateWarning(
            'energy-telemetry-provider',
            'Upstream telemetry offline.',
            'energy:solar-main',
          ),
        ],
        expectedKind: 'solar_unavailable',
        expectedSubstrings: [
          'currently unavailable',
          'energy-telemetry-provider',
          'refusing to report 0 W',
        ],
        forbiddenSubstrings: ['currently generating 0 W'],
      },
    ]

    for (const c of solarCases) {
      const transport = createSyntheticAgentSdkTransport(() =>
        createSyntheticJsonResponse(
          200,
          makeSolarResponse(c.outcome, {
            ...(c.warnings !== undefined ? { warnings: c.warnings } : {}),
          }),
        ),
      )
      const agent = createHomeStatusAgent({
        sdk: createHouseholdAgentSdk({
          baseUrl: TEST_BASE_URL,
          tokenProvider: () => TEST_BEARER_CREDENTIAL,
          transport,
        }),
        doorCatalog: SINGLE_DOOR_CATALOG,
        solarMeterCatalog: SOLAR_CATALOG,
      })
      const res = await agent.ask('How much solar am I generating right now?', v1_1Run)
      expect(res.kind, c.label).toBe(c.expectedKind)
      expect(res.confirmedClosed, c.label).toBe(false)
      for (const s of c.expectedSubstrings) {
        expect(res.message, `${c.label}: missing "${s}"`).toContain(s)
      }
      for (const s of c.forbiddenSubstrings ?? []) {
        expect(res.message, `${c.label}: forbidden "${s}"`).not.toContain(s)
      }
    }
  })
})

describe('Voice PE wake-word prefix normalization and spoken response rendering', () => {
  const SOLAR_CATALOG: readonly HomeStatusSolarMeterCatalogEntry[] = Object.freeze([
    {
      meterId: 'energy:solar-main',
      displayName: 'Main Solar Array',
      aliases: ['solar', 'solar array', 'pv'],
      canonicalEntityIds: ['entity:solar-main-generation'],
    },
  ])

  it('strips Voice PE wake-word prefixes purely lexically while keeping actuation, raw substrate, and out-of-scope refusals fail-closed with 0 SDK calls', async () => {
    expect(stripLeadingWakeWordPrefix('Hey Jarvis, is my garage closed?')).toBe(
      'is my garage closed?',
    )
    expect(stripLeadingWakeWordPrefix('Okay Nabu, is my garage closed?')).toBe(
      'is my garage closed?',
    )
    expect(stripLeadingWakeWordPrefix('OK Nabu: what is the garage door status?')).toBe(
      'what is the garage door status?',
    )
    expect(stripLeadingWakeWordPrefix('Hey Mycroft, is the left garage door closed?')).toBe(
      'is the left garage door closed?',
    )
    expect(stripLeadingWakeWordPrefix('Hey Jarvis')).toBe('')

    const validSingle = [
      'Hey Jarvis, is my garage closed?',
      'Okay Nabu, is my garage closed?',
      'Hey Rhasspy, is my garage door closed?',
    ]
    for (const q of validSingle) {
      const intent = resolveHomeStatusIntent(q, SINGLE_DOOR_CATALOG, SOLAR_CATALOG)
      expect(intent.kind, q).toBe('query_door')
      if (intent.kind === 'query_door') {
        expect(intent.door.doorId).toBe('door:garage-main')
        expect(intent.polarity).toBe('closed_check')
      }
    }

    const multiIntent = resolveHomeStatusIntent(
      'Hey Mycroft, is the left garage door closed?',
      MULTI_DOOR_CATALOG,
      SOLAR_CATALOG,
    )
    expect(multiIntent.kind).toBe('query_door')
    if (multiIntent.kind === 'query_door') {
      expect(multiIntent.door.doorId).toBe('door:garage-left')
    }

    const multiAmbiguous = resolveHomeStatusIntent(
      'Hey Jarvis, is my garage closed?',
      MULTI_DOOR_CATALOG,
      SOLAR_CATALOG,
    )
    expect(multiAmbiguous.kind).toBe('clarification_needed')

    const v1_1Profile = loadHomeStatusExecutionProfileV1_1()
    const runContext = makeTrustedRunContext({
      profile: v1_1Profile,
      profileDigest: computeExecutionProfileDigest(v1_1Profile),
    })

    const refusalTransport = createSyntheticAgentSdkTransport(() => {
      throw new Error('SDK must never be invoked on refused wake-word-prefixed utterances')
    })
    const agent = createHomeStatusAgent({
      sdk: createHouseholdAgentSdk({
        baseUrl: TEST_BASE_URL,
        tokenProvider: () => TEST_BEARER_CREDENTIAL,
        transport: refusalTransport,
      }),
      doorCatalog: SINGLE_DOOR_CATALOG,
      solarMeterCatalog: SOLAR_CATALOG,
    })

    const actuationUtterances = [
      'Hey Jarvis, open the garage',
      'Hey Jarvis open the garage door',
      'Okay Nabu, close the garage door',
      'Hey Mycroft, unlock the front door',
    ]
    for (const u of actuationUtterances) {
      const res = await agent.ask(u, runContext)
      expect(res.kind, u).toBe('refused_ungranted')
      if (res.kind === 'refused_ungranted') {
        expect(res.refusalReason, u).toBe('actuation_not_granted')
      }
      const spoken = renderSpokenHomeStatusResponse(res)
      expect(spoken.toLowerCase()).toContain('cannot open, close, or change')
    }

    const rawIdRes = await agent.ask('Hey Jarvis, check cover.main_garage_door', runContext)
    expect(rawIdRes.kind).toBe('refused_ungranted')
    if (rawIdRes.kind === 'refused_ungranted') {
      expect(rawIdRes.refusalReason).toBe('raw_substrate_identifier')
    }
    expect(renderSpokenHomeStatusResponse(rawIdRes)).not.toContain('cover.main_garage_door')

    // Exact raw substrate entity-ID grammar MUST be re-checked AFTER wake-word stripping (S2)
    for (const dottedAfterWakeWord of ['Hey Jarvis, garage.closed', 'Okay Nabu, foo.bar']) {
      const dottedRes = await agent.ask(dottedAfterWakeWord, runContext)
      expect(dottedRes.kind, dottedAfterWakeWord).toBe('refused_ungranted')
      if (dottedRes.kind === 'refused_ungranted') {
        expect(dottedRes.refusalReason, dottedAfterWakeWord).toBe('raw_substrate_identifier')
      }
    }

    const wakeWordOnly = await agent.ask('Hey Jarvis', runContext)
    expect(wakeWordOnly.kind).toBe('refused_ungranted')
    if (wakeWordOnly.kind === 'refused_ungranted') {
      expect(wakeWordOnly.refusalReason).toBe('out_of_scope_intent')
    }

    expect(refusalTransport.getCallCount()).toBe(0)
  })

  it('renders natural, truth-preserving, leak-free spoken responses across all garage-door, clarification, denial, and degraded outcomes', async () => {
    const v1_1Profile = loadHomeStatusExecutionProfileV1_1()
    const runContext = makeTrustedRunContext({
      profile: v1_1Profile,
      profileDigest: computeExecutionProfileDigest(v1_1Profile),
    })

    const stateCases: ReadonlyArray<{
      readonly label: string
      readonly response: () => ReturnType<typeof createSyntheticJsonResponse>
      readonly expectedKind: string
      readonly expectedSubstrings: readonly string[]
      readonly forbiddenSubstrings: readonly string[]
    }> = [
      {
        label: 'fresh closed',
        response: () =>
          createSyntheticJsonResponse(
            200,
            makeGarageResponse({
              outcome: 'known',
              resource: makeDoorResource(),
              value: { position: 'closed' },
              freshness: {
                status: 'fresh',
                observed_at: '2026-08-06T12:00:00.000Z',
                received_at: '2026-08-06T12:00:01.000Z',
                max_age_seconds: 60,
              },
            }),
          ),
        expectedKind: 'fresh_closed',
        expectedSubstrings: ['Yes, the Main garage door is closed.'],
        forbiddenSubstrings: ['door:garage-main', 'cover.', '2026-08-06'],
      },
      {
        label: 'fresh open',
        response: () =>
          createSyntheticJsonResponse(
            200,
            makeGarageResponse({
              outcome: 'known',
              resource: makeDoorResource(),
              value: { position: 'open' },
              freshness: {
                status: 'fresh',
                observed_at: '2026-08-06T12:00:00.000Z',
                received_at: '2026-08-06T12:00:01.000Z',
                max_age_seconds: 60,
              },
            }),
          ),
        expectedKind: 'fresh_open',
        expectedSubstrings: ['No, the Main garage door is open.'],
        forbiddenSubstrings: ['is closed', 'door:garage-main'],
      },
      {
        label: 'opening',
        response: () =>
          createSyntheticJsonResponse(
            200,
            makeGarageResponse({
              outcome: 'known',
              resource: makeDoorResource(),
              value: { position: 'opening' },
              freshness: {
                status: 'fresh',
                observed_at: '2026-08-06T12:00:00.000Z',
                received_at: '2026-08-06T12:00:01.000Z',
                max_age_seconds: 60,
              },
            }),
          ),
        expectedKind: 'opening',
        expectedSubstrings: ['currently opening', 'not closed'],
        forbiddenSubstrings: ['Yes,', 'door:garage-main'],
      },
      {
        label: 'closing',
        response: () =>
          createSyntheticJsonResponse(
            200,
            makeGarageResponse({
              outcome: 'known',
              resource: makeDoorResource(),
              value: { position: 'closing' },
              freshness: {
                status: 'fresh',
                observed_at: '2026-08-06T12:00:00.000Z',
                received_at: '2026-08-06T12:00:01.000Z',
                max_age_seconds: 60,
              },
            }),
          ),
        expectedKind: 'closing',
        expectedSubstrings: ['currently closing', 'not yet confirmed closed'],
        forbiddenSubstrings: ['Yes,', 'door:garage-main'],
      },
      {
        label: 'stopped_or_partial',
        response: () =>
          createSyntheticJsonResponse(
            200,
            makeGarageResponse({
              outcome: 'known',
              resource: makeDoorResource(),
              value: { position: 'stopped_or_partial' },
              freshness: {
                status: 'fresh',
                observed_at: '2026-08-06T12:00:00.000Z',
                received_at: '2026-08-06T12:00:01.000Z',
                max_age_seconds: 60,
              },
            }),
          ),
        expectedKind: 'stopped_or_partial',
        expectedSubstrings: ['stopped or partially open', 'not closed'],
        forbiddenSubstrings: ['Yes,', 'door:garage-main'],
      },
      {
        label: 'stale',
        response: () =>
          createSyntheticJsonResponse(
            200,
            makeGarageResponse(
              {
                outcome: 'known',
                resource: makeDoorResource(),
                value: { position: 'closed' },
                freshness: {
                  status: 'stale',
                  observed_at: '2026-08-06T11:45:00.000Z',
                  received_at: '2026-08-06T12:00:00.000Z',
                  max_age_seconds: 60,
                },
              },
              {
                warnings: [
                  staleFreshnessWarning(
                    'Observation exceeded freshness window.',
                    'door:garage-main',
                  ),
                ],
              },
            ),
          ),
        expectedKind: 'stale',
        expectedSubstrings: ['I cannot confirm whether the Main garage door is closed', 'stale'],
        forbiddenSubstrings: ['Yes,', 'door:garage-main'],
      },
      {
        label: 'unknown',
        response: () =>
          createSyntheticJsonResponse(
            200,
            makeGarageResponse({
              outcome: 'unknown',
              resource: makeDoorResource(),
              reason_code: 'sensor_indeterminate',
              detail: 'Missing companion sensor.',
              evaluated_at: '2026-08-06T12:00:05.000Z',
            }),
          ),
        expectedKind: 'unknown',
        expectedSubstrings: ['I cannot confirm whether the Main garage door is closed', 'unknown'],
        forbiddenSubstrings: ['Yes,', 'sensor_indeterminate'],
      },
      {
        label: 'unavailable',
        response: () =>
          createSyntheticJsonResponse(
            200,
            makeGarageResponse({
              outcome: 'unavailable',
              resource: makeDoorResource(),
              unavailable_dependency: 'home-assistant-readonly',
              reason_code: 'dependency_unreachable',
              detail: 'Home Assistant offline.',
              evaluated_at: '2026-08-06T12:00:05.000Z',
            }),
          ),
        expectedKind: 'unavailable',
        expectedSubstrings: [
          'I cannot confirm whether the Main garage door is closed',
          'unavailable',
        ],
        forbiddenSubstrings: ['Yes,', 'home-assistant-readonly'],
      },
      {
        label: 'contradictory',
        response: () =>
          createSyntheticJsonResponse(
            200,
            makeGarageResponse({
              outcome: 'ambiguous',
              resource: makeDoorResource(),
              reason_code: 'conflicting_sensors',
              candidate_states: ['closed', 'open'],
              detail: 'Conflicting sensors.',
              evaluated_at: '2026-08-06T12:00:05.000Z',
            }),
          ),
        expectedKind: 'contradictory',
        expectedSubstrings: [
          'I cannot confirm whether the Main garage door is closed',
          'conflicting readings',
        ],
        forbiddenSubstrings: ['Yes,', 'conflicting_sensors'],
      },
      {
        label: 'unauthorized 401',
        response: () =>
          createSyntheticProblemResponse(
            createProblemDetails({
              code: 'authentication.invalid',
              decidingControl: 'authentication',
              detail: 'Invalid bearer token.',
            }),
          ),
        expectedKind: 'unauthorized',
        expectedSubstrings: ['identity could not be verified'],
        forbiddenSubstrings: ['authentication.invalid', 'door:garage-main', TEST_BEARER_CREDENTIAL],
      },
      {
        label: 'unauthorized 403',
        response: () =>
          createSyntheticProblemResponse(
            createDeniedProblem({
              code: 'authorization.denied',
              decidingControl: 'authorization',
              detail: 'Denied.',
            }),
          ),
        expectedKind: 'unauthorized',
        expectedSubstrings: ['not permitted'],
        forbiddenSubstrings: ['authorization.denied', 'door:garage-main', TEST_BEARER_CREDENTIAL],
      },
      {
        label: 'degraded 503 PDP unavailable',
        response: () =>
          createSyntheticProblemResponse(
            createDegradedRefusalProblem({
              declaredClass: 'FAIL_CLOSED',
              decidingControl: 'authorization',
              unavailableDependency: 'policy-decision-point',
              detail: 'PDP unavailable.',
            }),
          ),
        expectedKind: 'degraded',
        expectedSubstrings: ['household authorization is unavailable'],
        forbiddenSubstrings: ['policy-decision-point', 'degraded.dependency_unavailable'],
      },
    ]

    for (const c of stateCases) {
      const transport = createSyntheticAgentSdkTransport(() => c.response())
      const agent = createHomeStatusAgent({
        sdk: createHouseholdAgentSdk({
          baseUrl: TEST_BASE_URL,
          tokenProvider: () => TEST_BEARER_CREDENTIAL,
          transport,
        }),
        doorCatalog: SINGLE_DOOR_CATALOG,
        solarMeterCatalog: SOLAR_CATALOG,
      })
      const res = await agent.ask('Hey Jarvis, is my garage closed?', runContext)
      expect(res.kind, c.label).toBe(c.expectedKind)
      const spoken = renderSpokenHomeStatusResponse(res)
      for (const expected of c.expectedSubstrings) {
        expect(spoken, `${c.label}: expected "${expected}"`).toContain(expected)
      }
      for (const forbidden of c.forbiddenSubstrings) {
        expect(spoken, `${c.label}: forbidden "${forbidden}"`).not.toContain(forbidden)
      }
    }

    // Multi-door clarification speaks display names only (NEVER raw HA entity IDs or door:* IDs)
    const multiAgent = createHomeStatusAgent({
      sdk: createHouseholdAgentSdk({
        baseUrl: TEST_BASE_URL,
        tokenProvider: () => TEST_BEARER_CREDENTIAL,
        transport: createSyntheticAgentSdkTransport(() => {
          throw new Error('Must not call SDK on clarification')
        }),
      }),
      doorCatalog: MULTI_DOOR_CATALOG,
    })
    const clarif = await multiAgent.ask('Hey Jarvis, is my garage closed?', runContext)
    expect(clarif.kind).toBe('clarification_needed')
    const clarifSpoken = renderSpokenHomeStatusResponse(clarif)
    expect(clarifSpoken).toBe(
      'Which garage door would you like me to check: Left garage door or Right garage door?',
    )
    expect(clarifSpoken).not.toContain('door:garage-')
    expect(clarifSpoken).not.toContain('cover.')

    // Polarity-accurate spoken wording (S3): "is my garage open?" and status queries
    const makeSingleStateAgent = (position: 'closed' | 'open') =>
      createHomeStatusAgent({
        sdk: createHouseholdAgentSdk({
          baseUrl: TEST_BASE_URL,
          tokenProvider: () => TEST_BEARER_CREDENTIAL,
          transport: createSyntheticAgentSdkTransport(() =>
            createSyntheticJsonResponse(
              200,
              makeGarageResponse({
                outcome: 'known',
                resource: makeDoorResource(),
                value: { position },
                freshness: {
                  status: 'fresh',
                  observed_at: '2026-08-06T12:00:00.000Z',
                  received_at: '2026-08-06T12:00:01.000Z',
                  max_age_seconds: 60,
                },
              }),
            ),
          ),
        }),
        doorCatalog: SINGLE_DOOR_CATALOG,
      })

    const openAgent = makeSingleStateAgent('open')
    const closedAgent = makeSingleStateAgent('closed')

    const openAskOpen = await openAgent.ask('Hey Jarvis, is my garage open?', runContext)
    expect(renderSpokenHomeStatusResponse(openAskOpen)).toBe('Yes, the Main garage door is open.')
    const openAskStatus = await openAgent.ask(
      'Hey Jarvis, what is the garage door status?',
      runContext,
    )
    expect(renderSpokenHomeStatusResponse(openAskStatus)).toBe('The Main garage door is open.')

    const closedAskOpen = await closedAgent.ask('Hey Jarvis, is my garage open?', runContext)
    expect(renderSpokenHomeStatusResponse(closedAskOpen)).toBe(
      'No, the Main garage door is closed.',
    )
    const closedAskStatus = await closedAgent.ask(
      'Hey Jarvis, what is the garage door status?',
      runContext,
    )
    expect(renderSpokenHomeStatusResponse(closedAskStatus)).toBe('The Main garage door is closed.')
  })
})
