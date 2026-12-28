/**
 * Real-process and live-loopback end-to-end tests for GitHub Issue #38
 * (Assignment 9 Track 5 — Interactive Local Text Experience for Home Status).
 *
 * Proves the complete governed path across real OS processes & loopback TCP:
 *   Local Text CLI (`scripts/run-home-status-cli.mjs` + `@secure-home/web`)
 *     -> `HomeStatusAgent` (`@secure-home/agent-home-status`, R0 v1.0.0)
 *     -> `HouseholdAgentSdk` (`@secure-home/agent-sdk`, `FetchAgentSdkTransport`)
 *     -> REAL loopback HTTP `GET /v1/garage/doors/{doorId}/state`
 *     -> `services/control-plane/dist/garage-api/offline-scenario-server.js`
 *        (`#32` authn -> `#33` OpenFGA authz -> `#30` topology -> `#29`/`#31`
 *        HA client + `FakeHomeAssistantServer` -> `#34` `BufferedHouseholdAuditSink`)
 */
import { execFileSync, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  computeExecutionProfileDigest,
  createHomeStatusAgent,
  loadHomeStatusExecutionProfile,
} from '@secure-home/agent-home-status'
import { createFetchAgentSdkTransport, createHouseholdAgentSdk } from '@secure-home/agent-sdk'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'

import {
  OFFLINE_SCENARIO_CATALOG,
  startOfflineScenarioServer,
  type RunningOfflineScenarioServer,
} from './offline-scenario-server.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../../..')
const CLI_SCRIPT = resolve(REPO_ROOT, 'scripts/run-home-status-cli.mjs')
const SERVER_DIST_ENTRY = resolve(
  REPO_ROOT,
  'services/control-plane/dist/garage-api/offline-scenario-server.js',
)
const WEB_DIST_ENTRY = resolve(REPO_ROOT, 'apps/web/dist/index.js')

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
  'energy.solar_generation_w',
  'home_w',
  'battery_w',
  'soc_pct',
  'reserve_pct',
  'grid_export',
])

const activeServers: RunningOfflineScenarioServer[] = []

afterEach(async () => {
  while (activeServers.length > 0) {
    await activeServers.pop()?.close('e2e_test_cleanup')
  }
})

beforeAll(() => {
  // Ensure the pure client bundle exists even if `@secure-home/control-plane`
  // tests are run standalone right after a clean-dist wipe.
  if (!existsSync(WEB_DIST_ENTRY)) {
    execFileSync('pnpm', ['--filter', '@secure-home/web', 'run', 'build'], {
      cwd: REPO_ROOT,
      stdio: 'pipe',
    })
  }
})

function runCliProcess(
  args: readonly string[],
  stdinText?: string,
  timeoutMs = 25_000,
): Promise<{
  readonly code: number | null
  readonly signal: NodeJS.Signals | null
  readonly stdout: string
  readonly stderr: string
}> {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(process.execPath, [CLI_SCRIPT, ...args], {
      cwd: REPO_ROOT,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env },
    })

    const outChunks: string[] = []
    const errChunks: string[] = []
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => outChunks.push(chunk))
    child.stderr.on('data', (chunk: string) => errChunks.push(chunk))

    const timer = setTimeout(() => {
      child.kill('SIGTERM')
      rejectRun(new Error(`CLI process timed out after ${String(timeoutMs)}ms`))
    }, timeoutMs)

    child.once('error', (error) => {
      clearTimeout(timer)
      rejectRun(error)
    })

    child.once('exit', (code, signal) => {
      clearTimeout(timer)
      resolveRun({
        code,
        signal,
        stdout: outChunks.join(''),
        stderr: errChunks.join(''),
      })
    })

    if (stdinText !== undefined) {
      child.stdin.write(stdinText)
    }
    child.stdin.end()
  })
}

function assertCleanCliOutput(stdout: string, ignoreUserPromptLines = false): void {
  const lines = stdout
    .split('\n')
    .filter(
      (line) =>
        !ignoreUserPromptLines ||
        (!line.includes('] > Check cover.') && !line.includes('] > Check energy.')),
    )
  const filtered = lines.join('\n')

  for (const sentinel of RAW_SUBSTRATE_SENTINELS) {
    expect(filtered, `CLI output must not leak raw HA entity ID "${sentinel}"`).not.toContain(
      sentinel,
    )
  }
  expect(filtered).not.toContain('Bearer ')
  expect(filtered).not.toMatch(/eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{10,}/)
  expect(filtered).not.toContain('parent_home')
  expect(filtered).not.toContain('delegated_to')
}

describe('Interactive Home Status CLI — Real-Process & Loopback E2E (Issue #38)', () => {
  it('executes the real-process --walkthrough across all 9 scenarios over loopback HTTP with zero leaks and zero actuation', async () => {
    const result = await runCliProcess(['--walkthrough'])

    expect(result.stderr).toBe('')
    expect(result.code).toBe(0)
    expect(result.signal).toBeNull()

    expect(result.stdout).toContain('Status: PASS')
    expect(result.stdout).toContain('ZeroActuationHA=true')
    expect(result.stdout).toContain('ZeroActuationGridwise=true')
    expect(result.stdout).toContain('ZeroLeakage=true')

    // Verify all 9 primary scenarios plus refusal & audit buffering markers appeared.
    expect(result.stdout).toContain('Yes, the Main Garage Door is closed')
    expect(result.stdout).toContain('No, the Main Garage Door is open')
    expect(result.stdout).toContain('currently opening')
    expect(result.stdout).toContain('stopped or partially open')
    expect(result.stdout).toContain('sensors reported conflicting readings')
    expect(result.stdout).toContain('current state is unknown')
    expect(result.stdout).toContain('exceeds the freshness window')
    expect(result.stdout).toContain('state is currently unavailable')
    expect(result.stdout).toContain('access was denied by household authorization policy')
    expect(result.stdout).toContain('operating in a degraded fail-closed state')
    expect(result.stdout).toContain('multiple garage doors are configured')
    expect(result.stdout).toContain('Yes, the Left Garage Door is closed')
    expect(result.stdout).toContain('Yes, the Right Garage Door is open')
    expect(result.stdout).toContain('audit.buffered')
    expect(result.stdout).toContain('does not have actuation capability')
    expect(result.stdout).toContain('raw device-substrate entity identifiers are not accepted')

    assertCleanCliOutput(result.stdout, true)
  })

  it('executes the real-process --solar-walkthrough covering garage + all solar scenarios over loopback HTTP with zero leaks and zero actuation', async () => {
    const result = await runCliProcess(['--solar-walkthrough'])

    expect(result.stderr).toBe('')
    expect(result.code).toBe(0)
    expect(result.signal).toBeNull()

    expect(result.stdout).toContain('Status: PASS')
    expect(result.stdout).toContain('ZeroActuationHA=true')
    expect(result.stdout).toContain('ZeroActuationGridwise=true')
    expect(result.stdout).toContain('ZeroLeakage=true')
    expect(result.stdout).toContain('v1.1.0')

    // Garage door + all solar generation outcomes in the exact same session
    expect(result.stdout).toContain('Yes, the Main Garage Door is closed')
    expect(result.stdout).toContain('4,250 W')
    expect(result.stdout).toContain('4.25 kW')
    expect(result.stdout).toContain('0 W (0 kW)')
    expect(result.stdout).toContain(
      'Outcome: solar_unknown | confirmedClosed=false | scenario=solar-missing',
    )
    expect(result.stdout).toContain(
      'Outcome: solar_stale | confirmedClosed=false | scenario=solar-stale',
    )
    expect(result.stdout).toContain('freshness.stale')
    expect(result.stdout).toContain(
      'Outcome: solar_unknown | confirmedClosed=false | scenario=solar-future-skew',
    )
    expect(result.stdout).toContain(
      'Outcome: solar_unavailable | confirmedClosed=false | scenario=solar-unavailable',
    )
    expect(result.stdout).toContain(
      'Outcome: unauthorized | confirmedClosed=false | scenario=solar-authz-denied',
    )
    expect(result.stdout).toContain(
      'reads=0 | audit=[household.authn.succeeded -> household.authz.decided]',
    )
    expect(result.stdout).toContain(
      'Outcome: solar_unavailable | confirmedClosed=false | scenario=solar-malformed',
    )
    expect(result.stdout).toContain('Outcome: refused_ungranted')

    assertCleanCliOutput(result.stdout, true)
  })

  it('answers BOTH "Is my garage closed?" and "How much solar am I generating right now?" in one piped interactive session', async () => {
    const commands = [
      '/agent home-status',
      'Is my garage closed?',
      'How much solar am I generating right now?',
      '/scenario solar-zero',
      'How much solar am I generating right now?',
      '/scenario solar-missing',
      'How much solar am I generating right now?',
      '/quit',
    ].join('\n')

    const result = await runCliProcess([], `${commands}\n`)

    expect(result.stderr).toBe('')
    expect(result.code).toBe(0)
    expect(result.signal).toBeNull()
    expect(result.stdout).toContain('Yes, the Main Garage Door is closed')
    expect(result.stdout).toContain('4,250 W (4.25 kW)')
    expect(result.stdout).toContain('0 W (0 kW)')
    expect(result.stdout).toContain(
      'Outcome: solar_unknown | confirmedClosed=false | scenario=solar-missing',
    )

    assertCleanCliOutput(result.stdout)
  })

  it('supports piped interactive sessions with repeated questions, live scenario switches, HA reconnect recovery, and clean /quit', async () => {
    const commands = [
      'Is my garage closed?',
      '/agent unknown',
      '/agent home-status',
      '/scenarios',
      'Is my garage closed?',
      '/audit',
      '/scenario open',
      'Is my garage closed?',
      '/scenario authz-denied',
      'Is my garage closed?',
      '/scenario authz-unavailable',
      'Is my garage closed?',
      '/scenario ha-disconnected',
      'Is my garage closed?',
      '/scenario closed',
      'Is my garage closed?',
      '/scenario multi-door',
      'Is my garage closed?',
      'Is the left garage door closed?',
      'Is the right garage door open?',
      '/status',
      '/quit',
    ].join('\n')

    const result = await runCliProcess([], `${commands}\n`)

    expect(result.stderr).toBe('')
    expect(result.code).toBe(0)
    expect(result.signal).toBeNull()

    expect(result.stdout).toContain('No agent is currently selected')
    expect(result.stdout).toContain('Unknown agent "unknown"')
    expect(result.stdout).toContain('Selected agent: Home Status Agent (home-status)')
    expect(result.stdout).toContain('Synthetic household scenarios (9 primary):')
    expect(result.stdout).toContain('Last turn (#1) sanitized audit & run evidence:')
    expect(result.stdout).toContain('Outcome: fresh_open | confirmedClosed=false | scenario=open')
    expect(result.stdout).toContain(
      'Outcome: unauthorized | confirmedClosed=false | scenario=authz-denied',
    )
    expect(result.stdout).toContain(
      'reads=0 | audit=[household.authn.succeeded -> household.authz.decided]',
    )
    expect(result.stdout).toContain(
      'Outcome: degraded | confirmedClosed=false | scenario=authz-unavailable',
    )
    expect(result.stdout).toContain(
      'reads=0 | audit=[household.authn.succeeded -> household.authz.decided -> household.degraded.refused]',
    )
    expect(result.stdout).toContain(
      'Outcome: unavailable | confirmedClosed=false | scenario=ha-disconnected',
    )
    // Reconnect recovery back to fresh closed after ha-disconnected!
    expect(result.stdout).toContain(
      'Outcome: fresh_closed | confirmedClosed=true | scenario=closed',
    )
    expect(result.stdout).toContain(
      'Outcome: clarification_needed | confirmedClosed=false | scenario=multi-door',
    )
    expect(result.stdout).toContain('Yes, the Left Garage Door is closed')
    expect(result.stdout).toContain('Yes, the Right Garage Door is open')
    expect(result.stdout).toContain('Closing interactive Home Status session. Goodbye.')

    assertCleanCliOutput(result.stdout)
  })

  it('proves real HTTP zero-read denials, full causal audit chains, and zero HA actuation through startOfflineScenarioServer', async () => {
    const server = await startOfflineScenarioServer({ initialScenarioId: 'closed' })
    activeServers.push(server)

    expect(OFFLINE_SCENARIO_CATALOG.filter((s) => s.primary)).toHaveLength(9)

    const profile = loadHomeStatusExecutionProfile()
    const profileDigest = computeExecutionProfileDigest(profile)

    const sdk = createHouseholdAgentSdk({
      baseUrl: server.baseUrl,
      tokenProvider: () => server.getActiveSessionToken(),
      transport: createFetchAgentSdkTransport(),
    })

    const askCurrent = async (question: string, tag: string) => {
      const scenario = server.getCurrentScenario()
      const agent = createHomeStatusAgent({
        sdk,
        doorCatalog: scenario.doors,
      })
      const corrId = `corr-e2e-${tag}`
      const res = await agent.ask(question, {
        runId: `run-e2e-${tag}`,
        profile,
        profileDigest,
        delegatedActorSub: scenario.delegatedActorSub,
        correlationId: corrId,
        requestId: `req-e2e-${tag}`,
      })
      const audit = await server.getAuditSummary(corrId)
      return { res, audit }
    }

    // 1. Fresh closed
    const closed = await askCurrent('Is my garage closed?', 'closed')
    expect(closed.res.kind).toBe('fresh_closed')
    expect(closed.res.confirmedClosed).toBe(true)
    expect(closed.audit.substrateReadCount).toBeGreaterThan(0)
    expect(closed.audit.eventTypes).toEqual([
      'household.authn.succeeded',
      'household.authz.decided',
      'household.state.read',
    ])

    // 2. Authorization denied (user:neighbor) -> real HTTP 403, ZERO substrate reads
    await server.setScenario('authz-denied')
    const denied = await askCurrent('Is my garage closed?', 'authz-denied')
    expect(denied.res.kind).toBe('unauthorized')
    expect(denied.res.confirmedClosed).toBe(false)
    if (denied.res.kind === 'unauthorized') {
      expect(denied.res.status).toBe(403)
    }
    expect(denied.audit.substrateReadCount).toBe(0)
    expect(denied.audit.authorizationOutcome).toBe('denied')
    expect(denied.audit.eventTypes).toEqual([
      'household.authn.succeeded',
      'household.authz.decided',
    ])

    // 3. Authorization denied (autonomous undelegated agent) -> real HTTP 403, ZERO reads
    await server.setScenario('authz-undelegated')
    const undelegated = await askCurrent('Is my garage closed?', 'authz-undelegated')
    expect(undelegated.res.kind).toBe('unauthorized')
    expect(undelegated.res.confirmedClosed).toBe(false)
    expect(undelegated.audit.substrateReadCount).toBe(0)
    expect(undelegated.audit.eventTypes).toEqual([
      'household.authn.succeeded',
      'household.authz.decided',
    ])

    // 4. Authorization unavailable (OpenFGA fault mode) -> real HTTP 503, ZERO reads
    await server.setScenario('authz-unavailable')
    const pdpDown = await askCurrent('Is my garage closed?', 'authz-unavailable')
    expect(pdpDown.res.kind).toBe('degraded')
    expect(pdpDown.res.confirmedClosed).toBe(false)
    if (pdpDown.res.kind === 'degraded') {
      expect(pdpDown.res.status).toBe(503)
    }
    expect(pdpDown.audit.substrateReadCount).toBe(0)
    expect(pdpDown.audit.authorizationOutcome).toBe('indeterminate')
    expect(pdpDown.audit.eventTypes).toEqual([
      'household.authn.succeeded',
      'household.authz.decided',
      'household.degraded.refused',
    ])

    // 5. Stale reading -> freshness.stale
    await server.setScenario('stale')
    const stale = await askCurrent('Is my garage closed?', 'stale')
    expect(stale.res.kind).toBe('stale')
    expect(stale.res.confirmedClosed).toBe(false)
    expect(stale.res.warnings.map((w) => w.code)).toContain('freshness.stale')
    expect(stale.audit.substrateReadCount).toBeGreaterThan(0)

    // 6. HA disconnected -> unavailable (dependency_unreachable), then recover cleanly to closed
    await server.setScenario('ha-disconnected')
    const haDown = await askCurrent('Is my garage closed?', 'ha-down')
    expect(haDown.res.kind).toBe('unavailable')
    expect(haDown.res.confirmedClosed).toBe(false)
    expect(haDown.res.warnings.map((w) => w.code)).toContain('state.unavailable')

    await server.setScenario('closed')
    const recovered = await askCurrent('Is my garage closed?', 'ha-recovered')
    expect(recovered.res.kind).toBe('fresh_closed')
    expect(recovered.res.confirmedClosed).toBe(true)

    // 7. Audit buffered -> surfaces audit.buffered warning
    await server.setScenario('audit-buffered')
    const buffered = await askCurrent('Is my garage closed?', 'audit-buffered')
    expect(buffered.res.kind).toBe('fresh_closed')
    expect(buffered.res.warnings.map((w) => w.code)).toContain('audit.buffered')
    expect(buffered.audit.auditBuffered).toBe(true)

    // Verify ZERO actuation commands reached FakeHomeAssistantServer across entire lifecycle.
    const metrics = server.getMetrics()
    expect(metrics.zeroActuationCommands).toBe(true)
    expect(metrics.receivedHaCommandTypes.length).toBeGreaterThan(0)
  })

  it('exits cleanly with code 0 on SIGTERM while interactive REPL awaits open stdin (zero hang, zero orphan server)', async () => {
    const startedAt = Date.now()
    const result = await new Promise<{
      readonly code: number | null
      readonly signal: NodeJS.Signals | null
      readonly stdout: string
      readonly stderr: string
      readonly elapsedMs: number
    }>((resolveRun, rejectRun) => {
      const child = spawn(process.execPath, [CLI_SCRIPT], {
        cwd: REPO_ROOT,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env },
      })

      const outChunks: string[] = []
      const errChunks: string[] = []
      let sigtermSent = false

      const timer = setTimeout(() => {
        child.kill('SIGKILL')
        rejectRun(new Error('CLI hung after SIGTERM instead of exiting cleanly'))
      }, 10_000)

      child.stdout.setEncoding('utf8')
      child.stderr.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        outChunks.push(chunk)
        if (
          !sigtermSent &&
          outChunks.join('').includes('Type /help for commands, /scenarios to inspect scenarios')
        ) {
          sigtermSent = true
          // Intentionally keep child.stdin open to prove SIGTERM tears down readline cleanly.
          child.kill('SIGTERM')
        }
      })
      child.stderr.on('data', (chunk: string) => errChunks.push(chunk))

      child.once('error', (error) => {
        clearTimeout(timer)
        rejectRun(error)
      })
      child.once('exit', (code, signal) => {
        clearTimeout(timer)
        resolveRun({
          code,
          signal,
          stdout: outChunks.join(''),
          stderr: errChunks.join(''),
          elapsedMs: Date.now() - startedAt,
        })
      })
    })

    expect(result.stderr).toBe('')
    expect(result.code).toBe(0)
    expect(result.signal).toBeNull()
    expect(result.elapsedMs).toBeLessThan(8_000)
  })

  it('rejects null, primitive, array, oversized, and prototype-polluting IPC frames without crashing the server', async () => {
    const child = spawn(process.execPath, [SERVER_DIST_ENTRY], {
      cwd: REPO_ROOT,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env },
    })

    const errChunks: string[] = []
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => errChunks.push(chunk))

    const rl = createInterface({ input: child.stdout, crlfDelay: Infinity })
    const lineQueue: string[] = []
    let lineResolver: ((line: string) => void) | undefined
    rl.on('line', (line) => {
      if (lineResolver !== undefined) {
        const next = lineResolver
        lineResolver = undefined
        next(line)
      } else {
        lineQueue.push(line)
      }
    })

    const nextJsonLine = async (): Promise<Record<string, unknown>> => {
      const raw =
        lineQueue.length > 0
          ? (lineQueue.shift() ?? '')
          : await new Promise<string>((resolveLine, rejectLine) => {
              const timer = setTimeout(() => {
                lineResolver = undefined
                rejectLine(new Error('Timed out waiting for IPC reply'))
              }, 5_000)
              lineResolver = (line) => {
                clearTimeout(timer)
                resolveLine(line)
              }
            })
      return JSON.parse(raw) as Record<string, unknown>
    }

    try {
      const ready = await nextJsonLine()
      expect(ready['type']).toBe('ready')

      const oversizedPad = 'x'.repeat(70_000)
      const hostileFrames = [
        'null',
        '[]',
        '123',
        '"just-a-string"',
        'not-json{',
        '{"id":"proto-1","cmd":"get_metrics","__proto__":{"polluted":true}}',
        '{"id":"proto-2","cmd":"get_metrics","nested":{"constructor":{"polluted":true}}}',
        `{"id":"big-1","cmd":"get_metrics","pad":"${oversizedPad}"}`,
      ]

      for (const frame of hostileFrames) {
        child.stdin.write(`${frame}\n`)
        const reply = await nextJsonLine()
        expect(reply['ok'], `hostile frame must return ok:false (${frame.slice(0, 40)})`).toBe(
          false,
        )
        expect(typeof reply['error']).toBe('string')
      }

      // Server must still be alive and handle valid commands cleanly after hostile frames.
      child.stdin.write('{"id":"valid-1","cmd":"get_metrics"}\n')
      const metricsReply = await nextJsonLine()
      expect(metricsReply['id']).toBe('valid-1')
      expect(metricsReply['ok']).toBe(true)

      child.stdin.write('{"id":"bye-1","cmd":"shutdown"}\n')
      const shutdownReply = await nextJsonLine()
      expect(shutdownReply['id']).toBe('bye-1')
      expect(shutdownReply['ok']).toBe(true)

      const exitCode = await new Promise<number | null>((resolveExit) => {
        child.once('exit', (code) => resolveExit(code))
      })
      expect(exitCode).toBe(0)
      expect(errChunks.join('')).toBe('')
    } finally {
      rl.close()
      if (child.exitCode === null) {
        child.kill('SIGKILL')
      }
    }
  })

  it('fails fast without 10s IPC stalls or unhandled EPIPE when the child scenario server dies mid-session', () => {
    const cliUrl = pathToFileURL(CLI_SCRIPT).href
    const probeScript = [
      `import { createOfflineScenarioServerClient } from ${JSON.stringify(cliUrl)};`,
      'const client = await createOfflineScenarioServerClient({ initialScenario: "closed" });',
      'process.kill(client.pid, "SIGKILL");',
      'await new Promise((r) => setTimeout(r, 80));',
      'const t0 = Date.now();',
      'const errors = [];',
      'try { await client.scenarioController.selectScenario("open"); } catch (e) { errors.push(String(e.message)); }',
      'try { await client.getMetrics(); } catch (e) { errors.push(String(e.message)); }',
      'await client.close();',
      'const elapsedMs = Date.now() - t0;',
      'process.stdout.write(JSON.stringify({ elapsedMs, errors }));',
    ].join('\n')

    const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', probeScript], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 10_000,
    })

    const report = JSON.parse(stdout) as {
      readonly elapsedMs: number
      readonly errors: readonly string[]
    }
    expect(report.errors).toHaveLength(2)
    expect(report.errors[0]).toContain('not running')
    expect(report.errors[1]).toContain('not running')
    // Must fail fast (well under 2s), NOT stall 10s per call.
    expect(report.elapsedMs).toBeLessThan(2_000)
  })

  it('fails closed before spawning the child server on invalid CLI arguments, missing/flag-like values, unknown scenarios, and conflicting flags', async () => {
    const invalidCases: ReadonlyArray<{
      readonly label: string
      readonly argv: readonly string[]
      readonly expectedStderr: string
    }> = [
      { label: 'unknown flag', argv: ['--bogus'], expectedStderr: 'Unknown argument "--bogus"' },
      {
        label: 'missing --scenario value',
        argv: ['--scenario'],
        expectedStderr: 'requires a valid scenario name',
      },
      {
        label: 'flag-like --scenario value',
        argv: ['--scenario', '--walkthrough'],
        expectedStderr: 'requires a valid scenario name',
      },
      {
        label: 'unknown --scenario value',
        argv: ['--scenario', 'nonexistent'],
        expectedStderr: 'Unknown scenario "nonexistent"',
      },
      {
        label: 'missing --agent value',
        argv: ['--agent'],
        expectedStderr: 'requires a valid agent identifier',
      },
      {
        label: 'unknown --agent value',
        argv: ['--agent', 'rogue'],
        expectedStderr: 'Unknown agent "rogue"',
      },
      {
        label: 'conflicting --walkthrough + --agent',
        argv: ['--walkthrough', '--agent', 'home-status'],
        expectedStderr: 'Conflicting options',
      },
    ]

    for (const c of invalidCases) {
      const t0 = Date.now()
      const res = await runCliProcess(c.argv)
      const elapsedMs = Date.now() - t0
      expect(res.code, c.label).toBe(2)
      expect(res.stdout, c.label).toBe('')
      expect(res.stderr, c.label).toContain(c.expectedStderr)
      expect(res.stderr, c.label).toContain('Usage:')
      expect(elapsedMs, `${c.label} should fail before spawning child`).toBeLessThan(3_000)
    }

    // Standalone "--" pass-through separator emitted by pnpm must still be accepted.
    const helpRes = await runCliProcess(['--', '--help'])
    expect(helpRes.code).toBe(0)
    expect(helpRes.stderr).toBe('')
    expect(helpRes.stdout).toContain('Usage: pnpm run demo:home-status')
  })

  it('keeps @secure-home/web and offline-scenario-server 23-entry scenario catalogs in exact parity', () => {
    const webUrl = pathToFileURL(WEB_DIST_ENTRY).href
    const stdout = execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { INTERACTIVE_SCENARIO_CATALOG } from ${JSON.stringify(webUrl)}; process.stdout.write(JSON.stringify(INTERACTIVE_SCENARIO_CATALOG));`,
      ],
      {
        cwd: REPO_ROOT,
        encoding: 'utf8',
      },
    )

    const webCatalog = JSON.parse(stdout) as unknown
    expect(OFFLINE_SCENARIO_CATALOG).toHaveLength(23)
    expect(webCatalog).toEqual(OFFLINE_SCENARIO_CATALOG)
  })
})
