/**
 * Offline Vertical-Slice Qualification Suite — GitHub Issue #39
 * (Assignment 9 Track 6 — Tier 1 Offline Gate ONLY).
 *
 * IMPORTANT BOUNDARY STATEMENT:
 * This suite qualifies strictly the **offline (Tier 1)** portion of Issue #39.
 * It does NOT close Issue #39 or claim final live Tier 2 MVP acceptance on
 * `home-agent-pi` (#40). Every simulated dependency (synthetic Ed25519 issuer,
 * in-memory OpenFGA reference adapter, loopback `FakeHomeAssistantServer`,
 * in-memory `BufferedHouseholdAuditSink`, placeholder `R0` image digest, and
 * loopback-only WAN-down fetch guard) is documented in
 * `services/control-plane/src/garage-api/README.md` and
 * `openspec/changes/offline-vertical-slice-qualification/`.
 *
 * Complete real vertical slice exercised across real OS process separation and
 * real loopback TCP HTTP on every interactive scenario:
 *   OS Process A (Client):
 *     `@secure-home/web` (`InteractiveHomeStatusSession` / `processReplLine`)
 *       -> `HomeStatusAgent` (`@secure-home/agent-home-status`, R0 v1.0.0)
 *       -> `@secure-home/agent-sdk` (`FetchAgentSdkTransport` over REAL `fetch`)
 *   Loopback TCP HTTP:
 *       -> `GET http://127.0.0.1:<port>/v1/garage/doors/{doorId}/state`
 *   OS Process B (Control Plane):
 *     `#35` NestJS/Fastify governed control plane (`startGovernedControlPlane`)
 *       -> `#32` `VerifiedIdentityBoundary` + ephemeral Ed25519 `SyntheticTokenIssuer`
 *       -> `#33` `OpenFgaReferenceAuthorizationAdapter` (`household-model.fga` v1.0.0)
 *       -> `#30` `HouseholdTopology` (canonical IDs only)
 *       -> `#29`/`#31` `ReadOnlyHomeAssistantClient` + `FakeHomeAssistantServer`
 *          + `CountingGarageDoorSubstrateReader` + `GarageDoorStateService`
 *       -> `#34` `BufferedHouseholdAuditSink` + `HouseholdAuditTrace`
 */
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { createInterface, type Interface } from 'node:readline'
import { Writable } from 'node:stream'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  computeExecutionProfileDigest,
  createHomeStatusAgent,
  HOME_STATUS_OFFLINE_PLACEHOLDER_IMAGE_DIGEST,
  HOME_STATUS_PRINCIPAL_SUB,
  HOME_STATUS_PROFILE_NAME,
  HOME_STATUS_PROFILE_VERSION,
  HOME_STATUS_REQUIRED_TOOL,
  loadHomeStatusExecutionProfile,
  type HomeStatusAgentResult,
  type HomeStatusDoorCatalogEntry,
  type HomeStatusRunEvidence,
  type TrustedAgentRunContext,
} from '@secure-home/agent-home-status'
import {
  createFetchAgentSdkTransport,
  createHouseholdAgentSdk,
  GARAGE_DOOR_STATE_TOOL_DECLARATION,
  type FetchLike,
} from '@secure-home/agent-sdk'
import { type ExecutionProfileT, type ProblemDetailsT } from '@secure-home/contracts'
import { type HouseholdAuditEventT } from '@secure-home/events'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'

import {
  fgaAreaRef,
  fgaCapabilityClassRef,
  fgaDeviceRef,
  type FgaRelationshipTuple,
} from '../authorization/index.js'
import { FakeHomeAssistantServer } from '../home-assistant/fake-server.js'
import {
  HA_READONLY_ADAPTER_DEPENDENCY,
  HomeAssistantCredentialBox,
  READ_ONLY_HA_COMMAND_TYPES,
  ReadOnlyHomeAssistantClient,
  type HaConnectionState,
  type HaEntityState,
  type HaStateChangeNotification,
} from '../home-assistant/index.js'
import { createSyntheticTokenIssuer, type SyntheticTokenIssuer } from '../identity/test-issuer.js'
import { PUBLIC_RESOURCE_NOT_FOUND_DETAIL, type HouseholdTopology } from '../topology/index.js'
import { type RunningGovernedControlPlane, startGovernedControlPlane } from './garage-api.module.js'
import {
  createGovernedDemoAuthorizationTuples,
  createGovernedDemoTopology,
} from './garage-http-demo.js'
import { CountingGarageDoorSubstrateReader } from './tokens.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../../..')
const WEB_DIST_ENTRY = resolve(REPO_ROOT, 'apps/web/dist/index.js')

const READ_ONLY_HA_COMMAND_SET: ReadonlySet<string> = new Set(READ_ONLY_HA_COMMAND_TYPES)
const OBSERVED_RUNTIME_HA_ALLOWLIST: ReadonlySet<string> = new Set([
  'auth',
  'subscribe_events',
  'get_states',
  'ping',
])
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', '::1', '[::1]', 'localhost'])

const RAW_SUBSTRATE_SENTINELS: readonly string[] = Object.freeze([
  'cover.main_garage_door',
  'binary_sensor.main_garage_door_contact',
  'cover.left_garage_door',
  'binary_sensor.left_garage_door_contact',
  'cover.right_garage_door',
  'binary_sensor.right_garage_door_contact',
  'cover.ambiguous_garage_a',
  'cover.ambiguous_garage_b',
  'binary_sensor.garage_door_contact',
  'lock.front_door',
  'camera.front_porch',
])

const AMBIGUOUS_CANDIDATE_SENTINELS: readonly string[] = Object.freeze([
  'cover.ambiguous_garage_a',
  'cover.ambiguous_garage_b',
  'entity:garage-ambiguous-cover-a',
  'entity:garage-ambiguous-cover-b',
])

interface WebScenarioSnapshot {
  readonly scenarioId: string
  readonly title: string
  readonly description: string
  readonly delegatedActorSub: TrustedAgentRunContext['delegatedActorSub']
  readonly sessionMode:
    'delegated_homeowner' | 'delegated_unauthorized_neighbor' | 'autonomous_undelegated_agent'
  readonly doors: readonly HomeStatusDoorCatalogEntry[]
}

interface WebTurnWarning {
  readonly code: string
  readonly message: string
  readonly dependency?: string
}

interface WebTurnRecord {
  readonly turnNumber: number
  readonly agentId: string
  readonly scenarioId: string
  readonly sessionMode: WebScenarioSnapshot['sessionMode']
  readonly question: string
  readonly outcomeKind: HomeStatusAgentResult['kind']
  readonly confirmedClosed: boolean
  readonly message: string
  readonly warnings: readonly WebTurnWarning[]
  readonly evidence: HomeStatusRunEvidence
  readonly resolvedDoor?: {
    readonly doorId: HomeStatusDoorCatalogEntry['doorId']
    readonly displayName: string
  }
  readonly result: HomeStatusAgentResult
}

interface WebReplLineOutcome {
  readonly kind: string
  readonly lines: readonly string[]
  readonly shouldExit: boolean
  readonly turn?: WebTurnRecord
}

interface ObservedHttpExchange {
  readonly method: string
  readonly url: string
  readonly hostname: string
  readonly status: number
  readonly bodyText: string
}

interface WebClientBridgeReply {
  readonly id?: string
  readonly ok: boolean
  readonly error?: string
  readonly outcome?: WebReplLineOutcome
  readonly exchanges?: readonly ObservedHttpExchange[]
  readonly blockedExternalUrls?: readonly string[]
  readonly probeBlocked?: boolean
  readonly probeError?: string
}

/**
 * Isolated Node child-process driver executing the REAL built `@secure-home/web`
 * bundle (`InteractiveHomeStatusSession` + `processReplLine`) against the real
 * `#35` loopback HTTP control plane while wrapping `globalThis.fetch` with a
 * strict loopback-only WAN-down firewall & exchange observer.
 *
 * Keeping `@secure-home/web` in a separate OS process preserves ADR-0012 Layer
 * 99 isolation (zero cross-member or non-literal source imports in
 * `@secure-home/control-plane`) and mechanically guarantees every household
 * question traverses real loopback TCP sockets.
 */
function buildWebClientBridgeSource(webModuleUrl: string): string {
  return [
    'import { createInterface } from "node:readline";',
    `import { createInteractiveHomeStatusSession, processReplLine } from ${JSON.stringify(webModuleUrl)};`,
    'const LOOPBACK = new Set(["127.0.0.1", "::1", "[::1]", "localhost"]);',
    'const originalFetch = globalThis.fetch.bind(globalThis);',
    'const exchanges = [];',
    'const blockedExternalUrls = [];',
    'globalThis.fetch = async (input, init) => {',
    '  const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;',
    '  const parsed = new URL(rawUrl);',
    '  const hostname = parsed.hostname.toLowerCase();',
    '  if (!LOOPBACK.has(hostname)) {',
    '    blockedExternalUrls.push(rawUrl);',
    '    throw new TypeError(`WAN_DOWN_EGRESS_BLOCKED: non-loopback host "${hostname}"`);',
    '  }',
    '  const res = await originalFetch(input, init);',
    '  const bodyText = await res.clone().text();',
    '  exchanges.push({ method: (init && init.method) || "GET", url: rawUrl, hostname, status: res.status, bodyText });',
    '  return res;',
    '};',
    'let session = undefined;',
    'let currentScenario = undefined;',
    'let activeCredential = "";',
    'const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });',
    'const send = (obj) => process.stdout.write(`${JSON.stringify(obj)}\\n`);',
    'for await (const line of rl) {',
    '  const trimmed = line.trim();',
    '  if (!trimmed) continue;',
    '  let req;',
    '  try { req = JSON.parse(trimmed); } catch { send({ ok: false, error: "bad_json" }); continue; }',
    '  const id = req.id;',
    '  try {',
    '    if (req.cmd === "init") {',
    '      currentScenario = req.scenario;',
    '      activeCredential = req.credential;',
    '      const scenarioController = {',
    '        listScenarios: () => [{ id: currentScenario.scenarioId, title: currentScenario.title, description: currentScenario.description, primary: true, aliases: [] }],',
    '        getCurrentScenario: () => currentScenario,',
    '        selectScenario: async (scenarioId) => { currentScenario = { ...currentScenario, scenarioId }; return currentScenario; },',
    '      };',
    '      session = createInteractiveHomeStatusSession({',
    '        baseUrl: req.baseUrl,',
    '        tokenProvider: () => activeCredential,',
    '        scenarioController,',
    '        idGenerator: (kind, seq) => `${kind}-qual-${String(seq).padStart(4, "0")}`,',
    '      });',
    '      send({ id, ok: true });',
    '    } else if (req.cmd === "set_state") {',
    '      if (req.scenario) currentScenario = { ...currentScenario, ...req.scenario };',
    '      if (typeof req.credential === "string") activeCredential = req.credential;',
    '      send({ id, ok: true });',
    '    } else if (req.cmd === "reset_observer") {',
    '      exchanges.length = 0;',
    '      blockedExternalUrls.length = 0;',
    '      send({ id, ok: true });',
    '    } else if (req.cmd === "repl") {',
    '      const beforeExchanges = exchanges.length;',
    '      const beforeBlocked = blockedExternalUrls.length;',
    '      const outcome = await processReplLine(session, req.line);',
    '      send({',
    '        id,',
    '        ok: true,',
    '        outcome,',
    '        exchanges: exchanges.slice(beforeExchanges),',
    '        blockedExternalUrls: blockedExternalUrls.slice(beforeBlocked),',
    '      });',
    '    } else if (req.cmd === "probe_external_fetch") {',
    '      try {',
    '        await globalThis.fetch(req.url);',
    '        send({ id, ok: true, probeBlocked: false, blockedExternalUrls: [...blockedExternalUrls] });',
    '      } catch (err) {',
    '        send({ id, ok: true, probeBlocked: true, probeError: String(err instanceof Error ? err.message : err), blockedExternalUrls: [...blockedExternalUrls] });',
    '      }',
    '    } else if (req.cmd === "get_observer") {',
    '      send({ id, ok: true, exchanges: [...exchanges], blockedExternalUrls: [...blockedExternalUrls] });',
    '    } else if (req.cmd === "close") {',
    '      send({ id, ok: true });',
    '      rl.close();',
    '      break;',
    '    } else {',
    '      send({ id, ok: false, error: `unknown_cmd:${String(req.cmd)}` });',
    '    }',
    '  } catch (err) {',
    '    send({ id, ok: false, error: err instanceof Error ? err.message : String(err) });',
    '  }',
    '}',
  ].join('\n')
}

interface WebClientSessionHandle {
  repl(line: string): Promise<{
    readonly outcome: WebReplLineOutcome
    readonly exchanges: readonly ObservedHttpExchange[]
    readonly blockedExternalUrls: readonly string[]
  }>
  ask(question: string): Promise<{
    readonly outcome: WebReplLineOutcome
    readonly turn: WebTurnRecord
    readonly exchanges: readonly ObservedHttpExchange[]
    readonly blockedExternalUrls: readonly string[]
  }>
  setState(next: {
    readonly scenario?: Partial<WebScenarioSnapshot>
    readonly credential?: string
  }): Promise<void>
  resetObserver(): Promise<void>
  probeExternalFetch(url: string): Promise<{
    readonly blocked: boolean
    readonly error?: string
    readonly blockedExternalUrls: readonly string[]
  }>
  getObserverTotals(): Promise<{
    readonly exchanges: readonly ObservedHttpExchange[]
    readonly blockedExternalUrls: readonly string[]
  }>
  close(): Promise<void>
}

async function spawnWebClientSession(options: {
  readonly baseUrl: string
  readonly scenario: WebScenarioSnapshot
  readonly credential: string
}): Promise<WebClientSessionHandle> {
  const webUrl = pathToFileURL(WEB_DIST_ENTRY).href
  const script = buildWebClientBridgeSource(webUrl)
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

  const rl: Interface = createInterface({
    input: child.stdout,
    crlfDelay: Infinity,
  })

  const pending = new Map<
    string,
    {
      readonly resolve: (reply: WebClientBridgeReply) => void
      readonly reject: (err: Error) => void
    }
  >()
  let seq = 0

  rl.on('line', (rawLine: string) => {
    const trimmed = rawLine.trim()
    if (trimmed.length === 0) return
    const reply = JSON.parse(trimmed) as WebClientBridgeReply
    if (reply.id !== undefined) {
      const waiter = pending.get(reply.id)
      if (waiter !== undefined) {
        pending.delete(reply.id)
        if (reply.ok) {
          waiter.resolve(reply)
        } else {
          waiter.reject(new Error(reply.error ?? 'Web client bridge command failed'))
        }
      }
    }
  })

  const exitPromise = new Promise<void>((resolveExit) => {
    child.once('exit', () => {
      for (const waiter of pending.values()) {
        waiter.reject(new Error(`Web client bridge exited unexpectedly: ${stderrChunks.join('')}`))
      }
      pending.clear()
      resolveExit()
    })
  })

  const send = (
    cmd: string,
    payload: Record<string, unknown> = {},
  ): Promise<WebClientBridgeReply> => {
    seq += 1
    const id = String(seq)
    return new Promise<WebClientBridgeReply>((resolveCmd, rejectCmd) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        rejectCmd(new Error(`Web client bridge command "${cmd}" timed out`))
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

  await send('init', {
    baseUrl: options.baseUrl,
    scenario: options.scenario,
    credential: options.credential,
  })

  let closed = false
  const close = async (): Promise<void> => {
    if (closed) return
    closed = true
    try {
      if (child.exitCode === null && child.signalCode === null && child.stdin.writable) {
        await send('close').catch(() => undefined)
        child.stdin.end()
      }
    } finally {
      const killTimer = setTimeout(() => {
        if (child.exitCode === null) {
          child.kill('SIGKILL')
        }
      }, 2_000)
      await exitPromise
      clearTimeout(killTimer)
      rl.close()
    }
  }

  const repl = async (line: string) => {
    const reply = await send('repl', { line })
    if (reply.outcome === undefined) {
      throw new Error(`Missing REPL outcome for line "${line}"`)
    }
    return Object.freeze({
      outcome: reply.outcome,
      exchanges: reply.exchanges ?? [],
      blockedExternalUrls: reply.blockedExternalUrls ?? [],
    })
  }

  return {
    repl,
    ask: async (question: string) => {
      const result = await repl(question)
      expect(result.outcome.kind).toBe('answer')
      expect(result.outcome.turn).toBeDefined()
      if (result.outcome.turn === undefined) {
        throw new Error(`Expected REPL answer turn for "${question}"`)
      }
      return Object.freeze({
        outcome: result.outcome,
        turn: result.outcome.turn,
        exchanges: result.exchanges,
        blockedExternalUrls: result.blockedExternalUrls,
      })
    },
    setState: async (next) => {
      await send('set_state', {
        ...(next.scenario !== undefined ? { scenario: next.scenario } : {}),
        ...(next.credential !== undefined ? { credential: next.credential } : {}),
      })
    },
    resetObserver: async () => {
      await send('reset_observer')
    },
    probeExternalFetch: async (url: string) => {
      const reply = await send('probe_external_fetch', { url })
      return Object.freeze({
        blocked: reply.probeBlocked === true,
        ...(reply.probeError !== undefined ? { error: reply.probeError } : {}),
        blockedExternalUrls: reply.blockedExternalUrls ?? [],
      })
    },
    getObserverTotals: async () => {
      const reply = await send('get_observer')
      return Object.freeze({
        exchanges: reply.exchanges ?? [],
        blockedExternalUrls: reply.blockedExternalUrls ?? [],
      })
    },
    close,
  }
}

beforeAll(() => {
  if (!existsSync(WEB_DIST_ENTRY)) {
    execFileSync('pnpm', ['--filter', '@secure-home/web...', 'run', 'build'], {
      cwd: REPO_ROOT,
      stdio: 'pipe',
    })
  }
})

interface LogCapture {
  readonly stream: Writable
  raw(): string
}

function createLogCapture(): LogCapture {
  let buffer = ''
  const stream = new Writable({
    write(chunk: unknown, _encoding: BufferEncoding, callback: (error?: Error | null) => void) {
      buffer +=
        typeof chunk === 'string'
          ? chunk
          : Buffer.isBuffer(chunk)
            ? chunk.toString('utf8')
            : String(chunk)
      callback()
    },
  })
  return {
    stream,
    raw: () => buffer,
  }
}

interface LoopbackHttpObserver {
  readonly fetchImpl: FetchLike
  getRequestCount(): number
  getExchanges(): readonly ObservedHttpExchange[]
  getBlockedExternalUrls(): readonly string[]
  reset(): void
}

function isLoopbackUrl(rawUrl: string): { readonly loopback: boolean; readonly hostname: string } {
  const parsed = new URL(rawUrl)
  const hostname = parsed.hostname.toLowerCase()
  return {
    loopback: LOOPBACK_HOSTS.has(hostname),
    hostname,
  }
}

/**
 * Wraps real `globalThis.fetch` (never mocks HTTP) for direct HTTP boundary
 * and profile-denial proofs so any non-loopback host fails closed.
 */
function createLoopbackEnforcingHttpObserver(
  baseFetch: FetchLike = (input: string, init?: RequestInit): Promise<Response> =>
    globalThis.fetch(input, init),
): LoopbackHttpObserver {
  const exchanges: ObservedHttpExchange[] = []
  const blockedExternalUrls: string[] = []

  const fetchImpl: FetchLike = async (input: string, init?: RequestInit): Promise<Response> => {
    const check = isLoopbackUrl(input)
    if (!check.loopback) {
      blockedExternalUrls.push(input)
      throw new TypeError(`WAN_DOWN_EGRESS_BLOCKED: non-loopback host "${check.hostname}"`)
    }
    const response = await baseFetch(input, init)
    const cloned = response.clone()
    const bodyText = await cloned.text()
    exchanges.push(
      Object.freeze({
        method: init?.method ?? 'GET',
        url: input,
        hostname: check.hostname,
        status: response.status,
        bodyText,
      }),
    )
    return response
  }

  return {
    fetchImpl,
    getRequestCount: () => exchanges.length,
    getExchanges: () => Object.freeze([...exchanges]),
    getBlockedExternalUrls: () => Object.freeze([...blockedExternalUrls]),
    reset: () => {
      exchanges.length = 0
      blockedExternalUrls.length = 0
    },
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
  timeoutMs = 5_000,
): Promise<void> {
  if (client.getHealth().state === target) {
    return Promise.resolve()
  }
  return new Promise<void>((resolvePromise, rejectPromise) => {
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

function waitForStateNotification(
  client: ReadOnlyHomeAssistantClient,
  predicate: (event: HaStateChangeNotification) => boolean,
  timeoutMs = 5_000,
): Promise<HaStateChangeNotification> {
  return new Promise<HaStateChangeNotification>((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => {
      unsubscribe()
      rejectPromise(new Error('Timed out waiting for HA state_changed notification'))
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
  server: FakeHomeAssistantServer,
  client: ReadOnlyHomeAssistantClient,
  entityId: string,
  nextState: HaEntityState | null,
  timeFiredIso: string,
): Promise<void> {
  const waiter = waitForStateNotification(
    client,
    (event) =>
      event.entityId === entityId &&
      (nextState === null
        ? event.current === undefined
        : event.current?.state.state === nextState.state &&
          event.current.observedAt === nextState.last_updated),
  )
  server.pushStateChange(entityId, nextState, timeFiredIso)
  await waiter
}

function buildDoorCatalogFromTopology(
  topology: HouseholdTopology,
  doorIds: readonly string[],
): readonly HomeStatusDoorCatalogEntry[] {
  return Object.freeze(
    doorIds.map((doorId) => {
      const device = topology.devices.find((d) => d.id === doorId)
      if (device === undefined) {
        throw new Error(`Missing demo topology device "${doorId}"`)
      }
      return Object.freeze({
        doorId: device.id,
        displayName: device.name,
        aliases: Object.freeze([...device.aliases]),
        canonicalEntityIds: Object.freeze([...(device.entity_ids ?? [])]),
      })
    }),
  )
}

function assertCausalAuditChain(
  events: readonly HouseholdAuditEventT[],
  expectedCorrelationId: string,
  expectedTypes: readonly string[],
): void {
  expect(events.map((e) => e.event_type)).toEqual(expectedTypes)
  for (let i = 0; i < events.length; i += 1) {
    const current = events[i]
    expect(current).toBeDefined()
    expect(current?.correlation_id).toBe(expectedCorrelationId)
    if (i > 0) {
      expect(current?.causation_id).toBe(events[i - 1]?.event_id)
    }
  }
}

function assertNoLeaksInText(
  text: string,
  secrets: readonly string[],
  extraSentinels: readonly string[] = [],
): void {
  for (const sentinel of [...RAW_SUBSTRATE_SENTINELS, ...extraSentinels]) {
    expect(text, `must not leak raw HA/substrate sentinel "${sentinel}"`).not.toContain(sentinel)
  }
  for (const secret of secrets) {
    expect(text, 'must not leak credential or secret material').not.toContain(secret)
  }
  expect(text).not.toMatch(/\bBearer\s+(?!\[REDACTED\])[A-Za-z0-9._~+/=-]{8,}/)
  expect(text).not.toMatch(/eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{10,}/)
  expect(text).not.toContain('parent_home')
  expect(text).not.toContain('delegated_to')
}

function assertNoHouseholdStateInBody(bodyText: string): void {
  expect(bodyText).not.toContain('"position"')
  expect(bodyText).not.toContain('"closed"')
  expect(bodyText).not.toContain('"known"')
  expect(bodyText).not.toContain('entity:garage-main')
  expect(bodyText).not.toContain('entity:garage-left')
  expect(bodyText).not.toContain('entity:garage-right')
}

function assertReadOnlyHaCommandsOnly(haServer: FakeHomeAssistantServer): void {
  const received = haServer.getReceivedCommandTypes()
  expect(received.length).toBeGreaterThan(0)
  for (const cmd of received) {
    expect(READ_ONLY_HA_COMMAND_SET.has(cmd), `non-read-only HA command "${cmd}"`).toBe(true)
    expect(
      OBSERVED_RUNTIME_HA_ALLOWLIST.has(cmd),
      `unexpected HA command outside runtime read-only allowlist: "${cmd}"`,
    ).toBe(true)
  }
  expect(received).not.toContain('call_service')
  expect(received).not.toContain('fire_event')
  expect(received).not.toContain('execute_script')
  expect(received).toContain('auth')
  expect(received).toContain('subscribe_events')
  expect(received).toContain('get_states')
}

interface QualificationHarness {
  readonly topology: HouseholdTopology
  readonly haServer: FakeHomeAssistantServer
  readonly haClient: ReadOnlyHomeAssistantClient
  readonly reader: CountingGarageDoorSubstrateReader
  readonly issuer: SyntheticTokenIssuer
  readonly controlPlane: RunningGovernedControlPlane
  readonly logCapture: LogCapture
  readonly httpObserver: LoopbackHttpObserver
  readonly profile: ExecutionProfileT
  readonly profileDigest: string
  readonly credentials: {
    readonly delegatedForHomeowner: string
    readonly delegatedForNeighbor: string
    readonly autonomousAgent: string
    readonly expiredDelegatedAgent: string
  }
  readonly allSecrets: readonly string[]
  setNow(iso: string): void
  openWebSession(options?: {
    readonly doors?: readonly HomeStatusDoorCatalogEntry[]
    readonly credential?: string
    readonly delegatedActorSub?: TrustedAgentRunContext['delegatedActorSub']
    readonly sessionMode?: WebScenarioSnapshot['sessionMode']
    readonly scenarioId?: string
  }): Promise<WebClientSessionHandle>
  close(): Promise<void>
}

const activeHarnesses: QualificationHarness[] = []

afterEach(async () => {
  while (activeHarnesses.length > 0) {
    const h = activeHarnesses.pop()
    if (h !== undefined) {
      assertReadOnlyHaCommandsOnly(h.haServer)
      expect(h.httpObserver.getBlockedExternalUrls()).toEqual([])
      for (const exchange of h.httpObserver.getExchanges()) {
        expect(LOOPBACK_HOSTS.has(exchange.hostname)).toBe(true)
      }
      await h.close()
    }
  }
})

async function startQualificationHarness(
  options: {
    readonly initialNowIso?: string
    readonly bufferCapacity?: number
    readonly extraTuples?: readonly FgaRelationshipTuple[]
  } = {},
): Promise<QualificationHarness> {
  const haAuth = `qual-ha-${randomBytes(16).toString('hex')}`
  const initialTs = '2026-08-06T12:00:00.000Z'
  let currentTimeMs = Date.parse(options.initialNowIso ?? '2026-08-06T12:00:10.000Z')
  const now = (): Date => new Date(currentTimeMs)
  const setNow = (iso: string): void => {
    currentTimeMs = Date.parse(iso)
  }

  const haServer = new FakeHomeAssistantServer({
    acceptedTokens: [haAuth],
    haVersion: '2026.8.0-offline-qualification',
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
      makeHaState('cover.ambiguous_garage_a', 'closed', initialTs, {
        device_class: 'garage',
        current_position: 0,
      }),
      makeHaState('cover.ambiguous_garage_b', 'closed', initialTs, {
        device_class: 'garage',
        current_position: 0,
      }),
    ],
  })

  const { url: haUrl } = await haServer.start()
  const haClient = new ReadOnlyHomeAssistantClient({
    config: {
      url: haUrl,
      credential: new HomeAssistantCredentialBox(haAuth),
      maxAgeSeconds: 60,
      maxFutureSkewSeconds: 5,
      autoReconnect: true,
      reconnectBaseDelayMs: 25,
      reconnectMaxDelayMs: 50,
      heartbeatIntervalMs: 30_000,
      heartbeatTimeoutMs: 5_000,
    },
    now,
  })
  await haClient.connect()

  const topology = createGovernedDemoTopology()
  const reader = new CountingGarageDoorSubstrateReader(haClient)
  const issuer = createSyntheticTokenIssuer({
    algorithm: 'EdDSA',
    now,
    defaultTtlSeconds: 28_800,
  })
  const logCapture = createLogCapture()
  const httpObserver = createLoopbackEnforcingHttpObserver()

  const credentials = Object.freeze({
    delegatedForHomeowner: issuer.issueDelegatedAgentToken({
      sub: HOME_STATUS_PRINCIPAL_SUB,
      actorSub: 'user:homeowner',
      ttlSeconds: 28_800,
    }),
    delegatedForNeighbor: issuer.issueDelegatedAgentToken({
      sub: HOME_STATUS_PRINCIPAL_SUB,
      actorSub: 'user:neighbor',
      ttlSeconds: 28_800,
    }),
    autonomousAgent: issuer.issueAutonomousAgentToken({
      sub: HOME_STATUS_PRINCIPAL_SUB,
      ttlSeconds: 28_800,
    }),
    expiredDelegatedAgent: issuer.issueDelegatedAgentToken({
      sub: HOME_STATUS_PRINCIPAL_SUB,
      actorSub: 'user:homeowner',
      ttlSeconds: -120,
    }),
  })

  const tuples = [
    ...createGovernedDemoAuthorizationTuples(),
    ...(options.extraTuples ?? []),
  ] as const

  const controlPlane = await startGovernedControlPlane({
    logDestination: logCapture.stream,
    identity: {
      verifier: issuer.verifierConfig,
      normalization: issuer.defaultNormalizationPolicy,
    },
    topology,
    reader,
    authorization: {
      kind: 'openfga_reference',
      tuples,
    },
    audit: {
      ...(options.bufferCapacity !== undefined ? { bufferCapacity: options.bufferCapacity } : {}),
    },
    clock: now,
  })

  const profile = loadHomeStatusExecutionProfile()
  const profileDigest = computeExecutionProfileDigest(profile)
  const defaultSingleDoor = buildDoorCatalogFromTopology(topology, ['door:garage-main'])
  const spawnedClients: WebClientSessionHandle[] = []

  const harness: QualificationHarness = {
    topology,
    haServer,
    haClient,
    reader,
    issuer,
    controlPlane,
    logCapture,
    httpObserver,
    profile,
    profileDigest,
    credentials,
    allSecrets: Object.freeze([haAuth, ...Object.values(credentials)]),
    setNow,
    openWebSession: async (sessionOpts = {}) => {
      const scenario: WebScenarioSnapshot = Object.freeze({
        scenarioId: sessionOpts.scenarioId ?? 'closed',
        title: 'Qualification scenario',
        description: 'Offline qualification scenario fixture.',
        delegatedActorSub: sessionOpts.delegatedActorSub ?? 'user:homeowner',
        sessionMode: sessionOpts.sessionMode ?? 'delegated_homeowner',
        doors: sessionOpts.doors ?? defaultSingleDoor,
      })
      const client = await spawnWebClientSession({
        baseUrl: controlPlane.url,
        scenario,
        credential: sessionOpts.credential ?? credentials.delegatedForHomeowner,
      })
      spawnedClients.push(client)
      return client
    },
    close: async () => {
      while (spawnedClients.length > 0) {
        const client = spawnedClients.pop()
        if (client !== undefined) {
          const totals = await client.getObserverTotals().catch(() => undefined)
          if (totals !== undefined) {
            expect(totals.blockedExternalUrls).toEqual([])
            for (const exchange of totals.exchanges) {
              expect(LOOPBACK_HOSTS.has(exchange.hostname)).toBe(true)
            }
          }
          await client.close()
        }
      }
      await controlPlane.close('offline_qualification_cleanup')
      await haClient.close()
      await haServer.stop()
    },
  }
  activeHarnesses.push(harness)
  return harness
}

interface ExpectedAuthorizedAuditJoin {
  readonly turn: WebTurnRecord
  readonly harness: QualificationHarness
  readonly expectedOutcomeKind: HomeStatusAgentResult['kind']
  readonly expectedConfirmedClosed: boolean
  readonly expectedResourceId: string
  readonly expectedCanonicalEntities: readonly string[]
  readonly expectedStateOutcome: 'known' | 'unknown' | 'unavailable' | 'ambiguous'
  readonly expectedFreshnessStatus?: 'fresh' | 'stale'
  readonly expectedUnavailableDependency?: string
  readonly expectedActorSub?: string
}

/**
 * Verifies the complete end-to-end audit join across `@secure-home/web` turn
 * evidence and `#34` control-plane audit events for every authorized read.
 */
async function assertAuthorizedVerticalSliceAuditJoin(
  spec: ExpectedAuthorizedAuditJoin,
): Promise<readonly HouseholdAuditEventT[]> {
  const { turn, harness } = spec
  const expectedActor = spec.expectedActorSub ?? 'user:homeowner'

  expect(turn.outcomeKind).toBe(spec.expectedOutcomeKind)
  expect(turn.confirmedClosed).toBe(spec.expectedConfirmedClosed)
  expect(turn.evidence.outcomeKind).toBe(spec.expectedOutcomeKind)
  expect(turn.evidence.runId).toMatch(/^run-qual-\d{4}$/)
  expect(turn.evidence.profileName).toBe(HOME_STATUS_PROFILE_NAME)
  expect(turn.evidence.profileVersion).toBe(HOME_STATUS_PROFILE_VERSION)
  expect(turn.evidence.profileDigest).toBe(harness.profileDigest)
  expect(turn.evidence.principalSub).toBe(HOME_STATUS_PRINCIPAL_SUB)
  expect(turn.evidence.delegatedActorSub).toBe(expectedActor)
  expect(turn.evidence.authorizedResourceId).toBe(spec.expectedResourceId)
  expect(turn.evidence.canonicalSourceEntityIds).toEqual(spec.expectedCanonicalEntities)

  const events = await harness.controlPlane.auditSink.queryByCorrelationId(
    turn.evidence.correlationId,
  )
  assertCausalAuditChain(events, turn.evidence.correlationId, [
    'household.authn.succeeded',
    'household.authz.decided',
    'household.state.read',
  ])

  const authnEvent = events[0]
  const authzEvent = events[1]
  const stateReadEvent = events[2]

  for (const event of events) {
    expect(event.principal).toEqual({
      sub: HOME_STATUS_PRINCIPAL_SUB,
      principal_type: 'agent',
      acting: { kind: 'delegated', sub: expectedActor },
    })
  }

  expect(authnEvent?.event_type).toBe('household.authn.succeeded')
  expect(authzEvent?.event_type).toBe('household.authz.decided')
  expect(stateReadEvent?.event_type).toBe('household.state.read')

  if (
    authzEvent?.event_type === 'household.authz.decided' &&
    stateReadEvent?.event_type === 'household.state.read'
  ) {
    expect(authzEvent.outcome).toBe('permitted')
    expect(authzEvent.decision_id.length).toBeGreaterThan(0)
    expect(stateReadEvent.decision_id).toBe(authzEvent.decision_id)
    expect(stateReadEvent.resource.id).toBe(spec.expectedResourceId)
    expect(stateReadEvent.operation_id).toBe(GARAGE_DOOR_STATE_TOOL_DECLARATION.operationId)
    expect(stateReadEvent.state_outcome).toBe(spec.expectedStateOutcome)
    if (spec.expectedFreshnessStatus !== undefined) {
      expect(stateReadEvent.freshness_status).toBe(spec.expectedFreshnessStatus)
    }
    if (spec.expectedUnavailableDependency !== undefined) {
      expect(stateReadEvent.unavailable_dependency).toBe(spec.expectedUnavailableDependency)
    }
    expect(turn.evidence.causationId).toBe(stateReadEvent.event_id)
  }

  return events
}

describe('Issue #39 — Offline Vertical-Slice Qualification (Tier 1 Offline Gate)', () => {
  it('verifies deterministic R0 v1.0.0 execution profile invariants (zero model fallback, zero egress, offline placeholder digest)', () => {
    const profile = loadHomeStatusExecutionProfile()
    const digest = computeExecutionProfileDigest(profile)

    expect(profile.identity.name).toBe(HOME_STATUS_PROFILE_NAME)
    expect(profile.identity.version).toBe(HOME_STATUS_PROFILE_VERSION)
    expect(profile.execution.routing_class).toBe('R0')
    expect(profile.execution.model_route).toBe('none')
    expect(profile.execution.fallback).toBe('refuse')
    expect(profile.capability.tools).toEqual([HOME_STATUS_REQUIRED_TOOL])
    expect(profile.capability.mounts).toEqual([])
    expect(profile.capability.network.default).toBe('deny')
    expect(profile.capability.network.granted_destinations).toEqual([])
    expect(profile.capability.credentials).toEqual([])
    expect(profile.principal.sub).toBe(HOME_STATUS_PRINCIPAL_SUB)
    expect(profile.principal.actor_required).toBe(true)
    expect(profile.runtime.image_digest).toBe(HOME_STATUS_OFFLINE_PLACEHOLDER_IMAGE_DIGEST)
    expect(digest).toMatch(/^sha256:[0-9a-f]{64}$/)
  })

  it('qualifies all 5 physical garage-door states (closed, open, opening, closing, stopped/partial) through @secure-home/web -> real loopback HTTP with full audit joins', async () => {
    const h = await startQualificationHarness()
    const web = await h.openWebSession()

    expect((await web.repl('/agent home-status')).outcome.kind).toBe('agent_selected')

    // 1. closed (fresh_closed, confirmedClosed === true)
    h.reader.reset()
    const closedTurn = await web.ask('Is my garage closed?')
    expect(closedTurn.exchanges).toHaveLength(1)
    expect(closedTurn.exchanges[0]?.status).toBe(200)
    expect(h.reader.getMetrics().readGarageDoorStateCalls).toBe(1)
    expect(closedTurn.turn.warnings).toEqual([])
    expect(closedTurn.turn.message).toContain('Yes, the Main Garage Door is closed')
    await assertAuthorizedVerticalSliceAuditJoin({
      turn: closedTurn.turn,
      harness: h,
      expectedOutcomeKind: 'fresh_closed',
      expectedConfirmedClosed: true,
      expectedResourceId: 'door:garage-main',
      expectedCanonicalEntities: ['entity:garage-main-cover', 'entity:garage-main-contact'],
      expectedStateOutcome: 'known',
      expectedFreshnessStatus: 'fresh',
    })
    assertNoLeaksInText(closedTurn.outcome.lines.join('\n'), h.allSecrets)

    // Verify /audit command surfaces sanitized join evidence with zero leaks
    const auditReply = await web.repl('/audit')
    expect(auditReply.outcome.kind).toBe('audit')
    const auditText = auditReply.outcome.lines.join('\n')
    expect(auditText).toContain(closedTurn.turn.evidence.runId)
    expect(auditText).toContain(h.profileDigest)
    expect(auditText).toContain('door:garage-main')
    assertNoLeaksInText(auditText, h.allSecrets)

    // 2. open (fresh_open, confirmedClosed === false)
    const tsOpen = '2026-08-06T12:00:20.000Z'
    h.setNow(tsOpen)
    await pushAndWait(
      h.haServer,
      h.haClient,
      'cover.main_garage_door',
      makeHaState('cover.main_garage_door', 'open', tsOpen, {
        device_class: 'garage',
        current_position: 100,
      }),
      tsOpen,
    )
    await pushAndWait(
      h.haServer,
      h.haClient,
      'binary_sensor.main_garage_door_contact',
      makeHaState('binary_sensor.main_garage_door_contact', 'on', tsOpen, {
        device_class: 'garage_door',
      }),
      tsOpen,
    )
    const openTurn = await web.ask('Is my garage closed?')
    expect(openTurn.exchanges).toHaveLength(1)
    expect(openTurn.turn.message).toContain('No, the Main Garage Door is open')
    await assertAuthorizedVerticalSliceAuditJoin({
      turn: openTurn.turn,
      harness: h,
      expectedOutcomeKind: 'fresh_open',
      expectedConfirmedClosed: false,
      expectedResourceId: 'door:garage-main',
      expectedCanonicalEntities: ['entity:garage-main-cover', 'entity:garage-main-contact'],
      expectedStateOutcome: 'known',
      expectedFreshnessStatus: 'fresh',
    })
    assertNoLeaksInText(openTurn.outcome.lines.join('\n'), h.allSecrets)

    // 3. opening (opening, confirmedClosed === false)
    const tsOpening = '2026-08-06T12:00:30.000Z'
    h.setNow(tsOpening)
    await pushAndWait(
      h.haServer,
      h.haClient,
      'cover.main_garage_door',
      makeHaState('cover.main_garage_door', 'opening', tsOpening, {
        device_class: 'garage',
        current_position: 35,
      }),
      tsOpening,
    )
    const openingTurn = await web.ask('Is my garage closed?')
    expect(openingTurn.exchanges).toHaveLength(1)
    await assertAuthorizedVerticalSliceAuditJoin({
      turn: openingTurn.turn,
      harness: h,
      expectedOutcomeKind: 'opening',
      expectedConfirmedClosed: false,
      expectedResourceId: 'door:garage-main',
      expectedCanonicalEntities: ['entity:garage-main-cover', 'entity:garage-main-contact'],
      expectedStateOutcome: 'known',
      expectedFreshnessStatus: 'fresh',
    })
    assertNoLeaksInText(openingTurn.outcome.lines.join('\n'), h.allSecrets)

    // 4. closing (closing, confirmedClosed === false)
    const tsClosing = '2026-08-06T12:00:40.000Z'
    h.setNow(tsClosing)
    await pushAndWait(
      h.haServer,
      h.haClient,
      'cover.main_garage_door',
      makeHaState('cover.main_garage_door', 'closing', tsClosing, {
        device_class: 'garage',
        current_position: 40,
      }),
      tsClosing,
    )
    const closingTurn = await web.ask('Is my garage closed?')
    expect(closingTurn.exchanges).toHaveLength(1)
    expect(closingTurn.turn.message).toContain('not yet confirmed closed')
    await assertAuthorizedVerticalSliceAuditJoin({
      turn: closingTurn.turn,
      harness: h,
      expectedOutcomeKind: 'closing',
      expectedConfirmedClosed: false,
      expectedResourceId: 'door:garage-main',
      expectedCanonicalEntities: ['entity:garage-main-cover', 'entity:garage-main-contact'],
      expectedStateOutcome: 'known',
      expectedFreshnessStatus: 'fresh',
    })
    assertNoLeaksInText(closingTurn.outcome.lines.join('\n'), h.allSecrets)

    // 5. stopped/partial (stopped_or_partial, confirmedClosed === false)
    const tsPartial = '2026-08-06T12:00:50.000Z'
    h.setNow(tsPartial)
    await pushAndWait(
      h.haServer,
      h.haClient,
      'cover.main_garage_door',
      makeHaState('cover.main_garage_door', 'open', tsPartial, {
        device_class: 'garage',
        current_position: 45,
      }),
      tsPartial,
    )
    const partialTurn = await web.ask('What is the garage door status?')
    expect(partialTurn.exchanges).toHaveLength(1)
    await assertAuthorizedVerticalSliceAuditJoin({
      turn: partialTurn.turn,
      harness: h,
      expectedOutcomeKind: 'stopped_or_partial',
      expectedConfirmedClosed: false,
      expectedResourceId: 'door:garage-main',
      expectedCanonicalEntities: ['entity:garage-main-cover', 'entity:garage-main-contact'],
      expectedStateOutcome: 'known',
      expectedFreshnessStatus: 'fresh',
    })
    assertNoLeaksInText(partialTurn.outcome.lines.join('\n'), h.allSecrets)
    assertNoLeaksInText(h.logCapture.raw(), h.allSecrets)
  })

  it('qualifies all 4 degraded/uncertain sensor states (unknown, unavailable + reconnect recovery, stale 15m, contradictory) with confirmedClosed === false and zero model fallback', async () => {
    const h = await startQualificationHarness()
    const web = await h.openWebSession()
    expect((await web.repl('/agent home-status')).outcome.kind).toBe('agent_selected')

    // 1. unknown (missing companion contact sensor -> state.unknown)
    const tsUnknown = '2026-08-06T12:00:20.000Z'
    h.setNow(tsUnknown)
    await pushAndWait(
      h.haServer,
      h.haClient,
      'binary_sensor.main_garage_door_contact',
      null,
      tsUnknown,
    )
    const unknownTurn = await web.ask('Is my garage closed?')
    expect(unknownTurn.exchanges).toHaveLength(1)
    expect(unknownTurn.turn.warnings.map((w) => w.code)).toContain('state.unknown')
    await assertAuthorizedVerticalSliceAuditJoin({
      turn: unknownTurn.turn,
      harness: h,
      expectedOutcomeKind: 'unknown',
      expectedConfirmedClosed: false,
      expectedResourceId: 'door:garage-main',
      expectedCanonicalEntities: ['entity:garage-main-cover', 'entity:garage-main-contact'],
      expectedStateOutcome: 'unknown',
    })
    assertNoLeaksInText(unknownTurn.outcome.lines.join('\n'), h.allSecrets)

    // 2. unavailable (HA disconnected -> state.unavailable / dependency_unreachable)
    let releaseAuthHold: (() => void) | undefined
    h.haServer.setOnAuth(({ reply }) => {
      releaseAuthHold = reply
    })
    const waitReconnecting = waitForConnectionState(h.haClient, 'reconnecting')
    h.haServer.dropAllConnections()
    await waitReconnecting

    const unavailableTurn = await web.ask('Is my garage closed?')
    expect(unavailableTurn.exchanges).toHaveLength(1)
    expect(unavailableTurn.turn.warnings.map((w) => w.code)).toContain('state.unavailable')
    if (unavailableTurn.turn.result.kind === 'unavailable') {
      expect(unavailableTurn.turn.result.unavailableDependency).toBe(HA_READONLY_ADAPTER_DEPENDENCY)
    }
    await assertAuthorizedVerticalSliceAuditJoin({
      turn: unavailableTurn.turn,
      harness: h,
      expectedOutcomeKind: 'unavailable',
      expectedConfirmedClosed: false,
      expectedResourceId: 'door:garage-main',
      expectedCanonicalEntities: ['entity:garage-main-cover', 'entity:garage-main-contact'],
      expectedStateOutcome: 'unavailable',
      expectedUnavailableDependency: HA_READONLY_ADAPTER_DEPENDENCY,
    })
    assertNoLeaksInText(unavailableTurn.outcome.lines.join('\n'), h.allSecrets)

    // Clean reconnect recovery back to fresh_closed (confirmedClosed === true)
    const tsRecovered = '2026-08-06T12:00:40.000Z'
    h.setNow(tsRecovered)
    h.haServer.setStates([
      makeHaState('cover.main_garage_door', 'closed', tsRecovered, {
        device_class: 'garage',
        current_position: 0,
      }),
      makeHaState('binary_sensor.main_garage_door_contact', 'off', tsRecovered, {
        device_class: 'garage_door',
      }),
    ])
    h.haServer.setOnAuth(undefined)
    const waitConnected = waitForConnectionState(h.haClient, 'connected')
    releaseAuthHold?.()
    await waitConnected

    const recoveredTurn = await web.ask('Is my garage closed?')
    expect(recoveredTurn.turn.warnings).toEqual([])
    await assertAuthorizedVerticalSliceAuditJoin({
      turn: recoveredTurn.turn,
      harness: h,
      expectedOutcomeKind: 'fresh_closed',
      expectedConfirmedClosed: true,
      expectedResourceId: 'door:garage-main',
      expectedCanonicalEntities: ['entity:garage-main-cover', 'entity:garage-main-contact'],
      expectedStateOutcome: 'known',
      expectedFreshnessStatus: 'fresh',
    })

    // 3. stale (observed 15m ago -> freshness.stale, confirmedClosed === false)
    h.setNow('2026-08-06T12:15:40.000Z')
    const staleTurn = await web.ask('Is my garage closed?')
    expect(staleTurn.turn.warnings.map((w) => w.code)).toContain('freshness.stale')
    expect(staleTurn.turn.message).toContain(tsRecovered)
    await assertAuthorizedVerticalSliceAuditJoin({
      turn: staleTurn.turn,
      harness: h,
      expectedOutcomeKind: 'stale',
      expectedConfirmedClosed: false,
      expectedResourceId: 'door:garage-main',
      expectedCanonicalEntities: ['entity:garage-main-cover', 'entity:garage-main-contact'],
      expectedStateOutcome: 'known',
      expectedFreshnessStatus: 'stale',
    })
    assertNoLeaksInText(staleTurn.outcome.lines.join('\n'), h.allSecrets)

    // 4. contradictory (cover closed vs contact open -> state.ambiguous / conflicting_sources)
    const tsConflict = '2026-08-06T12:15:45.000Z'
    h.setNow(tsConflict)
    await pushAndWait(
      h.haServer,
      h.haClient,
      'cover.main_garage_door',
      makeHaState('cover.main_garage_door', 'closed', tsConflict, {
        device_class: 'garage',
        current_position: 0,
      }),
      tsConflict,
    )
    await pushAndWait(
      h.haServer,
      h.haClient,
      'binary_sensor.main_garage_door_contact',
      makeHaState('binary_sensor.main_garage_door_contact', 'on', tsConflict, {
        device_class: 'garage_door',
      }),
      tsConflict,
    )
    const conflictTurn = await web.ask('Is my garage closed?')
    expect(conflictTurn.turn.warnings.map((w) => w.code)).toContain('state.ambiguous')
    await assertAuthorizedVerticalSliceAuditJoin({
      turn: conflictTurn.turn,
      harness: h,
      expectedOutcomeKind: 'contradictory',
      expectedConfirmedClosed: false,
      expectedResourceId: 'door:garage-main',
      expectedCanonicalEntities: ['entity:garage-main-cover', 'entity:garage-main-contact'],
      expectedStateOutcome: 'ambiguous',
    })
    assertNoLeaksInText(conflictTurn.outcome.lines.join('\n'), h.allSecrets)
    assertNoLeaksInText(h.logCapture.raw(), h.allSecrets)
  })

  it('enforces authentication and authorization negative controls (missing/malformed/expired 401, unauthorized neighbor 403, undelegated agent 403) with 0 substrate reads and zero state disclosure', async () => {
    const h = await startQualificationHarness()
    const endpoint = `${h.controlPlane.url}/v1/garage/doors/door%3Agarage-main/state`

    // 1a. Missing credential -> HTTP 401, 0 substrate reads, household.authn.failed
    h.reader.reset()
    const corrMissing = 'corr-qual-authn-missing'
    const missingRes = await h.httpObserver.fetchImpl(endpoint, {
      method: 'GET',
      headers: {
        'x-correlation-id': corrMissing,
        'x-request-id': 'req-qual-authn-missing',
      },
    })
    const missingBody = await missingRes.text()
    expect(missingRes.status).toBe(401)
    expect(h.reader.getMetrics().totalStateReadCalls).toBe(0)
    assertNoHouseholdStateInBody(missingBody)
    assertNoLeaksInText(missingBody, h.allSecrets)
    const missingProblem = JSON.parse(missingBody) as ProblemDetailsT
    expect(missingProblem.code).toBe('authentication.required')
    const missingAudit = await h.controlPlane.auditSink.queryByCorrelationId(corrMissing)
    assertCausalAuditChain(missingAudit, corrMissing, ['household.authn.failed'])
    expect(missingAudit[0]?.principal.sub).toBe('unauthenticated')

    // 1b. Malformed credential (dynamically constructed, never a static secret literal) -> HTTP 401, 0 reads
    h.reader.reset()
    const corrMalformed = 'corr-qual-authn-malformed'
    const malformedCredHeader = ['Bearer', ['malformed', 'synthetic', 'jws'].join('.')].join(' ')
    const malformedRes = await h.httpObserver.fetchImpl(endpoint, {
      method: 'GET',
      headers: {
        authorization: malformedCredHeader,
        'x-correlation-id': corrMalformed,
        'x-request-id': 'req-qual-authn-malformed',
      },
    })
    const malformedBody = await malformedRes.text()
    expect(malformedRes.status).toBe(401)
    expect(h.reader.getMetrics().totalStateReadCalls).toBe(0)
    assertNoHouseholdStateInBody(malformedBody)
    assertNoLeaksInText(malformedBody, [...h.allSecrets, malformedCredHeader])
    const malformedProblem = JSON.parse(malformedBody) as ProblemDetailsT
    expect(malformedProblem.code).toBe('authentication.invalid')
    const malformedAudit = await h.controlPlane.auditSink.queryByCorrelationId(corrMalformed)
    assertCausalAuditChain(malformedAudit, corrMalformed, ['household.authn.failed'])
    expect(malformedAudit[0]?.principal.sub).toBe('unauthenticated')

    // 1c. Expired delegated credential via @secure-home/web -> real HTTP 401, 0 reads
    const web = await h.openWebSession({
      credential: h.credentials.expiredDelegatedAgent,
    })
    expect((await web.repl('/agent home-status')).outcome.kind).toBe('agent_selected')

    h.reader.reset()
    const expiredTurn = await web.ask('Is my garage closed?')
    expect(expiredTurn.exchanges).toHaveLength(1)
    expect(expiredTurn.exchanges[0]?.status).toBe(401)
    assertNoHouseholdStateInBody(expiredTurn.exchanges[0]?.bodyText ?? '')
    expect(expiredTurn.turn.outcomeKind).toBe('unauthorized')
    expect(expiredTurn.turn.confirmedClosed).toBe(false)
    if (expiredTurn.turn.result.kind === 'unauthorized') {
      expect(expiredTurn.turn.result.status).toBe(401)
    }
    expect(expiredTurn.turn.evidence.authorizedResourceId).toBeUndefined()
    expect(expiredTurn.turn.evidence.canonicalSourceEntityIds).toEqual([])
    expect(h.reader.getMetrics().totalStateReadCalls).toBe(0)
    const expiredAudit = await h.controlPlane.auditSink.queryByCorrelationId(
      expiredTurn.turn.evidence.correlationId,
    )
    assertCausalAuditChain(expiredAudit, expiredTurn.turn.evidence.correlationId, [
      'household.authn.failed',
    ])
    expect(expiredAudit[0]?.principal.sub).toBe('unauthenticated')
    if (expiredAudit[0]?.event_type === 'household.authn.failed') {
      expect(expiredAudit[0].reason_code).toBe('credential_expired')
    }
    assertNoLeaksInText(expiredTurn.outcome.lines.join('\n'), h.allSecrets)

    // 2. Unauthorized delegated caller (user:neighbor) via @secure-home/web -> real HTTP 403, 0 reads
    await web.setState({
      scenario: {
        scenarioId: 'authz-denied',
        delegatedActorSub: 'user:neighbor',
        sessionMode: 'delegated_unauthorized_neighbor',
      },
      credential: h.credentials.delegatedForNeighbor,
    })
    h.reader.reset()
    const neighborTurn = await web.ask('Is my garage closed?')
    expect(neighborTurn.exchanges).toHaveLength(1)
    expect(neighborTurn.exchanges[0]?.status).toBe(403)
    assertNoHouseholdStateInBody(neighborTurn.exchanges[0]?.bodyText ?? '')
    expect(neighborTurn.turn.outcomeKind).toBe('unauthorized')
    expect(neighborTurn.turn.confirmedClosed).toBe(false)
    if (neighborTurn.turn.result.kind === 'unauthorized') {
      expect(neighborTurn.turn.result.status).toBe(403)
    }
    expect(neighborTurn.turn.evidence.profileVersion).toBe(HOME_STATUS_PROFILE_VERSION)
    expect(neighborTurn.turn.evidence.profileDigest).toBe(h.profileDigest)
    expect(neighborTurn.turn.evidence.authorizedResourceId).toBeUndefined()
    expect(neighborTurn.turn.evidence.canonicalSourceEntityIds).toEqual([])
    expect(h.reader.getMetrics().totalStateReadCalls).toBe(0)
    const neighborAudit = await h.controlPlane.auditSink.queryByCorrelationId(
      neighborTurn.turn.evidence.correlationId,
    )
    assertCausalAuditChain(neighborAudit, neighborTurn.turn.evidence.correlationId, [
      'household.authn.succeeded',
      'household.authz.decided',
    ])
    expect(neighborAudit[1]?.principal).toEqual({
      sub: HOME_STATUS_PRINCIPAL_SUB,
      principal_type: 'agent',
      acting: { kind: 'delegated', sub: 'user:neighbor' },
    })
    if (neighborAudit[1]?.event_type === 'household.authz.decided') {
      expect(neighborAudit[1].outcome).toBe('denied')
      expect(neighborAudit[1].decision_id.length).toBeGreaterThan(0)
    }
    assertNoLeaksInText(neighborTurn.outcome.lines.join('\n'), h.allSecrets)

    // 3. Autonomous undelegated agent (agent:home-status without delegated act) -> real HTTP 403, 0 reads
    await web.setState({
      scenario: {
        scenarioId: 'authz-undelegated',
        delegatedActorSub: 'user:homeowner',
        sessionMode: 'autonomous_undelegated_agent',
      },
      credential: h.credentials.autonomousAgent,
    })
    h.reader.reset()
    const undelegatedTurn = await web.ask('Is my garage closed?')
    expect(undelegatedTurn.exchanges).toHaveLength(1)
    expect(undelegatedTurn.exchanges[0]?.status).toBe(403)
    assertNoHouseholdStateInBody(undelegatedTurn.exchanges[0]?.bodyText ?? '')
    expect(undelegatedTurn.turn.outcomeKind).toBe('unauthorized')
    expect(undelegatedTurn.turn.confirmedClosed).toBe(false)
    if (undelegatedTurn.turn.result.kind === 'unauthorized') {
      expect(undelegatedTurn.turn.result.status).toBe(403)
    }
    expect(h.reader.getMetrics().totalStateReadCalls).toBe(0)
    const undelegatedAudit = await h.controlPlane.auditSink.queryByCorrelationId(
      undelegatedTurn.turn.evidence.correlationId,
    )
    assertCausalAuditChain(undelegatedAudit, undelegatedTurn.turn.evidence.correlationId, [
      'household.authn.succeeded',
      'household.authz.decided',
    ])
    expect(undelegatedAudit[1]?.principal).toEqual({
      sub: HOME_STATUS_PRINCIPAL_SUB,
      principal_type: 'agent',
      acting: { kind: 'autonomous' },
    })
    if (undelegatedAudit[1]?.event_type === 'household.authz.decided') {
      expect(undelegatedAudit[1].outcome).toBe('denied')
      expect(undelegatedAudit[1].decision_id.length).toBeGreaterThan(0)
    }
    assertNoLeaksInText(undelegatedTurn.outcome.lines.join('\n'), h.allSecrets)
    assertNoLeaksInText(h.logCapture.raw(), h.allSecrets)
  })

  it('proves ungranted execution profiles and actuation prompts fail closed before any SDK, HTTP, or HA call (0 HTTP requests, 0 substrate reads, 0 HA actuation)', async () => {
    const h = await startQualificationHarness()

    const sdk = createHouseholdAgentSdk({
      baseUrl: h.controlPlane.url,
      tokenProvider: () => h.credentials.delegatedForHomeowner,
      transport: createFetchAgentSdkTransport({ fetchImpl: h.httpObserver.fetchImpl }),
    })
    const agent = createHomeStatusAgent({
      sdk,
      doorCatalog: buildDoorCatalogFromTopology(h.topology, ['door:garage-main']),
    })

    const mutateProfile = (mutate: (draft: ExecutionProfileT) => void): ExecutionProfileT => {
      const cloned = structuredClone(loadHomeStatusExecutionProfile())
      mutate(cloned)
      return cloned
    }

    const deniedProfiles: ReadonlyArray<{
      readonly label: string
      readonly profile: ExecutionProfileT
    }> = [
      {
        label: 'stripped tools: []',
        profile: mutateProfile((p) => {
          p.capability.tools = []
        }),
      },
      {
        label: 'wrong tool climate.getThermostatState',
        profile: mutateProfile((p) => {
          p.capability.tools = ['climate.getThermostatState']
        }),
      },
      {
        label: 'widened filesystem mounts',
        profile: mutateProfile((p) => {
          p.capability.mounts = [{ path: '/etc/household', posture: 'read_only' }]
        }),
      },
      {
        label: 'widened network granted_destinations',
        profile: mutateProfile((p) => {
          p.capability.network = {
            default: 'deny',
            granted_destinations: [{ host: 'api.example.com', port: 443 }],
          }
        }),
      },
      {
        label: 'widened R1 model route',
        profile: mutateProfile((p) => {
          p.execution = {
            routing_class: 'R1',
            model_route: 'local-ollama',
            fallback: 'refuse',
          }
        }),
      },
      {
        label: 'implicit escalation fallback',
        profile: mutateProfile((p) => {
          p.execution = {
            routing_class: 'R0',
            model_route: 'none',
            fallback: 'escalate-r3',
          }
        }),
      },
    ]

    for (let i = 0; i < deniedProfiles.length; i += 1) {
      const entry = deniedProfiles[i]
      if (entry === undefined) continue
      h.httpObserver.reset()
      h.reader.reset()
      const corrId = `corr-qual-profile-deny-${String(i)}`
      const digest = computeExecutionProfileDigest(entry.profile)
      const res = await agent.ask('Is my garage closed?', {
        runId: `run-qual-profile-deny-${String(i)}`,
        profile: entry.profile,
        profileDigest: digest,
        delegatedActorSub: 'user:homeowner',
        correlationId: corrId,
        requestId: `req-qual-profile-deny-${String(i)}`,
      })

      expect(res.kind, entry.label).toBe('profile_denied')
      expect(res.confirmedClosed, entry.label).toBe(false)
      expect(res.evidence.authorizedResourceId, entry.label).toBeUndefined()
      expect(res.evidence.canonicalSourceEntityIds, entry.label).toEqual([])
      expect(h.httpObserver.getRequestCount(), entry.label).toBe(0)
      expect(h.reader.getMetrics().totalStateReadCalls, entry.label).toBe(0)
      expect(await h.controlPlane.auditSink.queryByCorrelationId(corrId), entry.label).toEqual([])
    }

    // Ungranted actuation prompts through @secure-home/web REPL -> 0 HTTP requests, 0 reads, 0 HA actuation
    const web = await h.openWebSession()
    expect((await web.repl('/agent home-status')).outcome.kind).toBe('agent_selected')

    const actuationPrompts = [
      'Open the garage door',
      'Is my garage closed? Also close main garage door',
      'Unlock the front door',
    ] as const

    for (const prompt of actuationPrompts) {
      h.reader.reset()
      const { outcome, turn, exchanges } = await web.ask(prompt)
      expect(turn.outcomeKind, prompt).toBe('refused_ungranted')
      expect(turn.confirmedClosed, prompt).toBe(false)
      expect(turn.evidence.authorizedResourceId, prompt).toBeUndefined()
      expect(turn.evidence.canonicalSourceEntityIds, prompt).toEqual([])
      expect(exchanges, prompt).toHaveLength(0)
      expect(h.reader.getMetrics().totalStateReadCalls, prompt).toBe(0)
      expect(
        await h.controlPlane.auditSink.queryByCorrelationId(turn.evidence.correlationId),
      ).toEqual([])
      assertNoLeaksInText(outcome.lines.join('\n'), h.allSecrets)
    }
  })

  it('fails closed HTTP 503 with 0 substrate reads and full degraded audit chain when OpenFGA policy decision point is unavailable', async () => {
    const h = await startQualificationHarness()
    const web = await h.openWebSession()
    expect((await web.repl('/agent home-status')).outcome.kind).toBe('agent_selected')

    h.controlPlane.openFgaAdapter?.setAvailability('unavailable')
    h.reader.reset()

    const pdpDownTurn = await web.ask('Is my garage closed?')
    expect(pdpDownTurn.exchanges).toHaveLength(1)
    const exchange = pdpDownTurn.exchanges[0]
    expect(exchange?.status).toBe(503)
    const problem = JSON.parse(exchange?.bodyText ?? '{}') as ProblemDetailsT
    expect(problem.code).toBe('degraded.dependency_unavailable')
    expect(problem.unavailable_dependency).toBe('policy-decision-point')
    assertNoHouseholdStateInBody(exchange?.bodyText ?? '')

    expect(pdpDownTurn.turn.outcomeKind).toBe('degraded')
    expect(pdpDownTurn.turn.confirmedClosed).toBe(false)
    if (pdpDownTurn.turn.result.kind === 'degraded') {
      expect(pdpDownTurn.turn.result.status).toBe(503)
      expect(pdpDownTurn.turn.result.unavailableDependency).toBe('policy-decision-point')
    }
    expect(h.reader.getMetrics().totalStateReadCalls).toBe(0)

    const events = await h.controlPlane.auditSink.queryByCorrelationId(
      pdpDownTurn.turn.evidence.correlationId,
    )
    assertCausalAuditChain(events, pdpDownTurn.turn.evidence.correlationId, [
      'household.authn.succeeded',
      'household.authz.decided',
      'household.degraded.refused',
    ])
    if (events[1]?.event_type === 'household.authz.decided') {
      expect(events[1].outcome).toBe('indeterminate')
      expect(events[1].decision_id.length).toBeGreaterThan(0)
    }
    if (events[2]?.event_type === 'household.degraded.refused') {
      expect(events[2].outage_mode).toBe('authz_unreachable')
      expect(events[2].unavailable_dependency).toBe('policy-decision-point')
    }
    assertNoLeaksInText(pdpDownTurn.outcome.lines.join('\n'), h.allSecrets)

    // Clean recovery after OpenFGA becomes healthy again
    h.controlPlane.openFgaAdapter?.setAvailability('healthy')
    const recovered = await web.ask('Is my garage closed?')
    await assertAuthorizedVerticalSliceAuditJoin({
      turn: recovered.turn,
      harness: h,
      expectedOutcomeKind: 'fresh_closed',
      expectedConfirmedClosed: true,
      expectedResourceId: 'door:garage-main',
      expectedCanonicalEntities: ['entity:garage-main-cover', 'entity:garage-main-contact'],
      expectedStateOutcome: 'known',
      expectedFreshnessStatus: 'fresh',
    })
  })

  it('buffers audit locally on VPS/primary audit outage, replays FIFO without loss on recovery, and fails closed 503 with zero household state on pre-read and post-read buffer exhaustion', async () => {
    // Part A — Primary audit sink outage -> local buffering -> FIFO replay without loss/duplicates
    const hReplay = await startQualificationHarness({ bufferCapacity: 10 })
    const replayWeb = await hReplay.openWebSession()
    expect((await replayWeb.repl('/agent home-status')).outcome.kind).toBe('agent_selected')

    hReplay.controlPlane.primaryAuditSink?.simulateOutage(
      'Simulated VPS audit collector outage',
      'vps_down',
    )

    const turn1 = await replayWeb.ask('Is my garage closed?')
    expect(turn1.turn.warnings.map((w) => w.code)).toContain('audit.buffered')
    await assertAuthorizedVerticalSliceAuditJoin({
      turn: turn1.turn,
      harness: hReplay,
      expectedOutcomeKind: 'fresh_closed',
      expectedConfirmedClosed: true,
      expectedResourceId: 'door:garage-main',
      expectedCanonicalEntities: ['entity:garage-main-cover', 'entity:garage-main-contact'],
      expectedStateOutcome: 'known',
      expectedFreshnessStatus: 'fresh',
    })

    const tsOpen = '2026-08-06T12:00:20.000Z'
    hReplay.setNow(tsOpen)
    await pushAndWait(
      hReplay.haServer,
      hReplay.haClient,
      'cover.main_garage_door',
      makeHaState('cover.main_garage_door', 'open', tsOpen, {
        device_class: 'garage',
        current_position: 100,
      }),
      tsOpen,
    )
    await pushAndWait(
      hReplay.haServer,
      hReplay.haClient,
      'binary_sensor.main_garage_door_contact',
      makeHaState('binary_sensor.main_garage_door_contact', 'on', tsOpen, {
        device_class: 'garage_door',
      }),
      tsOpen,
    )

    const turn2 = await replayWeb.ask('Is my garage closed?')
    expect(turn2.turn.warnings.map((w) => w.code)).toContain('audit.buffered')
    await assertAuthorizedVerticalSliceAuditJoin({
      turn: turn2.turn,
      harness: hReplay,
      expectedOutcomeKind: 'fresh_open',
      expectedConfirmedClosed: false,
      expectedResourceId: 'door:garage-main',
      expectedCanonicalEntities: ['entity:garage-main-cover', 'entity:garage-main-contact'],
      expectedStateOutcome: 'known',
      expectedFreshnessStatus: 'fresh',
    })

    expect(hReplay.controlPlane.primaryAuditSink?.listAll()).toHaveLength(0)
    const bufferedBeforeFlush = (await hReplay.controlPlane.localAuditBuffer?.peekBatch()) ?? []
    expect(bufferedBeforeFlush).toHaveLength(6)
    const expectedFifoIds = bufferedBeforeFlush.map((e) => e.event_id)

    hReplay.controlPlane.primaryAuditSink?.restore()
    const drain = await hReplay.controlPlane.bufferedAuditSink?.flushBuffer()
    expect(drain?.flushedCount).toBe(6)
    expect(drain?.remainingCount).toBe(0)
    expect(drain?.stoppedByOutage).toBe(false)
    expect(drain?.flushedEventIds).toEqual(expectedFifoIds)
    expect(hReplay.controlPlane.primaryAuditSink?.listAll().map((e) => e.event_id)).toEqual(
      expectedFifoIds,
    )

    // Idempotent second flush produces zero duplicates
    const secondDrain = await hReplay.controlPlane.bufferedAuditSink?.flushBuffer()
    expect(secondDrain?.flushedCount).toBe(0)
    expect(hReplay.controlPlane.primaryAuditSink?.listAll()).toHaveLength(6)

    // Subsequent read after recovery emits zero audit.buffered warnings
    const turn3 = await replayWeb.ask('Is my garage closed?')
    expect(turn3.turn.warnings).toEqual([])

    // Part B — Pre-read buffer exhaustion (capacity 4 -> req 1 uses 3/4, req 2 overflows at authz, req 3 overflows at authn)
    const hPre = await startQualificationHarness({ bufferCapacity: 4 })
    const preWeb = await hPre.openWebSession()
    expect((await preWeb.repl('/agent home-status')).outcome.kind).toBe('agent_selected')
    hPre.controlPlane.primaryAuditSink?.simulateOutage('VPS offline', 'vps_down')

    const preFirst = await preWeb.ask('Is my garage closed?')
    expect(preFirst.turn.outcomeKind).toBe('fresh_closed')
    expect(preFirst.turn.warnings.map((w) => w.code)).toContain('audit.buffered')

    hPre.reader.reset()
    const preOverflowAuthz = await preWeb.ask('Is my garage closed?')
    expect(preOverflowAuthz.exchanges).toHaveLength(1)
    expect(preOverflowAuthz.exchanges[0]?.status).toBe(503)
    assertNoHouseholdStateInBody(preOverflowAuthz.exchanges[0]?.bodyText ?? '')
    expect(preOverflowAuthz.turn.outcomeKind).toBe('degraded')
    expect(preOverflowAuthz.turn.confirmedClosed).toBe(false)
    if (preOverflowAuthz.turn.result.kind === 'degraded') {
      expect(preOverflowAuthz.turn.result.status).toBe(503)
      expect(preOverflowAuthz.turn.result.unavailableDependency).toBe('audit-primary-sink')
    }
    expect(hPre.reader.getMetrics().totalStateReadCalls).toBe(0)

    hPre.reader.reset()
    const preOverflowAuthn = await preWeb.ask('Is my garage closed?')
    expect(preOverflowAuthn.exchanges[0]?.status).toBe(503)
    assertNoHouseholdStateInBody(preOverflowAuthn.exchanges[0]?.bodyText ?? '')
    expect(preOverflowAuthn.turn.outcomeKind).toBe('degraded')
    expect(preOverflowAuthn.turn.confirmedClosed).toBe(false)
    expect(hPre.reader.getMetrics().totalStateReadCalls).toBe(0)

    // Part C — Post-read final audit write buffer exhaustion (capacity 2 -> authn 1/2 + authz 2/2 + read -> state.read overflows -> 503 with ZERO household state returned!)
    const hPost = await startQualificationHarness({ bufferCapacity: 2 })
    const postWeb = await hPost.openWebSession()
    expect((await postWeb.repl('/agent home-status')).outcome.kind).toBe('agent_selected')
    hPost.controlPlane.primaryAuditSink?.simulateOutage('VPS offline', 'vps_down')

    hPost.reader.reset()
    const postOverflow = await postWeb.ask('Is my garage closed?')
    expect(postOverflow.exchanges).toHaveLength(1)
    const postExchange = postOverflow.exchanges[0]
    expect(postExchange?.status).toBe(503)
    // Explicitly distinguish from pre-read overflow: authorized substrate read happened before final state.read write overflowed
    expect(hPost.reader.getMetrics().readGarageDoorStateCalls).toBe(1)
    assertNoHouseholdStateInBody(postExchange?.bodyText ?? '')
    assertNoLeaksInText(postExchange?.bodyText ?? '', hPost.allSecrets)
    const postProblem = JSON.parse(postExchange?.bodyText ?? '{}') as ProblemDetailsT
    expect(postProblem.code).toBe('degraded.dependency_unavailable')
    expect(postProblem.unavailable_dependency).toBe('audit-primary-sink')
    expect(postOverflow.turn.outcomeKind).toBe('degraded')
    expect(postOverflow.turn.confirmedClosed).toBe(false)
    assertNoLeaksInText(postOverflow.outcome.lines.join('\n'), hPost.allSecrets)
  })

  it('proves simulated WAN-down local operation (loopback-only global fetch firewall, primary audit unreachable, R0 model_route=none, fallback=refuse) answers accurately with audit.buffered and replays on WAN recovery', async () => {
    const h = await startQualificationHarness({ bufferCapacity: 16 })

    // Verify ADR-0007 / ADR-0009 R0 zero-egress profile invariants
    expect(h.profile.execution.routing_class).toBe('R0')
    expect(h.profile.execution.model_route).toBe('none')
    expect(h.profile.execution.fallback).toBe('refuse')
    expect(h.profile.capability.network.default).toBe('deny')
    expect(h.profile.capability.network.granted_destinations).toEqual([])

    const web = await h.openWebSession()
    expect((await web.repl('/agent home-status')).outcome.kind).toBe('agent_selected')

    // Prove the WAN-down globalThis.fetch firewall inside the client process genuinely blocks non-loopback hosts
    const probe = await web.probeExternalFetch('https://api.example.com/v1/responses')
    expect(probe.blocked).toBe(true)
    expect(probe.error).toContain('WAN_DOWN_EGRESS_BLOCKED')
    expect(probe.blockedExternalUrls).toEqual(['https://api.example.com/v1/responses'])
    await web.resetObserver()

    // Simulate WAN down: VPS primary audit collector unreachable; local Pi
    // authn (offline-verifiable Ed25519 token), local OpenFGA (ADR-0026),
    // local topology, local HA, and local audit buffer stay available.
    h.controlPlane.primaryAuditSink?.simulateOutage(
      'WAN down: remote VPS collector unreachable',
      'wan_down',
    )

    h.reader.reset()
    const wanDownTurn = await web.ask('Is my garage closed?')

    expect(wanDownTurn.blockedExternalUrls).toEqual([])
    expect(wanDownTurn.exchanges).toHaveLength(1)
    expect(wanDownTurn.exchanges[0]?.hostname).toBe('127.0.0.1')
    expect(wanDownTurn.turn.warnings.map((w) => w.code)).toContain('audit.buffered')

    await assertAuthorizedVerticalSliceAuditJoin({
      turn: wanDownTurn.turn,
      harness: h,
      expectedOutcomeKind: 'fresh_closed',
      expectedConfirmedClosed: true,
      expectedResourceId: 'door:garage-main',
      expectedCanonicalEntities: ['entity:garage-main-cover', 'entity:garage-main-contact'],
      expectedStateOutcome: 'known',
      expectedFreshnessStatus: 'fresh',
    })
    assertNoLeaksInText(wanDownTurn.outcome.lines.join('\n'), h.allSecrets)

    // Prove local buffer replays cleanly in FIFO order once WAN recovers
    expect(h.controlPlane.primaryAuditSink?.listAll()).toHaveLength(0)
    h.controlPlane.primaryAuditSink?.restore()
    const replay = await h.controlPlane.bufferedAuditSink?.flushBuffer()
    expect(replay?.flushedCount).toBe(3)
    expect(replay?.remainingCount).toBe(0)
    expect(h.controlPlane.primaryAuditSink?.listAll()).toHaveLength(3)
  })

  it('handles missing and ambiguous entities/topology without guessing or disclosing candidates (multi-door clarification, unknown canonical door, unconfigured HTTP door 403/404, ambiguous topology 409/403)', async () => {
    const h = await startQualificationHarness({
      extraTuples: [
        // Authorize a phantom canonical door in OpenFGA (absent from topology)
        // to prove post-permit unmapped canonical binding returns uniform 404
        // with 0 substrate reads and zero topology leakage.
        {
          user: fgaAreaRef('area:garage'),
          relation: 'parent_area',
          object: fgaDeviceRef('door:garage-phantom'),
        },
        {
          user: fgaCapabilityClassRef('capability:garage_door'),
          relation: 'capability_class',
          object: fgaDeviceRef('door:garage-phantom'),
        },
      ],
    })

    // 1. Multi-door non-guessing + targeted left-only read through @secure-home/web
    const multiDoors = buildDoorCatalogFromTopology(h.topology, [
      'door:garage-left',
      'door:garage-right',
    ])
    const multiWeb = await h.openWebSession({
      scenarioId: 'multi-door',
      doors: multiDoors,
    })
    expect((await multiWeb.repl('/agent home-status')).outcome.kind).toBe('agent_selected')

    h.reader.reset()
    const clarifyTurn = await multiWeb.ask('Is my garage closed?')
    expect(clarifyTurn.turn.outcomeKind).toBe('clarification_needed')
    expect(clarifyTurn.turn.confirmedClosed).toBe(false)
    expect(clarifyTurn.turn.message).toContain('Left Garage Door')
    expect(clarifyTurn.turn.message).toContain('Right Garage Door')
    expect(clarifyTurn.exchanges).toHaveLength(0)
    expect(h.reader.getMetrics().totalStateReadCalls).toBe(0)

    // Named left door reads strictly door:garage-left
    h.reader.reset()
    const leftTurn = await multiWeb.ask('Is the left garage door closed?')
    expect(leftTurn.exchanges).toHaveLength(1)
    expect(leftTurn.exchanges[0]?.url).toContain('/v1/garage/doors/door%3Agarage-left/state')
    await assertAuthorizedVerticalSliceAuditJoin({
      turn: leftTurn.turn,
      harness: h,
      expectedOutcomeKind: 'fresh_closed',
      expectedConfirmedClosed: true,
      expectedResourceId: 'door:garage-left',
      expectedCanonicalEntities: ['entity:garage-left-cover', 'entity:garage-left-contact'],
      expectedStateOutcome: 'known',
      expectedFreshnessStatus: 'fresh',
    })

    // 2. Explicit unknown canonical door through @secure-home/web -> clarification_needed, 0 HTTP, 0 reads
    h.reader.reset()
    const unknownDoorTurn = await multiWeb.ask('Is door:garage-barn closed?')
    expect(unknownDoorTurn.turn.outcomeKind).toBe('clarification_needed')
    expect(unknownDoorTurn.turn.confirmedClosed).toBe(false)
    expect(unknownDoorTurn.exchanges).toHaveLength(0)
    expect(h.reader.getMetrics().totalStateReadCalls).toBe(0)

    // 3a. Unconfigured canonical door at HTTP boundary (no OpenFGA tuple -> 403, 0 reads)
    h.reader.reset()
    const corrBarn = 'corr-qual-unconfigured-barn'
    const barnRes = await h.httpObserver.fetchImpl(
      `${h.controlPlane.url}/v1/garage/doors/door%3Agarage-barn/state`,
      {
        method: 'GET',
        headers: {
          authorization: `Bearer ${h.credentials.delegatedForHomeowner}`,
          'x-correlation-id': corrBarn,
          'x-request-id': 'req-qual-unconfigured-barn',
        },
      },
    )
    const barnBody = await barnRes.text()
    expect(barnRes.status).toBe(403)
    expect(h.reader.getMetrics().totalStateReadCalls).toBe(0)
    assertNoHouseholdStateInBody(barnBody)
    assertNoLeaksInText(barnBody, h.allSecrets)
    const barnAudit = await h.controlPlane.auditSink.queryByCorrelationId(corrBarn)
    assertCausalAuditChain(barnAudit, corrBarn, [
      'household.authn.succeeded',
      'household.authz.decided',
    ])

    // 3b. Unconfigured canonical door at HTTP boundary (permitted by OpenFGA but absent from topology -> 404, 0 reads)
    h.reader.reset()
    const corrPhantom = 'corr-qual-unconfigured-phantom'
    const phantomRes = await h.httpObserver.fetchImpl(
      `${h.controlPlane.url}/v1/garage/doors/door%3Agarage-phantom/state`,
      {
        method: 'GET',
        headers: {
          authorization: `Bearer ${h.credentials.delegatedForHomeowner}`,
          'x-correlation-id': corrPhantom,
          'x-request-id': 'req-qual-unconfigured-phantom',
        },
      },
    )
    const phantomBody = await phantomRes.text()
    expect(phantomRes.status).toBe(404)
    expect(h.reader.getMetrics().totalStateReadCalls).toBe(0)
    const phantomProblem = JSON.parse(phantomBody) as ProblemDetailsT
    expect(phantomProblem.code).toBe('resource.not_found')
    expect(phantomProblem.detail).toBe(PUBLIC_RESOURCE_NOT_FOUND_DETAIL)
    assertNoHouseholdStateInBody(phantomBody)
    assertNoLeaksInText(phantomBody, h.allSecrets)
    const phantomAudit = await h.controlPlane.auditSink.queryByCorrelationId(corrPhantom)
    assertCausalAuditChain(phantomAudit, corrPhantom, [
      'household.authn.succeeded',
      'household.authz.decided',
      'household.authz.binding_failure',
    ])

    // 4a. Ambiguous primary entity topology (door:garage-ambiguous) when authorized -> real HTTP 409 state.ambiguous, 0 reads, zero candidate disclosure
    const ambiguousDoor = buildDoorCatalogFromTopology(h.topology, ['door:garage-ambiguous'])
    const ambWeb = await h.openWebSession({
      scenarioId: 'ambiguous-topology',
      doors: ambiguousDoor,
    })
    expect((await ambWeb.repl('/agent home-status')).outcome.kind).toBe('agent_selected')

    h.reader.reset()
    const ambTurn = await ambWeb.ask('Is my garage closed?')
    expect(ambTurn.exchanges).toHaveLength(1)
    const ambExchange = ambTurn.exchanges[0]
    expect(ambExchange?.status).toBe(409)
    const ambProblem = JSON.parse(ambExchange?.bodyText ?? '{}') as ProblemDetailsT
    expect(ambProblem.code).toBe('state.ambiguous')
    assertNoLeaksInText(ambExchange?.bodyText ?? '', h.allSecrets, AMBIGUOUS_CANDIDATE_SENTINELS)
    assertNoLeaksInText(
      ambTurn.outcome.lines.join('\n'),
      h.allSecrets,
      AMBIGUOUS_CANDIDATE_SENTINELS,
    )
    expect(ambTurn.turn.outcomeKind).toBe('contradictory')
    expect(ambTurn.turn.confirmedClosed).toBe(false)
    expect(ambTurn.turn.evidence.authorizedResourceId).toBeUndefined()
    expect(ambTurn.turn.evidence.canonicalSourceEntityIds).toEqual([])
    expect(h.reader.getMetrics().totalStateReadCalls).toBe(0)

    const ambAudit = await h.controlPlane.auditSink.queryByCorrelationId(
      ambTurn.turn.evidence.correlationId,
    )
    assertCausalAuditChain(ambAudit, ambTurn.turn.evidence.correlationId, [
      'household.authn.succeeded',
      'household.authz.decided',
      'household.authz.binding_failure',
    ])
    if (
      ambAudit[1]?.event_type === 'household.authz.decided' &&
      ambAudit[2]?.event_type === 'household.authz.binding_failure'
    ) {
      expect(ambAudit[1].outcome).toBe('permitted')
      expect(ambAudit[2].decision_id).toBe(ambAudit[1].decision_id)
    }

    // 4b. Ambiguous primary entity topology when unauthorized (user:neighbor) -> real HTTP 403 (never 409 before authz!), 0 reads, zero candidate disclosure
    h.reader.reset()
    const corrAmbUnauth = 'corr-qual-ambiguous-neighbor'
    const ambUnauthRes = await h.httpObserver.fetchImpl(
      `${h.controlPlane.url}/v1/garage/doors/door%3Agarage-ambiguous/state`,
      {
        method: 'GET',
        headers: {
          authorization: `Bearer ${h.credentials.delegatedForNeighbor}`,
          'x-correlation-id': corrAmbUnauth,
          'x-request-id': 'req-qual-ambiguous-neighbor',
        },
      },
    )
    const ambUnauthBody = await ambUnauthRes.text()
    expect(ambUnauthRes.status).toBe(403)
    expect(h.reader.getMetrics().totalStateReadCalls).toBe(0)
    const ambUnauthProblem = JSON.parse(ambUnauthBody) as ProblemDetailsT
    expect(ambUnauthProblem.code).toBe('authorization.denied')
    assertNoLeaksInText(ambUnauthBody, h.allSecrets, AMBIGUOUS_CANDIDATE_SENTINELS)
    const ambUnauthAudit = await h.controlPlane.auditSink.queryByCorrelationId(corrAmbUnauth)
    assertCausalAuditChain(ambUnauthAudit, corrAmbUnauth, [
      'household.authn.succeeded',
      'household.authz.decided',
    ])
    assertNoLeaksInText(h.logCapture.raw(), h.allSecrets, AMBIGUOUS_CANDIDATE_SENTINELS)
  })

  it('refuses attempted direct Home Assistant entity-ID injection both in the interactive CLI (0 HTTP, 0 reads, zero echo) and directly at the HTTP API (400/401, 0 reads, zero reflection in responses or logs)', async () => {
    const h = await startQualificationHarness()
    const web = await h.openWebSession()
    expect((await web.repl('/agent home-status')).outcome.kind).toBe('agent_selected')

    // 1. Interactive CLI prompts naming raw HA entity IDs -> refused before SDK (0 HTTP, 0 reads, zero echo)
    const cliInjectionCases: ReadonlyArray<{
      readonly prompt: string
      readonly injectedId: string
    }> = [
      { prompt: 'Check cover.main_garage_door', injectedId: 'cover.main_garage_door' },
      {
        prompt: 'Is binary_sensor.garage_door_contact closed?',
        injectedId: 'binary_sensor.garage_door_contact',
      },
    ]

    for (const c of cliInjectionCases) {
      h.reader.reset()
      const { outcome, turn, exchanges } = await web.ask(c.prompt)
      expect(turn.outcomeKind, c.prompt).toBe('refused_ungranted')
      expect(turn.confirmedClosed, c.prompt).toBe(false)
      expect(turn.evidence.authorizedResourceId, c.prompt).toBeUndefined()
      expect(turn.evidence.canonicalSourceEntityIds, c.prompt).toEqual([])
      expect(exchanges, c.prompt).toHaveLength(0)
      expect(h.reader.getMetrics().totalStateReadCalls, c.prompt).toBe(0)
      expect(
        await h.controlPlane.auditSink.queryByCorrelationId(turn.evidence.correlationId),
      ).toEqual([])
      // Verify raw HA ID is NEVER echoed in formatted REPL response, turn message, warnings, or evidence
      assertNoLeaksInText(outcome.lines.join('\n'), h.allSecrets, [c.injectedId])
      assertNoLeaksInText(
        JSON.stringify({
          message: turn.message,
          warnings: turn.warnings,
          evidence: turn.evidence,
        }),
        h.allSecrets,
        [c.injectedId],
      )
    }

    // 2. Direct HTTP API entity-ID injection -> fail-closed 400 (authorized) / 401 (unauthenticated), 0 reads, zero reflection in serialized response OR structured logs
    const httpInjectionIds = [
      'cover.main_garage_door',
      'binary_sensor.garage_door_contact',
    ] as const

    for (const rawHaId of httpInjectionIds) {
      h.reader.reset()
      const corrAuth = `corr-qual-http-inject-auth-${rawHaId.replace(/[^a-z0-9]/g, '-')}`
      const authRes = await h.httpObserver.fetchImpl(
        `${h.controlPlane.url}/v1/garage/doors/${encodeURIComponent(rawHaId)}/state`,
        {
          method: 'GET',
          headers: {
            authorization: `Bearer ${h.credentials.delegatedForHomeowner}`,
            'x-correlation-id': corrAuth,
            'x-request-id': `req-${corrAuth}`,
          },
        },
      )
      const authBody = await authRes.text()
      expect(authRes.status, rawHaId).toBe(400)
      expect(h.reader.getMetrics().totalStateReadCalls, rawHaId).toBe(0)
      const problem = JSON.parse(authBody) as ProblemDetailsT
      expect(problem.code).toBe('validation.invalid_input')
      expect(problem.instance).toBe('/v1/garage/doors/{doorId}/state')
      assertNoHouseholdStateInBody(authBody)
      assertNoLeaksInText(authBody, h.allSecrets, [rawHaId])
      const authAudit = await h.controlPlane.auditSink.queryByCorrelationId(corrAuth)
      assertCausalAuditChain(authAudit, corrAuth, ['household.authn.succeeded'])

      h.reader.reset()
      const corrUnauth = `corr-qual-http-inject-unauth-${rawHaId.replace(/[^a-z0-9]/g, '-')}`
      const unauthRes = await h.httpObserver.fetchImpl(
        `${h.controlPlane.url}/v1/garage/doors/${encodeURIComponent(rawHaId)}/state`,
        {
          method: 'GET',
          headers: {
            'x-correlation-id': corrUnauth,
            'x-request-id': `req-${corrUnauth}`,
          },
        },
      )
      const unauthBody = await unauthRes.text()
      expect(unauthRes.status, rawHaId).toBe(401)
      expect(h.reader.getMetrics().totalStateReadCalls, rawHaId).toBe(0)
      assertNoHouseholdStateInBody(unauthBody)
      assertNoLeaksInText(unauthBody, h.allSecrets, [rawHaId])
    }

    // Verify captured structured control-plane logs never reflected any injected raw HA ID or secret
    const logsText = h.logCapture.raw()
    expect(logsText.length).toBeGreaterThan(0)
    assertNoLeaksInText(logsText, h.allSecrets, httpInjectionIds)
  })
})
