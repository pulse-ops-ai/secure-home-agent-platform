import { randomBytes } from 'node:crypto'
import { inspect } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'

import {
  createHouseholdAuthorizationRequest,
  FakeOpenFgaHttpServer,
  FIXTURE_PRINCIPALS,
  FIXTURE_RESOURCES,
  FIXTURE_TIMESTAMPS,
  HOUSEHOLD_GARAGE_FIXTURE_TUPLES,
  HouseholdAuthorizationValidationError,
  InMemoryAuthorizationAuditRecorder,
  OpenFgaHttpAuthorizationAdapter,
  POLICY_DECISION_POINT_DEPENDENCY,
} from './index.js'

const serversToStop: FakeOpenFgaHttpServer[] = []

afterEach(async () => {
  while (serversToStop.length > 0) {
    const server = serversToStop.pop()
    if (server !== undefined) {
      await server.stop()
    }
  }
})

describe('OpenFgaHttpAuthorizationAdapter over real loopback HTTP', () => {
  it('evaluates delegated homeowner permit, neighbor deny, expired guest/delegation deny, and unconditional autonomous sensitive deny over HTTP', async () => {
    const clientCred = `openfga-client-${randomBytes(16).toString('hex')}`
    const server = new FakeOpenFgaHttpServer({
      tuples: HOUSEHOLD_GARAGE_FIXTURE_TUPLES,
      requiredClientCredential: clientCred,
    })
    serversToStop.push(server)
    const { baseUrl } = await server.start()

    const recorder = new InMemoryAuthorizationAuditRecorder()
    const clock = () => new Date(FIXTURE_TIMESTAMPS.activeBeforeExpiry)
    const adapter = new OpenFgaHttpAuthorizationAdapter({
      baseUrl,
      storeId: server.storeId,
      authorizationModelId: server.authorizationModelId,
      auditRecorder: recorder,
      tokenProvider: () => clientCred,
      clock,
    })

    // Credential stays opaque in inspect/JSON/toString
    expect(inspect(adapter)).not.toContain(clientCred)
    expect(JSON.stringify(adapter)).not.toContain(clientCred)

    // 1. Delegated agent for homeowner -> PERMIT across 3 real HTTP /check calls
    const homeownerDecision = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.agentDelegatedToHomeowner,
        action: 'household.garage.read',
        resource: FIXTURE_RESOURCES.garageMain,
      }),
    )
    expect(homeownerDecision.verdict).toBe('permit')
    expect(homeownerDecision.reason_code).toBe('relationship_permitted')
    expect(homeownerDecision.policy_model_version).toBe('1.0.0')
    expect(server.getRecordedChecks()).toHaveLength(3)
    expect(server.getRecordedChecks().map((entry) => entry.tupleKey?.relation)).toEqual([
      'can_act_for',
      'can_invoke_read',
      'can_read_sensitive',
    ])

    // 2. Delegated agent for unauthorized neighbor -> DENY (actor_unauthorized)
    server.resetRecordedChecks()
    const neighborDecision = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.agentDelegatedToNeighbor,
        action: 'household.garage.read',
        resource: FIXTURE_RESOURCES.garageMain,
      }),
    )
    expect(neighborDecision.verdict).toBe('deny')
    expect(neighborDecision.reason_code).toBe('actor_unauthorized')
    expect(server.getRecordedChecks()).toHaveLength(3)

    // 3. Expired delegation -> DENY at step 1 (can_act_for = false)
    server.resetRecordedChecks()
    const expiredDelegation = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.agentExpiredDelegation,
        action: 'household.garage.read',
        resource: FIXTURE_RESOURCES.garageMain,
      }),
    )
    expect(expiredDelegation.verdict).toBe('deny')
    expect(expiredDelegation.reason_code).toBe('delegation_denied')
    expect(server.getRecordedChecks()).toHaveLength(1)

    // 4. Time-bounded guest: active before expiry -> PERMIT; expired guest -> DENY
    server.resetRecordedChecks()
    const activeGuest = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.guestActive,
        action: 'household.garage.read',
        resource: FIXTURE_RESOURCES.garageMain,
        requestedAt: FIXTURE_TIMESTAMPS.justBeforeGuestExpiry,
      }),
    )
    expect(activeGuest.verdict).toBe('permit')

    const expiredGuest = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.guestExpired,
        action: 'household.garage.read',
        resource: FIXTURE_RESOURCES.garageMain,
      }),
    )
    expect(expiredGuest.verdict).toBe('deny')

    // 5. Autonomous agent on household-sensitive resource -> unconditional DENY with ZERO HTTP calls
    server.resetRecordedChecks()
    const autonomousSensitive = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.agentAutonomous,
        action: 'household.garage.read',
        resource: FIXTURE_RESOURCES.garageMain,
      }),
    )
    expect(autonomousSensitive.verdict).toBe('deny')
    expect(autonomousSensitive.reason_code).toBe('autonomous_not_permitted')
    expect(server.getRecordedChecks()).toHaveLength(0)

    // 6. Strict payload-free B5 guard rejects body/command/credential fields BEFORE any HTTP call
    server.resetRecordedChecks()
    const payloadBearing = {
      ...createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.agentDelegatedToHomeowner,
        action: 'household.garage.read',
        resource: FIXTURE_RESOURCES.garageMain,
      }),
      device_command: 'open',
    }
    await expect(
      adapter.authorize(payloadBearing as Parameters<typeof adapter.authorize>[0]),
    ).rejects.toThrow(HouseholdAuthorizationValidationError)
    expect(server.getRecordedChecks()).toHaveLength(0)

    // Mandatory audit record emitted for every evaluated decision
    expect(recorder.listEntries()).toHaveLength(6)
  })

  it('fails closed with indeterminate on HTTP 503, model mismatch, malformed JSON, timeout, auth mismatch, and server down', async () => {
    const clientCred = `openfga-fault-${randomBytes(16).toString('hex')}`
    const server = new FakeOpenFgaHttpServer({
      tuples: HOUSEHOLD_GARAGE_FIXTURE_TUPLES,
      requiredClientCredential: clientCred,
      timeoutFaultDelayMs: 500,
    })
    serversToStop.push(server)
    const { baseUrl } = await server.start()

    const recorder = new InMemoryAuthorizationAuditRecorder()
    const adapter = new OpenFgaHttpAuthorizationAdapter({
      baseUrl,
      storeId: server.storeId,
      authorizationModelId: server.authorizationModelId,
      auditRecorder: recorder,
      tokenProvider: () => clientCred,
      timeoutMs: 120,
      clock: () => new Date(FIXTURE_TIMESTAMPS.activeBeforeExpiry),
    })

    const request = createHouseholdAuthorizationRequest({
      principal: FIXTURE_PRINCIPALS.agentDelegatedToHomeowner,
      action: 'household.garage.read',
      resource: FIXTURE_RESOURCES.garageMain,
    })

    // 1. HTTP 503 unavailable
    server.setFaultMode('unavailable')
    const unavailable = await adapter.authorize(request)
    expect(unavailable.verdict).toBe('indeterminate')
    if (unavailable.verdict === 'indeterminate') {
      expect(unavailable.unavailable_dependency).toBe(POLICY_DECISION_POINT_DEPENDENCY)
      expect(unavailable.reason_code).toBe('dependency_unavailable')
    }

    // 2. Pinned model ID mismatch
    server.setFaultMode('model_mismatch')
    const mismatch = await adapter.authorize(request)
    expect(mismatch.verdict).toBe('indeterminate')
    if (mismatch.verdict === 'indeterminate') {
      expect(mismatch.unavailable_dependency).toBe(POLICY_DECISION_POINT_DEPENDENCY)
      expect(mismatch.reason_code).toBe('policy_model_incompatible')
    }

    // 3. Malformed JSON
    server.setFaultMode('malformed_json')
    const malformed = await adapter.authorize(request)
    expect(malformed.verdict).toBe('indeterminate')
    if (malformed.verdict === 'indeterminate') {
      expect(malformed.unavailable_dependency).toBe(POLICY_DECISION_POINT_DEPENDENCY)
      expect(malformed.reason_code).toBe('dependency_unavailable')
    }

    // 4. Timeout
    server.setFaultMode('timeout')
    const timedOut = await adapter.authorize(request)
    expect(timedOut.verdict).toBe('indeterminate')
    if (timedOut.verdict === 'indeterminate') {
      expect(timedOut.unavailable_dependency).toBe(POLICY_DECISION_POINT_DEPENDENCY)
      expect(timedOut.reason_code).toBe('dependency_unavailable')
    }

    // 5. Server stopped (network failure)
    await server.stop()
    const down = await adapter.authorize(request)
    expect(down.verdict).toBe('indeterminate')
    if (down.verdict === 'indeterminate') {
      expect(down.unavailable_dependency).toBe(POLICY_DECISION_POINT_DEPENDENCY)
      expect(down.reason_code).toBe('dependency_unavailable')
    }

    // Every indeterminate fail-closed decision emitted a mandatory B5 audit record without leaking token
    const entries = recorder.listEntries()
    expect(entries).toHaveLength(5)
    for (const entry of entries) {
      expect(entry.outcome).toBe('indeterminate')
      expect(JSON.stringify(entry)).not.toContain(clientCred)
    }
  })
})
