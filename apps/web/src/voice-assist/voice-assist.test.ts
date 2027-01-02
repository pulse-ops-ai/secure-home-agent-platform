import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createConnection, createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type HomeStatusDoorCatalogEntry } from '@secure-home/agent-home-status'
import {
  createSyntheticAgentSdkTransport,
  createSyntheticJsonResponse,
  GARAGE_DOOR_STATE_TOOL_DECLARATION,
} from '@secure-home/agent-sdk'
import { afterEach, describe, expect, it } from 'vitest'

import {
  encodeWyomingEventFrame,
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
const rawTcpServers: Server[] = []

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
  while (rawTcpServers.length > 0) {
    const srv = rawTcpServers.pop()
    if (srv !== undefined) {
      await new Promise<void>((resolve) => {
        srv.close(() => resolve())
      })
    }
  }
})

async function startRawTcpServer(
  onConnection: (socket: Socket) => void,
): Promise<{ readonly host: string; readonly port: number }> {
  const srv = createServer(onConnection)
  rawTcpServers.push(srv)
  await new Promise<void>((resolve, reject) => {
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      srv.off('error', reject)
      resolve()
    })
  })
  const addr = srv.address()
  if (addr === null || typeof addr === 'string') {
    throw new Error('Failed to bind raw TCP server')
  }
  return { host: '127.0.0.1', port: addr.port }
}

function sendRawHttpWireRequest(port: number, rawHttp: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port })
    const chunks: Buffer[] = []
    socket.on('connect', () => {
      socket.write(rawHttp)
    })
    socket.on('data', (chunk: Buffer) => {
      chunks.push(chunk)
    })
    socket.on('end', () => {
      resolve(Buffer.concat(chunks).toString('utf8'))
    })
    socket.on('error', reject)
  })
}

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

  it('handles 1-byte TCP chunking, trailing data_length JSON blocks, oversized frames, and sanitizes control chars in remote errors', async () => {
    // 1. 1-byte chunked stream + data_length > 0 trailing JSON block
    const { host, port } = await startRawTcpServer((socket) => {
      socket.once('data', () => {
        const audioStartData = Buffer.from(
          JSON.stringify({ rate: 22_050, width: 2, channels: 1 }),
          'utf8',
        )
        const startFrame = Buffer.concat([
          Buffer.from(
            `${JSON.stringify({ type: 'audio-start', data_length: audioStartData.length })}\n`,
            'utf8',
          ),
          audioStartData,
        ])
        const pcm = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8])
        const chunkFrame = encodeWyomingEventFrame(
          'audio-chunk',
          { rate: 22_050, width: 2, channels: 1 },
          pcm,
        )
        const stopFrame = encodeWyomingEventFrame('audio-stop', {})
        const combined = Buffer.concat([startFrame, chunkFrame, stopFrame])
        // Drip-feed 1 byte at a time to stress incremental framing!
        for (let i = 0; i < combined.length; i += 1) {
          socket.write(combined.subarray(i, i + 1))
        }
        socket.end()
      })
    })
    const client = new WyomingPiperClient({ host, port })
    const res = await client.synthesize('Chunked framing test.')
    expect(res.audioBytes).toBe(8)
    expect(res.chunkCount).toBe(1)
    expect(res.format).toEqual({ rate: 22_050, width: 2, channels: 1 })

    // 2. Oversized header line (> 16 KiB) rejected with PROTOCOL_ERROR
    const oversizedSrv = await startRawTcpServer((socket) => {
      socket.once('data', () => {
        socket.write(`${'a'.repeat(20_000)}\n`)
        socket.end()
      })
    })
    const oversizedClient = new WyomingPiperClient({
      host: oversizedSrv.host,
      port: oversizedSrv.port,
    })
    await expect(oversizedClient.synthesize('test oversized')).rejects.toThrow(/PROTOCOL_ERROR/)

    // 3. Remote error with embedded control chars (\r\n\t) is sanitized in error message
    const ctrlErrSrv = await startRawTcpServer((socket) => {
      socket.once('data', () => {
        socket.write(encodeWyomingEventFrame('error', { text: 'bad\r\nvoice\x00err' }))
        socket.end()
      })
    })
    const ctrlErrClient = new WyomingPiperClient({ host: ctrlErrSrv.host, port: ctrlErrSrv.port })
    let caughtErr: unknown
    try {
      await ctrlErrClient.synthesize('test control chars')
    } catch (error: unknown) {
      caughtErr = error
    }
    expect(caughtErr).toBeInstanceOf(WyomingProtocolError)
    const errMsg = (caughtErr as Error).message
    expect(errMsg).toContain('REMOTE_ERROR')
    expect(errMsg).not.toMatch(/[\r\n\0]/)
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
  it('enforces auth-before-body-parse, rejects spoofed/duplicate headers, throwing resolver, 413 cap, prototype keys, profile_denied -> 403, and handles Piper outage cleanly', async () => {
    const piper = new FakeWyomingPiperServer()
    piperServers.push(piper)
    const { host, port } = await piper.start()
    const piperClient = new WyomingPiperClient({ host, port })

    const validSessionCred = `voice-session-${randomBytes(16).toString('hex')}`
    const expiredSessionCred = `voice-expired-${randomBytes(16).toString('hex')}`
    const throwingSessionCred = `voice-throw-${randomBytes(16).toString('hex')}`
    const badActorSessionCred = `voice-bad-actor-${randomBytes(16).toString('hex')}`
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
        if (bearerCredential === expiredSessionCred) {
          return { authenticated: false, reasonCode: 'expired_credential' }
        }
        if (bearerCredential === throwingSessionCred) {
          throw new Error('Synthetic session store outage')
        }
        if (bearerCredential === badActorSessionCred) {
          // Triggers genuine HomeStatusAgent profile_denied (agent cannot delegate to itself)
          return {
            authenticated: true,
            delegatedActorSub: 'agent:home-status',
            controlPlaneBearerToken: cpCred,
          }
        }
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

    // 1. Wake word + satellite + utterance with NO Authorization header -> 401, ZERO Piper calls, ZERO control-plane calls!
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
    expect(noAuthBody.tts.status).toBe('skipped')
    expect(piper.getSynthesizedRequests()).toHaveLength(0)
    expect(syntheticTransport.getCallCount()).toBe(0)

    // 2. Unauthenticated malformed JSON (`"{not-json"`) -> HTTP 401 (NOT 400!), audited, ZERO Piper/control-plane calls!
    const beforeMalformedAudit = auditEvents.length
    const unauthMalformed = await fetch(assist.conversationUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{not-json',
    })
    expect(unauthMalformed.status).toBe(401)
    const unauthMalformedBody = (await unauthMalformed.json()) as AssistConversationResponse
    expect(unauthMalformedBody.authenticated).toBe(false)
    expect(unauthMalformedBody.reasonCode).toBe('missing_credential')
    expect(unauthMalformedBody.tts.status).toBe('skipped')
    expect(auditEvents[beforeMalformedAudit]?.eventType).toBe('voice_assist.authn.failed')
    expect(piper.getSynthesizedRequests()).toHaveLength(0)
    expect(syntheticTransport.getCallCount()).toBe(0)

    // 2b. Expired Bearer token + malformed JSON AND valid JSON -> HTTP 401, audited, ZERO Piper/control-plane calls!
    const beforeExpiredAudit = auditEvents.length
    const expMalformedRes = await fetch(assist.conversationUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${expiredSessionCred}`,
      },
      body: '{not-json',
    })
    expect(expMalformedRes.status).toBe(401)
    expect(((await expMalformedRes.json()) as AssistConversationResponse).reasonCode).toBe(
      'expired_credential',
    )

    const expValidJsonRes = await fetch(assist.conversationUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${expiredSessionCred}`,
      },
      body: JSON.stringify({
        conversationId: 'conv-expired-valid',
        utterance: 'Hey Jarvis, is my garage closed?',
        language: 'en',
      }),
    })
    expect(expValidJsonRes.status).toBe(401)
    expect(((await expValidJsonRes.json()) as AssistConversationResponse).reasonCode).toBe(
      'expired_credential',
    )
    expect(auditEvents[beforeExpiredAudit]?.eventType).toBe('voice_assist.authn.failed')
    expect(auditEvents[beforeExpiredAudit + 1]?.eventType).toBe('voice_assist.authn.failed')
    expect(piper.getSynthesizedRequests()).toHaveLength(0)
    expect(syntheticTransport.getCallCount()).toBe(0)

    // 2c. Invalid Bearer token + oversized >16 KiB body -> HTTP 401 BEFORE body buffering (NOT 413!), ZERO Piper/control-plane calls!
    const invalidHugeRes = await fetch(assist.conversationUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer invalid-unrecognized-${randomBytes(8).toString('hex')}`,
      },
      body: 'x'.repeat(20_000),
    })
    expect(invalidHugeRes.status).toBe(401)
    expect(((await invalidHugeRes.json()) as AssistConversationResponse).reasonCode).toBe(
      'invalid_credential',
    )
    expect(piper.getSynthesizedRequests()).toHaveLength(0)
    expect(syntheticTransport.getCallCount()).toBe(0)

    // 2d. Valid authenticated request + malformed JSON -> HTTP 400, voice_assist.request.rejected audited, ZERO Piper/control-plane calls!
    const beforeAuthBadJson = auditEvents.length
    const authMalformedRes = await fetch(assist.conversationUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${validSessionCred}`,
      },
      body: '{not-json',
    })
    expect(authMalformedRes.status).toBe(400)
    const authMalformedBody = (await authMalformedRes.json()) as AssistConversationResponse
    expect(authMalformedBody.authenticated).toBe(true)
    expect(authMalformedBody.outcomeKind).toBe('invalid_request')
    expect(authMalformedBody.tts.status).toBe('skipped')
    expect(auditEvents[beforeAuthBadJson]?.eventType).toBe('voice_assist.request.rejected')
    expect(piper.getSynthesizedRequests()).toHaveLength(0)
    expect(syntheticTransport.getCallCount()).toBe(0)

    // 3. Spoofed x-actor-sub header EVEN alongside valid Bearer -> 401, ZERO Piper calls, ZERO control-plane calls!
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
    expect(piper.getSynthesizedRequests()).toHaveLength(0)
    expect(syntheticTransport.getCallCount()).toBe(0)

    // 4. Duplicate mixed-case Authorization wire headers -> 401 fail-closed!
    const bodyPayload = JSON.stringify({
      conversationId: 'conv-dup-auth',
      utterance: 'Hey Jarvis, is my garage closed?',
      language: 'en',
    })
    const dupWireResp = await sendRawHttpWireRequest(
      assist.port,
      [
        'POST /v1/assist/conversation HTTP/1.1',
        `Host: 127.0.0.1:${String(assist.port)}`,
        'Content-Type: application/json',
        `Authorization: Bearer ${validSessionCred}`,
        `authorization: Bearer ${validSessionCred}`,
        `Content-Length: ${String(Buffer.byteLength(bodyPayload))}`,
        'Connection: close',
        '',
        bodyPayload,
      ].join('\r\n'),
    )
    expect(dupWireResp).toContain('HTTP/1.1 401')
    expect(dupWireResp).toContain('"malformed_credential"')
    expect(piper.getSynthesizedRequests()).toHaveLength(0)

    // 5. Throwing sessionResolver -> 401 (`unverified_voice_session`), ZERO Piper calls!
    const throwRes = await fetch(assist.conversationUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${throwingSessionCred}`,
      },
      body: bodyPayload,
    })
    expect(throwRes.status).toBe(401)
    const throwBody = (await throwRes.json()) as AssistConversationResponse
    expect(throwBody.reasonCode).toBe('unverified_voice_session')
    expect(piper.getSynthesizedRequests()).toHaveLength(0)

    // 6. Authenticated request with `__proto__` / `constructor` keys -> 400 audited, ZERO control-plane calls!
    const protoRes = await fetch(assist.conversationUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${validSessionCred}`,
      },
      body: '{"conversationId":"conv-proto","utterance":"Is my garage closed?","language":"en","constructor":{"bad":1}}',
    })
    expect(protoRes.status).toBe(400)
    const protoBody = (await protoRes.json()) as AssistConversationResponse
    expect(protoBody.outcomeKind).toBe('invalid_request')
    expect(protoBody.authenticated).toBe(true)
    expect(auditEvents.some((e) => e.eventType === 'voice_assist.request.rejected')).toBe(true)
    expect(syntheticTransport.getCallCount()).toBe(0)

    // 7. HTTP 413 oversized payload (> 16 KiB) flushes 413 cleanly!
    const hugePayload = JSON.stringify({
      conversationId: 'conv-huge',
      utterance: 'a'.repeat(20_000),
      language: 'en',
    })
    const hugeRes = await fetch(assist.conversationUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${validSessionCred}`,
      },
      body: hugePayload,
    })
    expect(hugeRes.status).toBe(413)
    expect(await hugeRes.json()).toEqual({ error: 'payload_too_large' })
    expect(piper.getSynthesizedRequests()).toHaveLength(0)
    expect(syntheticTransport.getCallCount()).toBe(0)

    // 8. profile_denied -> HTTP 403 (not 200!)
    const profileDeniedRes = await fetch(assist.conversationUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${badActorSessionCred}`,
      },
      body: bodyPayload,
    })
    expect(profileDeniedRes.status).toBe(403)
    const profileDeniedBody = (await profileDeniedRes.json()) as AssistConversationResponse
    expect(profileDeniedBody.outcomeKind).toBe('profile_denied')
    expect(profileDeniedBody.confirmedClosed).toBe(false)
    expect(syntheticTransport.getCallCount()).toBe(0)

    // 9. Valid authenticated Voice PE request -> 200 confirmed closed + Piper TTS audio + zero leakage!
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

    // 10. Piper TTS outage -> degrades cleanly (`tts.status === 'unavailable'`) while preserving safe spokenText
    piper.setFaultMode('error')
    const ttsOutageRes = await fetch(assist.conversationUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${validSessionCred}`,
      },
      body: JSON.stringify({
        conversationId: 'conv-tts-down',
        utterance: 'Hey Jarvis, is my garage closed?',
        language: 'en-US',
      }),
    })
    expect(ttsOutageRes.status).toBe(200)
    const ttsOutageBody = (await ttsOutageRes.json()) as AssistConversationResponse
    expect(ttsOutageBody.spokenText).toBe('Yes, the Main Garage Door is closed.')
    expect(ttsOutageBody.tts.status).toBe('unavailable')
    expect(ttsOutageBody.tts.audioBytes).toBe(0)
  })

  it('skips bridge-side Piper synthesis cleanly when piperClient is omitted (native HA Assist mode)', async () => {
    const validSessionCred = `voice-ha-mode-${randomBytes(16).toString('hex')}`
    const cpCred = `cp-ha-mode-${randomBytes(16).toString('hex')}`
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
            request_id: requestId ?? 'req-ha-mode',
            correlation_id: correlationId ?? 'corr-ha-mode',
            generated_at: '2026-08-06T12:00:05.000Z',
            schema_version: '2.0.0',
            warnings: [],
          },
        }),
    )

    const assist = await startVoiceAssistHttpServer({
      controlPlaneBaseUrl: 'http://127.0.0.1:49999',
      doorCatalog: SINGLE_DOOR,
      transport: syntheticTransport,
      sessionResolver: ({ bearerCredential }) =>
        bearerCredential === validSessionCred
          ? {
              authenticated: true,
              delegatedActorSub: 'user:homeowner',
              controlPlaneBearerToken: cpCred,
            }
          : { authenticated: false, reasonCode: 'invalid_credential' },
      onAuditEvent: (event) => auditEvents.push(event),
    })
    assistServers.push(assist)

    // (a) Authenticated request returns 200, truthful spokenText, and skipped TTS summary.
    const okRes = await fetch(assist.conversationUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${validSessionCred}`,
        'x-correlation-id': 'corr-ha-native-001',
      },
      body: JSON.stringify({
        conversationId: 'conv-ha-native-001',
        utterance: 'Hey Jarvis, is my garage closed?',
        language: 'en-US',
        satelliteId: 'assist_satellite.kitchen_voice_pe',
      }),
    })
    expect(okRes.status).toBe(200)
    const okBody = (await okRes.json()) as AssistConversationResponse
    expect(okBody.authenticated).toBe(true)
    expect(okBody.outcomeKind).toBe('fresh_closed')
    expect(okBody.confirmedClosed).toBe(true)
    expect(okBody.spokenText).toBe('Yes, the Main Garage Door is closed.')
    expect(okBody.tts).toEqual({
      status: 'skipped',
      protocol: 'wyoming-piper',
      audioBytes: 0,
      chunkCount: 0,
    })
    expect(syntheticTransport.getCallCount()).toBe(1)
    expect(auditEvents[0]?.eventType).toBe('voice_assist.conversation.completed')
    expect(auditEvents[0]?.ttsStatus).toBe('skipped')
    expect(auditEvents[0]?.ttsAudioBytes).toBe(0)

    // (b) Unauthenticated and spoofed-header requests still fail closed 401 before body parsing.
    const unauthRes = await fetch(assist.conversationUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{not-json',
    })
    expect(unauthRes.status).toBe(401)
    const unauthBody = (await unauthRes.json()) as AssistConversationResponse
    expect(unauthBody.reasonCode).toBe('missing_credential')
    expect(unauthBody.tts.status).toBe('skipped')

    const spoofRes = await fetch(assist.conversationUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${validSessionCred}`,
        'x-actor-sub': 'user:homeowner',
      },
      body: '{not-json',
    })
    expect(spoofRes.status).toBe(401)
    const spoofBody = (await spoofRes.json()) as AssistConversationResponse
    expect(spoofBody.reasonCode).toBe('spoofed_identity_header')
    expect(spoofBody.tts.status).toBe('skipped')
    expect(syntheticTransport.getCallCount()).toBe(1)
  })

  it('completes real cross-language Python core.py -> Node VoiceAssistHttpServer loopback wire turns for an authenticated human HA session without duplicate TTS', async () => {
    // Explicitly represents an authenticated human HA UI/mobile session backed by
    // a verified human session credential — NOT an unattributed shared Voice PE satellite.
    const validHumanSessionCred = `human-session-${randomBytes(16).toString('hex')}`
    const revokedHumanSessionCred = `human-revoked-${randomBytes(16).toString('hex')}`
    const cpCred = `cp-wire-${randomBytes(16).toString('hex')}`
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
            request_id: requestId ?? 'req-wire-xlang',
            correlation_id: correlationId ?? 'corr-wire-xlang',
            generated_at: '2026-08-06T12:00:05.000Z',
            schema_version: '2.0.0',
            warnings: [],
          },
        }),
    )

    const assist = await startVoiceAssistHttpServer({
      controlPlaneBaseUrl: 'http://127.0.0.1:49999',
      doorCatalog: SINGLE_DOOR,
      transport: syntheticTransport,
      sessionResolver: ({ bearerCredential }) =>
        bearerCredential === validHumanSessionCred
          ? {
              authenticated: true,
              delegatedActorSub: 'user:homeowner',
              controlPlaneBearerToken: cpCred,
            }
          : { authenticated: false, reasonCode: 'invalid_credential' },
      onAuditEvent: (event) => auditEvents.push(event),
    })
    assistServers.push(assist)

    const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')
    const componentDir = join(
      repoRoot,
      'integrations',
      'home-assistant',
      'custom_components',
      'secure_home_assist',
    )
    const workDir = mkdtempSync(join(tmpdir(), 'secure-home-ha-wire-'))
    const credPath = join(workDir, 'ha_voice_bridge_credential')

    try {
      writeFileSync(credPath, `${validHumanSessionCred}\n`, { encoding: 'utf8', mode: 0o600 })
      chmodSync(credPath, 0o400)

      const pythonDriver = [
        'import importlib.util, json, sys, types',
        'from pathlib import Path',
        'comp_dir = Path(sys.argv[1])',
        'bridge_url = sys.argv[2]',
        'cred_path = Path(sys.argv[3])',
        'revoked_val = sys.argv[4]',
        'pkg_name = "_xlang_ha_human_pkg"',
        'pkg = types.ModuleType(pkg_name)',
        'pkg.__path__ = [str(comp_dir)]',
        'sys.modules[pkg_name] = pkg',
        'def load_mod(name):',
        '    full = f"{pkg_name}.{name}"',
        '    spec = importlib.util.spec_from_file_location(full, comp_dir / f"{name}.py")',
        '    mod = importlib.util.module_from_spec(spec)',
        '    sys.modules[full] = mod',
        '    spec.loader.exec_module(mod)',
        '    return mod',
        'load_mod("const")',
        'core = load_mod("core")',
        'client = core.SecureHomeBridgeClient(core.BridgeClientConfig(',
        '    bridge_url=bridge_url,',
        '    token_file_path=str(cred_path),',
        '    allowed_satellite_ids=("assist_satellite.owner_mobile_session",),',
        '    timeout_seconds=5.0,',
        '))',
        'r1 = client.send_turn(core.ConversationTurnInput(',
        '    utterance="Hey Jarvis, is my garage closed?",',
        '    language="en_US",',
        '    conversation_id="conv-xlang-human-001",',
        '    satellite_id="assist_satellite.owner_mobile_session",',
        '    device_id="ha-mobile-owner",',
        '    ha_context_user_id="ha-user-owner-01",',
        '    correlation_id="corr-xlang-human-001",',
        '))',
        'cred_path.chmod(0o600)',
        'cred_path.write_text(revoked_val + "\\n", encoding="utf-8")',
        'cred_path.chmod(0o400)',
        'r2 = client.send_turn(core.ConversationTurnInput(',
        '    utterance="Is my garage closed?",',
        '    language="en",',
        '    conversation_id="conv-xlang-human-002",',
        '    satellite_id="assist_satellite.owner_mobile_session",',
        '    ha_context_user_id="ha-user-owner-01",',
        '    correlation_id="corr-xlang-human-002",',
        '))',
        'r3 = client.send_turn(core.ConversationTurnInput(',
        '    utterance="Is my garage closed?",',
        '    language="en",',
        '    conversation_id="conv-xlang-human-003",',
        '    satellite_id="assist_satellite.unrecognized_pe",',
        '    ha_context_user_id="ha-user-owner-01",',
        '    correlation_id="corr-xlang-human-003",',
        '))',
        'print(json.dumps({',
        '    "okTurn": {',
        '        "ok": r1.ok,',
        '        "statusCode": r1.status_code,',
        '        "spokenText": r1.spoken_text,',
        '        "reasonCode": r1.reason_code,',
        '        "bridgeOutcome": r1.bridge_outcome,',
        '        "provenance": r1.provenance.classification,',
        '        "haContextUserIdPresent": r1.provenance.ha_context_user_id_present,',
        '        "assertsHuman": r1.provenance.asserts_authenticated_human,',
        '    },',
        '    "revokedTurn": {',
        '        "ok": r2.ok,',
        '        "statusCode": r2.status_code,',
        '        "spokenText": r2.spoken_text,',
        '        "reasonCode": r2.reason_code,',
        '    },',
        '    "disallowedSatTurn": {',
        '        "ok": r3.ok,',
        '        "statusCode": r3.status_code,',
        '        "reasonCode": r3.reason_code,',
        '    },',
        '}))',
      ].join('\n')

      const stdout = await new Promise<string>((resolvePromise, rejectPromise) => {
        execFile(
          'python3',
          [
            '-c',
            pythonDriver,
            componentDir,
            assist.conversationUrl,
            credPath,
            revokedHumanSessionCred,
          ],
          { encoding: 'utf8', timeout: 15_000 },
          (error, out, errText) => {
            if (error !== null) {
              rejectPromise(new Error(`Python wire test failed: ${error.message}\n${errText}`))
              return
            }
            resolvePromise(out)
          },
        )
      })

      interface PythonHumanWireOutput {
        readonly okTurn: {
          readonly ok: boolean
          readonly statusCode: number | null
          readonly spokenText: string
          readonly reasonCode: string
          readonly bridgeOutcome: string | null
          readonly provenance: string
          readonly haContextUserIdPresent: boolean
          readonly assertsHuman: boolean
        }
        readonly revokedTurn: {
          readonly ok: boolean
          readonly statusCode: number | null
          readonly spokenText: string
          readonly reasonCode: string
        }
        readonly disallowedSatTurn: {
          readonly ok: boolean
          readonly statusCode: number | null
          readonly reasonCode: string
        }
      }

      const parsed = JSON.parse(stdout) as PythonHumanWireOutput
      expect(parsed.okTurn).toEqual({
        ok: true,
        statusCode: 200,
        spokenText: 'Yes, the Main Garage Door is closed.',
        reasonCode: 'ok',
        bridgeOutcome: 'fresh_closed',
        provenance: 'ha_user_context_unverified',
        haContextUserIdPresent: true,
        assertsHuman: false,
      })

      expect(parsed.revokedTurn.ok).toBe(false)
      expect(parsed.revokedTurn.statusCode).toBe(401)
      expect(parsed.revokedTurn.reasonCode).toBe('http_401_unauthorized')
      expect(parsed.revokedTurn.spokenText).not.toContain(validHumanSessionCred)
      expect(parsed.revokedTurn.spokenText).not.toContain(revokedHumanSessionCred)

      expect(parsed.disallowedSatTurn).toEqual({
        ok: false,
        statusCode: null,
        reasonCode: 'satellite_not_allowed',
      })

      // Exactly 2 HTTP turns reached the Node bridge (okTurn + revokedTurn); disallowed satellite
      // failed closed inside Python before touching the network!
      expect(auditEvents).toHaveLength(2)
      expect(auditEvents[0]?.eventType).toBe('voice_assist.conversation.completed')
      expect(auditEvents[0]?.correlationId).toBe('corr-xlang-human-001')
      expect(auditEvents[0]?.satelliteId).toBe('assist_satellite.owner_mobile_session')
      expect(auditEvents[0]?.ttsStatus).toBe('skipped')
      expect(auditEvents[0]?.ttsAudioBytes).toBe(0)
      expect(auditEvents[1]?.eventType).toBe('voice_assist.authn.failed')
      expect(auditEvents[1]?.correlationId).toBe('corr-xlang-human-002')
      expect(auditEvents[1]?.reasonCode).toBe('invalid_credential')
      expect(syntheticTransport.getCallCount()).toBe(1)
    } finally {
      rmSync(workDir, { recursive: true, force: true })
    }
  })

  it('fails closed honestly for an unattributed shared Voice PE satellite (ha_context_user_id=None) without fabricating a human actor', async () => {
    // Under current landed contracts, an unattributed shared voice satellite
    // (`context.user_id = None`) carries NO verified human principal and MUST NOT
    // be silently mapped to `user:homeowner`. Authorized & revoked shared-satellite
    // read grants await owner approval of the separate Proposed ADR-0030 shared-device
    // authority model.
    const unattributedSatelliteCred = `shared-sat-unattributed-${randomBytes(16).toString('hex')}`
    const auditEvents: VoiceAssistAuditEvent[] = []

    const syntheticTransport = createSyntheticAgentSdkTransport(() =>
      createSyntheticJsonResponse(500, { error: 'must_never_be_called' }),
    )

    const assist = await startVoiceAssistHttpServer({
      controlPlaneBaseUrl: 'http://127.0.0.1:49999',
      doorCatalog: SINGLE_DOOR,
      transport: syntheticTransport,
      sessionResolver: () => ({
        authenticated: false,
        reasonCode: 'unverified_voice_session',
      }),
      onAuditEvent: (event) => auditEvents.push(event),
    })
    assistServers.push(assist)

    const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')
    const componentDir = join(
      repoRoot,
      'integrations',
      'home-assistant',
      'custom_components',
      'secure_home_assist',
    )
    const workDir = mkdtempSync(join(tmpdir(), 'secure-home-ha-sat-failclosed-'))
    const credPath = join(workDir, 'ha_voice_bridge_credential')

    try {
      writeFileSync(credPath, `${unattributedSatelliteCred}\n`, { encoding: 'utf8', mode: 0o600 })
      chmodSync(credPath, 0o400)

      const pythonDriver = [
        'import importlib.util, json, sys, types',
        'from pathlib import Path',
        'comp_dir = Path(sys.argv[1])',
        'bridge_url = sys.argv[2]',
        'cred_path = Path(sys.argv[3])',
        'pkg_name = "_xlang_ha_sat_pkg"',
        'pkg = types.ModuleType(pkg_name)',
        'pkg.__path__ = [str(comp_dir)]',
        'sys.modules[pkg_name] = pkg',
        'def load_mod(name):',
        '    full = f"{pkg_name}.{name}"',
        '    spec = importlib.util.spec_from_file_location(full, comp_dir / f"{name}.py")',
        '    mod = importlib.util.module_from_spec(spec)',
        '    sys.modules[full] = mod',
        '    spec.loader.exec_module(mod)',
        '    return mod',
        'load_mod("const")',
        'core = load_mod("core")',
        'client = core.SecureHomeBridgeClient(core.BridgeClientConfig(',
        '    bridge_url=bridge_url,',
        '    token_file_path=str(cred_path),',
        '    allowed_satellite_ids=("assist_satellite.kitchen_voice_pe",),',
        '    timeout_seconds=5.0,',
        '))',
        'res = client.send_turn(core.ConversationTurnInput(',
        '    utterance="Hey Jarvis, is my garage closed?",',
        '    language="en",',
        '    conversation_id="conv-xlang-sat-001",',
        '    satellite_id="assist_satellite.kitchen_voice_pe",',
        '    device_id="voice-pe-kitchen",',
        '    ha_context_user_id=None,',
        '    correlation_id="corr-xlang-sat-001",',
        '))',
        'print(json.dumps({',
        '    "ok": res.ok,',
        '    "statusCode": res.status_code,',
        '    "reasonCode": res.reason_code,',
        '    "spokenText": res.spoken_text,',
        '    "provenance": res.provenance.classification,',
        '    "haContextUserIdPresent": res.provenance.ha_context_user_id_present,',
        '    "assertsHuman": res.provenance.asserts_authenticated_human,',
        '}))',
      ].join('\n')

      const stdout = await new Promise<string>((resolvePromise, rejectPromise) => {
        execFile(
          'python3',
          ['-c', pythonDriver, componentDir, assist.conversationUrl, credPath],
          { encoding: 'utf8', timeout: 15_000 },
          (error, out, errText) => {
            if (error !== null) {
              rejectPromise(new Error(`Python wire test failed: ${error.message}\n${errText}`))
              return
            }
            resolvePromise(out)
          },
        )
      })

      interface PythonSharedSatOutput {
        readonly ok: boolean
        readonly statusCode: number | null
        readonly reasonCode: string
        readonly spokenText: string
        readonly provenance: string
        readonly haContextUserIdPresent: boolean
        readonly assertsHuman: boolean
      }

      const parsed = JSON.parse(stdout) as PythonSharedSatOutput
      expect(parsed.ok).toBe(false)
      expect(parsed.statusCode).toBe(401)
      expect(parsed.reasonCode).toBe('http_401_unauthorized')
      expect(parsed.provenance).toBe('shared_voice_satellite')
      expect(parsed.haContextUserIdPresent).toBe(false)
      expect(parsed.assertsHuman).toBe(false)
      expect(parsed.spokenText).not.toContain(unattributedSatelliteCred)

      expect(auditEvents).toHaveLength(1)
      expect(auditEvents[0]?.eventType).toBe('voice_assist.authn.failed')
      expect(auditEvents[0]?.correlationId).toBe('corr-xlang-sat-001')
      expect(auditEvents[0]?.reasonCode).toBe('unverified_voice_session')
      expect(auditEvents[0]?.ttsStatus).toBe('skipped')
      expect(auditEvents[0]?.ttsAudioBytes).toBe(0)
      expect(syntheticTransport.getCallCount()).toBe(0)
    } finally {
      rmSync(workDir, { recursive: true, force: true })
    }
  })
})
