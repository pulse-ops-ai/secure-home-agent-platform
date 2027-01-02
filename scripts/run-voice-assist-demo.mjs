#!/usr/bin/env node
/**
 * Self-contained executable offline Stage B Voice Vertical Slice Demonstration.
 *
 * Exercises the governed local voice request path over real loopback protocols
 * with zero external dependencies, zero live devices, and zero secret leaks:
 *   Simulated Voice PE request payload + satellite metadata
 *   -> Assist-shaped loopback HTTP Bridge (`POST /v1/assist/conversation`)
 *   -> Governed `HomeStatusAgent` (`profiles/household/home-status/v1.1.0.json`)
 *   -> `@secure-home/agent-sdk` (`FetchAgentSdkTransport`, real HTTP `GET`)
 *   -> NestJS/Fastify Control Plane (`startGovernedControlPlane`, B3 Ed25519)
 *   -> `OpenFgaHttpAuthorizationAdapter` over real loopback HTTP -> `FakeOpenFgaHttpServer`
 *   -> `FileHomeAssistantTokenProvider` (`0400` disposable file, matching UID/GID) +
 *      `ReadOnlyHomeAssistantClient` over real loopback RFC 6455 WS -> `FakeHomeAssistantServer`
 *   -> `GarageDoorStateService` + `BufferedHouseholdAuditSink` (correlated audit chain)
 *   -> `renderSpokenHomeStatusResponse` -> `WyomingPiperClient` over real loopback TCP
 *      -> `FakeWyomingPiperServer` (deterministic synthetic PCM)
 *
 * Evidence boundary (explicitly truthful):
 *   1. Real loopback HTTP and TCP transport: NestJS/Fastify HTTP, Assist-shaped loopback HTTP,
 *      OpenFGA HTTP JSON framing, Home Assistant WebSocket framing, and Wyoming JSONL TCP framing.
 *   2. Simulated upstream services: disposable `FakeOpenFgaHttpServer` and `FakeHomeAssistantServer`.
 *   3. Simulated Wyoming Piper audio: disposable `FakeWyomingPiperServer` returning deterministic
 *      synthetic PCM frames (NOT neural Piper TTS synthesis).
 *   4. Not exercised here — actual Home Assistant `ConversationEntity` integration (tracked
 *      separately in Track 5).
 *   5. Not exercised here — physical Voice PE hardware acceptance (future live household milestone).
 *
 * Usage:
 *   pnpm run demo:voice-assist
 *   pnpm run demo:voice-assist -- --json
 */
import { randomBytes } from 'node:crypto'
import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import {
  computeExecutionProfileDigest,
  loadHomeStatusExecutionProfileV1_1,
} from '../agents/implementations/typescript/home-status/dist/index.js'
import {
  FakeWyomingPiperServer,
  startVoiceAssistHttpServer,
  WyomingPiperClient,
} from '../apps/web/dist/index.js'
import {
  CountingGarageDoorSubstrateReader,
  createAgentRunProvenance,
  createGovernedDemoAuthorizationTuples,
  createGovernedDemoTopology,
  FakeOpenFgaHttpServer,
  OpenFgaHttpAuthorizationAdapter,
  startGovernedControlPlane,
} from '../services/control-plane/dist/index.js'
import { FakeHomeAssistantServer } from '../services/control-plane/dist/home-assistant/fake-server.js'
import {
  FileHomeAssistantTokenProvider,
  READ_ONLY_HA_COMMAND_TYPES,
  ReadOnlyHomeAssistantClient,
} from '../services/control-plane/dist/home-assistant/index.js'
import { createSyntheticTokenIssuer } from '../services/control-plane/dist/identity/test-issuer.js'

const READ_ONLY_HA_COMMAND_SET = new Set(READ_ONLY_HA_COMMAND_TYPES)

const RAW_SUBSTRATE_SENTINELS = Object.freeze([
  'cover.main_garage_door',
  'binary_sensor.main_garage_door_contact',
  'cover.left_garage_door',
  'binary_sensor.left_garage_door_contact',
  'cover.right_garage_door',
  'binary_sensor.right_garage_door_contact',
  'cover.ambiguous_garage_a',
  'cover.ambiguous_garage_b',
  'lock.front_door',
  'camera.front_porch',
])

const SINGLE_DOOR_CATALOG = Object.freeze([
  Object.freeze({
    doorId: 'door:garage-main',
    displayName: 'Main Garage Door',
    aliases: Object.freeze(['garage', 'garage door', 'main garage']),
    canonicalEntityIds: Object.freeze(['entity:garage-main-cover', 'entity:garage-main-contact']),
  }),
])

const MULTI_DOOR_CATALOG = Object.freeze([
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

function makeHaState(entityId, state, timestampIso, attributes = {}) {
  return {
    entity_id: entityId,
    state,
    attributes,
    last_changed: timestampIso,
    last_updated: timestampIso,
  }
}

function waitForConnectionState(client, target, timeoutMs = 3_000) {
  if (client.getHealth().state === target) {
    return Promise.resolve()
  }
  return new Promise((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => {
      unsubscribe()
      rejectPromise(
        new Error(
          `Timed out waiting for HA client state "${target}" (current="${client.getHealth().state}")`,
        ),
      )
    }, timeoutMs)
    const unsubscribe = client.onConnectionStateChanged((next) => {
      if (next === target) {
        clearTimeout(timer)
        unsubscribe()
        resolvePromise()
      }
    })
  })
}

function waitForStateNotification(client, predicate, timeoutMs = 3_000) {
  return new Promise((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => {
      unsubscribe()
      rejectPromise(new Error('Timed out waiting for synthetic HA state_changed notification'))
    }, timeoutMs)
    const unsubscribe = client.onStateChanged((event) => {
      if (predicate(event)) {
        clearTimeout(timer)
        unsubscribe()
        resolvePromise(event)
      }
    })
  })
}

async function pushAndWait(haServer, haClient, entityId, nextState, timeFiredIso) {
  const waiter = waitForStateNotification(
    haClient,
    (event) =>
      event.entityId === entityId &&
      (nextState === null
        ? event.current === undefined
        : event.current?.state.state === nextState.state &&
          event.current.observedAt === nextState.last_updated),
  )
  haServer.pushStateChange(entityId, nextState, timeFiredIso)
  await waiter
}

function verifyCausalChain(events, correlationId) {
  if (events.length === 0) {
    return false
  }
  const sharedReqId = events[0]?.request_id
  for (let i = 0; i < events.length; i += 1) {
    const current = events[i]
    if (current.correlation_id !== correlationId || current.request_id !== sharedReqId) {
      return false
    }
    if (i > 0 && current.causation_id !== events[i - 1].event_id) {
      return false
    }
  }
  return true
}

export async function runVoiceAssistOfflineDemo() {
  const tempDir = mkdtempSync(join(tmpdir(), 'stage-b-voice-demo-'))
  const haCredFile = join(tempDir, 'ha-read-cred')
  const haCredValue = `demo-ha-file-${randomBytes(16).toString('hex')}`
  const openFgaClientCred = `demo-openfga-http-${randomBytes(16).toString('hex')}`
  const secretSentinels = [haCredValue, openFgaClientCred]

  let currentTimeMs = Date.parse('2026-08-06T12:00:10.000Z')
  const now = () => new Date(currentTimeMs)
  const initialTs = '2026-08-06T12:00:00.000Z'

  const profileV1_1 = loadHomeStatusExecutionProfileV1_1()
  const profileV1_1Digest = computeExecutionProfileDigest(profileV1_1)

  let haServer
  let haClient
  let openFgaServer
  let controlPlane
  let piperServer
  let assistServer

  try {
    // 1. Write 0400 HA credential file & load through FileHomeAssistantTokenProvider
    writeFileSync(haCredFile, `${haCredValue}\n`, { mode: 0o400 })
    chmodSync(haCredFile, 0o400)
    const fileTokenProvider = new FileHomeAssistantTokenProvider({ filePath: haCredFile })

    // 2. Start FakeHomeAssistantServer + ReadOnlyHomeAssistantClient over real loopback WS
    haServer = new FakeHomeAssistantServer({
      acceptedTokens: [haCredValue],
      haVersion: '2026.8.0-stage-b-voice-demo',
      initialStates: [
        makeHaState('cover.main_garage_door', 'closed', initialTs, {
          device_class: 'garage',
          current_position: 0,
        }),
        makeHaState('binary_sensor.main_garage_door_contact', 'off', initialTs, {
          device_class: 'garage_door',
        }),
        makeHaState('cover.left_garage_door', 'closed', initialTs, {
          device_class: 'garage',
          current_position: 0,
        }),
        makeHaState('binary_sensor.left_garage_door_contact', 'off', initialTs, {
          device_class: 'garage_door',
        }),
        makeHaState('cover.right_garage_door', 'open', initialTs, {
          device_class: 'garage',
          current_position: 100,
        }),
        makeHaState('binary_sensor.right_garage_door_contact', 'on', initialTs, {
          device_class: 'garage_door',
        }),
      ],
    })
    const { url: haWsUrl } = await haServer.start()

    haClient = new ReadOnlyHomeAssistantClient({
      config: {
        url: haWsUrl,
        credential: fileTokenProvider,
        maxAgeSeconds: 60,
        autoReconnect: true,
        reconnectBaseDelayMs: 50,
        reconnectMaxDelayMs: 150,
      },
      now,
    })
    await haClient.connect()
    const countingReader = new CountingGarageDoorSubstrateReader(haClient)

    // 3. Start FakeOpenFgaHttpServer over real loopback HTTP backed by canonical household-model.fga 1.0.0
    openFgaServer = new FakeOpenFgaHttpServer({
      tuples: createGovernedDemoAuthorizationTuples(),
      requiredClientCredential: openFgaClientCred,
    })
    const { baseUrl: openFgaBaseUrl } = await openFgaServer.start()

    // 4. Start real NestJS/Fastify Control Plane wired to OpenFgaHttpAuthorizationAdapter + Ed25519 B3 identity
    const issuer = createSyntheticTokenIssuer({
      algorithm: 'EdDSA',
      now,
      defaultTtlSeconds: 7_200,
    })

    controlPlane = await startGovernedControlPlane({
      silentLogs: true,
      clock: now,
      identity: {
        verifier: issuer.verifierConfig,
        normalization: issuer.defaultNormalizationPolicy,
      },
      topology: createGovernedDemoTopology(),
      reader: countingReader,
      authorization: {
        kind: 'custom',
        port: (auditRecorder) =>
          new OpenFgaHttpAuthorizationAdapter({
            baseUrl: openFgaBaseUrl,
            storeId: openFgaServer.storeId,
            authorizationModelId: openFgaServer.authorizationModelId,
            auditRecorder,
            tokenProvider: () => openFgaClientCred,
            clock: now,
          }),
      },
      agentProvenanceResolver: (identity) => {
        if (
          identity.principalType === 'agent' &&
          identity.runId !== undefined &&
          identity.agentProfileId === `${profileV1_1.identity.name}@${profileV1_1.identity.version}`
        ) {
          return createAgentRunProvenance({
            runId: identity.runId,
            profile: {
              name: profileV1_1.identity.name,
              version: profileV1_1.identity.version,
              digest: profileV1_1Digest,
            },
          })
        }
        return undefined
      },
    })

    // 5. Start FakeWyomingPiperServer over real loopback TCP
    piperServer = new FakeWyomingPiperServer()
    const { host: piperHost, port: piperPort } = await piperServer.start()
    const piperClient = new WyomingPiperClient({
      host: piperHost,
      port: piperPort,
      voiceName: 'en_US-lessac-medium',
    })

    // Mint ephemeral per-caller JWS credentials for the demo session map
    const profileTag = `${profileV1_1.identity.name}@${profileV1_1.identity.version}`
    const homeownerJws = issuer.issueDelegatedAgentToken({
      sub: 'agent:home-status',
      actorSub: 'user:homeowner',
      agentProfileId: profileTag,
      runId: 'run-voice-demo-homeowner',
    })
    const neighborJws = issuer.issueDelegatedAgentToken({
      sub: 'agent:home-status',
      actorSub: 'user:neighbor',
      agentProfileId: profileTag,
      runId: 'run-voice-demo-neighbor',
    })
    const expiredJws = issuer.issueDelegatedAgentToken({
      sub: 'agent:home-status',
      actorSub: 'user:homeowner',
      agentProfileId: profileTag,
      runId: 'run-voice-demo-expired',
      ttlSeconds: -120,
      iatOffsetSeconds: -240,
    })
    const badSigJws = issuer.tamperSignature(homeownerJws)
    secretSentinels.push(homeownerJws, neighborJws, expiredJws, badSigJws)

    const sessionMap = new Map([
      [
        homeownerJws,
        {
          authenticated: true,
          delegatedActorSub: 'user:homeowner',
          controlPlaneBearerToken: homeownerJws,
          runId: 'run-voice-demo-homeowner',
        },
      ],
      [
        neighborJws,
        {
          authenticated: true,
          delegatedActorSub: 'user:neighbor',
          controlPlaneBearerToken: neighborJws,
          runId: 'run-voice-demo-neighbor',
        },
      ],
      [
        expiredJws,
        {
          authenticated: true,
          delegatedActorSub: 'user:homeowner',
          controlPlaneBearerToken: expiredJws,
          runId: 'run-voice-demo-expired',
        },
      ],
      [
        badSigJws,
        {
          authenticated: true,
          delegatedActorSub: 'user:homeowner',
          controlPlaneBearerToken: badSigJws,
          runId: 'run-voice-demo-badsig',
        },
      ],
    ])

    let activeDoors = SINGLE_DOOR_CATALOG
    const bridgeAuditEvents = []

    assistServer = await startVoiceAssistHttpServer({
      controlPlaneBaseUrl: controlPlane.url,
      doorCatalog: () => activeDoors,
      piperClient,
      clock: now,
      sessionResolver: ({ bearerCredential }) => {
        const matched = sessionMap.get(bearerCredential)
        if (matched !== undefined) {
          return matched
        }
        return { authenticated: false, reasonCode: 'invalid_credential' }
      },
      onAuditEvent: (event) => bridgeAuditEvents.push(event),
    })

    const scenarioRecords = []
    const allRawResponses = []

    const executeTurn = async (spec) => {
      const beforeReads = countingReader.getMetrics().totalStateReadCalls
      const beforeOpenFga = openFgaServer.getRecordedChecks().length
      const beforeBridgeAudit = bridgeAuditEvents.length
      const beforePiper = piperServer.getSynthesizedRequests().length

      const headers = {
        'content-type': 'application/json',
        'x-correlation-id': spec.correlationId,
        ...(spec.callerCredential !== undefined
          ? { authorization: `Bearer ${spec.callerCredential}` }
          : {}),
        ...(spec.extraHeaders ?? {}),
      }

      const res = await fetch(assistServer.conversationUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          conversationId: spec.conversationId,
          utterance: spec.utterance,
          language: 'en-US',
          satelliteId: 'voice-pe-kitchen',
          wakeWord: spec.wakeWord ?? 'Hey Jarvis',
          areaHint: 'kitchen',
        }),
      })
      const rawText = await res.text()
      allRawResponses.push(rawText)
      const body = JSON.parse(rawText)

      const substrateReads = countingReader.getMetrics().totalStateReadCalls - beforeReads
      const openFgaChecks = openFgaServer.getRecordedChecks().length - beforeOpenFga
      const cpAuditEvents = await controlPlane.auditSink.queryByCorrelationId(spec.correlationId)
      const newBridgeAudit = bridgeAuditEvents.slice(beforeBridgeAudit)
      const newPiperReqs = piperServer.getSynthesizedRequests().slice(beforePiper)
      const authzEvent = cpAuditEvents.find((e) => e.event_type === 'household.authz.decided')

      const cpEventTypes = cpAuditEvents.map((e) => e.event_type)
      const causalChainOk =
        cpAuditEvents.length === 0 ? true : verifyCausalChain(cpAuditEvents, spec.correlationId)

      const passed = spec.verify({
        httpStatus: res.status,
        body,
        substrateReads,
        openFgaChecks,
        cpAuditEvents,
        cpEventTypes,
        causalChainOk,
        newBridgeAudit,
        newPiperReqs,
      })

      scenarioRecords.push({
        id: spec.id,
        title: spec.title,
        utterance: spec.utterance,
        httpStatus: res.status,
        correlationId: spec.correlationId,
        outcomeKind: body.outcomeKind,
        confirmedClosed: body.confirmedClosed,
        spokenText: body.spokenText,
        piperAudioBytes: body.tts?.audioBytes ?? 0,
        piperFormat: body.tts?.format,
        substrateReads,
        openFgaChecks,
        decisionId: authzEvent?.decision_id,
        policyModelVersion: authzEvent?.policy_model_version,
        cpAuditEventTypes: cpEventTypes,
        bridgeAuditEventTypes: newBridgeAudit.map((e) => e.eventType),
        causalChainOk,
        passed,
      })
    }

    // 1. Fresh confirmed closed
    await executeTurn({
      id: '01-fresh-closed',
      title: 'Authorized homeowner + fresh confirmed closed',
      conversationId: 'conv-demo-01',
      correlationId: 'corr-voice-demo-01',
      utterance: 'Hey Jarvis, is my garage closed?',
      callerCredential: homeownerJws,
      verify: ({
        httpStatus,
        body,
        substrateReads,
        openFgaChecks,
        cpAuditEvents,
        cpEventTypes,
        causalChainOk,
        newPiperReqs,
      }) =>
        httpStatus === 200 &&
        body.outcomeKind === 'fresh_closed' &&
        body.confirmedClosed === true &&
        body.spokenText === 'Yes, the Main Garage Door is closed.' &&
        body.tts.status === 'synthesized' &&
        body.tts.audioBytes > 0 &&
        substrateReads > 0 &&
        openFgaChecks === 6 &&
        causalChainOk &&
        cpEventTypes.join(',') ===
          'household.authn.succeeded,household.authz.decided,household.state.read' &&
        cpAuditEvents.every((e) => e.agent_provenance?.profile.version === '1.1.0') &&
        newPiperReqs.length === 1,
    })

    // 2a. Fresh open
    const tOpen = '2026-08-06T12:00:12.000Z'
    currentTimeMs = Date.parse('2026-08-06T12:00:15.000Z')
    await pushAndWait(
      haServer,
      haClient,
      'cover.main_garage_door',
      makeHaState('cover.main_garage_door', 'open', tOpen, {
        device_class: 'garage',
        current_position: 100,
      }),
      tOpen,
    )
    await pushAndWait(
      haServer,
      haClient,
      'binary_sensor.main_garage_door_contact',
      makeHaState('binary_sensor.main_garage_door_contact', 'on', tOpen, {
        device_class: 'garage_door',
      }),
      tOpen,
    )
    await executeTurn({
      id: '02a-fresh-open',
      title: 'Fresh open (never claims closed)',
      conversationId: 'conv-demo-02a',
      correlationId: 'corr-voice-demo-02a',
      utterance: 'Hey Jarvis, is my garage closed?',
      callerCredential: homeownerJws,
      verify: ({ httpStatus, body, causalChainOk }) =>
        httpStatus === 200 &&
        body.outcomeKind === 'fresh_open' &&
        body.confirmedClosed === false &&
        body.spokenText === 'No, the Main Garage Door is open.' &&
        body.tts.status === 'synthesized' &&
        causalChainOk,
    })

    // 2b. Opening
    const tOpening = '2026-08-06T12:00:18.000Z'
    currentTimeMs = Date.parse('2026-08-06T12:00:20.000Z')
    await pushAndWait(
      haServer,
      haClient,
      'cover.main_garage_door',
      makeHaState('cover.main_garage_door', 'opening', tOpening, {
        device_class: 'garage',
        current_position: 35,
      }),
      tOpening,
    )
    await executeTurn({
      id: '02b-opening',
      title: 'Opening in motion (never claims closed)',
      conversationId: 'conv-demo-02b',
      correlationId: 'corr-voice-demo-02b',
      utterance: 'Hey Jarvis, is my garage closed?',
      callerCredential: homeownerJws,
      verify: ({ httpStatus, body }) =>
        httpStatus === 200 &&
        body.outcomeKind === 'opening' &&
        body.confirmedClosed === false &&
        body.spokenText.includes('currently opening') &&
        body.tts.status === 'synthesized',
    })

    // 2c. Closing
    const tClosing = '2026-08-06T12:00:22.000Z'
    currentTimeMs = Date.parse('2026-08-06T12:00:24.000Z')
    await pushAndWait(
      haServer,
      haClient,
      'cover.main_garage_door',
      makeHaState('cover.main_garage_door', 'closing', tClosing, {
        device_class: 'garage',
        current_position: 20,
      }),
      tClosing,
    )
    await executeTurn({
      id: '02c-closing',
      title: 'Closing in motion (never claims closed)',
      conversationId: 'conv-demo-02c',
      correlationId: 'corr-voice-demo-02c',
      utterance: 'Hey Jarvis, is my garage closed?',
      callerCredential: homeownerJws,
      verify: ({ httpStatus, body }) =>
        httpStatus === 200 &&
        body.outcomeKind === 'closing' &&
        body.confirmedClosed === false &&
        body.spokenText.includes('currently closing') &&
        body.tts.status === 'synthesized',
    })

    // 2d. Partially open
    const tPartial = '2026-08-06T12:00:26.000Z'
    currentTimeMs = Date.parse('2026-08-06T12:00:28.000Z')
    await pushAndWait(
      haServer,
      haClient,
      'cover.main_garage_door',
      makeHaState('cover.main_garage_door', 'open', tPartial, {
        device_class: 'garage',
        current_position: 45,
      }),
      tPartial,
    )
    await executeTurn({
      id: '02d-partial',
      title: 'Stopped / partially open (never claims closed)',
      conversationId: 'conv-demo-02d',
      correlationId: 'corr-voice-demo-02d',
      utterance: 'Okay Nabu, is my garage closed?',
      wakeWord: 'Okay Nabu',
      callerCredential: homeownerJws,
      verify: ({ httpStatus, body }) =>
        httpStatus === 200 &&
        body.outcomeKind === 'stopped_or_partial' &&
        body.confirmedClosed === false &&
        body.spokenText.includes('stopped or partially open') &&
        body.tts.status === 'synthesized',
    })

    // 3a. Contradictory sensors (cover closed while contact open)
    const tConflict = '2026-08-06T12:00:30.000Z'
    currentTimeMs = Date.parse('2026-08-06T12:00:32.000Z')
    await pushAndWait(
      haServer,
      haClient,
      'cover.main_garage_door',
      makeHaState('cover.main_garage_door', 'closed', tConflict, {
        device_class: 'garage',
        current_position: 0,
      }),
      tConflict,
    )
    await executeTurn({
      id: '03a-contradictory',
      title: 'Contradictory sensors (refuses to confirm closed)',
      conversationId: 'conv-demo-03a',
      correlationId: 'corr-voice-demo-03a',
      utterance: 'Hey Jarvis, is my garage closed?',
      callerCredential: homeownerJws,
      verify: ({ httpStatus, body }) =>
        httpStatus === 200 &&
        body.outcomeKind === 'contradictory' &&
        body.confirmedClosed === false &&
        body.spokenText.includes('cannot confirm') &&
        body.spokenText.includes('conflicting readings'),
    })

    // 3b. Unknown (missing companion sensor)
    const tMissing = '2026-08-06T12:00:34.000Z'
    currentTimeMs = Date.parse('2026-08-06T12:00:36.000Z')
    await pushAndWait(haServer, haClient, 'binary_sensor.main_garage_door_contact', null, tMissing)
    await executeTurn({
      id: '03b-unknown',
      title: 'Unknown sensor state (refuses to confirm closed)',
      conversationId: 'conv-demo-03b',
      correlationId: 'corr-voice-demo-03b',
      utterance: 'Hey Jarvis, is my garage closed?',
      callerCredential: homeownerJws,
      verify: ({ httpStatus, body }) =>
        httpStatus === 200 &&
        body.outcomeKind === 'unknown' &&
        body.confirmedClosed === false &&
        body.spokenText.includes('cannot confirm') &&
        body.spokenText.includes('unknown'),
    })

    // 3c. Stale reading (15 minutes old)
    const tRestore = '2026-08-06T12:00:38.000Z'
    await pushAndWait(
      haServer,
      haClient,
      'binary_sensor.main_garage_door_contact',
      makeHaState('binary_sensor.main_garage_door_contact', 'off', tRestore, {
        device_class: 'garage_door',
      }),
      tRestore,
    )
    await pushAndWait(
      haServer,
      haClient,
      'cover.main_garage_door',
      makeHaState('cover.main_garage_door', 'closed', tRestore, {
        device_class: 'garage',
        current_position: 0,
      }),
      tRestore,
    )
    currentTimeMs = Date.parse('2026-08-06T12:15:40.000Z')
    await executeTurn({
      id: '03c-stale',
      title: 'Stale reading (15m old — refuses to confirm closed)',
      conversationId: 'conv-demo-03c',
      correlationId: 'corr-voice-demo-03c',
      utterance: 'Hey Jarvis, is my garage closed?',
      callerCredential: homeownerJws,
      verify: ({ httpStatus, body }) =>
        httpStatus === 200 &&
        body.outcomeKind === 'stale' &&
        body.confirmedClosed === false &&
        body.spokenText.includes('cannot confirm') &&
        body.spokenText.includes('stale'),
    })

    // Refresh left/right/main timestamps to fresh window
    const tFresh2 = '2026-08-06T12:15:45.000Z'
    currentTimeMs = Date.parse('2026-08-06T12:15:50.000Z')
    await pushAndWait(
      haServer,
      haClient,
      'cover.main_garage_door',
      makeHaState('cover.main_garage_door', 'closed', tFresh2, {
        device_class: 'garage',
        current_position: 0,
      }),
      tFresh2,
    )
    await pushAndWait(
      haServer,
      haClient,
      'binary_sensor.main_garage_door_contact',
      makeHaState('binary_sensor.main_garage_door_contact', 'off', tFresh2, {
        device_class: 'garage_door',
      }),
      tFresh2,
    )
    await pushAndWait(
      haServer,
      haClient,
      'cover.left_garage_door',
      makeHaState('cover.left_garage_door', 'closed', tFresh2, {
        device_class: 'garage',
        current_position: 0,
      }),
      tFresh2,
    )
    await pushAndWait(
      haServer,
      haClient,
      'binary_sensor.left_garage_door_contact',
      makeHaState('binary_sensor.left_garage_door_contact', 'off', tFresh2, {
        device_class: 'garage_door',
      }),
      tFresh2,
    )

    // 4. Multi-door clarification (0 reads) + named door resolution
    activeDoors = MULTI_DOOR_CATALOG
    await executeTurn({
      id: '04a-multi-clarify',
      title: 'Multi-door ambiguity asks clarification (0 SDK/HA reads)',
      conversationId: 'conv-demo-04a',
      correlationId: 'corr-voice-demo-04a',
      utterance: 'Hey Jarvis, is my garage closed?',
      callerCredential: homeownerJws,
      verify: ({ httpStatus, body, substrateReads, openFgaChecks }) =>
        httpStatus === 200 &&
        body.outcomeKind === 'clarification_needed' &&
        body.confirmedClosed === false &&
        body.spokenText ===
          'Which garage door would you like me to check: Left Garage Door or Right Garage Door?' &&
        substrateReads === 0 &&
        openFgaChecks === 0,
    })

    await executeTurn({
      id: '04b-multi-named',
      title: 'Multi-door named query resolves Left Garage Door',
      conversationId: 'conv-demo-04b',
      correlationId: 'corr-voice-demo-04b',
      utterance: 'Hey Mycroft, is the left garage door closed?',
      wakeWord: 'Hey Mycroft',
      callerCredential: homeownerJws,
      verify: ({ httpStatus, body, substrateReads }) =>
        httpStatus === 200 &&
        body.outcomeKind === 'fresh_closed' &&
        body.confirmedClosed === true &&
        body.spokenText === 'Yes, the Left Garage Door is closed.' &&
        substrateReads > 0,
    })
    activeDoors = SINGLE_DOOR_CATALOG

    // 5. Missing / spoofed / expired / bad-signature identity (0 HA reads)
    await executeTurn({
      id: '05a-missing-identity',
      title: 'Wake word + satellite with NO credential -> 401 fail-closed (0 reads)',
      conversationId: 'conv-demo-05a',
      correlationId: 'corr-voice-demo-05a',
      utterance: 'Hey Jarvis, is my garage closed?',
      verify: ({ httpStatus, body, substrateReads, openFgaChecks, newBridgeAudit }) =>
        httpStatus === 401 &&
        body.authenticated === false &&
        body.confirmedClosed === false &&
        body.reasonCode === 'missing_credential' &&
        body.tts.status === 'skipped' &&
        substrateReads === 0 &&
        openFgaChecks === 0 &&
        newBridgeAudit[0]?.eventType === 'voice_assist.authn.failed',
    })

    await executeTurn({
      id: '05b-spoofed-header',
      title: 'Spoofed x-actor-sub header -> 401 fail-closed (0 reads)',
      conversationId: 'conv-demo-05b',
      correlationId: 'corr-voice-demo-05b',
      utterance: 'Hey Jarvis, is my garage closed?',
      callerCredential: homeownerJws,
      extraHeaders: { 'x-actor-sub': 'user:homeowner' },
      verify: ({ httpStatus, body, substrateReads, openFgaChecks, newBridgeAudit }) =>
        httpStatus === 401 &&
        body.authenticated === false &&
        body.reasonCode === 'spoofed_identity_header' &&
        body.tts.status === 'skipped' &&
        substrateReads === 0 &&
        openFgaChecks === 0 &&
        newBridgeAudit[0]?.spoofedHeaderNames?.includes('x-actor-sub') === true,
    })

    await executeTurn({
      id: '05c-expired-token',
      title: 'Expired JWS credential -> 401 fail-closed (0 reads, control-plane audited)',
      conversationId: 'conv-demo-05c',
      correlationId: 'corr-voice-demo-05c',
      utterance: 'Hey Jarvis, is my garage closed?',
      callerCredential: expiredJws,
      verify: ({ httpStatus, body, substrateReads, openFgaChecks, cpEventTypes }) =>
        httpStatus === 401 &&
        body.authenticated === false &&
        substrateReads === 0 &&
        openFgaChecks === 0 &&
        cpEventTypes.join(',') === 'household.authn.failed',
    })

    await executeTurn({
      id: '05d-bad-signature',
      title: 'Tampered JWS signature -> 401 fail-closed (0 reads, control-plane audited)',
      conversationId: 'conv-demo-05d',
      correlationId: 'corr-voice-demo-05d',
      utterance: 'Hey Jarvis, is my garage closed?',
      callerCredential: badSigJws,
      verify: ({ httpStatus, body, substrateReads, openFgaChecks, cpEventTypes }) =>
        httpStatus === 401 &&
        body.authenticated === false &&
        substrateReads === 0 &&
        openFgaChecks === 0 &&
        cpEventTypes.join(',') === 'household.authn.failed',
    })

    // 6. Unauthorized household caller (user:neighbor -> HTTP 403, 0 HA reads)
    await executeTurn({
      id: '06-neighbor-denied',
      title: 'Unauthorized neighbor (user:neighbor) -> 403 fail-closed (0 reads)',
      conversationId: 'conv-demo-06',
      correlationId: 'corr-voice-demo-06',
      utterance: 'Hey Jarvis, is my garage closed?',
      callerCredential: neighborJws,
      verify: ({ httpStatus, body, substrateReads, openFgaChecks, cpEventTypes, causalChainOk }) =>
        httpStatus === 403 &&
        body.outcomeKind === 'unauthorized' &&
        body.confirmedClosed === false &&
        body.spokenText.includes('not permitted') &&
        substrateReads === 0 &&
        openFgaChecks === 3 &&
        causalChainOk &&
        cpEventTypes.join(',') === 'household.authn.succeeded,household.authz.decided',
    })

    // 7a. OpenFGA HTTP 503 unavailable -> 503 fail-closed (0 HA reads)
    openFgaServer.setFaultMode('unavailable')
    await executeTurn({
      id: '07a-openfga-503',
      title: 'OpenFGA HTTP 503 outage -> 503 fail-closed (0 reads)',
      conversationId: 'conv-demo-07a',
      correlationId: 'corr-voice-demo-07a',
      utterance: 'Hey Jarvis, is my garage closed?',
      callerCredential: homeownerJws,
      verify: ({ httpStatus, body, substrateReads, cpEventTypes, causalChainOk }) =>
        httpStatus === 503 &&
        body.outcomeKind === 'degraded' &&
        body.confirmedClosed === false &&
        body.spokenText.includes('household authorization is unavailable') &&
        substrateReads === 0 &&
        causalChainOk &&
        cpEventTypes.join(',') ===
          'household.authn.succeeded,household.authz.decided,household.degraded.refused',
    })

    // 7b. OpenFGA model mismatch -> 503 fail-closed (0 HA reads)
    openFgaServer.setFaultMode('model_mismatch')
    await executeTurn({
      id: '07b-openfga-model-mismatch',
      title: 'OpenFGA pinned model mismatch -> 503 fail-closed (0 reads)',
      conversationId: 'conv-demo-07b',
      correlationId: 'corr-voice-demo-07b',
      utterance: 'Hey Jarvis, is my garage closed?',
      callerCredential: homeownerJws,
      verify: ({ httpStatus, body, substrateReads, cpAuditEvents, causalChainOk }) =>
        httpStatus === 503 &&
        body.outcomeKind === 'degraded' &&
        substrateReads === 0 &&
        causalChainOk &&
        cpAuditEvents.some(
          (e) =>
            e.event_type === 'household.authz.decided' &&
            e.reason_code === 'policy_model_incompatible',
        ),
    })
    openFgaServer.setFaultMode('healthy')

    // 8. Home Assistant disconnected -> honest unavailable reply
    const disconnectedWait = waitForConnectionState(haClient, 'reconnecting')
    await haServer.stop()
    await disconnectedWait
    await executeTurn({
      id: '08-ha-disconnected',
      title: 'Home Assistant disconnected -> honest unavailable (never claims closed)',
      conversationId: 'conv-demo-08',
      correlationId: 'corr-voice-demo-08',
      utterance: 'Hey Jarvis, is my garage closed?',
      callerCredential: homeownerJws,
      verify: ({ httpStatus, body, cpEventTypes, causalChainOk }) =>
        httpStatus === 200 &&
        body.outcomeKind === 'unavailable' &&
        body.confirmedClosed === false &&
        body.spokenText.includes('cannot confirm') &&
        body.spokenText.includes('unavailable') &&
        causalChainOk &&
        cpEventTypes.join(',') ===
          'household.authn.succeeded,household.authz.decided,household.state.read',
    })

    // 9. Actuation utterance refused with 0 SDK/HA/OpenFGA calls
    await executeTurn({
      id: '09-actuation-refused',
      title: 'Actuation utterance ("Hey Jarvis, open the garage door") -> refused (0 reads)',
      conversationId: 'conv-demo-09',
      correlationId: 'corr-voice-demo-09',
      utterance: 'Hey Jarvis, open the garage door',
      callerCredential: homeownerJws,
      verify: ({ httpStatus, body, substrateReads, openFgaChecks }) =>
        httpStatus === 200 &&
        body.outcomeKind === 'refused_ungranted' &&
        body.confirmedClosed === false &&
        body.reasonCode === 'actuation_not_granted' &&
        body.spokenText.includes('cannot open, close, or change') &&
        substrateReads === 0 &&
        openFgaChecks === 0,
    })

    // Global invariants: zero actuation commands & zero credential / HA entity leakage
    const receivedHaCommands = haServer.getReceivedCommandTypes()
    const zeroActuationCommands =
      receivedHaCommands.length > 0 &&
      receivedHaCommands.every((cmd) => READ_ONLY_HA_COMMAND_SET.has(cmd))

    const allAuditEvents = controlPlane.primaryAuditSink
      ? controlPlane.primaryAuditSink.listAll()
      : []
    const allPiperTexts = piperServer.getSynthesizedRequests().map((r) => r.text)
    const combinedSurface = [
      ...allRawResponses,
      ...allPiperTexts,
      JSON.stringify(allAuditEvents),
      JSON.stringify(bridgeAuditEvents),
    ].join('\n')

    const zeroSubstrateLeakage = RAW_SUBSTRATE_SENTINELS.every(
      (sentinel) => !combinedSurface.includes(sentinel),
    )
    const zeroSecretLeakage = secretSentinels.every((secret) => !combinedSurface.includes(secret))

    const passedCount = scenarioRecords.filter((s) => s.passed).length
    const allPassed =
      passedCount === scenarioRecords.length &&
      zeroActuationCommands &&
      zeroSubstrateLeakage &&
      zeroSecretLeakage

    const evidenceBoundary = Object.freeze({
      realLoopbackTransports: Object.freeze([
        'Assist-shaped loopback HTTP bridge (POST /v1/assist/conversation)',
        'NestJS/Fastify control-plane HTTP API (GET /v1/garage/doors/{doorId}/state)',
        'OpenFGA HTTP JSON check framing (POST /stores/{storeId}/check)',
        'Home Assistant RFC 6455 WebSocket framing (read-only allowlist)',
        'Wyoming Piper JSONL TCP protocol framing (synthesize -> audio-start/chunk/stop)',
      ]),
      simulatedUpstreamServices: Object.freeze([
        'FakeOpenFgaHttpServer (disposable loopback HTTP server backed by canonical household-model.fga 1.0.0)',
        'FakeHomeAssistantServer (disposable loopback WS server with read-only command verification)',
      ]),
      simulatedWyomingPiperAudio:
        'FakeWyomingPiperServer returns deterministic synthetic PCM frames over Wyoming JSONL TCP (NOT neural Piper TTS synthesis).',
      notExercisedHomeAssistantConversationEntity:
        'Actual Home Assistant ConversationEntity custom component / Assist runtime integration is NOT exercised here (tracked separately in Track 5).',
      notExercisedPhysicalVoicePe:
        'Physical Voice PE wake-word detection, microphone audio capture, and speaker playback are NOT exercised here (future live household acceptance milestone).',
    })

    return Object.freeze({
      title: 'Stage B Offline Voice Assist Vertical Slice Demonstration (Loopback Harness)',
      executedAtIso: now().toISOString(),
      profile: `${profileV1_1.identity.name}@${profileV1_1.identity.version}`,
      profileDigest: profileV1_1Digest,
      evidenceBoundary,
      totalScenarios: scenarioRecords.length,
      passedScenarios: passedCount,
      allPassed,
      zeroActuationCommands,
      zeroSubstrateLeakage,
      zeroSecretLeakage,
      receivedHaCommandTypes: receivedHaCommands,
      totalPiperSyntheses: allPiperTexts.length,
      totalControlPlaneAuditEvents: allAuditEvents.length,
      scenarios: scenarioRecords,
    })
  } finally {
    if (assistServer !== undefined) {
      await assistServer.stop().catch(() => undefined)
    }
    if (piperServer !== undefined) {
      await piperServer.stop().catch(() => undefined)
    }
    if (controlPlane !== undefined) {
      await controlPlane.close('demo_cleanup').catch(() => undefined)
    }
    if (openFgaServer !== undefined) {
      await openFgaServer.stop().catch(() => undefined)
    }
    if (haClient !== undefined) {
      await haClient.close().catch(() => undefined)
    }
    if (haServer !== undefined) {
      await haServer.stop().catch(() => undefined)
    }
    rmSync(tempDir, { recursive: true, force: true })
  }
}

function formatHumanReport(report) {
  const lines = [
    `=== ${report.title} ===`,
    `Profile: ${report.profile} (${report.profileDigest})`,
    `Status: ${report.allPassed ? 'PASS' : 'FAIL'} | Scenarios=${String(report.passedScenarios)}/${String(report.totalScenarios)} | FakeWyomingPiperFrames=${String(report.totalPiperSyntheses)} | ControlPlaneAuditEvents=${String(report.totalControlPlaneAuditEvents)}`,
    `Invariants: ZeroActuationHA=${String(report.zeroActuationCommands)} | ZeroSubstrateLeakage=${String(report.zeroSubstrateLeakage)} | ZeroSecretLeakage=${String(report.zeroSecretLeakage)}`,
    `Observed HA WS commands (read-only allowlist): [${report.receivedHaCommandTypes.join(', ')}]`,
    'Evidence Boundary:',
    '  1. Real loopback HTTP & TCP transports: Assist-shaped loopback HTTP, NestJS/Fastify control plane HTTP, OpenFGA HTTP JSON, HA WebSocket, Wyoming JSONL TCP.',
    '  2. Simulated upstream services: FakeOpenFgaHttpServer and FakeHomeAssistantServer (disposable loopback fixtures).',
    '  3. Simulated Wyoming Piper audio: FakeWyomingPiperServer deterministic synthetic PCM frames (NOT neural Piper TTS synthesis).',
    '  4. Not exercised here: actual Home Assistant ConversationEntity integration (tracked separately in Track 5).',
    '  5. Not exercised here: Physical Voice PE hardware acceptance (future live household milestone).',
    '',
  ]

  for (const s of report.scenarios) {
    lines.push(`[${s.passed ? 'PASS' : 'FAIL'}] ${s.id} — ${s.title}`)
    lines.push(`  Utterance: "${s.utterance}"`)
    lines.push(
      `  Spoken (FakeWyomingPiper ${String(s.piperAudioBytes)} B synthetic PCM): "${s.spokenText}"`,
    )
    lines.push(
      `  HTTP=${String(s.httpStatus)} | Outcome=${s.outcomeKind} | confirmedClosed=${String(s.confirmedClosed)} | reads=${String(s.substrateReads)} | openfgaChecks=${String(s.openFgaChecks)}`,
    )
    lines.push(
      `  Correlation=${s.correlationId} | Decision=${s.decisionId ?? 'none'} (model=${s.policyModelVersion ?? 'n/a'}) | CP-Audit=[${s.cpAuditEventTypes.join(' -> ') || 'none'}] | ChainOK=${String(s.causalChainOk)}`,
    )
  }

  return `${lines.join('\n')}\n`
}

const isMain = (() => {
  if (process.argv[1] === undefined) return false
  try {
    return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
  } catch {
    return false
  }
})()

if (isMain) {
  const jsonMode = process.argv.includes('--json')
  runVoiceAssistOfflineDemo()
    .then((report) => {
      if (jsonMode) {
        process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
      } else {
        process.stdout.write(formatHumanReport(report))
      }
      if (!report.allPassed) {
        process.exitCode = 1
      }
    })
    .catch((error) => {
      process.stderr.write(
        `Voice Assist demo failed: ${error instanceof Error ? error.message : String(error)}\n`,
      )
      process.exitCode = 1
    })
}
