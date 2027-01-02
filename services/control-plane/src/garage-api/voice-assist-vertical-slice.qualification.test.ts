/**
 * Offline Stage B Voice Assist Vertical Slice Qualification Suite (Tier 1 Offline).
 *
 * Evidence Boundary (truthful scope):
 * 1. Real loopback HTTP and TCP transport across OS process separation:
 *    - Real loopback Assist-shaped HTTP (`POST /v1/assist/conversation`),
 *    - Real loopback NestJS/Fastify HTTP (`GET /v1/garage/doors/{doorId}/state`),
 *    - Real loopback OpenFGA HTTP JSON framing (`POST /stores/{storeId}/check`),
 *    - Real loopback RFC 6455 Home Assistant WebSocket framing,
 *    - Real loopback Wyoming JSONL + binary PCM TCP framing.
 * 2. Simulated upstream services:
 *    - Disposable `FakeOpenFgaHttpServer` (canonical `household-model.fga` `1.0.0`),
 *    - Disposable `FakeHomeAssistantServer`.
 * 3. Simulated Wyoming Piper audio:
 *    - Disposable `FakeWyomingPiperServer` returning deterministic synthetic PCM
 *      frames (NOT neural Piper TTS speech synthesis).
 * 4. Not exercised here — actual Home Assistant `ConversationEntity` integration
 *    (tracked separately in Track 5).
 * 5. Not exercised here — physical Voice PE hardware acceptance (future live
 *    household milestone).
 */
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface, type Interface } from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  computeExecutionProfileDigest,
  HOME_STATUS_PROFILE_NAME,
  HOME_STATUS_PROFILE_V1_1_VERSION,
  loadHomeStatusExecutionProfileV1_1,
  type HomeStatusDoorCatalogEntry,
} from '@secure-home/agent-home-status'
import { type HouseholdAuditEventT } from '@secure-home/events'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'

import { createAgentRunProvenance } from '../audit/index.js'
import {
  FakeOpenFgaHttpServer,
  fgaServiceRef,
  OpenFgaHttpAuthorizationAdapter,
} from '../authorization/index.js'
import { FakeHomeAssistantServer } from '../home-assistant/fake-server.js'
import {
  FileHomeAssistantTokenProvider,
  HomeAssistantAuthenticationError,
  READ_ONLY_HA_COMMAND_TYPES,
  ReadOnlyHomeAssistantClient,
  type HaConnectionState,
  type HaEntityState,
  type HaStateChangeNotification,
} from '../home-assistant/index.js'
import { createSyntheticTokenIssuer } from '../identity/test-issuer.js'
import { type RunningGovernedControlPlane, startGovernedControlPlane } from './garage-api.module.js'
import {
  createGovernedDemoAuthorizationTuples,
  createGovernedDemoTopology,
} from './garage-http-demo.js'
import { CountingGarageDoorSubstrateReader } from './tokens.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../../..')
const WEB_DIST_ENTRY = resolve(REPO_ROOT, 'apps/web/dist/index.js')
const DEMO_SCRIPT = resolve(REPO_ROOT, 'scripts/run-voice-assist-demo.mjs')

const READ_ONLY_HA_COMMAND_SET: ReadonlySet<string> = new Set(READ_ONLY_HA_COMMAND_TYPES)

const RAW_SUBSTRATE_SENTINELS: readonly string[] = Object.freeze([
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

const SINGLE_DOOR_CATALOG: readonly HomeStatusDoorCatalogEntry[] = Object.freeze([
  Object.freeze({
    doorId: 'door:garage-main',
    displayName: 'Main Garage Door',
    aliases: Object.freeze(['garage', 'garage door', 'main garage']),
    canonicalEntityIds: Object.freeze(['entity:garage-main-cover', 'entity:garage-main-contact']),
  }),
])

const MULTI_DOOR_CATALOG: readonly HomeStatusDoorCatalogEntry[] = Object.freeze([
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

interface AssistResponsePayload {
  readonly conversationId: string
  readonly correlationId: string
  readonly requestId: string
  readonly authenticated: boolean
  readonly outcomeKind: string
  readonly confirmedClosed: boolean
  readonly spokenText: string
  readonly reasonCode?: string
  readonly controlPlaneStatus?: number
  readonly unavailableDependency?: string
  readonly runId?: string
  readonly profileName?: string
  readonly profileVersion?: string
  readonly profileDigest?: string
  readonly resolvedDoor?: {
    readonly doorId: string
    readonly displayName: string
  }
  readonly candidateDoors?: readonly {
    readonly doorId: string
    readonly displayName: string
  }[]
  readonly tts: {
    readonly status: 'synthesized' | 'unavailable'
    readonly protocol: 'wyoming-piper'
    readonly audioBytes: number
    readonly chunkCount: number
    readonly format?: {
      readonly rate: number
      readonly width: number
      readonly channels: number
    }
    readonly audioSha256?: string
  }
}

interface PiperRecordedEntry {
  readonly text: string
  readonly voiceName?: string
  readonly synthesizedBytes: number
}

interface VoiceBridgeAuditEntry {
  readonly eventType: string
  readonly correlationId: string
  readonly authenticated: boolean
  readonly reasonCode?: string
  readonly spoofedHeaderNames?: readonly string[]
}

interface VoiceProcessReply {
  readonly id?: string
  readonly ok: boolean
  readonly error?: string
  readonly conversationUrl?: string
  readonly piperRequests?: readonly PiperRecordedEntry[]
  readonly auditEvents?: readonly VoiceBridgeAuditEntry[]
}

/**
 * Isolated OS child process hosting `@secure-home/web`'s `VoiceAssistHttpServer`
 * and `FakeWyomingPiperServer` so every household turn crosses real OS process
 * boundaries and real loopback TCP sockets (`HTTP` + `Wyoming TCP`).
 */
function buildVoiceAssistProcessSource(webModuleUrl: string): string {
  return [
    'import { createInterface } from "node:readline";',
    `import { FakeWyomingPiperServer, startVoiceAssistHttpServer, WyomingPiperClient } from ${JSON.stringify(webModuleUrl)};`,
    'const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });',
    'const send = (obj) => process.stdout.write(`${JSON.stringify(obj)}\\n`);',
    'let piperServer = undefined;',
    'let assistServer = undefined;',
    'let activeDoors = [];',
    'const sessions = new Map();',
    'const auditEvents = [];',
    'for await (const line of rl) {',
    '  const trimmed = line.trim();',
    '  if (!trimmed) continue;',
    '  const req = JSON.parse(trimmed);',
    '  const id = req.id;',
    '  try {',
    '    if (req.cmd === "start") {',
    '      activeDoors = req.doors;',
    '      for (const entry of req.sessions) {',
    '        sessions.set(entry.key, entry.resolution);',
    '      }',
    '      piperServer = new FakeWyomingPiperServer();',
    '      const { host, port } = await piperServer.start();',
    '      const piperClient = new WyomingPiperClient({ host, port, voiceName: "en_US-lessac-medium" });',
    '      assistServer = await startVoiceAssistHttpServer({',
    '        controlPlaneBaseUrl: req.controlPlaneBaseUrl,',
    '        doorCatalog: () => activeDoors,',
    '        piperClient,',
    '        sessionResolver: ({ bearerCredential }) => {',
    '          const matched = sessions.get(bearerCredential);',
    '          return matched ?? { authenticated: false, reasonCode: "invalid_credential" };',
    '        },',
    '        onAuditEvent: (event) => auditEvents.push(event),',
    '      });',
    '      send({ id, ok: true, conversationUrl: assistServer.conversationUrl });',
    '    } else if (req.cmd === "set_doors") {',
    '      activeDoors = req.doors;',
    '      send({ id, ok: true });',
    '    } else if (req.cmd === "inspect") {',
    '      send({',
    '        id,',
    '        ok: true,',
    '        piperRequests: piperServer ? piperServer.getSynthesizedRequests() : [],',
    '        auditEvents: [...auditEvents],',
    '      });',
    '    } else if (req.cmd === "stop") {',
    '      if (assistServer) await assistServer.stop();',
    '      if (piperServer) await piperServer.stop();',
    '      send({ id, ok: true });',
    '      rl.close();',
    '      break;',
    '    } else {',
    '      send({ id, ok: false, error: `unknown_cmd:${String(req.cmd)}` });',
    '    }',
    '  } catch (error) {',
    '    send({ id, ok: false, error: error instanceof Error ? error.message : String(error) });',
    '  }',
    '}',
  ].join('\n')
}

interface RunningVoiceProcessHandle {
  readonly conversationUrl: string
  setDoors(doors: readonly HomeStatusDoorCatalogEntry[]): Promise<void>
  inspect(): Promise<{
    readonly piperRequests: readonly PiperRecordedEntry[]
    readonly auditEvents: readonly VoiceBridgeAuditEntry[]
  }>
  stop(): Promise<void>
}

async function spawnVoiceAssistProcess(options: {
  readonly controlPlaneBaseUrl: string
  readonly doors: readonly HomeStatusDoorCatalogEntry[]
  readonly sessions: ReadonlyArray<{
    readonly key: string
    readonly resolution: {
      readonly authenticated: true
      readonly delegatedActorSub: string
      readonly controlPlaneBearerToken: string
      readonly runId?: string
    }
  }>
}): Promise<RunningVoiceProcessHandle> {
  const script = buildVoiceAssistProcessSource(pathToFileURL(WEB_DIST_ENTRY).href)
  const child: ChildProcessWithoutNullStreams = spawn(
    process.execPath,
    ['--input-type=module', '-e', script],
    {
      cwd: REPO_ROOT,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env },
    },
  )

  const stderrChunks: string[] = []
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk: string) => stderrChunks.push(chunk))
  child.stdin.on('error', () => undefined)

  const rl: Interface = createInterface({ input: child.stdout, crlfDelay: Infinity })
  const pending = new Map<
    string,
    { readonly resolve: (r: VoiceProcessReply) => void; readonly reject: (e: Error) => void }
  >()
  let seq = 0
  let exited = false

  let resolveExit!: () => void
  const exitPromise = new Promise<void>((resolveFn) => {
    resolveExit = resolveFn
  })

  child.once('exit', (code, signal) => {
    exited = true
    const err = new Error(
      `Voice process exited (code=${String(code)}, signal=${String(signal)}): ${stderrChunks.join('')}`,
    )
    for (const waiter of pending.values()) {
      waiter.reject(err)
    }
    pending.clear()
    resolveExit()
  })

  rl.on('line', (line: string) => {
    const trimmed = line.trim()
    if (trimmed.length === 0) return
    const msg = JSON.parse(trimmed) as VoiceProcessReply
    if (msg.id !== undefined) {
      const waiter = pending.get(msg.id)
      if (waiter !== undefined) {
        pending.delete(msg.id)
        if (msg.ok) {
          waiter.resolve(msg)
        } else {
          waiter.reject(new Error(msg.error ?? 'Voice process command failed'))
        }
      }
    }
  })

  const send = (cmd: string, payload: Record<string, unknown> = {}): Promise<VoiceProcessReply> => {
    if (exited || child.exitCode !== null) {
      return Promise.reject(new Error(`Voice process not running for "${cmd}"`))
    }
    seq += 1
    const id = String(seq)
    return new Promise<VoiceProcessReply>((resolveCmd, rejectCmd) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        rejectCmd(new Error(`Voice process command "${cmd}" timed out`))
      }, 10_000)
      pending.set(id, {
        resolve: (reply) => {
          clearTimeout(timer)
          resolveCmd(reply)
        },
        reject: (err) => {
          clearTimeout(timer)
          rejectCmd(err)
        },
      })
      child.stdin.write(`${JSON.stringify({ id, cmd, ...payload })}\n`)
    })
  }

  const started = await send('start', {
    controlPlaneBaseUrl: options.controlPlaneBaseUrl,
    doors: options.doors,
    sessions: options.sessions,
  })
  if (started.conversationUrl === undefined) {
    throw new Error('Voice process did not return conversationUrl')
  }

  let stopped = false
  const stop = async (): Promise<void> => {
    if (stopped) return
    stopped = true
    if (!exited && child.exitCode === null) {
      await send('stop').catch(() => undefined)
      child.stdin.end()
    }
    if (!exited && child.exitCode === null) {
      child.kill('SIGTERM')
    }
    await exitPromise
    rl.close()
  }

  return {
    conversationUrl: started.conversationUrl,
    setDoors: async (doors) => {
      await send('set_doors', { doors })
    },
    inspect: async () => {
      const reply = await send('inspect')
      return {
        piperRequests: reply.piperRequests ?? [],
        auditEvents: reply.auditEvents ?? [],
      }
    },
    stop,
  }
}

function makeHaState(
  entityId: string,
  state: string,
  timestampIso: string,
  attributes: Readonly<Record<string, unknown>> = {},
): HaEntityState {
  return {
    entity_id: entityId,
    state,
    attributes,
    last_changed: timestampIso,
    last_updated: timestampIso,
  }
}

function waitForConnectionState(
  client: ReadOnlyHomeAssistantClient,
  target: HaConnectionState,
  timeoutMs = 3_000,
): Promise<void> {
  if (client.getHealth().state === target) {
    return Promise.resolve()
  }
  return new Promise<void>((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => {
      unsubscribe()
      rejectPromise(
        new Error(
          `Timed out waiting for HA state "${target}" (current="${client.getHealth().state}")`,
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

function waitForStateNotification(
  client: ReadOnlyHomeAssistantClient,
  predicate: (event: HaStateChangeNotification) => boolean,
  timeoutMs = 3_000,
): Promise<HaStateChangeNotification> {
  return new Promise<HaStateChangeNotification>((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => {
      unsubscribe()
      rejectPromise(new Error('Timed out waiting for HA state_changed event'))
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

async function pushAndWait(
  haServer: FakeHomeAssistantServer,
  haClient: ReadOnlyHomeAssistantClient,
  entityId: string,
  nextState: HaEntityState | null,
  timeFiredIso: string,
): Promise<void> {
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

function assertCausalAuditChain(
  events: readonly HouseholdAuditEventT[],
  correlationId: string,
  expectedEventTypes: readonly string[],
): void {
  expect(events.map((e) => e.event_type)).toEqual(expectedEventTypes)
  const sharedReqId = events[0]?.request_id
  expect(sharedReqId).toBeDefined()
  for (let i = 0; i < events.length; i += 1) {
    const current = events[i]
    expect(current?.correlation_id).toBe(correlationId)
    expect(current?.request_id).toBe(sharedReqId)
    if (i > 0) {
      expect(current?.causation_id).toBe(events[i - 1]?.event_id)
    }
  }
}

beforeAll(() => {
  if (!existsSync(WEB_DIST_ENTRY)) {
    execFileSync('pnpm', ['--filter', '@secure-home/web...', 'run', 'build'], {
      cwd: REPO_ROOT,
      stdio: 'pipe',
    })
  }
}, 30_000)

interface CleanupHandles {
  voiceProcess?: RunningVoiceProcessHandle
  controlPlane?: RunningGovernedControlPlane
  openFgaServer?: FakeOpenFgaHttpServer
  haClient?: ReadOnlyHomeAssistantClient
  haServer?: FakeHomeAssistantServer
  tempDir?: string
}

const cleanups: CleanupHandles[] = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const h = cleanups.pop()
    if (h === undefined) continue
    await h.voiceProcess?.stop().catch(() => undefined)
    await h.controlPlane?.close('test_cleanup').catch(() => undefined)
    await h.openFgaServer?.stop().catch(() => undefined)
    await h.haClient?.close().catch(() => undefined)
    await h.haServer?.stop().catch(() => undefined)
    if (h.tempDir !== undefined) {
      rmSync(h.tempDir, { recursive: true, force: true })
    }
  }
})

describe('Stage B Voice Assist End-to-End Qualification Suite', () => {
  it('qualifies all 11 required behaviors end-to-end across real loopback HTTP, WS, OpenFGA HTTP, 0400 HA file, and Wyoming Piper TCP', async () => {
    const handles: CleanupHandles = {}
    cleanups.push(handles)

    const tempDir = mkdtempSync(join(tmpdir(), 'voice-qual-ha-'))
    handles.tempDir = tempDir
    const haCredFile = join(tempDir, 'ha-cred')
    const haCredVal = `qual-ha-cred-${randomBytes(16).toString('hex')}`
    writeFileSync(haCredFile, `${haCredVal}\n`, { mode: 0o400 })
    chmodSync(haCredFile, 0o400)
    const fileTokenProvider = new FileHomeAssistantTokenProvider({ filePath: haCredFile })

    const openFgaClientCred = `qual-openfga-cred-${randomBytes(16).toString('hex')}`

    let currentTimeMs = Date.parse('2026-08-06T12:00:10.000Z')
    const now = () => new Date(currentTimeMs)
    const initialTs = '2026-08-06T12:00:00.000Z'

    const haServer = new FakeHomeAssistantServer({
      acceptedTokens: [haCredVal],
      haVersion: '2026.8.0-voice-qual',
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
    handles.haServer = haServer
    const { url: haWsUrl } = await haServer.start()

    const haClient = new ReadOnlyHomeAssistantClient({
      config: {
        url: haWsUrl,
        credential: fileTokenProvider,
        maxAgeSeconds: 60,
        autoReconnect: true,
        reconnectBaseDelayMs: 40,
        reconnectMaxDelayMs: 120,
      },
      now,
    })
    handles.haClient = haClient
    await haClient.connect()
    const countingReader = new CountingGarageDoorSubstrateReader(haClient)

    const openFgaServer = new FakeOpenFgaHttpServer({
      tuples: createGovernedDemoAuthorizationTuples(),
      requiredClientCredential: openFgaClientCred,
    })
    handles.openFgaServer = openFgaServer
    const { baseUrl: openFgaBaseUrl } = await openFgaServer.start()

    const profileV1_1 = loadHomeStatusExecutionProfileV1_1()
    const profileDigest = computeExecutionProfileDigest(profileV1_1)
    const profileTag = `${HOME_STATUS_PROFILE_NAME}@${HOME_STATUS_PROFILE_V1_1_VERSION}`

    const issuer = createSyntheticTokenIssuer({
      algorithm: 'EdDSA',
      now,
      defaultTtlSeconds: 7_200,
    })

    const controlPlane = await startGovernedControlPlane({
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
          identity.agentProfileId === profileTag
        ) {
          return createAgentRunProvenance({
            runId: identity.runId,
            profile: {
              name: HOME_STATUS_PROFILE_NAME,
              version: HOME_STATUS_PROFILE_V1_1_VERSION,
              digest: profileDigest,
            },
          })
        }
        return undefined
      },
    })
    handles.controlPlane = controlPlane

    const homeownerJws = issuer.issueDelegatedAgentToken({
      sub: 'agent:home-status',
      actorSub: 'user:homeowner',
      agentProfileId: profileTag,
      runId: 'run-qual-voice-homeowner',
    })
    const neighborJws = issuer.issueDelegatedAgentToken({
      sub: 'agent:home-status',
      actorSub: 'user:neighbor',
      agentProfileId: profileTag,
      runId: 'run-qual-voice-neighbor',
    })
    const expiredJws = issuer.issueDelegatedAgentToken({
      sub: 'agent:home-status',
      actorSub: 'user:homeowner',
      agentProfileId: profileTag,
      runId: 'run-qual-voice-expired',
      ttlSeconds: -120,
      iatOffsetSeconds: -240,
    })
    const badSigJws = issuer.tamperSignature(homeownerJws)
    const secretSentinels = [
      haCredVal,
      openFgaClientCred,
      homeownerJws,
      neighborJws,
      expiredJws,
      badSigJws,
    ]

    const voiceProcess = await spawnVoiceAssistProcess({
      controlPlaneBaseUrl: controlPlane.url,
      doors: SINGLE_DOOR_CATALOG,
      sessions: [
        {
          key: homeownerJws,
          resolution: {
            authenticated: true,
            delegatedActorSub: 'user:homeowner',
            controlPlaneBearerToken: homeownerJws,
            runId: 'run-qual-voice-homeowner',
          },
        },
        {
          key: neighborJws,
          resolution: {
            authenticated: true,
            delegatedActorSub: 'user:neighbor',
            controlPlaneBearerToken: neighborJws,
            runId: 'run-qual-voice-neighbor',
          },
        },
        {
          key: expiredJws,
          resolution: {
            authenticated: true,
            delegatedActorSub: 'user:homeowner',
            controlPlaneBearerToken: expiredJws,
            runId: 'run-qual-voice-expired',
          },
        },
        {
          key: badSigJws,
          resolution: {
            authenticated: true,
            delegatedActorSub: 'user:homeowner',
            controlPlaneBearerToken: badSigJws,
            runId: 'run-qual-voice-badsig',
          },
        },
      ],
    })
    handles.voiceProcess = voiceProcess

    const allRawHttpBodies: string[] = []
    const sendVoiceTurn = async (spec: {
      readonly conversationId: string
      readonly correlationId: string
      readonly utterance: string
      readonly callerCredential?: string
      readonly wakeWord?: string
      readonly extraHeaders?: Readonly<Record<string, string>>
    }): Promise<{ readonly status: number; readonly body: AssistResponsePayload }> => {
      const res = await fetch(voiceProcess.conversationUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-correlation-id': spec.correlationId,
          ...(spec.callerCredential !== undefined
            ? { authorization: `Bearer ${spec.callerCredential}` }
            : {}),
          ...(spec.extraHeaders ?? {}),
        },
        body: JSON.stringify({
          conversationId: spec.conversationId,
          utterance: spec.utterance,
          language: 'en-US',
          satelliteId: 'voice-pe-kitchen',
          wakeWord: spec.wakeWord ?? 'Hey Jarvis',
          areaHint: 'kitchen',
        }),
      })
      const text = await res.text()
      allRawHttpBodies.push(text)
      return { status: res.status, body: JSON.parse(text) as AssistResponsePayload }
    }

    // -----------------------------------------------------------------------
    // 1. Authorized caller + fresh confirmed closed
    // -----------------------------------------------------------------------
    const turn1 = await sendVoiceTurn({
      conversationId: 'conv-q-01',
      correlationId: 'corr-q-01',
      utterance: 'Hey Jarvis, is my garage closed?',
      callerCredential: homeownerJws,
    })
    expect(turn1.status).toBe(200)
    expect(turn1.body.authenticated).toBe(true)
    expect(turn1.body.outcomeKind).toBe('fresh_closed')
    expect(turn1.body.confirmedClosed).toBe(true)
    expect(turn1.body.spokenText).toBe('Yes, the Main Garage Door is closed.')
    expect(turn1.body.tts.status).toBe('synthesized')
    expect(turn1.body.tts.audioBytes).toBeGreaterThan(0)
    expect(turn1.body.tts.format).toEqual({ rate: 22_050, width: 2, channels: 1 })
    expect(openFgaServer.getRecordedChecks()).toHaveLength(6)

    const audit1 = await controlPlane.auditSink.queryByCorrelationId('corr-q-01')
    assertCausalAuditChain(audit1, 'corr-q-01', [
      'household.authn.succeeded',
      'household.authz.decided',
      'household.state.read',
    ])
    for (const evt of audit1) {
      expect(evt.principal.sub).toBe('agent:home-status')
      expect(evt.principal.acting).toEqual({ kind: 'delegated', sub: 'user:homeowner' })
      expect(evt.agent_provenance).toEqual({
        run_id: 'run-qual-voice-homeowner',
        profile: {
          name: HOME_STATUS_PROFILE_NAME,
          version: HOME_STATUS_PROFILE_V1_1_VERSION,
          digest: profileDigest,
        },
      })
    }
    const authz1 = audit1[1]
    const state1 = audit1[2]
    if (
      authz1?.event_type === 'household.authz.decided' &&
      state1?.event_type === 'household.state.read'
    ) {
      expect(authz1.policy_model_version).toBe('1.0.0')
      expect(state1.decision_id).toBe(authz1.decision_id)
    }

    // -----------------------------------------------------------------------
    // 2. Open, opening, closing, AND partially open — never claims closed
    // -----------------------------------------------------------------------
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
    const turnOpen = await sendVoiceTurn({
      conversationId: 'conv-q-02a',
      correlationId: 'corr-q-02a',
      utterance: 'Hey Jarvis, is my garage closed?',
      callerCredential: homeownerJws,
    })
    expect(turnOpen.status).toBe(200)
    expect(turnOpen.body.outcomeKind).toBe('fresh_open')
    expect(turnOpen.body.confirmedClosed).toBe(false)
    expect(turnOpen.body.spokenText).toBe('No, the Main Garage Door is open.')
    expect(turnOpen.body.tts.status).toBe('synthesized')

    const tOpening = '2026-08-06T12:00:17.000Z'
    currentTimeMs = Date.parse('2026-08-06T12:00:19.000Z')
    await pushAndWait(
      haServer,
      haClient,
      'cover.main_garage_door',
      makeHaState('cover.main_garage_door', 'opening', tOpening, {
        device_class: 'garage',
        current_position: 30,
      }),
      tOpening,
    )
    const turnOpening = await sendVoiceTurn({
      conversationId: 'conv-q-02b',
      correlationId: 'corr-q-02b',
      utterance: 'Hey Jarvis, is my garage closed?',
      callerCredential: homeownerJws,
    })
    expect(turnOpening.body.outcomeKind).toBe('opening')
    expect(turnOpening.body.confirmedClosed).toBe(false)
    expect(turnOpening.body.spokenText).toContain('currently opening')

    const tClosing = '2026-08-06T12:00:21.000Z'
    currentTimeMs = Date.parse('2026-08-06T12:00:23.000Z')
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
    const turnClosing = await sendVoiceTurn({
      conversationId: 'conv-q-02c',
      correlationId: 'corr-q-02c',
      utterance: 'Hey Jarvis, is my garage closed?',
      callerCredential: homeownerJws,
    })
    expect(turnClosing.body.outcomeKind).toBe('closing')
    expect(turnClosing.body.confirmedClosed).toBe(false)
    expect(turnClosing.body.spokenText).toContain('currently closing')

    const tPartial = '2026-08-06T12:00:25.000Z'
    currentTimeMs = Date.parse('2026-08-06T12:00:27.000Z')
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
    const turnPartial = await sendVoiceTurn({
      conversationId: 'conv-q-02d',
      correlationId: 'corr-q-02d',
      utterance: 'Okay Nabu, is my garage closed?',
      wakeWord: 'Okay Nabu',
      callerCredential: homeownerJws,
    })
    expect(turnPartial.body.outcomeKind).toBe('stopped_or_partial')
    expect(turnPartial.body.confirmedClosed).toBe(false)
    expect(turnPartial.body.spokenText).toContain('stopped or partially open')

    // -----------------------------------------------------------------------
    // 3. Contradictory, unknown, stale, AND unavailable — refuse to confirm closed
    // -----------------------------------------------------------------------
    const tConflict = '2026-08-06T12:00:29.000Z'
    currentTimeMs = Date.parse('2026-08-06T12:00:31.000Z')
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
    const turnConflict = await sendVoiceTurn({
      conversationId: 'conv-q-03a',
      correlationId: 'corr-q-03a',
      utterance: 'Hey Jarvis, is my garage closed?',
      callerCredential: homeownerJws,
    })
    expect(turnConflict.body.outcomeKind).toBe('contradictory')
    expect(turnConflict.body.confirmedClosed).toBe(false)
    expect(turnConflict.body.spokenText).toContain('cannot confirm')
    expect(turnConflict.body.spokenText).toContain('conflicting readings')

    const tMissing = '2026-08-06T12:00:33.000Z'
    currentTimeMs = Date.parse('2026-08-06T12:00:35.000Z')
    await pushAndWait(haServer, haClient, 'binary_sensor.main_garage_door_contact', null, tMissing)
    const turnUnknown = await sendVoiceTurn({
      conversationId: 'conv-q-03b',
      correlationId: 'corr-q-03b',
      utterance: 'Hey Jarvis, is my garage closed?',
      callerCredential: homeownerJws,
    })
    expect(turnUnknown.body.outcomeKind).toBe('unknown')
    expect(turnUnknown.body.confirmedClosed).toBe(false)
    expect(turnUnknown.body.spokenText).toContain('cannot confirm')
    expect(turnUnknown.body.spokenText).toContain('unknown')

    const tStaleBase = '2026-08-06T12:00:37.000Z'
    await pushAndWait(
      haServer,
      haClient,
      'binary_sensor.main_garage_door_contact',
      makeHaState('binary_sensor.main_garage_door_contact', 'off', tStaleBase, {
        device_class: 'garage_door',
      }),
      tStaleBase,
    )
    await pushAndWait(
      haServer,
      haClient,
      'cover.main_garage_door',
      makeHaState('cover.main_garage_door', 'closed', tStaleBase, {
        device_class: 'garage',
        current_position: 0,
      }),
      tStaleBase,
    )
    currentTimeMs = Date.parse('2026-08-06T12:15:40.000Z')
    const turnStale = await sendVoiceTurn({
      conversationId: 'conv-q-03c',
      correlationId: 'corr-q-03c',
      utterance: 'Hey Jarvis, is my garage closed?',
      callerCredential: homeownerJws,
    })
    expect(turnStale.body.outcomeKind).toBe('stale')
    expect(turnStale.body.confirmedClosed).toBe(false)
    expect(turnStale.body.spokenText).toContain('cannot confirm')
    expect(turnStale.body.spokenText).toContain('stale')

    // Bring main + left doors fresh again
    const tFresh = '2026-08-06T12:15:45.000Z'
    currentTimeMs = Date.parse('2026-08-06T12:15:50.000Z')
    await pushAndWait(
      haServer,
      haClient,
      'cover.main_garage_door',
      makeHaState('cover.main_garage_door', 'closed', tFresh, {
        device_class: 'garage',
        current_position: 0,
      }),
      tFresh,
    )
    await pushAndWait(
      haServer,
      haClient,
      'binary_sensor.main_garage_door_contact',
      makeHaState('binary_sensor.main_garage_door_contact', 'off', tFresh, {
        device_class: 'garage_door',
      }),
      tFresh,
    )
    await pushAndWait(
      haServer,
      haClient,
      'cover.left_garage_door',
      makeHaState('cover.left_garage_door', 'closed', tFresh, {
        device_class: 'garage',
        current_position: 0,
      }),
      tFresh,
    )
    await pushAndWait(
      haServer,
      haClient,
      'binary_sensor.left_garage_door_contact',
      makeHaState('binary_sensor.left_garage_door_contact', 'off', tFresh, {
        device_class: 'garage_door',
      }),
      tFresh,
    )

    // -----------------------------------------------------------------------
    // 4. Multi-door clarification (display names only, 0 SDK/HA reads) + named door
    // -----------------------------------------------------------------------
    await voiceProcess.setDoors(MULTI_DOOR_CATALOG)
    const readsBeforeClarify = countingReader.getMetrics().totalStateReadCalls
    const fgaBeforeClarify = openFgaServer.getRecordedChecks().length
    const turnClarify = await sendVoiceTurn({
      conversationId: 'conv-q-04a',
      correlationId: 'corr-q-04a',
      utterance: 'Hey Jarvis, is my garage closed?',
      callerCredential: homeownerJws,
    })
    expect(turnClarify.status).toBe(200)
    expect(turnClarify.body.outcomeKind).toBe('clarification_needed')
    expect(turnClarify.body.confirmedClosed).toBe(false)
    expect(turnClarify.body.spokenText).toBe(
      'Which garage door would you like me to check: Left Garage Door or Right Garage Door?',
    )
    expect(countingReader.getMetrics().totalStateReadCalls).toBe(readsBeforeClarify)
    expect(openFgaServer.getRecordedChecks().length).toBe(fgaBeforeClarify)

    const turnNamedLeft = await sendVoiceTurn({
      conversationId: 'conv-q-04b',
      correlationId: 'corr-q-04b',
      utterance: 'Hey Mycroft, is the left garage door closed?',
      wakeWord: 'Hey Mycroft',
      callerCredential: homeownerJws,
    })
    expect(turnNamedLeft.status).toBe(200)
    expect(turnNamedLeft.body.outcomeKind).toBe('fresh_closed')
    expect(turnNamedLeft.body.confirmedClosed).toBe(true)
    expect(turnNamedLeft.body.spokenText).toBe('Yes, the Left Garage Door is closed.')
    await voiceProcess.setDoors(SINGLE_DOOR_CATALOG)

    // -----------------------------------------------------------------------
    // 5. Missing / spoofed / expired / bad-signature identity (0 HA reads, audited)
    // -----------------------------------------------------------------------
    const readsBeforeAuthn = countingReader.getMetrics().totalStateReadCalls
    const fgaBeforeAuthn = openFgaServer.getRecordedChecks().length

    // 5a. Wake word + satellite + utterance with NO Authorization header
    const turnMissing = await sendVoiceTurn({
      conversationId: 'conv-q-05a',
      correlationId: 'corr-q-05a',
      utterance: 'Hey Jarvis, is my garage closed?',
    })
    expect(turnMissing.status).toBe(401)
    expect(turnMissing.body.authenticated).toBe(false)
    expect(turnMissing.body.confirmedClosed).toBe(false)
    expect(turnMissing.body.reasonCode).toBe('missing_credential')
    expect(turnMissing.body.tts.status).toBe('skipped')

    // 5b. Spoofed x-actor-sub header (even with valid Bearer)
    const turnSpoofed = await sendVoiceTurn({
      conversationId: 'conv-q-05b',
      correlationId: 'corr-q-05b',
      utterance: 'Hey Jarvis, is my garage closed?',
      callerCredential: homeownerJws,
      extraHeaders: { 'x-actor-sub': 'user:homeowner' },
    })
    expect(turnSpoofed.status).toBe(401)
    expect(turnSpoofed.body.authenticated).toBe(false)
    expect(turnSpoofed.body.reasonCode).toBe('spoofed_identity_header')
    expect(turnSpoofed.body.tts.status).toBe('skipped')

    // 5c. Expired JWS -> control-plane B3 rejects 401 + audits household.authn.failed
    const turnExpired = await sendVoiceTurn({
      conversationId: 'conv-q-05c',
      correlationId: 'corr-q-05c',
      utterance: 'Hey Jarvis, is my garage closed?',
      callerCredential: expiredJws,
    })
    expect(turnExpired.status).toBe(401)
    expect(turnExpired.body.authenticated).toBe(false)
    assertCausalAuditChain(
      await controlPlane.auditSink.queryByCorrelationId('corr-q-05c'),
      'corr-q-05c',
      ['household.authn.failed'],
    )

    // 5d. Bad-signature JWS -> control-plane B3 rejects 401 + audits household.authn.failed
    const turnBadSig = await sendVoiceTurn({
      conversationId: 'conv-q-05d',
      correlationId: 'corr-q-05d',
      utterance: 'Hey Jarvis, is my garage closed?',
      callerCredential: badSigJws,
    })
    expect(turnBadSig.status).toBe(401)
    expect(turnBadSig.body.authenticated).toBe(false)
    assertCausalAuditChain(
      await controlPlane.auditSink.queryByCorrelationId('corr-q-05d'),
      'corr-q-05d',
      ['household.authn.failed'],
    )

    expect(countingReader.getMetrics().totalStateReadCalls).toBe(readsBeforeAuthn)
    expect(openFgaServer.getRecordedChecks().length).toBe(fgaBeforeAuthn)

    // -----------------------------------------------------------------------
    // 6. Unauthorized household caller (user:neighbor -> 403, 0 HA reads, audited)
    // -----------------------------------------------------------------------
    const readsBeforeNeighbor = countingReader.getMetrics().totalStateReadCalls
    const turnNeighbor = await sendVoiceTurn({
      conversationId: 'conv-q-06',
      correlationId: 'corr-q-06',
      utterance: 'Hey Jarvis, is my garage closed?',
      callerCredential: neighborJws,
    })
    expect(turnNeighbor.status).toBe(403)
    expect(turnNeighbor.body.outcomeKind).toBe('unauthorized')
    expect(turnNeighbor.body.confirmedClosed).toBe(false)
    expect(turnNeighbor.body.spokenText).toContain('not permitted')
    expect(countingReader.getMetrics().totalStateReadCalls).toBe(readsBeforeNeighbor)

    const auditNeighbor = await controlPlane.auditSink.queryByCorrelationId('corr-q-06')
    assertCausalAuditChain(auditNeighbor, 'corr-q-06', [
      'household.authn.succeeded',
      'household.authz.decided',
    ])
    expect(auditNeighbor[1]?.principal.acting).toEqual({
      kind: 'delegated',
      sub: 'user:neighbor',
    })

    // -----------------------------------------------------------------------
    // 7. Authorization dependency failures (OpenFGA 503, model mismatch, server down -> 503, 0 HA reads)
    // -----------------------------------------------------------------------
    const readsBeforeAuthzFaults = countingReader.getMetrics().totalStateReadCalls

    openFgaServer.setFaultMode('unavailable')
    const turnFga503 = await sendVoiceTurn({
      conversationId: 'conv-q-07a',
      correlationId: 'corr-q-07a',
      utterance: 'Hey Jarvis, is my garage closed?',
      callerCredential: homeownerJws,
    })
    expect(turnFga503.status).toBe(503)
    expect(turnFga503.body.outcomeKind).toBe('degraded')
    expect(turnFga503.body.confirmedClosed).toBe(false)
    expect(turnFga503.body.spokenText).toContain('household authorization is unavailable')
    assertCausalAuditChain(
      await controlPlane.auditSink.queryByCorrelationId('corr-q-07a'),
      'corr-q-07a',
      ['household.authn.succeeded', 'household.authz.decided', 'household.degraded.refused'],
    )

    openFgaServer.setFaultMode('model_mismatch')
    const turnFgaMismatch = await sendVoiceTurn({
      conversationId: 'conv-q-07b',
      correlationId: 'corr-q-07b',
      utterance: 'Hey Jarvis, is my garage closed?',
      callerCredential: homeownerJws,
    })
    expect(turnFgaMismatch.status).toBe(503)
    expect(turnFgaMismatch.body.outcomeKind).toBe('degraded')
    const auditMismatch = await controlPlane.auditSink.queryByCorrelationId('corr-q-07b')
    assertCausalAuditChain(auditMismatch, 'corr-q-07b', [
      'household.authn.succeeded',
      'household.authz.decided',
      'household.degraded.refused',
    ])
    expect(
      auditMismatch[1]?.event_type === 'household.authz.decided'
        ? auditMismatch[1].reason_code
        : undefined,
    ).toBe('policy_model_incompatible')

    openFgaServer.setFaultMode('healthy')
    expect(countingReader.getMetrics().totalStateReadCalls).toBe(readsBeforeAuthzFaults)

    // -----------------------------------------------------------------------
    // 8. Home Assistant dependency failures (WS disconnected + auth rejected)
    // -----------------------------------------------------------------------
    const waitDisconnected = waitForConnectionState(haClient, 'reconnecting')
    await haServer.stop()
    await waitDisconnected

    const turnHaDown = await sendVoiceTurn({
      conversationId: 'conv-q-08a',
      correlationId: 'corr-q-08a',
      utterance: 'Hey Jarvis, is my garage closed?',
      callerCredential: homeownerJws,
    })
    expect(turnHaDown.status).toBe(200)
    expect(turnHaDown.body.outcomeKind).toBe('unavailable')
    expect(turnHaDown.body.confirmedClosed).toBe(false)
    expect(turnHaDown.body.spokenText).toContain('cannot confirm')
    expect(turnHaDown.body.spokenText).toContain('unavailable')
    assertCausalAuditChain(
      await controlPlane.auditSink.queryByCorrelationId('corr-q-08a'),
      'corr-q-08a',
      ['household.authn.succeeded', 'household.authz.decided', 'household.state.read'],
    )

    // 8b. HA auth rejected via wrong 0400 token file -> HomeAssistantAuthenticationError fail-closed
    const wrongHaServer = new FakeHomeAssistantServer({
      acceptedTokens: ['different-expected-cred'],
    })
    const { url: wrongHaUrl } = await wrongHaServer.start()
    const badHaClient = new ReadOnlyHomeAssistantClient({
      config: {
        url: wrongHaUrl,
        credential: fileTokenProvider,
        autoReconnect: true,
      },
      now,
    })
    try {
      await expect(badHaClient.connect()).rejects.toThrow(HomeAssistantAuthenticationError)
      expect(badHaClient.getHealth().state).toBe('auth_failed')
      const outcomeWhenAuthRejected = badHaClient.readGarageDoorState(
        {
          kind: 'device',
          id: 'door:garage-main',
          sensitivity: 'household-sensitive',
          home_id: 'home:primary',
          area_id: 'area:garage',
          capability_class: 'capability:garage_door',
        },
        ['cover.main_garage_door'],
      )
      expect(outcomeWhenAuthRejected.outcome).toBe('unavailable')
    } finally {
      await badHaClient.close()
      await wrongHaServer.stop()
    }

    // -----------------------------------------------------------------------
    // 10. Actuation utterance refused with 0 SDK/HA calls + OpenFGA server down
    // -----------------------------------------------------------------------
    const readsBeforeActuation = countingReader.getMetrics().totalStateReadCalls
    const fgaBeforeActuation = openFgaServer.getRecordedChecks().length
    const turnActuation = await sendVoiceTurn({
      conversationId: 'conv-q-10',
      correlationId: 'corr-q-10',
      utterance: 'Hey Jarvis, open the garage door',
      callerCredential: homeownerJws,
    })
    expect(turnActuation.status).toBe(200)
    expect(turnActuation.body.outcomeKind).toBe('refused_ungranted')
    expect(turnActuation.body.confirmedClosed).toBe(false)
    expect(turnActuation.body.reasonCode).toBe('actuation_not_granted')
    expect(turnActuation.body.spokenText).toContain('cannot open, close, or change')
    expect(countingReader.getMetrics().totalStateReadCalls).toBe(readsBeforeActuation)
    expect(openFgaServer.getRecordedChecks().length).toBe(fgaBeforeActuation)

    // Stop OpenFGA HTTP server completely and confirm fail-closed HTTP 503 with 0 reads
    await openFgaServer.stop()
    const turnFgaDown = await sendVoiceTurn({
      conversationId: 'conv-q-07c',
      correlationId: 'corr-q-07c',
      utterance: 'Hey Jarvis, is my garage closed?',
      callerCredential: homeownerJws,
    })
    expect(turnFgaDown.status).toBe(503)
    expect(turnFgaDown.body.outcomeKind).toBe('degraded')
    expect(countingReader.getMetrics().totalStateReadCalls).toBe(readsBeforeActuation)

    // -----------------------------------------------------------------------
    // 10 & 11. Global Zero-Actuation & Zero-Leakage Proofs
    // -----------------------------------------------------------------------
    const receivedHaCommands = haServer.getReceivedCommandTypes()
    expect(receivedHaCommands.length).toBeGreaterThan(0)
    for (const cmd of receivedHaCommands) {
      expect(READ_ONLY_HA_COMMAND_SET.has(cmd), `Unexpected HA command "${cmd}"`).toBe(true)
    }

    const inspectedVoice = await voiceProcess.inspect()
    expect(inspectedVoice.piperRequests.length).toBeGreaterThanOrEqual(15)
    expect(inspectedVoice.auditEvents.some((e) => e.reasonCode === 'missing_credential')).toBe(true)
    expect(inspectedVoice.auditEvents.some((e) => e.reasonCode === 'spoofed_identity_header')).toBe(
      true,
    )

    const allAuditEvents = controlPlane.primaryAuditSink?.listAll() ?? []
    const combinedOutput = [
      ...allRawHttpBodies,
      ...inspectedVoice.piperRequests.map((r) => r.text),
      JSON.stringify(allAuditEvents),
      JSON.stringify(inspectedVoice.auditEvents),
    ].join('\n')

    for (const sentinel of RAW_SUBSTRATE_SENTINELS) {
      expect(combinedOutput, `Leaked raw HA entity ID: ${sentinel}`).not.toContain(sentinel)
    }
    for (const secret of secretSentinels) {
      expect(combinedOutput, 'Leaked credential material across voice/audit surface').not.toContain(
        secret,
      )
    }
  }, 30_000)

  it('executes scripts/run-voice-assist-demo.mjs cleanly in both human and --json modes', () => {
    const humanOut = execFileSync(process.execPath, [DEMO_SCRIPT], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    })
    expect(humanOut).toContain('Status: PASS')
    expect(humanOut).toContain('Evidence Boundary:')
    expect(humanOut).toContain('NOT neural Piper TTS synthesis')
    expect(humanOut).toContain('ConversationEntity')
    expect(humanOut).toContain('Physical Voice PE')
    expect(humanOut).toContain('ZeroActuationHA=true')
    expect(humanOut).toContain('ZeroSubstrateLeakage=true')
    expect(humanOut).toContain('ZeroSecretLeakage=true')

    const jsonOut = execFileSync(process.execPath, [DEMO_SCRIPT, '--json'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    })
    const parsed = JSON.parse(jsonOut) as {
      readonly allPassed: boolean
      readonly totalScenarios: number
      readonly passedScenarios: number
      readonly zeroActuationCommands: boolean
      readonly zeroSubstrateLeakage: boolean
      readonly zeroSecretLeakage: boolean
      readonly evidenceBoundary?: {
        readonly realLoopbackTransports?: readonly string[]
        readonly simulatedUpstreamServices?: readonly string[]
        readonly simulatedWyomingPiperAudio?: string
        readonly notExercisedHomeAssistantConversationEntity?: string
        readonly notExercisedPhysicalVoicePe?: string
      }
    }
    expect(parsed.allPassed).toBe(true)
    expect(parsed.passedScenarios).toBe(parsed.totalScenarios)
    expect(parsed.totalScenarios).toBeGreaterThanOrEqual(16)
    expect(parsed.zeroActuationCommands).toBe(true)
    expect(parsed.zeroSubstrateLeakage).toBe(true)
    expect(parsed.zeroSecretLeakage).toBe(true)
    expect(parsed.evidenceBoundary?.realLoopbackTransports?.length).toBeGreaterThanOrEqual(4)
    expect(parsed.evidenceBoundary?.simulatedUpstreamServices?.length).toBe(2)
    expect(parsed.evidenceBoundary?.simulatedWyomingPiperAudio).toContain('NOT neural Piper')
    expect(parsed.evidenceBoundary?.notExercisedHomeAssistantConversationEntity).toContain(
      'ConversationEntity',
    )
    expect(parsed.evidenceBoundary?.notExercisedPhysicalVoicePe).toContain('Physical Voice PE')
  }, 30_000)

  it('denies unattributed autonomous agent and ungranted shared voice satellite callers via live OpenFGA HTTP with zero HA reads', async () => {
    // Honest end-to-end proof against live OpenFgaHttpAuthorizationAdapter +
    // FakeOpenFgaHttpServer + startGovernedControlPlane: under current landed
    // contracts, BOTH autonomous `agent:home-status` AND ungranted
    // `service:voice-satellite:kitchen-voice-pe` are denied HTTP 403 with zero
    // Home Assistant reads and full audit records. Authorized and revoked
    // shared-satellite read grants await owner approval of the separate
    // Proposed ADR-0030 shared-device authority model.
    const handles: CleanupHandles = {}
    cleanups.push(handles)

    const nowDate = new Date('2026-08-06T12:00:05.000Z')
    const clock = (): Date => nowDate
    const initialTs = '2026-08-06T11:59:30.000Z'

    const openFgaClientCred = `unattr-openfga-cred-${randomBytes(16).toString('hex')}`
    const openFgaServer = new FakeOpenFgaHttpServer({
      tuples: createGovernedDemoAuthorizationTuples(),
      requiredClientCredential: openFgaClientCred,
    })
    handles.openFgaServer = openFgaServer
    const { baseUrl: openFgaBaseUrl } = await openFgaServer.start()

    const haCredential = `ha-ro-unattr-${randomBytes(16).toString('hex')}`
    const haServer = new FakeHomeAssistantServer({
      acceptedTokens: [haCredential],
      haVersion: '2026.12.4-unattr-qual',
      initialStates: [
        makeHaState('cover.main_garage_door', 'closed', initialTs, {
          device_class: 'garage',
          current_position: 0,
        }),
        makeHaState('binary_sensor.main_garage_door_contact', 'off', initialTs, {
          device_class: 'garage_door',
        }),
      ],
    })
    handles.haServer = haServer
    const { url: haWsUrl } = await haServer.start()

    const tmpDir = mkdtempSync(join(tmpdir(), 'secure-home-unattr-fga-'))
    handles.tempDir = tmpDir
    const credPath = join(tmpDir, 'ha_read_cred')
    writeFileSync(credPath, `${haCredential}\n`, { encoding: 'utf8', mode: 0o400 })
    chmodSync(credPath, 0o400)

    const tokenProvider = new FileHomeAssistantTokenProvider({ filePath: credPath })
    const haClient = new ReadOnlyHomeAssistantClient({
      config: {
        url: haWsUrl,
        credential: tokenProvider,
        maxAgeSeconds: 60,
        autoReconnect: true,
        reconnectBaseDelayMs: 40,
        reconnectMaxDelayMs: 120,
      },
      now: clock,
    })
    handles.haClient = haClient
    await haClient.connect()

    const profileV1_1 = loadHomeStatusExecutionProfileV1_1()
    const profileDigest = computeExecutionProfileDigest(profileV1_1)
    const profileTag = `${HOME_STATUS_PROFILE_NAME}@${HOME_STATUS_PROFILE_V1_1_VERSION}`
    const issuer = createSyntheticTokenIssuer({
      algorithm: 'EdDSA',
      now: clock,
      defaultTtlSeconds: 7_200,
    })

    const countingReader = new CountingGarageDoorSubstrateReader(haClient)
    const controlPlane = await startGovernedControlPlane({
      silentLogs: true,
      clock,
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
            clock,
          }),
      },
      agentProvenanceResolver: (identity) => {
        if (
          identity.principalType === 'agent' &&
          identity.runId !== undefined &&
          identity.agentProfileId === profileTag
        ) {
          return createAgentRunProvenance({
            runId: identity.runId,
            profile: {
              name: HOME_STATUS_PROFILE_NAME,
              version: HOME_STATUS_PROFILE_V1_1_VERSION,
              digest: profileDigest,
            },
          })
        }
        return undefined
      },
    })
    handles.controlPlane = controlPlane

    // (a) Autonomous agent:home-status (no delegated human actor) -> HTTP 403, 0 HA reads!
    const autonomousAgentJws = issuer.issueAutonomousAgentToken({
      sub: 'agent:home-status',
      agentProfileId: profileTag,
      runId: 'run-unattr-agent-001',
    })
    const agentRes = await fetch(`${controlPlane.url}/v1/garage/doors/door:garage-main/state`, {
      method: 'GET',
      headers: {
        authorization: `Bearer ${autonomousAgentJws}`,
        'x-correlation-id': 'corr-unattr-agent-001',
      },
    })
    expect(agentRes.status).toBe(403)
    const agentBody = await agentRes.text()
    expect(agentBody).not.toContain('cover.main_garage_door')
    const agentProblem = JSON.parse(agentBody) as { readonly code?: string }
    expect(agentProblem.code).toBe('authorization.delegation_denied')
    expect(countingReader.getMetrics().totalStateReadCalls).toBe(0)

    // (b) Unprivileged service:voice-satellite:kitchen-voice-pe without owner-granted tuples
    //     -> live OpenFGA HTTP check returns allowed: false -> HTTP 403, 0 HA reads!
    const fgaChecksBeforeSat = openFgaServer.getRecordedChecks().length
    const satelliteServiceJws = issuer.issueServiceToken({
      sub: 'service:voice-satellite:kitchen-voice-pe',
    })
    const satRes = await fetch(`${controlPlane.url}/v1/garage/doors/door:garage-main/state`, {
      method: 'GET',
      headers: {
        authorization: `Bearer ${satelliteServiceJws}`,
        'x-correlation-id': 'corr-unattr-sat-001',
      },
    })
    expect(satRes.status).toBe(403)
    const satBody = await satRes.text()
    expect(satBody).not.toContain('cover.main_garage_door')
    const satProblem = JSON.parse(satBody) as { readonly code?: string }
    expect(satProblem.code).toBe('authorization.denied')
    expect(countingReader.getMetrics().totalStateReadCalls).toBe(0)

    const satFgaChecks = openFgaServer.getRecordedChecks().slice(fgaChecksBeforeSat)
    expect(satFgaChecks.length).toBeGreaterThanOrEqual(1)
    const expectedFgaSatelliteUser = fgaServiceRef('service:voice-satellite:kitchen-voice-pe')
    expect(
      satFgaChecks.some(
        (chk) => chk.tupleKey?.user === expectedFgaSatelliteUser && chk.allowed === false,
      ),
    ).toBe(true)

    const auditEvents = controlPlane.primaryAuditSink?.listAll() ?? []
    expect(
      auditEvents.some(
        (ev) =>
          ev.correlation_id === 'corr-unattr-agent-001' &&
          ev.event_type === 'household.authz.decided' &&
          ev.outcome === 'denied' &&
          ev.reason_code === 'autonomous_not_permitted',
      ),
    ).toBe(true)
    expect(
      auditEvents.some(
        (ev) =>
          ev.correlation_id === 'corr-unattr-sat-001' &&
          ev.event_type === 'household.authz.decided' &&
          ev.outcome === 'denied',
      ),
    ).toBe(true)
  }, 30_000)
})
