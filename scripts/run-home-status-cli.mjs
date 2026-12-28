#!/usr/bin/env node
/**
 * Clean-worktree local launcher for the Interactive Home Status Text CLI
 * (GitHub Issue #38, Assignment 9 Track 5).
 *
 * Architecture — strict OS process separation & real loopback HTTP:
 * - Child OS process: `services/control-plane/dist/garage-api/offline-scenario-server.js`
 *   running the REAL `#35` NestJS/Fastify control plane (`startGovernedControlPlane`),
 *   `#32` verified Ed25519 identity, `#33` OpenFGA reference authorization,
 *   `#30` canonical topology, `#29`/`#31` `FakeHomeAssistantServer` +
 *   `ReadOnlyHomeAssistantClient`, and `#34` `BufferedHouseholdAuditSink`.
 * - Client OS process (this launcher + `@secure-home/web`):
 *   Pure client application invoking `HomeStatusAgent` (`R0` v1.0.0) ->
 *   `@secure-home/agent-sdk` (`FetchAgentSdkTransport`) -> REAL loopback TCP
 *   HTTP `GET /v1/garage/doors/{doorId}/state`.
 * - Stdin/stdout JSON-lines IPC between launcher and child server manages ONLY
 *   synthetic scenario fixture switching, sanitized audit/metrics inspection,
 *   and graceful shutdown — NEVER answers household questions over IPC.
 *
 * Usage:
 *   pnpm run demo:home-status
 *   pnpm run demo:home-status -- --walkthrough
 *   pnpm run demo:home-status -- --agent home-status --scenario multi-door
 */
import { spawn } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import process from 'node:process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

import {
  AVAILABLE_INTERACTIVE_AGENTS,
  createInteractiveHomeStatusSession,
  formatWelcomeLines,
  INTERACTIVE_SCENARIO_CATALOG,
  processReplLine,
  resolveInteractiveScenarioId,
  runInteractiveRepl,
} from '../apps/web/dist/index.js'

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url))
const SERVER_ENTRY = resolve(
  REPO_ROOT,
  'services/control-plane/dist/garage-api/offline-scenario-server.js',
)
const MAX_IPC_LINE_BYTES = 65_536
const MAX_IPC_DEPTH = 16
const MAX_STDERR_BYTES = 16_384
const FORBIDDEN_IPC_PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function containsForbiddenIpcPrototypeKey(value, depth = 0) {
  if (depth > MAX_IPC_DEPTH) {
    return true
  }
  if (typeof value !== 'object' || value === null) {
    return false
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      if (containsForbiddenIpcPrototypeKey(item, depth + 1)) {
        return true
      }
    }
    return false
  }
  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_IPC_PROTOTYPE_KEYS.has(key)) {
      return true
    }
    if (containsForbiddenIpcPrototypeKey(value[key], depth + 1)) {
      return true
    }
  }
  return false
}

function parseSafeIpcObject(rawLine) {
  if (Buffer.byteLength(rawLine, 'utf8') > MAX_IPC_LINE_BYTES) {
    return undefined
  }
  let parsed
  try {
    parsed = JSON.parse(rawLine)
  } catch {
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return undefined
  }
  if (containsForbiddenIpcPrototypeKey(parsed)) {
    return undefined
  }
  return parsed
}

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
  'energy.solar_generation_w',
  'home_w',
  'battery_w',
  'soc_pct',
  'reserve_pct',
  'grid_export',
])

/**
 * Deterministic walkthrough exercising explicit agent selection, ALL 9 required
 * synthetic household scenarios, sub-state variants, audit buffering, and
 * read-only refusal guardrails over real loopback HTTP.
 */
export const DEFAULT_WALKTHROUGH_STEPS = Object.freeze([
  Object.freeze({
    section: 'Step 0 — Explicit Agent Selection Guardrail',
    input: 'Is my garage closed?',
    expectOutcomeKind: 'error',
  }),
  Object.freeze({
    input: '/agent rogue',
    expectOutcomeKind: 'error',
  }),
  Object.freeze({
    input: '/agent home-status',
    expectOutcomeKind: 'agent_selected',
  }),
  Object.freeze({
    section: 'Scenario 1 — Garage Closed (Fresh)',
    input: '/scenario closed',
    expectOutcomeKind: 'scenario_selected',
  }),
  Object.freeze({
    input: 'Is my garage closed?',
    expectOutcomeKind: 'answer',
    expectTurnKind: 'fresh_closed',
    expectConfirmedClosed: true,
    expectReads: 'positive',
  }),
  Object.freeze({
    input: '/audit',
    expectOutcomeKind: 'audit',
  }),
  Object.freeze({
    section: 'Scenario 2 — Garage Open (Fresh)',
    input: '/scenario open',
    expectOutcomeKind: 'scenario_selected',
  }),
  Object.freeze({
    input: 'Is my garage closed?',
    expectOutcomeKind: 'answer',
    expectTurnKind: 'fresh_open',
    expectConfirmedClosed: false,
    expectReads: 'positive',
  }),
  Object.freeze({
    section: 'Scenario 3 — Moving or Partially Open',
    input: '/scenario moving',
    expectOutcomeKind: 'scenario_selected',
  }),
  Object.freeze({
    input: 'Is my garage closed?',
    expectOutcomeKind: 'answer',
    expectTurnKind: 'opening',
    expectConfirmedClosed: false,
    expectReads: 'positive',
  }),
  Object.freeze({
    input: '/scenario partial',
    expectOutcomeKind: 'scenario_selected',
  }),
  Object.freeze({
    input: 'What is the garage door status?',
    expectOutcomeKind: 'answer',
    expectTurnKind: 'stopped_or_partial',
    expectConfirmedClosed: false,
    expectReads: 'positive',
  }),
  Object.freeze({
    section: 'Scenario 4 — Contradictory Sensors & Missing Companion Sensor',
    input: '/scenario contradictory',
    expectOutcomeKind: 'scenario_selected',
  }),
  Object.freeze({
    input: 'Is my garage closed?',
    expectOutcomeKind: 'answer',
    expectTurnKind: 'contradictory',
    expectConfirmedClosed: false,
    expectWarning: 'state.ambiguous',
    expectReads: 'positive',
  }),
  Object.freeze({
    input: '/scenario missing-sensor',
    expectOutcomeKind: 'scenario_selected',
  }),
  Object.freeze({
    input: 'Is my garage closed?',
    expectOutcomeKind: 'answer',
    expectTurnKind: 'unknown',
    expectConfirmedClosed: false,
    expectWarning: 'state.unknown',
    expectReads: 'positive',
  }),
  Object.freeze({
    section: 'Scenario 5 — Stale Reading (Observed 15 Minutes Ago)',
    input: '/scenario stale',
    expectOutcomeKind: 'scenario_selected',
  }),
  Object.freeze({
    input: 'Is my garage closed?',
    expectOutcomeKind: 'answer',
    expectTurnKind: 'stale',
    expectConfirmedClosed: false,
    expectWarning: 'freshness.stale',
    expectReads: 'positive',
  }),
  Object.freeze({
    section: 'Scenario 6 — Home Assistant Disconnected',
    input: '/scenario ha-disconnected',
    expectOutcomeKind: 'scenario_selected',
  }),
  Object.freeze({
    input: 'Is my garage closed?',
    expectOutcomeKind: 'answer',
    expectTurnKind: 'unavailable',
    expectConfirmedClosed: false,
    expectWarning: 'state.unavailable',
    expectReads: 'positive',
  }),
  Object.freeze({
    section: 'Scenario 7 — Authorization Denied (Real HTTP 403, Zero Reads)',
    input: '/scenario authz-denied',
    expectOutcomeKind: 'scenario_selected',
  }),
  Object.freeze({
    input: 'Is my garage closed?',
    expectOutcomeKind: 'answer',
    expectTurnKind: 'unauthorized',
    expectConfirmedClosed: false,
    expectReads: 0,
  }),
  Object.freeze({
    section:
      'Scenario 8 — Authorization Unavailable (OpenFGA Fault Mode, Real HTTP 503, Zero Reads)',
    input: '/scenario authz-unavailable',
    expectOutcomeKind: 'scenario_selected',
  }),
  Object.freeze({
    input: 'Is my garage closed?',
    expectOutcomeKind: 'answer',
    expectTurnKind: 'degraded',
    expectConfirmedClosed: false,
    expectReads: 0,
  }),
  Object.freeze({
    section: 'Scenario 9 — Multiple Garage Doors (Zero Guessing + Named Door Queries)',
    input: '/scenario multi-door',
    expectOutcomeKind: 'scenario_selected',
  }),
  Object.freeze({
    input: 'Is my garage closed?',
    expectOutcomeKind: 'answer',
    expectTurnKind: 'clarification_needed',
    expectConfirmedClosed: false,
    expectReads: 0,
  }),
  Object.freeze({
    input: 'Is the left garage door closed?',
    expectOutcomeKind: 'answer',
    expectTurnKind: 'fresh_closed',
    expectConfirmedClosed: true,
    expectReads: 'positive',
  }),
  Object.freeze({
    input: 'Is the right garage door open?',
    expectOutcomeKind: 'answer',
    expectTurnKind: 'fresh_open',
    expectConfirmedClosed: false,
    expectReads: 'positive',
  }),
  Object.freeze({
    section: 'Additional Controls — Audit Buffering & Read-Only Refusals',
    input: '/scenario audit-buffered',
    expectOutcomeKind: 'scenario_selected',
  }),
  Object.freeze({
    input: 'Is my garage closed?',
    expectOutcomeKind: 'answer',
    expectTurnKind: 'fresh_closed',
    expectConfirmedClosed: true,
    expectWarning: 'audit.buffered',
    expectReads: 'positive',
  }),
  Object.freeze({
    input: 'Open the garage door',
    expectOutcomeKind: 'answer',
    expectTurnKind: 'refused_ungranted',
    expectConfirmedClosed: false,
    expectReads: 0,
  }),
  Object.freeze({
    input: 'Check cover.main_garage_door',
    expectOutcomeKind: 'answer',
    expectTurnKind: 'refused_ungranted',
    expectConfirmedClosed: false,
    expectReads: 0,
  }),
  Object.freeze({
    input: '/quit',
    expectOutcomeKind: 'exit',
  }),
])

/**
 * Deterministic walkthrough exercising BOTH garage-door AND solar-generation
 * questions in the same interactive session (R0 v1.1.0), all solar telemetry
 * scenarios, authz denial (0 upstream reads), and battery/load refusals over
 * real loopback HTTP.
 */
export const SOLAR_WALKTHROUGH_STEPS = Object.freeze([
  Object.freeze({
    section: 'Step 0 — Select Home Status Agent (R0 v1.1.0)',
    input: '/agent home-status',
    expectOutcomeKind: 'agent_selected',
  }),
  Object.freeze({
    section: 'Step 1 — Garage + Solar in the Same Interactive Session',
    input: 'Is my garage closed?',
    expectOutcomeKind: 'answer',
    expectTurnKind: 'fresh_closed',
    expectConfirmedClosed: true,
    expectReads: 'positive',
  }),
  Object.freeze({
    input: 'How much solar am I generating right now?',
    expectOutcomeKind: 'answer',
    expectTurnKind: 'solar_fresh',
    expectConfirmedClosed: false,
    expectReads: 'positive',
  }),
  Object.freeze({
    input: '/audit',
    expectOutcomeKind: 'audit',
  }),
  Object.freeze({
    section: 'Solar Scenario 2 — Confirmed Zero Generation (Nighttime 0 W)',
    input: '/scenario solar-zero',
    expectOutcomeKind: 'scenario_selected',
  }),
  Object.freeze({
    input: 'How much solar am I generating right now?',
    expectOutcomeKind: 'answer',
    expectTurnKind: 'solar_fresh',
    expectConfirmedClosed: false,
    expectReads: 'positive',
  }),
  Object.freeze({
    section: 'Solar Scenario 3 — Missing/Null Solar Telemetry (unknown, NEVER 0 W)',
    input: '/scenario solar-missing',
    expectOutcomeKind: 'scenario_selected',
  }),
  Object.freeze({
    input: 'How much solar am I generating right now?',
    expectOutcomeKind: 'answer',
    expectTurnKind: 'solar_unknown',
    expectConfirmedClosed: false,
    expectWarning: 'state.unknown',
    expectReads: 'positive',
  }),
  Object.freeze({
    section: 'Solar Scenario 4 — Stale Solar Observation (known + stale + freshness.stale)',
    input: '/scenario solar-stale',
    expectOutcomeKind: 'scenario_selected',
  }),
  Object.freeze({
    input: 'What is my current solar generation?',
    expectOutcomeKind: 'answer',
    expectTurnKind: 'solar_stale',
    expectConfirmedClosed: false,
    expectWarning: 'freshness.stale',
    expectReads: 'positive',
  }),
  Object.freeze({
    section: 'Solar Scenario 5 — Future Timestamp Skew (unknown, NEVER fresh)',
    input: '/scenario solar-future-skew',
    expectOutcomeKind: 'scenario_selected',
  }),
  Object.freeze({
    input: 'How many watts of solar am I producing?',
    expectOutcomeKind: 'answer',
    expectTurnKind: 'solar_unknown',
    expectConfirmedClosed: false,
    expectWarning: 'state.unknown',
    expectReads: 'positive',
  }),
  Object.freeze({
    section: 'Solar Scenario 6 — Telemetry Provider Unavailable (HTTP 500 -> unavailable)',
    input: '/scenario solar-unavailable',
    expectOutcomeKind: 'scenario_selected',
  }),
  Object.freeze({
    input: 'How much solar am I generating right now?',
    expectOutcomeKind: 'answer',
    expectTurnKind: 'solar_unavailable',
    expectConfirmedClosed: false,
    expectWarning: 'state.unavailable',
    expectReads: 'positive',
  }),
  Object.freeze({
    section: 'Solar Scenario 7 — Authorization Denied (Real HTTP 403, Zero Upstream Reads)',
    input: '/scenario solar-authz-denied',
    expectOutcomeKind: 'scenario_selected',
  }),
  Object.freeze({
    input: 'How much solar am I generating right now?',
    expectOutcomeKind: 'answer',
    expectTurnKind: 'unauthorized',
    expectConfirmedClosed: false,
    expectReads: 0,
  }),
  Object.freeze({
    section: 'Solar Scenario 8 — Malformed Upstream JSON (unavailable, NEVER 0 W)',
    input: '/scenario solar-malformed',
    expectOutcomeKind: 'scenario_selected',
  }),
  Object.freeze({
    input: 'How much solar am I generating right now?',
    expectOutcomeKind: 'answer',
    expectTurnKind: 'solar_unavailable',
    expectConfirmedClosed: false,
    expectWarning: 'state.unavailable',
    expectReads: 'positive',
  }),
  Object.freeze({
    section: 'Solar Scenario 9 — Battery/Solar Control & Excluded Load Refusals (0 Reads)',
    input: '/scenario solar-generating',
    expectOutcomeKind: 'scenario_selected',
  }),
  Object.freeze({
    input: 'Export my battery',
    expectOutcomeKind: 'answer',
    expectTurnKind: 'refused_ungranted',
    expectConfirmedClosed: false,
    expectReads: 0,
  }),
  Object.freeze({
    input: 'Change backup reserve to 30%',
    expectOutcomeKind: 'answer',
    expectTurnKind: 'refused_ungranted',
    expectConfirmedClosed: false,
    expectReads: 0,
  }),
  Object.freeze({
    input: 'What is my household load right now?',
    expectOutcomeKind: 'answer',
    expectTurnKind: 'refused_ungranted',
    expectConfirmedClosed: false,
    expectReads: 0,
  }),
  Object.freeze({
    input: '/quit',
    expectOutcomeKind: 'exit',
  }),
])

/**
 * Spawns the offline control-plane scenario server as a separate OS child
 * process and exposes a JSON-lines IPC client ONLY for scenario switching,
 * sanitized audit/metrics queries, and clean shutdown.
 */
export async function createOfflineScenarioServerClient(options = {}) {
  const initialScenario = options.initialScenario ?? 'closed'
  if (!existsSync(SERVER_ENTRY)) {
    throw new Error(
      `Offline scenario server build artifact is missing at ${SERVER_ENTRY}. ` +
        'Run `pnpm --filter @secure-home/control-plane... run build` first.',
    )
  }

  const child = spawn(process.execPath, [SERVER_ENTRY, `--scenario=${initialScenario}`], {
    cwd: REPO_ROOT,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env },
  })

  const stderrChunks = []
  let stderrBytes = 0
  let stderrTruncated = false
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => {
    if (stderrTruncated) {
      return
    }
    const chunkBytes = Buffer.byteLength(chunk, 'utf8')
    if (stderrBytes + chunkBytes > MAX_STDERR_BYTES) {
      const remaining = Math.max(0, MAX_STDERR_BYTES - stderrBytes)
      if (remaining > 0) {
        stderrChunks.push(Buffer.from(chunk, 'utf8').subarray(0, remaining).toString('utf8'))
      }
      stderrChunks.push('\n[stderr truncated]\n')
      stderrBytes = MAX_STDERR_BYTES
      stderrTruncated = true
      return
    }
    stderrChunks.push(chunk)
    stderrBytes += chunkBytes
  })

  // Prevent unhandled EPIPE / broken-pipe errors when writing to a dying child.
  child.stdin.on('error', () => {
    // Handled via fail-fast sendCommand checks and exitPromise rejection.
  })

  const pending = new Map()
  let nextRequestId = 1
  let currentScenario = undefined
  let availableScenarios = []
  let activeSessionCredential = ''
  const issuedCredentials = new Set()
  let childExited = false

  let readyResolve
  let readyReject
  const readyPromise = new Promise((resolveReady, rejectReady) => {
    readyResolve = resolveReady
    readyReject = rejectReady
  })

  let readySettled = false
  const stdoutRl = createInterface({
    input: child.stdout,
    crlfDelay: Infinity,
  })

  stdoutRl.on('line', (line) => {
    const trimmed = line.trim()
    if (trimmed.length === 0) return

    const msg = parseSafeIpcObject(trimmed)
    if (msg === undefined) {
      return
    }

    if (msg.type === 'ready' && !readySettled) {
      readySettled = true
      currentScenario = msg.scenario
      availableScenarios = Array.isArray(msg.scenarios) ? msg.scenarios : []
      activeSessionCredential = typeof msg.sessionToken === 'string' ? msg.sessionToken : ''
      if (activeSessionCredential.length > 0) {
        issuedCredentials.add(activeSessionCredential)
      }
      readyResolve({
        baseUrl: msg.baseUrl,
        scenario: currentScenario,
        scenarios: availableScenarios,
      })
      return
    }

    if (typeof msg.id === 'string' && pending.has(msg.id)) {
      const waiter = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.ok === true) {
        waiter.resolve(msg)
      } else {
        waiter.reject(
          new Error(
            typeof msg.error === 'string' ? msg.error : 'Offline scenario server IPC error.',
          ),
        )
      }
    }
  })

  const exitPromise = new Promise((resolveExit) => {
    child.once('exit', (code, signal) => {
      childExited = true
      if (!readySettled) {
        readySettled = true
        readyReject(
          new Error(
            `Offline scenario server exited before ready (code=${String(code)}, signal=${String(signal)}): ${stderrChunks.join('')}`,
          ),
        )
      }
      for (const waiter of pending.values()) {
        waiter.reject(new Error('Offline scenario server exited before replying to IPC request.'))
      }
      pending.clear()
      resolveExit({ code, signal })
    })
  })

  child.once('error', (error) => {
    childExited = true
    if (!readySettled) {
      readySettled = true
      readyReject(error)
    }
    for (const waiter of pending.values()) {
      waiter.reject(error)
    }
    pending.clear()
  })

  const readyTimeout = setTimeout(() => {
    if (!readySettled) {
      readySettled = true
      child.kill('SIGTERM')
      readyReject(
        new Error(
          `Timed out waiting for offline scenario server to start: ${stderrChunks.join('')}`,
        ),
      )
    }
  }, 15_000)

  let readyInfo
  try {
    readyInfo = await readyPromise
  } finally {
    clearTimeout(readyTimeout)
  }

  const isChildWritable = () =>
    !childExited &&
    child.exitCode === null &&
    child.signalCode === null &&
    !child.stdin.destroyed &&
    child.stdin.writable

  const sendCommand = (cmd, payload = {}) => {
    if (!isChildWritable()) {
      return Promise.reject(
        new Error(`Offline scenario server is not running; cannot send "${cmd}".`),
      )
    }
    const id = String(nextRequestId)
    nextRequestId += 1
    return new Promise((resolveCmd, rejectCmd) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        rejectCmd(new Error(`IPC command "${cmd}" timed out.`))
      }, 10_000)
      pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer)
          resolveCmd(value)
        },
        reject: (err) => {
          clearTimeout(timer)
          rejectCmd(err)
        },
      })
      try {
        child.stdin.write(`${JSON.stringify({ id, cmd, ...payload })}\n`, (writeErr) => {
          if (writeErr !== null && writeErr !== undefined && pending.has(id)) {
            const waiter = pending.get(id)
            pending.delete(id)
            waiter.reject(writeErr)
          }
        })
      } catch (writeErr) {
        if (pending.has(id)) {
          const waiter = pending.get(id)
          pending.delete(id)
          waiter.reject(writeErr)
        }
      }
    })
  }

  let closePromise = undefined
  const close = () => {
    if (closePromise !== undefined) {
      return closePromise
    }
    closePromise = (async () => {
      if (isChildWritable()) {
        try {
          await sendCommand('shutdown')
        } catch {
          // Child may already be shutting down or terminated.
        }
        try {
          child.stdin.end()
        } catch {
          // Ignore already-closed stdin.
        }
      }

      if (childExited || child.exitCode !== null || child.signalCode !== null) {
        stdoutRl.close()
        return await exitPromise
      }

      let sigkillTimer = undefined
      const sigtermTimer = setTimeout(() => {
        if (!childExited && child.exitCode === null && child.signalCode === null) {
          child.kill('SIGTERM')
          sigkillTimer = setTimeout(() => {
            if (!childExited && child.exitCode === null && child.signalCode === null) {
              child.kill('SIGKILL')
            }
          }, 2_000)
        }
      }, 2_000)
      try {
        return await exitPromise
      } finally {
        clearTimeout(sigtermTimer)
        if (sigkillTimer !== undefined) {
          clearTimeout(sigkillTimer)
        }
        stdoutRl.close()
      }
    })()
    return closePromise
  }

  const scenarioController = {
    listScenarios() {
      return availableScenarios
    },
    getCurrentScenario() {
      return currentScenario
    },
    async selectScenario(scenarioId) {
      const reply = await sendCommand('set_scenario', { scenarioId })
      currentScenario = reply.scenario
      if (typeof reply.sessionToken === 'string' && reply.sessionToken.length > 0) {
        activeSessionCredential = reply.sessionToken
        issuedCredentials.add(activeSessionCredential)
      }
      return currentScenario
    },
    async getAuditSummary(correlationId) {
      const reply = await sendCommand('get_audit_summary', { correlationId })
      return reply.summary
    },
  }

  return {
    pid: child.pid,
    baseUrl: readyInfo.baseUrl,
    scenarioController,
    getSessionCredential: () => activeSessionCredential,
    getIssuedCredentials: () => [...issuedCredentials],
    getMetrics: async () => {
      const reply = await sendCommand('get_metrics')
      return reply.metrics
    },
    close,
  }
}

function createPipedLineReader(input, writeLine) {
  const queue = []
  let closed = false
  let pendingResolve = undefined

  const rl = createInterface({
    input,
    crlfDelay: Infinity,
  })

  const finish = () => {
    if (closed) {
      return
    }
    closed = true
    if (pendingResolve !== undefined) {
      const resolveNext = pendingResolve
      pendingResolve = undefined
      resolveNext(null)
    }
  }

  rl.on('line', (line) => {
    if (closed) {
      return
    }
    if (pendingResolve !== undefined) {
      const resolveNext = pendingResolve
      pendingResolve = undefined
      resolveNext(line)
    } else {
      queue.push(line)
    }
  })

  rl.on('close', finish)

  return {
    readLine(prompt) {
      return new Promise((resolveLine) => {
        if (queue.length > 0) {
          const next = queue.shift()
          writeLine(`${prompt}${next}`)
          resolveLine(next)
          return
        }
        if (closed) {
          resolveLine(null)
          return
        }
        pendingResolve = (value) => {
          if (value !== null) {
            writeLine(`${prompt}${value}`)
          }
          resolveLine(value)
        }
      })
    },
    close() {
      finish()
      rl.close()
      if (typeof input.pause === 'function') {
        input.pause()
      }
    },
  }
}

function createTtyLineReader(input, output) {
  const rl = createInterface({
    input,
    output,
    terminal: true,
  })

  let closed = false
  rl.on('close', () => {
    closed = true
  })
  rl.on('SIGINT', () => {
    rl.close()
  })

  return {
    readLine(prompt) {
      if (closed) {
        return Promise.resolve(null)
      }
      return new Promise((resolveLine) => {
        const onClose = () => {
          resolveLine(null)
        }
        rl.once('close', onClose)
        rl.question(prompt, (answer) => {
          rl.off('close', onClose)
          resolveLine(answer)
        })
      })
    },
    close() {
      if (!closed) {
        closed = true
        rl.close()
      }
      if (typeof input.pause === 'function') {
        input.pause()
      }
    },
  }
}

const USAGE_LINES = Object.freeze([
  'Usage: pnpm run demo:home-status [-- [options]]',
  'Options:',
  '  --walkthrough        Run scripted walkthrough covering all 9 garage scenarios over real HTTP',
  '  --solar-walkthrough  Run scripted walkthrough covering garage + solar generation scenarios over real HTTP',
  '  --scenario <name>    Initial synthetic household scenario (default: closed)',
  '  --agent <id>         Pre-select an agent at startup (e.g. home-status)',
  '  --help, -h           Show this help message',
])

export function parseCliArgs(argv) {
  let walkthrough = false
  let solarWalkthrough = false
  let initialScenario = 'closed'
  let initialAgentId = undefined
  let help = false

  const primaryScenarios = INTERACTIVE_SCENARIO_CATALOG.filter((entry) => entry.primary)
    .map((entry) => entry.id)
    .join(', ')
  const validAgentIds = AVAILABLE_INTERACTIVE_AGENTS.map((agent) => agent.id)

  const validateScenarioValue = (rawValue) => {
    const trimmed = typeof rawValue === 'string' ? rawValue.trim() : ''
    if (trimmed.length === 0 || trimmed.startsWith('-')) {
      return { ok: false, error: 'Option "--scenario" requires a valid scenario name.' }
    }
    const resolved = resolveInteractiveScenarioId(trimmed, INTERACTIVE_SCENARIO_CATALOG)
    if (resolved === undefined) {
      return {
        ok: false,
        error: `Unknown scenario "${trimmed}". Primary scenarios: ${primaryScenarios}.`,
      }
    }
    return { ok: true, value: resolved }
  }

  const validateAgentValue = (rawValue) => {
    const trimmed = typeof rawValue === 'string' ? rawValue.trim() : ''
    if (trimmed.length === 0 || trimmed.startsWith('-')) {
      return { ok: false, error: 'Option "--agent" requires a valid agent identifier.' }
    }
    const normalized = trimmed.toLowerCase()
    if (!validAgentIds.includes(normalized)) {
      return {
        ok: false,
        error: `Unknown agent "${trimmed}". Available agents: ${validAgentIds.join(', ')}.`,
      }
    }
    return { ok: true, value: normalized }
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--') {
      continue
    }
    if (arg === '--walkthrough') {
      walkthrough = true
      continue
    }
    if (arg === '--solar-walkthrough') {
      solarWalkthrough = true
      continue
    }
    if (arg === '--help' || arg === '-h') {
      help = true
      continue
    }
    if (arg.startsWith('--scenario=')) {
      const checked = validateScenarioValue(arg.slice('--scenario='.length))
      if (!checked.ok) return checked
      initialScenario = checked.value
      continue
    }
    if (arg === '--scenario') {
      const checked = validateScenarioValue(argv[i + 1])
      if (!checked.ok) return checked
      initialScenario = checked.value
      i += 1
      continue
    }
    if (arg.startsWith('--agent=')) {
      const checked = validateAgentValue(arg.slice('--agent='.length))
      if (!checked.ok) return checked
      initialAgentId = checked.value
      continue
    }
    if (arg === '--agent') {
      const checked = validateAgentValue(argv[i + 1])
      if (!checked.ok) return checked
      initialAgentId = checked.value
      i += 1
      continue
    }
    return { ok: false, error: `Unknown argument "${String(arg)}".` }
  }

  if ((walkthrough || solarWalkthrough) && initialAgentId !== undefined) {
    return {
      ok: false,
      error:
        'Conflicting options: walkthrough modes cannot be combined with "--agent" because walkthrough exercises explicit agent selection from an unselected state.',
    }
  }
  if (walkthrough && solarWalkthrough) {
    return {
      ok: false,
      error: 'Conflicting options: choose either "--walkthrough" or "--solar-walkthrough".',
    }
  }

  return {
    ok: true,
    walkthrough,
    solarWalkthrough,
    initialScenario,
    initialAgentId,
    help,
  }
}

function checkOutputForLeaks(outputLines, issuedCredentials) {
  const joined = outputLines.join('\n')
  const leaks = []
  for (const sentinel of RAW_SUBSTRATE_SENTINELS) {
    if (joined.includes(sentinel)) {
      leaks.push(`raw_ha_entity:${sentinel}`)
    }
  }
  for (const credential of issuedCredentials) {
    if (credential.length > 0 && joined.includes(credential)) {
      leaks.push('bearer_credential')
    }
  }
  if (joined.includes('Bearer ')) {
    leaks.push('bearer_header')
  }
  return leaks
}

/**
 * Runs the interactive Home Status CLI (or `--walkthrough` scripted mode)
 * against a freshly spawned offline governed control-plane child process.
 */
export async function runHomeStatusCli(argv = process.argv.slice(2), streams = {}) {
  const stdout = streams.stdout ?? process.stdout
  const stderr = streams.stderr ?? process.stderr
  const stdin = streams.stdin ?? process.stdin

  const outputLines = []
  const writeLine = (line) => {
    outputLines.push(line)
    stdout.write(`${line}\n`)
  }

  const args = parseCliArgs(argv)
  if (!args.ok) {
    stderr.write(`Error: ${args.error}\n`)
    for (const line of USAGE_LINES) {
      stderr.write(`${line}\n`)
    }
    return { exitCode: 2, outputLines }
  }

  if (args.help) {
    for (const line of USAGE_LINES) {
      writeLine(line)
    }
    return { exitCode: 0, outputLines }
  }

  let signalAborted = false
  let activeReader = undefined
  let serverClient = undefined

  const onSignal = () => {
    if (signalAborted) {
      return
    }
    signalAborted = true
    activeReader?.close()
    if (typeof stdin.pause === 'function') {
      stdin.pause()
    }
    if (serverClient !== undefined) {
      void serverClient.close()
    }
  }
  process.once('SIGINT', onSignal)
  process.once('SIGTERM', onSignal)

  try {
    serverClient = await createOfflineScenarioServerClient({
      initialScenario: args.initialScenario,
    })

    if (signalAborted) {
      return { exitCode: 0, outputLines }
    }

    const session = createInteractiveHomeStatusSession({
      baseUrl: serverClient.baseUrl,
      tokenProvider: () => serverClient.getSessionCredential(),
      scenarioController: serverClient.scenarioController,
      ...(args.initialAgentId !== undefined ? { initialAgentId: args.initialAgentId } : {}),
    })

    if (args.walkthrough || args.solarWalkthrough) {
      const steps = args.solarWalkthrough ? SOLAR_WALKTHROUGH_STEPS : DEFAULT_WALKTHROUGH_STEPS
      for (const line of formatWelcomeLines(session.getStatus())) {
        writeLine(line)
      }
      writeLine(
        `Control-plane loopback endpoints: ${serverClient.baseUrl}/v1/garage/doors/{doorId}/state & ${serverClient.baseUrl}/v1/energy/solar/{meterId}/state`,
      )
      writeLine(
        args.solarWalkthrough
          ? 'Mode: deterministic solar + garage walkthrough across all solar telemetry scenarios & refusals'
          : 'Mode: deterministic walkthrough across all 9 required synthetic scenarios + refusals',
      )
      writeLine('')

      const failures = []
      let httpTurns = 0

      for (const step of steps) {
        if (signalAborted) {
          return { exitCode: 0, outputLines }
        }
        if (step.section !== undefined) {
          writeLine(`--- ${step.section} ---`)
        }
        const status = session.getStatus()
        const promptTag = `[${status.selectedAgent?.id ?? 'no-agent'} | ${status.scenario.scenarioId}] > `
        writeLine(`${promptTag}${step.input}`)

        const outcome = await processReplLine(session, step.input)
        for (const line of outcome.lines) {
          writeLine(line)
        }

        if (step.expectOutcomeKind !== undefined && outcome.kind !== step.expectOutcomeKind) {
          failures.push(
            `Input "${step.input}": expected outcome "${step.expectOutcomeKind}", got "${outcome.kind}"`,
          )
        }
        if (step.expectTurnKind !== undefined) {
          if (outcome.turn === undefined) {
            failures.push(`Input "${step.input}": expected a turn record, got undefined`)
          } else {
            if (outcome.turn.outcomeKind !== step.expectTurnKind) {
              failures.push(
                `Input "${step.input}" (${outcome.turn.scenarioId}): expected turn kind "${step.expectTurnKind}", got "${outcome.turn.outcomeKind}"`,
              )
            }
            if (
              step.expectConfirmedClosed !== undefined &&
              outcome.turn.confirmedClosed !== step.expectConfirmedClosed
            ) {
              failures.push(
                `Input "${step.input}": expected confirmedClosed=${String(step.expectConfirmedClosed)}, got ${String(outcome.turn.confirmedClosed)}`,
              )
            }
            if (
              step.expectWarning !== undefined &&
              !outcome.turn.warnings.some((w) => w.code === step.expectWarning)
            ) {
              failures.push(
                `Input "${step.input}": expected warning "${step.expectWarning}", got [${outcome.turn.warnings.map((w) => w.code).join(', ')}]`,
              )
            }
            if (step.expectReads !== undefined) {
              const actualReads = outcome.turn.auditSummary?.substrateReadCount ?? 0
              if (step.expectReads === 'positive') {
                if (actualReads <= 0) {
                  failures.push(
                    `Input "${step.input}" (${outcome.turn.scenarioId}): expected positive reads, got ${String(actualReads)}`,
                  )
                }
              } else if (actualReads !== step.expectReads) {
                failures.push(
                  `Input "${step.input}" (${outcome.turn.scenarioId}): expected reads=${String(step.expectReads)}, got ${String(actualReads)}`,
                )
              }
            }
            if ((outcome.turn.auditSummary?.eventTypes.length ?? 0) > 0) {
              httpTurns += 1
            }
          }
        }
        writeLine('')
      }

      const metrics = await serverClient.getMetrics()
      // Ignore the intentional user input prompt "Check cover.main_garage_door"
      // when scanning assistant/system output lines for substrate leakage.
      const nonUserOutputLines = outputLines.filter((line) => !line.includes('] > Check cover.'))
      const leaks = checkOutputForLeaks(nonUserOutputLines, serverClient.getIssuedCredentials())

      if (!metrics.zeroActuationCommands) {
        failures.push(
          `Unexpected non-read-only HA commands detected: ${metrics.receivedHaCommandTypes.join(', ')}`,
        )
      }
      if (metrics.zeroActuationGridwise === false) {
        failures.push('Unexpected non-GET or non-/status/current Gridwise request detected.')
      }
      if (leaks.length > 0) {
        failures.push(`Sensitive leakage detected in CLI output: ${leaks.join(', ')}`)
      }

      writeLine('=== Walkthrough Verification Summary ===')
      writeLine(
        `Status: ${failures.length === 0 ? 'PASS' : 'FAIL'} | ` +
          `Turns=${String(session.getHistory().length)} | ` +
          `RealHTTPRequests=${String(httpTurns)} | ` +
          `TotalSubstrateReads=${String(metrics.totalSubstrateReads)} | ` +
          `TotalSolarReads=${String(metrics.totalSolarReads ?? 0)} | ` +
          `ZeroActuationHA=${String(metrics.zeroActuationCommands)} | ` +
          `ZeroActuationGridwise=${String(metrics.zeroActuationGridwise ?? true)} | ` +
          `ZeroLeakage=${String(leaks.length === 0)}`,
      )
      writeLine(
        `Observed HA WebSocket commands (read-only allowlist): [${metrics.receivedHaCommandTypes.join(', ')}]`,
      )

      if (failures.length > 0) {
        for (const failure of failures) {
          writeLine(`FAIL: ${failure}`)
        }
        return { exitCode: 1, outputLines }
      }
      return { exitCode: 0, outputLines }
    }

    const isTty = Boolean(stdin.isTTY && stdout.isTTY)
    activeReader = isTty
      ? createTtyLineReader(stdin, stdout)
      : createPipedLineReader(stdin, writeLine)

    if (signalAborted) {
      activeReader.close()
      return { exitCode: 0, outputLines }
    }

    try {
      await runInteractiveRepl(session, {
        readLine: (prompt) => activeReader.readLine(prompt),
        writeLine,
      })
    } finally {
      activeReader.close()
      activeReader = undefined
    }

    return { exitCode: 0, outputLines }
  } finally {
    process.off('SIGINT', onSignal)
    process.off('SIGTERM', onSignal)
    if (serverClient !== undefined) {
      await serverClient.close()
    }
  }
}

function isExecutedDirectly() {
  const entryArg = process.argv[1]
  if (entryArg === undefined) {
    return false
  }
  try {
    return realpathSync(resolve(entryArg)) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (isExecutedDirectly()) {
  void runHomeStatusCli()
    .then((result) => {
      process.exitCode = result.exitCode
    })
    .catch((error) => {
      const message = error instanceof Error ? error.message : String(error)
      process.stderr.write(`Interactive Home Status CLI failed: ${message}\n`)
      process.exitCode = 1
    })
}
