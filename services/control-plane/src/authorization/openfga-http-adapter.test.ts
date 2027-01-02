import { randomBytes } from 'node:crypto'
import { createServer, type RequestListener, type Server } from 'node:http'
import { inspect } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'

import { AuditBufferOverflowError } from '../audit/index.js'
import {
  createHouseholdAuthorizationRequest,
  FakeOpenFgaHttpServer,
  fgaAgentRef,
  fgaCapabilityClassRef,
  fgaDeviceRef,
  fgaHomeRef,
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
const rawHttpServersToStop: Server[] = []

afterEach(async () => {
  while (serversToStop.length > 0) {
    const server = serversToStop.pop()
    if (server !== undefined) {
      await server.stop()
    }
  }
  while (rawHttpServersToStop.length > 0) {
    const srv = rawHttpServersToStop.pop()
    if (srv !== undefined) {
      await new Promise<void>((resolve) => {
        srv.close(() => resolve())
      })
    }
  }
})

async function startRawHttpServer(handler: RequestListener): Promise<{ readonly baseUrl: string }> {
  const srv = createServer(handler)
  rawHttpServersToStop.push(srv)
  await new Promise<void>((resolve, reject) => {
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      srv.off('error', reject)
      resolve()
    })
  })
  const addr = srv.address()
  if (addr === null || typeof addr === 'string') {
    throw new Error('Failed to bind ephemeral port')
  }
  return { baseUrl: `http://127.0.0.1:${String(addr.port)}` }
}

describe('OpenFgaHttpAuthorizationAdapter over real loopback HTTP', () => {
  it('evaluates delegated homeowner permit (with store capability_class check), neighbor deny, expired guest/delegation deny, and unconditional autonomous sensitive deny over HTTP', async () => {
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

    // 1. Delegated agent for homeowner -> PERMIT across real HTTP /check calls including store capability_class verification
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
    expect(server.getRecordedChecks().map((entry) => entry.tupleKey?.relation)).toEqual([
      'can_act_for',
      'can_invoke_read',
      'can_read_sensitive',
      'capability_class',
      'capability_class',
      'capability_class',
    ])

    // 2. Delegated agent for unauthorized neighbor -> DENY (actor_unauthorized) before capability checks (oracle-free)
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

    expect(recorder.listEntries()).toHaveLength(6)
  })

  it('enforces store-bound capability_class and sensitivity floor (S1 regression: blocks autonomous agent and guest downgrade attacks on sensitive/high-risk devices)', async () => {
    const server = new FakeOpenFgaHttpServer({
      tuples: [
        ...HOUSEHOLD_GARAGE_FIXTURE_TUPLES,
        // Grant autonomous agent home-level autonomous_reader so it passes
        // can_read_nonsensitive on every device under home:primary!
        {
          user: fgaAgentRef('agent:home-status'),
          relation: 'autonomous_reader',
          object: fgaHomeRef('home:primary'),
        },
        // Dual-tagged device holding BOTH capability:sensor AND capability:camera (high-risk)
        {
          user: fgaHomeRef('home:primary'),
          relation: 'parent_home',
          object: fgaDeviceRef('sensor:dual-cam'),
        },
        {
          user: fgaCapabilityClassRef('capability:sensor'),
          relation: 'capability_class',
          object: fgaDeviceRef('sensor:dual-cam'),
        },
        {
          user: fgaCapabilityClassRef('capability:camera'),
          relation: 'capability_class',
          object: fgaDeviceRef('sensor:dual-cam'),
        },
      ],
    })
    serversToStop.push(server)
    const { baseUrl } = await server.start()

    const recorder = new InMemoryAuthorizationAuditRecorder()
    const adapter = new OpenFgaHttpAuthorizationAdapter({
      baseUrl,
      storeId: server.storeId,
      authorizationModelId: server.authorizationModelId,
      auditRecorder: recorder,
      clock: () => new Date(FIXTURE_TIMESTAMPS.activeBeforeExpiry),
    })

    // S1 Attack 1: Autonomous agent requests household.sensor.read with sensitivity='non-sensitive'
    // and OMITS capability_class on door:garage-main, lock:front-door, and camera:front-porch -> MUST DENY!
    for (const targetId of ['door:garage-main', 'lock:front-door', 'camera:front-porch']) {
      const attack = await adapter.authorize(
        createHouseholdAuthorizationRequest({
          principal: FIXTURE_PRINCIPALS.agentAutonomous,
          action: 'household.sensor.read',
          resource: {
            kind: 'device',
            id: targetId,
            sensitivity: 'non-sensitive',
            home_id: 'home:primary',
          },
        }),
      )
      expect(attack.verdict, `autonomous agent downgrade on ${targetId}`).toBe('deny')
      expect(attack.reason_code, `autonomous agent downgrade on ${targetId}`).toBe(
        'autonomous_not_permitted',
      )
    }

    // S1 Attack 2: Active guest requests household.sensor.read with sensitivity='non-sensitive'
    // and OMITS capability_class on door:garage-main, lock:front-door, camera:front-porch -> MUST DENY!
    for (const targetId of ['door:garage-main', 'lock:front-door', 'camera:front-porch']) {
      const guestAttack = await adapter.authorize(
        createHouseholdAuthorizationRequest({
          principal: FIXTURE_PRINCIPALS.guestActive,
          action: 'household.sensor.read',
          resource: {
            kind: 'device',
            id: targetId,
            sensitivity: 'non-sensitive',
            home_id: 'home:primary',
          },
        }),
      )
      expect(guestAttack.verdict, `active guest downgrade on ${targetId}`).toBe('deny')
    }

    // S1 Attack 3: Dual-tagged device (capability:sensor + capability:camera) raises floor to high-risk:
    // autonomous agent and guest MUST be denied even though capability:sensor IS bound!
    const dualAutonomous = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.agentAutonomous,
        action: 'household.sensor.read',
        resource: {
          kind: 'device',
          id: 'sensor:dual-cam',
          sensitivity: 'non-sensitive',
          home_id: 'home:primary',
        },
      }),
    )
    expect(dualAutonomous.verdict).toBe('deny')
    expect(dualAutonomous.reason_code).toBe('autonomous_not_permitted')

    const dualGuest = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.guestActive,
        action: 'household.sensor.read',
        resource: {
          kind: 'device',
          id: 'sensor:dual-cam',
          sensitivity: 'non-sensitive',
          home_id: 'home:primary',
        },
      }),
    )
    expect(dualGuest.verdict).toBe('deny')
    expect(dualGuest.reason_code).toBe('relationship_denied')

    // Legitimate non-sensitive sensor (sensor:garage-temp) still permits autonomous agent!
    const legitSensor = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.agentAutonomous,
        action: 'household.sensor.read',
        resource: FIXTURE_RESOURCES.garageTempSensor,
      }),
    )
    expect(legitSensor.verdict).toBe('permit')

    // Entity resource: legitimate delegated garage read permits, downgrade sensor read denies!
    const legitEntity = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.agentDelegatedToHomeowner,
        action: 'household.garage.read',
        resource: FIXTURE_RESOURCES.garageMainCoverEntity,
      }),
    )
    expect(legitEntity.verdict).toBe('permit')

    const entityDowngrade = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.agentAutonomous,
        action: 'household.sensor.read',
        resource: {
          kind: 'entity',
          id: 'entity:garage-main-cover',
          sensitivity: 'non-sensitive',
          home_id: 'home:primary',
        },
      }),
    )
    expect(entityDowngrade.verdict).toBe('deny')
    expect(entityDowngrade.reason_code).toBe('autonomous_not_permitted')

    // Device with parent_home but NO capability_class tuple fails closed with capability_missing!
    server.addTuple({
      user: fgaHomeRef('home:primary'),
      relation: 'parent_home',
      object: fgaDeviceRef('sensor:unbound-device'),
    })
    const unboundDevice = await adapter.authorize(
      createHouseholdAuthorizationRequest({
        principal: FIXTURE_PRINCIPALS.agentAutonomous,
        action: 'household.sensor.read',
        resource: {
          kind: 'device',
          id: 'sensor:unbound-device',
          sensitivity: 'non-sensitive',
          home_id: 'home:primary',
        },
      }),
    )
    expect(unboundDevice.verdict).toBe('deny')
    expect(unboundDevice.reason_code).toBe('capability_missing')
  })

  it('fails closed on HTTP 503, 401 credential mismatch, model mismatch, malformed JSON, non-boolean allowed, header model mismatch, 3xx redirect, oversized streaming response, timeout, server down, and propagates AuditBufferOverflowError', async () => {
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

    // 4. Timeout
    server.setFaultMode('timeout')
    const timedOut = await adapter.authorize(request)
    expect(timedOut.verdict).toBe('indeterminate')

    // 5. HTTP 401 client credential mismatch
    server.setFaultMode('healthy')
    const wrongCredAdapter = new OpenFgaHttpAuthorizationAdapter({
      baseUrl,
      storeId: server.storeId,
      authorizationModelId: server.authorizationModelId,
      auditRecorder: recorder,
      tokenProvider: () => `wrong-${randomBytes(8).toString('hex')}`,
      clock: () => new Date(FIXTURE_TIMESTAMPS.activeBeforeExpiry),
    })
    const authMismatch = await wrongCredAdapter.authorize(request)
    expect(authMismatch.verdict).toBe('indeterminate')
    if (authMismatch.verdict === 'indeterminate') {
      expect(authMismatch.reason_code).toBe('dependency_unavailable')
    }

    // 6. Server stopped (network failure)
    await server.stop()
    const down = await adapter.authorize(request)
    expect(down.verdict).toBe('indeterminate')

    // 7. Adversarial raw HTTP edge cases:
    //    - non-boolean `allowed` ("true", 1)
    //    - HTTP 200 with mismatched `x-openfga-authorization-model-id` header
    //    - 3xx redirect (`redirect: 'error'`)
    //    - oversized streaming body (> 64 KiB)
    let rawMode: 'string_allowed' | 'num_allowed' | 'header_mismatch' | 'redirect' | 'oversized' =
      'string_allowed'
    const { baseUrl: rawBaseUrl } = await startRawHttpServer((_req, res) => {
      if (rawMode === 'redirect') {
        res.statusCode = 302
        res.setHeader('location', 'http://127.0.0.1:9/evil')
        res.end()
        return
      }
      if (rawMode === 'oversized') {
        res.statusCode = 200
        res.setHeader('content-type', 'application/json')
        // Stream chunked response exceeding 64 KiB without Content-Length header
        res.write('{"allowed":true,"pad":"')
        res.write('a'.repeat(70_000))
        res.end('"}')
        return
      }
      if (rawMode === 'header_mismatch') {
        res.statusCode = 200
        res.setHeader('content-type', 'application/json')
        res.setHeader('x-openfga-authorization-model-id', 'model-unexpected-9-9-9')
        res.end(JSON.stringify({ allowed: true }))
        return
      }
      res.statusCode = 200
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ allowed: rawMode === 'string_allowed' ? 'true' : 1 }))
    })

    const rawAdapter = new OpenFgaHttpAuthorizationAdapter({
      baseUrl: rawBaseUrl,
      storeId: 'store-raw-test',
      authorizationModelId: 'model-raw-1-0-0',
      auditRecorder: recorder,
      clock: () => new Date(FIXTURE_TIMESTAMPS.activeBeforeExpiry),
    })

    rawMode = 'string_allowed'
    expect((await rawAdapter.authorize(request)).verdict).toBe('indeterminate')

    rawMode = 'num_allowed'
    expect((await rawAdapter.authorize(request)).verdict).toBe('indeterminate')

    rawMode = 'header_mismatch'
    const hdrMismatch = await rawAdapter.authorize(request)
    expect(hdrMismatch.verdict).toBe('indeterminate')
    if (hdrMismatch.verdict === 'indeterminate') {
      expect(hdrMismatch.reason_code).toBe('policy_model_incompatible')
    }

    rawMode = 'redirect'
    expect((await rawAdapter.authorize(request)).verdict).toBe('indeterminate')

    rawMode = 'oversized'
    expect((await rawAdapter.authorize(request)).verdict).toBe('indeterminate')

    // 8. AuditBufferOverflowError propagates fail-closed (never swallowed!)
    const overflowAdapter = new OpenFgaHttpAuthorizationAdapter({
      baseUrl: rawBaseUrl,
      storeId: 'store-raw-test',
      authorizationModelId: 'model-raw-1-0-0',
      auditRecorder: {
        recordDecision() {
          return Promise.reject(
            new AuditBufferOverflowError({
              capacity: 10,
              currentSize: 10,
              eventId: 'evt-overflow-1',
              dependency: 'audit-local-buffer',
            }),
          )
        },
      },
      clock: () => new Date(FIXTURE_TIMESTAMPS.activeBeforeExpiry),
    })
    await expect(overflowAdapter.authorize(request)).rejects.toThrow(AuditBufferOverflowError)

    for (const entry of recorder.listEntries()) {
      expect(entry.outcome).toBe('indeterminate')
      expect(JSON.stringify(entry)).not.toContain(clientCred)
    }
  })
})
