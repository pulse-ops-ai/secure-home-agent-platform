import { NestFactory } from '@nestjs/core'
import { AuthorizationDecision } from '@secure-home/contracts'
import { HouseholdAuditEvent } from '@secure-home/events'
import { describe, expect, it, vi } from 'vitest'

import {
  AuditBufferOverflowError,
  type AuditPort,
  type AuditRecord,
  type AuditRecordInput,
  type AuditRecordResult,
  BufferedHouseholdAuditSink,
  HOUSEHOLD_AUDIT_TOKENS,
  HouseholdAuditEventFactory,
  type HouseholdAuditSink,
  InMemoryAuditBuffer,
  InMemoryAuditPort,
  InMemoryHouseholdAuditSink,
  orderAuditTrace,
} from '../audit/index.js'
import { CONTROL_PLANE_TOKENS } from '../tokens.js'
import { AuthorizationModule } from './authorization.module.js'
import { type AuthorizationPort } from './authorization.port.js'
import {
  FgaModelValidationError,
  parseFgaModelDsl,
  validateHouseholdModelInvariants,
} from './fga-model-validator.js'
import {
  createHouseholdAuthorizationRequest,
  FIXTURE_PRINCIPALS,
  FIXTURE_RESOURCES,
  FIXTURE_TIMESTAMPS,
  HOUSEHOLD_GARAGE_FIXTURE_TUPLES,
} from './fixtures.js'
import {
  type AuthorizationAuditEntry,
  type AuthorizationAuditRecorder,
  createAuditPortAuthorizationRecorder,
  createCompositeAuthorizationAuditRecorder,
  createFailClosedHouseholdAuthorizationPort,
  createHouseholdAuditSinkAuthorizationRecorder,
  createTraceAuthorizationAuditRecorder,
  FailClosedHouseholdAuthorizationPort,
  type HouseholdAuthorizationPort,
  HouseholdAuthorizationValidationError,
  InMemoryAuthorizationAuditRecorder,
  isHouseholdAuthorizationIndeterminate,
  isHouseholdAuthorizationPermit,
  POLICY_DECISION_POINT_DEPENDENCY,
} from './household-authorization.port.js'
import {
  decodeFgaId,
  encodeFgaId,
  fgaAgentRef,
  fgaAreaRef,
  fgaCapabilityClassRef,
  fgaDeviceRef,
  fgaHomeRef,
  fgaServiceRef,
  fgaUserRef,
  getParsedHouseholdModel,
  HOUSEHOLD_AUTHORIZATION_MODEL_VERSION,
  HOUSEHOLD_MODEL_DSL,
  parseFgaRef,
  parseStrictIsoTimestampMs,
  readHouseholdModelFgaFile,
} from './model.js'
import { OpenFgaReferenceAuthorizationAdapter } from './reference-adapter.js'

const FIXED_CLOCK = (): Date => new Date('2026-08-06T12:00:00Z')

function createReferenceSetup(options?: {
  onEvaluate?: (req: unknown) => void
  auditRecorder?: AuthorizationAuditRecorder
  clock?: () => Date
  permitValidityMs?: number
}) {
  const auditPort = new InMemoryAuditPort()
  const typedRecorder = new InMemoryAuthorizationAuditRecorder()
  const auditRecorder =
    options?.auditRecorder ??
    createCompositeAuthorizationAuditRecorder([
      createAuditPortAuthorizationRecorder(auditPort),
      typedRecorder,
    ])
  const adapter = new OpenFgaReferenceAuthorizationAdapter({
    tuples: HOUSEHOLD_GARAGE_FIXTURE_TUPLES,
    auditRecorder,
    clock: options?.clock ?? FIXED_CLOCK,
    ...(options?.permitValidityMs !== undefined
      ? { permitValidityMs: options.permitValidityMs }
      : {}),
    ...(options?.onEvaluate !== undefined ? { onEvaluate: options.onEvaluate } : {}),
  })
  return { adapter, auditPort, typedRecorder }
}

describe('Canonical OpenFGA schema 1.1 household model (household-model.fga)', () => {
  it('matches household-model.fga on disk byte-for-byte and passes structural and household invariant checks', () => {
    const diskDsl = readHouseholdModelFgaFile()
    expect(diskDsl).toBe(HOUSEHOLD_MODEL_DSL)

    const parsed = parseFgaModelDsl(diskDsl)
    validateHouseholdModelInvariants(parsed)

    expect(parsed.schemaVersion).toBe('1.1')
    expect(HOUSEHOLD_AUTHORIZATION_MODEL_VERSION).toBe('1.0.0')
    expect([...parsed.types.keys()]).toEqual([
      'user',
      'service',
      'capability_class',
      'agent',
      'home',
      'area',
      'device',
      'entity',
    ])
    expect(parsed.conditions.has('not_expired')).toBe(true)
    expect(getParsedHouseholdModel().schemaVersion).toBe('1.1')
  })

  it('rejects unsupported schema versions, undeclared target types, undeclared conditions, and syntax errors', () => {
    expect(() =>
      parseFgaModelDsl(`model
  schema 1.0
type user
`),
    ).toThrow(FgaModelValidationError)

    expect(() =>
      parseFgaModelDsl(`model
  schema 1.1
type user
type home
  relations
    define owner: [ghost]
`),
    ).toThrow(/undeclared type "ghost"/)

    expect(() =>
      parseFgaModelDsl(`model
  schema 1.1
type user
type home
  relations
    define guest: [user with missing_cond]
`),
    ).toThrow(/undeclared condition "missing_cond"/)

    expect(() =>
      parseFgaModelDsl(`model
  schema 1.1
type user
type home
  relations
    define owner: [user]
    define member: [user]
    define viewer: [user]
    define bad: owner or member and viewer
`),
    ).toThrow(/Cannot mix "or" and "and"/)

    expect(() =>
      parseFgaModelDsl(`model
  schema 1.1
type user
type home
  relations
    define owner: [user]
type area
  relations
    define parent_home: [home] or owner
    define owner: [user] or owner from parent_home
`),
    ).toThrow(/must be directly assignable only/)
  })

  it('rejects coarse shared-edge route types, public wildcards, and privilege leaks to autonomous agents or guests', () => {
    const withCoarseEdge = `${HOUSEHOLD_MODEL_DSL}\ntype api_surface\n`
    expect(() => validateHouseholdModelInvariants(parseFgaModelDsl(withCoarseEdge))).toThrow(
      /coarse shared-edge route type "api_surface"/,
    )

    const withWildcard = HOUSEHOLD_MODEL_DSL.replace(
      'define owner: [user]',
      'define owner: [user, user:*]',
    )
    expect(() => validateHouseholdModelInvariants(parseFgaModelDsl(withWildcard))).toThrow(
      /Wildcard public grant/,
    )

    const withAutonomousLeak = HOUSEHOLD_MODEL_DSL.replace(
      'define can_read_sensitive: member or sensitive_reader',
      'define can_read_sensitive: member or sensitive_reader or autonomous_reader',
    )
    expect(() => validateHouseholdModelInvariants(parseFgaModelDsl(withAutonomousLeak))).toThrow(
      /autonomous_reader/,
    )

    const withGuestLeak = HOUSEHOLD_MODEL_DSL.replace(
      'define can_read_sensitive: member or sensitive_reader',
      'define can_read_sensitive: member or sensitive_reader or guest',
    )
    expect(() => validateHouseholdModelInvariants(parseFgaModelDsl(withGuestLeak))).toThrow(/guest/)
  })

  it('encodes OpenFGA principal/resource identifiers injectively including wildcard escaping and rejects wildcard tuples (B4)', () => {
    expect(fgaUserRef('user:homeowner')).not.toBe(fgaUserRef('homeowner'))
    expect(fgaAgentRef('user:homeowner')).toMatch(/^agent:/)
    expect(fgaAgentRef('user:homeowner')).not.toBe(fgaUserRef('user:homeowner'))
    expect(encodeFgaId('door:garage-main')).toBe('door%3Agarage-main')
    expect(encodeFgaId('a%3Ab')).not.toBe(encodeFgaId('a:b'))

    // Wildcard `*` is percent-encoded so literal `*` never collides with `user:*`
    expect(encodeFgaId('*')).toBe('%2A')
    expect(decodeFgaId(encodeFgaId('a*b:c%2A#d@e'))).toBe('a*b:c%2A#d@e')
    expect(fgaUserRef('*')).toBe('user:%2A')
    expect(fgaUserRef('*')).not.toBe('user:*')
    expect(parseFgaRef('user:*')).toEqual({ type: 'user', id: '*', isWildcard: true })
    expect(parseFgaRef('user:%2A')).toEqual({ type: 'user', id: '%2A', isWildcard: false })
    expect(() => parseFgaRef('user:foo*bar')).toThrow(/unescaped "\*"/)

    const { adapter } = createReferenceSetup()
    expect(() =>
      adapter.addTuple({
        user: 'user:*',
        relation: 'owner',
        object: fgaHomeRef('home:primary'),
      }),
    ).toThrow(/violates direct type restrictions/)
  })

  it('supports OpenFGA 1.1 [group#member] usersets and enforces leading-only direct restriction placement, parameterized container types, and cycle/agent invariants (B5, N4)', () => {
    // Positive [group#member] userset restriction parsing & validation
    const usersetModel = parseFgaModelDsl(`# whole-line comment preserved
model
  schema 1.1

type user

type group
  relations
    define member: [user]

type doc
  relations
    define viewer: [user, group#member]
`)
    const viewerRel = usersetModel.types.get('doc')?.relations.get('viewer')
    expect(viewerRel?.rewrite.kind).toBe('direct')
    if (viewerRel?.rewrite.kind === 'direct') {
      expect(viewerRel.rewrite.restrictions).toEqual([
        { targetType: 'user', isWildcard: false },
        { targetType: 'group', targetRelation: 'member', isWildcard: false },
      ])
    }

    // Negative direct placement grammar tests (B5)
    const invalidDirectCases = [
      'define viewer: owner or [user]',
      'define viewer: [user] or [service]',
      'define viewer: [user] and [service]',
      'define viewer: owner but not [user]',
      'define viewer: ([user] or owner)',
    ]
    for (const defLine of invalidDirectCases) {
      expect(
        () =>
          parseFgaModelDsl(`model
  schema 1.1
type user
type service
type home
  relations
    define owner: [user]
    ${defLine}
`),
        `expected rejection for: ${defLine}`,
      ).toThrow(FgaModelValidationError)
    }

    // Parameterized container condition types required (N4)
    expect(() =>
      parseFgaModelDsl(`model
  schema 1.1
type user
condition bad_map(a: map, b: map) {
  a == b
}
`),
    ).toThrow(/map<T> or list<T>/)

    expect(() =>
      parseFgaModelDsl(`model
  schema 1.1
type user
condition bad_list(a: list, b: list) {
  a == b
}
`),
    ).toThrow(/map<T> or list<T>/)

    const validContainerModel = parseFgaModelDsl(`model
  schema 1.1
type user
condition tagged(a: map<string>, b: map<string>) {
  a == b
}
`)
    expect(validContainerModel.conditions.get('tagged')?.parameters.get('a')).toBe('map<string>')

    // Mutual ungrounded relation cycle `a -> b -> a` rejected (N4)
    expect(() =>
      parseFgaModelDsl(`model
  schema 1.1
type user
type home
  relations
    define a: b
    define b: a
`),
    ).toThrow(/no reachable direct assignment entry point/)

    // Direct `[agent]` on `sensitive_reader` rejected by household invariants (N4)
    const withDirectAgentSensitive = HOUSEHOLD_MODEL_DSL.replace(
      'define sensitive_reader: [user, user with not_expired, service, service with not_expired]',
      'define sensitive_reader: [user, agent]',
    )
    expect(() =>
      validateHouseholdModelInvariants(parseFgaModelDsl(withDirectAgentSensitive)),
    ).toThrow(/direct "agent"|directly grant access to "agent"/)

    // Mutating `agent#can_act_for` away from `delegated_to` rejected (N4)
    const withBrokenCanActFor = HOUSEHOLD_MODEL_DSL.replace(
      'define can_act_for: delegated_to',
      'define can_act_for: [user]',
    )
    expect(() => validateHouseholdModelInvariants(parseFgaModelDsl(withBrokenCanActFor))).toThrow(
      /can_act_for must resolve directly to "delegated_to"/,
    )
  })
})

describe('OpenFgaReferenceAuthorizationAdapter — Household Policy Scenarios (Issue #33)', () => {
  it('permits household owner on door:garage-main and entity:garage-main-cover via home -> area -> device -> entity inheritance', async () => {
    const { adapter } = createReferenceSetup()

    const deviceDecision = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.homeowner,
        action: 'household.garage.read',
        resource: FIXTURE_RESOURCES.garageMain,
      }),
    )
    expect(AuthorizationDecision.parse(deviceDecision)).toEqual(deviceDecision)
    expect(isHouseholdAuthorizationPermit(deviceDecision)).toBe(true)
    expect(deviceDecision.verdict).toBe('permit')
    expect(deviceDecision.deciding_control).toBe('authorization')
    expect(deviceDecision.reason_code).toBe('relationship_permitted')
    expect(deviceDecision.policy_model_version).toBe('1.0.0')
    expect(deviceDecision.decision_id).toMatch(/^dec-/)

    const entityDecision = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.homeowner,
        action: 'household.garage.read',
        resource: FIXTURE_RESOURCES.garageMainCoverEntity,
      }),
    )
    expect(isHouseholdAuthorizationPermit(entityDecision)).toBe(true)
    expect(entityDecision.policy_model_version).toBe('1.0.0')
  })

  it('distinguishes direct device grants, area inheritance, and home inheritance without cross-resource leakage', async () => {
    const { adapter } = createReferenceSetup()

    // Direct grant on door:garage-left only
    const directLeft = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.leftDoorDirectUser,
        action: 'household.garage.read',
        resource: FIXTURE_RESOURCES.garageLeft,
      }),
    )
    expect(isHouseholdAuthorizationPermit(directLeft)).toBe(true)

    const directRight = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.leftDoorDirectUser,
        action: 'household.garage.read',
        resource: FIXTURE_RESOURCES.garageRight,
      }),
    )
    expect(directRight.verdict).toBe('deny')
    expect(directRight.reason_code).toBe('relationship_denied')

    // Area grant on area:garage covers left, right, and main garage doors, but NOT front-entry presence/camera
    for (const garageDoor of [
      FIXTURE_RESOURCES.garageMain,
      FIXTURE_RESOURCES.garageLeft,
      FIXTURE_RESOURCES.garageRight,
    ]) {
      const decision = await adapter.authorize(
        createHouseholdAuthorizationRequest({
          principal: FIXTURE_PRINCIPALS.garageAreaHelper,
          action: 'household.garage.read',
          resource: garageDoor,
        }),
      )
      expect(isHouseholdAuthorizationPermit(decision)).toBe(true)
    }

    const frontEntryPresence = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.garageAreaHelper,
        action: 'household.presence.read',
        resource: FIXTURE_RESOURCES.homePresence,
      }),
    )
    expect(frontEntryPresence.verdict).toBe('deny')
    expect(frontEntryPresence.reason_code).toBe('relationship_denied')

    // Spoofing home_id/area_id on the request never synthesizes unauthorized inheritance
    const spoofedArea = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.garageAreaHelper,
        action: 'household.presence.read',
        resource: {
          ...FIXTURE_RESOURCES.homePresence,
          area_id: 'area:garage',
        },
      }),
    )
    expect(spoofedArea.verdict).toBe('deny')
  })

  it('enforces explicit agent delegation: permits valid delegation + capability + authorized actor, denies every broken link', async () => {
    const { adapter } = createReferenceSetup()

    // 1. Valid delegation (agent:home-status -> user:homeowner) + capability:garage_door + homeowner authorized -> permit
    const permitted = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.agentDelegatedToHomeowner,
        action: 'household.garage.read',
        resource: FIXTURE_RESOURCES.garageMain,
      }),
    )
    expect(isHouseholdAuthorizationPermit(permitted)).toBe(true)
    expect(permitted.verdict).toBe('permit')
    expect(permitted.reason_code).toBe('relationship_permitted')
    expect(permitted.policy_model_version).toBe('1.0.0')
    expect(permitted.decision_id).toMatch(/^dec-/)

    // 2. Delegation absent (agent:rogue) -> deny (delegation_missing)
    const missingDelegation = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.agentRogue,
        action: 'household.garage.read',
        resource: FIXTURE_RESOURCES.garageMain,
      }),
    )
    expect(missingDelegation.verdict).toBe('deny')
    expect(missingDelegation.deciding_control).toBe('authorization')
    expect(missingDelegation.reason_code).toBe('delegation_missing')

    // 3. Expired delegation window (agent:expired-delegate) -> deny (delegation_denied)
    const expiredDelegation = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.agentExpiredDelegation,
        action: 'household.garage.read',
        resource: FIXTURE_RESOURCES.garageMain,
      }),
    )
    expect(expiredDelegation.verdict).toBe('deny')
    expect(expiredDelegation.reason_code).toBe('delegation_denied')

    // 4. Delegated to unauthorized actor (user:neighbor) -> deny (actor_unauthorized)
    const unauthorizedActor = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.agentDelegatedToNeighbor,
        action: 'household.garage.read',
        resource: FIXTURE_RESOURCES.garageMain,
      }),
    )
    expect(unauthorizedActor.verdict).toBe('deny')
    expect(unauthorizedActor.reason_code).toBe('actor_unauthorized')

    // 5. Delegated to expired guest -> deny (actor_unauthorized)
    const expiredGuestActor = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.agentDelegatedToExpiredGuest,
        action: 'household.garage.read',
        resource: FIXTURE_RESOURCES.garageMain,
      }),
    )
    expect(expiredGuestActor.verdict).toBe('deny')
    expect(expiredGuestActor.reason_code).toBe('actor_unauthorized')

    // 6. Delegated to homeowner, but agent lacks capability:camera -> deny (capability_missing)
    const missingCapability = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.agentDelegatedToHomeowner,
        action: 'household.camera.read',
        resource: FIXTURE_RESOURCES.frontPorchCamera,
      }),
    )
    expect(missingCapability.verdict).toBe('deny')
    expect(missingCapability.reason_code).toBe('capability_missing')

    // 6b. Read-only status agent delegated to homeowner CANNOT escalate to garage open or close!
    const escalateOpen = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.agentDelegatedToHomeowner,
        action: 'household.garage.open',
        resource: FIXTURE_RESOURCES.garageMain,
      }),
    )
    expect(escalateOpen.verdict).toBe('deny')
    expect(escalateOpen.reason_code).toBe('capability_missing')

    const escalateClose = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.agentDelegatedToHomeowner,
        action: 'household.garage.close',
        resource: FIXTURE_RESOURCES.garageMain,
      }),
    )
    expect(escalateClose.verdict).toBe('deny')
    expect(escalateClose.reason_code).toBe('capability_missing')

    // 7. Agent attempting agent-to-agent delegation chaining -> deny (delegation_denied)
    const chainedAgent = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: {
          sub: 'agent:home-status',
          principal_type: 'agent',
          acting: { kind: 'delegated', sub: 'agent:other' },
        },
        action: 'household.garage.read',
        resource: FIXTURE_RESOURCES.garageMain,
      }),
    )
    expect(chainedAgent.verdict).toBe('deny')
    expect(chainedAgent.reason_code).toBe('delegation_denied')
  })

  it('unconditionally denies autonomous agents on household-sensitive and high-risk operations while permitting explicit non-sensitive reads', async () => {
    const { adapter } = createReferenceSetup()

    // Sensitive garage read denied
    const garageRead = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.agentAutonomous,
        action: 'household.garage.read',
        resource: FIXTURE_RESOURCES.garageMain,
      }),
    )
    expect(garageRead.verdict).toBe('deny')
    expect(garageRead.reason_code).toBe('autonomous_not_permitted')

    // Attempting to bypass sensitivity by lying about resource sensitivity is denied
    const downgradeAttempt = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.agentAutonomous,
        action: 'household.garage.read',
        resource: {
          ...FIXTURE_RESOURCES.garageMain,
          sensitivity: 'non-sensitive',
        },
      }),
    )
    expect(downgradeAttempt.verdict).toBe('deny')
    expect(downgradeAttempt.reason_code).toBe('autonomous_not_permitted')

    // Attempting to disguise garage door as a sensor action is denied uniformly
    // as relationship_denied (never leaking store capability_class existence)
    const sensorDisguise = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.agentAutonomous,
        action: 'household.sensor.read',
        resource: {
          kind: 'device',
          id: 'door:garage-main',
          sensitivity: 'non-sensitive',
        },
      }),
    )
    expect(sensorDisguise.verdict).toBe('deny')
    expect(sensorDisguise.reason_code).toBe('relationship_denied')

    // High-risk camera read denied
    const cameraRead = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.agentAutonomous,
        action: 'household.camera.read',
        resource: FIXTURE_RESOURCES.frontPorchCamera,
      }),
    )
    expect(cameraRead.verdict).toBe('deny')
    expect(cameraRead.reason_code).toBe('autonomous_not_permitted')

    // Explicit non-sensitive sensor read permitted
    const sensorRead = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.agentAutonomous,
        action: 'household.sensor.read',
        resource: FIXTURE_RESOURCES.garageTempSensor,
      }),
    )
    expect(isHouseholdAuthorizationPermit(sensorRead)).toBe(true)
  })

  it('enforces exact guest expiry boundaries: requested_at < expires_at permits, === and > deny', async () => {
    const { adapter } = createReferenceSetup()

    // Before expiry -> permit on explicitly time-bounded garage door and home-inherited sensor
    const beforeGarage = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.guestActive,
        action: 'household.garage.read',
        resource: FIXTURE_RESOURCES.garageMain,
        requestedAt: FIXTURE_TIMESTAMPS.justBeforeGuestExpiry,
      }),
    )
    expect(isHouseholdAuthorizationPermit(beforeGarage)).toBe(true)

    const beforeSensor = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.guestActive,
        action: 'household.sensor.read',
        resource: FIXTURE_RESOURCES.garageTempSensor,
        requestedAt: FIXTURE_TIMESTAMPS.justBeforeGuestExpiry,
      }),
    )
    expect(isHouseholdAuthorizationPermit(beforeSensor)).toBe(true)

    // Exact boundary (requested_at === expires_at) -> strictly deny!
    const exactGarage = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.guestActive,
        action: 'household.garage.read',
        resource: FIXTURE_RESOURCES.garageMain,
        requestedAt: FIXTURE_TIMESTAMPS.guestActiveExpiresAt,
      }),
    )
    expect(exactGarage.verdict).toBe('deny')
    expect(exactGarage.reason_code).toBe('relationship_denied')

    const exactSensor = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.guestActive,
        action: 'household.sensor.read',
        resource: FIXTURE_RESOURCES.garageTempSensor,
        requestedAt: FIXTURE_TIMESTAMPS.guestActiveExpiresAt,
      }),
    )
    expect(exactSensor.verdict).toBe('deny')

    // After expiry (requested_at > expires_at) -> deny!
    const afterGarage = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.guestActive,
        action: 'household.garage.read',
        resource: FIXTURE_RESOURCES.garageMain,
        requestedAt: FIXTURE_TIMESTAMPS.afterGuestExpiry,
      }),
    )
    expect(afterGarage.verdict).toBe('deny')

    // Expired guest denied on everything
    const expiredGuest = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.guestExpired,
        action: 'household.sensor.read',
        resource: FIXTURE_RESOURCES.garageTempSensor,
        requestedAt: FIXTURE_TIMESTAMPS.activeBeforeExpiry,
      }),
    )
    expect(expiredGuest.verdict).toBe('deny')
  })

  it('prevents backdated requested_at bypass via clock() anchoring, validates not_expired tuple context, rejects calendar rollovers, and clamps permit expires_at (B1, N2, N3)', async () => {
    // Advance clock PAST guestActiveExpiresAt (18:00:00Z) and delegation expiry while
    // sending a backdated req.requested_at (12:00:00Z): MUST fail closed!
    let nowIso = '2026-08-06T18:00:00Z'
    const { adapter } = createReferenceSetup({
      clock: () => new Date(nowIso),
      permitValidityMs: 60_000,
    })

    // Add a time-bounded delegation expiring at 18:00:00Z
    adapter.addTuple({
      user: fgaUserRef('user:homeowner'),
      relation: 'delegated_to',
      object: fgaAgentRef('agent:timeboxed-delegate'),
      condition: {
        name: 'not_expired',
        context: { expires_at: FIXTURE_TIMESTAMPS.guestActiveExpiresAt },
      },
    })
    adapter.addTuple({
      user: fgaAgentRef('agent:timeboxed-delegate'),
      relation: 'can_invoke_read',
      object: fgaCapabilityClassRef('capability:garage_door'),
    })

    // Backdated guest request at clock=18:00:00Z with requested_at=12:00:00Z -> DENY
    const backdatedGuest = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.guestActive,
        action: 'household.garage.read',
        resource: FIXTURE_RESOURCES.garageMain,
        requestedAt: FIXTURE_TIMESTAMPS.activeBeforeExpiry,
      }),
    )
    expect(backdatedGuest.verdict).toBe('deny')
    expect(backdatedGuest.reason_code).toBe('relationship_denied')

    // Backdated delegated agent request at clock=18:00:00Z with requested_at=12:00:00Z -> DENY
    const backdatedAgent = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: {
          sub: 'agent:timeboxed-delegate',
          principal_type: 'agent',
          acting: { kind: 'delegated', sub: 'user:homeowner' },
        },
        action: 'household.garage.read',
        resource: FIXTURE_RESOURCES.garageMain,
        requestedAt: FIXTURE_TIMESTAMPS.activeBeforeExpiry,
      }),
    )
    expect(backdatedAgent.verdict).toBe('deny')
    expect(backdatedAgent.reason_code).toBe('delegation_denied')

    // Permit expires_at clamping (N3): 10s before expiry with 60s permitValidityMs ->
    // permit expires_at MUST clamp to 18:00:00.000Z (never 18:00:50.000Z)!
    nowIso = '2026-08-06T17:59:50Z'
    const clampedGuestPermit = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.guestActive,
        action: 'household.garage.read',
        resource: FIXTURE_RESOURCES.garageMain,
        requestedAt: '2026-08-06T17:59:50Z',
      }),
    )
    expect(isHouseholdAuthorizationPermit(clampedGuestPermit)).toBe(true)
    expect(clampedGuestPermit.expires_at).toBe('2026-08-06T18:00:00.000Z')

    const clampedDelegatedPermit = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: {
          sub: 'agent:timeboxed-delegate',
          principal_type: 'agent',
          acting: { kind: 'delegated', sub: 'user:homeowner' },
        },
        action: 'household.garage.read',
        resource: FIXTURE_RESOURCES.garageMain,
        requestedAt: '2026-08-06T17:59:50Z',
      }),
    )
    expect(isHouseholdAuthorizationPermit(clampedDelegatedPermit)).toBe(true)
    expect(clampedDelegatedPermit.expires_at).toBe('2026-08-06T18:00:00.000Z')

    // addTuple rejects missing expires_at, injected requested_at, and calendar rollovers (B1, N2)
    expect(() =>
      adapter.addTuple({
        user: fgaUserRef('user:guest-bad'),
        relation: 'guest',
        object: fgaHomeRef('home:primary'),
        condition: { name: 'not_expired', context: {} },
      }),
    ).toThrow(/requires "expires_at"/)

    expect(() =>
      adapter.addTuple({
        user: fgaUserRef('user:guest-bad'),
        relation: 'guest',
        object: fgaHomeRef('home:primary'),
        condition: {
          name: 'not_expired',
          context: {
            requested_at: '2020-01-01T00:00:00Z',
            expires_at: '2026-08-06T18:00:00Z',
          },
        },
      }),
    ).toThrow(/must not bind "requested_at"/)

    expect(() =>
      adapter.addTuple({
        user: fgaUserRef('user:guest-bad'),
        relation: 'guest',
        object: fgaHomeRef('home:primary'),
        condition: {
          name: 'not_expired',
          context: { expires_at: '2026-02-31T12:00:00Z' },
        },
      }),
    ).toThrow(/Invalid value for condition parameter "expires_at"/)

    expect(parseStrictIsoTimestampMs('2026-02-31T12:00:00Z')).toBeUndefined()
    expect(parseStrictIsoTimestampMs('2026-02-29T12:00:00Z')).toBeUndefined()
    expect(parseStrictIsoTimestampMs('2024-02-29T12:00:00Z')).toBeTypeOf('number')

    // Request with calendar-rollover timestamp fails closed before evaluation (N2)
    await expect(
      adapter.authorize(
        createHouseholdAuthorizationRequest({
          principal: FIXTURE_PRINCIPALS.homeowner,
          action: 'household.garage.read',
          resource: FIXTURE_RESOURCES.garageMain,
          requestedAt: '2026-02-31T12:00:00Z',
        }),
      ),
    ).rejects.toThrow(HouseholdAuthorizationValidationError)
  })

  it('prevents resource existence/capability-class oracles for unauthorized callers and computes max sensitivity regardless of tuple insertion order (B2)', async () => {
    const { adapter } = createReferenceSetup()

    // Unauthorized callers probing nonexistent resource vs door:garage-main vs lock:front-door
    // with sensor action receive INDISTINGUISHABLE reason_code and detail
    for (const principal of [
      FIXTURE_PRINCIPALS.neighbor,
      FIXTURE_PRINCIPALS.agentAutonomous,
      FIXTURE_PRINCIPALS.agentDelegatedToNeighbor,
    ]) {
      const nonexistent = await adapter.authorize(
        createHouseholdAuthorizationRequest({
          principal,
          action: 'household.sensor.read',
          resource: { kind: 'device', id: 'door:nonexistent', sensitivity: 'non-sensitive' },
        }),
      )
      const garageDoor = await adapter.authorize(
        createHouseholdAuthorizationRequest({
          principal,
          action: 'household.sensor.read',
          resource: { kind: 'device', id: 'door:garage-main', sensitivity: 'non-sensitive' },
        }),
      )
      const frontLock = await adapter.authorize(
        createHouseholdAuthorizationRequest({
          principal,
          action: 'household.sensor.read',
          resource: { kind: 'device', id: 'lock:front-door', sensitivity: 'non-sensitive' },
        }),
      )
      expect(nonexistent.verdict).toBe('deny')
      expect(garageDoor.verdict).toBe('deny')
      expect(frontLock.verdict).toBe('deny')
      expect(garageDoor.reason_code).toBe(nonexistent.reason_code)
      expect(frontLock.reason_code).toBe(nonexistent.reason_code)
      if (
        nonexistent.verdict === 'deny' &&
        garageDoor.verdict === 'deny' &&
        frontLock.verdict === 'deny'
      ) {
        expect(garageDoor.detail).toBe(nonexistent.detail)
        expect(frontLock.detail).toBe(nonexistent.detail)
      }
    }

    // Authorized homeowner calling mismatched sensor action on garage door gets capability_missing
    const homeownerMismatch = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.homeowner,
        action: 'household.sensor.read',
        resource: { kind: 'device', id: 'door:garage-main', sensitivity: 'non-sensitive' },
      }),
    )
    expect(homeownerMismatch.verdict).toBe('deny')
    expect(homeownerMismatch.reason_code).toBe('capability_missing')

    // Multi-capability-class device takes MAX sensitivity across ALL bound classes regardless
    // of tuple insertion order (sensor first + camera second vs camera first + sensor second)
    for (const order of [
      ['capability:sensor', 'capability:camera'],
      ['capability:camera', 'capability:sensor'],
    ]) {
      const multiAdapter = new OpenFgaReferenceAuthorizationAdapter({
        auditRecorder: new InMemoryAuthorizationAuditRecorder(),
        clock: FIXED_CLOCK,
        tuples: [
          {
            user: fgaHomeRef('home:primary'),
            relation: 'parent_home',
            object: fgaAreaRef('area:front-entry'),
          },
          {
            user: fgaAreaRef('area:front-entry'),
            relation: 'parent_area',
            object: fgaDeviceRef('combo:porch-cam-sensor'),
          },
          {
            user: fgaUserRef('user:resident-member'),
            relation: 'member',
            object: fgaHomeRef('home:primary'),
          },
          {
            user: fgaCapabilityClassRef(order[0]!),
            relation: 'capability_class',
            object: fgaDeviceRef('combo:porch-cam-sensor'),
          },
          {
            user: fgaCapabilityClassRef(order[1]!),
            relation: 'capability_class',
            object: fgaDeviceRef('combo:porch-cam-sensor'),
          },
        ],
      })
      // Resident member (not owner) attempting sensor read on combo sensor+camera MUST be
      // evaluated at high-risk (can_read_high_risk -> denied) regardless of tuple insertion order
      const decision = await multiAdapter.authorize(
        createHouseholdAuthorizationRequest({
          principal: FIXTURE_PRINCIPALS.residentMember,
          action: 'household.sensor.read',
          resource: {
            kind: 'device',
            id: 'combo:porch-cam-sensor',
            sensitivity: 'non-sensitive',
          },
        }),
      )
      expect(decision.verdict).toBe('deny')
      expect(decision.reason_code).toBe('relationship_denied')
    }
  })

  it('evaluates OpenFGA `and`, `but not`, `[group#member]` usersets, and `local_automation` `service with not_expired` expiry (N5)', async () => {
    // 1. local_automation service with not_expired condition boundary (<, ===, >)
    const { adapter } = createReferenceSetup({
      clock: () => new Date('2026-08-06T12:00:00Z'),
    })
    const timedService = {
      sub: 'service:timed-automation',
      principal_type: 'service' as const,
      acting: { kind: 'autonomous' as const },
    }
    adapter.addTuple({
      user: fgaServiceRef('service:timed-automation'),
      relation: 'local_automation',
      object: fgaAreaRef('area:garage'),
      condition: {
        name: 'not_expired',
        context: { expires_at: FIXTURE_TIMESTAMPS.guestActiveExpiresAt },
      },
    })
    adapter.addTuple({
      user: fgaServiceRef('service:timed-automation'),
      relation: 'can_invoke_actuate_safe',
      object: fgaCapabilityClassRef('capability:garage_door'),
    })

    expect(
      isHouseholdAuthorizationPermit(
        await adapter.authorize(
          createHouseholdAuthorizationRequest({
            principal: timedService,
            action: 'household.garage.close',
            resource: FIXTURE_RESOURCES.garageMain,
            requestedAt: FIXTURE_TIMESTAMPS.justBeforeGuestExpiry,
          }),
        ),
      ),
    ).toBe(true)
    expect(
      (
        await adapter.authorize(
          createHouseholdAuthorizationRequest({
            principal: timedService,
            action: 'household.garage.close',
            resource: FIXTURE_RESOURCES.garageMain,
            requestedAt: FIXTURE_TIMESTAMPS.guestActiveExpiresAt,
          }),
        )
      ).verdict,
    ).toBe('deny')

    // 2. Custom model exercising `and`, `but not`, and `[group#member]` userset traversal
    const advancedModel = parseFgaModelDsl(`model
  schema 1.1
type user
type service
type group
  relations
    define member: [user]
type capability_class
  relations
    define can_invoke_read: [agent, service]
    define can_invoke_actuate_safe: [agent, service]
    define can_invoke_actuate_dangerous: [agent]
    define can_invoke_capability: can_invoke_read or can_invoke_actuate_safe or can_invoke_actuate_dangerous
type agent
  relations
    define delegated_to: [user]
    define can_act_for: delegated_to
type home
  relations
    define owner: [user]
    define approved_group: [group#member]
    define blocked: [user]
    define member: [user] or owner
    define guest: [user with not_expired]
    define autonomous_reader: [agent]
    define active_member: (member or approved_group) but not blocked
    define dual_verified: owner and approved_group
    define can_read_nonsensitive: member or guest or autonomous_reader
    define can_read_sensitive: member
    define can_read_high_risk: owner
    define can_actuate_safe: member
    define can_actuate_dangerous: owner
type area
  relations
    define parent_home: [home]
    define owner: [user] or owner from parent_home
    define member: [user] or owner or member from parent_home
    define guest: [user with not_expired] or guest from parent_home
    define autonomous_reader: [agent]
    define can_read_nonsensitive: member or guest or autonomous_reader
    define can_read_sensitive: member
    define can_read_high_risk: owner
    define can_actuate_safe: member
    define can_actuate_dangerous: owner
type device
  relations
    define parent_area: [area]
    define owner: [user] or owner from parent_area
    define member: [user] or owner or member from parent_area
    define guest: [user with not_expired] or guest from parent_area
    define autonomous_reader: [agent]
    define can_read_nonsensitive: member or guest or autonomous_reader
    define can_read_sensitive: member
    define can_read_high_risk: owner
    define can_actuate_safe: member
    define can_actuate_dangerous: owner
type entity
  relations
    define parent_device: [device]
    define owner: [user] or owner from parent_device
    define member: [user] or owner or member from parent_device
    define guest: [user with not_expired] or guest from parent_device
    define autonomous_reader: [agent]
    define can_read_nonsensitive: member or guest or autonomous_reader
    define can_read_sensitive: member
    define can_read_high_risk: owner
    define can_actuate_safe: member
    define can_actuate_dangerous: owner
condition not_expired(requested_at: timestamp, expires_at: timestamp) {
  requested_at < expires_at
}
`)
    const advAdapter = new OpenFgaReferenceAuthorizationAdapter({
      model: advancedModel,
      auditRecorder: new InMemoryAuthorizationAuditRecorder(),
      tuples: [
        { user: fgaUserRef('user:alice'), relation: 'owner', object: fgaHomeRef('home:primary') },
        { user: fgaUserRef('user:alice'), relation: 'member', object: 'group:family' },
        { user: fgaUserRef('user:bob'), relation: 'member', object: 'group:family' },
        { user: fgaUserRef('user:bob'), relation: 'blocked', object: fgaHomeRef('home:primary') },
        {
          user: 'group:family#member',
          relation: 'approved_group',
          object: fgaHomeRef('home:primary'),
        },
      ],
    })
    // Userset + `but not`
    expect(
      advAdapter.checkRelation(
        fgaUserRef('user:alice'),
        'active_member',
        fgaHomeRef('home:primary'),
      ),
    ).toBe(true)
    expect(
      advAdapter.checkRelation(
        fgaUserRef('user:bob'),
        'approved_group',
        fgaHomeRef('home:primary'),
      ),
    ).toBe(true)
    expect(
      advAdapter.checkRelation(fgaUserRef('user:bob'), 'active_member', fgaHomeRef('home:primary')),
    ).toBe(false)
    // `and` intersection
    expect(
      advAdapter.checkRelation(
        fgaUserRef('user:alice'),
        'dual_verified',
        fgaHomeRef('home:primary'),
      ),
    ).toBe(true)
    expect(
      advAdapter.checkRelation(fgaUserRef('user:bob'), 'dual_verified', fgaHomeRef('home:primary')),
    ).toBe(false)
  })

  it('enforces high-risk and household-sensitive tiers across cameras, locks, alarms, presence, access_history, and garage', async () => {
    const { adapter } = createReferenceSetup()

    // Active unexpired guest is DENIED cameras, locks, alarms, presence, access_history, and non-granted garage doors
    const guestDeniedCases = [
      { action: 'household.camera.read' as const, resource: FIXTURE_RESOURCES.frontPorchCamera },
      { action: 'household.lock.read' as const, resource: FIXTURE_RESOURCES.frontDoorLock },
      { action: 'household.lock.unlock' as const, resource: FIXTURE_RESOURCES.frontDoorLock },
      { action: 'household.alarm.read' as const, resource: FIXTURE_RESOURCES.mainAlarm },
      { action: 'household.alarm.disarm' as const, resource: FIXTURE_RESOURCES.mainAlarm },
      { action: 'household.presence.read' as const, resource: FIXTURE_RESOURCES.homePresence },
      {
        action: 'household.access_history.read' as const,
        resource: FIXTURE_RESOURCES.accessHistory,
      },
      { action: 'household.garage.open' as const, resource: FIXTURE_RESOURCES.garageMain },
      { action: 'household.garage.close' as const, resource: FIXTURE_RESOURCES.garageMain },
      { action: 'household.garage.read' as const, resource: FIXTURE_RESOURCES.garageRight },
    ]
    for (const testCase of guestDeniedCases) {
      const res = await adapter.authorize(
        createHouseholdAuthorizationRequest({
          principal: FIXTURE_PRINCIPALS.guestActive,
          action: testCase.action,
          resource: testCase.resource,
          requestedAt: FIXTURE_TIMESTAMPS.activeBeforeExpiry,
        }),
      )
      expect(
        res.verdict,
        `guest must be denied ${testCase.action} on ${testCase.resource.id}`,
      ).toBe('deny')
    }

    // Resident member gets sensitive reads & safe actuation, but NOT high-risk reads or dangerous actuation
    expect(
      isHouseholdAuthorizationPermit(
        await adapter.authorize(
          createHouseholdAuthorizationRequest({
            principal: FIXTURE_PRINCIPALS.residentMember,
            action: 'household.presence.read',
            resource: FIXTURE_RESOURCES.homePresence,
          }),
        ),
      ),
    ).toBe(true)
    expect(
      isHouseholdAuthorizationPermit(
        await adapter.authorize(
          createHouseholdAuthorizationRequest({
            principal: FIXTURE_PRINCIPALS.residentMember,
            action: 'household.garage.close',
            resource: FIXTURE_RESOURCES.garageMain,
          }),
        ),
      ),
    ).toBe(true)
    expect(
      (
        await adapter.authorize(
          createHouseholdAuthorizationRequest({
            principal: FIXTURE_PRINCIPALS.residentMember,
            action: 'household.camera.read',
            resource: FIXTURE_RESOURCES.frontPorchCamera,
          }),
        )
      ).verdict,
    ).toBe('deny')
    expect(
      (
        await adapter.authorize(
          createHouseholdAuthorizationRequest({
            principal: FIXTURE_PRINCIPALS.residentMember,
            action: 'household.garage.open',
            resource: FIXTURE_RESOURCES.garageMain,
          }),
        )
      ).verdict,
    ).toBe('deny')

    // Local automation service gets non-sensitive reads & safe garage close, NEVER dangerous garage open
    expect(
      isHouseholdAuthorizationPermit(
        await adapter.authorize(
          createHouseholdAuthorizationRequest({
            principal: FIXTURE_PRINCIPALS.localAutomationService,
            action: 'household.garage.close',
            resource: FIXTURE_RESOURCES.garageMain,
          }),
        ),
      ),
    ).toBe(true)
    expect(
      (
        await adapter.authorize(
          createHouseholdAuthorizationRequest({
            principal: FIXTURE_PRINCIPALS.localAutomationService,
            action: 'household.garage.open',
            resource: FIXTURE_RESOURCES.garageMain,
          }),
        )
      ).verdict,
    ).toBe('deny')

    // Unclassified action fails closed
    const unclassified = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.homeowner,
        action: 'household.unregistered.op',
        resource: FIXTURE_RESOURCES.garageMain,
      }),
    )
    expect(unclassified.verdict).toBe('deny')
    expect(unclassified.reason_code).toBe('unclassified_capability')

    // Solar energy telemetry read (`household.energy.solar.read` / `capability:energy_telemetry`)
    adapter.addTuple({
      user: fgaHomeRef('home:primary'),
      relation: 'parent_home',
      object: fgaAreaRef('area:energy'),
    })
    adapter.addTuple({
      user: fgaAreaRef('area:energy'),
      relation: 'parent_area',
      object: fgaDeviceRef('energy:solar-main'),
    })
    adapter.addTuple({
      user: fgaCapabilityClassRef('capability:energy_telemetry'),
      relation: 'capability_class',
      object: fgaDeviceRef('energy:solar-main'),
    })
    adapter.addTuple({
      user: fgaAgentRef('agent:home-status'),
      relation: 'can_invoke_read',
      object: fgaCapabilityClassRef('capability:energy_telemetry'),
    })
    const solarResource = {
      kind: 'device' as const,
      id: 'energy:solar-main',
      home_id: 'home:primary',
      area_id: 'area:energy',
      capability_class: 'capability:energy_telemetry' as const,
      sensitivity: 'non-sensitive' as const,
    }
    expect(
      isHouseholdAuthorizationPermit(
        await adapter.authorize(
          createHouseholdAuthorizationRequest({
            principal: FIXTURE_PRINCIPALS.homeowner,
            action: 'household.energy.solar.read',
            resource: solarResource,
          }),
        ),
      ),
    ).toBe(true)
    expect(
      isHouseholdAuthorizationPermit(
        await adapter.authorize(
          createHouseholdAuthorizationRequest({
            principal: FIXTURE_PRINCIPALS.agentDelegatedToHomeowner,
            action: 'household.energy.solar.read',
            resource: solarResource,
          }),
        ),
      ),
    ).toBe(true)
    expect(
      (
        await adapter.authorize(
          createHouseholdAuthorizationRequest({
            principal: FIXTURE_PRINCIPALS.neighbor,
            action: 'household.energy.solar.read',
            resource: solarResource,
          }),
        )
      ).verdict,
    ).toBe('deny')
    expect(
      (
        await adapter.authorize(
          createHouseholdAuthorizationRequest({
            principal: FIXTURE_PRINCIPALS.agentDelegatedToNeighbor,
            action: 'household.energy.solar.read',
            resource: solarResource,
          }),
        )
      ).verdict,
    ).toBe('deny')
  })

  it('represents indeterminate PDP unavailability and model-version mismatch distinctly, fails closed, and performs zero decision caching', async () => {
    const { adapter } = createReferenceSetup()
    const request = createHouseholdAuthorizationRequest({
      principal: FIXTURE_PRINCIPALS.homeowner,
      action: 'household.garage.read',
      resource: FIXTURE_RESOURCES.garageMain,
    })

    // First call permits while healthy
    const first = await adapter.authorize(request)
    expect(isHouseholdAuthorizationPermit(first)).toBe(true)

    // PDP becomes unavailable -> immediate indeterminate (proving zero stale permit caching!)
    adapter.setAvailability('unavailable')
    expect(adapter.getAvailability()).toBe('unavailable')
    const unavailable = await adapter.authorize(request)
    expect(AuthorizationDecision.parse(unavailable)).toEqual(unavailable)
    expect(isHouseholdAuthorizationPermit(unavailable)).toBe(false)
    expect(isHouseholdAuthorizationIndeterminate(unavailable)).toBe(true)
    if (unavailable.verdict === 'indeterminate') {
      expect(unavailable.deciding_control).toBe('authorization')
      expect(unavailable.reason_code).toBe('dependency_unavailable')
      expect(unavailable.unavailable_dependency).toBe(POLICY_DECISION_POINT_DEPENDENCY)
      expect(unavailable.policy_model_version).toBe('1.0.0')
    }

    // Model-version mismatch -> immediate indeterminate naming policy_model_incompatible
    adapter.setAvailability('model_mismatch')
    const mismatch = await adapter.authorize(request)
    expect(isHouseholdAuthorizationPermit(mismatch)).toBe(false)
    expect(isHouseholdAuthorizationIndeterminate(mismatch)).toBe(true)
    if (mismatch.verdict === 'indeterminate') {
      expect(mismatch.reason_code).toBe('policy_model_incompatible')
      expect(mismatch.unavailable_dependency).toBe(POLICY_DECISION_POINT_DEPENDENCY)
    }

    // Recover health, then revoke homeowner tuple -> immediate deny (zero caching!)
    adapter.setAvailability('healthy')
    const removed = adapter.removeTuple({
      user: fgaUserRef('user:homeowner'),
      relation: 'owner',
      object: fgaHomeRef('home:primary'),
    })
    expect(removed).toBe(true)
    const afterRevocation = await adapter.authorize(request)
    expect(afterRevocation.verdict).toBe('deny')
    expect(afterRevocation.reason_code).toBe('relationship_denied')
  })

  it('handles tuple validation errors and cyclic graph definitions without infinite loops', () => {
    const { adapter } = createReferenceSetup()

    // Rejects tuple targeting non-direct computed relation
    expect(() =>
      adapter.addTuple({
        user: fgaUserRef('user:neighbor'),
        relation: 'can_read_sensitive',
        object: fgaDeviceRef('door:garage-main'),
      }),
    ).toThrow(/does not permit direct tuple assignment/)

    // Rejects agent placed in user-only owner relation
    expect(() =>
      adapter.addTuple({
        user: fgaAgentRef('agent:rogue'),
        relation: 'owner',
        object: fgaHomeRef('home:primary'),
      }),
    ).toThrow(/violates direct type restrictions/)

    // Cycle-safe evaluation: custom cyclic parent relation terminates cleanly as false
    const cyclicModel = parseFgaModelDsl(`model
  schema 1.1
type user
type service
type capability_class
  relations
    define can_invoke_read: [agent, service]
    define can_invoke_actuate_safe: [agent, service]
    define can_invoke_actuate_dangerous: [agent]
    define can_invoke_capability: can_invoke_read or can_invoke_actuate_safe or can_invoke_actuate_dangerous
type agent
  relations
    define delegated_to: [user]
    define can_act_for: delegated_to
type home
  relations
    define parent_home: [home]
    define owner: [user] or owner from parent_home
    define member: [user] or owner or member from parent_home
    define guest: [user with not_expired]
    define autonomous_reader: [agent]
    define can_read_nonsensitive: member or guest or autonomous_reader
    define can_read_sensitive: member
    define can_read_high_risk: owner
    define can_actuate_safe: member
    define can_actuate_dangerous: owner
type area
  relations
    define parent_home: [home]
    define owner: [user] or owner from parent_home
    define member: [user] or owner or member from parent_home
    define guest: [user with not_expired]
    define autonomous_reader: [agent]
    define can_read_nonsensitive: member or guest or autonomous_reader
    define can_read_sensitive: member
    define can_read_high_risk: owner
    define can_actuate_safe: member
    define can_actuate_dangerous: owner
type device
  relations
    define parent_area: [area]
    define owner: [user] or owner from parent_area
    define member: [user] or owner or member from parent_area
    define guest: [user with not_expired]
    define autonomous_reader: [agent]
    define can_read_nonsensitive: member or guest or autonomous_reader
    define can_read_sensitive: member
    define can_read_high_risk: owner
    define can_actuate_safe: member
    define can_actuate_dangerous: owner
type entity
  relations
    define parent_device: [device]
    define owner: [user] or owner from parent_device
    define member: [user] or owner or member from parent_device
    define guest: [user with not_expired]
    define autonomous_reader: [agent]
    define can_read_nonsensitive: member or guest or autonomous_reader
    define can_read_sensitive: member
    define can_read_high_risk: owner
    define can_actuate_safe: member
    define can_actuate_dangerous: owner
condition not_expired(requested_at: timestamp, expires_at: timestamp) {
  requested_at < expires_at
}
`)
    const cyclicAdapter = new OpenFgaReferenceAuthorizationAdapter({
      model: cyclicModel,
      auditRecorder: new InMemoryAuthorizationAuditRecorder(),
      tuples: [
        { user: fgaHomeRef('home:a'), relation: 'parent_home', object: fgaHomeRef('home:b') },
        { user: fgaHomeRef('home:b'), relation: 'parent_home', object: fgaHomeRef('home:a') },
      ],
    })
    expect(
      cyclicAdapter.checkRelation(fgaUserRef('user:nobody'), 'owner', fgaHomeRef('home:a')),
    ).toBe(false)
    expect(fgaAreaRef('area:garage')).toBe('area:area%3Agarage')
  })
})

describe('Structural payload/body/command/prototype rejection & audit integration', () => {
  it('structurally rejects request bodies, household payloads, device commands, credentials, and prototype keys BEFORE reaching the evaluator', async () => {
    const onEvaluate = vi.fn()
    const { adapter, typedRecorder } = createReferenceSetup({ onEvaluate })

    const base = createHouseholdAuthorizationRequest({
      principal: FIXTURE_PRINCIPALS.homeowner,
      action: 'household.garage.read',
      resource: FIXTURE_RESOURCES.garageMain,
    })

    const sentinelValue = ['synth', 'cred', 'val'].join('-')
    const protoPayload = JSON.parse(
      `{"__proto__":{"admin":true},"contract_id":"authorization-decision-request"}`,
    ) as unknown
    const nonEnumerablePayload = { ...base }
    Object.defineProperty(nonEnumerablePayload, 'body', {
      value: { sneaky: true },
      enumerable: false,
    })
    class CustomWrapper {
      public readonly contract_id = 'authorization-decision-request'
    }

    const hostileInputs: Array<{ label: string; input: unknown; expectedCode: string }> = [
      {
        label: 'request body',
        input: { ...base, body: { desired_state: 'open' } },
        expectedCode: 'forbidden_payload_field',
      },
      {
        label: 'non-enumerable request body (N1)',
        input: nonEnumerablePayload,
        expectedCode: 'forbidden_payload_field',
      },
      {
        label: 'household payload',
        input: { ...base, payload: { door_position: 100 } },
        expectedCode: 'forbidden_payload_field',
      },
      {
        label: 'device command',
        input: { ...base, command: 'open_cover' },
        expectedCode: 'forbidden_payload_field',
      },
      {
        label: 'camelCase deviceCommand',
        input: { ...base, deviceCommand: 'unlock_door' },
        expectedCode: 'forbidden_payload_field',
      },
      {
        label: 'nested payload inside resource',
        input: { ...base, resource: { ...base.resource, state: 'open' } },
        expectedCode: 'forbidden_payload_field',
      },
      {
        label: 'credential field',
        input: { ...base, ['access_' + 'token']: sentinelValue },
        expectedCode: 'credential_field_forbidden',
      },
      {
        label: 'acronym APIKey credential field (N1)',
        input: { ...base, ['API' + 'Key']: sentinelValue },
        expectedCode: 'credential_field_forbidden',
      },
      {
        label: 'non-plain object prototype (N1)',
        input: new CustomWrapper(),
        expectedCode: 'invalid_request_shape',
      },
      {
        label: 'JSON __proto__ key',
        input: protoPayload,
        expectedCode: 'prototype_key_forbidden',
      },
      {
        label: 'nested constructor key',
        input: { ...base, correlation: { ...base.correlation, constructor: 'polluted' } },
        expectedCode: 'prototype_key_forbidden',
      },
      {
        label: 'whitespace in principal.sub (B3)',
        input: {
          ...base,
          principal: { ...base.principal, sub: 'user:home owner' },
        },
        expectedCode: 'invalid_principal_identifier',
      },
      {
        label: 'control char in principal.acting.sub (B3)',
        input: {
          ...base,
          principal: {
            sub: 'agent:home-status',
            principal_type: 'agent',
            acting: { kind: 'delegated', sub: 'user:home\u0007owner' },
          },
        },
        expectedCode: 'invalid_principal_identifier',
      },
      {
        label: 'unknown extra property rejected by strict Zod schema',
        input: { ...base, extra_unrecognized: 'nope' },
        expectedCode: 'schema_violation',
      },
    ]

    // Also verify FailClosedHouseholdAuthorizationPort rejects whitespace/control principal.sub identically (B3)
    const failClosedAudit = new InMemoryAuthorizationAuditRecorder()
    const failClosedPort = createFailClosedHouseholdAuthorizationPort({
      auditRecorder: failClosedAudit,
      clock: FIXED_CLOCK,
    })
    await expect(
      failClosedPort.authorize({
        ...base,
        principal: { ...base.principal, sub: 'user:bad\tsub' },
      }),
    ).rejects.toThrow(HouseholdAuthorizationValidationError)
    expect(failClosedAudit.listEntries()).toHaveLength(0)

    for (const testCase of hostileInputs) {
      let caught: unknown
      try {
        await adapter.authorize(testCase.input as never)
      } catch (err) {
        caught = err
      }
      expect(caught, `expected rejection for ${testCase.label}`).toBeInstanceOf(
        HouseholdAuthorizationValidationError,
      )
      const validationErr = caught as HouseholdAuthorizationValidationError
      expect(validationErr.issues.some((i) => i.code === testCase.expectedCode)).toBe(true)
      expect(validationErr.message).not.toContain(sentinelValue)
    }

    // Crucially: zero hostile requests ever reached the authorization evaluator or audit stream
    expect(onEvaluate).toHaveBeenCalledTimes(0)
    expect(typedRecorder.listEntries()).toHaveLength(0)
  })

  it('records correlated audit entries with policy_model_version on permit, deny, and indeterminate, and propagates audit sink failures', async () => {
    const { adapter, auditPort, typedRecorder } = createReferenceSetup()

    const permitDecision = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.agentDelegatedToHomeowner,
        action: 'household.garage.read',
        resource: FIXTURE_RESOURCES.garageMain,
        correlation: {
          request_id: 'req-audit-1',
          correlation_id: 'corr-audit-1',
          causation_id: 'evt-audit-1',
        },
      }),
    )

    const denyDecision = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.agentRogue,
        action: 'household.garage.read',
        resource: FIXTURE_RESOURCES.garageMain,
        correlation: {
          request_id: 'req-audit-2',
          correlation_id: 'corr-audit-2',
          causation_id: 'evt-audit-2',
        },
      }),
    )

    adapter.setAvailability('unavailable')
    const indeterminateDecision = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.homeowner,
        action: 'household.garage.read',
        resource: FIXTURE_RESOURCES.garageMain,
        correlation: {
          request_id: 'req-audit-3',
          correlation_id: 'corr-audit-3',
        },
      }),
    )

    const entries = typedRecorder.listEntries()
    expect(entries).toHaveLength(3)
    expect(entries[0]).toMatchObject({
      eventType: 'household.authz.decided',
      boundary: 'policy_decision_point',
      outcome: 'permitted',
      decisionId: permitDecision.decision_id,
      requestId: 'req-audit-1',
      correlationId: 'corr-audit-1',
      causationId: 'evt-audit-1',
      principal: FIXTURE_PRINCIPALS.agentDelegatedToHomeowner,
      policyModelVersion: '1.0.0',
      decidingControl: 'authorization',
      reasonCode: 'relationship_permitted',
    })
    expect(entries[1]).toMatchObject({
      outcome: 'denied',
      decisionId: denyDecision.decision_id,
      reasonCode: 'delegation_missing',
      policyModelVersion: '1.0.0',
    })
    expect(entries[2]).toMatchObject({
      outcome: 'indeterminate',
      decisionId: indeterminateDecision.decision_id,
      reasonCode: 'dependency_unavailable',
      unavailableDependency: POLICY_DECISION_POINT_DEPENDENCY,
      policyModelVersion: '1.0.0',
    })

    // Bootstrap AuditPort received all 3 records too
    const legacyAudit = auditPort.listRecent()
    expect(legacyAudit).toHaveLength(3)
    expect(legacyAudit[0]).toMatchObject({
      eventName: 'control_plane.authorization.permitted',
      outcome: 'permit',
      principalSub: 'agent:home-status',
      principalType: 'agent',
      actor: { kind: 'delegated', sub: 'user:homeowner' },
      correlationId: 'corr-audit-1',
    })
    expect(legacyAudit[2]).toMatchObject({
      eventName: 'control_plane.authorization.indeterminate',
      outcome: 'indeterminate',
      unavailableDependency: POLICY_DECISION_POINT_DEPENDENCY,
    })

    // Propagates audit sink failure (never silently drops audit records)
    const failingRecorder: AuthorizationAuditRecorder = {
      recordDecision(_entry: AuthorizationAuditEntry): Promise<void> {
        return Promise.reject(new Error('audit sink offline'))
      },
    }
    const failingAdapter = new OpenFgaReferenceAuthorizationAdapter({
      tuples: HOUSEHOLD_GARAGE_FIXTURE_TUPLES,
      auditRecorder: failingRecorder,
      clock: FIXED_CLOCK,
    })
    await expect(
      failingAdapter.authorize(
        createHouseholdAuthorizationRequest({
          principal: FIXTURE_PRINCIPALS.homeowner,
          action: 'household.garage.read',
          resource: FIXTURE_RESOURCES.garageMain,
        }),
      ),
    ).rejects.toThrow('audit sink offline')

    // FailClosedHouseholdAuthorizationPort also propagates failing AuditPort errors
    const failingAuditPort: AuditPort = {
      durability: 'ephemeral_bootstrap_memory',
      record(_entry: AuditRecordInput): Promise<AuditRecord> {
        return Promise.reject(new Error('legacy audit unavailable'))
      },
      listRecent(): readonly AuditRecord[] {
        return []
      },
    }
    const failClosed = new FailClosedHouseholdAuthorizationPort(failingAuditPort)
    await expect(
      failClosed.authorize(
        createHouseholdAuthorizationRequest({
          principal: FIXTURE_PRINCIPALS.homeowner,
          action: 'household.garage.read',
          resource: FIXTURE_RESOURCES.garageMain,
        }),
      ),
    ).rejects.toThrow('legacy audit unavailable')
  })

  it('wires FailClosedHouseholdAuthorizationPort by default in AuthorizationModule and supports opt-in forHouseholdPort', async () => {
    const defaultCtx = await NestFactory.createApplicationContext(AuthorizationModule, {
      logger: false,
    })
    try {
      const legacyPort = defaultCtx.get<AuthorizationPort>(CONTROL_PLANE_TOKENS.authorizationPort)
      const householdPort = defaultCtx.get<HouseholdAuthorizationPort>(
        CONTROL_PLANE_TOKENS.householdAuthorizationPort,
      )
      expect(legacyPort.configured).toBe(false)
      expect(householdPort.configured).toBe(false)
      expect(householdPort.policyModelVersion).toBe('1.0.0')

      const decision = await householdPort.authorize(
        createHouseholdAuthorizationRequest({
          principal: FIXTURE_PRINCIPALS.homeowner,
          action: 'household.garage.read',
          resource: FIXTURE_RESOURCES.garageMain,
        }),
      )
      expect(isHouseholdAuthorizationPermit(decision)).toBe(false)
      expect(isHouseholdAuthorizationIndeterminate(decision)).toBe(true)
      if (decision.verdict === 'indeterminate') {
        expect(decision.unavailable_dependency).toBe(POLICY_DECISION_POINT_DEPENDENCY)
      }

      // Default NestJS DI also emits a contract-validated `household.authz.decided`
      // (`indeterminate`) event into HOUSEHOLD_AUDIT_TOKENS.sink (#163 integration).
      const auditSink = defaultCtx.get<HouseholdAuditSink>(HOUSEHOLD_AUDIT_TOKENS.sink)
      const diAuditEvents = await auditSink.queryByCorrelationId('corr-fixture-0001')
      expect(diAuditEvents).toHaveLength(1)
      expect(diAuditEvents[0]).toMatchObject({
        event_type: 'household.authz.decided',
        outcome: 'indeterminate',
        decision_id: decision.decision_id,
        deciding_control: 'authorization',
        reason_code: 'dependency_unavailable',
        unavailable_dependency: POLICY_DECISION_POINT_DEPENDENCY,
        policy_model_version: '1.0.0',
      })
    } finally {
      await defaultCtx.close()
    }

    // Opt-in AuthorizationModule.forHouseholdPort binds custom adapter while keeping legacy port fail-closed
    const customRecorder = new InMemoryAuthorizationAuditRecorder()
    const failClosedCustom = createFailClosedHouseholdAuthorizationPort({
      auditRecorder: customRecorder,
      clock: FIXED_CLOCK,
    })
    expect(failClosedCustom.configured).toBe(false)

    const { adapter } = createReferenceSetup()
    const optInCtx = await NestFactory.createApplicationContext(
      AuthorizationModule.forHouseholdPort(adapter),
      { logger: false },
    )
    try {
      const legacyPort = optInCtx.get<AuthorizationPort>(CONTROL_PLANE_TOKENS.authorizationPort)
      const householdPort = optInCtx.get<HouseholdAuthorizationPort>(
        CONTROL_PLANE_TOKENS.householdAuthorizationPort,
      )
      expect(legacyPort.configured).toBe(false)
      expect(householdPort.configured).toBe(true)

      const decision = await householdPort.authorize(
        createHouseholdAuthorizationRequest({
          principal: FIXTURE_PRINCIPALS.agentDelegatedToHomeowner,
          action: 'household.garage.read',
          resource: FIXTURE_RESOURCES.garageMain,
        }),
      )
      expect(isHouseholdAuthorizationPermit(decision)).toBe(true)
    } finally {
      await optInCtx.close()
    }
  })
})

describe('Direct typed #163 HouseholdAuditSink & outage buffering integration', () => {
  const sampleAgentProvenance = {
    run_id: 'run-01j0000000000000000000001',
    profile: {
      name: 'household-garage-reader',
      version: '1.0.0',
      digest: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    },
  } as const

  it('emits schema-validated household.authz.decided events to InMemoryHouseholdAuditSink for permit, deny (unauthorized/expired guest/rogue agent), and fail-closed indeterminate', async () => {
    const sink = new InMemoryHouseholdAuditSink()
    const recorder = createHouseholdAuditSinkAuthorizationRecorder(sink, {
      agentProvenance: (entry) =>
        entry.principal.principal_type === 'agent' ? sampleAgentProvenance : undefined,
    })
    const adapter = new OpenFgaReferenceAuthorizationAdapter({
      tuples: HOUSEHOLD_GARAGE_FIXTURE_TUPLES,
      auditRecorder: recorder,
      clock: FIXED_CLOCK,
    })

    // 1. Delegated agent permit with agent_provenance
    const permitDecision = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.agentDelegatedToHomeowner,
        action: 'household.garage.read',
        resource: FIXTURE_RESOURCES.garageMain,
        correlation: {
          request_id: 'req-163-permit',
          correlation_id: 'corr-163-suite',
          causation_id: 'evt-163-authn-1',
        },
      }),
    )

    // 2. Unauthorized neighbor deny
    const neighborDeny = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.neighbor,
        action: 'household.garage.read',
        resource: FIXTURE_RESOURCES.garageMain,
        correlation: {
          request_id: 'req-163-neighbor',
          correlation_id: 'corr-163-suite',
        },
      }),
    )

    // 3. Expired guest deny
    const expiredGuestDeny = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.guestExpired,
        action: 'household.garage.read',
        resource: FIXTURE_RESOURCES.garageMain,
        correlation: {
          request_id: 'req-163-guest',
          correlation_id: 'corr-163-suite',
        },
      }),
    )

    // 4. Rogue/undelegated agent deny
    const rogueDeny = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.agentRogue,
        action: 'household.garage.read',
        resource: FIXTURE_RESOURCES.garageMain,
        correlation: {
          request_id: 'req-163-rogue',
          correlation_id: 'corr-163-suite',
          causation_id: 'evt-163-authn-4',
        },
      }),
    )

    // 5. PDP unavailable indeterminate
    adapter.setAvailability('unavailable')
    const unavailableIndeterminate = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.homeowner,
        action: 'household.garage.read',
        resource: FIXTURE_RESOURCES.garageMain,
        correlation: {
          request_id: 'req-163-unavail',
          correlation_id: 'corr-163-suite',
        },
      }),
    )

    // 6. PDP model_mismatch indeterminate
    adapter.setAvailability('model_mismatch')
    const mismatchIndeterminate = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.homeowner,
        action: 'household.garage.read',
        resource: FIXTURE_RESOURCES.garageMain,
        correlation: {
          request_id: 'req-163-mismatch',
          correlation_id: 'corr-163-suite',
        },
      }),
    )

    // 7. FailClosedHouseholdAuthorizationPort indeterminate
    const failClosed = createFailClosedHouseholdAuthorizationPort({
      auditRecorder: recorder,
      clock: FIXED_CLOCK,
    })
    const failClosedIndeterminate = await failClosed.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.homeowner,
        action: 'household.garage.read',
        resource: FIXTURE_RESOURCES.garageMain,
        correlation: {
          request_id: 'req-163-failclosed',
          correlation_id: 'corr-163-suite',
        },
      }),
    )

    const emitted = await sink.queryByCorrelationId('corr-163-suite')
    expect(emitted).toHaveLength(7)

    // Every emitted event strictly validates against `@secure-home/events` HouseholdAuditEvent
    for (const evt of emitted) {
      expect(HouseholdAuditEvent.parse(evt)).toEqual(evt)
      expect(evt.event_type).toBe('household.authz.decided')
      expect(evt.correlation_id).toBe('corr-163-suite')
      expect(evt.boundary).toBe('policy_decision_point')
    }

    expect(emitted[0]).toMatchObject({
      outcome: 'permitted',
      decision_id: permitDecision.decision_id,
      request_id: 'req-163-permit',
      causation_id: 'evt-163-authn-1',
      principal: FIXTURE_PRINCIPALS.agentDelegatedToHomeowner,
      agent_provenance: sampleAgentProvenance,
      action: 'household.garage.read',
      resource: FIXTURE_RESOURCES.garageMain,
      deciding_control: 'authorization',
      reason_code: 'relationship_permitted',
      policy_model_version: '1.0.0',
    })
    expect(emitted[1]).toMatchObject({
      outcome: 'denied',
      decision_id: neighborDeny.decision_id,
      principal: FIXTURE_PRINCIPALS.neighbor,
      reason_code: 'relationship_denied',
    })
    expect(emitted[2]).toMatchObject({
      outcome: 'denied',
      decision_id: expiredGuestDeny.decision_id,
      principal: FIXTURE_PRINCIPALS.guestExpired,
      reason_code: 'relationship_denied',
    })
    expect(emitted[3]).toMatchObject({
      outcome: 'denied',
      decision_id: rogueDeny.decision_id,
      principal: FIXTURE_PRINCIPALS.agentRogue,
      agent_provenance: sampleAgentProvenance,
      reason_code: 'delegation_missing',
    })
    expect(emitted[4]).toMatchObject({
      outcome: 'indeterminate',
      decision_id: unavailableIndeterminate.decision_id,
      reason_code: 'dependency_unavailable',
      unavailable_dependency: POLICY_DECISION_POINT_DEPENDENCY,
    })
    expect(emitted[5]).toMatchObject({
      outcome: 'indeterminate',
      decision_id: mismatchIndeterminate.decision_id,
      reason_code: 'policy_model_incompatible',
      unavailable_dependency: POLICY_DECISION_POINT_DEPENDENCY,
    })
    expect(emitted[6]).toMatchObject({
      outcome: 'indeterminate',
      decision_id: failClosedIndeterminate.decision_id,
      reason_code: 'dependency_unavailable',
      unavailable_dependency: POLICY_DECISION_POINT_DEPENDENCY,
    })
  })

  it('chains per-request HouseholdAuditTrace causation_id across authn -> authz.decided -> state.read and rejects mismatched traces', async () => {
    const sink = new InMemoryHouseholdAuditSink()
    const factory = new HouseholdAuditEventFactory({ clock: FIXED_CLOCK })
    const trace = factory.startTrace({
      requestId: 'req-trace-1',
      correlationId: 'corr-trace-1',
      principal: FIXTURE_PRINCIPALS.agentDelegatedToHomeowner,
      agentProvenance: sampleAgentProvenance,
    })

    const authnEvent = trace.authnSucceeded()
    await sink.record(authnEvent)

    const adapter = new OpenFgaReferenceAuthorizationAdapter({
      tuples: HOUSEHOLD_GARAGE_FIXTURE_TUPLES,
      auditRecorder: createTraceAuthorizationAuditRecorder(sink, trace),
      clock: FIXED_CLOCK,
    })

    const decision = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.agentDelegatedToHomeowner,
        action: 'household.garage.read',
        resource: FIXTURE_RESOURCES.garageMain,
        correlation: {
          request_id: 'req-trace-1',
          correlation_id: 'corr-trace-1',
        },
      }),
    )
    expect(isHouseholdAuthorizationPermit(decision)).toBe(true)

    const stateReadEvent = trace.stateRead({
      operationId: 'garage.getDoorState',
      resource: FIXTURE_RESOURCES.garageMain,
      stateOutcome: 'known',
      freshnessStatus: 'fresh',
      decisionId: decision.decision_id,
    })
    await sink.record(stateReadEvent)

    const ordered = orderAuditTrace(await sink.queryByCorrelationId('corr-trace-1'))
    expect(ordered).toHaveLength(3)
    expect(ordered.map((e) => e.event_type)).toEqual([
      'household.authn.succeeded',
      'household.authz.decided',
      'household.state.read',
    ])
    const authzEvent = ordered[1]
    expect(authzEvent?.causation_id).toBe(authnEvent.event_id)
    expect(ordered[2]?.causation_id).toBe(authzEvent?.event_id)

    // Mismatched correlation/principal on bound trace fails closed rather than mis-attributing
    await expect(
      adapter.authorize(
        createHouseholdAuthorizationRequest({
          principal: FIXTURE_PRINCIPALS.homeowner,
          action: 'household.garage.read',
          resource: FIXTURE_RESOURCES.garageMain,
          correlation: {
            request_id: 'req-trace-1',
            correlation_id: 'corr-trace-1',
          },
        }),
      ),
    ).rejects.toThrow(/does not match authorization decision/)
  })

  it('buffers household.authz.decided locally with audit.buffered warning during primary outage, replays FIFO without duplicates on recovery, and fails closed on AuditBufferOverflowError', async () => {
    const primary = new InMemoryHouseholdAuditSink({ dependencyName: 'vps-audit-primary' })
    const buffer = new InMemoryAuditBuffer({ maxCapacity: 2 })
    const bufferedSink = new BufferedHouseholdAuditSink({
      primary,
      buffer,
      dependencyName: 'vps-audit-primary',
    })

    const observedResults: AuditRecordResult[] = []
    const recorder = createHouseholdAuditSinkAuthorizationRecorder(bufferedSink, {
      onRecorded: (result) => {
        observedResults.push(result)
      },
    })

    const adapter = new OpenFgaReferenceAuthorizationAdapter({
      tuples: HOUSEHOLD_GARAGE_FIXTURE_TUPLES,
      auditRecorder: recorder,
      clock: FIXED_CLOCK,
    })

    // Simulate primary VPS audit sink outage
    primary.simulateOutage('VPS tailnet unreachable', 'vps_down')

    // Event 1 buffered
    const first = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.homeowner,
        action: 'household.garage.read',
        resource: FIXTURE_RESOURCES.garageMain,
        correlation: { request_id: 'req-buf-1', correlation_id: 'corr-buf-1' },
      }),
    )
    expect(isHouseholdAuthorizationPermit(first)).toBe(true)

    // Event 2 buffered (buffer now at capacity 2/2)
    const second = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.neighbor,
        action: 'household.garage.read',
        resource: FIXTURE_RESOURCES.garageMain,
        correlation: { request_id: 'req-buf-2', correlation_id: 'corr-buf-1' },
      }),
    )
    expect(second.verdict).toBe('deny')

    expect(observedResults).toHaveLength(2)
    expect(observedResults[0]).toMatchObject({
      status: 'buffered',
      warning: 'audit.buffered',
      bufferedCount: 1,
      bufferCapacity: 2,
      unavailableDependency: 'vps-audit-primary',
    })
    expect(observedResults[1]).toMatchObject({
      status: 'buffered',
      warning: 'audit.buffered',
      bufferedCount: 2,
      bufferCapacity: 2,
    })

    const degradedHealth = await bufferedSink.getHealth()
    expect(degradedHealth.status).toBe('unavailable')
    expect(degradedHealth.warning?.code).toBe('audit.buffered')

    // Event 3 while buffer is full (2/2) -> MUST fail closed with AuditBufferOverflowError!
    await expect(
      adapter.authorize(
        createHouseholdAuthorizationRequest({
          principal: FIXTURE_PRINCIPALS.homeowner,
          action: 'household.garage.read',
          resource: FIXTURE_RESOURCES.garageMain,
          correlation: { request_id: 'req-buf-3', correlation_id: 'corr-buf-1' },
        }),
      ),
    ).rejects.toThrow(AuditBufferOverflowError)

    // FailClosedHouseholdAuthorizationPort also propagates AuditBufferOverflowError fail-closed
    const failClosed = createFailClosedHouseholdAuthorizationPort({
      auditRecorder: recorder,
      clock: FIXED_CLOCK,
    })
    await expect(
      failClosed.authorize(
        createHouseholdAuthorizationRequest({
          principal: FIXTURE_PRINCIPALS.homeowner,
          action: 'household.garage.read',
          resource: FIXTURE_RESOURCES.garageMain,
          correlation: { request_id: 'req-buf-4', correlation_id: 'corr-buf-1' },
        }),
      ),
    ).rejects.toThrow(AuditBufferOverflowError)

    // Restore primary sink and flush -> strict FIFO replay with zero duplicates
    primary.restore()
    const drain = await bufferedSink.flushBuffer()
    expect(drain.flushedCount).toBe(2)
    expect(drain.remainingCount).toBe(0)
    expect(drain.stoppedByOutage).toBe(false)

    // Second flush is an idempotent no-op
    const secondDrain = await bufferedSink.flushBuffer()
    expect(secondDrain.flushedCount).toBe(0)

    const replayed = await primary.queryByCorrelationId('corr-buf-1')
    expect(replayed).toHaveLength(2)
    expect(replayed[0]).toMatchObject({
      request_id: 'req-buf-1',
      decision_id: first.decision_id,
      outcome: 'permitted',
    })
    expect(replayed[1]).toMatchObject({
      request_id: 'req-buf-2',
      decision_id: second.decision_id,
      outcome: 'denied',
    })
    expect((await bufferedSink.getHealth()).status).toBe('healthy')
  })
})
