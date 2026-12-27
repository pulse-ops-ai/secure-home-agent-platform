import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { Writable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { type ArgumentsHost, HttpException, HttpStatus } from '@nestjs/common'
import { createLogger, createRequestContextStore, REDACTED_VALUE } from '@secure-home/logging'
import { describe, expect, it, vi } from 'vitest'

import { ControlPlaneModule } from './app.module.js'
import { type AuditPort } from './audit/index.js'
import { type AuthorizationPort, isPermit } from './authorization/index.js'
import {
  attachSignalHandlers,
  createControlPlaneApp,
  type RunningControlPlane,
  startControlPlane,
} from './bootstrap.js'
import { type HouseholdStateBoundaryPort } from './household-state/index.js'
import { ProblemDetailsFilter } from './http/index.js'
import { type IdentityBoundaryPort } from './identity/index.js'
import { NestStructuredLogger } from './logging/index.js'
import { CONTROL_PLANE_TOKENS } from './tokens.js'

const here = dirname(fileURLToPath(import.meta.url))
const packageRoot = resolve(here, '..')

function createLogCapture(): {
  stream: Writable
  records: () => Array<Record<string, unknown>>
  raw: () => string
} {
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
    records: () =>
      buffer
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.length > 0)
        .map((l) => JSON.parse(l) as Record<string, unknown>),
  }
}

describe('Control-plane NestJS/Fastify application', () => {
  it('serves /health and /ready, correlates logs without leaking query strings, returns 503 while draining, and shuts down idempotently', async () => {
    const logCapture = createLogCapture()
    const running = await startControlPlane({
      env: {
        CONTROL_PLANE_HOST: '127.0.0.1',
        CONTROL_PLANE_PORT: '0',
        CONTROL_PLANE_ENV: 'test',
        CONTROL_PLANE_LOG_LEVEL: 'info',
      },
      logDestination: logCapture.stream,
    })

    const qsSecretHealth = 'fixture-qs-health-sentinel'
    const qsSecret404 = 'fixture-qs-404-sentinel'

    try {
      expect(running.port).toBeGreaterThan(0)

      // Liveness check with caller-supplied correlation header and sensitive query string
      const healthRes = await fetch(
        `${running.url}/health?access_token=${encodeURIComponent(qsSecretHealth)}`,
        {
          headers: { 'x-correlation-id': 'test-corr-health' },
        },
      )
      expect(healthRes.status).toBe(200)
      expect(healthRes.headers.get('x-correlation-id')).toBe('test-corr-health')
      expect(healthRes.headers.get('x-request-id')).toBeTruthy()
      const healthBody = (await healthRes.json()) as Record<string, unknown>
      expect(healthBody['status']).toBe('ok')
      expect(healthBody['service']).toBe('control-plane')
      expect(healthBody['lifecycleState']).toBe('ready')

      // Invalid oversized correlation header is rejected and replaced with a generated UUID
      const oversizedHeaderRes = await fetch(`${running.url}/health`, {
        headers: { 'x-correlation-id': 'x'.repeat(256) },
      })
      expect(oversizedHeaderRes.status).toBe(200)
      const echoedCorr = oversizedHeaderRes.headers.get('x-correlation-id')
      expect(echoedCorr).toMatch(/^[0-9a-f-]{36}$/)

      // Readiness check when ready
      const readyRes = await fetch(`${running.url}/ready`, {
        headers: { 'x-correlation-id': 'test-corr-ready' },
      })
      expect(readyRes.status).toBe(200)
      const readyBody = (await readyRes.json()) as Record<string, unknown>
      expect(readyBody['status']).toBe('ready')
      expect(readyBody['checks']).toEqual({ config: 'ok', lifecycle: 'ok' })
      expect(readyBody['boundaries']).toEqual({
        identity: 'unconfigured_placeholder',
        householdState: 'unconfigured_placeholder',
        authorization: 'fail_closed_placeholder',
        audit: 'ephemeral_bootstrap_memory',
      })

      // Unknown route returns RFC 9457 Problem Details with stripped instance,
      // sanitized detail (never echoing raw query strings), and correlationId
      const notFoundRes = await fetch(
        `${running.url}/v1/unknown-route?api_key=${encodeURIComponent(qsSecret404)}`,
        {
          headers: { 'x-correlation-id': 'test-corr-404' },
        },
      )
      expect(notFoundRes.status).toBe(404)
      expect(notFoundRes.headers.get('content-type')).toContain('application/problem+json')
      const problemText = await notFoundRes.text()
      expect(problemText).not.toContain(qsSecret404)
      expect(problemText).not.toContain('api_key=')
      const problemBody = JSON.parse(problemText) as Record<string, unknown>
      expect(problemBody['status']).toBe(404)
      expect(problemBody['code']).toBe('NOT_FOUND')
      expect(problemBody['instance']).toBe('/v1/unknown-route')
      expect(problemBody['detail']).toBe('Cannot GET /v1/unknown-route')
      expect(problemBody['correlationId']).toBe('test-corr-404')

      // RFC 3986 paren query string on 404 must not bypass query stripping in response detail
      const qsParenSentinel = 'SYNTH-LIVE-404-PAREN-99'
      const parenNotFoundRes = await fetch(
        `${running.url}/v1/missing?a=1)&code=${qsParenSentinel}`,
        { headers: { 'x-correlation-id': 'test-corr-404-paren' } },
      )
      expect(parenNotFoundRes.status).toBe(404)
      const parenText = await parenNotFoundRes.text()
      expect(parenText).not.toContain(qsParenSentinel)
      const parenBody = JSON.parse(parenText) as Record<string, unknown>
      expect(parenBody['instance']).toBe('/v1/missing')
      expect(parenBody['detail']).toBe('Cannot GET /v1/missing')

      // Transition to draining causes /ready to fail closed with 503
      running.healthService.setLifecycleState('draining')
      const drainingRes = await fetch(`${running.url}/ready`)
      expect(drainingRes.status).toBe(503)
      const drainingBody = (await drainingRes.json()) as Record<string, unknown>
      expect(drainingBody['status']).toBe('not_ready')
      expect(drainingBody['lifecycleState']).toBe('draining')

      // Verify DI-wired boundary placeholders and ports fail closed inside Nest container
      const identity = running.app.get<IdentityBoundaryPort>(CONTROL_PLANE_TOKENS.identityBoundary)
      const household = running.app.get<HouseholdStateBoundaryPort>(
        CONTROL_PLANE_TOKENS.householdStateBoundary,
      )
      const authz = running.app.get<AuthorizationPort>(CONTROL_PLANE_TOKENS.authorizationPort)
      const audit = running.app.get<AuditPort>(CONTROL_PLANE_TOKENS.auditPort)

      const idOutcome = await identity.verifyCallerIdentity({
        headers: { 'x-platform-edge-sub': 'spoofed' },
        correlationId: 'app-di-1',
      })
      expect(idOutcome.outcome).toBe('unauthenticated')

      const stateOutcome = await household.readEntityState({
        resourceType: 'garage-door',
        resourceId: 'door-1',
        correlationId: 'app-di-1',
      })
      expect(stateOutcome.outcome).toBe('unavailable')

      const decision = await authz.authorize({
        principal: { sub: 'agent-1', type: 'agent' },
        actor: { kind: 'delegated', sub: 'user-1' },
        action: 'garage:read',
        resource: 'door-1',
        sensitivity: 'household-sensitive',
        correlationId: 'app-di-1',
      })
      expect(isPermit(decision)).toBe(false)
      expect(audit.listRecent()).toHaveLength(1)
    } finally {
      // Idempotent double close
      await Promise.all([running.close('test'), running.close('test-duplicate')])
    }

    expect(running.healthService.getLifecycleState()).toBe('stopped')

    const rawLogs = logCapture.raw()
    expect(rawLogs).not.toContain(qsSecretHealth)
    expect(rawLogs).not.toContain(qsSecret404)

    const logs = logCapture.records()
    expect(logs.some((r) => r['message'] === 'control_plane.started')).toBe(true)
    expect(
      logs.some(
        (r) =>
          r['message'] === 'http.request.completed' &&
          r['correlationId'] === 'test-corr-health' &&
          r['url'] === '/health' &&
          r['statusCode'] === 200,
      ),
    ).toBe(true)
    expect(logs.filter((r) => r['message'] === 'control_plane.shutdown.started')).toHaveLength(1)
    expect(logs.filter((r) => r['message'] === 'control_plane.shutdown.completed')).toHaveLength(1)
  })

  it('rejects invalid configuration at startup before binding a listener', async () => {
    await expect(
      startControlPlane({
        env: { CONTROL_PLANE_PORT: 'not-a-number' },
        silentLogs: true,
      }),
    ).rejects.toThrow('Invalid control-plane configuration')
  })

  it('logs control_plane.start.failed and cleans up when binding an already-occupied port', async () => {
    const first = await startControlPlane({
      env: { CONTROL_PLANE_HOST: '127.0.0.1', CONTROL_PLANE_PORT: '0', CONTROL_PLANE_ENV: 'test' },
      silentLogs: true,
    })
    const secondLogs = createLogCapture()

    try {
      await expect(
        startControlPlane({
          env: {
            CONTROL_PLANE_HOST: '127.0.0.1',
            CONTROL_PLANE_PORT: String(first.port),
            CONTROL_PLANE_ENV: 'test',
          },
          logDestination: secondLogs.stream,
        }),
      ).rejects.toThrow()

      expect(secondLogs.records().some((r) => r['message'] === 'control_plane.start.failed')).toBe(
        true,
      )
    } finally {
      await first.close('test-cleanup')
    }
  })

  it('logs control_plane.shutdown.failed without unhandled rejection when shutdown exceeds timeout', async () => {
    const logCapture = createLogCapture()
    const running = await startControlPlane({
      env: {
        CONTROL_PLANE_HOST: '127.0.0.1',
        CONTROL_PLANE_PORT: '0',
        CONTROL_PLANE_ENV: 'test',
        CONTROL_PLANE_SHUTDOWN_TIMEOUT_MS: '100',
      },
      logDestination: logCapture.stream,
    })

    const originalClose = running.app.close.bind(running.app)
    let rejectStuckClose: ((err: Error) => void) | undefined
    vi.spyOn(running.app, 'close').mockImplementation(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectStuckClose = reject
        }),
    )

    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)

    try {
      await expect(running.close('timeout-test')).rejects.toThrow(
        'Control-plane shutdown exceeded 100ms',
      )

      // Trigger a late rejection from the hanging app.close() and confirm no unhandledRejection fires
      rejectStuckClose?.(new Error('late close failure'))
      await new Promise((resolveTick) => setTimeout(resolveTick, 20))

      expect(unhandled).toEqual([])
      expect(running.healthService.getLifecycleState()).toBe('stopped')

      const records = logCapture.records()
      expect(records.some((r) => r['message'] === 'control_plane.shutdown.failed')).toBe(true)
      expect(records.some((r) => r['message'] === 'control_plane.shutdown.completed')).toBe(false)
    } finally {
      process.off('unhandledRejection', onUnhandled)
      vi.restoreAllMocks()
      await originalClose()
    }
  })

  it('attaches once-only signal handlers that detach on first signal and propagate failure exit code', async () => {
    const closeSpy = vi.fn().mockResolvedValue(undefined)
    const fakeRunning = {
      close: closeSpy,
    } as unknown as RunningControlPlane

    const exitCodes: number[] = []
    const detach = attachSignalHandlers(fakeRunning, {
      signals: ['SIGUSR2'],
      onExit: (code) => {
        exitCodes.push(code)
      },
    })

    try {
      const before = process.listenerCount('SIGUSR2')
      expect(before).toBeGreaterThanOrEqual(1)

      process.emit('SIGUSR2')
      process.emit('SIGUSR2')
      await new Promise((resolveTick) => setTimeout(resolveTick, 10))

      expect(closeSpy).toHaveBeenCalledTimes(1)
      expect(closeSpy).toHaveBeenCalledWith('SIGUSR2')
      expect(exitCodes).toEqual([0])
      expect(process.listenerCount('SIGUSR2')).toBe(before - 1)
    } finally {
      detach()
    }

    // Failure path passes exit code 1 once
    const failingRunning = {
      close: vi.fn().mockRejectedValue(new Error('close failed')),
    } as unknown as RunningControlPlane
    const failureExitCodes: number[] = []
    const detachFail = attachSignalHandlers(failingRunning, {
      signals: ['SIGUSR2'],
      onExit: (code) => {
        failureExitCodes.push(code)
      },
    })
    try {
      process.emit('SIGUSR2')
      await new Promise((resolveTick) => setTimeout(resolveTick, 10))
      expect(failureExitCodes).toEqual([1])
    } finally {
      detachFail()
    }
  })

  it('handles NestJS initialization failure with abortOnError:false without calling process.exit, logs redacted error, and closes logger', async () => {
    const logCapture = createLogCapture()
    const sentinel = 'SYNTH-BOOTSTRAP-SECRET-8801'
    const sentinelQuery = new URLSearchParams([['token', sentinel]]).toString()
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('process.exit must not be called by NestFactory.create')
    }) as never)
    const registerSpy = vi.spyOn(ControlPlaneModule, 'register').mockImplementation(() => ({
      module: ControlPlaneModule,
      providers: [
        {
          provide: 'FAILING_INIT_PROBE',
          useFactory: () => {
            throw new Error(`Init failed against /internal?${sentinelQuery}`, {
              cause: new Error(`Nested Bearer ${sentinel}`),
            })
          },
        },
      ],
    }))

    try {
      await expect(
        createControlPlaneApp({
          env: {
            CONTROL_PLANE_HOST: '127.0.0.1',
            CONTROL_PLANE_PORT: '0',
            CONTROL_PLANE_ENV: 'test',
          },
          logDestination: logCapture.stream,
        }),
      ).rejects.toThrow('Init failed')

      expect(exitSpy).not.toHaveBeenCalled()
      expect(logCapture.raw()).not.toContain(sentinel)
      const records = logCapture.records()
      expect(records.some((r) => r['message'] === 'control_plane.bootstrap.failed')).toBe(true)
      expect(logCapture.stream.writableEnded).toBe(false)
    } finally {
      registerSpy.mockRestore()
      exitSpy.mockRestore()
    }
  })

  it('ProblemDetailsFilter hides internal 5xx details, sanitizes 4xx details and nested causes, strips query strings, and handles array correlation headers', async () => {
    const logCapture = createLogCapture()
    const contextStore = createRequestContextStore()
    const logger = createLogger({
      service: 'control-plane',
      level: 'info',
      contextStore,
      destination: logCapture.stream,
    })
    const filter = new ProblemDetailsFilter(logger, contextStore)

    const invokeFilter = (
      exception: unknown,
      request: {
        url: string
        method: string
        headers?: Readonly<Record<string, string | readonly string[] | undefined>>
      },
    ): { status: number; payload: Record<string, unknown> } => {
      let sentStatus = 0
      let sentPayload: Record<string, unknown> = {}
      const reply = {
        code(statusCode: number) {
          sentStatus = statusCode
          return reply
        },
        header() {
          return reply
        },
        send(payload: unknown) {
          sentPayload = payload as Record<string, unknown>
          return reply
        },
      }
      const host = {
        switchToHttp: () => ({
          getRequest: () => request,
          getResponse: () => reply,
        }),
      } as unknown as ArgumentsHost

      filter.catch(exception, host)
      return { status: sentStatus, payload: sentPayload }
    }

    const sentinel500 = 'SYNTH-500-MSG-7001'
    const sentinel500Cause = 'SYNTH-500-CAUSE-7002'
    const sentinel503 = 'SYNTH-503-HTTP-7003'
    const sentinel400 = 'SYNTH-400-QS-7004'

    const unhandledQuery = new URLSearchParams([['token', sentinel500]]).toString()
    const unhandled = invokeFilter(
      new Error(`Database https://svc:${sentinel500}@db.local/state?${unhandledQuery}`, {
        cause: new Error(`Nested upstream Bearer ${sentinel500Cause}`),
      }),
      {
        method: 'GET',
        url: `/v1/state?${unhandledQuery}`,
        headers: { 'x-correlation-id': ['corr-array-1', 'corr-array-2'] },
      },
    )
    expect(unhandled.status).toBe(500)
    expect(unhandled.payload['detail']).toBe('An unexpected internal error occurred.')
    expect(unhandled.payload['instance']).toBe('/v1/state')
    expect(unhandled.payload['correlationId']).toBe('corr-array-1')
    expect(JSON.stringify(unhandled.payload)).not.toContain(sentinel500)
    expect(JSON.stringify(unhandled.payload)).not.toContain(sentinel500Cause)

    const serverHttpQuery = new URLSearchParams([['secret', sentinel503]]).toString()
    const serverHttp = invokeFilter(
      new HttpException(
        `Downstream https://op:${sentinel503}@pdp.local/check?${serverHttpQuery}`,
        HttpStatus.SERVICE_UNAVAILABLE,
      ),
      {
        method: 'GET',
        url: `/v1/ready?${serverHttpQuery}`,
      },
    )
    expect(serverHttp.status).toBe(503)
    expect(serverHttp.payload['detail']).toBe('The service is currently unavailable.')
    expect(serverHttp.payload['instance']).toBe('/v1/ready')
    expect(JSON.stringify(serverHttp.payload)).not.toContain(sentinel503)

    const badReqQuery = new URLSearchParams([['api_key', sentinel400]]).toString()
    const badReq = invokeFilter(
      new HttpException(
        `Invalid route /v1/items?${badReqQuery} with Bearer ${sentinel400}`,
        HttpStatus.BAD_REQUEST,
      ),
      {
        method: 'GET',
        url: `/v1/items?${badReqQuery}`,
      },
    )
    expect(badReq.status).toBe(400)
    expect(badReq.payload['instance']).toBe('/v1/items')
    expect(badReq.payload['detail']).toBe(`Invalid route /v1/items with Bearer ${REDACTED_VALUE}`)
    expect(JSON.stringify(badReq.payload)).not.toContain(sentinel400)

    await logger.close()
    const raw = logCapture.raw()
    for (const sentinel of [sentinel500, sentinel500Cause, sentinel503, sentinel400]) {
      expect(raw).not.toContain(sentinel)
    }

    const records = logCapture.records()
    expect(records.some((r) => r['message'] === 'http.request.unhandled_error')).toBe(true)
    expect(records.some((r) => r['message'] === 'http.request.server_error')).toBe(true)
  })

  it('NestStructuredLogger redacts object messages and preserves single Error parameters', async () => {
    const logCapture = createLogCapture()
    const logger = createLogger({
      service: 'control-plane',
      level: 'debug',
      destination: logCapture.stream,
    })
    const nestLogger = new NestStructuredLogger(logger)

    const objMessage = Object.fromEntries([
      ['apiKey', 'fixture-nest-secret'],
      ['info', 'Bearer SYNTH-NEST-OBJ-VALUE'],
      ['status', 'starting'],
    ])
    const arrMessage = [Object.fromEntries([['secret', 'SYNTH-NEST-ARR-SECRET']])]
    const stackSentinel = 'SYNTH-NEST-STACK-SECRET'
    const fakeStack = `Error: Upstream Bearer ${stackSentinel}\n    at handler (/app/src/x.ts:1:1)`
    nestLogger.log(objMessage, 'BootstrapContext')
    nestLogger.log(arrMessage, 'ArrayContext')
    nestLogger.error('bootstrap failed', new Error('single-error-param'))
    nestLogger.error(`Request failed Bearer ${stackSentinel}`, fakeStack, 'MyService')
    await logger.close()

    const raw = logCapture.raw()
    expect(raw).not.toContain('fixture-nest-secret')
    expect(raw).not.toContain('SYNTH-NEST-OBJ-VALUE')
    expect(raw).not.toContain('SYNTH-NEST-ARR-SECRET')
    expect(raw).not.toContain(stackSentinel)
    const records = logCapture.records()
    expect(records[0]?.['message']).toContain(REDACTED_VALUE)
    expect(records[0]?.['nestContext']).toBe('BootstrapContext')
    expect(records[1]?.['message']).toContain(REDACTED_VALUE)
    expect(records[2]?.['error']).toEqual({ name: 'Error', message: 'single-error-param' })
    expect(records[3]?.['nestContext']).toBe('MyService')
    expect(String(records[3]?.['detail'])).toContain(REDACTED_VALUE)
  })

  it('starts the built entrypoint, answers HTTP probes, and shuts down cleanly on SIGTERM', async () => {
    const mainJs = resolve(packageRoot, 'dist/main.js')
    expect(existsSync(mainJs), 'dist/main.js must be built before running entrypoint tests').toBe(
      true,
    )

    const child = spawn(process.execPath, [mainJs], {
      env: {
        ...process.env,
        CONTROL_PLANE_HOST: '127.0.0.1',
        CONTROL_PLANE_PORT: '0',
        CONTROL_PLANE_ENV: 'test',
        CONTROL_PLANE_LOG_LEVEL: 'info',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    let stdout = ''
    let stderr = ''
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })

    try {
      const startedUrl = await new Promise<string>((resolveUrl, rejectUrl) => {
        const timer = setTimeout(() => {
          child.kill('SIGKILL')
          rejectUrl(
            new Error(`Timed out waiting for startup log. stdout=${stdout} stderr=${stderr}`),
          )
        }, 10_000)

        const onPrematureExit = (code: number | null): void => {
          clearTimeout(timer)
          rejectUrl(
            new Error(`Process exited prematurely with code ${String(code)}: stderr=${stderr}`),
          )
        }
        child.once('exit', onPrematureExit)

        const onStdout = (chunk: Buffer): void => {
          stdout += chunk.toString('utf8')
          for (const line of stdout.split('\n')) {
            const trimmed = line.trim()
            if (!trimmed.startsWith('{')) continue
            try {
              const parsed = JSON.parse(trimmed) as Record<string, unknown>
              if (
                parsed['message'] === 'control_plane.started' &&
                typeof parsed['url'] === 'string'
              ) {
                clearTimeout(timer)
                child.off('exit', onPrematureExit)
                resolveUrl(parsed['url'])
                return
              }
            } catch {
              // partial JSON line; wait for next chunk
            }
          }
        }
        child.stdout.on('data', onStdout)
      })

      const res = await fetch(`${startedUrl}/ready`)
      expect(res.status).toBe(200)

      const exitCode = await new Promise<number | null>((resolveExit, rejectExit) => {
        const timer = setTimeout(() => {
          child.kill('SIGKILL')
          rejectExit(new Error('Timed out waiting for SIGTERM shutdown'))
        }, 10_000)
        child.once('exit', (code) => {
          clearTimeout(timer)
          resolveExit(code)
        })
        child.kill('SIGTERM')
      })

      expect(exitCode).toBe(0)
      expect(stderr).toBe('')
      const parsedLogs = stdout
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.length > 0)
        .map((l) => JSON.parse(l) as Record<string, unknown>)
      expect(
        parsedLogs.some(
          (entry) =>
            entry['message'] === 'control_plane.shutdown.completed' &&
            entry['reason'] === 'SIGTERM',
        ),
      ).toBe(true)
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL')
      }
    }
  })

  it('exits non-zero with structured stderr error when built entrypoint receives invalid config', async () => {
    const mainJs = resolve(packageRoot, 'dist/main.js')
    expect(existsSync(mainJs), 'dist/main.js must be built before running entrypoint tests').toBe(
      true,
    )

    const secretSentinel = 'cli-secret-must-not-echo'
    const child = spawn(process.execPath, [mainJs], {
      env: {
        ...process.env,
        CONTROL_PLANE_PORT: '99999',
        CONTROL_PLANE_HA_TOKEN: secretSentinel,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })

    try {
      const exitCode = await new Promise<number | null>((resolveExit, rejectExit) => {
        const timer = setTimeout(() => {
          child.kill('SIGKILL')
          rejectExit(new Error('Timed out waiting for config-rejection exit'))
        }, 10_000)
        child.once('exit', (code) => {
          clearTimeout(timer)
          resolveExit(code)
        })
      })

      expect(exitCode).toBe(1)
      expect(stdout).toBe('')
      expect(stderr).not.toContain(secretSentinel)
      const errLog = JSON.parse(stderr.trim()) as Record<string, unknown>
      expect(errLog['level']).toBe('error')
      expect(errLog['message']).toBe('control_plane.config.invalid')
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL')
      }
    }
  })

  it('exits non-zero with structured stderr error when built entrypoint encounters a startup bind failure', async () => {
    const mainJs = resolve(packageRoot, 'dist/main.js')
    expect(existsSync(mainJs), 'dist/main.js must be built before running entrypoint tests').toBe(
      true,
    )

    const blocker = await startControlPlane({
      env: { CONTROL_PLANE_HOST: '127.0.0.1', CONTROL_PLANE_PORT: '0', CONTROL_PLANE_ENV: 'test' },
      silentLogs: true,
    })

    const child = spawn(process.execPath, [mainJs], {
      env: {
        ...process.env,
        CONTROL_PLANE_HOST: '127.0.0.1',
        CONTROL_PLANE_PORT: String(blocker.port),
        CONTROL_PLANE_ENV: 'test',
        CONTROL_PLANE_LOG_LEVEL: 'info',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    let stderr = ''
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })

    try {
      const exitCode = await new Promise<number | null>((resolveExit, rejectExit) => {
        const timer = setTimeout(() => {
          child.kill('SIGKILL')
          rejectExit(new Error('Timed out waiting for startup-failure exit'))
        }, 10_000)
        child.once('exit', (code) => {
          clearTimeout(timer)
          resolveExit(code)
        })
      })

      expect(exitCode).toBe(1)
      const errLines = stderr
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>)
      expect(errLines.some((entry) => entry['message'] === 'control_plane.start.aborted')).toBe(
        true,
      )
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL')
      }
      await blocker.close('test-cleanup')
    }
  })
})
