import { randomBytes } from 'node:crypto'
import { type HomeStatusDoorCatalogEntry } from '@secure-home/agent-home-status'
import {
  createSyntheticAgentSdkTransport,
  createSyntheticJsonResponse,
  GARAGE_DOOR_STATE_TOOL_DECLARATION,
} from '@secure-home/agent-sdk'
import { afterEach, describe, expect, it } from 'vitest'

import {
  FakeWyomingPiperServer,
  startVoiceAssistHttpServer,
  WyomingPiperClient,
  WyomingProtocolError,
  type AssistConversationResponse,
  type RunningVoiceAssistHttpServer,
  type VoiceAssistAuditEvent,
} from './index.js'

const SINGLE_DOOR: readonly HomeStatusDoorCatalogEntry[] = Object.freeze([
  Object.freeze({
    doorId: 'door:garage-main',
    displayName: 'Main Garage Door',
    aliases: Object.freeze(['garage', 'garage door', 'main garage']),
    canonicalEntityIds: Object.freeze(['entity:garage-main-cover', 'entity:garage-main-contact']),
  }),
])

const piperServers: FakeWyomingPiperServer[] = []
const assistServers: RunningVoiceAssistHttpServer[] = []

afterEach(async () => {
  while (assistServers.length > 0) {
    const srv = assistServers.pop()
    if (srv !== undefined) {
      await srv.stop()
    }
  }
  while (piperServers.length > 0) {
    const srv = piperServers.pop()
    if (srv !== undefined) {
      await srv.stop()
    }
  }
})

describe('WyomingPiperClient & FakeWyomingPiperServer over real loopback TCP', () => {
  it('synthesizes audio over Wyoming JSONL framing and records spoken text cleanly', async () => {
    const server = new FakeWyomingPiperServer()
    piperServers.push(server)
    const { host, port } = await server.start()

    const client = new WyomingPiperClient({
      host,
      port,
      voiceName: 'en_US-lessac-medium',
    })

    const result = await client.synthesize('Yes, the Main Garage Door is closed.')
    expect(result.text).toBe('Yes, the Main Garage Door is closed.')
    expect(result.voiceName).toBe('en_US-lessac-medium')
    expect(result.audioBytes).toBeGreaterThan(0)
    expect(result.audio.length).toBe(result.audioBytes)
    expect(result.chunkCount).toBe(2)
    expect(result.format).toEqual({ rate: 22_050, width: 2, channels: 1 })
    expect(result.audioSha256).toMatch(/^[a-f0-9]{64}$/)

    const recorded = server.getSynthesizedRequests()
    expect(recorded).toHaveLength(1)
    expect(recorded[0]?.text).toBe('Yes, the Main Garage Door is closed.')
  })

  it('fails closed with WyomingProtocolError on remote error, disconnect, timeout, and invalid input', async () => {
    const server = new FakeWyomingPiperServer({ timeoutDelayMs: 400 })
    piperServers.push(server)
    const { host, port } = await server.start()
    const client = new WyomingPiperClient({ host, port, timeoutMs: 100 })

    await expect(client.synthesize('   ')).rejects.toThrow(WyomingProtocolError)
    await expect(client.synthesize('hello\nworld')).rejects.toThrow(WyomingProtocolError)

    server.setFaultMode('error')
    await expect(client.synthesize('test error')).rejects.toThrow(/REMOTE_ERROR/)

    server.setFaultMode('disconnect')
    await expect(client.synthesize('test disconnect')).rejects.toThrow(/PROTOCOL_ERROR/)

    server.setFaultMode('timeout')
    await expect(client.synthesize('test timeout')).rejects.toThrow(/TIMEOUT/)
  })
})

describe('VoiceAssistBridge & VoiceAssistHttpServer over real loopback HTTP', () => {
  it('enforces fail-closed identity (never trusting wake word / satellite / spoofed headers) and serves authorized Voice PE turns with Piper TTS', async () => {
    const piper = new FakeWyomingPiperServer()
    piperServers.push(piper)
    const { host, port } = await piper.start()
    const piperClient = new WyomingPiperClient({ host, port })

    const validSessionCred = `voice-session-${randomBytes(16).toString('hex')}`
    const cpCred = `cp-forwarded-${randomBytes(16).toString('hex')}`
    const auditEvents: VoiceAssistAuditEvent[] = []

    const syntheticTransport = createSyntheticAgentSdkTransport(
      ({ doorId, correlationId, requestId }) =>
        createSyntheticJsonResponse(200, {
          kind: 'resource',
          data: {
            outcome: 'known',
            resource: {
              kind: 'device',
              id: doorId ?? 'door:garage-main',
              sensitivity: 'household-sensitive',
              home_id: 'home:primary',
              area_id: 'area:garage',
              capability_class: 'capability:garage_door',
            },
            value: { position: 'closed' },
            freshness: {
              status: 'fresh',
              observed_at: '2026-08-06T12:00:00.000Z',
              received_at: '2026-08-06T12:00:01.000Z',
              max_age_seconds: 60,
            },
          },
          meta: {
            operation_id: GARAGE_DOOR_STATE_TOOL_DECLARATION.operationId,
            request_id: requestId ?? 'req-voice-test',
            correlation_id: correlationId ?? 'corr-voice-test',
            generated_at: '2026-08-06T12:00:05.000Z',
            schema_version: '2.0.0',
            warnings: [],
          },
        }),
    )

    const assist = await startVoiceAssistHttpServer({
      controlPlaneBaseUrl: 'http://127.0.0.1:49999',
      doorCatalog: SINGLE_DOOR,
      piperClient,
      transport: syntheticTransport,
      sessionResolver: ({ bearerCredential }) => {
        if (bearerCredential === validSessionCred) {
          return {
            authenticated: true,
            delegatedActorSub: 'user:homeowner',
            controlPlaneBearerToken: cpCred,
          }
        }
        return { authenticated: false, reasonCode: 'invalid_credential' }
      },
      onAuditEvent: (event) => auditEvents.push(event),
    })
    assistServers.push(assist)

    // 1. Wake word + satellite + utterance with NO Authorization header -> 401 fail-closed, 0 control-plane calls!
    const noAuthRes = await fetch(assist.conversationUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        conversationId: 'conv-no-auth-01',
        utterance: 'Hey Jarvis, is my garage closed?',
        language: 'en',
        satelliteId: 'voice-pe-kitchen',
        wakeWord: 'Hey Jarvis',
        areaHint: 'kitchen',
      }),
    })
    expect(noAuthRes.status).toBe(401)
    const noAuthBody = (await noAuthRes.json()) as AssistConversationResponse
    expect(noAuthBody.authenticated).toBe(false)
    expect(noAuthBody.confirmedClosed).toBe(false)
    expect(noAuthBody.reasonCode).toBe('missing_credential')
    expect(noAuthBody.tts.status).toBe('synthesized')
    expect(syntheticTransport.getCallCount()).toBe(0)

    // 2. Spoofed x-actor-sub header EVEN alongside valid Bearer -> 401 fail-closed, 0 control-plane calls!
    const spoofedRes = await fetch(assist.conversationUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${validSessionCred}`,
        'x-actor-sub': 'user:homeowner',
      },
      body: JSON.stringify({
        conversationId: 'conv-spoof-01',
        utterance: 'Hey Jarvis, is my garage closed?',
        language: 'en',
      }),
    })
    expect(spoofedRes.status).toBe(401)
    const spoofedBody = (await spoofedRes.json()) as AssistConversationResponse
    expect(spoofedBody.authenticated).toBe(false)
    expect(spoofedBody.reasonCode).toBe('spoofed_identity_header')
    expect(syntheticTransport.getCallCount()).toBe(0)

    // 3. Valid authenticated Voice PE request -> 200 confirmed closed + Piper TTS audio + zero leakage!
    const okRes = await fetch(assist.conversationUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${validSessionCred}`,
        'x-correlation-id': 'corr-voice-unit-001',
      },
      body: JSON.stringify({
        conversationId: 'conv-ok-01',
        utterance: 'Hey Jarvis, is my garage closed?',
        language: 'en-US',
        satelliteId: 'voice-pe-kitchen',
        wakeWord: 'Hey Jarvis',
      }),
    })
    expect(okRes.status).toBe(200)
    const okBody = (await okRes.json()) as AssistConversationResponse
    expect(okBody.authenticated).toBe(true)
    expect(okBody.outcomeKind).toBe('fresh_closed')
    expect(okBody.confirmedClosed).toBe(true)
    expect(okBody.spokenText).toBe('Yes, the Main Garage Door is closed.')
    expect(okBody.correlationId).toBe('corr-voice-unit-001')
    expect(okBody.profileVersion).toBe('1.1.0')
    expect(okBody.tts.status).toBe('synthesized')
    expect(okBody.tts.audioBytes).toBeGreaterThan(0)
    expect(syntheticTransport.getCallCount()).toBe(1)

    const serialized = JSON.stringify(okBody)
    expect(serialized).not.toContain(validSessionCred)
    expect(serialized).not.toContain(cpCred)
    expect(serialized).not.toContain('cover.')
    expect(auditEvents).toHaveLength(3)
    expect(auditEvents[0]?.eventType).toBe('voice_assist.authn.failed')
    expect(auditEvents[1]?.spoofedHeaderNames).toEqual(['x-actor-sub'])
    expect(auditEvents[2]?.eventType).toBe('voice_assist.conversation.completed')
  })
})
